const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { launchers, approvedCommand, currentAction } = require('../main/launchers.cjs')
const { sites, serve } = require('../main/site-files.cjs')
const { serverOrigin, Terminals } = require('../main/runtime.cjs')

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-build-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return { root, id: randomUUID() }
}

test('Only suggest loopback origins from dev server output, never auth paths, tokens or remote hosts', () => {
  assert.equal(serverOrigin('\x1b[32mLocal: http://localhost:\x1b[1m5173/\x1b[0m'), 'http://localhost:5173')
  assert.equal(serverOrigin('http://127.0.0.1:3000/user?token=secret'), 'http://127.0.0.1:3000')
  assert.equal(serverOrigin('https://[::1]:4000'), 'https://[::1]:4000')
  for (const input of [
    'https://example.org:1234/',
    'http://user:pass@localhost:8000',
    'http://localhost:8000@outside.test',
    'http://localhost:99999',
    'http://localhost.example:3000',
  ])
    assert.equal(serverOrigin(input), undefined)
})

test('Project actions honor package managers and recheck the entire approved build manifest', async (t) => {
  const project = fixture(t)
  const write = (name, body) => fs.writeFileSync(path.join(project.root, name), body)
  const save = (extra = {}) =>
    write('package.json', JSON.stringify({ scripts: { build: 'node make.cjs', dev: 'vite' }, ...extra }))
  write('yarn.lock', '')
  save()
  assert.equal((await launchers(project)).rows[0].command, 'yarn run build')
  save({ packageManager: 'pnpm@10.0.0' })
  const [build, dev] = (await launchers(project)).rows
  assert.equal(build.command, 'pnpm run build')
  await assert.rejects(
    approvedCommand(project, { ...dev, watch: true }, () => assert.fail()),
    /changed/
  )
  const action = { ...build, watch: true }
  assert.equal(
    await approvedCommand(project, action, (_title, body, label) => {
      assert.match(body, /until you close this terminal/)
      assert.match(body, /node make.cjs/)
      assert.equal(label, 'Run and rebuild')
      return true
    }),
    build.command
  )
  save({ packageManager: 'pnpm@10.0.0', scripts: { build: 'node make.cjs', prebuild: 'echo new' } })
  await assert.rejects(currentAction(project, action), /changed/)
  write('Package.swift', 'import PackageDescription')
  fs.mkdirSync(path.join(project.root, 'Example project.xcodeproj'))
  write('Example project.xcodeproj/project.pbxproj', 'fixture')
  const native = (await launchers(project)).rows.filter((r) => r.source !== 'package.json')
  assert.deepEqual(
    native.map((r) => r.command),
    ['swift build', 'xcodebuild -configuration Debug build']
  )
  assert.ok(native.every((r) => r.build))
})

test('Static previews can use local web assets only under the selected site root', async (t) => {
  const p = fixture(t)
  const file = (name) => path.join(p.root, name)
  fs.mkdirSync(file('dist/assets'), { recursive: true })
  fs.writeFileSync(file('dist/index.html'), '<b>Site</b>')
  fs.writeFileSync(file('dist/assets/app.js'), 'console.log("app")')
  fs.writeFileSync(file('dist/.hidden.js'), 'secret')
  fs.writeFileSync(file('private.js'), 'private')
  fs.symlinkSync(file('private.js'), file('dist/link.js'))
  fs.linkSync(file('private.js'), file('dist/hard.js'))
  fs.symlinkSync(file('dist'), file('out'))
  const get = (rel, folder = 'dist', method = 'GET') =>
    serve(p, folder, { url: 'studio-site://preview/' + rel, method })
  assert.deepEqual(await sites(p), ['dist'])
  assert.equal(await (await get('')).text(), '<b>Site</b>')
  assert.match((await get('assets/app.js?v=1')).headers.get('Content-Type'), /javascript/)
  for (const rel of [
    '.hidden.js',
    '..%2fprivate.js',
    'link.js',
    'hard.js',
    '%2ehidden.js',
    '%00.js',
    'index.html/',
    '%2Fprivate.js',
    '%5Cprivate.js',
  ])
    assert.equal((await get(rel)).status, 404)
  assert.equal((await get('index.html', 'dist', 'POST')).status, 404)
  assert.equal((await get('index.html', 'out')).status, 404)
  assert.equal((await get('private.js', '../')).status, 404)
})

