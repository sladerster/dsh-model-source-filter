import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { apply } from '../lib/index.js'

const ORIGINAL_ENV = process.env.DSH_HOME

function providerFixtures() {
  return [
    { id: 'deepseek-account', name: 'DeepSeek Account', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }, { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' }] },
    { id: 'zai', name: 'Z.AI', models: [{ id: 'glm-5', name: 'GLM-5' }] },
    { id: 'openrouter', name: 'OpenRouter', models: [{ id: 'or-model', name: 'OR Model' }] },
    { id: 'broken', name: 'Broken Source', failure: 'missing credentials' },
  ]
}

async function buildCatalog(llm) {
  const groups = []
  const failures = []
  for (const provider of await llm.listProviders()) {
    if (provider.failure) {
      failures.push({ id: provider.id, name: provider.name, message: provider.failure })
      continue
    }
    const models = (provider.models ?? []).map(model => ({ id: model.id, name: model.name }))
    if (models.length > 0) groups.push({ id: provider.id, name: provider.name, models })
  }
  return {
    default: { provider: 'zai', model: 'glm-5' },
    routableProviders: groups.map(group => group.id),
    groups,
    failures,
  }
}

/** Mimics the gateway's receiver: a proxy view over the raw service instance. */
function gateway(raw) {
  const receiver = new Proxy(raw, {
    get(target, property) {
      if (property === Symbol.for('cordis.original')) return target
      return Reflect.get(target, property, target)
    },
  })
  return (...args) => {
    const method = Reflect.get(receiver, 'catalog')
    return Reflect.apply(method, receiver, args)
  }
}

async function createHost({ dir, providers = providerFixtures(), raw, noController = false, connection, bindHost = '127.0.0.1' } = {}) {
  process.env.DSH_HOME = dir
  const list = providers
  const llm = {
    listProviders: async () => list.slice(),
    listModels: async id => (list.find(provider => provider.id === id)?.models ?? []).slice(),
  }
  let modelController = raw
  if (modelController === undefined && !noController) {
    modelController = new (class RawModelController {
      constructor() { this.ctx = { label: 'raw-model-controller' }; this.llm = llm }
      async catalog() { return await buildCatalog(this.llm) }
    })()
  }
  const routes = new Map()
  const effects = []
  const emitted = []
  const logs = { warn: [], info: [] }
  const ctx = {
    logger: {
      warn: (...args) => logs.warn.push(args.join(' ')),
      info: (...args) => logs.info.push(args.join(' ')),
    },
    get(name) {
      if (name === 'llm') return llm
      if (name === 'connection') return connection
      return undefined
    },
    inject(deps, callback) {
      if (deps.includes('modelController') && modelController) {
        const view = new Proxy(modelController, {
          get(target, property) {
            if (property === Symbol.for('cordis.original')) return target
            return Reflect.get(target, property, target)
          },
        })
        callback({
          modelController: view,
          effect(fn) { const dispose = fn(); effects.push(dispose); return dispose },
        })
      } else if (deps.includes('webServer')) {
        callback({
          webServer: {
            host: bindHost,
            register(route) {
              routes.set(route.path, route)
              return () => { if (routes.get(route.path) === route) routes.delete(route.path) }
            },
          },
          effect(fn) { const dispose = fn(); effects.push(dispose); return dispose },
        })
      }
    },
    emit(event, arg) { emitted.push([event, arg]) },
  }
  apply(ctx)
  // Store loading is asynchronous (one file read); allow it to settle.
  await new Promise(resolve => setTimeout(resolve, 15))
  const routesBefore = new Map(routes)
  return {
    dir, llm, list, raw: modelController, routes, effects, emitted, logs,
    catalog: modelController ? gateway(modelController) : null,
    dispose() {
      for (let i = effects.length - 1; i >= 0; i -= 1) {
        try { effects[i]?.() } catch (error) { logs.warn.push(`dispose failed: ${error.message}`) }
      }
    },
    routesBefore,
  }
}

function call(route, { method = 'GET', headers = {}, body, remoteAddress = '127.0.0.1', host = '127.0.0.1:57593', url } = {}) {
  if (!route || typeof route.handler !== 'function') return Promise.reject(new Error('route missing'))
  const chunks = []
  if (body !== undefined) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8'))
  const req = Readable.from(chunks)
  req.method = method
  req.url = url ?? route.path
  req.headers = { host, ...headers }
  req.socket = { remoteAddress }
  let resolveDone
  let rejectDone
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject })
  const timer = setTimeout(() => rejectDone(new Error(`timeout waiting for ${method} ${route.path}`)), 3000)
  const res = {
    statusCode: 0, headers: {}, headersSent: false, writableEnded: false, chunks: [],
    writeHead(status, responseHeaders = {}) { this.statusCode = status; this.headers = { ...responseHeaders }; this.headersSent = true; return this },
    setHeader(key, value) { this.headers[String(key).toLowerCase()] = value },
    end(chunk) {
      if (chunk !== undefined) this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      this.writableEnded = true
      clearTimeout(timer)
      resolveDone()
      return this
    },
  }
  try { route.handler(req, res) } catch (error) { clearTimeout(timer); rejectDone(error) }
  return done.then(() => {
    const text = Buffer.concat(res.chunks).toString('utf8')
    let json = null
    try { json = text ? JSON.parse(text) : null } catch {}
    return { status: res.statusCode, headers: res.headers, text, json }
  })
}

