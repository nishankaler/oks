const { Worker } = require('node:worker_threads')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { redact } = require('./stream.cjs')
const { restore } = require('./archive.cjs')
function inspect(data) {
  const script = path
    .join(__dirname, 't3-reader.cjs')
    .replace('/app.asar/main/', '/app.asar.unpacked/main/')
  return new Promise((resolve, reject) => {
    const worker = new Worker(script, { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 160 } })
    let done = false
    function end({ value, error }) {
      if (done) return
      done = true
      clearTimeout(timer)
      worker.terminate()
      if (error) reject(Error(error))
      else resolve(value)
    }
    const timer = setTimeout(() => end({ error: 'Import timed out. Try a smaller selection.' }), 20000)
    worker.once('message', end)
    worker.once('error', () => end({ error: 'Could not open the selected T3 database.' }))
    worker.once('exit', () => end({ error: 'Could not read the selected T3 database.' }))
  })
}
class Imports {
  pending = new Map()
  async open(project, file, library) {
    library.project(project)
    const { source, version, rows, more } = await inspect({ file })
    const token = randomUUID()
    if (this.pending.size >= 6) this.pending.delete(this.pending.keys().next().value)
    this.pending.set(token, { project, file, source, rows, expires: Date.now() + 600000 })
    const ids = new Set(library.data.chats.filter((c) => c.project === project).map((c) => c.t3?.id))
    return {
      token,
      version,
      more,
      rows: rows.map((r) => ({ ...r, title: redact(r.title || 'Untitled'), existing: ids.has(r.id) })),
    }
  }
  async apply(agent, project, token, ids, ask) {
    const record = this.pending.get(token)
    if (!record || record.project !== project || record.expires < Date.now())
      throw Error('Choose the database again.')
    if (!Array.isArray(ids) || !ids.length || ids.length > 40 || new Set(ids).size !== ids.length)
      throw Error('Select 1 to 40 conversations.')
    const { library } = agent
    const target = library.project(project)
    const has = (id) => library.data.chats.some((c) => c.project === project && c.t3?.id === id)
    const selection = ids.map((id) => record.rows.find((r) => r.id === id))
    if (selection.some((s) => !s || has(s.id)))
      throw Error('Check your selection for previously imported chats.')
    if (
      !(await ask(
        'Import ' + ids.length + ' conversations?',
        target.name +
          '\n\nStudio will copy completed user and assistant text. Read Only is used for all imported chats. Future messages can share text with your model. Active chats are visible to paired browsers for this project.',
        'Import Selected'
      ))
    )
      return
    const data = await inspect({ file: record.file, source: record.source, selection })
    if (
      library.project(project) !== target ||
      record !== this.pending.get(token) ||
      record.expires < Date.now()
    )
      throw Error('Import expired. Choose the database again.')
    this.pending.delete(token)
    const result = []
    for (const row of data) {
      if (!row.turns.length || has(row.id)) continue
      const chat = restore(
        agent,
        project,
        { ...row, format: 'openkey/1', title: row.title || 'Untitled' },
        true
      )
      chat.t3 = { id: row.id }
      chat.archived = !!row.archived
      if (Number.isFinite(Date.parse(row.updated))) chat.updated = Date.parse(row.updated)
      result.push(chat)
    }
    library.save()
    return { chats: result, library: library.data, skipped: ids.length - result.length }
  }
}
module.exports = { Imports, inspect }
