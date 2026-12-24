# OpenWolf 2.0.1 → 2.5.3 变化与 dsh-openwolf 适配评估

- 日期：2026-12-24
- 对比对象：`openwolf@2.0.1` 与 `openwolf@2.5.3` 的 npm tarball（`CHANGELOG.md`、`README.md`、包结构与源码行为）
- dsh-openwolf 基线：v0.10.2，加上本轮 DSH 0.4 兼容性、`#1/#2/#3/#4` 修复
- 许可：参考实现为 AGPL-3.0；本评估只读取行为与文档，不复制代码，不引入依赖

## 结论

评估时，`dsh-openwolf` 基本停留在 **OpenWolf v2.0.1 的功能面**（2.0.2 至 2.5.3 的版本变化未移植）；实施结果见下方「实施状态」，P0/P1/P2 的适用项已完成。

2.0.1 → 2.5.3 的主线是六件事：

1. **可靠性与并发**：会话状态隔离、锁内读改写、索引部分结果保留、配置迁移容错（2.0.4 / 2.2.0 / 2.5.1 / 2.5.2）。
2. **上下文质量**：渐进披露 digest、规则再注入、状态文件预算、自读治理（2.4.0）。
3. **测量可信度**：注入开销记账、transcript 校验、缓存失效归因、按位置计费、模型成本（2.1.0 / 2.2.0 / 2.5.0）。
4. **Bash 通道治理**：输出压缩、原文缓存、Bash 读去重（2.3.0 / 2.5.1）。
5. **索引能力**：tree-sitter、导入图 PageRank、`find` / `map`、Merkle 新鲜度、排除规则（2.1.0 / 2.4.0）。
6. **跨 agent 协作**：handover 包、检查点、归档、后台运行时更新、受保护记忆审批（2.5.2 / 2.5.3）。多数是 Claude Code / Codex / OpenCode 宿主侧能力，对 DSH 不直接适用。

建议：**先做 P0 可靠性与正确性修复，再做 P1 上下文质量/测量，P2 能力扩展按 DSH seam 验证后再投入；P3 宿主专属不移植。**

## 实施状态（2026-12-24 更新）

已按上述顺序完成 dsh-openwolf 侧的可移植能力：

- **P0**：配置深合并与旧配置容错；按 session id 隔离会话状态、锁内 `updateSession`、旧文件兼容与 7 天清理；ranged read 识别、mtime 失效、写入清除读记录、`duplicateReadMode` warn/deny/off（deny 走 `tools/pre-execute`）；buglog 裸数组/缺字段归一化；默认扫描排除、pyvenv.cfg 检测、部分扫描合并保留与 `scanState.partial`、路径包含 realpath 检查；daemon PID 归属校验与已有 token 文件 0600 回正。
- **P1**：渐进披露 digest（状态文件索引、真正填写的 STATUS、top 3 Do-Not-Repeat、frontmatter `always`）；OPENWOLF.md 直接注入（无 protected trust store 门控）；规则再注入（`reinjectionInterval`）、STATUS/cerebrum 预算告警、`.dshwolf` 自读治理；ledger 按来源注入记账；wolf_report/CLI/Dashboard 注入开销比；Dashboard context-health、sessions SSE、`wolf-handoff` 技能。
- **P2**：导入图解析与 PageRank、`find`/`find --file`、`map --focus --budget`、内容 hash/Merkle 根与 freshness helpers（索引持久化 hash/imports/rootHash）；`node:sqlite` FTS5 buglog 搜索与回退；Bash/`winbash` 输出治理与原文缓存；符号签名；CLI `find`/`map`/`usage report`/`memory archive`/`bench`/`cron enable-disable`/`daemon status`。

仍未移植或保持差异：

- P3 宿主专属项（Claude/Codex/OpenCode/Gemini/Cursor hook 文件、Claude auto-memory 镜像、OpenCode V2、Windows PM2/shim、后台运行时自动更新、受保护记忆审批/管理员部署）。
- Claude/Codex transcript 的 `handoff list/search`、跨 agent 任务检查点与证据搜索（DSH 会话模型不同，未直接移植；已提供 `wolf-handoff` 技能用于 STATUS.md）。
- 付费模型 A/B `bench`（改为本地零模型成本的全量扫描/增量刷新基准）；`self-update` 由 DSH plugin manager 承担。
- 导入解析是启发式（无 tsconfig paths / Node package 解析 / Ruby、PHP imports）；buglog FTS 的 unicode61 对 CJK 依赖子串回退；Bash 治理不处理 PowerShell 语法；test/build 输出默认仅建议。

