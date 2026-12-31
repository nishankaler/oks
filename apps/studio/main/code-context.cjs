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
const cFamily = /\.(?:c|cc|cpp|h|hpp)$/i
const signature =
  /^[ \t]*(?!return\b)(?:\[\[[^\]\n]+\]\][ \t]+)?(?:[\w:<>*&]+[ \t]+){1,7}(?:[\w:]+::)?(\w+)[ \t]*\(/
const sourceFile = (file) =>
  !testPath.test(file) && !/(?:^|\/)(?:docs?|benchmarks?|examples?)\/|\.(?:mdx?|markdown)$/i.test(file)
const testTitle = /^\s*(?:(?:test|it|describe)(?:\.\w+)*\s*\(\s*["'`]|(?:async\s+)?def\s+test_)/
const { draftLimit, searchText } = require('./shared/preload.cjs')
const busy = new Set()
const filler = new Set(
  'want need add make then now says doesnt anywhere see please just change update'.split(' ')
)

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

// Apply a requested split only when each file belongs to exactly one group.
// Ambiguous hints stay ungrouped for the selected model to resolve.
function requestedGroups(text, rows) {
  if (rows.length < 2) return
  const labels = [
    ...text.matchAll(
      /\b(?:(first|second|third|fourth|fifth|sixth) (?:patch|commit)|(?:patch|commit) #?([1-6]))\b/gi
    ),
  ]
  const ordinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth']
  if (labels.some((m, i) => m[1]?.toLowerCase() !== ordinals[i] && Number(m[2]) !== i + 1)) return
  const sections = labels.length
    ? labels.map((label, i) => text.slice(label.index + label[0].length, labels[i + 1]?.index))
    : text.split(/(?:[.!?;]\s+|\n+)(?:(?:in|make|use|create|do|send) )?(?:a )?separate (?:patch|commit)\b/i)
  if (sections.length < 2 || sections.length > rows.length) return
  const files = sections.map((section) => fileReferences(section).paths)
  if (files.every((group) => group.length)) {
    const assigned = new Map()
    for (const [i, group] of files.entries()) {
      for (const ref of group) {
        const matches = rows.filter((row) => {
          const name = row.path.toLowerCase()
          return name === ref.file || (!ref.file.includes('/') && name.endsWith('/' + ref.file))
        })
        if (matches.length !== 1 || assigned.has(matches[0])) return
        assigned.set(matches[0], i + 1)
      }
    }
    if (assigned.size === rows.length) return rows.map((row) => ({ ...row, batch: assigned.get(row) }))
    return
  }
  if (files.some((group) => group.length)) return
  const topics = sections.map(
    (s) => new Set(words(s).map((w) => (/^(?:navigation|navbar)$/.test(w) ? 'nav' : w)))
  )
  const groups = rows.map((row) => {
    const terms = words(path.parse(row.path).name).filter(
      (word) => word.length >= 3 && !stop.has(word) && !/^(?:tests?|specs?|index|main)$/.test(word)
    )
    const matches = topics.filter((topic) => terms.some((term) => topic.has(term)))
    return matches.length === 1 ? topics.indexOf(matches[0]) + 1 : 0
  })
  if (!groups.includes(0) && new Set(groups).size === sections.length)
    return rows.map((row, i) => ({ ...row, batch: groups[i] }))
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

function wantsTests(text) {
  return /\b(?:tests?|specs?|testing)\b/i.test(
    text.replace(
      /\b(?:not|no|without|skip|ignore|except|don['’]?t|do not) (?:(?:run(?:ning)?|change|touch|edit|modify|update) )?(?:(?:(?:shell|external) )?(?:shell|commands?|tools?|services?|builds?|lint)(?:, ?(?:and |or )?| (?:and|or) ))*(?:a |the |any )?(?:tests?|specs?)\b/gi,
      ''
    )
  )
}

function query(text, preload, refs = []) {
  if (
    typeof text !== 'string' ||
    text.length > (preload ? draftLimit : 400) ||
    (!preload && /[\t\r\n]/.test(text)) ||
    unsafe(text)
  )
    throw Error('Enter one line of up to 400 characters without credentials.')
  const { paths, topic } = fileReferences(preload ? searchText(text) : text)
  // Pinned paths still have to match the filtered inventory.
  for (const file of refs) paths.push({ file: file.toLowerCase(), exact: true })
  // In long specifications, identifiers often occur after paragraphs of prose.
  const names = symbolsIn(topic)
  const calls = preload
    ? [
        ...new Set(
          [...topic.matchAll(/\b([a-zA-Z_$][\w$]{1,60})\s*\(|\b\w+\.([a-zA-Z_$][\w$]{1,60})\b/g)]
            .map((m) => m[1] || m[2])
            .filter((s) => !stop.has(s.toLowerCase()))
        ),
      ].slice(0, 5)
    : []
  const named = preload && topic.match(/\b([a-zA-Z_$][\w$]{2,60}) (?:function|method|class)\b/i)?.[1]
  const identifiers = new Set(preload ? [...names, ...calls].map((word) => word.toLowerCase()) : [])
  if (
    named &&
    !stop.has(named.toLowerCase()) &&
    !/^(?:actual|real|main|new|existing|this|that)$/i.test(named)
  )
    identifiers.add(named.toLowerCase())
  const related =
    preload &&
    /\b(?:add|implement|edit|fix|change|replace|support|update|remove|rename|let|allow)\b/i.test(topic)
  const types =
    related &&
    /\b(?:types?|typings|types? declarations?)\b/i.test(topic) &&
    !/\b(?:leave|skip|ignore|without|except|don['’]?t|do not|no)\b[^.;\n]{0,42}\b(?:types?|typings)\b/i.test(
      topic
    )
  const checks =
    related &&
    /\b(?:fix|adjust|add|change|update|include|write)\b[^.;\n]{0,45}\b(?:tests?|specs?)\b/i.test(topic) &&
    !/\b(?:leave|skip|ignore|without|except|don['’]?t|do not|no)\b[^.;\n]{0,42}\b(?:tests?|specs?)\b/i.test(
      topic
    )
  const cli = preload && /\b(?:cli|command[ -]line)\b/i.test(topic)
  const nav = !paths.length && !names.length && /\b(?:nav(?:[ -]?bar|igation)?|top[ -]?bar)\b/i.test(topic)
  const terms = new Map()
  for (const word of words(preload ? names.join(' ') + ' ' + topic : topic)) {
    if (
      word.length > 80 ||
      stop.has(word) ||
      (preload && (/^\d+$/.test(word) || (!names.length && filler.has(word))))
    )
      continue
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
    /^(?:where|which|what|how|why|when|who)\b|^(?:do|does|did|can|is|are|has|have)\b[^?\n]*\?|\?\s*$/i.test(
      topic
    )
  const operations = new Set()
  const tests = preload && wantsTests(topic)
  const source = identifiers.size > 0 && !tests && !paths.length
  if (question && !tests) {
    // Connect action nouns to the operations they name, e.g. validation
    // to validate and formatter to format. Keep exact identifiers separate.
    for (const [word, bit] of [...bits]) {
      if (word.length < 7) continue
      const variants = word.endsWith('ation')
        ? [word.slice(0, -3), word.slice(0, -5)]
        : word.endsWith('er')
          ? [word.slice(0, -2).replace(/(.)\1$/, '$1')]
          : []
      for (const variant of variants) {
        if (variant.length < 4 || bits.has(variant)) continue
        bits.set(variant, bit)
        operations.add(variant)
        operations.add(variant + 'e')
      }
    }
    if (bits.has('regular') && bits.has('expression')) {
      const both = bits.get('regular') | bits.get('expression')
      for (const term of ['regexp', 'regex']) if (!bits.has(term)) bits.set(term, both)
    }
    const transform = bits.get('strip') || bits.get('remov')
    if (transform)
      for (const term of ['replac', 'trim', 'strip']) if (!bits.has(term)) bits.set(term, transform)
    // A request can spell a filename as separate words (e.g. "cache policy").
    const parts = words(topic)
    for (let i = 1; i < parts.length; i++) {
      const a = bits.get(stem(parts[i - 1]))
      const b = bits.get(stem(parts[i]))
      const joined = stem(parts[i - 1] + parts[i])
      if (a && b && !bits.has(joined)) bits.set(joined, a | b)
    }
    for (const [word, short] of Object.entries({
      configuration: 'config',
      directory: 'dir',
      database: 'db',
      repository: 'repo',
      terminal: 'pty',
      argument: 'arg',
      environment: 'env',
      authentication: 'auth',
    })) {
      const bit = bits.get(stem(word))
      if (bit && !bits.has(short)) bits.set(short, bit)
    }
  }
  // A scan sees the same identifiers in many files. Avoid stemming and
  // matching common words on every line. Discard this cache with the query.
  const known = new Map()
  return {
    cli,
    implementation:
      question &&
      !tests &&
      !/\b(?:readme|docs?|documentation|guide|examples?|tutorial|described)\b/i.test(topic) &&
      /\b(?:where|how) (?:do|does|is|are)\b/i.test(topic),
    stream: cli && topic.match(/\bstd(?:in|out|err)\b/i)?.[0].toLowerCase(),
    identifiers,
    operations,
    transform: question && (bits.get('strip') || bits.get('remov')),
    stems: [...new Set([...names, ...calls].flatMap(words).filter((word) => word.length >= 4))],
    source,
    lookup:
      source &&
      identifiers.size === 1 &&
      (names.length || calls.length) &&
      !related &&
      /\b(?:where['’]?s?|show me|find|defined|implementation|implemented)\b/i.test(topic)
        ? [...identifiers][0]
        : undefined,
    calls,
    types,
    checks,
    interval:
      question && /\b(?:more often|frequency|interval|recurring|how (?:often|frequently))\b/i.test(topic),
    failures: question && /\b(?:fail(?:ed|s|ure)?|error|exception|rejects?|invalid)\b/i.test(topic),
    fraction: question && /\b(?:fraction|percent(?:age)?|ratio|proportion)\b/i.test(topic),
    quantity:
      question &&
      /\b(?:how (?:many|long|much|often|large|big|far|fast)|limits?|maximum|minimum|threshold|fraction|percentage|duration|timeout|quota|more often|at least|how frequently)\b/i.test(
        topic
      ),
    nav: nav && bits.get('nav'),
    control: nav && (bits.get('button') || bits.get('link')),
    question,
    limits,
    tests: question && tests,
    labels: [...terms.values()],
    mask: (line) => {
      let mask = 0
      for (const word of words(line)) {
        const hit = known.get(word)
        if (hit !== undefined) mask |= hit
        else {
          const bit = bits.get(stem(word)) || 0
          if (known.size < 8192) known.set(word, bit)
          mask |= bit
        }
      }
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
async function allowedPaths(root, signal, paths) {
  let folder = root
  while (!fs.lstatSync(path.join(folder, '.git'), { throwIfNoEntry: false })) {
    const parent = path.dirname(folder)
    if (parent === folder) return null
    folder = parent
  }
  // An explicit file under a named folder can only match that folder.
  // Narrow both Git lists equally, including any sibling tests or types.
  const scope =
    paths?.length &&
    paths.length <= 24 &&
    paths.every(
      ({ file }) => file.includes('/') && !file.startsWith('/') && !file.split('/').includes('..')
    )
      ? [...new Set(paths.map(({ file }) => ':(literal,icase)' + path.dirname(file) + '/'))]
      : ['.']
  const list = async (flag) =>
    (
      await git(
        root,
        ['ls-files', '-z', '--cached', flag, '--exclude-standard', '--', ...scope],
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
  const allowed = await allowedPaths(root, scan.preload, scan.preload && match.paths)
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
      entries = await files(root, folder, true)
      rules = exclusions(root, folder, !!allowed, inherited)
    } catch {
      scan.partial = true
      continue
    }
    // A module such as getTotal/index.ts can be beyond the directory cap.
    // Prioritize matching entries without changing any traversal limit or filter.
    if (match.identifiers.size && entries.length > 1)
      entries.sort(
        (a, b) =>
          Number(match.identifiers.has(b.name.toLowerCase())) -
          Number(match.identifiers.has(a.name.toLowerCase()))
      )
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
      } else if (
        supported.test(name) &&
        (!generated.test(name) ||
          (scan.preload &&
            /\.d\.ts$/i.test(name) &&
            (match.types || match.paths.some((p) => p.file.endsWith('.d.ts')))))
      ) {
        const lower = file.toLowerCase()
        const anchor = match.paths.find(
          ({ file, exact }) =>
            lower === file || (!exact && (!explicit || !file.includes('/')) && lower.endsWith('/' + file))
        )
        const declarationFile = /\.d\.ts$/i.test(name)
        const companion =
          scan.preload &&
          !anchor &&
          ((match.types && declarationFile) || (match.checks && testPath.test(name))) &&
          match.paths.some((p) => {
            const source = p.file.replace(/\.[^.]+$/, '')
            const other = lower.replace(/\.(?:d|test|spec)\.[^.]+$/, '')
            return source === other || (!source.includes('/') && other.endsWith('/' + source))
          })
        if (explicit && !anchor && !companion) continue
        if (!anchor && declarationFile && !match.types) continue
        const mask = match.mask(file)
        const base = path.parse(name).name
        const moduleMatch =
          scan.preload && words(base).every((word) => match.modules.has(word) || match.mask(word))
        const module =
          match.identifiers.has(base.toLowerCase()) ||
          (base === 'index' && match.identifiers.has(path.basename(folder).toLowerCase()))
        const priority =
          (module ? 55 : 0) +
          (match.source && sourceFile(file) ? 42 : 0) +
          (match.source && match.stems.some((word) => base.toLowerCase().includes(word)) ? 9 : 0) +
          (anchor ? 100 : companion ? 60 : 0) +
          (match.cli && /(?:^|\/)(?:bin\/|cli[./-])/i.test(file) ? 26 : 0) +
          (match.types && declarationFile ? 8 : 0) +
          (moduleMatch ? 20 : 0) +
          (match.question && match.tests === testPath.test(file) ? 5 : 0) +
          (match.question && count(mask) >= 2 && !testPath.test(file) ? 7 : 0) +
          (scan.preload && match.nav && /\.(?:css|scss)$/i.test(file) ? 6 : 0) +
          count(mask) * 3 +
          Number(/^(src|main|lib|app)\//i.test(file))
        items.push({ file, anchor, mask, priority, moduleMatch, companion })
      }
    }
  }
  return items.sort((a, b) => b.priority - a.priority)
}

// Capture a short, contiguous implementation only when the request names
// the call. Keep indentation boundaries and stop at the next definition.
function implementation(lines, i) {
  const indent = lines[i].match(/^\s*/)[0].length
  const python = /^\s*(?:async\s+)?def\s/.test(lines[i])
  const body = [lines[i]]
  for (const line of lines.slice(i + 1, i + 35)) {
    if (line.length > 260) break
    const outside = line.trim() && line.search(/\S/) <= indent
    if (outside && !/^\s*[)}]/.test(line)) break
    body.push(line)
    if (!python && outside && /^\s*}/.test(line)) break
  }
  return body.length > 7 ? body : undefined
}

function snippets(item, lines, match, frequency, side) {
  const { file, anchor, mask: pathMask } = item
  const preferred = match.question && match.tests === testPath.test(file)
  const masks = lines.map(match.mask)
  const seen = masks.reduce((a, b) => a | b, pathMask)
  const command = match.cli && /(?:^|\/)(?:bin\/|cli[./-])/i.test(file)
  if (!seen && !anchor && !item.companion && !command) return []
  for (let i = 0; i < frequency.length; i++) if (seen & (1 << i)) frequency[i]++
  const focus = anchor?.line && anchor.line <= lines.length ? anchor.line - 1 : -1
  const navigation =
    match.nav && pathMask & match.nav && /\.(?:[cm]?[jt]sx?|html|vue|svelte|astro)$/i.test(file)
  const candidates = []
  let scope
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const hit = masks[i]
    if (scope && line.trim() && line.search(/\S/) <= scope.indent) scope = undefined
    if (hit && match.modules) {
      const owner = /^\s*(?:export\s+)?(?:class|struct|module|impl)\s+(\w+)/.exec(line)
      if (owner && match.modules.has(owner[1].toLowerCase()))
        scope = { indent: line.search(/\S/), mask: match.mask(owner[1]) }
    }
    const quoted = match.phrases.find((phrase) => line.includes(phrase))
    const argv =
      command &&
      (match.stream
        ? line.toLowerCase().includes(match.stream)
        : /\b(?:process\.argv|sys\.argv|parseArgs|add_argument|argparse|commander|yargs)\b/.test(line))
    // The number that answers a limit question is often below a matching
    // comment or declaration. Rank that comparison with its nearby words.
    const numeric = match.quantity && !match.tests && /(?:^|[\s(=<>])\d/.test(line)
    const assignment =
      numeric && /^\s*(?:export\s+)?(?:const|let|var|static|pub\s+const)\s+([\w$]+)\s*[:=]/.exec(line)
    const limit =
      numeric &&
      (/\b(?:return|if)\b.+[<>]/.test(line) ||
        (assignment &&
          /max|min|limit|budget|cap|threshold|quota|interval|lifetime|timeout/i.test(assignment[1])) ||
        (!/^\s*(?:\/|\*)/.test(line) &&
          /\b(?:at least|at most|must be|up to|must not exceed)\s+\d/i.test(line)))
    const amount = limit || assignment
    if (!hit && i !== focus && !quoted && !argv && !amount) continue
    let nearby = 0
    for (let j = Math.max(0, i - 2); j <= i + 4 && j < lines.length; j++) nearby |= masks[j]
    const lower = line.toLowerCase()
    const name = match.names.some((name) => lower.includes(name))
    const native = match.identifiers.size && cFamily.test(file) && signature.exec(line)?.[1]
    const body =
      native &&
      match.identifiers.has(native.toLowerCase()) &&
      /^[^;]*\{/.test(lines.slice(i, i + 4).join(' '))
    const definition = declaration.exec(line)?.[1] || native
    const named = definition ? count(match.mask(definition)) : 0
    if (scope && named) nearby |= scope.mask
    const operation =
      definition &&
      match.operations.has(definition.toLowerCase()) &&
      /\b(?:function|def|fn|func)\s+/.test(line)
    const exact = definition && match.identifiers.has(definition.toLowerCase())
    const symbol =
      match.calls.length &&
      line.match(
        /^\s*(?:(?:export|public|private|static|default|async|declare|function|def|fn|get|set)\s+)*([\w$]+)\s*\(/
      )?.[1]
    const called = (symbol && match.calls.includes(symbol)) || body
    const transform = hit & match.transform && count(hit) > 1 && /\b(?:replace|trim|strip)\s*\(/.test(line)
    const explained =
      match.question &&
      named >= 3 &&
      /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|def|fn)\b/.test(line)
    const control = navigation && hit & match.control && /^\s*<(?:button|a|link)\b/i.test(line)
    // Include a nearby method header when a numeric comparison sits a
    // few lines into its body. Digits inside type names are not limits.
    if (limit && pathMask && !hit) {
      for (let j = Math.max(0, i - 8); j < i - 2; j++) nearby |= masks[j]
    }
    const quantity = amount && (hit || (pathMask && nearby) || (limit && count(nearby) >= 2))
    const fraction = quantity && limit && match.fraction && /(?:\s\/\s|[<>=]\s*0\.\d)/.test(line)
    const duration =
      quantity && match.interval && /(?:interval|at least \d+ (?:second|minute|hour))/i.test(line)
    const specific =
      quantity &&
      limit &&
      (named >= 2 || (item.moduleMatch && count(nearby | pathMask) >= 2) || fraction || duration)
    if (amount && !quantity) continue
    const score =
      (quantity ? (limit ? 37 : hit || count(nearby) >= 3 ? 21 : 10) : 0) +
      (fraction ? 44 : 0) +
      (duration ? 24 : 0) +
      (quantity && /[<>]=?\s*\d+[0-9_]*(?:\s*\*|\.\d)/.test(line) ? 14 : 0) +
      (quantity && item.moduleMatch ? 19 : 0) +
      (quantity && limit && named >= 2 ? 20 : 0) +
      (i === focus ? 300 : 0) +
      (called ? 80 : transform ? 42 : operation ? 32 : 0) +
      (scope && named ? 10 : 0) +
      (argv ? 70 : command && !testPath.test(file) && !/examples?\//i.test(file) ? 25 : 0) +
      (control ? 28 : navigation && /<(?:nav|header)\b/i.test(line) ? 10 : 0) +
      // Reward distinct terms across the visible excerpt before pruning to two hits per file.
      (match.question ? count(nearby | pathMask) * 3 : 0) +
      (preferred ? 8 : 0) +
      (match.tests && testTitle.test(line) ? 8 : 0) +
      (match.tests &&
      match.failures &&
      testTitle.test(line) &&
      /\b(?:fail(?:ed|s|ure)?|error|exception|rejects?|invalid)\b/i.test(line)
        ? 19
        : 0) +
      (match.limits &&
      !match.tests &&
      pathMask &&
      item.moduleMatch &&
      named >= 2 &&
      /\bconst [A-Z_0-9]+\s*=\s*\d/.test(line)
        ? 32
        : 0) +
      (quoted ? 48 : 0) +
      (exact ? 90 : name ? 9 : 0) +
      (named ? 5 + named * 2 : 0) +
      (anchor ? 24 : 0) +
      count(hit) * 4 +
      count(nearby) * 2 +
      count(pathMask)
    candidates.push({
      i,
      score,
      quoted,
      control,
      code: argv || operation || transform || called || explained,
      expand: called || explained,
      specific,
      mask: nearby | pathMask,
    })
  }
  if (!candidates.length)
    candidates.push({ i: 0, score: (anchor ? 24 : 0) + count(pathMask), mask: pathMask })
  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]
  const second = candidates.find((row) => Math.abs(row.i - best.i) >= (side ? 32 : 7))
  return [best, second]
    .filter(Boolean)
    .map(({ i, score, mask, quoted, control, code, expand, specific }) => {
      const start = Math.max(0, i - (side ? 8 : 2))
      return {
        path: file,
        ...(quoted && { quoted }),
        ...(specific && { limit: true }),
        ...(specific && match.interval && { validation: intervalRule(lines, i) }),
        ...(code && { implementation: true }),
        ...(expand && lines[i].length <= 260 && { body: implementation(lines, i) }),
        ...((item.companion || (match.types && !anchor && /\.d\.ts$/i.test(file))) && { companion: true }),
        ...(control &&
          match.modules && {
            navigation: true,
            siblings: layoutClasses(lines, i),
            container: lines
              .slice(Math.max(0, i - 18), i)
              .reverse()
              .find((s) => /<(?:nav|header|div|ul|section)\b[^>]*\bclass(?:Name)?=["']/i.test(s))
              ?.match(/\bclass(?:Name)?=["']([^"']+)["']/)?.[1],
          }),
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

// A numeric interval can be unitless at its declaration. Keep the comparison
// and adjacent human-readable units when they refer to that same constant.
function intervalRule(lines, index) {
  const name = /\bconst\s+([A-Z_][A-Z0-9_]*)\s*=/.exec(lines[index])?.[1]
  if (!name) return
  const i = lines.findIndex(
    (s, n) =>
      Math.abs(n - index) >= 7 &&
      /[<>]/.test(s) &&
      s.includes(name) &&
      s.split(/[^\w$]+/).includes(name) &&
      lines.slice(n, n + 4).some((line) => /\d+\s*(?:ms|seconds?|minutes?|hours?|days?)\b/i.test(line))
  )
  if (i === -1) return
  const start = Math.max(0, i - 2)
  const selected = lines.slice(start, i + 5)
  if (selected.every((line) => line.length <= 260))
    return { start: start + 1, line: i + 1, lines: selected }
}

// A new control shares space with the outer row and adjacent links.
function layoutClasses(lines, index) {
  const above = lines.slice(Math.max(0, index - 48), index)
  const start = above.findLastIndex((s) => /<\/?header\b/i.test(s))
  if (start < 0 || /<\/header\b/i.test(above[start])) return []
  return above
    .slice(start)
    .flatMap((s) =>
      [...s.matchAll(/<(?:div|nav|a|link|ul)\b[^>]*\bclass(?:Name)?=["']([^"']+)["']/gi)].flatMap((m) =>
        m[1].split(/\s+/)
      )
    )
}

// Match static classes in already filtered files. Keep selectors and
// breakpoints as source lines. A missed selector is a reason to read, not guess.
function layoutRules(styles, rows) {
  const classes = new Set(rows.flatMap((row) => row.container?.split(/\s+/) || []))
  const controls = new Set(
    rows.flatMap(
      (row) =>
        row.lines[row.line - row.start].match(/\bclass(?:Name)?=["']([^"']+)["']/)?.[1].split(/\s+/) || []
    )
  )
  if (!classes.size && !controls.size) return []
  const siblings = new Set(rows.flatMap((row) => row.siblings))
  const rules = []
  const spacing = []
  let sizing
  for (const { file, lines, version } of styles) {
    for (const [i, line] of lines.entries()) {
      if (!line.includes('.') || !/[,{]/.test(line)) continue
      const names = [...line.matchAll(/\.([\w-]+)/g)].map((m) => m[1])
      const parent = names.some((name) => classes.has(name))
      const control = !sizing && line.includes('{') && names.some((name) => controls.has(name))
      const adjacent = line.includes('{') && names.some((name) => siblings.has(name))
      if (!parent && !control && !adjacent) continue
      const start = Math.max(0, i - 5)
      const media = lines.slice(start, i + 1).findLastIndex((s) => /@media\b.*\bwidth\s*:/.test(s))
      const at = media >= 0 ? start + media : i
      const block = lines.slice(at, at + 7)
      const end = block.findIndex((s, j) => j >= i - at && s.includes('}'))
      const source = end < 0 ? block : block.slice(0, end + 1)
      if (source.some((s) => s.length > 260)) continue
      if (rules.some((r) => r.path === file && r.start === at + 1)) continue
      const rule = {
        path: file,
        version,
        line: i + 1,
        start: at + 1,
        lines: source,
        layout: true,
        responsive: media >= 0,
        terms: [],
      }
      if (
        parent &&
        source.some((s) =>
          /\b(?:display|gap|width|grid-template-columns|flex-wrap|white-space)\s*:/.test(s)
        )
      )
        rules.push(rule)
      else if (control && source.some((s) => /\b(?:padding(?:-inline)?|min-width|white-space)\s*:/.test(s)))
        sizing = rule
      else if (
        adjacent &&
        media < 0 &&
        spacing.length < 12 &&
        source.some((s) => /\b(?:gap|width|padding(?:-inline)?)\s*:/.test(s))
      )
        spacing.push(rule)
    }
  }
  const layout = rules.sort((a, b) => Number(b.responsive) - Number(a.responsive)).slice(0, 3)
  const result = sizing ? [...layout, sizing] : layout
  const fixed = result.filter((r) => r.responsive || r === sizing)
  const parents = result.filter((r) => !fixed.includes(r))
  const related = spacing
    .filter((r) => r.path === parents[0]?.path)
    .sort(
      (a, b) =>
        Number(b.lines.some((s) => /padding-inline\s*:/.test(s))) -
        Number(a.lines.some((s) => /padding-inline\s*:/.test(s)))
    )
  if (!related.length || parents.some((r) => r.path !== parents[0].path)) return result
  // Pack selected source lines with explicit numbers instead of spending
  // the layout budget on braces and alignment properties.
  const selected = new Map()
  const budget = (4 - fixed.length) * 7
  for (const row of [...parents, ...related]) {
    const entries = row.lines.flatMap((line, i) =>
      row.start + i === row.line ||
      /\b(?:gap|width|padding(?:-inline)?|grid-template-columns|flex-wrap|white-space)\s*:/.test(line) ||
      (parents.includes(row) && /\bdisplay\s*:/.test(line))
        ? [[row.start + i, line]]
        : []
    )
    if (selected.size + entries.length > budget) {
      if (parents.includes(row)) return result
      continue
    }
    for (const [n, line] of entries) selected.set(n, line)
  }
  const ordered = [...selected.keys()].sort((a, b) => a - b)
  for (let i = 0; i < ordered.length; i += 7) {
    const numbers = ordered.slice(i, i + 7)
    fixed.push({
      ...parents[0],
      start: numbers[0],
      line: numbers[0],
      numbers,
      lines: numbers.map((n) => selected.get(n)),
    })
  }
  return fixed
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
    const styles = []
    const frequency = match.labels.map(() => 0)
    const candidates = []
    let scanned = 0,
      bytes = 0,
      attempted = 0
    for (const item of items) {
      signal?.throwIfAborted()
      if (signal && busy.has(root)) break
      if (lookup && item.priority < 0) break
      if (
        ++attempted > (lookup ? 160 : match.question ? 80 : preload ? 48 : signal ? 100 : 600) ||
        Date.now() > scan.until
      ) {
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
        if (
          bytes + stat.size >
          (lookup
            ? 2 * 1024 * 1024
            : preload && !match.question
              ? 512 * 1024
              : (signal ? 1 : 8) * 1024 * 1024)
        ) {
          scan.partial = true
          break
        }
        const { text } = read(root, full)
        bytes += stat.size
        // For a single explicit lookup, avoid scoring unrelated files at all.
        if (match.lookup && !text.toLowerCase().includes(match.lookup)) continue
        if (unsafe(text)) {
          if (preload && item.anchor) scan.filtered = true
          continue
        }
        if (
          !text ||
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
          if (cFamily.test(item.file))
            for (const m of text.matchAll(new RegExp(signature, 'gm'))) names.push(m[1].toLowerCase())
          if (declarations.size < 1200) declarations.set(item.file, names.slice(0, 160))
          if (!match.names.some((name) => names.includes(name))) continue
        }
        if (preload && match.nav && /\.(?:css|scss)$/i.test(item.file))
          styles.push({ file: item.file, lines, version: fileVersion(stat) })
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
    // Compare different files, not two excerpts from the same implementation.
    // A clear lead across several terms rarely benefits from a second model.
    if (match.question && (rows[0]?.terms.length >= 3 || rows[0]?.limit)) {
      const first = rows[0]
      const line = first.lines[first.line - first.start]
      // A README can repeat a condition verbatim. For a question about its
      // behavior, compare strong executable evidence with other source files.
      const decision =
        match.implementation &&
        sourceFile(first.path) &&
        !/^\s*(?:\/\/|#|\/\*|\*)/.test(line) &&
        /\b(?:if|return|switch)\b|\?[^:]+:/.test(line) &&
        count(match.mask(line)) >= 3
      const rival = candidates.find((row) => row.path !== first.path && (!decision || sourceFile(row.path)))
      if (!rival || candidates[0].score - rival.score >= (rows[0].limit && !rival.limit ? 4 : 14))
        rows[0].decisive = true
    }
    const missing = match.calls.some(
      (name) => !rows.some((r) => r.lines.some((s) => s.split(/[^\w$]+/).includes(name)))
    )
    if (missing || (match.question && rows.length && !rows[0].decisive)) {
      for (const row of rows) row.uncertain = true
    }
    if (styles.length && rows[0]?.navigation)
      rows.push(
        ...layoutRules(
          styles,
          rows.filter((r) => r.navigation)
        )
      )
    const result = { rows, scanned, partial: scan.partial }
    if (scan.filtered && !rows.length) result.filtered = true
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
module.exports = { codeContext, fileReferences, fileVersion, requestedGroups, symbolsIn, wantsTests }
