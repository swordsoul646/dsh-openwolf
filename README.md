<p align="center">
  <strong style="font-size:28px">dsh-openwolf</strong>
</p>

<p align="center">
  <strong>DeepSeek Harness 的第二大脑。</strong>
</p>

<p align="center">
  更好的上下文管理、预索引项目地图、更聪明的 token 利用，<br />
  通过 harness 隐形钩子交付。工作流零改动。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@frankrwu/dsh-openwolf"><img src="https://img.shields.io/npm/v/@frankrwu/dsh-openwolf?color=cb3837&label=npm" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@frankrwu/dsh-openwolf"><img src="https://img.shields.io/npm/dm/@frankrwu/dsh-openwolf?color=2ea44f&label=downloads" alt="npm downloads" /></a>
  <a href="https://github.com/swordsoul646/dsh-openwolf/stargazers"><img src="https://img.shields.io/github/stars/swordsoul646/dsh-openwolf?color=444&label=stars" alt="GitHub stars" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D20.19-2ea44f" alt="Node.js" /></a>
</p>

## 适配版本

> **DeepSeek Harness `^0.4.0-alpha.2`**（`engines.dsh`）· **Node.js `>= 20.19.0`**（`engines.node`）· Windows / macOS / Linux

- 已在 DSH `0.4.0-rc.1` 上验证加载（`wolf_*` 工具、内置技能、`/wolf-cli` 命令卡片与设置表单均正常注册；兼容范围 `^0.4.0-alpha.2` 仍接受 0.4.0 预发布线）。
- **支持门槛从 DSH `0.4.0-alpha.2` 开始。** 工作区级总记忆依赖 alpha.2 才提供的多目录 `workspaceRegistry` 资源 API；0.4.0-alpha.1 及更早宿主（包括 0.3.0-rc.5 与 0.3.x）会被 DSH 按 `engines.dsh` 拒绝加载，本包不维护旧版本兼容分支。
- 运行时宿主包（`peerDependencies`）：`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-skill`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-session` 均 `>= 0.1.0-rc.6`，`@deepseek-ai/cordis` `^4.0.1`，`@deepseek-ai/schemastery` `>= 3.20.0 < 4`。
- 宿主版本以 `package.json` 的 `engines.dsh` 与 `peerDependencies` 为准——插件市场按它们判定兼容性。`@deepseek-ai/dsh-session` 列为 peer，是因为会话格式代际（`SESSION_FORMAT_VERSION`）由它持有：宿主换格式这类破坏必须能在声明层面被发现。

<p align="center">
  <a href="#适配版本"><b>适配版本</b></a> &nbsp;&middot;&nbsp;
  <a href="#快速开始"><b>快速开始</b></a> &nbsp;&middot;&nbsp;
  <a href="#它会创建什么"><b>它会创建什么</b></a> &nbsp;&middot;&nbsp;
  <a href="#初始化与保持新鲜"><b>初始化</b></a> &nbsp;&middot;&nbsp;
  <a href="#仪表盘"><b>仪表盘</b></a> &nbsp;&middot;&nbsp;
  <a href="#命令"><b>命令</b></a> &nbsp;&middot;&nbsp;
  <a href="MAINTAIN.md"><b>维护文档</b></a> &nbsp;&middot;&nbsp;
  <a href="CHANGELOG.md"><b>变更日志</b></a>
</p>

[English](README-en.md) | 中文

> **用语。** 本文中 **dsh-openwolf** 指本工程（npm `@frankrwu/dsh-openwolf`，
> 仓库 `swordsoul646/dsh-openwolf`）；**上游** 指 `hawk2048/dsh-openwolf`（npm
> 包名 `dsh-openwolf` 由它占用）；**openwolf** 指维护在
> [`cytostack/openwolf`](https://github.com/cytostack/openwolf) 的 CLI 工具。
> **dsh-openwolf 只作为 DeepSeek Harness 插件运行，不是 openwolf**（附带
> `dshwolf` 命令用于初始化/索引/诊断），也不与它共享配置或大脑目录；功能设计
> 参考 openwolf 的行为，当前版本不包含 openwolf 的代码，以 MIT 许可发布。
>
> **源流。** 本仓库 fork 自上游 [`hawk2048/dsh-openwolf`](https://github.com/hawk2048/dsh-openwolf)（MIT），
> 已与 [`openwolf`](https://github.com/cytostack/openwolf) 2.5.3 的可移植功能对齐
> （宿主专属项不移植，见 [docs/OPENWOLF-2.5.3-GAP.md](docs/OPENWOLF-2.5.3-GAP.md)）。
>
> **与上游互斥。** 本包（`@frankrwu/dsh-openwolf`）与上游 `dsh-openwolf`
> 不能装进同一个 DSH profile：两者都插入同 id 的 `openwolf` 行、注册同一组
> `wolf_*` 工具、提供同名 `dshwolf` CLI，并共用 `.dshwolf/`。切换前先在 DSH
> （Plugins 页或 `dsh plugin --profile <name> remove <包名>`）卸载另一个。
> `dshwolf harness status` 会标出互斥冲突和旧的重复 `insert` 行。

---

| 不用 dsh-openwolf | 用 dsh-openwolf |
|---|---|
| 模型反复整文件重读（每次 ~2,000 tokens） | 先读一行摘要，或干脆跳过读取 |
| 为找一个函数整文件读取 | 符号级提示给出精确行号，`offset`/`limit` 定向读 |
| 上下文压缩抹掉已做的工作 | PreCompact 快照 + 恢复摘要，工作留在上下文里 |
| 每个会话从冷提示开始 | 预算封顶的会话摘要带上状态文件索引、已填写的 STATUS、top 3 Do-Not-Repeat、协议与 `always: true` 文件 |
| 不知道 token 花在哪 | harness token meter 实测 + 实时本地仪表盘 |

---

## 为什么用 dsh-openwolf？

编码 agent 很强大，但它们是"盲"的。在打开文件之前，agent 不知道文件里有什么；它分不清 50-token 的配置和 2,000-token 的模块；同一会话里重读同一文件而不自知；跨会话忘记你的纠正；上下文窗口压缩时丢失一切。

dsh-openwolf 给 harness 一个修复这一切的第二大脑——灵感来自
[openwolf](https://github.com/cytostack/openwolf)（面向 Claude Code / Codex /
OpenCode 等编程 agent 的命令行工具），作为 **DeepSeek Harness 原生插件**实现
（MIT，当前版本不含 openwolf 的代码）：

- **上下文管理。** 每个会话开始注入一份预算封顶的渐进摘要（状态文件索引、
  已填写的 STATUS、top 3 Do-Not-Repeat、协议与 `always: true` 文件；完整地图
  按需读取）。压缩快照 + 压缩感知恢复意味着上下文压缩不再抹掉
  会话已完成的工作。
- **架构脚手架。** 一份持久、自愈的项目索引为每个文件标注描述、token 估算，
  大文件还索引函数与类及其精确行号。agent 导航你的代码库，而不是重新发现它。
- **Token 利用。** 重复读被拦下，整文件读变成定向切片读，真实用量从 harness
  token meter 实测——你可以验证节省，而不是相信估算。

## 快速开始

两种安装方式，二选一——最终都能获得完整体验。

### 方式 1 —— 装进 harness（推荐）

**最直接的方式。** 一条命令，每个会话获得完整体验（会话摘要、读/写拦截、
工具、技能）：

```bash
dsh plugin --profile web add @frankrwu/dsh-openwolf    # 装进你的 profile
dsh web                                      # 重启（或重启 GUI）
```

就这么简单。**无需初始化、无需配置**：第一个会话里插件扫描一次工作区，此后
保持地图新鲜，在底层默默工作——harness 照常用，没有任何流程改动。

**不想敲命令？让 agent 帮你装。** 把下面这句复制进任意会话（Web GUI 或
headless 都行），agent 会替你安装并重启：

> 帮我把 @frankrwu/dsh-openwolf 装进当前 profile，然后重启让它生效。

agent 会执行 `dsh plugin --profile web add @frankrwu/dsh-openwolf`、重启，然后确认
装好了。（用自己的话表达也可以——agent 理解意图，不挑措辞。）

### 方式 2 —— 独立安装 CLI，再接进 harness

本包也是普通 npm 包：装在任何地方，`dshwolf` CLI 即可独立使用（init /
scan / status / report / dashboard / cron / backups）：

```bash
npm install -g @frankrwu/dsh-openwolf    # 或项目内：npm install --save-dev @frankrwu/dsh-openwolf
dshwolf init . && dshwolf scan .     # 初始化 + 索引当前目录
```

**要在 harness 里也使能**（会话获得工具、会话摘要、读/写拦截——而不只是
CLI），用 DSH 自己的插件管理把包装进某个 profile：

```bash
dsh plugin --profile web add @frankrwu/dsh-openwolf   # DSH 官方入口；GUI 里用 Plugins → Add plugin 也行
dsh web                                               # 重启 harness（或重启 GUI）
dshwolf harness status                                # 只读查询：哪些 profile 已接线
```

> **为什么需要这一步。** CLI 和 harness 插件是同一个 `.dshwolf/` 大脑的两个
> 前端——CLI 初始化的内容（地图、STATUS、memory、buglog、账本）正是 harness
> 读取的内容。但全局 `npm install` 对 harness **不可见**：harness 只解析你
> profile `dependencies` 里声明的包（已实测：profile `node_modules` 解析不到
> 全局副本）。两个前端并存——CLI 给人和 cron 用、插件给会话用，共享同一个
> 大脑。profile 接线由 DSH 自己的插件管理负责（`dsh plugin ...` 或
> Plugins → Add plugin）。

从 git URL 或本地 checkout 安装需要额外的构建授权——见
[从源码安装](docs/INSTALL-FROM-SOURCE.md)。

**装完你能得到什么**（全部开箱即用，无需额外配置）：

| 领域 | 内容 |
|---|---|
| 会话内工具 | `wolf_map` · `wolf_file` · `wolf_refresh` · `wolf_scan` · `wolf_init` · `wolf_status` · `wolf_learn` · `wolf_bug` · `wolf_report` · `wolf_schedule` |
| 自动行为 | 会话开始摘要、重复读警告、符号行号提示、写动作日志、压缩幸存、旧记忆与旧 buglog 自动归档（首轮对话开始检测/结束执行）、STATUS Done 自动归档（wolf_status 写入时）、cerebrum 超限提醒（摘要/wolf_report/status） |
| CLI 命令 | init · scan · scan --check · status · report · bug search · bug archive · cron · register · update · backups · restore · dashboard · daemon |
| 斜杠命令（DSH 内） | `/wolf-cli <args>`：在会话工作区里直接运行 dshwolf CLI，输出只显示在界面、不进模型上下文 |
| 仪表盘 | 实时本地面板：token、上下文健康、anatomy、活动、cron |

每个命令的用途场景见[命令](#命令)；自我维护机制（什么自动初始化、什么保持
新鲜、什么时候才需要手动命令）见[初始化与保持新鲜](#初始化与保持新鲜)。

## 它会创建什么

首次扫描会在工作区创建 `.dshwolf/` 目录（目录名固定，不提供改名选项）：

| 文件 | 用途 |
|------|------|
| `anatomy-index.json` | 持久项目索引：描述、token 估算、内容哈希、符号 |
| `anatomy.md` | 索引的人类可读渲染，自动保持同步 |
| `cerebrum.md` | 学习到的偏好、纠正、Do-Not-Repeat 列表 |
| `memory.md` | 时序动作日志（含 token 估算） |
| `STATUS.md` | 会话交接：一次小读取即可恢复任何会话 |
| `buglog.json` | bug 修复记忆，可搜索，防止重新排查 |
| `token-ledger.json` | 实测 token 用量，按会话与 agent 统计 |
| `hooks/` | 会话状态、扫描状态（git HEAD 钉住）、压缩前快照 |
| `hooks/sessions/` | 每个会话独立的状态文件（范围读、重复读、预算告警） |
| `config.json` | 工作区级配置：按 agent 的摘要预算、状态文件预算、dashboard 端口 |
| `.gitignore` | 仅在首次创建 `.dshwolf/` 时生成，让 brain 默认保持未跟踪；之后用户修改或删除都不会被改回，团队共享时可直接改写/删除它 |
| `OPENWOLF.md` | agent 遵循的操作协议 |
| `cache/` | 可丢弃的派生缓存：Bash 原文、buglog FTS 索引 |
| `archive/` | `memory archive`、旧记忆/旧 buglog 自动归档、STATUS Done 归档移入的文件 |

> **为什么用 `.dshwolf/` 而不是 `.wolf/`？** [openwolf](https://github.com/cytostack/openwolf)
> 命令行工具（面向 Claude Code /
> Codex / OpenCode / Gemini / Cursor 等外部 agent）使用 `.wolf/` 大脑。我们把
> 大脑放在独立的 `.dshwolf/` 目录，意味着两个独立工具可以管理**同一个工作区**
> 而互不覆盖彼此的配置、账本或记忆。从 **openwolf** 迁移：
> `dshwolf import-openwolf`——把 `.wolf/` 的 cerebrum、memory、buglog、
> STATUS 增量合并进 `.dshwolf/`（内容级去重、先备份、幂等），详见
> [命令](#命令)。（文件*格式*遵循 openwolf 行为规范——cerebrum、STATUS、
> buglog、memory——所以一个项目可以选择任一大脑或两者并用。）

## 初始化与保持新鲜

**无需任何手动初始化**——插件在工作区的首次使用时惰性初始化大脑，之后自动
重扫：

- **首次接触**：第一次调用 `wolf_*` 工具，或新会话注入摘要时，即创建
  `.dshwolf/`（含 `.gitignore`）；第一次 `wolf_map` / `wolf_refresh` 扫描工作区。
  不需要单独执行 init。
- **自动刷新**：防抖 watcher 在文件变更时重扫；`write`/`edit` 结果立即
  重分析被改文件，地图和 `anatomy.md` 随你的工作保持新鲜。
- **会话开始摘要**：每个新会话注入预算封顶的渐进摘要（状态文件索引、真正填写的
  STATUS、top 3 Do-Not-Repeat、`always: true` 文件与 OPENWOLF.md 协议内容）；
  STATUS 的 Next phase 另有独立 token 限额，超出截断；扫描新鲜度由 `wolf_scan` 报告。

想要显式控制时，一切都是一条命令（会话内也有对应工具）：

| 你想… | 命令（CLI） | 工具（会话内） |
|---|---|---|
| 立刻从磁盘重建整个索引 | `dshwolf scan` | `wolf_refresh` |
| 校验索引与文件系统一致（CI 友好） | `dshwolf scan --check` | `wolf_scan` |
| 手动初始化 `.dshwolf/`（幂等，很少需要） | `dshwolf init` | `wolf_init` |
| 读写会话交接文档 | `dshwolf status` | `wolf_status` |
| 更新所有已注册项目（先备份） | `dshwolf update` | — |
| 从时间戳备份回滚 `.dshwolf/` | `dshwolf restore` | — |
| 定时无人值守重扫（零 token） | `dshwolf cron add … scan` | `wolf_schedule` |

> **提示**：这些基本都不需要——插件的职责就是让大脑自我维护。只有当你
> 在 harness 之外改了大量文件（例如一次大 `git pull`）想立刻重建地图时，
> 才需要跑 `dshwolf scan`。

## 内置技能

两个技能注册进 harness 技能目录：

- **`wolf-security-audit`** —— 分层审计（依赖 → 秘密 → 注入面 → 授权），
  产出严重度排序报告并写入 `.dshwolf/buglog.json`。
- **`wolf-reframe`** —— 设计大脑。从 13 框架知识库挑选或迁移 UI 框架，或按
  反"AI 味"设计准则审计/修复现有 UI：独特性是验收标准，一眼可辨的 AI 生成
  外观是失败态。

## 仪表盘

```bash
dshwolf daemon start
dshwolf dashboard
```

本地、token 认证的仪表盘：实测 vs 估算 token、上下文健康（扫描新鲜度、钉住的
git HEAD、摘要预算）、会话交接、实时活动、cron 控制、带逐文件符号的 anatomy
浏览器。面板可深链（`/#tokens`）。页面是**实时**的——SSE 流在 brain 文件一变
就重渲染当前面板，流断开时回退 30s 轮询。

