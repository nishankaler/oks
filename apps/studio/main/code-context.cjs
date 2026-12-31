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
const testPath = /(?:^|[./_-])(?:tests?|specs?|__tests__)(?:[./_-]|$)/i
const testTitle = /^\s*(?:(?:test|it|describe)(?:\.\w+)*\s*\(\s*["'`]|(?:async\s+)?def\s+test_)/
const { draftLimit } = require('./shared/preload.cjs')
const busy = new Set()
const filler = new Set('want need add make then now says doesnt anywhere see please just change update'.split(' '))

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

function fileReferences(text) {
  const paths = []
  const topic = text.replace(
    /(?<![\p{L}\p{N}_./-])([\p{L}\p{N}_./-]{1,512}\.[a-zA-Z]{1,10})(?::(\d{1,7}))?/gu,
    (s, file, line) => {
      if (!supported.test(file)) return s
      paths.push({ file: file.replace(/^\.\//, '').toLowerCase(), line: Number(line) || 0 })
      return ' '
    }
  )
  return { paths, topic }
}

function symbolsIn(topic) {
  return [
    ...new Set(
      (topic.match(/[\p{L}\p{N}_$]+/gu) || []).filter(
        (s) => /[a-z][A-Z]|\w_\w|\$/.test(s) && s.length <= 80
      )
    ),
  ].slice(0, 14)
}

function query(text, preload, refs = []) {
  if (
    typeof text !== 'string' ||
    text.length > (preload ? draftLimit : 400) ||
    (!preload && /[\t\r\n]/.test(text)) ||
    unsafe(text)
  )
    throw Error('Enter one line of up to 400 characters without credentials.')
  const { paths, topic } = fileReferences(text)
  // Pinned paths still have to match the filtered inventory.
  for (const file of refs) paths.push({ file: file.toLowerCase(), exact: true })
  // In long specifications, identifiers often occur after paragraphs of prose.
  const names = symbolsIn(topic)
  const nav = !paths.length && !names.length && /\b(?:nav(?:[ -]?bar|igation)?|top[ -]?bar)\b/i.test(topic)
  const terms = new Map()
  for (const word of words(preload ? names.join(' ') + ' ' + topic : topic)) {
    if (word.length > 80 || stop.has(word) || (preload && (/^\d+$/.test(word) || (!names.length && filler.has(word))))) continue
    if (nav && /^(?:nav|navbar|navigation|topbar)$/.test(word)) {
      terms.set('nav', 'navigation')
      continue
    }
    if (!terms.has(stem(word))) terms.set(stem(word), word)
    if (terms.size === (preload ? 28 : 14)) break
  }
  if (!terms.size && !paths.length) throw Error('Include a topic, file path or symbol name.')
  const bits = new Map([...terms.keys()].map((word, i) => [word, 1 << i]))
  if (bits.has('nav')) {
    for (const term of ['navbar', 'navigation', 'header', 'topbar']) {
      if (!bits.has(term)) bits.set(term, bits.get('nav'))
    }
  }
  const limits =
    preload &&
    !paths.length &&
    !names.length &&
    !/["“”`]/.test(topic) &&
    /\b(?:limits?|maximum|counts?|thresholds?|ceilings?|caps?)\b/i.test(topic)
  // Include module names such as "watch" in searches for a "watcher" limit.
  if (limits) {
    for (const [word, bit] of bits) {
      if (word.length < 6 || !word.endsWith('er')) continue
      const base = word.slice(0, -2)
      if (!bits.has(base)) bits.set(base, bit)
    }
  }
  // Let explicit paths, symbols and quoted text keep their existing ranking.
  const question =
    preload &&
    !paths.length &&
    !names.length &&
    !/["“”`]|(?:^|\s)['‘]/.test(topic) &&
    /^(?:where|which|what|how|why|when|who)\b|\?\s*$/i.test(topic)
  return {
    nav: nav && bits.get('nav'),
    control: nav && (bits.get('button') || bits.get('link')),
    question,
    limits,
    tests: question && /\b(?:tests?|specs?|testing)\b/i.test(topic),
    labels: [...terms.values()],
    mask: (line) => {
      let mask = 0
      for (const word of words(line)) mask |= bits.get(stem(word)) || 0
      return mask
    },
    modules: preload && new Set(words(topic)),
    phrases: preload
      ? [...topic.matchAll(/["“`]([^"“”`\r\n]{5,100})["”`]/g)].slice(0, 6).map((m) => m[1])
      : [],
    names: names.map((s) => s.toLowerCase()),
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
async function allowedPaths(root, signal) {
  let folder = root
  while (!fs.lstatSync(path.join(folder, '.git'), { throwIfNoEntry: false })) {
    const parent = path.dirname(folder)
    if (parent === folder) return null
    folder = parent
  }
  const list = async (flag) =>
    (
      await git(
        root,
        ['ls-files', '-z', '--cached', flag, '--exclude-standard', '--', '.'],
        signal ? 350 : 2500,
        signal
      )
    ).split('\0')
  try {
    const [excluded, entries] = await Promise.all([list('--ignored'), list('--others')])
    const ignored = new Set(excluded)
    const allowed = new Set()
    for (const file of entries) {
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
  const allowed = await allowedPaths(root, scan.preload)
  const queue = [{ folder: '', inherited: [] }]
  const items = []
  const explicit = scan.preload && match.paths.length > 0
  let visited = 0
  outer: for (const { folder, inherited } of queue) {
    scan.signal?.throwIfAborted()
    if (scan.signal && busy.has(root)) return []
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
        if (
          explicit &&
          !match.paths.some((p) => !p.file.includes('/') || p.file.startsWith(file.toLowerCase() + '/'))
        )
          continue
        if (queue.length < 250) queue.push({ folder: file, inherited: rules })
        else scan.partial = true
      } else if (supported.test(name) && !generated.test(name)) {
        const lower = file.toLowerCase()
        const anchor = match.paths.find(
          ({ file, exact }) => lower === file || (!exact && (!explicit || !file.includes('/')) && lower.endsWith('/' + file))
        )
        if (explicit && !anchor) continue
        const mask = match.mask(file)
        const base = path.parse(name).name
        const moduleMatch =
          scan.preload && words(base).every((word) => match.modules.has(word) || match.mask(word))
        const priority =
          (anchor ? 100 : 0) +
          (moduleMatch ? 20 : 0) +
          count(mask) * 3 +
          Number(/^(src|main|lib|app)\//i.test(file))
        items.push({ file, anchor, mask, priority, moduleMatch })
      }
    }
  }
  return items.sort((a, b) => b.priority - a.priority)
}

function snippets(item, lines, match, frequency, side) {
  const { file, anchor, mask: pathMask } = item
  const preferred = match.question && match.tests === testPath.test(file)
  const masks = lines.map(match.mask)
  const seen = masks.reduce((a, b) => a | b, pathMask)
  if (!seen && !anchor) return []
  for (let i = 0; i < frequency.length; i++) if (seen & (1 << i)) frequency[i]++
  const focus = anchor?.line && anchor.line <= lines.length ? anchor.line - 1 : -1
  const navigation = match.nav && (pathMask & match.nav) && /\.(?:[cm]?[jt]sx?|html|vue|svelte|astro)$/i.test(file)
  const candidates = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const hit = masks[i]
    const quoted = match.phrases.find((phrase) => line.includes(phrase))
    if (!hit && i !== focus && !quoted) continue
    let nearby = 0
    for (let j = Math.max(0, i - 2); j <= i + 4 && j < lines.length; j++) nearby |= masks[j]
    const lower = line.toLowerCase()
    const name = match.names.some((name) => lower.includes(name))
    const definition = declaration.exec(line)?.[1]
    const named = definition ? count(match.mask(definition)) : 0
    const exact = match.modules && definition && match.names.includes(definition.toLowerCase())
    const control = navigation && (hit & match.control) && /^\s*<(?:button|a|link)\b/i.test(line)
    const score =
      (i === focus ? 300 : 0) +
      (control ? 28 : navigation && /<(?:nav|header)\b/i.test(line) ? 10 : 0) +
      // Reward distinct terms across the visible excerpt before pruning to two hits per file.
      (match.question ? count(nearby | pathMask) * 3 : 0) +
      (preferred ? 8 : 0) +
      (match.tests && testTitle.test(line) ? 8 : 0) +
      (match.limits && pathMask && item.moduleMatch && named >= 2 && /\bconst [A-Z_0-9]+\s*=\s*\d/.test(line)
        ? 32
        : 0) +
      (quoted ? 48 : 0) +
      (exact ? 90 : name ? 9 : 0) +
      (named ? 5 + named * 2 : 0) +
      (anchor ? 24 : 0) +
      count(hit) * 4 +
      count(nearby) * 2 +
      count(pathMask)
    candidates.push({ i, score, quoted, control, mask: nearby | pathMask })
  }
  if (!candidates.length)
    candidates.push({ i: 0, score: (anchor ? 24 : 0) + count(pathMask), mask: pathMask })
  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]
  const second = candidates.find((row) => Math.abs(row.i - best.i) >= (side ? 32 : 7))
  return [best, second].filter(Boolean).map(({ i, score, mask, quoted, control }) => {
    const start = Math.max(0, i - (side ? 8 : 2))
    return {
      path: file,
      ...(quoted && { quoted }),
      ...(control && match.modules && { navigation: true }),
      line: i + 1,
      start: start + 1,
      lines: lines.slice(start, i + (side ? 24 : 5)).map((s) => {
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

function fileVersion(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
}

async function codeContext({ root, project, declarations, refs }, question, signal) {
  const preload = declarations && signal
  if (!root || !project || project.noFolder || root !== project.root) throw Error('Open a project first.')
  const match = query(question, preload, refs)
  if (
    preload &&
    !match.paths.length &&
    !match.names.length &&
    !match.labels.some((word) => word.length >= 4)
  )
    return { rows: [], scanned: 0, partial: false }
  if (busy.has(root)) throw Error('A search is running in this project. Try again when it finishes.')
  // Background predictions yield to explicit searches, including Ask the codebase.
  if (!signal) busy.add(root)
  try {
    const scan = { until: Date.now() + (preload ? 350 : signal ? 1200 : 8000), partial: false, preload, signal }
    const items = await inventory(root, match, scan)
    // A slow inventory must still leave a short window to read the best matches.
    if (preload) scan.until = Date.now() + 150
    // For several named symbols, advance through new files on successive scans.
    // Revisit known definitions first. Only the worker owns this short-lived index.
    const lookup = preload && declarations && !match.paths.length && match.names.length >= 2
    if (lookup) {
      const tests = /\b(?:tests?|specs?)\b.{0,40}\b(?:for|cover|assert|check|verify)\b|\b(?:update|change|fix|add) (?:[\w-]+ ){0,4}(?:tests?|specs?)\b/i.test(question)
      for (const item of items) {
        if (!tests && !testPath.test(item.file)) item.priority += 32
        if (words(path.dirname(item.file)).some((w) => w.length >= 4 && match.modules.has(w)))
          item.priority += 6
        const names = declarations.get(item.file)
        if (names) item.priority += match.names.some((name) => names.includes(name)) ? 100 : -100
      }
      items.sort((a, b) => b.priority - a.priority)
    }
    const frequency = match.labels.map(() => 0)
    const candidates = []
    let scanned = 0,
      bytes = 0,
      attempted = 0
    for (const item of items) {
      signal?.throwIfAborted()
      if (signal && busy.has(root)) break
      if (lookup && item.priority < 0) break
      if (++attempted > (lookup ? 160 : preload ? 48 : signal ? 100 : 600) || Date.now() > scan.until) {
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
        if (bytes + stat.size > (lookup ? 2 * 1024 * 1024 : preload ? 512 * 1024 : (signal ? 1 : 8) * 1024 * 1024)) {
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
        if (lookup) {
          const names = [...text.matchAll(new RegExp(declaration, 'g'))].map((m) => m[1].toLowerCase())
          if (declarations.size < 1200) declarations.set(item.file, names.slice(0, 160))
          if (!match.names.some((name) => names.includes(name))) continue
        }
        scanned++
        const rows = snippets(item, lines, match, frequency, !!refs)
        if (preload) for (const row of rows) row.version = fileVersion(stat)
        candidates.push(...rows)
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
    const result = { rows, scanned, partial: scan.partial }
    if (refs) {
      const named = match.paths.filter((entry) => !entry.exact)
      if (
        named.length &&
        !rows.some((row) => {
          const path = row.path.toLowerCase()
          return named.some((entry) => path === entry.file || path.endsWith('/' + entry.file))
        })
      )
        return { ...result, missing: true }
    }
    return result
  } finally {
    if (!signal) busy.delete(root)
  }
}
module.exports = { codeContext, fileReferences, fileVersion, symbolsIn }
