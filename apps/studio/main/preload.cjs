const { contextBridge, ipcRenderer } = require('electron')

ipcRenderer.on('studio:fullscreen', (_, active) => {
  document.documentElement.toggleAttribute('data-fullscreen', active)
})
ipcRenderer.on('studio:screen-locked', (_, locked) => {
  if (document.documentElement.hasAttribute('data-screen-locked') === locked) return
  document.documentElement.toggleAttribute('data-screen-locked', locked)
  document.dispatchEvent(new Event('studio:lockchange'))
})

// Full Access requires one continuous, trusted hold on the context ring.
// Only its synchronous event can request a grant through the bridge.
const accessHoldMs = 1500
const limitlessHoldMs = 2000
let confirmed = false
let holdingEnter = false
let completedEnter = false
let lastRelease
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
  const double =
    lastRelease?.target === target && performance.now() - lastRelease.time <= 350
  if (double && !target.hasAttribute('data-limitless-hold')) return
  const limitless = double
  if (limitless ? !target.hasAttribute('data-limitless-hold') : !target.hasAttribute('data-full-hold'))
    return
  if (target.hasAttribute('data-holding') || target.hasAttribute('data-limitless-holding')) return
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
  }, limitless ? limitlessHoldMs : accessHoldMs)
  target.setAttribute(limitless ? 'data-limitless-holding' : 'data-holding', '')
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
          Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) > 6
        )
          cancel()
      },
      listen
    )
    target.addEventListener('pointerleave', cancel, listen)
  }
}
window.addEventListener('pointerdown', hold, true)
window.addEventListener('keydown', hold, true)
window.addEventListener(
  'pointerup',
  (event) => {
    const target = holdTarget(event)
    if (target) lastRelease = { target, time: performance.now() }
  },
  true
)
window.addEventListener(
  'keyup',
  (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      const target = holdTarget(event)
      if (target) lastRelease = { target, time: performance.now() }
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
    if (name === 'enableFullAccess') {
      if (!confirmed) return false
      confirmed = false
    }
    const { value, error } = await ipcRenderer.invoke('studio:invoke', name, args)
    if (error) throw Error(error)
    return value
  },
  terminal(fn) {
    const onEvent = (_, data) => fn(data)
    ipcRenderer.on('studio:terminal', onEvent)
    return () => ipcRenderer.removeListener('studio:terminal', onEvent)
  },
  listen(fn) {
    const onEvent = (_, data) => fn(data)
    ipcRenderer.on('studio:event', onEvent)
    return () => ipcRenderer.removeListener('studio:event', onEvent)
  },
})
