let icons
function phoneIcon(row) {
  if (!icons) {
    try {
      icons = require('../build/phone-art.json')
    } catch {
      // Source-only test runs do not need a prior app build.
      icons = {}
    }
  }
  const label = row.chatgpt ? row.name.replace(/ \(ChatGPT\)$/i, '') : row.app || row.provider
  if (typeof label !== 'string') return
  const key = label
    .trim()
    .toLowerCase()
    .replace(/[._ &]+/g, '-')
  const name = ['microsoft-outlook-email', 'outlook'].includes(key) ? 'outlook-email' : key
  if (Object.hasOwn(icons, name)) return icons[name]
}
module.exports = { phoneIcon }
