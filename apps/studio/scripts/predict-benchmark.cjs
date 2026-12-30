// Exercise the same offline worker as the composer, without opening any chat history.
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const { Predict } = require('../main/predict.cjs')

const samples = [
  'User: run the build\nAssistant: The build failed because the Navbar import is missing in App.tsx.',
  'User: fix the login bug and run tests\nAssistant: Fixed the redirect loop. I have not run the tests yet.',
  'User: why is the dashboard slow?\nAssistant: I noticed 40 unnecessary database queries. I can batch them.',
  'User: add a preferences panel\nAssistant: The UI is ready. Saving preferences is still missing.',
  'User: find out why the button is broken\nAssistant: The click handler is missing. Would you like me to add it?',
  'User: add a new dark theme\nAssistant: I finished the dark theme and verified it on desktop and mobile.',
]
const history =
  'User: I am building an Electron and React app for tracking projects. Please check the existing layout and make sure we can preserve all of the keyboard shortcuts while we change the navigation.\nAssistant: The layout uses a fixed sidebar, a content pane and the same toolbar on every page. The keyboard shortcuts are registered at the application level.\nUser: Can you update it to work well on narrower screens? Keep all of the functionality and make the panel a drawer when the window gets too narrow.\nAssistant: The layout now adapts to the width of the window. The sidebar becomes an overlay in smaller windows. I verified that tab navigation, Escape, and reopening the drawer all work, and added coverage for keyboard focus. The existing colors, font settings, and keyboard shortcuts have been preserved.\n'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-benchmark-'))
const service = new Predict(
  path.join(os.homedir(), 'Library/Application Support/OpenKey Studio/LocalPredict'),
  dir
)
async function run() {
  service.save('enabled', true)
  const rows = []
  for (const context of [samples[0], ...samples, ...samples.map((s) => history + s)]) {
    const result = await service.run('sample', 'benchmark', 'predict', { context, text: '' })
    rows.push(result)
  }
  console.log(JSON.stringify(rows, null, 2))
}
run().finally(() => {
  service.stop()
  fs.rmSync(dir, { recursive: true, force: true })
})
