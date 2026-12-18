/**
 * Pure, transport-free helpers for dsh-model-source-filter.
 *
 * Nothing in this file touches Cordis, the filesystem or the network: the host
 * entry (index.js) wires these functions to DSH, and the test suite exercises
 * them directly with `node --test`.
 */

export const STATE_VERSION = 1
export const STATE_ROUTE = '/__dsh-model-source-filter/state'
export const TOGGLE_ROUTE = '/__dsh-model-source-filter/toggle'
export const MAX_BODY_BYTES = 4096
export const MAX_PROVIDER_ID_LENGTH = 200
export const MAX_TOGGLE_IDS = 64

// ModLens registers vision wrappers as extra providers. A wrapper follows
// the visibility of its base provider; these ids are the same on host/client.
const VISION_BASE_ALIASES = { 'deepseek-modlens': 'deepseek-official' }

/** @param {string} id */
export function visionBaseId(id) {
  if (typeof id !== 'string' || id.length === 0) return null
  if (Object.prototype.hasOwnProperty.call(VISION_BASE_ALIASES, id)) return VISION_BASE_ALIASES[id]
  if (id.indexOf('modlens-') === 0 && id.length > 8) return id.slice(8)
  return null
}

/**
 * Migrate the old independently-switched state to combined groups. A base
 * provider decides the group; its present wrappers copy that state. Unknown
 * ids and wrappers whose base is absent stay untouched, so nothing is lost
 * while a provider is temporarily not in the catalog.
 *
 * @param {Iterable<string> | Set<string>} disabled
 * @param {Iterable<string>} providerIds ids currently present in the catalog
 * @returns {{ disabled: string[], changed: boolean }}
 */
export function reconcileDisabled(disabled, providerIds) {
  const hidden = new Set(normalizeDisabled([...disabled]).disabled)
  const present = new Set()
  for (const id of providerIds ?? []) if (typeof id === 'string' && id.length > 0) present.add(id)
  const next = new Set(hidden)
  for (const id of present) {
    const base = visionBaseId(id)
    if (!base || base === id || !present.has(base)) continue
    if (hidden.has(base)) next.add(id)
    else next.delete(id)
  }
  const nextList = [...next].sort()
  const before = [...hidden].sort()
  const changed = nextList.length !== before.length || nextList.some((id, index) => id !== before[index])
  return { disabled: nextList, changed }
}

/**
 * Accept only the documented persisted shape `{ version, disabled: string[] }`
 * (a bare array is tolerated for forward/backward repairs). Invalid entries are
 * dropped individually, the result is sorted and de-duplicated, and unknown
 * provider ids are deliberately preserved: a provider that is temporarily
 * absent must come back hidden when it reappears.
 *
 * @param {unknown} value parsed state object or bare array
 * @returns {{ disabled: string[], valid: boolean }}
 */
export function normalizeDisabled(value) {
  let list
  let valid = true
  if (Array.isArray(value)) {
    list = value
  } else if (isPlainRecord(value) && Array.isArray(value.disabled)) {
    list = value.disabled
  } else {
    return { disabled: [], valid: false }
  }
  const out = new Set()
  for (const raw of list) {
    if (typeof raw !== 'string') { valid = false; continue }
    const id = raw.trim()
    if (id.length === 0 || id.length > MAX_PROVIDER_ID_LENGTH || /[\u0000-\u001f\u007f]/.test(id)) {
      valid = false
      continue
    }
    out.add(id)
  }
  return { disabled: [...out].sort(), valid }
}

/**
 * Parse a state file without ever throwing. Missing, truncated, non-JSON or
 * wrongly shaped content means "no providers hidden yet".
 *
 * @param {unknown} text raw file text
 * @returns {{ disabled: string[], valid: boolean }}
 */
export function parseStateText(text) {
  if (typeof text !== 'string' || text.trim().length === 0) return { disabled: [], valid: false }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return { disabled: [], valid: false }
  }
  return normalizeDisabled(parsed)
}

/** @param {Iterable<string>} disabled */
export function serializeState(disabled) {
  const normalized = normalizeDisabled([...disabled]).disabled
  return `${JSON.stringify({ version: STATE_VERSION, disabled: normalized }, null, 2)}\n`
}

/**
 * Resolve the state file location from the environment. Mirrors DSH's own home
 * resolution: an explicit non-blank DSH_HOME wins, otherwise ~/.dsh. The file
 * sits beside (never inside) the plugin directory and never touches a profile.
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [homeDir]
 */
export function resolveStatePath(env = {}, homeDir = '') {
  const rawHome = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  const base = rawHome.length > 0 ? rawHome : `${homeDir}/.dsh`
  return `${base.replace(/[\\/]+$/, '')}/model-source-filter/state.json`
}

/**
 * Return a filtered copy of a ModelController catalog. Only providers in the
 * hidden set disappear; every other field and the order of everything left is
 * preserved. `default` is intentionally left untouched: hiding a source never
 * switches the user's model. Inputs are never mutated, and malformed input is
 * returned as-is (fail open).
 *
 * @param {any} catalog
 * @param {Iterable<string> | Set<string>} disabled
 */
