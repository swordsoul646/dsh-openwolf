# openwolf 版本对照

用语：**dsh-openwolf** 指本工程（npm `@frankrwu/dsh-openwolf`，仓库
`swordsoul646/dsh-openwolf`）；**上游** 指 `hawk2048/dsh-openwolf`；
**openwolf** 指维护在 [`cytostack/openwolf`](https://github.com/cytostack/openwolf)
的 CLI 工具。

本表回答：每个 dsh-openwolf 版本对齐到 openwolf 的哪个功能面。

| dsh-openwolf | 发布方 | 对齐的 openwolf | 说明 |
| --- | --- | --- | --- |
| 0.1.0（2026-08-09） | 上游 | 未对齐 | 初始 code-map 版本，尚未按 openwolf 设计对齐 |
| 0.2.0–0.5.0（2026-08-10–13） | 上游 | 2.0.1 | 按 [OPENWOLF-PORT.md](OPENWOLF-PORT.md) 分阶段移植 P0–P3 |
| 0.6.0–0.10.2（2026-08-14–10-08） | 上游 | 2.0.1 | 2.0.1 功能面复刻完成（23/23），之后为优化与 DSH 兼容修复；0.10.2 是本工程 fork 的起点 |
| 0.11.0–0.11.1（2026-12-24–25） | 本工程 | 2.5.3 | 按 [OPENWOLF-2.5.3-GAP.md](OPENWOLF-2.5.3-GAP.md) 完成 P0/P1/P2 可移植项；P3 宿主专属项不移植；0.11.1 无行为变化 |
| 0.12.0（2026-12-25） | 本工程 | 2.5.3 | 新增 profile 旧配置诊断/清理（`dshwolf harness status/clean`）、与上游 `dsh-openwolf` 互斥守卫、冷会话 anatomy 提示修复；openwolf 行为对齐不变 |
| 0.13.0–0.13.1（2026-12-26） | 本工程 | 2.5.3 | 新增工作区级总记忆与 folder scope 边界，固定 `.dshwolf` 目录名；对齐不变 |
| 0.14.0–0.14.2（2026-12-26–27） | 本工程 | 2.5.3 | 记忆治理：memory/STATUS 自动归档、摘要与状态预算、cerebrum 大小提醒；对齐不变 |
| 0.15.0（2026-12-28） | 本工程 | 2.5.3 | buglog 自动归档、`/wolf-cli` 目标选择、自用效果快照工具；对齐不变 |
| 0.16.0（2026-12-29） | 本工程 | 2.5.3 | 节省量记账与 `dsh-token-optimizer` 协同；对齐不变 |
| 0.17.0（2026-12-30） | 本工程 | 2.5.3 | 仪表盘迁入 DSH 右侧面板，移除独立仪表盘/daemon/cron 与 `dshwolf init`；对齐不变 |
| 0.18.0（2026-12-31） | 本工程 | 2.5.3 | 收口与互通：移除自动重扫定时器、`dshwolf harness` 与项目注册表命令，设置页自动修复旧 `insert` 行，新增 `export-openwolf` 与面板「重新扫描」；对齐不变 |

## 说明

- openwolf 的中间版本（2.0.3、2.0.4、2.4.1、2.5.0–2.5.2 等）没有逐一对应的
  dsh-openwolf 发布；这些版本的变化合并进 0.11.0 的 2.5.3 对齐。
- 0.1.0–0.10.2 是 fork 前由上游发布的版本线；本工程从 0.11.0 开始发布。
  对齐基线：上游 `2a9afef`（2026-10-08，`v0.10.2`）。
- 2.0.1 复刻完成的判据见 [REPLICATION-REVIEW.md](REPLICATION-REVIEW.md) 与
  [CHANGELOG.md](../CHANGELOG.md) 0.8.0；2.5.3 对齐范围见
  [OPENWOLF-2.5.3-GAP.md](OPENWOLF-2.5.3-GAP.md) 的「实施状态」。
- “对齐”指可移植行为；宿主专属项（Claude Code/Codex/OpenCode/Gemini/Cursor/
  Antigravity 接口、后台运行时更新等）不移植，见 GAP 的 P3 一节。
- 本工程与上游的行为差异另见 [UPSTREAM-DIFF.md](UPSTREAM-DIFF.md)。
- 已停止主动迭代：Bash/`winbash` 输出治理与节省量计量（`saved_tokens` 等）保留
  现状，仅随 openwolf 上游对应变化同步；范围决定见 [MAINTAIN.md](../MAINTAIN.md)
  的「冻结项」。
