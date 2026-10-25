# 第二阶段：状态协调、API 契约、房间和数据管理

## 基准和范围

- 验收基准：`f96151bb0196d9255079ec029f45608dfd6f5eab`（第一阶段）。
- 独立本地分支：`codex/phase2-state-api-boundaries`，直接从该基准创建。
- 未修改保皇核心/页面、旧状态操作、快照校验、数据库访问实现、SQL/migration、Netlify 配置、CSS、依赖锁文件及真实数据；未操作 `outputs/`。
- 本阶段只提交本地代码，不合并 main、不推送、不部署。下一阶段等待明确验收。

## 实际改动文件

| 类型 | 文件 | 说明 |
| --- | --- | --- |
| 修改 / 新增 | `src/app/App.tsx`、`src/app/useAppController.ts` | 页面组合与会话、快照、互斥、刷新、重试、导航及管理锁分开；状态仍归同一次 App 挂载。 |
| 新增 | `src/contracts/api.ts`、`backup.ts`、`client.ts`、`import.ts`、`rooms.ts`、`tsconfig.json` | 共享请求、响应、错误正文、备份和能力接口；以无 DOM/Node 环境检查。 |
| 新增 / 兼容 | `src/data/cloud-store.ts`、`src/data/storage.ts` | CloudStore 实现能力接口；旧 storage 仅转发相同类。 |
| 新增 | `src/shared/api/http.ts`、`errors.ts`、`src/shared/browser/download.ts`、`src/shared/validation.ts` | 网络/错误、下载、UUID/对象/规范化校验分离；消除两份下载实现。 |
| 移动 | `src/components/DataManagement.tsx` → `src/modules/data-management/DataManagement.tsx` | UI 依赖 DataManagementApi 和共享 DTO，去掉对 server 的类型引用。 |
| 提取 / 兼容 | `src/data/backup.ts` → `src/modules/data-management/backup.ts`；`src/domain/import-plan.ts` → `src/modules/data-management/import-plan.ts` | 原路径保留转发；备份 DTO 放 contracts，通用值校验放 shared；导入纯计划直接使用保皇统计。 |
| 移动 / 新增 | `src/components/RoomManagement.tsx` → `src/modules/rooms/RoomManagement.tsx`；`pending-delete.ts`、`RoomCard.tsx` | 删除恢复与 UI 分开；改名只需要 name；房间卡片接受任意长度参与者列表，不引用保皇模型。 |
| 新增 | `server/errors.ts`、`server/read-json.ts` | 独立 ApiError 与共享有界 JSON 读取；历史错误类名称、错误消息和限额不变。 |
| 修改 | `server/auth.ts`、`backup.ts`、`commands.ts`、`http.ts`、`import-database.ts`、`import-http.ts`、`import-service.ts`、`room-http.ts`、`room-management.ts` | 导入新模块/DTO，提供兼容类型导出，添加编译期响应约束；删房不再依赖 import-http 或备份校验实现。SQL、业务函数、签名和事务保持原样。 |
| 修改 / 新增 | `tests/cloud-storage.test.ts`、`tests/api-boundaries.test.ts` | 增加五项 API 兼容测试：导入/删房路径、完整正文、头部、结果查询、导出、错误语义和大小限额。 |
| 修改 | `scripts/browser-cloud-smoke.mjs`、`browser-import.mjs`、`browser-rooms.mjs` | 拦截限定为站点根 `/api/`，避免误拦截 `src/shared/api/`；增加建房/录分重试正文一致性、建房重试导航及会话过期检查。 |
| 修改 / 新增 | `package.json`、`ARCHITECTURE.md`、本文 | 构建加入契约独立检查；更新模块职责、依赖和分层验证导航。没有新增依赖。 |

## 模块依赖变化

1. App 只负责组合；controller 接收结构化 API 接口，不构造 Fetch 客户端。所有既有状态、effect、busy ref、pending、刷新序号及 onLock setter 的生命周期保持不变。
2. 前端不再引用 `server/` 类型。客户端和服务端引用 `contracts`，类型不携带 Node、React、数据库或 Netlify 实现；原服务端类型入口保留兼容导出。
3. CloudStore 负责既有端点、会话和业务快照校验；JsonHttpClient 只负责 HTTP/JSON/网络错误。房间和数据管理 UI 只接收各自需要的能力。
4. 房间管理不再依赖导入 UI、备份实现或保皇 Room。RoomSummary 只是展示投影，未扩展数据库支持的游戏类型。
5. 导入导出的 UI、纯校验及恢复计划集中在 data-management；纯逻辑仍可供前后端共用，不从模块公共入口引入 UI。
6. 保皇核心完全未改。API 的 Database、备份格式、SQL 及每局五条记录的删房统计仍保留现有保皇语义；没有伪装成已经支持任意游戏的通用存储。

## API 兼容性检查

