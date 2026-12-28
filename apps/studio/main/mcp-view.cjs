const { BrowserWindow, session, ipcMain, app } = require('electron')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const { redact } = require('./stream.cjs')
const views = new Map()
ipcMain.handle('studio:mcp', async (event, name, args, method = 'tools/call') => {
  const view = views.get(event.sender)
  if (
    !view ||
    event.senderFrame !== event.sender.mainFrame ||
    view.waiting ||
    typeof name !== 'string' ||
    JSON.stringify(args || {}).length > 32000
  )
    throw Error('Request unavailable.')
  const { connections, entry, server, ask } = view
  view.waiting = true
  try {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (method === 'display') {
      const mode = ['inline', 'fullscreen', 'pip'].includes(name) ? name : 'inline'
      win.setFullScreen(mode === 'fullscreen')
      win.setAlwaysOnTop(mode === 'pip')
      if (mode !== 'fullscreen') win.setSize(mode === 'pip' ? 420 : 760, mode === 'pip' ? 420 : 640)
      return { mode }
    }
    if (method === 'resize') {
      if (!win.isFullScreen() && Number.isFinite(args.height))
        win.setContentSize(win.getContentSize()[0], Math.min(800, Math.max(220, Math.ceil(args.height))))
      return {}
    }
    if (connections.active.get(server) !== entry) throw Error('Reconnect this app.')
    if (method === 'resources/read') {
      if (
        !name ||
        name.length > 3000 ||
        !(await ask('Read a connected resource?', connections.target(server) + '\n' + name, 'Read'))
      )
        throw Error('Declined.')
      if (!views.has(event.sender) || connections.active.get(server) !== entry) throw Error('App closed.')
      return entry.client.readResource({ uri: name }, { timeout: 30000 })
    }
    if (method === 'ui/open-link') {
      const url = new URL(name)
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        !(await ask('Open this address in your browser?', url.href, 'Open'))
      )
        throw Error('Link blocked.')
      await require('electron').shell.openExternal(url.href)
      return {}
    }
    if (method !== 'tools/call') throw Error('Unknown request.')
    const tool = entry.tools.find((t) => t.name === name && !t.method)
    if (!tool || connections.active.get(server) !== entry) throw Error('Reconnect this app.')
    if (
      !(await ask(
        'Allow app tool call?',
        redact(connections.target(server) + '\n' + name + '\n' + JSON.stringify(args, null, 2)),
        'Run'
      ))
    )
      throw Error('Declined.')
    if (!views.has(event.sender) || connections.active.get(server) !== entry) throw Error('App closed.')
    return await entry.client.callTool({ name, arguments: args || {} }, undefined, { timeout: 90000 })
  } finally {
    view.waiting = false
  }
})
async function showApp({ connections, ask, server, tool, input = {}, result }) {
  if (
    !(await ask(
      'Open interactive app?',
      connections.target(server) +
        '\n' +
        tool +
        '\nThe connected server supplies this view. Studio reviews each follow-up tool call.',
      'Open'
    ))
  )
    return
  const entry = await connections.get(server, !connections.active.has(server))
  const uri = entry.tools.find((t) => t.name === tool)?.ui
  if (typeof uri !== 'string' || !uri.startsWith('ui://'))
    throw Error('No interactive resource for this tool.')
  const resource = await entry.client.readResource({ uri }, { timeout: 30000 })
  const doc = resource.contents.find((c) => c.uri === uri && c.mimeType?.startsWith('text/html'))
  const html = doc?.text || (doc?.blob && Buffer.from(doc.blob, 'base64').toString('utf8'))
  if (!html || Buffer.byteLength(html) > 8 * 1024 * 1024) throw Error('Choose an MCP app up to 8 MB.')
  const domains = doc._meta?.ui?.csp?.resourceDomains
  let assets = Array.isArray(domains)
    ? [
        ...new Set(
          domains.filter((s) => {
            try {
              return new URL(s).origin === s && s.startsWith('https://')
            } catch {
              return false
            }
          })
        ),
      ].slice(0, 16)
    : []
  if (
    assets.length &&
    !(await ask(
      'Allow this app to load external assets?',
      assets.join('\n') +
        '\nThese sites may receive app data through requests for images, scripts, fonts or styles. Cancel to keep the view offline.',
      'Allow'
    ))
  )
    assets = []
  if (connections.active.get(server) !== entry) throw Error('Reconnect this app.')
  const sources = assets.join(' ')
  const partition = session.fromPartition('studio-view-' + randomUUID())
  partition.setPermissionRequestHandler((_w, _p, cb) => cb(false))
  partition.setPermissionCheckHandler(() => false)
  partition.on('will-download', (e) => e.preventDefault())
  partition.webRequest.onBeforeRequest((d, done) => {
    const local = d.url.startsWith('data:') || d.url.startsWith('about:')
    const asset =
      ['image', 'script', 'stylesheet', 'font', 'media'].includes(d.resourceType) &&
      assets.includes(new URL(d.url).origin)
    done({ cancel: !(local || asset) })
  })
  const win = new BrowserWindow({
    title: tool,
    width: 760,
    height: 640,
    webPreferences: {
      session: partition,
      preload: path.join(__dirname, 'view-preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  const wc = win.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => e.preventDefault())
  wc.on('will-frame-navigate', (e) => {
    if (e.url !== 'about:srcdoc') e.preventDefault()
  })
  views.set(wc, { entry, connections, ask, server })
  win.once('closed', () => views.delete(wc))
  const page =
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none';script-src 'unsafe-inline' " +
    sources +
    ";style-src 'unsafe-inline' " +
    sources +
    ';img-src data: blob: ' +
    sources +
    ';font-src data: ' +
    sources +
    ';media-src blob: data: ' +
    sources +
    ";frame-src about:;form-action 'none';base-uri 'none'\"><style>body{margin:0}iframe{width:100%;height:100%;border:none}</style><iframe sandbox=\"allow-scripts\"></iframe>"
  try {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page))
    wc.send('view:init', { html, input, result, version: app.getVersion() })
  } catch (e) {
    if (!win.isDestroyed()) win.destroy()
    throw e
  }
}
function closeApps() {
  for (const wc of views.keys()) BrowserWindow.fromWebContents(wc)?.destroy()
}
module.exports = { showApp, closeApps }