async function freshDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-msf-'))
  t.after(async () => {
    if (ORIGINAL_ENV === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = ORIGINAL_ENV
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

const postToggle = (host, payload, extra = {}) => call(host.routes.get('/__dsh-model-source-filter/toggle'), {
  method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:57593' }, body: JSON.stringify(payload), ...extra,
})

test('default state: catalog is untouched and state lists every source enabled', async t => {
  const dir = await freshDir(t)
  const host = await createHost({ dir })
  try {
    const full = await host.catalog()
    assert.equal(full.groups.length, 3)
    assert.deepEqual(full.groups.map(group => group.id), ['deepseek-account', 'zai', 'openrouter'])
    assert.equal(full.failures.length, 1)
    const state = await call(host.routes.get('/__dsh-model-source-filter/state'))
    assert.equal(state.status, 200)
    assert.deepEqual(state.json, {
      ok: true,
      version: 1,
      providers: [
        { id: 'deepseek-account', name: 'DeepSeek Account', enabled: true },
        { id: 'zai', name: 'Z.AI', enabled: true },
        { id: 'openrouter', name: 'OpenRouter', enabled: true },
        { id: 'broken', name: 'Broken Source', enabled: true },
      ],
      hiddenCount: 0, filtering: true, available: true,
    })
    assert.match(state.headers['content-type'], /application\/json/)
    assert.equal(state.headers['cache-control'], 'no-store')
    assert.equal(state.headers['x-content-type-options'], 'nosniff')
    assert.equal(await readFile(path.join(dir, 'model-source-filter', 'state.json'), 'utf8').catch(() => null), null, 'GET must not create the file')
  } finally { host.dispose() }
})

test('toggling off hides the provider everywhere in the filtered catalog; on restores it', async t => {
  const dir = await freshDir(t)
  const host = await createHost({ dir })
  try {
    const before = await host.catalog()
    const off = await postToggle(host, { id: 'zai', enabled: false })
    assert.equal(off.status, 200)
    assert.equal(off.json.ok, true)
    assert.equal(off.json.filtering, true)
    assert.equal(off.json.hiddenCount, 1)
    assert.deepEqual(off.json.providers.filter(provider => !provider.enabled).map(provider => provider.id), ['zai'])

    const after = await host.catalog()
    assert.deepEqual(after.groups.map(group => group.id), ['deepseek-account', 'openrouter'])
    assert.deepEqual(after.routableProviders, ['deepseek-account', 'openrouter'])
    assert.deepEqual(after.failures.map(failure => failure.id), ['broken'])
    assert.deepEqual(after.default, before.default, 'default model selection is never changed')
    assert.deepEqual(after.groups[0], before.groups[0])
    assert.deepEqual(after.groups[1], before.groups[2])
    // The real provider registry is untouched.
    assert.equal((await host.llm.listProviders()).length, 4)
    assert.deepEqual((await host.llm.listProviders()).map(provider => provider.id), ['deepseek-account', 'zai', 'openrouter', 'broken'])
    assert.equal(host.emitted.filter(([event, id]) => event === 'llm/models-updated' && id === 'zai').length, 1)

    const state = await call(host.routes.get('/__dsh-model-source-filter/state'))
    assert.equal(state.json.providers.find(provider => provider.id === 'zai').enabled, false)
    assert.equal(state.json.hiddenCount, 1)
    assert.ok(state.json.providers.some(provider => provider.id === 'zai'), 'hidden provider stays listed for re-enabling')
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'model-source-filter', 'state.json'), 'utf8')), { version: 1, disabled: ['zai'] })
    const leftovers = (await readdir(path.join(dir, 'model-source-filter'))).filter(name => name !== 'state.json')
    assert.deepEqual(leftovers, [], 'atomic write leaves no temporary files')

    const on = await postToggle(host, { id: 'zai', enabled: true })
    assert.equal(on.status, 200)
    assert.equal(on.json.hiddenCount, 0)
    assert.deepEqual((await host.catalog()), before)
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'model-source-filter', 'state.json'), 'utf8')), { version: 1, disabled: [] })
    assert.equal(host.emitted.filter(([event, id]) => event === 'llm/models-updated' && id === 'zai').length, 2)
  } finally { host.dispose() }
})

