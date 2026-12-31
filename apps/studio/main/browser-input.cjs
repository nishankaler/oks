// OpenKey owns the browser and its in-process DevTools session. No debugging
// port, arbitrary script or CDP method is exposed to a model or web content.
// Adapted from T3 Code GuestInput and OpenCode browser snapshot / input dispatch.
// See licenses/T3-Code.txt and licenses/OpenCode.txt.
const { setTimeout: delay } = require('node:timers/promises')
const roles = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'listbox',
  'treeitem',
  'DisclosureTriangle',
  'togglebutton',
])
const browserActions = [
  'open',
  'tabs',
  'switch',
  'waitFor',
  'type',
  'drag',
  'hover',
  'inspect',
  'screenshot',
  'click',
  'fill',
  'submit',
  'key',
  'scroll',
  'resize',
  'reload',
  'back',
  'forward',
  'close',
]
let sequence = 0

// Only this fixed function runs in a separate Chromium world. All arguments
// are data, and the page never receives any Studio API or execution bridge.
function interact({ action, selector, x, y, text, direction, identity, labels }) {
  if (action === 'layout') {
    const controls = []
    const closedMenus = []
    const wrapped = []
    const clipped = []
    for (const el of document.querySelectorAll('a,button,summary,[role="button"]')) {
      if (controls.length >= 14) break
      const rect = el.getBoundingClientRect()
      if (
        !rect.width ||
        !rect.height ||
        rect.bottom <= 0 ||
        rect.top >= innerHeight ||
        el.closest('[inert]') ||
        getComputedStyle(el).visibility !== 'visible'
      )
        continue
      const name = (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 48)
      if (!name) continue
      controls.push([name, Math.round(rect.height)])
      // Compare only labels already visible in the original viewport. Never
      // open a disclosure or return new text from a collapsed menu.
      if (labels?.length && el.matches('details:not([open]) > summary') && el.closest('header,nav')) {
        const alsoContains = new Set()
        const items = el.parentElement.querySelectorAll('button,a')
        for (let i = 0; i < Math.min(32, items.length); i++) {
          const item = items[i]
          if (item.closest('[hidden],[inert],[aria-hidden="true"],summary')) continue
          const label = (item.getAttribute('aria-label') || item.textContent || '').trim()
          if (labels.includes(label)) alsoContains.add(label)
        }
        if (alsoContains.size) closedMenus.push({ name, alsoContains: [...alsoContains] })
      }
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth) clipped.push(name)
      // Measure actual text rows. Fixed heights and inline icons make the
      // outer control height an unreliable indication that a label fits.
      const range = document.createRange()
      const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let top = Infinity
      let bottom = -Infinity
      let height = 0
      for (let i = 0; i < 32 && nodes.nextNode(); i++) {
        if (!nodes.currentNode.data.trim()) continue
        range.selectNodeContents(nodes.currentNode)
        for (const part of range.getClientRects()) {
          if (!part.width || !part.height) continue
          top = Math.min(top, part.top)
          bottom = Math.max(bottom, part.bottom)
          height = Math.max(height, part.height)
        }
      }
      if (height && bottom - top > height * 1.5) wrapped.push(name)
    }
    return {
      width: innerWidth,
      overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      controls,
      ...(closedMenus.length && { closedMenus }),
      wrapped,
      clipped,
    }
  }
  if (action === 'page')
    return {
      title: document.title,
      url: location.href,
      viewport: [innerWidth, innerHeight],
      overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      text: document.body?.innerText.slice(0, 5500) || '',
    }
  if (action === 'scroll') {
    window.scrollBy(0, innerHeight * (direction === 'up' ? -0.8 : 0.8))
    return
  }
  let el =
    this instanceof Element
      ? this
      : selector
        ? document.querySelector(selector)
        : Number.isInteger(x) && Number.isInteger(y)
          ? document.elementFromPoint(x, y)
          : action === 'key' || action === 'type'
            ? document.activeElement
            : null
  if (el instanceof SVGElement) el = el.closest('button,a,[role=button]') || el
  const forbidden = 'input[type=password],input[type=file],input[type=hidden],iframe,frame,[inert]'
  const visible =
    el &&
    el.isConnected &&
    el.ownerDocument === document &&
    !el.closest(forbidden) &&
    !el.closest('label')?.control?.matches(forbidden) &&
    el.getClientRects().length &&
    getComputedStyle(el).visibility === 'visible'
  if (action === 'waitFor') return Boolean(visible)
  if (!visible) {
    if (action === 'describe') return null
    throw Error('Choose a visible, non-protected control. Inspect the page again.')
  }
  const name = (
    el.getAttribute('aria-label') ||
    el.labels?.[0]?.innerText ||
    el.innerText ||
    el.placeholder ||
    el.name ||
    el.title ||
    ''
  )
    .trim()
    .slice(0, 100)
  const signature = JSON.stringify([el.localName, el.type, el.id, el.getAttribute('role'), name, el.href])
  if (action === 'describe') {
    const parts = []
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (node.id) {
        parts.unshift('#' + CSS.escape(node.id))
        break
      }
      if (!node.parentElement) break
      const i = Array.prototype.indexOf.call(node.parentElement.children, node)
      parts.unshift(node.localName + ':nth-child(' + (i + 1) + ')')
    }
    const css = parts.join(' > ')
    return {
      selector: css && document.querySelector(css) === el ? css : undefined,
      name,
      role: el.getAttribute('role') || el.type || el.localName,
      disabled: el.matches(':disabled,[aria-disabled=true]') || undefined,
      signature,
    }
  }
  if (identity && identity !== signature) throw Error('Control changed. Inspect the page again.')
  if (el.matches(':disabled,[aria-disabled=true]')) throw Error('The control is disabled.')
  if (action === 'submit') {
    const form = el.closest('form')
    if (!form || form.querySelector('input[type=password],input[type=file]'))
      throw Error('Select an ordinary form. Handle sign-in and uploads manually.')
    form.requestSubmit()
    return
  }
  if (action === 'fill' || action === 'type' || action === 'key') {
    if (
      action !== 'key' &&
      (!el.matches('input,textarea,select,[contenteditable=true],[contenteditable=""]') ||
        el.readOnly ||
        typeof text !== 'string')
    )
      throw Error('Select an editable control and provide text.')
    if (document.activeElement !== el) el.focus()
    if (document.activeElement !== el || el.matches(forbidden)) throw Error('Cannot focus that control.')
    if (action === 'fill') {
      if (el.isContentEditable) el.textContent = text
      else el.value = text
      for (const event of ['input', 'change']) el.dispatchEvent(new Event(event, { bubbles: true }))
    }
    return
  }
  if (selector || identity) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  // A wrapped inline link has one rectangle per line. The midpoint of its
  // combined bounds can be empty space or even belong to a different link.
  const root = el.getRootNode()
  for (const rect of el.getClientRects()) {
    const left = Math.max(0, rect.left),
      right = Math.min(innerWidth, rect.right)
    const top = Math.max(0, rect.top),
      bottom = Math.min(innerHeight, rect.bottom)
    if (left >= right || top >= bottom) continue
    const px = x ?? (left + right) / 2
    const py = y ?? (top + bottom) / 2
    const hit = root.elementFromPoint(px, py)
    if (!hit || !el.contains(hit) || hit.closest(forbidden)) continue
    const link = el.closest('a[href]')
    if (action === 'click' && link?.target === '_blank') link.target = '_self'
    return { x: px, y: py }
  }
  throw Error('Control is covered. Inspect the page again.')
}

