const { setTimeout: delay } = require('node:timers/promises')
const fs = require('node:fs')
const path = require('node:path')

// Move a real Chromium pointer so the test exercises CSS :hover and hit testing.
module.exports = async function hover(win, selector, shot) {
  const contents = win.webContents
  const target = 'document.querySelector(' + JSON.stringify(selector) + ')'
  const point = await contents.executeJavaScript(`(() => {
    const el = ${target}
    el.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  })()`)
  contents.sendInputEvent({ type: 'mouseMove', ...point })
  for (let i = 0; i < 40; i++) {
    await delay(25)
    if (!(await contents.executeJavaScript(`${target}.matches(':hover')`))) continue
    if (shot && process.env.STUDIO_SHOTS) {
      await delay(150)
      const area = await contents.executeJavaScript(`(() => {
        const section = ${target}.closest('.mk-categories, .project')
        if (!section) return
        const r = section.getBoundingClientRect()
        const x = Math.max(0, Math.round(r.x) - 10)
        const y = Math.max(0, Math.round(r.y) - 10)
        return { x, y, width: Math.min(490, Math.round(r.width) + 20), height: Math.round(r.height) + 20 }
      })()`)
      const image = await contents.capturePage(area)
      fs.writeFileSync(path.join(process.env.STUDIO_SHOTS, shot + '.png'), image.toPNG())
    }
    return
  }
  throw Error('Pointer missed ' + selector)
}
