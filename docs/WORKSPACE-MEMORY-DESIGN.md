# 工作区级总记忆与 folder scope 边界 — 实施方案

- 日期：2026-12-26
- 状态：用户已确认（“按此方案执行”），已在 0.13.0 实现。
- 用语：`openwolf` = cytostack/openwolf CLI；`dsh-openwolf` = 本工程；`上游` = hawk2048/dsh-openwolf。
- 后续变更（2026-12-27）：工作区级 `scopes.json` 已移除；嵌套边界仍由各 folder 的扫描结果与 `hooks/_scan-state.json` 维护。总记忆改用精简骨架（`STATUS.md` / `cerebrum.md` / `buglog.json` / `config.json`），不再创建 `memory.md`、`OPENWOLF.md`、`cron-tasks.json`、`workspace.json`；`STATUS.md` / `cerebrum.md` / `buglog.json` 仅收录跨文件夹内容。

## 1. 最终模型

两层脑；单文件夹工作区只用第一层。

1. **文件夹级 `.dshwolf`（局部脑，始终支持）**
   - 每个文件夹（包括嵌套子目录，如 submodule）可以有自己的一层 `.dshwolf/`。
   - 保存该 scope 的局部脑：`anatomy.md`、`anatomy-index.json`、扫描状态、`cache/`，以及该 scope 自己的 `STATUS.md`、`cerebrum.md`、`memory.md`、`buglog.json` 等。
   - 单文件夹工作区：只使用这一层；行为与当前一致。
   - 嵌套 `.dshwolf` 是 scope 边界；默认不跨 scope 访问文件，用户明确要求时除外。
2. **工作区级总记忆（多文件夹工作区才建立）**
   - 位置：`$DSH_HOME/data/dsh-openwolf/workspaces/<workspaceId>/`。
   - 只放跨 scope 内容：scope 索引/边界、工作区级 `STATUS.md`/`cerebrum.md`/`memory.md`/`buglog.json`、工作区级策略（例如“默认禁止跨 submodule 访问”），以及工作区级账本、定时任务、配置和协议。
   - 不复制各子 scope 的 anatomy 和全部记忆。
   - 配置 `workspaceMemory: 'auto' | 'always' | 'never'`；`auto` 表示工作区 environment 的目录资源数 ≥ 2 时创建。

写入与注入：

- 默认写当前 scope（最近的 `.dshwolf`）。跨 scope 的事实，或用户明确“记到工作区”时，才写工作区总记忆。
- 会话启动注入 = 工作区总记忆摘要（多文件夹时）+ 当前 scope 局部摘要；不默认注入其他 scope 的内容。
- 约定冲突：用户明确指令 > 当前 scope 的局部约定 > 工作区级通用约定。
- `wolf_map` 在 scope 内只显示当前 scope 地图；子 scope 只作为边界条目出现；工作区级入口给 scope 总览。

## 2. 文件落位

`~/.dsh` 是 DSH 默认 home，可被 `DSH_HOME` 覆盖；本机 `DSH_HOME=C:\Users\Frank.WU-WIN-AMD\.dsh`。
按 `@deepseek-ai/dsh-home-paths`：新文件放类别目录（`data` / `state` / `cache` 等）+ owner `dsh-openwolf`，用 `resolveDshHome()` / `dshPath()`，不要硬编码 `~/.dsh`。

| 文件/内容 | 单文件夹工作区 | 多文件夹工作区 |
|---|---|---|
| 局部 `STATUS.md` / `cerebrum.md` / `memory.md` / `buglog.json` | `<folder>/.dshwolf/` | 每个 folder 的 `.dshwolf/`（局部 scope 内容） |
| 工作区级 `STATUS.md` / `cerebrum.md` / `memory.md` / `buglog.json` | 无（文件夹脑就是全部） | `$DSH_HOME/data/dsh-openwolf/workspaces/<workspaceId>/`（仅跨 scope 内容） |
| `anatomy.md` / `anatomy-index.json` / 扫描状态 / `cache/bash/` | `<folder>/.dshwolf/` | 每个 folder 的 `.dshwolf/` |
| `token-ledger.json` / `cron-tasks.json` / `config.json` / `OPENWOLF.md` / `notes/` | `<folder>/.dshwolf/` | folder `.dshwolf/` 保留文件夹级配置；工作区级总记忆另放工作区级副本（用户 2026-12-26 确认：token-ledger / cron / config 按文件夹级配置保留是合理的） |
| 会话运行时状态（`hooks/sessions/*.json`、`_session.json`、`_precompact-snapshot.json`） | `<folder>/.dshwolf/hooks/` | `$DSH_HOME/state/dsh-openwolf/workspaces/<workspaceId>/sessions/` |
| `scopes.json`（边界/索引） | 不需要 | 工作区级总记忆 |
| `workspace.json`（title/主目录/成员目录快照） | 不需要 | 工作区级总记忆（权威仍是 DSH workspaceRegistry） |
| FTS/可重建派生缓存 | `<folder>/.dshwolf/cache/` | `$DSH_HOME/cache/dsh-openwolf/workspaces/<workspaceId>/` |

