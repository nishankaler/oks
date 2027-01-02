const { isDeepStrictEqual } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')
const { draftLimit, shortEditLimit } = require('./shared/preload.cjs')
const { unsafe } = require('./shared/text-safety.cjs')
const { LocalWriting } = require('./local-writing.cjs')
const { writingPrefix } = require('./shared/writing.cjs')

function eligible(options) {
  return (
    typeof options.text === 'string' &&
    options.text.length <= 100000 &&
    /^[^/!\s]/.test(options.text) &&
    !unsafe(options.text) &&
    !options.localOnly &&
    !options.shell &&
    !options.goal &&
    options.profile === undefined &&
    !options.hasImages &&
    !options.images?.length &&
    !options.refs?.length &&
    !options.tags?.length
  )
}

function copyArray(value) {
  return Array.isArray(value) ? structuredClone(value) : []
}

function attachmentSnapshot(options) {
  return {
    refs: copyArray(options.refs),
    images: !!options.hasImages || !!options.images?.length,
    tags: copyArray(options.tags),
  }
}

function permissionSnapshot(options) {
  return {
    accessToken: options.accessToken,
    mode: options.mode,
    plan: !!options.plan,
    profile: options.profile,
    limited: !!options.limited,
    limitless: !!options.limitless,
    botId: options.botId,
    autoEdit: !!options.autoEdit,
    shell: !!options.shell,
    goal: !!options.goal,
  }
}

function botSnapshot(agent, project) {
  const bot = agent?.crew?.of(project)
  return bot ? structuredClone(bot) : undefined
}

