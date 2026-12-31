const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

test('crew loads from a packaged layout without src', (t) => {
  const root = path.resolve(__dirname, '..')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-package-main-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  if (fs.existsSync(path.join(root, 'build')))
    fs.cpSync(path.join(root, 'build'), path.join(dir, 'build'), { recursive: true })
  else fs.mkdirSync(path.join(dir, 'build'))
  fs.cpSync(path.join(root, 'main'), path.join(dir, 'main'), { recursive: true })
  fs.cpSync(path.join(root, 'package.json'), path.join(dir, 'package.json'))
  assert.deepEqual(fs.readdirSync(dir).sort(), ['build', 'main', 'package.json'])
  execFileSync(process.execPath, ['-e', 'require(process.argv[1])', path.join(dir, 'main', 'crew.cjs')], {
    cwd: dir,
    stdio: 'pipe',
  })
})
