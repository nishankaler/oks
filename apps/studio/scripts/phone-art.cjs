// Render the desktop's local, reviewed artwork once. The phone never loads a
// third party URL or receives an SVG from a plugin manifest.
const fs = require('node:fs')
const { Resvg } = require('@resvg/resvg-js')

function badge(file) {
  const data = fs.readFileSync(file)
  const inner = file.endsWith('.svg')
    ? new Resvg(data, { font: { loadSystemFonts: false }, fitTo: { mode: 'width', value: 56 } })
        .render()
        .asPng()
    : data
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="64">
    <rect width="64" height="64" fill="#fff" rx="15"/>
    <image x="6" y="6" width="52" height="52" preserveAspectRatio="xMidYMid meet" xlink:href="data:image/png;base64,${inner.toString('base64')}"/>
  </svg>`
  return (
    'data:image/png;base64,' +
    new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng().toString('base64')
  )
}

function phoneArt() {
  const images = {}
  const add = (name, file) => {
    const image = badge(file)
    if (image.length <= 8192) images[name.toLowerCase().replace(/[._ &]+/g, '-')] = image
  }
  for (const [name, file] of Object.entries(require('../assets/app-art.json')))
    add(name, 'assets/connectors/' + file)
  for (const [name, { file }] of Object.entries(require('../assets/connector-art.json')))
    add(name, 'assets/connectors/' + file)
  for (const file of fs.readdirSync('assets/apps').filter((name) => /^[a-z0-9-]+\.svg$/.test(name)))
    add(file.slice(0, -4), 'assets/apps/' + file)
  return images
}

module.exports = { phoneArt }
