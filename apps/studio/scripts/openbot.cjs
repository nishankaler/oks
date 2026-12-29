const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { openBotRevision } = require('../package.json')

const patch = path.join(__dirname, 'openbot.patch')
const digest = createHash('sha256')
  .update(openBotRevision)
  .update(fs.readFileSync(__filename))
  .update(fs.readFileSync(patch))
  .digest('hex')
  .slice(0, 16)
const cache = path.join(
  os.homedir(),
  'Library',
  'Caches',
  'OpenKey Studio',
  'openbot-' + process.arch + '-' + digest
)
const bundle = path.join(cache, 'OpenBot.app')

function buildOpenBot(verify = false) {
  if (process.platform !== 'darwin') throw Error('Build the OpenBot workspace on macOS.')
  const cached = fs.existsSync(bundle)
  if (cached && !verify) return bundle
  console.log((cached ? 'Verifying' : 'Building') + ' OpenBot for Studio at ' + openBotRevision)
  // File providers add Finder metadata to apps built in synced worktrees, breaking codesign.
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-openbot-'))
  const source = path.join(stage, 'source')
  const tools = path.join(stage, 'tools')
  const env = {
    ...process.env,
    PATH: path.join(tools, 'node_modules/.bin') + path.delimiter + process.env.PATH,
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
  }
  const run = (command, ...args) => execFileSync(command, args, { cwd: source, env, stdio: 'inherit' })
  try {
    fs.mkdirSync(source)
    run('git', 'init', '--quiet')
    run(
      'git',
      'fetch',
      '--no-tags',
      '--depth=1',
      'https://github.com/openbot-hub/openbot.git',
      openBotRevision
    )
    run('git', 'checkout', '--quiet', '--detach', openBotRevision)
    run('git', 'apply', '--index', patch)
    // Keep the backend, preload, native runtime locks and dependencies at the pin.
    run(
      'git',
      'diff',
      '--exit-code',
      openBotRevision,
      '--',
      '.',
      ':(exclude)src/main',
      ':(exclude)src/renderer/src'
    )

    // Keep the upstream toolchain and dependencies separate from Studio and the OpenCode monorepo.
    run('npm', 'install', '--prefix', tools, '--no-audit', '--no-fund', 'node@24.24.0', 'bun@1.4.2')
    run(
      'bun',
      'install',
      '--frozen-lockfile',
      '--ignore-scripts',
      '--filter',
      'openbot',
      '--filter',
      './packages/*'
    )
    if (cached) {
      run('bun', 'scripts/verify-macos-package.ts', bundle)
      return bundle
    }
    run('bun', 'scripts/install-electron.ts')
    run('bun', 'run', 'package', '--config.electronDist=node_modules/electron/dist')

    const target = process.arch === 'arm64' ? 'mac-arm64' : 'mac'
    const app = path.join(source, 'dist', target, 'OpenBot.app')
    const resources = path.join(app, 'Contents/Resources')
    // An independent update would invalidate the enclosing Studio signature.
    fs.rmSync(path.join(resources, 'app-update.yml'), { force: true })
    for (const file of ['LICENSE', 'NOTICE']) {
      fs.copyFileSync(path.join(source, file), path.join(resources, 'licenses', 'OpenBot-' + file))
    }
    fs.writeFileSync(path.join(resources, 'OpenBot-revision.txt'), openBotRevision + '\n')
    run('codesign', '--force', '--sign', '-', app)
    run('codesign', '--verify', '--deep', '--strict', app)
    if (verify) run('bun', 'scripts/verify-macos-package.ts', app)
    fs.mkdirSync(cache, { recursive: true })
    fs.renameSync(app, bundle)
    return bundle
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

if (require.main === module) console.log(buildOpenBot(process.argv.includes('--verify')))
module.exports = { buildOpenBot, bundle }
