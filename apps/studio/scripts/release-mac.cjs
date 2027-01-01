// Production path only. The normal package command also supports local ad hoc builds.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { finished } = require('./sign.cjs')
const pkg = require('../package.json')

function chooseIdentity(list, requested) {
  const candidates = [...list.matchAll(/"(Developer ID Application: [^"]+)"/g)].map((match) => match[1])
    .filter((name) => !requested || name === requested)
  if (candidates.length !== 1)
    throw Error('Select one valid Developer ID Application identity in this Mac’s keychain with STUDIO_SIGN_IDENTITY.')
  return candidates[0]
}

function verifySignature(description, identity) {
  if (!finished({ stderr: description }) || !description.split('\n').includes('Authority=' + identity) ||
      !description.split('\n').includes('Identifier=' + pkg.studioBundleId))
    throw Error('The exported app does not match the expected signed, timestamped Studio build.')
}

function release() {
  if (process.platform !== 'darwin') throw Error('A Mac with Developer ID signing and notarization is required.')
  const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim()
  const run = (command, ...args) => execFileSync(command, args, { stdio: 'inherit' })
  const identity = chooseIdentity(read('security', 'find-identity', '-v', '-p', 'codesigning'), process.env.STUDIO_SIGN_IDENTITY)
  const profile = process.env.STUDIO_NOTARY_PROFILE || 'studio-notary'
  read('xcrun', 'notarytool', 'history', '--keychain-profile', profile, '--output-format', 'json')
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-release-'))
  const output = path.resolve(process.env.STUDIO_PACKAGE_DIR || 'out')
  const filename = 'OpenKey-Studio-' + pkg.version + '-' + process.arch + '.zip'
  const zip = path.join(output, filename)
  try {
    if (fs.existsSync(zip) || fs.existsSync(zip + '.sha256')) throw Error('Release file already exists in ' + output)
    run(process.execPath, 'scripts/install-prompter.cjs', '--pinned')
    run('npm', 'run', 'build:engine')
    execFileSync('npm', ['run', 'package'], {
      stdio: 'inherit',
      env: { ...process.env, STUDIO_SIGN_IDENTITY: identity, STUDIO_NOTARY_PROFILE: profile,
        STUDIO_PACKAGE_DIR: stage, STUDIO_PACKAGE_PROMPTER: '1', STUDIO_CHECK_PACKAGE: '1' },
    })
    const archive = path.join(stage, pkg.productName + ' ' + pkg.version + ' - Mac ' + process.arch + '.zip')
    const app = path.join(stage, pkg.productName + '.app')
    run('ditto', '-x', '-k', archive, stage)
    run('codesign', '--verify', '--deep', '--strict', app)
    const details = require('node:child_process').spawnSync('codesign', ['-dvvv', app], { encoding: 'utf8' })
    if (details.status !== 0) throw Error('Unable to inspect the exported app signature.')
    verifySignature(details.stderr, identity)
    const version = read('plutil', '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(app, 'Contents/Info.plist'))
    if (version !== pkg.version) throw Error('Unexpected app version ' + version)
    run('xcrun', 'stapler', 'validate', app)
    run('spctl', '--assess', '--type', 'execute', '--verbose', app)
    const digest = read('shasum', '-a', '256', archive).split(/\s+/)[0]
    fs.mkdirSync(output, { recursive: true })
    fs.copyFileSync(archive, zip, fs.constants.COPYFILE_EXCL)
    fs.writeFileSync(zip + '.sha256', digest + '  ' + filename + '\n', { flag: 'wx' })
    console.log('Verified release', zip, digest)
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}
module.exports = { chooseIdentity, verifySignature }
if (require.main === module) release()
