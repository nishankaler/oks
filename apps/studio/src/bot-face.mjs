import { eyeRadius, formations } from './account-dots.mjs'
import { inkColors } from './account-records.mjs'

export const expressions = [
  'idle',
  'thinking',
  'alert',
  'done',
  'researching',
  'reading',
  'writing',
  'coding',
  'running',
  'planning',
  'waiting',
  'listening',
  'checking',
  'connecting',
  'happy',
  'curious',
  'surprised',
  'sleepy',
  'playful',
  'excited',
  'focused',
  'concerned',
  'sad',
  'love',
]

const tempos = {
  idle: 2.3,
  thinking: 3.5,
  alert: 2.85,
  done: 4.3,
  researching: 3.5,
  reading: 2.85,
  writing: 3.5,
  coding: 3.5,
  running: 4.3,
  planning: 3,
  waiting: 1.45,
  listening: 2.85,
  checking: 3.5,
  connecting: 3,
  happy: 3,
  curious: 2.3,
  surprised: 4.3,
  sleepy: 1.45,
  playful: 3,
  excited: 4.3,
  focused: 2.85,
  concerned: 1.95,
  sad: 1.45,
  love: 1.95,
}

const perimeter = Array.from({ length: 48 }, (_, index) => {
  const angle = (index * Math.PI) / 24
  return [Math.cos(angle), Math.sin(angle)]
})
const ring = formations.get('ring')
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const ease = (value) => {
  const t = clamp(value, 0, 1)
  return t * t * (3 - 2 * t)
}

export function swimTempo(expression) {
  return tempos[expression] || tempos.idle
}

export function eyePose(expression, side, time) {
  switch (expression) {
    case 'idle':
      return { x: 2.8 * Math.tanh(1.8 * Math.sin(time * 1.2)), y: 1.2 * Math.sin(time * 1.9) }
    case 'thinking':
      return { x: 5 * Math.sin(time * 3.5), y: -6 }
    case 'alert':
      return { y: -1, height: 1 + 0.23 * side }
    case 'done':
      return { y: -2 * Math.sin(time * 4), height: 0.38, bend: 0.88 }
    case 'researching': {
      const scan = Math.tanh(2.3 * Math.sin(2.7 * time))
      const lens = side * (0.16 - 0.08 * scan)
      return { x: 4.5 * scan, y: -2 + 1.5 * Math.cos(2.7 * time), width: 1 + lens, height: 0.92 + lens }
    }
    case 'reading': {
      const line = time * 3.1
      const scan = Math.sin(line) - 0.38 * Math.sin(2 * line)
      return { x: scan * 4, y: 4 + 1.2 * Math.cos(line), width: 0.92, height: 0.69 }
    }
    case 'writing':
      return {
        x: 2 * Math.sin(time * 5),
        y: 2 + 3.4 * side * Math.cos(time * 7),
        width: 0.76,
        height: 0.91,
      }
    case 'coding':
      return { x: side * Math.sin(time * 4), width: 0.37, height: 0.96, point: -1.02 * side }
    case 'running':
      return { x: 3.5, y: -1 + 1.5 * Math.sin(time * 8), width: 0.94, height: 0.58, slope: -0.36 }
    case 'planning':
      return {
        x: -3.5 + 2.5 * Math.sin(time * 1.6),
        y: -4 - 1.5 * side,
        width: 0.89,
        height: 0.91 + 0.09 * side,
      }
    case 'waiting':
      return { y: 2, width: 0.97, height: 0.29 + 0.04 * Math.sin(time * 1.6) }
    case 'listening':
      return { x: -1.8, y: -2.8 * side, width: 0.83, height: 1.03 + 0.09 * Math.sin(time * 6 + side) }
    case 'checking':
      return { x: 2.6 * Math.sin(time * 3.3), y: 1, height: 0.68 - 0.32 * side, slope: -0.12 * side }
    case 'connecting': {
      const beat = Math.sin(time * 4)
      return { x: -side * (3 + 2 * beat), width: 0.75 + 0.12 * beat, height: 0.75 + 0.12 * beat }
    }
    case 'happy':
      return { y: -1 - 1.8 * Math.sin(time * 2.8), height: 0.58, bend: 0.54 }
    case 'curious': {
      const lift = side * (3.5 + 1.4 * Math.sin(time * 2))
      return { y: -lift, width: 0.91 + 0.19 * side, height: 0.91 + 0.19 * side }
    }
    case 'surprised':
      return { y: -1, width: 0.89, height: 1.19 + 0.06 * Math.sin(time * 4) }
    case 'sleepy':
      return { y: 3 + 1.5 * Math.sin(time * 1.4), height: 0.29, bend: -0.45 }
    case 'playful':
      return side < 0 ? { y: -1, height: 0.3, bend: 0.68 } : { y: 1.5 * Math.sin(time * 2.8) }
    case 'excited':
      return { y: -3 * Math.sin(time * 4.3), width: 0.41, height: 0.91, point: 1.14 * side }
    case 'focused':
      return { y: -1, height: 0.59, slope: -0.42 * side }
    case 'concerned':
      return { y: -2, width: 0.87, height: 0.82, slope: 0.4 * side }
    case 'sad':
      return { y: 4.5 + Math.sin(time * 1.6), width: 0.85, height: 0.5, slope: 0.24 * side, bend: -0.31 }
    case 'love': {
      const beat = 1.04 + 0.1 * Math.max(0, Math.sin(time * 4.1)) ** 8
      return { width: beat, height: beat, heart: 1 }
    }
    default:
      return {}
  }
}

