const { isDeepStrictEqual } = require('node:util')
const { redact } = require('./stream.cjs')

function eligible(options) {
  return (
    typeof options.text === 'string' &&
    options.text.length <= 100000 &&
    /^[^/!\s]/.test(options.text) &&
    redact(options.text) === options.text &&
    !options.shell &&
    !options.goal &&
    options.profile === undefined &&
    options.accessToken === undefined &&
    !options.images?.length &&
    !options.refs?.length &&
    !options.tags?.length
  )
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

  constructor(options) {
    this.options = options
  }
  cancel() {
    clearTimeout(this.timer)
    this.controller.abort()
  }
  matches(options) {
    return (
      eligible(options) &&
      ['id', 'project', 'text', 'model', 'mode', 'plan', 'effort', 'fast', 'progressUpdates'].every(
        (key) => this.options[key] === options[key]
      )
    )
  }
  start(run, body, request) {
    this.controller.signal.throwIfAborted()
    if (this.response) throw Error('Draft already started.')
    this.pair = run.pair
    this.body = comparable(run, body)
    this.response = request(this.controller.signal)
    this.response.catch(() => this.cancel())
    // Even a complete function call must never reach the temporary session.
    run.finish.resolve()
  }
  take(run, body) {
    const pair = run.pair
    if (
      !this.response ||
      this.controller.signal.aborted ||
      run.steering.generation ||
      this.options.model !== run.chat.model ||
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
    run.signal.addEventListener('abort', () => this.cancel(), { once: true })
    return this.response
  }
}

class Preemptive {
  drafts = new Map()
  cancel(owner) {
    this.drafts.get(owner)?.cancel()
    this.drafts.delete(owner)
  }
  start(owner, agent, options) {
    this.cancel(owner)
    if (!eligible(options)) return
    const draft = new Draft(options)
    this.drafts.set(owner, draft)
    draft.controller.signal.addEventListener(
      'abort',
      () => {
        if (this.drafts.get(owner) === draft) this.drafts.delete(owner)
      },
      { once: true }
    )
    return agent.preview(options, draft).then(
      () => {
        if (!draft.response) draft.cancel()
        return this.drafts.get(owner) === draft
      },
      () => draft.cancel()
    )
  }
  submit(owner, options) {
    const draft = this.drafts.get(owner)
    this.drafts.delete(owner)
    if (draft?.response && draft.matches(options)) return draft
    draft?.cancel()
  }
}
module.exports = { Preemptive }
