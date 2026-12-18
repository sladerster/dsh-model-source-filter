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
  assert.match(source, /'aria-checked': provider\.enabled \? 'true' : 'false'/)
  assert.match(source, /'aria-labelledby': nameId/)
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
    'row.on', 'row.off', 'row.saving', 'error.network', 'error.auth', 'error.forbidden', 'error.notFound', 'error.tooLarge', 'error.server', 'error.invalid', 'error.generic',
  ]
  for (const key of required) assert.equal(counts.get(key), 2, `${key} must exist in en and ru`)
  assert.match(ui, /Источники моделей/)
  assert.match(ui, /Model sources/)
  // Every literal key used through tr(t, '...') is defined in the dictionaries.
  const used = new Set([...source.matchAll(/tr\([^,]+,\s*'([^']+)'/g)].map(match => match[1]))
  for (const key of used) assert.equal(counts.get(key), 2, `used key ${key} must be translated twice`)
})
