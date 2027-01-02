const { WritingWorker } = require('./writing-worker.cjs')
const { writingEligible, writingRequest, plainProse } = require('./shared/writing.cjs')
const { unsafe } = require('./shared/text-safety.cjs')

function result(request, value) {
  if (typeof value !== 'string' || value.length > 1200) return
  // Treat semicolons as clause boundaries for command checks only.
  if (!plainProse(value.replaceAll(';', '.')) || unsafe(value)) return
  const text = value.trim()
  if (
    /^(?:here (?:is|are)|sure|sorry|as an ai|i (?:can|will)|i['’]ll)\b/i.test(text) ||
    /\b(?:sent|emailed|scheduled|created|updated|deleted|opened|published|posted)\b/i.test(text)
  )
    return
  if (request.kind === 'summary' && (!/[.!?]$/.test(text) || /[.!?] +\S/.test(text))) return
  // A proofread should preserve the words and numbers in the original. For
  // a summary allow paraphrasing but still require a link to the source.
  const numbers = (s) => s.match(/\p{N}+(?:[.,]\p{N}+)*/gu) || []
  const source = numbers(request.text)
  const output = numbers(text)
  if (output.some((n) => !source.includes(n))) return
  const words = (s) => s.toLowerCase().match(/[\p{L}\p{M}]+/gu) || []
  const before = words(request.text)
  const after = words(text)
  const shared = after.filter((word) => before.includes(word)).length
  if (request.kind === 'summary') {
    if (text.length > request.text.length + 15 || shared < 2) return
  } else if (
    source.join(' ') !== output.join(' ') ||
    shared < Math.max(before.length, after.length) / 2 ||
    text.length > request.text.length * 1.4 + 6
  )
    return
  return text
}

function allowed(owner, agent, project) {
  try {
    return (
      owner.preemptive &&
      !owner.isDestroyed() &&
      owner.isFocused() &&
      owner.view.current === project &&
      !agent.instructions.trim() &&
      !agent.crew?.of(project) &&
      !agent.grants.has(project) &&
      agent.library.project(project).noFolder === true
    )
  } catch {
    // A window or project may have disappeared since the last edit.
    return false
  }
}

// Hold one draft per window, separate from the provider request cache. Only
// a completed answer can cross into Send. Never await a cold generation.
class LocalWriting {
  windows = new WeakMap()

  constructor(worker = () => new WritingWorker()) {
    this.worker = worker
  }

  cancel(owner) {
    this.windows.get(owner)?.draft?.cancel()
  }

  close(owner) {
    const state = this.windows.get(owner)
    if (!state) return
    this.windows.delete(owner)
    clearTimeout(state.idle)
    state.draft?.cancel()
    state.worker.close()
  }

  warm(owner, agent, options) {
    if (!writingEligible(options) || !allowed(owner, agent, options.project)) return
    const { project } = options
    let state = this.windows.get(owner)
    if (state && (state.project !== project || state.agent !== agent)) {
      this.close(owner)
      state = undefined
    }
    if (!state) {
      const worker = this.worker()
      if (!worker.available()) return
      state = { worker, project, agent, warm: worker.request('warm').catch(() => false) }
      this.windows.set(owner, state)
    }
    clearTimeout(state.idle)
    state.idle = setTimeout(() => this.close(owner), 45000).unref()
    return state
  }

  async prepare(owner, agent, options) {
    this.cancel(owner)
    const request = writingRequest(options)
    if (!request || unsafe(options.text)) return
    const state = this.warm(owner, agent, options)
    if (!state) return
    const { project, text, mode, progressUpdates, autoCompact, compactWhen } = options
    const controller = new AbortController()
    const { signal } = controller
    const matches = (current, sent) =>
      !signal.aborted &&
      this.windows.get(owner) === state &&
      current === agent &&
      sent.project === project &&
      sent.mode === mode &&
      sent.text === text &&
      sent.progressUpdates === progressUpdates &&
      !!sent.autoCompact === !!autoCompact &&
      sent.compactWhen === compactWhen &&
      !!writingRequest(sent) &&
      allowed(owner, agent, project)
    const draft = {
      matches,
      cancel() {
        clearTimeout(draft.timer)
        controller.abort()
        if (state.draft === draft) state.draft = undefined
        draft.answer = undefined
      },
      takeWriting(current, sent) {
        const answer = matches(current, sent) ? draft.answer : undefined
        draft.cancel()
        return answer
      },
    }
    state.draft = draft
    draft.timer = setTimeout(draft.cancel, 15000).unref()
    try {
      if (!(await state.warm) || !matches(agent, options)) return draft.cancel()
      const value = await state.worker.request(request.kind, request.text, signal)
      if (matches(agent, options)) draft.answer = result(request, value)
    } catch {
      // Preparation never retries with a provider or exposes helper errors.
    }
    if (!draft.answer) draft.cancel()
  }

  submit(owner, agent, options) {
    const state = this.windows.get(owner)
    const draft = state?.draft
    if (!draft) return
    if (!draft.answer || !draft.matches(agent, options)) return draft.cancel()
    state.draft = undefined
    return draft
  }
}

module.exports = { LocalWriting }