function standalone(text) {
  if (text.length > shortEditLimit || /[\r\n`]/.test(text)) return false
  const edits = /\b(?:add|edit|implement|fix|change|replace|update|remove|rename|delete|refactor|patch)\b/i
  if (edits.test(text) || /\b(?:files?|repo|codebase|project)\b/i.test(text)) return false
  if (/^(?:(?:please|can you|could you)\s+)*(?:create|build|make|install|run)\b/i.test(text)) return false
  const { fileReferences, symbolsIn } = require('./code-context.cjs')
  return !fileReferences(text).paths.length && !symbolsIn(text).length
}

// The Responses adapter uses the engine session ID as a provider cache
// hint. Fresh draft and submitted sessions have different IDs.
function comparable(run, body) {
  if (run.pair.protocol === 'responses' && body.prompt_cache_key === run.cacheID)
    return { ...body, prompt_cache_key: undefined }
  return body
}

// A draft owns the upstream request independently of the disposable OpenCode
// session used to build it. Only a real Send can take the unread response.
class Draft {
  controller = new AbortController()
  timer = setTimeout(() => this.cancel(), 15000).unref()

  constructor(options, agent, localDay) {
    this.options = { ...options }
    this.attachments = attachmentSnapshot(options)
    this.permissions = permissionSnapshot(options)
    this.agent = agent
    this.localDay = localDay
    this.day = this.localDay()
    this.bot = botSnapshot(this.agent, options.project)
  }
  cancel() {
    clearTimeout(this.timer)
    this.controller.abort()
  }
  matches(options) {
    return (
      eligible(options) &&
      !!this.options.preload === !!options.preload &&
      [
        'id',
        'project',
        'text',
        'botId',
        'model',
        'mode',
        'plan',
        'effort',
        'fast',
        'ultrafast',
        'progressUpdates',
        'limitlessHandoff',
        'reasoningSummary',
      ].every((key) => this.options[key] === options[key]) &&
      isDeepStrictEqual(this.attachments, attachmentSnapshot(options)) &&
      isDeepStrictEqual(this.permissions, permissionSnapshot(options)) &&
      this.day === this.localDay() &&
      isDeepStrictEqual(this.bot, botSnapshot(this.agent, options.project))
    )
  }
  start(run, body, request) {
    this.controller.signal.throwIfAborted()
    if (this.response) throw Error('Draft already started.')
    this.pair = {
      key: run.pair.key,
      base: run.pair.base,
      protocol: run.pair.protocol,
      model: run.pair.model,
    }
    this.resolvedModel = run.chat?.model || run.pair.model
    this.body = structuredClone(comparable(run, body))
    this.started = performance.now()
    this.response = request(this.controller.signal)
    // A ChatGPT reply resolves in full. For streaming APIs the fetch resolves
    // at the headers. Never consume a draft stream just to time it.
    this.response.then(
      () => {
        this.ready = performance.now()
      },
      () => this.cancel()
    )
    // Even a complete function call must never reach the temporary session.
    run.finish.resolve()
  }
  take(run, body) {
    const pair = run.pair
    if (
      !this.response ||
      this.controller.signal.aborted ||
      run.steering.generation ||
      !this.matches(this.submittedOptions || this.options) ||
      this.resolvedModel !== run.chat.model ||
      this.options.effort !== run.chat.effort ||
      this.options.mode !== run.chat.mode ||
      !!this.options.plan !== !!run.chat.plan ||
      !!this.options.fast !== !!run.chat.fast ||
      this.pair.key !== pair.key ||
      this.pair.base !== pair.base ||
      this.pair.protocol !== pair.protocol ||
      this.pair.model !== pair.model ||
      !isDeepStrictEqual(this.body, comparable(run, body))
    ) {
      this.cancel()
      return
    }
    clearTimeout(this.timer)
    this.body = undefined
    if (run.metrics) {
      run.metrics.reusedEarly = true
      // A finished response can sit unused before Send. Exclude that idle time.
      const end = Math.min(this.sent, this.ready ?? this.sent)
      run.metrics.earlySavedMs = Math.round(end - this.started)
    }
    run.signal.addEventListener('abort', () => this.cancel(), { once: true })
    return this.response
  }
}

class Preemptive {
  drafts = new Map()

  constructor({
    worker,
    now = () => Date.now(),
    timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  } = {}) {
    this.now = now
    this.writing = new LocalWriting(worker)
    this.timeZone = timeZone
  }

  localDay() {
    const zone = this.timeZone()
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
        .formatToParts(new Date(this.now()))
        .map(({ type, value }) => [type, value])
    )
    return parts.year + '-' + parts.month + '-' + parts.day + '@' + zone
  }

  cancel(owner) {
    this.writing.cancel(owner)
    this.drafts.get(owner)?.cancel()
    this.drafts.delete(owner)
  }
  reset(owner) {
    this.cancel(owner)
    this.writing.close(owner)
  }
  prepareWriting(owner, agent, options) {
    this.drafts.get(owner)?.cancel()
    return this.writing.prepare(owner, agent, options)
  }
  async start(owner, agent, options) {
    this.cancel(owner)
    // Local preparation runs independently. A cloud request cannot be
    // unbilled once dispatched, even if the draft changes immediately.
    if (
      !owner.allowEarly ||
      (options.model === 'studio:auto' && !options.id && writingPrefix(options.text)) ||
      !eligible(options) ||
      options.text.length > shortEditLimit ||
      /[\r\n]/.test(options.text)
    )
      return
    const draft = new Draft(options, agent, () => this.localDay())
    this.drafts.set(owner, draft)
    draft.controller.signal.addEventListener(
      'abort',
      () => {
        if (this.drafts.get(owner) === draft) this.drafts.delete(owner)
      },
      { once: true }
    )
    if (options.preload) {
      const preload = owner.preload
      if (!preload?.matches(options)) return draft.cancel()
      // The typing predictor can finish before the last keystroke is searched.
      // Observe the existing scan without starting another search or inference.
      const signal = draft.controller.signal
      let status = preload.status(options)
      while (status.state === 'scanning') {
        // Once there are candidates, status also verifies file versions on disk.
        await delay(status.files.length ? 250 : 50, undefined, { signal }).catch(() => {})
        if (signal.aborted) return
        status = preload.status(options)
      }
      draft.preload = preload.pick(options)
      // A reply generated from a smaller selection could never be reused
      // once Send adds supporting files or expanded method bodies.
      if (
        draft.preload &&
        (draft.preload.text !== options.text ||
          draft.preload.prepared.rows.length !== draft.preload.rows.length ||
          draft.preload.prepared.rows.some((row, i) => row !== draft.preload.rows[i]))
      )
        return draft.cancel()
      if (
        !draft.preload &&
        options.mode === 'edit' &&
        (status.state !== 'no-match' || !standalone(options.text))
      )
        return draft.cancel()
    }
    return agent.preview(options, draft).then(
      () => {
        if (!draft.response) draft.cancel()
        return this.drafts.get(owner) === draft && performance.timeOrigin + draft.started
      },
      () => draft.cancel()
    )
  }
  submit(owner, options, agent) {
    const writing = this.writing.submit(owner, agent, options)
    if (writing) return writing
    const sent = performance.now()
    const draft = this.drafts.get(owner)
    this.drafts.delete(owner)
    const early = draft?.response && draft.matches(options)
    if (early) {
      draft.sent = sent
      draft.submittedOptions = {
        ...options,
        refs: copyArray(options.refs),
        tags: copyArray(options.tags),
        hasImages: !!options.hasImages || !!options.images?.length,
      }
    }
    if (early && !options.preload) return draft
    // Send can beat the speculative request even when local retrieval finished.
    if (
      !options.preload ||
      !eligible(options) ||
      !owner.preload?.matches(options) ||
      options.text.length > draftLimit
    )
      return draft?.cancel()
    // Use the current selection even for early requests. take() verifies the
    // resulting provider body, including any new or reranked excerpts.
    if (!early) draft?.cancel()
    const preload = owner.preload.pick(options, true)
    const pending = early ? draft : new Draft(options, draft?.agent, () => this.localDay())
    pending.preload = preload?.text === options.text ? preload : undefined
    if (pending.preload) return pending
    pending.preparing =
      early && owner.preload.status(options).state === 'no-match'
        ? Promise.resolve({ miss: 'no-match' })
        : owner.preload.finish(options, pending.controller.signal).catch(() => ({ miss: 'error' }))
    return pending
  }
}
module.exports = { Preemptive }
