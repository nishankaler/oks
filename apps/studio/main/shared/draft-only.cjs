const instruction =
  'Draft only: return the draft text only. Do not send, post, email, publish, or otherwise deliver it.'
const error = 'Draft only: sending is disabled for this turn.'
const negativeInstruction =
  /\b(?:don['’]?t|do\s+not)\s+(?:send|post|email|publish|submit|message|tweet|dm)\b|\bdraft\s+only\b|\bjust\s+draft\b|\bwithout\s+(?:sending|posting|email(?:ing)?|publishing|submitting|messaging|tweeting|dm(?:ing)?)\b/i
const outboundTool = /(send|post|reply|publish|submit|email|message|tweet|dm)/i
const readOnly = /\bread[-\s]?only\b/i
const computerTextActions = new Set(['type', 'key', 'keypress', 'settext', 'inserttext'])
const outboundApps = new Set([
  'com.apple.mobilesms',
  'com.apple.mail',
  'com.tinyspeck.slackmacgap',
  'messages',
  'mail',
  'slack',
])

function isDraftOnly(text) {
  return typeof text === 'string' && negativeInstruction.test(text)
}

function blocksOutboundTool(name, description) {
  return outboundTool.test(String(name || '')) && !readOnly.test(String(description || ''))
}

function blocksComputerInput(input = {}) {
  return (
    computerTextActions.has(String(input.action || '').toLowerCase()) &&
    outboundApps.has(String(input.app || '').toLowerCase())
  )
}

module.exports = { blocksComputerInput, blocksOutboundTool, error, instruction, isDraftOnly }
