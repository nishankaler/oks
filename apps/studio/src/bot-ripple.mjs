const travel = 290
const settle = 940
const scale = 115 / 312
const bleedEdge = 0.8 * 230

export const rippleDuration = travel + settle

export function ripple(points, origin, now) {
  const impulses = points.map(({ x, y }, index) => {
    const dx = x - origin.x
    const dy = y - origin.y
    const distance = Math.hypot(dx, dy)
    const angle = Math.atan2(dy, dx) + 0.58 * Math.sin(index * 2.4)
    const force = (165 * scale) / (1 + distance / (225 * scale))
    return {
      delay: Math.min(travel, (distance / scale) * 0.48),
      dx: Math.cos(angle) * force,
      dy: Math.sin(angle) * force,
    }
  })
  return { origin, start: now, impulses }
}

export function displacement(waves, now, point, index) {
  let x = 0
  let y = 0
  for (const wave of waves) {
    const impulse = wave.impulses[index]
    if (!impulse) continue
    const t = (now - wave.start - impulse.delay) / settle
    if (t <= 0 || t >= 1) continue
    const bounce = Math.sin(3.6 * Math.PI * t) * (1 - t) ** 3
    x += impulse.dx * bounce
    y += impulse.dy * bounce
  }
  const limit = bleedEdge - point.r
  const bound = (offset, coordinate) => {
    if (!offset) return 0
    const room = limit - Math.sign(offset) * coordinate
    if (room <= 0) return 0
    return room * Math.tanh(offset / room)
  }
  return [bound(x, point.x), bound(y, point.y)]
}
