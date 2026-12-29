<p align="center">
  <strong style="font-size:28px">dsh-openwolf</strong>
</p>

<p align="center">
  <strong>The second brain for DeepSeek Harness.</strong>
</p>

<p align="center">
  Improved context management, a pre-indexed project map, and smarter token utilization,<br />
  delivered through invisible harness hooks. Zero workflow changes.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@frankrwu/dsh-openwolf"><img src="https://img.shields.io/npm/v/@frankrwu/dsh-openwolf?color=cb3837&label=npm" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@frankrwu/dsh-openwolf"><img src="https://img.shields.io/npm/dm/@frankrwu/dsh-openwolf?color=2ea44f&label=downloads" alt="npm downloads" /></a>
  <a href="https://github.com/swordsoul646/dsh-openwolf/stargazers"><img src="https://img.shields.io/github/stars/swordsoul646/dsh-openwolf?color=444&label=stars" alt="GitHub stars" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D20.19-2ea44f" alt="Node.js" /></a>
</p>

## Compatibility

> **DeepSeek Harness `^0.4.0-alpha.2`** (`engines.dsh`) · **Node.js `>= 20.19.0`** (`engines.node`) · Windows / macOS / Linux

- Verified to load on DSH `0.4.0-rc.1` (the `wolf_*` tools, bundled skills, `/wolf-cli` command card, and settings form register; the `^0.4.0-alpha.2` range still accepts the 0.4.0 prerelease line).
- **Support floor: DSH `0.4.0-alpha.2`.** Workspace-level total memory depends on the multi-directory `workspaceRegistry` resource API that arrives in alpha.2; hosts at 0.4.0-alpha.1 or earlier (including 0.3.0-rc.5 and 0.3.x) are refused by DSH per `engines.dsh`, and this package does not maintain an older-version compatibility branch.
- Runtime host packages (`peerDependencies`): `@deepseek-ai/dsh-tools`, `@deepseek-ai/dsh-skill`, `@deepseek-ai/dsh-llm`, and `@deepseek-ai/dsh-session` at `>= 0.1.0-rc.6`; `@deepseek-ai/cordis` at `^4.0.1`; `@deepseek-ai/schemastery` at `>= 3.20.0 < 4`.
- The host contract lives in `package.json` (`engines.dsh` + `peerDependencies`), which is what the plugin market reads to decide compatibility. `@deepseek-ai/dsh-session` is a peer because it owns the session-format generation (`SESSION_FORMAT_VERSION`): a host that changes the format must be visible in the declaration.

<p align="center">
  <a href="#compatibility"><b>Compatibility</b></a> &nbsp;&middot;&nbsp;
  <a href="#quick-start"><b>Quick Start</b></a> &nbsp;&middot;&nbsp;
  <a href="#what-it-creates"><b>What It Creates</b></a> &nbsp;&middot;&nbsp;
  <a href="#initialize-and-keep-it-fresh"><b>Initialize</b></a> &nbsp;&middot;&nbsp;
  <a href="#dashboard"><b>Dashboard</b></a> &nbsp;&middot;&nbsp;
  <a href="#commands"><b>Commands</b></a> &nbsp;&middot;&nbsp;
  <a href="MAINTAIN-en.md"><b>Maintainer Guide</b></a> &nbsp;&middot;&nbsp;
  <a href="CHANGELOG.md"><b>Changelog</b></a>
</p>

English | [中文](README.md)

