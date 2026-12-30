const fs = require('node:fs')
const path = require('node:path')

// Only the user's own request can select a built-in. Never inspect page content,
// model output, attachments or earlier turns. Toolkit still approves each action.
function cloudRequest(text) {
  return /\b(?:cloud|remote|hosted) (?:computer|desktop|browser)\b/i.test(text)
}
function controls(tags, text, mode, root) {
  if (cloudRequest(text)) return tags.filter((t) => t.kind !== 'builtin')
  if (mode !== 'edit' || tags.some((t) => t.kind === 'builtin')) return tags
  const request = String(text)
    .trim()
    .replace(/^(?:(?:can|could|would) you |please )+/i, '')
  if (
    /^(?:access|enable|start|activate) (?:the )?computer use[?!. ]*$/i.test(request) ||
    /^computer use(?:[?!. ]*$|\s*:\s*\S)/i.test(request)
  )
    return [...tags, { kind: 'builtin', id: 'computer' }]
  // A bare domain can also name a project file, as in "Check main.js".
  const target = /^(?:open|visit|go to|check|look at)\s+((?:[\w-]+\.)+[a-z]{2,})\b/i.exec(request)
  if (root && target && fs.existsSync(path.join(root, target[1]))) return tags
  const id =
    /^(?:use (?:the |my )?(?:computer(?: use)?|mac|desktop)\b|control (?:my |the )?(?:mac|computer)\b)/i.test(
      request
    )
      ? 'computer'
      : target ||
          /^(?:browse\b|use (?:the |your )?(?:in-app |web |app )?browser\b|(?:open|visit|go to|check|look at)\s+https?:\/\/)/i.test(
            request
          )
        ? 'browser'
        : null
  return id ? [...tags, { kind: 'builtin', id }] : tags
}
const builtinControls = ['computer', 'browser'].map((id) => ({ kind: 'builtin', id }))
function controlStatus(tags, mode, automatic = false) {
  if (mode === 'read') return 'Computer use and browser are disabled for this read-only turn.'
  if (automatic)
    return [
      'Current turn controls supersede earlier tool availability reports.',
      'Computer use and the browser are available. Use them only when the task needs a Mac app or a website, and prefer project tools for files and code.',
      'Only report permission denial from an actual tool error.',
    ].join(' ')
  const has = (id) => tags.some((t) => t.kind === 'builtin' && t.id === id)
  const computer = has('computer')
  return [
    'Current turn controls supersede earlier tool availability reports.',
    computer
      ? 'Computer use is selected. Use computer directly for requested local Mac actions. No plugin or tools lookup is needed. Verify the result.'
      : 'Computer use is not selected for this turn. Do not substitute another tool.',
    computer || has('browser') ? 'Browser is selected.' : 'Browser is not selected.',
    'An empty tool search is not a macOS permission check. Only report permission denial from an actual tool error.',
  ].join(' ')
}
module.exports = { builtinControls, controls, cloudRequest, controlStatus }
