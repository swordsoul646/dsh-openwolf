/**
 * dsh-openwolf browser half: the OpenWolf settings page.
 *
 * The Host declares every config field `.volatile()`, so `dsh-settings` serves
 * them as the `openwolf` settings namespace (the bundle row id). This module
 * registers the bundle's own settings page (`plugins.bundle.config`, keyed by
 * the package name) — shown on the Plugins page under this bundle's 设置 tab —
 * that reads and writes that namespace through `ctx.configForms`, with no
 * manual profile editing.
 *
 * Hand-written in DSH's client module format (`window.__ModuleLoader__.load`),
 * using only React from the shared module table.
 */

const globalWindow = globalThis
const loader = globalWindow.window?.__ModuleLoader__
if (loader !== undefined) {
  loader.load({
    id: '@frankrwu/dsh-openwolf',
    factory(require) {
      const React = require('react')
      const h = React.createElement

      /** Settings namespace = the bundle row id in cordis.patch.yml. */
      const NS = 'openwolf'
      /** Dictionary namespace owned by this page. */
      const LOCALE_NS = 'openwolf.settings'
      /** Dictionary namespace for the /wolf-cli command result card. */
      const CMD_LOCALE_NS = 'openwolf.command'
      /** Output lines shown before the /wolf-cli card collapses. */
      const CMD_PREVIEW_LINES = 5

      const GROUPS = [
        { id: 'workspace', titleKey: 'group.workspace' },
        { id: 'session', titleKey: 'group.session' },
        { id: 'map', titleKey: 'group.map' },
        { id: 'brain', titleKey: 'group.brain' },
        { id: 'bash', titleKey: 'group.bash' },
        { id: 'advanced', titleKey: 'group.advanced' },
      ]

      const FIELDS = [
        // Workspace scope and master switch.
        { key: 'enabled', group: 'workspace', kind: 'bool' },
        { key: 'workspaceMode', group: 'workspace', kind: 'enum', options: ['all', 'only', 'except'] },
        // One checklist drives both `workspaceIds` (primary) and `workspaces`
        // (path fallback); the two fields never render as separate lists.
        { key: 'workspaceList', group: 'workspace', kind: 'workspaceList' },
        { key: 'workspaceMemory', group: 'workspace', kind: 'enum', options: ['auto', 'always', 'never'] },
        // Session digest and tool interception.
        { key: 'digestEnabled', group: 'session', kind: 'bool' },
        { key: 'sessionDigestBudgetTokens', group: 'session', kind: 'number' },
        { key: 'statusDigestBudgetTokens', group: 'session', kind: 'number' },
        { key: 'interceptReads', group: 'session', kind: 'bool' },
        { key: 'duplicateReadMode', group: 'session', kind: 'enum', options: ['warn', 'deny', 'off'] },
        { key: 'interceptWrites', group: 'session', kind: 'bool' },
        { key: 'compactionSurvival', group: 'session', kind: 'bool' },
        { key: 'reinjectionInterval', group: 'session', kind: 'number' },
        // Code map and files.
        { key: 'maxMapBytes', group: 'map', kind: 'number' },
        { key: 'rescanIntervalHours', group: 'map', kind: 'number' },
        { key: 'autoRescanMinutes', group: 'map', kind: 'number' },
        { key: 'watch', group: 'map', kind: 'bool' },
        { key: 'symbolThresholdTokens', group: 'map', kind: 'number' },
        { key: 'symbols', group: 'map', kind: 'bool' },
        { key: 'symbolBackend', group: 'map', kind: 'enum', options: ['auto', 'regex', 'lezer'] },
        { key: 'maxFiles', group: 'map', kind: 'number' },
        { key: 'maxFileBytes', group: 'map', kind: 'number' },
        { key: 'debounceMs', group: 'map', kind: 'number' },
        { key: 'useGitignore', group: 'map', kind: 'bool' },
        { key: 'hidden', group: 'map', kind: 'bool' },
        { key: 'sortBy', group: 'map', kind: 'enum', options: ['path', 'size'] },
        // Brain and bundled skills.
        { key: 'brainEnabled', group: 'brain', kind: 'bool' },
        { key: 'memoryWriteMode', group: 'brain', kind: 'enum', options: ['auto', 'approve', 'manual'] },
        { key: 'memoryAutoArchive', group: 'brain', kind: 'bool' },
        { key: 'memoryArchiveDays', group: 'brain', kind: 'number' },
        { key: 'memoryArchiveKeep', group: 'brain', kind: 'number' },
        { key: 'buglogAutoArchive', group: 'brain', kind: 'bool' },
        { key: 'buglogArchiveDays', group: 'brain', kind: 'number' },
        { key: 'buglogArchiveKeep', group: 'brain', kind: 'number' },
        { key: 'statusAutoArchive', group: 'brain', kind: 'bool' },
        { key: 'statusArchiveKeep', group: 'brain', kind: 'number' },
        { key: 'cerebrumWarnTokens', group: 'brain', kind: 'number' },
        { key: 'skillsEnabled', group: 'brain', kind: 'bool' },
        // Bash output governor.
        { key: 'bashOutputMode', group: 'bash', kind: 'enum', options: ['off', 'suggest', 'on'] },
        { key: 'bashOutputThresholdTokens', group: 'bash', kind: 'number' },
        { key: 'bashOutputMinSavingsRatio', group: 'bash', kind: 'number' },
        { key: 'bashOutputFamilies', group: 'bash', kind: 'dict' },
        // Patterns.
        { key: 'ignore', group: 'advanced', kind: 'list' },
      ]
      const FIELD_BY_KEY = Object.fromEntries(FIELDS.map((f) => [f.key, f]))

      const zh = {
        title: 'dsh-openwolf',
        subtitle: 'DeepSeek Harness 专用插件：代码地图与第二大脑。修改在保存后立即生效，无需编辑 cordis 配置。',
        save: '保存',
        discard: '丢弃修改',
        reset: '恢复默认',
        saved: '已保存',
        rejected: '保存被拒绝，请检查数值后重试',
        rejectedHint: '若反复被拒绝：profile 里可能残留旧的 openwolf insert 行，或同时安装了上游 dsh-openwolf。运行 `dshwolf harness status` 查看；`dshwolf harness clean --write` 可清理旧行。',
        failed: '保存失败',
        loading: '正在读取设置…',
        unavailable: '当前 DSH 未提供设置服务（需要 0.4.0-alpha.2 或更新版本）',
        notWritable: '当前配置不可写入',
        dirty: '有未保存的修改',
        invalid: '格式不正确',
        'group.workspace': '工作区与总开关',
        'group.session': '会话与拦截',
        'group.map': '代码地图与文件',
        'group.brain': '记忆库与技能',
        'group.bash': 'Bash 输出治理',
        'group.advanced': '高级',
        'f.enabled': '启用 OpenWolf',
        'f.enabled.hint': '总开关；关闭后所有工作区均不生效。',
        'f.workspaceMode': '工作区范围',
        'f.workspaceMode.hint': '全部工作区生效 / 仅列出的工作区生效 / 排除列出的工作区。',
        'f.workspaceList': '工作区列表',
        'f.workspaceList.hint': '勾选要生效的工作区（来自 DSH 已注册的工作区），用于“仅列表”或“排除列表”。勾选会同时记录工作区 ID 与文件夹路径：会话能解析到工作区时按 ID 匹配，解析不到时按路径回退。在工作区生效即视为信任其 .dshwolf 内容；未生效的工作区里插件完全不工作。',
        'f.workspaceList.noList': '还没有已注册的工作区，请先在 DSH 侧栏添加工作区。',
        'f.workspaceList.loading': '正在读取工作区列表…',
        'f.workspaceList.extra': '配置中手动填写（DSH 未注册）',
        'f.workspaceMemory': '工作区总记忆',
        'f.workspaceMemory.hint': 'auto：工作区环境包含两个及以上目录时创建；always：始终创建；never：关闭。总记忆位于 $DSH_HOME/data/dsh-openwolf/workspaces/<id>/。',
        'opt.workspaceMemory.auto': '自动（多文件夹时）',
        'opt.workspaceMemory.always': '始终',
        'opt.workspaceMemory.never': '关闭',
        'f.digestEnabled': '会话摘要',
        'f.sessionDigestBudgetTokens': '摘要预算（token）',
        'f.statusDigestBudgetTokens': 'STATUS 摘要额外限额（token，0 关闭）',
        'f.statusDigestBudgetTokens.hint': 'STATUS 的 Next phase 在会话摘要中的独立上限；超出会截断而不是整段丢弃，也不会挤掉协议和 Do-Not-Repeat。总摘要预算仍然生效。',
        'f.interceptReads': '读取拦截（anatomy 提示与重复读）',
        'f.duplicateReadMode': '重复读取模式',
        'f.interceptWrites': '写入拦截（记录改动）',
        'f.compactionSurvival': '压缩后恢复会话状态',
        'f.reinjectionInterval': '规则重申间隔（工具调用数，0 关闭）',
        'f.maxMapBytes': '地图大小上限（字节）',
        'f.rescanIntervalHours': '摘要过期检查（小时）',
        'f.autoRescanMinutes': '自动重扫间隔（分钟，0 关闭）',
        'f.watch': '监听文件变化',
        'f.symbolThresholdTokens': '符号提示阈值（token）',
        'f.symbols': '提取符号',
        'f.symbolBackend': '符号后端',
        'f.maxFiles': '扫描文件上限',
        'f.maxFileBytes': '单文件读取上限（字节）',
        'f.debounceMs': '重扫防抖（毫秒）',
        'f.useGitignore': '遵循 .gitignore',
        'f.hidden': '包含隐藏文件',
        'f.sortBy': '地图排序',
        'f.brainEnabled': '启用 .dshwolf 记忆库',
        'f.memoryWriteMode': '记忆写入模式',
        'f.memoryWriteMode.hint': 'auto：模型可随时写 cerebrum/buglog；approve：每次 wolf_learn/wolf_bug 写入前弹出确认并显示目标（当前 scope / 工作区总记忆）；manual：禁止模型调用 wolf_learn/wolf_bug 写 cerebrum/buglog，wolf_status、自动动作日志与直接编辑不受限。',
        'f.memoryAutoArchive': '自动归档旧记忆',
        'f.memoryAutoArchive.hint': '首轮对话开始时只检测、首轮对话结束时执行：把超过阈值的 memory.md 旧行移入 .dshwolf/archive/，保留最新若干行并留下恢复指针。',
        'f.memoryArchiveDays': '归档阈值（天）',
        'f.memoryArchiveKeep': '至少保留最新行数',
        'f.buglogAutoArchive': '自动归档旧 bug 记录',
        'f.buglogAutoArchive.hint': '首轮对话开始时检测、首轮对话结束时执行：超过阈值的 buglog 旧记录移入 .dshwolf/archive/buglog-<时间>.json，保留最新若干条并留下恢复指针；也可用 dshwolf bug archive 手动触发。',
        'f.buglogArchiveDays': 'buglog 归档阈值（天）',
        'f.buglogArchiveKeep': 'buglog 至少保留最新条数',
        'f.statusAutoArchive': '自动归档旧 STATUS Done',
        'f.statusAutoArchive.hint': 'STATUS 超过 state_budgets（默认 1000 tokens）时，在下一次 wolf_status 写入后把超出保留数的旧 Done 条目移入 .dshwolf/archive/STATUS-<时间>.md；Next phase 与 Notes 不动。',
        'f.statusArchiveKeep': 'STATUS 保留最新 Done 条数',
        'f.statusArchiveKeep.hint': '每次归档后至少保留最新 N 条 Done 条目（默认 10）。',
        'f.cerebrumWarnTokens': 'cerebrum 超限提醒阈值（token，0=用工作区预算）',
        'f.cerebrumWarnTokens.hint': 'cerebrum.md 超过此 token 数时，会话摘要、wolf_report 和 wolf_learn 会提醒压缩，/wolf-cli status 也按此阈值显示；0 表示回退到工作区 .dshwolf/config.json 的 state_budgets["cerebrum.md"]。',
        'opt.memoryWriteMode.auto': '自动',
        'opt.memoryWriteMode.approve': '写入前确认',
        'opt.memoryWriteMode.manual': '禁止 cerebrum/buglog 写入',
        'f.skillsEnabled': '注册内置技能',
        'f.bashOutputMode': 'Bash 输出治理',
        'f.bashOutputThresholdTokens': '输出治理阈值（token）',
        'f.bashOutputMinSavingsRatio': '最小节省比例（0–0.95）',
        'f.bashOutputFamilies': '按命令族覆盖（JSON）',
        'f.ignore': '忽略模式（每行一个）',
        'opt.workspaceMode.all': '所有工作区',
        'opt.workspaceMode.only': '仅列表中的工作区',
        'opt.workspaceMode.except': '排除列表中的工作区',
        'opt.duplicateReadMode.warn': '警告',
        'opt.duplicateReadMode.deny': '阻止',
        'opt.duplicateReadMode.off': '关闭',
        'opt.bashOutputMode.off': '关闭',
        'opt.bashOutputMode.suggest': '仅建议',
        'opt.bashOutputMode.on': '自动替换',
        'opt.symbolBackend.auto': '自动',
        'opt.symbolBackend.regex': '正则',
        'opt.symbolBackend.lezer': 'Lezer',
        'opt.sortBy.path': '按路径',
        'opt.sortBy.size': '按大小',
      }

      const en = {
        title: 'dsh-openwolf',
        subtitle: 'DeepSeek Harness plugin: code map and second brain. Changes take effect when saved — no cordis editing needed.',
        save: 'Save',
        discard: 'Discard changes',
        reset: 'Reset to default',
        saved: 'Saved',
        rejected: 'Save was rejected — check the values and try again',
        rejectedHint: 'If saving keeps failing, the profile may still have a stale openwolf insert row, or the upstream dsh-openwolf plugin may be installed too. Run `dshwolf harness status`; `dshwolf harness clean --write` removes the stale row.',
        failed: 'Save failed',
        loading: 'Loading settings…',
        unavailable: 'This DSH does not serve plugin settings (needs 0.4.0-alpha.2 or newer)',
        notWritable: 'Settings are not writable in this profile',
        dirty: 'Unsaved changes',
        invalid: 'Invalid format',
        'group.workspace': 'Workspace and master switch',
        'group.session': 'Session and interception',
        'group.map': 'Code map and files',
        'group.brain': 'Brain and skills',
        'group.bash': 'Bash output governor',
        'group.advanced': 'Advanced',
        'f.enabled': 'Enable OpenWolf',
        'f.enabled.hint': 'Master switch; when off, no workspace is affected.',
        'f.workspaceMode': 'Workspace scope',
        'f.workspaceMode.hint': 'All workspaces, only the listed workspaces, or all except the listed workspaces.',
        'f.workspaceList': 'Workspace list',
        'f.workspaceList.hint': 'Tick the workspaces to scope (registered in DSH); used by the "only" and "except" modes. Ticking stores both the workspace id and its folder paths: sessions that resolve to a workspace match by id, and unresolved ones fall back to paths. Enabling a workspace trusts its .dshwolf content; an out-of-scope workspace runs nothing.',
        'f.workspaceList.noList': 'No registered workspaces yet — add one from the DSH sidebar first.',
        'f.workspaceList.loading': 'Loading workspaces…',
        'f.workspaceList.extra': 'Configured manually (not registered in DSH)',
        'f.workspaceMemory': 'Workspace total memory',
        'f.workspaceMemory.hint': 'auto: create when the workspace environment has two or more folders; always: always create; never: off. Total memory lives at $DSH_HOME/data/dsh-openwolf/workspaces/<id>/.',
        'opt.workspaceMemory.auto': 'Auto (multi-folder)',
        'opt.workspaceMemory.always': 'Always',
        'opt.workspaceMemory.never': 'Off',
        'f.digestEnabled': 'Session digest',
        'f.sessionDigestBudgetTokens': 'Digest budget (tokens)',
        'f.statusDigestBudgetTokens': 'STATUS digest extra cap (tokens, 0 = off)',
        'f.statusDigestBudgetTokens.hint': 'Separate cap for the STATUS next-phase section in the session digest; over-limit text is truncated rather than dropped and cannot crowd out the protocol or Do-Not-Repeat rules. The total digest budget still applies.',
        'f.interceptReads': 'Read interception (anatomy hints, repeated reads)',
        'f.duplicateReadMode': 'Repeated-read mode',
        'f.interceptWrites': 'Write interception (change log)',
        'f.compactionSurvival': 'Restore session state after compaction',
        'f.reinjectionInterval': 'Rule reinjection interval (tool calls, 0 = off)',
        'f.maxMapBytes': 'Map size limit (bytes)',
        'f.rescanIntervalHours': 'Digest staleness check (hours)',
        'f.autoRescanMinutes': 'Auto-rescan interval (minutes, 0 = off)',
        'f.watch': 'Watch file changes',
        'f.symbolThresholdTokens': 'Symbol hint threshold (tokens)',
        'f.symbols': 'Extract symbols',
        'f.symbolBackend': 'Symbol backend',
        'f.maxFiles': 'Scan file limit',
        'f.maxFileBytes': 'Per-file read limit (bytes)',
        'f.debounceMs': 'Rescan debounce (ms)',
        'f.useGitignore': 'Honor .gitignore',
        'f.hidden': 'Include hidden files',
        'f.sortBy': 'Map ordering',
        'f.brainEnabled': 'Enable the .dshwolf brain',
        'f.memoryWriteMode': 'Memory write mode',
        'f.memoryWriteMode.hint': 'auto: the model may write cerebrum/buglog at any time; approve: ask before every wolf_learn/wolf_bug write and show the target (current scope / workspace total memory); manual: block wolf_learn/wolf_bug cerebrum/buglog writes — wolf_status, the automatic action log and direct edits are unaffected.',
        'f.memoryAutoArchive': 'Auto-archive old memory',
        'f.memoryAutoArchive.hint': 'Detected at first-turn start and executed at the end of the first turn: rows in memory.md older than the threshold move to .dshwolf/archive/, keeping the newest rows and a restore pointer.',
        'f.memoryArchiveDays': 'Archive threshold (days)',
        'f.memoryArchiveKeep': 'Minimum newest rows kept',
        'f.buglogAutoArchive': 'Auto-archive old bug records',
        'f.buglogAutoArchive.hint': 'Detected at first-turn start and executed at the end of the first turn: old buglog records move to .dshwolf/archive/buglog-<time>.json, keeping the newest records and a restore pointer; dshwolf bug archive can also trigger it.',
        'f.buglogArchiveDays': 'Buglog archive threshold (days)',
        'f.buglogArchiveKeep': 'Minimum newest bug records kept',
        'f.statusAutoArchive': 'Auto-archive old STATUS Done entries',
        'f.statusAutoArchive.hint': 'When STATUS exceeds its state budget (default 1000 tokens), the next wolf_status write moves Done entries beyond the keep count to .dshwolf/archive/STATUS-<time>.md; Next phase and Notes are left untouched.',
        'f.statusArchiveKeep': 'STATUS Done entries kept',
        'f.statusArchiveKeep.hint': 'Always keep the newest N Done entries (default 10).',
        'f.cerebrumWarnTokens': 'Cerebrum warning threshold (tokens, 0 = workspace budget)',
        'f.cerebrumWarnTokens.hint': 'When cerebrum.md exceeds this token count, the session digest, wolf_report and wolf_learn remind the user to compress, and /wolf-cli status shows it against this threshold; 0 falls back to the workspace state_budgets["cerebrum.md"].',
        'opt.memoryWriteMode.auto': 'Auto',
        'opt.memoryWriteMode.approve': 'Ask before writing',
        'opt.memoryWriteMode.manual': 'No cerebrum/buglog writes',
        'f.skillsEnabled': 'Register bundled skills',
        'f.bashOutputMode': 'Bash output governance',
        'f.bashOutputThresholdTokens': 'Governance threshold (tokens)',
        'f.bashOutputMinSavingsRatio': 'Minimum savings ratio (0–0.95)',
        'f.bashOutputFamilies': 'Per-family overrides (JSON)',
        'f.ignore': 'Ignore patterns (one per line)',
        'opt.workspaceMode.all': 'All workspaces',
        'opt.workspaceMode.only': 'Only listed workspaces',
        'opt.workspaceMode.except': 'All except listed workspaces',
        'opt.duplicateReadMode.warn': 'Warn',
        'opt.duplicateReadMode.deny': 'Deny',
        'opt.duplicateReadMode.off': 'Off',
        'opt.bashOutputMode.off': 'Off',
        'opt.bashOutputMode.suggest': 'Suggest only',
        'opt.bashOutputMode.on': 'Replace automatically',
        'opt.symbolBackend.auto': 'Auto',
        'opt.symbolBackend.regex': 'Regex',
        'opt.symbolBackend.lezer': 'Lezer',
        'opt.sortBy.path': 'By path',
        'opt.sortBy.size': 'By size',
      }

      const cmdZh = {
        running: '运行中',
        success: '成功',
        failed: '失败',
        expand: '展开全部（{count} 行）',
        collapse: '收起',
        empty: '（无输出）',
        waiting: '正在执行 dshwolf…',
        label: 'dshwolf 命令结果',
      }

      const cmdEn = {
        running: 'Running',
        success: 'Done',
        failed: 'Failed',
        expand: 'Show all ({count} lines)',
        collapse: 'Collapse',
        empty: '(no output)',
        waiting: 'Running dshwolf…',
        label: 'dshwolf command result',
      }

      const PAGE_CSS = `
        .ow-page { color: var(--dsw-alias-label-primary); max-width: 760px; padding: 4px 0 24px; font-size: 13px; line-height: 1.5; }
        .ow-head h1 { margin: 0 0 4px; font-size: 18px; font-weight: 600; }
        .ow-head p { margin: 0 0 14px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
        .ow-group { border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; padding: 12px 14px; margin-bottom: 12px; background: var(--dsw-alias-bg-layer-1); }
        .ow-group-title { margin: 0 0 8px; font-size: 13px; font-weight: 600; }
        .ow-row { display: flex; flex-direction: column; gap: 3px; padding: 7px 0; border-top: 1px solid var(--dsw-alias-border-l2); }
        .ow-row:first-of-type { border-top: 0; }
        .ow-row-head { display: flex; align-items: center; gap: 8px; justify-content: space-between; }
        .ow-label { font-weight: 500; }
        .ow-hint { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
        .ow-input, .ow-select, .ow-textarea { width: 100%; box-sizing: border-box; color: inherit; background: transparent; border: 1px solid var(--dsw-alias-border-l3); border-radius: 6px; padding: 5px 8px; font: inherit; }
        .ow-textarea { min-height: 64px; resize: vertical; font-family: ui-monospace, monospace; font-size: 12px; }
        .ow-input:focus, .ow-select:focus, .ow-textarea:focus { outline: 2px solid var(--dsw-alias-state-info-primary, #4a8cff); outline-offset: 1px; }
        .ow-row-toggle { display: flex; align-items: center; gap: 8px; }
        .ow-workspace-list { display: flex; flex-direction: column; gap: 2px; margin-top: 2px; }
        .ow-workspace { display: flex; align-items: flex-start; gap: 8px; padding: 4px 6px; border-radius: 6px; cursor: pointer; }
        .ow-workspace:hover { background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.08)); }
        .ow-workspace-main { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
        .ow-workspace-title { font-weight: 500; }
        .ow-workspace-path { color: var(--dsw-alias-label-tertiary); font-size: 11px; word-break: break-all; }
        .ow-reset { border: 0; background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; font-size: 12px; text-decoration: underline; }
        .ow-footer { display: flex; align-items: center; gap: 10px; margin-top: 6px; }
        .ow-btn { border-radius: 6px; padding: 6px 14px; font: inherit; cursor: pointer; border: 1px solid var(--dsw-alias-border-l3); background: transparent; color: inherit; }
        .ow-btn.primary { background: var(--dsw-alias-state-info-primary, #4a8cff); border-color: transparent; color: #fff; }
        .ow-btn:disabled { opacity: .5; cursor: default; }
        .ow-notice { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
        .ow-notice.error { color: var(--dsw-alias-state-error-primary); }
      `

      const CMD_CSS = `
        .ow-cmd { margin: 4px 0; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; }
        .ow-cmd-card { border: 1px solid var(--dsw-alias-border-l2); border-left: 3px solid var(--dsw-alias-state-idle-primary); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
        .ow-cmd-card[data-state="ok"] { border-left-color: var(--dsw-alias-state-success-primary); }
        .ow-cmd-card[data-state="error"] { border-left-color: var(--dsw-alias-state-error-primary); }
        .ow-cmd-head { display: flex; align-items: center; gap: 10px; padding: 9px 12px; }
        .ow-cmd-mark { flex: none; width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center; border-radius: 6px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-brand-primary); }
        .ow-cmd-line { min-width: 0; flex: 1 1 auto; display: flex; align-items: baseline; gap: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
        .ow-cmd-bin { color: var(--dsw-alias-brand-primary); font-weight: 600; white-space: nowrap; }
        .ow-cmd-args { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); }
        .ow-cmd-status { flex: none; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--dsw-alias-label-tertiary); white-space: nowrap; }
        .ow-cmd-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
        .ow-cmd-card[data-state="ok"] .ow-cmd-dot { background: var(--dsw-alias-state-success-primary); }
        .ow-cmd-card[data-state="error"] .ow-cmd-status { color: var(--dsw-alias-state-error-primary); }
        .ow-cmd-card[data-state="error"] .ow-cmd-dot { background: var(--dsw-alias-state-error-primary); }
        .ow-cmd-card[data-state="running"] .ow-cmd-dot { background: var(--dsw-alias-brand-primary); animation: ow-cmd-pulse 1.2s ease-in-out infinite; }
        @keyframes ow-cmd-pulse { 0%, 100% { opacity: .35; } 50% { opacity: 1; } }
        .ow-cmd-body { border-top: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); padding: 9px 12px; }
        .ow-cmd-out { margin: 0; color: var(--dsw-alias-label-primary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
        .ow-cmd-out.expanded { max-height: 340px; overflow: auto; }
        .ow-cmd-out-line { display: block; min-height: 1.55em; }
        .ow-cmd-out-line[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
        .ow-cmd-empty { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
        .ow-cmd-foot { display: flex; justify-content: flex-end; margin-top: 6px; }
        .ow-cmd-toggle { border: 0; background: transparent; padding: 0; color: var(--dsw-alias-label-secondary); cursor: pointer; font: inherit; font-size: 12px; text-decoration: underline; text-underline-offset: 2px; }
        .ow-cmd-toggle:hover { color: var(--dsw-alias-brand-primary); }
      `

      /** Draft text/state of one field from its stored JSON value. */
      function toDraft(def, value) {
        if (def.kind === 'bool') return value === true
        if (def.kind === 'list') return Array.isArray(value) ? value.join('\n') : ''
        if (def.kind === 'dict') return JSON.stringify(value ?? {}, null, 2)
        if (value === undefined || value === null) return ''
        return String(value)
      }

      /** Parse one draft back to the field's schema value. */
      function fromDraft(def, draft) {
        if (def.kind === 'bool') return { ok: true, value: draft === true }
        if (def.kind === 'number') {
          const text = String(draft).trim()
          if (text === '') return { ok: false }
          const num = Number(text)
          return Number.isFinite(num) ? { ok: true, value: num } : { ok: false }
        }
        if (def.kind === 'string' || def.kind === 'enum') return { ok: true, value: String(draft) }
        if (def.kind === 'list') {
          return { ok: true, value: String(draft).split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '') }
        }
        try {
          const parsed = JSON.parse(String(draft))
          return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
            ? { ok: true, value: parsed }
            : { ok: false }
        } catch {
          return { ok: false }
        }
      }

      /** Compare workspace paths the way the Host stores them. */
      function normPath(input) {
        let text = String(input ?? '').trim()
        if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
          text = text.slice(1, -1).trim()
        }
        text = text.replace(/\\/g, '/').replace(/\/+$/, '')
        if (/^[A-Za-z]:\//.test(text)) text = text.toLowerCase()
        return text
      }

      /** Unique workspace ids, preserving order and dropping blanks. */
      function uniqueIds(entries) {
        const seen = new Set()
        const out = []
        for (const entry of Array.isArray(entries) ? entries : []) {
          const id = String(entry).trim()
          if (id === '' || seen.has(id)) continue
          seen.add(id)
          out.push(id)
        }
        return out
      }

      /** Unique workspace paths (compared the way the Host stores them). */
      function uniqueEntries(entries) {
        const seen = new Set()
        const out = []
        for (const entry of Array.isArray(entries) ? entries : []) {
          const text = String(entry).trim()
          const key = normPath(text)
          if (key === '' || seen.has(key)) continue
          seen.add(key)
          out.push(text)
        }
        return out
      }

      /** Draft value of the merged workspace list: selected ids + paths. */
      function workspaceListDraft(values) {
        return {
          workspaceIds: uniqueIds(values?.workspaceIds),
          workspaces: uniqueEntries(values?.workspaces),
        }
      }

      /** One checkbox row per registered workspace, plus extras still in config. */
      function workspaceListRows(workspaceSnap, draft) {
        const registered = Array.isArray(workspaceSnap?.items) ? workspaceSnap.items : []
        const ids = new Set(draft.workspaceIds)
        const paths = new Set(draft.workspaces.map((entry) => normPath(entry)))
        const registeredIds = new Set()
        const registeredPaths = new Set()
        const rows = []
        for (const item of registered) {
          const id = String(item.workspaceId ?? item.id ?? '')
          const folders = (Array.isArray(item.folders) && item.folders.length > 0
            ? item.folders
            : (typeof item.path === 'string' && item.path !== '' ? [item.path] : [])).map((entry) => String(entry))
          if (id !== '') registeredIds.add(id)
          for (const folder of folders) registeredPaths.add(normPath(folder))
          if (id === '' && folders.length === 0) continue
          const key = 'ws:' + (id !== '' ? id : normPath(folders[0] ?? ''))
          const checked = (id !== '' && ids.has(id)) || folders.some((folder) => paths.has(normPath(folder)))
          rows.push({
            kind: 'workspace',
            key,
            id,
            title: item.title || item.path || id || folders[0],
            folders,
            checked,
            extra: false,
          })
        }
        for (const id of draft.workspaceIds) {
          if (registeredIds.has(id)) continue
          rows.push({ kind: 'id', key: 'id:' + id, id, title: id, folders: [], checked: true, extra: true })
        }
        for (const entry of draft.workspaces) {
          const target = normPath(entry)
          if (target === '' || registeredPaths.has(target)) continue
          rows.push({ kind: 'path', key: 'path:' + target, path: entry, title: entry, folders: [], checked: true, extra: true })
        }
        return rows
      }

      /** Rebuild both config lists after toggling one row. */
      function toggleWorkspaceList(rows, target, checked) {
        const ids = []
        const paths = []
        for (const row of rows) {
          if (row.kind === 'workspace') {
            const on = row.key === target.key ? checked : row.checked
            if (!on) continue
            if (row.id !== '') ids.push(row.id)
            for (const folder of row.folders) paths.push(folder)
          } else if (row.kind === 'id') {
            if (row.key === target.key && !checked) continue
            ids.push(row.id)
          } else {
            if (row.key === target.key && !checked) continue
            paths.push(row.path)
          }
        }
        return { workspaceIds: uniqueIds(ids), workspaces: uniqueEntries(paths) }
      }

      function Page(props) {
        const snap = props.useOpenwolfSettings((s) => s)
        const t = props.t
        const workspaceSnap = typeof props.useWorkspaces === 'function' ? props.useWorkspaces((s) => s) : null
        const [edits, setEdits] = React.useState({})
        const [saving, setSaving] = React.useState(false)
        const [notice, setNotice] = React.useState(null)

        if (snap.status === 'loading') {
          return h('div', { className: 'ow-page' }, h('style', null, PAGE_CSS), h('p', { className: 'ow-notice' }, t('loading')))
        }
        if (snap.status === 'unavailable' || snap.value === undefined) {
          return h('div', { className: 'ow-page' }, h('style', null, PAGE_CSS), h('p', { className: 'ow-notice error' }, t('unavailable')))
        }
        const values = snap.value
        const user = (snap.user !== null && typeof snap.user === 'object') ? snap.user : {}
        const writable = snap.writable === true
        const dirtyKeys = Object.keys(edits)

        const setEdit = (key, draft) => {
          setNotice(null)
          setEdits((prev) => ({ ...prev, [key]: draft }))
        }
        const discardAll = () => { setEdits({}); setNotice(null) }
        const resetField = async (key) => {
          setEdits((prev) => {
            const next = { ...prev }
            delete next[key]
            return next
          })
          try {
            const def = FIELD_BY_KEY[key]
            const keys = def?.kind === 'workspaceList' ? ['workspaceIds', 'workspaces'] : [key]
            let ok = true
            for (const field of keys) {
              if (!(await props.unsetField(field))) ok = false
            }
            setNotice(ok ? { kind: 'saved' } : { kind: 'rejected' })
          } catch {
            setNotice({ kind: 'failed' })
          }
        }
        const save = async () => {
          const ops = []
          for (const key of dirtyKeys) {
            const def = FIELD_BY_KEY[key]
            if (def === undefined) continue
            if (def.kind === 'workspaceList') {
              const draft = workspaceListDraft(edits[key])
              ops.push({ op: 'set', path: ['workspaceIds'], value: draft.workspaceIds })
              ops.push({ op: 'set', path: ['workspaces'], value: draft.workspaces })
              continue
            }
            const parsed = fromDraft(def, edits[key])
            if (!parsed.ok) {
              setNotice({ kind: 'invalid', field: key })
              return
            }
            ops.push({ op: 'set', path: [key], value: parsed.value })
          }
          if (ops.length === 0) return
          setSaving(true)
          try {
            const ok = await props.mutate(ops)
            if (ok) {
              setEdits({})
              setNotice({ kind: 'saved' })
            } else {
              setNotice({ kind: 'rejected' })
            }
          } catch {
            setNotice({ kind: 'failed' })
          } finally {
            setSaving(false)
          }
        }

        const renderField = (def) => {
          const id = `ow-field-${def.key}`
          const hasEdit = Object.prototype.hasOwnProperty.call(edits, def.key)
          const current = hasEdit
            ? edits[def.key]
            : def.kind === 'workspaceList' ? workspaceListDraft(values) : toDraft(def, values[def.key])
          const label = h('label', { className: 'ow-label', htmlFor: id }, t(`f.${def.key}`))
          const hintKey = `f.${def.key}.hint`
          const hintText = t(hintKey)
          const hint = hintText !== hintKey ? h('div', { className: 'ow-hint' }, hintText) : null
          const overridden = def.kind === 'workspaceList'
            ? (Object.prototype.hasOwnProperty.call(user, 'workspaceIds') || Object.prototype.hasOwnProperty.call(user, 'workspaces'))
            : Object.prototype.hasOwnProperty.call(user, def.key)
          const resetBtn = overridden && writable ? h('button', { type: 'button', className: 'ow-reset', onClick: () => { void resetField(def.key) } }, t('reset')) : null
          const invalid = notice?.kind === 'invalid' && notice.field === def.key
          const invalidNote = invalid ? h('div', { className: 'ow-hint', style: { color: 'var(--dsw-alias-state-error-primary)' } }, t('invalid')) : null

          if (def.kind === 'workspaceList') {
            const draft = workspaceListDraft(current)
            const rows = workspaceListRows(workspaceSnap, draft)
            const toggle = (row, checked) => {
              setEdit('workspaceList', toggleWorkspaceList(rows, row, checked))
            }
            const emptyText = workspaceSnap?.phase === 'pending' ? t('f.workspaceList.loading') : t('f.workspaceList.noList')
            return h('div', { className: 'ow-row', key: def.key },
              h('div', { className: 'ow-row-head' }, label, resetBtn),
              rows.length === 0 ? h('div', { className: 'ow-hint' }, emptyText) : null,
              h('div', { className: 'ow-workspace-list' }, rows.map((row) => {
                const rowId = `${id}-${row.key.replace(/[^a-zA-Z0-9]+/g, '-')}`
                return h('label', { className: 'ow-workspace', key: row.key, htmlFor: rowId },
                  h('input', {
                    id: rowId, type: 'checkbox', checked: row.checked, disabled: !writable,
                    onChange: (e) => { toggle(row, e.target.checked) },
                  }),
                  h('span', { className: 'ow-workspace-main' },
                    h('span', { className: 'ow-workspace-title' }, row.title),
                    row.folders.length > 0 ? h('span', { className: 'ow-workspace-path' }, row.folders.join(' · ')) : null,
                    row.kind === 'workspace' && row.id !== '' ? h('span', { className: 'ow-workspace-path' }, `id: ${row.id}`) : null,
                    row.extra ? h('span', { className: 'ow-workspace-path' }, t('f.workspaceList.extra')) : null))
              })),
              hint, invalidNote)
          }

          if (def.kind === 'bool') {
            return h('div', { className: 'ow-row', key: def.key },
              h('div', { className: 'ow-row-head' },
                h('div', { className: 'ow-row-toggle' },
                  h('input', {
                    id, type: 'checkbox', checked: current === true, disabled: !writable,
                    onChange: (e) => { setEdit(def.key, e.target.checked) },
                  }),
                  label),
                resetBtn),
              hint, invalidNote)
          }
          if (def.kind === 'enum') {
            return h('div', { className: 'ow-row', key: def.key },
              h('div', { className: 'ow-row-head' }, label, resetBtn),
              h('select', { id, className: 'ow-select', value: current, disabled: !writable, onChange: (e) => { setEdit(def.key, e.target.value) } },
                (def.options ?? []).map((opt) => {
                  const optKey = `opt.${def.key}.${opt}`
                  const optLabel = t(optKey)
                  return h('option', { key: opt, value: opt }, optLabel !== optKey ? optLabel : opt)
                })),
              hint, invalidNote)
          }
          if (def.kind === 'number') {
            return h('div', { className: 'ow-row', key: def.key },
              h('div', { className: 'ow-row-head' }, label, resetBtn),
              h('input', { id, className: 'ow-input', type: 'number', value: current, disabled: !writable, onChange: (e) => { setEdit(def.key, e.target.value) } }),
              hint, invalidNote)
          }
          if (def.kind === 'list' || def.kind === 'dict') {
            return h('div', { className: 'ow-row', key: def.key },
              h('div', { className: 'ow-row-head' }, label, resetBtn),
              h('textarea', { id, className: 'ow-textarea', value: current, disabled: !writable, spellCheck: false, onChange: (e) => { setEdit(def.key, e.target.value) } }),
              hint, invalidNote)
          }
          return h('div', { className: 'ow-row', key: def.key },
            h('div', { className: 'ow-row-head' }, label, resetBtn),
            h('input', { id, className: 'ow-input', type: 'text', value: current, disabled: !writable, onChange: (e) => { setEdit(def.key, e.target.value) } }),
            hint, invalidNote)
        }

        const noticeText = notice === null ? ''
          : notice.kind === 'saved' ? t('saved')
            : notice.kind === 'rejected' ? t('rejected')
              : notice.kind === 'invalid' ? t('invalid')
                : t('failed')
        const noticeClass = notice !== null && notice.kind !== 'saved' ? 'ow-notice error' : 'ow-notice'

        return h('div', { className: 'ow-page' },
          h('style', null, PAGE_CSS),
          h('header', { className: 'ow-head' },
            h('h1', null, t('title')),
            h('p', null, t('subtitle'))),
          writable ? null : h('p', { className: 'ow-notice error' }, t('notWritable')),
          GROUPS.map((group) => {
            const groupFields = FIELDS.filter((f) => f.group === group.id)
            if (groupFields.length === 0) return null
            return h('section', { className: 'ow-group', key: group.id },
              h('h2', { className: 'ow-group-title' }, t(group.titleKey)),
              groupFields.map(renderField))
          }),
          h('div', { className: 'ow-footer' },
            h('button', { type: 'button', className: 'ow-btn primary', disabled: !writable || saving || dirtyKeys.length === 0, onClick: () => { void save() } }, t('save')),
            dirtyKeys.length > 0 ? h('button', { type: 'button', className: 'ow-btn', disabled: saving, onClick: discardAll }, t('discard')) : null,
            h('span', { className: noticeClass, role: 'status' }, noticeText !== '' ? noticeText : dirtyKeys.length > 0 ? t('dirty') : '')),
          notice !== null && notice.kind === 'rejected'
            ? h('p', { className: 'ow-notice', style: { marginTop: '6px' } }, t('rejectedHint'))
            : null)
      }

      /** Create the settings controller: one store over the shared config form. */
      function createController(form) {
        let snapshot = form.getSnapshot()
        const listeners = new Set()
        const store = {
          getSnapshot: () => snapshot,
          subscribe: (listener) => {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
          },
        }
        const unsubscribe = form.subscribe(() => {
          snapshot = form.getSnapshot()
          for (const listener of [...listeners]) listener()
        })
        return {
          store,
          mutate: (ops) => form.mutate(ops),
          unsetField: (field) => form.unset(field),
          dispose: () => {
            unsubscribe()
            listeners.clear()
          },
        }
      }

      /** Split stored CLI output into display lines, flagging `[stderr] ` lines. */
      function wolfCliOutputLines(text) {
        if (typeof text !== 'string' || text === '') return []
        return text.split(/\r?\n/).map((line) => {
          if (line.startsWith('[stderr] ')) return { tone: 'error', text: line.slice(9) }
          if (line === '[stderr]') return { tone: 'error', text: '' }
          return { tone: 'normal', text: line }
        })
      }

      /** Custom command row card for `/wolf-cli` results. */
      function WolfCliCommandCard(props) {
        const node = props.node
        const t = props.t
        const [expanded, setExpanded] = React.useState(false)
        const outcome = node?.outcome ?? null
        const running = outcome === null
        const failed = outcome?.kind === 'error'
        const state = running ? 'running' : failed ? 'error' : 'ok'
        const status = running ? t('running') : failed ? t('failed') : t('success')
        const args = typeof node?.args === 'string' ? node.args.trim() : ''
        const lines = wolfCliOutputLines(outcome?.text ?? '')
        const collapsible = lines.length > CMD_PREVIEW_LINES
        const visible = expanded || !collapsible ? lines : lines.slice(0, CMD_PREVIEW_LINES)

        const body = running
          ? h('div', { className: 'ow-cmd-body' }, h('p', { className: 'ow-cmd-empty' }, t('waiting')))
          : lines.length === 0
            ? h('div', { className: 'ow-cmd-body' }, h('p', { className: 'ow-cmd-empty' }, t('empty')))
            : h('div', { className: 'ow-cmd-body' },
                h('pre', { className: expanded && collapsible ? 'ow-cmd-out expanded' : 'ow-cmd-out' },
                  visible.map((line, index) => h('span', {
                    key: index,
                    className: 'ow-cmd-out-line',
                    'data-tone': line.tone,
                  }, line.text))),
                collapsible
                  ? h('div', { className: 'ow-cmd-foot' },
                      h('button', {
                        type: 'button',
                        className: 'ow-cmd-toggle',
                        'aria-expanded': expanded,
                        onClick: () => { setExpanded((value) => !value) },
                      }, expanded ? t('collapse') : t('expand', { count: lines.length })))
                  : null)

        return h('div', { className: 'ow-cmd', 'data-state': state },
          h('style', null, CMD_CSS),
          h('div', {
            className: 'ow-cmd-card',
            'data-state': state,
            role: 'group',
            'aria-label': t('label'),
          },
            h('div', { className: 'ow-cmd-head' },
              h('span', { className: 'ow-cmd-mark', 'aria-hidden': true },
                h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none' },
                  h('path', { d: 'M3 4.5 6.5 8 3 11.5', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
                  h('path', { d: 'M8.5 11.5H13', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }))),
              h('span', { className: 'ow-cmd-line', title: args === '' ? 'dshwolf' : `dshwolf ${args}` },
                h('span', { className: 'ow-cmd-bin' }, 'dshwolf'),
                args === '' ? null : h('span', { className: 'ow-cmd-args' }, args)),
              h('span', { className: 'ow-cmd-status' },
                h('span', { className: 'ow-cmd-dot', 'aria-hidden': true }),
                status)),
            body))
      }

      return {
        inject: ['slots', 'locale', 'configForms'],
        apply(ctx) {
          ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'openwolf: settings dictionaries')
          ctx.effect(() => ctx.locale.register(CMD_LOCALE_NS, { zh: cmdZh, en: cmdEn }), 'openwolf: command card dictionaries')
          const form = ctx.configForms.get(NS)
          const controller = createController(form)
          ctx.effect(() => () => { controller.dispose() }, 'openwolf: settings form')
          ctx.effect(() => ctx.configForms.whileServed([NS], () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
            name: 'plugins.bundle.config',
            key: '@frankrwu/dsh-openwolf',
            locale: LOCALE_NS,
            inject: () => ({
              hooks: { openwolfSettings: controller.store },
              mutate: controller.mutate,
              unsetField: controller.unsetField,
            }),
          }, Page))), 'openwolf: settings page')
          ctx.effect(() => ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
            name: 'conversation.chat.commandview',
            key: 'wolf-cli',
            locale: CMD_LOCALE_NS,
          }, WolfCliCommandCard)), 'openwolf: /wolf-cli command card')
        },
      }
    },
  })
}
