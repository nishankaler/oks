const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { Imports } = require('../main/t3-import.cjs')
for (const v2 of [false, true])
  test(
    'T3 ' + (v2 ? 'V2' : 'V1') + ' selected imports are read-only, text-only and deduplicated',
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-t3-import-'))
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
      const file = path.join(dir, 'state.sqlite')
      const threads = v2 ? 'orchestration_v2_projection_threads' : 'projection_threads'
      const messages = v2 ? 'orchestration_v2_projection_messages' : 'projection_thread_messages'
      const db = new DatabaseSync(file)
      db.exec(
        'create table ' +
          threads +
          '(thread_id text,title text,updated_at text,archived_at text,deleted_at text)'
      )
      db.exec(
        'create table ' +
          messages +
          '(thread_id text,role text,created_at text,' +
          (v2 ? 'streaming integer,payload_json text' : 'is_streaming integer,text text') +
          ')'
      )
      const write = db.prepare('insert into ' + threads + ' values(?,?,?,?,?)')
      for (const id of ['t', 'archived', 'hidden', 'empty'])
        write.run(id, id, '2025-09-01', id === 'archived' ? 'yes' : null, id === 'hidden' ? 'yes' : null)
      const msg = db.prepare('insert into ' + messages + ' values(?,?,?,?,?)')
      for (const id of ['t', 'archived'])
        for (const role of ['user', 'assistant', 'tool', 'system', 'streaming']) {
          const text = 'ok_live_p1.hidden ' + role
          msg.run(
            id,
            role === 'streaming' ? 'assistant' : role,
            '2025-08-02',
            Number(role === 'streaming'),
            v2 ? JSON.stringify({ text, internal: 'must not import' }) : text
          )
        }
      db.close()
      const original = fs.readFileSync(file)
      const project = { id: 'p', name: 'Sample' }
      const transcripts = []
      const agent = {
        library: { data: { chats: [] }, project: () => project, save() {} },
        saveHistory: (_id, turns) => transcripts.push(turns),
      }
      const imp = new Imports()
      const { rows, token, version } = await imp.open('p', file, agent.library)
      assert.equal(version, v2 ? 2 : 1)
      assert.equal(rows.length, 3)
      await assert.rejects(imp.apply(agent, 'p', token, ['hidden'], async () => true))
      assert.equal(await imp.apply(agent, 'p', token, ['t'], async () => false), undefined)
      const result = await imp.apply(agent, 'p', token, ['t', 'archived', 'empty'], async () => true)
      assert.equal(result.skipped, 1)
      assert.equal(transcripts.length, 2)
      assert.equal(result.chats[1].archived, true)
      assert.equal(result.chats[0].mode, 'read')
      assert.equal(transcripts[0][0].started, Date.parse('2025-08-02'))
      assert.equal(transcripts[0][0].items.length, 2)
      assert.equal(transcripts[0][0].items[1].text, '[hidden] assistant')
      assert.ok(!JSON.stringify(transcripts).includes('must not import'))
      assert.ok((await imp.open('p', file, agent.library)).rows.find((r) => r.id === 't').existing)
      assert.deepEqual(fs.readFileSync(file), original)
    }
  )