export function eyeEdge(eye, [u, v]) {
  let dx = u
  let dy = v
  if (eye.heart > 0) {
    const z = -v
    const curve = (4 + z * (19 + z * (-2 + z * (-8 - 8 * z)))) / -16 - 0.14
    dx += eye.heart * (u ** 3 - u)
    dy += eye.heart * (curve - v)
  }
  return [
    (eye.x || 0) + (eye.width ?? 1) * dx + (eye.point || 0) * (Math.abs(v) - 0.45),
    (eye.y || 0) + (eye.height ?? 1) * dy + (eye.slope || 0) * u + (eye.bend || 0) * (u * u - 0.44),
  ]
}

export function crossfade(from, to, progress) {
  if (progress <= 0) return from
  if (progress >= 1) return to
  return from + (to - from) * progress
}

export function blendEye(from, to, progress) {
  if (progress <= 0) return from
  if (progress >= 1) return to
  return Object.fromEntries(
    Array.from(new Set([...Object.keys(from), ...Object.keys(to)]), (key) => [
      key,
      crossfade(
        from[key] ?? (key === 'width' || key === 'height' ? 1 : 0),
        to[key] ?? (key === 'width' || key === 'height' ? 1 : 0),
        progress
      ),
    ])
  )
}

export function highlight(expression, x, y, time) {
  let value = 0
  switch (expression) {
    case 'thinking':
    case 'checking':
    case 'connecting':
    case 'running': {
      const speed = expression === 'running' ? 5.2 : 4
      const angle = time * speed
      const projection = (x * Math.sin(angle) - y * Math.cos(angle)) / Math.max(1, Math.hypot(x, y))
      value = Math.max(0, expression === 'connecting' ? Math.abs(projection) : projection) ** 5
      break
    }
    case 'reading':
    case 'researching':
    case 'writing': {
      const track = expression === 'reading' ? y : x
      const speed = expression === 'writing' ? 4.1 : 2.7
      value = Math.max(0, 1 - Math.abs(track - 94 * Math.sin(time * speed)) / 43)
      break
    }
    case 'coding':
    case 'planning':
      value = 0.5 + 0.5 * Math.sin((Math.abs(x) + y) * 0.059 - 4.7 * time)
      break
    case 'listening':
      value = 0.5 + 0.5 * Math.cos(6.5 * time + Math.abs(x) * 0.069 + 1.8 * Math.sin(3 * time))
      break
    case 'alert':
    case 'surprised':
    case 'excited':
    case 'done':
      value = 0.5 + 0.5 * Math.cos(5 * time + (expression === 'alert' ? 0 : Math.abs(x) * 0.056))
      break
    case 'waiting':
    case 'love':
      value = Math.max(0, Math.sin(time * (expression === 'love' ? 4.1 : 2.2))) ** 6
      break
  }
  return clamp(value, 0, 1)
}