## 2.0.2 – 2.5.3 变更要点

| 版本 | 主要变化 |
|---|---|
| 2.0.2 | Antigravity 适配器（仅 AGENTS.md 上下文）；文档全面刷新 |
| 2.0.4 | 修复提示真正到达模型（additionalContext）；End-of-turn 提醒队列；token ledger 幂等、会话上限与修复迁移；读跟踪字段修复；诚实 savings；新增 `reads.duplicate_mode`（warn/deny/off）；anatomy 手写内容保护；Windows hook 修复；cron enable/disable、daemon status；大量解析/并发/CLI 修复 |
| 2.0.5 | 配置深合并默认值；warned/blocked 计数拆分；Dashboard 不再显示误导性 0 |
| 2.1.0 | 项目级 transcript 用量、注入开销记账、A/B benchmark；tree-sitter 8 语言与签名骨架；导入图 PageRank；`find`；buglog SQLite FTS；Bash 输出过滤；context-health API；`/handoff`；cerebrum 同步 Claude auto-memory |
| 2.2.0 | hook 健康心跳/自检；transcript 校验测量；缓存失效归因；位置加权成本；按 session id 分文件状态；ranged read 不算重复；编辑警告每文件每会话一次；移除 anatomy staleness banner 与未填写的 STATUS 注入 |
| 2.3.0 | Bash 输出 governor（族感知压缩 + 原文缓存 + `updatedToolOutput`）；重写点计量；Bash 单文件读去重（cat/head/tail/sed）；pre-Bash 过滤豁免规则 |
| 2.4.0 | 渐进披露 digest（约 400 tok，索引而非全文）；每 N 批工具再注入规则；compaction 路径规则恢复；cerebrum/STATUS 文件预算；`.wolf` 自读治理；`find --file`；`map --focus --budget`；Merkle 新鲜度；索引卫生排除；frontmatter / `.wolf/.gitignore` 分工；`bench` |
| 2.4.1 | anatomy 默认排除 agent 配置目录（.claude、.codex、.opencode、.gemini、.cursor） |
| 2.5.0 | Dashboard 成本、开销比、Bash governor 分族统计、白话面板；移除 AI cron（`ai_task`、`use_claude_p`、Insights、suggestions.json）；Windows hook 绝对路径；buglog 多形态归一化；Dashboard 错误边界；`detectAgent` 修复 |
| 2.5.1 | 16 项缺陷修复：daemon stop 归属校验、token 文件权限回正、读跟踪越界、Codex hooks.json 容错、并发事务/会话/注册表/账本/cron 锁、Bash 原文缺失校验、anatomy 部分写、未知 cron id、扫描双读、排除规则；锁退避优化 |
| 2.5.2 | Claude/Codex handover 包与任务检查点、transcript 恢复、证据搜索；活动回执；后台兼容运行时更新；受保护记忆审批；并发 journal；陈旧记忆归档；用量去重与定价；Windows 路径修复 |
| 2.5.3 | OpenCode V2 适配；仅注入变化的任务事实；anatomy 可选；移除配额式记账提示；SessionStart 15s；依赖检查缓存；清理移出阻塞路径；归档退役 AI cron；技能更新（reframe 自包含）；可选任务复盘提示；Dashboard 重组与浅色模式；贡献者审计 |

## 对 dsh-openwolf 的适配判断

### P0 · 可靠性与正确性（建议先做）

