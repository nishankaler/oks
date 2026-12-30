const fs = require('node:fs')
const path = require('node:path')
const { Menu, Tray } = require('electron')
class Background {
  constructor(app, home, open) {
    this.app = app
    this.open = open
    this.file = path.join(home, 'background.json')
    this.enabled = false
    this.quitting = false
    try {
      this.enabled = JSON.parse(fs.readFileSync(this.file, 'utf8')).enabled === true
    } catch {}
    app.on('before-quit', () => {
      this.quitting = true
    })
    this.showTray()
  }
  showTray() {
    if (!this.enabled) {
      this.tray?.destroy()
      this.tray = undefined
      return
    }
    if (this.tray || process.platform !== 'darwin') return
    this.tray = new Tray(path.join(__dirname, '../build/trayTemplate.png'))
    this.tray.setToolTip('OpenKey Studio is running')
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Studio', click: this.open },
        { type: 'separator' },
        { label: 'Quit Studio', click: () => this.app.quit() },
      ])
    )
  }
  status() {
    const loginAvailable =
      this.app.isPackaged && process.platform === 'darwin' && !process.env.STUDIO_DATA_DIR
    return {
      enabled: this.enabled,
      loginAvailable,
      login: loginAvailable && this.app.getLoginItemSettings().openAtLogin,
    }
  }
  set(action, on) {
    if (action === 'keep') {
      fs.writeFileSync(this.file, JSON.stringify({ enabled: on === true }), { mode: 0o600 })
      this.enabled = on === true
      this.showTray()
    } else if (action === 'login' && this.status().loginAvailable)
      this.app.setLoginItemSettings({ openAtLogin: on === true })
    else throw Error('Login settings are available in the installed Mac app.')
    return this.status()
  }
  hide(win, last) {
    if (!this.enabled || !last || this.quitting) return false
    win.hide()
    return true
  }
}
module.exports = { Background }
