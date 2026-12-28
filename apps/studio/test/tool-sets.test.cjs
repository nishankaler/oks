const test = require('node:test')
const assert = require('node:assert/strict')
const {
  checkedTags,
  choices,
  editSets,
  keyOf,
  readSets,
  reference,
  resolveSet,
  setLimit,
} = require('../src/tool-sets.mjs')

const plugin = {
  kind: 'plugin',
  id: 'common',
  name: 'Review',
  source: 'Pack',
  instructions: 'private instructions',
  path: '/private/offline.md',
}
const connection = {
  kind: 'connection',
  id: 'common',
  name: 'Team',
  provider: 'Example',
  tools: ['find_events'],
  args: ['private argument'],
  token: 'private credential',
}
const options = choices([plugin], [connection])
const refs = [plugin, connection].map(reference)

test('sets save only names, kinds and IDs, then restore current provider metadata', () => {
  const rows = editSets([], '', { name: '  Planning  ', refs: [plugin, connection], path: '/secret' })
  const serialized = JSON.stringify(rows)
  assert.deepEqual(readSets(serialized), [
    {
      name: 'Planning',
      refs: [
        { kind: 'plugin', id: 'common', name: 'Review' },
        { kind: 'connection', id: 'common', name: 'Team' },
      ],
    },
  ])
  assert.doesNotMatch(serialized, /secret|private|provider|find_events|Example/)
  assert.equal(options.size, 2)
  assert.match(options.get(keyOf(connection)).search, /find_events/)
  assert.deepEqual(resolveSet(rows[0].refs, options).tags, [refs[0], { ...refs[1], provider: 'Example' }])
})

test('disabled, missing, replaced and renamed references require review before selection', async () => {
  for (const current of [
    choices([plugin], [{ ...connection, disabled: true }]),
    choices([], [connection]),
    choices([{ ...plugin, id: 'changed' }], [connection]),
    choices([plugin], [{ ...connection, name: 'Renamed' }]),
  ]) {
    const resolved = resolveSet(refs, current)
    assert.deepEqual(resolved.tags, [])
    assert.equal(resolved.issues.length, 1)
    await assert.rejects(
      checkedTags(refs, current, () => assert.fail('No preflight')),
      /Review/
    )
  }
  const renamed = choices([plugin], [{ ...connection, name: 'Renamed' }])
  const { current } = resolveSet(refs, renamed).issues[0]
  assert.equal(current.name, 'Renamed')
  assert.equal(resolveSet([refs[0], reference(current)], renamed).tags.length, 2)
})

test('updates and deletion work at the saved set limit, with no silent name collisions', () => {
  let sets = readSets(null)
  for (let i = 0; i < setLimit; i++) sets = editSets(sets, '', { name: 'Set ' + i, refs })
  assert.equal(sets.length, 20)
  assert.throws(() => editSets(sets, '', { name: 'Overflow', refs }), /20/)
  assert.throws(() => editSets(sets, 'Set 0', { name: 'SET 1 ', refs }), /different/)
  const renamed = editSets(sets, 'Set 0', { name: 'Daily', refs: [plugin] })
  assert.equal(sets[0].name, 'Set 0')
  assert.deepEqual(renamed[0], { name: 'Daily', refs: [refs[0]] })
  assert.equal(editSets(renamed, 'Daily', null).length, 19)
})

test('storage rejects malformed, incomplete or duplicate references and private display fields', () => {
  assert.throws(() => readSets('not json'))
  for (const invalid of [
    [],
    [null],
    [plugin, plugin],
    [{ ...plugin, kind: 'shell' }],
    [{ ...plugin, id: '../file' }],
    [{ ...plugin, name: '/private/config' }],
    [{ ...plugin, name: 'token=secret' }],
  ]) {
    assert.throws(() => readSets(JSON.stringify([{ name: 'Test', refs: invalid }])))
  }
})

test('explicit chat selection checks size before returning any tags', async () => {
  let checks = 0
  const tags = await checkedTags(refs, options, async (items) => {
    checks++
    assert.deepEqual(items, [refs[0], { ...refs[1], provider: 'Example' }])
    return 36000
  })
  assert.equal(checks, 1)
  assert.equal(tags.length, 2)
  for (const size of [36001, NaN, undefined, -1])
    await assert.rejects(
      checkedTags(refs, options, async () => size),
      /36,000/
    )
  await assert.rejects(
    checkedTags(refs, options, async () => {
      throw Error('Plugin removed')
    }),
    /removed/
  )
})
