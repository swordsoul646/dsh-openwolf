# 本工程与上游的行为差异

对比基线：上游 `hawk2048/dsh-openwolf` `master` = `v0.10.2`
（commit `2a9afef`，2026-10-08）。本工程：dsh-openwolf 0.18.0，fork 自该基线。

用语：**dsh-openwolf** 指本工程；**上游** 指 `hawk2048/dsh-openwolf`；
**openwolf** 指 `cytostack/openwolf` 的 CLI 工具。

完整变更见 [CHANGELOG.md](../CHANGELOG.md) 的 0.11.0 至 0.18.0。本表只列用户可
观察的行为差异。

## 1. 安装与宿主契约

| 项 | 上游 0.10.2 | 本工程 0.18.0 |
| --- | --- | --- |
| npm 包名 | `dsh-openwolf` | `@frankrwu/dsh-openwolf` |
| `cordis.patch.yml` 行 `name` | `dsh-openwolf` | `@frankrwu/dsh-openwolf` |
| `engines.dsh` | `>=0.1.0-rc.6 <0.3.0` | `^0.4.0-alpha.2` |
| 会话摘要触发事件 | `agent/session-start` | `agent/created`，保留 `agent/session-start` 兼容路径 |
| 配置界面 | profile 的 `cordis.patch.yml` 与 `.dshwolf/config.json` | 以上 + DSH 插件设置页（配置字段 `.volatile()`，保存即生效） |
| 同时安装 | 若干旧版 profile 仍带重复 `insert` 行 | 与上游互斥：同 row id `openwolf`、同 9 个 `wolf_*` 工具、同 CLI；插件启动检测同名工具并拒绝加载。设置页保存被拒时自动检测并清理本包旧 `insert` 行（备份后） |

已接旧包名的 profile 需要执行
`dsh plugin --profile <name> add @frankrwu/dsh-openwolf` 才能换到本工程。

## 2. 指令文件（AGENTS.md）

| 项 | 上游 | 本工程 |
| --- | --- | --- |
| `AGENTS.md` | 默认写入受管地图块（`injectAgentsMd: true`；`agentsMdFile` 可改为 `CLAUDE.md` 等） | 不读取也不写入；`injectAgentsMd` / `agentsMdFile` 配置已移除；已有的 `AGENTS.md` 保持原样 |
| 自动注入通道 | AGENTS.md 地图块 + 会话摘要 | 只有会话摘要（协议与状态）；完整地图在 `.dshwolf/anatomy.md` 与 `wolf_map` |

## 3. 会话摘要与上下文

| 项 | 上游 | 本工程 |
| --- | --- | --- |
| 摘要内容 | 四来源：STATUS 🚀 → Do-Not-Repeat 末 10 条 → 最近 5 个 bug → anatomy 指针 | 渐进披露：状态文件索引、真正填写的 STATUS 下一阶段、top 3 Do-Not-Repeat、`OPENWOLF.md` 协议正文、frontmatter `always: true` 文件 |
| 陈旧警告 | 摘要内注入 git HEAD 陈旧警告 | 不注入陈旧横幅；由 `wolf_scan` 与仪表盘报告 |
| 摘要预算 | `sessionDigestBudgetTokens` 可被 `.dshwolf/config.json` 的旧键覆盖 | 只在插件设置里维护；`.dshwolf/config.json` 的 `budgets` 仍按 agent 覆盖 |
| 规则再注入 | 无 | 每 `reinjectionInterval` 次工具调用再注入 top 3 Do-Not-Repeat（0 = 关） |

与摘要相关的 2.5.3 对齐项还包括：状态文件预算、`.dshwolf` 自读治理、按来源的
注入开销记账与 dashboard 开销比、`wolf-handoff` 技能。

## 4. 工作区与信任边界

- 上游只有 `brainEnabled` 开关，插件对所有工作区生效。
- 本工程保留 `brainEnabled`，并新增 `enabled` 总开关与 `workspaceMode`
  （`all` / `only` / `except`）+ `workspaces`：范围外的工作区不运行、不创建
  `.dshwolf/`、不做部分注入。
- 工作区开关即信任边界；不使用 openwolf 在 win32 上恒为 false 的受保护
  runtime/ACL 门控。
- 本工程首次创建 `.dshwolf/` 时自动写 `.dshwolf/.gitignore`；上游不写。

