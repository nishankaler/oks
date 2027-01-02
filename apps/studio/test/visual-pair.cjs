// Only render disposable challenges. This fixture never opens a real listener.
const { app, BrowserWindow, nativeTheme } = require('./fixtures/electron.cjs')
const assert = require('node:assert/strict')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { setTimeout: delay } = require('node:timers/promises')
const root = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const { showScan, visualPair } = require(path.join(root, 'main/visual-pair.cjs'))
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-visual-'))
app.setPath('userData', profile)
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.whenReady().then(async () => {
  const parent = new BrowserWindow({ width: 430, height: 530, show: true })
  for (const method of ['scan', 'code', 'abort', 'cancel', 'reveal']) {
    nativeTheme.themeSource = method === 'scan' ? 'dark' : 'light'
    const controller = new AbortController()
    const challenge = visualPair()
    const revealAt = Date.now() + 850
    const response = showScan(parent, controller.signal, challenge, method === 'reveal' ? revealAt : undefined)
    const [win] = parent.getChildWindows()
    assert.ok(win)
    for (let i = 0; i < 100 && !win.isVisible(); i++) await delay(30)
    assert.ok(win.isVisible())
    const contents = win.webContents
    assert.ok(!contents.getURL().includes(challenge.image))
    await delay(250)
    assert.ok(await contents.executeJavaScript("document.querySelector('canvas').getContext('2d').getImageData(312,312,1,1).data[3]===255"))
    if (['scan','code'].includes(method)) {
      const image = await contents.capturePage()
      const dir = process.env.STUDIO_SCAN_TEST_OUTPUT
      if (dir) fs.writeFileSync(path.join(dir, method + '.png'), image.toPNG())
      if (dir && method === 'scan') {
        // Reassemble only a synthetic challenge from the actual moving canvas.
        const samples = await contents.executeJavaScript(`(async () => {
          const c = document.createElement('canvas')
          c.width = c.height = 320
          const ctx = c.getContext('2d', { willReadFrequently: true })
          const gray = []
          const until = performance.now() + 4280
          while (performance.now() < until) {
            ctx.drawImage(document.querySelector('canvas'), 0, 0, 320, 320)
            const { data } = ctx.getImageData(0, 0, 320, 320)
            let s = ''
            for (let i = 0; i < data.length; i += 4)
              s += String.fromCharCode((data[i]*54 + data[i+1]*183 + data[i+2]*19) >> 8)
            gray.push(btoa(s))
            await new Promise(r => setTimeout(r, 55))
          }
          return gray
        })()`)
        fs.writeFileSync(path.join(dir, 'frames.raw'), Buffer.concat(samples.map(s => Buffer.from(s, 'base64'))))
        fs.writeFileSync(path.join(dir, 'fixture.txt'), challenge.image)
      }
      assert.equal(challenge.submit(method === 'scan' ? { visual: challenge.image } : { fallback: true }), true)
    } else if (method === 'reveal') {
      await delay(Math.max(0, revealAt + 620 - Date.now()))
      const dir = process.env.STUDIO_SCAN_TEST_OUTPUT
      if (dir) fs.writeFileSync(path.join(dir, 'forming.png'), (await contents.capturePage()).toPNG())
      await delay(Math.max(0, revealAt + 1360 - Date.now()))
      if (dir) fs.writeFileSync(path.join(dir, 'mark.png'), (await contents.capturePage()).toPNG())
    } else if (method === 'abort') controller.abort()
    else await contents.executeJavaScript("document.querySelector('button').click()").catch(() => {})
    assert.equal(await response, ['scan','code'].includes(method) ? method : undefined)
    assert.ok(win.isDestroyed())
    console.log('Passed visual pairing:', method)
  }
  parent.destroy()
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
setTimeout(() => app.exit(2), 30000).unref()
