const { setTimeout: delay } = require('node:timers/promises')

const page = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
html,body{margin:0;overflow:hidden;background:transparent}
#p{position:fixed;left:0;top:0;opacity:0;transition:transform .24s cubic-bezier(.3,.7,.2,1),opacity .18s;will-change:transform}
#p.on{opacity:1}
svg{display:block;filter:drop-shadow(0 2px 5px #0006)}
#t:empty{display:none}
#t{position:absolute;left:19px;top:22px;max-width:260px;padding:4px 10px;border-radius:99px;background:#0a84ff;color:#fff;font:500 12px/16px -apple-system,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 8px #0004}
#r{position:absolute;left:-13px;top:-13px;width:26px;height:26px;border-radius:50%;background:#0a84ff66;opacity:0}
#p.tap #r{animation:r .45s ease-out .2s}
@keyframes r{from{opacity:1;transform:scale(.3)}to{opacity:0;transform:scale(1.5)}}
@media(prefers-reduced-motion:reduce){#p{transition:none}#p.tap #r{animation:none}}
</style>
<div id="p"><i id="r"></i><svg width="22" height="24" viewBox="0 0 22 24"><path d="M1.5 1.5 19 9.2l-7.4 2.6-3 7.4z" fill="#0a84ff" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg><b id="t"></b></div>
<script>
const p=document.getElementById('p'),t=document.getElementById('t')
function move(x,y,text,tap){
  t.textContent=text
  t.style.left=x+t.offsetWidth+27>innerWidth?-t.offsetWidth-6+'px':'19px'
  t.style.top=y+t.offsetHeight+30>innerHeight?-t.offsetHeight-6+'px':'22px'
  p.style.transform='translate('+x+'px,'+y+'px)'
  p.classList.remove('tap');void p.offsetWidth
  p.classList.add('on');if(tap)p.classList.add('tap')
}
</script>`

// A click-through picture of what a turn is doing. It never takes focus or
// input, sits directly above the target window, and failures never stop work.
class Pointer {
  constructor({ BrowserWindow, screen }) {
    this.BrowserWindow = BrowserWindow
    this.screen = screen
    this.turns = new Set()
  }
  async open() {
    this.win = new this.BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      roundedCorners: false,
      focusable: false,
      resizable: false,
      skipTaskbar: true,
      enableLargerThanScreen: true,
      type: 'panel',
      webPreferences: { partition: 'studio-pointer', sandbox: true, contextIsolation: true },
    })
    this.win.setIgnoreMouseEvents(true)
    this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    await this.win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page))
  }
  async draw({ x, y, display, window, text, tap }) {
    if (!this.win || this.win.isDestroyed()) this.ready = this.open()
    await this.ready
    const target =
      display === undefined
        ? this.screen.getDisplayNearestPoint({ x, y })
        : display === 'main'
          ? this.screen.getPrimaryDisplay()
          : this.screen.getAllDisplays().find((row) => row.id === display)
    if (!target || this.win.isDestroyed()) return
    if (display !== undefined) {
      x += target.bounds.x
      y += target.bounds.y
    }
    this.win.setBounds(target.bounds)
    if (window) this.win.setAlwaysOnTop(false)
    if (!window) this.win.setAlwaysOnTop(true, 'floating')
    this.win.showInactive()
    if (window) this.win.moveAbove('window:' + window + ':0')
    // macOS can keep the window clear of the menu bar.
    const actual = this.win.getBounds()
    const args = [x - actual.x, y - actual.y, text, !!tap]
    await this.win.webContents.executeJavaScript('move(...' + JSON.stringify(args) + ')')
    await delay(230)
  }
  async show(target, signal) {
    if (signal.aborted) return
    this.turns.add(signal)
    await Promise.race([this.draw(target).catch(() => this.hide()), delay(900)])
  }
  hide() {
    if (this.win && !this.win.isDestroyed()) this.win.hide()
  }
  end(signal) {
    this.turns.delete(signal)
    if (this.turns.size || !this.win) return
    if (!this.win.isDestroyed()) this.win.destroy()
    this.win = undefined
  }
}
module.exports = { Pointer }