在 DSH 里无需启动端口：插件在右侧 side panel 的「开始」指南里提供 **OpenWolf**
标签页，跟随当前会话的工作区显示 Tokens 与上下文健康；数据由 DSH 自身 Web 服务
上的同源 `/openwolf/api/*` 路由提供，复用 DSH 登录态，不再需要单独的 token。
CLI 的 `dshwolf dashboard` / `daemon` 仍然保留，适合终端或外链访问。内嵌标签页
目前提供 Tokens 与上下文健康两块；anatomy / activity / cron / bugs 等面板仍在
CLI 仪表盘里。

## 命令

所有命令都接受可选目录参数（默认当前工作目录）。目标目录必须已存在：除 `dshwolf init`
外，命令遇到不存在的目录会直接报错，不会创建目录（避免把误传的参数当成目录）。按使用场景分组：

**大脑生命周期**

| 命令 | 作用 | 什么时候用 |
|---|---|---|
| `dshwolf init [dir]` | 创建 `.dshwolf/`（幂等）；`--agent <profile>` 只提示对应的 `dsh plugin` 命令，不改 profile | 通常不需要——大脑首次使用时自动初始化 |
| `dshwolf scan [dir]` | 重建项目索引、渲染 `anatomy.md` | 在 harness 之外做了大改动（如 `git pull`）想立刻重建地图 |
| `dshwolf scan --check [dir]` | 校验索引与文件系统一致（size/mtime + git HEAD） | CI 或会话前校验；漂移退出码 1 |
| `dshwolf status [dir]` | 大脑健康：配置、扫描状态、账本、memory/buglog 计数 | "我的大脑健康吗？" |
| `dshwolf report [dir]` | token 账本摘要：各会话实测 vs 估算 | 弄清楚 token 花在哪 |
| `dshwolf usage report [--json]` | 按 agent 汇总实测用量与注入开销 | 查看用量分布 |
| `dshwolf find <query>` / `dshwolf find --file <path>` | 按路径/符号/摘要搜索索引（PageRank 加权），或看单文件摘要与符号签名 | 找文件、找符号、看文件摘要 |
| `dshwolf map [--focus=<terms>] [--budget=N]` | 预算内的聚焦项目总览 | 大仓库快速定位重要文件 |
| `dshwolf bench [dir]` | 本地零模型成本索引基准（全量扫描 + 增量刷新） | 测量扫描/刷新耗时 |
| `dshwolf import-openwolf [dir]` | 把已有 openwolf `.wolf/` 大脑合并进 `.dshwolf/`（cerebrum/memory/buglog/STATUS，内容级去重，`--dry-run`/`--from=<dir>`/`--status=…`） | 从 Claude Code 等带 openwolf 大脑的项目迁移到 dsh-openwolf |