test('idempotent toggle does not rewrite or announce a change', async t => {
  const dir = await freshDir(t)
  const host = await createHost({ dir })
  try {
    const first = await postToggle(host, { id: 'zai', enabled: true })
    assert.equal(first.status, 200)
    assert.equal(first.json.hiddenCount, 0)
    assert.equal(host.emitted.filter(([event]) => event === 'llm/models-updated').length, 1, 'only the initial announcement')
    await postToggle(host, { id: 'zai', enabled: false })
    const count = host.emitted.length
    const second = await postToggle(host, { id: 'zai', enabled: false })
    assert.equal(second.status, 200)
    assert.equal(second.json.hiddenCount, 1)
    assert.equal(host.emitted.length, count)
  } finally { host.dispose() }
})

test('state survives a restart and the new process filters immediately without a refresh', async t => {
  const dir = await freshDir(t)
  const first = await createHost({ dir })
  let rawAfterDispose
  try {
    assert.equal((await postToggle(first, { id: 'deepseek-account', enabled: false })).status, 200)
    assert.equal((await postToggle(first, { id: 'zai', enabled: false })).status, 200)
    rawAfterDispose = first.raw
  } finally { first.dispose() }
  // Disposal restores the method on the raw instance.
  assert.equal(Object.prototype.hasOwnProperty.call(rawAfterDispose, 'catalog'), false)
  assert.deepEqual((await gateway(rawAfterDispose)()).groups.map(group => group.id), ['deepseek-account', 'zai', 'openrouter'])
  assert.equal(first.routes.size, 0, 'routes are unregistered on dispose')

  const second = await createHost({ dir })
  try {
    const catalog = await second.catalog()
    assert.deepEqual(catalog.groups.map(group => group.id), ['openrouter'])
    assert.deepEqual(catalog.routableProviders, ['openrouter'])
    assert.deepEqual(catalog.failures.map(failure => failure.id), ['broken'])
    assert.deepEqual(catalog.default, { provider: 'zai', model: 'glm-5' })
    const state = await call(second.routes.get('/__dsh-model-source-filter/state'))
    assert.equal(state.json.hiddenCount, 2)
    assert.deepEqual(state.json.providers.map(provider => [provider.id, provider.enabled]), [
      ['deepseek-account', false], ['zai', false], ['openrouter', true], ['broken', true],
    ])
    const restored = await postToggle(second, { id: 'zai', enabled: true })
    assert.equal(restored.status, 200)
    assert.deepEqual((await second.catalog()).groups.map(group => group.id), ['zai', 'openrouter'])
  } finally { second.dispose() }
})