说明：

- brain 目录名固定为 `.dshwolf/`，不再提供 `brainDir` 改名配置；所有 scope 边界标记统一为 `.dshwolf`。
- 当前 `.dshwolf/.gitignore` 是 `*`，整个 brain 不入库；搬到 DSH home 不改变共享性。
- 工作区总记忆的 `scopes.json` 至少记录：`path`（相对路径）、`marker`、`verifiedAt`、`scanGeneration`，以及可选的角色/说明。
- 多文件夹模式下，folder 的局部脑不重复放工作区级账本/cron/config；单文件夹模式全部留在唯一 `.dshwolf/`。

## 3. Scope 边界算法（用户已确认）

标记：目录含 `.dshwolf` 目录（固定名称，不再允许通过 `brainDir` 改名；`.wolf` 暂不作为边界）。

在现有单次遍历中做，不额外预扫描：

- `src/scanner.ts` 的 `walkFiles()` 和 `scanCodebase()` 都在 `readdir(dirAbs, { withFileTypes: true })` 后检查原始 entries；
- 如果 `dirRel !== ''` 且存在名为 `.dshwolf` 的目录项：记录边界路径，`continue`，整目录子树不进入父 scope（不处理该目录的文件/子目录）；
- 根目录 `dirRel === ''` 例外：根自己的 `.dshwolf` 不导致跳过根，只作为内容忽略；
- 必须在 `isIgnored` 之前检查原始 entries（`.dshwolf` 是隐藏点目录，`hidden=false` 时已被忽略规则跳过，但父目录仍会被扫）；
- 成本：复用已有 `readdir`，无额外 syscall；边界目录本身仍需一次 `readdir`（发现 marker 的最小成本），但不会进入其子目录/文件。不要做 `**/.dshwolf` 预遍历或每目录 `existsSync`。

记录：

- 父 scope 扫描状态保存 `scopes`；多文件夹时聚合到工作区总记忆 `scopes.json`。
- 扫描工具/UI 显示 scope 边界，避免“子树静默消失”。

## 4. 边界一致性与反复横跳

- 每次完整扫描都从文件系统重新确认边界，扫描结束后原子替换旧边界列表（新增/消失都处理）；旧列表只用于展示/合并，不用于决定剪枝。
- 新增边界：记录，并从父 map/index 删除该前缀下所有旧条目。
- 消失边界：父扫描会进入该目录重新索引，并移除边界记录。
- 部分扫描（`maxFiles`/读取错误）：不整体替换边界；只更新实际访问区域；未访问的旧边界保留（`verifiedAt`/generation 标记）。`mergePartialMap` 必须接收本次确认的排除前缀并清理旧条目，不能把“边界主动排除”与“cap 未扫到”混淆。
- watcher：当前 `hidden=false` 时忽略点目录，`.dshwolf` 新增/删除不会自动触发 refresh；需允许边界 marker 的 `addDir`/`unlinkDir` 被发现（或对已知边界做定向检查）。增量 `reanalyzeFile`、读写 hook 也要按边界阻止向父索引写入跨 scope 文件。
- 边界变化后：失效父 scope map cache → refresh → 更新父 brain scopes + 工作区总记忆 scope 索引。
- 判定只依据真实目录 marker；检测不受 `hidden` 配置影响。

## 5. 工作区解析与筛选

Host（DSH 0.4.0-alpha.2）：

- `ctx.workspaceRegistry.resolveBySession(agent.session.id)` → `Workspace`（`id`、`title`、`defaultEnvironmentId`、`sessionIds`）。
- `ctx.workspaceRegistry.environments.require(workspace.defaultEnvironmentId).resources` → 文件夹列表。
- 不要用 `findByMainDirectory` 选唯一（可能多个）；`workspaceRegistry` 可选注入，取不到（headless、未归属工作区、子代理）回退到 cwd/路径。
- 配置筛选改按 workspaceId：新增 `workspaceIds`（旧 `workspaces` 路径保留兼容/回退）；`workspaceMode` 语义不变。