export function filterCatalog(catalog, disabled) {
  if (!isPlainRecord(catalog) || !Array.isArray(catalog.groups)) return catalog
  const hidden = disabled instanceof Set ? disabled : new Set(normalizeDisabled(disabled).disabled)
  const next = { ...catalog, groups: catalog.groups.filter(group => !(group && hidden.has(group.id))) }
  if (Array.isArray(catalog.routableProviders)) {
    next.routableProviders = catalog.routableProviders.filter(id => !hidden.has(id))
  }
  if (Array.isArray(catalog.failures)) {
    next.failures = catalog.failures.filter(failure => !(failure && hidden.has(failure.id)))
  }
  return next
}

/**
 * Build the client-facing state. The provider list comes from the UNFILTERED
 * catalog, so a hidden provider is still listed and can be switched back on.
 *
 * @param {any} catalog unfiltered catalog, or null when unavailable
 * @param {Iterable<string> | Set<string>} disabled
 * @param {{ filtering?: boolean, available?: boolean }} [options]
 */
export function buildStateView(catalog, disabled, options = {}) {
  const hidden = disabled instanceof Set ? disabled : new Set(normalizeDisabled(disabled).disabled)
  const providers = []
  const seen = new Set()
  if (isPlainRecord(catalog)) {
    for (const list of [catalog.groups, catalog.failures]) {
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (!item || typeof item.id !== 'string' || item.id.length === 0 || seen.has(item.id)) continue
        seen.add(item.id)
        providers.push({
          id: item.id,
          name: typeof item.name === 'string' && item.name.length > 0 ? item.name : item.id,
          enabled: !hidden.has(item.id),
        })
      }
    }
  }
  return {
    version: STATE_VERSION,
    providers,
    hiddenCount: providers.filter(provider => !provider.enabled).length,
    filtering: options.filtering === true,
    available: options.available !== undefined ? options.available === true : catalog !== null && catalog !== undefined,
  }
}

/**
 * Strict validator for one toggle request. Only `{ "id": string, "enabled":
 * boolean }` with no extra keys is accepted, and `id` must name a provider in
 * the current catalog.
 *
 * @param {unknown} payload parsed JSON
 * @param {Iterable<string> | Set<string>} allowedIds current provider ids
 * @returns {{ ok: true, value: { id: string, enabled: boolean } } | { ok: false, status: number, error: string }}
 */
export function validateTogglePayload(payload, allowedIds) {
  if (!isPlainRecord(payload)) return { ok: false, status: 400, error: 'invalid-payload' }
  const keys = Object.keys(payload)
  if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(payload, 'id') || !Object.prototype.hasOwnProperty.call(payload, 'enabled')) {
    return { ok: false, status: 400, error: 'invalid-payload' }
  }
  const { id, enabled } = payload
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_PROVIDER_ID_LENGTH || id.trim() !== id || /[\u0000-\u001f\u007f]/.test(id)) {
    return { ok: false, status: 400, error: 'invalid-id' }
  }
  if (typeof enabled !== 'boolean') return { ok: false, status: 400, error: 'invalid-enabled' }
  const allowed = allowedIds instanceof Set ? allowedIds : new Set(allowedIds ?? [])
  if (!allowed.has(id)) return { ok: false, status: 404, error: 'unknown-provider' }
  return { ok: true, value: { id, enabled } }
}

/**
 * Parse JSON text and validate it as a toggle payload.
 *
 * @param {string} text request body decoded as UTF-8
 * @param {Iterable<string> | Set<string>} allowedIds
 */
export function validateToggleJson(text, allowedIds) {
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    return { ok: false, status: 400, error: 'invalid-json' }
  }
  return validateTogglePayload(payload, allowedIds)
}

/**
 * Validate the combined-group form used by the single switch: exactly
 * `{ "ids": string[], "enabled": boolean }`. Ids must be unique, valid and
 * present in the unfiltered catalog. The whole group is one atomic request.
 *
 * @param {unknown} payload parsed JSON
 * @param {Iterable<string> | Set<string>} allowedIds
 * @returns {{ ok: true, value: { ids: string[], enabled: boolean } } | { ok: false, status: number, error: string }}
 */
export function validateToggleIdsPayload(payload, allowedIds) {
  if (!isPlainRecord(payload)) return { ok: false, status: 400, error: 'invalid-payload' }
  const keys = Object.keys(payload)
  if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(payload, 'ids') || !Object.prototype.hasOwnProperty.call(payload, 'enabled')) {
    return { ok: false, status: 400, error: 'invalid-payload' }
  }
  const { ids, enabled } = payload
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_TOGGLE_IDS) return { ok: false, status: 400, error: 'invalid-ids' }
  if (typeof enabled !== 'boolean') return { ok: false, status: 400, error: 'invalid-enabled' }
  const seen = new Set()
  for (const id of ids) {
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_PROVIDER_ID_LENGTH || id.trim() !== id || /[\u0000-\u001f\u007f]/.test(id)) {
      return { ok: false, status: 400, error: 'invalid-id' }
    }
    if (seen.has(id)) return { ok: false, status: 400, error: 'duplicate-id' }
    seen.add(id)
  }
  const allowed = allowedIds instanceof Set ? allowedIds : new Set(allowedIds ?? [])
  for (const id of ids) if (!allowed.has(id)) return { ok: false, status: 404, error: 'unknown-provider' }
  return { ok: true, value: { ids: ids.slice(), enabled } }
}

