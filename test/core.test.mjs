import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_PROVIDER_ID_LENGTH,
  MAX_TOGGLE_IDS,
  buildStateView,
  filterCatalog,
  gateRequest,
  normalizeDisabled,
  parseStateText,
  reconcileDisabled,
  resolveStatePath,
  serializeState,
  validateToggleIdsPayload,
  validateToggleJson,
  validateTogglePayload,
  validateToggleRequestJson,
  validateToggleRequestPayload,
  visionBaseId,
} from '../lib/core.js'

const catalog = () => ({
  default: { provider: 'zai', model: 'glm-5' },
  routableProviders: ['deepseek', 'zai', 'broken', 'openrouter'],
  groups: [
    { id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }, { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', reasoning: { efforts: [{ id: 'high', name: 'High' }] } }] },
    { id: 'zai', name: 'Z.AI', models: [{ id: 'glm-5', name: 'GLM-5' }] },
    { id: 'openrouter', name: 'OpenRouter', models: [{ id: 'x', name: 'X', badge: 'new' }] },
  ],
  failures: [
    { id: 'zai', name: 'Z.AI', message: 'temporary failure' },
    { id: 'broken', name: 'Broken Source', message: 'no credentials' },
  ],
})

test('normalizeDisabled accepts only the documented shape and sanitizes entries', () => {
  assert.deepEqual(normalizeDisabled({ version: 1, disabled: ['zai', 'deepseek', 'zai'] }), { disabled: ['deepseek', 'zai'], valid: true })
  assert.deepEqual(normalizeDisabled(['b', 'a']), { disabled: ['a', 'b'], valid: true })
  assert.deepEqual(normalizeDisabled([]), { disabled: [], valid: true })
  assert.deepEqual(normalizeDisabled({ disabled: [] }), { disabled: [], valid: true })
  for (const bad of [null, undefined, 0, 'zai', true, {}, { disabled: 'zai' }, { disabled: { zai: true } }]) {
    assert.deepEqual(normalizeDisabled(bad), { disabled: [], valid: false })
  }
})

test('normalizeDisabled drops malformed ids but keeps valid persisted entries', () => {
  const result = normalizeDisabled({ disabled: ['zai', 42, null, '', '   ', 'a\u0000b', 'x'.repeat(MAX_PROVIDER_ID_LENGTH + 1), ' deepseek ', 'openai'] })
  assert.deepEqual(result, { disabled: ['deepseek', 'openai', 'zai'], valid: false })
})

test('parseStateText never throws on missing, corrupt or truncated content', () => {
  for (const bad of ['', '   ', '{', '{"disabled":', 'not json', 'null', 'true', '42', '"zai"', '{"version":1}', '{"disabled":null}']) {
    assert.deepEqual(parseStateText(bad), { disabled: [], valid: false })
  }
  assert.deepEqual(parseStateText(undefined), { disabled: [], valid: false })
  assert.deepEqual(parseStateText('{"version":1,"disabled":["zai"]}'), { disabled: ['zai'], valid: true })
  assert.deepEqual(parseStateText('{"version":999,"disabled":["zai"],"extra":true}'), { disabled: ['zai'], valid: true })
})

test('serializeState round-trips, is deterministic and is valid JSON', () => {
  const text = serializeState(new Set(['zai', 'deepseek', 'zai']))
  assert.equal(text, '{\n  "version": 1,\n  "disabled": [\n    "deepseek",\n    "zai"\n  ]\n}\n')
  assert.deepEqual(JSON.parse(text), { version: 1, disabled: ['deepseek', 'zai'] })
  assert.deepEqual(parseStateText(text), { disabled: ['deepseek', 'zai'], valid: true })
})

test('resolveStatePath honours DSH_HOME and otherwise falls back to <home>/.dsh', () => {
  assert.equal(resolveStatePath({}, 'C:\\Users\\Example'), 'C:\\Users\\Example/.dsh/model-source-filter/state.json')
  assert.equal(resolveStatePath({ DSH_HOME: '   ' }, '/home/example'), '/home/example/.dsh/model-source-filter/state.json')
  assert.equal(resolveStatePath({ DSH_HOME: ' D:\\custom\\dsh-home\\ ' }, '/home/example'), 'D:\\custom\\dsh-home/model-source-filter/state.json')
  assert.equal(resolveStatePath({ DSH_HOME: '/tmp/dsh-test/' }, '/ignored'), '/tmp/dsh-test/model-source-filter/state.json')
})

test('filterCatalog hides disabled providers consistently without touching anything else', () => {
  const input = catalog()
  const snapshot = structuredClone(input)
  const output = filterCatalog(input, new Set(['zai', 'never-existed']))
  assert.deepEqual(output.groups.map(group => group.id), ['deepseek', 'openrouter'])
  assert.deepEqual(output.routableProviders, ['deepseek', 'broken', 'openrouter'])
  assert.deepEqual(output.failures.map(failure => failure.id), ['broken'])
  assert.deepEqual(output.default, input.default)
  // Enabled providers keep their order and exact model data.
  assert.deepEqual(output.groups[0], input.groups[0])
  assert.deepEqual(output.groups[1], input.groups[2])
  // Pure: input was not mutated.
  assert.deepEqual(input, snapshot)
})

test('filterCatalog tolerates unknown ids, empty sets and absent optional arrays', () => {
  const input = catalog()
  assert.deepEqual(filterCatalog(input, new Set()), input)
  assert.notEqual(filterCatalog(input, new Set()), input)
  const minimal = { groups: [{ id: 'a', name: 'A', models: [] }, { id: 'b', name: 'B', models: [] }] }
  const out = filterCatalog(minimal, ['a'])
  assert.deepEqual(out, { groups: [{ id: 'b', name: 'B', models: [] }] })
  const malformed = { groups: 'nope' }
  assert.equal(filterCatalog(malformed, ['a']), malformed)
  for (const bad of [null, undefined, 'x', 42, []]) assert.equal(filterCatalog(bad, ['a']), bad)
})

test('buildStateView lists every unfiltered provider, including hidden and failed ones', () => {
  const view = buildStateView(catalog(), new Set(['zai', 'ghost']), { filtering: true })
  assert.deepEqual(view, {
    version: 1,
    providers: [
      { id: 'deepseek', name: 'DeepSeek', enabled: true },
      { id: 'zai', name: 'Z.AI', enabled: false },
      { id: 'openrouter', name: 'OpenRouter', enabled: true },
      { id: 'broken', name: 'Broken Source', enabled: true },
    ],
    hiddenCount: 1,
    filtering: true,
    available: true,
  })
  // A provider that exists only in failures is still listed and toggleable.
  const failureOnly = buildStateView({ groups: [], failures: [{ id: 'lonely', name: '', message: 'down' }] }, [])
  assert.deepEqual(failureOnly.providers, [{ id: 'lonely', name: 'lonely', enabled: true }])
  assert.equal(failureOnly.hiddenCount, 0)
})

test('buildStateView stays usable when the catalog is unavailable', () => {
  assert.deepEqual(buildStateView(null, ['zai']), { version: 1, providers: [], hiddenCount: 0, filtering: false, available: false })
  assert.equal(buildStateView({ groups: [] }, [], { available: true }).available, true)
})

test('validateTogglePayload accepts exactly {id:string, enabled:boolean}', () => {
  const allowed = new Set(['zai', 'deepseek'])
  assert.deepEqual(validateTogglePayload({ id: 'zai', enabled: false }, allowed), { ok: true, value: { id: 'zai', enabled: false } })
  assert.deepEqual(validateTogglePayload({ enabled: true, id: 'deepseek' }, allowed), { ok: true, value: { id: 'deepseek', enabled: true } })
  assert.deepEqual(validateTogglePayload({ id: 'missing', enabled: false }, allowed), { ok: false, status: 404, error: 'unknown-provider' })
  assert.deepEqual(validateTogglePayload({ id: '__proto__', enabled: false }, allowed), { ok: false, status: 404, error: 'unknown-provider' })
})

test('validateTogglePayload rejects malformed payloads', () => {
  const allowed = new Set(['zai'])
  const invalid = [
    null, undefined, [], ['zai', false], 'zai', 1,
    {}, { id: 'zai' }, { enabled: false }, { id: 'zai', enabled: false, extra: 1 }, JSON.parse('{"id":"zai","enabled":false,"__proto__":{}}'),
    { id: '', enabled: false }, { id: ' zai', enabled: false }, { id: 'zai ', enabled: false }, { id: 'za\u0000i', enabled: false },
    { id: 'x'.repeat(MAX_PROVIDER_ID_LENGTH + 1), enabled: false }, { id: 7, enabled: false }, { id: 'zai', enabled: 'false' }, { id: 'zai', enabled: 0 }, { id: 'zai', enabled: null },
  ]
  for (const payload of invalid) {
    const result = validateTogglePayload(payload, allowed)
    assert.equal(result.ok, false, JSON.stringify(payload))
    assert.equal(result.status, 400)
    assert.match(result.error, /^invalid-/)
  }
})

test('validateToggleJson rejects non-JSON and bad encodings', () => {
  const allowed = ['zai']
  assert.deepEqual(validateToggleJson('{"id":"zai","enabled":true}', allowed), { ok: true, value: { id: 'zai', enabled: true } })
  for (const text of ['', '{', 'undefined', '{"id":"zai","enabled":false} trailing', '{"id":"zai","enabled":false}{}', '\ufeff{"id":"zai","enabled":false}']) {
    assert.equal(validateToggleJson(text, allowed).ok, false, JSON.stringify(text))
  }
})

test('visionBaseId maps ModLens wrappers to their base routes', () => {
  assert.equal(visionBaseId('deepseek-modlens'), 'deepseek-official')
  assert.equal(visionBaseId('modlens-zai'), 'zai')
  assert.equal(visionBaseId('modlens-dsh-opencode-go'), 'dsh-opencode-go')
  assert.equal(visionBaseId('zai'), null)
  assert.equal(visionBaseId('modlens-'), null)
  assert.equal(visionBaseId(''), null)
})

test('reconcileDisabled makes every present wrapper follow its base route', () => {
  const ids = ['zai', 'modlens-zai', 'dsh-opencode-go', 'modlens-dsh-opencode-go']
  // Legacy mixed state: zai off without its wrapper, OpenCode Go on with its wrapper off.
  assert.deepEqual(reconcileDisabled(['zai', 'modlens-dsh-opencode-go', 'ghost'], ids), {
    disabled: ['ghost', 'modlens-zai', 'zai'], changed: true,
  })
  // A hidden base pulls its wrapper into the hidden set even if the wrapper was on.
  assert.deepEqual(reconcileDisabled(['zai'], ids), {
    disabled: ['modlens-zai', 'zai'], changed: true,
  })
  // A visible base enables its wrapper even if the wrapper was previously off.
  assert.deepEqual(reconcileDisabled(['modlens-zai'], ids), {
    disabled: [], changed: true,
  })
  // Orphan wrappers and unknown ids outside the present pair are untouched.
  assert.deepEqual(reconcileDisabled(['ghost'], ['zai', 'modlens-zai']), {
    disabled: ['ghost'], changed: false,
  })
  assert.deepEqual(reconcileDisabled(['modlens-zai'], ['zai']), {
    disabled: ['modlens-zai'], changed: false,
  })
  // Already canonical state is a stable no-op.
  assert.deepEqual(reconcileDisabled(['modlens-zai', 'zai'], ids), {
    disabled: ['modlens-zai', 'zai'], changed: false,
  })
})

test('validateToggleIdsPayload accepts one atomic group and refuses malformed groups', () => {
  const allowed = new Set(['zai', 'modlens-zai', 'deepseek'])
  assert.deepEqual(validateToggleIdsPayload({ ids: ['zai', 'modlens-zai'], enabled: false }, allowed), {
    ok: true, value: { ids: ['zai', 'modlens-zai'], enabled: false },
  })
  assert.deepEqual(validateToggleIdsPayload({ enabled: true, ids: ['zai'] }, allowed), {
    ok: true, value: { ids: ['zai'], enabled: true },
  })
  const invalid = [
    null, undefined, [], ['zai'], 'zai', {},
    { ids: [], enabled: false },
    { ids: ['zai'], enabled: 'false' },
    { ids: 'zai', enabled: false },
    { ids: [7], enabled: false },
    { ids: ['zai', 'zai'], enabled: false },
    { ids: ['zai', ' zai'], enabled: false },
    { ids: ['zai\u0000'], enabled: false },
    { ids: Array.from({ length: MAX_TOGGLE_IDS + 1 }, (_, index) => `id-${index}`), enabled: false },
    { ids: ['zai'], enabled: false, extra: true },
    { ids: ['zai'], enabled: false, id: 'zai' },
  ]
  for (const payload of invalid) {
    const result = validateToggleIdsPayload(payload, allowed)
    assert.equal(result.ok, false, JSON.stringify(payload))
    assert.equal(result.status, 400, JSON.stringify(payload))
    assert.match(result.error, /^invalid-|^duplicate-id$/)
  }
  assert.deepEqual(validateToggleIdsPayload({ ids: ['zai', 'unknown'], enabled: false }, allowed), {
    ok: false, status: 404, error: 'unknown-provider',
  })
  assert.deepEqual(validateToggleIdsPayload({ ids: ['__proto__'], enabled: false }, allowed), {
    ok: false, status: 404, error: 'unknown-provider',
  })
})

test('request validator normalizes legacy single-id bodies and accepts ids arrays', () => {
  const allowed = ['zai', 'modlens-zai']
  assert.deepEqual(validateToggleRequestPayload({ id: 'zai', enabled: false }, allowed), {
    ok: true, value: { ids: ['zai'], enabled: false },
  })
  assert.deepEqual(validateToggleRequestJson('{"id":"zai","enabled":true}', allowed), {
    ok: true, value: { ids: ['zai'], enabled: true },
  })
  assert.deepEqual(validateToggleRequestJson('{"ids":["zai","modlens-zai"],"enabled":false}', allowed), {
    ok: true, value: { ids: ['zai', 'modlens-zai'], enabled: false },
  })
  assert.equal(validateToggleRequestJson('{"ids":', allowed).ok, false)
  assert.equal(validateToggleRequestPayload({ ids: [''], enabled: false }, allowed).ok, false)
})

function request(overrides = {}) {
  return {
    headers: { host: '127.0.0.1:57593', ...(overrides.headers ?? {}) },
    socket: { remoteAddress: '127.0.0.1', ...(overrides.socket ?? {}) },
    ...(overrides.other ?? {}),
  }
}

test('gateRequest admits same-origin loopback requests with or without Origin', () => {
  const bindHost = '127.0.0.1'
  assert.equal(gateRequest(request(), { bindHost }), null)
  assert.equal(gateRequest(request({ headers: { origin: 'http://127.0.0.1:57593', 'sec-fetch-site': 'same-origin' } }), { bindHost }), null)
  // A localhost page talking to a 127.0.0.1 listener is cross-origin and is refused.
  assert.deepEqual(gateRequest(request({ headers: { origin: 'http://localhost:57593' } }), { bindHost }), { status: 403 })
  assert.equal(gateRequest(request({ headers: { host: 'localhost:57593', origin: 'http://localhost:57593', 'sec-fetch-site': 'same-site' } }), { bindHost }), null)
  assert.equal(gateRequest(request({ headers: { host: '[::1]:57593', origin: 'http://[::1]:57593', 'sec-fetch-site': 'none' } }), { bindHost }), null)
  assert.equal(gateRequest(request({ socket: { remoteAddress: '::ffff:127.0.0.1' } }), { bindHost }), null)
  assert.equal(gateRequest(request({ socket: { remoteAddress: '::1' }, headers: { host: '[::1]:57593' } }), { bindHost }), null)
})

test('gateRequest admits the desktop shell origin', () => {
  assert.equal(gateRequest(request({ headers: { origin: 'dsh-app://app' } }), { bindHost: '127.0.0.1' }), null)
  assert.deepEqual(gateRequest(request({ headers: { origin: 'dsh-app://evil' } }), { bindHost: '127.0.0.1' }), { status: 403 })
})

test('gateRequest rejects non-loopback peers even with a loopback Host header', () => {
  for (const remoteAddress of ['192.168.1.5', '10.0.0.1', '::ffff:192.168.1.5', '2001:db8::1', '', undefined, null]) {
    const req = request()
    req.socket.remoteAddress = remoteAddress
    assert.deepEqual(gateRequest(req, { bindHost: '127.0.0.1' }), { status: 403 }, String(remoteAddress))
  }
  assert.deepEqual(gateRequest({ headers: { host: '127.0.0.1' } }, {}), { status: 403 })
})

test('gateRequest rejects rebinding-style Host headers and missing/malformed Host', () => {
  for (const host of ['evil.example:57593', '127.0.0.1.evil.example', 'localhost.evil.example', '192.168.1.10:57593', '', '127.0.0.1:57593@evil.example', '127.0.0.1, evil.example', undefined, ['127.0.0.1']]) {
    assert.deepEqual(gateRequest(request({ headers: { host } }), { bindHost: '127.0.0.1' }), { status: 403 }, JSON.stringify(host))
  }
})

test('gateRequest rejects cross-site and mismatched Origins', () => {
  const bindHost = '127.0.0.1'
  for (const origin of [
    'http://evil.example', 'http://127.0.0.1:57594', 'http://127.0.0.1', 'https://127.0.0.1:57593', 'http://localhost.evil.example:57593', 'HTTP://127.0.0.1:57593',
    'null', 'file://', 'ftp://127.0.0.1:57593', 'javascript:alert(1)', 'not a url', 'http://127.0.0.1:57593/extra',
  ]) {
    assert.deepEqual(gateRequest(request({ headers: { origin } }), { bindHost }), { status: 403 }, origin)
  }
  assert.deepEqual(gateRequest(request({ headers: { origin: 'http://127.0.0.1:57593', 'sec-fetch-site': 'cross-site' } }), { bindHost }), { status: 403 })
  assert.deepEqual(gateRequest(request({ headers: { 'sec-fetch-site': 'cross-site' } }), { bindHost }), { status: 403 })
})

test('gateRequest supports a non-loopback bind address without opening other hosts', () => {
  const bindHost = '192.168.50.10'
  assert.equal(gateRequest(request({ socket: { remoteAddress: '192.168.50.10' }, headers: { host: '192.168.50.10:57593', origin: 'http://192.168.50.10:57593' } }), { bindHost }), null)
  assert.deepEqual(gateRequest(request({ socket: { remoteAddress: '192.168.50.11' }, headers: { host: '192.168.50.10:57593' } }), { bindHost }), { status: 403 })
  assert.deepEqual(gateRequest(request({ socket: { remoteAddress: '192.168.50.10' }, headers: { host: '192.168.50.11:57593' } }), { bindHost }), { status: 403 })
  assert.deepEqual(gateRequest(request({ socket: { remoteAddress: '192.168.50.10' }, headers: { host: '192.168.50.10:57593', origin: 'http://192.168.50.11:57593' } }), { bindHost }), { status: 403 })
})