test('saved ids of absent providers are harmless and hide the provider if it reappears', async t => {
  const dir = await freshDir(t)
  await mkdir(path.join(dir, 'model-source-filter'), { recursive: true })
  await writeFile(path.join(dir, 'model-source-filter', 'state.json'), JSON.stringify({ version: 1, disabled: ['ghost', 'zai'] }))
  const providers = providerFixtures().filter(provider => provider.id !== 'zai')
  const host = await createHost({ dir, providers })
  try {
    const before = await host.catalog()
    assert.deepEqual(before.groups.map(group => group.id), ['deepseek-account', 'openrouter'])
    const state = await call(host.routes.get('/__dsh-model-source-filter/state'))
    assert.equal(state.status, 200)
    assert.equal(state.json.hiddenCount, 0, 'only providers present in the catalog count as hidden')
    assert.equal(state.json.providers.some(provider => provider.id === 'ghost'), false)
    // Re-enable the known provider while ghost remains stored untouched.
    assert.equal((await postToggle(host, { id: 'zai', enabled: true })).status, 404, 'provider absent from the catalog is not toggleable')
    assert.equal((await postToggle(host, { id: 'ghost', enabled: true })).status, 404)
    // The provider comes back in the same live registry: saved off-state hides it again.
    providers.push({ id: 'zai', name: 'Z.AI', models: [{ id: 'glm-5', name: 'GLM-5' }] })
    const reappeared = await host.catalog()
    assert.deepEqual(reappeared.groups.map(group => group.id), ['deepseek-account', 'openrouter'], 'reappeared provider stays hidden')
    const state2 = await call(host.routes.get('/__dsh-model-source-filter/state'))
    const zai = state2.json.providers.find(provider => provider.id === 'zai')
    assert.deepEqual(zai, { id: 'zai', name: 'Z.AI', enabled: false })
    assert.equal((await postToggle(host, { id: 'zai', enabled: true })).status, 200)
    assert.deepEqual((await host.catalog()).groups.map(group => group.id), ['deepseek-account', 'openrouter', 'zai'])
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'model-source-filter', 'state.json'), 'utf8')).disabled, ['ghost'])
  } finally { host.dispose() }
})

function visionFixtures() {
  return [
    { id: 'zai', name: 'Z.AI', models: [{ id: 'glm-5', name: 'GLM-5' }] },
    { id: 'modlens-zai', name: 'zai (modlens vision)', models: [{ id: 'glm-5', name: 'GLM-5' }] },
    { id: 'dsh-opencode-go', name: 'DSH OpenCode Go', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] },
    { id: 'modlens-dsh-opencode-go', name: 'DSH OpenCode Go (modlens vision)', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] },
  ]
}

