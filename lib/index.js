/**
 * dsh-model-source-filter — host half.
 *
 * Responsibilities:
 *   1. persist the set of hidden provider ids under `$DSH_HOME/model-source-filter`;
 *   2. hide those providers from the chat model catalog (and ONLY from it);
 *   3. expose authenticated same-origin routes used by the client pane.
 *
 * The catalog filter wraps the ModelController instance method because the
 * stock client fetches the catalog through `remote.models.catalog()`, which
 * the gateway dispatches straight to that instance. The wrapper is fail-open,
 * invokes the original with the original `this`, never mutates its result and
 * restores the previous property when the plugin is disposed.
 */

import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import {
  MAX_BODY_BYTES,
  STATE_ROUTE,
  TOGGLE_ROUTE,
  buildStateView,
  filterCatalog,
  gateRequest,
  parseStateText,
  reconcileDisabled,
  resolveStatePath,
  serializeState,
  validateToggleRequestJson,
} from './core.js'

export const name = 'dsh-model-source-filter'

/** Cordis plugin entry point. */
export function apply(ctx) {
  const log = createLog(ctx)
  const filePath = resolveStatePath(process.env, homedir())
  const store = createStateStore({ filePath, log })
  const controller = createCatalogController({ ctx, store, log })

  // --- catalog filtering -------------------------------------------------
  ctx.inject(['modelController'], scope => {
    scope.effect(() => {
      const detach = controller.attach(scope)
      return () => { detach() }
    }, 'dsh-model-source-filter: catalog')

    // Make the stock client reload its catalog once our filter is in place
    // and state has been read (covers plugin hot-reload). If the event is not
    // deliverable this is a harmless no-op; the picker loads when opened.
    void store.ready.then(() => {
      if (controller.isAttached()) announceCatalogChange(ctx, log, undefined)
    })
  })

  // --- authenticated HTTP API used by the client pane --------------------
  ctx.inject(['webServer'], webCtx => {
    const bindHost = () => {
      try {
        const host = webCtx.webServer?.host
        return typeof host === 'string' ? host : undefined
      } catch {
        return undefined
      }
    }

    const stateHandler = makeHandler(log, async (req, res) => {
      const refused = guard(req, ctx, log, bindHost())
      if (refused !== null) return respond(res, refused.status, { ok: false, error: refused.status === 401 ? 'unauthorized' : 'forbidden' })
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return respond(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'GET, HEAD' })
      }
      const state = await snapshotState(controller, store)
      return respond(res, 200, { ok: true, ...state }, { head: req.method === 'HEAD' })
    })

    const toggleHandler = makeHandler(log, async (req, res) => {
      const refused = guard(req, ctx, log, bindHost())
      if (refused !== null) return respond(res, refused.status, { ok: false, error: refused.status === 401 ? 'unauthorized' : 'forbidden' })
      if (req.method !== 'POST') return respond(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'POST' })
      const contentType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      if (contentType !== 'application/json') return respond(res, 415, { ok: false, error: 'unsupported-media-type' })

      let text
      try {
        text = await readBody(req, MAX_BODY_BYTES)
      } catch (error) {
        const tooLarge = error?.code === 'BODY_TOO_LARGE'
        if (tooLarge) res.setHeader('connection', 'close')
        return respond(res, tooLarge ? 413 : 400, { ok: false, error: tooLarge ? 'payload-too-large' : 'invalid-body' })
      }

      // Validate against the UNFILTERED catalog so a hidden provider stays
      // addressable and unknown ids are refused.
      const current = await snapshotState(controller, store)
      const allowed = new Set(current.providers.map(provider => provider.id))
      const parsed = validateToggleRequestJson(text, allowed)
      if (!parsed.ok) return respond(res, parsed.status, { ok: false, error: parsed.error })

      let result
      try {
        result = await store.setManyEnabled(parsed.value.ids, parsed.value.enabled)
      } catch (error) {
        log.warn('could not persist provider visibility; state unchanged', error)
        return respond(res, 500, { ok: false, error: 'persist-failed' })
      }
      if (result.changed) announceCatalogChange(ctx, log, parsed.value.ids.length === 1 ? parsed.value.ids[0] : undefined)
      const state = await snapshotState(controller, store)
      return respond(res, 200, { ok: true, ...state })
    })

    webCtx.effect(() => {
      const disposeState = webCtx.webServer.register({ kind: 'exact', path: STATE_ROUTE, handler: stateHandler })
      let disposeToggle
      try {
        disposeToggle = webCtx.webServer.register({ kind: 'exact', path: TOGGLE_ROUTE, handler: toggleHandler })
      } catch (error) {
        try { disposeState?.() } catch {}
        throw error
      }
      return () => {
        for (const dispose of [disposeToggle, disposeState]) {
          try { dispose?.() } catch (error) { log.warn('failed to unregister route', error) }
        }
      }
    }, 'dsh-model-source-filter: routes')
  })
}