**harness 状态**（只读）

| 命令 | 作用 | 什么时候用 |
|---|---|---|
| `dshwolf harness status` | 列出 DSH profiles，标出接线状态、旧的重复 `insert` 行、与上游 `dsh-openwolf` 的互斥冲突 | "我哪些 profile 已经装了插件？设置为什么保存不了？" |
| `dshwolf harness clean [--write]` | 预览（加 `--write` 则先备份再删除）本包遗留的重复 `openwolf` insert 行 | 设置页报「保存被拒绝」时清理旧配置 |

接线请用 DSH 自己的入口：`dsh plugin --profile <name> add @frankrwu/dsh-openwolf`，
或在 DSH GUI 里 **Plugins → Add plugin**。

**记忆与 bug**

| 命令 | 作用 | 什么时候用 |
|---|---|---|
| `dshwolf bug search <term>` | 搜索 `.dshwolf/buglog.json` | 重新排查可能已修复的问题之前 |
| `dshwolf bug archive [--days=N] [--keep=N] [dir]` | 把超过 N 天且超出最新 M 条的 bug 记录移入 `.dshwolf/archive/buglog-<timestamp>.json`，保留恢复指针（默认 90 天 / 50 条） | buglog 过长时 |
| `dshwolf memory archive [--days=N] [--keep=N] [dir]` | 把超过 N 天的 memory 行移入 `.dshwolf/archive/`，保留最新 M 行（默认 20）并留下恢复指针 | 记忆日志过长时 |
| `dshwolf memory add <section> <entry> [dir]` | 手动追加一条 cerebrum 记忆（`memoryWriteMode: manual` 时用） | 想自己决定记什么 |
| `dshwolf memory bug <error> <fix> [--file=<path>] [dir]` | 手动追加一条 bug 修复记录 | 同上 |
| `dshwolf register [dir]` | 把工作区加进全局项目注册表 | 让 `dshwolf update` 覆盖你所有项目 |
| `dshwolf unregister [dir]` | 从注册表移除 | 清理 |
| `dshwolf update` | 备份 + 重扫所有已注册工作区 | 一次性刷新所有已索引项目 |