class BrowserInput {
  static scales = new WeakMap()
  constructor(wc) {
    this.wc = wc
    this.refs = new Map()
    this.sessions = new Map()
    this.debug = wc.debugger
    this.debug.attach('1.3')
    const attach = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }
    this.debug.on('message', (_event, method, params) => {
      if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe') {
        this.sessions.set(params.sessionId, params.targetInfo.targetId)
        this.send('Target.setAutoAttach', attach, params.sessionId).catch(() => {})
      } else if (method === 'Target.detachedFromTarget') this.sessions.delete(params.sessionId)
    })
    this.ready = this.send('Target.setAutoAttach', attach).then(
      () => true,
      () => false
    )
    wc.on('did-start-navigation', () => this.refs.clear())
    wc.once('destroyed', () => {
      this.refs.clear()
      this.sessions.clear()
    })
  }
  send(method, params = {}, session) {
    return this.debug.sendCommand(method, params, session)
  }
  // One isolated execution context per document, including frames hosted by
  // another Chromium renderer. A replaced document invalidates the context.
  async frames() {
    await this.ready
    const frames = []
    for (const session of [undefined, ...this.sessions.keys()]) {
      const tree = await this.send('Page.getFrameTree', {}, session).catch(() => null)
      if (!tree) continue
      const visit = async ({ frame, childFrames }, root) => {
        const world = await this.send(
          'Page.createIsolatedWorld',
          {
            frameId: frame.id,
            worldName: 'openkey-browser-controls',
          },
          session
        ).catch(() => null)
        if (world)
          frames.push({
            session,
            id: frame.id,
            root,
            context: world.executionContextId,
            origin: frame.securityOrigin,
            url: frame.url,
          })
        if (frames.length < 24)
          for (const child of childFrames || []) {
            if (frames.length >= 24) break
            await visit(child, false)
          }
      }
      await visit(tree.frameTree, true)
      if (frames.length >= 24) break
    }
    if (!frames[0]?.root || frames[0].session) throw Error('Page changed. Inspect it again.')
    return frames
  }
  async call(frame, op, backendNodeId) {
    const { session, context } = frame
    let objectId
    if (backendNodeId) {
      const response = await this.send(
        'DOM.resolveNode',
        { backendNodeId, executionContextId: context },
        session
      ).catch(() => null)
      objectId = response?.object?.objectId
      if (!objectId) throw Error('Control changed. Inspect the page again.')
    }
    try {
      const { result, exceptionDetails } = await this.send(
        'Runtime.callFunctionOn',
        {
          ...(objectId ? { objectId } : { executionContextId: context }),
          functionDeclaration: interact.toString(),
          arguments: [{ value: op }],
          returnByValue: true,
        },
        session
      )
      if (exceptionDetails)
        throw Error((result.description || 'Page changed. Inspect it again.').split('\n')[0])
      return result.value
    } finally {
      if (objectId) await this.send('Runtime.releaseObject', { objectId }, session).catch(() => {})
    }
  }
  async inspect(signal) {
    this.refs.clear()
    const frames = await this.frames()
    const page = await this.call(frames[0], { action: 'page' })
    const controls = []
    for (const frame of frames) {
      signal.throwIfAborted()
      const tree = await this.send(
        'Accessibility.getFullAXTree',
        { frameId: frame.id, depth: 24 },
        frame.session
      ).catch(() => null)
      if (!tree) continue
      const nodes = tree.nodes.filter((n) => !n.ignored && roles.has(n.role?.value) && n.backendDOMNodeId)
      const rows = await Promise.all(
        nodes.slice(0, Math.min(60 - controls.length, frames.length > 1 ? 32 : 60)).map(async (node) => {
          const id = node.backendDOMNodeId
          const info = await this.call(frame, { action: 'describe' }, id).catch(() => null)
          if (!info) return
          const { signature, ...row } = info
          row.name = String(node.name?.value || row.name).slice(0, 100)
          row.accessibilityRole = node.role.value
          if (frame !== frames[0]) {
            row.frame = frame.origin
            delete row.selector
          }
          return { row, signature, id, frame }
        })
      )
      for (const entry of rows)
        if (entry) {
          const ref = '@e' + ++sequence
          controls.push({ ref, ...entry.row })
          this.refs.set(ref, entry)
        }
      if (controls.length >= 60) break
    }
    return { ...page, controls }
  }
  // Event coordinates are relative to the render process root. Out-of-process
  // frames receive their own input, same-process subframes need an offset.
  async point(frame, point) {
    if (frame.root) return point
    const owner = await this.send('DOM.getFrameOwner', { frameId: frame.id }, frame.session)
    const { model } = await this.send(
      'DOM.getBoxModel',
      { backendNodeId: owner.backendNodeId },
      frame.session
    )
    return { x: point.x + model.content[0], y: point.y + model.content[1] }
  }
  async perform(op, signal) {
    const { action, ref, selector, x, y } = op
    if (ref !== undefined && (selector !== undefined || x !== undefined || y !== undefined))
      throw Error('Choose a ref or a selector or coordinates.')
    const target = this.refs.get(ref)
    if (ref !== undefined && !target) throw Error('Stale control ref. Inspect the page again.')
    const frame = target?.frame || (await this.frames())[0]
    const run = () =>
      this.call(
        frame,
        { action, selector, x, y, text: op.text, direction: op.direction, identity: target?.signature },
        target?.id
      )
    if (action === 'waitFor') {
      if (!selector) throw Error('Choose a selector to wait for.')
      const end = Date.now() + 5000
      while (!(await run())) {
        if (Date.now() >= end) throw Error('Control did not appear.')
        await delay(100, undefined, { signal })
      }
      return
    }
    if (
      ['click', 'hover', 'drag'].includes(action) &&
      !selector &&
      !target &&
      (!Number.isInteger(x) || !Number.isInteger(y))
    )
      throw Error('Choose a ref, selector or point.')
    if (selector && (x !== undefined || y !== undefined)) throw Error('Choose a selector or a point.')
    const start = await run()
    signal.throwIfAborted()
    if (action === 'type') {
      await this.send('Input.insertText', { text: op.text }, frame.session)
    } else if (action === 'key') {
      const keys = [
        'Enter',
        'Tab',
        'Escape',
        'Space',
        'Backspace',
        'Delete',
        'Up',
        'Down',
        'Left',
        'Right',
        'Home',
        'End',
        'PageUp',
        'PageDown',
      ]
      const keyCode = keys.find((k) => k.toLowerCase() === String(op.key).toLowerCase())
      if (!keyCode) throw Error('Choose a browser navigation key.')
      // Dispatch to the isolated guest even when the window is inactive. The
      // top frame and child frames use the same acknowledged input path.
      const character = keyCode === 'Enter' ? '\r' : keyCode === 'Space' ? ' ' : ''
      const virtual = {
        Enter: 13,
        Tab: 9,
        Escape: 27,
        Space: 32,
        Backspace: 8,
        Delete: 46,
        Up: 38,
        Down: 40,
        Left: 37,
        Right: 39,
        Home: 36,
        End: 35,
        PageUp: 33,
        PageDown: 34,
      }
      const code = ['Up', 'Down', 'Left', 'Right'].includes(keyCode) ? 'Arrow' + keyCode : keyCode
      const key = { key: code === 'Space' ? ' ' : code, code, windowsVirtualKeyCode: virtual[keyCode] }
      await this.send('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: character }, frame.session)
      await this.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' }, frame.session)
    } else if (['click', 'hover', 'drag'].includes(action)) {
      let point = await this.point(frame, start)
      let end
      if (action === 'drag') {
        if (!Number.isInteger(op.toX) || !Number.isInteger(op.toY) || (target && !frame.root))
          throw Error('Drag between two viewport points.')
        end = await this.call(frame, { action: 'hover', x: op.toX, y: op.toY })
      }
      // Hit testing above uses page CSS pixels. Chromium dispatches protocol
      // input in the native surface's coordinates after device emulation.
      const mouse = (type, extra = {}) => {
        const scale = BrowserInput.scales.get(this.wc) ?? 1
        return this.send(
          'Input.dispatchMouseEvent',
          { type, x: point.x * scale, y: point.y * scale, ...extra },
          frame.session
        )
      }
      await mouse('mouseMoved')
      if (action === 'hover') return
      const count = op.count ?? 1
      if (![1, 2].includes(count)) throw Error('Choose one or two clicks.')
      for (let i = 1; i <= count; i++) {
        signal.throwIfAborted()
        // Recheck identity after hover handlers have had a chance to redraw.
        const hit = await this.point(frame, await run())
        if (hit.x !== point.x || hit.y !== point.y) throw Error('Control moved. Inspect the page again.')
        await mouse('mousePressed', { button: 'left', buttons: 1, clickCount: i })
        try {
          if (end)
            for (let step = 1; step <= 12; step++) {
              await delay(14, undefined, { signal })
              point = {
                x: start.x + ((end.x - start.x) * step) / 12,
                y: start.y + ((end.y - start.y) * step) / 12,
              }
              await mouse('mouseMoved', { button: 'left', buttons: 1 })
            }
        } finally {
          await mouse('mouseReleased', { button: 'left', clickCount: i })
        }
      }
    }
  }
}
module.exports = { BrowserInput, browserActions }
