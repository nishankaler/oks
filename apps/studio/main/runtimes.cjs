// Downloads official command-line programs into Studio's data folder when the user asks to sign in.
// Versions and digests are pinned here, so a changed or incomplete download never runs.
const { createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const fs = require('node:fs')
const path = require('node:path')

const codex = (target, vendor, size, digest) => ({
  url: `https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-${target}.tgz`,
  size,
  digest,
  root: `package/vendor/${vendor}`,
})
// From the 2.1.352 manifest, after checking Anthropic's signature on it.
const claude = (target, size, digest) => ({
  url: `https://downloads.claude.ai/claude-code-releases/2.1.352/${target}/claude`,
  size,
  digest,
})
const releases = {
  claude: {
    label: 'Claude Code',
    version: '2.1.352',
    program: 'claude',
    algorithm: 'sha256',
    encoding: 'hex',
    space: 1024 ** 3,
    targets: {
      'darwin-arm64': claude(
        'darwin-arm64',
        332306800,
        '366bea1a9845844a54b928f99fb746a1c1924c3eaceac684b9f601e7a65d5148'
      ),
      'darwin-x64': claude(
        'darwin-x64',
        311676112,
        '172c1ec0299008064dc4247800cdfa93099a24d820832b159ca30295f8e4bdc0'
      ),
      'linux-x64': claude(
        'linux-x64',
        319918768,
        '8bc94a846d365351c589c3e249b3c15de0f4fa7b17e32b903ad137d9cfdfa2fa'
      ),
      'linux-arm64': claude(
        'linux-arm64',
        343139912,
        'c8cb45c2b0d99c8ff8c8d5c82bee3164a367da500de74635afb656278edf8588'
      ),
    },
  },
  codex: {
    label: 'Codex',
    version: '0.179.0',
    program: 'bin/codex',
    // Voice support and the bundled search program are not used by the app server.
    keep: ['bin', 'codex-package.json'],
    algorithm: 'sha512',
    encoding: 'base64',
    space: 1024 ** 3,
    targets: {
      'darwin-arm64': codex(
        'darwin-arm64',
        'aarch64-apple-darwin',
        146070789,
        'JOzMa/uSwC1HH4qnyNtWF9Mr5cwjF1ZEyC+JlahIja13aBw8K1rEKdSJhYSUddG2aprUwlaIPHAtjs8QSQjnMg=='
      ),
      'darwin-x64': codex(
        'darwin-x64',
        'x86_64-apple-darwin',
        157476698,
        'k0UcN5+YNcOD7MsRSP8mhhKRid82/rRrsIRgEmxRv2rm6pek7rOQVFe7uwWyCLpQPQt+H2xpKC+u1oYSHaNSkQ=='
      ),
      'linux-x64': codex(
        'linux-x64',
        'x86_64-unknown-linux-musl',
        161972582,
        '4+3scHuHLyLkwveuIEifTvBeNJq+P66Y1S/e/b6DhJ07egobs0yjfLqDt4eLgrKHqGjjZOZGPC7D6ExlGWBMqA=='
      ),
      'linux-arm64': codex(
        'linux-arm64',
        'aarch64-unknown-linux-musl',
        164365594,
        'lC8ru79BqsM45MgS5GD7oRYKucRp7KrKrSPkk9WMecOZPJ2M9HQc/RAHn7kujvevS5UDQG1d+eBAExAvL9jTzg=='
      ),
    },
  },
}

class Runtimes {
  constructor(
    dir,
    { catalog = releases, target = process.platform + '-' + process.arch, get = fetch } = {}
  ) {
    this.dir = path.join(dir, 'runtimes')
    this.catalog = catalog
    this.target = target
    this.get = get
    this.active = new Map()
  }
  size(name) {
    return this.catalog[name].targets[this.target]?.size || 0
  }
  find(name) {
    const { version, program } = this.catalog[name]
    const file = path.join(this.dir, name + '-' + version, program)
    try {
      fs.accessSync(file, fs.constants.X_OK)
      return file
    } catch {}
  }
  install(name, options = {}) {
    if (this.active.has(name)) throw Error(this.catalog[name].label + ' is already downloading.')
    const task = this.download(name, options).finally(() => this.active.delete(name))
    this.active.set(name, task)
    return task
  }
  async download(name, { signal, progress = () => {} }) {
    const { label, version, program, keep, algorithm, encoding, space, targets } = this.catalog[name]
    const release = targets[this.target]
    if (!release) throw Error(label + ' isn’t available for this computer.')
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const disk = await fs.promises.statfs(this.dir)
    if (disk.bavail * disk.bsize < space)
      throw Error(`Free up ${Math.ceil(space / 1024 ** 3)} GB of disk space, then try again.`)
    const temp = fs.mkdtempSync(path.join(this.dir, '.download-'))
    try {
      const ready = path.join(temp, release.root || 'ready')
      const file = release.root ? path.join(temp, 'archive') : path.join(ready, program)
      if (!release.root) fs.mkdirSync(ready)
      await this.save(release, file, { algorithm, encoding, label, signal, progress })
      if (release.root)
        await promisify(execFile)(
          '/usr/bin/tar',
          ['-xzf', file, '-C', temp, ...keep.map((item) => release.root + '/' + item)],
          { signal }
        )
      else fs.chmodSync(file, 0o755)
      fs.accessSync(path.join(ready, program), fs.constants.X_OK)
      signal?.throwIfAborted()
      const folder = name + '-' + version
      fs.rmSync(path.join(this.dir, folder), { recursive: true, force: true })
      fs.renameSync(ready, path.join(this.dir, folder))
      for (const old of fs.readdirSync(this.dir))
        if (old.startsWith(name + '-') && old !== folder)
          fs.rmSync(path.join(this.dir, old), { recursive: true, force: true })
      return this.find(name)
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }
  async save(release, file, { algorithm, encoding, label, signal, progress }) {
    const failed = `Couldn’t download ${label}. Check your connection and try again.`
    const response = await this.get(release.url, { signal }).catch(() => {
      signal?.throwIfAborted()
      throw Error(failed)
    })
    if (!response.ok || !response.body) throw Error(failed)
    const hash = createHash(algorithm)
    const output = await fs.promises.open(file, 'wx', 0o600)
    let received = 0
    let shown = -1
    try {
      for await (const chunk of response.body) {
        received += chunk.length
        if (received > release.size) break
        hash.update(chunk)
        await output.writeFile(chunk)
        const percent = Math.floor((received / release.size) * 100)
        if (percent !== shown) progress((shown = percent))
      }
    } catch (error) {
      signal?.throwIfAborted()
      throw Error(error.code === 'ENOSPC' ? 'Your disk is full. Free up space, then try again.' : failed)
    } finally {
      await output.close()
    }
    if (received !== release.size || hash.digest(encoding) !== release.digest)
      throw Error(`The ${label} download didn’t match the official release. Try again.`)
  }
}
module.exports = { Runtimes }
