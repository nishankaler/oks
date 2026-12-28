const { randomUUID } = require('node:crypto')

function toolCall({ studio, ...args }) {
  if (studio === 'list') studio = 'read'
  else if (studio === 'replace') {
    studio = 'edit'
    args = { path: args.path, oldString: args.before, newString: args.after }
  } else if (studio === 'create') studio = 'write'
  else if (studio === 'run') {
    studio = 'shell'
    args = { command: Array.isArray(args.argv) ? args.argv.join(' ') : args.argv }
  } else if (!['read', 'glob', 'grep', 'patch'].includes(studio)) studio = 'studio_' + studio
  return {
    id: 'call_' + randomUUID(),
    type: 'function',
    function: { name: studio, arguments: JSON.stringify(args) },
  }
}
function messageFor(value) {
  if (typeof value === 'string') return { content: value }
  if (value?.tool_calls) return value
  return { content: null, tool_calls: [toolCall(value)] }
}
function completion(value) {
  return Response.json({ choices: [{ message: messageFor(value) }] })
}
module.exports = { toolCall, messageFor, completion }