test('Closing a build during asynchronous action verification cancels the pending run', async (t) => {
  const project = fixture(t)
  const terminals = new Terminals(() => {})
  const verifying = Promise.withResolvers()
  const checked = Promise.withResolvers()
  const id = 'term-' + randomUUID()
  const timer = t.mock.timers
  timer.enable({ apis: ['setTimeout'] })
  const run = t.mock.method(terminals, 'run', () => {})
  terminals.start(id, project, 80, 24, 'swift build', null, () => {
    verifying.resolve()
    return checked.promise
  })
  assert.equal(terminals.changed('another project'), false)
  assert.throws(
    () => terminals.start('term-' + randomUUID(), project, 80, 24, 'swift build', null, () => {}),
    /existing/
  )
  terminals.changed(project.id)
  terminals.changed(project.id)
  timer.tick(300)
  await verifying.promise
  terminals.close(id)
  checked.resolve()
  await checked.promise
  assert.equal(run.mock.calls.length, 1)
  assert.equal(terminals.tabs.size, 0)
})

test('embedded preview hosts a single site on an ephemeral loopback port and closes it', async (t) => {
  const { hostSite } = require('../main/site-files.cjs')
  const p = fixture(t)
  fs.writeFileSync(path.join(p.root, 'index.html'), '<p>Root</p>')
  fs.writeFileSync(path.join(p.root, 'package.json'), '{"private":true}')
  fs.writeFileSync(path.join(p.root, '.hidden.js'), 'private')
  const local = await hostSite(p, '')
  t.after(() => local.close())
  assert.match(local.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const get = (file, options) => fetch(local.origin + file, options)
  assert.equal(await (await get('/dashboard/view')).text(), '<p>Root</p>')
  assert.equal((await get('/package.json')).status, 404)
  assert.equal((await get('/.hidden.js')).status, 404)
  assert.equal((await get('/', { headers: { origin: 'http://localhost:5173' } })).status, 403)
  assert.equal((await get('/', { method: 'POST' })).status, 404)
  const browser = local.retain()
  local.close()
  assert.equal((await get('/')).status, 200)
  browser.close()
  await assert.rejects(get('/'))
})

test('web detection chooses development before preview, excludes desktop and lifecycle actions', async (t) => {
  const p = fixture(t)
  const write = (data) => fs.writeFileSync(path.join(p.root, 'package.json'), JSON.stringify(data))
  write({ scripts: { build: 'vite build', preview: 'vite preview', dev: 'vite', test: 'vitest run' } })
  const { dev, build, rows } = await launchers(p)
  assert.equal(dev.name, 'dev')
  assert.equal(build.name, 'build')
  assert.deepEqual(
    rows.filter((r) => r.web).map((r) => r.name),
    ['preview', 'dev']
  )
  write({
    devDependencies: { electron: '*', vite: '*' },
    scripts: { start: 'electron .', build: 'vite build' },
  })
  assert.equal((await launchers(p)).dev, undefined)
  fs.writeFileSync(
    path.join(p.root, 't3.json'),
    JSON.stringify({
      scripts: [
        { name: 'prepare', command: 'vite', runOnWorktreeCreate: true },
        { name: 'cleanup', command: 'vite', runOnSettle: true },
        { name: 'Website', command: 'node dev.cjs', previewUrl: 'http://localhost:4001' },
      ],
    })
  )
  const site = (await launchers(p)).dev
  assert.equal(site.name, 'Website')
  assert.equal(await approvedCommand(p, site, () => false), undefined)
})

test('project lifecycle actions separate setup and cleanup from preview launches', async (t) => {
  const p = fixture(t)
  fs.writeFileSync(
    path.join(p.root, 't3.json'),
    JSON.stringify({
      scripts: [
        { name: 'Init', command: 'setup-tool', runOnWorktreeCreate: true },
        {
          name: 'Serve',
          command: 'vite',
          autoOpenPreview: false,
          previewUrl: 'http://localhost:4173',
          stopOnSettle: true,
        },
        { name: 'Cleanup', command: 'cleanup-tool', runOnSettle: true },
      ],
    })
  )
  const { rows, dev } = await launchers(p)
  assert.equal(dev, undefined)
  assert.equal(rows[0].setup, true)
  assert.equal(rows[1].stopOnSettle, true)
  assert.equal(rows[1].web, false)
  assert.equal(rows[2].cleanup, true)
  assert.equal(await approvedCommand(p, rows[2], () => false), undefined)
})
