const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { buildSync } = require('esbuild')

if (!process.argv[2]) throw Error('Provide a source-and-weights zip, or --pinned.')
const archive = process.argv[2] === '--pinned' ? null : path.resolve(process.argv[2])
const upstream = 'https://huggingface.co/ecogpt/preemptive-prompter/resolve/8b9858a0bf0758ad251181f411c58b573affc66a/'
const limit = { maxBuffer: 3 * 1024 * 1024 }
function download(name, hash) {
  const bytes = execFileSync('curl', ['--proto', '=https', '--retry', '2', '--max-time', '90',
    '--max-filesize', String(limit.maxBuffer), '-fsSL', upstream + name], limit)
  if (createHash('sha256').update(bytes).digest('hex') !== hash) throw Error('Unexpected download ' + name)
  return bytes
}
const output = path.resolve(__dirname, '../.prompter')

// Only read these reviewed files from the archive. Never install or run its package scripts.
const files = {
  'index.js': 'dbb1ca6188c5965f0f7f02f3e1e800e89eb04a7db4e6557803ce1052a6c36d30',
  'src/typing-model.js': '670207c8504693725ff0e2b74e2d24cd2b5e33cc16d2e6f5f807ba762c717ac7',
  'src/typing-moment.js': '9d02f65f1e177b806c0d479487d361c4010b74d3d2d571f490e4c8b39914e240',
  'src/send-approach.js': '8a0997017c846adaba20e637d4b61d2449a6712f02341f88c165ad639b4aa657',
  'src/weights.js': 'e1e11f0aa646c1e3dbcfba56f040b5e16356ab27240b68e41b2c14c4b3940903',
  'params.json': 'ad5a78554ee98dd71531af3a1ac5aca7e0f367c3e9f8aa1fd3de373c7617fddc',
  LICENSE: '6e2c543ad13904bae194c27171baf195bef68de9c0678e32d46a22fa3bca3b39',
  NOTICE: '6ef1123d7cfee89f8eede18c5e023278129b7be1cbd9883b926c3293a635670c',
}
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-prompter-'))
try {
  fs.mkdirSync(path.join(stage, 'src'))
  const source = path.join(stage, 'source.tgz')
  if (!archive) fs.writeFileSync(source, download('preemptive-prompter-0.1.0.tgz',
    'ec8bf44fe9c2e3f30d71a3a40ce9118190976449446a1d89dfe9fd0775eb1b9f'))
  for (const [name, hash] of Object.entries(files)) {
    const entry = name === 'params.json' ? name : 'preemptive-prompter/' + name
    const bytes = archive ? execFileSync('/usr/bin/unzip', ['-p', archive, entry], limit)
      : name === 'params.json' ? download(name, hash)
      : execFileSync('/usr/bin/tar', ['-xOzf', source, 'package/' + name], limit)
    if (createHash('sha256').update(bytes).digest('hex') !== hash)
      throw Error('Unexpected Preemptive Prompter file ' + entry)
    fs.writeFileSync(path.join(stage, name), bytes)
  }
  buildSync({
    absWorkingDir: stage,
    stdin: {
      resolveDir: stage,
      contents: `
        import { createPrompterFromWeights } from './index.js'
        import weights from './params.json'
        const draft = createPrompterFromWeights(weights)
        self.onmessage = ({ data }) => {
          if (data.reset) return draft.reset()
          const score = draft.update(data.text, data)
          const paused = draft.score(data.at + data.pause)
          self.postMessage({ id: data.id, score, paused })
        }
      `,
    },
    bundle: true,
    minify: true,
    target: 'chrome130',
    outfile: path.join(stage, 'prompter.js'),
  })
  fs.mkdirSync(output, { recursive: true })
  for (const name of ['LICENSE', 'NOTICE', 'prompter.js'])
    fs.copyFileSync(path.join(stage, name), path.join(output, name))
  console.log('Installed Preemptive Prompter locally. Commercial use requires permission from EcoGPT.')
} finally {
  fs.rmSync(stage, { recursive: true, force: true })
}
