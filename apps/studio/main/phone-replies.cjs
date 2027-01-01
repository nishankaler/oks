const { randomUUID } = require('node:crypto')

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const lifetime = 3600000
const valid = (id) => typeof id === 'string' && uuid.test(id)

// Only an opt-in device may see the final answer. Do not fall back to the
// prompt, reasoning, commands, tool output, error, transcript or project.
function excerpt(turn) {
  const message = turn?.items?.at(-1)
  if (message?.type !== 'agentMessage' || typeof message.text !== 'string') return
  let source = message.text.slice(0, 1024).trim()
  if (source.startsWith('```openkey-card')) {
    // Never leak raw JSON, URLs or action metadata from a card.
    try {
      const card = JSON.parse(message.text.slice(0, 16384).split('\n')[1])
      if (typeof card?.title !== 'string') return
      const row = card.type === 'weather' && Array.isArray(card.rows?.[0]) ? card.rows[0].slice(0, 3) : []
      source = [card.title, ...row.filter((item) => typeof item === 'string')].join(' · ')
    } catch {
      return
    }
  }
  const value = source.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim()
    .replace(/^(?:sure|of course|certainly|here you go)[.!] +/i, '')
  if (!value) return
  let result = ''
  for (const { segment } of new Intl.Segmenter().segment(value)) {
    if (Buffer.byteLength(result) + Buffer.byteLength(segment) > 180) break
    result += segment
  }
  return result.trim() || undefined
}

// A one-use reference is scoped to a paired phone, a single completed turn
// and its current conversation. No text or device token is cached.
class PhoneReplies {
  constructor(phone) {
    this.phone = phone
    this.clear()
  }

  clear() {
    this.links = new WeakMap()
    this.origins = new WeakMap()
  }

  forget(device) {
    this.links.delete(device)
  }

  registration(body) {
    if (body.replyScope === undefined && body.replyPreviews === undefined) return {}
    if (!valid(body.replyScope) || (body.replyPreviews !== undefined && typeof body.replyPreviews !== 'boolean')) return
    return { replyScope: body.replyScope.toLowerCase(), replyPreviews: body.replyPreviews === true }
  }

  invalidate(thread) {
    for (const device of this.phone.devices) this.links.get(device)?.delete(thread)
  }

  // Associate ordinary chat alerts with the exact execution started by
  // this phone. A desktop turn or queued request must never inherit it.
  started(device, chat, afterReplyId) {
    const push = device.push
    if (!push?.replyScope || !chat?.id || chat.archived || chat.parent ||
        chat.limitless || this.phone.queue.rows.has(chat.id)) return
    const agent = this.phone.crew?.of(chat.project)
    if (agent ? !afterReplyId : !push.events.includes('chat/completed')) return
    const turn = this.phone.activities.current(chat.id)
    if (turn && !turn.ended) {
      const links = this.links.get(device) || new Map()
      this.links.set(device, links)
      this.origins.set(turn, { device, links, afterReplyId, agent: agent?.id })
    }
  }

  follows(device, active, afterReplyId) {
    const row = this.origins.get(active)
    return valid(afterReplyId) && row?.device === device && row.links === this.links.get(device) &&
      afterReplyId.toLowerCase() === row.afterReplyId
  }

  origin(thread, turn) {
    const active = this.phone.activities.current(thread)
    if (!active || active.ended || !turn?.id || turn.id !== active.id) return
    const row = this.origins.get(active)
    if (row && !row.agent && row.links === this.links.get(row.device)) return row.device
  }

