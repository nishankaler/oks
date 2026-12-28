const { totals } = require('./metrics.cjs')
const { promises: fs } = require('node:fs')
async function recap(agent, year) {
  if (!Number.isInteger(year) || year < 2000 || year > new Date().getFullYear())
    throw Error('Choose an available year.')
  const data = await totals(agent, '', 0, year)
  const months = Array(12).fill(0)
  let streak = 0,
    best = 0,
    previous = -2
  for (const day of data.days) {
    months[+day.date.slice(5, 7) - 1] += day.turns
    const n = Date.parse(day.date + 'T00:00:00Z') / 86400000
    streak = previous + 1 === n ? streak + 1 : 1
    best = Math.max(streak, best)
    previous = n
  }
  const top = data.rows.filter((row) => row.rateKey).sort((a, b) => b.turns - a.turns)[0]
  return {
    year,
    months,
    days: data.days.length,
    streak: best,
    chats: data.chats,
    skipped: data.skipped,
    actions: data.tools.reduce((n, [, v]) => n + v, 0),
    tokens: data.days.reduce((n, d) => n + d.tokens, 0),
    turns: months.reduce((a, b) => a + b, 0),
    highlight: top?.label,
    busiest: data.days.slice().sort((a, b) => b.turns - a.turns)[0]?.date,
    hours: data.hours,
  }
}
async function saveCard(window, year, bytes) {
  if (
    !Number.isInteger(year) ||
    !(bytes instanceof Uint8Array) ||
    bytes.length > 5000000 ||
    !Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  )
    throw Error('Invalid recap image.')
  const { filePath } = await require('electron').dialog.showSaveDialog(window, {
    title: 'Save your Studio year',
    defaultPath: 'Studio ' + year + '.png',
    filters: [{ name: 'PNG', extensions: ['png'] }],
  })
  if (!filePath) return false
  if (!/\.png$/i.test(filePath)) throw Error('Save the card as a PNG.')
  await fs.writeFile(filePath, bytes)
  return true
}
module.exports = { recap, saveCard }
