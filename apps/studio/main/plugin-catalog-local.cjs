const { promises: fs, constants } = require('node:fs')
const path = require('node:path')
const { redact } = require('./stream.cjs')

const manifestLimit = 4 * 1024 * 1024
const files = ['marketplace.json', 'api_marketplace.json']
const roots = [
  ['.codex/.tmp/bundled-marketplaces', 'codex'],
  ['.codex/plugins/marketplaces', 'codex'],
  ['.claude/plugins/marketplaces', 'claude'],
]
const unavailable = 'Skipped a linked or unreadable marketplace.'

function absolute(value) {
  if (
    typeof value !== 'string' ||
    !path.isAbsolute(value) ||
    value.length > 4096 ||
    /[\\\0]/.test(value) ||
    value.split('/').includes('..')
  )
    throw Error()
  return path.resolve(value)
}

async function checked(file) {
  const stat = await fs.lstat(file)
  if (stat.isSymbolicLink() || (await fs.realpath(file)) !== file) throw Error()
  return stat
}

// Only the original marketplace directory and its existing descendants qualify.
// Never expand environment variables, consult a settings file or follow a link.
async function localPlugin(root, relative) {
  try {
    const base = absolute(root)
    if (
      typeof relative !== 'string' ||
      relative.length > 2048 ||
      path.isAbsolute(relative) ||
      /[\\:\x00-\x1f]/.test(relative) ||
      relative.split('/').includes('..')
    )
      throw Error()
    const folder = path.resolve(base, relative)
    if (!(await checked(folder)).isDirectory()) throw Error()
    return folder
  } catch {
    throw Error('Choose an existing plugin folder inside the marketplace without links.')
  }
}

function displayName(doc, host, file) {
  const name = doc.interface?.displayName || doc.name
  const fallback = host === 'claude' ? 'Claude Code' : 'Codex'
  const valid =
    typeof name === 'string' && /^[\p{L}\p{N} ._@()-]{1,96}$/u.test(name) && redact(name) === name
  return ((valid && name.trim()) || fallback) + (file.endsWith('api_marketplace.json') ? ' API' : '')
}

async function localCatalogs(home, selected = []) {
  const catalogs = []
  const issues = new Set()
  const seen = new Set()
  let budget = 16 * 1024 * 1024
  let entries = 0
  const full = () => catalogs.length >= 128

  async function inspect(file, hint) {
    if (seen.has(file)) return
    seen.add(file)
    try {
      const dir = path.dirname(file)
      const codex = dir.endsWith('/.agents/plugins')
      const claude = path.basename(dir) === '.claude-plugin'
      const root = codex ? path.dirname(path.dirname(dir)) : claude ? path.dirname(dir) : dir
      const stat = await checked(file)
      if (!stat.isFile() || stat.nlink !== 1) throw Error()
      if (full()) return issues.add('Showing up to 128 marketplaces.')
      if (stat.size > manifestLimit) return issues.add('Skipped a marketplace larger than 4 MB.')
      if (stat.size > budget) return issues.add('Marketplace scan reached the 16 MB read limit.')
      const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      let bytes
      try {
        const current = await handle.stat()
        if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino) throw Error()
        // Reserve bytes even for rejected JSON. A growing file cannot exceed the read budget.
        budget -= stat.size
        bytes = Buffer.alloc(stat.size)
        const { bytesRead } = await handle.read(bytes)
        const after = await checked(file)
        if (
          bytesRead !== stat.size ||
          after.dev !== stat.dev ||
          after.ino !== stat.ino ||
          after.ctimeMs !== stat.ctimeMs ||
          after.size !== stat.size
        )
          throw Error()
      } finally {
        await handle.close()
      }
      let doc
      try {
        doc = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes))
        if (!doc || typeof doc !== 'object') throw Error()
      } catch {
        return issues.add('Skipped a marketplace with invalid JSON.')
      }
      const host = codex ? 'codex' : claude ? 'claude' : hint || (doc.owner ? 'claude' : 'codex')
      catalogs.push({ host, label: displayName(doc, host, file), root, file, doc })
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') issues.add(unavailable)
    }
  }

  async function repository(root, hint, userHome = false) {
    for (const name of files) await inspect(path.join(root, '.agents/plugins', name), 'codex')
    await inspect(path.join(root, '.claude-plugin/marketplace.json'), 'claude')
    if (!userHome) {
      for (const name of files) await inspect(path.join(root, name), hint)
    }
  }

  // Selected paths come only from the native picker. Never fall back to an
  // automatic scan if an explicit selection fails.
  if (!Array.isArray(selected)) return { catalogs, issues: ['Choose a marketplace file or folder.'] }
  if (selected.length) {
    if (selected.length > 128) issues.add('Choose up to 128 locations at a time.')
    for (const item of new Set(selected.slice(0, 128))) {
      try {
        const target = absolute(item)
        const stat = await checked(target)
        if (stat.isFile() && files.includes(path.basename(target))) await inspect(target)
        else if (stat.isDirectory()) {
          if (target.endsWith('/.agents/plugins') || path.basename(target) === '.agents') {
            const folder = target.endsWith('/plugins') ? target : path.join(target, 'plugins')
            for (const name of files) await inspect(path.join(folder, name), 'codex')
          } else if (path.basename(target) === '.claude-plugin')
            await inspect(path.join(target, files[0]), 'claude')
          else await repository(target)
        } else issues.add('Choose marketplace.json, api_marketplace.json or a marketplace folder.')
      } catch {
        issues.add(unavailable)
      }
    }
    if (!catalogs.length && !issues.size) issues.add('No marketplaces found in the selected locations.')
  } else {
    try {
      const base = absolute(home)
      if (!(await checked(base)).isDirectory()) throw Error()
      await repository(base, undefined, true)
      await repository(path.join(base, '.codex/.tmp/plugins'), 'codex')
      for (const [relative, host] of roots) {
        const folder = path.join(base, relative)
        try {
          if (!(await checked(folder)).isDirectory()) continue
          const names = []
          for await (const entry of await fs.opendir(folder)) {
            if (++entries > 512) {
              issues.add('Marketplace discovery reached the directory limit.')
              break
            }
            if (entry.isSymbolicLink()) issues.add(unavailable)
            if (entry.isDirectory() && !entry.name.startsWith('.')) names.push(entry.name)
          }
          for (const name of names.sort()) {
            if (full()) {
              issues.add('Showing up to 128 marketplaces.')
              break
            }
            await repository(path.join(folder, name), host)
          }
        } catch (error) {
          if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') issues.add(unavailable)
        }
      }
    } catch {
      issues.add(unavailable)
    }
  }
  return { catalogs, issues: [...issues] }
}

module.exports = { localCatalogs, localPlugin }