export function poseDots(value, time, phase, response = 0) {
  const [shape] = value.split('/')
  const layout = formations.get(shape) || ring
  let movement = 0
  switch (shape) {
    case 'jellyfish':
    case 'squid':
      movement = Math.sin(phase) + 0.45 * response
      break
    case 'bunny':
    case 'fox':
    case 'cat':
      movement = 6 * Math.max(0, Math.sin(time * 1.7)) ** 12 + 5 * response
      break
    case 'bear':
    case 'cloud':
    case 'mushroom':
      movement = 4 * Math.sin(time * 1.9) + 4 * response
      break
    case 'heart':
      movement = 0.04 * Math.max(0, Math.sin(time * 4.1)) ** 12 + 0.025 * response
      break
    case 'butterfly':
      movement = 0.06 * Math.sin(time * 3.3) * (0.6 + 0.4 * Math.sin(time * 1.2)) + 0.04 * response
      break
    case 'sprout':
    case 'ghost':
    case 'kite':
      movement = 5 * Math.sin(time * 1.9) + 6 * response
      break
    case 'manta':
    case 'axolotl':
    case 'lotus':
      movement = 6 * Math.sin(time * 2.25) + 5 * response
      break
    case 'planet':
    case 'spiral':
    case 'classic':
      movement = 0.13 * Math.sin(time * 1.6) + 0.16 * response
      break
    case 'droplet':
      movement = 0.026 * Math.sin(time * 1.9) + 0.04 * response
      break
  }
  return layout.dots.map(([restX, restY, radius], index) => {
    let x = restX
    let y = restY
    if (time || movement || phase) {
      switch (shape) {
        case 'jellyfish':
        case 'squid': {
          const depth = Math.max(0, (y - 14) / 90)
          x *= 1 - 0.052 * movement * (1 - depth)
          x += 13 * depth * Math.sin(phase - 4 * depth + restX * 0.017)
          y += -3.5 * movement + 2.8 * depth * Math.sin(phase - 2.2 * depth + restX * 0.025)
          break
        }
        case 'cat':
        case 'bunny':
        case 'fox':
          x += movement * Math.max(0, (-restY - 30) / 76) * (restX < 0 ? -0.66 : 1)
          break
        case 'bear':
        case 'cloud':
        case 'mushroom':
          y += movement * Math.min(1, Math.max(0, -restY / 90))
          break
        case 'heart':
          x *= 1 + movement
          y *= 1 + movement
          break
        case 'butterfly':
          x *= 1 - (movement * Math.abs(restX)) / 105
          break
        case 'sprout':
          x += movement * Math.max(0, (-restY - 33) / 70)
          break
        case 'ghost':
          y += movement * Math.max(0, (restY - 29) / 70) * Math.cos(restX * 0.05)
          break
        case 'kite':
          x += movement * Math.max(0, (restY - 20) / 88)
          break
        case 'manta':
        case 'axolotl':
          y -= movement * (Math.abs(restX) / 105) ** 2
          break
        case 'lotus':
          y += movement * Math.sin(restX * 0.021) * Math.max(0, -restY / 100)
          break
        case 'planet':
        case 'spiral':
        case 'classic':
          if (shape !== 'planet' || index >= 38) {
            const turn = shape === 'classic' && index >= 14 && index < 38 ? -movement : movement
            x = restX * Math.cos(turn) - restY * Math.sin(turn)
            y = restY * Math.cos(turn) + restX * Math.sin(turn)
          }
          break
        case 'droplet':
          x *= 1 - movement
          y *= 1 + movement
          break
      }
    }
    const bound = 113 - radius
    return [clamp(x, -bound, bound), clamp(y, -bound, bound), radius, layout.alpha[index]]
  })
}

const unfold = 0.65
const fold = 0.22

export function entranceProgress(elapsed) {
  const t = elapsed / unfold
  return { eyes: ease(t / 0.66), outline: ease((t - 0.22) / 0.78) }
}

// Keep the same 72 dots for a shape change. Reverse as much of the
// entrance as is currently visible, even if the last change is unfinished.
export function selectionFrame(change, time) {
  const dt = time - change.midpoint
  if (dt < 0) return { shape: change.from, elapsed: (-dt / fold) * unfold }
  return { shape: change.to, elapsed: dt }
}

export function changeShape(from, to, time, previous) {
  const current = previous ? selectionFrame(previous, time) : { shape: from, elapsed: time }
  return { from: current.shape, to, midpoint: time + clamp(current.elapsed / unfold, 0, 1) * fold }
}

export function arrivalPose(time) {
  const duration = 1.9
  if (time >= duration) return { width: 1, height: 1, tilt: 0, y: 0, opacity: 1 }
  const step = (start, end) => ease((time - start) / (end - start))
  const appear = step(0.16, 0.4)
  const lift = step(0.4, 1.04)
  const land = step(1.04, 1.41)
  const recoil = step(1.41, 1.64)
  const settle = step(1.64, duration)
  return {
    opacity: appear,
    y: 1.04 - 1.36 * lift + 0.38 * land - 0.09 * recoil + 0.03 * settle,
    tilt: -48 + 58 * lift - 14 * land + 4 * settle,
    width: 0.18 + 0.26 * appear + 0.52 * lift + 0.12 * land - 0.1 * recoil + 0.02 * settle,
    height: 0.18 + 0.2 * appear + 0.69 * lift - 0.15 * land + 0.11 * recoil - 0.03 * settle,
  }
}

