const { randomUUID } = require('node:crypto')

// The Island is deliberately limited to one complete, non-sensitive
// question. Never present a shortened option or convert an approval into
// an answer. The desktop form remains authoritative.
const visible = (value, limit) =>
  typeof value === 'string' && value.trim() && value === value.trim() && value.length <= limit &&
  !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
function compactForm(detail) {
  if (detail?.kind !== 'studio/question' || detail.action !== 'question' ||
      !visible(detail.title, 145) || Buffer.byteLength(detail.title) > 300) return
  const form = detail.form
  const fields = form?.properties
  const answer = fields?.answer
  if (!answer || answer.type !== 'string' || !Array.isArray(answer.oneOf) ||
      !Array.isArray(form.required) || form.required.length !== 1 || form.required[0] !== 'answer' ||
      Object.keys(fields).some((key) => !['answer', 'answer_custom'].includes(key)) ||
      answer.oneOf.length > 3) return
  const options = []
  for (const item of answer.oneOf) {
    if (!visible(item?.title, 18) || item.const !== item.title || options.includes(item.title)) return
    options.push(item.title)
  }
  const custom = fields.answer_custom
  if (custom && (custom.type !== 'string' || custom.oneOf)) return
  return { prompt: detail.title, options, acceptsText: !options.length || !!custom }
}

class PhoneQuestions {
  constructor(phone) {
    this.phone = phone
    this.clear()
  }
  clear() { this.offers = new WeakMap() }

  // Each phone receives an independent, short-lived reference. A connection
  // reset, a new turn or a changed form can never inherit an old button.
  current(device, thread, requestId) {
    const phone = this.phone
    const registration = device?.push
    if (!registration?.questionReplies || !registration.replyPreviews || !registration.replyScope ||
        !registration.events.includes('approval') || !phone.pushConfigured() ||
        !phone.devices.includes(device) || phone.account.denial(device) ||
        typeof thread !== 'string' || !thread || Buffer.byteLength(thread) > 256) return
    const chat = phone.library.chat(thread)
    if (!chat || chat.archived || chat.parent || chat.limitless) return
    const bot = phone.crew?.of(chat.project)
    const turn = phone.activities.current(thread)
    if (!turn || turn.ended || !turn.id || bot?.permission === 'limitless') return
    if (bot) {
      if (phone.crew.conversation(bot)?.id !== thread) return
    } else if (!registration.events.includes('chat/completed') ||
               phone.replies.origin(thread, turn) !== device) return
    const ids = [...phone.approvals].filter(([, id]) => id === thread)
    if (ids.length !== 1 || (requestId && ids[0][0] !== requestId)) return
    const request = ids[0][0]
    const detail = phone.agent.requestDetails?.get(request)
    if (detail?.threadId !== thread || !phone.agent.requests?.has(request)) return
    const form = compactForm(detail)
    if (!form) return
    let devices = this.offers.get(detail)
    if (!devices) {
      devices = new WeakMap()
      this.offers.set(detail, devices)
    }
    const prior = devices.get(device)
    const fingerprint = JSON.stringify(form)
    if (prior && prior.registration === registration) {
      if (prior.used || prior.turn !== turn || prior.fingerprint !== fingerprint ||
          prior.expires <= phone.now() || prior.request !== request) return
      return prior
    }
    const offer = {
      id: randomUUID(), request, turn, registration, form, fingerprint,
      expires: phone.now() + 15 * 60_000,
    }
    devices.set(device, offer)
    return offer
  }

  frame(device, thread, requestId) {
    const row = this.current(device, thread, requestId)
    if (row) return { id: row.id, replyScope: row.registration.replyScope, ...row.form }
  }

  activity(row) {
    const current = this.current(row.device, row.thread)
    if (current?.turn === row.turn) return { id: current.id, reference: row.id, ...current.form }
  }

  alert(device, payload) {
    const link = this.current(device, payload.threadId, payload.requestId)
    if (!link) return payload
    const { prompt, options, acceptsText } = link.form
    const body = [prompt, ...options.map((value, index) => (index + 1) + '. ' + value)].join('\n')
    return {
      ...payload,
      questionId: link.id,
      replyScope: link.registration.replyScope,
      aps: {
        ...payload.aps, alert: { title: 'Question from Studio', body },
        category: 'openkey.studio.question.' + options.length + (acceptsText ? '.write' : ''),
      },
    }
  }

  answer(device, registration, body) {
    if (!registration || registration !== device.push || !registration.questionReplies ||
        !registration.replyPreviews || !registration.replyScope) return 403
    if (!body || Object.keys(body).length !== 4 || typeof body.questionId !== 'string' ||
        typeof body.replyScope !== 'string' || typeof body.threadId !== 'string' ||
        (body.option === undefined) === (body.text === undefined)) return 400
    const link = this.current(device, body.threadId)
    if (!link || link.id !== body.questionId.toLowerCase() ||
        registration.replyScope !== body.replyScope.toLowerCase()) return 409
    const { options, acceptsText } = link.form
    let answer
    if (body.option !== undefined) {
      if (!Number.isInteger(body.option) || body.option < 0 || body.option >= options.length) return 422
      answer = { answer: options[body.option] }
    } else {
      if (!acceptsText || typeof body.text !== 'string' || !body.text.trim() ||
          body.text.includes('\0') || Buffer.byteLength(body.text) > 4000) return 422
      answer = { [options.length ? 'answer_custom' : 'answer']: body.text }
    }
    // Agent.respond synchronously retires the request on every device.
    link.used = true
    this.phone.agent.respond(link.request, answer)
    return 200
  }
}

module.exports = { PhoneQuestions }
