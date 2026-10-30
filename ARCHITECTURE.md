# 同桌：模块职责与开发导航

三阶段模块化重构已在 `f96151b → aa85640 → 4f7ea03` 完成；本轮记录见 [CHANGELOG.md](CHANGELOG.md) 和各[阶段报告](docs/refactor-phase3.md)。游戏分类 UI 的设计与落地见[实施方案](docs/game-catalog-ui-plan.md)。够级计分位于未发布的 `codex/gouji-v1.5.0` 分支，见[开发记录](docs/gouji-v1.5.0-development.md)。账户隔离、小程序和服务器迁移尚未实现。

## 先定位，再按影响范围阅读

1. 从下表选择目标模块，只读入口、相关实现、直接依赖和对应测试。
2. 修改公开类型或函数时，用 `rg` 查找导入方，再扩大检查；不要默认逐文件扫描仓库。
3. 默认跳过 `node_modules`、`.pnpm-store`、`dist`、`backups`、`outputs`、`test-results` 和缓存。不要读取 `.env.local` 或真实备份理解业务；`outputs/` 不在本阶段范围内。
4. 新代码直接引用下列真实模块。兼容入口仅转发，避免重复追踪；修改边界时更新本文。没有新改动或未决疑点时，不重复运行已经通过的检查。

## 实际模块与入口