**备份**

| 命令 | 作用 | 什么时候用 |
|---|---|---|
| `dshwolf backups [dir]` | 列出时间戳 `.dshwolf/` 备份 | 看有哪些可回滚 |
| `dshwolf restore [dir] [tag]` | 从备份恢复 `.dshwolf/`（默认最新） | 实验搞砸之后 |

**调度与服务**

| 命令 | 作用 | 什么时候用 |
|---|---|---|
| `dshwolf cron add <name> '<expr>' <scan\|check> [dir]` | 定时零 token 任务（cron 语法、`@daily` 等） | 无人值守刷新：如每晚 `scan` |
| `dshwolf cron list [dir]` / `dshwolf cron run <id>` / `dshwolf cron remove <id>` | 管理定时任务 | 查看或手动触发任务 |
| `dshwolf cron enable <id>` / `dshwolf cron disable <id>` | 启用或停用任务 | 临时暂停维护任务 |
| `dshwolf dashboard [dir]` | 前台运行 Web 仪表盘（`--port` / `--token` / `--token-file`） | 实时查看 token / 上下文 / anatomy |
| `dshwolf daemon start [dir]` / `dshwolf daemon stop` | 后台守护：仪表盘 + cron 调度 | 不占用终端地常驻仪表盘与定时任务 |
| `dshwolf daemon status [dir]` | 报告本项目 daemon 是否在运行 | 确认守护进程状态 |

