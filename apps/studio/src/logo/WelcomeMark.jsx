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
    preparation = 0,
    skullFrame = 0,
    skullLast = null,
    skullMotion = null,
    idleTime = 0,
    nextChatterAt = 0,
    chatterStart = null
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
      if (p.limitlessTint !== undefined) {
        const tint = Math.max(0, Math.min(1, p.limitlessTint))
        dot.style.fill =
          tint === 0
            ? ''
            : tint === 1
              ? 'var(--limitless-red)'
              : `color-mix(in oklab, currentColor, var(--limitless-red) ${(100 * tint).toFixed(2)}%)`
      } else if (p.fill || p.red || dot.style.fill) {
        dot.style.fill = p.fill || (!p.red
          ? ''
          : p.red === 1
            ? 'var(--warning-red)'
            : 'color-mix(in oklab, currentColor, var(--warning-red) ' + (100 * p.red).toFixed(2) + '%)')
      }
    }
  }

  const clamp = (value) => Math.max(0, Math.min(1, value))
  const easeOut = (value) => 1 - (1 - clamp(value)) ** 3
  const easeOutBack = (value) => {
    const t = clamp(value)
    const c1 = 1.25
    return 1 + (c1 + 1) * (t - 1) ** 3 + c1 * (t - 1) ** 2
  }
  const pose = () => (shown || resting).map((point) => ({ ...point }))
  const distance = (point) => Math.hypot(point.x, point.y)
  const entranceDelay = (i) =>
    (i >= 38 ? 360 : 0) + (distance(skull[i]) / 360) * 120
  const exitDelay = (i) =>
    i >= 38 ? (distance(skull[i]) / 360) * 80 : 250 + (distance(skull[i]) / 300) * 100

  function entranceFrame(motion) {
    const elapsed = motion.elapsed
    if (elapsed < 220) {
      const burst = easeOut(elapsed / 220)
      paint(
        motion.from.map((point) => ({
          ...point,
          x: point.x * (1 + burst * 0.15),
          y: point.y * (1 + burst * 0.15),
          opacity: point.opacity ?? 1,
          limitlessTint: burst * 0.52,
        }))
      )
      return
    }
    if (elapsed < 1100) {
      paint(
        skull.map((target, i) => {
          const delay = entranceDelay(i)
          const progress = clamp((elapsed - 220 - delay) / (880 - delay))
          const eased = easeOutBack(progress)
          const from = motion.from[i]
          const startX = from.x * 1.15
          const startY = from.y * 1.15
          return {
            ...target,
            x: startX + (target.x - startX) * eased,
            y: startY + (target.y - startY) * eased,
            r: from.r + (target.r - from.r) * eased,
            limitlessTint: 0.52 + 0.48 * clamp(eased),
          }
        })
      )
      return
    }
    if (!motion.flashing) {
      motion.flashing = true
      paint(skull.map((point) => ({ ...point, fill: '#ff3b3b' })))
      return
    }
    paint(skull)
    skullMotion = null
    idleTime = 0
    nextChatterAt = 5000 + Math.random() * 2000
    chatterStart = null
  }

  function exitFrame(motion) {
    if (motion.elapsed >= 1050) {
      paint(resting)
      svg.style.opacity = transient ? '0' : ''
      skullMotion = null
      update()
      return
    }
    paint(
      motion.from.map((from, i) => {
        const delay = exitDelay(i)
        const progress = clamp((motion.elapsed - delay) / (1050 - delay))
        const eased = easeOutBack(progress)
        const target = resting[i]
        const bones = i >= 38
        return {
          ...target,
          x: from.x + (target.x - from.x) * eased,
          y: from.y + (target.y - from.y) * eased,
          r: from.r + (target.r - from.r) * eased,
          opacity: (from.opacity ?? 1) * (1 - (bones ? 0.72 : 0.34) * Math.sin(Math.PI * progress)),
          limitlessTint: 1 - clamp(eased),
        }
      })
    )
  }

  function idleFrame() {
    const phase = idleTime % 1600
    const first = phase < 180 ? Math.sin((Math.PI * phase) / 180) : 0
    const second = phase >= 300 && phase < 450 ? Math.sin((Math.PI * (phase - 300)) / 150) : 0
    if (chatterStart === null && idleTime >= nextChatterAt) {
      chatterStart = idleTime
      nextChatterAt = idleTime + 5000 + Math.random() * 2000
    }
    let jaw = 0
    if (chatterStart !== null) {
      const step = Math.floor((idleTime - chatterStart) / 60)
      if (step >= 6) chatterStart = null
      else jaw = step % 2 === 0 ? 6 : 0
    }
    const scale = 1 + 0.025 * Math.max(first, second)
    paint(
      skull.map((point, i) => ({
        ...point,
        x: point.x * scale,
        y: point.y * scale + (i >= 20 && i <= 33 ? jaw : 0),
        r: point.r * scale * (i === 34 || i === 35 ? 1 + 0.12 * first + 0.06 * second : 1),
      }))
    )
  }

  function tickSkull(now) {
    skullFrame = 0
    if (!visible || paused || reduced.matches) {
      skullLast = null
      return
    }
    const delta = skullLast === null ? 0 : Math.min(50, Math.max(0, now - skullLast))
    skullLast = now
    if (skullMotion) {
      skullMotion.elapsed += delta
      if (skullMotion.kind === 'enter') entranceFrame(skullMotion)
      else exitFrame(skullMotion)
    } else if (limitlessMode) {
      idleTime += delta
      idleFrame()
    }
    if (limitlessMode || skullMotion) skullFrame = requestAnimationFrame(tickSkull)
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
    if (!visible || paused) return
    if (limitlessMode || skullMotion) {
      if (!reduced.matches && !skullFrame) skullFrame = requestAnimationFrame(tickSkull)
      return
    }
    if (reduced.matches) return
    if ((work || warmup) && !preparation) preparation = requestIdleCallback(prepare, { timeout: 50 })
    if ((current || next) && !animation) animation = requestAnimationFrame(tick)
  }

  function stop() {
    cancelAnimationFrame(animation)
    cancelAnimationFrame(skullFrame)
    cancelIdleCallback(preparation)
    animation = preparation = skullFrame = 0
    last = null
    skullLast = null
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
    if (limitlessMode || skullMotion) {
      if (!reduced.matches) {
        schedule()
        return
      }
      stop()
      const exiting = skullMotion?.kind === 'exit'
      skullMotion = null
      svg.style.opacity = transient ? '0' : ''
      if (limitlessMode) {
        paint(skull)
        return
      }
      if (exiting) paint(resting)
    }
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
      if (limitlessMode || skullMotion || reduced.matches) return done(false)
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
      const from = value ? resting : pose()
      if (value) warningDone?.(false)
      warningDone = null
      limitlessMode = value
      svg.style.opacity = transient ? '0' : ''
      idleTime = 0
      chatterStart = null
      if (reduced.matches) {
        skullMotion = null
        paint(value ? skull : resting)
        if (!value) update()
        return
      }
      skullMotion = { kind: value ? 'enter' : 'exit', elapsed: 0, from }
      if (value) nextChatterAt = 0
      schedule()
    },
    dispose() {
      stop()
      current = next = work = null
      skullMotion = null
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