## 5. CLI 与 profile 接线

- 上游：`dshwolf init --agent <profile|all>` 与 `dshwolf harness add <profile>`
  会改写 profile（`dependencies` + bundle 行）并运行安装。
- 本工程：`dshwolf harness add`、`dshwolf init` 与 `dshwolf harness` 指令族
  均已移除；接线由 DSH 自己的插件管理完成，旧版残留的重复 `insert` 行在
  设置页保存被拒时由插件自动检测、备份并清理。
- 本工程还移除了独立仪表盘与定时任务（`dshwolf dashboard` / `serve` /
  `daemon`、`dshwolf cron`、`wolf_schedule` 工具、`config.json` 的 `dashboard`
  块）；仪表盘数据改由 DSH 右侧面板通过 DSH 自身 Web 服务上的同源
  `/openwolf/api/*` 路由读取，沿用 DSH 登录态，不需要额外端口或 token。
- 本工程新增 `dshwolf export-openwolf`：把 `.dshwolf/` 的 cerebrum、buglog、
  STATUS 静态回写到 `.wolf/`（只追加缺失条目、写前备份、upsert 受管标记块），
  供 OpenWolf/Claude Code 等 agent 读取；上游没有此命令。

## 6. 配置来源收口

`sessionDigestBudgetTokens`、`rescanIntervalHours`、`symbolThresholdTokens`
只在插件设置里维护；`.dshwolf/config.json` 中这三个旧键不再读取（按 agent 的
`budgets` 与 `state_budgets` 仍保留）。

## 7. openwolf 2.5.3 对齐带来的行为变化

上游停留在 openwolf 2.0.1 的功能面；本工程按
[OPENWOLF-2.5.3-GAP.md](OPENWOLF-2.5.3-GAP.md) 补齐 P0/P1/P2 可移植项：

- **可靠性**：配置默认值深合并、按 session 隔离的状态文件与锁内更新、范围读
  识别、`duplicateReadMode`（`warn`/`deny`/`off`，`deny` 用
  `tools/pre-execute`）、buglog 形态归一化、更全的扫描排除、部分扫描索引保留、
  realpath 路径包含检查。
- **上下文质量**：见第 3 节。
- **能力**：导入图 PageRank、`find` / `find --file`、`map --focus --budget`、
  Merkle 新鲜度辅助、SQLite FTS buglog 搜索与回退、Bash/`winbash` 输出治理与
  原文缓存、符号签名、`wolf-handoff` 技能，以及 `find`、`map`、
  `usage report`、`memory archive`、`bench` CLI 命令。

## 8. 相对上游的修复

- **DSH 0.4 的会话摘要**：上游只监听已不再触发的 `agent/session-start`；
  本工程同时监听 `agent/created`，摘要恢复正常注入。
- **非 ASCII 文件大小漂移（#1/#3）**：按磁盘字节数记录 size，token 估算用
  UTF-8 字节长度；上游按 UTF-16 字符数记录。
- **dashboard 客户端脚本（#2）**：模板字符串里的转义序列保持在输出中。
- **`wolf_scan` 冷启动（#4）**：无内存缓存时读取 `.dshwolf/anatomy-index.json`
  验证，而不是报 "no index cached"。
- **设置页的摘要预算生效**：插件设置里的 `sessionDigestBudgetTokens` 真正
  驱动摘要预算。

## 9. 未变的部分

- 工具名（`wolf_map`、`wolf_file`、`wolf_refresh`、`wolf_scan`、`wolf_init`、
  `wolf_status`、`wolf_learn`、`wolf_bug`、`wolf_report`）与 `.dshwolf/` 大脑
  布局保持兼容（`wolf_schedule` 随 cron 在 0.17.0 移除）。
- 0.11.1 只有发布自动化与构建日志变化，无运行时行为变化；0.12.0 新增 harness
  诊断/清理、上游互斥守卫与冷会话 anatomy 提示修复；0.17.0 移除独立仪表盘、
  daemon、cron 与 `dshwolf init`，仪表盘迁入 DSH 右侧面板；0.18.0 移除自动重扫
  定时器与项目注册表命令，设置页可自动修复旧 `insert` 行，并新增
  `dshwolf export-openwolf` 与面板「重新扫描」按钮。
