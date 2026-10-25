# 第一阶段：前端与保皇模块整理

## 对照版本

- 基准提交：`5abba4e4b73bdbbde893953f8d2aaf0ed0e0cb8b`（`fix: keep room deletion input focused and require code 6`）。
- 原分支：`codex/v1.3.1-room-delete-confirmation`。
- 本地开发分支：`codex/phase1-frontend-game-modules`。
- 开始时仅有未跟踪 `outputs/`；本次不读取、修改或提交其内容。
- “基准”指本地已验证提交，不代表已核对公网部署 SHA。未推送、合并 main、部署或连接生产数据库。

## 基准验证

修改源码前，122 项单元/数据库集成测试全部通过，无跳过；主流程、导入、房间管理三组浏览器回归全部通过；TypeScript 与生产构建通过。

环境中的 pnpm 包装器尝试联网校验依赖但 DNS 失败，因此使用已安装工具执行 package scripts 的等价命令，没有更改依赖版本或 lockfile。Windows 沙箱中的 Edge 启动失败，浏览器套件经批准在沙箱外使用独立无头浏览器及本地模拟 API/PGlite 执行；不使用生产会话。

## 变更清单

| 原位置 | 新位置 / 处理 |
| --- | --- |
| `src/App.tsx` | 应用组合移至 `src/app/App.tsx`；提取 LoginGate、Metric、NameForm 及保皇 RoomPage。 |
| 内联 LoginGate | `src/modules/auth/LoginGate.tsx`；只提取 UI，不改变认证状态和回调。 |
| RoomForms 的只读游戏类型字段 | `src/modules/game-catalog/GameTypeField.tsx`；元信息由 registry 和 `games/baohuang/metadata.ts` 提供。 |
| `src/domain/rules.ts`、`solo.ts`、`rankings.ts` | 实现原样移至 `src/games/baohuang/core/`；原路径保留兼容导出。 |
| `src/domain/store.ts` 的 statistics | 原样提取至 `core/statistics.ts`；store 保留兼容导出，其余操作不变。 |
| `src/domain/types.ts` | 保皇类型移至 `core/types.ts`，Player 移至 `shared/model/player.ts`；旧文件保留 Database 与类型兼容导出。 |
| 八个保皇组件 | HistoryList、Leaderboard、PlayerPicker、RankingsPage、RoomForms、RoundEditor、SchemeEditor、SchemeSummary 移至 `games/baohuang/ui/`。 |
| App 内联保皇房间页 | `games/baohuang/ui/RoomPage.tsx`；状态和副作用保留在应用，管理区域通过插槽传入。 |
| `src/rankings.css` | 随排行榜移至 `games/baohuang/ui/rankings.css`，样式内容和导入顺序保持。 |
| `src/components/ui.tsx` | `src/shared/ui/index.tsx`，并接收原内联 Metric、NameForm。 |
| App 房间状态文案 | `src/modules/rooms/presentation.ts`，供应用和房间页复用。 |
| `src/main.tsx`、`RoomManagement.tsx` | 仅更新移动后的导入。 |
| 三个领域测试文件 | domain、baohuang-v2、rankings 的核心导入指向新位置，测试断言不变；其他测试仍经过兼容入口。 |
| `package.json` | 增加 `check:core`，构建先执行无 DOM/Node 全局类型的核心检查。 |
| 文档 | 新增 `ARCHITECTURE.md` 与本记录。 |

## 重构后验证

2026-10-25 在本地完成以下验证：

| 检查 | 结果 |
| --- | --- |
| 保皇领域、规则 V2、排行专项 | 93 / 93 通过，0 失败、0 跳过。 |
| 完整单元与数据库集成回归 | 122 / 122 通过，0 失败、0 跳过；与基准测试数量相同。 |
| 主流程浏览器回归 | 通过：登录、玩家、房间、录分、排行、编辑、换人、模式、撤销、刷新、同请求重试、冲突、退出、20 种新版结果及旧局编辑。 |
| 导入浏览器回归 | 通过：文件校验、预览无写入、备份确认、丢失响应及刷新恢复、重复与冲突、版本冲突及移动布局。 |
| 房间管理浏览器回归 | 通过：结束房间改名、归档、删除限制、输入 6 的稳定焦点、取消、并发修改、丢失响应恢复、其他数据保留及移动布局。 |
| TypeScript | 全项目 `--noEmit` 通过；核心无 DOM/Node 全局类型的独立检查通过。 |
| 生产构建 | 核心检查、`tsc -b`、Vite build 通过。CSS 文件仍为 `index-BH5_r-yL.css`，内容哈希与基准一致。 |
| 源码对照 | 使用 TypeScript AST 对比基准：普通规则、独保、排行、statistics 函数、全部原模型声明、八个移动组件、原公共 UI 和登录 UI 的实现一致（忽略导入路径和导出位置；游戏类型字段展开后对照）。排行 CSS 内容一致，核心导入闭包只引用自身模块。 |
| 范围检查 | `server/`、`netlify/`、`supabase/`、`src/data/`、全局样式和 lockfile 无变更；`git diff --check` 通过。 |

房间页提取后通过回调和展示插槽连接应用；此项以浏览器回归及差异审查验证，不声称所有页面已做逐像素截图对照。应用组合文件从 1,108 行降至 873 行；认证状态、写入协调及其他页面仍保留，下一阶段再按实际需要拆分。

实际使用的等价命令（省略日志重定向）：

```sh
node node_modules/tsx/dist/cli.mjs --test tests/domain.test.ts tests/baohuang-v2.test.ts tests/rankings.test.ts
node node_modules/tsx/dist/cli.mjs --test tests/*.test.ts tests/server-db.integration.ts
node --import tsx scripts/browser-cloud-smoke.mjs
node --import tsx scripts/browser-import.mjs
node --import tsx scripts/browser-rooms.mjs
node node_modules/typescript/bin/tsc --noEmit
node node_modules/typescript/bin/tsc -p src/games/baohuang/core/tsconfig.json
node node_modules/typescript/bin/tsc -b
node node_modules/vite/bin/vite.js build
```

所有数据库写入仅发生于测试创建的临时 PGlite。没有执行生产 migration、改变生产数据、改变 API 或登录机制。未发现第一阶段交付的阻断问题；第二阶段和任何发布仍待用户确认。

## 审查与回退

使用基准提交与本分支比较，开启 rename detection 查看文件移动；规则函数、类型字段、样式和测试断言应保持一致。只对本阶段明确文件提交，排除 outputs、测试产物及本地配置。未改动 server、netlify、supabase、数据格式或生产环境。

本阶段可通过回退本地重构提交恢复原结构，无数据库回退步骤。共享快照、客户端 API 契约提取、进一步 App 状态拆分、通用房间及服务端数据访问边界留给第二阶段，须另行确认。