// ---------------------------------------------------------------------------
// Logging (never logs request bodies, provider configs or credentials)
// ---------------------------------------------------------------------------

function createLog(ctx) {
  const sink = (level, message, error) => {
    const detail = error === undefined ? '' : `: ${error instanceof Error ? error.message : String(error)}`
    try {
      const target = ctx?.logger && typeof ctx.logger[level] === 'function' ? ctx.logger : console
      target[level](`[dsh-model-source-filter] ${message}${detail}`)
    } catch {}
  }
  return {
    info: (message, error) => sink('info', message, error),
    warn: (message, error) => sink('warn', message, error),
  }
}

// ---------------------------------------------------------------------------
// Persistent state
// ---------------------------------------------------------------------------

/**
 * @param {{ filePath: string, log: ReturnType<typeof createLog> }} options
 */
function createStateStore({ filePath, log }) {
  /** @type {Set<string>} */
  let disabled = new Set()
  let resolveReady
  const ready = new Promise(resolve => { resolveReady = resolve })
  void (async () => {
    try {
      const text = await readFile(filePath, 'utf8')
      const parsed = parseStateText(text)
      disabled = new Set(parsed.disabled)
      if (!parsed.valid) log.warn('state file was damaged or had an unsupported shape; using valid entries only')
    } catch (error) {
      if (error?.code !== 'ENOENT') log.warn('state file is unreadable; starting with every source enabled', error)
    } finally {
      resolveReady()
    }
  })()

  // Serialize writes so concurrent toggles cannot lose each other's changes.
  let queue = Promise.resolve()
  const enqueue = task => {
    const run = queue.then(task, task)
    queue = run.then(() => undefined, () => undefined)
    return run
  }
  let warnedReconcile = false

  return {
    ready,
    getDisabled: () => disabled,
    setManyEnabled: (ids, enabled) => enqueue(async () => {
      await ready
      let next = null
      for (const id of ids) {
        const has = disabled.has(id)
        const shouldHide = !enabled
        if (has === shouldHide) continue
        if (next === null) next = new Set(disabled)
        if (shouldHide) next.add(id)
        else next.delete(id)
      }
      if (next === null) return { changed: false }
      // Persist first; swap memory only after the atomic rename succeeded, so
      // a failed write never leaves the picker and the file out of sync.
      await persistState(filePath, next)
      disabled = next
      return { changed: true }
    }),
    reconcileCatalog: catalog => enqueue(async () => {
      await ready
      const providerIds = []
      if (catalog && (Array.isArray(catalog.groups) || Array.isArray(catalog.failures))) {
        for (const list of [catalog.groups, catalog.failures]) {
          if (!Array.isArray(list)) continue
          for (const item of list) if (item && typeof item.id === 'string' && item.id.length > 0) providerIds.push(item.id)
        }
      }
      const migrated = reconcileDisabled(disabled, providerIds)
      if (!migrated.changed) return { changed: false }
      const next = new Set(migrated.disabled)
      try {
        await persistState(filePath, next)
      } catch (error) {
        if (!warnedReconcile) {
          warnedReconcile = true
          log.warn('could not persist the combined-switch state migration; keeping the previous state', error)
        }
        return { changed: false }
      }
      disabled = next
      return { changed: true }
    }),
  }
}

