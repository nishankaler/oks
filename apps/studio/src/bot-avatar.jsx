import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { changeShape, faceFrame, eyeEdge, perimeter, swimTempo } from './bot-face.mjs'
import { displacement, ripple, rippleDuration } from './bot-ripple.mjs'

const listeners = new Set()
let frame = 0

function tick(now) {
  frame = 0
  for (const draw of listeners) draw(now)
  if (listeners.size) frame = requestAnimationFrame(tick)
}

function subscribe(draw) {
  listeners.add(draw)
  if (!frame) frame = requestAnimationFrame(tick)
  return () => {
    listeners.delete(draw)
    if (!listeners.size && frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
  }
}

// Sleeping thumbnails still need to redraw when the theme or display changes.
function display() {
  const theme = document.documentElement.dataset.theme
  const dark =
    theme === 'dark' || (theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  return (dark ? -1 : 1) * (window.devicePixelRatio || 1)
}

function watchDisplay(update) {
  const observer = new MutationObserver(update)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  const query = window.matchMedia('(prefers-color-scheme: dark)')
  query.addEventListener('change', update)
  window.addEventListener('resize', update)
  return () => {
    observer.disconnect()
    query.removeEventListener('change', update)
    window.removeEventListener('resize', update)
  }
}

const smooth = (value) => {
  const t = Math.min(1, Math.max(0, value))
  return t * t * (3 - 2 * t)
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

function pointerPosition(element, event) {
  const rect = element.getBoundingClientRect()
  const face = rect.width * 0.625
  return {
    x: clamp(((event.clientX - rect.left - rect.width * 0.1875) / face) * 230 - 115, -115, 115),
    y: clamp(((event.clientY - rect.top - rect.height * 0.1875) / (rect.height * 0.625)) * 230 - 115, -115, 115),
  }
}

function spring(value, velocity, target, delta, stiffness = 190, damping = 24) {
  if (!delta) return [value, velocity]
  velocity = (velocity + (target - value) * stiffness * delta) * Math.exp(-damping * delta)
  value += velocity * delta
  if (Math.abs(target - value) < 0.015 && Math.abs(velocity) < 0.15) return [target, 0]
  return [value, velocity]
}

export function BotAvatar({
  value = 'ring/graphite',
  expression,
  working = false,
  completed = false,
  attention = false,
  size = 32,
  introduction = false,
  className,
}) {
  const canvas = useRef(null)
  const clock = useRef({
    time: 0,
    last: null,
    expression: null,
    previousExpression: null,
    transitionStart: 0,
    phaseShift: 0,
    working: false,
    doneUntil: 0,
    introductionComplete: false,
    shape: null,
    change: null,
    dots: [],
    waves: [],
    popStart: 0,
    popUntil: 0,
    popValue: 0,
    popVelocity: 0,
  })
  const screen = useSyncExternalStore(watchDisplay, display)
  const props = useRef(null)
  const draw = useRef(() => {})
  const loop = useRef({ stop: null, running: null })
  const [inViewport, setInViewport] = useState(true)
  const [visible, setVisible] = useState(() => !document.hidden)
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
  const active = size >= 20 && inViewport && visible
  props.current = { value, expression, working, completed, attention, size, introduction, reducedMotion }

  draw.current = (now, animated = active) => {
    const element = canvas.current
    if (!element) return
    const current = props.current
    const state = clock.current
    const dpr = Math.abs(screen)
    const width = Math.max(1, Math.round(current.size * 1.6 * dpr))
    if (element.width !== width || element.height !== width) {
      element.width = width
      element.height = width
    }
    const context = element.getContext('2d')
    if (!context) return
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, width, width)
    const scale = (current.size * dpr) / 230
    context.setTransform(scale, 0, 0, scale, width / 2, width / 2)
    let delta = 0
    if (!animated) state.last = null
    else {
      if (state.last === null) state.last = now
      else {
        delta = Math.max(0, Math.min(0.05, (now - state.last) / 1000))
        state.time += delta
        state.last = now
      }
    }
    const shape = current.value.split('/')[0]
    const introducing = current.introduction && !state.introductionComplete
    const elapsed = introducing ? Math.max(0, state.time - 0.35) : state.time
    if (!animated || !introducing) state.change = null
    else if (state.shape && shape !== state.shape)
      state.change = changeShape(state.shape, shape, elapsed, state.change)
    state.shape = shape
    if (state.working && !current.working && current.completed) {
      state.popStart = state.time
      state.popUntil = state.time + 1
    }
    if (current.working || current.attention || !current.completed || !animated) state.doneUntil = 0
    else if (state.working && !current.expression) state.doneUntil = state.time + 1.6
    state.working = current.working
    if (!current.reducedMotion && animated) {
      ;[state.popValue, state.popVelocity] = spring(
        state.popValue,
        state.popVelocity,
        state.time < state.popStart + 0.16 ? 1 : 0,
        delta,
        240,
        24
      )
    }
    const celebrating = !current.reducedMotion && state.popUntil > state.time
    const target = celebrating
      ? 'happy'
      : current.attention
        ? 'alert'
        : current.expression ||
          (current.working ? 'thinking' : state.time < state.doneUntil ? 'done' : 'idle')
    element.dataset.expression = target
    if (state.expression === null) state.expression = target
    if (state.expression !== target) {
      state.phaseShift += elapsed * (swimTempo(state.expression) - swimTempo(target))
      state.previousExpression = state.expression
      state.expression = target
      state.transitionStart = state.time
    }
    const progress = animated ? smooth((state.time - state.transitionStart) / 0.24) : 1
    const frameData = faceFrame({
      value: current.value,
      expression: state.expression,
      time: animated ? state.time : 0,
      phaseShift: state.phaseShift,
      previousExpression: progress < 1 ? state.previousExpression : undefined,
      expressionProgress: progress,
      introduction: animated && introducing,
      change: state.change,
      animate: animated,
      dark: screen < 0,
    })
    if (state.waves.some((wave) => wave.impulses.length !== frameData.dots.length)) state.waves = []
    state.waves = state.waves.filter((wave) => now - wave.start < rippleDuration)
    const dots = frameData.dots.map((dot, index) => {
      const [x, y] = displacement(state.waves, now, { x: dot.x, y: dot.y, r: dot.radius }, index)
      return { ...dot, x: dot.x + x, y: dot.y + y }
    })
    state.dots = dots.map(({ x, y, radius }) => ({ x, y, r: radius }))
    const paint = frameData.color
    const shading = context.createLinearGradient(-66, -77, 66, 77)
    shading.addColorStop(0, paint.base)
    shading.addColorStop(1, paint.accent || paint.base)
    const arrival = frameData.arrival
    context.save()
    const popScale = 1 + (current.reducedMotion ? 0 : state.popValue * 0.08)
    context.scale(popScale, popScale)
    context.translate(0, arrival.y * 230)
    context.rotate((arrival.tilt * Math.PI) / 180)
    context.scale(arrival.width, arrival.height)
    context.globalAlpha = arrival.opacity
    context.fillStyle = shading
    // Group consecutive equal-alpha dots as on iOS. Each circle needs its
    // own subpath, otherwise Canvas connects the centers into a filled shape.
    let opacity
    for (const dot of dots) {
      if (opacity !== dot.opacity) {
        if (opacity !== undefined) context.fill()
        opacity = dot.opacity
        context.globalAlpha = arrival.opacity * opacity
        context.beginPath()
      }
      context.moveTo(dot.x + dot.radius, dot.y)
      context.arc(dot.x, dot.y, dot.radius, 0, 2 * Math.PI)
      context.closePath()
    }
    context.fill()
    context.globalAlpha = arrival.opacity
    for (const eye of frameData.eyes) {
      context.beginPath()
      if (eye.oval) {
        context.ellipse(eye.x, eye.y, eye.width, eye.height, 0, 0, 2 * Math.PI)
      } else {
        for (const [index, sample] of perimeter.entries()) {
          const [x, y] = eyeEdge(eye, sample)
          if (index === 0) context.moveTo(x, y)
          else context.lineTo(x, y)
        }
        context.closePath()
      }
      context.fill()
    }
    context.restore()
  }

  useEffect(() => {
    const element = canvas.current
    if (!element || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(([entry]) => setInViewport(entry.isIntersecting))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const changed = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const changed = () => setReducedMotion(query.matches)
    query.addEventListener?.('change', changed)
    return () => query.removeEventListener?.('change', changed)
  }, [])

  function startLoop() {
    const currentLoop = loop.current
    const running = currentLoop.running
    if (!running?.()) {
      draw.current(performance.now(), false)
      return
    }
    if (currentLoop.stop) return
    const state = clock.current
    const interval = 1000 / (size < 48 ? 18 : size < 100 ? 24 : 30)
    draw.current(performance.now(), true)
    let stop
    stop = subscribe((now) => {
      if (!running()) {
        draw.current(now, false)
        stop()
        if (currentLoop.stop === stop) currentLoop.stop = null
        return
      }
      if (state.last !== null && now - state.last < interval - 0.8) return
      draw.current(now, true)
    })
    currentLoop.stop = stop
  }

  useEffect(() => {
    const state = clock.current
    const running = () => {
      if (!active || reducedMotion) return false
      const now = performance.now()
      return (
        size >= 40 ||
        introduction ||
        working ||
        attention ||
        (expression && !['idle', 'sad', 'sleepy', 'concerned'].includes(expression)) ||
        (completed && (state.working || (state.doneUntil > 0 && state.time < state.doneUntil + 0.24))) ||
        state.popUntil > state.time ||
        state.waves.some((wave) => now < wave.start + rippleDuration)
      )
    }
    loop.current.running = running
    if (running()) startLoop()
    else draw.current(performance.now(), false)
    return () => {
      loop.current.stop?.()
      loop.current.stop = null
      loop.current.running = null
      state.last = null
    }
  }, [
    active,
    value,
    expression,
    working,
    completed,
    attention,
    size,
    introduction,
    reducedMotion,
    screen,
  ])

  return (
    <canvas
      ref={canvas}
      className={['botAvatar', className].filter(Boolean).join(' ')}
      data-outline={value.split('/')[0]}
      data-ink={value.split('/')[1]}
      width={Math.max(1, Math.round(size * 1.6 * (window.devicePixelRatio || 1)))}
      height={Math.max(1, Math.round(size * 1.6 * (window.devicePixelRatio || 1)))}
      aria-hidden="true"
      style={{
        width: size * 1.6,
        height: size * 1.6,
        margin: -size * 0.3,
        display: 'block',
        flex: 'none',
        touchAction: 'none',
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || reducedMotion) return
        const state = clock.current
        const now = performance.now()
        state.introductionComplete = true
        draw.current(now, active)
        state.waves = state.waves.filter((wave) => now - wave.start < rippleDuration)
        if (state.waves.some((wave) => now - wave.start < 90)) return
        if (!state.dots.length) return
        state.waves.push(ripple(state.dots, pointerPosition(event.currentTarget, event), now))
        startLoop()
      }}
    />
  )
}
