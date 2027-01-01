const { randomUUID } = require('node:crypto')

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const lifetime = 3600000
const valid = (id) => typeof id === 'string' && uuid.test(id)

// Only an opt-in device may see the final answer. Do not fall back to the
// prompt, reasoning, commands, tool output, error, transcript or project.
function excerpt(turn) {
  const message = turn?.items?.at(-1)
  if (message?.type !== 'agentMessage' || typeof message.text !== 'string') return
  const value = message.text.slice(0, 1024).replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim()
  if (!value) return
  let result = ''
  for (const { segment } of new Intl.Segmenter().segment(value)) {
    if (Buffer.byteLength(result) + Buffer.byteLength(segment) > 180) break
    result += segment
  }
  return result.trim() || undefined
}

// A one-use reference is scoped to a paired phone, a single completed turn
// and its current agent conversation. No text or device token is cached.
class PhoneReplies {
  constructor(phone) {
    this.phone = phone
    this.clear()
  }

  clear() {
    this.links = new WeakMap()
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

  alert(device, payload, answer) {
    const scope = device.push?.replyScope
    const turn = answer?.turn
    const thread = payload.threadId
    if (!scope || payload.status !== 'completed' || !turn?.id || typeof turn.id !== 'string' ||
        !thread || Buffer.byteLength(thread) > 256 || answer.bot.permission === 'limitless') return payload
    const active = this.phone.activities.rows.get(device.id)
    const useLive = active?.device === device && active.push === device.push && active.thread === thread &&
      active.turn.id === turn.id && !active.completed
    const links = this.links.get(device) || new Map()
    const old = links.get(thread)
    if (old?.turn === turn.id && old.scope === scope) return payload
    if (links.size >= 64) links.delete(links.keys().next().value)
    const id = useLive ? active.id : randomUUID()
    const model = answer.bot.model || answer.chat.model
    links.set(thread, {
      id, scope, turn: turn.id, agent: answer.bot.id, project: answer.chat.project,
      model, expires: this.phone.now() + lifetime,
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
    return { replyID: link.id, ...(row.push.replyPreviews && { excerpt: excerpt(turn) }) }
  }

  // Validate the live conversation and consume the reference synchronously.
  // Every other enrolled phone loses its offer for this same turn too.
  send(device, registration, body) {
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
        !bot || bot.id !== link.agent || phone.crew.conversation(bot)?.id !== thread ||
        (bot.model || chat.model) !== link.model || bot.permission === 'limitless' ||
        phone.agent.active.has(thread) || phone.queue.rows.has(thread) || phone.crew.starting?.has(bot.id) ||
        phone.crew.mail?.some((mail) => mail.to === bot.id) ||
        [...phone.approvals.values()].includes(thread)) return 409
    const latest = phone.agent.history(thread).at(-1)
    if (latest?.id !== link.turn || latest.status !== 'completed' || latest.error) return 409
    this.invalidate(thread)
    // A notification cannot supply a model, grant access, attach a photo or
    // approve an action. Send as a read-only follow-up to the existing bot.
    const id = phone.crew.phoneSend(bot.id, {
      text: body.text.trim(), model: link.model, permission: 'read-only', mode: 'read',
      effort: chat.effort || 'default', tags: [], images: [],
    })
    return id === thread ? 202 : 409
  }
}

module.exports = { PhoneReplies }
