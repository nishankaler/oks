const operations = new Map([
  ['research', 'researching'],
  ['delegate', 'researching'],
  ['orchestrate', 'researching'],
  ['websearch', 'researching'],
  ['webfetch', 'researching'],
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
  ['create', 'coding'],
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

export function botWorkState({
  pending,
  stopping,
  busy,
  writing,
  operation,
  error,
  lastType,
  lastStatus,
  turnStatus,
} = {}) {
  if (pending) return 'alert'
  if (stopping) return 'waiting'
  if (busy) return operation ? operationState(operation) : writing ? 'writing' : 'thinking'
  if (turnStatus === 'interrupted' || lastStatus === 'stopped' || lastStatus === 'cancelled')
    return 'stopped'
  if (error || lastStatus === 'failed' || turnStatus === 'failed') return 'failed'
  if (lastStatus === 'partial' || lastStatus === 'interrupted') return 'interrupted'
  if (
    (lastType === 'agentMessage' || lastType === 'assistant') &&
    (lastStatus === 'completed' || turnStatus === 'completed')
  )
    return 'done'
  return 'idle'
}

// Match AgentWorkState.expression on iPhone. Use event metadata only. A
// disappearing busy flag or a restored transcript is not a success signal.
export function botPortrait(session, { pending, error } = {}) {
  const last = session?.items?.at(-1)
  const busy = !!session?.busy
  const tool = busy && session.items?.findLast((item) => item.status === 'inProgress' && item.operation)
  const state = botWorkState({
    pending: pending || session?.requests?.length,
    stopping: session?.stopping,
    error: error || session?.error,
    busy,
    writing: (last?.live && last.type === 'agentMessage') || last?.type === 'assistant',
    operation: tool?.operation,
    lastType: last?.type,
    lastStatus: last?.status,
    turnStatus: session?.interrupted ? 'interrupted' : last?.turn?.status,
  })
  const expression = { failed: 'sad', stopped: 'sleepy', interrupted: 'concerned', done: null, idle: null }
  return {
    attention: state === 'alert',
    working: busy,
    completed: state === 'done',
    expression: Object.hasOwn(expression, state) ? expression[state] : state,
  }
}
