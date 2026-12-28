const test = require('node:test')
const assert = require('node:assert/strict')
const { PublicPlugins } = require('../main/plugin-catalog-github.cjs')

const repo = 'Example/Studio-Plugins'
const sha = 'abc12345'.repeat(5)
const api = 'https://api.github.com/repos/' + repo
const raw = 'https://raw.githubusercontent.com/' + repo + '/' + sha + '/'
const treeURL = api + '/git/trees/' + sha + '?recursive=1'
const json = (obj) => new Response(JSON.stringify(obj))
const blob = (path, size) => ({ path, type: 'blob', mode: '100644', size })
const missing = { code: 'ENOENT' }
const oversized = { code: 'EFBIG' }

test('Public GitHub pins references, uses anonymous requests and probes only known manifests', async () => {
  const paths = [
    '.claude-plugin/marketplace.json',
    '.agents/plugins/marketplace.json',
    '.agents/plugins/api_marketplace.json',
    '.claude-plugin/plugin.json',
    '.codex-plugin/plugin.json',
  ]
  const seen = []
  const client = new PublicPlugins(async (url, options) => {
    seen.push(url)
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.ok(options.signal)
    assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'User-Agent'])
    if (url === api + '/commits/HEAD') {
      assert.equal(options.headers.Accept, 'application/vnd.github.sha')
      return new Response(sha + '\n')
    }
    if (url === api + '/commits/release%2F2026') return json({ sha })
    if (url === raw + paths[1]) return new Response('not found', { status: 404 })
    return new Response('{"plugins":[]}', { headers: { 'Content-Type': 'text/plain' } })
  })
  assert.equal(await client.revision(repo), sha)
  assert.equal(await client.revision(repo, 'release/2026'), sha)
  assert.deepEqual(await client.manifest(repo, sha, paths[0]), { plugins: [] })
  await assert.rejects(client.manifest(repo, sha, paths[1]), missing)
  for (const path of paths.slice(2))
    assert.deepEqual(await client.manifest(repo, sha, path), { plugins: [] })
  assert.deepEqual(seen, [
    api + '/commits/HEAD',
    api + '/commits/release%2F2026',
    ...paths.map((s) => raw + s),
  ])
})

test('Untrusted repository names, mutable lookups and noncanonical paths stop before transport', async () => {
  let calls = 0
  const client = new PublicPlugins(async () => {
    calls++
    return json({})
  })
  for (const name of [
    'https://github.com/org/repo',
    'x/y?z',
    'name/a/b',
    '../x',
    'a/..',
    'a/%2e',
    'a/b.git',
  ])
    await assert.rejects(client.revision(name))
  for (const ref of ['../../foo', '/tmp/project', 'https://host', 'tag?secret', 'x\\y', 'x%2Fy', 'x//y'])
    await assert.rejects(client.revision(repo, ref))
  for (const path of ['../else', './sub', '/tmp', 'a//b', 'a/../b', 'a%2fb', 'a\\b', 'folder#token'])
    await assert.rejects(client.open({ repo, sha, path }))
  await assert.rejects(client.open({ repo, sha: 'HEAD', path: '' }))
  await assert.rejects(client.manifest(repo, sha, 'package.json'))
  await assert.rejects(client.manifest(repo, 'main', '.claude-plugin/marketplace.json'))
  assert.equal(calls, 0)
})

test('Pinned folders expose safe ordinary files only, with lazy coalesced reads and immutable cache results', async () => {
  const seen = []
  const client = new PublicPlugins(async (url) => {
    seen.push(url)
    if (url === treeURL)
      return json({
        truncated: false,
        tree: [
          { path: 'plugins', type: 'tree', mode: '040000' },
          { path: 'plugins/tool', type: 'tree', mode: '040000' },
          blob('plugins/tool/.claude-plugin/plugin.json', 2),
          blob('plugins/tool/skills/One two/SKILL.md', 5),
          blob('plugins/tool/commands/one.markdown', 2),
          { ...blob('plugins/tool/commands/two.md', 2), mode: '100755' },
          blob('plugins/tool/config.jsonc', 2),
          blob('plugins/tool/run.js'),
          blob('plugins/tool/../untrusted.md'),
          blob('plugins/tool/%2E%2E/untrusted.md'),
          { ...blob('plugins/tool/link.md'), mode: '120000' },
          { path: 'plugins/tool/module', mode: '160000', type: 'commit' },
          blob('plugins/tool/module/SKILL.md', 2),
          blob('plugins/toolbar/other.md', 2),
        ],
      })
    if (url === raw + 'plugins/tool/skills/One%20two/SKILL.md') return new Response('hello')
    return new Response('{}')
  })
  const [reader, other] = await Promise.all([
    client.open({ repo, sha, path: 'plugins/tool' }),
    client.open({ repo, sha, path: 'plugins/toolbar' }),
  ])
  assert.deepEqual(seen, [treeURL])
  assert.deepEqual(
    reader
      .entries('')
      .map((d) => d.name)
      .sort(),
    ['.claude-plugin', 'commands', 'config.jsonc', 'skills']
  )
  assert.ok(reader.entries('skills')[0].isDirectory())
  assert.ok(reader.entries('commands').every((d) => d.isFile() && !d.isDirectory()))
  assert.equal(other.entries('')[0].name, 'other.md')
  for (const name of ['run.js', 'link.md', 'other.md', 'missing.txt', 'module/SKILL.md'])
    await assert.rejects(reader.read(name, 100), missing)
  await assert.rejects(reader.read('../toolbar/other.md', 100))
  await assert.rejects(client.open({ repo, sha, path: 'plugins/tool/module' }), missing)
  const file = 'skills/One two/SKILL.md'
  await assert.rejects(reader.read(file, 4), oversized)
  assert.deepEqual(seen, [treeURL])
  const [a, b] = await Promise.all([reader.read(file, 10), reader.read(file, 5)])
  assert.ok(Buffer.isBuffer(a))
  a[0] = 0
  assert.equal(b.toString(), 'hello')
  assert.equal((await reader.read(file, 5)).toString(), 'hello')
  await assert.rejects(reader.read(file, 2), oversized)
  assert.deepEqual(seen, [treeURL, raw + 'plugins/tool/skills/One%20two/SKILL.md'])
})

