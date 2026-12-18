/* dsh-model-source-filter — client half (plain browser script loaded through __ModuleLoader__). */
(function (root) {
  'use strict'
  if (!root || !root.__ModuleLoader__ || typeof root.__ModuleLoader__.load !== 'function') return

  var NS = 'dsh-model-source-filter'
  var PANE_KEY = 'dsh-model-source-filter.sources'
  var STATE_ROUTE = '/__dsh-model-source-filter/state'
  var TOGGLE_ROUTE = '/__dsh-model-source-filter/toggle'
  var REACT_EVENTS = ['llm/models-updated', 'llm/adapters-updated', 'settings/document-updated']

  var UI = {
    en: {
      'options.label': 'Model sources',
      'options.hiddenCount': '{count} hidden',
      'options.partialCount': 'Partial: {count}',
      'options.hiddenPartial': 'Hidden: {hidden} · partial: {partial}',
      'options.allVisible': 'All enabled',
      'options.unavailable': 'Unavailable',
      'options.loading': 'Loading…',
      'pane.title': 'Model sources',
      'pane.summary': 'Hidden: {hidden} of {total}',
      'pane.summaryPartial': 'Hidden: {hidden} of {total} · partial: {partial}',
      'pane.hint': 'One switch controls a source and its ModLens vision wrapper together. Disabled sources disappear from the model picker only; their settings, keys and models stay intact.',
      'pane.loading': 'Loading sources…',
      'pane.refreshing': 'Refreshing…',
      'pane.empty': 'DSH returned no model sources.',
      'pane.listLabel': 'Model sources visibility',
      'pane.retry': 'Retry',
      'row.on': 'On',
      'row.off': 'Off',
      'row.partial': 'Partial',
      'row.saving': 'Saving…',
      'group.vision': 'Vision (modlens)',
      'group.controlsVision': 'Also switches Vision (modlens)',
      'error.network': 'Cannot reach DSH. Check the connection and try again.',
      'error.auth': 'DSH did not confirm this session. Restart DSH and try again.',
      'error.forbidden': 'The request was rejected by DSH security.',
      'error.notFound': 'This source is no longer in the catalog. Refresh the list.',
      'error.tooLarge': 'The request is too large.',
      'error.server': 'Could not save the change. Nothing was modified.',
      'error.invalid': 'DSH returned an unexpected response. Refresh the list.',
      'error.generic': 'Could not change this source. Please try again.',
    },
    ru: {
      'options.label': 'Источники моделей',
      'options.hiddenCount': 'Скрыто: {count}',
      'options.partialCount': 'Частично: {count}',
      'options.hiddenPartial': 'Скрыто: {hidden} · частично: {partial}',
      'options.allVisible': 'Все включены',
      'options.unavailable': 'Недоступно',
      'options.loading': 'Загрузка…',
      'pane.title': 'Источники моделей',
      'pane.summary': 'Скрыто: {hidden} из {total}',
      'pane.summaryPartial': 'Скрыто: {hidden} из {total} · частично: {partial}',
      'pane.hint': 'Один переключатель управляет источником и его vision-обёрткой ModLens вместе. Отключённые источники исчезают только из выбора модели; их настройки, ключи и модели сохраняются.',
      'pane.loading': 'Загружаем источники…',
      'pane.refreshing': 'Обновляем…',
      'pane.empty': 'DSH не вернул ни одного источника моделей.',
      'pane.listLabel': 'Видимость источников моделей',
      'pane.retry': 'Повторить',
      'row.on': 'Вкл',
      'row.off': 'Выкл',
      'row.partial': 'Частично',
      'row.saving': 'Сохраняем…',
      'group.vision': 'Режим vision (modlens)',
      'group.controlsVision': 'Вместе с Vision (modlens)',
      'error.network': 'Нет связи с DSH. Проверьте подключение и повторите.',
      'error.auth': 'DSH не подтвердил сессию. Перезапустите DSH и повторите.',
      'error.forbidden': 'Запрос отклонён защитой DSH.',
      'error.notFound': 'Источника больше нет в каталоге. Обновите список.',
      'error.tooLarge': 'Слишком большой запрос.',
      'error.server': 'Не удалось сохранить изменение. Состояние не изменено.',
      'error.invalid': 'DSH вернул неожиданный ответ. Обновите список.',
      'error.generic': 'Не удалось изменить источник. Повторите попытку.',
    },
  }

  var CSS = [
    '.dsh-msf-options{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;box-sizing:border-box;min-height:32px;padding:6px 10px;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer;}',
    '@media (hover:hover){.dsh-msf-options:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-primary,inherit);}}',
    '.dsh-msf-options:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4d6bfe));}',
    '.dsh-msf-options:disabled{color:var(--dsw-alias-label-dimmed,rgba(128,128,128,.7));cursor:default;}',
    '.dsh-msf-options-title{font-weight:500;color:inherit;}',
    '.dsh-msf-options-meta{flex:none;font-size:12px;line-height:16px;color:var(--dsw-alias-label-caption,rgba(128,128,128,.9));white-space:nowrap;}',
    '.dsh-msf-options-meta.dsh-msf-has-hidden{color:var(--dsw-alias-state-business-primary,#4d6bfe);font-weight:600;}',
    '.dsh-msf-pane{box-sizing:border-box;width:320px;max-width:100%;padding:4px 6px 6px;color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:13px;line-height:20px;outline:none;}',
    '.dsh-msf-header{display:flex;flex-direction:column;gap:2px;padding:4px 4px 8px;}',
    '.dsh-msf-title{font-size:13px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary,inherit);}',
    '.dsh-msf-summary{font-size:12px;line-height:16px;color:var(--dsw-alias-label-caption,rgba(128,128,128,.9));}',
    '.dsh-msf-note{margin:8px 4px 2px;font-size:11px;line-height:15px;color:var(--dsw-alias-label-caption,rgba(128,128,128,.9));}',
    '.dsh-msf-banner{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:2px 0 6px;padding:6px 8px;border-radius:var(--dsw-radius-sm,6px);background:color-mix(in srgb,currentColor 10%,transparent);color:var(--dsw-alias-state-error-primary,#d14343);font-size:12px;line-height:16px;}',
    '.dsh-msf-banner:focus{outline:none;}',
    '.dsh-msf-retry{flex:none;padding:2px 8px;border:1px solid currentColor;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:inherit;font:inherit;font-size:12px;line-height:16px;cursor:pointer;}',
    '.dsh-msf-retry:disabled{opacity:.5;cursor:default;}',
    '.dsh-msf-retry:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4d6bfe));}',
    '.dsh-msf-status{padding:8px 4px;font-size:12px;line-height:16px;color:var(--dsw-alias-label-caption,rgba(128,128,128,.9));}',
    '.dsh-msf-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:5px 4px;border-radius:var(--dsw-radius-sm,6px);}',
    '@media (hover:hover){.dsh-msf-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.1));}}',
    '.dsh-msf-row-busy{opacity:.7;}',
    '.dsh-msf-group + .dsh-msf-group{margin-top:2px;padding-top:2px;border-top:1px solid color-mix(in srgb,currentColor 10%,transparent);}',
    '.dsh-msf-row-text{display:flex;flex-direction:column;gap:1px;min-width:0;}',
    '.dsh-msf-heading{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;min-width:0;}',
    '.dsh-msf-name{font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary,inherit);overflow-wrap:anywhere;}',
    '.dsh-msf-row-off .dsh-msf-name{color:var(--dsw-alias-label-secondary,inherit);}',
    '.dsh-msf-state{font-size:11px;line-height:16px;color:var(--dsw-alias-label-caption,rgba(128,128,128,.9));}',
    '.dsh-msf-row-partial .dsh-msf-state{color:var(--dsw-alias-state-business-primary,#4d6bfe);font-weight:500;}',
    '.dsh-msf-caption{font-size:11px;line-height:15px;color:var(--dsw-alias-label-caption,rgba(128,128,128,.9));}',
    '.dsh-msf-switch{flex:none;display:inline-flex;align-items:center;justify-content:center;width:44px;height:28px;margin:0;padding:0;border:none;border-radius:999px;background:transparent;color:inherit;cursor:pointer;}',
    '.dsh-msf-switch:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4d6bfe));}',
    '.dsh-msf-switch:disabled{cursor:default;opacity:.55;}',
    '.dsh-msf-track{position:relative;display:block;box-sizing:border-box;width:36px;height:20px;border-radius:999px;background:var(--dsw-alias-label-dimmed,rgba(128,128,128,.55));transition:background-color .15s ease;}',
    '.dsh-msf-switch[aria-checked="true"] .dsh-msf-track{background:var(--dsw-alias-state-business-primary,#4d6bfe);}',
    '.dsh-msf-thumb{position:absolute;top:2px;left:2px;box-sizing:border-box;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s ease;}',
    '.dsh-msf-switch[aria-checked="true"] .dsh-msf-thumb{transform:translateX(16px);}',
    '@media (prefers-reduced-motion:reduce){.dsh-msf-track,.dsh-msf-thumb{transition:none;}}',
    '@media (forced-colors:active){.dsh-msf-options:focus-visible,.dsh-msf-switch:focus-visible,.dsh-msf-retry:focus-visible{outline:2px solid Highlight;}}',
  ].join('\n')

  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key)
  }

  /** Translate a key and substitute `{name}` placeholders without relying on ICU syntax. */
  function tr(t, key, vars) {
    var text
    try {
      text = typeof t === 'function' ? t(key) : undefined
    } catch (error) {
      text = undefined
    }
    if (typeof text !== 'string' || text.length === 0 || text === key) text = UI.en[key] || key
    if (!vars) return text
    return text.replace(/\{(\w+)\}/g, function (match, name) {
      return hasOwn(vars, name) ? String(vars[name]) : match
    })
  }

  function messageFor(t, code) {
    switch (code) {
      case 'network': return tr(t, 'error.network')
      case 'http-401': return tr(t, 'error.auth')
      case 'http-403': return tr(t, 'error.forbidden')
      case 'http-404':
      case 'unknown-provider': return tr(t, 'error.notFound')
      case 'http-413':
      case 'payload-too-large': return tr(t, 'error.tooLarge')
      case 'persist-failed':
      case 'http-500':
      case 'http-502':
      case 'http-503': return tr(t, 'error.server')
      case 'invalid-response': return tr(t, 'error.invalid')
      default: return tr(t, 'error.generic')
    }
  }

  // ModLens registers its vision-capable routes as separate providers. Group
  // each such route beside the base provider it wraps; ids stay independent.
  var VISION_BASE_ALIASES = { 'deepseek-modlens': 'deepseek-official' }

  function visionBaseId(id) {
    if (hasOwn(VISION_BASE_ALIASES, id)) return VISION_BASE_ALIASES[id]
    if (id.indexOf('modlens-') === 0 && id.length > 8) return id.slice(8)
    return null
  }

  /** Pure view model: provider rows in catalog order, with companions nested under their base. */
  function groupProviders(providers) {
    var byId = {}
    var i
    for (i = 0; i < providers.length; i += 1) byId[providers[i].id] = providers[i]
    var companionsByBase = {}
    var companionIds = {}
    for (i = 0; i < providers.length; i += 1) {
      var wrapper = providers[i]
      var target = visionBaseId(wrapper.id)
      // A wrapper without its base stays a normal row instead of disappearing.
      if (!target || target === wrapper.id || !hasOwn(byId, target)) continue
      if (!hasOwn(companionsByBase, target)) companionsByBase[target] = []
      companionsByBase[target].push(wrapper)
      companionIds[wrapper.id] = true
    }
    var groups = []
    for (i = 0; i < providers.length; i += 1) {
      var provider = providers[i]
      if (hasOwn(companionIds, provider.id)) continue
      groups.push({
        id: provider.id,
        name: provider.name,
        provider: provider,
        companions: hasOwn(companionsByBase, provider.id) ? companionsByBase[provider.id].slice() : [],
      })
    }
    return groups
  }

  function groupStatus(group) {
    var enabled = group.provider.enabled ? 1 : 0
    for (var i = 0; i < group.companions.length; i += 1) {
      if (group.companions[i].enabled) enabled += 1
    }
    var total = 1 + group.companions.length
    if (enabled === 0) return 'off'
    return enabled === total ? 'on' : 'partial'
  }

  /** Stable request order: base route first, then its ModLens wrapper(s). */
  function groupIds(group) {
    var ids = [group.provider.id]
    for (var i = 0; i < group.companions.length; i += 1) ids.push(group.companions[i].id)
    return ids
  }

  /** A combined switch is on only when every route of the source is enabled. */
  function groupSwitchOn(group) {
    return groupStatus(group) === 'on'
  }

  /** Hidden/partial counts are in grouped sources, not raw route ids. */
  function summarizeGroups(groups) {
    var summary = { total: groups.length, hidden: 0, partial: 0, on: 0 }
    for (var i = 0; i < groups.length; i += 1) {
      var status = groupStatus(groups[i])
      if (status === 'off') summary.hidden += 1
      else if (status === 'partial') summary.partial += 1
      else summary.on += 1
    }
    return summary
  }

  function normalizeView(body) {
    if (!body || typeof body !== 'object' || body.ok !== true) return null
    var source = Array.isArray(body.providers) ? body.providers : []
    var seen = {}
    var providers = []
    for (var i = 0; i < source.length; i += 1) {
      var item = source[i]
      if (!item || typeof item.id !== 'string' || item.id.length === 0 || typeof item.enabled !== 'boolean' || hasOwn(seen, item.id)) continue
      seen[item.id] = true
      providers.push({
        id: item.id,
        name: typeof item.name === 'string' && item.name.length > 0 ? item.name : item.id,
        enabled: item.enabled,
      })
    }
    var groups = groupProviders(providers)
    return {
      providers: providers,
      groups: groups,
      hiddenCount: providers.filter(function (provider) { return !provider.enabled }).length,
      filtering: body.filtering === true,
      available: body.available !== false,
    }
  }

  /**
   * Shared reactive state for the options row and the detail pane. All
   * network errors become short codes in `error`; rendering never throws on a
   * missing/unreachable host.
   */
  function createStore(log) {
    var state = { status: 'idle', data: null, error: null, busy: null }
    var listeners = new Set()
    var generation = 0
    var disposed = false

    function emit() {
      listeners.forEach(function (listener) {
        try { listener() } catch (error) { log('listener failed', error) }
      })
    }
    function set(patch) {
      if (disposed) return
      state = Object.assign({}, state, patch)
      emit()
    }
    function baseUrl() {
      if (typeof location === 'undefined' || !location.origin || location.origin === 'null') return ''
      return location.origin
    }
    function request(method, path, body) {
      var init = {
        method: method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      return fetch(baseUrl() + path, init).then(function (response) {
        return response.text().then(function (text) {
          var parsed = null
          try { parsed = text ? JSON.parse(text) : null } catch (error) { parsed = null }
          return { ok: response.ok, status: response.status, body: parsed }
        })
      })
    }
    function failureCode(result) {
      if (result && result.body && typeof result.body.error === 'string' && result.body.error.length <= 64) return result.body.error
      return result && typeof result.status === 'number' ? 'http-' + result.status : 'invalid-response'
    }

    function refresh() {
      if (disposed || state.status === 'loading' || state.busy !== null) return Promise.resolve(false)
      var mine = ++generation
      set({ status: 'loading', error: null })
      return request('GET', STATE_ROUTE).then(function (result) {
        if (disposed || mine !== generation) return false
        if (!result.ok) {
          set({ status: 'error', error: failureCode(result) })
          return false
        }
        var view = normalizeView(result.body)
        if (!view) {
          set({ status: 'error', error: 'invalid-response' })
          return false
        }
        set({ status: 'ready', data: view, error: null })
        return true
      }).catch(function (error) {
        if (disposed || mine !== generation) return false
        log('state request failed', error)
        set({ status: 'error', error: 'network' })
        return false
      })
    }

    function toggle(ids, enabled) {
      if (disposed || state.busy !== null || state.status === 'loading' || !Array.isArray(ids) || ids.length === 0) return Promise.resolve(false)
      var id = ids[0]
      var mine = ++generation
      set({ busy: id, error: null })
      return request('POST', TOGGLE_ROUTE, { ids: ids.slice(), enabled: enabled === true }).then(function (result) {
        if (disposed || mine !== generation) return false
        if (!result.ok) {
          set({ busy: null, error: failureCode(result) })
          return false
        }
        var view = normalizeView(result.body)
        if (!view) {
          set({ busy: null, error: 'invalid-response' })
          return false
        }
        set({ status: 'ready', data: view, busy: null, error: null })
        return true
      }).catch(function (error) {
        if (disposed || mine !== generation) return false
        log('toggle request failed', error)
        set({ busy: null, error: 'network' })
        return false
      })
    }

    return {
      getSnapshot: function () { return state },
      subscribe: function (listener) {
        listeners.add(listener)
        return function () { listeners.delete(listener) }
      },
      refresh: refresh,
      toggle: toggle,
      dispose: function () {
        disposed = true
        generation += 1
        listeners.clear()
      },
    }
  }

  /**
   * The module loader invokes apply(ctx) without a require argument, so the
   * wrapper below closes over the factory-scoped require explicitly.
   */
  function apply(ctx, require) {
    var log = function (message, error) {
      try { console.warn('[dsh-model-source-filter] ' + message, error && error.message ? error.message : '') } catch (ignored) {}
    }
    var React = require('react')
    var h = React.createElement
    var store = createStore(log)

    var t = function (key) { return UI.en[key] || key }
    try {
      ctx.effect(function () {
        return ctx.locale.register(NS, UI)
      }, 'dsh-model-source-filter: locale')
      var bound = ctx.locale.bind(NS)
      t = function (key) {
        try {
          var value = bound(key)
          if (typeof value === 'string' && value.length > 0 && value !== key) return value
        } catch (error) {}
        return UI.en[key] || key
      }
    } catch (error) {
      log('locale registration failed; using fallback strings', error)
    }

    function useStore() {
      var pair = React.useState(function () { return store.getSnapshot() })
      var snapshot = pair[0]
      var setSnapshot = pair[1]
      React.useEffect(function () {
        var unsubscribe = store.subscribe(function () { setSnapshot(store.getSnapshot()) })
        setSnapshot(store.getSnapshot())
        return unsubscribe
      }, [])
      return snapshot
    }

    /** Root-menu row appended after the stock model and reasoning controls. */
    function SourcesOption(props) {
      var snapshot = useStore()
      var disabled = props.locked === true
      var summary = snapshot.data ? summarizeGroups(snapshot.data.groups) : null
      var hidden = summary ? summary.hidden : 0
      var partial = summary ? summary.partial : 0
      var meta
      if (summary) {
        if (hidden === 0 && partial === 0) meta = tr(props.t, 'options.allVisible')
        else if (partial > 0 && hidden > 0) meta = tr(props.t, 'options.hiddenPartial', { hidden: hidden, partial: partial })
        else if (partial > 0) meta = tr(props.t, 'options.partialCount', { count: partial })
        else meta = tr(props.t, 'options.hiddenCount', { count: hidden })
      } else if (snapshot.status === 'error') {
        meta = tr(props.t, 'options.unavailable')
      } else {
        meta = tr(props.t, 'options.loading')
      }
      React.useEffect(function () {
        void store.refresh()
      }, [])
      return h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'dsh-msf-options',
        'data-model-menu-pane': PANE_KEY,
        'data-dsh-msf-options': 'true',
        'data-dsh-msf-hidden-count': String(hidden),
        'data-dsh-msf-partial-count': String(partial),
        disabled: disabled,
        onClick: function () {
          if (disabled) return
          void store.refresh()
          try { props.openPane({ key: PANE_KEY, title: tr(props.t, 'pane.title') }) } catch (error) { log('cannot open pane', error) }
        },
      },
      h('span', { className: 'dsh-msf-options-title' }, tr(props.t, 'options.label')),
      h('span', { className: 'dsh-msf-options-meta' + (hidden > 0 || partial > 0 ? ' dsh-msf-has-hidden' : '') }, meta))
    }

    /** Keyed detail pane: one switch per source, wrapping all of its routes atomically. */
    function SourcesPane(props) {
      var snapshot = useStore()
      var paneRef = React.useRef(null)
      var data = snapshot.data
      var summary = data ? summarizeGroups(data.groups) : null
      var loading = snapshot.status === 'loading'
      var busy = snapshot.busy !== null
      var controlsDisabled = busy || loading || props.locked === true

      React.useEffect(function () {
        void store.refresh()
        var node = paneRef.current
        if (node && typeof node.focus === 'function') {
          try { node.focus({ preventScroll: true }) } catch (error) { try { node.focus() } catch (ignored) {} }
        }
      }, [])

      function onKeyDown(event) {
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
        var key = event.key
        var forward = key === 'ArrowDown' || key === 'ArrowRight'
        var backward = key === 'ArrowUp' || key === 'ArrowLeft'
        var tab = key === 'Tab'
        if (!forward && !backward && !tab && key !== 'Home' && key !== 'End') return
        var node = paneRef.current
        if (!node) return
        var controls = Array.prototype.slice.call(node.querySelectorAll('button:not([disabled])'))
        if (controls.length === 0) return
        event.preventDefault()
        event.stopPropagation()
        var current = controls.indexOf(event.target)
        var next
        if (key === 'Home') next = 0
        else if (key === 'End') next = controls.length - 1
        else if (tab) next = current === -1 ? (event.shiftKey ? controls.length - 1 : 0) : (current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length
        else next = current === -1 ? (forward ? 0 : controls.length - 1) : (current + (forward ? 1 : -1) + controls.length) % controls.length
        try { controls[next].focus() } catch (error) {}
      }

      function renderProviderRow(group, nameId, detailId) {
        var status = groupStatus(group)
        var ids = groupIds(group)
        var isOn = status === 'on'
        var isBusy = snapshot.busy === group.provider.id
        var stateText = isBusy
          ? tr(props.t, 'row.saving')
          : status === 'partial' ? tr(props.t, 'row.partial') : tr(props.t, isOn ? 'row.on' : 'row.off')
        return h('div', {
          className: 'dsh-msf-row dsh-msf-row-group' + (status === 'off' ? ' dsh-msf-row-off' : '') +
            (status === 'partial' ? ' dsh-msf-row-partial' : '') + (isBusy ? ' dsh-msf-row-busy' : ''),
          key: group.id,
          'data-dsh-msf-provider-row': group.provider.id,
          'data-dsh-msf-provider-ids': ids.join(' '),
        },
        h('div', { className: 'dsh-msf-row-text' },
          h('div', { className: 'dsh-msf-heading' },
            h('span', { className: 'dsh-msf-name', id: nameId }, group.provider.name),
            h('span', { className: 'dsh-msf-state' }, stateText)),
          group.companions.length > 0
            ? h('span', { className: 'dsh-msf-caption', id: detailId }, tr(props.t, 'group.controlsVision'))
            : null),
        h('button', {
          type: 'button',
          role: 'switch',
          className: 'dsh-msf-switch',
          'aria-checked': isOn ? 'true' : 'false',
          'aria-labelledby': nameId,
          'aria-describedby': group.companions.length > 0 ? detailId : undefined,
          'data-dsh-msf-switch': 'true',
          'data-dsh-msf-provider': group.provider.id,
          'data-dsh-msf-provider-ids': ids.join(' '),
          disabled: controlsDisabled,
          'aria-busy': isBusy ? 'true' : undefined,
          onClick: function () {
            if (controlsDisabled) return
            void store.toggle(groupIds(group), !groupSwitchOn(group))
          },
        }, h('span', { className: 'dsh-msf-track', 'aria-hidden': 'true' },
          h('span', { className: 'dsh-msf-thumb' }))))
      }

      var children = []
      children.push(h('div', { className: 'dsh-msf-header', key: 'header' },
        h('div', { className: 'dsh-msf-title' }, tr(props.t, 'pane.title')),
        h('div', { className: 'dsh-msf-summary' }, data
          ? (summary.partial > 0
            ? tr(props.t, 'pane.summaryPartial', { hidden: summary.hidden, total: summary.total, partial: summary.partial })
            : tr(props.t, 'pane.summary', { hidden: summary.hidden, total: summary.total }))
          : tr(props.t, 'pane.loading'))))

      if (snapshot.error) {
        children.push(h('div', { className: 'dsh-msf-banner', role: 'alert', key: 'error' },
          h('span', null, messageFor(props.t, snapshot.error)),
          h('button', {
            type: 'button',
            className: 'dsh-msf-retry',
            'data-dsh-msf-retry': 'true',
            disabled: busy || loading || props.locked === true,
            onClick: function () { void store.refresh() },
          }, tr(props.t, 'pane.retry'))))
      }

      if (!data && !snapshot.error) {
        children.push(h('div', { className: 'dsh-msf-status', role: 'status', key: 'loading' }, tr(props.t, 'pane.loading')))
      } else if (data && data.providers.length === 0) {
        children.push(h('div', { className: 'dsh-msf-status', key: 'empty' }, tr(props.t, 'pane.empty')))
      } else if (data) {
        children.push(h('div', { role: 'group', 'aria-label': tr(props.t, 'pane.listLabel'), key: 'list', 'data-dsh-msf-group-count': String(summary.total) },
          data.groups.map(function (group, index) {
            var baseNameId = 'dsh-msf-name-' + index + '-base'
            var status = groupStatus(group)
            return h('div', {
              className: 'dsh-msf-group dsh-msf-group-' + status,
              key: group.id,
              role: 'group',
              'aria-labelledby': baseNameId,
              'data-dsh-msf-provider-group': group.id,
              'data-dsh-msf-group-status': status,
            }, renderProviderRow(group, baseNameId, baseNameId + '-detail'))
          })))
        if (loading) {
          children.push(h('div', { className: 'dsh-msf-status', role: 'status', key: 'refreshing' }, tr(props.t, 'pane.refreshing')))
        }
        children.push(h('div', { className: 'dsh-msf-note', key: 'note' }, tr(props.t, 'pane.hint')))
      }

      return h('div', {
        className: 'dsh-msf-pane',
        ref: paneRef,
        tabIndex: -1,
        role: 'group',
        'aria-label': tr(props.t, 'pane.title'),
        'data-dsh-msf-pane': 'true',
        onKeyDown: onKeyDown,
      }, children)
    }

    // Styles are injected once per activation and removed on dispose.
    ctx.effect(function () {
      if (typeof document === 'undefined' || !document.head) return
      var style = document.createElement('style')
      style.setAttribute('data-dsh-model-source-filter', 'styles')
      style.textContent = CSS
      document.head.appendChild(style)
      return function () {
        try { style.remove() } catch (error) {}
      }
    }, 'dsh-model-source-filter: styles')

    // Refresh on stock host events, window focus and tab visibility. The
    // remote service is optional: opening the pane always refreshes too.
    ctx.effect(function () {
      var cleanups = []
      try {
        var remote = typeof ctx.get === 'function' ? ctx.get('remote', false) : undefined
        if (remote && typeof remote.$on === 'function') {
          REACT_EVENTS.forEach(function (eventName) {
            try {
              var off = remote.$on(eventName, function () { void store.refresh() })
              if (typeof off === 'function') cleanups.push(off)
              else if (off && typeof off.dispose === 'function') cleanups.push(function () { off.dispose() })
            } catch (error) {}
          })
        }
      } catch (error) {}
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        var onFocus = function () { void store.refresh() }
        var onVisibility = function () { if (!document.hidden) void store.refresh() }
        window.addEventListener('focus', onFocus)
        document.addEventListener('visibilitychange', onVisibility)
        cleanups.push(function () {
          window.removeEventListener('focus', onFocus)
          document.removeEventListener('visibilitychange', onVisibility)
        })
      }
      return function () {
        for (var i = cleanups.length - 1; i >= 0; i -= 1) {
          try { cleanups[i]() } catch (error) {}
        }
        store.dispose()
      }
    }, 'dsh-model-source-filter: refresh triggers')

    ctx.effect(function () {
      var disposers = []
      function add(slotName, options, component) {
        try {
          var dispose = ctx.slots.inject(slotName, function () {
            return ctx.slots.register(Object.assign({ name: slotName, order: 100, inject: function () { return { t: t, store: store } } }, options), component)
          })
          if (typeof dispose === 'function') disposers.push(dispose)
          else if (dispose && typeof dispose.dispose === 'function') disposers.push(function () { dispose.dispose() })
        } catch (error) {
          log('slot ' + slotName + ' is unavailable', error)
        }
      }
      add('conversation.input.model.options', { id: 'dsh-model-source-filter.options' }, SourcesOption)
      add('conversation.input.model.pane', { key: PANE_KEY }, SourcesPane)
      return function () {
        for (var i = disposers.length - 1; i >= 0; i -= 1) {
          try { disposers[i]() } catch (error) {}
        }
      }
    }, 'dsh-model-source-filter: slots')
  }

  root.__ModuleLoader__.load({
    id: 'dsh-model-source-filter',
    __test: {
      UI: UI,
      visionBaseId: visionBaseId,
      groupProviders: groupProviders,
      groupStatus: groupStatus,
      groupIds: groupIds,
      groupSwitchOn: groupSwitchOn,
      summarizeGroups: summarizeGroups,
      normalizeView: normalizeView,
    },
    factory: function (require) {
      var module = { exports: {} }
      module.exports.inject = ['slots', 'locale']
      module.exports.apply = function (ctx) { return apply(ctx, require) }
      return module.exports
    },
  })
})(typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : null)
