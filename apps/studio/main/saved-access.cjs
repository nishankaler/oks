const fs = require('node:fs')
const path = require('node:path')

class SavedAccess {
  constructor(dir) {
    this.file = path.join(dir, 'full-access-saved')
  }
  list() {
    try {
      const ids = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      return Array.isArray(ids) ? [...new Set(ids.filter((id) => typeof id === 'string' && id))] : []
    } catch {
      return []
    }
  }
  has(id) {
    return this.list().includes(id)
  }
  canRestore({ id, defaultFull, defaultLimitless }) {
    const ids = this.list()
    return (
      (typeof id === 'string' && ids.includes(id)) ||
      ((defaultFull === true || defaultLimitless === true) && ids.length > 0)
    )
  }
  set(id, enabled) {
    if (typeof id !== 'string' || !id) return
    const ids = new Set(this.list())
    if (enabled) ids.add(id)
    else ids.delete(id)
    if (!ids.size) {
      fs.rmSync(this.file, { force: true })
      return
    }
    const temp = this.file + '.tmp'
    fs.writeFileSync(temp, JSON.stringify([...ids]), { mode: 0o600 })
    fs.chmodSync(temp, 0o600)
    fs.renameSync(temp, this.file)
  }
}

module.exports = { SavedAccess }
