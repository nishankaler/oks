// Standalone previews use studio-site:. The embedded preview serves the same
// restricted assets through a temporary, loopback-only HTTP listener.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { localPath } = require('./library.cjs')
const folders = ['dist', 'build', 'out', '', 'public']
const mime = new Map(
  Object.entries({
    html: 'text/html; charset=utf-8',
    css: 'text/css',
    js: 'text/javascript',
    mjs: 'text/javascript',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    avif: 'image/avif',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
    wasm: 'application/wasm',
    webmanifest: 'application/manifest+json',
    json: 'application/json',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
  })
)
async function siteFile(project, folder, file) {
  if (
    !folders.includes(folder) ||
    file.split('/').some((part) => !part || part.startsWith('.') || part.includes('\\'))
  )
    throw Error('Unavailable file.')
  const relative = path.join(folder, file)
  const full = await localPath(project.root, relative)
  if (full !== path.join(project.root, relative)) throw Error('Unavailable file.')
  const info = await fs.promises.lstat(full)
  if (!info.isFile() || info.nlink !== 1 || info.size > 32 * 1024 * 1024) throw Error('Unavailable file.')
  return full
}
async function sites(project) {
  const result = []
  for (const folder of folders) {
    try {
      await siteFile(project, folder, 'index.html')
      result.push(folder)
    } catch {}
  }
  return result
}
async function serve(project, folder, request) {
  try {
    const url = new URL(request.url)
    if (request.method !== 'GET' || url.protocol !== 'studio-site:' || url.host !== 'preview') throw Error()
    let file = decodeURIComponent(url.pathname.slice(1))
    // A client-side router can change the path without changing the document.
    // Prefer a real nested index, then serve the app shell at the current URL.
    const route = file && !path.extname(file) && !file.split('/').some((p) => p.startsWith('.'))
    if (route && !file.endsWith('/')) file += '/'
    if (!file || file.endsWith('/')) file += 'index.html'
    const ext = path.extname(file).slice(1).toLowerCase()
    const type = mime.get(ext)
    if (!type || (ext === 'json' && !folder)) throw Error()
    const full = await siteFile(project, folder, file).catch((error) => {
      if (!route || error.code !== 'ENOENT') throw error
      return siteFile(project, folder, 'index.html')
    })
    const body = await fs.promises.readFile(full, { flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW })
    return new Response(body, {
      headers: {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; form-action 'self'; object-src 'none'; base-uri 'self'",
      },
    })
  } catch {
    return new Response('Preview file unavailable.', { status: 404 })
  }
}
async function hostSite(project, folder) {
  if (!(await sites(project)).includes(folder)) throw Error('Build the site or choose an index.html.')
  let origin
  const server = http.createServer(async (req, res) => {
    try {
      // Reject foreign Host headers (including DNS rebinding), cross-site
      // embeds, absolute-form targets and requests from other local origins.
      const site = req.headers['sec-fetch-site']
      if (
        'http://' + req.headers.host !== origin ||
        (req.headers.origin && req.headers.origin !== origin) ||
        (site && !['same-origin', 'none'].includes(site)) ||
        !req.url.startsWith('/') ||
        req.url.startsWith('//')
      ) {
        return res.writeHead(403).end()
      }
      const response = await serve(project, folder, {
        url: 'studio-site://preview' + req.url,
        method: req.method,
      })
      res.writeHead(response.status, {
        ...Object.fromEntries(response.headers),
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'SAMEORIGIN',
      })
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch {
      res.destroy()
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + server.address().port
  // Replacing the manual preview with a browser tab must not take the
  // underlying localhost server down while the new tab is loading it.
  let clients = 0
  function retain() {
    clients++
    let closed = false
    return {
      origin,
      folder,
      retain,
      close() {
        if (closed) return
        closed = true
        if (--clients) return
        server.close()
        server.closeAllConnections()
      },
    }
  }
  return retain()
}
module.exports = { sites, serve, hostSite }
