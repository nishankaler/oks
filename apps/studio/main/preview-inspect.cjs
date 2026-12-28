const { redact } = require('./stream.cjs')

// Keep only a short, single-line excerpt. Page output is untrusted and may
// contain arbitrary private data even after removing common credentials.
function consoleEntry({ message, level, sourceId, lineNumber }, origin) {
  const clean = redact(String(message).slice(0, 2048))
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/(?:https?|wss?|file):\/\/\S+/gi, '[URL]')
    .replace(
      /(?:authorization|bearer|cookie|password|passwd|secret|token|api[-_ ]?key|private[-_ ]?key).*/i,
      '[hidden]'
    )
    .replace(/[A-Za-z0-9_-]{28,}/g, '[hidden]')
    .replace(/\?[\w.-]+=\S*/g, '?[hidden]')
    .replace(/[\w.+-]+@[\w.-]+\.\w+/g, '[email]')
    .trim()
  const url = URL.parse(String(sourceId).slice(0, 1024))
  const file = url?.origin === origin ? url.pathname.split('/').at(-1) : ''
  return {
    message: clean.length > 360 ? clean.slice(0, 359) + '…' : clean,
    level: ['error', 'warning', 'debug'].includes(level) ? level : 'info',
    source: /^[a-z][\w.-]{0,32}\.(?:jsx?|tsx?|html?|mjs|css)$/i.test(file)
      ? file + (Number.isSafeInteger(lineNumber) && lineNumber > 0 ? ':' + lineNumber : '')
      : '',
  }
}

// This fixed, read-only function runs in an isolated world in the main
// document. Never serialize HTML, text, form values, URLs or arbitrary attributes.
function describe(origin) {
  const el = this instanceof Element ? this : this.parentElement
  if (
    location.origin !== origin ||
    !el?.isConnected ||
    el.getRootNode() !== document ||
    el.closest('input, textarea, select, option, iframe, frame, [contenteditable], [role="textbox"]')
  )
    return null

  const parts = []
  for (let node = el; node && parts.length < 16; node = node.parentElement) {
    if (
      /^[a-z][a-z0-9_-]{0,23}$/i.test(node.id) &&
      !/password|secret|token|key|\d{6}/i.test(node.id) &&
      document.querySelectorAll('#' + node.id).length === 1
    ) {
      parts.unshift('#' + node.id)
      break
    }
    const tag = /^[a-z][\w-]{0,30}$/i.test(node.localName) ? node.localName : '*'
    const index = node.parentElement
      ? Array.prototype.indexOf.call(node.parentElement.children, node) + 1
      : 0
    parts.unshift(tag + (index ? ':nth-child(' + index + ')' : ''))
  }
  const selector = parts.join(' > ')
  if (document.querySelectorAll(selector).length !== 1 || document.querySelector(selector) !== el)
    return null

  const style = getComputedStyle(el)
  const styles = {}
  for (const prop of [
    'display',
    'position',
    'color',
    'background-color',
    'font-size',
    'font-weight',
    'line-height',
    'padding',
    'margin',
    'gap',
    'border-radius',
  ]) {
    const value = style.getPropertyValue(prop)
    if (value && value.length < 100 && !value.includes('url(')) styles[prop] = value
  }
  const rect = el.getBoundingClientRect()
  return {
    selector,
    box: [rect.x, rect.y, rect.width, rect.height].map(Math.round),
    viewport: [innerWidth, innerHeight],
    styles,
  }
}

