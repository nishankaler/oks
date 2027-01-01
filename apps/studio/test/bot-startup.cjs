// A bot can have Full Access without the per-conversation grant of an ordinary chat.
const { app, dialog } = require('./fixtures/electron.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { once } = require('node:events')
const source = process.env.STUDIO_TEST_ASAR || path.resolve(__dirname, '..')
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-bot-start-')))
process.env.STUDIO_DATA_DIR = dir
process.env.HOME = dir
const { Library } = require(path.join(source, 'main/library.cjs'))
const { Crew } = require(path.join(source, 'main/crew.cjs'))
const { Vault } = require(path.join(source, 'main/openkey.cjs'))
Vault.prototype.list = () => [{ id: 'fixture', model: 'studio-test', label: 'Test' }]
const library = new Library(dir)
const crew = new Crew(dir, { library, emit() {}, vault: { list: Vault.prototype.list } })
const bot = crew.create({ name: 'Fixture bot', model: 'fixture' })
crew.update(bot.id, { full: true })
library.data.current = bot.project
library.save()
global.fetch = async () => { throw Error('Offline fixture') }
dialog.showErrorBox = (title, message) => fail(Error(title + ' ' + message))
const timer = setTimeout(() => fail(Error('Bot launch timed out')), 20000)
function fail(error) {
  console.error(error)
  app.exit(1)
}
app.once('quit', () => {
  clearTimeout(timer)
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})
app.once('browser-window-created', (_, win) => {
  win.show = () => {}
  const web = win.webContents
  web.on('console-message', (event) => {
    if (event.level === 'error') fail(Error(event.message))
  })
  async function check() {
    for (let i = 0; i < 120; i++) {
      const mounted = await web.executeJavaScript(`Boolean(document.querySelector('textarea[aria-label="Message"]') &&
        document.body.innerText.includes('Fixture bot'))`)
      if (mounted) {
        const current = await web.executeJavaScript("window.studio.call('library').then(data => data.current)")
        assert.equal(current, bot.project)
        return
      }
      await delay(50)
    }
    throw Error('Bot composer did not mount')
  }
  web.once('did-finish-load', async () => {
    try {
      await check()
      const loaded = once(web, 'did-finish-load')
      web.reload()
      await loaded
      await check()
      console.log('Passed Full Access bot startup and reload without a chat grant.')
      app.quit()
    } catch (error) {
      fail(error)
    }
  })
})
require(path.join(source, 'main/index.cjs'))
