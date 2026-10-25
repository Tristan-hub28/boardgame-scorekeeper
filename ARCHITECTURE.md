# 同桌：模块职责与开发导航

当前处于渐进式模块化第一阶段。重构基准、实际文件清单和验证记录见 [第一阶段记录](docs/refactor-phase1.md)。本文件描述实际代码，不表示账户、多游戏存储或小程序已经实现。

## 先定位，再按影响范围阅读

1. 从下表选择目标模块，只读入口、相关实现、直接依赖和对应测试。
2. 修改公开类型或函数时，用 `rg` 查找导入方，再扩大检查；不要默认全文扫描整个仓库。
3. 默认跳过 `node_modules`、`.pnpm-store`、`dist`、`backups`、`outputs`、`test-results` 和缓存。不要读取 `.env.local` 或真实备份来理解业务。
4. 历史版本文档仅作背景，以当前实现及测试为准。修改模块边界时同步更新本文件。

## 实际模块与入口

| 模块 | 入口 / 关键文件 | 职责与依赖 |
| --- | --- | --- |
| Web 启动 | `src/main.tsx` | 挂载 React，加载现有全局 CSS，导入应用组合层。 |
| 应用组合 | `src/app/App.tsx` | 导航、弹窗、认证流程、云端快照、并发冲突及同请求重试；组合下列模块。本阶段保留原有状态生命周期，不移动认证或 API 机制。 |
| 登录 UI | `src/modules/auth/LoginGate.tsx` | 密码输入、连接状态、错误与重试展示；通过回调调用应用，不访问数据库或服务端实现。 |
| 游戏目录 | `src/modules/game-catalog/registry.ts`、`GameTypeField.tsx` | 静态分类与已实现游戏元信息；保留原有只读游戏类型字段，没有新增分类选择页面。元信息来自游戏的 `metadata.ts`，不加载规则或 UI 注册器。 |
| 保皇纯核心 | `src/games/baohuang/core/index.ts` | 类型、普通/独保规则、积分、个人统计及排行；内部只相互依赖，不依赖 React、DOM、Node、HTTP、数据库或全局快照。 |
| 保皇 Web UI | `src/games/baohuang/ui/` | `RoomPage`、录分、方案、房间配置、五人选择、历史和排行。依赖核心与通用 Web UI；部分表单仍使用旧快照类型和状态工具。 |
| 房间展示 | `src/modules/rooms/presentation.ts` | 共享房间状态文案。归档、删除实现暂留 `src/components/RoomManagement.tsx`，由应用以插槽传入保皇房间页。 |
| 通用 Web UI | `src/shared/ui/index.tsx` | Modal、Avatar、Score、Empty、Metric、NameForm、时间展示；允许 DOM，仅供 Web，不依赖游戏规则或服务端。 |
| 基础玩家类型 | `src/shared/model/player.ts` | 原有玩家字段。玩家不是账户，不包含认证或授权语义。 |
| 兼容与旧状态操作 | `src/domain/` | `types.ts` 保留现有 Database 线协议及类型兼容导出；`store.ts` 保留创建房间、保存/修订/撤销等操作。rules/solo/rankings 和 statistics 只转发到保皇核心，没有第二份算法。 |
| 客户端数据 / 数据管理 | `src/data/`、`src/domain/import-plan.ts`、`src/components/DataManagement.tsx` | 现有 API、快照校验、备份和导入；第二阶段再整理。 |
| 服务端 / 部署 / SQL | `server/`、`netlify/functions/api.mts`、`supabase/migrations/` | 本阶段不修改。服务端经兼容入口使用同一份保皇规则。 |

## 依赖方向

```text
main → app → auth UI / catalog UI / baohuang UI / 房间与数据管理 UI
                    catalog registry → baohuang metadata（纯数据）
                    baohuang UI → baohuang core / shared Web UI
                    baohuang RoomPage → 房间状态文案 + 应用传入的管理插槽
server、数据校验、旧状态操作 → domain 兼容入口 → baohuang core
baohuang core → 仅核心内部纯 TypeScript 模块
```

