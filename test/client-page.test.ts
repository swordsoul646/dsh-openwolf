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
  const fakeReact = {
    createElement: () => null,
    useState: () => [undefined, () => {}],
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
  let dictionaries: any
  const ctx = {
    locale: {
      bind: () => (key: string) => key,
      register: (_ns: string, values: any) => { dictionaries = values; return () => {} },
    },
    effect: (fn: () => any) => fn(),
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
  assert.match(dictionaries.zh.rejectedHint, /dshwolf harness clean --write/)
  assert.match(dictionaries.en.rejectedHint, /dshwolf harness clean --write/)
  await face.mutate([{ op: 'set', path: ['enabled'], value: false }])
  await face.unsetField('enabled')
})