test('legacy independently-switched ModLens routes migrate atomically on first read', async t => {
  const dir = await freshDir(t)
  const statePath = path.join(dir, 'model-source-filter', 'state.json')
  await mkdir(path.dirname(statePath), { recursive: true })
  // Old mixed state: zai off without its wrapper, OpenCode Go on with its wrapper off.
  await writeFile(statePath, JSON.stringify({ version: 1, disabled: ['zai', 'modlens-dsh-opencode-go', 'ghost'] }))
  const host = await createHost({ dir, providers: visionFixtures() })
  try {
    const state = await call(host.routes.get('/__dsh-model-source-filter/state'))
    assert.equal(state.status, 200)
    assert.deepEqual(state.json.providers.map(provider => [provider.id, provider.enabled]), [
      ['zai', false], ['modlens-zai', false], ['dsh-opencode-go', true], ['modlens-dsh-opencode-go', true],
    ])
    assert.equal(state.json.hiddenCount, 2)
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { version: 1, disabled: ['ghost', 'modlens-zai', 'zai'] })
    const catalog = await host.catalog()
    assert.deepEqual(catalog.groups.map(group => group.id), ['dsh-opencode-go', 'modlens-dsh-opencode-go'])
    assert.deepEqual(catalog.routableProviders, ['dsh-opencode-go', 'modlens-dsh-opencode-go'])
    assert.deepEqual(catalog.failures, [])
    const rewritten = await readFile(statePath, 'utf8')
    assert.equal((await call(host.routes.get('/__dsh-model-source-filter/state'))).status, 200)
    assert.equal(await readFile(statePath, 'utf8'), rewritten, 'already-canonical state is left untouched')
  } finally { host.dispose() }
})

test('one POST toggles a base provider and its ModLens wrapper atomically', async t => {
  const dir = await freshDir(t)
  const host = await createHost({ dir, providers: visionFixtures() })
  const statePath = path.join(dir, 'model-source-filter', 'state.json')
  try {
    const ids = ['dsh-opencode-go', 'modlens-dsh-opencode-go']
    const before = host.emitted.length
    const off = await postToggle(host, { ids, enabled: false })
    assert.equal(off.status, 200)
    assert.equal(off.json.hiddenCount, 2)
    assert.deepEqual(off.json.providers.map(provider => [provider.id, provider.enabled]), [
      ['zai', true], ['modlens-zai', true], ['dsh-opencode-go', false], ['modlens-dsh-opencode-go', false],
    ])
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { version: 1, disabled: ['dsh-opencode-go', 'modlens-dsh-opencode-go'] })
    assert.deepEqual((await host.catalog()).groups.map(group => group.id), ['zai', 'modlens-zai'])
    assert.equal(host.emitted.length, before + 1, 'one catalog change event for the whole group')

    const on = await postToggle(host, { ids: ids.slice().reverse(), enabled: true })
    assert.equal(on.status, 200)
    assert.equal(on.json.hiddenCount, 0)
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { version: 1, disabled: [] })
    assert.deepEqual((await host.catalog()).groups.map(group => group.id), ['zai', 'modlens-zai', 'dsh-opencode-go', 'modlens-dsh-opencode-go'])
    assert.equal(host.emitted.length, before + 2)

    for (const [payload, status, error] of [
      [{ ids: [], enabled: false }, 400, 'invalid-ids'],
      [{ ids: [ids[0], ids[0]], enabled: false }, 400, 'duplicate-id'],
      [{ ids: [ids[0], 'ghost'], enabled: false }, 404, 'unknown-provider'],
    ]) {
      const refused = await postToggle(host, payload)
      assert.equal(refused.status, status)
      assert.deepEqual(refused.json, { ok: false, error })
    }
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')), { version: 1, disabled: [] }, 'refused groups leave state untouched')
  } finally { host.dispose() }
})

test('a corrupt or wrongly shaped state file falls back to all enabled and can be repaired by a toggle', async t => {
  for (const content of ['{not json', '{"disabled": "zai"}', 'null', '[]']) {
    const dir = await freshDir(t)
    await mkdir(path.join(dir, 'model-source-filter'), { recursive: true })
    await writeFile(path.join(dir, 'model-source-filter', 'state.json'), content)
    const host = await createHost({ dir })
    try {
      assert.equal((await host.catalog()).groups.length, 3, `catalog intact for ${content}`)
      const state = await call(host.routes.get('/__dsh-model-source-filter/state'))
      assert.equal(state.status, 200)
      assert.equal(state.json.hiddenCount, 0)
      if (content !== '[]') assert.ok(host.logs.warn.some(line => line.includes('damaged') || line.includes('unsupported shape')), content)
      assert.equal((await postToggle(host, { id: 'zai', enabled: false })).status, 200)
      assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'model-source-filter', 'state.json'), 'utf8')), { version: 1, disabled: ['zai'] })
    } finally { host.dispose() }
  }
})

