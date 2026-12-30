const fs = require('node:fs')
const { modelLabel } = require('./model-label.cjs')

async function totals(agent, project, days, year, breakdown = false) {
  const hours = Array(24).fill(0)
  if (project) agent.library.project(project)
  const since = days ? Date.now() - days * 86400000 : 0
  const daily = new Map()
  const dayKey = (date) =>
    [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    ].join('-')
  const count = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0)
  const models = new Map(),
    tools = new Map()
  let chats = 0,
    skipped = 0
  for (const c of [...agent.library.data.chats]) {
    if (project && c.project !== project) continue
    try {
      const file = agent.file(c.id)
      const stat = await fs.promises.stat(file)
      if (stat.size > 64 * 1024 * 1024) {
        skipped++
        continue
      }
      const turns = JSON.parse(await fs.promises.readFile(file, 'utf8'))
      let included = false
      for (const t of turns) {
        if (!t.started || t.started < since) continue
        const started = new Date(t.started)
        if (!Number.isFinite(started.getTime()) || (year && started.getFullYear() !== year)) continue
        hours[started.getHours()]++
        included = true
        const external = ['acp', 'codex', 'claude', 'devin'].includes(t.profile)
        const model = t.local ? 'Local shell' : external ? t.profile + '/' + t.model : t.model || 'Unknown'
        const input = count(t.input),
          output = count(t.output)
        const tokens = count(t.tokens) || input + output
        const key = dayKey(started)
        if (!daily.has(key)) daily.set(key, { date: key, turns: 0, tokens: 0 })
        const day = daily.get(key)
        day.turns++
        day.tokens += tokens
        if (breakdown) {
          const parts = (day.parts ||= new Map())
          if (!parts.has(model)) parts.set(model, { tokens: 0, turns: 0, input: 0, output: 0, cached: 0 })
          const part = parts.get(model)
          part.turns++
          part.tokens += tokens
          part.input += input
          part.output += output
          part.cached += Math.min(input, count(t.cached))
        }
        if (!models.has(model))
          models.set(model, {
            turns: 0,
            tokens: 0,
            input: 0,
            output: 0,
            cached: 0,
            ms: 0,
            failed: 0,
            external: external ? modelLabel(t.model) : undefined,
            agent: external ? t.profile : undefined,
          })
        const row = models.get(model)
        row.turns++
        row.ms += Math.max(0, (t.finished || t.started) - t.started)
        if (t.status === 'failed') row.failed++
        row.input += input
        row.output += output
        row.cached += Math.min(input, count(t.cached))
        row.tokens += tokens
        for (const item of t.items) {
          if (!['commandExecution', 'fileChange', 'tasks'].includes(item.type)) continue
          const name =
            item.operation ||
            item.toolType ||
            { fileChange: 'edit', commandExecution: 'other actions', tasks: 'tasks' }[item.type]
          tools.set(name, (tools.get(name) || 0) + 1)
        }
      }
      if (included) chats++
    } catch {
      skipped++
    }
  }
  const keys = agent.vault.list()
  const rateKeys = new Map()
  const rows = Array.from(models, ([id, counts]) => {
    const k = keys.find((k) => k.id === id)
    const planModel = typeof id === 'string' && id.match(/^chatgpt-[a-f\d]{20}-(.+)$/)?.[1]
    const rateKey = k ? JSON.stringify([k.id, k.model]) : counts.external ? id : undefined
    rateKeys.set(id, rateKey)
    return {
      ...counts,
      ...(planModel ? { planUsage: true } : {}),
      label:
        k || planModel
          ? modelLabel(k?.model || planModel)
          : counts.external || (id === 'Local shell' ? id : 'Unavailable model'),
      provider:
        k?.label || (planModel ? 'ChatGPT' : counts.external ? id.split('/')[0].toUpperCase() : undefined),
      rateKey,
    }
  }).sort((a, b) => b.tokens - a.tokens)
  if (breakdown)
    for (const day of daily.values())
      day.parts = Array.from(day.parts, ([id, counts]) => ({ ...counts, rateKey: rateKeys.get(id) }))
  return {
    chats,
    ...(year ? { hours } : {}),
    skipped,
    rows,
    days: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    tools: [...tools].sort((a, b) => b[1] - a[1]),
  }
}
const counters = [
  'projects',
  'chats',
  'models',
  'connections',
  'running',
  'terminals',
  'memoryMB',
  'uptime',
  'approvals',
]
const events = [
  'turn/started',
  'turn/completed',
  'approval',
  'approval/resolved',
  'error',
  'queue',
  'chat/updated',
]
function capture(data) {
  if (
    data?.format !== 'openkey-diagnostics/1' ||
    !/^[\d.]{1,30}$/.test(data.version) ||
    !Array.isArray(data.events)
  )
    throw Error('Choose a Studio diagnostic capture.')
  const number = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0)
  return {
    format: data.format,
    version: String(data.version),
    time: number(data.time),
    ...Object.fromEntries(counters.map((k) => [k, number(data[k])])),
    events: data.events
      .slice(-100)
      .filter((e) => events.includes(e?.method))
      .map((e) => ({ method: e.method, time: number(e.time) })),
  }
}
class Metrics {
  events = []
  record(method) {
    if (events.includes(method)) {
      this.events.push({ method, time: Date.now() })
      if (this.events.length > 100) this.events.shift()
    }
  }
  read(version, agent, connections, terminals) {
    return capture({
      format: 'openkey-diagnostics/1',
      version,
      time: Date.now(),
      projects: agent.library.data.projects.length,
      chats: agent.library.data.chats.length,
      models: agent.vault.list().length,
      connections: connections.active.size,
      running: agent.active.size,
      terminals: terminals.tabs.size,
      approvals: agent.requests.size,
      memoryMB: Math.round(process.memoryUsage().rss / 1048576),
      uptime: Math.round(process.uptime()),
      events: this.events,
    })
  }
}
module.exports = { Metrics, totals, capture }
