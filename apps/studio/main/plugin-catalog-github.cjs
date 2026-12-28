// Read public, immutable plugin data only. No local checkout, session, token or plugin code.
const MiB = 1024 * 1024
const fileCap = MiB / 2
const manifests = new Set([
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
  '.agents/plugins/marketplace.json',
  '.agents/plugins/api_marketplace.json',
])
const directory = Symbol('directory')
const blocked = Symbol('blocked')
const privateText = /(?:github_pat_|gh[pousr]_[a-z0-9]{12}|openkey_p1\.|ok_live_p1\.)/i

class CatalogError extends Error {
  constructor(message, code = 'GITHUB') {
    super(message)
    this.code = code
  }
}
const missing = () => new CatalogError('Public GitHub file, folder or revision not found.', 'ENOENT')
const tooLarge = () => new CatalogError('GitHub response exceeds the size limit.', 'EFBIG')
function repository(value) {
  if (
    typeof value !== 'string' ||
    !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100}$/i.test(value) ||
    /\/(?:\.|\.\.)$|\.git$/i.test(value) ||
    privateText.test(value)
  )
    throw new CatalogError('Choose a public GitHub repository in owner/name format.')
  return value
}
function commit(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/i.test(value))
    throw new CatalogError('GitHub did not provide a valid commit SHA.')
  return value.toLowerCase()
}
function validPath(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 1024 ||
    privateText.test(value) ||
    /[\x00-\x1f\x7f\\:%?#\u202a-\u202e\u2066-\u2069\ud800-\udfff\ufffd]/u.test(value)
  )
    return false
  const parts = value.split('/')
  return (
    parts.length <= 48 &&
    parts.every(
      (part) =>
        part.length > 0 &&
        part.length <= 255 &&
        part.trim() === part &&
        !/^(?:\.|\.\.|~|\.git|\.ssh|\.aws|\.env(?:\..*)?|\.netrc)$/i.test(part)
    )
  )
}
function checkPath(value, root = false) {
  if (!(root && value === '') && !validPath(value)) throw new CatalogError('Invalid plugin path.')
}
function raw(repo, sha, file) {
  return (
    'https://raw.githubusercontent.com/' +
    repo +
    '/' +
    sha +
    '/' +
    file.split('/').map(encodeURIComponent).join('/')
  )
}

async function download(fetch, url, limit, accept = '*/*') {
  const signal = AbortSignal.timeout(15000)
  let response
  try {
    response = await fetch(url, {
      signal,
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { Accept: accept, 'User-Agent': 'OpenKey-Studio' },
    })
    if (response.redirected) throw new CatalogError('Unexpected redirect from GitHub.')
    if (response.status === 404) throw missing()
    if (response.status === 403 || response.status === 429)
      throw new CatalogError(
        'GitHub denied public access or reached its request limit. Try later.',
        'RATE_LIMIT'
      )
    if (!response.ok || !response.body) throw new CatalogError('GitHub could not serve this public file.')
    // fetch returns decoded bytes. A gzip envelope can be larger than a tiny
    // file such as .app.json. The streaming limit below still applies.
    const encoding = response.headers?.get?.('content-encoding')
    if ((!encoding || encoding === 'identity') && Number(response.headers?.get?.('content-length')) > limit)
      throw tooLarge()
    const bytes = Buffer.alloc(limit)
    let size = 0
    for await (const chunk of response.body) {
      if (!(chunk instanceof Uint8Array) || size + chunk.byteLength > limit) throw tooLarge()
      bytes.set(chunk, size)
      size += chunk.byteLength
    }
    return size === limit ? bytes : Buffer.from(bytes.subarray(0, size))
  } catch (error) {
    // Never relay raw HTTP bodies, network diagnostics or caller-supplied paths.
    try {
      response?.body?.cancel?.()?.catch?.(() => {})
    } catch {}
    if (error instanceof CatalogError) throw error
    if (signal.aborted) throw new CatalogError('GitHub took too long to respond. Try again.', 'ETIMEDOUT')
    throw new CatalogError('Cannot reach public GitHub. Check your connection and try again.')
  }
}
function decode(data) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    throw new CatalogError('Expected a UTF-8 plugin file.')
  }
}
function json(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw new CatalogError('GitHub returned invalid JSON.')
  }
}

function indexTree(data) {
  if (!Array.isArray(data?.tree) || data.truncated || data.tree.length > 50000)
    throw new CatalogError(
      'GitHub returned an incomplete or oversized file list. Choose a smaller repository.'
    )
  const nodes = new Map()
  for (const row of data.tree) {
    const key = row?.path
    if (!validPath(key)) continue
    if (nodes.has(key)) throw new CatalogError('GitHub returned conflicting plugin paths.')
    let type = blocked
    if (row.type === 'tree' && row.mode === '040000') type = directory
    else if (
      row.type === 'blob' &&
      ['100644', '100755'].includes(row.mode) &&
      /\.(?:mdc?|markdown|jsonc?)$/i.test(key) &&
      (row.size === undefined || (Number.isSafeInteger(row.size) && row.size >= 0))
    )
      type = row.size ?? null
    nodes.set(key, type)
  }
  return nodes
}

