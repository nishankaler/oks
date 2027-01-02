const { ipcRenderer } = require('electron')

window.addEventListener('DOMContentLoaded', () => {
  document.querySelector('button').onclick = () => window.close()
  window.addEventListener('keydown', e => { if (e.key === 'Escape') window.close() })
})

// Keep the canonical OpenKey 16/24/32 orbit geometry and timeline in sync
// with StudioDots.reveal on iOS. Drop late frames instead of delaying the mark.
function reveal(ms) {
  return Array.from({ length: 72 }, (_, i) => {
    const ring = i < 16 ? 0 : i < 40 ? 1 : 2
    const n = [16, 24, 32][ring], j = i - [0, 16, 40][ring]
    const q = Math.floor(j / (n / 4)), slot = j % (n / 4)
    const startRing = slot === 0 ? ring + 1 : ring
    const startCount = [12, 24, 32, 4][startRing]
    const k = [0, 2, 3, 0][startRing] + slot
    const from = q * Math.PI / 2 + (k + .5) * 2 * Math.PI / startCount
    const to = 2 * Math.PI * j / n
    const t = Math.min(1, Math.max(0, ms / 1300))
    const f = t * t * t * (10 + t * (-15 + 6 * t))
    const source = [.32, .60, .89, .78 * Math.SQRT2][startRing]
    const target = [152, 193, 232][ring] / 312
    const rho = source + f * (target - source)
    const angle = from + f * (to - from)
    const size = [24, 13, 8][ring] / 312
    const initial = startRing === 3 ? .078 : .0402
    return { x: Math.cos(angle) * rho, y: Math.sin(angle) * rho, r: initial + (size - initial) * f }
  })
}

// Only the public challenge identifier controls the path. The secret is
// encoded separately. A common rotation preserves the four-point geometry.
function motion(id, ms, reduced) {
  const byte = n => parseInt(id.slice(2 * n, 2 * n + 2), 16) / 255
  const phase = Math.PI * 2 * byte(0)
  const tempo = 308 + 42 * byte(1)
  const seconds = ms / 1000
  const speed = (byte(2) > .5 ? 1 : -1) * (.105 + .09 * byte(3))
  const turn = reduced ? 0 : .23 * Math.sin(phase) + speed * seconds +
    .085 * Math.sin(seconds * 1.2 + phase)
  const scale = reduced ? 1 : .976 + .023 * Math.sin(seconds * 1.65 + byte(4) * 6.28)
  return { phase, step: ms / tempo, turn, scale, wave: byte(5) * 6.28 }
}

function scanFrame(frames, id, ms, reduced) {
  const { phase, step, turn, scale, wave } = motion(id, ms, reduced)
  const index = Math.floor(step) % 8
  const next = frames[(index + 1) % 8]
  const cos = Math.cos(turn), sin = Math.sin(turn)
  return frames[index].map((d, i) => {
    // Neighbors exchange area with continuous velocity and acceleration.
    // Stagger each pair's change slightly, with no discrete frame switches.
    const offset = .075 * Math.sin((i >> 1) * .86 + wave)
    const t = Math.max(0, Math.min(1, (step % 1 - .08 - offset) / .84))
    const mix = t * t * t * (10 + t * (-15 + 6 * t))
    const radius = Math.sqrt(d.r ** 2 * (1 - mix) + next[i].r ** 2 * mix)
    const angle = phase + i * .68 - ms * .0023
    const drift = reduced || i >= 68 ? 0 : .007
    const x = d.x + drift * Math.cos(angle), y = d.y + drift * Math.sin(angle)
    return { x: scale * (x * cos - y * sin), y: scale * (x * sin + y * cos), r: radius }
  })
}

ipcRenderer.once('scan:draw', (_, { frames, id, revealAt }) => {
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
      for (const d of reveal(ms)) spot(d.x, d.y, d.r)
      return
    }
    for (const d of scanFrame(frames, id, Math.max(0, now - start), reduce.matches))
      spot(d.x, d.y, d.r)
  }
  requestAnimationFrame(paint)
})
