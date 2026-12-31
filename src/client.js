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
      /** Dictionary namespace for the in-app dashboard panel. */
      const DASH_NS = 'openwolf.dashboard'
      /** Right-sidebar tab type identity and kind. */
      const DASH_TAB_ID = '@frankrwu/dsh-openwolf/dashboard'
      const DASH_TAB_KIND = 'openwolf'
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
        repaired: '已自动清理旧的 profile 配置，请再点一次保存',
        rejectedHint: '若反复被拒绝：检查是否同时安装了上游 dsh-openwolf，或 profile 的 cordis.patch.yml 里仍有重复的 openwolf 行。',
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
        repaired: 'Stale profile config was cleaned up automatically — click Save again',
        rejectedHint: 'If saving keeps failing, check whether the upstream dsh-openwolf plugin is also installed, or whether the profile cordis.patch.yml still has a duplicate openwolf row.',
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

      const dashZh = {
        title: 'OpenWolf',
        subtitle: '代码地图与第二大脑 · 工作区数据',
        refresh: '刷新',
        rescan: '重新扫描',
        rescanning: '正在扫描…',
        rescanHint: '重新扫描工作区并更新代码地图',
        loading: '正在读取 dashboard…',
        noWorkspaces: '还没有已注册的 DSH 工作区。请先在侧栏添加工作区。',
        disabled: '未启用',
        updated: '更新于 {time}',
        'tab.tokens': 'Tokens',
        'tab.health': '上下文健康',
        'tab.anatomy': 'Anatomy',
        'tab.activity': '活动',
        'tab.bugs': 'Bugs',
        'section.tokens': 'Tokens',
        'section.health': '上下文健康',
        'section.anatomy': 'Anatomy',
        'section.activity': '活动时间线',
        'section.bugs': 'Bug 记录',
        'label.workspace': '工作区',
        'label.sessions': '会话数（累计）',
        'label.measured': '实测 token（保留窗口）',
        'label.estimated': '估算 token',
        'label.injected': '注入 token（累计）',
        'label.saved': '节省 token（累计估算）',
        'label.overhead': '注入 / 实测（保留窗口）',
        'label.windowNote': '实测、估算与开销比只统计账本保留的最近 {sessions} 个会话（上限 {cap}）；注入、节省与会话数为累计值。',
        'label.status': '状态',
        'label.healthy': '健康',
        'label.attention': '需关注',
        'label.scan': '代码地图扫描',
        'label.lastScanned': '最近扫描',
        'label.scanAge': '扫描年龄',
        'label.fresh': '新鲜',
        'label.files': '文件数',
        'label.lines': '行数',
        'label.gitHead': 'git HEAD 变化',
        'label.stale': '过期原因',
        'label.partial': '部分扫描',
        'label.budgets': '预算',
        'label.digestBudget': '摘要预算',
        'label.rescanInterval': '重扫间隔',
        'label.statusTokens': 'STATUS.md',
        'label.overBudget': '超出预算',
        'label.nextPhase': 'Next phase 已填写',
        'label.warnings': '警告',
        'label.noWarnings': '无警告',
        'label.bySource': '注入来源',
        'label.savedBySource': '节省来源',
        'label.source': '来源',
        'label.tokens': 'token',
        'label.never': '从未',
        'label.yes': '是',
        'label.no': '否',
        'label.none': '无',
        'label.ledgerSessions': '账本会话',
        'label.stateFiles': '会话状态文件',
        'label.latestState': '最近状态',
      }

      const dashEn = {
        title: 'OpenWolf',
        subtitle: 'Code map and second brain · workspace data',
        refresh: 'Refresh',
        rescan: 'Rescan',
        rescanning: 'Scanning…',
        rescanHint: 'Rescan the workspace and update the code map',
        loading: 'Reading dashboard…',
        noWorkspaces: 'No DSH workspace is registered yet. Add one in the sidebar first.',
        disabled: 'disabled',
        updated: 'Updated {time}',
        'tab.tokens': 'Tokens',
        'tab.health': 'Context health',
        'tab.anatomy': 'Anatomy',
        'tab.activity': 'Activity',
        'tab.bugs': 'Bugs',
        'section.tokens': 'Tokens',
        'section.health': 'Context health',
        'section.anatomy': 'Anatomy',
        'section.activity': 'Activity timeline',
        'section.bugs': 'Bugs',
        'label.workspace': 'Workspace',
        'label.sessions': 'Sessions (lifetime)',
        'label.measured': 'Measured tokens (retained)',
        'label.estimated': 'Estimated tokens',
        'label.injected': 'Injected tokens (lifetime)',
        'label.saved': 'Saved tokens (est., lifetime)',
        'label.overhead': 'Injected / measured (retained)',
        'label.windowNote': 'Measured, estimated, and the ratio cover only the newest {sessions} retained ledger sessions (cap {cap}); injected, saved, and sessions are lifetime totals.',
        'label.status': 'Status',
        'label.healthy': 'Healthy',
        'label.attention': 'Needs attention',
        'label.scan': 'Code map scan',
        'label.lastScanned': 'Last scan',
        'label.scanAge': 'Scan age',
        'label.fresh': 'Fresh',
        'label.files': 'Files',
        'label.lines': 'Lines',
        'label.gitHead': 'Git HEAD moved',
        'label.stale': 'Stale reason',
        'label.partial': 'Partial scan',
        'label.budgets': 'Budgets',
        'label.digestBudget': 'Digest budget',
        'label.rescanInterval': 'Rescan interval',
        'label.statusTokens': 'STATUS.md',
        'label.overBudget': 'over budget',
        'label.nextPhase': 'Next phase filled',
        'label.warnings': 'Warnings',
        'label.noWarnings': 'No warnings',
        'label.bySource': 'Injected by source',
        'label.savedBySource': 'Saved by source',
        'label.source': 'Source',
        'label.tokens': 'tokens',
        'label.never': 'Never',
        'label.yes': 'Yes',
        'label.no': 'No',
        'label.none': 'None',
        'label.ledgerSessions': 'Ledger sessions',
        'label.stateFiles': 'Session state files',
        'label.latestState': 'Latest state',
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

      const DASH_CSS = `
        .ow-dash { height: 100%; overflow: auto; box-sizing: border-box; padding: 14px 16px 24px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); font-size: 13px; line-height: 1.5; }
        .ow-dash-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
        .ow-dash-title h1 { margin: 0 0 4px; font-size: 17px; font-weight: 600; }
        .ow-dash-title p { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
        .ow-dash-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .ow-dash-select { max-width: 260px; color: inherit; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; padding: 5px 8px; font: inherit; }
        .ow-dash-btn { border-radius: 6px; padding: 5px 12px; font: inherit; cursor: pointer; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: inherit; }
        .ow-dash-btn:disabled { opacity: .5; cursor: default; }
        .ow-dash-updated { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
        .ow-dash-workspace { max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); font-size: 12px; }
        .ow-dash-tabs { display: flex; gap: 4px; flex-wrap: wrap; margin: 0 0 10px; padding-bottom: 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
        .ow-dash-tab { border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); border-radius: 6px; padding: 4px 9px; font: inherit; font-size: 12px; cursor: pointer; }
        .ow-dash-tab:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
        .ow-dash-tab.active { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary); font-weight: 600; }
        .ow-dash-pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.55; color: var(--dsw-alias-label-secondary); }
        .ow-dash-activity, .ow-dash-bugs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
        .ow-dash-activity-row, .ow-dash-bug { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 8px 10px; background: var(--dsw-alias-bg-layer-2); }
        .ow-dash-activity-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
        .ow-dash-activity-time { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
        .ow-dash-activity-action { color: var(--dsw-alias-label-primary); font-weight: 600; font-size: 12px; }
        .ow-dash-activity-files { margin-top: 3px; color: var(--dsw-alias-label-secondary); font-size: 11px; overflow-wrap: anywhere; }
        .ow-dash-activity-meta, .ow-dash-bug-meta { margin-top: 3px; color: var(--dsw-alias-label-tertiary); font-size: 11px; overflow-wrap: anywhere; }
        .ow-dash-bug-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; overflow-wrap: anywhere; }
        .ow-dash-bug-fix { margin-top: 4px; color: var(--dsw-alias-label-primary); font-size: 12px; overflow-wrap: anywhere; }
        .ow-dash-error { margin: 0 0 12px; padding: 8px 10px; border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 8px; color: var(--dsw-alias-state-error-primary); }
        .ow-dash-empty { color: var(--dsw-alias-label-tertiary); }
        .ow-dash-section { border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); padding: 14px; margin-bottom: 14px; }
        .ow-dash-section-head { display: flex; align-items: center; gap: 10px; justify-content: space-between; }
        .ow-dash-section-title { margin: 0 0 10px; font-size: 14px; font-weight: 600; }
        .ow-dash-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; margin-bottom: 12px; }
        .ow-dash-metric { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 8px 10px; background: var(--dsw-alias-bg-layer-2); }
        .ow-dash-metric-label { color: var(--dsw-alias-label-secondary); font-size: 11px; }
        .ow-dash-metric-value { margin-top: 2px; font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; }
        .ow-dash-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
        .ow-dash-sub h3 { margin: 0 0 6px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
        .ow-dash-table { width: 100%; border-collapse: collapse; font-size: 12px; }
        .ow-dash-table th, .ow-dash-table td { text-align: left; padding: 4px 6px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
        .ow-dash-table th { color: var(--dsw-alias-label-tertiary); font-weight: 400; }
        .ow-dash-num { text-align: right; font-variant-numeric: tabular-nums; }
        .ow-dash-muted { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
        .ow-dash-warnings { margin: 0; padding-left: 18px; color: var(--dsw-alias-state-warn-primary); font-size: 12px; }
        .ow-dash-badge { border-radius: 999px; padding: 2px 8px; font-size: 11px; border: 1px solid currentColor; }
        .ow-dash-badge.ok { color: var(--dsw-alias-state-success-primary); }
        .ow-dash-badge.warn { color: var(--dsw-alias-state-warn-primary); }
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

        /** Try the Host's stale-profile repair after a rejected write. */
        const repairStaleProfile = async () => {
          try {
            const result = await dashboardFetchJson('/openwolf/api/repair-settings', 'POST')
            return result !== null && typeof result === 'object' && result.repaired === true
          } catch {
            return false
          }
        }
        /** Run one write; on rejection repair the profile patch and retry. */
        const writeWithRepair = async (run) => {
          if (await run()) return 'saved'
          if (!(await repairStaleProfile())) return 'rejected'
          for (let attempt = 0; attempt < 3; attempt += 1) {
            await new Promise((done) => setTimeout(done, 500))
            if (await run()) return 'saved'
          }
          return 'repaired'
        }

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
            const outcome = await writeWithRepair(async () => {
              let ok = true
              for (const field of keys) {
                if (!(await props.unsetField(field))) ok = false
              }
              return ok
            })
            setNotice({ kind: outcome })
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
            const outcome = await writeWithRepair(() => props.mutate(ops))
            if (outcome === 'saved') {
              setEdits({})
              setNotice({ kind: 'saved' })
            } else {
              setNotice({ kind: outcome })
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
              : notice.kind === 'repaired' ? t('repaired')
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

      /** Compact number formatting for the dashboard panel. */
      function dashNumber(value) {
        const number = Number(value)
        return Number.isFinite(number) ? number.toLocaleString() : '0'
      }

      /** Local date-time string for a dashboard timestamp. */
      function dashTime(value) {
        if (typeof value !== 'string' || value === '') return ''
        const date = new Date(value)
        return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
      }

      /** Percentage label for the injection overhead ratio. */
      function dashPercent(ratio) {
        return typeof ratio === 'number' && Number.isFinite(ratio) ? (ratio * 100).toFixed(1) + '%' : '—'
      }

      /** Same-origin JSON fetch for the in-app dashboard routes. */
      async function dashboardFetchJson(path, method) {
        const response = await fetch(path, {
          method: method ?? 'GET',
          headers: { accept: 'application/json' },
          credentials: 'same-origin',
        })
        if (!response.ok) {
          let message = 'HTTP ' + response.status
          try {
            const body = await response.json()
            if (body && typeof body.error === 'string' && body.error !== '') message = body.error
          } catch {
            // non-JSON error body
          }
          throw new Error(message)
        }
        return response.json()
      }

      function dashMetric(label, value) {
        return h('div', { className: 'ow-dash-metric' },
          h('div', { className: 'ow-dash-metric-label' }, label),
          h('div', { className: 'ow-dash-metric-value' }, value))
      }

      function dashTable(rows) {
        return h('table', { className: 'ow-dash-table' },
          h('tbody', null, rows.map(([key, value]) => h('tr', { key },
            h('td', null, key),
            h('td', { className: 'ow-dash-num' }, value)))))
      }

      function dashSourceTable(title, t, rows) {
        return h('div', { className: 'ow-dash-sub' },
          h('h3', null, title),
          rows.length === 0
            ? h('p', { className: 'ow-dash-muted' }, t('label.none'))
            : h('table', { className: 'ow-dash-table' },
                h('thead', null, h('tr', null,
                  h('th', null, t('label.source')),
                  h('th', { className: 'ow-dash-num' }, t('label.tokens')))),
                h('tbody', null, rows.map(([source, tokens]) => h('tr', { key: source },
                  h('td', null, source),
                  h('td', { className: 'ow-dash-num' }, dashNumber(tokens)))))))
      }

      function renderDashboardTokens(t, report) {
        const injectedRows = Object.entries(report.injectedBySource || {}).sort((a, b) => b[1] - a[1])
        const savedRows = Object.entries(report.savedBySource || {}).sort((a, b) => b[1] - a[1])
        const window = report.window || {}
        return h('section', { className: 'ow-dash-section' },
          h('h2', { className: 'ow-dash-section-title' }, t('section.tokens')),
          h('div', { className: 'ow-dash-metrics' },
            dashMetric(t('label.sessions'), dashNumber(report.totalSessions)),
            dashMetric(t('label.measured'), dashNumber(report.measuredTokens) + ' tok'),
            dashMetric(t('label.injected'), dashNumber(report.injectedTokens) + ' tok'),
            dashMetric(t('label.saved'), dashNumber(report.savedTokens) + ' tok'),
            dashMetric(t('label.overhead'), dashPercent(report.overheadRatio))),
          h('p', { className: 'ow-dash-muted' }, t('label.windowNote', {
            sessions: dashNumber(window.retainedSessions ?? 0),
            cap: dashNumber(window.sessionCap ?? 0),
          })),
          h('div', { className: 'ow-dash-columns' },
            dashSourceTable(t('label.bySource'), t, injectedRows),
            dashSourceTable(t('label.savedBySource'), t, savedRows)))
      }

      function renderDashboardHealth(t, health) {
        const scan = health.scan || {}
        const budgets = health.budgets || {}
        const state = budgets.state || {}
        const handoff = health.handoff || {}
        const sessions = health.sessions || {}
        const warnings = Array.isArray(health.warnings) ? health.warnings : []
        const scanRows = [
          [t('label.lastScanned'), scan.lastScanned ? dashTime(scan.lastScanned) : t('label.never')],
          [t('label.scanAge'), typeof scan.ageHours === 'number' ? scan.ageHours + 'h' : '—'],
          [t('label.fresh'), scan.fresh ? t('label.yes') : t('label.no')],
          [t('label.files'), dashNumber(scan.totalFiles)],
          [t('label.lines'), dashNumber(scan.totalLines)],
          [t('label.gitHead'), scan.gitHeadMoved ? t('label.yes') : t('label.no')],
          [t('label.stale'), scan.staleReason || t('label.none')],
          [t('label.partial'), scan.partial ? t('label.yes') : t('label.no')],
        ]
        const budgetRows = [
          [t('label.digestBudget'), dashNumber(budgets.digestTokens) + ' tok'],
          [t('label.rescanInterval'), String(budgets.rescanIntervalHours) + 'h'],
          [t('label.statusTokens'), dashNumber(state.statusTokens) + ' / ' + dashNumber(state.statusBudgetTokens) + ' tok' + (state.statusOverBudget ? ' · ' + t('label.overBudget') : '')],
          [t('label.nextPhase'), handoff.nextPhaseFilled ? t('label.yes') : t('label.no')],
        ]
        const sessionRows = [
          [t('label.sessions'), dashNumber(sessions.total)],
          [t('label.ledgerSessions'), dashNumber(sessions.tracked)],
          [t('label.stateFiles'), dashNumber(sessions.stateFiles)],
          [t('label.latestState'), sessions.latestStateAt ? dashTime(sessions.latestStateAt) : t('label.never')],
        ]
        return h('section', { className: 'ow-dash-section' },
          h('div', { className: 'ow-dash-section-head' },
            h('h2', { className: 'ow-dash-section-title' }, t('section.health')),
            h('span', { className: 'ow-dash-badge ' + (health.ok ? 'ok' : 'warn') },
              health.ok ? t('label.healthy') : t('label.attention'))),
          h('div', { className: 'ow-dash-columns' },
            h('div', { className: 'ow-dash-sub' }, h('h3', null, t('label.scan')), dashTable(scanRows)),
            h('div', { className: 'ow-dash-sub' }, h('h3', null, t('label.budgets')), dashTable(budgetRows)),
            h('div', { className: 'ow-dash-sub' }, h('h3', null, t('label.sessions')), dashTable(sessionRows))),
          h('div', { className: 'ow-dash-sub' },
            h('h3', null, t('label.warnings')),
            warnings.length === 0
              ? h('p', { className: 'ow-dash-muted' }, t('label.noWarnings'))
              : h('ul', { className: 'ow-dash-warnings' },
                  warnings.map((warning, index) => h('li', { key: index }, warning)))))
      }

      /** Sidebar glyph for the dashboard panel entry. */
      function WolfPanelIcon(props) {
        const size = typeof props.size === 'number' ? props.size : 16
        return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, style: { display: 'block' } },
          h('path', {
            d: 'M2 8c1.5-2.8 3.8-4.2 6-4.2S12.5 5.2 14 8c-1.5 2.8-3.8 4.2-6 4.2S3.5 10.8 2 8Z',
            stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round',
          }),
          h('circle', { cx: 8, cy: 8, r: 1.8, fill: 'currentColor' }))
      }

      const DASH_TABS = ['tokens', 'health', 'anatomy', 'activity', 'bugs']

      /** Fetch one dashboard tab's data for a resolved workspace. */
      async function fetchDashboardTab(tab, query) {
        if (tab === 'tokens') return { key: 'tokens', value: await dashboardFetchJson('/openwolf/api/report' + query) }
        if (tab === 'health') return { key: 'health', value: await dashboardFetchJson('/openwolf/api/context-health' + query) }
        if (tab === 'anatomy') return { key: 'anatomy', value: await dashboardFetchJson('/openwolf/api/anatomy' + query) }
        if (tab === 'activity') return { key: 'activity', value: await dashboardFetchJson('/openwolf/api/activity' + query) }
        return { key: 'bugs', value: await dashboardFetchJson('/openwolf/api/bugs' + query) }
      }

      function renderDashboardAnatomy(t, anatomy) {
        const markdown = typeof anatomy?.markdown === 'string' ? anatomy.markdown : ''
        return h('section', { className: 'ow-dash-section' },
          h('h2', { className: 'ow-dash-section-title' }, t('section.anatomy')),
          markdown.trim() === ''
            ? h('p', { className: 'ow-dash-muted' }, t('label.none'))
            : h('pre', { className: 'ow-dash-pre' }, markdown))
      }

      function renderDashboardActivity(t, activity) {
        const rows = Array.isArray(activity?.rows) ? activity.rows.slice(-50).reverse() : []
        return h('section', { className: 'ow-dash-section' },
          h('h2', { className: 'ow-dash-section-title' }, t('section.activity')),
          rows.length === 0
            ? h('p', { className: 'ow-dash-muted' }, t('label.none'))
            : h('ul', { className: 'ow-dash-activity' }, rows.map((row, index) => h('li', { key: index, className: 'ow-dash-activity-row' },
                h('div', { className: 'ow-dash-activity-head' },
                  h('span', { className: 'ow-dash-activity-time' }, row.time),
                  h('span', { className: 'ow-dash-activity-action' }, row.action)),
                h('div', { className: 'ow-dash-activity-files' }, row.files),
                h('div', { className: 'ow-dash-activity-meta' },
                  row.outcome + (row.tokens && row.tokens !== '0' ? ' · ' + row.tokens + ' tok' : ''))))))
      }

      function renderDashboardBugs(t, bugs) {
        const items = Array.isArray(bugs?.bugs) ? bugs.bugs.slice().reverse() : []
        return h('section', { className: 'ow-dash-section' },
          h('h2', { className: 'ow-dash-section-title' }, t('section.bugs') + ' (' + items.length + ')'),
          items.length === 0
            ? h('p', { className: 'ow-dash-muted' }, t('label.none'))
            : h('ul', { className: 'ow-dash-bugs' }, items.map((bug, index) => h('li', { key: bug.id ?? index, className: 'ow-dash-bug' },
                h('div', { className: 'ow-dash-bug-error' }, bug.error_message),
                h('div', { className: 'ow-dash-bug-fix' }, '→ ' + bug.fix),
                bug.file ? h('div', { className: 'ow-dash-bug-meta' }, bug.file) : null,
                bug.at ? h('div', { className: 'ow-dash-bug-meta' }, dashTime(bug.at)) : null))))
      }

      function renderDashboardTab(t, tab, value) {
        if (tab === 'tokens') return renderDashboardTokens(t, value)
        if (tab === 'health') return renderDashboardHealth(t, value)
        if (tab === 'anatomy') return renderDashboardAnatomy(t, value)
        if (tab === 'activity') return renderDashboardActivity(t, value)
        return renderDashboardBugs(t, value)
      }


      /** Right-sidebar dashboard tab: tokens, health, anatomy, activity, bugs. */
      function DashboardPanel(props) {
        const t = props.t
        const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
        const [workspace, setWorkspace] = React.useState(null)
        const [report, setReport] = React.useState(null)
        const [health, setHealth] = React.useState(null)
        const [anatomy, setAnatomy] = React.useState(null)
        const [activity, setActivity] = React.useState(null)
        const [bugs, setBugs] = React.useState(null)
        const [error, setError] = React.useState('')
        const [loading, setLoading] = React.useState(true)
        const [scanning, setScanning] = React.useState(false)
        const [updatedAt, setUpdatedAt] = React.useState('')
        const [activeTab, setActiveTab] = React.useState('tokens')
        const inflight = React.useRef(false)
        const seq = React.useRef(0)
        const lastSession = React.useRef(sessionId)

        // supersede bypasses the in-flight guard; the seq check discards stale results.
        async function load(showLoading, supersede, tab) {
          if (!supersede && inflight.current) return
          const mySeq = ++seq.current
          inflight.current = true
          if (showLoading) setLoading(true)
          try {
            const sessionQuery = sessionId === '' ? '' : '?sessionId=' + encodeURIComponent(sessionId)
            const list = await dashboardFetchJson('/openwolf/api/workspaces' + sessionQuery)
            const items = Array.isArray(list?.workspaces) ? list.workspaces : []
            if (mySeq !== seq.current) return
            const currentId = typeof list?.currentId === 'string' ? list.currentId : ''
            let current = items.find((item) => item.id === currentId)
            if (current === undefined || current.enabled !== true) {
              current = items.find((item) => item.enabled === true)
            }
            if (current === undefined) current = items[0]
            setWorkspace(current ?? null)
            if (current === undefined) {
              setReport(null)
              setHealth(null)
              setAnatomy(null)
              setActivity(null)
              setBugs(null)
              setError('')
              setUpdatedAt(new Date().toLocaleTimeString())
              return
            }
            const query = '?workspaceId=' + encodeURIComponent(current.id)
            const result = await fetchDashboardTab(tab, query)
            if (mySeq !== seq.current) return
            if (result.key === 'tokens') setReport(result.value)
            else if (result.key === 'health') setHealth(result.value)
            else if (result.key === 'anatomy') setAnatomy(result.value)
            else if (result.key === 'activity') setActivity(result.value)
            else setBugs(result.value)
            setError('')
            setUpdatedAt(new Date().toLocaleTimeString())
          } catch (err) {
            if (mySeq !== seq.current) return
            setError(err instanceof Error ? err.message : String(err))
          } finally {
            if (mySeq === seq.current) {
              inflight.current = false
              setLoading(false)
            }
          }
        }

        React.useEffect(() => {
          const sessionChanged = lastSession.current !== sessionId
          lastSession.current = sessionId
          if (sessionChanged) {
            setReport(null)
            setHealth(null)
            setAnatomy(null)
            setActivity(null)
            setBugs(null)
          }
          const cached = sessionChanged
            ? null
            : activeTab === 'tokens' ? report
              : activeTab === 'health' ? health
                : activeTab === 'anatomy' ? anatomy
                  : activeTab === 'activity' ? activity
                    : bugs
          setError('')
          void load(cached === null, true, activeTab)
        }, [sessionId, activeTab])

        React.useEffect(() => {
          const timer = setInterval(() => {
            if (!document.hidden && activeTab !== 'anatomy') void load(false, false, activeTab)
          }, 30000)
          const onVisible = () => {
            if (!document.hidden && activeTab !== 'anatomy') void load(false, false, activeTab)
          }
          document.addEventListener('visibilitychange', onVisible)
          return () => {
            clearInterval(timer)
            document.removeEventListener('visibilitychange', onVisible)
          }
        }, [sessionId, activeTab])

        // Rescan is the dashboard equivalent of wolf_refresh (dshwolf scan):
        // it rebuilds the code map, then reloads the current tab's data.
        async function rescan() {
          if (workspace === null || scanning) return
          setScanning(true)
          setError('')
          try {
            const query = '?workspaceId=' + encodeURIComponent(workspace.id)
            await dashboardFetchJson('/openwolf/api/refresh' + query, 'POST')
            await load(false, true, activeTab)
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err))
          } finally {
            setScanning(false)
          }
        }

        const activeValue = activeTab === 'tokens' ? report
          : activeTab === 'health' ? health
            : activeTab === 'anatomy' ? anatomy
              : activeTab === 'activity' ? activity
                : bugs

        return h('div', { className: 'ow-dash' },
          h('style', null, DASH_CSS),
          h('header', { className: 'ow-dash-head' },
            h('div', { className: 'ow-dash-title' },
              h('h1', null, t('title')),
              h('p', null, t('subtitle'))),
            h('div', { className: 'ow-dash-actions' },
              workspace !== null ? h('span', { className: 'ow-dash-workspace', title: workspace.root }, workspace.title) : null,
              h('button', {
                type: 'button',
                className: 'ow-dash-btn',
                title: t('rescanHint'),
                onClick: () => { void rescan() },
                disabled: workspace === null || scanning,
              }, scanning ? t('rescanning') : t('rescan')),
              h('button', {
                type: 'button',
                className: 'ow-dash-btn',
                onClick: () => { void load(false, true, activeTab) },
                disabled: loading || inflight.current,
              }, t('refresh')),
              updatedAt !== '' ? h('span', { className: 'ow-dash-updated' }, t('updated', { time: updatedAt })) : null)),
          h('div', { className: 'ow-dash-tabs', role: 'tablist' },
            DASH_TABS.map((tab) => h('button', {
              key: tab,
              type: 'button',
              role: 'tab',
              'aria-selected': activeTab === tab,
              className: 'ow-dash-tab' + (activeTab === tab ? ' active' : ''),
              onClick: () => { setActiveTab(tab) },
            }, t('tab.' + tab)))),
          error !== '' ? h('p', { className: 'ow-dash-error', role: 'alert' }, error) : null,
          workspace === null
            ? (error === '' ? h('p', { className: 'ow-dash-empty' }, loading ? t('loading') : t('noWorkspaces')) : null)
            : activeValue === null
              ? (error === '' ? h('p', { className: 'ow-dash-empty' }, t('loading')) : null)
              : renderDashboardTab(t, activeTab, activeValue))
      }
      

      return {
        inject: ['slots', 'locale', 'configForms'],
        apply(ctx) {
          ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'openwolf: settings dictionaries')
          ctx.effect(() => ctx.locale.register(CMD_LOCALE_NS, { zh: cmdZh, en: cmdEn }), 'openwolf: command card dictionaries')
          ctx.effect(() => ctx.locale.register(DASH_NS, { zh: dashZh, en: dashEn }), 'openwolf: dashboard dictionaries')
          const td = ctx.locale.bind(DASH_NS)
          ctx.inject(['sidebarRightTabs'], (inner) => {
            const tabs = inner.sidebarRightTabs
            if (tabs === undefined || typeof tabs.register !== 'function') return
            inner.effect(() => tabs.register({
              id: DASH_TAB_ID,
              kind: DASH_TAB_KIND,
              title: () => td('title'),
              guide: [{
                id: DASH_TAB_KIND,
                order: 30,
                title: () => td('title'),
                description: () => td('subtitle'),
                icon: WolfPanelIcon,
              }],
            }), 'openwolf: dashboard tab type')
            inner.effect(() => inner.slots.inject('sidebar.right.pane.tab', () => inner.slots.register({
              name: 'sidebar.right.pane.tab',
              key: DASH_TAB_ID,
              locale: DASH_NS,
            }, DashboardPanel)), 'openwolf: dashboard tab body')
          })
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
