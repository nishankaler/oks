const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Worker } = require('node:worker_threads')

test('compute supports modern syntax, async functions, Promise.all and rejection messages', async (t) => {
  const worker = new Worker(path.join(__dirname, '../main/worker.cjs'))
  t.after(() => worker.terminate())
  const pending = []
  worker.on('message', (result) => {
    pending.shift()?.resolve(result)
  })
  worker.on('error', (error) => pending.splice(0).forEach(({ reject }) => reject(error)))
  const compute = (source, input, validate = false) =>
    new Promise((resolve, reject) => {
      pending.push({ resolve, reject })
      worker.postMessage({ source, input, validate })
    })
  assert.deepEqual(await compute('return input + 1', 1), { value: 2 })
  assert.deepEqual(
    await compute(
      'class Box { constructor(value) { this.value = value } }\nconst {a, ...rest} = {...input, b: 2};\nreturn new Box({a, rest}).value?.rest.b',
      { a: 1 }
    ),
    { value: 2 }
  )
  assert.deepEqual(await compute('return await Promise.resolve(input + 1)', 4), { value: 5 })
  assert.deepEqual(await compute('return await Promise.all(input.map(async n => n * 2))', [1, 2]), {
    value: [2, 4],
  })
  assert.match((await compute("return await Promise.reject(new Error('offline'))")).error, /offline/)
  assert.deepEqual(await compute('return await Promise.resolve(1)', null, true), { value: true })
})
