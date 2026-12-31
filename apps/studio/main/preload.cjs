const { contextBridge, ipcRenderer } = require('electron')

ipcRenderer.on('studio:fullscreen', (_, active) => {
  document.documentElement.toggleAttribute('data-fullscreen', active)
})
ipcRenderer.on('studio:screen-locked', (_, locked) => {
  if (document.documentElement.hasAttribute('data-screen-locked') === locked) return
  document.documentElement.toggleAttribute('data-screen-locked', locked)
  document.dispatchEvent(new Event('studio:lockchange'))
})

// Full Access requires one continuous, trusted input on the open model panel.
// Only its synchronous event can request a grant through the bridge.
const accessHoldMs = 1500
let confirmed = false
let holdingEnter = false
const fullHoldTarget = (event) =>
  event.target.closest?.('.modelPanel:popover-open [data-full-hold]:not([aria-disabled="true"])')

function onKnob(target, event) {
  const knob = target.parentElement?.querySelector('.effortKnob')
  if (!knob) return false
  const rect = knob.getBoundingClientRect()
  return (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  )
}

function hold(event) {
  const keyboard = event.type === 'keydown'
  if (keyboard && event.key !== 'Enter') return
  if (keyboard && event.repeat && holdingEnter) {
    // The composer may regain focus before the key comes up.
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  const target = fullHoldTarget(event)
  if (!target || !event.isTrusted || event.isComposing || event.repeat || target.matches(':disabled'))
    return
  if (!keyboard && (!event.isPrimary || event.button !== 0)) return
  if (!keyboard && !onKnob(target, event)) return
  if (keyboard) event.preventDefault()
  if (target.hasAttribute('data-holding')) return
  if (keyboard) holdingEnter = true
  const panel = target.closest('.modelPanel')
  const controller = new AbortController()
  const listen = { signal: controller.signal, capture: true }
  const cancel = () => {
    clearTimeout(timer)
    controller.abort()
    target.removeAttribute('data-holding')
  }
  const timer = setTimeout(() => {
    cancel()
    if (
      !target.isConnected ||
      !panel?.isConnected ||
      !panel.matches(':popover-open') ||
      target.matches(':disabled, [aria-disabled="true"]')
    )
      return
    confirmed = true
    try {
      target.dispatchEvent(new Event('studio:full-hold', { bubbles: true }))
    } finally {
      confirmed = false
    }
  }, accessHoldMs)
  target.setAttribute('data-holding', '')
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
  'keyup',
  (e) => {
    if (e.key === 'Enter') holdingEnter = false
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
