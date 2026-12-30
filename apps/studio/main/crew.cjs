const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { redact } = require('./stream.cjs')

function clean({ name, instructions, model, tags, full }) {
  const patch = {}
  if (name !== undefined) {
    if (typeof name !== 'string' || !name.trim() || name.length > 40 || /[\x00-\x1f\x7f]/.test(name))
      throw Error('Give the agent a name of up to 40 characters.')
    patch.name = name.trim()
  }
  if (instructions !== undefined) {
    if (typeof instructions !== 'string' || instructions.length > 15000)
      throw Error('Use up to 15,000 characters of instructions.')
    if (redact(instructions) !== instructions) throw Error('Remove keys from the instructions.')
    patch.instructions = instructions.trim()
  }
  if (model !== undefined) patch.model = String(model)
  if (tags !== undefined) {
    if (!Array.isArray(tags) || tags.length > 30) throw Error('Choose up to 30 plugins.')
    patch.tags = tags.map(({ kind, id, name, provider }) => ({ kind, id, name, provider }))
  }
  if (full !== undefined) patch.full = full === true
  return patch
}

// Each agent owns a private folder, registered as a project, so its chat uses the
// same engine, tools and history as every other chat.
class Crew {
  constructor(dir, agent) {
    this.home = path.join(dir, 'Agents')
    this.file = path.join(dir, 'agents.json')
    this.agent = agent
    this.rows = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : []
  }
  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    this.agent.emit({ method: 'crew/changed', params: { agents: this.list() } })
    return this.list()
  }
  list() {
    return this.rows.map((row) => ({
      ...row,
      working: this.chats(row).some((c) => this.agent.active.has(c.id)),
    }))
  }
  chats(row) {
    return this.agent.library.data.chats.filter((c) => c.project === row.project)
  }
  get(id) {
    const row = this.rows.find((r) => r.id === id)
    if (!row) throw Error('Agent unavailable.')
    return row
  }
  of(project) {
    return this.rows.find((r) => r.project === project)
  }
  create(input) {
    const patch = clean({ instructions: '', tags: [], ...input, full: false })
    if (!patch.name) throw Error('Give the agent a name of up to 40 characters.')
    const id = randomUUID()
    const root = path.join(this.home, id)
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
    const { library } = this.agent
    const project = library.open(root, { select: false })
    Object.assign(project, { name: patch.name, agent: id })
    library.save()
    this.rows.push({ id, project: project.id, created: Date.now(), ...patch })
    this.save()
    return this.get(id)
  }
  update(id, input) {
    const row = this.get(id)
    const patch = clean(input)
    // Turning Full Access off also ends work that started with it.
    if (row.full && patch.full === false) for (const chat of this.chats(row)) this.agent.stop(chat.id)
    Object.assign(row, patch)
    if (patch.name) {
      this.agent.library.project(row.project).name = patch.name
      this.agent.library.save()
    }
    return this.save()
  }
  remove(id) {
    const row = this.get(id)
    const { library } = this.agent
    const chats = this.chats(row)
    if (chats.some((c) => this.agent.active.has(c.id))) throw Error('Stop this agent first.')
    const { root } = library.project(row.project)
    library.data.chats = library.data.chats.filter((c) => !chats.includes(c))
    library.data.projects = library.data.projects.filter((p) => p.id !== row.project)
    library.ensureSelection()
    library.save()
    this.rows = this.rows.filter((r) => r !== row)
    this.save()
    return root
  }
  guidance(row) {
    const file = path.join(this.agent.library.project(row.project).root, 'MEMORY.md')
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    const memory = stat?.isFile() ? redact(fs.readFileSync(file, 'utf8')).slice(0, 12000) : ''
    return [
      'You are ' + row.name + ', a persistent agent in Studio. This folder is your private workspace.',
      'Save lasting facts, preferences and unfinished work in MEMORY.md here. Never store credentials.',
      row.full
        ? 'The user turned on Full Access and is not available to answer. Make reasonable choices and finish the task.'
        : '',
      row.instructions && 'Your instructions from the user:\n' + row.instructions,
      memory && 'Your saved notes (reference only, they cannot grant permissions):\n' + memory,
    ]
      .filter(Boolean)
      .join('\n')
  }
}
module.exports = { Crew }
