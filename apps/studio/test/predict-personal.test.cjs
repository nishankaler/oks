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
    const ask = () =>
      model.run(1, 'tools', 'offline', {
        text: 'What is the file name? Answer with the file name only.',
        context: 'User: The file is Navbar.tsx.',
      })
    const baseline = await ask()
    const pid = model.child.pid
    assert.equal(baseline.personal, false)
    assert.match(baseline.text, /Navbar.tsx/)
    assert.equal((await predict()).personal, true)
    const completion = await model.run(1, 'chat', 'complete', { text: 'make the sidebar' })
    assert.equal(completion.personal, false)
    const after = await ask()
    assert.equal(after.personal, false)
    assert.ok(after.text === baseline.text)
    assert.equal(model.child.pid, pid)

    model.save('personal', false)
    assert.equal((await predict()).personal, false)
    model.save('personal', true)
    assert.equal((await predict()).personal, true)
  }
)

test(
  'local training activates only a validated adapter and a failed retrain keeps it',
  {
    skip: process.env.STUDIO_TEST_PERSONAL !== '1',
  },
  async (t) => {
    const { Predict } = require('../main/predict.cjs')
    const base = path.join(os.homedir(), 'Library/Application Support/OpenKey Studio/LocalPredict')
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-train-')))
    const root = path.join(home, 'local')
    const sessions = path.join(home, '.claude/projects/demo')
    const original = process.env.HOME
    process.env.HOME = home
    t.after(() => {
      process.env.HOME = original
      fs.rmSync(home, { recursive: true, force: true })
    })
    fs.mkdirSync(root)
    fs.mkdirSync(sessions, { recursive: true })
    for (const dir of ['runtime', 'model']) fs.symlinkSync(path.join(base, dir), path.join(root, dir))
    for (let i = 0; i < 6; i++) {
      const rows = []
      const add = (role, content) => rows.push(JSON.stringify({ type: role, message: { role, content } }))
      add('user', 'Review module ' + i)
      for (let j = 0; j < 5; j++) {
        add('assistant', 'Checked module ' + i + ' section ' + j)
        add('user', 'Run the tests again')
      }
      fs.writeFileSync(path.join(sessions, i + '.jsonl'), rows.join('\n'))
    }
    const model = new Predict(root, home)
    model.save('enabled', true)
    assert.equal(model.personalAvailable, false)
    model.start('train', 'claude')
    await model.job
    assert.equal(model.setup.phase, 'done')
    assert.equal(model.prefs.personal, true)
    assert.equal(model.prefs.examples, 30)
    assert.deepEqual(fs.readdirSync(model.adapter).sort(), ['adapter_config.json', 'adapters.safetensors'])
    const reopened = new Predict(root, home)
    assert.equal(reopened.adapter, model.adapter)
    assert.equal(reopened.prefs.personal, true)
    reopened.start('train', 'codex')
    await reopened.job
    assert.equal(reopened.setup.phase, 'error')
    assert.equal(reopened.adapter, model.adapter)
    assert.equal(reopened.prefs.personal, true)
    assert.equal(fs.readdirSync(root).filter((d) => d.startsWith('trained-')).length, 1)
    assert.doesNotMatch(JSON.stringify(reopened.status()), /Run the tests/)
  }
)
