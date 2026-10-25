# 同桌 · 桌游计分器

模块职责、依赖边界、代码入口和按改动范围选择测试的说明见 [架构导航](ARCHITECTURE.md)。

当前代码版本为 **v1.3.1**，包含三阶段模块化重构、游戏分类 UI 和删房确认修复；此前三个 Web V0.3 功能已作为 v1.3.0 发布。电脑和平板通过同一个网站使用 Supabase 云端数据。首个云端版本 v1.0.0 在开发期间称 Web V0.2，其首次成功部署的精确提交仍待核实。

公网地址请从 Netlify 站点 `rococo-starburst-fd2827` 的概览页打开。输入共享内测密码后即可使用。其他设备保存记录后，请刷新页面或重新进入房间读取最新数据；当前没有实时同步。

## 各平台的职责

| 平台 | 职责 |
| --- | --- |
| GitHub 私有仓库 | 保存源代码和版本历史；`main` 分支触发自动部署。 |
| Netlify | 托管 React 页面和同源 `/api` 服务端函数。 |
| Supabase（首尔） | 保存玩家、房间、积分方案、对局、历史修订和访问会话。 |

浏览器只访问 Netlify 的 `/api`；数据库连接密码和认证密钥仅配置在服务端环境变量中。云端数据库从零开始，**没有导入 V0.1 的本地测试数据**。代码提交和网站部署不会代替数据库备份。

## 开发与发布

本地开发需要先按 [API 文档](docs/web-v0.2-api.md)配置被 Git 忽略的 `.env.local`；数据库密码和密钥不得写入代码或 Git。

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm test
pnpm build
```

v1.3.1 不增加数据库 migration。发布前执行全部测试后，将开发提交快进到 `main` 并推送，由 Netlify 自动部署；部署后验证页面、未登录 API、登录、房间、积分与历史战绩。此前 v1.3.0 的三条 migration 已按兼容顺序应用，不修改已执行的历史 migration。部署设置见 [Netlify 文档](docs/web-v0.2-netlify.md)，普通保皇规则变更及回退方案见 [规则说明](docs/web-v0.3-baohuang.md)。

第二项功能及其格式兼容、资源限制和恢复边界见 [V0.3 备份导入说明](docs/web-v0.3-backup-import.md)。导入专项测试为 `pnpm test:import` 和 `pnpm test:browser:import`；完整回归还需运行 `pnpm test`、`pnpm test:browser` 和 `pnpm build`。

第三项已结束房间改名、归档、永久删除及安全边界见 [V0.3 房间管理说明](docs/web-v0.3-room-management.md)。专项测试为 `pnpm test:rooms` 和 `pnpm test:browser:rooms`。永久删除没有回收站，代码回退不能恢复已删除数据。

正式版本和后续规划见 [版本记录](docs/versioning.md)与[更新日志](CHANGELOG.md)。v0.1.0 的本地启动、玩法与界面说明保留在 [历史文档](docs/web-v0.1.md)。
