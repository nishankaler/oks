import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { changeShape, faceFrame, eyeEdge, perimeter, swimTempo } from './bot-face.mjs'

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
    responseStart: null,
    working: false,
    doneUntil: 0,
    shape: null,
    change: null,
  })
  const screen = useSyncExternalStore(watchDisplay, display)
  const [reaction, setReaction] = useState(0)
  const props = useRef(null)
  const draw = useRef(() => {})
  const [inViewport, setInViewport] = useState(true)
  const [visible, setVisible] = useState(() => !document.hidden)
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
  const active = size >= 20 && inViewport && visible && !reducedMotion
  props.current = { value, expression, working, completed, attention, size, introduction, reducedMotion }

  draw.current = (now, animated = active) => {
    const element = canvas.current
    if (!element) return
    const current = props.current
    const state = clock.current
    const dpr = Math.abs(screen)
    const width = Math.max(1, Math.round(current.size * dpr))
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
    if (!animated) state.last = null
    else {
      if (state.last === null) state.last = now
      else {
        state.time += Math.max(0, Math.min(0.1, (now - state.last) / 1000))
        state.last = now
      }
    }
    const shape = current.value.split('/')[0]
    const elapsed = current.introduction ? Math.max(0, state.time - 0.35) : state.time
    if (!animated || !current.introduction) state.change = null
    else if (state.shape && shape !== state.shape)
      state.change = changeShape(state.shape, shape, elapsed, state.change)
    state.shape = shape
    if (current.working || current.attention || !current.completed || !animated) state.doneUntil = 0
    else if (state.working && !current.expression) state.doneUntil = state.time + 1.6
    state.working = current.working
    const target = current.attention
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
    const reactionTime =
      animated && state.responseStart !== null ? state.time - state.responseStart : Infinity
    const response =
      reactionTime >= 0 && reactionTime <= 0.88
        ? Math.sin((reactionTime * 2 * Math.PI) / 0.88) * Math.exp(-3 * reactionTime) * 1.65
        : 0
    const frameData = faceFrame({
      value: current.value,
      expression: state.expression,
      time: animated ? state.time : 0,
      phaseShift: state.phaseShift,
      response,
      previousExpression: progress < 1 ? state.previousExpression : undefined,
      expressionProgress: progress,
      introduction: current.introduction,
      change: state.change,
      animate: animated,
      dark: screen < 0,
    })
    const paint = frameData.color
    const shading = context.createLinearGradient(-66, -77, 66, 77)
    shading.addColorStop(0, paint.base)
    shading.addColorStop(1, paint.accent || paint.base)
    const arrival = frameData.arrival
    context.save()
    context.translate(0, (arrival.y - 0.08 * response) * 230)
    context.rotate((arrival.tilt * Math.PI) / 180 + (response * 7 * Math.PI) / 180)
    context.scale(arrival.width, arrival.height)
    context.globalAlpha = arrival.opacity
    context.fillStyle = shading
    // Group consecutive equal-alpha dots as on iOS. Each circle needs its
    // own subpath, otherwise Canvas connects the centers into a filled shape.
    let opacity
    for (const dot of frameData.dots) {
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

  useEffect(() => {
    const state = clock.current
    state.last = null
    const running = () =>
      active &&
      (size >= 40 ||
        introduction ||
        working ||
        attention ||
        (expression && !['idle', 'sad', 'sleepy', 'concerned'].includes(expression)) ||
        (completed && (state.working || (state.doneUntil > 0 && state.time < state.doneUntil + 0.24))) ||
        (state.responseStart !== null && state.time < state.responseStart + 0.88))
    draw.current(performance.now(), !!running())
    if (!running()) return
    const interval = 1000 / (size < 48 ? 18 : size < 100 ? 24 : 30)
    const stop = subscribe((now) => {
      if (state.last !== null && now - state.last < interval - 0.8) return
      const animate = !!running()
      draw.current(now, animate)
      if (!animate) stop()
    })
    return stop
  }, [active, value, expression, working, completed, attention, size, introduction, reaction, screen])

  return (
    <canvas
      ref={canvas}
      className={['botAvatar', className].filter(Boolean).join(' ')}
      data-outline={value.split('/')[0]}
      data-ink={value.split('/')[1]}
      width={Math.max(1, Math.round(size * (window.devicePixelRatio || 1)))}
      height={Math.max(1, Math.round(size * (window.devicePixelRatio || 1)))}
      aria-hidden="true"
      style={{ width: size, height: size, display: 'block', flex: 'none' }}
      onClick={() => {
        if (!active) return
        clock.current.responseStart = clock.current.time
        setReaction((count) => count + 1)
      }}
    />
  )
}
