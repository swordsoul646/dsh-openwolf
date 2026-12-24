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
        { key: 'workspaces', group: 'workspace', kind: 'list' },
        // Session digest and tool interception.
        { key: 'digestEnabled', group: 'session', kind: 'bool' },
        { key: 'sessionDigestBudgetTokens', group: 'session', kind: 'number' },
        { key: 'interceptReads', group: 'session', kind: 'bool' },
        { key: 'duplicateReadMode', group: 'session', kind: 'enum', options: ['warn', 'deny', 'off'] },
        { key: 'interceptWrites', group: 'session', kind: 'bool' },
        { key: 'compactionSurvival', group: 'session', kind: 'bool' },
        { key: 'reinjectionInterval', group: 'session', kind: 'number' },
        // Code map and files.
        { key: 'injectAgentsMd', group: 'map', kind: 'bool' },
        { key: 'agentsMdBlock', group: 'map', kind: 'enum', options: ['snippet', 'map'] },
        { key: 'agentsMdFile', group: 'map', kind: 'string' },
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
        { key: 'brainDir', group: 'brain', kind: 'string' },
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
        failed: '保存失败',
        loading: '正在读取设置…',
        unavailable: '当前 DSH 未提供设置服务（需要 0.4.0-alpha.1 或更新版本）',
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
        'f.workspaces': '工作区列表',
        'f.workspaces.hint': '勾选要生效的工作区（来自 DSH 已注册的工作区），用于“仅列表”或“排除列表”。在工作区生效即视为信任其 .dshwolf 内容；未生效的工作区里插件完全不工作。',
        'f.workspaces.noList': '还没有已注册的工作区，请先在 DSH 侧栏添加工作区。',
        'f.workspaces.loading': '正在读取工作区列表…',
        'f.digestEnabled': '会话摘要',
        'f.sessionDigestBudgetTokens': '摘要预算（token）',
        'f.interceptReads': '读取拦截（anatomy 提示与重复读）',
        'f.duplicateReadMode': '重复读取模式',
        'f.interceptWrites': '写入拦截（记录改动）',
        'f.compactionSurvival': '压缩后恢复会话状态',
        'f.reinjectionInterval': '规则重申间隔（工具调用数，0 关闭）',
        'f.injectAgentsMd': '写入 AGENTS.md 指引块',
        'f.injectAgentsMd.hint': '保存后运行 wolf_refresh（或等下一次扫描）才会写入/刷新 AGENTS.md。',
        'f.agentsMdBlock': 'AGENTS.md 块内容',
        'f.agentsMdBlock.hint': 'snippet：上游式短指引，指向 .dshwolf/OPENWOLF.md、cerebrum.md、anatomy.md（推荐）；map：写入完整代码地图。',
        'f.agentsMdFile': '指令文件名',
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
        'f.brainDir': '记忆库目录',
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
        'opt.agentsMdBlock.snippet': '短指引（推荐）',
        'opt.agentsMdBlock.map': '完整代码地图',
      }

      const en = {
        title: 'dsh-openwolf',
        subtitle: 'DeepSeek Harness plugin: code map and second brain. Changes take effect when saved — no cordis editing needed.',
        save: 'Save',
        discard: 'Discard changes',
        reset: 'Reset to default',
        saved: 'Saved',
        rejected: 'Save was rejected — check the values and try again',
        failed: 'Save failed',
        loading: 'Loading settings…',
        unavailable: 'This DSH does not serve plugin settings (needs 0.4.0-alpha.1 or newer)',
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
        'f.workspaces': 'Workspace list',
        'f.workspaces.hint': 'Tick the workspaces to scope (registered in DSH); used by the "only" and "except" modes. Enabling a workspace trusts its .dshwolf content; an out-of-scope workspace runs nothing.',
        'f.workspaces.noList': 'No registered workspaces yet — add one from the DSH sidebar first.',
        'f.workspaces.loading': 'Loading workspaces…',
        'f.digestEnabled': 'Session digest',
        'f.sessionDigestBudgetTokens': 'Digest budget (tokens)',
        'f.interceptReads': 'Read interception (anatomy hints, repeated reads)',
        'f.duplicateReadMode': 'Repeated-read mode',
        'f.interceptWrites': 'Write interception (change log)',
        'f.compactionSurvival': 'Restore session state after compaction',
        'f.reinjectionInterval': 'Rule reinjection interval (tool calls, 0 = off)',
        'f.injectAgentsMd': 'Write the AGENTS.md pointer/map block',
        'f.injectAgentsMd.hint': 'After saving, run wolf_refresh (or wait for the next scan) to write/refresh AGENTS.md.',
        'f.agentsMdBlock': 'AGENTS.md block content',
        'f.agentsMdBlock.hint': 'snippet: short upstream-style pointer to .dshwolf/OPENWOLF.md, cerebrum.md and anatomy.md (recommended); map: the full code map.',
        'f.agentsMdFile': 'Instruction file',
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
        'f.brainDir': 'Brain directory',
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
        'opt.agentsMdBlock.snippet': 'Short pointer (recommended)',
        'opt.agentsMdBlock.map': 'Full code map',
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
        if (def.key === 'workspaces') {
          const list = Array.isArray(draft) ? draft : String(draft ?? '').split(/\r?\n/)
          return { ok: true, value: list.map((entry) => String(entry).trim()).filter((entry) => entry !== '') }
        }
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
            const ok = await props.unsetField(key)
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
          const current = hasEdit ? edits[def.key] : toDraft(def, values[def.key])
          const label = h('label', { className: 'ow-label', htmlFor: id }, t(`f.${def.key}`))
          const hintKey = `f.${def.key}.hint`
          const hintText = t(hintKey)
          const hint = hintText !== hintKey ? h('div', { className: 'ow-hint' }, hintText) : null
          const overridden = Object.prototype.hasOwnProperty.call(user, def.key)
          const resetBtn = overridden && writable ? h('button', { type: 'button', className: 'ow-reset', onClick: () => { void resetField(def.key) } }, t('reset')) : null
          const invalid = notice?.kind === 'invalid' && notice.field === def.key
          const invalidNote = invalid ? h('div', { className: 'ow-hint', style: { color: 'var(--dsw-alias-state-error-primary)' } }, t('invalid')) : null

          // The block-content choice only matters while the AGENTS.md block is enabled.
          if (def.key === 'agentsMdBlock') {
            const injectOn = Object.prototype.hasOwnProperty.call(edits, 'injectAgentsMd')
              ? edits.injectAgentsMd === true
              : values.injectAgentsMd === true
            if (!injectOn) return null
          }

          if (def.key === 'workspaces') {
            const currentList = Array.isArray(hasEdit ? edits.workspaces : values.workspaces)
              ? (hasEdit ? edits.workspaces : values.workspaces)
              : []
            const registered = Array.isArray(workspaceSnap?.items) ? workspaceSnap.items : []
            const registeredPaths = new Set(registered.map((item) => normPath(item.path)))
            // Keep configured paths that are not in DSH's registered list visible
            // and removable, instead of silently dropping them on the next save.
            const extras = currentList.filter((p) => !registeredPaths.has(normPath(p)))
            const rows = registered.map((item) => ({
              path: item.path,
              title: item.title || item.path,
              checked: currentList.some((p) => normPath(p) === normPath(item.path)),
            })).concat(extras.map((p) => ({
              path: p,
              title: p,
              checked: true,
              extra: true,
            })))
            const toggle = (path, checked) => {
              const target = normPath(path)
              const next = checked
                ? [...currentList.filter((p) => normPath(p) !== target), path]
                : currentList.filter((p) => normPath(p) !== target)
              setEdit('workspaces', next)
            }
            const emptyText = workspaceSnap?.phase === 'pending' ? t('f.workspaces.loading') : t('f.workspaces.noList')
            return h('div', { className: 'ow-row', key: def.key },
              h('div', { className: 'ow-row-head' }, label, resetBtn),
              rows.length === 0 ? h('div', { className: 'ow-hint' }, emptyText) : null,
              h('div', { className: 'ow-workspace-list' }, rows.map((row) => {
                const rowId = `${id}-${normPath(row.path).replace(/[^a-zA-Z0-9]+/g, '-')}`
                return h('label', { className: 'ow-workspace', key: row.path, htmlFor: rowId },
                  h('input', {
                    id: rowId, type: 'checkbox', checked: row.checked, disabled: !writable,
                    onChange: (e) => { toggle(row.path, e.target.checked) },
                  }),
                  h('span', { className: 'ow-workspace-main' },
                    h('span', { className: 'ow-workspace-title' }, row.title),
                    h('span', { className: 'ow-workspace-path' }, row.path)))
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
            h('span', { className: noticeClass, role: 'status' }, noticeText !== '' ? noticeText : dirtyKeys.length > 0 ? t('dirty') : '')))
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

      return {
        inject: ['slots', 'locale', 'configForms'],
        apply(ctx) {
          ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'openwolf: settings dictionaries')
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
        },
      }
    },
  })
}
