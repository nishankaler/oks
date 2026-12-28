const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const http = require('node:http')
const { redact } = require('./stream.cjs')
const { archive } = require('./archive.cjs')

function artifact({ title, files }) {
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 120 ||
    !files ||
    typeof files !== 'object' ||
    Array.isArray(files)
  )
    throw Error('Give this artifact a title and a map of text files.')
  const entries = Object.entries(files)
  if (!entries.length || entries.length > 32 || Buffer.byteLength(JSON.stringify(files)) > 512 * 1024)
    throw Error('An artifact can contain 1–32 files up to 512 KB in total.')
  const paths = new Set()
  const items = entries.map(([name, text]) => {
    const key = name.toLowerCase().normalize()
    if (
      typeof text !== 'string' ||
      text.includes('\0') ||
      name.length > 240 ||
      name.split('/').some((s) => !s || s.startsWith('.') || /[:\\\x00-\x1f]/.test(s)) ||
      paths.has(key) ||
      redact(name) !== name
    )
      throw Error('Use unique relative filenames without hidden paths or special characters.')
    paths.add(key)
    return { name, text: redact(text) }
  })
  for (const key of paths)
    if ([...paths].some((k) => k.startsWith(key + '/'))) throw Error('A file cannot also be a directory.')
  return { title: redact(title), files: items }
}

async function saveBundle(parent, output) {
  const dir = await fs.promises.mkdtemp(path.join(parent, 'Studio-'))
  for (const { name, text } of output.files) {
    const file = path.join(dir, name)
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error('Output directory changed.')
    await fs.promises.writeFile(file, text, { mode: 0o600, flag: 'wx' })
  }
  return dir
}

const escape = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
function snapshot(chat, turns) {
  const data = JSON.parse(archive(chat, turns))
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>OpenKey Studio</title><style>body{max-width:720px;margin:auto;padding:6vw;font:16px/1.6 system-ui;color-scheme:light dark;overflow-wrap:anywhere}article{white-space:pre-wrap;margin:1em 0 2em}small{opacity:.6}h1{font-size:1.6em}</style><small>OpenKey Studio · Read-only copy</small><h1>' +
    escape(data.title) +
    '</h1>' +
    data.turns
      .flat()
      .map(
        (m) =>
          '<b>' +
          (m.role === 'user' ? 'You' : 'Assistant') +
          '</b><article>' +
          escape(m.text) +
          '</article>'
      )
      .join('') +
    '</html>'
  )
}

class Shares {
  rows = new Map()
  get(id) {
    return this.rows.get(id)?.url
  }
  stop(id) {
    const row = this.rows.get(id)
    if (!row) return
    clearTimeout(row.timer)
    row.server.close()
    row.server.closeAllConnections()
    this.rows.delete(id)
  }
  async start(chat, turns) {
    const body = snapshot(chat, turns)
    const route = '/' + randomBytes(24).toString('hex')
    const server = http.createServer((req, res) => {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
      )
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      if (req.method !== 'GET' || req.url !== route || req.headers.host !== host) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(body)
    })
    let host
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    host = '127.0.0.1:' + server.address().port
    const url = 'http://' + host + route
    this.stop(chat.id)
    const timer = setTimeout(() => this.stop(chat.id), 3600000)
    this.rows.set(chat.id, { url, server, timer })
    return url
  }
  close() {
    for (const id of this.rows.keys()) this.stop(id)
  }
}
module.exports = { artifact, saveBundle, snapshot, Shares }
