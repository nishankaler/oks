import { memo, useLayoutEffect, useRef } from 'react'
import { sequence } from './choreography.mjs'
import { accessWarning, fps, opening, plan, prepareWarning, resting, settle } from './motion.mjs'

// Animate the same 72 circles throughout. Their fill follows the Studio theme,
// including custom backgrounds, without a video matte or per-frame React renders.
function animate(svg, transient) {
  const dots = Array.from(svg.children)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let idle, shown, current, next, work, warningDone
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
      if (p.red || dot.style.fill) {
        dot.style.fill = !p.red
          ? ''
          : p.red === 1
            ? 'var(--warning-red)'
            : 'color-mix(in oklab, currentColor, var(--warning-red) ' + (100 * p.red).toFixed(2) + '%)'
      }
    }
  }

  // Build only one effect ahead, using spare time between paints. If the
  // machine is busy the current effect holds its final pose until ready.
  function prepare(deadline) {
    preparation = 0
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
    if (!visible || paused || reduced.matches) return
    if ((work || warmup) && !preparation) preparation = requestIdleCallback(prepare, { timeout: 50 })
    if ((current || next) && !animation) animation = requestAnimationFrame(tick)
  }

  function stop() {
    cancelAnimationFrame(animation)
    cancelIdleCallback(preparation)
    animation = preparation = 0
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
      paint(resting)
      position = 0
      last = null
    }
    schedule()
  }

  function update() {
    stop()
    next = work = null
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
      if (reduced.matches) return done(false)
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

export const WelcomeMark = memo(function WelcomeMark({ idle, warning, onWarningEnd, transient = false }) {
  const svg = useRef(null)
  const player = useRef(null)
  useLayoutEffect(() => {
    const logo = animate(svg.current, transient)
    player.current = logo
    return () => logo.dispose()
  }, [transient])
  useLayoutEffect(() => player.current.setIdle(idle), [idle])
  useLayoutEffect(() => {
    if (warning) player.current.warn(onWarningEnd)
    else player.current.cancelWarning()
  }, [warning, onWarningEnd])
  return (
    <svg
      ref={svg}
      className={transient ? 'brandMark accessAnimation' : 'brandMark'}
      style={transient ? { opacity: 0 } : undefined}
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
