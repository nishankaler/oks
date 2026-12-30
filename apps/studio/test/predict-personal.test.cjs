const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

test(
  'MLX switches personalization only for next prompts in one worker',
  { skip: process.env.STUDIO_TEST_PERSONAL !== '1' },
  async (t) => {
    const { Predict } = require('../main/predict.cjs')
    const root = path.join(os.homedir(), 'Library/Application Support/OpenKey Studio/LocalPredict')
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-personal-'))
    const model = new Predict(root, profile)
    t.after(() => {
      model.stop()
      fs.rmSync(profile, { recursive: true, force: true })
    })

    assert.equal(model.status().personalAvailable, true)
    model.save('enabled', true)
    model.save('personal', true)
    const predict = () =>
      model.run(1, 'chat', 'predict', {
        context: 'User: check the build\nAssistant: An import is missing in the navbar.',
      })
    const spell = () => model.run(1, 'tools', 'spelling', { text: 'pleaze fix the buton' })
    const baseline = await spell()
    const pid = model.child.pid
    assert.equal(baseline.personal, false)
    assert.ok(baseline.text)
    assert.equal((await predict()).personal, true)
    const completion = await model.run(1, 'chat', 'complete', { text: 'make the sidebar' })
    assert.equal(completion.personal, false)
    const after = await spell()
    assert.equal(after.personal, false)
    assert.ok(after.text === baseline.text)
    assert.equal(model.child.pid, pid)

    model.save('personal', false)
    assert.equal((await predict()).personal, false)
    model.save('personal', true)
    assert.equal((await predict()).personal, true)
  }
)
