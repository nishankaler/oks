const fs = require('node:fs')
const path = require('node:path')
const { files, git, localPath } = require('./library.cjs')
const { read } = require('./checkpoints.cjs')
const { privateName, unsafe } = require('./shared/text-safety.cjs')

const stop = new Set(
  'a an and are as at be by can code codebase could did do does file files for from has have how i in into is it me my of on or our please project show that the their there these this to us we what when where which who why with would you'.split(
    ' '
  )
)
const excluded =
  /^(?:\.|build$|dist$|out$|vendor$|target$|coverage$|venv$|__pycache__$|node_modules$|generated$|__generated__$|third_party$|pods$|deriveddata$|cache$)/i
const supported =
  /\.(?:[cm]?[jt]sx?|py|go|rs|swift|c|cc|cpp|h|hpp|m|mm|rb|php|java|kt|cs|scala|dart|ex|exs|lua|vue|svelte|astro|html|css|scss|sql|sh|md|mdx|markdown|graphql|proto)$/i
const generated = /(?:^|[._-])(?:min|gen|generated|bundle|designer|pb|lock|map|g)\.[^.]+$|\.d\.ts$/i
const declaration =
  /\b(?:class|struct|interface|enum|type|protocol|func|function|def|impl|trait|fn|module|const|let|var|record)\s+([\w$]+)/
const busy = new Set()

function words(text) {
  return (
    text
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) || []
  )
}

function stem(word) {
  if (word.length < 4) return word
  return word
    .replace(/(ies|ied)$/, 'y')
    .replace(/([^s])s$/, '$1')
    .replace(/^(.{3,}?)(ing|ed|e)$/, '$1')
}