/**
 * Accept either the legacy single-route `{ id, enabled }` body or the
 * combined `{ ids, enabled }` body, always returning the normalized id list.
 *
 * @param {unknown} payload parsed JSON
 * @param {Iterable<string> | Set<string>} allowedIds
 */
export function validateToggleRequestPayload(payload, allowedIds) {
  if (isPlainRecord(payload) && Object.prototype.hasOwnProperty.call(payload, 'ids')) return validateToggleIdsPayload(payload, allowedIds)
  const single = validateTogglePayload(payload, allowedIds)
  return single.ok ? { ok: true, value: { ids: [single.value.id], enabled: single.value.enabled } } : single
}

/** @param {string} text @param {Iterable<string> | Set<string>} allowedIds */
export function validateToggleRequestJson(text, allowedIds) {
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    return { ok: false, status: 400, error: 'invalid-json' }
  }
  return validateToggleRequestPayload(payload, allowedIds)
}

/**
 * Request-level fence for our own webServer routes. DSH already authenticates
 * a route declared `auth: 'required'` through the composition's
 * `webserver/authorize` listener; this adds a strict self-addressed check:
 * the socket peer and Host must both be loopback or the listener's bind
 * address, browser cross-site markers are refused, and an attached Origin
 * must be exactly this listener (plus the desktop shell's `dsh-app://app`, as
 * in dsh-notify-me). Returns null when admitted, or { status } when refused.
 *
 * @param {any} req IncomingMessage-like request
 * @param {{ bindHost?: string }} [options]
 */
export function gateRequest(req, options = {}) {
  const bindHost = typeof options.bindHost === 'string' ? options.bindHost : undefined
  const remote = normalizeIp(req?.socket?.remoteAddress)
  if (remote === null || !(isLoopbackName(remote) || sameBind(remote, bindHost))) return { status: 403 }
  const host = splitHost(req?.headers?.host)
  if (host === null) return { status: 403 }
  const hostname = bareHostname(host.hostname)
  if (!(isLoopbackName(hostname) || sameBind(hostname, bindHost))) return { status: 403 }
  const site = headerValue(req.headers['sec-fetch-site'])
  if (site !== undefined && site.toLowerCase() === 'cross-site') return { status: 403 }
  const origin = headerValue(req.headers.origin)
  if (origin === undefined || origin.length === 0) return null
  if (origin === 'dsh-app://app') return null
  if (origin === 'null') return { status: 403 }
  let originUrl
  let hostUrl
  try {
    originUrl = new URL(origin)
    // The listener is plain HTTP unless the socket itself is TLS. Requiring
    // the canonical serialized origin also rejects paths, credentials and
    // scheme/port tricks that an Origin header can never legitimately carry.
    const protocol = req.socket?.encrypted === true ? 'https:' : 'http:'
    if (originUrl.protocol !== protocol || originUrl.origin !== origin) return { status: 403 }
    hostUrl = new URL(`${protocol}//${req.headers.host}`)
  } catch {
    return { status: 403 }
  }
  return originUrl.host === hostUrl.host ? null : { status: 403 }
}

/** @param {unknown} value */
function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function headerValue(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

function bareHostname(hostname) {
  return String(hostname).toLowerCase().replace(/^\[/, '').replace(/\]$/, '')
}

function normalizeIp(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  let ip = value.trim().toLowerCase()
  if (ip.startsWith('::ffff:')) ip = ip.slice(7)
  return ip
}

function isLoopbackName(name) {
  const value = bareHostname(name)
  if (value === 'localhost' || value === '::1' || value === '0:0:0:0:0:0:0:1') return true
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value)
  return match !== null && match.slice(1).every(part => Number(part) <= 255)
}

function sameBind(name, bindHost) {
  if (typeof bindHost !== 'string' || bindHost.length === 0) return false
  const zone = bindHost.indexOf('%')
  const bare = zone === -1 ? bindHost : bindHost.slice(0, zone)
  return bareHostname(name) === bareHostname(bare)
}

function splitHost(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text.length === 0 || text.length > 255) return null
  const bracketed = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(text)
  if (bracketed !== null) return { hostname: bracketed[1], port: bracketed[2] ?? '' }
  const plain = /^([A-Za-z0-9._-]+)(?::(\d{1,5}))?$/.exec(text)
  if (plain === null) return null
  return { hostname: plain[1], port: plain[2] ?? '' }
}
