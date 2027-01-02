const { randomBytes, timingSafeEqual, createHash } = require('node:crypto')
const path = require('node:path')

// One challenge per pending, already authenticated LAN request. The phone
// learns the public discriminator over TLS and the proof only by looking.
const fingerprint = value => createHash('sha256').update(value).digest()
function visualPair(now = () => performance.now()) {
  const visual = randomBytes(6).toString('hex').toUpperCase()
  let image = 'OK1:' + visual + ':' + randomBytes(16).toString('hex').toUpperCase()
  const expected = fingerprint(image)
  const expires = now() + 45000
  let invalid = 0
  let state = 'waiting'
  const { promise, resolve } = Promise.withResolvers()
  return {
    id: visual,
    get image() { return image },
    get expired() { return invalid >= 3 || (state === 'waiting' && now() >= expires) },
    result: promise,
    status() {
      if (state === 'waiting') return { visual }
      return state === 'scan' ? { verified: true } : { fallback: true }
    },
    submit(body) {
      if (this.expired) return false
      if (!body || typeof body !== 'object' || Array.isArray(body)) { invalid++; return false }
      const keys = Object.keys(body)
      if (!keys.length) return true
      if (keys.length !== 1) { invalid++; return false }
      let choice
      if (body.fallback === true) choice = 'code'
      else if (typeof body.visual === 'string' && /^OK1:[A-F0-9]{12}:[A-F0-9]{32}$/.test(body.visual) &&
        timingSafeEqual(fingerprint(body.visual), expected)) choice = 'scan'
      else { invalid++; return false }
      if (state !== 'waiting') return state === choice
      state = choice
      image = undefined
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
  if (!revealAt && !visual.image) return visual.result
  const { layout, frames: encode } = require('./scan-dots.cjs')
  const frames = revealAt ? undefined : encode(visual.image)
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
      win.webContents.send('scan:draw', { frames, id: visual?.id, revealAt, layout })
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