test('Incomplete trees are evicted and streamed files are bounded even without content length', async () => {
  let calls = 0
  const client = new PublicPlugins(async (url) => {
    if (url === treeURL)
      return json({ truncated: ++calls === 1, tree: [blob('sample.json'), blob('data.md', 5)] })
    if (url === raw + 'data.md') return new Response('f\0ile')
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from('one'))
          controller.enqueue(Buffer.from('two'))
          controller.close()
        },
      })
    )
  })
  await assert.rejects(client.open({ repo, sha, path: '' }), /incomplete/)
  const reader = await client.open({ repo, sha, path: '' })
  assert.equal(calls, 2)
  await assert.rejects(reader.read('sample.json', 5), oversized)
  await assert.rejects(reader.read('data.md', 10), /text plugin/)
})

test('Concurrent reads reserve per-plugin byte and file budgets before downloading', async () => {
  const size = 512 * 1024
  const tree = [
    ...Array.from({ length: 9 }, (_, i) => blob('large/' + i + '.md', size)),
    ...Array.from({ length: 129 }, (_, i) => blob('small/' + i + '.md', 1)),
  ]
  let requests = 0
  const client = new PublicPlugins(async (url) => {
    if (url === treeURL) return json({ tree })
    requests++
    return new Response('a'.repeat(url.includes('/large/') ? size : 1))
  })
  const one = await client.open({ repo, sha, path: 'large' })
  const large = await Promise.allSettled(one.entries('').map((d) => one.read(d.name, size)))
  assert.equal(large.filter((r) => r.status === 'fulfilled').length, 8)
  assert.equal(requests, 8)
  const two = await client.open({ repo, sha, path: 'small' })
  const small = await Promise.allSettled(two.entries('').map((d) => two.read(d.name, 1)))
  assert.equal(small.filter((r) => r.status === 'fulfilled').length, 128)
  assert.equal(requests, 8 + 128)
})

test('Bad metadata, rate limiting, redirects and transport errors never surface private response text', async () => {
  const message = 'private body or path'
  for (const response of [
    () => new Response(message),
    () => new Response(message, { status: 500 }),
    () => new Response(message, { status: 302 }),
    () => {
      throw Error(message)
    },
  ]) {
    await assert.rejects(new PublicPlugins(response).revision(repo), (e) => !e.message.includes(message))
  }
  for (const status of [403, 429])
    await assert.rejects(new PublicPlugins(() => new Response(message, { status })).revision(repo), {
      code: 'RATE_LIMIT',
    })
  const client = new PublicPlugins(
    () => new Response('{}', { headers: { 'content-length': String(4 * 1024 * 1024 + 1) } })
  )
  await assert.rejects(client.manifest(repo, sha, '.claude-plugin/marketplace.json'), oversized)
})

test('GitHub compressed responses use the decoded byte limit even for tiny app manifests', async () => {
  const client = new PublicPlugins(async (url) =>
    url === treeURL
      ? json({ tree: [blob('.app.json', 2), blob('large.json', 2)] })
      : new Response(url.endsWith('.app.json') ? '{}' : '123', {
          headers: { 'content-encoding': 'gzip', 'content-length': '26' },
        })
  )
  const view = await client.open({ repo, sha, path: '' })
  assert.equal((await view.read('.app.json')).toString(), '{}')
  await assert.rejects(view.read('large.json'), oversized)
})
