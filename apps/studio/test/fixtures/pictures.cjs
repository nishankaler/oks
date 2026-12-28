const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')

const art = '<svg viewBox="0 0 400 300"><circle cx="200" cy="150" r="80" fill="orange"/></svg>'
const page = '<!doctype html><meta charset="UTF-8"><style>body{background:#123456}</style>' + art
function seed(dir, chat) {
  const media = randomUUID() + '.png'
  fs.mkdirSync(path.join(dir, 'media'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'media', media),
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==',
    'base64'
  )
  const saved = (name, text) => ({
    type: 'commandExecution',
    id: randomUUID(),
    operation: 'artifact',
    status: 'completed',
    artifact: { title: 'Artwork', files: [{ name, text }] },
  })
  const items = [
    { type: 'userMessage', id: randomUUID(), content: [{ type: 'text', text: 'Make a picture' }] },
    {
      type: 'commandExecution',
      id: randomUUID(),
      operation: 'artifact',
      command: 'artifact list',
      status: 'completed',
    },
    { type: 'commandExecution', id: randomUUID(), operation: 'generate', media, status: 'completed' },
    saved('note.html', '<p>Report</p>' + art),
    saved('widget.html', '<script>window.widgetRan = true</script>' + art),
    saved('original.svg', art),
    {
      type: 'commandExecution',
      id: randomUUID(),
      operation: 'shell',
      status: 'failed',
      command: 'shell · which -a sample',
      aggregatedOutput: 'sample not found',
      exit: 1,
    },
    saved('picture.html', page),
    { type: 'agentMessage', id: randomUUID(), text: 'Here is the picture.' },
  ]
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'sessions', chat + '.json'),
    JSON.stringify([{ id: randomUUID(), status: 'completed', items }])
  )
}

async function check({ dir, win, run, wait }) {
  const picture = 'document.querySelectorAll(\'.chatPicture img[alt="Artwork"]\')[1]'
  await run('document.querySelector(\'.chatRow [aria-label="hi"]\').click()')
  await wait(picture + '?.naturalWidth > 0')
  await run('document.querySelector(".messages").scrollTop=0')
  await wait('document.querySelector(\'.chatPicture img[alt="Generated image"]\')?.naturalWidth === 1')
  assert.equal(await run('document.querySelectorAll(".chatPicture").length'), 3)
  assert.equal(await run('document.querySelectorAll(".artifactFile").length'), 2)
  assert.equal(await run('!!window.widgetRan'), false)
  assert.doesNotMatch(await run('document.body.innerText'), /which -a|sample not found|<svg/)
  assert.equal(await run('document.querySelector(".activityToggle").innerText'), '2 steps')
  assert.equal(await run('!!document.querySelector(".commandActivity")'), false)
  assert.match(await run('document.querySelector(".messages").innerText'), /Here is the picture\./)
  await run('document.querySelector(".activityToggle").click()')
  await wait('document.querySelector(".activitySteps .commandActivity")')
  await run('document.querySelector(".commandActivity summary").click()')
  await wait('document.querySelector(".commandDetails")?.innerText.includes("sample not found")')
  assert.match(await run('document.querySelector(".commandDetails").innerText'), /which -a sample/)
  await run('document.querySelector(".commandActivity summary").click()')
  await wait('!document.querySelector(".commandDetails")')
  await run('document.querySelector(".activityToggle").click()')
  await wait('!document.querySelector(".commandActivity")')
  win.setSize(520, 720)
  await wait('innerWidth === 520')
  await run(picture + '.scrollIntoView({block: "center"})')
  assert.ok(await run('document.querySelector(".chatPicture").clientWidth > 140'))
  assert.ok(
    await run(
      'document.querySelector(".messages").scrollWidth <= document.querySelector(".messages").clientWidth'
    )
  )
  if (process.env.STUDIO_SHOTS) {
    await delay(200)
    const shot = await win.webContents.capturePage()
    fs.writeFileSync(path.join(process.env.STUDIO_SHOTS, 'Picture.png'), shot.toPNG())
  }
  await run(picture + '.click()')
  await wait('document.querySelector(".pictureViewer img")?.naturalWidth > 0')
  assert.equal(await run('!!document.querySelector(".outputViewer pre")'), false)
  const file = path.join(dir, 'export.png')
  const saved = Promise.withResolvers()
  win.webContents.session.once('will-download', (_, item) => {
    item.setSavePath(file)
    item.once('done', (_, state) => saved.resolve(state))
  })
  await win.webContents.executeJavaScript('document.querySelector(".pictureViewer .primary").click()', true)
  assert.equal(await saved.promise, 'completed')
  const png = fs.readFileSync(file)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), 2048)
  await run('document.querySelector(".pictureViewer button").click()')
  await wait('document.querySelector(".outputViewer pre")?.textContent.includes("<svg")')
  await run('document.querySelector(".outputActions button").click()')
  await wait('!!document.querySelector(".pictureViewer img")')
  await run('document.querySelector(\'.modal [title="Close"]\').click()')
  console.log('Passed saved image previews, file fallback, PNG download and collapsed failed commands.')
}

module.exports = { seed, check }
