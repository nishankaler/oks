// Exercise real Chromium input using only disposable, loopback fixture pages.
const { app, BrowserWindow } = require('./fixtures/electron.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const assert = require('node:assert/strict')
const { Browsers, checkBrowser } = require((process.env.STUDIO_TEST_ASAR || '..') + '/main/control.cjs')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-web-controls-'))
app.setPath('userData', profile)
app.commandLine.appendSwitch('site-per-process')
app.on('browser-window-created', (_, win) => {
  win.showInactive = () => {}
})
app.on('quit', () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }))
const site = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  if (req.url.startsWith('/frame')) {
    const kind = req.url.slice(6)
    res.end(`<input aria-label="${kind} text" oninput="parent.postMessage(this.value,'*')" onkeydown="if(event.key==='Enter')parent.postMessage('sent','*')">
    <button onclick="parent.postMessage(event.isTrusted ? '${kind} success' : 'untrusted','*')">${kind} button</button>`)
    return
  }
  res.end(`<title>Fixture</title>
    <p id="out">Start</p><button id="ok" onclick="out.innerText=event.isTrusted?'clicked':'untrusted'" onmouseover="if(out.innerText==='Start')out.innerText='hovered'">Confirm</button>
    <input id="secret" type="password" value="protected text">
    <input id="file" type="file">
    <label for="entry">Search</label><input id="entry" oninput="out.innerText=this.value">
    <div id="drag" style="height:60px;background:gray" onpointermove="if(event.buttons) out.innerText='dragged'"></div>
    <iframe src="/frameLocal"></iframe>
    <iframe src="http://localhost:${site.address().port}/frameOther"></iframe>
    <div style="line-height:60px">
      <a href="#wrapped" onclick="event.preventDefault();out.innerText=event.isTrusted?'wrapped click':'untrusted'">Two lines<br>of text</a>
    </div>
    <script>onmessage=e=>out.innerText=e.data</script>`)
})
async function test() {
  const browsers = new Browsers()
  const signal = AbortSignal.timeout(60000)
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
  const run = async (action, fields = {}) =>
    JSON.parse(await browsers.run('test', { action, ...fields }, signal, null, true))
  const url = 'http://127.0.0.1:' + site.address().port + '/'
  const web = () => browsers.windows.get('test').win.webContents
  const ref = (p, name) => {
    const entry = p.controls.find((c) => c.name === name)
    assert.ok(entry, 'Missing ' + name + ' on ' + JSON.stringify(p.controls))
    return { ref: entry.ref }
  }
  try {
    let page = await run('open', { url })
    const windows = BrowserWindow.getAllWindows().length
    assert.equal(await checkBrowser(), true)
    assert.equal(BrowserWindow.getAllWindows().length, windows)
    const initial = page.tab
    assert.doesNotMatch(JSON.stringify(page), /protected text|#secret|#file/)
    page = await run('hover', ref(page, 'Confirm'))
    assert.match(page.text, /hovered/)
    page = await run('click', ref(page, 'Confirm'))
    assert.match(page.text, /clicked/)
    const old = ref(page, 'Confirm')
    await web().executeJavaScript('ok.replaceWith(ok.cloneNode(true))')
    await assert.rejects(run('click', old), /changed|visible|detached/i)
    await assert.rejects(run('fill', { selector: '#secret', text: 'bad' }))
    await assert.rejects(run('click', { selector: '#file' }))
    page = await run('fill', { ...ref(page, 'Search'), text: 'Hello' })
    assert.match(page.text, /Hello/)
    page = await run('drag', { x: 45, y: 95, toX: 110, toY: 100 })
    assert.match(page.text, /dragged/)
    for (const kind of ['Local', 'Other']) {
      page = await run('click', ref(page, kind + ' button'))
      assert.match(page.text, new RegExp(kind + ' success'))
      page = await run('type', { ...ref(page, kind + ' text'), text: kind + ' café' })
      assert.match(page.text, new RegExp(kind + ' café'))
      page = await run('key', { ...ref(page, kind + ' text'), key: 'Enter' })
      assert.match(page.text, /sent/)
    }
    await web().executeJavaScript(
      "setTimeout(()=>document.body.insertAdjacentHTML('beforeend','<button id=late>Late</button>'),250); void 0"
    )
    page = await run('waitFor', { selector: '#late' })
    page = await run('click', { selector: 'a[href="#wrapped"]' })
    assert.match(page.text, /wrapped click/)
    await web().executeJavaScript(
      "document.body.insertAdjacentHTML('beforeend','<div id=cover style=\"position:fixed;inset:0;z-index:20\"></div>')"
    )
    await assert.rejects(run('click', { selector: 'a[href="#wrapped"]' }), /covered/)
    await web().executeJavaScript('cover.remove()')
    const previous = ref(page, 'Late')
    const next = await run('open', { url: url + 'second', newTab: true })
    assert.equal((await run('tabs')).length, 2)
    await assert.rejects(run('click', previous), /Stale/)
    assert.equal((await run('switch', { tab: initial })).tab, initial)
    assert.equal((await run('inspect', { tab: next.tab })).tab, next.tab)
    await assert.rejects(
      browsers.run('other', { action: 'switch', tab: initial }, signal, null, true),
      /Unknown/
    )
    console.log(
      'Passed real browser input, same-site and cross-site frames, stale targets, protected fields and independent tabs.'
    )
  } finally {
    browsers.closeAll()
    assert.equal(browsers.windows.size, 0)
    assert.equal(browsers.groups.size, 0)
    site.close()
  }
}
app
  .whenReady()
  .then(test)
  .then(
    () => app.exit(0),
    (e) => {
      console.error(e)
      app.exit(1)
    }
  )
