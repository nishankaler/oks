const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')

// The optional private development keychain is provisioned once on the build Mac.
// Never replace an existing local identity with an ad hoc signature on failure.
function signMac(app) {
  const directory = path.join(os.homedir(), 'Library/Application Support/OpenKey Studio Signing')
  const keychain = path.join(directory, 'development.keychain-db')
  const sign = (...args) => execFileSync('codesign', ['--force', ...args, app], { stdio: 'inherit' })
  if (!fs.existsSync(directory)) return sign('--sign', '-')
  const security = (...args) => execFileSync('security', args, { encoding: 'utf8' })
  const identity = fs.readFileSync(path.join(directory, 'fingerprint'), 'utf8').trim()
  if (!/^[0-9a-f]{40}$/i.test(identity)) throw Error('Invalid Studio signing certificate fingerprint.')
  const list = () =>
    security('list-keychains', '-d', 'user')
      .split('\n')
      .filter(Boolean)
      .map((s) => JSON.parse(s.trim()))
  const previous = list()
  const temporary = !previous.includes(keychain)
  try {
    if (temporary) security('list-keychains', '-d', 'user', '-s', ...previous, keychain)
    security('unlock-keychain', '-p', '', keychain)
    sign('--keychain', keychain, '--sign', identity, '--timestamp=none')
  } finally {
    if (temporary) security('list-keychains', '-d', 'user', '-s', ...list().filter((k) => k !== keychain))
  }
}

module.exports = { signMac }
