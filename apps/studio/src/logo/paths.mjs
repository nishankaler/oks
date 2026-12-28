// Compute a one-to-one assignment between the 72 dots in two poses.
// Minimum total squared travel prevents crisscrossing through the center.
export function match(from, to) {
  const n = from.length
  const u = new Float64Array(n + 1),
    v = new Float64Array(n + 1)
  const p = new Int32Array(n + 1),
    via = new Int32Array(n + 1)
  const cost = new Float64Array(n + 1),
    seen = new Uint8Array(n + 1)
  for (let i = 1; i <= n; i++) {
    p[0] = i
    let j = 0
    cost.fill(Infinity)
    seen.fill(0)
    do {
      seen[j] = 1
      const a = from[p[j] - 1]
      let delta = Infinity,
        next = 0
      for (let k = 1; k <= n; k++) {
        if (seen[k]) continue
        const b = to[k - 1]
        const distance = (a.x - b.x) ** 2 + (a.y - b.y) ** 2 - u[p[j]] - v[k]
        if (distance < cost[k]) {
          cost[k] = distance
          via[k] = j
        }
        if (cost[k] < delta) {
          delta = cost[k]
          next = k
        }
      }
      for (let k = 0; k <= n; k++) {
        if (seen[k]) {
          u[p[k]] += delta
          v[k] -= delta
        } else cost[k] -= delta
      }
      j = next
    } while (p[j] !== 0)
    do {
      const k = via[j]
      p[j] = p[k]
      j = k
    } while (j)
  }
  const mapped = Array(n)
  for (let k = 1; k <= n; k++) mapped[p[k] - 1] = to[k - 1]
  return mapped
}

export function blend(from, to, u) {
  const t = (1 - Math.cos(Math.PI * u)) * 0.5
  return from.map((a, i) => {
    const b = to[i]
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      r: a.r + (b.r - a.r) * t,
      z: a.z + (b.z - a.z) * t,
      opacity: a.opacity + (b.opacity - a.opacity) * t,
    }
  })
}

// Smooth displacement over neighboring frames in both directions. This lets
// dots steer before a close pass, without delaying the animation itself.
function smooth(values, n, damp, carry) {
  const length = values.length
  for (let k = n; k < length; k++) values[k] += (values[k - n] - values[k]) * carry
  for (let k = length - n - 1; k >= 0; k--) values[k] += (values[k + n] - values[k]) * carry
  for (let k = n; k < length - n; k++) values[k] *= damp
  values.fill(0, 0, n)
  values.fill(0, length - n)
}

