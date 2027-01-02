// Run with Electron, using only a temporary Studio profile and loopback fixtures.
const { app, BrowserWindow, dialog, nativeTheme } = require('./fixtures/electron.cjs')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const http = require('node:http')
const { setTimeout: delay } = require('node:timers/promises')
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const { Browsers } = require(path.join(source, 'main/control.cjs'))
const { Vault } = require(path.join(source, 'main/openkey.cjs'))
const { providers, Connections } = require(path.join(source, 'main/connections.cjs'))
const { publicTools } = require(path.join(source, 'main/shared/apps.cjs'))
dialog.showErrorBox = (title, message) => {
  console.error(title, message)
  app.exit(1)
}
// Let the fixture delete its temporary profile without racing Chromium's shader cache.
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-desktop-'))
process.env.STUDIO_DATA_DIR = data
process.env.HOME = data
process.env.STUDIO_TEST_MIGRATE_HOME = data
process.env.STUDIO_TEST_MIGRATE_SUPPORT = data
fs.writeFileSync(
  path.join(data, 'studio-connections.json'),
  JSON.stringify([{ id: 'studio-team', name: 'Team', url: providers.Slack, tools: [] }])
)
const project = path.join(data, 'fixture')
fs.mkdirSync(project)
process.argv.push('--project=' + project)
const fakeModel = {
  id: 'key-test',
  model: 'gpt-6.3-astra',
  label: 'Fixture',
  upstreamModel: 'abliterated-fixture',
  protocol: 'chatgpt',
  priority: true,
  ultrafast: true,
  efforts: ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
}
const modelIds = ['claude-sonnet-4', 'google/gemini-2.5-pro', 'deepseek-r1', 'ollama/llama3.2', 'custom']
Vault.prototype.list = () => [
  fakeModel,
  ...modelIds.map((model, i) => ({
    id: 'model-' + i,
    model,
    label: 'Fixture',
    protocol: i === 4 ? 'custom' : undefined,
  })),
]
Vault.prototype.read = () => ({
  model: fakeModel.model,
  upstreamModel: fakeModel.upstreamModel,
  key: 'ok_live_p1.' + 'z'.repeat(80),
})
Vault.prototype.verify = async function () {
  return this.read()
}
require(path.join(source, 'main/library.cjs')).gh = async () => 'fixture'
const answers = [{ studio: 'computer', action: 'apps' }]
let holdCrewMessage = false
let releaseCrewMessage
let signalCrewMessageHeld
let holdMessageResponse = false
let releaseMessageResponse
let signalMessageResponseHeld
const crewMessageHeld = new Promise((resolve) => {
  signalCrewMessageHeld = resolve
})
function holdNextMessageResponse() {
  holdMessageResponse = true
  return new Promise((resolve) => {
    signalMessageResponseHeld = resolve
  })
}
require(path.join(source, 'main/engine/runtime.cjs'))
global.fetch = async (url, options) => {
  assert.equal(url, 'https://openkey.site/v1/chat/completions')
  const body = JSON.parse(options.body)
  assert.equal(body.model, fakeModel.model)
  if (holdCrewMessage && JSON.stringify(body).includes('Message from Scout, another agent')) {
    await new Promise((resolve) => {
      releaseCrewMessage = resolve
      signalCrewMessageHeld()
    })
  }
  if (holdMessageResponse) {
    holdMessageResponse = false
    await new Promise((resolve) => {
      releaseMessageResponse = resolve
      signalMessageResponseHeld()
    })
  }
  return Response.json({
    choices: [{ message: require('./chat-fixture.cjs').messageFor(answers.shift()) }],
  })
}
const errors = []
let main
let reveal
const ready = Promise.withResolvers()
app.on('browser-window-created', (_event, win) => {
  if (main) {
    win.show = win.showInactive = () => {}
    return
  }
  main = win
  reveal = win.show.bind(win)
  win.show = win.showInactive = () => {}
  // Exercise the visible-owner preview path while the test window stays hidden.
  main.isVisible = () => true
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(e.message)
  })
  win.webContents.once('did-finish-load', ready.resolve)
})
const timeout = setTimeout(() => {
  console.error('Desktop check timed out')
  app.exit(1)
}, process.env.STUDIO_TEST_PREVIEWS ? 120000 : 75000)
app.on('quit', () => {
  clearTimeout(timeout)
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 3 })
})
const browsers = new Browsers()
let hits = 0
const other = http.createServer((_req, res) => {
  hits++
  res.end('cross-origin')
})
const site = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end(`<title>Preview test</title><meta name="viewport" content="width=device-width,initial-scale=1">
   <input id="field" onkeydown="document.querySelector('p').innerText=event.key"><input type="password" id="secret"><button id="submit" onclick="document.querySelector('p').innerText=document.querySelector('#field').value">Update</button><p>Ready</p>
   <script>console.log("fixture",typeof window.studio,typeof require)</script>
   <img src="http://127.0.0.1:${other.address().port}/blocked">`)
})
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
async function test() {
  await ready.promise
  nativeTheme.themeSource = 'dark'
  main.webContents.setBackgroundThrottling(false)
  const evaluate = async (code) => {
    try {
      return await main.webContents.executeJavaScript(code)
    } catch (error) {
      throw new Error(`Renderer evaluation failed for ${code}: ${error.message}`, { cause: error })
    }
  }
  const wait = async (code) => {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await evaluate(code)) return
      await delay(50)
    }
    throw Error(
      'Timed out on ' + code + '\n' + (await evaluate('document.body.innerText')) + '\n' + errors.join('\n')
    )
  }
  await wait('!document.querySelector(".themeSwitch.compact")')
  const click = async (selector) => {
    const el = 'document.querySelector(' + JSON.stringify(selector) + ')'
    await wait(el + ' && !' + el + '.disabled')
    const errorsBefore = errors.length
    try {
      await evaluate(el + '.click()')
    } catch (error) {
      throw new Error(`${error.message}\n${errors.slice(errorsBefore).join('\n')}`, { cause: error })
    }
  }
  const pointerClick = async (selector) => {
    const point = await evaluate(`(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`)
    main.webContents.sendInputEvent({ type: 'mouseMove', ...point })
    main.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
    main.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
  }
  const setTheme = async (theme) => {
    const mode = theme === 'system' ? 'dark' : theme
    await evaluate(
      '(() => { document.documentElement.dataset.theme = ' +
        JSON.stringify(theme) +
        '; document.documentElement.style.colorScheme = ' +
        JSON.stringify(mode) +
        ' })()'
    )
    await wait('document.documentElement.dataset.theme === ' + JSON.stringify(theme))
  }
  const screenshot = async (name, selector, cropWidth, cropHeight, settle = 300) => {
    if (!process.env.STUDIO_TEST_PREVIEWS) return
    main.webContents.invalidate()
    if (settle) await delay(settle)
    if (name.startsWith('sk-slider-'))
      await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    let shot
    if (selector) {
      const bounds = await evaluate(`(() => {
        const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      })()`)
      const width = cropWidth || Math.ceil(bounds.width + 32)
      const height = cropHeight || Math.ceil(bounds.height + 32)
      shot = await main.webContents.capturePage({
        x: Math.max(0, Math.round(bounds.x + bounds.width / 2 - width / 2)),
        y: Math.max(0, Math.round(bounds.y + bounds.height / 2 - height / 2)),
        width,
        height,
      })
      fs.writeFileSync(
        path.join(process.env.STUDIO_TEST_PREVIEWS, name + '.png'),
        shot.resize({ width: width * 2 }).toPNG()
      )
      return
    }
    shot = await main.webContents.capturePage()
    fs.writeFileSync(
      path.join(process.env.STUDIO_TEST_PREVIEWS, name + '.png'),
      shot.resize({ width: 1120 }).toPNG()
    )
  }
  const canvasMetrics = async (label) => {
    const metrics = await evaluate(`Array.from(document.querySelectorAll('.botAvatar')).flatMap(canvas => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.top >= innerHeight) return []
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      let opaque = 0
      for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) opaque++
      return [{
        label: canvas.closest('.agentRow')?.textContent.trim() || canvas.closest('.welcome')?.textContent.trim() || canvas.className,
        opaque, width: canvas.width, height: canvas.height, styleWidth: canvas.style.width,
        expression: canvas.dataset.expression
      }]
    })`)
    console.log('Bot canvas ' + label + ': ' + JSON.stringify(metrics))
    return metrics
  }
  const assertCanvasPixels = (metrics, label) => {
    assert.ok(metrics.length, `${label}: no visible BotAvatar canvases`)
    for (const canvas of metrics)
      assert.ok(
        canvas.opaque > (canvas.width > 100 ? 500 : 100),
        `${label}: ${canvas.label} has ${canvas.opaque} opaque pixels`
      )
  }
  const canvasPixels = (name) =>
    evaluate(`(() => {
      const canvas = [...document.querySelectorAll('.crewList .agentRow canvas.botAvatar')]
        .find(element => element.closest('.agentRow')?.textContent.includes(${JSON.stringify(name)}))
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      return Array.from(pixels).join(',')
    })()`)
  const has = (label) => 'document.body.innerText.includes(' + JSON.stringify(label) + ')'
  await setTheme('dark')
  await click('.effortInline[data-value="studio:auto"]')
  await click('.modelPanel[data-open] .modelRow[data-model="key-test"]')
  await wait('!!document.querySelector(".modelLabel[data-value=key-test]")')
  assert.equal(await evaluate('document.querySelector(".modelLabel").getAttribute("role")'), 'slider')
  assert.equal(await evaluate('document.querySelector(".modelControlWrap .modelName")'), null)
  const effort = 'document.querySelector(\'.effortInline[aria-label="Effort"]\')'
  const key = (keyCode) => {
    for (const type of ['keyDown', 'keyUp']) main.webContents.sendInputEvent({ type, keyCode })
  }
  const control = 'document.querySelector(".modelLabel")'
  const rows = 'Array.from(document.querySelectorAll(".modelRow[data-model]"))'
  const openModels = async () => {
    if (!(await evaluate('!!document.querySelector(".modelPanel[data-open]")')))
      await main.webContents.executeJavaScript(control + '.click()', true)
    await wait(rows + '.length > 0')
  }
  assert.equal(await evaluate('document.querySelector(".agentsToggle")'), null)
  await openModels()
  await wait(rows + '.every(row => !row.querySelector("img") || row.querySelector("img").naturalWidth)')
  const signIn = 'document.querySelector(".modelRow[data-action=add]")'
  assert.ok(['Sign in', 'Reconnect', 'Sync'].includes(await evaluate(signIn + '.textContent.trim()')))
  assert.ok(
    !(await evaluate(
      '!!document.querySelector(".modelRow[data-action=connections],.modelRow[data-action=chatgpt]")'
    ))
  )
  const modelLogos = await evaluate(rows + '.flatMap(row => row.querySelector("img")?.src || [])')
  assert.equal(new Set(modelLogos).size, 5)
  assert.ok(modelLogos.every((src) => src.startsWith('data:image/svg+xml')))
  assert.match(
    await evaluate(rows + '[0].textContent'),
    /GPT 6.3 Astra.*Fixture.*1.05M context · 128K output/
  )
  assert.match(await evaluate(rows + '[5].textContent'), /Custom.*Specs unavailable/)
  await click('.modelLabel')
  await wait('!!' + effort)
  await evaluate(effort + '.focus()')
  const level = effort + '.getAttribute("aria-valuetext")'
  key('Right')
  await wait(level + ' === "None"')
  key('Up')
  await wait(level + ' === "None · Fast"')
  key('Down')
  await wait(level + ' === "None"')
  key('Right')
  await wait(level + ' === "Minimal"')
  key('Up')
  await wait(level + ' === "Minimal · Fast"')
  key('Right')
  await wait(level + ' === "Low · Fast"')
  key('Down')
  await wait(level + ' === "Low"')
  key('End')
  await wait(level + ' === "Persistent"')
  key('Home')
  await wait(level + ' === "Default"')
  key('Up')
  await wait(level + ' === "Default · Fast"')
  assert.equal(await evaluate('document.querySelector(".effortTrack").hasAttribute("data-fast")'), true)
  key('Down')
  await wait(level + ' === "Default"')
  assert.equal(await evaluate('document.querySelector(".effortTrack").hasAttribute("data-fast")'), false)
  await wait(level + ' === "Default"')
  key('Enter')
  await wait('!!document.querySelector(".modelPanel[data-open]")')
  key('Escape')
  await wait('!document.querySelector(".modelPanel[data-open]")')
  key('Space')
  await wait('!!document.querySelector(".modelPanel[data-open]")')
  key('Escape')
  await wait('!document.querySelector(".modelPanel[data-open]")')
  const modelDebugger = main.webContents.debugger
  if (!modelDebugger.isAttached()) modelDebugger.attach('1.3')
  const modelMouse = (type, point, buttons = 0) =>
    modelDebugger.sendCommand('Input.dispatchMouseEvent', {
      type,
      ...point,
      button: 'left',
      buttons,
      clickCount: 1,
    })
  const modelPoint = await evaluate(`(() => {
    const rect = document.querySelector('.effortTrack').getBoundingClientRect()
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
  })()`)
  await modelMouse('mouseMoved', modelPoint)
  await modelMouse('mousePressed', modelPoint, 1)
  await modelMouse('mouseMoved', { x: modelPoint.x + 3, y: modelPoint.y }, 1)
  await modelMouse('mouseReleased', { x: modelPoint.x + 3, y: modelPoint.y })
  await wait('!!document.querySelector(".modelPanel[data-open]")')
  assert.equal(await evaluate(level), 'Default')
  await modelMouse('mouseMoved', modelPoint)
  await modelMouse('mousePressed', modelPoint, 1)
  await modelMouse('mouseReleased', modelPoint)
  await wait('!document.querySelector(".modelPanel[data-open]")')
  assert.equal(await evaluate(level), 'Default')
  await modelMouse('mouseMoved', modelPoint)
  await modelMouse('mousePressed', modelPoint, 1)
  await modelMouse('mouseMoved', { x: modelPoint.x + 80, y: modelPoint.y }, 1)
  await modelMouse('mouseReleased', { x: modelPoint.x + 80, y: modelPoint.y })
  await wait(level + ' === "Persistent"')
  await wait('!document.querySelector(".modelPanel[data-open]")')
  key('Home')
  await wait(level + ' === "Default"')
  const sliderStart = modelPoint
  const knobBounds = () => evaluate("document.querySelector('.effortKnob').getBoundingClientRect().toJSON()")
  await delay(200)
  const initialKnob = await knobBounds()
  const edge = { x: initialKnob.x + initialKnob.width / 2 + 8, y: sliderStart.y }
  await modelMouse('mousePressed', edge, 1)
  await modelMouse('mouseMoved', { x: edge.x + 12, y: edge.y }, 1)
  await wait('document.querySelector(".effortInline").getAttribute("aria-valuenow") === "1"')
  const movedKnob = await knobBounds()
  assert.ok(Math.abs(movedKnob.x - initialKnob.x - 12) < 1)
  assert.equal(movedKnob.y, initialKnob.y)
  assert.equal(movedKnob.width, initialKnob.width)
  await modelMouse('mouseReleased', edge)
  await modelMouse('mousePressed', sliderStart, 1)
  await modelMouse('mouseReleased', { x: sliderStart.x + 80, y: sliderStart.y })
  await wait(level + ' === "Persistent"')
  await wait('!document.querySelector(".modelPanel[data-open]")')
  key('Home')
  await wait(level + ' === "Default"')
  const assertSliderPosition = async (expectedIndex, expectedEffort) => {
    await delay(240)
    const state = await evaluate(`(() => {
      const slider = document.querySelector('.effortInline')
      const track = slider.querySelector('.effortTrack')
      const knob = track.querySelector('.effortKnob')
      const fraction = Number(slider.getAttribute('aria-valuenow')) / Number(slider.getAttribute('aria-valuemax'))
      const actual = new DOMMatrixReadOnly(getComputedStyle(knob).transform).m41
      return {
        fraction,
        at: Number(track.style.getPropertyValue('--at')),
        actual,
        expected: fraction * (track.clientWidth - knob.offsetWidth),
        now: Number(slider.getAttribute('aria-valuenow')),
        effort: slider.dataset.effort,
        tier: track.dataset.tier,
      }
    })()`)
    assert.equal(state.now, expectedIndex, JSON.stringify(state))
    assert.equal(state.effort, expectedEffort, JSON.stringify(state))
    assert.equal(state.tier, expectedEffort, JSON.stringify(state))
    assert.ok(Math.abs(state.fraction - expectedIndex / 9) < 0.01, JSON.stringify(state))
    assert.ok(Math.abs(state.at - state.fraction) < 0.01, JSON.stringify(state))
    assert.ok(Math.abs(state.actual - state.expected) < 2, JSON.stringify(state))
    console.log(`Effort slider ${expectedEffort}: ${JSON.stringify(state)}`)
  }
  const readComposerGeometry = () =>
    evaluate(`(() => {
      const bounds = element => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return { x, y, width, height }
      }
      return {
        composer: bounds(document.querySelector('.composer')),
        textarea: bounds(document.querySelector('textarea[aria-label="Message"]')),
        slider: bounds(document.querySelector('.effortInline')),
        track: bounds(document.querySelector('.effortTrack')),
        marker: bounds(document.querySelector('.effortSpeedMarker')),
      }
    })()`)
  const readSliderPresentation = () =>
    evaluate(`(() => {
      const slider = document.querySelector('.effortInline')
      return {
        valueText: slider.getAttribute('aria-valuetext'),
        title: slider.getAttribute('title'),
        hint: !!slider.querySelector('.effortHint'),
      }
    })()`)
  const assertNoSliderTag = async () => {
    const presentation = await readSliderPresentation()
    assert.equal(presentation.title, null, JSON.stringify(presentation))
    assert.equal(presentation.hint, false, JSON.stringify(presentation))
    assert.ok(presentation.valueText, JSON.stringify(presentation))
  }
  const assertSliderPresentation = async (valueText) => {
    const presentation = await readSliderPresentation()
    assert.deepEqual(presentation, { valueText, title: null, hint: false }, JSON.stringify(presentation))
  }
  let stableComposerGeometry
  const assertStableComposerGeometry = async (state) => {
    const current = await readComposerGeometry()
    assert.deepEqual(current, stableComposerGeometry, `${state}: ${JSON.stringify(current)}`)
  }
  for (let i = 0; i < 4; i++) key('Right')
  await wait(level + ' === "Medium"')
  await assertSliderPosition(4, 'medium')
  await wait('document.querySelector(".effortSpeedMarker").querySelectorAll("svg").length === 1')
  assert.equal(await evaluate('document.querySelector(".effortSpeedButton").getAttribute("aria-label")'), 'Speed: Normal')
  assert.ok(Math.abs((await evaluate('document.querySelector(".effortTrack").getBoundingClientRect().width')) / 136 - 1.4) < 0.1)
  stableComposerGeometry = await readComposerGeometry()
  assert.equal(stableComposerGeometry.marker.width, 32, JSON.stringify(stableComposerGeometry))
  const composerCrop = {
    width: Math.ceil(stableComposerGeometry.composer.width + 32),
    height: Math.ceil(stableComposerGeometry.composer.height + 32),
  }
  await assertStableComposerGeometry('Medium')
  await assertSliderPresentation('Medium')
  await click('.effortSpeedButton')
  await wait(level + ' === "Medium · Fast"')
  await assertSliderPosition(4, 'medium')
  await click('.effortSpeedButton')
  await wait(level + ' === "Medium · Ultrafast"')
  await assertSliderPosition(4, 'medium')
  if (process.env.STUDIO_TEST_PREVIEWS)
    await screenshot('sk-slider-medium-ultrafast', '.composer', composerCrop.width, composerCrop.height, 250)
  await click('.effortSpeedButton')
  await wait(level + ' === "Medium"')
  await assertStableComposerGeometry('Medium after speed button cycle')
  key('Up')
  await wait(level + ' === "Medium · Fast"')
  await assertStableComposerGeometry('Medium + Fast keyboard')
  await assertSliderPresentation('Medium · Fast')
  key('Down')
  await wait(level + ' === "Medium"')
  await assertSliderPosition(4, 'medium')
  await assertStableComposerGeometry('Medium after Fast keyboard')
  await modelMouse('mouseMoved', sliderStart)
  await assertSliderPresentation('Medium')
  if (process.env.STUDIO_TEST_PREVIEWS)
    await screenshot('sk-slider-medium', '.composer', composerCrop.width, composerCrop.height, 250)
  await modelMouse('mouseMoved', sliderStart)
  await modelMouse('mousePressed', sliderStart, 1)
  await modelMouse('mouseMoved', { x: sliderStart.x + 12, y: sliderStart.y + 24 }, 1)
  await wait(level + ' === "Medium · Fast"')
  await wait('document.querySelector(".effortSpeedMarker").querySelectorAll("svg").length === 1')
  assert.equal(await evaluate('document.querySelector(".modelLabel").dataset.effort'), 'medium')
  await assertSliderPosition(4, 'medium')
  await assertStableComposerGeometry('Medium + Fast mid-drag')
  await assertSliderPresentation('Medium · Fast')
  if (process.env.STUDIO_TEST_PREVIEWS)
    await screenshot('sk-slider-medium-fast', '.composer', composerCrop.width, composerCrop.height, 250)
  await modelMouse('mouseMoved', { x: sliderStart.x + 12, y: sliderStart.y }, 1)
  await wait(level + ' === "Medium"')
  await modelMouse('mouseReleased', { x: sliderStart.x + 12, y: sliderStart.y })
  await modelMouse('mouseMoved', sliderStart)
  await modelMouse('mousePressed', sliderStart, 1)
  await modelMouse('mouseMoved', { x: sliderStart.x + 80, y: sliderStart.y + 20 }, 1)
  await modelMouse('mouseReleased', { x: sliderStart.x + 80, y: sliderStart.y + 20 })
  await wait(level + ' !== "Medium · Fast" && document.querySelector(".modelLabel").dataset.effort !== "medium"')
  key('Home')
  for (let i = 0; i < 4; i++) key('Right')
  await wait(level + ' === "Medium"')
  await modelMouse('mouseMoved', sliderStart)
  await modelMouse('mousePressed', sliderStart, 1)
  await modelMouse('mouseMoved', { x: sliderStart.x + 10, y: sliderStart.y + 24 }, 1)
  await wait(level + ' === "Medium · Fast"')
  await modelMouse('mouseReleased', { x: sliderStart.x + 10, y: sliderStart.y + 24 })
  key('Right')
  await wait(level + ' === "High · Fast"')
  await wait('document.querySelector(".effortTrack").hasAttribute("data-fast")')
  await wait('document.querySelector(".effortSpeedMarker").querySelectorAll("svg").length === 1')
  await assertSliderPosition(5, 'high')
  await assertStableComposerGeometry('High + Fast')
  await assertSliderPresentation('High · Fast')
  if (process.env.STUDIO_TEST_PREVIEWS)
    await screenshot('sk-slider-high-fast', '.composer', composerCrop.width, composerCrop.height, 250)
  await modelMouse('mouseMoved', sliderStart)
  await modelMouse('mousePressed', sliderStart, 1)
  await modelMouse('mouseMoved', { x: sliderStart.x, y: sliderStart.y + 40 }, 1)
  await wait(level + ' === "High · Ultrafast"')
  await wait('document.querySelector(".effortSpeedMarker").querySelectorAll("svg").length === 3')
  await assertSliderPosition(5, 'high')
  await assertStableComposerGeometry('High + Ultrafast mid-drag')
  await assertSliderPresentation('High · Ultrafast')
  const speedMarkerBounds = await evaluate(`(() => {
    const marker = document.querySelector('.effortSpeedMarker').getBoundingClientRect()
    const icons = Array.from(document.querySelectorAll('.effortSpeedMarker svg'), icon => icon.getBoundingClientRect())
    return { marker: { left: marker.left, right: marker.right }, icons: icons.map(icon => ({ left: icon.left, right: icon.right })) }
  })()`)
  assert.equal(speedMarkerBounds.icons.length, 3, JSON.stringify(speedMarkerBounds))
  assert.ok(speedMarkerBounds.icons.every((icon) => icon.left >= speedMarkerBounds.marker.left && icon.right <= speedMarkerBounds.marker.right), JSON.stringify(speedMarkerBounds))
  assert.ok(speedMarkerBounds.icons[0].right <= speedMarkerBounds.icons[1].left, JSON.stringify(speedMarkerBounds))
  assert.ok(speedMarkerBounds.icons[1].right <= speedMarkerBounds.icons[2].left, JSON.stringify(speedMarkerBounds))
  if (process.env.STUDIO_TEST_PREVIEWS)
    await screenshot('sk-slider-ultrafast', '.composer', composerCrop.width, composerCrop.height, 250)
  await modelMouse('mouseReleased', { x: sliderStart.x, y: sliderStart.y + 40 })
  key('Up')
  await wait(level + ' === "High · Fast"')
  key('Down')
  await wait(level + ' === "High"')
  assert.equal(await evaluate('document.querySelector(".effortTrack").hasAttribute("data-fast")'), false)
  if (process.env.STUDIO_TEST_PREVIEWS) {
    await screenshot('s12-default')
    await screenshot('q-slider-closed')
    await screenshot('q-sidebar')
    await screenshot('q-header')
  }
  key('Home')
  for (let i = 0; i < 7; i++) key('Right')
  await wait(level + ' === "Max"')
  await wait('document.querySelector(".effortTrack").dataset.tier === "max"')
  if (process.env.STUDIO_TEST_PREVIEWS) await screenshot('s12-max')
  key('Right')
  await wait(level + ' === "Ultra"')
  await wait('document.querySelector(".effortTrack").dataset.tier === "ultra"')
  if (process.env.STUDIO_TEST_PREVIEWS) await screenshot('s12-ultra')
  key('End')
  await wait(level + ' === "Persistent"')
  await wait('document.querySelector(".effortTrack").dataset.tier === "persistent"')
  if (process.env.STUDIO_TEST_PREVIEWS) await screenshot('s12-persistent')
  key('Home')
  await wait(level + ' === "Default"')
  await click('.modelLabel')
  await wait('!!document.querySelector(".modelPanel[data-open]")')
  if (process.env.STUDIO_TEST_PREVIEWS) await screenshot('s12-open')
  for (const index of [1, 0]) {
    await openModels()
    await evaluate(rows + '[' + index + '].click()')
    await wait(control + '.dataset.value === "' + ['key-test', 'model-0'][index] + '"')
    assert.equal(
      await evaluate('document.querySelector(".modelLabel .effortKnob img").src'),
      modelLogos[index]
    )
  }
  await openModels()
  await evaluate('document.querySelector(".modelRow[data-model=\\\"model-4\\\"]").click()')
  await wait(control + '.dataset.value === "model-4"')
  await evaluate(effort + '.focus()')
  key('Home')
  await wait(level + ' === "Default"')
  key('Left')
  await wait(level + ' === "Default"')
  key('Up')
  await wait(level + ' === "Default"')
  const unsupportedPoint = await evaluate(`(() => {
    const rect = document.querySelector('.effortTrack').getBoundingClientRect()
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
  })()`)
  await modelMouse('mouseMoved', unsupportedPoint)
  await modelMouse('mousePressed', unsupportedPoint, 1)
  await modelMouse('mouseMoved', { x: unsupportedPoint.x, y: unsupportedPoint.y + 24 }, 1)
  await modelMouse('mouseReleased', { x: unsupportedPoint.x, y: unsupportedPoint.y + 24 })
  assert.equal(await evaluate(level), 'Default')
  assert.equal(await evaluate('document.querySelector(".effortTrack").hasAttribute("data-fast")'), false)
  await wait('!document.querySelector(".modelPanel[data-open]")')
  console.log('Passed the model menu, logo slider, click/drag behavior and tiered efforts.')
  const shellAction =
    'Array.from(document.querySelectorAll(".menu button")).find(button => button.textContent.trim() === "Run shell command")'
  await click('[title="Add context"]')
  await wait('!!(' + shellAction + ')')
  await evaluate(shellAction + '.click()')
  await wait('!!document.querySelector(".modelLabel[role=slider]")')
  await click('.modelLabel')
  await wait('!!document.querySelector(".modelPanel[data-open]")')
  await click('.modelRow[data-model="key-test"]')
  const writeAction =
    'Array.from(document.querySelectorAll(".menu button")).find(button => button.textContent.trim() === "Write message")'
  await click('[title="Add context"]')
  await wait('!!(' + writeAction + ')')
  await evaluate(writeAction + '.click()')
  assert.equal(await evaluate('!!document.querySelector(".composer .pluginButton, .controlStrip")'), false)
  await click('[title="Add context"]')
  const pluginsButton =
    'Array.from(document.querySelectorAll(".menu button")).find(button => button.textContent.trim() === "Plugins")'
  await wait('!!(' + pluginsButton + ')')
  await evaluate(pluginsButton + '.click()')
  const plugin =
    'Array.from(document.querySelectorAll(".pluginRows button:enabled")).find(button => button.textContent.includes("Code review"))'
  await wait('!!(' + plugin + ')')
  await wait('!!(' + plugin + '?.querySelector("img, svg"))')
  for (const on of [true, false]) {
    await evaluate(plugin + '.click()')
    await wait(plugin + '?.ariaPressed === "' + on + '"')
    assert.equal(await evaluate('!!document.querySelector(".selectedTags")'), on)
  }
  assert.equal(
    await evaluate('document.querySelector(".pluginBrowse")?.textContent.trim()'),
    'Browse all plugins'
  )
  await evaluate('document.querySelector(".pluginMenu").hidePopover()')
  console.log('Passed adding and removing a plugin from the message box.')
  await wait('document.querySelector(".side .sidebarBrand .studioWordmark")?.innerText === "OpenKey"')
  assert.equal(await evaluate('document.querySelectorAll(".studioWordmark").length'), 1)
  assert.equal(await evaluate('document.querySelector(".studioWordmark").childElementCount'), 0)
  assert.ok(
    await evaluate(`(() => {
    const word = document.querySelector('.studioWordmark')
    const style = getComputedStyle(word)
    const rect = word.getBoundingClientRect()
    return style.fontWeight === '700' && style.fontSize === '24px' &&
      Math.abs(parseFloat(style.letterSpacing) + 1.8) < 0.01 &&
      rect.top >= document.querySelector('.traffic').getBoundingClientRect().bottom &&
      rect.bottom < document.querySelector('.side nav').getBoundingClientRect().top &&
      rect.left < 20
  })()`)
  )
  await click('.sidebarBrand [title^="Search chats"]')
  await wait('!!document.querySelector(\'.modal[aria-label="Search chats"]\')')
  await click('.modal [title="Close"]')
  assert.equal(
    await evaluate('document.querySelector("header").innerText.includes("OpenKey Studio")'),
    false
  )
  await click('.traffic .icon')
  await wait('document.querySelector("header.noSide .studioWordmark")?.innerText === "OpenKey"')
  await click('header.noSide .icon')
  await wait(
    'document.querySelector(".side .studioWordmark")?.getBoundingClientRect().bottom < document.querySelector(".side nav").getBoundingClientRect().top'
  )
  const heading = 'document.querySelector(".welcome h1").innerText'
  const initial = await evaluate(heading)
  assert.match(initial, /\?$/)
  assert.equal(
    await evaluate('[...document.querySelectorAll(".side nav button")].some(b => b.innerText.trim() === "Project tools")'),
    false
  )
  assert.equal(
    await evaluate('[...document.querySelectorAll(".side nav button")].some(b => b.innerText.trim() === "GameDev")'),
    true
  )
  await click('aside nav button:first-child')
  await wait(heading + ' !== ' + JSON.stringify(initial))
  reveal?.()
  const next = await evaluate(heading)
  assert.match(next, /\?$/)
  const mark = 'document.querySelector(".welcome .brandMark")'
  assert.equal(await evaluate(mark + '.children.length'), 72)
  assert.ok(await evaluate(mark + '.getBoundingClientRect().width >= 140'))
  const moving = 'document.querySelector(".brandMark circle").r.baseVal.value'
  const reduced = await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches')
  if (!reduced) await wait(moving + ' > 0 && ' + moving + ' !== 24')
  const draft = (text) =>
    evaluate(`{
      const el = document.querySelector('textarea[aria-label="Message"]')
      el.focus()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(text)})
      el.dispatchEvent(new Event('input', {bubbles: true}))
    }`)
  await draft('Review this @review')
  const palettePlugin = `Array.from(document.querySelectorAll('.paletteRows button'))
    .find(row => row.querySelector('strong').textContent === 'Code review')`
  await wait('!!(' + palettePlugin + '?.querySelector("img, svg"))')
  await evaluate(palettePlugin + '.click()')
  await wait('!document.querySelector(".selectedTags")')
  assert.equal(
    await evaluate('document.querySelector("textarea[aria-label=Message]").value'),
    'Review this @Code review'
  )
  const mentionComposerGeometry = await readComposerGeometry()
  assert.deepEqual(
    {
      width: mentionComposerGeometry.composer.width,
      height: mentionComposerGeometry.composer.height,
    },
    {
      width: stableComposerGeometry.composer.width,
      height: stableComposerGeometry.composer.height,
    }
  )
  await click('[title="Add context"]')
  await wait('!!(' + pluginsButton + ')')
  await evaluate(pluginsButton + '.click()')
  await wait('!!(' + plugin + ')')
  await evaluate(plugin + '.click()')
  await wait(plugin + '?.ariaPressed === "false"')
  console.log('Passed keeping a plugin @-mention as draft text without a composer chip row.')
  await draft('x')
  assert.equal(await evaluate(heading), next)
  await wait(`Array.from(${mark}.children).every((d,i) =>
    d.r.baseVal.value === (i < 16 ? 24 : i < 40 ? 13 : 8) && d.style.opacity === '1')`)
  const still = await evaluate(mark + '.innerHTML')
  await delay(300)
  assert.equal(await evaluate(mark + '.innerHTML'), still)
  await draft('')
  if (!reduced) await wait(moving + ' !== 24')
  const originalLink = Connections.prototype.link
  const authorization = Promise.withResolvers()
  let attempts = 0
  Connections.prototype.link = async (name) => {
    assert.equal(name, 'Vercel')
    attempts++
    await authorization.promise
    return { id: 'fixture-vercel', name, provider: name, account: 'studio-test', connected: true }
  }
  await draft('Connect Vercel')
  await click('button[title="Send message"]')
  await wait('!!document.querySelector(".appLink .primary")')
  assert.ok(
    await evaluate(
      'document.querySelector(".appLink small").scrollWidth <= document.querySelector(".appLink small").clientWidth'
    )
  )
  assert.equal(attempts, 0)
  await click('.appLink button:not(.primary)')
  await wait('!document.querySelector(".appLink")')
  assert.equal(
    await evaluate('document.querySelector("textarea[aria-label=Message]").value'),
    'Connect Vercel'
  )
  await draft('List deployments @Vercel')
  await wait('document.querySelector(".palette [aria-selected=true] strong")?.textContent === "Vercel"')
  await click('.palette [aria-selected=true]')
  await click('.appLink .primary')
  await wait(has('Finish signing in to Vercel in your browser'))
  await draft('List the newest deployment')
  authorization.resolve()
  await wait('!document.querySelector(".selectedTags")')
  assert.equal(attempts, 1)
  assert.equal(
    await evaluate('document.querySelector("textarea[aria-label=Message]").value'),
    'List the newest deployment'
  )
  await draft('')
  Connections.prototype.link = originalLink
  console.log('Passed direct app request, cancel, @ sign-in, draft preservation and chat attachment.')
  await setTheme('dark')
  await setTheme('light')
  await setTheme('system')
  await click('button[title="New chat in fixture"]')
  await wait('!!document.querySelector(".location [aria-label=Project]")')
  const permission = 'document.querySelector(".contextRingButton")'
  const mode =
    '(' + permission +
    '.getAttribute("aria-label") === "Permissions: Full Access" ? "full" : ' +
    permission +
    '.getAttribute("aria-label") === "Permissions: Read Only" ? "read" : "edit")'
  const permissionDisabled = permission + '.disabled'
  const restoreDefault = async () => {
    if ((await evaluate(mode)) !== 'edit') await click('.contextRingButton')
    await wait(mode + ' === "edit"')
  }
  const openPermissions = async () => {
    if (!(await evaluate('!!document.querySelector(".modelPanel[data-open]")')))
      await click('.modelLabel')
    await wait('!!document.querySelector(".contextRingButton")')
  }
  const assertPermissionIconCentered = async (state) => {
    const measurement = await evaluate(`(() => {
      const ring = document.querySelector('.contextRingButton')
      const icon = ring?.querySelector('.contextPermissionIcon svg')
      if (!ring || !icon) return null
      const ringBounds = ring.getBoundingClientRect()
      const box = icon.getBBox()
      const matrix = icon.getScreenCTM()
      const points = [
        [box.x, box.y],
        [box.x + box.width, box.y],
        [box.x, box.y + box.height],
        [box.x + box.width, box.y + box.height],
      ].map(([x, y]) => ({
        x: matrix.a * x + matrix.c * y + matrix.e,
        y: matrix.b * x + matrix.d * y + matrix.f,
      }))
      const minX = Math.min(...points.map((point) => point.x))
      const maxX = Math.max(...points.map((point) => point.x))
      const minY = Math.min(...points.map((point) => point.y))
      const maxY = Math.max(...points.map((point) => point.y))
      return {
        label: ring.getAttribute('aria-label'),
        dpr: window.devicePixelRatio,
        x: (minX + maxX) / 2 - (ringBounds.left + ringBounds.width / 2),
        y: (minY + maxY) / 2 - (ringBounds.top + ringBounds.height / 2),
      }
    })()`)
    assert.ok(measurement, `${state}: permission icon is missing`)
    const expectedDpr = Number(process.env.STUDIO_EXPECT_DPR || 1)
    assert.ok(Math.abs(measurement.dpr - expectedDpr) < 0.01, `${state}: ${JSON.stringify(measurement)}`)
    const offset = { x: measurement.x * measurement.dpr, y: measurement.y * measurement.dpr }
    assert.ok(
      Math.abs(offset.x) <= 0.5 && Math.abs(offset.y) <= 0.5,
      `${state} at ${measurement.dpr}×: ${JSON.stringify({ ...measurement, deviceOffset: offset })}`
    )
    console.log(
      `${state} permission icon center at ${measurement.dpr}×: ${offset.x.toFixed(2)}, ${offset.y.toFixed(2)} px`
    )
  }
  const input = permission
  const holding = input + '.hasAttribute("data-holding")'
  const warnings = []
  dialog.showMessageBox = async (_window, options) => {
    warnings.push(options)
    return { response: 0 }
  }
  assert.equal(await evaluate(mode), 'edit')
  await openPermissions()
  await assertPermissionIconCentered('Default')
  await click('.contextRingButton')
  await wait(mode + ' === "read"')
  await assertPermissionIconCentered('Read Only')
  await click('.contextRingButton')
  await wait(mode + ' === "edit"')
  await assertPermissionIconCentered('Default')
  const cdp = main.webContents.debugger
  if (!cdp.isAttached()) cdp.attach('1.3')
  const mouse = (type, point) =>
    cdp.sendCommand('Input.dispatchMouseEvent', {
      type,
      ...point,
      button: 'left',
      clickCount: 1,
    })
  const buttonPosition = () =>
    evaluate(`(() => {
    const rect = document.querySelector('.contextRingButton').getBoundingClientRect()
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
  })()`)
  const position = await buttonPosition()
  await mouse('mouseMoved', position)
  await mouse('mousePressed', position)
  await wait(holding)
  await wait('!document.querySelector(".modelPanel[data-open]")')
  await delay(250)
  await mouse('mouseReleased', position)
  await wait('!' + holding)
  assert.notEqual(await evaluate(mode), 'full')
  await restoreDefault()
  await delay(400)
  await mouse('mouseMoved', position)
  await mouse('mousePressed', position)
  await wait(holding)
  await evaluate('window.dispatchEvent(new Event("blur"))')
  await wait('!' + holding)
  await mouse('mouseReleased', position)
  await evaluate('window.dispatchEvent(new Event("focus"))')
  await restoreDefault()
  await delay(400)
  await mouse('mouseMoved', position)
  await mouse('mousePressed', position)
  await wait(holding)
  await cdp.sendCommand('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  })
  await wait('!' + holding)
  await mouse('mouseReleased', position)
  await restoreDefault()
  await delay(400)
  for (const event of ['visibilitychange', 'studio:lockchange']) {
    await mouse('mouseMoved', position)
    await mouse('mousePressed', position)
    await wait(holding)
    await evaluate('document.dispatchEvent(new Event(' + JSON.stringify(event) + '))')
    await wait('!' + holding)
    await mouse('mouseReleased', position)
    await restoreDefault()
    await delay(400)
  }
  await mouse('mouseMoved', position)
  await mouse('mousePressed', position)
  await wait(holding)
  await mouse('mouseMoved', { x: position.x + 60, y: position.y })
  await wait('!' + holding)
  await mouse('mouseReleased', { x: position.x + 60, y: position.y })
  assert.equal(warnings.length, 0)
  await restoreDefault()
  await delay(400)
  for (const drift of [10, 30]) {
    await mouse('mouseMoved', position)
    await mouse('mousePressed', position)
    await wait(holding)
    const moved = { x: position.x + drift, y: position.y }
    await mouse('mouseMoved', moved)
    await wait(holding)
    await wait(mode + ' === "full"')
    await mouse('mouseReleased', moved)
    await click('.contextRingButton')
    await wait(mode + ' === "edit"')
    await delay(400)
  }
  await openPermissions()
  const current = await buttonPosition()
  await mouse('mouseMoved', current)
  await mouse('mousePressed', current)
  await wait(holding)
  await delay(350)
  await mouse('mouseReleased', { x: current.x + 60, y: current.y })
  await wait('Number(document.querySelector(".contextHoldProgress").style.strokeDashoffset) >= 99.9')
  assert.equal(await evaluate(mode), 'edit')
  const start = Date.now()
  await mouse('mouseMoved', current)
  await mouse('mousePressed', current)
  await wait(holding)
  let previousFill = 0
  for (const percent of [25, 50, 75]) {
    await wait('1 - Number(document.querySelector(".contextHoldProgress").style.strokeDashoffset) / 100 >= ' + percent / 100)
    const fill = await evaluate('1 - Number(document.querySelector(".contextHoldProgress").style.strokeDashoffset) / 100')
    assert.ok(fill > previousFill, JSON.stringify({ previousFill, fill }))
    previousFill = fill
    if (process.env.STUDIO_TEST_PREVIEWS)
      await screenshot('sk-ring-full-' + percent, '.contextRingButton', 68, 68, 0)
  }
  assert.equal(warnings.length, 0)
  if (process.env.STUDIO_TEST_PREVIEWS) {
    const shot = await main.webContents.capturePage()
    fs.writeFileSync(
      path.join(process.env.STUDIO_TEST_PREVIEWS, 'Hold.png'),
      shot.resize({ width: 1100 }).toPNG()
    )
    await screenshot('q-full-hold')
  }
  await wait(mode + ' === "full"')
  await assertPermissionIconCentered('Full Access')
  if (process.env.STUDIO_TEST_PREVIEWS)
    await screenshot('sk-ring-full-100', '.contextRingButton', 68, 68, 0)
  await mouse('mouseReleased', current)
  await wait('Number(document.querySelector(".contextHoldProgress").style.strokeDashoffset) >= 99.9')
  if (process.env.STUDIO_TEST_PREVIEWS)
    await screenshot('sk-ring-full-settled', '.contextRingButton', 68, 68, 0)
  assert.ok(Date.now() - start >= 1500)
  assert.equal(await evaluate('window.studio.call("enableFullAccess", {})'), false)
  await mouse('mouseMoved', await buttonPosition())
  const limitlessPoint = await buttonPosition()
  await mouse('mousePressed', limitlessPoint)
  await wait(input + '.hasAttribute("data-limitless-holding")')
  previousFill = 0
  for (const percent of [25, 50, 75]) {
    await wait('1 - Number(document.querySelector(".contextHoldProgress").style.strokeDashoffset) / 100 >= ' + percent / 100)
    const fill = await evaluate('1 - Number(document.querySelector(".contextHoldProgress").style.strokeDashoffset) / 100')
    assert.ok(fill > previousFill, JSON.stringify({ previousFill, fill }))
    previousFill = fill
    if (process.env.STUDIO_TEST_PREVIEWS)
      await screenshot('sk-ring-limitless-' + percent, '.contextRingButton', 68, 68, 0)
  }
  await wait(input + '.getAttribute("aria-label") === "Permissions: Limitless"')
  if (process.env.STUDIO_TEST_PREVIEWS)
    await screenshot('sk-ring-limitless-100', '.contextRingButton', 68, 68, 0)
  stableComposerGeometry = await readComposerGeometry()
  await mouse('mouseReleased', limitlessPoint)
  await assertStableComposerGeometry('Limitless activation start')
  if (process.env.STUDIO_TEST_PREVIEWS) {
    await evaluate('window.__skSavedRandom = Math.random; Math.random = () => 0; true')
    await evaluate(`window.__skullFrames = []; window.__skullLast = performance.now();
      window.__skullSampling = true;
      const sampleSkullFrame = now => {
        if (!window.__skullSampling) return;
        window.__skullFrames.push(now - window.__skullLast);
        window.__skullLast = now;
        requestAnimationFrame(sampleSkullFrame);
      };
      requestAnimationFrame(sampleSkullFrame); true`)
    const entranceStart = Date.now()
    for (const elapsed of [0, 300, 600, 890, 1000, 1450, 2700, 2900, 3067]) {
      await delay(Math.max(0, elapsed - (Date.now() - entranceStart)))
      await assertStableComposerGeometry('Limitless activation ' + elapsed + 'ms')
      await screenshot(
        'sk-welcome-entrance-' + elapsed + 'ms',
        '.welcome .brandMark',
        undefined,
        190,
        0
      )
      await screenshot('sk-welcome-ring-' + elapsed + 'ms', '.contextRingButton', 68, 68, 0)
      if (elapsed === 1000) await screenshot('sk-ring-shockwave', '.contextRingButton', 68, 68, 0)
    }
    const frameStats = JSON.parse(
      await evaluate(`window.__skullSampling = false;
        (() => {
          const values = window.__skullFrames.slice().sort((a, b) => a - b);
          return JSON.stringify({
            count: values.length,
            p95: values[Math.max(0, Math.ceil(values.length * 0.95) - 1)] || 0,
            dropped: values.filter(value => value > 16.67).length
          });
        })()`)
    )
    console.log(
      `Welcome skull rAF: ${frameStats.count} frames, p95 ${frameStats.p95.toFixed(2)}ms, ${frameStats.dropped} over 16.67ms`
    )
    await screenshot('sk-ring-settled', '.contextRingButton', 68, 68, 0)
    await evaluate('Math.random = window.__skSavedRandom; delete window.__skSavedRandom; true')
  }
  await screenshot('s13-limitless')
  await wait('document.querySelector(".welcome .brandMark")?.dataset.limitless === "true"')
  await assertStableComposerGeometry('Limitless on')
  await assertNoSliderTag()
  await wait(
    'document.querySelector(".chat")?.dataset.limitlessPhase === "settle" && ' +
      'Array.from(document.querySelectorAll(".welcome .brandMark circle")).every((dot, i) => ' +
      'dot.style.fill === "" && dot.r.baseVal.value === (i < 16 ? 24 : i < 40 ? 13 : 8))'
  )
  await assertPermissionIconCentered('Limitless settled')
  await screenshot('q-limitless')
  await screenshot('q-welcome')
  await evaluate(
    `window.dispatchEvent(new CustomEvent('notice',{detail:'Studio notice preview'}))`
  )
  await wait('document.querySelector(".toast")?.textContent.includes("Studio notice preview")')
  await screenshot('q-notice')
  assert.equal(await evaluate(input + '.title.includes("Limitless")'), true)
  await click('.modelLabel')
  await click('.modelRow[data-model="model-0"]')
  await wait('document.querySelector(".modelLabel").dataset.value === "model-0"')
  await wait(input + '.title.includes("Limitless needs an abliterated model")')
  // A manual switch in an unsaved draft does not grant the new model Full Access.
  await wait(input + '.getAttribute("aria-label") === "Permissions: Default"')
  await click('.modelLabel')
  await click('.modelRow[data-model="key-test"]')
  await wait('document.querySelector(".modelLabel").dataset.value === "key-test"')
  await click('.contextRingButton')
  await wait(mode + ' === "edit"')
  await delay(400)
  await mouse('mousePressed', limitlessPoint)
  await mouse('mouseReleased', limitlessPoint)
  await wait(mode + ' === "read"')
  await mouse('mousePressed', limitlessPoint)
  await mouse('mouseReleased', limitlessPoint)
  await wait(mode + ' === "edit"')
  await delay(400)
  await mouse('mousePressed', limitlessPoint)
  await wait(holding)
  await wait(mode + ' === "full"')
  await mouse('mouseReleased', limitlessPoint)
  await delay(400)
  await mouse('mousePressed', limitlessPoint)
  await wait(input + '.hasAttribute("data-limitless-holding")')
  await wait(input + '.getAttribute("aria-label") === "Permissions: Limitless"')
  await mouse('mouseReleased', limitlessPoint)
  await click('.modelLabel')
  await wait('!!document.querySelector(".modelPanel[data-open]")')
  await click('.modelRow[data-model="model-0"]')
  await wait('document.querySelector(".modelLabel").dataset.value === "model-0"')
  await wait(input + '.title.includes("Limitless needs an abliterated model")')
  // A manual switch in an unsaved draft does not grant the new model Full Access.
  await wait(input + '.getAttribute("aria-label") === "Permissions: Default"')
  // Let the model menu close and restore focus before starting the trusted hold.
  await delay(500)
  await mouse('mouseMoved', await buttonPosition())
  await mouse('mousePressed', await buttonPosition())
  await wait(holding)
  await wait(mode + ' === "full"')
  await mouse('mouseReleased', await buttonPosition())
  await delay(400)
  await mouse('mousePressed', await buttonPosition())
  await mouse('mouseReleased', await buttonPosition())
  await wait(mode + ' === "edit"')
  await mouse('mousePressed', await buttonPosition())
  await delay(2100)
  assert.equal(await evaluate(input + '.hasAttribute("data-limitless-holding")'), false)
  await mouse('mouseReleased', await buttonPosition())
  await click('.modelLabel')
  await click('.modelRow[data-model="key-test"]')
  await wait('document.querySelector(".modelLabel").dataset.value === "key-test"')
  await wait(input + '.getAttribute("aria-label") === "Permissions: Default"')
  await wait(mode + ' === "edit"')
  await click('.contextRingButton')
  await wait(mode + ' === "read"')
  await click('.contextRingButton')
  await wait(mode + ' === "edit"')
  await evaluate(input + '.focus()')
  const keyEvent = (type) =>
    cdp.sendCommand('Input.dispatchKeyEvent', {
      type,
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    })
  await keyEvent('keyDown')
  await wait(input + '.hasAttribute("data-holding")')
  if (process.env.STUDIO_TEST_PREVIEWS) {
    await delay(700)
    await screenshot('q-full-hold')
  }
  await wait(input + '.getAttribute("aria-label") === "Permissions: Full Access"')
  await keyEvent('keyUp')
  await wait('!' + permissionDisabled)
  console.log(
    'After keyboard Full Access hold:',
    await evaluate(`JSON.stringify({
      active: document.activeElement?.outerHTML?.slice(0, 160),
      ring: document.querySelector('.contextRingButton')?.outerHTML
    })`)
  )
  await wait('document.activeElement === ' + input)
  await wait(input + '.hasAttribute("data-limitless-hold")')
  const keyboardPermissionState = await evaluate(`JSON.stringify({
    active: {
      tag: document.activeElement?.tagName,
      id: document.activeElement?.id,
      label: document.activeElement?.getAttribute('aria-label')
    },
    ringAttributes: Object.fromEntries(
      Array.from(document.querySelector('.contextRingButton')?.attributes || [], attribute => [attribute.name, attribute.value])
    )
  })`)
  console.log('Before second keyboard Limitless hold:', keyboardPermissionState)
  await wait('document.activeElement === ' + input)
  assert.equal(await evaluate('document.activeElement === ' + input), true)
  await keyEvent('keyDown')
  await wait(input + '.hasAttribute("data-limitless-holding")')
  await wait(input + '.getAttribute("aria-label") === "Permissions: Limitless"')
  await keyEvent('keyUp')
  await wait('document.activeElement === ' + input)
  if (!reduced) {
    await wait(mark + '.dataset.limitless === "true"')
    await wait('document.querySelector(".chat")?.dataset.limitlessPhase === "settle"')
    await wait('Array.from(' + mark + '.children).every(dot => !dot.style.fill.includes("limitless-red"))')
  }
  if (process.env.STUDIO_TEST_PREVIEWS) {
    await screenshot('q-limitless')
    await screenshot('q-welcome')
  }
  stableComposerGeometry = await readComposerGeometry()
  await click('.contextRingButton')
  await wait(mode + ' === "edit"')
  if (!reduced) {
    await wait(
      'document.querySelector(".chat")?.dataset.limitlessDirection === "exit" && !document.querySelector(".chat")?.dataset.limitlessPhase'
    )
    assert.equal(await evaluate('document.querySelector(".contextRingButton")?.hasAttribute("data-limitless")'), false)
  }
  await assertStableComposerGeometry('Limitless off')
  const fullAccessPoint = await buttonPosition()
  await mouse('mouseMoved', fullAccessPoint)
  await mouse('mousePressed', fullAccessPoint)
  await wait(input + '.hasAttribute("data-holding")')
  await wait(input + '.getAttribute("aria-label") === "Permissions: Full Access"')
  await mouse('mouseReleased', fullAccessPoint)
  await wait(mode + ' === "full"')
  await listen(other)
  await listen(site)
  const url = 'http://127.0.0.1:' + site.address().port
  answers.unshift(
    { studio: 'browser', action: 'open', url, device: 'tablet' },
    { studio: 'run', argv: ['/usr/bin/touch', path.join(data, 'outside-project')] },
    'Full access test complete.'
  )
  await draft('Test the isolated page and create a temporary file.')
  // The first reply starts the coding engine, loads a browser and runs a command.
  const completion = await evaluate(`new Promise(resolve => {
    const stop = window.studio.listen(event => {
      if (event.method !== 'turn/completed') return
      stop()
      resolve({
        status: event.params.turn.status,
        error: event.params.turn.error?.message || event.params.turn.error
      })
    })
    document.querySelector('button[title="Send message"]').click()
  })`)
  assert.equal(completion.status, 'completed', JSON.stringify(completion))
  await wait(
    '!!document.querySelector(\'.conversation button[title="Send message"]\') && !!document.querySelector(".agentMsg")'
  )
  assert.ok(fs.existsSync(path.join(data, 'outside-project')))
  assert.ok(hits > 0, 'The browser should be able to contact the second origin.')
  await wait('document.querySelector(".liveState")?.textContent === "Live"')
  const local = main.contentView.children.find((v) => v.webContents?.getURL() === url + '/')
  assert.ok(local?.getVisible(), 'A local preview should remain beside the completed answer')
  assert.deepEqual(await local.webContents.executeJavaScript('[innerWidth, innerHeight]'), [768, 1024])
  hits = 0
  await local.webContents.executeJavaScript(
    `fetch("http://127.0.0.1:${other.address().port}/after").catch(() => {})`
  )
  assert.equal(hits, 0, 'Completion must discard Full Access browser permissions')
  assert.equal(BrowserWindow.getAllWindows().length, 1)
  await click('[title="Close website preview"]')
  assert.equal(await evaluate(mode), 'full')
  await wait('!!document.querySelector(".chatRow .accessMark")')
  // Access belongs to its chat, not the project-wide draft default.
  await click('button[title="New chat in fixture"]')
  await wait(mode + ' === "edit"')
  await click('.chatRow button.grow')
  await wait(mode + ' === "full"')
  const accessPoint = await buttonPosition()
  await mouse('mouseMoved', accessPoint)
  await mouse('mousePressed', accessPoint)
  await wait(input + '.hasAttribute("data-limitless-holding")')
  await wait(input + '.getAttribute("aria-label") === "Permissions: Limitless"')
  await mouse('mouseReleased', accessPoint)
  await click('button[title="New chat in fixture"]')
  await wait(mode + ' === "edit"')
  await click('.chatRow button.grow')
  await wait(input + '.getAttribute("aria-label") === "Permissions: Limitless"')
  await click('.contextRingButton')
  await wait(mode + ' === "edit"')
  await click('.contextRingButton')
  await wait(mode + ' === "read"')
  await click('button[title="New chat in fixture"]')
  await wait(mode + ' === "edit"')
  await click('.chatRow button.grow')
  await wait(mode + ' === "read"')
  await openPermissions()
  await click('.contextRingButton')
  await wait(mode + ' === "edit"')
  assert.equal(warnings.length, 0)
  assert.equal(
    await evaluate(permission + '.getAttribute("aria-label")'),
    'Permissions: Default'
  )
  const command = async (name) => {
    const message = 'document.querySelector(\'textarea[aria-label="Message"]\')'
    await wait(message + ' && !' + message + '.disabled && ' + message + '.getAttribute("aria-disabled") !== "true"')
    await evaluate(message + '.focus()')
    await draft('/' + name)
    await wait(message + '.value === ' + JSON.stringify('/' + name))
    await wait(
      'document.querySelector(\'.palette [aria-selected="true"] strong\')?.innerText === "/' + name + '"'
    )
    await click('.palette [aria-selected="true"]')
  }
  await command('effort')
  await wait(has('Reasoning Effort'))
  assert.deepEqual(
    await evaluate(
      'Array.from(document.querySelectorAll(".modal button.entry"), b => b.textContent.trim())'
    ),
    ['Default', 'None', 'Minimal', 'Low', 'Medium', 'High', 'Extra High', 'Max', 'Ultra', 'Persistent']
  )
  await click('.modal button.entry')
  await wait('!document.querySelector(".modal")')
  await command('auto-accept')
  await wait(has('Hold the context ring for 1.5 seconds'))
  await openPermissions()
  await evaluate(input + '.focus()')
  await cdp.sendCommand('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  })
  await wait(holding)
  await cdp.sendCommand('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    autoRepeat: true,
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  })
  await wait(holding)
  await wait(mode + ' === "full"')
  await cdp.sendCommand('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  })
  if (!reduced) {
    await wait('!!document.querySelector(".accessAnimation")')
    await wait('!document.querySelector(".accessAnimation")')
  }
  await command('plan')
  await wait(permissionDisabled + ' && ' + input + '.getAttribute("aria-disabled") === "true"')
  await command('build')
  await wait(mode + ' === "full"')
  await command('permissions')
  await wait(mode + ' === "edit"')
  assert.ok(!fs.existsSync(path.join(data, 'full-access-saved')))
  assert.equal(warnings.length, 0)
  console.log(
    'Passed Full Access holds, cancellation, no second prompt, browser isolation, command and revocation.'
  )
  await click('button[title="Add context"]')
  await wait(has('Computer use'))
  await evaluate(
    "[...document.querySelectorAll('.menu button')].find(b=>b.innerText.includes('Computer use')).click()"
  )
  await wait(has('Computer use'))
  await wait('!!document.querySelector(".selectedTags")')
  answers.push('The action was declined.')
  await draft('Test the approval flow')
  await click('button[title="Send message"]')
  await wait(has('Allow once'))
  await wait(
    'document.querySelector(".userMsg .messageMentions .messageMention")?.textContent.includes("Computer use")'
  )
  await click('.approval .button')
  await wait(has('The action was declined.'))
  await click('.selectedTags button[aria-label="Remove Computer use"]')
  await wait('!document.querySelector(".selectedTags")')
  await draft('@Team')
  await wait('!!document.querySelector(".paletteRows .appIcon img")?.naturalWidth')
  await click('.paletteRows .appIcon')
  await wait('!document.querySelector(".selectedTags")')
  answers.push('Mention context received.')
  await draft('Please review this @Team request')
  await click('button[title="Send message"]')
  await wait(
    `(() => {
      const message = Array.from(document.querySelectorAll(".userMsg")).at(-1)
      const chip = message?.querySelector(".messageMention")
      return chip?.parentElement === message &&
        chip.previousSibling?.textContent === "Please review this " &&
        chip.nextSibling?.textContent === " request" &&
        chip.textContent.includes("Team") &&
        !message.querySelector(".messageMentions") &&
        !message.textContent.includes("@Team")
    })()`
  )
  await screenshot('mention-chat')
  await wait(has('Mention context received.'))
  await evaluate(
    '[...document.querySelectorAll(".side nav button")].find(b => b.innerText.trim() === "Plugins").click()'
  )
  await click('.browsePlugins')
  await wait(has('Web browser'))
  await wait('!!document.querySelector(".pluginControls .filter input")')
  assert.equal(
    await evaluate('document.querySelectorAll(".pluginMarkets .tabs:not(.pluginViews)").length'),
    0
  )
  const searchPlugins = async (text) => {
    await evaluate(`{
      const input = document.querySelector('.pluginControls .filter input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }`)
  }
  // Renamed manual servers and Studio app sign-in remain separate choices.
  const teamIcon =
    'document.querySelector(\'.marketRow[data-connection="studio-team"] .connectorIcon img\')'
  await wait(teamIcon + '?.naturalWidth > 0')
  const teamLogo = await evaluate(teamIcon + '.src')
  assert.ok(teamLogo)
  const sources = [teamLogo]
  for (const name of Object.keys(providers)) {
    await searchPlugins(name)
    const card =
      'document.querySelector(' + JSON.stringify('.marketRow[data-provider="' + name + '"]') + ')'
    await wait(card + '?.querySelector(".connectorIcon img")?.naturalWidth > 0')
    const source = await evaluate(card + '.querySelector(".connectorIcon img").src')
    if (name === 'Slack') assert.equal(source, teamLogo)
    sources.push(source)
    if (Object.hasOwn(publicTools, name)) {
      assert.equal(await evaluate(card + '.querySelector(".quickAction").innerText'), 'Use in chat')
      assert.equal(
        await evaluate(card + '.querySelector(".connectorMeta").innerText'),
        'Installed · ' + publicTools[name].length + ' tools'
      )
      assert.ok(await evaluate('!' + card + '.querySelector(".appConnect")'))
      continue
    }
    const button = card + '.querySelector(".appConnect")'
    assert.ok(await evaluate(button + '.getClientRects().length'))
    await evaluate(card + '.querySelector(".pluginIdentity").click()')
    await wait(card + '.classList.contains("isOpen")')
    assert.ok(
      await evaluate(
        button +
          '.innerText==="Connect" && ' +
          button +
          '.previousElementSibling.innerText==="MCP" && getComputedStyle(' +
          button +
          ').backgroundColor==="rgb(255, 255, 255)"'
      )
    )
  }
  assert.equal(sources.length, Object.keys(providers).length + 1)
  assert.equal(new Set(sources).size, Object.keys(providers).length)
  await searchPlugins('Airtable')
  await wait('!!document.querySelector(\'.marketRow[data-provider="Airtable"] .appConnect\')')
  await evaluate(
    `document.querySelector('.marketRow[data-provider="Airtable"] .pluginIdentity[aria-expanded="false"]')?.click()`
  )
  await wait(
    `document.querySelector('.marketRow[data-provider="Airtable"].isOpen .appConnect')?.previousElementSibling.getClientRects().length`
  )
  await evaluate(
    'document.querySelector(\'.marketRow[data-provider="Airtable"] .appConnect\').previousElementSibling.click()'
  )
  await wait(has('Provider MCP URL'))
  await click('button[title="Close"]')
  const clicked = []
  Connections.prototype.link = async function (name, signal) {
    clicked.push(name)
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    throw Error('Cancelled')
  }
  await click('.marketRow[data-provider="Airtable"] .appConnect')
  await wait(has('Finish signing in to Airtable in your browser'))
  await delay(100)
  assert.deepEqual(clicked, ['Airtable'])
  await click('.appLink button:not(.primary)')
  await wait('!document.querySelector(".appLink")')
  Connections.prototype.link = originalLink
  const artwork = new URL('./connectors/', main.webContents.getURL()).href
  assert.ok(sources.every((src) => src.startsWith('data:image/svg+xml') || src.startsWith(artwork)))
  console.log('Passed offline logos for the app catalog, renamed connection, picker and chat chip.')
  await searchPlugins('Code review')
  await wait(has('Code review'))
  await click('.marketRow[data-instruction="review"] .instructionDetail')
  await wait(has('Review the changed code'))
  await wait(has('Uninstall'))
  await click('button[title="Close"]')
  await searchPlugins('')
  await click('.pluginViews button:last-child')
  const pluginImages = 'Array.from(document.querySelectorAll(".marketRow .connectorIcon img"))'
  await wait(pluginImages + '.length > 0 && ' + pluginImages + '.every(i => i.naturalWidth > 0)')
  await click('.marketRow[data-instruction="t3-t3-workflows"] .instructionDetail')
  await wait(has('dependency-report'))
  const shell = require('electron').shell
  const originalExternal = shell.openExternal
  const opened = []
  shell.openExternal = async (url) => {
    opened.push(url)
  }
  try {
    await click('.pluginSite')
    await delay(100)
    assert.deepEqual(opened, ['https://t3.codes/'])
  } finally {
    shell.openExternal = originalExternal
  }
  await wait(has('Uninstall'))
  dialog.showMessageBox = async (_window, options) => {
    assert.match(options.message, /^(Uninstall|Install) T3 workflows\?$/)
    return { response: 1 }
  }
  await click('.modal .footer .danger')
  await wait('!document.querySelector(".modal")')
  // Uninstalled guides sort behind installed ones and can move off the first page.
  await searchPlugins('T3 workflows')
  await wait(
    `document.querySelector('.marketRow[data-instruction="t3-t3-workflows"] .instructionDetail')?.innerText === 'View'`
  )
  await click('.marketRow[data-instruction="t3-t3-workflows"] .instructionDetail')
  await click('.modal .footer .primary')
  await wait('!document.querySelector(".modal")')
  await wait(
    `document.querySelector('.marketRow[data-instruction="t3-t3-workflows"] .instructionDetail')?.innerText === 'Manage'`
  )
  console.log('Passed preinstalled apps and guides, source filter, publisher link and reinstallation.')
  await click('.bottomnav button')
  await wait(has('Computer use'))
  await wait(has('Personalization'))
  const settingsLogos = 'document.querySelectorAll(".accountModels .appIcon img")'
  await wait(settingsLogos + '.length === ' + modelLogos.length)
  assert.deepEqual(await evaluate('Array.from(' + settingsLogos + ', img => img.src)'), modelLogos)
  await click('[data-section="computer"]')
  await wait(has('Screen Recording'))
  await wait(has('Accessibility'))
  await click('[data-section="appearance"]')
  await click('.swatches button[title=Sky]')
  await wait('document.documentElement.dataset.custom==="true"')
  await click('button[title="Reset background"]')
  await wait('!document.documentElement.dataset.custom')
  await click('[data-section="connections"]')
  await wait(has('MCP servers'))
  await evaluate(
    "[...document.querySelectorAll('button')].find(b=>b.innerText.includes('MCP servers')).click()"
  )
  await wait(has('Add server'))
  await click('.pageHead .primary')
  await wait(has('Provider MCP URL'))
  await click('.modal input[type=checkbox]')
  await wait(has('1Password Field'))
  await wait(
    'document.querySelector("input[name=opRef]").required && !document.querySelector("input[name=token]")'
  )
  await click('.modal input[type=checkbox]')
  await wait('!!document.querySelector("input[name=token]")')
  assert.deepEqual(errors, [])
  console.log('Passed Studio startup, composer, decline, plugins, settings and MCP form.')
  const signal = new AbortController().signal
  const run = (action, op = {}) => browsers.run('test', { action, ...op }, signal).then(JSON.parse)
  const page = await run('open', { url, device: 'phone' })
  assert.equal(page.viewport[0], 390)
  assert.ok(page.console.includes('fixture undefined undefined'))
  assert.equal(page.controls.length, 2)
  await assert.rejects(run('fill', { selector: '#secret', text: 'blocked' }))
  await assert.rejects(run('key', { selector: '#secret', key: 'Enter' }))
  await run('fill', { selector: '#field', text: 'Edited' })
  assert.match((await run('key', { selector: '#field', key: 'Enter' })).text, /Enter/)
  assert.match((await run('click', { selector: '#submit' })).text, /Edited/)
  assert.equal((await run('resize', { device: 'desktop' })).viewport[0], 1280)
  await assert.rejects(browsers.run('other', { action: 'inspect' }, signal), /Open a local/)
  await browsers.run('test', { action: 'close' }, signal)
  assert.equal(hits, 0)
  assert.equal(browsers.windows.size, 0)
  assert.equal(BrowserWindow.getAllWindows().length, 1)
  if (process.env.STUDIO_TEST_PREVIEWS) {
    await evaluate('document.querySelector(".modal [title=\\"Close\\"]")?.click()')
    await wait('!document.querySelector(".modal")')
    main.webContents.send('studio:event', { method: 'chat/new', params: {} })
    await wait('!!document.querySelector(\'textarea[aria-label="Message"]\')')
    answers.splice(0, answers.length, '## Final response\n\n**Rendered Markdown**')
    const liveResponseHeld = holdNextMessageResponse()
    await draft('Check live Markdown rendering.')
    await click('button[title="Send message"]')
    await liveResponseHeld
    const liveChatId = await evaluate(
      'window.studio.call("library").then(data => data.chats.find(chat => chat.project === data.current)?.id)'
    )
    assert.ok(liveChatId)
    main.webContents.send('studio:event', {
      method: 'item/started',
      params: {
        threadId: liveChatId,
        item: { id: 'desktop-live-markdown', type: 'agentMessage', text: '', messageID: 'live-markdown' },
      },
    })
    main.webContents.send('studio:event', {
      method: 'item/agentMessage/delta',
      params: {
        threadId: liveChatId,
        itemId: 'desktop-live-markdown',
        delta: '## Live Markdown\n\n**Bold** text is still rendered.\n\n- one\n- two',
      },
    })
    await wait('document.querySelector(".agentMsg.live strong")?.textContent === "Bold"')
    await wait('document.querySelectorAll(".agentMsg.live li").length === 2')
    await screenshot('s23-live-markdown')
    releaseMessageResponse?.()
    await wait('!document.querySelector(".agentMsg.live")')
    await wait('Array.from(document.querySelectorAll(".crewList .agentRow")).some(row => row.textContent.includes("Auto"))')
    await screenshot('s21-bots-list', '.crewList', 420, 220)
    await click('.crewList [title="New bot"]')
    await wait('!!document.querySelector(".botTemplates")')
    await screenshot('s21-bot-templates', '.botTemplates', 560, 620)
    await click('.botTemplate:nth-child(2)')
    await wait('!!document.querySelector(".botRuleChoices")')
    await evaluate('document.querySelector(".botRuleChoices").scrollIntoView({ block: "center" })')
    await screenshot('s21-bot-form', '.botRuleChoices', 560, 620)
    await click('.modal [title="Close"]')
    const scout = await evaluate(
      "window.studio.call('crewCreate', { name: 'Scout', model: 'key-test' })"
    )
    const builder = await evaluate(
      "window.studio.call('crewCreate', { name: 'Builder', model: 'key-test' })"
    )
    await evaluate("window.studio.call('crewCreate', { name: 'Guide', model: 'key-test' })")
    await wait('document.querySelectorAll(".crewList .agentRow").length >= 4')
    await setTheme('light')
    assertCanvasPixels(await canvasMetrics('sidebar rest'), 'sidebar rest')
    await screenshot('bot-ui-sidebar-rest', '.crewList')
    const sidebarPoint = await evaluate(`(() => {
      const canvas = [...document.querySelectorAll('.crewList .agentRow canvas.botAvatar')]
        .find(element => element.closest('.agentRow')?.textContent.includes('Scout'))
      const rect = canvas.getBoundingClientRect()
      return { x: rect.left + rect.width * 0.72, y: rect.top + rect.height * 0.5 }
    })()`)
    const sidebarPixelsBeforeHover = await canvasPixels('Scout')
    main.webContents.sendInputEvent({ type: 'mouseMove', ...sidebarPoint })
    await screenshot('bot-ui-hover-none', '.crewList', undefined, undefined, 180)
    assert.equal(await canvasPixels('Scout'), sidebarPixelsBeforeHover, 'hover changed the bot canvas')
    assertCanvasPixels(await canvasMetrics('sidebar hover'), 'sidebar hover')
    main.webContents.sendInputEvent({
      type: 'mouseDown',
      button: 'left',
      clickCount: 1,
      ...sidebarPoint,
    })
    await screenshot('bot-ui-sidebar-ripple', '.crewList', undefined, undefined, 150)
    assertCanvasPixels(await canvasMetrics('sidebar ripple'), 'sidebar ripple')
    main.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...sidebarPoint })
    main.webContents.sendInputEvent({ type: 'mouseMove', x: 20, y: 20 })
    assertCanvasPixels(await canvasMetrics('sidebar leave'), 'sidebar leave')
    await wait('!!document.querySelector(".welcome canvas.botAvatar")')
    const earlyHomePoint = await evaluate(`(() => {
      const rect = document.querySelector('.welcome canvas.botAvatar').getBoundingClientRect()
      return { x: rect.left + rect.width * 0.72, y: rect.top + rect.height * 0.4 }
    })()`)
    main.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...earlyHomePoint })
    await delay(100)
    assertCanvasPixels(await canvasMetrics('intro click'), 'intro click')
    main.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...earlyHomePoint })
    main.webContents.sendInputEvent({ type: 'mouseMove', x: 20, y: 20 })
    await setTheme('light')
    await evaluate(`(async () => {
      const rows = [...document.querySelectorAll('.crewList .folder')]
      const source = rows.find(row => row.textContent.includes('Scout'))
      const target = rows.find(row => row.textContent.includes('Builder'))
      window.__botDrag = new DataTransfer()
      source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.__botDrag }))
      await new Promise(requestAnimationFrame)
      const bounds = target.getBoundingClientRect()
      target.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: window.__botDrag, clientY: bounds.bottom - 1
      }))
      await new Promise(requestAnimationFrame)
      return target.classList.contains('drop-after')
    })()`)
    await wait('document.querySelector(".crewList .folder.drop-after")?.textContent.includes("Builder")')
    await wait(`(() => {
      const canvas = document.querySelector('.welcome canvas.botAvatar')
      if (!canvas) return true
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      let opaque = 0
      for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) opaque++
      return opaque > 1000
    })()`)
    assertCanvasPixels(await canvasMetrics('sidebar drag'), 'sidebar drag')
    await screenshot('bot-ui-sidebar-drag', '.crewList', undefined, undefined, 0)
    await screenshot('s23-bot-reorder-light')
    await setTheme('dark')
    await screenshot('s23-bot-reorder-dark')
    await evaluate(`(() => {
      const target = [...document.querySelectorAll('.crewList .folder')]
        .find(row => row.textContent.includes('Builder'))
      const source = [...document.querySelectorAll('.crewList .folder')]
        .find(row => row.textContent.includes('Scout'))
      target.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: window.__botDrag
      }))
      source.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: window.__botDrag }))
      delete window.__botDrag
    })()`)
    await wait(`(() => {
      const names = [...document.querySelectorAll('.crewList .agentRow')].map(row => row.textContent)
      return names.indexOf('Scout') > names.indexOf('Builder')
    })()`)
    await setTheme('light')
    await evaluate(
      'Array.from(document.querySelectorAll(".agentRow")).find(row => row.textContent.includes("Scout")).click()'
    )
    await wait('!!document.querySelector(\'textarea[aria-label="Message"]\')')
    await wait('!!document.querySelector(".welcome canvas.botAvatar")')
    assert.equal(await evaluate('document.querySelector(".welcome .botNameGlass")'), null)
    assert.equal(await evaluate('document.querySelector(".welcome h1")'), null)
    await wait(`(() => {
      const canvas = document.querySelector('.welcome canvas.botAvatar')
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      let opaque = 0
      for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) opaque++
      return opaque > 1000
    })()`)
    assertCanvasPixels(await canvasMetrics('home rest'), 'home rest')
    const homePoint = await evaluate(`(() => {
      const canvas = document.querySelector('.welcome canvas.botAvatar')
      const rect = canvas.getBoundingClientRect()
      return { x: rect.left + rect.width * 0.72, y: rect.top + rect.height * 0.4 }
    })()`)
    main.webContents.sendInputEvent({ type: 'mouseMove', ...homePoint })
    await delay(180)
    assertCanvasPixels(await canvasMetrics('home hover'), 'home hover')
    const ripplePoint = await evaluate(`(() => {
      const canvas = document.querySelector('.welcome canvas.botAvatar')
      const rect = canvas.getBoundingClientRect()
      return { x: rect.left + rect.width * 0.42, y: rect.top + rect.height * 0.52 }
    })()`)
    main.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...ripplePoint })
    await screenshot('bot-ui-mid-ripple', undefined, undefined, undefined, 250)
    assertCanvasPixels(await canvasMetrics('home ripple'), 'home ripple')
    main.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...ripplePoint })
    main.webContents.sendInputEvent({ type: 'mouseMove', x: 20, y: 20 })
    await delay(180)
    assertCanvasPixels(await canvasMetrics('home leave'), 'home leave')
    await screenshot('s23-bot-home-light')
    await screenshot('bot-ui-home-light')
    await setTheme('dark')
    await screenshot('s23-bot-home-dark')
    await screenshot('bot-ui-home-dark')
    await setTheme('light')
    await wait('document.querySelector(\'textarea[aria-label="Message"]\')?.placeholder === "Message Scout"')
    const botMarkdown =
      '**A finished reply**\n\n- one item\n- another item\n\n| Column | Value |\n| --- | --- |\n| Markdown | rendered |'
    answers.splice(0, answers.length, botMarkdown)
    await draft('Please reply with Markdown.')
    await screenshot('imessage-composer')
    await click('button[title="Send message"]')
    await wait('!!document.querySelector(".botReplyBubble table")')
    await wait('!!document.querySelector(".botReplyRow .messageInteractions")')
    assert.ok(await evaluate('document.querySelector(".botReplyBubble strong")?.textContent === "A finished reply"'))
    assert.equal(
      await evaluate('getComputedStyle(document.querySelector(".botUserBubble"), "::after").content !== "none"'),
      true
    )
    assert.equal(
      await evaluate('getComputedStyle(document.querySelector(".botReplyBubble"), "::after").content !== "none"'),
      true
    )
    const clipboard = require('electron').clipboard
    const replyPoint = await evaluate(`(() => {
      const rect = document.querySelector('.botReplyBubble').getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`)
    main.webContents.sendInputEvent({ type: 'mouseMove', ...replyPoint })
    await wait('getComputedStyle(document.querySelector(".botReplyRow .tapbackPill")).opacity === "1"')
    await screenshot('imessage-tapback')
    await pointerClick('.botReplyRow .tapbackPill button[title="Copy message"]')
    await wait('document.querySelector(".botReplyRow .tapbackCopy")?.title === "Copied message"')
    for (let attempt = 0; attempt < 80; attempt++) {
      if ((await clipboard.readText()) === botMarkdown) break
      await delay(50)
    }
    assert.equal(await clipboard.readText(), botMarkdown)
    const userPoint = await evaluate(`(() => {
      const rect = document.querySelector('.botUserBubble').getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`)
    main.webContents.sendInputEvent({ type: 'mouseMove', ...userPoint })
    await wait('getComputedStyle(document.querySelector(".botUserMessage .tapbackPill")).opacity === "1"')
    await click('.botUserMessage .tapbackPill button[title="Copy message"]')
    await wait('document.querySelector(".botUserMessage .tapbackCopy")?.title === "Copied message"')
    for (let attempt = 0; attempt < 80; attempt++) {
      if ((await clipboard.readText()) === 'Please reply with Markdown.') break
      await delay(50)
    }
    assert.equal(await clipboard.readText(), 'Please reply with Markdown.')
    main.webContents.sendInputEvent({ type: 'mouseMove', ...replyPoint })
    await wait('getComputedStyle(document.querySelector(".botReplyRow .tapbackPill")).opacity === "1"')
    await setTheme('light')
    await wait('document.documentElement.dataset.theme === "light"')
    await screenshot('s23-bubbles-light')
    await click('.botReplyRow .tapbackPill [aria-label="React with 👍"]')
    await wait('!!document.querySelector(".botReplyRow .messageReactionBadge[aria-label=\\"Remove 👍 reaction\\"]")')
    await screenshot('s23-reactions-light')
    assert.equal(await evaluate('document.body.innerText.includes("setOpen is not defined")'), false)
    await click('.botReplyRow .messageReactionBadge[aria-label="Remove 👍 reaction"]')
    await wait('!document.querySelector(".botReplyRow .messageReactionBadge[aria-label=\\"Remove 👍 reaction\\"]")')
    await screenshot('s23-bot-chat-chrome-light')
    answers.splice(
      0,
      answers.length,
      '**The second reply**\n\nThis one arrives after typing.\n\n' +
        'A scrollable Studio conversation keeps its floating bot presence visible.\n\n'.repeat(18)
    )
    const botResponseHeld = holdNextMessageResponse()
    await draft('Please show the typing indicator.')
    await click('button[title="Send message"]')
    await botResponseHeld
    await wait('!!document.querySelector(".botTypingBubble .typingDots")')
    await wait('document.querySelector(".botTypingRow")?.getAttribute("aria-label") === "Scout is typing"')
    await screenshot('imessage-typing')
    await screenshot('s23-bot-live-light')
    await setTheme('dark')
    await screenshot('s23-bubbles-dark')
    await screenshot('s23-bot-live-dark')
    await screenshot('s23-reactions-dark')
    await screenshot('s23-bot-chat-chrome-dark')
    releaseMessageResponse?.()
    await wait('document.querySelectorAll(".botReplyBubble").length >= 2')
    await evaluate(`(() => {
      const messages = document.querySelector('.messages')
      messages.scrollTop = 100
    })()`)
    await wait('document.querySelector(".messages").scrollTop >= 60')
    assertCanvasPixels(await canvasMetrics('chat rest'), 'chat rest')
    assert.equal(await evaluate('!!document.querySelector(".botPresence .botNameGlass")'), true)
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".botPresence")).position'), 'sticky')
    assert.equal(
      await evaluate(
        'Math.round(document.querySelector(".botPresence").getBoundingClientRect().top - document.querySelector(".messages").getBoundingClientRect().top)'
      ),
      0
    )
    await setTheme('light')
    await screenshot('imessage-chat-light')
    await screenshot('bot-ui-ongoing-light')
    await setTheme('dark')
    await screenshot('imessage-chat-dark')
    await screenshot('bot-ui-ongoing-dark')
    const presencePoint = await evaluate(`(() => {
      const canvas = document.querySelector('.botPresenceFace canvas.botAvatar')
      const rect = canvas.getBoundingClientRect()
      return { x: rect.left + rect.width * 0.72, y: rect.top + rect.height * 0.4 }
    })()`)
    main.webContents.sendInputEvent({ type: 'mouseMove', ...presencePoint })
    await delay(180)
    assertCanvasPixels(await canvasMetrics('chat hover'), 'chat hover')
    main.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...presencePoint })
    await delay(150)
    assertCanvasPixels(await canvasMetrics('chat ripple'), 'chat ripple')
    main.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...presencePoint })
    main.webContents.sendInputEvent({ type: 'mouseMove', x: 20, y: 20 })
    await delay(180)
    assertCanvasPixels(await canvasMetrics('chat leave'), 'chat leave')
    await setTheme('light')
    answers.splice(
      0,
      answers.length,
      {
        studio: 'message',
        id: builder.id,
        text: 'Please review the latest activity and send a short update.',
      },
      'Scout asked Builder for an update.',
      'Builder is reviewing the latest activity.',
      'Scout received the update.',
    )
    holdCrewMessage = true
    await draft('Ask Builder to review the latest activity and send a short update.')
    await click('button[title="Send message"]')
    await crewMessageHeld
    await wait('!!document.querySelector(".crewList [title=\\"Bot activity\\"]")')
    assertCanvasPixels(await canvasMetrics('sidebar working'), 'sidebar working')
    await screenshot('bot-ui-sidebar-working', '.crewList', undefined, undefined, 0)
    await click('.crewList [title="Bot activity"]')
    await wait(
      'document.querySelector(".crewMessage")?.textContent.includes("Scout") && document.querySelector(".crewMessage")?.textContent.includes("Builder")'
    )
    await wait('!!document.querySelector(\'.crewCard[aria-label="Builder"] .crewState.working\')')
    const workingExpression = await evaluate(
      'document.querySelector(\'.crewCard[aria-label="Builder"] canvas.botAvatar\')?.dataset.expression'
    )
    await screenshot('s21-bot-crew-working', '.crewCard[aria-label="Builder"]', 520, 210, 0)
    await wait('document.querySelector(\'.crewCard[aria-label="Scout"] .crewState\')?.textContent === "Done"')
    const scoutActivity = await evaluate(`({
      step: document.querySelector('.crewCard[aria-label="Scout"] .crewCurrent')?.textContent.trim(),
      elapsed: document.querySelector('.crewCard[aria-label="Scout"] small')?.textContent.trim(),
    })`)
    assert.equal(scoutActivity.step, 'Sent a message')
    assert.notEqual(scoutActivity.elapsed, '0s')
    releaseCrewMessage?.()
    await wait('document.querySelector(\'.crewCard[aria-label="Builder"] .crewState\')?.textContent === "Done"')
    await wait(
      'document.querySelector(\'.crewCard[aria-label="Builder"] canvas.botAvatar\')?.dataset.expression === "done"'
    )
    const doneExpression = await evaluate(
      'document.querySelector(\'.crewCard[aria-label="Builder"] canvas.botAvatar\')?.dataset.expression'
    )
    assert.notEqual(workingExpression, doneExpression)
    await screenshot('s21-bot-crew-done', '.crewCard[aria-label="Builder"]', 520, 210, 0)
    await evaluate("window.studio.call('codexCloudPreview')")
    await wait('!!document.querySelector(".codexCloudCard")')
    await wait('Array.from(document.querySelectorAll(".side nav button")).some(button => button.innerText.trim() === "Cloud computer")')
    assert.equal(await evaluate('!!document.querySelector(".codexCloudCard button")'), true)
    assert.equal(
      await evaluate(
        'Array.from(document.querySelectorAll(".codexCloudCard button")).some(button => button.textContent.includes("Open in ChatGPT"))'
      ),
      false
    )
    await evaluate('document.querySelector(".codexCloudCard").scrollIntoView({ block: "center", inline: "center" })')
    await screenshot('cc-card', '.codexCloudCard', 440, 240)
    holdCrewMessage = false
    await click('.modal [title="Close"]')
    await evaluate('Array.from(document.querySelectorAll(".side nav button")).find(button => button.innerText.trim() === "Cloud computer").click()')
    await wait('!!document.querySelector(".cloudComputerPage .cloudRun")')
    assert.equal(await evaluate('document.querySelector(".cloudComputerPage .cloudStatus")?.textContent.trim()'), 'Running')
    assert.equal(
      await evaluate('document.querySelector(".cloudSetup p")?.textContent.trim()'),
      'Add a GitHub origin to this project and set up its repository in Codex.'
    )
    assert.equal(
      await evaluate('document.querySelector(".cloudSetup")?.textContent.includes("https://chatgpt.com/codex/settings/environments")'),
      false
    )
    const cloudLayout = await evaluate(`(() => {
      const setup = document.querySelector('.cloudSetup').getBoundingClientRect()
      const runs = document.querySelector('.cloudRuns').getBoundingClientRect()
      return { left: Math.abs(setup.left - runs.left), width: Math.abs(setup.width - runs.width) }
    })()`)
    assert.ok(cloudLayout.left < 1, `Cloud computer setup and runs left edges differ by ${cloudLayout.left}px`)
    assert.ok(cloudLayout.width < 1, `Cloud computer setup and runs widths differ by ${cloudLayout.width}px`)
    await setTheme('light')
    await wait('document.documentElement.dataset.theme === "light"')
    await screenshot('s21-cloud-light')
    await screenshot('s23-cloud-setup-light')
    await setTheme('dark')
    await wait('document.documentElement.dataset.theme === "dark"')
    await screenshot('s21-cloud-dark')
    await screenshot('s23-cloud-setup-dark')
    await setTheme('system')
    nativeTheme.themeSource = 'dark'
    await wait('document.documentElement.dataset.theme === "system"')
    await screenshot('q-activity')
  }
  if (process.env.STUDIO_TEST_ACCOUNT_WORKSPACE) {
    await wait(
      'Array.from(document.querySelectorAll("button")).some(button => button.textContent.trim() === "Account chats")'
    )
    await evaluate(
      'Array.from(document.querySelectorAll("button")).find(button => button.textContent.trim() === "Account chats").click()'
    )
    await wait('!!document.querySelector(".accountWorkspace")')
    await wait('document.querySelector(".accountWorkspace")?.textContent.includes("Project kickoff")')
    await screenshot('s21-bot-account-avatars', '.accountWorkspace', 880, 620)
    await evaluate(`(() => {
      const project = document.querySelector('.accountWorkspace aside select[aria-label="Project"]')
      project.value = 'shared-project'
      project.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await wait(
      'document.querySelector(\'.accountWorkspace aside select[aria-label="Project"]\')?.value === "shared-project"'
    )
    await wait('document.querySelector(".accountWorkspace")?.textContent.includes("Scout")')
    await evaluate(
      'Array.from(document.querySelectorAll(".accountWorkspace aside button")).find(button => button.textContent.trim() === "Project kickoff").click()'
    )
    await wait(
      'document.querySelector(".accountMessages")?.textContent.includes("A shared conversation for the team.")'
    )
    await screenshot('q-merge-sidebar')
    console.log('Passed account workspace sidebar and shared conversation.')
  }
  console.log('Passed local browser isolation, phone and desktop sizes, fill, click and close.')
}

if (process.env.STUDIO_TEST_ACCOUNT_WORKSPACE) {
  const { AccountSync } = require(path.join(source, 'main/account-sync.cjs'))
  const { AccountWorkspace } = require(path.join(source, 'main/account-workspace.cjs'))
  AccountSync.prototype.status = function () {
    return {
      saved: true,
      hasKeys: true,
      state: this.state,
      needsSignIn: false,
      profile: { workspace: 'fixture-workspace' },
    }
  }
  AccountWorkspace.prototype.action = async (owner, body) => {
    assert.equal(owner, 'fixture-workspace')
    if (body.op === 'list') {
      return {
        records: [
          { id: 'shared-project', kind: 'project', title: 'Launch plan' },
          { id: 'shared-chat', kind: 'chat', title: 'Project kickoff', project: 'shared-project', version: 1 },
          { id: 'shared-agent', kind: 'agent', title: 'Scout', project: 'shared-project', version: 1 },
        ],
        models: [{ model: fakeModel.model, label: fakeModel.label, source: 'fixture-source' }],
        computers: [{ id: 'studio-mac', name: 'Studio Mac', online: true }],
      }
    }
    if (body.op === 'read' && body.id === 'shared-chat') {
      return {
        id: 'shared-chat',
        title: 'Project kickoff',
        model: fakeModel.model,
        source: 'fixture-source',
        version: 1,
        items: [{ id: 'shared-message', type: 'assistant', text: 'A shared conversation for the team.' }],
      }
    }
    throw Error('Unexpected account workspace action: ' + body.op)
  }
}

require(path.join(source, 'main/index.cjs'))
test()
  .then(
    () => 0,
    (e) => {
      console.error(e)
      return 1
    }
  )
  .then((code) => {
    browsers.closeAll()
    site.close()
    other.close()
    app.exit(code)
  })