所有命令也以工具形式出现在会话里（`wolf_map`、`wolf_file`、`wolf_refresh`、
`wolf_scan`、`wolf_init`、`wolf_status`、`wolf_learn`、`wolf_bug`、
`wolf_report`、`wolf_schedule`）——模型自己能做这一切，CLI 只是给人、脚本和
cron 用的。

全局项目注册表位于 `$DSH_HOME/data/dsh-openwolf/registry.json`；旧的
`~/.dsh-wolf-registry.json` 会在首次使用时自动迁移。

**在 DSH 里直接运行 CLI**：profile 装好本插件后，在对话输入框里用斜杠命令
`/wolf-cli <args>`，参数字符串原样传给 `dshwolf`，并在当前会话的工作区里执行：

```text
/wolf-cli status
/wolf-cli scan
/wolf-cli find parser --limit=5
/wolf-cli cron add nightly '0 * * * *' scan
/wolf-cli --help
```

输出以可展开的卡片显示在界面里（命令头、成功/失败状态、等宽输出，`stderr` 行
高亮），不进入模型上下文。参数支持单/双引号分组（反斜杠按字面保留，Windows
路径可直接写）。`dashboard` / `serve` 这类常驻命令会被拒绝，请在终端里运行。除
`--help` / `--version` 外，命令遵循插件的工作区开关（`enabled` / `workspaceMode` /
`workspaces` / `workspaceIds`）。

`/wolf-cli` 还可以选择治理目标（独立 `dshwolf` 仍只按目录操作）：

- 默认：当前会话 folder 的 `.dshwolf`。
- `--workspace`：当前会话 workspace 的总记忆；`--workspace=<id>` 指定 workspace。
  只支持 `status`、`memory add` / `memory bug`、`bug search` / `bug archive`；
  `memory archive` 与 `scan` 等索引命令不适用于总记忆。
- `--folder=<path>`：指定 folder 的 `.dshwolf`。
- `--all`：按层遍历所有已启用 workspace 的 folder；加 `--workspace` 则遍历所有
  已启用 workspace 的总记忆。两层要分别跑两条命令。多目标结果按
  `## folder …` / `## workspace …` 分组，单个目标失败不会中断其余目标。

