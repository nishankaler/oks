// Opt-in network smoke test. Use public IANA domain pages in a
// disposable Chromium profile with no shared state, credentials or agent.
const { app } = require('./fixtures/electron.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Toolkit } = require((process.env.STUDIO_TEST_ASAR || '..') + '/main/toolkit.cjs')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-public-browser-'))
app.setPath('userData', profile)
app.on('browser-window-created', (_e, win) => {
  win.showInactive = () => {}
})
app.on('quit', () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }))
async function test() {
  const toolkit = new Toolkit(profile)
  const signal = AbortSignal.timeout(60000)
  const approvals = []
  let image
  const run = async (action, fields) =>
    JSON.parse(
      await toolkit.direct(
        'chat',
        { studio: 'browser', action, ...fields },
        [{ kind: 'builtin', id: 'computer' }],
        'edit',
        signal,
        async (review) => approvals.push(JSON.parse(review)),
        (data) => {
          image = data
        }
      )
    )
  try {
    const page = await run('open', { url: 'https://www.iana.org/domains/reserved' })
    assert.match(page.text, /Reserved Domains/)
    const link = page.controls.find((el) => el.role === 'a' && /^Domains$/i.test(el.name.trim()))
    assert.ok(link, 'Expected a link to Domains')
    assert.match(image, /^data:image\/png/)
    const shot = await run('screenshot')
    assert.ok(shot.image.width > 0)
    assert.match(image, /^data:image\/jpeg/)
    assert.match(approvals.at(-1).share, /selected model/)
    const current = shot.controls.find((el) => el.name === link.name && el.role === link.role)
    assert.equal((await run('click', { ref: current.ref })).url, 'https://www.iana.org/domains')
    assert.equal(approvals.at(-1).control.name, current.name)
    assert.equal((await run('back')).url, 'https://www.iana.org/domains/reserved')
    assert.equal((await run('forward')).url, 'https://www.iana.org/domains')
    assert.equal(approvals.length, 5)
    console.log(
      'Passed approved public HTTPS browsing, DOM inspection, link navigation, screenshots and history.'
    )
  } finally {
    toolkit.browsers.closeAll()
  }
}
app
  .whenReady()
  .then(test)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error)
      app.exit(1)
    }
  )
