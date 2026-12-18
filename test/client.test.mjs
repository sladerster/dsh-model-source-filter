import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

function loadModule() {
  let loaded = null
  const window = { __ModuleLoader__: { load(definition) { loaded = definition } } }
  vm.runInNewContext(source, { window, self: window, console, Set, Object, Array, String, Number, JSON, Promise })
  return loaded
}

test('client registers as a __ModuleLoader__ module with a lazy factory', () => {
  const definition = loadModule()
  assert.ok(definition)
  assert.equal(definition.id, 'dsh-model-source-filter')
  assert.equal(typeof definition.factory, 'function')
  const required = []
  const fakeRequire = name => { required.push(name); return { createElement() {}, useState() {}, useEffect() {}, useRef() {} } }
  const exported = definition.factory(fakeRequire)
  assert.deepEqual([...exported.inject], ['slots', 'locale'])
  assert.equal(typeof exported.apply, 'function')
  assert.deepEqual(required, [], 'factory itself must not touch React; require happens lazily inside apply')
  assert.match(source, /var React = require\('react'\)/)
})

test('apply resolves React through the factory-scoped require, never a global', () => {
  const definition = loadModule()
  const required = []
  const fakeReact = { createElement() {}, useState() {}, useEffect() {}, useRef() {} }
  const exported = definition.factory(name => {
    required.push(name)
    return fakeReact
  })
  const cleanups = []
  const fakeCtx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
    locale: { register() { return () => {} }, bind() { return key => key } },
    slots: { inject() { return () => {} }, register() { return () => {} } },
  }
  assert.doesNotThrow(() => exported.apply(fakeCtx))
  assert.deepEqual(required, ['react'])
  for (const dispose of cleanups.reverse()) dispose()
})

