// Build-time only. End users never download or execute a separate installer.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')

const hashes = {
  arm64: '8d7591f21e97840f4f6453c1fea9162afa0d7bf19761034ec77ba75ecf361dc7',
  x64: '09c292d995de9fb09c60cb37e563b79d4605d41b78f3de4cb39eb84e2fecb1e8',
}
function localEngine() {
  const arch = process.arch
  if (process.platform !== 'darwin' || !hashes[arch]) throw Error('Expected an Intel or Apple Silicon Mac.')
  const output = path.resolve(__dirname, '../out/llama-b10000-' + arch)
  if (fs.existsSync(path.join(output, 'llama-server'))) return output
  fs.mkdirSync(path.dirname(output), { recursive: true })
  const stage = fs.mkdtempSync(output + '-')
  try {
    const archive = path.join(stage, 'llama.tar.gz')
    execFileSync('/usr/bin/curl', [
      '-fsSL',
      '--retry',
      '2',
      '-o',
      archive,
      'https://github.com/ggml-org/llama.cpp/releases/download/b10000/llama-b10000-bin-macos-' +
        arch +
        '.tar.gz',
    ])
    if (createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== hashes[arch])
      throw Error('Unexpected llama.cpp archive.')
    execFileSync('/usr/bin/tar', ['-xf', archive, '-C', stage])
    const dir = path.join(stage, 'llama-b10000')
    for (const file of fs.readdirSync(dir)) {
      if (['LICENSE', 'llama-server', 'libllama-server-impl.dylib'].includes(file)) continue
      if (file.endsWith('.dylib') && !file.endsWith('-impl.dylib')) continue
      fs.rmSync(path.join(dir, file), { recursive: true })
    }
    execFileSync(path.join(dir, 'llama-server'), ['--version'], { stdio: 'ignore' })
    fs.renameSync(dir, output)
    return output
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}
module.exports = { localEngine }
if (require.main === module) localEngine()
