// Optional macOS integration check. Never request permission or touch another user's windows.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { randomUUID } = require('node:crypto')
const { Computer, computer } = require('../main/control.cjs')
test(
  'Mac input, secure fields, display capture and focus across disposable apps',
  { timeout: 90000 },
  async (t) => {
    if (process.platform !== 'darwin' || !(await computer({ action: 'status' })).trusted)
      return t.skip('Requires macOS Accessibility permission')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ax-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const executable = path.join(dir, 'ControlFixture')
    execFileSync('xcrun', ['swiftc', path.join(__dirname, 'ControlFixture.swift'), '-o', executable])
    const fixture = (name) => {
      const app = 'site.openkey.test.' + randomUUID()
      const bundle = path.join(dir, name + '.app')
      const binary = path.join(bundle, 'Contents/MacOS/ControlFixture')
      fs.mkdirSync(path.dirname(binary), { recursive: true })
      fs.copyFileSync(executable, binary)
      fs.writeFileSync(
        path.join(bundle, 'Contents/Info.plist'),
        `<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>ControlFixture</string>
  <key>CFBundleIdentifier</key><string>${app}</string>
  <key>CFBundleName</key><string>${name}</string>
  <key>CFBundlePackageType</key><string>APPL</string></dict></plist>`
      )
      execFileSync('codesign', ['--force', '--sign', '-', bundle])
      const child = spawn(binary)
      t.after(() => child.kill())
      const origin = new Promise((resolve) =>
        child.stdout.once('data', (data) => resolve(JSON.parse(data)))
      )
      return { app, child, origin }
    }
    const { app, child, origin } = fixture('FirstFixture')
    const control = new Computer()
    const action = (action, details = {}) =>
      control.run({ app, action, ...details }, t.signal, async () => {})
    let snapshot
    for (let i = 0; i < 36; i++) {
      try {
        snapshot = await action('inspect')
        break
      } catch (e) {
        if (i === 35) throw e
        await delay(150)
      }
    }
    assert.doesNotMatch(JSON.stringify(snapshot), /Hidden fixture text|SecureText/)
    const field = snapshot.find((el) => el.value === 'Fixture start')
    assert.ok(field)
    assert.ok(field.frame.width > 0 && field.frame.height > 0)
    assert.ok(field.actions.includes('setText'))
    await action('setText', { ref: field.ref, text: 'Updated fixture' })
    await assert.rejects(action('setText', { ref: field.ref, text: 'old' }), /Inspect/)
    const after = await action('inspect')
    assert.ok(after.some((el) => el.value === 'Updated fixture'))
    const button = after.find((el) => el.label.includes('Test button'))
    assert.ok(button)
    await action('press', button)
    const complete = await action('inspect')
    assert.match(complete[0].label, /Action completed/)
    await assert.rejects(
      computer({
        action: 'press',
        app,
        pid: child.pid,
        path: '0.' + 0,
        label: button.label,
        lineage: [after[0].label, button.label],
      }),
      /Control changed/
    )
    assert.ok((await action('menus')).includes('Tools'))
    const commands = await action('menus', { menu: 'Tools' })
    const command = commands.find((el) => el.label.includes('Fixture Action'))
    assert.ok(command)
    await action('press', { ref: command.ref })
    await delay(200)
    assert.match((await action('inspect'))[0].label, /Menu completed/)
    const textArea = (await action('inspect')).find((el) => el.value?.startsWith('Fixture line'))
    assert.ok(textArea?.actions.includes('insertText'))
    await action('insertText', { ref: textArea.ref, text: 'Changed' })
    const inserted = await action('inspect')
    assert.ok(inserted.some((el) => el.value?.includes('Changed line')))
    const area = inserted.find((el) => el.actions?.includes('scrollTo'))
    assert.ok(area)
    await action('scrollTo', { ref: area.ref, percent: 70 })
    await delay(250)
    assert.match((await action('inspect'))[0].label, /Scrolled text/)
    const main = (await action('displays')).find((d) => d.main)
    const { x, y } = await origin
    const point = { display: main.display, x: x + 96, y: y + 25 }
    await action('focus')
    await action('move', point)
    assert.deepEqual((await action('displays')).find((d) => d.main).cursor, { x: point.x, y: point.y })
    if ((await computer({ action: 'status' })).screen) {
      // Only request the interior of the disposable window.
      const region = { x: point.x, y: point.y, width: 64, height: 16 }
      let capture
      const metadata = await control.run(
        { action: 'screenshot', display: main.display, region },
        t.signal,
        async () => {},
        (data) => {
          capture = data
        }
      )
      assert.match(capture, /^data:image\/jpeg;base64,\/9j\//)
      assert.equal(metadata.imageWidth, region.width)
      assert.equal(metadata.imageHeight, region.height)
      assert.equal(metadata.jpeg, undefined)
      t.diagnostic('ScreenCaptureKit returned the cropped fixture as a JPEG.')
    } else t.diagnostic('Screen Recording unavailable, skipped real screenshot.')
    await action('click', point)
    await action('key', { key: 'a', modifiers: ['command'] })
    const sample = 'Typing with Studio — café 🌵'
    await action('type', { text: sample })
    assert.ok(
      (await action('inspect')).some((el) => el.value === sample),
      'Unicode typing and Command-A'
    )
    await assert.rejects(action('click', { ...point, y: y + 63 }), /Protected fields/)
    const pad = { display: main.display, x: x + 243, y: y + 105 }
    for (const [verb, extra, event] of [
      ['scroll', { deltaY: 90 }, 'scrollWheel'],
      ['drag', { toX: pad.x + 24, toY: pad.y }, 'leftMouseDragged'],
      ['click', { button: 'right' }, 'rightMouseDown'],
    ]) {
      await action(verb, { ...pad, ...extra })
      assert.match((await action('inspect'))[0].label, new RegExp(event))
    }
    // Put a second app over the same coordinates, as happens when reviewing
    // an action. A stale click must fail, and typing must refocus the first app.
    await action('click', point)
    const other = fixture('SecondFixture')
    await other.origin
    await action('focus', { app: other.app })
    await delay(250)
    await assert.rejects(action('click', point), /Pointer target changed/)
    if ((await computer({ action: 'status' })).screen) {
      const [target] = await action('windows')
      let image
      const shot = await control.run(
        { action: 'screenshot', app, window: target.window },
        t.signal,
        async () => {},
        (data) => {
          image = data
        }
      )
      assert.equal(shot.title, target.title)
      assert.equal(shot.imageWidth, target.bounds.width)
      assert.match(image, /^data:image\/jpeg;base64,/)
      await action('windowClick', {
        window: target.window,
        x: button.frame.x - target.bounds.x + 20,
        y: button.frame.y - target.bounds.y + 15,
      })
      assert.match((await action('inspect'))[0].label, /Action completed/)
      assert.match((await action('inspect', { app: other.app }))[0].label, /OpenKey test window/)
      t.diagnostic('Captured and pressed a button on a covered app window.')
    }
    await action('key', { key: 'a', modifiers: ['command'] })
    await action('type', { text: 'First app only' })
    assert.ok((await action('inspect')).some((el) => el.value === 'First app only'))
    assert.ok((await action('inspect', { app: other.app })).some((el) => el.value === 'Fixture start'))
  }
)
