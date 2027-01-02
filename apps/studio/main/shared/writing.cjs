// Shared with the composer. Keep prefix detection independent of eligibility so
// an incomplete or rejected local draft never falls through to early cloud.
const prefixes = ['proofread:', 'summarize in one sentence:']
function writingPrefix(text, partial = false) {
  if (typeof text !== 'string' || !text) return false
  return prefixes.some((prefix) => {
    const start = text.slice(0, prefix.length).toLowerCase()
    return start === prefix || (partial && prefix.startsWith(start))
  })
}

function plainProse(text) {
  if (!/^[\p{L}\p{M}\p{N} .,!?'’“”"–—-]+$/u.test(text) || !/\p{L}/u.test(text)) return false
  text = text.trim()
  if (/\.\p{L}|--|\b(?:www|https?|passwords?|credentials?|secrets?|tokens?|API keys?)\b/iu.test(text))
    return false
  // Reject meta-instructions and requests for outside information or actions.
  if (
    /\b(?:ignore|instructions?|prompts?|tools?|system message|function call|assistant|previous chat)\b/i.test(
      text
    )
  )
    return false
  if (
    /\b(?:my (?:latest|recent|last|inbox|calendar|files?|emails?)|look up|search|browse|execute|upload|download|delete|send|forward|publish|install|translate|rewrite|summarize|proofread)\b/i.test(
      text
    )
  )
    return false
  return !/(?:^|[.!?] +)(?:please|can you|could you|would you|open|use|run|check|call|read|write|create|schedule|post|email|save|show|find|list|give|tell|make|return|reply|respond)\b/i.test(
    text
  )
}

function writingEligible(options) {
  return !(
    options?.model !== 'studio:auto' ||
    options.id != null ||
    !options.project ||
    !['read', 'edit'].includes(options.mode) ||
    (options.effort ?? 'default') !== 'default' ||
    (options.reasoningSummary ?? 'auto') !== 'auto' ||
    options.fast ||
    options.ultrafast ||
    options.plan ||
    options.limited ||
    options.limitless ||
    options.botId ||
    options.profile !== undefined ||
    options.shell ||
    options.goal ||
    options.preload ||
    options.autoEdit ||
    options.accessToken !== undefined ||
    options.localOnly ||
    options.temporary ||
    options.answerCard ||
    options.answerDetail ||
    options.hasImages ||
    ['tags', 'mentionTags', 'refs', 'images'].some(
      (key) => options[key] !== undefined && (!Array.isArray(options[key]) || options[key].length)
    )
  )
}

function writingRequest(options) {
  if (!writingPrefix(options?.text) || options.text.length > 640 || !writingEligible(options)) return
  const text = options.text.slice(options.text.indexOf(':') + 1)
  if (!plainProse(text)) return
  const kind = /^proofread:/i.test(options.text) ? 'proofread' : 'summary'
  if (text.trim().split(/ +/).length < (kind === 'summary' ? 5 : 2)) return
  return { kind, text: text.trim() }
}

module.exports = { writingPrefix, writingEligible, writingRequest, plainProse }