test('an unwritable state location never breaks the catalog or the DSH process', async t => {
  const dir = await freshDir(t)
  // Make the state path a directory: reading fails with EISDIR and rename over it fails.
  await mkdir(path.join(dir, 'model-source-filter', 'state.json'), { recursive: true })
  const host = await createHost({ dir })
  try {
    assert.equal((await host.catalog()).groups.length, 3)
    const state = await call(host.routes.get('/__dsh-model-source-filter/state'))
    assert.equal(state.status, 200)
    assert.equal(state.json.hiddenCount, 0)
    assert.ok(host.logs.warn.some(line => line.includes('state file is unreadable')))
    const failed = await postToggle(host, { id: 'zai', enabled: false })
    assert.equal(failed.status, 500)
    assert.deepEqual(failed.json, { ok: false, error: 'persist-failed' })
    assert.equal((await host.catalog()).groups.length, 3, 'failed write leaves memory state unchanged')
    assert.equal(host.emitted.filter(([event]) => event === 'llm/models-updated').length, 1, 'no change announcement on failure')
    assert.equal(JSON.stringify(failed).includes(dir), false, 'response does not leak the state path')
    assert.equal(JSON.stringify(host.logs).includes(dir), false, 'logs do not leak the state path')
  } finally { host.dispose() }
})

test('without ModelController the routes stay usable through llm.listProviders', async t => {
  const dir = await freshDir(t)
  const host = await createHost({ dir, noController: true })
  try {
    const state = await call(host.routes.get('/__dsh-model-source-filter/state'))
    assert.equal(state.status, 200)
    assert.equal(state.json.filtering, false)
    assert.equal(state.json.available, true)
    assert.deepEqual(state.json.providers.map(provider => provider.id), ['deepseek-account', 'zai', 'openrouter', 'broken'])
    const toggled = await postToggle(host, { id: 'zai', enabled: false })
    assert.equal(toggled.status, 200)
    assert.equal(toggled.json.hiddenCount, 1)
    assert.equal(JSON.parse(await readFile(path.join(dir, 'model-source-filter', 'state.json'), 'utf8')).disabled[0], 'zai')
  } finally { host.dispose() }
})

test('an incompatible ModelController shape disables only filtering, with a warning', async t => {
  const dir = await freshDir(t)
  const raw = { ctx: {}, catalog: 42 }
  const host = await createHost({ dir, raw })
  try {
    assert.equal(raw.catalog, 42)
    assert.ok(host.logs.warn.some(line => line.includes('not an overridable method')))
    const state = await call(host.routes.get('/__dsh-model-source-filter/state'))
    assert.equal(state.status, 200)
    assert.equal(state.json.filtering, false)
    assert.equal(state.json.available, true)
  } finally { host.dispose() }
})

test('a rejecting catalog fails open to the provider list and still allows toggling', async t => {
  const dir = await freshDir(t)
  const raw = {
    ctx: {},
    async catalog() { throw new Error('catalog exploded') },
  }
  const host = await createHost({ dir, raw })
  try {
    await assert.rejects(host.catalog(), /catalog exploded/)
    const state = await call(host.routes.get('/__dsh-model-source-filter/state'))
    assert.equal(state.status, 200)
    assert.equal(state.json.filtering, true)
    assert.equal(state.json.available, true)
    assert.deepEqual(state.json.providers.map(provider => provider.id), ['deepseek-account', 'zai', 'openrouter', 'broken'])
    const toggled = await postToggle(host, { id: 'zai', enabled: false })
    assert.equal(toggled.status, 200)
    assert.equal(toggled.json.hiddenCount, 1)
  } finally { host.dispose() }
})

