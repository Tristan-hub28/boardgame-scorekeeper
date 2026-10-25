# 第三阶段：服务端与 PostgreSQL 边界

## 基准、分支与范围

- 验收基准 `aa85640`；该提交的祖先包含第一阶段 `f96151b`。独立本地分支：`codex/phase3-server-database-boundaries`。
- 不修改 UI、保皇规则/积分、现有 migration、数据库表、生产数据、认证方式、权限机制或未跟踪的 `outputs/`。
- 未合并 main、推送 GitHub、部署 Netlify 或连接生产数据库。

## 变更文件

| 文件 | 作用 |
| --- | --- |
| `server/router.ts`（新增） | 单一路由表、未知路径 JSON 响应和可信客户端 IP 上下文；不含 Netlify 类型。 |
| `netlify/functions/api.mts` | 保留原 `/api` 路径配置，仅把 Netlify context.ip 传入共用路由。 |
| `scripts/dev-api.ts` | 本地 Node Web Request/Response 适配复用同一路由表；仍保留原有本地体积限制和未知路径处理。 |
| `server/config.ts`（新增） | 延迟读取并集中解析 DATABASE_URL、CA、AUTH_SECRET、APP_ORIGIN 和密码哈希，保留旧错误文字与 TLS 参数。 |
| `server/postgres/pool.ts`、`transaction.ts`（新增） | pg 连接池、事务提交/回滚/释放、预览隔离级别与导入/删房超时。 |
| `server/postgres/scorekeeper.ts`、`backup.ts`、`import.ts`（新增） | 移入原快照读写、备份引用读取、导入 SQL；SQL 和数据映射代码不改语义。 |
| `server/postgres/auth.ts`、`commands.ts`、`rooms.ts`（新增） | 分别集中认证会话/限流、普通写入版本/幂等、删房幂等/数据库函数 SQL。 |
| `server/write-service.ts`（新增） | 普通写入的版本判断、幂等结果、领域命令及快照保存；HTTP handler 保持事务与会话复核。 |
| `server/{auth,http,import-service,room-management,import-http,room-http}.ts` | 通过 PostgreSQL 边界执行原顺序的数据库操作；输入校验、错误码、签名和会话复核不变。 |
| `server/{database,backup,import-database}.ts` | 保留仅转发的旧入口，供现有调用方和测试继续使用。 |
| `tests/server-boundaries.test.ts`（新增） | 共用路由与 Netlify 响应一致、连接配置/TLS、事务隔离与超时顺序。 |
| `ARCHITECTURE.md`、本文 | 更新职责、依赖方向、定位指南和分层测试范围。 |

## 依赖与平台迁移边界

```text
Web / 小程序未来客户端 → 共享 API 契约 → server/router (Web Request/Response)
Netlify 入口 ──────────────┘
本地 Node 入口 ────────────┘
router → HTTP 校验/错误映射 → auth/写入/导入/删房业务 → postgres/* → pg / PostgreSQL
                                        ↘ 保皇核心、纯备份校验及计划
server/config → 服务器环境变量；按调用读取，不在导入时访问凭据
```

- Netlify 适配只保留平台路径注册和可信 IP 映射；本地 Node 入口演示普通 Node 环境复用同一路由，不作为正式生产部署方案。
- 业务服务通过传入的 DbClient 在调用方事务中执行。连接参数与 pg 类型集中在 postgres 模块；仓储按业务拆分，业务层不直接写 SQL。未来换其他 PostgreSQL 托管平台，先检查 config/pool 与部署入口。
- 现有全局 Session 与共享密码不等于未来账户身份。未来账户、房间成员和邀请授权需要在 HTTP 认证到业务调用间引入身份/房间权限上下文，并同步限定 SQL 查询与 RLS。当前只保留可信上下文入口，未实现新权限。
- PostgreSQL 层仍使用现有全局 revision、保皇五人表和 Supabase migration/角色假设；多游戏或账户隔离不能仅改路由或数据库连接配置。

## API、事务与数据兼容性

- 路由、方法、JSON 字段和顺序、状态码、错误正文/响应头、Cookie/CSRF、受信 IP 限流来源以及本地 Node 限额保持不变。
- 普通写入仍在同一事务中复核会话、锁定全局版本、检查请求 ID、执行领域命令、保存快照和幂等结果。请求哈希与历史修订 SQL 未变。
- 导入与删房仍保持原预览隔离级别、写入时的 lock/statement timeout、版本锁、跨操作请求 ID 检查、确认签名、审计和回滚顺序。
- 原有数据库连接解析、CA 优先顺序、服务器名称验证、连接池大小/超时均保留。配置读取是延迟执行，维持测试及本地入口在导入后配置环境的行为。
- 迁移前后的 **66 种不同 SQL 查询表达式**与 `aa85640` 对照一致；SQL/权限语义没有调整，migration、保皇核心和前端代码 diff 为空。

## 验证

| 检查 | 结果 |
| --- | --- |
| `aa85640` 基准完整测试 | 127 / 127 通过 |
| 拆分后的相关服务与数据库测试 | 26 / 26 通过 |
| 最终完整单元及隔离数据库回归 | 130 / 130 通过，无失败或跳过 |
| 主流程、导入、房间三个浏览器套件 | 全部通过，含幂等重试、并发冲突、历史修订、导入恢复和永久删房隔离 |
| 全项目 TypeScript、保皇核心与契约独立检查 | 通过 |
| 生产构建 | 通过；CSS `index-BH5_r-yL.css`、JS `index-qhnd6zek.js` 与第二阶段一致 |
| 路由一致性 | 共用路由与 Netlify 已知/未知路径的状态、正文和安全响应头一致 |
| SQL 静态对照及差异检查 | 66 种 SQL 查询表达式一致，`git diff --check` 通过 |

使用已安装的工具入口执行与 package scripts 等价的命令，本机 pnpm 包装器此前需要不可达的下载/校验服务：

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

数据库回归在临时 PGlite PostgreSQL WASM 实例加载原 migration，并以事务回滚或销毁实例隔离数据。当前环境未发现可直接调用的 Docker、psql 或 PostgreSQL 初始化命令；服务列表读取受系统权限限制。本阶段没有改变 SQL、事务或权限的语义，因此没有对生产或其他数据库发起测试。PGlite 结果不能代替未来 SQL/权限变更所需的隔离原生 PostgreSQL 测试。

## 剩余风险和后续定位

- 原生 PostgreSQL 环境尚未做部署级验证；正式更换平台或修改 SQL/RLS 时需建立隔离实例，检查 schema、角色、事务隔离、约束、触发器、备份恢复和历史对账。
- 本地 Node 适配仅用于开发，生产 Node 服务还需确定反向代理后的可信 IP 传递、TLS、限流、日志与部署健康检查。
- 身份仍是全局共享会话，数据库仍是全局快照与保皇五人存储；账户认领、邀请/成员授权、多游戏路由与存储应按真实功能需求设计，不提前填充空接口。
- 今后处理单一路由先读 `server/router.ts` 与对应 handler；写入问题再读对应业务服务和一个 postgres 模块。连接问题先读 config/pool/transaction；只有 SQL/schema 变化才展开 migration 及完整隔离数据库验证。详见 ARCHITECTURE.md。