| 模块 | 入口 / 关键文件 | 职责与依赖 |
| --- | --- | --- |
| Web 启动 | `src/main.tsx` | 挂载 React、现有 CSS 和 App。 |
| 应用组合 | `src/app/App.tsx` | 创建稳定的 CloudStore，组合导航、页面、弹窗和模块回调；保留展示选择和游戏接入。 |
| 应用状态协调 | `src/app/useAppController.ts` | 会话恢复、快照、写入/刷新互斥、过期、409 冲突、同请求重试、导航及导入/删除锁。依赖注入的 ApplicationApi、Web 下载和待确认删除恢复，不实现计分。状态仍随 App 挂载，未引入全局 store。 |
| 登录 UI | `src/modules/auth/LoginGate.tsx` | 密码输入、状态和重试展示，通过回调连接 controller；不访问数据库。 |
| 游戏目录 | `src/modules/game-catalog/{registry,GameCatalogPage,GamePreviewPage,GameTypeField,catalog.css}` | `registry` 分开登记可玩游戏与只读预告；保皇和够级分别进入自己的房间流程，其他游戏仍为预告。保皇房间表单仍固定展示保皇类型。目录自身不写服务端。 |
| 保皇纯核心 | `src/games/baohuang/core/index.ts` | 类型、普通/独保规则、计分、个人统计和排行；仅依赖核心内部。v1.6.0 仅修正排行榜的独保侍卫次数与平局胜率口径。 |
| 保皇 Web UI | `src/games/baohuang/ui/` | 房间页、录分、方案、五人选择、历史和排行。RoomPage 接受应用传入的管理插槽；五人限制不下沉到通用房间。 |
| 够级核心与 Web UI | `src/games/gouji/{core,ui,model,backup,history}.ts(x)` | 独立六人计分、组结算、玩家历史、够级备份及录分/分组页面；不导入保皇计分或排行。核心仅依赖自身纯类型。 |
| 掼蛋核心与 Web UI | `src/games/guandan/{core,model,statistics,ui}` | 独立四人两队结果计分；历史规则快照和顺序重算。规则核对见 `docs/guandan-rules.md`。 |
| 多游戏排行榜 | `src/modules/rankings/statistics.ts`、`RankingsPage.tsx`、`rankings.css` | 从保皇有效局与够级有效局/已结算组重算分游戏积分、综合胜率、真实身份次数和固定三人团队胜率；页面通过现有受认证的 `/api/data` 与 `/api/gouji/data` 读取，不新增持久化排行。 |
| 房间管理 | `src/modules/rooms/RoomManagement.tsx` | 名称编辑、删除确认/查询/重试；依赖 RoomManagementApi、房间 DTO、shared，不引用保皇模型或数据导入模块。归档/状态命令仍由 App 编排。 |
| 房间展示 / 恢复 | `src/modules/rooms/RoomCard.tsx`、`presentation.ts`、`pending-delete.ts` | RoomSummary 为名称、类型、状态、时间的展示投影；参与者是任意长度列表。删除待确认信息保留原 sessionStorage 键和校验。 |
| 数据管理 | `src/modules/data-management/DataManagement.tsx`、`backup.ts`、`import-plan.ts` | UI 依赖 DataManagementApi；备份校验、版本引用、差异和恢复计划供前后端调用。纯校验/计划不依赖 UI、HTTP、数据库；当前格式仍是保皇全局快照。 |
| 共享契约 | `src/contracts/{api,backup,import,rooms}.ts`、`client.ts` | 请求、响应、错误正文、备份类型，以及 ApplicationApi/DataManagementApi/RoomManagementApi 能力接口。只有类型，不依赖服务端、React、Fetch。 |
| 应用 API 适配 | `src/data/cloud-store.ts` | 实现契约接口，维护现有 Cookie/CSRF、路径及 JSON；组合快照和备份校验。这里允许依赖业务校验，共用 HTTP 层不依赖业务。 |
| 共用 HTTP / 错误 | `src/shared/api/http.ts`、`errors.ts` | 注入 Fetch，处理网络/JSON/HTTP 错误、同源 Cookie、no-store 和 401 通知；无 Netlify/Supabase/游戏依赖。 |
| 通用 Web UI / 下载 | `src/shared/ui/index.tsx`、`src/shared/browser/download.ts` | Modal、Avatar 等及 JSON 下载；允许 DOM，仅用于 Web。 |
| 共享值校验 / 玩家 | `src/shared/validation.ts`、`src/shared/model/player.ts` | UUID、规范化比较、对象字段检查；保留 BackupError 历史类名和消息。玩家档案不是账户身份。 |
| 旧快照操作 | `src/domain/{types,store}.ts` | Database 是现有全局线协议；创建房间、名单/配置、保存/修订/撤销仍在 store。rules/solo/rankings 转发保皇核心。 |
| 兼容入口 | `src/data/{storage,backup}.ts`、`src/domain/import-plan.ts` | 转发新实现和同一错误类，供现有工具/测试使用。禁止在兼容入口增加第二份逻辑。 |
| 服务端通用路由 | `server/router.ts` | 唯一 API 路由表、未知路径 JSON 响应、可信客户端 IP 上下文；使用 Web Request/Response，不导入 Netlify 类型或平台 SDK。 |
| 服务端 HTTP | `server/{http,import-http,room-http,read-json,errors}.ts` | 输入校验、会话与 CSRF 复核、响应/错误映射；在同一事务内再次复核会话。路由与业务按原错误语义处理。 |
| 服务端业务 | `server/{auth,commands,write-service,import-service,room-management,gouji-service,gouji-http}.ts` | 认证/授权现状、保皇与够级独立命令、并发版本和幂等、导入/删除确认与计划；够级服务使用现有事务边界。未来身份和房间授权在 HTTP 会话复核与业务调用之间接入，尚未实现。 |
| 环境配置 | `server/config.ts` | 延迟读取服务器环境变量；数据库 URL/TLS、访问密码、AUTH_SECRET 和 APP_ORIGIN 集中。继续使用既有错误消息和连接参数，不在模块导入时读取凭据。 |
| PostgreSQL 连接与事务 | `server/postgres/{pool,transaction}.ts` | pg 连接池、BEGIN/COMMIT/ROLLBACK/释放连接、隔离级别和本地超时；不知晓游戏 UI 或 Netlify。 |
| PostgreSQL 业务持久化 | `server/postgres/{scorekeeper,commands,auth,backup,import,rooms}.ts` | 各业务 SQL、快照映射、版本/幂等记录、导入审计及删房函数调用。每个函数使用调用方传入的 DbClient，服务层确定同一原子事务范围。 |
| 服务端兼容入口 | `server/{database,backup,import-database}.ts` | 保留旧导出给现有测试和工具；新服务直接引用 postgres 模块，不在入口重复实现。 |
| 部署适配 | `netlify/functions/api.mts`、`scripts/dev-api.ts` | Netlify 只传可信 context.ip 与原路径配置；本地 Node 入口只负责 IncomingMessage/Web Request 转换、体积限制及响应写回。二者复用 router；本地入口尚非生产部署方案。 |
| SQL 版本 | `supabase/migrations/` | 保皇原 migration 不改写；够级、掼蛋和斗地主各有独立增量迁移。斗地主迁移为 `20261028000100_doudizhu_foundation.sql`。 |

## 依赖方向