export function faceFrame({
  value = 'ring/graphite',
  expression = 'idle',
  time = 0,
  phaseShift = 0,
  response = 0,
  previousExpression,
  expressionProgress = 1,
  introduction = false,
  change,
  greetingSide = -1,
  animate = true,
  dark = false,
} = {}) {
  const [selected, ink] = value.split('/')
  const animatedIntroduction = introduction && animate
  const elapsed = animate ? (animatedIntroduction ? Math.max(0, time - 0.35) : time) : 0
  const frame = change && animate ? selectionFrame(change, elapsed) : undefined
  const shape = frame?.shape ?? selected
  const layout = formations.get(shape) || ring
  const entrance = entranceProgress(frame?.elapsed ?? (animatedIntroduction ? elapsed : unfold))
  const interpolate = (start, center, end) =>
    crossfade(crossfade(start, center, entrance.eyes), end, entrance.outline)
  const phase = animate ? elapsed * swimTempo(expression) + phaseShift : 0
  const breath = 1.8 * Math.sin(2.1 * elapsed)
  const dots = poseDots(shape, elapsed, phase, animate ? response : 0).map(
    ([x, y, radius, opacity], index) => {
      if (entrance.outline < 1) {
        const origin = layout.origins[index]
        const center = ring.dots[index]
        x = interpolate(origin[0], center[0], x)
        y = interpolate(origin[1], center[1], y)
        radius = interpolate(origin[2], center[2], radius)
        opacity = interpolate(1, ring.alpha[index], opacity)
      }
      if (!animate) return { x, y, radius, opacity }
      const wave = highlight(expression, x, y, elapsed)
      const last = previousExpression ? highlight(previousExpression, x, y, elapsed) : wave
      const signal = crossfade(last, wave, expressionProgress)
      const scale = 1 + (entrance.outline * (breath + 2.4 * signal)) / 100
      const limit = 113 - radius
      return {
        x: clamp(x * scale, -limit, limit),
        y: clamp(y * scale, -limit, limit),
        radius,
        opacity: Math.min(1, opacity + 0.31 * signal * entrance.outline),
      }
    }
  )
  const arrival = arrivalPose(animatedIntroduction ? time : 1.9)
  const blink = animate
    ? Math.max(
        animatedIntroduction ? Math.exp(-(((time - 1.41) / 0.085) ** 2)) : 0,
        Math.max(0, -Math.cos((elapsed - 1) * 1.35)) ** 125
      )
    : 0
  const look = animatedIntroduction ? Math.exp(-(((time - 2.06) / 0.4) ** 4)) : 0
  const eyes = [-1, 1].map((side) => {
    let eye = eyePose(expression, side, elapsed)
    if (previousExpression && expressionProgress < 1)
      eye = blendEye(eyePose(previousExpression, side, elapsed), eye, expressionProgress)
    // A pose only supplies the fields it changes. Missing offsets mean
    // centered eyes, including when rendering a static or reduced-motion face.
    eye.x = side * layout.spacing + 0.88 * ((eye.x ?? 0) * (1 - look) + greetingSide * 7 * look)
    eye.y = layout.eyes + 0.88 * ((eye.y ?? 0) * (1 - look) - 5 * look)
    eye.heart ??= 0
    eye.width = (eye.width ?? 1) * eyeRadius
    eye.height =
      (eye.height ?? 1) * eyeRadius * (1 - 0.78 * blink * clamp(((eye.height ?? 1) - 0.45) * 2, 0, 1))
    eye.bend = (eye.bend || 0) * eyeRadius
    eye.slope = (eye.slope || 0) * eyeRadius
    eye.point = (eye.point || 0) * eyeRadius
    if (entrance.outline < 1) {
      eye.x = interpolate(side * 68, side * ring.spacing, eye.x)
      eye.y *= entrance.outline
      eye.width = interpolate(10.7, eyeRadius, eye.width)
      eye.height = interpolate(10.7, eyeRadius, eye.height)
      eye.slope *= entrance.outline
      eye.bend *= entrance.outline
      eye.point *= entrance.outline
      eye.heart *= entrance.outline
    }
    return { ...eye, oval: !eye.slope && !eye.bend && !eye.point && !eye.heart }
  })
  return { dots, eyes, arrival, color: inkColors(ink, dark) }
}

export { eyeRadius, perimeter }