  alert(device, payload, answer) {
    const scope = device.push?.replyScope
    const turn = answer?.turn
    const thread = payload.threadId
    if (!scope || payload.status !== 'completed' || !turn?.id || typeof turn.id !== 'string' ||
        !thread || Buffer.byteLength(thread) > 256 || answer.bot?.permission === 'limitless' ||
        (!answer.bot && (!answer.chat.model || answer.chat.limitless ||
          this.phone.agent.grants?.has(thread) || this.phone.agent.grants?.has(answer.chat.project)))) return payload
    const active = this.phone.activities.rows.get(device.id)
    const useLive = active?.device === device && active.push === device.push && active.thread === thread &&
      active.turn.id === turn.id && !active.completed
    const links = this.links.get(device) || new Map()
    const old = links.get(thread)
    if (old?.turn === turn.id && old.scope === scope) return payload
    if (links.size >= 64) links.delete(links.keys().next().value)
    const id = useLive ? active.id : randomUUID()
    const model = answer.chat.model || answer.bot?.model
    links.set(thread, {
      id, scope, turn: turn.id, agent: answer.bot?.id, project: answer.chat.project,
      model, agentModel: answer.bot?.model, expires: this.phone.now() + lifetime,
    })
    this.links.set(device, links)
    const preview = device.push.replyPreviews && excerpt(turn)
    return {
      ...payload,
      replyScope: scope, replyId: id,
      aps: {
        ...payload.aps,
        category: 'openkey.studio.answer',
        ...(preview && { alert: { title: payload.aps.alert.body, body: preview } }),
      },
    }
  }

  activity(row, turn) {
    const link = this.links.get(row.device)?.get(row.thread)
    if (!link || link.id !== row.id || link.turn !== row.turn.id || link.scope !== row.push.replyScope) return
    return { replyID: link.id, canWrite: true, ...(row.push.replyPreviews && { excerpt: excerpt(turn) }) }
  }

  // Validate the live conversation and consume the reference synchronously.
  // Every other enrolled phone loses its offer for this same turn too.
  async send(device, registration, body) {
    const phone = this.phone
    if (!registration || device.push !== registration || !phone.pushConfigured() ||
        !registration.events.includes('agent/completed') || !registration.replyScope) return 403
    if (Object.keys(body).length !== 4 || !valid(body.replyId) || !valid(body.replyScope) ||
        typeof body.threadId !== 'string' || typeof body.text !== 'string' ||
        !body.text.trim() || body.text.includes('\0') || Buffer.byteLength(body.text) > 16000) return 400
    const thread = body.threadId
    const link = this.links.get(device)?.get(thread)
    if (!link || link.id !== body.replyId.toLowerCase() || link.scope !== body.replyScope.toLowerCase() ||
        link.scope !== registration.replyScope || phone.now() >= link.expires) return 409
    const chat = phone.library.chat(thread)
    const bot = chat && phone.crew.of(chat.project)
    if (!chat || chat.id !== thread || chat.parent || chat.archived || chat.project !== link.project ||
        bot?.id !== link.agent || bot?.model !== link.agentModel || (chat.model || bot?.model) !== link.model ||
        phone.agent.active.has(thread) || phone.queue.rows.has(thread) ||
        [...phone.approvals.values()].includes(thread)) return 409
    if (bot) {
      if (phone.crew.conversation(bot)?.id !== thread || bot.permission === 'limitless' ||
          phone.crew.starting?.has(bot.id) || phone.crew.mail?.some((mail) => mail.to === bot.id)) return 409
    } else if (!registration.events.includes('chat/completed') || chat.limitless ||
        phone.agent.grants?.has(thread) || phone.agent.grants?.has(chat.project)) return 409
    // Crew checks its own exact model. Auto is a virtual route, so verify
    // its saved effort still has an eligible target before consuming the offer.
    if ((!bot || link.model === 'studio:auto') && !phone.hasModel(link.model, chat.effort)) return 409
    const latest = phone.agent.history(thread).at(-1)
    if (latest?.id !== link.turn || latest.status !== 'completed' || latest.error) return 409
    this.invalidate(thread)
    // A notification cannot supply a model, grant access, attach a photo or
    // approve an action. Bypass the queue so a race cannot defer a send.
    const input = {
      text: body.text.trim(), model: link.model, permission: 'read-only', mode: 'read',
      effort: chat.effort || 'default', tags: [], images: [],
    }
    if (bot) {
      if (await phone.crew.phoneSend(bot.id, input, thread) !== thread) return 409
    } else {
      const sent = await phone.agent.send({ ...input, id: thread, project: link.project, limited: true })
      if (sent.id !== thread) return 409
    }
    if (device.push === registration) this.started(device, chat, link.id)
    return 202
  }
}

module.exports = { PhoneReplies }