> **Terms.** In this README, **dsh-openwolf** is this project (npm
> `@frankrwu/dsh-openwolf`, repository `swordsoul646/dsh-openwolf`); **upstream**
> is `hawk2048/dsh-openwolf` (which holds the npm name `dsh-openwolf`);
> **openwolf** is the CLI tool maintained at
> [`cytostack/openwolf`](https://github.com/cytostack/openwolf).
> **dsh-openwolf runs only as a DeepSeek Harness plugin, not as the openwolf
> CLI** (with the `dshwolf` command for init/index/diagnostics), and shares
> neither its configuration nor brain directories; the feature design follows
> openwolf's behavior, this release contains no openwolf code, and the project
> is released under the MIT license.
>
> **Provenance.** This repository is a fork of upstream
> [`hawk2048/dsh-openwolf`](https://github.com/hawk2048/dsh-openwolf) (MIT),
> aligned with the portable features of
> [`openwolf`](https://github.com/cytostack/openwolf) 2.5.3 (host-specific items
> are not ported — see
> [docs/OPENWOLF-2.5.3-GAP.md](docs/OPENWOLF-2.5.3-GAP.md)).
>
> **Mutually exclusive with upstream.** This package
> (`@frankrwu/dsh-openwolf`) and the upstream `dsh-openwolf` package cannot
> share one DSH profile: both insert the row id `openwolf`, register the same
> `wolf_*` tools, ship a `dshwolf` CLI, and use the same `.dshwolf/` brain.
> Before switching, uninstall the other one through DSH (Plugins page or
> `dsh plugin --profile <name> remove <package>`). `dshwolf harness status`
> flags the conflict and stale duplicate `insert` rows.

---

| Without dsh-openwolf | With dsh-openwolf |
|---|---|
| The agent rereads a file it already saw (~2,000 tokens) | It reads the one-line description first, or skips the read entirely |
| Whole-file reads just to find one function | Symbol-level hints give exact line ranges for `offset`/`limit` reads |
| Context compaction wipes what the session did | A PreCompact snapshot and restore keep the work in context |
| Every session starts from a cold prompt | A budget-capped session digest carries the state-file index, filled STATUS, top 3 Do-Not-Repeat rules, the protocol, and `always: true` files |
| No idea where your tokens went | Usage measured from the harness token meter, plus a live local dashboard |

---

## Why dsh-openwolf?

Coding agents are powerful but they work blind. An agent does not know what a
file contains until it opens it. It cannot tell a 50-token config from a
2,000-token module. It rereads the same file in one session without noticing,
forgets your corrections between sessions, and loses everything when its
context window compacts.

dsh-openwolf gives the harness a second brain that fixes all of that —
inspired by [openwolf](https://github.com/cytostack/openwolf), the command-line
tool for Claude Code / Codex / OpenCode and other coding agents — implemented
as a **native DeepSeek Harness plugin** (MIT; this release contains no openwolf
code):

- **Context management.** A budget-capped progressive digest (state-file index,
  filled STATUS, top 3 Do-Not-Repeat rules, the protocol, and `always: true`
  files; the full map is read on demand) is injected at every session start. A
  compaction snapshot plus a
  compaction-aware restore mean context compaction no longer erases what the
  session already did.
- **Architecture scaffolding.** A durable, self-healing project index maps
  every file with a description, a token estimate, and (for large files) its
  functions and classes with exact line ranges. Agents navigate your codebase
  instead of rediscovering it.
- **Token utilization.** Repeated reads are caught, whole-file reads become
  targeted slice reads, and real usage is measured from the harness token
  meter so you can verify the savings instead of trusting an estimate.

## Quick Start

Two ways to install — pick one. Both end with the same full experience.

### Way 1 — Install into the harness (recommended)

**The straightforward way.** One command, and every session gets the full
experience (session digest, read/write interception, tools, skills):

```bash
dsh plugin --profile web add @frankrwu/dsh-openwolf    # install into your profile
dsh web                                      # restart (or restart the GUI)
```

That is it. There is nothing to initialize and nothing to configure: on the
first session the plugin scans the workspace once, keeps the map fresh from
then on, and works underneath — use the harness exactly as you always have.

**No terminal? Ask the harness.** Copy this into any session (Web GUI or
headless) — the agent installs the plugin and restarts for you:

> Install the @frankrwu/dsh-openwolf plugin into my current profile, then restart the harness so it takes effect.

The agent runs `dsh plugin --profile web add @frankrwu/dsh-openwolf`, restarts, and
confirms when it's live. (Or say the same thing in your own words — the
agent understands intent, not exact phrasing.)

### Way 2 — Install the CLI standalone, then wire it into the harness

The package is also a plain npm package: install it anywhere and the
`dshwolf` CLI works on its own (init / scan / status / report / dashboard /
cron / backups):

```bash
npm install -g @frankrwu/dsh-openwolf    # or: npm install --save-dev @frankrwu/dsh-openwolf in a project
dshwolf init . && dshwolf scan .  # initialize + index the current directory
```

**To also enable it inside the harness** (so sessions get the tools, session
digest, and read/write interception — not just the CLI), wire the installed
package into a profile through DSH's own plugin management:

```bash
dsh plugin --profile web add @frankrwu/dsh-openwolf   # DSH's entry point; Plugins → Add plugin works in the GUI too
dsh web                                               # restart the harness (or restart the GUI)
dshwolf harness status                                # read-only: which profiles have it wired
```

> **Why this step exists.** The CLI and the harness plugin are two frontends
> over the **same** `.dshwolf/` brain — what the CLI initializes (map, STATUS,
> memory, buglog, ledger) is exactly what the harness reads. But a global
> `npm install` is invisible to the harness: it only resolves packages
> declared in your profile's `dependencies` (verified: a global copy is *not*
> resolvable from the profile's `node_modules`). Both frontends work side by
> side — CLI for humans and cron, plugin for sessions, one shared brain. Profile
> wiring is done by DSH's own plugin management (`dsh plugin ...` or
> Plugins → Add plugin).

Installing from a git URL or a local checkout needs extra build
authorization — see [Installing from Source](docs/INSTALL-FROM-SOURCE.md) for
that path.

**What you get after installing** (all of it, no extra setup):

| Area | What's there |
|---|---|
| In-session tools | `wolf_map` · `wolf_file` · `wolf_refresh` · `wolf_scan` · `wolf_init` · `wolf_status` · `wolf_learn` · `wolf_bug` · `wolf_report` · `wolf_schedule` |
| Automatic behavior | session-start digest, repeated-read warnings, symbol line-range hints, write action log, compaction survival, old-memory and old-buglog auto-archive (checked at first-turn start, run at first-turn end), STATUS Done auto-archive (on wolf_status write), cerebrum over-budget reminder (digest/wolf_report/status) |
| CLI commands | init · scan · scan --check · status · report · bug search · cron · register · update · backups · restore · dashboard · daemon |
| Slash command (in DSH) | `/wolf-cli <args>`: run the dshwolf CLI in the session workspace; output stays in the UI and never enters model context |
| Dashboard | live local panel: tokens, context health, anatomy, activity, cron |

Every command is described with a use case in [Commands](#commands), and the
self-maintenance story (what initializes, what stays fresh, when you actually
need a manual command) is in [Initialize and Keep It Fresh](#initialize-and-keep-it-fresh).

## What It Creates

The first scan creates a `.dshwolf/` directory in your workspace (the name is fixed; it cannot be renamed):

| File | Purpose |
|------|---------|
| `anatomy-index.json` | Durable project index: descriptions, token estimates, content hashes, symbols |
| `anatomy.md` | Human-readable render of the index, kept in sync automatically |
| `cerebrum.md` | Learned preferences, corrections, Do-Not-Repeat list |
| `memory.md` | Chronological action log with token estimates |
| `STATUS.md` | Session handoff: resume any session in one small read |
| `buglog.json` | Bug fix memory, searchable, prevents rediscovery |
| `token-ledger.json` | Measured token usage, per session and per agent |
| `hooks/` | Session state, scan state (git HEAD pin), precompact snapshots |
| `hooks/sessions/` | Per-session state files (ranged reads, duplicate reads, budget warnings) |
| `config.json` | Workspace-level config: per-agent digest budgets, state-file budgets, dashboard port |
| `.gitignore` | Generated only when the `.dshwolf/` directory is first created so the brain stays untracked by default; a user-edited or deliberately removed `.gitignore` is never rewritten, so teams can share the brain directly |
| `OPENWOLF.md` | The operating protocol your agents follow |
| `cache/` | Disposable derived caches: Bash originals, buglog FTS index |
| `archive/` | Old memory rows moved by `memory archive` or auto-archive, archived old buglog records, and archived STATUS Done entries |

> **Why `.dshwolf/` and not `.wolf/`?** The
> [openwolf](https://github.com/cytostack/openwolf) command-line tool (for
> Claude Code / Codex / OpenCode / Gemini / Cursor and other external agents)
> uses a `.wolf/` brain. Keeping ours in a separate `.dshwolf/` directory means
> both independent tools can manage the **same workspace** without overwriting
> each other's config, ledger, or memory. Migrating from openwolf:
> `dshwolf import-openwolf`.
> (The file *formats* follow openwolf's behavioral spec — cerebrum,
> STATUS, buglog, memory — so a project can adopt either or both brains.)

## Initialize and Keep It Fresh

**Nothing needs manual setup** — the plugin initializes the brain lazily on
its first use in a workspace and rescans automatically:

- **First contact**: the first `wolf_*` tool call (or the first session digest
  injection) creates `.dshwolf/` (with its `.gitignore`); the first `wolf_map` /
  `wolf_refresh` scans the workspace. No `init` step required.
- **Auto-refresh**: a debounced watcher rescans on file changes; `write`/`edit`
  results re-analyze the single changed file immediately, so the map and
  `anatomy.md` stay fresh while you work.
- **Session-start digest**: every new session gets a budget-capped progressive
  digest (state-file index, filled STATUS, top 3 Do-Not-Repeat rules,
  `always: true` files, and the OPENWOLF.md protocol); the STATUS next-phase
  section has its own token cap and is truncated when over it; scan freshness
  is reported by `wolf_scan`.

When you do want explicit control, everything is one command (also available
as tools inside a session):

| You want to… | Command (CLI) | Tool (in session) |
|---|---|---|
| Rebuild the whole index from disk now | `dshwolf scan` | `wolf_refresh` |
| Verify the index still matches the filesystem (CI-friendly) | `dshwolf scan --check` | `wolf_scan` |
| Initialize `.dshwolf/` by hand (idempotent, rarely needed) | `dshwolf init` | `wolf_init` |
| Write/read the session handoff doc | `dshwolf status` | `wolf_status` |
| Update every registered project (with backup first) | `dshwolf update` | — |
| Roll back `.dshwolf/` from a timestamped backup | `dshwolf restore` | — |
| Schedule unattended rescans (zero token) | `dshwolf cron add … scan` | `wolf_schedule` |

> **Tip**: you rarely need any of this — the plugin's job is to make the
> brain self-maintaining. Run `dshwolf scan` only when you changed many files
> outside the harness (e.g. a big `git pull`) and want the map rebuilt
> immediately.

## Bundled Skills

Two skills register into the harness skill catalog:

- **`wolf-security-audit`** — layered audit (dependencies → secrets →
  injection surfaces → authorization) ending in a severity-ranked report wired
  into `.dshwolf/buglog.json`.
- **`wolf-reframe`** — the design brain. Pick or migrate a UI framework from a
  13-framework knowledge base, or audit/fix existing UI against an
  anti-generic design mandate: distinctiveness is an acceptance criterion, and
  the recognizable AI-generated look is a failure state.

## Dashboard

```bash
dshwolf daemon start
dshwolf dashboard
```

A local, token-authenticated dashboard: measured vs estimated tokens,
context health (scan freshness, pinned git HEAD, digest budget), session
handoff, live activity, cron control, and the anatomy browser with per-file
symbols. Panels are deep-linkable (`/#tokens`). The page is live — an SSE
stream re-renders the active panel the moment a brain file changes, with a
30s poll as fallback when the stream drops.

Inside DSH no port is needed: the plugin contributes an **OpenWolf** tab to the
right side panel's Start guide. It follows the current session's workspace and
shows Tokens and Context health; data comes from same-origin `/openwolf/api/*`
routes on DSH's own web server, using the DSH session instead of a separate
token. The CLI `dshwolf dashboard` / `daemon` remains for terminal or external
use. The embedded tab covers Tokens, Context health, Anatomy, Activity, and
Bugs; cron, handoff and the remaining panels stay in the CLI dashboard.

## Commands

All commands take an optional directory (default: current working directory).
The target directory must already exist: except for `dshwolf init`, commands
fail on a missing directory instead of creating it (so a stray argument is
never treated as a workspace). They are grouped by what you are trying to do:

**Brain lifecycle**

| Command | What it does | When to use it |
|---|---|---|
| `dshwolf init [dir]` | Create `.dshwolf/` (idempotent); `--agent <profile>` only prints the matching `dsh plugin` command and does not edit profiles | Usually unnecessary — the brain initializes itself on first use |
| `dshwolf scan [dir]` | Rebuild the project index and render `anatomy.md` | After a big change outside the harness (e.g. `git pull`) when you want the map rebuilt now |
| `dshwolf scan --check [dir]` | Verify the index matches the filesystem (size/mtime + git HEAD) | CI or pre-session verification; exits 1 on drift |
| `dshwolf status [dir]` | Brain health: config, scan state, ledger, memory/buglog counts | "Is my brain healthy?" |
| `dshwolf report [dir]` | Token ledger summary: measured vs estimated per session | Understanding where tokens went |
| `dshwolf usage report [--json]` | Summarize measured usage and injection overhead by agent | See usage distribution |
| `dshwolf find <query>` / `dshwolf find --file <path>` | Search the index by path/symbol/summary (PageRank weighted), or show one file's summary and symbol signatures | Find files or symbols |
| `dshwolf map [--focus=<terms>] [--budget=N]` | Focused, token-budgeted project overview | Locate important files in a large repo |
| `dshwolf bench [dir]` | Local zero-model-cost index benchmark (full scan + incremental refresh) | Measure scan/refresh time |

**Harness status** (read-only)

| Command | What it does | When to use it |
|---|---|---|
| `dshwolf harness status` | List DSH profiles with wiring, stale duplicate `insert` rows, and upstream `dsh-openwolf` conflicts | "Which of my profiles already have the plugin? Why won't settings save?" |
| `dshwolf harness clean [--write]` | Preview (or, with `--write`, back up and remove) stale duplicate `openwolf` insert rows left for this package | Clean up old config when settings say "Save was rejected" |

Wire the plugin through DSH itself: `dsh plugin --profile <name> add
@frankrwu/dsh-openwolf`, or **Plugins → Add plugin** in the DSH GUI.

**Memory and bugs**

| Command | What it does | When to use it |
|---|---|---|
| `dshwolf bug search <term>` | Search `.dshwolf/buglog.json` | Before re-debugging something that may already be fixed |
| `dshwolf bug archive [--days=N] [--keep=N] [dir]` | Move bug records older than N days beyond the newest M into `.dshwolf/archive/buglog-<timestamp>.json`, keeping a restore pointer (default 90 days / 50 records) | When the buglog grows long |
| `dshwolf memory archive [--days=N] [--keep=N] [dir]` | Move older memory rows into `.dshwolf/archive/`, keeping the latest M rows (default 20) and a restore pointer | When the memory log grows long |
| `dshwolf memory add <section> <entry> [dir]` | Append a cerebrum entry manually (for `memoryWriteMode: manual`) | When you want to decide what is remembered |
| `dshwolf memory bug <error> <fix> [--file=<path>] [dir]` | Append a bug-fix record manually | Same |
| `dshwolf register [dir]` | Add the workspace to the global project registry | Enables `dshwolf update` across all your projects |
| `dshwolf unregister [dir]` | Remove it from the registry | Cleanup |
| `dshwolf update` | Backup + rescan every registered workspace | Refresh all indexed projects at once |

**Backups**

| Command | What it does | When to use it |
|---|---|---|
| `dshwolf backups [dir]` | List timestamped `.dshwolf/` backups | See what you can roll back to |
| `dshwolf restore [dir] [tag]` | Restore `.dshwolf/` from a backup (newest by default) | After an experiment went wrong |

**Scheduling and serving**

| Command | What it does | When to use it |
|---|---|---|
| `dshwolf cron add <name> '<expr>' <scan\|check> [dir]` | Schedule a zero-token task (cron syntax, `@daily` etc.) | Unattended refreshes: e.g. nightly `scan` |
| `dshwolf cron list [dir]` / `dshwolf cron run <id>` / `dshwolf cron remove <id>` | Manage scheduled tasks | Inspect or trigger tasks by hand |
| `dshwolf cron enable <id>` / `dshwolf cron disable <id>` | Enable or pause a task | Temporarily pause maintenance |
| `dshwolf dashboard [dir]` | Serve the web dashboard in the foreground (`--port`, `--token`, `--token-file`) | Live overview of tokens / context / anatomy |
| `dshwolf daemon start [dir]` / `dshwolf daemon stop` | Run dashboard + cron scheduler as a background daemon | Keep the dashboard and scheduled tasks running without a terminal |
| `dshwolf daemon status [dir]` | Report whether this project's daemon is running | Check daemon status |

Every command also exists as a session tool (`wolf_map`, `wolf_file`,
`wolf_refresh`, `wolf_scan`, `wolf_init`, `wolf_status`, `wolf_learn`,
`wolf_bug`, `wolf_report`, `wolf_schedule`) — the model can do all of this
itself, so the CLI is only for humans, scripts, and cron.

The global project registry lives at `$DSH_HOME/data/dsh-openwolf/registry.json`;
the old `~/.dsh-wolf-registry.json` is migrated on first use.

**Running the CLI from DSH**: with the plugin installed in the profile, type
`/wolf-cli <args>` in the chat composer. The argument string is passed to
`dshwolf` as written and runs against the current session workspace:

```text
/wolf-cli status
/wolf-cli scan
/wolf-cli find parser --limit=5
/wolf-cli cron add nightly '0 * * * *' scan
/wolf-cli --help
```

The output renders as a collapsible card in the UI (command line, success/failure
state, expandable monospace output with stderr lines highlighted) and never
enters model context. Single and double quotes group arguments (backslashes stay
literal, so Windows paths work as typed). Long-running commands such as
`dashboard` and `serve` are rejected; run those in a terminal. Apart from
`--help` / `--version`, the command follows the plugin's workspace switches
(`enabled` / `workspaceMode` / `workspaces` / `workspaceIds`).

`/wolf-cli` can also choose its governance target (the standalone `dshwolf` CLI
still works per directory only):

- Default: the current session folder's `.dshwolf`.
- `--workspace`: the current session workspace's total memory; `--workspace=<id>`
  selects a workspace. Supported for `status`, `memory add` / `memory bug`,
  `bug search` / `bug archive`; `memory archive` and index commands such as
  `scan` do not apply to total memory.
- `--folder=<path>`: a specific folder's `.dshwolf`.
- `--all`: walks every enabled workspace's folders; add `--workspace` to walk
  every enabled workspace's total memory. Run the two layers as two commands.
  Multi-target output is grouped as `## folder …` / `## workspace …`; one
  failing target does not stop the rest.

Global flags: `dshwolf --help` (grouped usage) and `dshwolf --version` work
anywhere; a bare `dshwolf` also prints the help. Subcommand groups have their
own help too — `dshwolf cron --help`, `dshwolf daemon --help`,
`dshwolf bug --help`, `dshwolf harness --help` (or just the group name).
`wolf` also works as an alias.

## Config

Everything is schema-validated with sane defaults; nothing needs configuring.
Recommended: edit it in DSH on the Plugins page under **@frankrwu/dsh-openwolf →
Settings** — every field takes effect as soon as it is saved, with no manual
`cordis.patch.yml` editing. The same
configuration can still be overridden in your profile's `cordis.patch.yml`
(row id `openwolf`):

```yaml
- id: openwolf
  config:
    enabled: true             # master switch
    workspaceMode: all        # all | only (listed workspaces) | except (all but listed)
    workspaces: []            # workspace root paths (fallback; written by the settings checklist; ~ and quoted pastes accepted)
    workspaceIds: []          # DSH workspace ids (preferred over paths; written together with paths by the settings checklist)
    workspaceMemory: auto     # auto (when the workspace has 2+ folders) | always | never
    memoryWriteMode: auto     # auto | approve (ask before each write) | manual (no wolf_learn/wolf_bug writes)
    memoryAutoArchive: true   # auto-archive old memory rows at the end of the first turn
    memoryArchiveDays: 30     # archive rows older than this many days
    memoryArchiveKeep: 20     # always keep at least the newest N rows
    buglogAutoArchive: true   # auto-archive old bug records at the end of the first turn
    buglogArchiveDays: 90     # archive records older than this many days
    buglogArchiveKeep: 50     # always keep at least the newest N records
    statusAutoArchive: true   # archive older STATUS Done entries when over budget
    statusArchiveKeep: 10     # newest Done entries kept
    cerebrumWarnTokens: 2000  # cerebrum warning threshold (0 = workspace budget)
    maxMapBytes: 16384        # cap on the map text returned by wolf_map (bytes)
    maxFileBytes: 65536       # files larger than this are listed, not opened
    maxFiles: 4000            # hard cap on scanned files per workspace
    watch: true               # debounced watcher rescans on file changes
    useGitignore: true        # honor the root .gitignore
    symbols: true             # extract top-level symbols
    symbolBackend: auto       # auto | regex | lezer (CST parsing)
    sessionDigestBudgetTokens: 1500   # cap on the injected session digest
    statusDigestBudgetTokens: 600     # extra cap for the STATUS next phase (0 = total budget only)
    rescanIntervalHours: 6    # staleness window before a rescan warning
    symbolThresholdTokens: 500        # files above this get symbol line-range hints
    digestEnabled: true       # inject the session digest on session start
    interceptReads: true      # repeated-read warnings + anatomy hints
    duplicateReadMode: warn   # warn | deny (block before read) | off
    interceptWrites: true     # action log + single-file index refresh
    compactionSurvival: true  # snapshot + restore digest on compaction
    skillsEnabled: true       # register wolf-security-audit + wolf-reframe
    reinjectionInterval: 25   # re-inject top Do-Not-Repeat every N tool calls (0 = off)
    bashOutputMode: on        # off | suggest | on (test/build are advisory by default)
    bashOutputThresholdTokens: 2000
    bashOutputMinSavingsRatio: 0.3
    autoRescanMinutes: 0      # auto-rescan cached roots every N minutes (0 = off)
```

### Memory writes and auto-archive

- `memoryWriteMode` controls whether the model may write long-term memory (only `wolf_learn` / `wolf_bug` cerebrum/buglog writes):
  - `auto` (default): the model may call `wolf_learn` / `wolf_bug` at any time.
  - `approve`: every write asks for approval through DSH's native prompt; the prompt shows whether the target is the current scope or workspace total memory.
  - `manual`: the model may not call `wolf_learn` / `wolf_bug` to write cerebrum/buglog; record entries yourself with `/wolf-cli memory add <section> <entry>` or `/wolf-cli memory bug <error> <fix>`, or by editing `.dshwolf/cerebrum.md` / `buglog.json`. Searching with `wolf_bug`, `wolf_status` handoff writes, and the automatic action log on file writes are not gated by this switch; direct file edits cannot be prevented by the plugin.
- `memoryAutoArchive` (on by default) only archives old `memory.md` action rows: a cheap, silent due-check runs at first-turn start, and the archive runs at the end of the first turn (`turn/end`). Rows older than `memoryArchiveDays` (default 30) move to `.dshwolf/archive/`; the newest `memoryArchiveKeep` (default 20) rows always stay, and `memory.md` keeps a restore pointer. If the first turn does not end normally (for example an abrupt exit), the next session's first turn end retries.
- `statusAutoArchive` (on by default): when `STATUS.md` exceeds `state_budgets['STATUS.md']` (default 1000 tokens), the next `wolf_status` write moves `## ✅ Done` entries beyond `statusArchiveKeep` (default 10) to `.dshwolf/archive/STATUS-<timestamp>.md`, keeping the newest N and a restore pointer; `## 🚀 Next phase` and `## 🧭 Notes` stay untouched.
- cerebrum size check (static): the threshold is the plugin setting `cerebrumWarnTokens` (default 2000 tokens; 0 = fall back to the workspace `state_budgets['cerebrum.md']`). When over, a new session's digest adds a `## Memory pressure` reminder telling the model to ask you to compress it; `wolf_report` and `wolf_learn` use the same threshold and report the warning. Reminder only — nothing is auto-trimmed or rewritten; compression is left to the model in-session. `/wolf-cli status` also shows the cerebrum size against the effective threshold (a standalone `dshwolf status` still uses the workspace `state_budgets`).
- `buglog.json` has automatic archiving (`buglogAutoArchive` on by default): like memory, detection runs at first-turn start and archiving at the end of the first turn; records older than `buglogArchiveDays` (default 90) beyond the newest `buglogArchiveKeep` (default 50) move verbatim into `.dshwolf/archive/buglog-<timestamp>.json`, and `buglog.json` keeps an `archives` restore pointer at the top level. The FTS cache is invalidated, so search covers live records only. You can also trigger it manually with `dshwolf bug archive [--days=N] [--keep=N]`.
- `cerebrum.md` has no automatic trimming; over-limit is reminder-only and compression is left to the model in-session.

### Workspace activation

`enabled` is the master switch; `workspaceMode` decides where the plugin is active:

| Mode | Behavior |
|---|---|
| `all` (default) | Active in every workspace |
| `only` | Active only in the listed workspaces |
| `except` | Active in every workspace except the listed ones |

List entries come from the workspaces registered in DSH. The settings page shows a
**single workspace list**: ticking a workspace writes both `workspaceIds` (the DSH
workspace id) and `workspaces` (the workspace's folder paths). Matching prefers
the workspace id resolved for the session and falls back to paths when no
workspace resolves (for example command-line or headless sessions). Several
workspaces can share one main directory, so the id is the workspace's identity.

In an out-of-scope workspace: `wolf_*` tools return an error, and the session
digest, read/write interception, watchers and auto-rescan are skipped without
creating a `.dshwolf/` directory. `enabled: false` turns the plugin off globally.

**The workspace switch is the trust boundary.** An enabled workspace runs the
full plugin (including `.dshwolf/OPENWOLF.md` and learned memory content); an
out-of-scope workspace runs nothing — there is no partial injection or silent
skip.

### Folder-level memory (scope boundaries)

Every folder has its own local brain at `<folder>/.dshwolf/`, holding that scope's
code map, scan state, and memory (`STATUS.md`, `cerebrum.md`, `memory.md`,
`buglog.json`, …). Any nested `.dshwolf/` marks a **scope boundary**: parent scans
never enter that subtree, `wolf_map` lists the excluded nested scopes, and
cross-scope reads/writes are not recorded in the parent scope.

A single-folder workspace uses only this layer. Folder-level config
(`token-ledger.json`, `cron-tasks.json`, `config.json`) also stays in each
folder's `.dshwolf/`.

### Workspace-level total memory (multi-folder workspaces)

This is a separate layer from both activation and scope boundaries, created only
for multi-folder workspaces:

- `workspaceMemory: auto` (default): create when the workspace environment has two
  or more folders; `always`: always create; `never`: off.
- Location: `$DSH_HOME/data/dsh-openwolf/workspaces/<workspaceId>/` (`STATUS.md`,
  `cerebrum.md`, `buglog.json`, `config.json` — total memory creates only the
  files it uses: no `memory.md` / `OPENWOLF.md` / `cron-tasks.json` /
  `workspace.json`. `STATUS.md` / `cerebrum.md` / `buglog.json` hold
  cross-folder facts only; per-folder details stay in that folder's `.dshwolf/`);
  session runtime state in
  `$DSH_HOME/state/dsh-openwolf/workspaces/<workspaceId>/sessions/`; rebuildable
  caches (such as the buglog FTS index) in
  `$DSH_HOME/cache/dsh-openwolf/workspaces/<workspaceId>/`.
- Session startup injects the workspace summary, then the current scope digest;
  other scopes are not injected by default.
- `wolf_status` / `wolf_learn` / `wolf_bug` read and write the current scope by
  default; pass `target: 'workspace'` to use workspace total memory explicitly.
- Single-folder workspaces keep using only `<folder>/.dshwolf/`. Going from one
  folder to several only creates the total-memory skeleton and never merges
  existing folder brains; going back to one folder keeps the total memory
  (dormant) without deleting it.

`sessionDigestBudgetTokens`, `rescanIntervalHours`, and `symbolThresholdTokens`
live only in the plugin settings; `.dshwolf/config.json` keeps per-agent
`budgets`, `state_budgets`, and `dashboard`.

A later layer can override the whole row by `id`, so deployments keep their
own defaults.

## Mutual exclusion and stale config cleanup

`@frankrwu/dsh-openwolf` and the upstream `dsh-openwolf` are mutually exclusive:
one profile can install only one. Both are bundles that insert row id `openwolf`,
register the same tools (`wolf_map`, `wolf_file`, …), and ship the `dshwolf`
command. DSH's plugin market has no conflict declaration field, so this package
refuses to load when its tool names are already registered by another plugin,
and `dshwolf harness status` flags a profile that has both.

If saving settings keeps saying "Save was rejected — check the values and try
again", the values are usually fine. The profile's `cordis.patch.yml` may still
contain a duplicate insert left by an older install:

```yaml
- insert:
    - id: openwolf
      name: '@frankrwu/dsh-openwolf'
```

This package is a bundle and already inserts the `openwolf` row from its own
`cordis.patch.yml`. Inserting the same row id in the profile composes two
`openwolf` rows, so DSH's post-write check rejects every settings save. Run:

```bash
dshwolf harness status          # read-only: stale inserts and upstream conflicts
dshwolf harness clean           # preview the rows that would be removed
dshwolf harness clean --write   # back up cordis.patch.yml, then remove them
```

`harness clean` removes only this package's duplicate `insert` rows. It keeps
the `- id: openwolf` config override and never uninstalls upstream
`dsh-openwolf`; resolve a mutual-exclusion conflict by removing one through DSH.

## Limitations

- **Measured vs estimated** — measured figures come from the harness token
  meter and are exact; heuristic estimates are a char-ratio approximation.
- **Multi-agent wiring is N/A** — openwolf hooks external
  agents (Claude Code/Codex/OpenCode/Gemini/Cursor); dsh-openwolf targets
  DeepSeek Harness only (one brain serves every DSH session and subagent) and
  does not host those agents.
- **The cron engine is self-contained** — zero token per run, chosen
  deliberately over the harness's model-facing scheduler (which burns an LLM
  turn per trigger).
- **Dashboard is a server-rendered single page** (zero deps) with a panel
  subset, not a React SPA.
- **Root-level `.gitignore` only** — nested `.gitignore` files and
  `git check-ignore` exactness are not supported yet.
- **Read hints ride the result** — `tools/post-execute` attaches hints as
  result context; `duplicateReadMode: deny` uses `tools/pre-execute` to block
  before the read runs.
- **Import graphs are heuristic** — `find` / `map` use import parsing +
  PageRank without tsconfig paths, Node package resolution, or Ruby/PHP imports.
- **Buglog FTS** uses `node:sqlite` on Node 22.5+ and falls back to substring
  matching on older versions; SQLite unicode61 tokenization is imperfect for
  CJK, which also falls back to substring matching.
- **Bash governance** covers `bash` and `winbash` (not PowerShell syntax);
  test/build output is advisory by default, and an original cache pointer is
  emitted only after the cache write succeeds.
- **Digest injection depends on the agent lifecycle** — a session resumed from
  a persisted log skips the digest only when it already has history; a blank
  persisted session (the New Session page before the first message) still gets
  it.
- Found something broken? [File an issue](https://github.com/swordsoul646/dsh-openwolf/issues).

## Maintenance and Development

The implementation, context management, project anatomy, token measurements,
security details, and development workflow live in
[MAINTAIN-en.md](MAINTAIN-en.md). Version alignment with openwolf is in
[docs/VERSION-ALIGNMENT.md](docs/VERSION-ALIGNMENT.md); behavior differences
from upstream are in [docs/UPSTREAM-DIFF.md](docs/UPSTREAM-DIFF.md).

## License

MIT — an implementation of the code-map/context-brain idea; this release
contains no code from openwolf (AGPL-3.0), which is used only as a behavioral
reference. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for the full license and
upstream attribution. Built for
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).