| 变化 | dsh-openwolf 现状 | 判断 |
|---|---|---|
| 配置默认值深合并（2.0.5） | `readConfig()` 直接 `readJSON`，不把 `DEFAULT_CONFIG` 合并进旧配置 | 需补；旧 `.dshwolf/config.json` 缺新字段时会依赖调用点兜底 |
| 会话隔离（2.0.4 / 2.2.0 / 2.5.1） | 所有会话共用一个 `.dshwolf/hooks/_session.json`；并发会话会互相覆盖 | 高优先级；改为按 session id 分文件 + 锁内读改写 |
| 读跟踪（2.0.4 / 2.2.0） | 不区分 `offset`/`limit` 范围读；写入后未清除 `files_read`；只有 `interceptReads` 布尔开关，无 warn/deny/off | 高优先级；补 ranged read、写后失效、duplicate mode |
| buglog 容错（2.5.0） | `readBuglog()` 直接按 `{version,bugs}` 对象解析；未归一化裸数组/缺字段形态 | 需补；否则手写 buglog 会静默得到 `bugs=undefined` |
| 索引卫生与部分扫描（2.4.0 / 2.4.1 / 2.5.1 / 2.5.2） | 默认 ignore 有基础目录；缺少 lockfile/缓存/agent 配置目录/`pyvenv.cfg` 检测；`writeAnatomyIndex(map)` 整体覆盖，未保留部分扫描前的条目 | 需补；与 `maxFiles`/截断扫描组合时风险更明显 |
| daemon / token 安全（2.5.1） | `daemon stop` 只读 `.dshwolf/daemon.pid` 后直接 `process.kill`，未校验 PID 归属；已有 token 文件仅在新建时 `chmod 0600` | 需补；防止误杀与权限残留 |
| End-of-turn 提醒 / SessionEnd 摘要（2.0.4） | 写拦截逐次写 `memory.md`；未做 session-end 汇总；`edit_counts` 未见每文件每会话一次的上限 | 适配 DSH 后补 |
| 读跟踪越界 / 路径包含（2.5.1） | `resolveInside` 用词法前缀判断；未见 `path.relative` + realpath fallback | 需核对并补 |
| anatomy 手写保护（2.0.4 / 2.5.1） | 已有内容 hash 吸收机制；需再核对 preamble/CRLF/部分写场景 | 部分已实现 |
| 扫描双读（2.5.1） | `analyzeFile` 已一次读取并复用文本 | 已避免 |
| token ledger 幂等/上限（2.0.4） | 已按 `session_id` upsert，并有行数上限 | 已实现 |
| hook 心跳/自检（2.2.0） | 无 | 可选；DSH 没有安装 hook 文件的概念，可映射为事件处理器健康日志 |

### P1 · 上下文质量与测量

| 变化 | dsh-openwolf 现状 | 判断 |
|---|---|---|
| 渐进披露 digest（2.4.0） | 当前注入完整 STATUS、最近 10 条 Do-Not-Repeat、最近 5 个 bug、anatomy 指针与 staleness 警告 | 未移植；改造成“状态文件索引 + top 3 规则 + 真正填写的 STATUS” |
| 移除 staleness banner / 未填写 STATUS（2.2.0） | 仍注入 staleness 警告；未见占位 STATUS 过滤 | 未移植 |
| 每 N 批工具再注入规则（2.4.0） | 无 | 未移植；需用 DSH 工具批事件计数 |
| cerebrum/STATUS 预算、`.dshwolf` 自读治理、frontmatter（2.4.0） | 无 | 未移植；当前读提示反而跳过 `.dshwolf/` 内文件 |
| compaction 路径规则恢复（2.4.0） | 只恢复已修改文件列表 + memory 指针 | 部分 |
| 注入开销记账（2.1.0） | ledger 只有 session 级 measured/estimated；无按来源的注入开销 | 未移植；适合 DSH，可直接做 |
| 项目级用量 / transcript 校验 / 缓存归因（2.1.0 / 2.2.0 / 2.5.2） | 通过 `ctx.tokenMeter` 记录当前会话真实用量；无项目级 transcript 扫描、无缓存失效归因 | 部分；DSH 可用 token meter，但归因需另找数据源 |
| 位置加权成本 / Dashboard 成本与开销比（2.5.0） | Dashboard 仅展示 measured/estimated、健康度、anatomy、handoff、activity、cron、bugs | 视范围补；需要模型价格表与用量来源 |
| 记忆归档、handover 包、任务检查点、任务复盘提示（2.5.2 / 2.5.3） | 只有 `STATUS.md` 与 `wolf_status` 工具 | DSH 可另立需求；Claude/Codex 实现细节不直接适用 |

### P2 · 能力扩展

