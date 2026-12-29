const { contextBridge, ipcRenderer } = require('electron')

ipcRenderer.on('studio:fullscreen', (_, active) => {
  document.documentElement.toggleAttribute('data-fullscreen', active)
})
ipcRenderer.on('studio:screen-locked', (_, locked) => {
  if (document.documentElement.hasAttribute('data-screen-locked') === locked) return
  document.documentElement.toggleAttribute('data-screen-locked', locked)
  document.dispatchEvent(new Event('studio:lockchange'))
})

// Full Access requires one continuous, trusted input on the open option.
// Only its synchronous change event can request a grant through the bridge.
let confirmed = false
let holdingEnter = false
const accessOption = (event) =>
  event.target.closest?.(
    'select[data-permissions]:open:enabled option[value="full"]:enabled:not(:checked), button[data-grant]:enabled'
  )

function hold(event) {
  const keyboard = event.type === 'keydown'
  if (keyboard && event.key !== 'Enter') return
  if (keyboard && event.repeat && holdingEnter) {
    // The composer may regain focus before the key comes up.
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  const option = accessOption(event)
  if (!option || !event.isTrusted || event.isComposing || event.repeat) return
  if (!keyboard && (!event.isPrimary || event.button !== 0)) return
  event.preventDefault()
  if (option.hasAttribute('data-holding')) return
  if (keyboard) holdingEnter = true
  const direct = option.hasAttribute('data-grant')
  const select = option.closest('.composer')?.querySelector('select[data-permissions]')
  if (!select?.matches(':enabled')) return
  const controller = new AbortController()
  const listen = { signal: controller.signal, capture: true }
  const cancel = () => {
    clearTimeout(timer)
    controller.abort()
    option.removeAttribute('data-holding')
  }
  const timer = setTimeout(() => {
    cancel()
    if (!option.isConnected || !select.isConnected || !select.matches(':enabled') || option.disabled) return
    if (direct ? !option.hasAttribute('data-grant') : !select.matches(':open')) return
    confirmed = true
    try {
      select.value = 'full'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    } finally {
      confirmed = false
    }
  }, 1500)
  option.setAttribute('data-holding', '')
  window.addEventListener('blur', cancel, { signal: controller.signal })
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
    option.addEventListener('blur', cancel, listen)
  } else {
    window.addEventListener('pointerup', cancel, listen)
    window.addEventListener('pointercancel', cancel, listen)
    option.addEventListener('pointerleave', cancel, listen)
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
for (const name of ['mousedown', 'mouseup', 'click']) {
  window.addEventListener(
    name,
    (e) => {
      if (accessOption(e)) e.preventDefault()
    },
    true
  )
}

contextBridge.exposeInMainWorld('studio', {
  platform: process.platform,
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
