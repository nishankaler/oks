import { match, blend, separate } from './paths.mjs'
import { logoDots, isTransformation } from './choreography.mjs'

const { PI, cos, sin, min, max, abs } = Math
const clamp01 = (x) => max(0, min(1, x))
const smooth = (x) => {
  x = clamp01(x)
  return x * x * (3 - 2 * x)
}
export const fps = 60
export const opening = 'opening'
export const introFrames = Math.round(2.04 * fps)
export const cycleFrames = 4 * fps
const mark = logoDots('orbit', 0)
const rings = mark.map((d, i) => {
  const ring = i < 16 ? 0 : i < 40 ? 1 : 2
  const count = [16, 24, 32][ring],
    index = i - [0, 16, 40][ring]
  return {
    ring,
    angle: (index * 2 * PI) / count,
    start: ring * 0.105 + 0.72 * ((index / count + 0.25) % 1),
  }
})

// Planar terminal moves get a shallow arc in depth. The CLI already supplies
// world coordinates for the cube, gimbals, helix, globe and other spatial turns.
const spatial = new Set(
  'cube galaxy infinity trefoil torus dna wormhole globe gyro tilt flip helix stack curl book mobius coin tumble pleats'.split(
    ' '
  )
)
const level = new Set(
  'blink gravity clock cradle equalizer rally rain hourglass pinball bounce pendulum dandelion bonsai flock'.split(
    ' '
  )
)
function effectAt(name, t) {
  const points = logoDots(name, t)
  const phi = 2 * PI * t
  const wave = sin(PI * t) ** 2
  const gate = smooth(t * 5) * smooth((1 - t) * 5)
  // Give the closest points room to stay distinct as their paths cross.
  const spacing = {
    helix: 0.22,
    stack: 0.19,
    flip: 0.18,
    tumble: 0.18,
    mobius: 0.15,
    cube: 0.15,
    trefoil: 0.125,
    dna: 0.125,
    galaxy: 0.16,
    infinity: 0.16,
    torus: 0.16,
    globe: 0.16,
  }
  if (spacing[name]) {
    for (const dot of points) dot.r *= 1 - spacing[name] * gate
  }
  if (spatial.has(name) || t === 0) return points
  const arch =
    name === 'orbit' || name === 'tide' ? 0.62 : level.has(name) ? 0.075 : name === 'bloom' ? 0.25 : 0.28
  const pitch = arch * wave * cos(phi - 0.55),
    yaw = arch * wave * sin(phi - 0.55)
  const cp = cos(pitch),
    sp = sin(pitch),
    cy = cos(yaw),
    sy = sin(yaw)
  for (let i = 0; i < points.length; i++) {
    const { ring, angle } = rings[i]
    const dot = points[i],
      { x, y } = dot
    let z = 0
    switch (name) {
      case 'bloom': {
        const roll = sin(PI * clamp01((t - ring * 0.12) / 0.76)) ** 2
        z = roll * (40 * cos(6 * angle + (ring * PI) / 6) + 44 * (1 - ring))
        dot.r *= 1 - 0.23 * roll
        break
      }
      case 'blink':
        // Bring the pupil and iris onto the curved front of the eye.
        z = gate * (ring === 2 ? -36 * (x / 230) ** 2 : ring === 1 ? 26 : 48)
        if (ring === 0) dot.r -= gate * (14 - (28 + 7 * sin(2 * phi)) * 0.176)
        else dot.r *= 1 - 0.055 * gate
        if (ring !== 2) dot.r *= dot.light
        break
      case 'butterfly': {
        if (i < 8) dot.r -= 9 * gate
        if (i >= 16) dot.r -= 3.6 * gate
        if (i < 16) {
          z = gate * (i < 8 ? 32 : 13)
          break
        }
        const upper = (i - 16) % 28 < 14
        const fold = 3 * phi - (upper ? 0 : 0.46)
        z = gate * ((upper ? 20 : -12) + abs(x) * 0.86 * cos(fold))
        break
      }
      case 'jellyfish':
        if (i < 37) dot.r *= 1 - 0.36 * gate
        z = gate * (i < 25 ? 48 * sin((PI * i) / 24) : i < 37 ? -46 : 32 * cos(0.9 * (i - 37) + phi))
        break
      case 'orbit':
        z = wave * (1 - ring) * 38
        break
      case 'spiral':
      case 'eddy':
      case 'shutter':
      case 'fan':
      case 'scatter':
        z = wave * (55 * cos(2 * angle + phi) + 40 * (1 - ring))
        break
      case 'gravity':
        z = gate * (1 - smooth((t - 0.32) / 0.16)) * 45 * sin(2.4 * i)
        break
      case 'rain':
      case 'firework':
        z = name === 'firework' ? gate * 19 * cos(angle) : gate * 43 * sin(2.4 * i)
        break
      case 'wave':
      case 'harmonics':
      case 'ripple':
        z = gate * 62 * cos(x / 61 - 2 * phi + ring * 0.85)
        break
      case 'cradle':
      case 'clock':
      case 'equalizer':
      case 'rally':
        break
      default:
        z = wave * (31 * (1 - ring) + 19 * cos(angle - phi))
    }
    const q = z * cy - x * sy
    dot.x = x * cy + z * sy
    dot.y = y * cp - q * sp
    dot.z = y * sp + q * cp
  }
  return points
}