- `/api/auth/*`、`/api/data`、`/api/command`、`/api/export`、导入和删房端点的方法、路径与正文保持不变；结果查询继续使用 encodeURIComponent。
- 写入继续带原始 requestId、expectedRevision、CSRF；Cookie 为 same-origin，请求为 no-store。401 清令牌、409 冲突、网络/5xx 待确认重试及错误兜底保持原样。
- 客户端 CommandRequest 仍是平铺 action/payload。服务端内部 WriteCommandRequest 的嵌套 command 没有改变；请求哈希的属性顺序和确认凭据签名未变。
- 共享 JSON 解析保留 UTF-8、体积限制、错误状态和历史错误码；导入默认限额仍为 2 MiB + 512 KiB，删房为 16 KiB，普通命令仍使用既有独立解析器。
- 共享 TypeScript 类型只提供编译检查，服务端对不可信输入的校验、会话复核、CSRF、SQL 约束和回滚仍然保留。
- 导出校验不会把校验补齐的历史默认字段写回原始导出；sessionStorage 的键、格式与恢复逻辑不变。错误类兼容导出保持相同构造函数身份。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| 重构前完整基准测试 | 122 / 122 通过 |
| 提取后的 API/导入/房间相关测试 | 22 / 22 通过；新增兼容性测试随后纳入完整回归 |
| 最终完整单元及数据库回归 | 127 / 127 通过，无失败或跳过 |
| 主浏览器流程 | 通过：登录、建房、记分、历史修改、换人、模式/方案、撤销、重载、相同建房/录分请求重试、409 刷新、退出/过期、20 种规则 2 结果及旧局规则 1 编辑 |
| 导入浏览器流程 | 通过：校验、预览无写入、备份门槛、响应丢失和刷新恢复、去重、冲突/疑似重复、并发版本、损坏文件、移动端 |
| 房间浏览器流程 | 通过：改名、归档、状态限制、数字 6 确认及焦点、取消、并发、响应丢失和恢复、其他房间/玩家/模板保留、移动端 |
| 类型检查 | 全项目 `tsc --noEmit`；保皇核心和契约各自无 DOM/Node 的独立检查均通过 |
| 生产构建 | 通过，CSS 仍为 `index-BH5_r-yL.css`；JS `index-qhnd6zek.js`，314.89 kB（gzip 98.98 kB） |
| 基准静态对照 | 消除 TS 类型后，96 个关键函数体的 token 与 f96151b 一致；状态初始值/effect/并发协调一致；保护范围 diff 为空 |
| 差异格式检查 | `git diff --check` 通过 |

本机 pnpm 包装器此前需要不可达的下载/校验服务，因此通过已安装的 Node 工具入口执行与 package scripts 对应的命令：

```text
node node_modules/tsx/dist/cli.mjs --test tests/*.test.ts tests/server-db.integration.ts
node --import tsx scripts/browser-cloud-smoke.mjs
node --import tsx scripts/browser-import.mjs
node --import tsx scripts/browser-rooms.mjs
node node_modules/typescript/bin/tsc --noEmit
node node_modules/typescript/bin/tsc -p src/games/baohuang/core/tsconfig.json
node node_modules/typescript/bin/tsc -p src/contracts/tsconfig.json
node node_modules/typescript/bin/tsc -b
node node_modules/vite/bin/vite.js build
```

首次浏览器运行因测试的宽泛 `**/api/**` 模式误拦源码而失败；修正为 `${origin}/api/**` 后三个套件全部通过。未改变页面或生产路由来适配测试。

数据库测试使用临时 PGlite PostgreSQL WASM 引擎并加载现有 migration，没有连接真实 PostgreSQL 服务器或生产 Supabase。本阶段 SQL、连接方式和 schema 未改，没有必要操作真实数据库；本地结果不代替未来原生 PostgreSQL/平台迁移验证。

## 开发效率的实际改善

- App 从 873 行减少到 629 行（减少 244 行，约 28%）；状态协调 239 行单独定位。修改会话/冲突/重试不必通读页面 JSX，修改 UI 不必展开完整网络状态过程。
- 房间管理从直接依赖数据导入校验和保皇 Room，收窄为 rooms + contracts/rooms + shared；服务端删房输入解析也不再经过导入 handler。
- API 类型单点定义，前端到 server 的类型引用归零。接口变化可以先检查对应契约、CloudStore 和对应 handler，不必先跟踪数据库、加密和服务端依赖树。
- 导入流程按功能集中，通用下载只保留一份。既有兼容路径减少无关调用方搬迁，且没有复制核心算法。
- ARCHITECTURE 提供按任务选文件和分层测试的表格。以上是可观察的范围缩小；没有声称实测 Token 或耗时节约比例。

## 风险与剩余工作

- 现有 API 仍返回全局快照并使用全局 revision，共享密码并不支持独立账户隔离。现阶段未实现成员授权、RLS 接入、邀请或旧数据认领。
- 通用房间展示不等于通用游戏持久化。新增游戏还需游戏专属类型/校验、存储与版本化 migration、服务端路由/授权及导入统计分派。
- controller 保留集中协调以维持原有时序，仍是 Web 层；未来身份改造需连同服务端会话/授权和查询范围一起设计，不单靠接口替换。
- 后续建议整理服务端应用服务与 HTTP/Netlify 入口、数据库访问边界和重复路由，继续保持契约/业务不变；账户、多游戏、迁移恢复演练分别在正式需求阶段开展。
- 本阶段没有需要放宽限制才能完成的事项。验收后再确认下一阶段，不自动继续开发。
