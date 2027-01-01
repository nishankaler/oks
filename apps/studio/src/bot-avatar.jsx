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
    responseStart: null,
    working: false,
    doneUntil: 0,
    introductionComplete: false,
    shape: null,
    change: null,
    pointer: null,
    lastPointer: null,
    clicks: [],
    ripple: null,
    dizzyStart: 0,
    dizzyUntil: 0,
    flickStart: 0,
    flickUntil: 0,
    flickTilt: 0,
    pressing: false,
    pressValue: 0,
    pressVelocity: 0,
    lean: 0,
    leanVelocity: 0,
    hoverOffsets: [],
    hoverMoving: false,
    gazeX: 0,
    gazeY: 0,
    gazeVx: 0,
    gazeVy: 0,
    gazeMoving: false,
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
    if (current.reducedMotion) {
      state.pressValue = 0
      state.pressVelocity = 0
      state.lean = 0
      state.leanVelocity = 0
      state.hoverOffsets = []
      state.hoverMoving = false
      state.gazeX = (state.pointer?.x / 115 || 0) * 5
      state.gazeY = (state.pointer?.y / 115 || 0) * 4
      state.gazeVx = 0
      state.gazeVy = 0
      state.gazeMoving = false
    } else if (animated) {
      ;[state.pressValue, state.pressVelocity] = spring(
        state.pressValue,
        state.pressVelocity,
        state.pressing && current.size >= 40 ? 1 : 0,
        delta
      )
      ;[state.lean, state.leanVelocity] = spring(
        state.lean,
        state.leanVelocity,
        current.size < 40 && state.pointer ? (state.pointer.x / 115) * 0.055 : 0,
        delta
      )
      ;[state.popValue, state.popVelocity] = spring(
        state.popValue,
        state.popVelocity,
        state.time < state.popStart + 0.16 ? 1 : 0,
        delta,
        240,
        24
      )
      ;[state.gazeX, state.gazeVx] = spring(
        state.gazeX,
        state.gazeVx,
        state.pointer ? (state.pointer.x / 115) * 5 : 0,
        delta,
        180,
        25
      )
      ;[state.gazeY, state.gazeVy] = spring(
        state.gazeY,
        state.gazeVy,
        state.pointer ? (state.pointer.y / 115) * 4 : 0,
        delta,
        180,
        25
      )
      state.gazeMoving =
        Math.hypot(state.gazeX, state.gazeY) > 0.01 || Math.hypot(state.gazeVx, state.gazeVy) > 0.1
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
      introduction: animated && introducing,
      change: state.change,
      animate: animated,
      dark: screen < 0,
    })
    if (state.hoverOffsets.length !== frameData.dots.length)
      state.hoverOffsets = frameData.dots.map(() => ({ x: 0, y: 0, vx: 0, vy: 0 }))
    const hoverOffsets = state.hoverOffsets
    state.hoverMoving = false
    const pointer = state.pointer
    const hoverRadius = 0.35 * 230
    const hoverDistance = 0.08 * 230
    const rippleStart =
      state.ripple?.start === null ? (state.ripple.start = state.time) : state.ripple?.start
    const rippleAge = rippleStart === undefined ? Infinity : state.time - rippleStart
    const rippleSpeed = 2 * 230
    const rippleRadius = rippleAge * rippleSpeed
    const rippleActive = !current.reducedMotion && rippleAge >= 0 && rippleAge <= 0.7
    const dots = frameData.dots.map((dot, index) => {
      const offset = hoverOffsets[index]
      let targetX = 0
      let targetY = 0
      if (pointer && current.size >= 40 && !current.reducedMotion) {
        const dx = dot.x - pointer.x
        const dy = dot.y - pointer.y
        const distance = Math.hypot(dx, dy)
        if (distance > 0 && distance < hoverRadius) {
          const force = hoverDistance * (1 - distance / hoverRadius) ** 2
          targetX = (dx / distance) * force
          targetY = (dy / distance) * force
        }
      }
      if (animated && !current.reducedMotion) {
        ;[offset.x, offset.vx] = spring(offset.x, offset.vx, targetX, delta, 210, 27)
        ;[offset.y, offset.vy] = spring(offset.y, offset.vy, targetY, delta, 210, 27)
        const length = Math.hypot(offset.x, offset.y)
        if (length > hoverDistance) {
          offset.x = (offset.x / length) * hoverDistance
          offset.y = (offset.y / length) * hoverDistance
        }
        if (Math.hypot(offset.x, offset.y) > 0.05 || Math.hypot(offset.vx, offset.vy) > 0.2)
          state.hoverMoving = true
      } else if (current.reducedMotion) {
        offset.x = 0
        offset.y = 0
        offset.vx = 0
        offset.vy = 0
      }
      let x = dot.x + offset.x
      let y = dot.y + offset.y
      if (rippleActive) {
        const dx = dot.x - state.ripple.x
        const dy = dot.y - state.ripple.y
        const distance = Math.hypot(dx, dy)
        const after = rippleAge - distance / rippleSpeed
        if (distance > 0 && after >= 0) {
          const impulse =
            hoverDistance * 1.25 * Math.exp(-after / 0.7) * Math.cos((Math.PI * 2 * after) / 0.7)
          x += (dx / distance) * impulse
          y += (dy / distance) * impulse
        }
      }
      return { ...dot, x, y }
    })
    const paint = frameData.color
    const shading = context.createLinearGradient(-66, -77, 66, 77)
    shading.addColorStop(0, paint.base)
    shading.addColorStop(1, paint.accent || paint.base)
    const arrival = frameData.arrival
    const dizzyProgress = clamp((now - state.dizzyStart) / 1000, 0, 1)
    const dizzy = !current.reducedMotion && now < state.dizzyUntil
    const flickProgress = clamp((now - state.flickStart) / 420, 0, 1)
    const flick = !current.reducedMotion && now < state.flickUntil
      ? state.flickTilt * Math.exp(-3 * flickProgress) * Math.cos(8 * Math.PI * flickProgress)
      : 0
    context.save()
    if (dizzy) {
      context.translate(
        Math.sin(dizzyProgress * Math.PI * 16) * 4,
        Math.cos(dizzyProgress * Math.PI * 13) * 2.5
      )
    }
    context.rotate((current.size < 40 ? state.lean : 0) + flick +
      (dizzy ? Math.sin(dizzyProgress * Math.PI * 18) * 0.06 : 0))
    context.scale(
      1 + (current.reducedMotion ? 0 : state.pressValue * 0.1),
      1 - (current.reducedMotion ? 0 : state.pressValue * 0.12)
    )
    const popScale = 1 + (current.reducedMotion ? 0 : state.popValue * 0.08)
    context.scale(popScale, popScale)
    context.translate(0, (arrival.y - 0.08 * response) * 230)
    context.rotate((arrival.tilt * Math.PI) / 180 + (response * 7 * Math.PI) / 180)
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
    if (rippleActive && rippleRadius < 170) {
      context.globalAlpha = arrival.opacity * (1 - rippleRadius / 170)
      context.strokeStyle = paint.accent || paint.base
      context.lineWidth = 1.5
      context.beginPath()
      context.arc(state.ripple.x, state.ripple.y, rippleRadius, 0, 2 * Math.PI)
      context.stroke()
    }
    context.globalAlpha = arrival.opacity
    for (const [index, eye] of frameData.eyes.entries()) {
      const side = index ? 1 : -1
      const swirl = dizzy ? (1 - dizzyProgress) * 4 : 0
      const angle = dizzyProgress * Math.PI * 8 + (side < 0 ? 0 : Math.PI)
      const x = eye.x + state.gazeX + Math.cos(angle) * swirl
      const y = eye.y + state.gazeY + Math.sin(angle) * swirl
      const posed = { ...eye, x, y }
      context.beginPath()
      if (posed.oval) {
        context.ellipse(posed.x, posed.y, posed.width, posed.height, 0, 0, 2 * Math.PI)
      } else {
        for (const [index, sample] of perimeter.entries()) {
          const [x, y] = eyeEdge(posed, sample)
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
        (state.responseStart !== null && state.time < state.responseStart + 0.88) ||
        !!state.pointer ||
        state.hoverMoving ||
        state.gazeMoving ||
        state.pressing ||
        Math.abs(state.pressValue) > 0.015 ||
        Math.abs(state.pressVelocity) > 0.15 ||
        Math.abs(state.lean) > 0.001 ||
        Math.abs(state.leanVelocity) > 0.01 ||
        state.popUntil > state.time ||
        (state.ripple && (state.ripple.start === null || state.time < state.ripple.start + 0.7)) ||
        state.dizzyUntil > now ||
        state.flickUntil > now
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

  function updatePointer(event) {
    const state = clock.current
    state.introductionComplete = true
    const now = performance.now()
    const position = pointerPosition(event.currentTarget, event)
    if (size >= 40 && state.lastPointer) {
      const seconds = Math.max(0.001, (now - state.lastPointer.time) / 1000)
      const dx = position.x - state.lastPointer.x
      const dy = position.y - state.lastPointer.y
      if (Math.hypot(dx, dy) * size / 230 / seconds > 1.5 * size) {
        state.flickStart = now
        state.flickUntil = now + 420
        state.flickTilt = (Math.abs(dx) > Math.abs(dy) ? Math.sign(dx) : -Math.sign(dy)) * 0.12
      }
    }
    state.pointer = position
    state.lastPointer = { ...position, time: now }
    if (reducedMotion) draw.current(now, false)
    else startLoop()
  }

  function releasePointer(event) {
    const state = clock.current
    state.pressing = false
    if (event?.pointerId !== undefined && event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
    if (reducedMotion) draw.current(performance.now(), false)
    else startLoop()
  }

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
      onPointerEnter={(event) => {
        updatePointer(event)
      }}
      onPointerMove={updatePointer}
      onPointerLeave={(event) => {
        const state = clock.current
        state.pointer = null
        state.lastPointer = null
        state.pressing = false
        if (reducedMotion) draw.current(performance.now(), false)
        else startLoop()
        if (event.pointerId !== undefined && event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onPointerDown={(event) => {
        updatePointer(event)
        const state = clock.current
        const now = performance.now()
        if (!reducedMotion) {
          state.responseStart = state.time
          state.ripple = { ...pointerPosition(event.currentTarget, event), start: null }
          state.clicks = state.clicks.filter((time) => now - time <= 1200)
          state.clicks.push(now)
          if (size >= 40) state.pressing = true
          if (size >= 40 && state.clicks.length >= 3) {
            state.dizzyStart = now
            state.dizzyUntil = now + 1000
          }
        }
        if (event.pointerId !== undefined) {
          try {
            event.currentTarget.setPointerCapture(event.pointerId)
          } catch {}
        }
        else startLoop()
      }}
      onPointerUp={releasePointer}
      onPointerCancel={releasePointer}
    />
  )
}
