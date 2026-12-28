// Only an explicit, interactive selection can enter the draft. Never capture an entire display by default.
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const run = promisify(execFile)
let picking = false

async function selectClip() {
  if (process.platform !== 'darwin') throw Error('Paste a screenshot from the clipboard on this platform.')
  if (picking) throw Error('Finish the current screen selection first.')
  picking = true
  let tmp
  try {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-clip-'))
    const name = path.join(tmp, 'selection.png')
    try {
      await run('/usr/sbin/screencapture', ['-i', '-x', '-o', '-t', 'png', name], { timeout: 120000 })
    } catch (e) {
      if (e.code === 1 && !e.stderr?.trim()) return null
      throw Error(
        'Could not capture the selection. Check Screen Recording access for Studio in System Settings.'
      )
    }
    const file = await fs.stat(name).catch(() => null)
    if (!file?.size) return null
    if (file.size > 48 * 1024 * 1024) throw Error('Select a smaller area.')
    let pixels = await fs.readFile(name)
    const image = require('electron').nativeImage.createFromBuffer(pixels)
    const { width, height } = image.getSize()
    const longest = Math.max(width, height)
    if (!longest) throw Error('Could not read the selection. Try a smaller area.')
    if (longest > 3200) pixels = image.resize(width > height ? { width: 3200 } : { height: 3200 }).toPNG()
    return { mimeType: 'image/png', data: pixels.toString('base64') }
  } finally {
    picking = false
    if (tmp) await fs.rm(tmp, { recursive: true, force: true })
  }
}
module.exports = { selectClip }
