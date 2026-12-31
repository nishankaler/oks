const operations = new Map([
  ['research', 'researching'],
  ['delegate', 'researching'],
  ['orchestrate', 'researching'],
  ['websearch', 'researching'],
  ['search', 'researching'],
  ['sessions', 'researching'],
  ['read', 'reading'],
  ['list', 'reading'],
  ['symbols', 'reading'],
  ['glob', 'reading'],
  ['grep', 'reading'],
  ['find', 'reading'],
  ['locate', 'reading'],
  ['session', 'reading'],
  ['diff', 'checking'],
  ['check', 'checking'],
  ['test', 'checking'],
  ['edit', 'coding'],
  ['write', 'coding'],
  ['patch', 'coding'],
  ['format', 'coding'],
  ['plan', 'planning'],
  ['tasks', 'planning'],
  ['connect', 'connecting'],
  ['question', 'waiting'],
])

export function operationState(title) {
  if (typeof title !== 'string') return 'running'
  const token = title.slice(0, 25).split(' ')[0]
  if (!token || token.length > 24) return 'running'
  return operations.get(token) || 'running'
}

export function botWorkState({ pending, stopping, busy, operation, error, lastType, lastStatus, turnStatus } = {}) {
  if (pending || stopping) return 'alert'
  if (error || lastStatus === 'failed' || turnStatus === 'failed') return 'failed'
  if (busy) return operation ? operationState(operation) : 'thinking'
  if (lastStatus === 'stopped' || lastStatus === 'cancelled' || turnStatus === 'interrupted')
    return 'stopped'
  if ((lastType === 'agentMessage' || lastType === 'assistant') && (lastStatus === 'completed' || turnStatus === 'completed'))
    return 'done'
  return 'idle'
}
