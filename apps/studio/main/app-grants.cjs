const fs = require('node:fs')
const path = require('node:path')

// These stay inside one app. Pointer, keyboard and display actions can reach
// whatever is in front, so they are always reviewed one at a time.
const contained = [
  'launch',
  'focus',
  'inspect',
  'windows',
  'menus',
  'raise',
  'press',
  'setText',
  'insertText',
  'showMenu',
  'scrollTo',
  'windowClick',
  'screenshot',
]
// Apps that run commands, change system settings or hold passwords.
const sensitive = [
  /^com\.apple\.(terminal|systempreferences|systemsettings|keychainaccess|passwords|scripteditor2|automator|shortcuts|activitymonitor|diskutility|dt\.xcode)$/,
  /^site\.openkey\./,
  /^com\.googlecode\.iterm2$/,
  /^(dev\.warp|com\.mitchellh\.ghostty|net\.kovidgoyal\.kitty|co\.zeit\.hyper|com\.github\.wez|org\.alacritty|io\.alacritty|org\.tabby)/,
  /^(com\.microsoft\.vscode|com\.vscodium|com\.todesktop\.|com\.exafunction\.|com\.google\.antigravity|com\.jetbrains\.|dev\.zed\.|com\.sublimetext\.)/,
  /1password|agilebits|bitwarden|lastpass|dashlane|keepass|enpass|nordpass|protonpass|proton\.pass|keeper/,
]
const key = (app) => app.trim().toLowerCase()

class AppGrants {
  constructor(dir) {
    this.file = path.join(dir, 'computer-apps.json')
    this.replies = new WeakMap()
  }
  list() {
    try {
      const rows = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      return rows.filter((row) => typeof row?.app === 'string' && typeof row.name === 'string')
    } catch {
      return []
    }
  }
  save(rows) {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
  }
  eligible(op) {
    if (!op.app || !contained.includes(op.action)) return false
    return !sensitive.some((pattern) => pattern.test(key(op.app)))
  }
  has(op, signal) {
    if (!this.eligible(op)) return false
    const app = key(op.app)
    return !!this.replies.get(signal)?.has(app) || this.list().some((row) => row.app === app)
  }
  add(answer, { app, name }, signal) {
    if (answer === 'app') {
      const apps = this.replies.get(signal) || new Set()
      this.replies.set(signal, apps.add(key(app)))
    }
    if (answer === 'always')
      this.save([...this.list().filter((row) => row.app !== key(app)), { app: key(app), name }])
  }
  remove(app) {
    this.save(this.list().filter((row) => row.app !== app))
    return this.list()
  }
}
module.exports = { AppGrants }
