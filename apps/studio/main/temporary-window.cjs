// Each visible composer owns its temporary transcript. Keep only the current
// cancellation handle in the main process and send progress to its frame alone.
const { temporaryReply } = require('./temporary-chat.cjs')
const pending = new WeakMap()

async function temporaryWindow(source, frame, models, request, input) {
  if (typeof request !== 'string' || !/^[a-f0-9-]{36}$/.test(request))
    throw Error('Invalid temporary request.')
  const active = pending.get(source)
  if (input === null) {
    if (active?.request === request) active.controller.abort()
    return
  }
  if (active && !active.controller.signal.aborted) throw Error('Wait for the current reply.')
  const web = source.webContents
  const controller = new AbortController()
  const operation = { controller, request }
  const cancel = () => controller.abort()
  const leave = (event) => {
    if (event.isMainFrame && !event.isSameDocument) cancel()
  }
  pending.set(source, operation)
  web.once('destroyed', cancel)
  web.on('did-start-navigation', leave)
  try {
    const result = await temporaryReply(models, input, controller.signal, (delta) => {
      if (controller.signal.aborted || web.isDestroyed() || web.mainFrame !== frame) return
      frame.send('studio:temporary-progress', request, delta)
    })
    controller.signal.throwIfAborted()
    return result
  } finally {
    if (pending.get(source) === operation) pending.delete(source)
    web.off('destroyed', cancel)
    web.off('did-start-navigation', leave)
  }
}

module.exports = { temporaryWindow }