全局选项：`dshwolf --help`（分组帮助）与 `dshwolf --version` 随处可用；裸 `dshwolf`
也打印帮助。子命令组也有自己的帮助——`dshwolf cron --help`、`dshwolf daemon --help`、
`dshwolf bug --help`、`dshwolf harness --help`（或只敲组名）。`wolf` 也可作为
别名使用。

## 配置

所有选项经 schema 校验、默认值合理；**无需配置任何东西**。推荐直接在 DSH 的插件页
里改：**Plugins → `@frankrwu/dsh-openwolf` → 设置** 标签页，所有字段保存后立即
生效，不需要手动编辑 `cordis.patch.yml`。同一份配置也可以在 profile 的
`cordis.patch.yml` 中按行 id（`openwolf`）覆盖：

```yaml
- id: openwolf
  config:
    enabled: true             # 总开关
    workspaceMode: all        # all | only（仅列出的工作区）| except（排除列出的工作区）
    workspaces: []            # 工作区根目录路径（回退用；设置页勾选时会自动写入，支持 ~ 与带引号粘贴）
    workspaceIds: []          # DSH 工作区 ID 列表（优先于路径列表；设置页勾选时与路径一起写入）
    workspaceMemory: auto     # auto（多文件夹时创建总记忆）| always | never
    memoryWriteMode: auto     # auto | approve（写入前确认）| manual（禁止 wolf_learn/wolf_bug 写 cerebrum/buglog）
    memoryAutoArchive: true   # 首轮对话结束自动归档旧 memory 行
    memoryArchiveDays: 30     # 归档阈值（天）
    memoryArchiveKeep: 20     # 至少保留最新行数
    buglogAutoArchive: true   # 首轮对话结束自动归档旧 bug 记录
    buglogArchiveDays: 90     # 归档阈值（天）
    buglogArchiveKeep: 50     # 至少保留最新记录数
    statusAutoArchive: true   # STATUS 超预算时自动归档旧 Done
    statusArchiveKeep: 10     # 保留最新 Done 条数
    cerebrumWarnTokens: 2000  # cerebrum 超限提醒阈值（0=用工作区预算）
    maxMapBytes: 16384        # wolf_map 返回地图文本的上限（字节）
    maxFileBytes: 65536       # 超过此大小的文件只列不读
    maxFiles: 4000            # 每个工作区扫描文件数上限
    watch: true               # 防抖 watcher，文件变更自动重扫
    useGitignore: true        # 遵循根目录 .gitignore
    symbols: true             # 提取顶层符号
    symbolBackend: auto       # auto | regex | lezer（CST 解析）
    sessionDigestBudgetTokens: 1500   # 注入的会话摘要 token 上限
    statusDigestBudgetTokens: 600     # STATUS Next phase 的独立上限（0 = 不额外限制）
    rescanIntervalHours: 6    # 重扫警告前的陈旧窗口
    symbolThresholdTokens: 500        # 超过此 token 数的文件给符号行号提示
    digestEnabled: true       # 会话开始时注入会话摘要
    interceptReads: true      # 重复读警告 + anatomy 提示
    duplicateReadMode: warn   # warn | deny（读取前拦截）| off
    interceptWrites: true     # 动作日志 + 单文件索引刷新
    compactionSurvival: true  # 压缩快照 + 恢复摘要
    skillsEnabled: true       # 注册 wolf-security-audit + wolf-reframe
    reinjectionInterval: 25   # 每 N 次工具调用再注入 top Do-Not-Repeat（0 = 关）
    bashOutputMode: on        # off | suggest | on（test/build 默认仅建议）
    bashOutputThresholdTokens: 2000
    bashOutputMinSavingsRatio: 0.3
    autoRescanMinutes: 0      # 每 N 分钟自动重扫缓存根（0 = 关）
```

### 记忆写入与自动归档

- `memoryWriteMode` 控制模型能不能写长期记忆（只作用于 `wolf_learn` / `wolf_bug` 的 cerebrum/buglog 写入）：
  - `auto`（默认）：模型可随时调用 `wolf_learn` / `wolf_bug` 写入。
  - `approve`：每次写入前弹出 DSH 原生审批，由你确认或拒绝；提示会显示写的是当前 scope 还是工作区总记忆。
  - `manual`：禁止模型调用 `wolf_learn` / `wolf_bug` 写 cerebrum/buglog；由你用 `/wolf-cli memory add <section> <entry>`、`/wolf-cli memory bug <error> <fix>`，或直接编辑 `.dshwolf/cerebrum.md` / `buglog.json` 记录。`wolf_bug` 搜索、`wolf_status` 的 STATUS 交接写入、写文件时的自动动作日志都不受该开关限制；直接编辑文件也无法被插件阻止。