test('client uses the documented slots, route constants and stock menu pane hook', () => {
  assert.match(source, /conversation\.input\.model\.options/)
  assert.match(source, /conversation\.input\.model\.pane/)
  assert.match(source, /data-model-menu-pane': PANE_KEY/)
  assert.match(source, /openPane\(\{ key: PANE_KEY, title: tr\(props\.t, 'pane\.title'\) \}\)/)
  assert.match(source, /var STATE_ROUTE = '\/__dsh-model-source-filter\/state'/)
  assert.match(source, /var TOGGLE_ROUTE = '\/__dsh-model-source-filter\/toggle'/)
  assert.match(source, /ctx\.locale\.register\(NS, UI\)/)
  assert.match(source, /ctx\.slots\.inject\(slotName/)
  assert.match(source, /ctx\.slots\.register\(Object\.assign\(\{ name: slotName/)
})

test('client builds native accessible controls with keyboard handling and error states', () => {
  assert.match(source, /h\('button',[\s\S]*?type: 'button',\s*role: 'menuitem',/)
  assert.match(source, /h\('button', \{[\s\S]*?type: 'button',\s*role: 'switch',/)
  assert.match(source, /'aria-checked': isOn \? 'true' : 'false'/)
  assert.match(source, /'aria-labelledby': nameId/)
  assert.match(source, /'aria-describedby': group\.companions\.length > 0 \? detailId : undefined/)
  assert.match(source, /'data-dsh-msf-switch': 'true'/)
  assert.match(source, /disabled: controlsDisabled/)
  assert.match(source, /role: 'alert'/)
  assert.match(source, /'pane\.retry'/)
  assert.match(source, /event\.stopPropagation\(\)/)
  assert.match(source, /event\.shiftKey \? -1 : 1/)
  assert.doesNotMatch(source, /role: 'switch'[^\n]*onKeyDown/, 'Enter/Space use native button activation')
  // The pane must not swallow Escape; the stock menu handles it for the detail pane.
  const keyHandler = source.slice(source.indexOf('function onKeyDown(event)'), source.indexOf('var children = []'))
  assert.equal(keyHandler.includes('Escape'), false)
  assert.equal(keyHandler.includes('stopPropagation'), true)
})

test('client CSS is theme-driven and contains no external assets', () => {
  const cssBlock = source.slice(source.indexOf('var CSS = ['), source.indexOf('].join'))
  assert.match(cssBlock, /--dsw-focus-ring-color/)
  assert.match(cssBlock, /--dsw-alias-state-business-primary/)
  assert.match(cssBlock, /--dsw-alias-label-caption/)
  assert.match(cssBlock, /prefers-reduced-motion/)
  assert.match(cssBlock, /forced-colors/)
  assert.doesNotMatch(source, /@import|url\(\s*['"]?https?:/)
  assert.doesNotMatch(source, /\beval\s*\(|new Function\s*\(/)
  // The stock model menu wraps detail slots in its own scrolling `.groups`
  // viewport. The pane must not add a second scroll container inside it.
  const paneCss = cssBlock.match(/\.dsh-msf-pane\{([^}]*)\}/)
  assert.ok(paneCss, 'pane rule must exist')
  assert.doesNotMatch(paneCss[1], /overflow(?:-[xy])?\s*:\s*(?:auto|scroll)/)
  assert.doesNotMatch(paneCss[1], /max-height\s*:/)
})

test('both English and Russian dictionaries define every referenced UI key', () => {
  const ui = source.slice(source.indexOf('var UI = {'), source.indexOf('var CSS = ['))
  const keys = [...ui.matchAll(/^\s*'([^']+)':/gm)].map(match => match[1])
  const counts = new Map()
  for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1)
  const required = [
    'options.label', 'options.hiddenCount', 'options.allVisible', 'options.unavailable', 'options.loading',
    'pane.title', 'pane.summary', 'pane.hint', 'pane.loading', 'pane.refreshing', 'pane.empty', 'pane.listLabel', 'pane.retry',
    'row.on', 'row.off', 'row.partial', 'row.saving', 'group.controlsVision', 'error.network', 'error.auth', 'error.forbidden', 'error.notFound', 'error.tooLarge', 'error.server', 'error.invalid', 'error.generic',
  ]
  for (const key of required) assert.equal(counts.get(key), 2, `${key} must exist in en and ru`)
  assert.match(ui, /Источники моделей/)
  assert.match(ui, /Model sources/)
  // Every literal key used through tr(t, '...') is defined in the dictionaries.
  const used = new Set([...source.matchAll(/tr\([^,]+,\s*'([^']+)'/g)].map(match => match[1]))
  for (const key of used) assert.equal(counts.get(key), 2, `used key ${key} must be translated twice`)
})

function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

test('ModLens vision routes are grouped with their base provider in catalog order', () => {
  const { visionBaseId, normalizeView } = loadModule().__test
  assert.equal(visionBaseId('deepseek-modlens'), 'deepseek-official')
  assert.equal(visionBaseId('modlens-deepseek-account'), 'deepseek-account')
  assert.equal(visionBaseId('modlens-zai'), 'zai')
  assert.equal(visionBaseId('modlens-dsh-opencode-go'), 'dsh-opencode-go')
  assert.equal(visionBaseId('zai'), null)
  assert.equal(visionBaseId('modlens-'), null)

  const providers = [
    { id: 'deepseek-official', name: 'DeepSeek API', enabled: true },
    { id: 'deepseek-account', name: 'DeepSeek Account', enabled: true },
    { id: 'zai', name: 'zai', enabled: true },
    { id: 'polystrata', name: 'PolyStrata (local PC)', enabled: true },
    { id: 'nvidia', name: 'nvidia', enabled: true },
    { id: 'deepseek-modlens', name: 'DeepSeek API (modlens vision)', enabled: true },
    { id: 'modlens-deepseek-account', name: 'DeepSeek Account (modlens vision)', enabled: true },
    { id: 'modlens-zai', name: 'zai (modlens vision)', enabled: true },
    { id: 'modlens-dsh-opencode-go', name: 'DSH OpenCode Go (modlens vision)', enabled: true },
    { id: 'dsh-opencode-go', name: 'DSH OpenCode Go', enabled: true },
  ]
  const before = plain(providers)
  const view = normalizeView({ ok: true, providers, filtering: true, available: true })
  assert.deepEqual(plain(providers), before, 'grouping must not mutate the response')
  assert.equal(view.providers.length, 10, 'raw provider rows remain available in the store')
  assert.deepEqual(plain(view.groups.map(group => [group.id, group.companions.map(item => item.id)])), [
    ['deepseek-official', ['deepseek-modlens']],
    ['deepseek-account', ['modlens-deepseek-account']],
    ['zai', ['modlens-zai']],
    ['polystrata', []],
    ['nvidia', []],
    ['dsh-opencode-go', ['modlens-dsh-opencode-go']],
  ])
})

test('grouping keeps independent ids and handles companion ordering or a missing base', () => {
  const { groupProviders, groupStatus, summarizeGroups } = loadModule().__test
  const reversed = groupProviders([
    { id: 'modlens-zai', name: 'zai (modlens vision)', enabled: false },
    { id: 'zai', name: 'zai', enabled: true },
    { id: 'nvidia', name: 'nvidia', enabled: false },
  ])
  assert.deepEqual(plain(reversed.map(group => [group.id, group.companions.map(item => item.id)])), [
    ['zai', ['modlens-zai']],
    ['nvidia', []],
  ])
  assert.equal(groupStatus(reversed[0]), 'partial')
  assert.equal(groupStatus(reversed[1]), 'off')
  assert.deepEqual(plain(summarizeGroups(reversed)), { total: 2, hidden: 1, partial: 1, on: 0 })

  const lonely = groupProviders([{ id: 'modlens-zai', name: 'zai (modlens vision)', enabled: true }])
  assert.deepEqual(plain(lonely.map(group => [group.id, group.companions.length, groupStatus(group)])), [
    ['modlens-zai', 0, 'on'],
  ])

  const switched = groupProviders([
    { id: 'zai', name: 'zai', enabled: false },
    { id: 'modlens-zai', name: 'zai (modlens vision)', enabled: true },
  ])
  assert.equal(groupStatus(switched[0]), 'partial', 'a base off with its vision route on stays partially visible')
  assert.deepEqual(plain(switched[0].companions.map(item => item.id)), ['modlens-zai'])
})

test('grouped summaries count fully hidden and partially enabled sources', () => {
  const { normalizeView, summarizeGroups } = loadModule().__test
  const view = normalizeView({ ok: true, providers: [
    { id: 'deepseek-official', name: 'DeepSeek API', enabled: false },
    { id: 'deepseek-modlens', name: 'DeepSeek API (modlens vision)', enabled: false },
    { id: 'deepseek-account', name: 'DeepSeek Account', enabled: false },
    { id: 'modlens-deepseek-account', name: 'DeepSeek Account (modlens vision)', enabled: false },
    { id: 'zai', name: 'zai', enabled: false },
    { id: 'modlens-zai', name: 'zai (modlens vision)', enabled: false },
    { id: 'polystrata', name: 'PolyStrata (local PC)', enabled: false },
    { id: 'nvidia', name: 'nvidia', enabled: false },
    { id: 'dsh-opencode-go', name: 'DSH OpenCode Go', enabled: true },
    { id: 'modlens-dsh-opencode-go', name: 'DSH OpenCode Go (modlens vision)', enabled: false },
  ], filtering: true, available: true })
  assert.equal(view.providers.length, 10)
  assert.equal(view.hiddenCount, 9, 'raw route count stays available for protocol compatibility')
  assert.equal(view.groups.length, 6)
  assert.deepEqual(plain(summarizeGroups(view.groups)), { total: 6, hidden: 5, partial: 1, on: 0 })

  for (const group of view.groups) group.provider.enabled = true
  for (const group of view.groups) for (const companion of group.companions) companion.enabled = true
  assert.deepEqual(plain(summarizeGroups(view.groups)), { total: 6, hidden: 0, partial: 0, on: 6 })
})

test('client renders one combined switch per source and sends all group ids atomically', () => {
  const { normalizeView, groupIds, groupSwitchOn } = loadModule().__test
  const view = normalizeView({ ok: true, providers: [
    { id: 'zai', name: 'zai', enabled: false },
    { id: 'modlens-zai', name: 'zai (modlens vision)', enabled: false },
    { id: 'dsh-opencode-go', name: 'DSH OpenCode Go', enabled: true },
    { id: 'modlens-dsh-opencode-go', name: 'DSH OpenCode Go (modlens vision)', enabled: false },
    { id: 'nvidia', name: 'nvidia', enabled: true },
  ], filtering: true, available: true })
  const [zaiGroup, opencodeGroup, nvidiaGroup] = view.groups
  assert.deepEqual(plain(groupIds(zaiGroup)), ['zai', 'modlens-zai'])
  assert.deepEqual(plain(groupIds(opencodeGroup)), ['dsh-opencode-go', 'modlens-dsh-opencode-go'])
  assert.deepEqual(plain(groupIds(nvidiaGroup)), ['nvidia'])
  assert.equal(groupSwitchOn(zaiGroup), false, 'both routes off')
  assert.equal(groupSwitchOn(opencodeGroup), false, 'a mixed group is not fully on; one click enables both')
  assert.equal(groupSwitchOn(nvidiaGroup), true)
  assert.equal(view.groups.length, 3, 'companions never render as separate cards')

  assert.match(source, /function groupIds\(group\) \{[\s\S]*?var ids = \[group\.provider\.id\][\s\S]*?ids\.push\(group\.companions\[i\]\.id\)/)
  assert.match(source, /renderProviderRow\(group, baseNameId, baseNameId \+ '-detail'\)/)
  assert.doesNotMatch(source, /renderProviderRow\(group\.companions\[i\]/, 'no per-wrapper switch rows remain')
  assert.match(source, /store\.toggle\(groupIds\(group\), !groupSwitchOn\(group\)\)/)
  assert.match(source, /request\('POST', TOGGLE_ROUTE, \{ ids: ids\.slice\(\), enabled: enabled === true \}\)/)
  assert.match(source, /'data-dsh-msf-provider-ids': ids\.join\(' '\)/)
  assert.match(source, /tr\(props\.t, 'group\.controlsVision'\)/)
  assert.doesNotMatch(source, /dsh-msf-row-vision/)
  assert.match(source, /'data-dsh-msf-group-count': String\(summary\.total\)/)
  assert.match(source, /'data-dsh-msf-provider-group': group\.id/)
  assert.match(source, /'aria-labelledby': baseNameId/)
  assert.match(source, /'data-dsh-msf-provider': group\.provider\.id/)
  assert.match(source, /summary\.partial > 0[\s\S]{0,160}'pane\.summaryPartial'/)
  assert.match(source, /hidden > 0\) meta = tr\(props\.t, 'options\.hiddenPartial'/)
})
