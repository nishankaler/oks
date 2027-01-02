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

// A clockwise turn opens into a staggered spiral, then gathers into the
// exact resting mark. Keep each point solid and distinct throughout.
function reveal(ms, layout) {
  const t = Math.min(1, Math.max(0, ms / 1300))
  const settle = ease((t - .54) / .46)
  const scatter = ease((t - .20) / .35) * (1 - settle)
  const spin = 2 * Math.PI * t - Math.sin(2 * Math.PI * t)
  return Array.from({ length: 72 }, (_, i) => {
    const ring = i < 16 ? 0 : i < 40 ? 1 : 2
    const n = [16, 24, 32][ring], j = i - [0, 16, 40][ring]
    const [x, y] = layout[i]
    const target = [152, 193, 232][ring] / 312
    const size = [24, 13, 8][ring] / 312
    const slot = 2 * Math.PI * j / n
    const u = x + (target * Math.cos(slot) - x) * settle
    const v = y + (target * Math.sin(slot) - y) * settle
    const a = spin + 1.25 * (u * u + v * v - .38) * scatter
    return { x: u * Math.cos(a) - v * Math.sin(a), y: u * Math.sin(a) + v * Math.cos(a),
      r: .031 + (size - .031) * settle }
  })
}

// Only the public challenge identifier controls the path. The secret is
// encoded separately. No data is encoded in dot size, color or opacity.
function motion(id, ms, reduced) {
  const byte = n => parseInt(id.slice(2 * n, 2 * n + 2), 16) / 255
  const phase = Math.PI * 2 * byte(0)
  const tempo = 355 + 30 * byte(1)
  const seconds = ms / 1000
  const speed = (byte(2) > .5 ? 1 : -1) * (.055 + .048 * byte(3))
  const turn = reduced ? 0 : .23 * Math.sin(phase) + speed * seconds +
    .032 * Math.sin(seconds * 1.2 + phase)
  const scale = reduced ? 1 : .976 + .023 * Math.sin(seconds * 1.65 + byte(4) * 6.28)
  const shear = reduced ? 0 : .045 * Math.sin(seconds * 1.14 + phase)
  return { step: ms / tempo, turn, scale, shear, wave: byte(5) * 6.28 }
}

function scanFrame(frames, id, ms, reduced) {
  const { step, turn, scale, shear, wave } = motion(id, ms, reduced)
  const index = Math.floor(step) % 8
  const next = frames[(index + 1) % 8]
  const cos = Math.cos(turn), sin = Math.sin(turn)
  return frames[index].map((d, i) => {
    // Fixed luminance, opacity and radius. Only the centers move.
    const offset = .04 * Math.sin(i * .86 + wave)
    const mix = ease((step % 1 - .04 - offset) / .92)
    // Drift perpendicular to the data axis so the camera can read points in motion.
    const phase = ms * .0016 + wave + i * 3.79
    const reach = i < 13 ? .004 : i < 53 ? .020 : .037
    const drift = reduced ? 0 : reach * Math.sin(phase)
    const direction = i * 2.399963229728653
    const y = d.y + (next[i].y - d.y) * mix + drift * Math.cos(direction)
    const x = d.x + (next[i].x - d.x) * mix - drift * Math.sin(direction) + shear * y
    return { x: scale * (x * cos - y * sin), y: scale * (x * sin + y * cos), r: d.r }
  })
}

ipcRenderer.once('scan:draw', (_, { frames, id, revealAt, layout }) => {
  const ctx = document.querySelector('canvas').getContext('2d')
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const tau = 2 * Math.PI
  const start = performance.now()
  const due = start + (revealAt - Date.now())
  const unit = 252
  function spot(x, y, r) {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, tau)
    ctx.fill()
  }
  if (revealAt) {
    document.querySelector('h1').textContent = 'iPhone connected'
    document.querySelector('p').textContent = 'You’re ready to use Studio.'
    document.querySelector('button').hidden = true
    document.querySelector('canvas').setAttribute('aria-label', 'OpenKey')
  }
  function paint(now) {
    const elapsed = now - due
    if (!revealAt || elapsed < 1350) requestAnimationFrame(paint)
    ctx.setTransform(unit, 0, 0, unit, 312, 312)
    ctx.fillStyle = '#08090b'
    ctx.fillRect(-1.25, -1.25, 2.5, 2.5)
    ctx.fillStyle = '#fff'
    if (revealAt) {
      const ms = reduce.matches ? 1300 : Math.max(0, elapsed)
      for (const d of reveal(ms, layout)) spot(d.x, d.y, d.r)
      return
    }
    for (const d of scanFrame(frames, id, Math.max(0, now - start), reduce.matches))
      spot(d.x, d.y, d.r)
  }
  requestAnimationFrame(paint)
})
