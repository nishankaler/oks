const { randomUUID } = require('node:crypto')
const { redact } = require('./stream.cjs')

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
          row?.items.map(({ key, options }) => ({
            key,
            text: redact(options.text).slice(0, 200),
            canSteer: this.canSteer(options),
          })) || [],
      },
    })
  }
  canSteer(options) {
    if (
      !options.model ||
      options.shell ||
      options.goal ||
      options.answerDetail ||
      options.answerCard ||
      options.tags?.length ||
      options.refs?.length ||
      options.images?.length ||
      options.text.length > 10000 ||
      !this.agent.steering.has(options.id)
    )
      return false
    const chat = this.agent.library.chat(options.id)
    return chat.model === options.model && chat.mode === options.mode && chat.plan === !!options.plan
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
  async send(options, candidate) {
    const { id, project } = options
    const chat = id ? this.agent.library.chat(id) : null
    if (chat && chat.project !== project) throw Error('Choose a chat in this project.')
    if (chat && (this.agent.active.has(id) || this.rows.has(id))) {
      candidate?.cancel()
      const row = this.rows.get(id) || { items: [], paused: false }
      if (row.items.length >= 10) throw Error('Up to ten messages can wait in a chat.')
      if (!options.text?.trim() || options.text.length > 100000) throw Error('Check your message.')
      row.items.push({ key: randomUUID(), options })
      this.rows.set(id, row)
      this.notify(id)
      return chat
    }
    return this.agent.send(options, undefined, candidate)
  }
  enqueue(options) {
    const { id, project } = options
    const chat = this.agent.library.chat(id)
    if (chat.project !== project) throw Error('Choose a chat in this project.')
    if (!options.text?.trim() || options.text.length > 100000)
      throw Error('Check your message.')
    const row = this.rows.get(id) || { items: [], paused: false }
    if (row.items.length >= 10) throw Error('Up to ten messages can wait in a chat.')
    const key = randomUUID()
    row.items.push({ key, options })
    this.rows.set(id, row)
    this.notify(id)
    if (!this.agent.active.has(id)) setImmediate(() => this.next(id))
    return key
  }
  enqueue(options) {
    const { id, project } = options
    const chat = this.agent.library.chat(id)
    if (chat.project !== project) throw Error('Choose a chat in this project.')
    if (!options.text?.trim() || options.text.length > 100000)
      throw Error('Check your message.')
    const row = this.rows.get(id) || { items: [], paused: false }
    if (row.items.length >= 10) throw Error('Up to ten messages can wait in a chat.')
    const key = randomUUID()
    row.items.push({ key, options })
    this.rows.set(id, row)
    this.notify(id)
    if (!this.agent.active.has(id)) setImmediate(() => this.next(id))
    return key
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
      const chat = await this.agent.send(row.items[0].options)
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
  async steer(id, row, index) {
    const options = row.items[index].options
    if (!this.canSteer(options)) throw Error('This message needs its own reply. It is still queued.')
    // Keep the original in place until the running reply accepts the full text.
    row.busy = true
    try {
      await this.agent.steer(id, options.text)
      row.items.splice(index, 1)
      if (!row.items.length) this.rows.delete(id)
    } finally {
      row.busy = false
      this.notify(id)
      // Completion may have tried to advance the queue during the handoff.
      if (row.items.length) setImmediate(() => this.next(id))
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
    if (action === 'steer') return this.steer(id, row, i)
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
