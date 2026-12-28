// This worker never opens a writable database. Only user/assistant projections are eligible.
const { workerData, parentPort } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')
const fs = require('node:fs')
function read({ file, selection, source }) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.size > 8 * 1024 ** 3 || stat.size < 100)
    throw Error('Choose a local T3 database up to 8 GB.')
  const identity = stat.dev + '-' + stat.ino
  if (source && identity !== source) throw Error('The database was replaced. Choose it again.')
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false })
  try {
    db.exec('PRAGMA query_only=ON;PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=1800;BEGIN')
    const tables = new Set(
      db
        .prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'")
        .all()
        .map((r) => r.name)
    )
    const v2 =
      tables.has('orchestration_v2_projection_threads') &&
      tables.has('orchestration_v2_projection_messages')
    const threads = v2 ? 'orchestration_v2_projection_threads' : 'projection_threads'
    const messages = v2 ? 'orchestration_v2_projection_messages' : 'projection_thread_messages'
    if (!tables.has(threads) || !tables.has(messages)) throw Error('No supported T3 thread tables found.')
    const columns = db
      .prepare('SELECT name FROM pragma_table_info(?)')
      .all(threads)
      .map((c) => c.name)
    const select =
      'SELECT thread_id AS id, substr(title,1,160) AS title, updated_at AS updated, ' +
      (columns.includes('archived_at') ? 'archived_at' : 'null') +
      ' AS archived FROM ' +
      threads +
      ' WHERE ' +
      (columns.includes('deleted_at') ? 'deleted_at IS NULL' : '1')
    if (!selection) {
      const rows = db.prepare(select + ' ORDER BY updated_at DESC LIMIT 5001').all()
      return {
        source: identity,
        version: v2 ? 2 : 1,
        more: rows.length > 5000,
        rows: rows.slice(0, 5000).filter((r) => typeof r.id === 'string' && r.id.length <= 512),
      }
    }
    const check = db.prepare(select + ' AND thread_id=?')
    const field = v2 ? 'payload_json' : 'text'
    const query = db.prepare(
      'SELECT role, created_at AS created, CASE WHEN length(CAST(' +
        field +
        ' AS BLOB)) <= 2000000 THEN ' +
        field +
        ' END AS content FROM ' +
        messages +
        " WHERE thread_id=? AND role IN ('user','assistant') AND " +
        (v2 ? 'streaming' : 'is_streaming') +
        '=0 ORDER BY created_at ASC,rowid ASC LIMIT 10001'
    )
    let total = 0
    return selection.map((s) => {
      const row = check.get(s.id)
      if (!row || row.updated !== s.updated || row.title !== s.title || row.archived !== s.archived)
        throw Error('A conversation changed. Choose the database again.')
      const turns = []
      let count = 0
      for (const part of query.iterate(s.id)) {
        if (++count > 10000 || part.content == null)
          throw Error('Conversation too large. Select smaller conversations.')
        const text = v2 ? JSON.parse(part.content).text : part.content
        if (typeof text !== 'string' || !text.trim()) continue
        total += Buffer.byteLength(text)
        if (total > 24000000 || text.length > 500000)
          throw Error('Import less than 24 MB of text at a time, with messages under 500,000 characters.')
        if (!turns.length || part.role === 'user' || turns.at(-1).length >= 100) turns.push([])
        turns.at(-1).push({ role: part.role, text, created: part.created })
      }
      return { ...row, turns }
    })
  } finally {
    db.close()
  }
}
try {
  parentPort.postMessage({ value: read(workerData) })
} catch (e) {
  parentPort.postMessage({
    error: e.code
      ? 'Could not read the database. Close T3 Code and choose a supported local state file.'
      : e.message,
  })
}
