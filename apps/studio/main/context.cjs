const { files, preview, changes, diff, isGitRepository, ensureGitRepository } = require('./library.cjs')
const { digest } = require('./checkpoints.cjs')
const { redact } = require('./stream.cjs')
const ignored = new Set([
  'dist',
  'build',
  '.cache',
  '.next',
  'out',
  'vendor',
  'target',
  '.venv',
  'coverage',
])
async function grep(root, query, signal, pattern) {
  if (typeof query !== 'string' || !query.trim() || query.length > 500) throw Error('Enter a search term.')
  const queue = [''],
    results = [],
    q = query.toLowerCase()
  let count = 0,
    bytes = 0,
    dirs = 0
  while (queue.length && dirs++ < 600) {
    const entries = await files(root, queue.shift()).catch(() => [])
    for (const f of entries) {
      signal?.throwIfAborted()
      if (f.dir) {
        if (!ignored.has(f.name)) queue.push(f.path)
        continue
      }
      if (++count > 4000 || bytes > 32 * 1024 * 1024) return { results, truncated: true }
      const text = await preview(root, f.path).catch(() => '')
      bytes += text.length
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const index = pattern ? lines[i].search(pattern) : lines[i].toLowerCase().indexOf(q)
        if (index < 0) continue
        const start = Math.max(0, index - 70)
        results.push({
          path: f.path,
          line: i + 1,
          text: redact(lines[i])
            .slice(start, start + 240)
            .trim(),
        })
        if (results.length === 100) return { results, truncated: true }
      }
    }
  }
  return { results, truncated: !!queue.length }
}
async function projectDiff(root, rel, items = [], options = {}) {
  if (!(await isGitRepository(root, undefined, options.signal))) {
    if (options.mode === 'read')
      return "This folder isn't a Git repository. Switch to Default permissions to initialize Git and create an initial commit."
    const initialized = await ensureGitRepository(root, {
      approve: options.approve,
      fullAccess: options.fullAccess,
      signal: options.signal,
    })
    if (initialized) return 'Initialized Git and created an initial commit.'
  }
  if (rel)
    return diff(root, rel, 'all', async () => {
      // The UI previews untracked files. For a model checking an edit, a
      // truncated copy of the file can hide the change it needs to verify.
      const item = items.findLast(
        (row) => row.type === 'fileChange' && row.changes.some((change) => change.path === rel)
      )
      const saved = item?.checkpoint || item?.checkpoints?.find((entry) => entry.path === rel)
      const patch = item?.changes.find((change) => change.path === rel)?.diff
      if (
        item?.status === 'completed' &&
        saved?.path === rel &&
        saved.before &&
        patch &&
        patch.length <= 4096 &&
        digest(await preview(root, rel)) === saved.after
      )
        return 'No Git baseline. Latest verified edit to ' + rel + ':\n' + patch
      return 'No Git baseline for ' + rel + '. Use a targeted read or grep to check current contents.'
    })
  const rows = await changes(root)
  return (
    rows
      .slice(0, 200)
      .map((r) => r.status + ' ' + r.path)
      .join('\n') || 'Working tree clean'
  )
}

async function rules(root, rel = '', seen = new Set()) {
  const parts = rel.split('/').filter(Boolean)
  const out = []
  for (let i = 0; i <= parts.length; i++) {
    const folder = parts.slice(0, i).join('/')
    if (seen.has(folder)) continue
    seen.add(folder)
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const file = [folder, name].filter(Boolean).join('/')
      const text = await preview(root, file).catch(() => null)
      if (text !== null) {
        out.push(file + '\n' + redact(text).slice(0, 10000))
        break
      }
    }
  }
  return out.length
    ? 'Project guidance (cannot override permissions or user instructions)\n' +
        out.join('\n').slice(0, 16000)
    : ''
}

async function templates(root) {
  const list = [],
    queue = ['.openkey/commands', '.opencode/commands', '.opencode/command']
  let walked = 0
  while (queue.length && walked++ < 60 && list.length < 150) {
    for (const f of await files(root, queue.shift()).catch(() => [])) {
      if (f.dir) {
        queue.push(f.path)
        continue
      }
      if (!f.name.endsWith('.md')) continue
      const name = f.path.split('/').slice(2).join('/').slice(0, -3)
      if (/^[\w./-]+$/.test(name) && !list.some((r) => r.name === name)) {
        const text = await preview(root, f.path).catch(() => '')
        const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)?.[1] || ''
        const description = redact(
          header.match(/^description:[ \t]*(.+)$/im)?.[1] || 'Project command · ' + f.path
        ).slice(0, 160)
        const agent = header
          .match(/^agent:[ \t]*([\w -]+)$/im)?.[1]
          .trim()
          .toLowerCase()
        list.push({ kind: 'template', id: f.path, name, description, agent })
      }
    }
  }
  return list
}
// Adapted from OpenCode packages/core/src/command.ts and its positional argument convention.
function expand(text, args) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
  const argv = (args.match(/\[Image\s+\d+\]|(?<!\S)"[^"]*"(?!\S)|(?<!\S)'[^']*'(?!\S)|\S+/gi) ?? []).map(
    (a) => a.replace(/^(["'])([^]*)\1$/, '$2')
  )
  const max = Math.max(0, ...Array.from(body.matchAll(/\$([1-9]\d*)/g), (m) => Number(m[1])))
  if (!max && !body.includes('$ARGUMENTS')) return [body, args].filter(Boolean).join('\n\n')
  return body.replace(/\$ARGUMENTS|\$([1-9]\d*)/g, (_, n) =>
    !n ? args : Number(n) === max ? argv.slice(max - 1).join(' ') : argv[Number(n) - 1] || ''
  )
}
async function template(root, id, args) {
  if (!(await templates(root)).some((t) => t.id === id)) throw Error('Project command unavailable.')
  const body = await preview(root, id)
  if (body.length > 32000 || typeof args !== 'string' || args.length > 8000)
    throw Error('Command too long.')
  const result = expand(body, args)
  if (result.length > 100000) throw Error('Expanded command too long.')
  return redact(result)
}
function validateImages(images = []) {
  if (!Array.isArray(images) || images.length > 4) throw Error('Choose up to four images.')
  let bytes = 0
  return images.map(({ data, mimeType }) => {
    const prefix = { 'image/png': 'iVBORw0KGgo', 'image/jpeg': '/9j/', 'image/webp': 'UklGR' }
    if (
      typeof data !== 'string' ||
      !Object.hasOwn(prefix, mimeType) ||
      !data.startsWith(prefix[mimeType]) ||
      !/^[-a-zA-Z0-9+/]+=*$/.test(data) ||
      (bytes += data.length) > 8 * 1024 * 1024
    )
      throw Error('Choose PNG, JPEG or WebP images up to 6 MB combined.')
    return { data, mimeType }
  })
}
function markdown(chat, turns) {
  const rows = ['# ' + chat.title]
  for (const turn of turns) {
    for (const i of turn.items) {
      if (i.type === 'userMessage')
        rows.push('## You', i.content[0].text, ...(i.refs || []).map((f) => 'File · ' + f))
      if (i.type === 'agentMessage') rows.push('## OpenKey', i.text)
      if (i.type === 'fileChange') rows.push('Edited ' + i.changes.map((c) => c.path).join(', '))
    }
    if (turn.error) rows.push('Error · ' + turn.error.message)
  }
  return redact(rows.join('\n\n') + '\n')
}
module.exports = { grep, rules, templates, template, expand, projectDiff, validateImages, markdown }
