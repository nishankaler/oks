const { randomUUID } = require('node:crypto')
const { browserURL, createSurface, fitDevice, loopback, sizes } = require('./control.cjs')
const { hostSite } = require('./site-files.cjs')
const { PreviewInspector } = require('./preview-inspect.cjs')
const { setTimeout: delay } = require('node:timers/promises')

function faviconURL(values) {
  return values.find((value) => {
    const url = URL.parse(value)
    return url?.protocol === 'https:' || (url?.protocol === 'http:' && loopback(url))
  })
}

async function faviconDataURL(response) {
  if (!response.ok) return ''
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (!type?.startsWith('image/')) return ''
  const length = response.headers.get('content-length')
  if (length && Number(length) > 256 * 1024) return ''
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > 256 * 1024) {
      await reader.cancel().catch(() => {})
      return ''
    }
    chunks.push(Buffer.from(value))
  }
  return `data:${type};base64,${Buffer.concat(chunks).toString('base64')}`
}

function observeFavicon(pane, wc) {
  const origin = (value) => {
    const url = URL.parse(value)
    return url && ['http:', 'https:'].includes(url.protocol) ? url.origin : ''
  }
  pane.faviconRevision = 0
  pane.faviconOrigin = origin(wc.getURL())
  const navigation = (value) => {
    const next = origin(value)
    if (next === pane.faviconOrigin) return
    pane.faviconOrigin = next
    pane.faviconRevision++
    pane.notify({ icon: '' })
  }
  wc.on('did-start-navigation', (_event, url, _inPage, isMainFrame) => {
    if (!isMainFrame) return
    pane.faviconRevision++
    navigation(url)
  })
  wc.on('did-navigate', () => navigation(wc.getURL()))
  wc.on('did-navigate-in-page', () => navigation(wc.getURL()))
  wc.on('page-favicon-updated', async (_event, values) => {
    const revision = ++pane.faviconRevision
    const paneRevision = pane.revision
    const page = wc.getURL()
    const pageOrigin = origin(page)
    pane.notify({ icon: '' })
    const icon = faviconURL(values)
    if (!icon || !pageOrigin) return
    try {
      const response = await wc.session.fetch(icon, { signal: AbortSignal.timeout(5000) })
      const data = await faviconDataURL(response)
      if (
        !data ||
        revision !== pane.faviconRevision ||
        paneRevision !== pane.revision ||
        page !== wc.getURL() ||
        pageOrigin !== pane.faviconOrigin
      )
        return
      pane.notify({ icon: data })
    } catch {}
  })
}

// A Studio window displays at most one native view. Manual previews belong to
// the window. Controlled browser tabs belong to the chat and can be detached
// without reloading the page or interrupting an approved browser operation.
class PreviewPanes {
  panes = new Map()
  watching = new Map()
  browsers = new Map()

