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

<p align="center">
  <a href="#quick-start"><b>Quick Start</b></a> &nbsp;&middot;&nbsp;
  <a href="#what-it-creates"><b>What It Creates</b></a> &nbsp;&middot;&nbsp;
  <a href="#initialize-and-keep-it-fresh"><b>Initialize</b></a> &nbsp;&middot;&nbsp;
  <a href="#how-it-works"><b>How It Works</b></a> &nbsp;&middot;&nbsp;
  <a href="#token-intelligence"><b>Token Intelligence</b></a> &nbsp;&middot;&nbsp;
  <a href="#dashboard"><b>Dashboard</b></a> &nbsp;&middot;&nbsp;
  <a href="#commands"><b>Commands</b></a> &nbsp;&middot;&nbsp;
  <a href="CHANGELOG.md"><b>Changelog</b></a>
</p>

English | [中文](README.md)

> **This is a DeepSeek Harness plugin, not the upstream OpenWolf CLI.**
> `dsh-openwolf` (npm package `@frankrwu/dsh-openwolf`) runs as a DSH plugin and
> ships the `dshwolf` command for init/index/diagnostics; it is **not** the
> [`openwolf`](https://github.com/cytostack/openwolf) command-line tool for
> Claude Code, Codex, OpenCode, Gemini, Cursor, and other external agents, and it
> shares neither configuration nor brain directories with it. The feature design
> follows upstream OpenWolf; the code is an independent MIT implementation.

---

| Without dsh-openwolf | With dsh-openwolf |
|---|---|
| The agent rereads a file it already saw (~2,000 tokens) | It reads the one-line description first, or skips the read entirely |
| Whole-file reads just to find one function | Symbol-level hints give exact line ranges for `offset`/`limit` reads |
| Context compaction wipes what the session did | A PreCompact snapshot and restore keep the work in context |
| Every session starts from a cold prompt | A budget-capped session digest preloads goals, known mistakes, recent fixes, and the project map |
| No idea where your tokens went | Usage measured from the harness token meter, plus a live local dashboard |

---

## Why dsh-openwolf?

Coding agents are powerful but they work blind. An agent does not know what a
file contains until it opens it. It cannot tell a 50-token config from a
2,000-token module. It rereads the same file in one session without noticing,
forgets your corrections between sessions, and loses everything when its
context window compacts.

dsh-openwolf gives the harness a second brain that fixes all of that —
inspired by [OpenWolf](https://github.com/cytostack/openwolf), the command-line
tool for Claude Code / Codex / OpenCode and other coding agents — implemented
from scratch as a **native DeepSeek Harness plugin** (MIT, no code from the AGPL
reference):

- **Context management.** A budget-capped digest of your project's most
  valuable state (current goals, known mistakes, fixed bugs, the project map)
  is injected at every session start. A compaction snapshot plus a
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
> resolvable from the profile's `node_modules`). `dshwolf` no longer edits
> profiles itself: `harness add` was removed and `init --agent` only prints
> the matching `dsh plugin` command. Both frontends then work side by side —
> CLI for humans and cron, plugin for sessions, one shared brain. DSH is the
> agent platform, so DSH's own plugin management owns "wiring" instead of
> OpenWolf's hook-file installation.

Installing from a git URL or a local checkout needs extra build
authorization — see [Installing from Source](docs/INSTALL-FROM-SOURCE.md) for
that path.

**What you get after installing** (all of it, no extra setup):

| Area | What's there |
|---|---|
| In-session tools | `wolf_map` · `wolf_file` · `wolf_refresh` · `wolf_scan` · `wolf_init` · `wolf_status` · `wolf_learn` · `wolf_bug` · `wolf_report` · `wolf_schedule` |
| Automatic behavior | session-start digest, repeated-read warnings, symbol line-range hints, write action log, compaction survival |
| CLI commands | init · scan · scan --check · status · report · bug search · cron · register · update · backups · restore · dashboard · daemon |
| Dashboard | live local panel: tokens, context health, anatomy, activity, cron |

Every command is described with a use case in [Commands](#commands), and the
self-maintenance story (what initializes, what stays fresh, when you actually
need a manual command) is in [Initialize and Keep It Fresh](#initialize-and-keep-it-fresh).

## What It Creates

The first scan creates a `.dshwolf/` directory in your workspace:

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
| `.gitignore` | Keeps `.dshwolf/` untracked (an existing user `.gitignore` is not overwritten) |
| `OPENWOLF.md` | The operating protocol your agents follow |
| `cache/` | Disposable derived caches: Bash originals, buglog FTS index |
| `archive/` | Old memory rows moved by `memory archive` |

> **Why `.dshwolf/` and not `.wolf/`?** The upstream
> [OpenWolf](https://github.com/cytostack/openwolf) command-line tool (for
> Claude Code / Codex / OpenCode / Gemini / Cursor and other external agents)
> uses a `.wolf/` brain. Keeping ours in a separate `.dshwolf/` directory means
> both independent tools can manage the **same workspace** without overwriting
> each other's config, ledger, or memory. Migrating from this plugin's old
> `.wolf/` location (pre-0.9): `mv .wolf .dshwolf`. Migrating from the upstream
> OpenWolf CLI: `dshwolf import-openwolf`.
> (The file *formats* follow the OpenWolf behavioral spec — cerebrum,
> STATUS, buglog, memory — so a project can adopt either or both brains.)

## Initialize and Keep It Fresh

**Nothing needs manual setup** — the plugin initializes the brain lazily on
its first use in a workspace and rescans automatically:

- **First contact**: the first `wolf_*` tool call (or the first session with
  `injectAgentsMd`) creates `.dshwolf/` (with its `.gitignore`), scans the
  workspace once, and writes the pointer snippet (default) or full map into
  `AGENTS.md` according to `agentsMdBlock`. No `init` step required.
- **Auto-refresh**: a debounced watcher rescans on file changes; `write`/`edit`
  results re-analyze the single changed file immediately, so the map and
  `anatomy.md` stay fresh while you work.
- **Session-start digest**: every new session gets a budget-capped progressive
  digest (state-file index, filled STATUS, top 3 Do-Not-Repeat rules,
  `always: true` files, and the OPENWOLF.md protocol); scan freshness is
  reported by `wolf_scan`.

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

## How It Works

```
Session starts
    |
The plugin injects a token-budgeted digest: current goals, known mistakes,
recent bug fixes, project map pointer
    |
Agent decides to read a big file
    |
The plugin: "auth.ts (~2,900 tok). Symbols: validateToken L82-140 ~450 tok.
Read with offset/limit to fetch just the part you need."
    |
Agent edits files
    |
The plugin updates the index under a cross-process lock, logs the action,
and refreshes the changed file's entry
    |
Context compacts mid-session
    |
The plugin snapshots state before compaction and re-injects a digest of the
files already modified, so the agent does not redo finished work
    |
Session ends
    |
The plugin reads the real token usage from the harness token meter into
the ledger
```

The code map reaches context through two paths: by default the plugin maintains
a **short pointer block** in `AGENTS.md` (`snippet`, pointing at
`.dshwolf/OPENWOLF.md` / `cerebrum.md` / `anatomy.md`; your own content is never
touched, an identical block is never rewritten), while the full map stays in
`.dshwolf/anatomy.md` and the `wolf_map` tool. Set `agentsMdBlock: map` to write
the full code map into the managed `AGENTS.md` block as before.

## Context Management

- **Session digest.** The highest-value state is pushed into the model's
  context at session start, capped to a configurable token budget. Section
  costs are priced with the harness token meter's heuristic when available.
  The model gets what it needs without reading six files.
- **Compaction survival.** A `compaction/start` snapshot; after compaction the
  digest lists the files already modified with a pointer to the action log.
  Resume and compaction no longer reset tracking.
- **Staleness detection.** Scans pin the git HEAD. If the HEAD moves or the
  scan ages out, the agent is told to rescan before trusting the map. A wrong
  index is never silently trusted.
- **STATUS.md handoff.** End-of-phase state lives in one small document, so a
  fresh session reaches productive context in a single read.
- **Housekeeping reminders.** Sparse cerebrum → use `wolf_learn`; empty
  buglog → use `wolf_bug`. The plugin nudges, the model feeds the brain.

## Project Anatomy

The index is a durable store (`anatomy-index.json`) with a rendered,
human-readable view (`anatomy.md`). Writers coordinate through a
cross-process lock, so concurrent hook fires cannot lose entries. Edits made
to the markdown by hand are detected by content hash and absorbed additively.

Files above 500 estimated tokens also index their top-level symbols:

```
- `shared.ts` (~3,200 tok)
  - fn `parseAnatomy` L82-104 (~180 tok)
  - fn `serializeAnatomy` L106-129 (~200 tok)
```

Before the agent reads a large file, the hint lists the biggest symbols with
line ranges so it can fetch one function with offset/limit instead of the
whole file. Hints are suppressed automatically if the file changed since
indexing; a stale range is never allowed to misdirect a read. Symbol support
today: TypeScript, JavaScript, Python, Go, Rust, Java (lezer CST parsing,
optional dependencies — other languages fall back to the regex heuristic).

## Token Intelligence

Estimates are useful; measurements are trustworthy. The plugin reads real
usage from the harness token meter (`ctx.tokenMeter`, provider-reported) and
upserts it into the ledger per session:

```bash
dshwolf report
```

```
token ledger: 12 sessions
measured (harness token meter): ~1,549,658 tokens
estimated (heuristic): ~1,420,011 tokens
current session: ~57,489 tokens
```

**Measured A/B in DeepSeek Harness** (same 1-read/1-edit task on identical
3-file fixtures, provider-reported totals):

| Run | Reads | Edits | Billed tokens |
| --- | --- | --- | --- |
| with dsh-openwolf | 1 | 1 | 39,164 |
| without | 1 | 1 | 35,488 |
| **delta** | | | **+3,676 (+10%)** |

**Reading this honestly**: on a minimal one-read task the plugin is a *net
overhead* — its fixed costs dominate. The savings mechanism (avoiding
re-reads, offset/limit reads, map-first navigation) only pays off once a
session reads multiple files or re-reads the same file. The reference
project's field data (heuristic estimates) averaged **~65.8% token reduction
across 20 projects / 132 sessions, with 71% of repeated reads caught**.
Expect the plugin to **break even once a session touches a handful of files
or runs long**.

What the plugin adds per session:

| Component | Per | Size |
| --- | --- | --- |
| Session digest (+ housekeeping reminder) | session start | ≤ 1,500 tokens (config) |
| `AGENTS.md` block (when `injectAgentsMd`) | session baseline | default `snippet` (a few dozen tokens); `map` mode ≤ `maxMapBytes` (16 KiB ≈ 4k tokens) |
| 10 `wolf_*` tool schemas | every request | ≈ 1–2k tokens (KV-cache prefix-stable) |
| 2 skill catalog entries | session baseline | ≈ 100 tokens |

For one-shot tiny tasks, consider `digestEnabled: false` /
`injectAgentsMd: false` / a smaller `maxMapBytes`, or keep the default
`agentsMdBlock: snippet`.

## Security

- The dashboard binds to 127.0.0.1 and requires a per-project token
  (timing-safe comparison) for all API access; the token may live in a
  `--token-file` (created `chmod 600`) so it never appears on argv.
- Every dynamic process invocation uses argument arrays; no shell
  interpolation anywhere.
- Path traversal guards on all file access.
- Secret-bearing files (keys, keystores, credential files, `.npmrc`, `.env`
  and friends) never enter the index, hints, or logs; templates
  (`.env.example`) stay indexable.
- A security regression suite runs with `pnpm test`.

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

## Commands

All commands take an optional directory (default: current working directory).
They are grouped by what you are trying to do:

**Brain lifecycle**

| Command | What it does | When to use it |
|---|---|---|
| `dshwolf init [dir]` | Create `.dshwolf/` (idempotent); `--agent <profile>` only prints the matching `dsh plugin` command and does not edit profiles | Usually unnecessary — the brain initializes itself on first use |
| `dshwolf scan [dir]` | Rebuild the project index, render `anatomy.md`, inject `AGENTS.md` | After a big change outside the harness (e.g. `git pull`) when you want the map rebuilt now |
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
| `dshwolf harness status` | List DSH profiles and whether each has `@frankrwu/dsh-openwolf` wired | "Which of my profiles already have the plugin?" |

Wire the plugin through DSH itself: `dsh plugin --profile <name> add
@frankrwu/dsh-openwolf`, or **Plugins → Add plugin** in the DSH GUI.
`dshwolf harness add` was removed.

**Memory and bugs**

| Command | What it does | When to use it |
|---|---|---|
| `dshwolf bug search <term>` | Search `.dshwolf/buglog.json` | Before re-debugging something that may already be fixed |
| `dshwolf memory archive [--days=N] [dir]` | Move older memory rows into `.dshwolf/archive/`, keeping the latest 20 and a restore pointer | When the memory log grows long |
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

Global flags: `dshwolf --help` (grouped usage) and `dshwolf --version` work
anywhere; a bare `dshwolf` also prints the help. Subcommand groups have their
own help too — `dshwolf cron --help`, `dshwolf daemon --help`,
`dshwolf bug --help`, `dshwolf harness --help` (or just the group name). The
old `wolf` name still works as an alias.

## Requirements

- Node.js **>= 20.19.0** (`engines.node`)
- DeepSeek Harness **^0.4.0-alpha.1** (`engines.dsh`)
- Host packages used at runtime (`peerDependencies`): `@deepseek-ai/dsh-tools`,
  `@deepseek-ai/dsh-skill`, `@deepseek-ai/dsh-llm`, and `@deepseek-ai/dsh-session`
  at `>= 0.1.0-rc.6`; `@deepseek-ai/cordis` at `^4.0.1`
- A DeepSeek Harness profile (any: `web`, `headless`, …)
- Windows, macOS, or Linux

Verified to load on DSH `0.4.0-alpha.1` (the `wolf_*` tools and skills register).

> The host contract lives in `package.json` (`engines.dsh` + `peerDependencies`), which is
> what the plugin market reads to decide compatibility. `@deepseek-ai/dsh-session` is a peer
> because it owns the session-format generation (`SESSION_FORMAT_VERSION`): a host that
> changes the format must be visible in the declaration.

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
    workspaces: []            # workspace root paths; ~ and quoted pastes are accepted
    maxMapBytes: 16384        # cap on the injected/returned map text (bytes)
    maxFileBytes: 65536       # files larger than this are listed, not opened
    maxFiles: 4000            # hard cap on scanned files per workspace
    watch: true               # debounced watcher rescans on file changes
    injectAgentsMd: true      # maintain the AGENTS.md managed block
    agentsMdBlock: snippet    # snippet (default, short pointer) | map (full code map)
    useGitignore: true        # honor the root .gitignore
    symbols: true             # extract top-level symbols
    symbolBackend: auto       # auto | regex | lezer (CST parsing)
    sessionDigestBudgetTokens: 1500   # cap on the injected session digest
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

**Per-workspace activation:** `workspaceMode: only` activates the plugin only in
the listed workspaces; `except` excludes them; `all` activates it everywhere. In
an out-of-scope workspace `wolf_*` tools return an error, and the session digest,
read/write interception, watchers and auto-rescan are skipped without creating a
`.dshwolf/` directory. `enabled: false` turns the plugin off globally.

**The workspace switch is the trust boundary.** An enabled workspace runs the
full plugin (including `.dshwolf/OPENWOLF.md` and learned memory content); an
out-of-scope workspace runs nothing — there is no partial injection or silent
skip. The upstream protected-runtime/ACL gate (always false on win32) is not
used.

`sessionDigestBudgetTokens`, `rescanIntervalHours`, and `symbolThresholdTokens`
live only in the plugin settings; `.dshwolf/config.json` keeps per-agent
`budgets`, `state_budgets`, and `dashboard`. Those three old keys in
`.dshwolf/config.json` are no longer read.

A later layer can override the whole row by `id`, so deployments keep their
own defaults.

## Limitations

- **Measured vs estimated** — measured figures come from the harness token
  meter and are exact; heuristic estimates are a char-ratio approximation.
- **Multi-agent wiring is N/A** — the upstream OpenWolf CLI hooks external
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
- **The workspace switch is the trust boundary** — an enabled workspace runs
  the full plugin (including `.dshwolf/OPENWOLF.md` and memory content); an
  out-of-scope workspace runs nothing, with no partial injection or silent
  skip, and no upstream protected-runtime/ACL gate (always false on win32).
- **Digest injection depends on the agent lifecycle** — sessions resumed from
  a persisted log skip the digest (history is intact, matching OpenWolf's
  resume behavior).
- Found something broken? [File an issue](https://github.com/swordsoul646/dsh-openwolf/issues).

## Development

```sh
pnpm install
pnpm build        # tsc → lib/
pnpm test         # node --test, in-process
```

The package is **erasable TypeScript** with `rewriteRelativeImportExtensions`,
so `node` can run `src/` directly for tests while `tsc` emits the ESM `lib/`
for publication. `prepare` builds from source, which is what makes git-based
installs work. For running a local checkout inside a real harness profile,
see [Installing from Source](docs/INSTALL-FROM-SOURCE.md).

## License

MIT — an independent implementation of the code-map/context-brain idea, with
no code from any AGPL-licensed project. Built for
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).
