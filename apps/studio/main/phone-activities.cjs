// The phone owns one Live Activity. Its token is scoped to one execution,
// independent of the device's ordinary APNs token, and never saved to disk.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// Leave room for delayed push delivery or missed 75-second refreshes.
// A dead Mac must eventually look stale, never like it is still responding.
const activeSeconds = 5 * 60
const replySeconds = 150
const lifetime = 8 * 3600 * 1000
const reference = Date.UTC(2001, 0, 1)

// Match AgentWorkState.tool on iOS. Only read Studio's operation identifier.
// Never use a command, path, argument, title, model output or error message.
function step(operation) {
  if (['research', 'delegate', 'orchestrate', 'websearch', 'webfetch', 'search', 'sessions'].includes(operation))
    return 'researching'
  if (['read', 'list', 'symbols', 'glob', 'grep', 'find', 'locate', 'session'].includes(operation)) return 'reading'
  if (['diff', 'check', 'test'].includes(operation)) return 'checking'
  if (['edit', 'write', 'create', 'patch', 'format'].includes(operation)) return 'coding'
  if (['plan', 'tasks'].includes(operation)) return 'planning'
  if (operation === 'message' || operation === 'connect') return 'connecting'
  if (operation === 'question') return 'waiting'
  return 'running'
}

function progress(turn, method, params) {
  if (method === 'item/agentMessage/delta') return 'writing'
  if (method === 'item/commandExecution/outputDelta') return turn.tools?.get(params.itemId) || 'running'
  const item = params.item
  if (!item || typeof item.id !== 'string') return
  if (item.type === 'agentMessage') return 'writing'
  if (!['commandExecution', 'toolCall', 'fileChange'].includes(item.type)) return
  const tools = turn.tools ||= new Map()
  tools.delete(item.id)
  if (method === 'item/started') {
    if (tools.size === 16) tools.delete(tools.keys().next().value)
    tools.set(item.id, step(item.operation))
  }
  return [...tools.values()].at(-1) || 'thinking'
}

class PhoneActivities {
  constructor(phone) {
    this.phone = phone
    this.rows = new Map()
  }

  current(thread) {
    return this.phone.turns.get(this.phone.agent.active.get(thread))
  }

  register(device, push, body) {
    const phone = this.phone
    if (!phone.pushConfigured()) return 404
    if (!phone.devices.includes(device) || phone.account.denial(device)) return 401
    if (typeof body.registrationId !== 'string' || !uuid.test(body.registrationId)) return 400
    const id = body.registrationId.toLowerCase()
    const prior = this.rows.get(device.id)
    if (body.activityToken === null) {
      if (Object.keys(body).length !== 2) return 400
      if (prior?.id === id && prior.device === device) this.remove(device.id)
      return 200
    }
    if (
      !push || push !== device.push || !push.token || push.environment !== body.environment ||
      !push.events.includes('approval') || !push.events.includes('agent/completed')
    ) return 403
    const continuing = body.afterReplyId !== undefined
    const now = phone.now()
    // Swift Codable uses fractional seconds since the Apple reference date.
    // Forward the original value unchanged, using Unix time for APNs fields.
    const start = body.startedAt * 1000 + reference
    if (
      Object.keys(body).length !== (continuing ? 6 : 5) ||
      typeof body.activityToken !== 'string' || !/^(?:[0-9a-f]{2}){1,512}$/.test(body.activityToken) ||
      body.activityToken === push.token ||
      typeof body.threadId !== 'string' || !body.threadId || Buffer.byteLength(body.threadId) > 256 ||
      !Number.isFinite(body.startedAt) || start > now + 300000 || start + lifetime <= now
    ) return 400
    const turn = this.current(body.threadId)
    if (
      !turn || turn.ended || typeof turn.id !== 'string' || !/^[\w-]{1,128}$/.test(turn.id) ||
      !phone.library.chat(body.threadId) ||
      (continuing && (!phone.replies.follows(device, turn, body.afterReplyId) ||
        body.afterReplyId.toLowerCase() === id || (prior && prior.thread !== body.threadId))) ||
      (prior && prior.startedAt > body.startedAt) ||
      (prior?.id === id && (prior.turn !== turn || prior.startedAt !== body.startedAt))
    ) return 409
    // Keep APNs timestamps increasing across a fast reply on the same
    // Island, including when both turns finish in a single second.
    const timestamp = prior?.target.token === body.activityToken ? prior.timestamp : undefined
    this.remove(device.id)
    const row = {
      timestamp,
      id, device, push, turn, thread: body.threadId, startedAt: body.startedAt,
      target: { environment: push.environment, token: body.activityToken },
      expires: Math.min(now, start) + lifetime,
    }
    this.rows.set(device.id, row)
    row.expiry = setTimeout(() => this.remove(device.id), row.expires - now)
    row.expiry.unref?.()
    this.schedule(row)
    return 200
  }

  remove(deviceId) {
    const row = this.rows.get(deviceId)
    if (!row) return
    clearTimeout(row.timer)
    clearTimeout(row.expiry)
    this.rows.delete(deviceId)
  }

  clear() {
    for (const id of this.rows.keys()) this.remove(id)
  }

  streamChanged(deviceId) {
    const row = this.rows.get(deviceId)
    if (row) this.schedule(row)
  }

