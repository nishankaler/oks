const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { LidSleep } = require('../main/lid-sleep.cjs')

test('lid sleep enable, disable and crash recovery use osascript through execFile', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-lid-sleep-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'lid-sleep.json')
  const calls = []
  const execFile = (program, args, options, done) => {
    calls.push({ program, args, options })
    done(null, '')
  }
  const sleep = new LidSleep({ file, platform: 'darwin', execFile })
  assert.deepEqual(await sleep.set(false), { enabled: false })
  await sleep.set(true)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).enabled, true)
  const recovered = new LidSleep({ file, platform: 'darwin', execFile })
  assert.deepEqual(await recovered.restore(), { enabled: false })
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).enabled, false)
  assert.deepEqual(calls.map(({ program, args }) => [program, args]), [
    ['/usr/bin/osascript', ['-e', 'do shell script "pmset -a disablesleep 1" with administrator privileges']],
    ['/usr/bin/osascript', ['-e', 'do shell script "pmset -a disablesleep 0" with administrator privileges']],
  ])
  assert.ok(calls.every(({ options }) => options.timeout === 60000))
})