Client：

- `useWorkspaces` 标准 hook 给 `items[].workspaceId/title/defaultEnvironmentId/path`；`ctx.workspaces.environments` 可观察源拿目录资源；设置页按 workspaceId 勾选，显示标题与文件夹列表。
- 同一主目录可有多个工作区，path 不能做唯一键。

## 6. 单/多文件夹切换

- 1 → ≥2：创建 `$DSH_HOME/data/dsh-openwolf/workspaces/<id>/` 骨架（scope 索引）；不自动合并/提升已有 folder `.dshwolf`；提供显式一次性 promote 选项。
- ≥2 → 1：总记忆保留（休眠），不自动删；folder brain 继续。
- 嵌套 submodule：单文件夹工作区下没有总记忆，各层 `.dshwolf` 各自为 scope；若作为多文件夹工作区，则总记忆 + 各层 `.dshwolf` 并存。

## 7. 实现清单

- `src/scanner.ts`
  - `walkFiles`/`scanCodebase`：边界检测与剪枝；扫描结果带 scopes（或单独返回）；
  - `mergePartialMap`：排除前缀清理；`ScanOptions` 增加 scope marker 配置。
- `src/index.ts`
  - refresh/cache：边界结果存储、diff、失效/重扫；`partial` merge 传 excluded prefixes；
  - watcher/reanalyze/读写 hook：遵守边界；
  - workspaceRegistry 可选注入、workspaceId 筛选、workspaceMemory 开关/总记忆读写；
  - 设置 schema（`workspaceIds`、`workspaceMemory` 等）。
- `src/brain.ts`
  - 保持 folder brain；新增 workspace total brain（DSH home 路径、`scopes.json`、状态文件）；
  - 会话运行时状态位置调整。
- `src/workspace-scope.ts`
  - workspaceId 筛选（路径 fallback）。
- `src/client.js`
  - 设置页 workspaceId 选择、显示总记忆位置/folders。
- `bin/wolf.mjs`、`src/registry.ts`
  - 适配 DSH home（`resolveDshHome`）、scope/workspace 解析、旧 `~/.dsh-wolf-registry.json` 兼容迁移；目前 bin 硬编码 `.dsh/profiles`。
- 测试
  - scanner 边界（root 例外、嵌套边界、不进入子树）；
  - partial merge 清理与边界消失/新增；
  - watcher/reanalyze 不写父索引；
  - 单/多切换、总记忆落位、DSH_HOME 覆盖；
  - workspaceId 筛选与路径 fallback；
  - CLI/registry 兼容。
- 文档：README/README-en、CHANGELOG、MAINTAIN 视情况更新。

## 8. 验证

实现后至少跑：

- `npm run typecheck`
- `npm run build`
- `npm test`
- 新增/更新的 scanner、index、client、brain、cli 回归测试
- 手动验证：单文件夹工作区保持原 `.dshwolf`；多文件夹工作区生成 DSH home 总记忆；嵌套 `.dshwolf` 子树不进入父 map。

## 9. 已知边界与未决项

- DSH 原生文件工具仍可访问同一 environment 的所有目录；openwolf 只能约束自己的扫描/地图/工具/提示。硬隔离需要独立 workspace/权限策略。
- `.wolf`（openwolf CLI）默认不作为 scope 边界，未来可加兼容开关。
- 工作区总记忆里账本/cron 等文件的具体拆分按第 2 节表落。
- 当前 CLI 全局注册表在 `~/.dsh-wolf-registry.json`（不在 DSH home）；迁移时保持旧路径读取兼容。
- 当前 `bin/wolf.mjs` 硬编码 `homedir()/.dsh/profiles`，需改用 DSH home 解析。

## 参考

- DSH `dsh-home-paths/src/index.ts`：`DSH_HOME` 与 `data`/`state`/`cache` 分类路径。
- DSH `dsh-workspace/src/index.ts`：`resolveBySession`、`environments`。
- 本仓库现有实现：`src/scanner.ts`、`src/index.ts`、`src/brain.ts`、`src/ignore.ts`、`src/workspace-scope.ts`、`src/registry.ts`、`bin/wolf.mjs`。
