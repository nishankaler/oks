const { ipcRenderer } = require('electron')

window.addEventListener('DOMContentLoaded', () => {
  document.querySelector('button').onclick = () => window.close()
  window.addEventListener('keydown', e => { if (e.key === 'Escape') window.close() })
})

// Keep the canonical OpenKey 16/24/32 orbit geometry and timeline in sync
// with StudioDots.reveal on iOS. Drop late frames instead of delaying the mark.
function ease(t) {
  t = Math.max(0, Math.min(1, t))
  return t * t * t * (10 + t * (-15 + 6 * t))
}

// Five pinpoints per landing site, with independent depth and phase.
// They stay in the annulus and never carry pairing data.
function dust(i, time) {
  const ring = i < 16 ? 0 : i < 40 ? 1 : 2
  const count = [16, 24, 32][ring], j = i - [0, 16, 40][ring]
  const slot = 2 * Math.PI * j / count
  const points = []
  for (let k = 0; k < 5; k++) {
    const seed = i + 72 * k + 1
    const phase = seed * 2.399963229728653
    const depth = Math.sin(phase * 1.79)
    const a = slot + .43 * Math.sin(phase * 2.11) + .29 * Math.sin(time * (.67 + .19 * depth) + phase)
    const rho = .744 + .205 * Math.sin(phase * 1.29 + time * (.76 + .33 * depth)) +
      .06 * Math.sin(3 * a - time * 1.61 + phase)
    points.push({ x: rho * Math.cos(a), y: rho * Math.sin(a),
      r: .0108 + .0046 * depth, light: .43 + .085 * depth })
  }
  return points
}

// Keep sampling the live field through the handoff. At t=0 both the
// position and velocity are unchanged. Only the destination is fixed.
function reveal(ms, live, order) {
  const t = Math.min(1, Math.max(0, ms / 1300))
  if (t === 0) return live
  const f = ease(t)
  const spin = 2 * Math.PI * t - Math.sin(2 * Math.PI * t)
  const points = []
  const cores = []
  for (let i = 0; i < 72; i++) {
    const ring = i < 16 ? 0 : i < 40 ? 1 : 2
    const n = [16, 24, 32][ring], j = i - [0, 16, 40][ring]
    const slot = 2 * Math.PI * j / n
    const target = [152, 193, 232][ring] / 312
    const size = [24, 13, 8][ring] / 312
    for (let k = t === 1 ? 5 : 0; k < 6; k++) {
      const p = live[k === 5 ? 360 + order[i] : 5 * i + k]
      const delta = Math.atan2(p.y, p.x) - slot
      const a = slot + spin + (1 - f) * Math.atan2(Math.sin(delta), Math.cos(delta))
      const d = Math.hypot(p.x, p.y)
      const rho = d + (target - d) * f
      const r = k === 5 ? p.r + (size - p.r) * f : p.r
      const light = p.light + (1 - p.light) * f
      const output = k === 5 ? cores : points
      output.push({ x: Math.cos(a) * rho, y: Math.sin(a) * rho, r, light })
    }
  }
  return points.concat(cores)
}

function scanFrame(frames, id, ms, reduced) {
  const byte = n => parseInt(id.slice(2 * n, 2 * n + 2), 16) / 255
  const p = ms * Math.PI / (1560 + 140 * byte(0))
  const z = (1 - Math.cos(p)) / 2
  const f = z * z * (3 - 2 * z)
  const move = reduced ? 0 : 1
  const bend = move * Math.sin(p) ** 4
  const phase = byte(1) * 6.28
  const drift = move * .11 * Math.sin(p * .88 + phase)
  const scale = 1 + move * .035 * Math.sin(p * 1.07 + byte(2) * 6.28)
  const points = []
  for (let i = 0; i < 72; i++) points.push(...dust(i, move * ms / 1000))
  for (const [i, d] of frames[0].entries()) {
    const next = frames[1][i]
    const x = d.x + (next.x - d.x) * f
    const y = d.y + (next.y - d.y) * f
    const theta = Math.atan2(y, x)
    const radius = Math.hypot(x, y)
    const wave = 3 * theta - p * 1.45 + phase
    const a = theta + drift + bend * (.56 * (radius - .73) + .043 * Math.sin(wave))
    const rho = scale * radius + bend * .054 * Math.cos(wave + radius * 3)
    points.push({ x: Math.cos(a) * rho, y: Math.sin(a) * rho, r: d.r, light: 1 })
  }
  return points
}

ipcRenderer.once('scan:draw', (_, { frames, id, order, epoch }) => {
  const ctx = document.querySelector('canvas').getContext('2d')
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const start = performance.now() - (Date.now() - epoch)
  let due = Infinity
  const unit = 252
  const palette = Array.from({ length: 256 }, (_, k) => 'rgb(' + k + ',' + k + ',' + k + ')')
  ipcRenderer.once('scan:read', () => {
    document.querySelector('button').hidden = true
    document.querySelector('p').textContent = 'Confirm on this Mac.'
  })
  ipcRenderer.once('scan:grant', (_, scanMS) => {
    due = start + scanMS
    document.querySelector('h1').textContent = 'iPhone connected'
    document.querySelector('p').textContent = 'You’re ready to use Studio.'
    document.querySelector('canvas').setAttribute('aria-label', 'OpenKey')
  })
  function paint(now) {
    const elapsed = now - due
    if (elapsed < 1300) requestAnimationFrame(paint)
    ctx.setTransform(unit, 0, 0, unit, 312, 312)
    ctx.fillStyle = '#08090b'
    ctx.fillRect(-1.25, -1.25, 2.5, 2.5)
    const live = scanFrame(frames, id, Math.max(0, now - start), reduce.matches)
    const dots = elapsed < 0 ? live : reveal(reduce.matches ? 1300 : elapsed, live, order)
    for (const d of dots) {
      ctx.fillStyle = palette[Math.round(255 * d.light)]
      ctx.beginPath()
      ctx.arc(d.x, d.y, d.r, 0, 2 * Math.PI)
      ctx.fill()
    }
  }
  requestAnimationFrame(paint)
})