function query(text) {
  if (typeof text !== 'string' || text.length > 400 || /[\t\r\n]/.test(text) || unsafe(text))
    throw Error('Enter one line of up to 400 characters without credentials.')
  const paths = []
  const topic = text.replace(/([\p{L}\p{N}_./-]+\.[a-zA-Z]{1,10})(?::(\d{1,7}))?/gu, (s, file, line) => {
    if (!supported.test(file)) return s
    paths.push({ file: file.replace(/^\.\//, '').toLowerCase(), line: Number(line) || 0 })
    return ' '
  })
  const terms = new Map()
  for (const word of words(topic)) {
    if (word.length > 80 || stop.has(word)) continue
    if (!terms.has(stem(word))) terms.set(stem(word), word)
    if (terms.size === 14) break
  }
  if (!terms.size && !paths.length) throw Error('Include a topic, file path or symbol name.')
  const bits = new Map([...terms.keys()].map((word, i) => [word, 1 << i]))
  const names = (topic.match(/[\p{L}\p{N}_$]+/gu) || [])
    .filter((s) => /[a-z][A-Z]|_|\$/.test(s))
    .slice(0, 14)
    .map((s) => s.toLowerCase())
  return {
    labels: [...terms.values()],
    mask: (line) => {
      let mask = 0
      for (const word of words(line)) mask |= bits.get(stem(word)) || 0
      return mask
    },
    names,
    paths,
  }
}

function count(mask) {
  let n = 0
  for (; mask; mask &= mask - 1) n++
  return n
}

// Let Git interpret nested ignore files and global excludes, including for tracked paths.
// A failed or oversized listing must not silently widen the search.
async function allowedPaths(root) {
  let folder = root
  while (!fs.lstatSync(path.join(folder, '.git'), { throwIfNoEntry: false })) {
    const parent = path.dirname(folder)
    if (parent === folder) return null
    folder = parent
  }
  const list = async (flag) =>
    (await git(root, ['ls-files', '-z', '--cached', flag, '--exclude-standard', '--', '.'], 2500)).split(
      '\0'
    )
  try {
    const ignored = new Set(await list('--ignored'))
    const allowed = new Set()
    for (const file of await list('--others')) {
      if (!file || path.isAbsolute(file) || file.length > 512 || ignored.has(file)) continue
      allowed.add(file)
      for (
        let parent = path.dirname(file);
        parent !== '.' && !allowed.has(parent);
        parent = path.dirname(parent)
      )
        allowed.add(parent)
    }
    return allowed
  } catch {
    throw Error('Could not check Git exclusions. Open a smaller project or check the working tree.')
  }
}

// In plain folders, apply .gitignore rules conservatively. Additional editor exclusions
// apply in both modes. Never re-include an excluded path through a negation.
function exclusions(root, folder, gitMode, inherited) {
  const rules = inherited.slice()
  const names = ['.ignore', '.rgignore', '.cursorignore', '.codeiumignore', '.aiderignore']
  if (!gitMode) names.push('.gitignore')
  for (const name of names) {
    const file = path.join(root, folder, name)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) continue
    if (!stat.isFile() || stat.size > 32000) throw Error()
    const { text } = read(root, file)
    for (let pattern of text.split(/\r?\n/)) {
      pattern = pattern.trim()
      if (!pattern || /^[!#]/.test(pattern)) continue
      if (pattern.length > 200 || rules.length >= 256 || /[\\{}()]/.test(pattern)) throw Error()
      pattern = pattern.replace(/\/$/, '')
      const anchored = pattern.includes('/')
      pattern = pattern.replace(/^\//, '')
      rules.push((entry) =>
        path.matchesGlob(anchored ? path.relative(folder || '.', entry.path) : entry.name, pattern)
      )
    }
  }
  return rules
}

async function inventory(root, match, scan) {
  const allowed = await allowedPaths(root)
  const queue = [{ folder: '', inherited: [] }]
  const items = []
  let visited = 0
  outer: for (const { folder, inherited } of queue) {
    let entries, rules
    try {
      if (folder && fs.lstatSync(path.join(root, folder, '.git'), { throwIfNoEntry: false })) continue
      if ((await localPath(root, folder)) !== path.join(root, folder)) continue
      rules = exclusions(root, folder, !!allowed, inherited)
      entries = await files(root, folder)
    } catch {
      scan.partial = true
      continue
    }
    for (const entry of entries) {
      if (++visited > 7000 || Date.now() > scan.until) {
        scan.partial = true
        break outer
      }
      const { name, path: file } = entry
      if (
        file.length > 512 ||
        (allowed && !allowed.has(file)) ||
        excluded.test(name) ||
        privateName.test(name) ||
        /[\\\t\r\n]/.test(name) ||
        unsafe(name) ||
        rules.some((rule) => rule(entry))
      )
        continue
      if (entry.dir) {
        if (queue.length < 250) queue.push({ folder: file, inherited: rules })
        else scan.partial = true
      } else if (supported.test(name) && !generated.test(name)) {
        const lower = file.toLowerCase()
        const anchor = match.paths.find(({ file }) => lower === file || lower.endsWith('/' + file))
        const mask = match.mask(file)
        const priority = (anchor ? 100 : 0) + count(mask) * 3 + Number(/^(src|main|lib|app)\//i.test(file))
        items.push({ file, anchor, mask, priority })
      }
    }
  }
  return items.sort((a, b) => b.priority - a.priority)
}

function snippets(item, lines, match, frequency) {
  const { file, anchor, mask: pathMask } = item
  const masks = lines.map(match.mask)
  const seen = masks.reduce((a, b) => a | b, pathMask)
  if (!seen && !anchor) return []
  for (let i = 0; i < frequency.length; i++) if (seen & (1 << i)) frequency[i]++
  const focus = anchor?.line && anchor.line <= lines.length ? anchor.line - 1 : -1
  const candidates = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const hit = masks[i]
    if (!hit && i !== focus) continue
    let nearby = 0
    for (let j = Math.max(0, i - 2); j <= i + 4 && j < lines.length; j++) nearby |= masks[j]
    const lower = line.toLowerCase()
    const name = match.names.some((name) => lower.includes(name))
    const definition = declaration.exec(line)?.[1]
    const named = definition ? count(match.mask(definition)) : 0
    const score =
      (i === focus ? 300 : 0) +
      (name ? 9 : 0) +
      (named ? 5 + named * 2 : 0) +
      (anchor ? 24 : 0) +
      count(hit) * 4 +
      count(nearby) * 2 +
      count(pathMask)
    candidates.push({ i, score, mask: nearby | pathMask })
  }
  if (!candidates.length)
    candidates.push({ i: 0, score: (anchor ? 24 : 0) + count(pathMask), mask: pathMask })
  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]
  const second = candidates.find((row) => Math.abs(row.i - best.i) >= 7)
  return [best, second].filter(Boolean).map(({ i, score, mask }) => {
    const start = Math.max(0, i - 2)
    return {
      path: file,
      line: i + 1,
      start: start + 1,
      lines: lines.slice(start, i + 5).map((s) => {
        if (s.length <= 260) return s
        const column = match.labels.reduce((n, word) => {
          const at = s.toLowerCase().indexOf(word)
          return at < 0 ? n : Math.min(n, at)
        }, s.length)
        const offset = column === s.length ? 0 : Math.max(0, Math.min(s.length - 260, column - 70))
        return (offset ? '…' : '') + s.slice(offset, offset + 260) + (offset + 260 < s.length ? '…' : '')
      }),
      score,
      mask,
    }
  })
}

async function codeContext({ root, project }, question) {
  if (!root || !project || project.noFolder || root !== project.root) throw Error('Open a project first.')
  const match = query(question)
  if (busy.has(root)) throw Error('A search is running in this project. Try again when it finishes.')
  busy.add(root)
  try {
    const scan = { until: Date.now() + 8000, partial: false }
    const items = await inventory(root, match, scan)
    const frequency = match.labels.map(() => 0)
    const candidates = []
    let scanned = 0,
      bytes = 0,
      attempted = 0
    for (const item of items) {
      if (++attempted > 600 || Date.now() > scan.until) {
        scan.partial = true
        break
      }
      try {
        const full = await localPath(root, item.file)
        if (full !== path.join(root, item.file)) continue
        const stat = fs.lstatSync(full)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 192 * 1024) {
          scan.partial = true
          continue
        }
        if (bytes + stat.size > 8 * 1024 * 1024) {
          scan.partial = true
          break
        }
        const { text } = read(root, full)
        bytes += stat.size
        if (
          !text ||
          unsafe(text) ||
          /@generated\b|generated.{0,80}(?:do not edit|by\b)|auto(?:matically)?[- ]?generated/i.test(
            text.slice(0, 1500)
          )
        )
          continue
        const lines = text.split(/\r\n?|\n/)
        if (lines.length > 9000 || lines.some((line) => line.length > 1500)) {
          scan.partial = true
          continue
        }
        scanned++
        candidates.push(...snippets(item, lines, match, frequency))
      } catch {
        scan.partial = true
      }
    }
    // Weight uncommon terms across the files actually searched, then diversify by location.
    for (const row of candidates) {
      row.terms = match.labels.filter((word, i) => {
        if (!(row.mask & (1 << i))) return false
        row.score += 2 + Math.log2((1 + scanned) / (1 + frequency[i]))
        return true
      })
    }
    candidates.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line)
    const rows = candidates.slice(0, 16).map(({ score, mask, ...row }) => row)
    return { rows, scanned, partial: scan.partial }
  } finally {
    busy.delete(root)
  }
}
module.exports = { codeContext }
