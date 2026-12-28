// Only plain assignment data crosses the worker boundary. The host controls
// the agent, permissions, parent chat, model, cancellation and lifetime.
async function orchestrate(agent, chat, op, root, approve, signal) {
  const requests = await agent.scripts.execute(op.source, op.input, signal)
  if (
    !Array.isArray(requests) ||
    requests.length < 1 ||
    requests.length > 3 ||
    requests.some(
      (r) =>
        !r ||
        typeof r.prompt !== 'string' ||
        !r.prompt.trim() ||
        r.prompt.length > 10000 ||
        !['explore', 'review', 'general'].includes(r.agent)
    )
  )
    throw Error('Return 1–3 short research assignments for explore, review or general.')
  const rows = []
  for (const { agent: profile, prompt, id } of requests) {
    signal.throwIfAborted()
    const data = await agent.delegate(chat, { agent: profile, prompt, id }, root, approve, signal, {})
    rows.push(JSON.parse(data))
  }
  if (op.combine == null) return JSON.stringify(rows)
  return JSON.stringify({
    children: rows.map((row) => row.id),
    result: await agent.scripts.execute(op.combine, rows, signal),
  })
}
module.exports = { orchestrate }
