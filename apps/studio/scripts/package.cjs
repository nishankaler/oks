const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { Resvg } = require('@resvg/resvg-js')
const { sign, notarize } = require('./sign.cjs')
const pkg = require('../package.json')
async function main() {
  if (process.platform !== 'darwin') throw Error('Package this build on macOS.')
  const { packager } = await import('@electron/packager')
  const { compiled } = require('../main/engine/runtime.cjs')
  if (!fs.existsSync(compiled)) throw Error('Build OpenCode first with npm run build:engine.')
  const workspace = require('./openbot.cjs').buildOpenBot()
  // Bundle and sign outside cloud-synced folders that inject Finder metadata.
  const stage = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'studio-package-'))
  try {
    const output = path.resolve(process.env.STUDIO_PACKAGE_DIR || 'out')
    fs.mkdirSync(output, { recursive: true })
    const icons = path.join(stage, 'AppIcon.iconset')
    fs.mkdirSync(icons, { recursive: true })
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const renderer = new Resvg(fs.readFileSync('assets/icon.svg'), {
          fitTo: { mode: 'width', value: size * scale },
        })
        fs.writeFileSync(
          icons + '/icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png',
          renderer.render().asPng()
        )
      }
    }
    execFileSync('iconutil', ['-c', 'icns', icons])
    const [dir] = await packager({
      name: pkg.productName,
      appBundleId: pkg.studioBundleId,
      dir: '.',
      out: stage,
      icon: path.join(stage, 'AppIcon.icns'),
      platform: 'darwin',
      arch: process.arch,
      overwrite: true,
      extendInfo: {
        CFBundleURLTypes: [
          {
            CFBundleURLName: pkg.studioBundleId + '.prompt',
            CFBundleURLSchemes: ['openkey-studio'],
            CFBundleTypeRole: 'Viewer',
          },
        ],
        NSMicrophoneUsageDescription: 'Dictate a draft on this Mac or record a voice draft for your chosen transcription provider.',
        NSCalendarsFullAccessUsageDescription: 'Studio can read the dates you request and save an event you approve.',
        NSCalendarsWriteOnlyAccessUsageDescription: 'Studio saves events you approve to your default calendar.',
        NSRemindersFullAccessUsageDescription: 'Studio can check due reminders and add a reminder you approve.',
        NSRemindersUsageDescription: 'Studio can check due reminders and add a reminder you approve.',
        NSAppleEventsUsageDescription: 'Studio can search Mail subjects and Notes titles, or save a new note. Each action requires approval.',
        NSContactsUsageDescription: 'Studio can look up a named contact’s email address or phone number when you approve.',
        NSCalendarsUsageDescription: 'Studio reads calendar events only when you ask a calendar question.',
        NSLocalNetworkUsageDescription: 'Let your iPhone find and use Studio agents on this Mac over your local network after you approve access.',
        NSBonjourServices: ['_openkey._tcp'],
      },
      asar: {
        unpack: '**/{StudioControl,StudioDictation,StudioWriting,worker.cjs,pattern.cjs,file-scan.cjs,t3-reader.cjs,debug-bootstrap.mjs,keychain.node}',
        unpackDir: 'build/runtime',
      },
      prune: false,
      electronVersion: pkg.devDependencies.electron,
      ignore: (rel) =>
        (rel !== '' && !/^\/(main|build|package\.json)(\/|$)/.test(rel)) ||
        (process.env.STUDIO_PACKAGE_PROMPTER !== '1' &&
          /^\/build\/(prompter\.js|licenses\/preemptive-prompter)(\/|$)/.test(rel)),
    })
    const app = path.join(dir, pkg.productName + '.app')
    const resources = path.join(app, 'Contents/Resources')
    const local = path.join(resources, 'local-completion')
    fs.cpSync(require('./local-engine.cjs').localEngine(), local, { recursive: true, verbatimSymlinks: true })
    const engine = path.join(resources, 'opencode-cli')
    fs.copyFileSync(compiled, engine)
    fs.chmodSync(engine, 0o755)
    fs.cpSync('bridge', path.join(resources, 'studio-bridge'), { recursive: true })
    fs.copyFileSync('../../LICENSE', path.join(resources, 'OpenCode-LICENSE.txt'))
    const vercel = path.join(resources, 'vercel')
    fs.copyFileSync(require.resolve('@vercel/vc-native-darwin-' + process.arch + '/bin/vercel'), vercel)
    fs.chmodSync(vercel, 0o755)
    // Ship one Electron app. Keep OpenBot's signed native runtimes intact.
    execFileSync('codesign', ['--deep', '--force', '--sign', '-', app])
    const embedded = path.join(resources, 'OpenBot')
    execFileSync('ditto', ['--norsrc', path.join(workspace, 'Contents/Resources'), embedded])
    fs.rmSync(path.join(embedded, 'default_app.asar'), { force: true })
    const { STUDIO_SIGN_IDENTITY: identity, STUDIO_NOTARY_PROFILE: profile } = process.env
    if (profile && !identity) throw Error('Set STUDIO_SIGN_IDENTITY to notarize this build.')
    if (identity) sign(app, identity)
    else require('./sign-mac.cjs').signMac(app)
    execFileSync('codesign', ['--verify', '--deep', '--strict', app])
    execFileSync(vercel, ['--version'], {
      env: { HOME: stage, CI: '1', VERCEL_TELEMETRY_DISABLED: '1' },
    })
    fs.accessSync(path.join(app, 'Contents/Resources/app.asar.unpacked/main/debug-bootstrap.mjs'))
    fs.accessSync(path.join(resources, 'app.asar.unpacked/build/StudioDictation'), fs.constants.X_OK)
    fs.accessSync(path.join(resources, 'app.asar.unpacked/build/StudioWriting'), fs.constants.X_OK)
    const control = path.join(app, 'Contents/Resources/app.asar.unpacked/build/StudioControl')
    fs.accessSync(control, fs.constants.X_OK)
    if (identity) {
      const signature = execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', control], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      })
      if (!/<key>com\.apple\.security\.automation\.apple-events<\/key>\s*<true\s*\/>/.test(signature))
        throw Error('StudioControl is missing its Mail automation entitlement.')
    }
    // Check the actual packaged helper. Status never prompts for permissions.
    const permissions = JSON.parse(
      execFileSync(control, [], {
        input: JSON.stringify({ action: 'status' }),
        encoding: 'utf8',
        timeout: 10000,
      })
    )
    if (typeof permissions.trusted !== 'boolean' || typeof permissions.screen !== 'boolean')
      throw Error('The packaged Mac control helper did not report permission status.')
    const runtime = path.join(app, 'Contents/Resources/app.asar.unpacked/build/runtime')
    execFileSync(path.join(local, 'llama-server'), ['--version'], { stdio: 'ignore' })
    const engineVersion = execFileSync(engine, ['--version'], { encoding: 'utf8' }).trim()
    if (engineVersion !== 'opencode v' + pkg.openCodeVersion)
      throw Error('Rebuild OpenCode before packaging Studio. Found ' + engineVersion)
    fs.accessSync(
      path.join(runtime, 'prebuilds', 'darwin-' + process.arch, 'spawn-helper'),
      fs.constants.X_OK
    )
    if (process.env.STUDIO_CHECK_PACKAGE === '1') {
      for (const suite of ['bot-startup', 'reopen', 'settings', 'workspace', 'no-folder', 'chatgpt', 'development', 'workbench', 'browser-controls', 'openkey-transport', 'live-activity', 'coding-session']) {
        execFileSync(require('electron'), [path.resolve('test', suite + '.cjs')], {
          stdio: 'inherit',
          env: { ...process.env, STUDIO_TEST_ASAR: path.join(app, 'Contents/Resources/app.asar') },
        })
      }
    }
    if (profile) notarize(app, profile)
    if (process.argv.includes('--app')) {
      const destination = path.join(output, pkg.productName + '.app')
      if (fs.existsSync(destination)) {
        const previous = fs.mkdtempSync(path.join(stage, 'previous-'))
        fs.renameSync(destination, path.join(previous, pkg.productName + '.app'))
      }
      fs.renameSync(app, destination)
      console.log(destination)
      return
    }
    const zip = path.resolve(output, pkg.productName + ' ' + pkg.version + ' - Mac ' + process.arch + '.zip')
    const archive = path.join(stage, 'Studio.zip')
    execFileSync('ditto', ['-c', '-k', '--norsrc', '--keepParent', app, archive])
    fs.renameSync(archive, zip)
    console.log(zip)
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