function introduction(seconds) {
  if (seconds < 0.68) {
    // The terminal intro draws clockwise from noon, starting with the inner ring.
    return mark.map((d, i) => {
      const p = seconds / 0.68 - rings[i].start
      const u = smooth(p * 15)
      const lead = 1 - smooth(p * 8)
      return { ...d, z: -78 * lead, r: d.r * u, light: 1 - 0.35 * lead }
    })
  }
  if (seconds < 1.94) return effectAt('bloom', (seconds - 0.68) / 1.26)
  return mark
}

// Every projected dot has one solid fill. Perspective and
// whole-dot opacity carry the depth as the rings turn.
function camera(points) {
  const view = []
  for (const p of points) {
    const scale = 1050 / (1050 - p.z)
    const opacity = clamp01(p.light + p.z / 520)
    view.push({
      x: p.x * scale,
      y: p.y * scale,
      z: p.z,
      r: p.r * scale,
      opacity,
    })
  }
  return view
}

export const resting = camera(mark)
const pose = (name, t) => camera(effectAt(name, t))
const foldTime = {
  cube: 0.28,
  sunflower: 0.28,
  trefoil: 0.27,
  torus: 0.24,
  snowflake: 0.3,
  dna: 0.25,
  bonsai: 0.4,
  wormhole: 0.275,
  globe: 0.28,
  fission: 0.29,
  firework: 0.21,
}

export function* plan(name) {
  const pad = name === opening ? 0 : 5
  const count = name === opening ? introFrames : cycleFrames - 2 * pad
  const frames = []
  const ramp = 46
  const morph = isTransformation(name) && name !== 'gravity' && name !== 'blink'
  const a = foldTime[name] ?? 0.2,
    b = name === 'bonsai' ? 0.655 : 1 - a
  const start = morph ? pose(name, a) : null,
    end = morph ? pose(name, b) : null
  const origin = morph ? match(start, resting) : null,
    home = morph ? match(end, resting) : null
  for (let f = 0; f <= count; f++) {
    if (name === opening) frames.push(camera(introduction(f / fps)))
    else if (!morph) frames.push(pose(name, f === count ? 1 - 1e-10 : f / count))
    else if (f <= ramp) frames.push(blend(origin, start, f / ramp))
    else if (f >= count - ramp) frames.push(blend(end, home, (f - count + ramp) / ramp))
    else {
      const u = (f - ramp) / (count - 2 * ramp)
      const span = 0.1
      const v =
        u < span ? (u * u) / (2 * span) : u > 1 - span ? 1 - span - (1 - u) ** 2 / (2 * span) : u - span / 2
      frames.push(pose(name, a + ((b - a) * v) / (1 - span)))
    }
    if (f % 12 === 11) yield
  }
  yield* separate(frames)
  // Let each effect resolve fully before starting the next one.
  return [...Array(pad).fill(frames[0]), ...frames, ...Array(pad).fill(frames.at(-1))]
}

