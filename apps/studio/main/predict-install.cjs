// Only the explicit setup action reaches the network. Model use and training load local files.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const release =
  'https://huggingface.co/mlx-community/Qwen3.5-0.8B-MLX-4bit/resolve/5d894f8cc4ef3e6c88537bf3746ed262f549da6a/'
const manifest = {
  'chat_template.jinja': [7755, '273d8e0e683b885071fb17e08d71e5f2a5ddfb5309756181681de4f5a1822d80'],
  'config.json': [3112, 'ba7770da23eae5ebd6827571f086e331956b33f4442a9e876fb4aa10969a6772'],
  'model.safetensors': [625229487, 'f5a0d9dd3efa73510542a8023d610ff26be2b4b020d181cfc4bedaa1fcc5dd9e'],
  'model.safetensors.index.json': [
    71473,
    '6e48f2fa5d6f033a6d77bf833abfa9698ca24d1715ecea4c67447bcfaee44650',
  ],
  'tokenizer.json': [19989343, '87a7830d63fcf43bf241c3c5242e96e62dd3fdc29224ca26fed8ea333db72de4'],
  'tokenizer_config.json': [1139, 'e98f1901ac6f0adff67b1d540bfa0c36ac1a0cf59eb72ed78146ef89aafa1182'],
  'vocab.json': [6722759, 'ce99b4cb2983d118806ce0a8b777a35b093e2000a503ebde25853284c9dfa003'],
}
const reranker = {
  name: 'reranker',
  release:
    'https://huggingface.co/mlx-community/Qwen3-Reranker-0.6B-4bit/resolve/5f324548f1d20c2b5a450f126fc6ef2fb1126524/',
  files: {
    'config.json': [1021, '09adff58b65e9305009c9caa4923b3365b18dd2f84135b44168aaf869278bea4'],
    'model.safetensors': [335296756, '1d212560a5b1c36186787fdae19f11f20fecfc29bef91522e12a8e0d118f4545'],
    'tokenizer.json': [11422650, 'be75606093db2094d7cd20f3c2f385c212750648bd6ea4fb2bf507a6a4c55506'],
    'tokenizer_config.json': [377, '1689852cc9c45010de040c8302a8acdc0d2c4c6c740dd7e9dd0a8c704e16eada'],
  },
}

function hasReranker(root) {
  return Object.entries(reranker.files).every(
    ([name, [size]]) =>
      fs.statSync(path.join(root, reranker.name, name), { throwIfNoEntry: false })?.size === size
  )
}

async function install(
  root,
  signal,
  progress,
  { run = promisify(execFile), files, target = process.platform + '-' + process.arch } = {}
) {
  if (target !== 'darwin-arm64') throw Error('Local AI requires a Mac with Apple silicon.')
  signal.throwIfAborted()
  let stage
  let message = 'Unable to set up Local AI. Check your disk space and folder permissions.'
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
    const disk = await fs.promises.statfs(root)
    if (disk.bavail * disk.bsize < 2 * 1024 ** 3) {
      message = 'Free up 2 GB of disk space, then try again.'
      throw Error()
    }
    stage = fs.mkdtempSync(path.join(root, '.install-'))
    const runtime = path.join(root, 'runtime')
    const models = [{ name: 'model', release, files: files ?? manifest }]
    if (!files) models.push(reranker)
    const env = {
      PATH: '/usr/bin:/bin',
      HOME: stage,
      PIP_CONFIG_FILE: '/dev/null',
      HF_HUB_OFFLINE: '1',
      HF_HUB_DISABLE_TELEMETRY: '1',
    }
    const options = { signal, cwd: stage, env, timeout: 600000 }
    const newRuntime = !fs.existsSync(runtime)
    const missing = models.filter((model) => !fs.existsSync(path.join(root, model.name)))
    const python = path.join(newRuntime ? stage : root, 'runtime/bin/python3')

    progress('runtime')
    if (newRuntime) {
      message = 'Install Python 3.11–3.14 for Apple silicon from python.org or Homebrew and try again.'
      const candidates = [
        '/opt/homebrew/bin/python3',
        '/usr/local/bin/python3',
        '/Library/Frameworks/Python.framework/Versions/Current/bin/python3',
        ...[14, 13, 12, 11].map((v) => '/opt/homebrew/bin/python3.' + v),
      ]
      let interpreter
      for (const candidate of candidates) {
        signal.throwIfAborted()
        const valid = await run(
          candidate,
          [
            '-I',
            '-c',
            'import sys, platform; sys.exit(not (platform.machine() == "arm64" and (3, 11) <= sys.version_info[:2] <= (3, 14)))',
          ],
          options
        ).then(
          () => true,
          () => false
        )
        if (!valid) continue
        interpreter = candidate
        break
      }
      if (!interpreter) throw Error()
      message =
        'Couldn’t install MLX. Check your Python installation, macOS version and internet connection.'
      await run(interpreter, ['-I', '-m', 'venv', path.join(stage, 'runtime')], options)
      await run(
        python,
        [
          '-I',
          '-m',
          'pip',
          '--isolated',
          '--disable-pip-version-check',
          '--no-input',
          '--no-cache-dir',
          '--cert',
          '/etc/ssl/cert.pem',
          'install',
          '--only-binary=:all:',
          '--index-url',
          'https://pypi.org/simple',
          'mlx-lm==0.32.2',
        ],
        options
      )
    }
    message = 'Couldn’t start MLX. Check your Python installation and macOS version.'
    await run(
      python,
      ['-I', '-c', 'from mlx_lm.tuner.utils import load_adapters, remove_lora_layers'],
      options
    )

    for (const model of missing) {
      progress(model.name)
      message = 'Couldn’t download Qwen. Check your connection and try again.'
      const directory = path.join(stage, model.name)
      fs.mkdirSync(directory)
      for (const [name, [size]] of Object.entries(model.files)) {
        signal.throwIfAborted()
        await run(
          '/usr/bin/curl',
          [
            '-q',
            '--proto',
            '=https',
            '--proto-redir',
            '=https',
            '--retry',
            '2',
            '--connect-timeout',
            '20',
            '--max-filesize',
            String(size),
            '-fsSL',
            '-o',
            path.join(directory, name),
            model.release + name,
          ],
          options
        )
      }
    }
    progress('verifying')
    for (const model of models) {
      const download = missing.includes(model)
      message = download
        ? 'The Qwen download failed verification. Try again.'
        : 'The existing Qwen model is incomplete or damaged.'
      for (const [name, [size, digest]] of Object.entries(model.files)) {
        const file = path.join(download ? stage : root, model.name, name)
        if (fs.statSync(file).size !== size) throw Error()
        const hash = createHash('sha256')
        for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk)
        if (hash.digest('hex') !== digest) throw Error()
      }
    }
    message = 'Couldn’t save Local AI. Check your folder permissions.'
    signal.throwIfAborted()
    if (newRuntime) fs.renameSync(path.join(stage, 'runtime'), runtime)
    for (const model of missing) fs.renameSync(path.join(stage, model.name), path.join(root, model.name))
  } catch (error) {
    signal.throwIfAborted()
    throw Error(error.code === 'ENOSPC' ? 'Free up 2 GB of disk space, then try again.' : message)
  } finally {
    if (stage) fs.rmSync(stage, { recursive: true, force: true })
  }
}
module.exports = { hasReranker, install }
