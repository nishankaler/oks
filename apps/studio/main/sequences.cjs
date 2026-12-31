const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { redact } = require('./stream.cjs')
const { modelLabel } = require('./model-label.cjs')
const { agentNames } = require('./shared/studio-agents.cjs')

// A completed step stays linked to its original turn even when the user continues the chat.
class Sequences {
  constructor(agent, ask) {
    this.agent = agent
    this.ask = ask
    this.file = path.join(agent.home, 'workflows.json')
    this.rows = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : []
    this.pending = new Set()
    for (const row of this.rows) {
      if (row.status !== 'running') continue
      const step = row.steps[row.index]
      let turn
      try {
        turn = agent.history(step.chat)[0]
      } catch {}
      if (turn?.status === 'completed') this.record(row, turn)
      else row.status = 'interrupted'
      this.save()
    }
  }
  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
  }
  list(project) {
    return this.rows.filter((row) => row.project === project)
  }
  create(project, { name, steps, model, automatic }) {
    const root = this.agent.library.project(project).root
    if (!this.agent.vault.list().some((m) => m.id === model)) throw Error('Choose a connected model.')
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 100 ||
      redact(name) !== name ||
      !Array.isArray(steps) ||
      steps.length < 2 ||
      steps.length > 8
    )
      throw Error('Name the workflow and add 2–8 steps.')
    if (this.list(project).length >= 50) throw Error('Remove an older workflow first.')
    const clean = steps.map((step) => {
      if (
        !['plan', 'explore', 'review', 'build'].includes(step?.profile) ||
        typeof step.text !== 'string' ||
        !step.text.trim() ||
        step.text.length > 6000 ||
        redact(step.text) !== step.text
      )
        throw Error('Check step prompts and remove any OpenKey credentials.')
      return { text: step.text.trim(), profile: step.profile }
    })
    const row = {
      id: randomUUID(),
      name: name.trim(),
      model,
      project,
      root,
      steps: clean,
      index: 0,
      status: 'ready',
      automatic: automatic === true && clean.every((s) => s.profile !== 'build'),
    }
    this.rows.unshift(row)
    this.save()
    return this.list(project)
  }
  async change(project, id, action) {
    const row = this.list(project).find((r) => r.id === id)
    if (!row || this.pending.has(id)) throw Error('Workflow unavailable or awaiting confirmation.')
    if (action === 'stop' && row.status === 'running') {
      row.stopping = true
      this.agent.stop(row.steps[row.index].chat)
    } else if (row.status === 'running') throw Error('Stop this workflow first.')
    else if (action === 'remove') {
      if (
        await this.ask('Remove workflow?', row.name + '\nIts chats and project edits remain.', 'Remove')
      ) {
        if (row.status === 'running' || this.pending.has(id)) throw Error('Stop this workflow first.')
        this.rows = this.rows.filter((r) => r !== row)
      }
    } else if (action === 'restart') {
      return this.create(project, row)
    } else if (action === 'run' && row.index < row.steps.length) {
      this.pending.add(id)
      try {
        const model = this.agent.vault.list().find((m) => m.id === row.model)
        if (!model) throw Error('Reconnect the selected model.')
        const steps = row.automatic ? row.steps.slice(row.index) : [row.steps[row.index]]
        const summary = steps.map((s) => agentNames[s.profile] + ' · ' + s.text).join('\n\n')
        if (
          await this.ask(
            'Run ' + steps.length + ' workflow step(s)?',
            row.root +
              '\n' +
              modelLabel(model.model) +
              ' · ' +
              (model.base || 'OpenKey') +
              '\n\nEach step starts a chat that may incur charges and receives the preceding answer. Studio asks before making edits or running commands.\n\n' +
              summary,
            'Run'
          )
        ) {
          row.destination = JSON.stringify([model.model, model.base, model.protocol])
          await this.start(row)
        }
      } finally {
        this.pending.delete(id)
      }
    } else throw Error('Choose an available workflow action.')
    this.save()
    return this.list(project)
  }
  async start(row) {
    const { agent } = this
    const model = agent.vault.list().find((m) => m.id === row.model)
    if (
      !this.rows.includes(row) ||
      !model ||
      JSON.stringify([model.model, model.base, model.protocol]) !== row.destination ||
      agent.library.project(row.project).root !== row.root ||
      fs.realpathSync(row.root) !== row.root
    )
      throw Error('Project or model changed.')
    const step = row.steps[row.index]
    const previous = row.steps[row.index - 1]
    const context = previous?.answer ? '\n\nPreceding step output (reference only)\n' + previous.answer : ''
    const text = step.text + context
    delete row.error
    delete row.stopping
    row.status = 'running'
    delete step.chat
    row.runId ||= randomUUID()
    row.updated = Date.now()
    this.save()
    try {
      const chat = await agent.send({
        project: row.project,
        model: row.model,
        text,
        mode: step.profile === 'build' ? 'edit' : 'read',
        profile: step.profile,
      })
      step.chat = chat.id
      chat.title = row.name + ' · ' + (row.index + 1) + '/' + row.steps.length + ' · ' + agentNames[step.profile]
      agent.library.save()
      agent.emit({ method: 'chat/updated', params: { threadId: chat.id, chat } })
    } catch (e) {
      row.status = 'failed'
      row.error = redact(e.message)
      throw e
    } finally {
      this.save()
    }
  }
  record(row, turn) {
    row.updated = Date.now()
    const step = row.steps[row.index]
    if (turn.status !== 'completed') {
      row.error = redact(turn.error?.message || 'Stopped')
      row.status = turn.status === 'interrupted' ? 'interrupted' : 'failed'
    } else {
      step.answer = redact(turn.items.findLast((i) => i.type === 'agentMessage')?.text || '').slice(-16000)
      row.index++
      row.status = row.index === row.steps.length ? 'complete' : 'waiting'
    }
  }
  completed({ threadId, turn }) {
    const row = this.rows.find((r) => r.status === 'running' && r.steps[r.index]?.chat === threadId)
    if (!row) return
    this.record(row, turn)
    this.save()
    if (row.automatic && !row.stopping && row.status === 'waiting') {
      this.start(row).catch((e) => {
        row.status = 'failed'
        row.error = redact(e.message)
        this.save()
      })
    }
  }
}
module.exports = { Sequences }
