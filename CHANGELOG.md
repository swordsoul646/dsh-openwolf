# Changelog

All notable changes to **dsh-openwolf** are tracked here. The project follows a
`0.x.0` minor-release cadence; `rc` builds are released to the `rc` npm tag and
promoted to `latest` when verified. Version history follows
[Keep a Changelog](https://keepachangelog.com/) loosely (added / changed / fixed).

## [Unreleased]

## [0.18.0] — 2026-12-31

### Added

- **Dashboard rescan button.** The side-panel header now has a Rescan button
  that runs the same full scan as `wolf_refresh` / `dshwolf scan` for the
  selected workspace (POST `/openwolf/api/refresh`), then reloads the current
  tab so a stale-map warning clears immediately.
- **Static OpenWolf write-back (`dshwolf export-openwolf`).** Writes settled
  `.dshwolf/` memory (`cerebrum.md`, `buglog.json`, `STATUS.md`) into `.wolf/`
  without a model: append-only merge, create when `.wolf/` is absent, back up
  an existing `.wolf/` to `.wolf-backups/<timestamp>/`, and upsert a marker
  block in `.wolf/OPENWOLF.md`. `STATUS.md` follows
  `--status=auto|keep|overwrite` (auto picks the newer file). `memory.md`,
  anatomy, config and runtime data are never exported.

### Changed

- **Settings save recovery is built in.** When the settings page reports a
  rejected save, it asks the Host to check the running profile's
  `cordis.patch.yml` (POST `/openwolf/api/repair-settings`). If the patch
  carries a stale duplicate `insert` row for this package, the Host backs it
  up, removes only those rows, and the page retries the save. The
  `dshwolf harness` command family (`status` / `clean`) is removed.
- **Project registry commands removed.** `dshwolf register`, `dshwolf unregister`,
  and `dshwolf update` are removed along with the machine-local project
  registry; DSH's own workspace management and the plugin's automatic rescan
  replace them. `dshwolf backups` / `restore` and `import-openwolf` stay.

### Removed

- **Auto-rescan timer.** The `autoRescanMinutes` option and its in-process
  periodic rescan are removed; freshness stays with the file watcher and the
  incremental cold-start refresh from the durable index.
- **Release-time savings table.** The generated summary table in
  `docs/SELF-USE-EVIDENCE.md`, its `npm run evidence` script and test are
  removed; the document is archived and keeps only the old-proxy historical
  snapshots.

## [0.17.0] — 2026-12-30

### Added

- **In-app side-panel dashboard.** The DSH client half now registers an
  OpenWolf tab in the right side panel's guide. Its tabs cover Tokens, Context
  health, Anatomy, Activity, and Bugs for the current session's workspace. The
  host exposes the same data on same-origin
  `/openwolf/api/{workspaces,report,context-health,anatomy,activity,bugs}`
  routes on DSH's own web server (owner-authenticated, no extra port or
  token).

### Removed

- **Standalone dashboard server.** `dshwolf dashboard` / `serve`, the
  background `daemon`, its HTML page, token auth and SSE stream are gone; the
  in-app side-panel tab replaces them. The shared read-only data builders moved
  to `src/dashboard-data.ts`.
- **Cron scheduling.** `dshwolf cron`, the `wolf_schedule` tool,
  `src/cron.ts`, the `cron-tasks.json` seed and the `dashboard` block in
  `config.json` are removed; the daemon was its only executor. Recover from
  git history if needed.
- **`dshwolf init` CLI command.** The brain already initializes lazily on first
  use, and the `wolf_init` tool covers explicit initialization; the CLI
  subcommand and its `--agent` hint are removed. Other CLI commands and
  `/wolf-cli` workspace targeting are unchanged.

## [0.16.0] — 2026-12-29

### Added

- **Token savings accounting.** The token ledger now records tokens openwolf
  avoided spending (`saved_tokens`, `saved_by_source`) per session and lifetime;
  duplicate-read denials (full reads and token-optimizer compressed previews)
  and bash output condensing are credited net of the notice cost. `wolf_report`
  exposes `totalSavedTokens` and the dashboard shows saved tokens in its token
  panels.
- **Per-turn ledger rows.** Each turn with activity appends one JSONL row to
  `.dshwolf/ledger/<session>.jsonl` with injected/saved deltas by source,
  blocked/warned read counts and the harness token-meter snapshot; deltas come
  from the cumulative ledger, so a plugin reload neither double counts nor
  drops activity.
- **Token-optimizer interop.** `wolf_map` results stay verbatim while
  `dsh-token-optimizer` is active, and duplicate reads whose content was
  compressed into a `SPILL_ID` are denied with a `retrieve_spill` hint. Both
  behaviours are gated on the optimizer's archive service and work regardless
  of hook order.

### Changed

- **Self-use evidence from the token ledger.** `npm run evidence -- --version
  vX.Y.Z` reads only `.dshwolf/token-ledger.json` and writes one summary row
  into `docs/SELF-USE-EVIDENCE.md`; it no longer walks anatomy indexes or hook
  session files, and archived historical snapshots are left untouched.

### Fixed

- **Watcher cleanup in tests.** Retries ENOTEMPTY cleanup in the scope-boundary
  test.

## [0.15.0] — 2026-12-28

### Added

- **Buglog auto-archive.** `buglogAutoArchive` (default on), `buglogArchiveDays`
  (default 90) and `buglogArchiveKeep` (default 50): stale records are detected
  at first-turn start and moved at the end of the first turn into
  `.dshwolf/archive/buglog-<timestamp>.json`, with a restore pointer left at the
  top level of `buglog.json`; the FTS index is invalidated and search covers live
  records only. `dshwolf bug archive [--days=N] [--keep=N] [--json] [dir]`
  triggers the same archive manually. The settings page exposes the three fields.
