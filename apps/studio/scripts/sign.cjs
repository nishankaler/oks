// Sign an app for distribution, deepest code first. Apple rejects the whole
// app when any program inside lacks a Developer ID, hardened runtime or timestamp.
// Usage: STUDIO_SIGN_IDENTITY="Developer ID Application: …" node scripts/sign.cjs "Studio.app"
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const magic = new Set(['cffaedfe', 'cefaedfe', 'cafebabe', 'bebafeca', 'cafebabf'])
const entitlements = (name) => path.join(__dirname, '../native', name + '.entitlements')

function machO(file) {
  const fd = fs.openSync(file, 'r')
  const head = Buffer.alloc(4)
  fs.readSync(fd, head, 0, 4, 0)
  fs.closeSync(fd)
  return magic.has(head.toString('hex'))
}
// Bundles follow their contents, so every seal covers finished code.
function code(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) return []
    if (entry.isFile()) return machO(file) ? [file] : []
    if (!entry.isDirectory()) return []
    const inner = code(file)
    return /\.(app|framework|xpc|bundle)$/.test(entry.name) && inner.length ? [...inner, file] : inner
  })
}
function describe(file) {
  return spawnSync('codesign', ['-dvv', '--entitlements', '-', '--xml', file], { encoding: 'utf8' })
}
// A vendor's own distribution signature already meets Apple's requirements.
function finished({ stderr }) {
  return (
    /^Authority=Developer ID Application:/m.test(stderr) &&
    /flags=\S*runtime/.test(stderr) &&
    /^Timestamp=/m.test(stderr)
  )
}
function sign(app, identity) {
  const main = fs.realpathSync(app)
  // Read every signature first. Signing a framework's executable seals the
  // framework too, before the rest of its contents are ready.
  const found = [...code(path.join(main, 'Contents')), main].map((file) => ({
    file,
    current: describe(file),
  }))
  for (const { file, current } of found) {
    const own = file === main || path.basename(file) === 'StudioDictation'
    const helper = path.dirname(file) === path.join(main, 'Contents/Frameworks') && file.endsWith('.app')
    const engine = file === path.join(main, 'Contents/Resources/opencode-cli')
    const control = file === path.join(main, 'Contents/Resources/app.asar.unpacked/build/StudioControl')
    if (!own && !helper && !control && finished(current)) continue
    const access = control || engine
      ? ['--entitlements', entitlements(control ? 'Control' : 'Engine')]
      : own || helper
        ? ['--entitlements', entitlements('Studio')]
        : current.stdout.includes('<key>')
          ? ['--preserve-metadata=entitlements']
          : []
    execFileSync(
      'codesign',
      ['--force', '--timestamp', '--options', 'runtime', ...access, '--sign', identity, file],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    )
  }
  execFileSync('codesign', ['--verify', '--deep', '--strict', main])
}
// Credentials stay in the keychain profile made by `xcrun notarytool store-credentials`.
function notarize(app, profile) {
  const stage = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'studio-notary-'))
  try {
    const zip = path.join(stage, 'Studio.zip')
    execFileSync('ditto', ['-c', '-k', '--norsrc', '--keepParent', app, zip])
    const args = ['--keychain-profile', profile, '--output-format', 'json']
    const run = spawnSync('xcrun', ['notarytool', 'submit', zip, '--wait', ...args], { encoding: 'utf8' })
    if (!run.stdout.trim()) throw Error('Apple did not accept the upload. ' + run.stderr.trim())
    const { id, status, message } = JSON.parse(run.stdout)
    if (status !== 'Accepted') {
      const log =
        id && spawnSync('xcrun', ['notarytool', 'log', id, ...args.slice(0, 2)], { encoding: 'utf8' })
      throw Error(
        'Notarization ' + (status || 'failed') + '. ' + (message || '') + '\n' + (log?.stdout || '')
      )
    }
    execFileSync('xcrun', ['stapler', 'staple', app], { stdio: 'inherit' })
    execFileSync('spctl', ['--assess', '--type', 'execute', '--verbose', app], { stdio: 'inherit' })
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}
module.exports = { sign, notarize, finished }
if (require.main === module) {
  const app = process.argv[2]
  const { STUDIO_SIGN_IDENTITY: identity, STUDIO_NOTARY_PROFILE: profile } = process.env
  if (!app || !identity) throw Error('Provide an app path and STUDIO_SIGN_IDENTITY.')
  sign(app, identity)
  if (profile) notarize(app, profile)
}
