# Maintainer Guide (MAINTAIN)

For maintainers and contributors. Installation and usage live in
[README-en.md](README-en.md).

Terms: **dsh-openwolf** is this project (npm `@frankrwu/dsh-openwolf`,
repository `swordsoul646/dsh-openwolf`); **upstream** is
`hawk2048/dsh-openwolf`; **openwolf** is the CLI tool maintained at
[`cytostack/openwolf`](https://github.com/cytostack/openwolf).

## Document index

| Document | Purpose |
| --- | --- |
| [README-en.md](README-en.md) | install, usage, commands, configuration |
| [docs/VERSION-ALIGNMENT.md](docs/VERSION-ALIGNMENT.md) | version alignment with openwolf |
| [docs/UPSTREAM-DIFF.md](docs/UPSTREAM-DIFF.md) | behavior differences from upstream |
| [docs/OPENWOLF-2.5.3-GAP.md](docs/OPENWOLF-2.5.3-GAP.md) | openwolf 2.0.1 → 2.5.3 changes and adaptation status |
| [docs/SELF-USE-EVIDENCE.md](docs/SELF-USE-EVIDENCE.md) | archived old-proxy historical snapshots (no longer updated) |
| [docs/OPENWOLF-PORT.md](docs/OPENWOLF-PORT.md) | v0.2 port plan (historical snapshot) |
| [docs/REPLICATION-REVIEW.md](docs/REPLICATION-REVIEW.md) | replication review (historical) |
| [docs/ROADMAP.md](docs/ROADMAP.md) | v0.2 roadmap (historical proposal) |
| [docs/INSTALL-FROM-SOURCE.md](docs/INSTALL-FROM-SOURCE.md) | install from source or a local checkout |
| [docs/RELEASING.md](docs/RELEASING.md) | release flow (tag-triggered npm trusted publishing) |
| [CHANGELOG.md](CHANGELOG.md) | version history |

## Frozen scope (no active iteration)

These keep their current implementation and defaults with no active iteration (no
new work, no enhancements); sync only when the openwolf project later ships a
corresponding change. Freezing is neither removal nor a default change. Core
features (pre-indexing, anatomy hints, duplicate-read interception, session
digest, STATUS/cerebrum/buglog, handoff) continue to be iterated.

| Feature | Current scope | Sync trigger |
| --- | --- | --- |
| Bash/`winbash` output governance | `src/bash-governor.ts` (family-aware condensing, originals cache, bash read dedupe) and `bashOutput*` config | corresponding openwolf change |
| Savings metering | token-ledger `saved_tokens`/`saved_by_source` and `wolf_report` savings stats (no release-time savings table) | corresponding openwolf change |

## How It Works

```
Session starts
    |
The plugin injects a token-budgeted progressive digest: state-file index,
filled STATUS next phase, top 3 Do-Not-Repeat rules, the OPENWOLF.md protocol,
and `always: true` files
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

The plugin does not write `AGENTS.md`: the protocol and state are delivered to
the model by the session-start digest, and the full map stays in
`.dshwolf/anatomy.md` and the `wolf_map` tool.

## Profile patches and mutual exclusion

- This package installs as a bundle: its own `cordis.patch.yml` inserts row id
  `openwolf`. A profile's `cordis.patch.yml` should only carry the
  `- id: openwolf` config override; `- insert: - id: openwolf
  name: '@frankrwu/dsh-openwolf'` is a leftover from an older install. The
  duplicate insert composes two rows with the same id, and after a write
  `dsh-settings` compares the first (config-less) row, so every settings save
  is rejected (the page only shows the generic "Save was rejected").
- When the settings page reports a rejected save, the plugin Host locates the
  running profile's patch through `settings.prepareDocument()` (falling back to
  `DSH_PROFILE_DIR/cordis.patch.yml`) and calls `repairProfileDir()`, which
  confirms the package is in `dsh.profile.bundles` and its bundle patch inserts
  `openwolf`, then backs up and removes the stale rows. See
  `src/harness-profile.ts`: removal works on yaml AST ranges, one full line per
  node, preserving other comments and `!!js` expressions. The settings page
  triggers it with `POST /openwolf/api/repair-settings` and retries the save.
- Upstream `dsh-openwolf` is mutually exclusive with this package (same row id,
  same nine `wolf_*` tools, same CLI, same `.dshwolf/`). On startup the plugin
  throws if `wolf_*` names are already registered, telling the user to keep
  only one; a profile with both fails to load.

## Context Management

- **Session digest.** Progressive disclosure: a state-file index (one line per
  file), the filled STATUS next phase, the top 3 Do-Not-Repeat rules, the
  OPENWOLF.md protocol body, and frontmatter `always: true` files are injected
  at session start, capped to a configurable token budget. Section costs are
  priced with the harness token meter's heuristic when available. The model
  gets what it needs without reading six files.
- **Compaction survival.** A `compaction/start` snapshot; after compaction the
  digest lists the files already modified with a pointer to the action log.
  Resume and compaction no longer reset tracking.
- **Staleness detection.** Scans pin the git HEAD; when the HEAD moves or the
  scan ages out, `wolf_scan` and the dashboard report it, and the agent is told
  to rescan before trusting the map. A wrong index is never silently trusted.
- **STATUS.md handoff.** End-of-phase state lives in one small document, so a
  fresh session reaches productive context in a single read.
- **Housekeeping reminders.** Sparse cerebrum → use `wolf_learn`; empty
  buglog → use `wolf_bug`. The plugin nudges, the model feeds the brain.
- **Rule reinjection.** Every `reinjectionInterval` tool calls re-injects the
  top 3 Do-Not-Repeat rules (0 = off).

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
session reads multiple files or re-reads the same file. openwolf's field data
(heuristic estimates) averaged **~65.8% token reduction across 20 projects /
132 sessions, with 71% of repeated reads caught**. Expect the plugin to
**break even once a session touches a handful of files or runs long**.

**Self-use sample (old proxy, 2026-12-25 snapshot, archived)**: 23 sessions with measured
usage, ~3.93M measured tokens, ~19.1k injected by dsh-openwolf (0.49%); the 7
retained hook sessions recorded 44 reads, 35 of them ranged, and the 20 touched
files would cost 84.5k tokens if read in full. The
ledger now records `saved_tokens` directly (openwolf's own estimated net savings).
See [docs/SELF-USE-EVIDENCE.md](docs/SELF-USE-EVIDENCE.md) for the archived
old-proxy historical snapshots.

What the plugin adds per session:

| Component | Per | Size |
| --- | --- | --- |
| Session digest (+ housekeeping reminder) | session start | ≤ 1,500 tokens (config) |
| 9 `wolf_*` tool schemas | every request | ≈ 1–2k tokens (KV-cache prefix-stable) |
| 2 skill catalog entries | session baseline | ≈ 100 tokens |

For one-shot tiny tasks, consider `digestEnabled: false` / a smaller
`maxMapBytes`.

## Security

- The in-app dashboard data routes are same-origin `/openwolf/api/*` on DSH's
  own web server, registered with `auth: 'required'`; access uses the DSH
  owner session, with no extra port or per-project token. The old standalone
  dashboard server and its token auth were removed in 0.17.0.
- Every dynamic process invocation uses argument arrays; no shell
  interpolation anywhere.
- Path traversal guards on all file access.
- Secret-bearing files (keys, keystores, credential files, `.npmrc`, `.env`
  and friends) never enter the index, hints, or logs; templates
  (`.env.example`) stay indexable.
- A security regression suite runs with `pnpm test`.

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

Release flow: [docs/RELEASING.md](docs/RELEASING.md). CI:
`.github/workflows/ci.yml` (day-to-day gate) and
`.github/workflows/release.yml` (tag-triggered npm trusted publishing and
GitHub Release).