class PreviewInspector {
  rows = []
  serial = 0
  constructor(wc, origin, notify, tab) {
    this.tab = tab
    this.wc = wc
    this.origin = origin
    this.notify = notify
    wc.on('did-start-navigation', ({ isMainFrame }) => {
      if (!isMainFrame) return
      this.stop()
      this.clear()
    })
    wc.on('console-message', (event) => {
      if (!this.listening || event.frame !== wc.mainFrame || !this.local()) return
      const entry = consoleEntry(event, origin)
      if (!entry.message) return
      this.rows.push({ ...entry, id: ++this.serial })
      if (this.rows.length > 40) this.rows.shift()
      // A busy dev server should not trigger a renderer update for every line.
      this.timer ??= setTimeout(() => {
        this.timer = null
        this.notify({ consoleRows: this.rows })
      }, 150)
    })
    // Electron delivers pointer input before dispatching it into the site.
    // The embedded view can publish hover IDs without firing Chromium's
    // inspectNodeRequested. Consume the click here so it never activates a link.
    wc.on('before-mouse-event', (event, mouse) => {
      const session = this.session
      if (!session) return
      if (mouse.type === 'mouseLeave') session.hovered = null
      if (mouse.type !== 'mouseDown' && mouse.type !== 'mouseUp') return
      event.preventDefault()
      if (mouse.type === 'mouseDown') session.pressed = mouse.button === 'left'
      else if (session.pressed) {
        session.pressed = false
        this.accept()
      }
    })
    wc.once('destroyed', () => {
      clearTimeout(this.timer)
      this.session = null
    })
  }
  local() {
    return !this.wc.isDestroyed() && URL.parse(this.wc.getURL())?.origin === this.origin
  }
  clear() {
    clearTimeout(this.timer)
    this.timer = null
    this.rows = []
    this.notify({ consoleRows: [], consoleListening: !!this.listening })
  }
  stop(result = {}) {
    const session = this.session
    this.session = null
    if (session) {
      const { debug, onMessage, onDetach } = session
      debug.off('message', onMessage)
      debug.off('detach', onDetach)
      if (!this.wc.isDestroyed() && debug.isAttached()) {
        if (!session.shared) debug.detach()
        else {
          session.send('Overlay.setInspectMode', { mode: 'none' }).catch(() => {})
          session.send('Overlay.disable').catch(() => {})
        }
      }
    }
    this.notify({ inspecting: false, element: null, inspectError: '', ...result })
  }
  async read(session, node) {
    if (this.session !== session || session.reading) return
    session.reading = true
    const { send } = session
    try {
      const { frameTree } = await send('Page.getFrameTree')
      if (this.session !== session) return
      if (!this.local()) return this.stop()
      const { executionContextId } = await send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: 'studio-preview-inspector',
      })
      if (this.session !== session) return
      const { object } = await send('DOM.resolveNode', { ...node, executionContextId })
      if (this.session !== session) return
      if (!object.objectId) throw Error('Selection changed.')
      const { result, exceptionDetails } = await send('Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: describe.toString(),
        arguments: [{ value: this.origin }],
        returnByValue: true,
      })
      if (this.session !== session) return
      if (exceptionDetails || !result.value || !this.local()) throw Error('Unavailable element.')
      this.stop({ element: result.value })
    } catch {
      if (this.session === session)
        this.stop({ inspectError: 'Choose a page element outside editable fields and frames.' })
    }
  }
  accept() {
    const session = this.session
    if (session?.hovered) return this.read(session, { nodeId: session.hovered })
  }
  async pick() {
    if (this.session) return
    const debug = this.wc.debugger
    const unavailable = () => this.stop({ inspectError: 'Could not inspect this page. Try reloading it.' })
    // BrowserInput owns the debugger on a chat tab. Borrow only the overlay
    // and never detach the agent's session when the user finishes picking.
    const shared = this.tab?.input?.debug === debug && debug.isAttached()
    if (!this.local() || (debug.isAttached() && !shared)) return unavailable()
    const send = (method, args = {}) => debug.sendCommand(method, args)
    const session = {
      debug,
      shared,
      onDetach: unavailable,
      send,
      onMessage: (_, method, params) => {
        if (this.session !== session || session.reading) return
        if (method === 'Overlay.inspectModeCanceled') return this.stop()
        if (method === 'Overlay.nodeHighlightRequested') session.hovered = params.nodeId
        if (method === 'Overlay.inspectNodeRequested')
          this.read(session, { backendNodeId: params.backendNodeId })
      },
    }
    try {
      // Chromium draws and handles the hover overlay. The preview page gets no
      // Studio API, injected nodes, event handlers or access to debugger commands.
      if (!shared) debug.attach('1.3')
    } catch {
      return unavailable()
    }
    try {
      this.session = session
      debug.on('message', session.onMessage)
      debug.on('detach', session.onDetach)
      await send('DOM.enable')
      if (this.session !== session) return
      // Establish the document root so Chromium can publish hover node IDs.
      await send('DOM.getDocument', { depth: 0 })
      if (this.session !== session) return
      await send('Overlay.enable')
      if (this.session !== session) return
      await send('Overlay.setInspectMode', {
        mode: 'searchForNode',
        highlightConfig: {
          showInfo: true,
          showAccessibilityInfo: false,
          contentColor: { r: 57, g: 144, b: 250, a: 0.28 },
          paddingColor: { r: 75, g: 194, b: 151, a: 0.3 },
          marginColor: { r: 251, g: 182, b: 87, a: 0.3 },
        },
      })
      if (this.session === session) this.notify({ inspecting: true, element: null, inspectError: '' })
    } catch {
      if (this.session === session) unavailable()
    }
  }
}

module.exports = { PreviewInspector, consoleEntry }
