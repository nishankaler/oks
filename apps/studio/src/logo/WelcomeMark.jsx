import { memo, useLayoutEffect, useRef } from 'react'
import { sequence } from './choreography.mjs'
import { accessWarning, fps, opening, plan, prepareWarning, resting, settle } from './motion.mjs'

// Animate the same 72 circles throughout. Their fill follows the Studio theme,
// including custom backgrounds, without a video matte or per-frame React renders.
function animate(svg, transient) {
  const dots = Array.from(svg.children)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let idle, shown, current, next, work, warningDone, morphing
  let warmup = prepareWarning()
  let index = -1,
    position = 0,
    last = null
  let visible = false,
    background = false,
    paused = false,
    returning = false,
    animation = 0,
    preparation = 0
  let limitlessMode = false

  const skull = Object.freeze(
    [
      { x: -106, y: -44, r: 13 }, { x: -123, y: -71, r: 13 }, { x: -132, y: -101, r: 13 },
      { x: -135, y: -133, r: 13 }, { x: -130, y: -164, r: 13 }, { x: -118, y: -193, r: 13 },
      { x: -99, y: -219, r: 13 }, { x: -75, y: -239, r: 13 }, { x: -47, y: -254, r: 13 },
      { x: -16, y: -261, r: 13 }, { x: 16, y: -261, r: 13 }, { x: 47, y: -254, r: 13 },
      { x: 75, y: -239, r: 13 }, { x: 99, y: -219, r: 13 }, { x: 118, y: -193, r: 13 },
      { x: 130, y: -164, r: 13 }, { x: 135, y: -133, r: 13 }, { x: 132, y: -101, r: 13 },
      { x: 123, y: -71, r: 13 }, { x: 106, y: -44, r: 13 }, { x: -94, y: -14, r: 12 },
      { x: -74, y: 12, r: 11 }, { x: 94, y: -14, r: 12 }, { x: 74, y: 12, r: 11 },
      { x: -44, y: 28, r: 9 }, { x: -22, y: 28, r: 9 }, { x: 0, y: 28, r: 9 },
      { x: 22, y: 28, r: 9 }, { x: 44, y: 28, r: 9 }, { x: -40, y: 60, r: 10 },
      { x: -20, y: 60, r: 10 }, { x: 0, y: 60, r: 10 }, { x: 20, y: 60, r: 10 },
      { x: 40, y: 60, r: 10 }, { x: -50, y: -110, r: 31 }, { x: 50, y: -110, r: 31 },
      { x: -10, y: -40, r: 10 }, { x: 10, y: -40, r: 10 }, { x: -235, y: 113, r: 17 },
      { x: -225, y: 83, r: 17 }, { x: 225, y: 278, r: 17 }, { x: 235, y: 248, r: 17 },
      { x: -187, y: 113, r: 11 }, { x: -156, y: 125, r: 11 }, { x: -125, y: 136, r: 11 },
      { x: -93, y: 147, r: 11 }, { x: -62, y: 158, r: 11 }, { x: -31, y: 169, r: 11 },
      { x: 0, y: 181, r: 11 }, { x: 31, y: 192, r: 11 }, { x: 62, y: 203, r: 11 },
      { x: 93, y: 214, r: 11 }, { x: 125, y: 225, r: 11 }, { x: 156, y: 236, r: 11 },
      { x: 187, y: 248, r: 11 }, { x: 225, y: 83, r: 17 }, { x: 235, y: 113, r: 17 },
      { x: -235, y: 248, r: 17 }, { x: -225, y: 278, r: 17 }, { x: 187, y: 113, r: 11 },
      { x: 156, y: 125, r: 11 }, { x: 125, y: 136, r: 11 }, { x: 93, y: 147, r: 11 },
      { x: 62, y: 158, r: 11 }, { x: 31, y: 169, r: 11 }, { x: 0, y: 181, r: 11 },
      { x: -31, y: 192, r: 11 }, { x: -62, y: 203, r: 11 }, { x: -93, y: 214, r: 11 },
      { x: -125, y: 225, r: 11 }, { x: -156, y: 236, r: 11 }, { x: -187, y: 248, r: 11 },
    ].map((point) => Object.freeze({ ...point, opacity: 1, fill: 'var(--limitless-red)' }))
  )

  function paint(points) {
    if (shown === points) return
    shown = points
    for (let i = 0; i < dots.length; i++) {
      const dot = dots[i],
        p = points[i]
      dot.cx.baseVal.value = p.x
      dot.cy.baseVal.value = p.y
      dot.r.baseVal.value = p.r
      dot.style.opacity = p.opacity
      if (p.fill || p.red || dot.style.fill) {
        dot.style.fill = p.fill || (!p.red
          ? ''
          : p.red === 1
            ? 'var(--warning-red)'
            : 'color-mix(in oklab, currentColor, var(--warning-red) ' + (100 * p.red).toFixed(2) + '%)')
      }
    }
  }

  function morph(to, done) {
    cancelAnimationFrame(morphing)
    const from = shown || resting
    if (reduced.matches) {
      paint(to)
      done?.()
      return
    }
    const start = performance.now()
    const frame = (now) => {
      const t = Math.min(1, (now - start) / 650)
      const eased = t * t * (3 - 2 * t)
      paint(to.map((p, i) => ({
        ...p,
        x: from[i].x + (p.x - from[i].x) * eased,
        y: from[i].y + (p.y - from[i].y) * eased,
        r: from[i].r + (p.r - from[i].r) * eased,
      })))
      if (t < 1) morphing = requestAnimationFrame(frame)
      else {
        morphing = 0
        done?.()
      }
    }
    morphing = requestAnimationFrame(frame)
  }

  // Build only one effect ahead, using spare time between paints. If the
  // machine is busy the current effect holds its final pose until ready.
  function prepare(deadline) {
    preparation = 0
    if (limitlessMode) return
    do {
      if (!work) {
        if (warmup.next().done) {
          warmup = null
          break
        }
        continue
      }
      const step = work.next()
      if (step.done) {
        next = step.value
        work = null
        break
      }
    } while (deadline.timeRemaining() > 3)
    schedule()
  }

  function schedule() {
    if (limitlessMode || !visible || paused || reduced.matches) return
    if ((work || warmup) && !preparation) preparation = requestIdleCallback(prepare, { timeout: 50 })
    if ((current || next) && !animation) animation = requestAnimationFrame(tick)
  }

  function stop() {
    cancelAnimationFrame(animation)
    cancelAnimationFrame(morphing)
    cancelIdleCallback(preparation)
    animation = preparation = morphing = 0
    last = null
  }

  function tick(now) {
    animation = 0
    if (last !== null) position += (Math.min(50, Math.max(0, now - last)) * fps) / 1000
    last = now
    if (current && Math.round(position) >= current.length - 1) {
      position -= current.length - 1
      current = null
      returning = false
      if (warningDone) {
        warningDone(false)
        warningDone = null
      }
    }
    if (!current && next) {
      current = next
      next = null
      index = (index + 1) % sequence.length
      work = plan(sequence[index])
    }
    if (warningDone && transient) {
      const edge = Math.min(position, current.length - 1 - position)
      svg.style.opacity = Math.sin((Math.min(1, edge / 14) * Math.PI) / 2) ** 2
    }
    if (current) paint(current[Math.round(position)])
    else {
      paint(limitlessMode ? skull : resting)
      position = 0
      last = null
    }
    schedule()
  }

  function update() {
    stop()
    next = work = null
    if (limitlessMode) {
      paint(skull)
      return
    }
    if (reduced.matches || (!idle && !shown)) {
      warningDone?.(false)
      warningDone = null
      current = null
      returning = false
      position = 0
      paint(resting)
    } else if (idle) {
      // If text was erased mid-return, finish that path before restarting.
      index = shown ? 0 : -1
      work = plan(index === -1 ? opening : sequence[index])
    } else if (!warningDone && !returning && shown !== resting) {
      returning = true
      current = settle(shown)
      position = 0
    }
    schedule()
  }

  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    if (visible) schedule()
    else stop()
  })
  observer.observe(svg)
  const visibility = (event) => {
    // An unfocused window can remain fully visible on a second display.
    // Freeze its current pose and resume from the same frame on return.
    if (event?.type === 'blur') background = true
    paused = background || document.hidden || document.documentElement.hasAttribute('data-screen-locked')
    if (paused) stop()
    else schedule()
  }
  // Native pickers can return input without a matching window focus event.
  const resume = () => {
    if (!background) return
    background = false
    visibility()
  }
  visibility()
  window.addEventListener('blur', visibility)
  window.addEventListener('focus', resume)
  window.addEventListener('pointerdown', resume, true)
  window.addEventListener('keydown', resume, true)
  document.addEventListener('visibilitychange', visibility)
  document.addEventListener('studio:lockchange', visibility)
  reduced.addEventListener('change', update)
  return {
    warn(done) {
      if (limitlessMode || reduced.matches) return done(false)
      stop()
      current = accessWarning(shown || resting)
      warmup = null
      if (idle && !next && !work) work = plan(sequence[index < 0 ? 0 : index])
      position = 0
      returning = false
      warningDone = done
      schedule()
    },
    cancelWarning() {
      if (limitlessMode) {
        warningDone?.(false)
        warningDone = null
        return
      }
      if (!warningDone) return
      stop()
      warningDone = null
      returning = true
      current = settle(shown || resting)
      // Unwind a partial red sweep when the user changes back immediately.
      for (let f = 1; f < current.length - 1; f++) {
        current[f].forEach((dot, i) => {
          dot.red = (current[0][i].red || 0) * (1 - f / (current.length - 1))
        })
      }
      position = 0
      schedule()
    },
    setIdle(value) {
      idle = value
      update()
    },
    setLimitless(value) {
      if (limitlessMode === value) return
      stop()
      next = work = current = null
      if (value) warningDone?.(false)
      warningDone = null
      limitlessMode = value
      if (value) morph(skull)
      else morph(resting, update)
    },
    dispose() {
      stop()
      current = next = work = null
      observer.disconnect()
      window.removeEventListener('blur', visibility)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pointerdown', resume, true)
      window.removeEventListener('keydown', resume, true)
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('studio:lockchange', visibility)
      reduced.removeEventListener('change', update)
    },
  }
}

export const WelcomeMark = memo(function WelcomeMark({
  idle,
  warning,
  onWarningEnd,
  limitless = false,
  transient = false,
}) {
  const svg = useRef(null)
  const player = useRef(null)
  useLayoutEffect(() => {
    const logo = animate(svg.current, transient)
    player.current = logo
    return () => logo.dispose()
  }, [transient])
  useLayoutEffect(() => player.current.setIdle(idle), [idle])
  useLayoutEffect(() => player.current.setLimitless(limitless), [limitless])
  useLayoutEffect(() => {
    if (warning) player.current.warn(onWarningEnd)
    else player.current.cancelWarning()
  }, [warning, onWarningEnd])
  return (
    <svg
      ref={svg}
      className={transient ? 'brandMark accessAnimation' : 'brandMark'}
      style={transient ? { opacity: 0 } : undefined}
      data-limitless={limitless || undefined}
      role="img"
      aria-label="OpenKey Studio"
      viewBox="-312 -312 624 624"
      fill="currentColor"
    >
      {resting.map((_, i) => (
        <circle key={i} />
      ))}
    </svg>
  )
})