async function persistState(filePath, disabled) {
  const dir = path.dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = path.join(dir, `.state.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
  const data = serializeState(disabled)
  let handle = null
  try {
    handle = await open(tmp, 'wx', 0o600)
    await handle.writeFile(data, 'utf8')
    await handle.sync()
    await handle.close()
    handle = null
    // On Windows a rename over an existing file can transiently fail while an
    // indexer or scanner holds the destination; retry briefly.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(tmp, filePath)
        break
      } catch (error) {
        if (attempt >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error
        await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)))
      }
    }
  } catch (error) {
    try { if (handle !== null) await handle.close() } catch {}
    try { await unlink(tmp) } catch {}
    throw error
  }
}

// ---------------------------------------------------------------------------
// Catalog view shared by GET and POST responses
// ---------------------------------------------------------------------------

async function snapshotState(controller, store) {
  await store.ready
  let catalog = null
  try {
    catalog = await controller.fullCatalog()
  } catch (error) {
    controller.warnOnce('could not read the unfiltered catalog; retrying with provider list only', error)
  }
  if (!catalog) catalog = await controller.providerFallback()
  if (catalog) await store.reconcileCatalog(catalog)
  return buildStateView(catalog, store.getDisabled(), {
    filtering: controller.isAttached(),
    available: catalog !== null,
  })
}

// ---------------------------------------------------------------------------
// ModelController catalog wrapper
// ---------------------------------------------------------------------------

function createCatalogController({ ctx, store, log }) {
  let target = null
  let original = null
  let wrapped = null
  let previousOwn = null
  let attached = false
  let warnedFilter = false

  async function providerFallback() {
    try {
      const llm = typeof ctx.get === 'function' ? ctx.get('llm', false) : ctx.llm
      if (!llm || typeof llm.listProviders !== 'function') return null
      const list = await llm.listProviders()
      if (!Array.isArray(list)) return null
      const groups = list
        .filter(provider => provider && typeof provider.id === 'string' && provider.id.length > 0)
        .map(provider => ({ id: provider.id, name: typeof provider.name === 'string' && provider.name.length > 0 ? provider.name : provider.id, models: [] }))
      return groups.length > 0 ? { groups, failures: [] } : null
    } catch {
      return null
    }
  }

  return {
    isAttached: () => attached,
    warnOnce: (message, error) => {
      if (warnedFilter) return
      warnedFilter = true
      log.warn(message, error)
    },
    providerFallback,
    fullCatalog: async () => {
      if (!attached || !original || !target) return null
      return await Reflect.apply(original, target, [])
    },
    attach: scope => {
      let service
      try {
        service = scope.modelController
      } catch (error) {
        log.warn('ModelController is unavailable; continuing without filtering', error)
        return () => {}
      }
      // Cordis context properties are traced views; patch the underlying
      // service instance that the gateway also dispatches to.
      let raw
      try {
        raw = Reflect.get(service, Symbol.for('cordis.original')) ?? service
      } catch {
        raw = service
      }
      if (!raw || (typeof raw !== 'object' && typeof raw !== 'function')) {
        log.warn('ModelController is unavailable; continuing without filtering')
        return () => {}
      }

      const found = findDescriptor(raw, 'catalog')
      if (!found || typeof found.descriptor.value !== 'function' || found.descriptor.configurable === false) {
        log.warn('ModelController.catalog is not an overridable method; continuing without filtering')
        return () => {}
      }

      const originalFunction = found.descriptor.value
      const ownBefore = Object.prototype.hasOwnProperty.call(raw, 'catalog') ? found.descriptor : null
      const wrapper = function dshModelSourceFilterCatalog(...args) {
        const result = Reflect.apply(originalFunction, this, args)
        const applyFilter = catalog => {
          try {
            return filterCatalog(catalog, store.getDisabled())
          } catch (error) {
            if (!warnedFilter) {
              warnedFilter = true
              log.warn('catalog filtering failed; returning the unfiltered catalog', error)
            }
            return catalog
          }
        }
        // Wait for the state file and migrate legacy independently-switched
        // groups before answering, so the first catalog is already canonical.
        const canonical = catalog => store.ready
          .then(() => store.reconcileCatalog(catalog))
          .then(() => applyFilter(catalog))
        if (result !== null && (typeof result === 'object' || typeof result === 'function') && typeof result.then === 'function') {
          return result.then(canonical)
        }
        return canonical(result)
      }

      try {
        Object.defineProperty(raw, 'catalog', {
          value: wrapper,
          writable: true,
          configurable: true,
          enumerable: ownBefore ? ownBefore.enumerable === true : found.descriptor.enumerable === true,
        })
        if (Reflect.get(raw, 'catalog') !== wrapper) throw new Error('catalog wrapper verification failed')
      } catch (error) {
        try { if (Object.prototype.hasOwnProperty.call(raw, 'catalog') && !ownBefore) delete raw.catalog } catch {}
        log.warn('could not install the catalog filter; continuing without filtering', error)
        return () => {}
      }

      target = raw
      original = originalFunction
      wrapped = wrapper
      previousOwn = ownBefore
      attached = true
      warnedFilter = false

      return () => {
        if (!attached || target !== raw) return
        attached = false
        try {
          const current = Object.getOwnPropertyDescriptor(raw, 'catalog')
          if (current && current.value === wrapper) {
            if (ownBefore && ownBefore.configurable !== false) Object.defineProperty(raw, 'catalog', ownBefore)
            else delete raw.catalog
          }
          // If another wrapper has since wrapped ours, leave it in place: our
          // wrapper still delegates to the original and filters from state.
        } catch (error) {
          log.warn('could not restore ModelController.catalog cleanly', error)
        }
        if (target === raw) {
          target = null
          original = null
          wrapped = null
          previousOwn = null
        }
      }
    },
  }
}

function findDescriptor(object, key) {
  let cursor = object
  while (cursor && cursor !== Object.prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(cursor, key)
    if (descriptor) return { descriptor, owner: cursor }
    cursor = Object.getPrototypeOf(cursor)
  }
  return null
}

function announceCatalogChange(ctx, log, providerId) {
  try {
    if (typeof ctx.emit === 'function') ctx.emit('llm/models-updated', providerId)
  } catch (error) {
    log.warn('could not announce the catalog change; clients will refresh on next open', error)
  }
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

/**
 * Stock webServer authentication runs first (the route is registered with the
 * default required-auth policy and DSH's connection service vets Host/Origin
 * and credentials). This is our additional, independent fence.
 */
function guard(req, ctx, log, bindHost) {
  let connection
  try {
    connection = typeof ctx.get === 'function' ? ctx.get('connection', false) : ctx.connection
  } catch {
    connection = undefined
  }
  if (connection && typeof connection.requestRejection === 'function') {
    try {
      const rejection = connection.requestRejection(req)
      if (typeof rejection === 'number') return { status: rejection === 401 ? 401 : 403 }
    } catch {
      return { status: 403 }
    }
  }
  try {
    return gateRequest(req, { bindHost })
  } catch (error) {
    log.warn('request fence failed unexpectedly; refusing the request', error)
    return { status: 403 }
  }
}

function makeHandler(log, handler) {
  return (req, res) => {
    Promise.resolve()
      .then(() => handler(req, res))
      .catch(error => {
        log.warn('request handling failed', error)
        try {
          if (!res.headersSent) respond(res, 500, { ok: false, error: 'internal-error' })
          else if (!res.writableEnded) res.end()
        } catch {}
      })
  }
}

function respond(res, status, body, { allow, head = false } = {}) {
  if (res.writableEnded) return
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(payload.length),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  }
  if (allow) headers.allow = allow
  res.writeHead(status, headers)
  res.end(head ? undefined : payload)
}

/**
 * Read at most `limit` bytes from a request stream. Declared and streamed sizes
 * are both enforced. The resolved string is decoded as UTF-8.
 */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > limit) {
      const error = new Error('payload too large')
      error.code = 'BODY_TOO_LARGE'
      try { req.resume() } catch {}
      reject(error)
      return
    }
    const chunks = []
    let size = 0
    let settled = false
    const cleanup = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAborted)
    }
    const fail = code => {
      if (settled) return
      settled = true
      cleanup()
      const error = new Error(code === 'BODY_TOO_LARGE' ? 'payload too large' : 'invalid body')
      error.code = code
      reject(error)
    }
    const onData = chunk => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > limit) {
        chunks.length = 0
        fail('BODY_TOO_LARGE')
        try { req.resume() } catch {}
        return
      }
      chunks.push(buffer)
    }
    const onEnd = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const onError = () => fail('INVALID_BODY')
    const onAborted = () => fail('INVALID_BODY')
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
  })
}