| 变化 | dsh-openwolf 现状 | 判断 |
|---|---|---|
| tree-sitter 8 语言 + 签名骨架（2.1.0） | 用 lezer 支持 TS/JS/Python/Go/Rust/Java；无 Ruby/PHP/TSX 与签名骨架 | 未移植；可先扩 lezer 语言，再评估签名骨架 |
| 导入图 PageRank、`map --focus --budget`（2.1.0 / 2.4.0） | 无导入图、无 `map` 命令 | 未移植 |
| `find` / `find --file`（2.1.0 / 2.4.0） | CLI 与工具列表均无 | 未移植 |
| Merkle 新 freshness（2.4.0） | `wolf_scan` 基于 size/mtime + git HEAD；无根哈希 stat sweep | 未移植；可作为扫描优化 |
| buglog SQLite FTS（2.1.0） | `bug search` 为简单匹配；未使用 `node:sqlite` | 未移植；`dsh-openwolf` engines 为 Node >=20.19，而 `node:sqlite` 需 Node 22.5+，必须保留回退 |
| Bash 输出 governor / Bash 读去重 / pre-Bash 过滤（2.1.0 / 2.3.0） | 无 Bash 通道治理 | 未移植；需先验证 DSH `tools/post-execute` 能否替换工具输出（`updatedToolOutput` 的等价 seam） |
| 单文件 `find --file`、`usage report`、`handoff list/search`、`memory archive`、`bench`、`self-update`、`cron enable/disable`、`daemon status`（2.1–2.5） | CLI 只有 init/scan/scan --check/status/report/bug search/cron add-list-run-remove/dashboard/daemon start-stop/register/unregister/update/backups/restore/harness/import-openwolf | 部分未移植；`bench` 已有 `test/bench.mjs` 雏形 |
| `context-health` API、Dashboard 新面板、错误边界、成本/覆盖度（2.1.0 / 2.5.0 / 2.5.3） | Dashboard 为单页零依赖服务器页面，有基础面板与刷新 | 部分；新面板与数据需要先扩展数据模型 |
| `/handoff` 技能与 reframe 自包含更新（2.1.0 / 2.5.3） | 有 `wolf-security-audit`、`wolf-reframe`；无 handoff 技能 | 未移植；reframe 内容需同步新版 |

### P3 · 不适用或由 DSH 层承担

- **多 agent 适配器**：Claude Code / Codex CLI / OpenCode / Gemini / Cursor / Antigravity / Grok 的 hook/plugin/rules 安装与 `detectAgent()`；DSH 本身是 agent 平台，只需一个 brain。
- **OpenCode V2 与 Windows PM2/OpenCode shim**：宿主专属。
- **Windows hook 路径/绝对路径修复**：DSH 不生成 Claude/Codex hook 文件；但路径包含检查与索引排除仍有参考价值。
- **Claude auto-memory 镜像、Claude status-line 回执、Codex 恢复提示**：宿主专属。
- **后台运行时自动更新、`self-update`、受保护记忆审批/管理员 provisioning**：DSH 由 plugin manager / profile / DSH 权限模型承担；如需记忆审批需另做设计。
- **Claude/Codex handover 导入与 transcript 恢复**：依赖宿主会话记录格式，DSH 会话存储不同，不能直接移植。
- **AI cron 移除（2.5.0）**：`dsh-openwolf` 的 cron 动作只有 `scan`/`check`，本就没有 AI 调用，已对齐。
- **additionalContext 通道修复（2.0.4）**：DSH 已通过 `tools/post-execute` 的 `additionalContexts` 传递，非问题。

## 建议实施顺序

1. **P0 可靠性**：配置深合并 → session 文件隔离 → ranged read / duplicate mode / 写后清除 → buglog 归一化 → 索引卫生与部分扫描保留 → daemon PID/ token 权限 → 路径包含 realpath。
2. **P1 上下文质量**：渐进披露 digest → 移除 staleness/占位 STATUS → 再注入节律 → 状态文件预算与自读治理 → 注入开销记账 → Dashboard 成本/开销比。
3. **P2 能力**：在验证 DSH seam 后做 `find`/`map`、导入图与 Merkle、Bash governor、buglog FTS（带 Node 20 回退）、扩展语言、CLI/面板/技能更新。
4. **P3 明确不移植**：宿主专属适配器与运行时管理；如需要 handover/任务检查点，按 DSH 会话模型另做设计。

## 许可证

参考实现 `openwolf` 为 AGPL-3.0；`dsh-openwolf` 保持 MIT。以上均为行为差异分析，不复制参考代码，也不新增对 `openwolf` 包的依赖。