  forget(owner) {
    this.watching.delete(owner)
    this.close(owner)
  }
  close(owner) {
    const pane = this.panes.get(owner)
    if (!pane) return
    this.panes.delete(owner)
    clearTimeout(pane.timer)
    pane.inspector?.stop()
    if (pane.inspector) {
      pane.inspector.listening = false
      pane.inspector.clear()
    }
    if (pane.view) {
      if (!owner.isDestroyed()) owner.contentView.removeChildView(pane.view)
      const wc = pane.view.webContents
      if (wc && !wc.isDestroyed()) {
        if (!pane.thread) wc.close()
        else {
          pane.view.setVisible(false)
          wc.stopFindInPage('clearSelection')
          wc.setBackgroundThrottling(true)
        }
      }
    }
    if (!pane.thread) pane.server?.close()
    pane.owner = null
    pane.bounds = null
  }
  watch(owner, project, thread) {
    this.watching.set(owner, { project, thread })
    const pane = this.browsers.get(thread)
    if (pane && !pane.owner) this.offer(owner, pane)
  }
  canEmbed(thread) {
    for (const [owner, watching] of this.watching)
      if (!owner.isDestroyed() && owner.isVisible() && watching.thread === thread) return true
    return false
  }
  offer(owner, pane) {
    const watching = this.watching.get(owner)
    if (owner.isDestroyed() || watching?.project !== pane.project || watching.thread !== pane.thread) return
    const { project, thread, key, size, rotated, address } = pane
    owner.webContents.send('studio:event', {
      method: 'preview/browser',
      params: { project, thread, key, size, rotated, url: address, browser: true, automatic: false },
    })
    return true
  }
  bind(pane, owner) {
    this.close(owner)
    this.panes.set(owner, pane)
    pane.owner = owner
    pane.active = () => !!pane.owner && !pane.owner.isDestroyed() && this.panes.get(pane.owner) === pane
    pane.notify = (data) => {
      if (pane.active())
        pane.owner.webContents.send('studio:event', {
          method: 'preview/status',
          params: { project: pane.project, key: pane.key, ...data },
        })
    }
  }
  browser(tab, thread, project, url) {
    const view = tab.win
    const wc = view.webContents
    const pane = {
      thread,
      project,
      internet: tab.internet,
      key: randomUUID(),
      size: 'desktop',
      rotated: false,
      revision: 0,
      automatic: false,
      view,
      target: url.href,
      address: url.origin + url.pathname,
      active: () => false,
      notify: () => {},
    }
    const existing = [...this.panes.values()].find(
      (other) => other.project === project && other.server?.origin === url.origin
    )
    pane.server = existing?.server.retain()
    this.observe(pane, url, tab)
    wc.on('did-start-loading', () => pane.notify({ loading: true, error: '' }))
    wc.on('did-finish-load', () => {
      if (wc.getURL() === 'about:blank') return
      pane.loaded = true
      if (pane.active()) this.layout(pane.owner, pane)
      pane.notify({ loading: false })
    })
    pane.restoreViewport = () => {
      if (pane.active() && pane.bounds) return this.layout(pane.owner, pane)
      const viewport = pane.rotated ? [...sizes[pane.size]].reverse() : sizes[pane.size]
      const [width, height] = viewport
      view.setBounds({ x: 0, y: 0, width, height })
      fitDevice(wc, viewport, width, height)
    }
    pane.prepare = (device, show) => {
      if (wc.getBackgroundThrottling()) wc.setBackgroundThrottling(false)
      if (pane.inspector.session) pane.inspector.stop()
      if (device || !pane.ready) {
        pane.size = device || pane.size
        pane.rotated = false
        pane.ready = true
        pane.restoreViewport()
        pane.notify({ device: pane.size, rotated: false })
      }
      if (!show) return
      this.browsers.set(thread, pane)
      if (pane.active()) return this.offer(pane.owner, pane)
      for (const owner of this.watching.keys()) if (this.offer(owner, pane)) break
    }
    // Full Access has a turn-scoped network session. Only the visible local
    // route can continue in a fresh, origin-locked manual preview.
    pane.finish = () => {
      const location = URL.parse(wc.getURL())
      if (loopback(url) && pane.loaded && pane.active() && location?.origin === url.origin)
        pane.resume = {
          ...(pane.server
            ? { folder: pane.server.folder, route: location.pathname }
            : { url: location.origin + location.pathname }),
          size: pane.size,
          rotated: pane.rotated,
        }
    }
    wc.once('destroyed', () => {
      if (this.browsers.get(thread) === pane) this.browsers.delete(thread)
      if (pane.active()) {
        pane.notify({ closed: true, resume: pane.resume })
        this.close(pane.owner)
      }
      pane.server?.close()
    })
    return pane
  }
  attach(owner, project, key) {
    const selection = this.watching.get(owner)
    const pane = this.browsers.get(selection?.thread)
    if (!pane || pane.project !== project || pane.key !== key || (pane.owner && pane.owner !== owner))
      throw Error('This browser tab is no longer available.')
    if (pane.owner !== owner) {
      this.bind(pane, owner)
      pane.view.webContents.setBackgroundThrottling(false)
      owner.contentView.addChildView(pane.view)
    }
    pane.location()
    pane.notify({
      loading: !pane.loaded || pane.view.webContents.isLoadingMainFrame(),
      device: pane.size,
      rotated: pane.rotated,
    })
  }
  changed(project) {
    for (const pane of this.panes.values()) {
      if (pane.project !== project || !pane.ready || !pane.automatic) continue
      clearTimeout(pane.timer)
      pane.timer = setTimeout(() => {
        if (pane.automatic) this.load(pane)
      }, 350)
    }
  }
  closeProject(id) {
    for (const [owner, pane] of this.panes) if (pane.project === id) this.close(owner)
  }
  async open(owner, project, { key, folder, route, url, automatic, size }) {
    if (!Object.hasOwn(sizes, size)) throw Error('Unknown device.')
    const pane = { owner, project: project.id, key, size, automatic: automatic !== false, revision: 0 }
    this.bind(pane, owner)
    try {
      if (folder !== undefined) {
        const server = await hostSite(project, folder)
        if (!pane.active()) return server.close()
        pane.server = server
        const local = new URL(server.origin)
        if (route) local.pathname = route
        url = local.href
      }
      const target = browserURL(url, true)
      const { win: view } = createSurface(target, !loopback(target), false, true)
      pane.view = view
      pane.target = target.href
      const wc = view.webContents
      this.observe(pane, target)
      owner.contentView.addChildView(view)
      await wc.loadURL('about:blank')
      if (!pane.active()) return
      pane.ready = true
      this.layout(owner, pane)
      await this.load(pane)
    } catch (error) {
      if (!pane.active()) return
      this.close(owner)
      throw error
    }
  }
  observe(pane, target, tab) {
    const { view } = pane
    const wc = view.webContents
    view.setVisible(false)
    wc.setBackgroundThrottling(false)
    pane.inspector = new PreviewInspector(wc, target.origin, (data) => pane.notify(data), tab)
    pane.location = () => {
      const current = URL.parse(wc.getURL())
      if (!current || !['http:', 'https:'].includes(current.protocol)) return
      pane.target = current.href
      pane.address = current.origin + current.pathname
      const history = wc.navigationHistory
      const previous = history.canGoBack() && history.getEntryAtIndex(history.getActiveIndex() - 1)
      pane.notify({
        address: pane.address,
        back: !!previous && previous.url !== 'about:blank',
        forward: history.canGoForward(),
      })
    }
    observeFavicon(pane, wc)
    // A reload can replace the render widget even on the same origin. Reapply
    // the active view's policy so macOS can deliver input while Studio is covered.
    wc.on('dom-ready', () => {
      if (!pane.active()) return
      wc.setBackgroundThrottling(false)
      this.layout(pane.owner, pane)
    })
    wc.on('did-navigate', pane.location)
    wc.on('did-navigate-in-page', pane.location)
    wc.on('found-in-page', (_, result) => {
      if (result.requestId === pane.search)
        pane.notify({ found: result.matches, ordinal: result.activeMatchOrdinal })
    })
    wc.on('before-input-event', (event, input) => {
      if (!pane.active()) return
      const owner = pane.owner
      if (pane.inspector.session && input.type === 'keyDown' && input.key === 'Enter') {
        event.preventDefault()
        pane.inspector.accept()
        return
      }
      if (pane.inspector.session && input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        pane.inspector.stop()
        owner.webContents.focus()
        return
      }
      if (input.type === 'keyDown' && (input.meta || input.control) && input.code === 'KeyF') {
        event.preventDefault()
        owner.webContents.focus()
        pane.notify({ find: true })
      }
      if (input.type === 'keyDown' && (input.meta || input.control) && input.code === 'KeyR') {
        event.preventDefault()
        this.load(pane)
      }
    })
  }
  async load(pane) {
    const revision = ++pane.revision
    const current = () =>
      pane.active() && revision === pane.revision && !pane.view.webContents.isDestroyed()
    const wc = pane.view.webContents
    pane.notify({ loading: true, error: '' })
    // Server startup and hot restarts can take several seconds. Never
    // repeat page interactions, only navigation to the last local route.
    for (let i = 0; current(); i++) {
      try {
        await wc.loadURL(pane.target, { extraHeaders: 'Cache-Control: no-cache\n' })
        if (current()) {
          pane.loaded = true
          this.layout(pane.owner, pane)
          pane.notify({ loading: false })
        }
        return
      } catch (error) {
        if (!current()) return
        if (
          i >= 12 ||
          ![
            'ERR_CONNECTION_REFUSED',
            'ERR_CONNECTION_RESET',
            'ERR_EMPTY_RESPONSE',
            'ERR_CONNECTION_CLOSED',
          ].includes(error.code)
        ) {
          pane.notify({
            loading: false,
            error: 'Could not load the site. Check Terminal or choose another address.',
          })
          return
        }
        await delay(Math.min(1000, (i + 1) * 200))
      }
    }
  }
  layout(owner, pane) {
    if (!pane.ready) return
    const { view, bounds, size } = pane
    if (!bounds) return view.setVisible(false)
    const zoom = owner.webContents.getZoomFactor()
    const [w, h] = owner.getContentSize()
    const { x, y, width, height } = bounds
    if (
      ![x, y, width, height].every(Number.isFinite) ||
      width < 1 ||
      height < 1 ||
      x < 0 ||
      y < 0 ||
      (x + width) * zoom > w + 1 ||
      (y + height) * zoom > h + 1
    )
      return view.setVisible(false)
    const [dw, dh] = pane.rotated ? [...sizes[size]].reverse() : sizes[size]
    const fill = pane.fill && size === 'desktop' && !pane.rotated
    const scale = Math.min(1, (width * zoom) / dw, (height * zoom) / dh)
    const vw = fill ? Math.round(width * zoom) : Math.ceil(dw * scale)
    const vh = fill ? Math.round(height * zoom) : Math.ceil(dh * scale)
    view.setBorderRadius(Math.round((size === 'desktop' ? 6 : 12) * zoom))
    view.setBounds({
      x: Math.round((x + width / 2) * zoom - vw / 2),
      y: Math.round((y + height / 2) * zoom - vh / 2),
      width: vw,
      height: vh,
    })
    // Keep the desktop breakpoint in a narrow split, but use the full height for content.
    const desktopWidth = Math.max(dw, vw)
    const viewport = fill ? [desktopWidth, Math.round((vh * desktopWidth) / vw)] : [dw, dh]
    fitDevice(view.webContents, viewport, vw, vh)
    view.setVisible(!!pane.loaded)
  }
  control(owner, project, action, data) {
    if (action === 'watch') return this.watch(owner, project.id, data.thread)
    if (action === 'open') {
      if (data.browser) return this.attach(owner, project.id, data.key)
      return this.open(owner, project, data)
    }
    const pane = this.panes.get(owner)
    if (!pane || pane.project !== project.id || pane.key !== data.key) return
    if (action === 'dismiss' && this.browsers.get(pane.thread) === pane) this.browsers.delete(pane.thread)
    if (action === 'close' || action === 'dismiss') return this.close(owner)
    if (action === 'layout') {
      if (!Object.hasOwn(sizes, data.size)) throw Error('Unknown device.')
      pane.size = data.size
      pane.rotated = data.rotated === true
      pane.fill = data.fill === true
      pane.bounds = data.bounds
      if (!pane.bounds && pane.inspector?.session) pane.inspector.stop()
      pane.automatic = !pane.thread && data.automatic !== false
      return this.layout(owner, pane)
    }
    if (!pane.ready) return
    const wc = pane.view.webContents
    if (action === 'openExternal')
      return require('electron').shell.openExternal(browserURL(wc.getURL(), true).href)
    if (action === 'inspect') {
      if (data.enabled !== true) return pane.inspector.stop()
      if (!pane.loaded || !pane.view.getVisible())
        return pane.inspector.stop({ inspectError: 'Wait for the preview to load.' })
      return pane.inspector.pick()
    }
    if (action === 'acceptElement') return pane.inspector.accept()
    if (action === 'captureLogs') {
      pane.inspector.listening = data.enabled === true
      return pane.inspector.clear()
    }
    if (action === 'clearLogs') return pane.inspector.clear()
    if (action === 'frame') {
      if (!pane.loaded || !pane.view.getVisible() || pane.capturing) return
      pane.capturing = true
      // Viewport changes can briefly leave Chromium without a composited frame.
      const capture = async () => {
        for (let attempt = 0; attempt < 6; attempt++) {
          if (!pane.active() || !pane.view.getVisible()) return
          try {
            const frame = await wc.capturePage()
            if (!frame.isEmpty()) return frame
          } catch {}
          await delay(80)
        }
        throw Error('Preview is still rendering. Try capturing again.')
      }
      return capture()
        .then((image) => {
          if (!image || !pane.active() || !pane.view.getVisible()) return
          if (data.png) return image.toPNG()
          const { width, height } = image.getSize()
          const factor = Math.min(1, 1440 / Math.max(width, height))
          return image
            .resize({
              width: Math.max(1, Math.round(width * factor)),
              height: Math.max(1, Math.round(height * factor)),
            })
            .toJPEG(88)
        })
        .finally(() => {
          pane.capturing = false
        })
    }
    if (action === 'find') {
      if (!data.text) {
        wc.stopFindInPage('clearSelection')
        pane.search = null
        pane.notify({ found: 0, ordinal: 0 })
      } else if (typeof data.text === 'string' && data.text.length <= 250)
        pane.search = wc.findInPage(data.text, { forward: data.forward !== false, findNext: !!data.next })
      return
    }
    const history = wc.navigationHistory
    if (action === 'reload') return this.load(pane)
    if (action === 'back' || action === 'forward') {
      const index = history.getActiveIndex() + (action === 'back' ? -1 : 1)
      const entry = index >= 0 && index < history.length() && history.getEntryAtIndex(index)
      if (entry && entry.url !== 'about:blank') history.goToIndex(index)
    }
  }
}
module.exports = { PreviewPanes, observeFavicon }
