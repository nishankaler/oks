const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Crew } = require('../main/crew.cjs')
const { Library } = require('../main/library.cjs')
const { unattended } = require('../main/agent.cjs')

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-crew-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const stopped = []
  const agent = {
    library: new Library(dir),
    active: new Map(),
    emit() {},
    stop: (id) => stopped.push(id),
  }
  return { dir, agent, stopped, crew: new Crew(dir, agent) }
}
test('Full Access is per agent, off for new agents and kept after a restart', (t) => {
  const { dir, agent, crew } = fixture(t)
  const first = crew.create({ name: 'Scout', full: true })
  const second = crew.create({ name: 'Builder' })
  assert.equal(first.full, false)
  crew.update(first.id, { full: true })
  const reopened = new Crew(dir, agent)
  assert.equal(reopened.of(first.project).full, true)
  assert.equal(reopened.of(second.project).full, false)
  assert.equal(fs.statSync(crew.file).mode & 0o777, 0o600)
})
test('turning Full Access off stops running work', (t) => {
  const { agent, crew, stopped } = fixture(t)
  const row = crew.create({ name: 'Scout' })
  agent.library.data.chats.push({ id: 'local-a', project: row.project })
  crew.update(row.id, { full: true })
  assert.deepEqual(stopped, [])
  crew.update(row.id, { full: false })
  assert.deepEqual(stopped, ['local-a'])
})
test('agents remember notes, reject keys and leave no project behind', (t) => {
  const { agent, crew } = fixture(t)
  const row = crew.create({ name: 'Scout', instructions: 'Watch releases.' })
  const { root } = agent.library.project(row.project)
  fs.writeFileSync(path.join(root, 'MEMORY.md'), 'Prefers short updates.')
  assert.match(crew.guidance(row), /Watch releases\.[\s\S]*Prefers short updates\./)
  assert.throws(() => crew.update(row.id, { instructions: 'ok_live_p1.' + 'a'.repeat(80) }), /keys/)
  assert.equal(crew.remove(row.id), root)
  assert.throws(() => agent.library.project(row.project))
  assert.equal(unattended.getStore(), undefined)
})