```text
main → App → useAppController → ApplicationApi（注入）
         ├→ auth / catalog / baohuang / rooms / data-management UI
         ├→ catalog registry → 可玩保皇、够级元信息（其他预告仅展示）
         ├→ gouji UI → gouji core / GoujiData → CloudStore
         └→ CloudStore → JsonHttpClient → Fetch
                  └→ 快照与备份校验 → 保皇核心
rooms UI → 房间 DTO / RoomManagementApi / shared
data-management UI → DataManagementApi / 导入 DTO / 备份校验 / shared
data-management 纯校验/计划 → 共享类型 / shared 校验 / 保皇核心
Netlify / 本地 Node 适配 → server/router → HTTP handler → 服务端业务
服务端业务 → contracts + 纯校验/计划 + 保皇核心 + server/postgres
server/postgres → pg + PostgreSQL SQL / 现有 migration
gouji service → gouji core + 新增够级表（共用事务与 revision）
guandan service → guandan core + 新增掼蛋表（共用事务与 revision）
doudizhu service → doudizhu core + 新增斗地主表（共用事务与 revision）
server/config → 服务器环境变量（仅按需读取）
contracts → 仅类型（现有 Database → 保皇类型和玩家类型）
baohuang core → 仅核心内部纯 TypeScript
```

核心禁止依赖 React、DOM、存储、Fetch、Node、服务器或部署 SDK。`check:core` 和 `check:contracts` 分别只提供 ES2022 类型环境，不含 DOM/Node；生产构建也执行两项检查。不要建立混合前后端实现的总 barrel。

controller 是 Web 协调器，不是小程序可直接复用的状态库。保留原 hook 顺序、稳定的 onLock setter、busy ref、刷新序号及 pending 请求，避免改变导航、表单、弹窗和确认流程。接口注入支持测试替身或其他客户端；目前只实现 Web CloudStore。

## 下一项：游戏分类 UI 的最小检查范围

先读 `src/modules/game-catalog/registry.ts`、`GameTypeField.tsx`，再读 `src/app/App.tsx`、`src/app/useAppController.ts` 的导航片段、`src/games/baohuang/ui/RoomPage.tsx` 的返回按钮及 `src/styles.css` 的卡片/响应式规则。完整交互和预计文件清单见 [游戏分类 UI 方案](docs/game-catalog-ui-plan.md)。

登录后“房间”先进入游戏分类；保皇和够级卡片分别进入现有保皇流程与够级流程。其他预告游戏不得进入可玩注册、创建房间命令、Database、SQL 或积分统计。保皇旧 `Database` 快照仍只保存保皇房间、方案和局；够级通过独立 `/api/gouji/data` 读取，双方共用玩家 ID、认证、revision 与事务。v1.6.0 排行榜在客户端重算两个数据源；旧 `/api/leaderboard` 维持保皇专属兼容响应，不包含够级数据。

原生 PostgreSQL 的隔离环境、API、事务、权限、登录、积分、历史及备份恢复验证步骤见[兼容性测试计划](docs/native-postgres-compatibility-plan.md)。计划尚未执行；当前 PGlite 结果不能替代原生数据库验收。

## 不变约束与未来接入点