// Plan a complete move at a time. Yield regularly so the greeting can prepare
// the next move in small slices while the current one is still playing.
export function* separate(frames) {
  const n = frames[0].length,
    total = n * frames.length
  const x = new Float64Array(total),
    y = new Float64Array(total),
    radius = new Float64Array(total)
  const dx = new Float64Array(total),
    dy = new Float64Array(total),
    dr = new Float64Array(total)
  const pressure = new Float64Array(total)
  const gap = 4
  const left = [],
    right = []
  for (let f = 0; f < frames.length; f++) {
    let base = f * n
    for (let j = 0; j < n; j++) {
      const a = frames[f][j],
        k = base + j
      x[k] = a.x
      y[k] = a.y
      radius[k] = a.r
      if (a.r < 0.1 || !f || f === frames.length - 1) continue
      for (let i = base; i < k; i++) {
        if (radius[i] < 0.1) continue
        const span = a.r + radius[i] + gap
        const d2 = (a.x - x[i]) ** 2 + (a.y - y[i]) ** 2
        if (d2 > (span + 52) ** 2) continue
        left.push(i)
        right.push(k)
        if (d2 < span * span) {
          const depth = 1 - Math.sqrt(d2) / span
          pressure[i] += depth
          pressure[k] += depth
        }
      }
    }
    if (f % 24 === 23) yield
  }
  // Make room in dense shapes without making a dot flash small for one frame.
  smooth(pressure, n, 1, 0.84)
  for (let k = 0; k < total; k++) {
    radius[k] *= 1 / Math.sqrt(1 + 0.82 * pressure[k])
  }
  const a = new Uint32Array(left),
    b = new Uint32Array(right)
  // For head-on approaches, choose the passing side once, before contact.
  // Otherwise a pair can swap sides in one frame at a near-zero distance.
  for (let l = 0; l < a.length; l++) {
    const i = a[l],
      j = b[l]
    const sx = x[i] - x[j],
      sy = y[i] - y[j]
    const d2 = sx * sx + sy * sy,
      target = radius[i] + radius[j] + gap
    if (d2 > 0.42 * target * target) continue
    const ax = x[i - n] - x[j - n],
      ay = y[i - n] - y[j - n]
    const bx = x[i + n] - x[j + n],
      by = y[i + n] - y[j + n]
    if (d2 >= ax * ax + ay * ay || d2 > bx * bx + by * by) continue
    const vx = bx - ax,
      vy = by - ay
    const speed = Math.sqrt(vx * vx + vy * vy)
    if (speed < 1.8 || speed > 90) continue
    const sign = vx * sy - vy * sx < 0 ? -1 : 1
    const strength = (0.53 * sign * (target - Math.sqrt(d2))) / speed
    const time = Math.min(12, Math.max(6, Math.ceil((4 * target) / speed)))
    for (let f = 1 - time; f < time; f++) {
      const k = i + f * n,
        m = j + f * n
      if (k < n || m >= total - n) continue
      const weight = strength * (1 - (f / time) ** 2) ** 2
      dx[k] -= vy * weight
      dy[k] += vx * weight
      dx[m] += vy * weight
      dy[m] -= vx * weight
    }
  }
  for (let i = 0; i < total; i++) {
    const damp = 1 / Math.sqrt(1 + (dx[i] ** 2 + dy[i] ** 2) / 400)
    x[i] += dx[i] * damp
    y[i] += dy[i] * damp
  }
  dx.fill(0)
  dy.fill(0)
  yield
  for (let pass = 0; pass < 15; pass++) {
    if (pass) {
      const c = pass < 8 ? 0.76 : pass < 12 ? 0.63 : 0.5
      smooth(dx, n, 0.96, c)
      smooth(dy, n, 0.96, c)
      smooth(dr, n, 0.97, 0.7)
    }
    for (let l = 0; l < a.length; l++) {
      const i = a[l],
        j = b[l]
      const sx = x[i] + dx[i] - x[j] - dx[j],
        sy = y[i] + dy[i] - y[j] - dy[j]
      const r1 = Math.max(radius[i] * 0.61, radius[i] + dr[i]),
        r2 = Math.max(radius[j] * 0.61, radius[j] + dr[j])
      const span = r1 + r2 + gap
      const d2 = sx * sx + sy * sy
      if (d2 >= span * span) continue
      const d = Math.sqrt(d2)
      const move = span - d
      // Share a small part of compression between sizes rather than
      // distorting the silhouette of a tightly folded ring.
      const shrink = 0.32 * move
      const s1 = Math.min((shrink * r1) / (r1 + r2), Math.max(0, r1 - radius[i] * 0.61))
      const s2 = Math.min((shrink * r2) / (r1 + r2), Math.max(0, r2 - radius[j] * 0.61))
      dr[i] -= s1
      dr[j] -= s2
      const h = (move - s1 - s2) * 0.5
      const ux = d > 1e-6 ? sx / d : Math.cos((i % n) * 3 + (j % n) * 7)
      const uy = d > 1e-6 ? sy / d : Math.sin((i % n) * 3 + (j % n) * 7)
      dx[i] += ux * h
      dx[j] -= ux * h
      dy[i] += uy * h
      dy[j] -= uy * h
    }
    if (pass % 2 === 1) yield
  }
  for (let f = 1; f < frames.length - 1; f++) {
    const frame = frames[f]
    for (let j = 0; j < n; j++) {
      const p = frame[j],
        k = f * n + j
      p.x = x[k] + dx[k]
      p.y = y[k] + dy[k]
      p.r = Math.max(radius[k] + dr[k], Math.min(p.r, 2.9), radius[k] * 0.57)
    }
    clearances(frame)
    if (f % 24 === 23) yield
  }
  return frames
}

// A final geometric bound also catches neighbors which only came into range
// after another dot moved. The radius adjustment is limited to close passes.
function clearances(frame) {
  for (let pass = 0; pass < 12; pass++) {
    let done = true
    for (let i = 0; i < frame.length; i++) {
      const p = frame[i]
      if (p.r <= 0) continue
      for (let j = 0; j < i; j++) {
        const q = frame[j]
        if (q.r <= 0) continue
        const reach = p.r + q.r + 3.65
        const dx = p.x - q.x,
          dy = p.y - q.y
        const d2 = dx * dx + dy * dy
        if (d2 >= reach * reach) continue
        const distance = Math.sqrt(d2)
        const need = reach - distance
        if (need > 0.06) done = false
        const pCut = Math.min(0.21 * need, Math.max(0, p.r - 2.65))
        const qCut = Math.min(0.21 * need, Math.max(0, q.r - 2.65))
        p.r -= pCut
        q.r -= qCut
        const step = 0.5 * (need - pCut - qCut)
        const x = distance < 1e-7 ? step : (dx * step) / distance
        const y = distance < 1e-7 ? 0 : (dy * step) / distance
        p.x += x
        p.y += y
        q.x -= x
        q.y -= y
      }
    }
    if (done) break
  }
}
