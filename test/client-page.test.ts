import { test } from 'node:test'
import assert from 'node:assert/strict'

test('client module registers the OpenWolf settings page on the Plugins page', async () => {
  let spec: any
  ;(globalThis as any).window = { __ModuleLoader__: { load(loaded: any) { spec = loaded } } }
  try {
    await import('../src/client.js')
  } finally {
    delete (globalThis as any).window
  }
  assert.equal(spec?.id, '@frankrwu/dsh-openwolf')
  let states: any[] = []
  let cursor = 0
  const fakeReact = {
    createElement: (type: any, props: any, ...children: any[]) => ({ type, props, children }),
    useState: (initial: any) => {
      const index = cursor++
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      const setState = (value: any) => {
        states[index] = typeof value === 'function' ? value(states[index]) : value
      }
      return [states[index], setState]
    },
    useEffect: () => {},
    useRef: (initial: any) => ({ current: initial }),
  }
  const exported = spec.factory((id: string) => {
    if (id === 'react') return fakeReact
    throw new Error(`unexpected require: ${id}`)
  })
  assert.deepEqual(exported.inject, ['slots', 'locale', 'configForms'])

  const registered: Array<{ options: any; component: any }> = []
  let servedNamespaces: string[] = []
  const controllerForm = {
    getSnapshot: () => ({ status: 'ready', value: { enabled: true }, base: {}, user: {}, revision: 1, writable: true }),
    subscribe: () => () => {},
    mutate: async () => true,
    unset: async () => true,
  }
  const dictionaries: Record<string, any> = {}
  const tabTypes: any[] = []
  const ctx = {
    locale: {
      bind: () => (key: string) => key,
      register: (ns: string, values: any) => { dictionaries[ns] = values; return () => {} },
    },
    effect: (fn: () => any) => fn(),
    inject: (_names: string[], callback: (inner: any) => any) => callback(ctx),
    sidebarRightTabs: {
      register: (definition: any) => { tabTypes.push(definition); return () => {} },
    },
    configForms: {
      get: () => controllerForm,
      whileServed: (names: string[], callback: () => any) => {
        servedNamespaces = names
        return callback()
      },
    },
    slots: {
      inject: (_name: string, callback: () => any) => callback(),
      register: (options: any, component: any) => {
        registered.push({ options, component })
        return () => {}
      },
    },
  }
  exported.apply(ctx)

  assert.deepEqual(servedNamespaces, ['openwolf'])
  assert.equal(registered.some((entry) => entry.options.name === 'settings.section'), false)
  const section = registered.find((entry) => entry.options.name === 'plugins.bundle.config')
  assert.ok(section, 'plugins.bundle.config is registered')
  assert.equal(section.options.key, '@frankrwu/dsh-openwolf')
  assert.equal(section.options.locale, 'openwolf.settings')
  const face = section.options.inject()
  assert.equal(typeof face.mutate, 'function')
  assert.equal(typeof face.unsetField, 'function')
  assert.equal(face.hooks.openwolfSettings.getSnapshot().status, 'ready')
  assert.doesNotMatch(dictionaries['openwolf.settings'].zh.rejectedHint, /dshwolf harness/)
  assert.doesNotMatch(dictionaries['openwolf.settings'].en.rejectedHint, /dshwolf harness/)
  assert.ok(dictionaries['openwolf.settings'].zh.repaired)
  assert.ok(dictionaries['openwolf.settings'].en.repaired)
  await face.mutate([{ op: 'set', path: ['enabled'], value: false }])
  await face.unsetField('enabled')

  // /wolf-cli result card: keyed command view + its own dictionary.
  const card = registered.find((entry) => entry.options.name === 'conversation.chat.commandview')
  assert.ok(card, 'conversation.chat.commandview is registered')
  assert.equal(card.options.key, 'wolf-cli')
  assert.equal(card.options.locale, 'openwolf.command')
  assert.equal(typeof card.component, 'function')
  assert.ok(dictionaries['openwolf.command'], 'command card dictionary is registered')
  assert.match(dictionaries['openwolf.command'].zh.expand, /\{count\}/)
  assert.match(dictionaries['openwolf.command'].en.expand, /\{count\}/)

  // Dashboard: a right-sidebar tab type with a guide entry and a session body.
  const tabType = tabTypes.find((definition) => definition.kind === 'openwolf')
  assert.ok(tabType, 'right-sidebar tab type is registered')
  assert.equal(tabType.id, '@frankrwu/dsh-openwolf/dashboard')
  assert.equal(typeof tabType.title, 'function')
  assert.equal(tabType.title(''), 'title')
  assert.equal(tabType.guide.length, 1)
  assert.equal(tabType.guide[0].title(), 'title')
  assert.equal(tabType.guide[0].description(), 'subtitle')
  const dashboardPanel = registered.find((entry) => entry.options.name === 'sidebar.right.pane.tab')
  assert.ok(dashboardPanel, 'sidebar.right.pane.tab is registered')
  assert.equal(dashboardPanel.options.key, tabType.id)
  assert.equal(dashboardPanel.options.locale, 'openwolf.dashboard')
  assert.equal(typeof dashboardPanel.component, 'function')
  assert.equal(registered.some((entry) => entry.options.name === 'sidebar.panellist' || entry.options.name === 'main'), false)
  assert.ok(dictionaries['openwolf.dashboard'], 'dashboard dictionary is registered')
  assert.ok(dictionaries['openwolf.dashboard'].zh.rescan, 'dashboard exposes the manual rescan action')
  assert.ok(dictionaries['openwolf.dashboard'].en.rescan, 'dashboard exposes the manual rescan action')
  assert.deepEqual(
    Object.keys(dictionaries['openwolf.dashboard'].zh).sort(),
    Object.keys(dictionaries['openwolf.dashboard'].en).sort(),
    'dashboard dictionaries stay aligned',
  )
  states = []
  cursor = 0
  const panelJson = JSON.stringify(dashboardPanel.component({ t: (key: string) => key, sessionId: 'sess-1' }))
  assert.match(panelJson, /ow-dash/)
  assert.match(panelJson, /loading/)
  assert.equal((panelJson.match(/"role":"tab"/g) ?? []).length, 5, 'all dashboard tabs render')
  assert.match(panelJson, /tab\.anatomy/)
  assert.match(panelJson, /tab\.activity/)
  assert.match(panelJson, /tab\.bugs/)

  const tree = card.component({
    node: { name: 'wolf-cli', args: ' status', outcome: { kind: 'success', text: 'brain: ok\n[stderr] warn' } },
    t: (key: string) => key,
  })
  const rendered = JSON.stringify(tree)
  assert.match(rendered, /dshwolf/)
  assert.match(rendered, /status/)
  assert.match(rendered, /brain: ok/)
  assert.match(rendered, /warn/)
  assert.match(rendered, /"data-tone":"error"/)

  const runningTree = card.component({
    node: { name: 'wolf-cli', args: ' scan', outcome: null },
    t: (key: string) => key,
  })
  assert.match(JSON.stringify(runningTree), /waiting/)

  // Long output starts with the preview lines and offers the expand toggle.
  const longTree = card.component({
    node: {
      name: 'wolf-cli',
      args: ' report',
      outcome: { kind: 'success', text: Array.from({ length: 8 }, (_, i) => `line ${i}`).join('\n') },
    },
    t: (key: string) => key,
  })
  const longJson = JSON.stringify(longTree)
  assert.equal((longJson.match(/"className":"ow-cmd-out-line"/g) ?? []).length, 5)
  assert.match(longJson, /ow-cmd-toggle/)

  // Settings page: one merged workspace checklist drives both workspaceIds
  // and workspaces (no second workspace list).
  states = []
  cursor = 0
  const snapshot: any = {
    status: 'ready',
    value: { enabled: true, workspaceMode: 'only', workspaceIds: [], workspaces: [], workspaceMemory: 'auto' },
    base: {},
    user: {},
    revision: 1,
    writable: true,
  }
  const workspaceItems = [
    { workspaceId: 'ws-a', title: 'Alpha', path: 'C:/work/alpha', folders: ['C:/work/alpha', 'C:/work/alpha-extra'] },
    { workspaceId: 'ws-b', title: 'Beta', path: 'C:/work/beta' },
  ]
  const mutations: any[] = []
  const renderPage = () => {
    cursor = 0
    return section.component({
      useOpenwolfSettings: (select: any) => select(snapshot),
      useWorkspaces: (select: any) => select({ phase: 'ready', items: workspaceItems }),
      t: (key: string) => key,
      mutate: async (ops: any[]) => { mutations.push(ops); return true },
      unsetField: async () => true,
    })
  }
  const nodes: any[] = []
  const walk = (node: any) => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (typeof node.type === 'string') nodes.push(node)
    if (Array.isArray(node.children)) for (const child of node.children) walk(child)
  }
  walk(renderPage())
  const workspaceCheckboxes = nodes.filter((node) => node.type === 'input'
    && node.props?.type === 'checkbox'
    && String(node.props?.id ?? '').startsWith('ow-field-workspaceList-'))
  assert.equal(workspaceCheckboxes.length, 2, 'one checkbox per registered workspace, not two lists')
  const pageJson = JSON.stringify(nodes.filter((node) => node.type !== 'input'))
  assert.match(pageJson, /f\.workspaceList/)
  assert.doesNotMatch(pageJson, /f\.workspaceIds/)
  assert.doesNotMatch(pageJson, /f\.workspaces/)
  assert.equal(workspaceCheckboxes[0].props.checked, false)
  workspaceCheckboxes[0].props.onChange({ target: { checked: true } })

  nodes.length = 0
  walk(renderPage())
  const saveButton = nodes.find((node) => node.type === 'button' && String(node.props?.className ?? '').includes('ow-btn primary'))
  assert.ok(saveButton, 'save button is rendered once a field is dirty')
  saveButton.props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(mutations, [[
    { op: 'set', path: ['workspaceIds'], value: ['ws-a'] },
    { op: 'set', path: ['workspaces'], value: ['C:/work/alpha', 'C:/work/alpha-extra'] },
  ]])
})
