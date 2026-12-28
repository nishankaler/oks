// Import data only. No extension entry point, command, or contributed script runs.
const fs = require('node:fs')
const path = require('node:path')
const { TextDecoder } = require('node:util')
const { openArchive, readBytes } = require('./plugin-archive.cjs')
const utf8 = new TextDecoder('utf-8', { fatal: true })
const textLimit = 1024 * 1024
const totalLimit = 4 * textLimit

function check(ok, message = 'Invalid VS Code extension data.') {
  if (!ok) throw Error(message)
}

function relative(value, base = '') {
  check(
    typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 512 &&
      !value.startsWith('/') &&
      !/[\\:\x00-\x1f\x7f]/.test(value),
    'Invalid extension path.'
  )
  const file = path.posix.join(base, value)
  const hidden = /^(?:\.{1,2}|\.git|\.env(?:\..*)?|\.ssh|\.aws|credentials|secrets|node_modules|.*\.asar)$/i
  check(
    file.length <= 512 && file.split('/').every((part) => part && !hidden.test(part)),
    'Invalid extension path.'
  )
  return file
}

async function folderReader(folder) {
  const root = await fs.promises.realpath(folder)
  return async (file) => {
    let current = root
    for (const part of file.split('/')) {
      current = path.join(current, part)
      const stat = await fs.promises.lstat(current)
      check(stat.isDirectory() || stat.isFile(), 'Extension links or special files are not supported.')
    }
    check((await fs.promises.realpath(current)) === current, 'Invalid extension path.')
    return readBytes(current, textLimit)
  }
}

