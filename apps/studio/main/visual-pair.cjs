const { randomBytes, timingSafeEqual } = require('node:crypto')
const path = require('node:path')

// One challenge per pending, already authenticated LAN request. The phone
// learns the public discriminator over TLS and the proof only by looking.
function visualPair() {
  const visual = randomBytes(6).toString('hex').toUpperCase()
  const image = 'OK1:' + visual + ':' + randomBytes(16).toString('hex').toUpperCase()
  let state = 'waiting'
  const { promise, resolve } = Promise.withResolvers()
  return {
    image,
    result: promise,
    status() {
      if (state === 'waiting') return { visual }
      return state === 'scan' ? { verified: true } : { fallback: true }
    },
    submit(body) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return false
      const keys = Object.keys(body)
      if (!keys.length) return true
      if (keys.length !== 1) return false
      let choice
      if (body.fallback === true) choice = 'code'
      else if (typeof body.visual === 'string' && /^OK1:[A-F0-9]{12}:[A-F0-9]{32}$/.test(body.visual) &&
        timingSafeEqual(Buffer.from(body.visual), Buffer.from(image))) choice = 'scan'
      else return false
      if (state !== 'waiting') return state === choice
      state = choice
      resolve(choice)
      return true
    },
  }
}

// No IPC flows back from the web contents. A verified reply must arrive
// through the same pinned phone request. The native Allow sheet remains final.
async function showScan(owner, signal, visual, revealAt) {
  if (signal.aborted || owner.isDestroyed()) return
  const { BrowserWindow } = require('electron')
  const frames = revealAt ? undefined : require('./scan-dots.cjs').frames(visual.image)
  const win = new BrowserWindow({
    parent: owner, modal: true, show: false, width: 380, height: 460,
    title: 'Connect iPhone', titleBarStyle: 'hidden', resizable: false,
    minimizable: false, maximizable: false, fullscreenable: false, backgroundColor: '#08090b',
    webPreferences: {
      preload: path.join(__dirname, 'scan-preload.cjs'), sandbox: true,
      nodeIntegration: false, contextIsolation: true, devTools: false, spellcheck: false,
    },
  })
  win.setWindowButtonVisibility?.(false)
  win.setContentProtection(true)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  const { promise, resolve } = Promise.withResolvers()
  const cancel = () => resolve(undefined)
  signal.addEventListener('abort', cancel, { once: true })
  win.once('closed', cancel)
  win.webContents.once('render-process-gone', cancel)
  try {
    const loaded = win.loadFile(path.join(__dirname, 'scan.html')).then(() => {
      if (signal.aborted || win.isDestroyed() || owner.isDestroyed()) return
      if (revealAt && revealAt + 1650 <= Date.now()) return
      win.webContents.send('scan:draw', { frames, revealAt })
      win.show()
      if (revealAt) return new Promise(done => setTimeout(done, Math.max(0, revealAt + 1650 - Date.now())))
      return visual.result
    })
    return await Promise.race([loaded, promise])
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!win.isDestroyed()) win.destroy()
  }
}

module.exports = { visualPair, showScan }
