const spans = [
  'routed',
  'ack',
  'firstText',
  'firstToolDispatch',
  'firstToolResult',
  'final',
  'cancelled',
]

class Traces {
  records = []
  active = new Map()

  record(runId, { submitAt = performance.now(), route = 'manual', profileKind = 'chat' } = {}) {
    const record = {
      runId,
      route: ['quick', 'standard', 'deep'].includes(route) ? route : 'manual',
      profileKind: ['chat', 'plan'].includes(profileKind) ? profileKind : 'custom',
      modelCalls: 0,
      toolCalls: 0,
      durations: { submit: 0 },
    }
    this.records.push(record)
    this.active.set(runId, { record, submitAt })
    if (this.records.length > 200) {
      const removed = this.records.shift()
      this.active.delete(removed.runId)
    }
    return runId
  }

  mark(runId, name, at = performance.now()) {
    const active = this.active.get(runId)
    if (!active || !spans.includes(name) || active.record.durations[name] !== undefined) return false
    active.record.durations[name] = Math.max(0, Math.round(at - active.submitAt))
    return true
  }

  modelCall(runId, count = 1) {
    const active = this.active.get(runId)
    if (active && Number.isFinite(count) && count > 0) active.record.modelCalls += Math.floor(count)
  }

  toolCall(runId) {
    const active = this.active.get(runId)
    if (active) active.record.toolCalls++
  }

  finish(runId, { at = performance.now(), cancelled = false } = {}) {
    if (cancelled) this.mark(runId, 'cancelled', at)
    this.mark(runId, 'final', at)
    this.active.delete(runId)
  }

  list() {
    return this.records.map((record) => ({
      ...record,
      durations: { ...record.durations },
    }))
  }

  summary() {
    const result = { sampleCount: this.records.length, spans: {} }
    for (const name of ['ack', 'firstText', 'firstToolResult', 'final']) {
      const values = this.records
        .map((record) => record.durations[name])
        .filter(Number.isFinite)
        .sort((left, right) => left - right)
      if (!values.length) {
        result.spans[name] = { count: 0, median: null }
        continue
      }
      const nearestRank = (fraction) => values[Math.ceil(fraction * values.length) - 1]
      result.spans[name] = {
        count: values.length,
        median: nearestRank(0.5),
        ...(values.length >= 20 ? { p95: nearestRank(0.95) } : {}),
      }
    }
    return result
  }

  clear() {
    this.records = []
    this.active.clear()
    return this.summary()
  }
}

const traces = new Traces()

module.exports = { Traces, traces }
