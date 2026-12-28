const { createSurface, fitDevice, sizes, localURL } = require('./control.cjs')
const { hostSite } = require('./site-files.cjs')
const { PreviewInspector } = require('./preview-inspect.cjs')
const { setTimeout: delay } = require('node:timers/promises')

// One native view per Studio window. The site never runs inside the trusted
// renderer. A new target gets a fresh session and closes its predecessor.
class PreviewPanes {
  panes = new Map()
  close(owner) {
    const pane = this.panes.get(owner)
    if (!pane) return
    this.panes.delete(owner)
    clearTimeout(pane.timer)
    pane.inspector?.stop()
    pane.inspector?.clear()
    pane.server?.close()
    if (pane.view) {
      if (!owner.isDestroyed()) owner.contentView.removeChildView(pane.view)
      if (!pane.view.webContents.isDestroyed()) pane.view.webContents.close()
    }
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
  async open(owner, project, { key, folder, url, automatic, size }) {
    this.close(owner)
    if (!Object.hasOwn(sizes, size)) throw Error('Unknown device.')
    const pane = { owner, project: project.id, key, size, automatic: automatic !== false, revision: 0 }
    this.panes.set(owner, pane)
    pane.active = () => !owner.isDestroyed() && this.panes.get(owner) === pane
    pane.notify = (data) => {
      if (pane.active())
        owner.webContents.send('studio:event', {
          method: 'preview/status',
          params: { project: project.id, key, ...data },
        })
    }
    try {
      if (folder !== undefined) {
        const server = await hostSite(project, folder)
        if (!pane.active()) return server.close()
        pane.server = server
        url = server.origin
      }
      const target = localURL(url)
      const { win: view } = createSurface(target, false, false, true)
      pane.view = view
      pane.target = target.href
      const wc = view.webContents
      view.setVisible(false)
      owner.contentView.addChildView(view)
      wc.setBackgroundThrottling(false)
      pane.inspector = new PreviewInspector(wc, target.origin, pane.notify)
      const navigated = () => {
        const current = URL.parse(wc.getURL())
        if (current?.origin !== target.origin) return
        pane.target = current.href
        pane.notify({
          address: current.origin + current.pathname,
          back: wc.navigationHistory.canGoBack(),
          forward: wc.navigationHistory.canGoForward(),
        })
      }
      // A cross-site navigation can replace the initial about:blank renderer.
      wc.on('dom-ready', () => {
        if (pane.active()) this.layout(owner, pane)
      })
      wc.on('did-navigate', navigated)
      wc.on('did-navigate-in-page', navigated)
      wc.on('found-in-page', (_, result) => {
        if (result.requestId === pane.search)
          pane.notify({ found: result.matches, ordinal: result.activeMatchOrdinal })
      })
      wc.on('before-input-event', (event, input) => {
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
    const scale = Math.min(1, (width * zoom) / dw, (height * zoom) / dh)
    const vw = Math.ceil(dw * scale),
      vh = Math.ceil(dh * scale)
    view.setBounds({
      x: Math.round((x + width / 2) * zoom - vw / 2),
      y: Math.round((y + height / 2) * zoom - vh / 2),
      width: vw,
      height: vh,
    })
    fitDevice(view.webContents, size, vw, vh, pane.rotated)
    view.setVisible(!!pane.loaded)
  }
  control(owner, project, action, data) {
    if (action === 'open') return this.open(owner, project, data)
    const pane = this.panes.get(owner)
    if (!pane || pane.project !== project.id || pane.key !== data.key) return
    if (action === 'close') return this.close(owner)
    if (action === 'layout') {
      if (!Object.hasOwn(sizes, data.size)) throw Error('Unknown device.')
      pane.size = data.size
      pane.rotated = data.rotated === true
      pane.bounds = data.bounds
      if (!pane.bounds && pane.inspector?.session) pane.inspector.stop()
      pane.automatic = data.automatic !== false
      return this.layout(owner, pane)
    }
    if (!pane.ready) return
    const wc = pane.view.webContents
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
    if (action === 'back' && history.canGoBack()) history.goBack()
    if (action === 'forward' && history.canGoForward()) history.goForward()
  }
}
module.exports = { PreviewPanes }
