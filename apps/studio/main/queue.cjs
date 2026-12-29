const { randomUUID } = require('node:crypto')
const { redact } = require('./stream.cjs')
const { compactAt, modelSpecs } = require('./shared/model-specs.cjs')

function shouldCompact(agent, options, turns) {
  if (options.compactWhen !== 'context') return turns.length >= 8
  if (turns.length < 3) return false
  const usage = turns.findLast((turn) => !turn.local)?.context
  if (!usage || usage.model !== options.model) return false
  // A saved request may predate the locally synced window size shown by the meter.
  const size =
    usage.size || modelSpecs(agent.vault.list().find((model) => model.id === options.model)).context
  return !!size && usage.used / size >= compactAt / 100
}

// Queue only explicit submissions, in memory. A stop or failure always pauses delivery.
class Queue {
  constructor(agent, emit) {
    Object.assign(this, { agent, emit })
    this.rows = new Map()
  }
  notify(id) {
    const row = this.rows.get(id)
    this.emit({
      method: 'queue',
      params: {
        threadId: id,
        paused: row?.paused,
        queue:
          row?.items.map(({ key, options }) => ({ key, text: redact(options.text).slice(0, 200) })) || [],
      },
    })
  }
  disableFullAccess(id) {
    // Resuming a paused queue must never restore a revoked grant.
    for (const { options } of this.rows.get(id)?.items || []) {
      if (options.accessToken !== undefined) {
        delete options.accessToken
        options.autoEdit = false
      }
    }
    this.agent.disableFullAccess(id)
  }
  async send(options) {
    const { id, project } = options
    const chat = id ? this.agent.library.chat(id) : null
    if (chat && chat.project !== project) throw Error('Choose a chat in this project.')
    if (chat && (this.agent.active.has(id) || this.rows.has(id))) {
      const row = this.rows.get(id) || { items: [], paused: false }
      if (row.items.length >= 10) throw Error('Up to ten messages can wait in a chat.')
      if (!options.text?.trim() || options.text.length > 100000) throw Error('Check your message.')
      row.items.push({ key: randomUUID(), options })
      this.rows.set(id, row)
      this.notify(id)
      return chat
    }
    return this.run(options)
  }
  async run(options) {
    if (options.id && options.autoCompact && !options.shell) {
      const chat = this.agent.library.chat(options.id)
      if (!chat.memoryOff) {
        const turns = this.agent.history(options.id).slice(chat.compactedThrough || 0)
        const recent = turns.slice(turns.findLastIndex((turn) => turn.brief) + 1)
        if (shouldCompact(this.agent, options, recent))
          await this.agent.consult(options.id, options.model, 'compact')
      }
    }
    return this.agent.send(options)
  }
  completed({ threadId, turn }) {
    if (!this.rows.has(threadId)) return
    if (turn.status !== 'completed') {
      this.rows.get(threadId).paused = true
      this.notify(threadId)
    } else setImmediate(() => this.next(threadId))
  }
  async next(id) {
    const row = this.rows.get(id)
    if (!row || row.paused || row.busy || this.agent.active.has(id)) return
    row.busy = true
    try {
      const chat = await this.run(row.items[0].options)
      this.emit({ method: 'chat/updated', params: { threadId: id, chat } })
      row.items.shift()
      if (!row.items.length) this.rows.delete(id)
    } catch (e) {
      row.paused = true
      this.emit({ method: 'error', params: { threadId: id, error: { message: e.message } } })
    } finally {
      row.busy = false
      this.notify(id)
    }
  }
  change(id, key, action) {
    const row = this.rows.get(id)
    if (!row || row.busy) return
    if (action === 'pause' || action === 'resume') {
      row.paused = action === 'pause'
      this.notify(id)
      if (row.paused) return
      return this.next(id)
    }
    const i = row.items.findIndex((item) => item.key === key)
    if (i < 0) return
    if (action === 'up' || action === 'down') {
      const next = i + (action === 'up' ? -1 : 1)
      if (row.items[next]) {
        const [moving] = row.items.splice(i, 1)
        row.items.splice(next, 0, moving)
        this.notify(id)
      }
      return
    }
    if (!['remove', 'edit'].includes(action)) return
    const [item] = row.items.splice(i, 1)
    if (!row.items.length) this.rows.delete(id)
    this.notify(id)
    if (action === 'edit') return item.options
  }
}
module.exports = { Queue }