- 新保皇局规则 2；缺少 ruleVersion 的旧快照按规则 1。历史编辑沿用当局名单、规则和方案；自动分、手动改分原因、撤销含义不变。
- 路径、方法、JSON 字段及顺序、状态码、错误消息、Cookie、CSRF、签名、限流、幂等和事务边界不变。共享类型不替代服务端运行时校验。
- `WriteCommandRequest` 是内部执行参数（嵌套 command）；线上 `CommandRequest` 仍是平铺 action/payload，不可混用。ErrorBody 字段可选保留客户端兜底语义，服务端正常错误正文没有减少字段。
- sessionStorage 的键、格式、长度限制，导入前备份要求、删除确认数字和错误类 instanceof 身份不变。
- RoomSummary 仅为展示投影，是否可建房由游戏注册和服务端命令共同决定。保皇 Room/Round/Scheme、旧 Database 快照、原备份格式、五人 SQL 约束和服务端删房统计仍是保皇专属；够级使用独立记录与备份。
- 后续新游戏分别拥有规则、结果结构、人数/角色/名次及 UI；够级已按此原则独立实现。共用房间仅处理生命周期和授权，不让新游戏继承保皇模型，也不提前建立空插件框架。
- ApplicationApi 的 session/login/logout 是认证替换入口，公开 Session 响应不是未来 User/Principal。玩家 ID、CSRF 令牌均不能充当账户 ID。
- 账户、房间归属、访问成员和历史参赛者应分开建模。未来在服务端 HTTP 认证与业务之间加入统一身份及房间授权上下文，数据库查询限定身份/成员范围并落实 RLS；前端隐藏按钮不能代替授权。
- 现有共享密码、全局快照/玩家/模板及全局 revision 尚不支持账户隔离。邀请和房主/成员权限在正式账户阶段实现；退出房间不删除参赛历史，旧共享数据必须明确认领，不能自动归给新账户。
- Web/小程序可共享保皇核心、契约及纯数据校验；网络、凭据、文件、临时存储和页面协调分别适配。更换认证要同步处理服务端会话、Cookie、CSRF 和授权，不能只换 UI。
- 前端与服务端业务不依赖 Netlify SDK，HTTP 契约无平台类型。现有本地 Node 入口复用共用路由，但生产 Node 的 TLS、代理可信 IP、限流、部署监控与运维尚未设计。Supabase 角色、schema 和迁移工具仍需平台迁移前核查；不提前建设多云基础设施。
- 数据库变化继续使用版本化 `supabase/migrations/`，不修改旧 migration。JSON 业务导出不替代数据库级备份；迁移前需隔离恢复演练、角色/RLS/触发器/序列与历史引用校验、统计对账和切换写入方案。

## 推荐检查与分层测试

| 修改范围 | 优先检查 | 首先执行 |
| --- | --- | --- |
| 导航、会话、刷新、重试 | App/controller/client；网络相关再读 CloudStore/http | cloud-storage、api-boundaries；三个浏览器套件 |
| API 契约 | 对应 contracts、CloudStore、对应 handler/service | check:contracts、类型检查、cloud-storage、api-boundaries；业务变化扩展集成测试 |
| 房间列表、名称、删除 | modules/rooms、contracts/rooms；写入再读 server/room-* | room-management、browser-rooms；锁/导航变化加主流程和导入 |
| 导入导出 | data-management、contracts/import/backup；写入再读 server/import-* | import、cloud-storage、browser-import；格式变化完整回归 |
| 保皇规则、计分、排行 | baohuang/core、对应测试 | check:core、domain、baohuang-v2、rankings；类型/快照变化完整回归 |
| 共享 UI、状态、接口 | 目标模块直接依赖及 App 接线 | 全部浏览器、完整回归、类型检查和构建 |
| 路由或 Netlify 入口 | server/router、对应 handler、Netlify 适配；本地入口改动再看 scripts/dev-api | server-boundaries、netlify、server；影响输入/错误时加相关业务集成与浏览器 |
| 会话、并发、幂等业务 | server/auth/write-service/import-service/room-management + 对应 postgres 文件 | server、server-db.integration、import、room-management；再按影响扩大 |
| 数据库连接/事务/SQL | server/config、postgres/pool/transaction 和目标持久化文件；只有 SQL 或映射变更才读 migration | server-boundaries、相关隔离数据库测试；SQL/权限语义变化需隔离的原生 PostgreSQL 验证 |
| 游戏分类/预告页面 | game-catalog、App 导航片段、保皇首页接线、catalog 专用样式；移动导航看 styles.css | game-catalog 单测和 browser-game-catalog；再运行三个现有浏览器套件、完整回归、类型检查及构建 |

小范围示例：`pnpm exec tsx --test tests/cloud-storage.test.ts tests/api-boundaries.test.ts`。不要为小改动连接真实数据库。

正式发布前必须执行：`pnpm test`、`pnpm test:browser:catalog`、`pnpm test:browser`、`pnpm test:browser:import`、`pnpm test:browser:rooms`、`pnpm exec tsc --noEmit`、`pnpm build`。

数据库回归由 `tests/local-database.ts` 创建临时 PGlite 并加载既有 migration，不连接生产；PGlite 不等同于原生 PostgreSQL 部署验证。本阶段仅迁移现有 SQL/事务代码，66 种查询表达式与基准一致；未来若改变 SQL、事务或权限语义，必须在隔离的原生 PostgreSQL 测试，不能用生产数据库。旧 browser-smoke/solo/rankings 依赖历史 localStorage 模式，不当作云端全量回归。后续数据库变更和新功能发布应分别验证并取得授权。