test('dispose restores a pre-existing own catalog override exactly', async t => {
  const dir = await freshDir(t)
  const originalOwn = async function customCatalog() { return { groups: [{ id: 'custom', name: 'Custom', models: [] }], failures: [], default: {}, routableProviders: ['custom'] } }
  const raw = { ctx: {}, catalog: originalOwn }
  const host = await createHost({ dir, raw })
  try {
    assert.notEqual(raw.catalog, originalOwn)
    const filtered = await host.catalog()
    assert.deepEqual(filtered.groups.map(group => group.id), ['custom'])
    // Off-state for an unrelated saved id is persisted, then dispose restores the previous own method.
    await postToggle(host, { id: 'deepseek-account', enabled: false })
    host.dispose()
    assert.equal(raw.catalog, originalOwn)
  } finally { host.dispose() }
})

test('HTTP fence and strict validation on both routes', async t => {
  const dir = await freshDir(t)
  const host = await createHost({ dir })
  const stateRoute = host.routes.get('/__dsh-model-source-filter/state')
  const toggleRoute = host.routes.get('/__dsh-model-source-filter/toggle')
  const state = () => call(stateRoute)
  try {
    // Methods.
    assert.equal((await call(stateRoute, { method: 'POST' })).status, 405)
    assert.equal((await call(toggleRoute)).status, 405)
    const head = await call(stateRoute, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.text, '')
    assert.ok(Number(head.headers['content-length']) > 0)

    // Self-addressed fence: wrong peer, wrong Host, cross-site and foreign Origins are refused before parsing.
    for (const opts of [
      { remoteAddress: '192.168.1.50' },
      { host: 'evil.example:57593' },
      { host: '127.0.0.1:57593', headers: { origin: 'http://evil.example' } },
      { host: '127.0.0.1:57593', headers: { origin: 'http://127.0.0.1:59999' } },
      { host: '127.0.0.1:57593', headers: { origin: 'null' } },
      { host: '127.0.0.1:57593', headers: { 'sec-fetch-site': 'cross-site' } },
    ]) {
      const denied = await call(toggleRoute, { method: 'POST', headers: { 'content-type': 'application/json', ...(opts.headers ?? {}) }, body: '{"id":"zai","enabled":false}', ...opts })
      assert.equal(denied.status, 403, JSON.stringify(opts))
      assert.deepEqual(denied.json, { ok: false, error: 'forbidden' })
      assert.equal((await call(stateRoute, opts)).status, 403, JSON.stringify(opts))
    }
    assert.equal((await host.catalog()).groups.length, 3, 'refused requests never changed state')

    // Valid same-origin forms, including the desktop shell and no Origin.
    for (const origin of [undefined, 'http://127.0.0.1:57593', 'dsh-app://app']) {
      const headers = { 'content-type': 'application/json; charset=utf-8' }
      if (origin !== undefined) headers.origin = origin
      assert.equal((await call(toggleRoute, { method: 'POST', headers, body: '{"id":"zai","enabled":true}' })).status, 200, String(origin))
      assert.equal((await call(stateRoute, { headers: origin === undefined ? {} : { origin } })).status, 200, String(origin))
    }
    assert.equal((await call(stateRoute, { headers: { origin: 'dsh-app://app' }, remoteAddress: '10.1.2.3' })).status, 403)

    // Malformed bodies and media types.
    const post = (body, headers = {}) => call(toggleRoute, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })
    assert.equal((await post('{"id":"zai","enabled":false}', { 'content-type': 'text/plain' })).status, 415)
    assert.equal((await post('{"id":"zai","enabled":false}', { 'content-type': 'application/x-www-form-urlencoded' })).status, 415)
    for (const body of ['', '{', 'null', '[]', '"zai"', '{"id":"zai"}', '{"id":"zai","enabled":"false"}', '{"id":"zai","enabled":false,"extra":1}', '{"id":"","enabled":false}', '{"id":7,"enabled":false}', 'garbage']) {
      const bad = await post(body)
      assert.equal(bad.status, 400, body)
      assert.equal(bad.json.ok, false)
      assert.equal(JSON.stringify(bad.json).includes(dir), false)
    }
    assert.equal((await post('{"id":"__proto__","enabled":false}')).status, 404)
    assert.equal((await post('{"id":"constructor","enabled":false}')).status, 404)
    assert.equal((await post('{"id":"unknown-source","enabled":false}')).status, 404)
    assert.deepEqual((await post('{"id":"unknown-source","enabled":false}')).json, { ok: false, error: 'unknown-provider' })
    assert.equal((await host.catalog()).groups.length, 3)

    // Body limits: declared and streamed.
    const declared = await post(JSON.stringify({ id: 'zai', enabled: false, pad: 'x'.repeat(5000) }))
    assert.equal(declared.status, 413)
    assert.deepEqual(declared.json, { ok: false, error: 'payload-too-large' })
    assert.equal((await host.catalog()).groups.length, 3)
    const undeclared = await post(Buffer.from(JSON.stringify({ id: 'zai', enabled: false, pad: 'x'.repeat(4090) })))
    assert.equal(undeclared.status, 413)
    // Exactly at the limit is accepted by the body reader (then rejected as invalid payload).
    const prefix = '{"id":"zai","enabled":false,"pad":"'
    const suffix = '"}'
    const exact = prefix + 'x'.repeat(4096 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix)) + suffix
    assert.equal(Buffer.byteLength(exact), 4096)
    assert.equal((await post(exact)).status, 400)
    const sameLengthOtherKey = '{"id":"zai","enabled":false,"pdx":"' + 'x'.repeat(4096 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix)) + suffix
    assert.equal(Buffer.byteLength(sameLengthOtherKey), 4096)
    assert.equal((await post(sameLengthOtherKey)).status, 400)
    // Every accepted toggle above was idempotent ("enabled: true" while already enabled),
    // so no write was needed and the original catalog remains complete.
    assert.deepEqual((await host.catalog()).groups.map(group => group.id), ['deepseek-account', 'zai', 'openrouter'])
  } finally { host.dispose() }
})