业务核心禁止导入 React、浏览器存储、`fetch`、Node 模块、服务端、部署 SDK 或 UI。`core/tsconfig.json` 只提供 ES2022 类型环境，不包含 DOM 和 Node 全局类型；`pnpm check:core` 检查，生产构建也执行此检查。核心规则接收输入后返回结果；时间和 ID 生成仍在旧状态工具层，不进入核心。

游戏 UI 不持有会话或提交事务；房间页通过回调申请操作。状态仍由 App 管理，避免抽取时改变导航重置、网络重试、导入锁、表单及弹窗生命周期。`RoomRename` 的键和删除确认流程保持原样。

不要通过保皇核心的公共入口导出 UI；不要建立包含前后端所有实现的总 barrel 文件。新调用者优先使用保皇核心入口，已有服务端与数据层可暂用兼容路径。

## 保持不变的业务约束

- 新保皇局使用规则 2；缺少 `ruleVersion` 的旧快照按规则 1；历史编辑沿用当局规则、名单与方案。
- 普通胜负 20 种组合、独保名次、标准/综合计分、两位小数、手动改分原因和撤销语义不变。
- 类型移动不改变 JSON 字段、API 路径、请求、响应、身份机制、数据库结构或历史记录。
- `core/types.ts` 中的 Room、Round、Scheme、GameType 等是**现有保皇类型**，不是未来所有游戏的公共模型。
- `PlayerPicker` 仍是保皇五人选择器，故归入保皇 UI；不把五人限制下沉为通用房间约束。
- 不通过模块化启用新游戏、分类页面或注册/邀请功能。

## 后续扩展边界（尚未实施）

- 新游戏在有真实实现时建立独立模块，拥有规则、类型、计分、验证、测试和 UI；加入元信息注册项不会自动启用存储或玩法。
- 分类只负责导航元信息。不同游戏的参与人数、队伍、角色、名次和结果结构不能强制继承保皇类型；未来在应用组合层连接对应 UI 与服务端处理。
- 账户身份、房间访问成员、对局实际参与者分别建模；旧共享数据须经过明确归属与认领，不能自动指派给新账户。
- 私人数据和房间共享数据需要服务端授权、查询范围及真实生效的 RLS；现有全局快照和全局 revision 尚不支持账户隔离。
- Web 与小程序共享纯核心、契约及测试向量；DOM、网络、凭据、文件和临时存储分别适配。本阶段不增加小程序运行时或新的认证接口实现。
- 云迁移以普通 Node HTTP 适配、集中 PostgreSQL 访问和版本化 SQL 为边界。当前两个路由入口、分散 SQL、Supabase 角色初始化及 migration 元数据适配留到服务端阶段。
- 不修改历史 migration；JSON 业务导出不替代数据库级备份。平台迁移需要隔离恢复演练、权限/触发器校验和切换期间写入方案。

## 推荐测试范围

| 修改范围 | 首先执行 | 何时扩大 |
| --- | --- | --- |
| 保皇核心、方案类型、统计 | `pnpm check:core`；`pnpm exec tsx --test tests/domain.test.ts tests/baohuang-v2.test.ts tests/rankings.test.ts` | 公开类型、校验或快照变化：完整单元/数据库回归与浏览器。 |
| 登录 UI、游戏类型字段、保皇 UI | `pnpm test:browser`；相关领域测试 | 共享组件、App 状态、弹窗或导航变化：三个浏览器套件全部执行。 |
| 房间管理 | `pnpm test:rooms`；`pnpm test:browser:rooms` | 涉及数据或公共组件时加主流程、导入及完整回归。 |
| 导入导出 | `pnpm test:import`；`pnpm test:browser:import` | 快照、数据库映射或公共请求层变化：完整回归。 |
| 公共 UI、兼容导出、入口 | `pnpm test`；三个浏览器套件；类型检查及构建 | 发布前必须全部执行。 |

发布前：`pnpm test`、`pnpm test:browser`、`pnpm test:browser:import`、`pnpm test:browser:rooms`、`pnpm exec tsc --noEmit`、`pnpm build`。

测试数据库由 `tests/local-database.ts` 创建临时 PGlite 并加载 SQL，不连接生产；当前浏览器套件使用隔离 API/临时数据库。旧 `browser-smoke`、`browser-solo`、`browser-rankings` 依赖历史 localStorage 模式，不当作当前云端全量回归。生产发布、数据库迁移与第二阶段需单独确认。