function reader(fetch, repo, sha, root, nodes) {
  const prefix = root ? root + '/' : ''
  const sizes = new Map(),
    dirs = new Map()
  function safeParents(key) {
    for (let i = key.indexOf('/'); i !== -1; i = key.indexOf('/', i + 1)) {
      const parent = key.slice(0, i)
      if (nodes.has(parent) && nodes.get(parent) !== directory) return false
    }
    return true
  }
  if (root && ((nodes.has(root) && nodes.get(root) !== directory) || !safeParents(root))) throw missing()
  for (const [key, size] of nodes) {
    if (!key.startsWith(prefix) || size === directory || size === blocked || !safeParents(key)) continue
    const relative = key.slice(prefix.length)
    if (sizes.size >= 16384) throw new CatalogError('Too many files in this plugin folder.')
    sizes.set(relative, size)
    const parts = relative.split('/')
    let parent = ''
    for (const [index, name] of parts.entries()) {
      if (!dirs.has(parent)) {
        if (dirs.size >= 8192) throw new CatalogError('Too many plugin folders.')
        dirs.set(parent, new Map())
      }
      const siblings = dirs.get(parent)
      const folder = index + 1 < parts.length
      if (!siblings.has(name))
        siblings.set(name, Object.freeze({ name, isDirectory: () => folder, isFile: () => !folder }))
      parent += (parent ? '/' : '') + name
    }
  }
  if (root && !sizes.size && !nodes.has(root)) throw missing()
  const cache = new Map()
  let remaining = 4 * MiB
  return {
    entries(dir = '') {
      checkPath(dir, true)
      return [...(dirs.get(dir)?.values() || [])]
    },
    async read(name, byteLimit = fileCap) {
      checkPath(name)
      if (!sizes.has(name)) throw missing()
      if (!Number.isSafeInteger(byteLimit) || byteLimit < 0) throw tooLarge()
      const limit = Math.min(byteLimit, fileCap)
      const size = sizes.get(name)
      if (size !== null && size > limit) throw tooLarge()
      if (!cache.has(name)) {
        if (cache.size >= 128) throw new CatalogError('A plugin can include up to 128 downloaded files.')
        // Reserve capacity before starting a request, including concurrent or unsuccessful reads.
        const amount = size ?? Math.min(remaining, limit)
        if (amount > remaining || (!amount && size !== 0))
          throw new CatalogError('A plugin must fit within 4 MB.', 'EFBIG')
        remaining -= amount
        const request = download(fetch, raw(repo, sha, prefix + name), amount).then((bytes) => {
          if (size !== null && bytes.length !== size)
            throw new CatalogError('Incomplete GitHub plugin file.')
          if (decode(bytes).includes('\0')) throw new CatalogError('Expected a text plugin file.')
          remaining += amount - bytes.length
          return bytes
        })
        cache.set(name, request)
      }
      const data = await cache.get(name)
      if (data.length > limit) throw tooLarge()
      return Buffer.from(data)
    },
  }
}

class PublicPlugins {
  #fetch
  #trees = new Map()
  constructor(fetchImpl = globalThis.fetch) {
    this.#fetch = fetchImpl
  }
  async revision(repo, ref = 'HEAD') {
    repository(repo)
    if (
      typeof ref !== 'string' ||
      ref.length > 200 ||
      privateText.test(ref) ||
      !/^[a-z0-9_-][a-z0-9_.\/-]*$/i.test(ref) ||
      ref.includes('..') ||
      ref.split('/').some((s) => !s || s.startsWith('.') || s.endsWith('.') || s.endsWith('.lock'))
    )
      throw new CatalogError('Choose a GitHub branch, tag or commit.')
    const url = 'https://api.github.com/repos/' + repo + '/commits/' + encodeURIComponent(ref)
    const text = decode(await download(this.#fetch, url, 64 * 1024, 'application/vnd.github.sha')).trim()
    return commit(text.startsWith('{') ? json(text).sha : text)
  }
  async manifest(repo, sha, path) {
    if (!manifests.has(path)) throw new CatalogError('Unknown plugin marketplace.')
    const max = path.endsWith('/plugin.json') ? fileCap : 4 * MiB
    return json(decode(await download(this.#fetch, raw(repository(repo), commit(sha), path), max)))
  }
  async open({ repo, sha, path = '' }) {
    repository(repo)
    const revision = commit(sha)
    checkPath(path, true)
    const key = repo.toLowerCase() + '/' + revision
    let tree = this.#trees.get(key)
    if (!tree) {
      const url = 'https://api.github.com/repos/' + repo + '/git/trees/' + revision + '?recursive=1'
      tree = download(this.#fetch, url, 8 * MiB, 'application/vnd.github+json').then((data) =>
        indexTree(json(decode(data)))
      )
      tree.catch(() => {
        if (this.#trees.get(key) === tree) this.#trees.delete(key)
      })
    }
    this.#trees.delete(key)
    this.#trees.set(key, tree)
    if (this.#trees.size > 4) this.#trees.delete(this.#trees.keys().next().value)
    return reader(this.#fetch, repo, revision, path, await tree)
  }
}
module.exports = { PublicPlugins }