// Remove JSONC comments and trailing commas without changing quoted text.
function jsonc(text) {
  const parts = []
  let i = 0,
    from = 0,
    comma = -1,
    last = ''
  while (i < text.length) {
    const c = text[i++]
    if (c === '"') {
      while (i < text.length) {
        const quoted = text[i++]
        if (quoted === '\\') i++
        else if (quoted === '"') break
      }
    } else if (c === '/' && (text[i] === '/' || text[i] === '*')) {
      parts.push(text.slice(from, i - 1), ' ')
      if (text[i] === '/') {
        while (i < text.length && !/[\r\n]/.test(text[i])) i++
      } else {
        const end = text.indexOf('*/', i + 1)
        check(end >= 0, 'Unclosed JSONC comment.')
        i = end + 2
      }
      from = i
      continue
    } else if (c === ',') {
      parts.push(text.slice(from, i - 1), ',')
      comma = ['[', '{', ','].includes(last) ? -1 : parts.length - 1
      from = i
    } else if (last === ',' && comma >= 0 && (c === ']' || c === '}')) {
      parts[comma] = ''
    }
    if (!/\s/.test(c)) last = c
  }
  let value
  try {
    value = JSON.parse(parts.join('') + text.slice(from))
  } catch {
    throw Error('Invalid extension JSON or JSONC.')
  }
  check(object(value), 'Expected a JSON object.')
  return value
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function label(value, fallback = '') {
  return typeof value === 'string'
    ? value
        .replace(/[\x00-\x1f\x7f]/g, ' ')
        .trim()
        .slice(0, 160) || fallback
    : fallback
}
function scopes(value) {
  if (value == null || value === '') return []
  const ids = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  check(
    ids.length > 0 &&
      ids.length <= 32 &&
      ids.every((s) => typeof s === 'string' && /^[\w.+#-]{1,60}$/.test(s.trim())),
    'Invalid snippet language.'
  )
  return ids.map((s) => s.trim().toLowerCase())
}

function addSnippets(rows, definitions, language) {
  const allowed = scopes(language)
  for (const [title, item] of Object.entries(definitions)) {
    check(object(item) && label(title), 'Invalid snippet.')
    const scoped = scopes(item.scope)
    const languages =
      allowed.length && scoped.length
        ? scoped.filter((id) => allowed.includes(id))
        : allowed.length
          ? allowed
          : scoped
    if ((scoped.length && !languages.length) || item.isFileTemplate) continue
    const lines = Array.isArray(item.body) ? item.body : [item.body]
    check(lines.length <= 4096 && lines.every((s) => typeof s === 'string'), 'Invalid snippet body.')
    const body = lines.join('\n')
    check(body && !body.includes('\0') && body.length <= 16384, 'Invalid or oversized snippet.')
    const prefix = Array.isArray(item.prefix) ? item.prefix[0] : item.prefix
    check(rows.length < 1000, 'Too many snippets.')
    rows.push({
      name: label(title),
      prefix: label(prefix, label(title)),
      body,
      description: label(item.description),
      languages,
    })
  }
}

function markdownItem(file, text, fallback, name) {
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  const body = text.slice(frontmatter?.[0].length || 0).trim()
  check(body && body.length <= 15000, 'Invalid or oversized Markdown instructions.')
  const stem = path.posix.basename(file).replace(/(?:\.(?:instructions|prompt|agent))?\.md$/i, '')
  const title = /^skill$/i.test(stem) ? path.posix.basename(path.posix.dirname(file)) : stem
  const agent =
    /\.agent\.md$/i.test(file) &&
    frontmatter?.[1]
      .match(/^name:([^\r\n]{1,200})\r?$/im)?.[1]
      .trim()
      .replace(/^["']|["']$/g, '')
  return { name: label(name, label(agent, label(title, fallback))), instructions: body }
}

function themeColors(data, colors = {}) {
  check(data.colors === undefined || object(data.colors), 'Invalid theme colors.')
  for (const [key, value] of Object.entries(data.colors || {})) {
    if (
      /^[a-zA-Z][\w.-]{0,95}$/.test(key) &&
      !Object.hasOwn(Object.prototype, key) &&
      typeof value === 'string' &&
      /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)
    )
      colors[key] = value
  }
  check(Object.keys(colors).length <= 2048, 'Too many theme colors.')
  return colors
}

// A small, bounded subset of the TextMate XML plist format. Only read static
// string values, dictionaries and arrays. Never resolve entities or DTDs.
function textMate(text) {
  const invalid = 'Expected a static XML TextMate color theme.'
  const input = text
    .trim()
    .replace(/^<\?xml\s[^<>]*\?>\s*/, '')
    .replace(
      /^<!DOCTYPE\s+plist\s+PUBLIC\s+"[^"<>]+"[ \t\r\n]+"https?:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd"\s*>\s*/,
      ''
    )
  const token =
    /\s*(?:<!--[\s\S]*?-->|<plist(?:\s+version="1\.0")?\s*>|<\/?(?:dict|array)>|<\/plist>|<(key|string)>([^<]*)<\/\1>|<string\s*\/>)/y
  let at = 0,
    count = 0
  function next() {
    while (++count < 30000) {
      token.lastIndex = at
      const match = token.exec(input)
      check(match, invalid)
      at = token.lastIndex
      if (!match[0].trimStart().startsWith('<!--')) return match
    }
    throw Error(invalid)
  }
  function value(item, depth) {
    const tag = item[0].trim()
    check(depth <= 12, invalid)
    if (item[1] === 'string') return item[2]
    if (tag.startsWith('<string')) return ''
    const array = tag === '<array>'
    check(array || tag === '<dict>', invalid)
    const result = array ? [] : Object.create(null)
    for (;;) {
      const field = next()
      if (field[0].trim() === (array ? '</array>' : '</dict>')) return result
      if (array) result.push(value(field, depth + 1))
      else {
        check(field[1] === 'key' && !Object.hasOwn(result, field[2]), invalid)
        result[field[2]] = value(next(), depth + 1)
      }
    }
  }
  check(next()[0].trim().startsWith('<plist'), invalid)
  const root = value(next(), 0)
  check(next()[0].trim() === '</plist>' && at === input.length && Array.isArray(root.settings), invalid)
  const global = root.settings.find((item) => object(item) && !item.scope)?.settings
  check(object(global), 'TextMate theme has no global settings.')
  const colors = {
    'editor.background': global.background,
    'editor.foreground': global.foreground,
    'editorCursor.foreground': global.caret,
    'editor.selectionBackground': global.selection,
    'editor.lineHighlightBackground': global.lineHighlight,
    'editorWhitespace.foreground': global.invisibles,
  }
  return { name: root.name, colors }
}

// Contributed patterns, grammars and regular expressions are never interpreted.
// Keep literal associations and display labels, even without a usable config.
function languageData(row, unsupported) {
  const warn = () => unsupported?.add('Invalid or incomplete language associations')
  if (!object(row) || typeof row.id !== 'string' || !/^[\w][\w.+#-]{0,59}$/.test(row.id)) {
    warn()
    return null
  }
  if (row.when) {
    unsupported?.add('Languages with conditional activation')
    return null
  }
  if (row.firstLine || row.filenamePatterns) unsupported?.add('Language patterns and first-line rules')
  function literals(values, pattern, limit) {
    const items = new Set()
    if (values === undefined) return []
    if (!Array.isArray(values) || values.length > limit) warn()
    if (Array.isArray(values)) {
      for (const value of values.slice(0, limit)) {
        if (typeof value === 'string' && pattern.test(value) && value === value.trim()) items.add(value)
        else warn()
      }
    }
    return [...items]
  }
  const extensions = literals(row.extensions, /^\.[\w+#-][\w.+#-]{0,47}$/, 64)
  const filenames = literals(row.filenames, /^(?=.*[\w])[\w.+#-][\w.+# -]{0,95}$/, 64)
  if (!extensions.length && !filenames.length) {
    warn()
    return null
  }
  const aliases = literals(row.aliases, /^[\p{L}\p{N}_][\p{L}\p{N}_ .+#()-]{0,79}$/u, 16)
  const id = row.id.toLowerCase()
  return { id, name: aliases[0] || id, aliases, extensions, filenames, lineComment: '' }
}

function commentToken(value) {
  return typeof value === 'string' && /^[!#%'*+\-/:;=>@^|~]{1,4}$/.test(value) ? value : ''
}

async function readExtension(folder) {
  const stat = await fs.promises.lstat(folder)
  check(
    stat.isDirectory() || (stat.isFile() && /\.vsix$/i.test(folder)),
    'Choose an unpacked VS Code extension folder or a .vsix file.'
  )
  if (stat.isDirectory()) return readContributions(await folderReader(folder))
  const archive = await openArchive(folder, 'VSIX')
  return readContributions((file) => archive.read('extension/' + file))
}

async function readContributions(read) {
  let total = 0,
    files = 0
  async function text(file, optional = false) {
    check(++files <= 128, 'Too many extension contributions.')
    let bytes
    try {
      bytes = await read(file)
    } catch (error) {
      if (optional && (error.code === 'ENOENT' || error.message === 'Missing VSIX contribution file.'))
        return ''
      throw error
    }
    total += bytes.length
    check(total <= totalLimit, 'Extension contributions exceed 4 MB.')
    const value = utf8.decode(bytes)
    check(!value.includes('\0'), 'Extension contributions must be UTF-8 text.')
    return value
  }
  async function json(file) {
    check(/\.(?:jsonc?|code-snippets)$/i.test(file), 'Expected an extension JSON file.')
    return jsonc(await text(file))
  }
  async function theme(file, depth = 0) {
    check(depth < 8, 'Too many nested theme includes.')
    const data = /\.tmtheme$/i.test(file) ? textMate(await text(file)) : await json(file)
    const colors = data.include
      ? (await theme(relative(data.include, path.posix.dirname(file)), depth + 1)).colors
      : {}
    themeColors(data, colors)
    return { name: label(data.name, label(path.posix.parse(file).name)), colors }
  }

  const manifest = await json('package.json')
  const displayName = label(manifest.displayName)
  const name = displayName && !/^%.*%$/.test(displayName) ? displayName : label(manifest.name)
  const contributions = manifest.contributes ?? {}
  check(name && object(contributions), 'Expected a named VS Code extension.')
  const snippets = [],
    themes = [],
    instructions = []
  const unsupported = new Set()
  for (const key of ['main', 'browser', 'activationEvents', 'extensionDependencies', 'extensionPack']) {
    if (manifest[key]) unsupported.add(key)
  }
  for (const [key, rows] of Object.entries(contributions)) {
    if (key === 'languages') continue
    if (
      !['snippets', 'themes', 'chatInstructions', 'chatPromptFiles', 'chatSkills', 'chatAgents'].includes(
        key
      )
    ) {
      if (unsupported.size < 64) unsupported.add(label(key))
      continue
    }
    check(Array.isArray(rows) && rows.length <= 128, 'Invalid extension contributions.')
    for (const row of rows) {
      check(object(row))
      const file = relative(row.path)
      if (row.when) {
        unsupported.add(key + ' with conditional activation')
        continue
      }
      if (key === 'snippets') {
        addSnippets(snippets, await json(file), row.language)
      } else if (key === 'themes') {
        const data = await theme(file)
        if (Object.keys(data.colors).length) themes.push({ ...data, name: label(row.label, data.name) })
        else unsupported.add('Theme without compatible colors')
      } else {
        check(/\.md$/i.test(file), 'Expected Markdown instructions.')
        if (key === 'chatAgents') check(/\.agent\.md$/i.test(file), 'Expected an agent Markdown file.')
        instructions.push(markdownItem(file, await text(file), name, row.name))
      }
    }
  }

  const languages = []
  const markers = new Map()
  async function marker(configuration) {
    if (configuration === undefined) return ''
    const skipped = 'Unavailable or invalid language configuration'
    if (typeof configuration !== 'string' || !/\.jsonc?$/i.test(configuration)) {
      unsupported.add(skipped)
      return ''
    }
    const file = relative(configuration)
    if (markers.has(file)) return markers.get(file)
    const source = await text(file, true)
    let value
    try {
      value = jsonc(source || '').comments?.lineComment
    } catch {
      unsupported.add(skipped)
    }
    const token = commentToken(value)
    if (value !== undefined && !token) unsupported.add('Unsupported line comment marker')
    markers.set(file, token)
    return token
  }

  const declared = contributions.languages
  if (declared !== undefined) {
    check(Array.isArray(declared) && declared.length <= 128, 'Invalid language contributions.')
    for (const row of declared) {
      const data = languageData(row, unsupported)
      if (!data) continue
      data.lineComment = await marker(row.configuration)
      languages.push(data)
    }
  }
  return {
    name,
    snippets,
    themes,
    instructions,
    ...(languages.length ? { languages } : {}),
    unsupported: [...unsupported],
  }
}

const languageBySuffix = {
  js: 'javascript',
  cjs: 'javascript',
  mjs: 'javascript',
  jsx: 'javascriptreact',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescriptreact',
  py: 'python',
  pyw: 'python',
  pyi: 'python',
  rb: 'ruby',
  rs: 'rust',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  fish: 'shellscript',
  ps1: 'powershell',
  cs: 'csharp',
  h: 'c',
  hpp: 'cpp',
  cxx: 'cpp',
  cc: 'cpp',
  m: 'objective-c',
  mm: 'objective-cpp',
  kt: 'kotlin',
  kts: 'kotlin',
  fs: 'fsharp',
  ex: 'elixir',
  exs: 'elixir',
  pl: 'perl',
  md: 'markdown',
  mdx: 'mdx',
  htm: 'html',
  yml: 'yaml',
  txt: 'plaintext',
  tex: 'latex',
  svg: 'xml',
  vue: 'vue',
  dockerfile: 'dockerfile',
  makefile: 'makefile',
}

// VS Code uses language identifiers for user snippet filenames. A standalone
// collection with another name stays global unless its entries supply a scope.
const snippetLanguages = new Set([
  ...Object.values(languageBySuffix),
  'c',
  'cpp',
  'css',
  'dart',
  'go',
  'graphql',
  'html',
  'ini',
  'java',
  'json',
  'jsonc',
  'less',
  'lua',
  'php',
  'r',
  'sass',
  'scala',
  'scss',
  'sql',
  'svelte',
  'swift',
  'toml',
  'xml',
  'yaml',
  'zig',
])

function standaloneName(filename) {
  const file = relative(path.basename(filename))
  check(
    /\.(?:jsonc?|code-snippets|tmtheme|(?:agent|instructions|prompt)\.md)$/i.test(file),
    'Choose a VS Code snippet, theme or prompt file.'
  )
  return file
}

function parseStandalone(filename, source) {
  const file = standaloneName(filename)
  check(
    typeof source === 'string' &&
      source.length > 0 &&
      source.length <= textLimit &&
      Buffer.byteLength(source) <= textLimit &&
      !source.includes('\0'),
    'Invalid or oversized extension text.'
  )
  const text = source.replace(/^\uFEFF/, '')
  const stem = label(file.replace(/(?:[.-]color-theme)?\.(?:jsonc?|code-snippets|tmtheme)$/i, ''))
  const snippets = [],
    themes = [],
    instructions = [],
    unsupported = []
  let name = stem || 'VS Code'
  if (/\.(?:agent|instructions|prompt)\.md$/i.test(file)) {
    const item = markdownItem(file, text, name)
    instructions.push(item)
    name = item.name
  } else {
    const mate = /\.tmtheme$/i.test(file)
    const collection = /\.code-snippets$/i.test(file)
    const data = mate ? textMate(text) : jsonc(text)
    if (!collection && !mate && (data.mcpServers || data.servers)) return null
    if (
      mate ||
      /[.-]color-theme\.jsonc?$/i.test(file) ||
      (!collection && object(data.colors) && !Object.hasOwn(data.colors, 'body'))
    ) {
      // Picking one file authorizes that file only. Referenced assets stay unread.
      if (data.include || typeof data.tokenColors === 'string')
        unsupported.push('External theme references')
      const colors = themeColors(data)
      check(Object.keys(colors).length, 'Theme has no compatible inline colors.')
      name = label(data.name, name)
      themes.push({ name, colors })
    } else {
      if (typeof data.$schema === 'string') delete data.$schema
      if (!collection && !Object.values(data).some((v) => object(v) && Object.hasOwn(v, 'body')))
        return null
      const language = stem.toLowerCase()
      addSnippets(snippets, data, !collection && snippetLanguages.has(language) ? language : undefined)
      check(snippets.length, 'No supported snippets in this file.')
    }
  }
  return { name, snippets, themes, instructions, unsupported }
}

async function readStandalone(file) {
  const filename = standaloneName(file)
  const read = await folderReader(path.dirname(file))
  return parseStandalone(filename, utf8.decode(await read(filename)))
}

// Resolve text defaults and mirrors only. Named variables, commands, and
// regular-expression transforms never access editor state or execute code.
function expandSnippet(body) {
  const values = new Map()
  const token = /\$(?:(\d+)|\{(\d+)([}:|]))/y
  let pos = 0
  function render(depth) {
    if (depth > 16) return null
    let out = ''
    while (pos < body.length) {
      if (depth && body[pos] === '}') {
        pos++
        return out
      }
      token.lastIndex = pos
      const match = body[pos] === '$' && token.exec(body)
      if (!match) {
        if (body[pos] === '\\' && ['$', '}', '\\'].includes(body[pos + 1])) pos++
        out += body[pos++]
      } else {
        pos = token.lastIndex
        const id = match[1] || match[2]
        if (match[3] === ':') {
          const value = render(depth + 1)
          if (value === null) return null
          values.set(id, value)
        } else if (match[3] === '|') {
          let value = '',
            first = true
          while (pos < body.length && !body.startsWith('|}', pos)) {
            if (body[pos] === ',') first = false
            if (body[pos] === '\\' && [',', '|', '\\'].includes(body[pos + 1])) pos++
            if (first) value += body[pos]
            pos++
          }
          if (pos === body.length) return null
          pos += 2
          values.set(id, value)
        }
        out += values.get(id) || ''
      }
      if (out.length > 32768) return null
    }
    return depth ? null : out
  }
  return render(0) ?? body
}

function languageForFile(languages, filePath) {
  if (!Array.isArray(languages) || !languages.length) return null
  const filename = path.basename(filePath).toLowerCase()
  const suffix = filename.split('.').pop()
  if (Object.hasOwn(languageBySuffix, suffix) || snippetLanguages.has(suffix)) return null

  // Exact basenames beat suffixes. A longer suffix wins, then installation order.
  let best = null,
    length = 0
  for (const row of languages) {
    const data = languageData(row)
    if (!data) continue
    data.lineComment = commentToken(row.lineComment)
    if (data.filenames.some((name) => filename === name.toLowerCase())) return data
    for (const ext of data.extensions) {
      if (ext.length > length && filename.endsWith(ext.toLowerCase())) {
        best = data
        length = ext.length
      }
    }
  }
  return best
}

function snippetsForFile(snippets, filePath, languages = []) {
  const filename = path.basename(filePath).toLowerCase()
  const suffix = filename.split('.').pop()
  const ids = new Set([suffix])
  if (Object.hasOwn(languageBySuffix, suffix)) ids.add(languageBySuffix[suffix])
  const match = languageForFile(languages, filePath)
  if (match) {
    ids.add(match.id)
    for (const alias of match.aliases) ids.add(alias.toLowerCase())
  }
  return snippets
    .filter((row) => !row.languages.length || row.languages.some((id) => ids.has(id)))
    .map((row) => ({ ...row, body: expandSnippet(row.body) }))
}

module.exports = {
  readExtension,
  readContributions,
  readStandalone,
  parseStandalone,
  languageForFile,
  snippetsForFile,
  parseJSONC: jsonc,
}
