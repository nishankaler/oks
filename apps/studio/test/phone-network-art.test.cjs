const test = require('node:test')
const assert = require('node:assert/strict')
const { privateRoutes } = require('../main/phone-routes.cjs')
const { phoneIcon } = require('../main/phone-art.cjs')
const { Phone } = require('../main/phone.cjs')

test('only active VPN listeners in the private overlay range are suggested to paired devices', () => {
  const ips = [
    '100.64.0.1',
    '100.127.255.254',
    '100.128.0.1',
    '100.63.255.254',
    '192.168.1.1',
    '100.64.1.7',
  ]
  const interfaces = {
    utun9: ips.map((address) => ({ address })),
    en0: [{ address: '100.64.2.2' }],
    tailscale0: [{ address: '100.65.0.1', internal: true }],
  }
  const bound = ips.slice(0, -1).map((ip) => ip + ':7443')
  assert.deepEqual(
    privateRoutes(interfaces, [
      ...bound,
      ...bound,
      '100.64.2.2:7443',
      '100.65.0.1:7443',
      '100.64.0.1:22',
      '100.64.0.1:70000',
      '100.64.0.1:7443/',
    ]),
    bound.slice(0, 2)
  )
  assert.deepEqual(privateRoutes({}, bound), [])
})

test('phone pairing keeps a bounded set of reachable addresses including the VPN route', () => {
  const vpn = '100.64.0.1:7443'
  const hosts = Array.from({ length: 20 }, (_, i) => '192.168.1.' + (i + 1) + ':7443').concat(vpn)
  const state = {
    network: {},
    status: () => ({ hosts, privateRoutes: [vpn] }),
    pending: new Map(),
    changed() {},
  }
  const pairing = Phone.prototype.pairLink.call(state)
  const selected = new URL(pairing.url).searchParams.get('h').split(',')
  assert.equal(selected.length, 16)
  assert.equal(selected[0], vpn)
  assert.equal(new Set(selected).size, 16)
})

test('offline icons use packaged artwork and never arbitrary connections or URLs', () => {
  const index = require('../scripts/phone-art.cjs').phoneArt()
  for (const key of ['github', 'gmail', 'google-drive', 'outlook-email', 'exa', 'slack']) {
    const data = index[key]
    assert.match(data, /^data:image\/png;base64,/)
    assert.ok(data.length <= 8192)
    const png = Buffer.from(data.split(',')[1], 'base64')
    assert.equal(png.readUInt32BE(16), 64)
    assert.equal(png.readUInt32BE(20), 64)
  }
  assert.equal(phoneIcon({ name: 'GitHub', url: 'https://unknown.invalid/icon.png' }), undefined)
  if (require('node:fs').existsSync(require('node:path').join(__dirname, '../build/phone-art.json')))
    assert.equal(
      phoneIcon({ name: 'Microsoft Outlook Email (ChatGPT)', chatgpt: true }),
      index['outlook-email']
    )
})
