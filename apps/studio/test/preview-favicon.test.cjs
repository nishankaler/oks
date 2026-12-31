const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { observeFavicon } = require('../main/preview-pane.cjs')

function fixture(fetch) {
  const wc = new EventEmitter()
  let url = 'https://site.test/home'
  wc.getURL = () => url
  wc.session = { fetch }
  wc.setURL = (value) => (url = value)
  const updates = []
  const pane = { revision: 1, notify: (value) => updates.push(value) }
  observeFavicon(pane, wc)
  return { pane, wc, updates }
}

test('the side browser converts an HTTPS favicon into a data URL', async () => {
  const fetched = []
  const { wc, updates } = fixture(async (url, options) => {
    fetched.push([url, options.signal])
    return new Response(Buffer.from('icon'), { headers: { 'content-type': 'image/png' } })
  })
  await wc.listeners('page-favicon-updated')[0]({}, [
    'http://site.test/insecure.png',
    'https://site.test/icon.png',
  ])
  assert.equal(fetched.length, 1)
  assert.equal(fetched[0][0], 'https://site.test/icon.png')
  assert.equal(fetched[0][1].aborted, false)
  assert.deepEqual(updates.at(-1), { icon: 'data:image/png;base64,aWNvbg==' })
})

test('non-image and oversized favicon responses clear the site icon', async () => {
  for (const response of [
    new Response('not an image', { headers: { 'content-type': 'text/html' } }),
    new Response(Buffer.alloc(256 * 1024 + 1), { headers: { 'content-type': 'image/png' } }),
  ]) {
    const { wc, updates } = fixture(async () => response)
    await wc.listeners('page-favicon-updated')[0]({}, ['https://site.test/icon.png'])
    assert.deepEqual(updates.at(-1), { icon: '' })
    assert.equal(updates.some((update) => update.icon?.startsWith('data:')), false)
  }
})

test('cross-origin navigation clears the icon and invalidates a pending favicon', async () => {
  const pending = Promise.withResolvers()
  const { pane, wc, updates } = fixture(() => pending.promise)
  const result = wc.listeners('page-favicon-updated')[0]({}, ['https://site.test/icon.png'])
  wc.emit('did-start-navigation', {}, 'https://other.test/page', false, true)
  assert.deepEqual(updates.at(-1), { icon: '' })
  wc.setURL('https://other.test/page')
  pending.resolve(new Response(Buffer.from('old icon'), { headers: { 'content-type': 'image/png' } }))
  await result
  assert.equal(updates.some((update) => update.icon?.startsWith('data:')), false)
  assert.equal(pane.faviconOrigin, 'https://other.test')
})
