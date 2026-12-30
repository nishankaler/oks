const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { git } = require('./library.cjs')
const { trees } = require('./workspaces.cjs')

const shown = 400000

// Git writes and reads the patch as bytes, so files that aren't UTF-8 survive.
async function withPatch(home, root, folder, use) {
  const tree = (await trees(root, home)).find((row) => row.folder === folder)
  if (!tree?.managed) throw Error('The separate copy for this run is no longer available.')
  const temp = fs.mkdtempSync(path.join(home, 'review-'))
  const file = path.join(temp, 'changes.patch')
  try {
    // Include new files without staging their content.
    await git(folder, ['add', '--intent-to-add', '--', '.'])
    await git(folder, [
      'diff',
      '--output=' + file,
      '--binary',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--no-relative',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      'HEAD',
    ])
    const patch = fs.readFileSync(file)
    return await use(patch, createHash('sha256').update(patch).digest('hex'), file)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}
const read = (home, root, folder) =>
  withPatch(home, root, folder, (patch, token) => ({
    patch: patch.subarray(0, shown).toString('utf8'),
    truncated: patch.length > shown,
    token,
  }))
const reset = async (folder) => {
  await git(folder, ['reset', '--hard', '--quiet', 'HEAD'])
  await git(folder, ['clean', '-fdq'])
}
const finish = (home, root, folder, token, apply) =>
  withPatch(home, root, folder, async (patch, current, file) => {
    if (current !== token) throw Error('These changes were updated. Review them again.')
    if (apply && patch.length)
      // Git applies every file or none.
      await git(root, ['apply', '--binary', '--whitespace=nowarn', file]).catch(() => {
        throw Error(
          'Your project has changed in the same places, so nothing was applied. Commit or undo your changes there, or merge the separate copy in Git.'
        )
      })
    await reset(folder)
  })
module.exports = { read, finish, withPatch }
