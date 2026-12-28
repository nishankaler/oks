const fs = require('node:fs')
const path = require('node:path')
const { files, preview } = require('./library.cjs')
const { redact } = require('./stream.cjs')

const builtin = [
  { id: 'build', name: 'Build', description: 'Implement and verify changes', prompt: '' },
  {
    id: 'plan',
    name: 'Plan',
    description: 'Plan before editing',
    readOnly: true,
    prompt:
      'Inspect relevant files. Propose a step-by-step plan with decisions, risks and tests. Ask about unclear requirements. Do not implement.',
  },
  {
    id: 'explore',
    name: 'Explore',
    description: 'Trace code and explain how it works',
    readOnly: true,
    prompt:
      'Investigate the project with read, find, glob and grep. Cite file paths and line numbers. Answer with evidence and flag uncertainties.',
  },
  {
    id: 'review',
    name: 'Review',
    description: 'Review changes for bugs and missing tests',
    readOnly: true,
    prompt:
      'Inspect Git changes and relevant source. Prioritize concrete defects and regressions. Include file paths, line numbers, and test gaps. If none, say so.',
  },
  {
    id: 'general',
    name: 'General',
    description: 'Research and answer a focused question',
    readOnly: true,
    prompt:
      'Research the question independently, checking relevant project files. Summarize the answer and cite evidence.',
  },
]
async function profiles(dir, root) {
  const result = root
    ? [...builtin]
    : builtin
        .filter((agent) => !['explore', 'review'].includes(agent.id))
        .map((agent) =>
          agent.id === 'build'
            ? { ...agent, name: 'Chat', description: 'Ask questions and use selected tools' }
            : agent
        )
  for (const [base, folder, source] of [
    [dir, 'agents', 'Personal'],
    [root, '.openkey/agents', 'Project'],
    [root, '.opencode/agents', 'Project'],
    [root, '.opencode/agent', 'Project'],
  ]) {
    if (!base) continue
    for (const f of (await files(base, folder).catch(() => [])).slice(0, 60)) {
      if (f.dir || !/^[a-z0-9][\w -]{0,39}\.md$/i.test(f.name)) continue
      const id = f.name.slice(0, -3).toLowerCase()
      if (result.some((a) => a.id === id)) continue
      const text = await preview(base, f.path).catch(() => '')
      const meta = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
      const prompt = redact(text.slice(meta?.[0].length || 0).trim()).slice(0, 15000)
      if (!prompt) continue
      const header = meta?.[1] || ''
      const readOnly =
        !/^access:\s*edit\s*$/im.test(header) || /(?:edit|write|bash):\s*(?:false|deny)/i.test(header)
      const description = redact(
        header.match(/^description:[ \t]*(.+)$/im)?.[1] || source + ' agent'
      ).slice(0, 160)
      result.push({ id, name: f.name.slice(0, -3), description, prompt, readOnly, source, file: f.path })
    }
  }
  return result
}
function saveProfile(dir, name, prompt, access) {
  name = name.trim()
  prompt = prompt.trim()
  if (
    !/^[a-z0-9][\w -]{0,39}$/i.test(name) ||
    builtin.some((a) => a.id === name.toLowerCase()) ||
    !prompt ||
    prompt.length > 15000 ||
    redact(prompt) !== prompt ||
    !['read', 'edit'].includes(access)
  )
    throw Error(
      'Use a unique agent name, up to 40 letters, numbers, spaces or dashes, and instructions without keys.'
    )
  const folder = path.join(dir, 'agents')
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (fs.realpathSync(folder) !== fs.realpathSync(dir) + path.sep + 'agents')
    throw Error('The agents folder is linked.')
  try {
    fs.writeFileSync(
      path.join(folder, name + '.md'),
      '---\naccess: ' + access + '\n---\n' + prompt + '\n',
      { flag: 'wx', mode: 0o600 }
    )
  } catch (e) {
    if (e.code === 'EEXIST') throw Error('An agent with this name already exists.')
    throw e
  }
  return name.toLowerCase()
}
function questions(op) {
  const rows = op.questions || [op]
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 6)
    throw Error('Ask between one and six questions.')
  const properties = {},
    required = []
  rows.forEach((q, index) => {
    if (
      typeof q?.question !== 'string' ||
      !q.question.trim() ||
      /password|secret|api.key|token|credential/i.test(JSON.stringify(q))
    )
      throw Error('Ask a non-sensitive question.')
    const opts = (Array.isArray(q.options) ? q.options : [])
      .filter((o) => typeof o === 'string')
      .slice(0, 10)
      .map((o) => redact(o.slice(0, 200)))
    const key = rows.length > 1 ? 'answer_' + (index + 1) : 'answer'
    const choices = [...new Set(opts)].map((o) => ({ const: o, title: o }))
    properties[key] = {
      title: rows.length > 1 ? redact(q.question.slice(0, 600)) : 'Answer',
      ...(q.multiple && choices.length
        ? { type: 'array', items: { oneOf: choices } }
        : { type: 'string', oneOf: choices }),
    }
    if (opts.length) properties[key + '_custom'] = { type: 'string', title: 'Other answer' }
    required.push(key)
  })
  return {
    reason: rows.length > 1 ? 'A few questions' : redact(rows[0].question.slice(0, 800)),
    form: { properties, required },
  }
}
module.exports = { profiles, saveProfile, builtin, questions }