  event(message, outcome) {
    const params = message.params
    if (!params?.threadId) return
    const turn = this.current(params.threadId)
    if (!turn || turn.ended) return
    const id = params.turnId || params.turn?.id
    if (id && id !== turn.id) return
    const finished = message.method === 'turn/completed'
    if (finished) {
      turn.ended = true
    } else if (message.method.startsWith('item/')) {
      const next = progress(turn, message.method, params)
      if (!next || next === turn.step) return
      turn.step = next
    } else if (!['approval', 'approval/resolved', 'turn/started'].includes(message.method)) return
    for (const row of this.rows.values()) {
      if (row.thread !== params.threadId || row.completed) continue
      if (row.turn !== turn) {
        this.remove(row.device.id)
        continue
      }
      if (!finished) {
        this.schedule(row)
        continue
      }
      if (outcome === 'completed' && id === turn.id) {
        const offer = this.phone.replies.activity(row, params.turn)
        if (offer && this.publish(row, outcome, offer)) {
          // Ending an activity immediately removes it from the Island.
          // Keep the final update interactive, then explicitly end it.
          row.completed = true
          clearTimeout(row.timer)
          row.timer = setTimeout(() => {
            if (this.rows.get(row.device.id) !== row) return
            this.publish(row, 'completed')
            this.remove(row.device.id)
          }, replySeconds * 1000)
          row.timer.unref?.()
          continue
        }
      }
      if (outcome && id === turn.id) this.publish(row, outcome === 'interrupted' ? 'stopped' : outcome)
      this.remove(row.device.id)
    }
  }

  authorized(row) {
    const phone = this.phone
    return phone.now() < row.expires && phone.pushConfigured() &&
      phone.devices.includes(row.device) && row.device.push === row.push && !phone.account.denial(row.device)
  }

  // Coalesce tool bursts, keep a long-running turn fresh, and let the phone
  // drive foreground updates over SSE without consuming the APNs budget.
  schedule(row) {
    if (row.completed) return
    if (!this.authorized(row) || this.current(row.thread) !== row.turn) return this.remove(row.device.id)
    if (this.phone.streams.get(row.device.id)?.size) {
      clearTimeout(row.timer)
      row.timer = undefined
      row.last = undefined
      return
    }
    const now = this.phone.now()
    const question = this.stage(row) === 'attention' ? this.phone.questions.activity(row) : undefined
    const unchanged = row.last === this.stage(row) && row.lastQuestion === question?.id
    const due = Math.max(now + 300, (row.sent || 0) + (unchanged ? 75000 : 5000))
    // Keep the first pending deadline during a burst. The callback samples
    // the latest operation even if several more arrive before then.
    if (row.timer && !unchanged && row.due <= due) return
    clearTimeout(row.timer)
    row.due = due
    row.timer = setTimeout(() => {
      if (this.rows.get(row.device.id) !== row) return
      row.timer = undefined
      this.publish(row)
      this.schedule(row)
    }, due - now)
    row.timer.unref?.()
  }

  stage(row) {
    return [...this.phone.approvals.values()].includes(row.thread) ? 'attention' : row.turn.step
  }

  publish(row, end, offer) {
    const phone = this.phone
    if (!this.authorized(row) || (!row.completed && this.current(row.thread) !== row.turn) ||
        phone.streams.get(row.device.id)?.size) return false
    row.sent = phone.now()
    // An end arriving during the same second must supersede its update.
    const timestamp = Math.max(Math.floor(row.sent / 1000), (row.timestamp || 0) + 1)
    row.timestamp = timestamp
    const previous = row.last
    row.last = this.stage(row)
    if (previous && previous !== row.last && previous !== 'attention') row.previous = previous
    const attention = row.last === 'attention'
    const question = !end && attention && phone.questions.activity(row)
    row.lastQuestion = question?.id
    const portrait = row.push.replyPreviews && (!end || offer) && phone.activityPortrait(row.thread)
    const state = {
      ...(portrait && { portraits: [portrait] }),
      startedAt: row.startedAt,
      count: end ? 0 : 1,
      phase: end || (attention ? 'attention' : 'working'),
      ...(!end && !attention && { step: row.turn.step }),
      ...(!end && !attention && row.push.replyScope && row.previous && row.previous !== row.last &&
        { priorStep: row.previous }),
      ...(question && { question }),
      ...offer,
    }
    const aps = {
      timestamp,
      event: end && !offer ? 'end' : 'update',
      'content-state': state,
      ...(offer ? { 'stale-date': timestamp + replySeconds }
        : end ? { 'dismissal-date': timestamp + (row.completed ? 0 : 8) } : { 'stale-date': timestamp + activeSeconds }),
    }
    // A delayed response or retry can also race a newer update on the *same* token.
    const current = () => this.rows.get(row.device.id) === row && row.timestamp === timestamp
    const retry = () => row.timestamp === timestamp && this.authorized(row) && !phone.streams.get(row.device.id)?.size &&
      (offer ? current() : end ? !this.rows.has(row.device.id)
        : current() && !row.completed && this.current(row.thread) === row.turn)
    phone.apns.send(row.target, { aps }, 'liveactivity', retry)
      .then((result) => {
        if (current() && [400, 410].includes(result.status)) this.remove(row.device.id)
      })
      .catch(() => {})
    return true
  }
}

module.exports = { PhoneActivities }
