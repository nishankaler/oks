const fs = require('node:fs')
const path = require('node:path')
const { execFile: defaultExecFile } = require('node:child_process')

class LidSleep {
  constructor({ file, platform = process.platform, execFile = defaultExecFile }) {
    this.file = file
    this.platform = platform
    this.execFile = execFile
    this.enabled = this.read()
  }
  read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')).enabled === true
    } catch {
      return false
    }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const temp = this.file + '.tmp'
    fs.writeFileSync(temp, JSON.stringify({ enabled: this.enabled }), { mode: 0o600 })
    fs.renameSync(temp, this.file)
  }
  status() {
    return { enabled: this.enabled }
  }
  async command(enabled) {
    if (this.platform !== 'darwin') throw Error('Keeping the Mac awake with the lid closed is only available on macOS.')
    const command = `do shell script "pmset -a disablesleep ${enabled ? 1 : 0}" with administrator privileges`
    await new Promise((resolve, reject) => {
      this.execFile('/usr/bin/osascript', ['-e', command], { timeout: 60000 }, (error) =>
        error ? reject(error) : resolve()
      )
    })
  }
  async set(enabled) {
    if (typeof enabled !== 'boolean') throw Error('Choose whether to keep running with the lid closed.')
    if (enabled === this.enabled) return this.status()
    if (enabled) {
      this.enabled = true
      this.save()
      try {
        await this.command(true)
      } catch (error) {
        this.enabled = false
        this.save()
        throw error
      }
    } else {
      await this.command(false)
      this.enabled = false
      this.save()
    }
    return this.status()
  }
  async restore() {
    if (!this.enabled) return this.status()
    await this.command(false)
    this.enabled = false
    this.save()
    return this.status()
  }
}

module.exports = { LidSleep }
