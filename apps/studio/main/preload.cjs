const { contextBridge, ipcRenderer } = require('electron')

ipcRenderer.on('studio:fullscreen', (_, active) => {
  document.documentElement.toggleAttribute('data-fullscreen', active)
})
ipcRenderer.on('studio:screen-locked', (_, locked) => {
  if (document.documentElement.hasAttribute('data-screen-locked') === locked) return
  document.documentElement.toggleAttribute('data-screen-locked', locked)
  document.dispatchEvent(new Event('studio:lockchange'))
})

// Permission changes require a continuous, trusted hold on the context ring.
// Only its synchronous event can request a grant through the bridge.
const accessHoldMs = 1500
const limitlessHoldMs = 2000
let confirmed = false
let holdingEnter = false
let completedEnter = false
const holdTarget = (event) =>
  event.target.closest?.(
    '.contextRingButton[data-full-hold]:not([aria-disabled="true"]), .contextRingButton[data-limitless-hold]:not([aria-disabled="true"])'
  )

function hold(event) {
  const keyboard = event.type === 'keydown'
  if (keyboard && !['Enter', ' '].includes(event.key)) return
  if (keyboard && event.repeat && holdingEnter) {
    // The composer may regain focus before the key comes up.
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  const target = holdTarget(event)
  if (!target || !event.isTrusted || event.isComposing || event.repeat || target.matches(':disabled'))
    return
  if (!keyboard && (!event.isPrimary || event.button !== 0)) return
  const limitless = target.hasAttribute('data-limitless-hold')
  if (!limitless && !target.hasAttribute('data-full-hold')) return
  if (target.hasAttribute('data-holding') || target.hasAttribute('data-limitless-holding')) return
  const retainKeyboardFocus = keyboard && document.activeElement === target
  if (keyboard) holdingEnter = true
  const controller = new AbortController()
  const listen = { signal: controller.signal, capture: true }
  const cancel = () => {
    clearTimeout(timer)
    controller.abort()
    target.removeAttribute('data-holding')
    target.removeAttribute('data-limitless-holding')
  }
  const timer = setTimeout(() => {
    cancel()
    if (!target.isConnected || target.matches(':disabled, [aria-disabled="true"]')) return
    if (keyboard) completedEnter = true
    confirmed = true
    try {
      target.dispatchEvent(new Event(limitless ? 'studio:limitless-hold' : 'studio:full-hold', { bubbles: true }))
    } finally {
      confirmed = false
    }
    if (retainKeyboardFocus) {
      setTimeout(() => {
        requestAnimationFrame(() => {
          const current = target.isConnected
            ? target
            : document.querySelector('.contextRingButton[data-limitless-hold], .contextRingButton[data-full-hold]') ||
              document.querySelector('.contextRingButton')
          current?.focus({ preventScroll: true })
        })
      }, 50)
    }
  }, limitless ? limitlessHoldMs : accessHoldMs)
  target.setAttribute(limitless ? 'data-limitless-holding' : 'data-holding', '')
  if (!keyboard) {
    try {
      target.setPointerCapture(event.pointerId)
    } catch {}
  }
  window.addEventListener('blur', cancel, { signal: controller.signal })
  target.addEventListener('blur', cancel, listen)
  document.addEventListener('visibilitychange', cancel, listen)
  document.addEventListener('studio:lockchange', cancel, listen)
  window.addEventListener(
    'keydown',
    (e) => {
      if (!e.repeat) cancel()
    },
    listen
  )
  if (keyboard) {
    window.addEventListener('keyup', cancel, listen)
    window.addEventListener('pointerdown', cancel, listen)
  } else {
    window.addEventListener('pointerup', cancel, listen)
    window.addEventListener('pointercancel', cancel, listen)
    window.addEventListener(
      'pointermove',
      (e) => {
        if (
          e.pointerId === event.pointerId &&
          Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) > 40
        )
          cancel()
      },
      listen
    )
  }
}
window.addEventListener('pointerdown', hold, true)
window.addEventListener('keydown', hold, true)
window.addEventListener(
  'keyup',
  (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      holdingEnter = false
      if (completedEnter) {
        event.preventDefault()
        completedEnter = false
      }
    }
  },
  true
)

contextBridge.exposeInMainWorld('studio', {
  platform: process.platform,
  accessHoldMs,
  async call(name, ...args) {
    if (typeof name !== 'string') throw Error('Unknown operation')
    if (
      name === 'setGeminiProject' &&
      (args.length !== 1 ||
        typeof args[0] !== 'string' ||
        !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(args[0]))
    )
      throw Error('Enter a valid Google Cloud project ID.')
    if (name === 'enableFullAccess') {
      if (!confirmed) return false
      confirmed = false
    }
    const { value, error, code } = await ipcRenderer.invoke('studio:invoke', name, args)
    if (error) {
      const failure = Error(error)
      if (typeof code === 'string') failure.code = code
      throw failure
    }
    return value
  },
  temporaryProgress(id, callback) {
    const receive = (_, request, delta) => {
      if (id === request && typeof delta === 'string') callback(delta)
    }
    ipcRenderer.on('studio:temporary-progress', receive)
    return () => ipcRenderer.removeListener('studio:temporary-progress', receive)
  },
  terminal(fn) {
    const onEvent = (_, data) => fn(data)
    ipcRenderer.on('studio:terminal', onEvent)
    return () => ipcRenderer.removeListener('studio:terminal', onEvent)
  },
  accountProgress(fn) {
    const onProgress = (_, data) => fn(data)
    ipcRenderer.on('studio:account-progress', onProgress)
    return () => ipcRenderer.removeListener('studio:account-progress', onProgress)
  },
  listen(fn) {
    const onEvent = (_, data) => fn(data)
    ipcRenderer.on('studio:event', onEvent)
    return () => ipcRenderer.removeListener('studio:event', onEvent)
  },
})
