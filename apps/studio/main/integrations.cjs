const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function validateServer(input) {
  const name = input.name.trim()
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name))
    throw Error('Use letters, numbers, dashes and underscores for the name.')
  if (input.type === 'http' || input.type === 'sse') {
    const url = new URL(input.url)
    if (
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))
    ) {
      throw Error('Use HTTPS or localhost without credentials, query parameters or fragments.')
    }
    const tokenEnv = input.tokenEnv?.trim()
    if (tokenEnv && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tokenEnv))
      throw Error('Enter an environment variable name, never a token.')
    return { name, url: url.href, tokenEnv, ...(input.type === 'sse' && { type: 'sse' }) }
  }
  let args
  try {
    args = JSON.parse(input.args || '[]')
  } catch {
    throw Error('Enter arguments as a JSON array of strings.')
  }
  const command = input.command?.trim()
  if (
    input.type !== 'stdio' ||
    !command ||
    command.includes('\0') ||
    !Array.isArray(args) ||
    !args.every((a) => typeof a === 'string' && !a.includes('\0'))
  ) {
    throw Error('Provide an executable and a JSON array of string arguments.')
  }
  const executable = command.startsWith('~/')
    ? path.join(require('node:os').homedir(), command.slice(2))
    : command
  return { name, command: executable, args }
}

// Instruction plugins are text only. They receive no implicit access
// to other tools. A user can install additional Markdown from the file picker.
const catalog = [
  {
    id: 'review',
    name: 'Code review',
    summary: 'Check a diff for regressions and missing tests.',
    instructions:
      'Review the changed code in context. Trace affected callers and check edge cases. Report concrete findings in severity order with file and line references, reproduction steps, and a test for each issue. State any verification gaps. Do not edit unless asked.',
  },
  {
    id: 'test-design',
    name: 'Test design',
    summary: 'Turn a bug or feature into focused regression tests.',
    instructions:
      'Find the existing test runner and nearby examples. Identify the observable contract. Cover the happy path, a boundary case and the most relevant failure. Prefer deterministic fixtures. For a regression, verify failure before the fix and success afterwards when possible.',
  },
  {
    id: 'interface-check',
    name: 'Interface check',
    summary: 'Check layouts, labels and interactions with Web browser.',
    instructions:
      'Use Web browser if selected. Inspect the local development page on phone and desktop. Check headings, accessible labels, form feedback, horizontal overflow and console errors. Reproduce the requested interaction and report the URL, steps and observed result. Do not submit real data.',
  },
  ...require('./catalog/index.json').map((row) => ({
    ...row,
    instructions: [
      'Use this guide only within the user’s request. Do not publish, push or close issues without explicit authorization. If a dependency is missing, explain what is needed.',
      'Requirements: ' + row.requires,
      fs.readFileSync(path.join(__dirname, 'catalog', row.id + '.md'), 'utf8').trim(),
    ].join('\n\n'),
  })),
  ...require('./catalog/figma.cjs'),
]
const bundled = new Map(catalog.map((p) => [p.id, p]))
class Integrations {
  constructor(dir) {
    this.file = path.join(dir, 'studio-plugins.json')
    this.installed = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : []
  }
  save(rows) {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    this.installed = rows
  }
  plugins(browse = false) {
    const rows = browse ? catalog : this.installed
    const installed = new Set(this.installed.map((p) => p.id))
    const plugins = rows.map(({ id, name, summary, category, requires, provider, source }) => ({
      id,
      name,
      summary,
      kind: 'plugin',
      installed: installed.has(id),
      category,
      requires,
      provider: bundled.get(id)?.provider || provider,
      source: source || (bundled.has(id) ? 'OpenKey Studio' : 'Imported Markdown'),
    }))
    return browse || !this.packs ? plugins : [...plugins, ...this.packs.plugins()]
  }
  details(id) {
    if (this.packs && id.startsWith('pack-')) return this.packs.detail(id)
    const row = this.installed.find((p) => p.id === id) || bundled.get(id)
    if (!row) throw Error('Plugin unavailable. Refresh the list.')
    return row
  }
  change(id, install) {
    if (id.startsWith('pack-')) throw Error('Manage this plugin in Plugins.')
    const item = this.details(id)
    if (install && this.installed.some((row) => row.id === id)) throw Error('Plugin is already installed.')
    this.save(install ? [...this.installed, item] : this.installed.filter((p) => p.id !== id))
  }
  importFile(file) {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || !/\.md$/i.test(file) || stat.size > 64000)
      throw Error('Choose a Markdown file under 64 KB.')
    const instructions = fs.readFileSync(file, 'utf8').trim()
    if (!instructions || instructions.includes('\0') || instructions.length > 15000)
      throw Error('Choose a text plugin with 1–15,000 characters.')
    const name = (
      path.basename(file).toUpperCase() === 'SKILL.MD'
        ? path.basename(path.dirname(file))
        : path.parse(file).name
    ).slice(0, 80)
    const summary = instructions
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
      .replace(/\s+/g, ' ')
      .slice(0, 140)
    this.save([...this.installed, { id: randomUUID(), name, summary, instructions }])
  }
  instructions(id) {
    const row =
      id.startsWith('pack-') && this.packs ? this.packs.detail(id) : this.installed.find((p) => p.id === id)
    if (!row) throw Error('Install this plugin before using it.')
    if (bundled.get(id)?.category) return 'Selected plugin ' + row.name + '\n' + row.instructions
    const end = row.instructions.length > 35000 ? '\n[Instruction truncated at 35,000 characters]' : ''
    return 'Selected plugin ' + row.name + '\n' + row.instructions.slice(0, 35000) + end
  }
}
module.exports = { Integrations, validateServer }
