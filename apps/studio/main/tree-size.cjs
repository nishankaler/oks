const fs = require('node:fs')
const path = require('node:path')

const maxTree = 500 * 1024 * 1024

function checkTreeSize(root, output) {
  const bytes = String(output || '')
    .split('\0')
    .filter(Boolean)
    .reduce((sum, file) => {
      const stat = fs.lstatSync(path.join(root, file))
      return sum + (stat.isFile() ? stat.size : 0)
    }, 0)
  if (bytes > maxTree)
    throw Error('This project exceeds 500 MB. Remove large or ignored files before setup.')
  return bytes
}

module.exports = { maxTree, checkTreeSize }
