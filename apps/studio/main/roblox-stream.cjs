const path = require('node:path')
const { computer } = require('./control.cjs')

// Bind a single getDisplayMedia request to the OKS main frame that selected
// the place. The renderer never supplies a source ID, app name or display.
function robloxStream(session, allowed) {
  const pending = new WeakMap()
  const ready = (frame) => allowed(frame) && pending.get(frame)?.expires > Date.now()
  session.setDisplayMediaRequestHandler((request, reply) => {
    const frame = request.frame
    const grant = frame && ready(frame) && pending.get(frame)
    if (frame) pending.delete(frame)
    if (!grant || !request.videoRequested || request.audioRequested) return reply(null)
    reply({ video: grant.source })
  })
  return {
    permits: (wc, permission) => permission === 'display-capture' && wc && ready(wc.mainFrame),
    async prepare(frame, place, size, start) {
      if (!allowed(frame)) throw Error('Reopen GameDev to start video.')
      const windows = await computer({ action: 'robloxWindows' })
      const matches = windows.filter((w) => {
        const title = w.title.replace(/\s+[-–—]\s+Roblox Studio.*$/i, '').replace(/\s*\*$/, '')
        const name = title.replace(/^\[Running\] | \[Running\]$/g, '')
        return name === place || (path.isAbsolute(name) && path.basename(name) === place)
      })
      if (matches.length !== 1)
        throw Error('Open the selected place in a single visible Roblox Studio window.')
      const win = matches[0]
      const panel = win.panels.find(
        (p) =>
          p.x >= 0 &&
          p.y >= 0 &&
          p.x + p.width <= win.width &&
          p.y + p.height <= win.height &&
          p.width >= size.width &&
          p.height >= size.height &&
          p.width - size.width <= 8 &&
          p.height - size.height <= 8
      )
      const crop = panel && {
        x: panel.x + Math.round((panel.width - size.width) / 2),
        y: panel.y + Math.round((panel.height - size.height) / 2),
      }
      if (start) {
        // Electron's picker omits windows on other Spaces. Use the window ID
        // verified by ScreenCaptureKit, never a title-only match or display ID.
        const source = { id: 'window:' + win.id + ':0', name: win.title }
        if (!allowed(frame)) throw Error('Reopen GameDev to start video.')
        pending.set(frame, { source, expires: Date.now() + 5000 })
      }
      return { window: win.id, width: win.width, height: win.height, size, crop }
    },
  }
}
module.exports = { robloxStream }