test('optional connection.requestRejection is honoured fail-closed', async t => {
  for (const [connection, expected] of [[{ requestRejection: () => 401 }, 401], [{ requestRejection: () => 403 }, 403], [{ requestRejection: () => { throw new Error('boom') } }, 403]]) {
    const dir = await freshDir(t)
    const host = await createHost({ dir, connection })
    try {
      const denied = await call(host.routes.get('/__dsh-model-source-filter/state'))
      assert.equal(denied.status, expected)
      assert.equal(denied.json.ok, false)
      const allowedHost = await createHost({ dir, connection: { requestRejection: () => undefined } })
      try { assert.equal((await call(allowedHost.routes.get('/__dsh-model-source-filter/state'))).status, 200) } finally { allowedHost.dispose() }
    } finally { host.dispose() }
  }
})

test('concurrent toggles are serialized without losing updates', async t => {
  const dir = await freshDir(t)
  const host = await createHost({ dir })
  try {
    const results = await Promise.all([
      postToggle(host, { id: 'deepseek-account', enabled: false }),
      postToggle(host, { id: 'zai', enabled: false }),
      postToggle(host, { id: 'openrouter', enabled: false }),
    ])
    assert.deepEqual(results.map(result => result.status), [200, 200, 200])
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'model-source-filter', 'state.json'), 'utf8')).disabled, ['deepseek-account', 'openrouter', 'zai'])
    assert.deepEqual((await host.catalog()).groups, [])
    assert.deepEqual((await call(host.routes.get('/__dsh-model-source-filter/state'))).json.providers.map(provider => provider.enabled), [false, false, false, true])
    // Enabling all back concurrently restores the original order.
    await Promise.all(['zai', 'deepseek-account', 'openrouter'].map(id => postToggle(host, { id, enabled: true })))
    assert.deepEqual((await host.catalog()).groups.map(group => group.id), ['deepseek-account', 'zai', 'openrouter'])
  } finally { host.dispose() }
})
