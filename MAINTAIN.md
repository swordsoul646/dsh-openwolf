# 维护指南（MAINTAIN）

面向维护者与贡献者。安装与用法见 [README.md](README.md)。

用语：**dsh-openwolf** 指本工程（npm `@frankrwu/dsh-openwolf`，仓库
`swordsoul646/dsh-openwolf`）；**上游** 指 `hawk2048/dsh-openwolf`；
**openwolf** 指维护在 [`cytostack/openwolf`](https://github.com/cytostack/openwolf)
的 CLI 工具。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [README.md](README.md) | 安装、用法、命令、配置 |
| [docs/VERSION-ALIGNMENT.md](docs/VERSION-ALIGNMENT.md) | 与 openwolf 的版本对照表 |
| [docs/UPSTREAM-DIFF.md](docs/UPSTREAM-DIFF.md) | 本工程与上游的行为差异 |
| [docs/OPENWOLF-2.5.3-GAP.md](docs/OPENWOLF-2.5.3-GAP.md) | openwolf 2.0.1 → 2.5.3 变化与适配状态 |
| [docs/SELF-USE-EVIDENCE.md](docs/SELF-USE-EVIDENCE.md) | 已归档的旧代理口径历史快照（不再更新） |
| [docs/OPENWOLF-PORT.md](docs/OPENWOLF-PORT.md) | v0.2 移植计划（历史快照） |
| [docs/REPLICATION-REVIEW.md](docs/REPLICATION-REVIEW.md) | 复刻复盘（历史） |
| [docs/ROADMAP.md](docs/ROADMAP.md) | v0.2 路线图（历史提案） |
| [docs/INSTALL-FROM-SOURCE.md](docs/INSTALL-FROM-SOURCE.md) | 从源码/本地 checkout 安装 |
| [docs/RELEASING.md](docs/RELEASING.md) | 发版流程（tag 触发的 npm trusted publishing） |
| [CHANGELOG.md](CHANGELOG.md) | 版本记录 |

## 冻结项（停止主动迭代）

以下功能保留现有实现与默认行为，不再主动迭代（不新增、不增强）；仅当 openwolf
上游之后出现对应变化时同步。冻结不等于删除或改默认值。其余核心功能（预索引、
anatomy 提示、重复读拦截、会话摘要、STATUS/cerebrum/buglog、handoff）继续正常
迭代。

| 功能 | 现有范围 | 同步触发 |
| --- | --- | --- |
| Bash/`winbash` 输出治理 | `src/bash-governor.ts`（族感知压缩、原文缓存、bash 读去重）与 `bashOutput*` 配置 | openwolf 上游对应改动 |
| 节省量计量 | token-ledger 的 `saved_tokens`/`saved_by_source`、`wolf_report` 的节省统计（不生成发布用节省表） | openwolf 上游对应改动 |

## 工作原理

```
会话开始
    |
插件注入预算封顶的渐进摘要：状态文件索引、已填写的 STATUS 下一阶段、
top 3 Do-Not-Repeat、OPENWOLF.md 协议正文与 `always: true` 文件
    |
agent 决定读一个大文件
    |
插件："auth.ts (~2,900 tok)。符号: validateToken L82-140 ~450 tok。
用 offset/limit 只取你要的部分。"
    |
agent 编辑文件
    |
插件在跨进程锁下更新索引、记录动作、刷新被改文件的条目
    |
会话中途上下文压缩
    |
插件在压缩前快照状态，压缩后重新注入"本会话已改文件"摘要，
agent 不会重做已完成的工作
    |
会话结束
    |
插件从 harness token meter 读取真实用量写入账本
```

插件不写入 `AGENTS.md`：协议与状态由会话启动时的摘要推送给模型，完整地图留在
`.dshwolf/anatomy.md` 与 `wolf_map` 工具里。

## Profile 补丁与互斥

- 本包以 bundle 形式安装：自身 `cordis.patch.yml` 插入 row id `openwolf`。
  profile 的 `cordis.patch.yml` 只应有 `- id: openwolf` 的 config 覆盖；
  `- insert: - id: openwolf name: '@frankrwu/dsh-openwolf'` 是旧安装残留。
  重复 insert 会组合出两条同 id 行，`dsh-settings` 写入后的比对命中第一条
  空配置行，所有设置保存都被拒绝（设置页只显示通用的「保存被拒绝」）。
- 设置页保存被拒时，插件宿主通过 `settings.prepareDocument()`（回退到
  `DSH_PROFILE_DIR/cordis.patch.yml`）定位当前 profile 补丁，调用
  `repairProfileDir()` 检测重复行（需确认包确实在 `dsh.profile.bundles`
  且其 bundle patch 插入了 `openwolf`），确认后备份并删除。实现见
  `src/harness-profile.ts`：基于 yaml AST range 删除整行，保留其他注释与
  `!!js` 表达式。设置页通过 `POST /openwolf/api/repair-settings` 触发并重试保存。
- 上游 `dsh-openwolf` 与本包互斥（同 row id、同 9 个 `wolf_*` 工具、同 CLI、
  同 `.dshwolf/`）。插件启动时若发现 `wolf_*` 已注册就抛错并提示只保留一个；
  同时存在两者的 profile 会在启动时被拒绝加载。

## 上下文管理

- **会话摘要。** 渐进披露：会话开始时注入状态文件索引（每个文件一行）、已填写的
  STATUS 下一阶段、top 3 Do-Not-Repeat、OPENWOLF.md 协议正文与 frontmatter
  `always: true` 文件，按可配置的 token 预算封顶（各段成本优先用 harness token
  meter 的启发式计价）。模型不需要读六个文件就能拿到所需。
- **压缩幸存。** `compaction/start` 快照；压缩后摘要列出已修改文件并指向
  动作日志。恢复与压缩不再重置跟踪。
- **陈旧检测。** 扫描钉住 git HEAD；HEAD 移动或扫描超龄时，由 `wolf_scan` 与
  仪表盘报告陈旧，先重扫再信任地图——错误索引绝不会被静默信任。
- **STATUS.md 交接。** 阶段末状态放在一份小文档里，新会话一次读取即达生产性
  上下文。
- **维护提醒。** cerebrum 过少 → 用 `wolf_learn`；buglog 为空 → 用
  `wolf_bug`。插件提醒，模型喂大脑。
- **规则再注入。** 每 `reinjectionInterval` 次工具调用再注入 top 3
  Do-Not-Repeat（0 = 关）。

## 项目解剖

索引是持久存储（`anatomy-index.json`）加人类可读渲染（`anatomy.md`）。写入方
通过跨进程锁协调，并发 hook 触发不丢条目。手改 markdown 会被内容哈希检测并
**加性吸收**（绝不覆盖）。

超过 500 估算 token 的文件还索引顶层符号：

```
- `shared.ts` (~3,200 tok)
  - fn `parseAnatomy` L82-104 (~180 tok)
  - fn `serializeAnatomy` L106-129 (~200 tok)
```

在大文件被读取前，提示列出最大的符号及其行号，agent 用 offset/limit 取一个
函数而不是整个文件。文件在索引后变过则自动抑制提示——过期行号绝不会误导读取。
当前符号支持：TypeScript、JavaScript、Python、Go、Rust、Java（lezer CST
解析，可选依赖——其余语言回退正则启发式）。

## Token 智能

估算有用，实测可信。插件从 harness token meter（`ctx.tokenMeter`，
provider 上报）读取真实用量，按会话写入账本：

```bash
dshwolf report
```

```
token ledger: 12 sessions
measured (harness token meter): ~1,549,658 tokens
estimated (heuristic): ~1,420,011 tokens
current session: ~57,489 tokens
```

**DeepSeek Harness 实测 A/B**（同一"1 读 1 编辑"任务、同一份 3 文件工作区、
provider 上报合计）：

| 运行 | 读取 | 编辑 | 计费 tokens |
| --- | --- | --- | --- |
| 带 dsh-openwolf | 1 | 1 | 39,164 |
| 不带 | 1 | 1 | 35,488 |
| **差值** | | | **+3,676（+10%）** |

**诚实解读**：在"单次读取"的最小任务上，插件是**净开销**——固定成本占优。
省 token 的机制（避免重复读、offset/limit 定向读、地图优先导航）要等会话读
多个文件或重复读同一文件时才兑现。openwolf 项目数据（启发式估算）平均
**~65.8% token 下降、拦下 71% 的重复读**。预期：**会话触及多个文件或足够长
时回本**。

**本仓库自用样本（旧代理口径，2026-12-25 快照，已归档）**：23 个有实测记录的会话，实测约 3.93M
tokens，dsh-openwolf 净注入约 19.1k（0.49%）；当时留存的 7 个会话记录 44 次
读取，其中 35 次是切片读，触及的 20 个文件若整文件读需 84.5k tokens。旧代理口径已归档；
账本现在记录 `saved_tokens`（openwolf 自身的估算净值）。
已归档的旧代理口径历史快照见 [docs/SELF-USE-EVIDENCE.md](docs/SELF-USE-EVIDENCE.md)。

插件每个会话新增什么：

| 组件 | 频次 | 大小 |
| --- | --- | --- |
| 会话摘要（+维护提醒） | 会话开始 | ≤ 1,500 tokens（可配） |
| 9 个 `wolf_*` 工具 schema | **每个请求** | ≈ 1–2k tokens（KV-cache 前缀稳定） |
| 2 条技能目录条目 | 会话基线 | ≈ 100 tokens |

一次性小任务可考虑 `digestEnabled: false` / 调小 `maxMapBytes`。

## 安全

- 仪表盘数据路由是 DSH 自身 Web 服务上的同源 `/openwolf/api/*`，以
  `auth: 'required'` 注册，沿用 DSH 登录态，不需要额外端口或逐项目 token；
  原独立仪表盘服务器与 token 鉴权已在 0.17.0 移除。
- 所有动态进程调用使用参数数组，任何地方都不做 shell 插值。
- 所有文件访问都有路径穿越防护。
- 密钥类文件（keys、keystores、凭据文件、`.npmrc`、`.env` 等）绝不进入索引、
  提示或日志；模板（`.env.example`）保持可索引。
- 安全回归套件随 `pnpm test` 运行。

## 开发

```sh
pnpm install
pnpm build        # tsc → lib/
pnpm test         # node --test，进程内执行
```

本包是**可擦除 TypeScript** + `rewriteRelativeImportExtensions`：`node` 可
直接运行 `src/` 做测试，`tsc` 产出发布用的 ESM `lib/`。`prepare` 脚本从源码
构建，这正是 git 安装能工作的原因。想在真实 harness profile 里跑本地
checkout，见[从源码安装](docs/INSTALL-FROM-SOURCE.md)。

发版流程见 [docs/RELEASING.md](docs/RELEASING.md)；CI 为
`.github/workflows/ci.yml`（日常门禁）与 `.github/workflows/release.yml`
（tag 触发的 npm trusted publishing 与 GitHub Release）。