- `memoryAutoArchive`（默认开启）只归档 `memory.md` 的旧动作行：首轮对话开始时只做一次无输出的到期检测，首轮对话结束时执行；把超过 `memoryArchiveDays`（默认 30）天的行移入 `.dshwolf/archive/`，始终保留最新 `memoryArchiveKeep`（默认 20）行，并在 `memory.md` 留恢复指针。如果首轮对话没有正常结束（例如异常退出），下次会话的首轮对话结束时会重试。
- `statusAutoArchive`（默认开启）：`STATUS.md` 超过 `state_budgets['STATUS.md']`（默认 1000 tokens）时，在下一次 `wolf_status` 写入后把超出 `statusArchiveKeep`（默认 10）的旧 `## ✅ Done` 条目移入 `.dshwolf/archive/STATUS-<timestamp>.md`，保留最新 N 条与恢复指针；`## 🚀 Next phase` 和 `## 🧭 Notes` 不动。
- cerebrum 大小检查（静态）：阈值是插件设置 `cerebrumWarnTokens`（默认 2000 tokens；0 = 回退到 `.dshwolf/config.json` 的 `state_budgets['cerebrum.md']`）。超限时新会话摘要加 `## Memory pressure` 提醒模型让你压缩；`wolf_report` 和 `wolf_learn` 使用同一阈值并提示。只提醒，不自动裁剪/改写，压缩交给模型在会话中处理。`/wolf-cli status` 也按当前生效阈值显示 cerebrum 大小（独立运行 `dshwolf status` 仍按工作区 `state_budgets`）。
- `buglog.json` 自动归档（`buglogAutoArchive` 默认开启）：与 memory 一样在首轮对话开始检测、首轮结束时执行；把超过 `buglogArchiveDays`（默认 90）天且超出最新 `buglogArchiveKeep`（默认 50）条的记录原样移入 `.dshwolf/archive/buglog-<timestamp>.json`，在 `buglog.json` 顶层留下 `archives` 恢复指针；归档后 FTS 索引失效，搜索只覆盖 live 记录。也可用 `dshwolf bug archive [--days=N] [--keep=N]` 手动触发。
- `cerebrum.md` 目前没有自动裁剪；超限只提醒，压缩交给模型在会话中处理。

### 工作区生效范围

`enabled` 是总开关；`workspaceMode` 决定插件在哪些工作区生效：

| 模式 | 行为 |
|---|---|
| `all`（默认） | 所有工作区生效 |
| `only` | 仅列表中的工作区生效 |
| `except` | 除列表中的工作区外全部生效 |

列表项来自 DSH 已注册的工作区。插件设置里只有**一个工作区列表**：勾选会同时写入
`workspaceIds`（DSH 工作区 ID）与 `workspaces`（该工作区的文件夹路径）。匹配时优先用
会话解析出的工作区 ID；会话解析不到工作区（例如命令行、headless 会话）时回退到路径
匹配。同一主目录可以被多个工作区共用，ID 才是工作区的唯一标识。

未生效的工作区里：`wolf_*` 工具直接报错，会话摘要、读写拦截、watcher 与自动重扫全部
跳过，也不会创建 `.dshwolf/`。`enabled: false` 则全局关闭。

**工作区生效开关就是信任边界。** 生效的工作区里插件完整注入并工作（包括
`.dshwolf/OPENWOLF.md` 与记忆学习到的内容）；未生效的工作区整体停用，不做“部分
注入”或静默跳过。

### 文件夹级记忆（scope 边界）

每个文件夹都有自己的局部大脑 `<folder>/.dshwolf/`，保存该 scope 的代码地图、扫描状态
与记忆（`STATUS.md`、`cerebrum.md`、`memory.md`、`buglog.json` 等）。任意嵌套子目录里的
`.dshwolf/` 都是 **scope 边界**：父 scope 的扫描不进入该子树，`wolf_map` 会列出被排除的
嵌套 scope，跨 scope 的读/写不会被记入父 scope。

单文件夹工作区只用这一层，没有额外的总记忆。文件夹级配置（`token-ledger.json`、
`cron-tasks.json`、`config.json`）也留在各文件夹的 `.dshwolf/` 里。

### 工作区级总记忆（多文件夹工作区）

这是独立于「生效范围」与「scope 边界」的另一层记忆，只为多文件夹工作区建立：

- `workspaceMemory: auto`（默认）：工作区环境包含两个及以上文件夹时创建；`always`：
  始终创建；`never`：关闭。
- 位置：`$DSH_HOME/data/dsh-openwolf/workspaces/<workspaceId>/`（`STATUS.md`、
  `cerebrum.md`、`buglog.json`、`config.json`；总记忆只创建实际使用的文件，
  不生成 `memory.md` / `OPENWOLF.md` / `cron-tasks.json` / `workspace.json`。其中
  `STATUS.md` / `cerebrum.md` / `buglog.json` **仅收录与跨文件夹相关的内容**，
  单个 folder 的细节留在该 folder 的 `.dshwolf/`）；会话运行时状态在
  `$DSH_HOME/state/dsh-openwolf/workspaces/<workspaceId>/sessions/`；可重建缓存（如
  buglog FTS）在 `$DSH_HOME/cache/dsh-openwolf/workspaces/<workspaceId>/`。