export function finish(generator) {
  let step
  do step = generator.next()
  while (!step.done)
  return step.value
}

export function settle(from, count = 22) {
  const home = match(from, resting)
  const frames = [
    from,
    ...Array.from({ length: count - 1 }, (_, i) => blend(from, home, (i + 1) / count)),
    home,
  ]
  return finish(separate(frames))
}

// Four dots around each rounded corner and eighteen along each edge leave
// six for the exclamation mark. The spacing is continuous at the tangents.
function warningSign() {
  const points = []
  const add = (x, y, r) => points.push({ x, y, r, z: 0, opacity: 1 })
  const radius = 43
  const half = 278 - Math.sqrt(3) * radius
  const corners = [
    [0, 171 - Math.sqrt(3) * half],
    [half, 171],
    [-half, 171],
  ]
  corners.forEach(([x, y], i) => {
    const [nx, ny] = corners[(i + 1) % 3]
    const angle = (i * 2 * PI) / 3 - PI / 6
    for (let j = 4; j > 0; j--) {
      const a = angle - (j * PI) / 6
      add(x + radius * cos(a), y + radius * sin(a), 9)
    }
    for (let j = 0; j < 18; j++) {
      add(x + radius * cos(angle) + ((nx - x) * j) / 18, y + radius * sin(angle) + ((ny - y) * j) / 18, 9)
    }
  })
  for (let i = 0; i < 5; i++) add(0, -83 + i * (39 - i), 17 - i)
  add(0, 123, 21)
  return points
}

// Prepare the common part of the transition between paints. The red front
// travels clockwise from the lower left, rim to center.
let warningClip
const gatherFrames = 34
export function* prepareWarning() {
  if (warningClip) return
  const sign = match(resting, warningSign())
  const delays = resting.map(({ x, y, r }) => {
    const angle = (Math.atan2(y, x) / (2 * PI) + 1 - 3 / 8) % 1
    return 0.53 * angle + 0.13 * ((r - 8) / 16)
  })
  const frames = [resting]
  const duration = Math.round(3.3 * fps)
  for (let f = 1; f < duration; f++) {
    const t = f / fps
    const fold = clamp01((t - 0.78) / 0.8)
    const unfold = clamp01((t - 2.2) / 0.87)
    const points = blend(resting, sign, fold - unfold)
    const pulse = sin(PI * clamp01((t - 1.58) / 0.62)) ** 2
    const arc = 0.094 * (sin(PI * fold) ** 2 - sin(PI * unfold) ** 2)
    const scale = 1 + 0.033 * pulse
    const c = scale * cos(arc),
      s = scale * sin(arc)
    for (let i = 0; i < points.length; i++) {
      const dot = points[i],
        { x, y } = dot
      const ignite = smooth((t - delays[i]) / 0.21)
      const clear = smooth((t - 2.36 - (0.66 - delays[i])) / 0.28)
      dot.red = ignite * (1 - clear)
      dot.x = c * x - s * y
      dot.y = s * x + c * y
      dot.r *= scale
    }
    frames.push(points)
    if (f % 12 === 11) yield
  }
  frames.push(resting)
  warningClip = yield* separate(frames)
}

// Preserve the exact live pose, including partial turns and dots still
// appearing in the intro. Match its 72 paths to the cached clip only once.
export function accessWarning(from) {
  if (!warningClip) finish(prepareWarning())
  if (from === resting) return warningClip
  const entry = settle(from, gatherFrames)
  const order = entry.at(-1).map((point) => resting.indexOf(point))
  return warningClip.map((frame, f) => {
    if (f === 0) return from
    if (f >= gatherFrames) return order.map((i) => frame[i])
    return entry[f].map((dot, i) => ({ ...dot, red: frame[order[i]].red }))
  })
}
