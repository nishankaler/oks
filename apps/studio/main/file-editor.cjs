const path = require('node:path')
const { localPath } = require('./library.cjs')
const { read, write } = require('./checkpoints.cjs')

// Re-use checkpoint writes, including the second comparison immediately before replacement.
async function saveText(root, rel, from, to, ask) {
  for (const text of [from, to]) {
    if (typeof text !== 'string' || Buffer.byteLength(text) > 512 * 1024 || /[\0\ufffd]/.test(text))
      throw Error('Save supports UTF-8 text up to 512 KB.')
  }
  const file = await localPath(root, rel)
  if (file !== path.join(root, rel)) throw Error('Open the original file to edit it.')
  const current = read(root, file)
  if (current.text !== from) throw Error('The file changed on disk. Copy your draft before reopening it.')
  if (from === to) return true
  if (
    !(await ask(
      'Save your edits?',
      file + '\nReplace this file with the text in the Studio editor.',
      'Save'
    ))
  )
    return false
  write(root, { file, mode: current.mode, from, to })
  return true
}
module.exports = { saveText }

const { randomUUID } = require('node:crypto')
const { Browsers } = require('./control.cjs')
const previews = new Browsers()
// Standalone visual replies never inherit a site profile, preload, project URL or local file access.
async function previewMarkup(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 512 * 1024)
    throw Error('Preview supports HTML up to 512 KB.')
  if (previews.windows.size >= 6) throw Error('Close a preview window first.')
  const csp =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'"
  const page =
    '<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="' +
    csp +
    '">' +
    text
  const url = new URL('data:text/html;charset=utf-8;base64,' + Buffer.from(page).toString('base64'))
  const { win } = previews.create(randomUUID(), url, false, true)
  try {
    win.setTitle('OpenKey Studio · Static preview · Scripts and network disabled')
    await win.webContents.loadURL(url.href)
    if (!win.isDestroyed()) win.show()
  } catch {
    if (!win.isDestroyed()) win.destroy()
    throw Error('Unable to display this document.')
  }
}
module.exports.previewMarkup = previewMarkup