- 会话启动时注入工作区总记忆摘要，再注入当前 scope 的局部摘要；不会默认注入其他
  scope 的内容。
- `wolf_status` / `wolf_learn` / `wolf_bug` 默认读写当前 scope，传
  `target: 'workspace'` 才读写工作区总记忆。
- 单文件夹工作区继续只使用 `<folder>/.dshwolf/`。从 1 个文件夹变为多个时只创建总记忆
  骨架，不自动合并已有文件夹大脑；从多个变回 1 个时总记忆保留（休眠），不自动删除。

`sessionDigestBudgetTokens`、`rescanIntervalHours`、`symbolThresholdTokens` 在
插件设置里配置；`.dshwolf/config.json` 承载按 agent 的 `budgets`、`state_budgets`
与 `dashboard` 配置。

后层可按 `id` 整体覆盖该行，部署方保留自己的默认值。

## 互斥与旧配置清理

`@frankrwu/dsh-openwolf` 与上游 `dsh-openwolf` 互斥，同一个 profile 只能装一个：
两者都是 bundle，都插入 row id `openwolf`，都注册 `wolf_map`、`wolf_file` 等
同名工具，也都提供 `dshwolf` 命令。DSH 插件市场没有“冲突”声明字段，所以本包在
运行时检测到同名工具已被注册时会拒绝加载并报错；`dshwolf harness status` 也会
标出 profile 里同时存在两者的情况。

如果设置页一直提示「保存被拒绝，请检查数值后重试」，常见原因不是数值，而是
profile 的 `cordis.patch.yml` 里残留了旧版安装留下的重复插入：

```yaml
- insert:
    - id: openwolf
      name: '@frankrwu/dsh-openwolf'
```

本包作为 bundle 已经通过自己的 `cordis.patch.yml` 插入 `openwolf` 行，再在
profile 里插入同 id 的行会组合出两条 `openwolf`，DSH 保存设置时校验失败。
运行：

```bash
dshwolf harness status          # 只读诊断：标出重复 insert 行与上游互斥冲突
dshwolf harness clean           # 预览要删除的旧行
dshwolf harness clean --write   # 备份 cordis.patch.yml 后删除
```

`harness clean` 只删除本包的重复 `insert` 行，不会动 `- id: openwolf` 的 config
覆盖块，也不会卸载上游 `dsh-openwolf`；互斥冲突需要自己通过 DSH 卸载一个。

## 限制

- **实测 vs 估算** —— 实测数字来自 harness token meter，精确；启发式估算是
  字符比近似。
- **多 agent 接线 N/A** —— openwolf 会钩 Claude Code/Codex/
  OpenCode/Gemini/Cursor 等外部 agent；dsh-openwolf 只面向 DeepSeek Harness
  （一个大脑服务所有 DSH 会话与子代理），不把这些 agent 当作宿主。
- **cron 引擎自研** —— 每次运行 0 token，有意不接 harness 的模型面向调度器
  （后者每次触发烧一次 LLM 轮次）。
- **dashboard 是零依赖服务器渲染单页**（面板子集），非 React SPA。
- **仅根级 `.gitignore`** —— 暂不支持嵌套 `.gitignore` 与 `git check-ignore`
  的精确语义。
- **读提示随结果到达** —— `tools/post-execute` 把提示附加在结果上下文上；
  `duplicateReadMode: deny` 通过 `tools/pre-execute` 在读取前拦截。
- **导入图是启发式的** —— `find` / `map` 基于 import 解析 + PageRank，不解析
  tsconfig paths、Node package 解析或 Ruby/PHP 导入。
- **buglog FTS** 在 Node 22.5+ 使用 `node:sqlite`，更早的 Node 回退到子串匹配；
  SQLite unicode61 对中文整段分词不理想，无命中时同样回退子串匹配。
- **Bash 治理** 覆盖 `bash` 与 `winbash`（不处理 `pwsh` 语法）；测试/构建输出默认
  只建议不替换，原文只在缓存写入成功后给出指针。
- **摘要注入依赖 agent 生命周期** —— 从持久日志恢复的会话只有已有历史才跳过摘要；
  空白会话（新会话页在首条消息前创建的持久化会话）仍会收到摘要。
- 发现问题？[提交 issue](https://github.com/swordsoul646/dsh-openwolf/issues)。

## 维护与开发

实现原理、上下文管理、项目解剖、Token 实测、安全细节与开发流程见
[MAINTAIN.md](MAINTAIN.md)。与 openwolf 的版本对照见
[docs/VERSION-ALIGNMENT.md](docs/VERSION-ALIGNMENT.md)，与上游的行为差异见
[docs/UPSTREAM-DIFF.md](docs/UPSTREAM-DIFF.md)。

## License

MIT —— 对代码地图/上下文大脑思路的实现，当前版本不含 openwolf（AGPL-3.0）的代码；
OpenWolf 仅作为行为参考。完整许可与上游归属见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 构建。