- **`/wolf-cli` target selection.** `--workspace` targets the current workspace's
  total memory, `--workspace=<id>` a specific workspace, `--folder=<path>` a
  specific folder's `.dshwolf`, and `--all` walks every enabled workspace's
  folders (with `--workspace`: every enabled workspace's total memory).
  Workspace targets support `status`, `memory add` / `memory bug`,
  `bug search` / `bug archive`; multi-target output is grouped per target and a
  failing target does not stop the rest. Standalone `dshwolf` still works by
  directory only.
- **Self-use evidence tooling.** `npm run evidence -- --version vX.Y.Z`
  regenerates `docs/SELF-USE-EVIDENCE.md` from the local `.dshwolf/` token
  ledger, anatomy index and hook session files; tests cover collection,
  rendering and upsert. Linked from MAINTAIN / MAINTAIN-en and the release guide.

### Changed

- **Workspace total memory writes only what it uses.** The total brain is
  created in minimal mode: no `memory.md`, `OPENWOLF.md`, `cron-tasks.json`,
  `workspace.json` or `scopes.json` is generated. `STATUS.md` / `cerebrum.md` /
  `buglog.json` hold cross-folder facts only; the session digest says so and no
  longer lists nested scopes.
- **`memoryWriteMode` clarified.** The switch only governs `wolf_learn` /
  `wolf_bug` writes to cerebrum/buglog. Approval prompts now show whether the
  target is the current scope or the workspace total memory, and the settings
  labels/hints say so. `wolf_status`, the automatic action log and direct file
  edits are unaffected.
- **npm README.** The English README is published as the standard `README.md`
  (the non-standard package.json `readme` field is gone); `README-en.md` is no
  longer packed, and the release workflow verifies the tarball contents.

### Fixed

- **Release README packaging.** The publish step swaps in the English README
  instead of relying on a non-standard `readme` field, so npm renders the
  English page and the tarball no longer ships a duplicate `README-en.md`.

## [0.14.2] — 2026-12-27

### Changed

- **DSH 0.4.0-rc.1 compatibility verified.** README and README-en now record
  verification on DSH `0.4.0-rc.1`; `engines.dsh` stays `^0.4.0-alpha.2`, which
  accepts the 0.4.0 prerelease line.
- **Dead `agent/session-start` listener removed.** DSH 0.4 emits
  `agent/created` with `source` and no longer emits `agent/session-start`, so
  the legacy listener and its `source === undefined` fallback are gone. The
  session digest is injected on `agent/created` only.

## [0.14.1] — 2026-12-27

### Fixed

- **Missing target directories now fail instead of being created.** Every
  workspace command requires its target directory to exist; only
  `dshwolf init` may create one. A mistyped or chat-forwarded positional (for
  example a `/wolf-cli status ...` sentence) no longer creates a stray
  directory with a default `.dshwolf/` inside it. `cron` positionals are also
  parsed correctly so the action/id is never mistaken for the target directory.

## [0.14.0] — 2026-12-26

### Added

- **Memory write modes.** `memoryWriteMode` (`auto` | `approve` | `manual`):
  `approve` asks through DSH's native approval flow before `wolf_learn` /
  `wolf_bug` writes; `manual` blocks model writes and points at the new manual
  CLI path (`dshwolf memory add` / `dshwolf memory bug`), which can be run in
  DSH via `/wolf-cli`. `wolf_bug` search stays allowed in every mode. Manual
  mode also tells the model in the session digest and skips the housekeeping
  reminders that nudge it to write.
- **Automatic memory archiving.** `memoryAutoArchive` (default on) checks for
  stale `memory.md` rows silently at first-turn start and archives them at the
  end of the first turn (`turn/end`). Rows older than `memoryArchiveDays`
  (default 30) move to `.dshwolf/archive/`; the newest `memoryArchiveKeep`
  (default 20) rows are always kept, with a restore pointer left in
  `memory.md`. If the first turn does not end normally, the next session's
  first turn end retries. The archive logic now lives in `WolfBrain` and is shared by the
  plugin and CLI; `memory archive` gains `--keep=N`.
- **STATUS Done archiving.** `statusAutoArchive` (default on) archives older
  `## ✅ Done` entries when `STATUS.md` exceeds its state budget
  (`state_budgets['STATUS.md']`, default 1000 tokens) on the next `wolf_status`
  write. The newest `statusArchiveKeep` (default 10) Done entries stay live;
  older ones move to `.dshwolf/archive/STATUS-<timestamp>.md` with a restore
  pointer. `## 🚀 Next phase` and `## 🧭 Notes` are untouched. The `wolf_status`
  result reports the archived count and path.
- **Cerebrum size check (static).** The threshold is the new plugin setting
  `cerebrumWarnTokens` (default 2000 tokens; `0` falls back to the workspace
  `state_budgets['cerebrum.md']`). When `cerebrum.md` exceeds it, the session
  digest adds a `## Memory pressure` reminder telling the model to ask the user
  to compress it; `wolf_report` and `wolf_learn` use the same threshold and
  report the warning. Nothing is trimmed or rewritten automatically. The
  settings page exposes the field, and `dshwolf status` reports the cerebrum
  size against the workspace `state_budgets`.
- **Settings.** The plugin settings page exposes the four new memory fields, the
  STATUS digest cap, the STATUS archive fields, and the cerebrum warning
  threshold.

### Changed

- `dshwolf memory archive` now uses the shared brain archive core and accepts
  `--keep=N` (previously fixed at 20).
- `dshwolf memory` also supports `add <section> <entry> [dir]` and
  `bug <error> <fix> [--file=<path>] [dir]` for manual writes.
- `/wolf-cli status` now reports the cerebrum size against the effective
  threshold (the plugin's `cerebrumWarnTokens`, falling back to the workspace
  `state_budgets['cerebrum.md']`), matching the reminder and `wolf_report`.
  A standalone `dshwolf status` still uses the workspace `state_budgets`.

### Fixed

- **Do-Not-Repeat ordering.** `appendCerebrum` prepends new entries to the
  section, but the session digest and rule reinjection took the last three
  bullets, so they injected the **oldest** rules. `extractTopRules` now takes
  the first three (newest), with a regression test covering the append →
  digest path.
- **STATUS digest cap.** The STATUS `## 🚀 Next phase` section now has its own
  token cap (`statusDigestBudgetTokens`, default 600) inside the total digest
  budget. Over-limit text is truncated with an ellipsis instead of the whole
  section being dropped, and it can no longer crowd out the protocol or the
  Do-Not-Repeat rules. Set `0` to use only the total budget. The settings page
  and both READMEs document the new field.

## [0.13.1] — 2026-12-26

### Fixed

- **Plugin list display name.** Added `locale/zh.json` and `locale/en.json`
  bundle metadata (`meta.title` / `meta.description`) so the Plugins list shows
  **dsh-openwolf** with a description instead of falling back to the scoped
  package name.
- **Duplicate workspace list in settings.** The settings page no longer renders
  two separate workspace checklists (`workspaces` paths and `workspaceIds` ids).
  A single checklist drives both: ticking a workspace stores its id and its
  folder paths, so sessions that resolve to a workspace match by id and
  unresolved ones (CLI/headless) fall back to paths.

### Changed

- **README readability.** The DSH support floor (`^0.4.0-alpha.2`) and Node
  requirement moved to the top; workspace activation, folder-level scope
  boundaries, and workspace-level total memory are documented as three
  independent concepts in both READMEs.

## [0.13.0] — 2026-12-26

### Added

- **Folder scope boundaries.** Any nested directory containing a `.dshwolf`
  (or a configured single-segment `brainDir`) marker is a scope boundary: the
  parent scan prunes the whole subtree, records it in `CodeMap.scopes` /
  `scopes.json`, and `wolf_map` lists the excluded nested scopes instead of
  letting them silently disappear. Partial-scan merges drop stale parent
  entries under confirmed boundaries, keep entries skipped only by the file
  cap, and retain old boundary records under unreadable directories while
  every full scan re-confirms boundaries from the filesystem. The watcher now
  notices marker add/unlink even when hidden paths are excluded, refreshes the
  parent map, and ignores events inside known nested scopes. Read/write
  tracking and single-file reindexing skip cross-scope paths.
- **Workspace-level total memory for multi-folder workspaces.** With
  `workspaceMemory: auto` (2+ directory resources in the DSH workspace
  environment) or `always`, cross-scope state lives under
  `$DSH_HOME/data/dsh-openwolf/workspaces/<workspaceId>/` (`STATUS.md`,
  `cerebrum.md`, `memory.md`, `buglog.json`, `scopes.json`, `workspace.json`),
  session runtime state under `$DSH_HOME/state/dsh-openwolf/workspaces/<id>/sessions/`,
  and rebuildable caches under `$DSH_HOME/cache/dsh-openwolf/workspaces/<id>/`.
  Session startup injects the workspace summary plus the current scope digest;
  `wolf_status` / `wolf_learn` / `wolf_bug` accept `target: 'workspace'`.
  Single-folder workspaces keep only their folder `.dshwolf/`.
- **Workspace-id scoping and settings UI.** New `workspaceIds` config lists
  DSH workspace ids for `workspaceMode: only|except` (preferred over the
  legacy path list when the session resolves to a workspace; path fallback
  otherwise), and the settings page offers workspace-id checkboxes plus the
  total-memory location and workspace folders.
- **DSH home paths.** The project registry moved to
  `$DSH_HOME/data/dsh-openwolf/registry.json` with one-time migration from
  `~/.dsh-wolf-registry.json`; `dshwolf harness status|clean` resolves profiles
  from the same DSH home.

### Changed

- **DSH support floor raised to 0.4.0-alpha.2.** `engines.dsh` is now
  `^0.4.0-alpha.2`. Multi-folder workspace total memory depends on the
  multi-directory `workspaceRegistry` environment resource API introduced in
  alpha.2; 0.4.0-alpha.1 and older hosts are no longer supported.
- **Brain directory fixed to `.dshwolf`.** The `brainDir` setting is removed;
  scope boundaries and the brain always use `.dshwolf` (an old profile value
  for `brainDir` is ignored).
- **`.dshwolf/.gitignore` is generated only once.** It is created only when
  the brain directory is first initialized; a user-edited or deliberately
  removed `.gitignore` is never rewritten, so a team can commit/share the
  brain without the ignore file being restored.
- **Scanner.** `walkFiles` / `scanCodebase` share one boundary-aware
  traversal (`walkWorkspace`) and `ScanOptions.scopeMarkers` configures marker
  names; `mergePartialMap` accepts confirmed excluded prefixes.
- **Brain.** `WolfBrain` accepts an absolute brain directory and an optional
  workspace session-state directory; anatomy/scan state records nested scopes.
- **`/wolf-cli` and general workspace switches** follow `workspaceIds` as well
  as the legacy `workspaces` path list.

## [0.12.3] — 2026-12-26

### Added

- **`/wolf-cli` slash command.** With the plugin installed in a DSH profile,
  `/wolf-cli <args>` runs any `dshwolf` CLI subcommand against the current
  session workspace and renders its output directly in the UI without sending
  it to the model. `--help` and `--version` remain available when the plugin is
  disabled for the workspace; long-running `dashboard`/`serve` commands are
  rejected with a terminal hint.
- **`/wolf-cli` result card.** The command's chat row is now a dedicated card
  rendered through the keyed `conversation.chat.commandview` slot: command
  line, running/success/failure state, and expandable monospace output with
  stderr lines highlighted.

### Changed

- **CLI accepts an explicit working directory.** The importable `main(argv, io,
  options)` now takes `options.cwd`, so in-process callers (such as the new
  slash command) target one workspace without mutating the process-wide cwd.
  A detached daemon child under Electron sets `ELECTRON_RUN_AS_NODE=1`.
- **Compliance cleanup of inherited code fragments.** A similarity audit against
  `openwolf@2.5.3` found two small verbatim fragments inherited from upstream
  `hawk2048/dsh-openwolf` (introduced in upstream v0.2, commit `08a7531`):
  `extractSection` in `src/digest.ts` and the freshness check in `fileIsFresh`
  in `src/index.ts`. Both were rewritten with unchanged behavior; this release
  contains no code from the AGPL-3.0 OpenWolf project. The audit method and
  findings are in `docs/COMPLIANCE-AUDIT.md`; upstream MIT attribution is in
  `NOTICE`.

### Docs

- **README wording corrected.** Both READMEs now state the current licensing
  status without claiming "from scratch" implementation; README history and the
  audit narrative live in the dedicated audit document and this changelog.

## [0.12.2] — 2026-12-25

### Changed

- **`@deepseek-ai/schemastery` declared as a peer dependency.** Moved from
  `dependencies` into `peerDependencies` (`>=3.20.0 <4`) so DSH's own copy is
  used; retained in `devDependencies` for builds. README/README-en requirements
  updated and `pnpm-lock.yaml` regenerated.

### Fixed

- **Token ledger session count undercounted.** `recordInjection` created a
  session row for injection-only sessions without incrementing
  `lifetime.total_sessions`, and a later `recordSessionUsage` on that existing
  row did not increment it either. The injection path now counts new sessions,
  and both writers clamp the counter to at least the retained row count so
  pre-fix ledgers heal on their next write. `wolf_report` now shows the true
  session total.

## [0.12.1] — 2026-12-25

### Changed

- **DSH support floor documented.** README and README-en now state that support
  starts at DSH `0.4.0-alpha.1`; earlier hosts (including `0.3.0-rc.5` and
  `0.3.x`) are unsupported and refused by `engines.dsh`. No `0.3.x`
  compatibility branch is maintained.

### Fixed

- **Session digest on a resumed blank Session.** Restoring an empty Session
  (the New Session page precedes the first message) now still injects the
  digest; `resume` skips only when the Session has actually made a model
  request.

## [0.12.0] — 2026-12-25

### Added

- **`dshwolf harness status` diagnoses broken plugin settings.** It now flags
  stale duplicate `openwolf` insert rows in a profile's `cordis.patch.yml`
  (the cause of "保存被拒绝" / "Save was rejected" on every settings save) and
  profiles that also install upstream `dsh-openwolf`.
- **`dshwolf harness clean [profile ...] [--write]`.** Previews, and with
  `--write` removes after backing up `cordis.patch.yml`, this package's stale
  duplicate insert rows; it never touches the `- id: openwolf` config override
  or upstream rows.
- The settings page's rejection notice now points at `dshwolf harness status`
  and `dshwolf harness clean --write`.

### Changed

- **Mutual exclusion with upstream `dsh-openwolf`** is documented in
  README/README-en and MAINTAIN/MAINTAIN-en. Because DSH has no conflict
  declaration field, the plugin also refuses to load when its `wolf_*` tool
  names are already registered by another plugin.

### Fixed

- **Anatomy hints on a cold session.** When `interceptReads` is enabled, the
  first read in a session now hydrates the in-memory map from the durable
  `.dshwolf` index instead of silently missing the hint until `wolf_map` or
  `wolf_refresh` is called.

## [0.11.1] — 2026-12-25

### Changed

- **Release automation.** Added a tag-triggered GitHub Actions workflow
  (`.github/workflows/release.yml`) that publishes through npm trusted
  publishing (OIDC), maps prerelease versions to the `rc` dist-tag, and
  creates a GitHub Release; documented the flow in `docs/RELEASING.md`.

### Fixed

- **Build logging.** `scripts/copy-client.mjs` now writes its status line to
  stderr so `npm pack --json` stdout stays valid JSON (fixes the pack sanity
  check in CI).

## [0.11.0] — 2026-12-24

### Added

- **Plugin settings page and per-workspace activation.** Every config field is
  now `.volatile()`, so DSH serves them as the `openwolf` settings namespace:
  the bundle's own **Settings** tab on the Plugins page edits them through
  `configForms` and saves them without manual `cordis.patch.yml` edits or
  a restart. New `enabled` master switch plus `workspaceMode` (`all` / `only` /
  `except`) and `workspaces`: in an out-of-scope workspace `wolf_*` tools refuse
  to run and the digest, read/write interception, watcher and auto-rescan skip
  it — no `.dshwolf/` is created there.
- **`.dshwolf/.gitignore`.** The lazily created brain writes its own `.gitignore`
  (when absent) so the workspace does not gain untracked brain files.
- **OpenWolf 2.5.3 alignment for the applicable DSH behaviors.** The fork now
  covers the P0/P1/P2 items from `docs/OPENWOLF-2.5.3-GAP.md`, with DSH-native
  implementations and independent MIT code:
  - Reliability: deep-merged config defaults, per-session state files with
    lock-backed updates, ranged-read awareness, `duplicateReadMode`
    (`warn`/`deny`/`off`), normalized buglogs, broader scanner exclusions,
    partial-scan index preservation, realpath path containment, verified daemon
    PID records, and repaired token-file permissions.
  - Context quality: progressive-disclosure digest (state index, filled STATUS,
    top 3 Do-Not-Repeat, frontmatter `always: true`), direct `OPENWOLF.md`
    protocol injection without a protected-trust-store gate, instruction
    re-injection, state-file budgets, brain self-read governance, and
    per-source injection accounting with dashboard overhead reporting.
  - Capabilities: import-graph PageRank, `find` / `find --file`,
    `map --focus --budget`, content-hash Merkle roots/freshness helpers,
    SQLite FTS buglog search with fallback, Bash/`winbash` output governance
    with original caches, symbol signatures, a `wolf-handoff` skill, and the
    `find`, `map`, `usage report`, `memory archive`, `bench`,
    `cron enable/disable`, and `daemon status` CLI commands.

### Fixed

- **The settings panel's digest budget is live.** `sessionDigestBudgetTokens`
  from the plugin settings now feeds the session digest budget; per-agent
  `budgets` in `.dshwolf/config.json` still override it for that agent.
- **Session digest is injected again on DSH >= 0.4.** Current DSH no longer
  emits `agent/session-start` (the event is absent from the running catalog);
  the lifecycle event is `agent/created`, which is serial and awaited with the
  same `source` payload. The handler now listens to both events, accepts the
  newer `agent/created` payload, and digests each agent once through a
  `WeakSet`, so older releases keep their `agent/session-start` path.

- **Non-ASCII files no longer report permanent size drift (#1/#3).** The
  scanner recorded `text.length` (UTF-16 characters) while `wolf_scan` and the
  incremental rescan compared it with `stat().size` (bytes). Text entries now
  store the on-disk byte size, and file/symbol token estimates use UTF-8 byte
  lengths so CJK files are not undercounted.

- **The dashboard client script is parseable again (#2).** Literal `\n` and
  `\d` sequences inside the `dashboardHtml()` template literal were evaluated
  on the server, corrupting the activity parser and date regex; the served
  script now keeps the escapes.

- **`wolf_scan` cold starts verify the durable index (#4).** With no in-memory
  map, the tool now reads `.dshwolf/anatomy-index.json` in read-only mode
  instead of failing with "no index cached"; it neither requires a prior
  `wolf_refresh` nor creates brain files.

### Changed

- **AGENTS.md injection removed.** The plugin no longer reads or writes
  `AGENTS.md` (neither the map nor the pointer block), and the
  `injectAgentsMd` / `agentsMdFile` config fields are gone. The session-start
  digest already delivers the operating protocol and state index, so the
  pointer was redundant; existing `AGENTS.md` files are left untouched.
- **Single source for the duplicated knobs.** `sessionDigestBudgetTokens`,
  `rescanIntervalHours`, and `symbolThresholdTokens` now live only in the plugin
  settings (the settings panel); their old keys in `.dshwolf/config.json` are no
  longer read.
- **The CLI no longer edits DSH profiles.** `dshwolf harness add` was removed and
  `dshwolf init --agent` only prints the matching DSH command; profile wiring is
  done by DSH itself (`dsh plugin --profile <name> add @frankrwu/dsh-openwolf`
  or Plugins → Add plugin). `dshwolf harness status` stays read-only.
- **The workspace switch is the trust boundary.** An enabled workspace runs the
  full plugin (protocol and memory content included); an out-of-scope workspace
  runs nothing, with no partial injection and no silent skip. There is no
  OS-level protected-runtime/ACL gate (which is always false on win32).
- **Scope made explicit.** READMEs, docs, the generated `OPENWOLF.md` protocol,
  the settings page title and the package description now state that
  dsh-openwolf is the DeepSeek Harness plugin (and its companion `dshwolf` CLI),
  not the upstream OpenWolf CLI for Claude Code / Codex / OpenCode / Gemini /
  Cursor. No runtime behavior changed.

### Changed (host contract)

- **Published as `@frankrwu/dsh-openwolf`.** The fork's npm name moved from the
  unscoped `dsh-openwolf` to the `@frankrwu` scope, so `cordis.patch.yml`'s
  bundle row and the read-only `harness status` command use the scoped name, while `repository`, `bugs`, and
  `homepage` point at `swordsoul646/dsh-openwolf`. Profiles still wired to the
  old unscoped name must update `dependencies` and `dsh.profile.bundles` in the
  profile (for example with `dsh plugin --profile <name> add @frankrwu/dsh-openwolf`)
  before restarting.

- **`engines.dsh` is now `^0.4.0-alpha.1`.** The previous
  `>=0.1.0-rc.6 <0.3.0` range stopped matching DSH 0.3.0 and later, so the host
  skipped the bundle with `incompatible-version` before any plugin code ran.
  The declaration now matches the DSH 0.4.0-alpha.1 release line the plugin is
  verified on; `engines.dsh`, when present, alone decides compatibility (the
  `peerDependencies` rows are unchanged and ignored for that check).

## [0.10.2] — 2026-10-08

### Fixed

- **The plugin market's on/off switch always fell back to "restart required"
  (`bundle patch 含配置行/表达式, 热挂载仅支持纯 insert`), and a disable followed by
  an enable left the plugin stuck off.** `cordis.patch.yml` repeated every
  option as a `config:` block plus an `inject:` line; the market hot-mounts a
  bundle row so its switch applies without a restart, and that path accepts
  only plain `id`/`name` insert rows — anything else makes the whole patch read
  as "contains config / expression rows", so the enable could not be persisted
  (#575) and the durable state stayed disabled. The bundle patch is now a bare
  `- insert: [{ id: openwolf, name: dsh-openwolf }]`.
  **No behaviour changes:** every removed option is already the schema default
  in `src/index.ts`, and the module declares `inject = ['tools']` itself.
  Per-profile overrides belong in the profile's own `cordis.patch.yml`
  (row id `openwolf`), which does not affect the hot-mount path.

## [0.10.1] — 2026-10-08

### Fixed

- **Injected context poisoned every session-format-v4 session (the turn failed
  with `format v4 message requires a producer-owned source kind`, and the same
  session could no longer be renamed or deleted).** `wolfMessage()` attributed
  its `agent.inject()` / `additionalContexts` messages with the retired
  `{ kind: 'plugin', plugin: 'dsh-openwolf' }` wrapper. Session format v4
  refuses that wrapper, and the refusal is sticky: the rejected append poisons
  the live session, so every later append (`turn/end`, projection cache,
  delete) fails too. The attribution now follows the receiving session — the
  producer-owned `{ kind: 'plugin:dsh-openwolf' }` for v4 sessions, the
  historical wrapper only for pre-v4 ones — and all four injection sites pass
  the live session through.

### Changed (host contract)

- **The DSH dependency is now declared explicitly.** `engines.dsh`
  (`>=0.1.0-rc.6 <0.3.0`) states the supported DSH release line, and
  `@deepseek-ai/dsh-session` — the package that owns the session format
  generation — joined `peerDependencies` alongside `dsh-tools`, `dsh-skill`,
  and `dsh-llm` (host peers widened from `^0.1.0-rc.6`, whose implicit `0.x`
  caret ceiling both understated the supported floor and hid the 0.2 line).
  Previously nothing in the manifest described the session-format surface, so
  the v4 refusal above could not be caught by any compatibility preflight.

## [0.10.0] — 2026-08-21

### Added

- **`dshwolf import-openwolf [dir]` — one-way migration bridge from the
  original OpenWolf brain (`.wolf/`) into `.dshwolf/`.** Projects coming from
  OpenWolf (Claude Code / Codex / …) keep their learned state: `cerebrum.md`
  sections merge with entry-level dedupe, `memory.md` table rows append
  verbatim-deduped, `buglog.json` records merge keyed on
  `error_message` + `file` (OpenWolf-only fields like `root_cause`, `tags`,
  `occurrences` are carried along), and `STATUS.md` follows a policy
  (`--status=auto|keep|overwrite|skip`; auto imports only when the target is
  still the pristine template). The merge is additive and idempotent — a
  timestamped `.dshwolf` backup is taken before the first change
  (`--no-backup` to skip) and `--dry-run` previews without writing. Anatomy,
  config, hooks, and token ledger are intentionally not imported (run
  `dshwolf scan` to rebuild the dsh code map).

## [0.9.2] — 2026-08-21

### Fixed

- **`dshwolf` CLI silently did nothing when invoked through a symlink.**
  The direct-execution guard in `bin/wolf.mjs` compared `import.meta.url`
  (the real path after symlink resolution) with `pathToFileURL(argv[1])`
  (the path as invoked). Global npm / Homebrew installs expose the bin via
  a symlink (`/opt/homebrew/bin/dshwolf`), so the guard never matched and
  every command (`init`, `scan`, `harness status/add`, …) exited `0` with
  no output and no side effects. The guard now compares against
  `realpath(argv[1])`. `bin/wolf.mjs` is also tracked as executable so
  running from a git checkout works out of the box.

## [0.9.1] — 2026-08-15

### Changed (docs/packaging)

- **README language split** — `README.md` is now the **Chinese** readme (the
  GitHub repo default), and the English readme lives in `README-en.md`. The
  npm page shows English: a `prepublishOnly` script
  (`scripts/inject-npm-readme.mjs`) injects `README-en.md` into
  `package.json.readme` before publish and `postpublish` restores the
  pristine file (verified: the packed tarball carries
  `readmeFilename: README-en.md` with English content). Language-switch
  links updated in both files; `.dshwolf/` and the publish backup added to
  `.gitignore`.

## [0.9.0] — 2026-08-15

### Changed (breaking-ish)

- **Brain directory renamed `.wolf/` → `.dshwolf/` (default).** The original
  OpenWolf (for Claude Code / Codex / OpenCode / Gemini / Cursor) also keeps
  its brain in `.wolf/`; isolating ours in `.dshwolf/` lets both tools manage
  the same workspace without overwriting each other's config, token ledger,
  or memory, and decouples us from future OpenWolf schema changes. New
  constant `DEFAULT_BRAIN_DIR` in `src/brain.ts`; plugin `brainDir` default,
  CLI (`WolfBrain` ctor, daemon pid path, usage/help texts), backups
  (`.dshwolf-backups/`), scanner/dashboard ignore lists, digest and skill
  prose, `cordis.patch.yml`, and all tests now use `.dshwolf/`. The
  read-interception denylist now honors the configured `brainDir` instead of
  a hardcoded `.wolf/`. Migration from the old location:
  `mv .wolf .dshwolf`.

## [0.8.13] — 2026-08-15

### Added

- **`dshwolf init --agent <name>` — OpenWolf-style initialization.** Mirrors
  `openwolf init --agent claude`: after creating the brain, also wires the
  plugin into the harness in one shot (dependency + bundle row + `pnpm
  install`). Names: a profile (`web`, `headless`), `all` for every profile,
  or `deepseek-harness` / `dsh` / `harness` as aliases for the default
  `web`. `--no-install` edits only. `resolveDir` now ignores the value
  following `--agent`; the wiring logic was extracted into a shared
  `wireIntoProfile()` used by both `init --agent` and `harness add`.
  Verified live: `dshwolf init <dir> --agent deepseek-harness` printed
  "brain initialized …" + "✓ … installed into profile 'web'".

## [0.8.12] — 2026-08-15

### Changed

- **`dshwolf harness add` output is now one clean line** — the intermediate
  "wired …", "installing into …" and the raw `pnpm install` output are gone;
  success prints exactly
  `✓ dsh-openwolf@<v> installed into profile '<name>'. Restart the harness (dsh web) to activate it.`
  (`--no-install` prints a one-line "run pnpm install in … to finish"). The
  install runs via `cmd.exe /c pnpm …` on Windows — argument-array spawn, no
  `shell:true` and no shell-string execution, keeping the security audit
  suite green (it caught the first two attempts).

## [0.8.11] — 2026-08-15

### Added

- **`dshwolf harness add` is now one-command wiring** — it edits the profile's
  `package.json` (dependencies + bundles) **and runs `pnpm install` for you**
  (mirroring `openwolf init --agent` doing the whole setup in one shot), then
  prints "restart the harness". `--no-install` edits only (CI/scripts).
  Verified live: `harness add web` wired + installed `dsh-openwolf@0.8.10`
  into the real web profile in one shot.

### Changed (docs)

- **Way 2 no longer needs the manual `cd … && pnpm install` step** — Quick
  Start (EN + zh) now shows: `harness status` → `harness add web` (wires +
  installs) → restart.

## [0.8.10] — 2026-08-15

### Changed (docs)

- **Quick Start reorganized as Way 1 / Way 2** — Way 1 (install into the
  harness, with the conversational alternative) and Way 2 (standalone CLI
  install) are now numbered and parallel in EN + zh. Way 2 now documents the
  complete "enable it in the harness" flow step by step: `dshwolf harness
  status` → `dshwolf harness add web` → `pnpm install` in the profile →
  restart, with the verified explanation of why the wiring step exists.
  Verified live against a scratch profile: `harness add` writes the
  dependency + bundle row exactly as documented.

## [0.8.9] — 2026-08-15

### Added

- **Subcommand help** — `dshwolf cron|daemon|bug|harness --help` (or `-h`, or
  just the bare group name) now prints that group's own usage block, matching
  OpenWolf's Commander behavior. The top-level help points at it
  (`dshwolf <command> --help`).

## [0.8.8] — 2026-08-15

### Changed

- **CLI renamed `wolf` → `dshwolf`** — the primary binary is now `dshwolf`
  (distinct from the unrelated `wolf@0.1.0` package on npm that `npx wolf`
  can accidentally pull). The old `wolf` name is kept as an alias, so
  existing scripts keep working. Usage text, `--version` output, and all
  CLI-facing docs (EN + zh) now show `dshwolf`. Session tools
  (`wolf_map` / `wolf_file` / …), the `.wolf/` directory, and
  `OPENWOLF.md` are **not** renamed — they are harness-facing names, not
  CLI commands.

## [0.8.7] — 2026-08-15

### Added

- **OpenWolf-style CLI ergonomics** — `wolf --help` / `-h` (grouped usage) and
  `wolf --version` / `-v` now work anywhere, and a bare `wolf` prints the
  help. The usage text is reorganized into the same grouping pattern as
  OpenWolf's Commander help (Brain lifecycle / Memory & bugs / Scheduling &
  serving / Registry & backups / Harness wiring), so the full command surface
  is discoverable without reading the README.

## [0.8.6] — 2026-08-15

### Added

- **`wolf harness status` / `wolf harness add [name]`** — the CLI can now
  detect which DSH profiles have `dsh-openwolf` wired (`status`) and wire it
  into a profile's `package.json` (`add`, default `web`), mirroring OpenWolf's
  `openwolf init` auto-wire step. After a standalone (`npm install -g`)
  install, this is the one-command bridge to the in-session experience
  (then `pnpm install` in the profile + restart). `DSH_WOLF_PROFILES_DIR`
  env-overridable for tests; 3 new unit tests.

### Changed (docs)

- **Option B clarified with a verified fact** — the README now states plainly
  that a global `npm install` is invisible to the harness (verified: a global
  copy is not resolvable from the profile's `node_modules`), that CLI and
  plugin share one `.wolf/` brain, and how OpenWolf's `openwolf init` wiring
  maps onto DSH's one-line profile registration. Both EN + zh.

## [0.8.5] — 2026-08-15

### Changed (docs)

- **Conversational install wording** — replaced the stilted "start a session
  and say…" instruction with the copy-paste-prompt pattern used by mainstream
  open-source projects (e.g. MCP server READMEs): a quoted, copyable prompt
  the user can drop straight into any session, plus what the agent will do
  ("installs the plugin and restarts for you"). The agent understands intent,
  not exact phrasing, so users are told they can reword it freely.

## [0.8.4] — 2026-08-15

### Changed (docs)

- **Quick Start adds an external-install path** — Option B documents the
  standalone `npm install -g dsh-openwolf` (or `--save-dev` in a project)
  route that gives you the `wolf` CLI without a harness profile, plus a
  "what you get after installing" table (in-session tools / automatic
  behavior / CLI commands / dashboard) so new users can discover every
  feature from the first page. Verified live: global install + `wolf init`
  + `wolf scan` work standalone.

## [0.8.3] — 2026-08-15

### Changed (docs)

- **Quick Start simplified** — the main README now shows only the two-line
  install plus the conversational "ask the harness to install it" path; the
  source/git-install method (including `allowBuilds`) moved to
  `docs/INSTALL-FROM-SOURCE.md` so casual readers are not confused by build
  authorization details.
- **New "Initialize and Keep It Fresh" section** — explains that the brain
  initializes itself on first use and stays fresh automatically (watcher,
  write-interception refresh, session-start digest), with a table mapping
  intent → CLI command → session tool for the rare explicit cases.
- **Commands section rewritten** — every `wolf` subcommand is grouped by use
  case (brain lifecycle / memory & bugs / backups / scheduling & serving)
  with a "when to use it" column.

## [0.8.2] — 2026-08-15

### Changed

- **npm README fix** — renamed `README.zh.md` to `README-zh.md` so npm's
  readme detection (`{README,README.*}` glob) picks the English `README.md`;
  the Chinese README ships via the `files` array instead.

## [0.8.1] — 2026-08-15

### Changed

- Ship the restructured READMEs (OpenWolf-style hero + Quick Start) and the
  new `CHANGELOG.md` in the npm tarball.

## [0.8.0] — 2026-08-15

First stable `0.x.0` release (no `-rc` suffix). OpenWolf v2.0.1 feature
replication is complete (23/23, see `docs/OPENWOLF-PORT.md`).

### Added

- **Dashboard Server-Sent Events (`/api/events`)** — the dashboard now pushes
  `refresh` events the moment a watched brain file (`token-ledger.json`,
  `memory.md`, `STATUS.md`, `buglog.json`, `cron-tasks.json`, `anatomy-index.json`,
  session/scan state) changes on disk. The client uses `EventSource` for
  near-instant updates and keeps the 30s poll as a fallback when the stream
  drops (the poll stops while SSE is live and resumes on error).
- **`CHANGELOG.md`** — this file.

### Changed

- **Session-digest budget pricing** — section costs are now priced with the
  harness token meter's heuristic (`ctx.tokenMeter.estimateMessage`) when
  available, falling back to the char-ratio estimator otherwise, so the digest
  budget behaves like the real request prefix.
- **Lezer grammars are optional** — the five `@lezer/*` grammars moved from
  `dependencies` to `optionalDependencies`. A missing grammar (e.g.
  `npm install --omit=optional`) now silently degrades that language to the
  regex backend instead of failing the scan; the failure is remembered per
  language so it is only attempted once per process.
- **Session-state pruning** — `hooks/_session.json` prunes itself on every
  write: read-tracking entries older than 24h are dropped and the written-files
  log is capped at the most recent 500 entries (edit counts follow), so
  long-lived sessions cannot grow the file forever.
- **Token-ledger cap** — `token-ledger.json` retains at most the 500 most
  recent session rows; the lifetime unique-session counter keeps counting, so
  long-lived profiles stay small while totals remain true.

### Added (CLI)

- **`wolf daemon start --token-file=…` / `wolf dashboard --token-file=…`** —
  persist a generated auth token to a file (created `chmod 600`, reused on
  restart) so the daemon and external clients share one token without it
  appearing on the process argv.

## [0.7.0] — 2026-08-15

Optimization round (measured on a 200-file fixture, see
`docs/REPLICATION-REVIEW.md`).

### Added

- **Concurrent scan pool** — file analysis runs across 8 workers: 55ms vs 94ms
  sequential (**1.71x**).
- **Lezer symbol threshold** — files below `symbolThresholdTokens` (default
  500) skip the CPU-bound CST parse and use the regex backend: 161ms → 55ms
  overall (**2.9x**), aligning with OpenWolf's "index symbols only above 500
  tokens" behavior.
- **git HEAD TTL cache** — HEAD lookups cached 30s: 20 lookups in 80ms instead
  of ~1.2s.
- **memory.md batching** — memory rows buffer and flush at ≥16 rows or ≥2s,
  turning burst writes into one disk write.
- **CLI `--json`** — `wolf status`, `wolf report`, `wolf scan --check` support
  machine-readable JSON output.
- **GitHub Actions CI** — node 20/22/24 × ubuntu/windows:
  install + typecheck + test + pack sanity.

## [0.6.0] — 2026-08-14

Replication P4 + B1 + F — full OpenWolf feature replication (23/23).

### Added

- **Cron engine** — zero-dependency 5-field parser with `@` shorthands and
  month/weekday names, minute-anchored scheduling, in-flight guard, durable
  tasks in `.wolf/cron-tasks.json`; `wolf cron add|list|run|remove` CLI.
- **`wolf_schedule` tool** — 0-token model-driven cron registration (a
  deliberate divergence from dsh-schedule, which burns an LLM turn per trigger).
- **Project registry** — `~/.dsh-wolf-registry.json` (env-overridable for
  tests), `wolf register|unregister|update`, timestamped backups,
  `wolf backups|restore`.
- **Durable anatomy index** — `anatomy-index.json` incremental refresh
  (re-analyze only drifted files) + `wolf_scan` integrity checks (size/mtime vs
  manifest, pinned git HEAD).
- **Security regression suite** — secret denylist (`.env*` + keys/keystores,
  template exemptions), path-traversal, timing-safe auth, cron file-access
  guards; the suite caught and fixed two real indexing bugs.
- **`OPENWOLF.md`** — the operating-protocol doc, written on `wolf init`.

## [0.5.0] — 2026-08-13

Replication P3 — standalone surface + dashboard.

### Added

- **Standalone CLI** — the `wolf` binary works without a running harness:
  `init`, `scan` (+`--check`), `status`, `report`, `bug search`.
- **Dashboard server** — zero-dependency `node:http` server bound to
  127.0.0.1 with timing-safe token auth (`?token=` or `Authorization: Bearer`);
  panels: overview, tokens, context health, anatomy, handoff, activity, bugs.
- **Daemon** — `wolf daemon start|stop`: dashboard + cron scheduler as a
  detached background process.
- **Auto-rescan** — `autoRescanMinutes` keeps cached roots fresh without tool
  calls.
- **Bundled skills** — `wolf-security-audit` and `wolf-reframe` register into
  the harness skill catalog (`skillsEnabled`).

## [0.4.0] — 2026-08-12

Replication P2 — symbol intelligence + integrity.

### Added

- **Lezer symbol backend** — pure-JS CodeMirror grammars (TS/JS, Python, Go,
  Rust, Java) extract top-level declarations with exact start/end lines and
  per-symbol token estimates; `symbolBackend: auto | regex | lezer` with
  backend-parity tests.
- **`wolf_scan` tool** — integrity check comparing the cached index against
  the filesystem (size/mtime) and the pinned git HEAD.
- **`anatomy.md`** — human-readable index view kept in sync on every rescan;
  manual edits are content-hash detected and absorbed additively.

## [0.3.0] — 2026-08-11

Replication P1 — measured token ledger + hardening.

### Added

- **Measured token ledger** — per-session measured usage upserted into
  `token-ledger.json` from provider-reported usage on `assistant/message`
  (web long-lived sessions never fire `turn/end`), with `ctx.tokenMeter`
  fallback; `wolf_report` shows measured totals.
- **Session housekeeping reminders** — nudge the model to use `wolf_learn`
  (sparse cerebrum) and `wolf_bug` (empty buglog).
- **Cross-process lock** — `.wolf/.lock` with stale-lock steal serializes
  read-modify-write updates so concurrent hook fires never lose rows.
- **Language-aware descriptions** — export summaries, HTTP route detection,
  zod-schema/JSON-metadata recognition, module docstrings.

## [0.2.0] — 2026-08-10

Replication P0 — the OpenWolf-class context core.

### Added

- **`.wolf/` brain** per workspace: `config.json`, `STATUS.md`, `cerebrum.md`,
  `memory.md`, `buglog.json`, token ledger, session/scan state.
- **Session digest** — on `agent/session-start`, a budget-capped digest
  (STATUS 🚀 next phase → Do-Not-Repeat last 10 → recent 5 bugs → anatomy
  pointer) injected via `agent.inject()`, with a git-HEAD staleness warning.
- **Read interception** — `tools/post-execute` on `read`: anatomy hints
  (summary + token estimate), symbol line ranges for `offset`/`limit` reads,
  repeated-read warnings with prior token cost.
- **Write interception** — `write`/`edit` results logged to `memory.md`,
  tracked in session state, single-file index refresh.
- **Compaction survival** — `compaction/start` snapshot + restore digest on
  `session-start(source: compact)`.
- **Secret hygiene** — `.env`, `.npmrc`, keys, keystores never enter hints or
  logs.

## [0.1.0] — 2026-08-09

Initial release.

### Added

- **Compact code-map plugin** for DeepSeek Harness: pre-indexed project maps,
  per-file digests, AGENTS.md managed-block injection, `wolf_map`,
  `wolf_file`, `wolf_refresh` tools.
- chokidar watcher with debounced rescans; workspace resolution from the
  agent's session `cwd`; cache per workspace root.
- Bilingual README (EN + zh).

[0.11.0]: https://github.com/swordsoul646/dsh-openwolf/releases/tag/v0.11.0
[0.9.1]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.9.1
[0.9.0]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.9.0
[0.8.13]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.13
[0.8.12]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.12
[0.8.11]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.11
[0.8.10]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.10
[0.8.9]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.9
[0.8.8]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.8
[0.8.7]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.7
[0.8.6]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.6
[0.8.5]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.5
[0.8.4]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.4
[0.8.3]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.3
[0.8.2]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.2
[0.8.1]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.1
[0.8.0]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.8.0
[0.7.0]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.7.0-rc.2
[0.6.0]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.6.0-rc.3
[0.5.0]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.5.0-rc.2
[0.4.0]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.4.0-rc.1
[0.3.0]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.3.0-rc.2
[0.2.0]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.2.0-rc.1
[0.1.0]: https://github.com/hawk2048/dsh-openwolf/releases/tag/v0.1.0
