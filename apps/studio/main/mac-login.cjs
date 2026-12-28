// App updates change the signature of a locally signed Electron bundle.
// Use the same macOS Keychain client as OpenKey CLI for new logins, with
// a dedicated Studio service. Never pass a password on the command line.
const { spawnSync } = require('node:child_process')
const service = 'site.openkey.studio.login'
const unavailable = () => Error('OpenKey Keychain item unavailable.')

function keychain(args, input) {
  const result = spawnSync('/usr/bin/security', args, {
    env: {},
    input,
    timeout: 4000,
    maxBuffer: 16384,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  if (result.status !== 0) {
    result.stdout?.fill(0)
    if (result.status === 44 && args[0] === 'find-generic-password') return
    throw unavailable()
  }
  const out = result.stdout
  if (out.length && out.at(-1) === 10) return out.subarray(0, -1)
  return out
}

function loginItem(id, value, run = keychain) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
    throw unavailable()
  const ref = ['-s', service, '-a', id]
  if (value === undefined) return run(['find-generic-password', ...ref, '-w'])
  if (value === null) return run(['delete-generic-password', ...ref])
  if (!Buffer.isBuffer(value) || !value.length || value.length > 4096) throw unavailable()
  // Fixed syntax and hexadecimal data keep the interactive command unambiguous.
  const input = Buffer.from(
    'add-generic-password ' + ref.join(' ') + ' -U -X ' + value.toString('hex') + '\n'
  )
  try {
    run(['-i'], input)?.fill(0)
    const saved = loginItem(id, undefined, run)
    try {
      if (!saved?.equals(value)) throw unavailable()
    } finally {
      saved?.fill(0)
    }
  } finally {
    input.fill(0)
  }
}
module.exports = { loginItem, keychain }
