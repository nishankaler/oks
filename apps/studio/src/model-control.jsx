import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, Plus, RefreshCw, Zap } from 'lucide-react'
import { effortLabel } from '../main/shared/effort.cjs'
import { modelSummary } from './model-specs'
import './model-control.css'

function EffortSlider({
  levels,
  model,
  value,
  change,
  icon,
  open,
  toggle,
  ariaControls,
  fast = false,
  setFast = () => {},
  canFast = false,
}) {
  const last = Math.max(1, levels.length - 1)
  const index = Math.max(0, levels.indexOf(value))
  const activeFast = fast && canFast
  const slider = useRef(null)
  const track = useRef(null)
  const knob = useRef(null)
  const hint = useRef(null)
  const pointer = useRef(null)
  const frame = useRef(0)
  const snap = useRef(null)
  const [dragging, setDragging] = useState(false)
  const pick = (i) => change(levels[Math.max(0, Math.min(levels.length - 1, i))])
  const labelFor = (i) => effortLabel(model, levels[i])
  const label = activeFast ? 'Fast' : labelFor(index)
  const positionFor = (i, useFast = activeFast) =>
    useFast ? 0 : canFast ? (i + 0.5) / (last + 0.5) : i / last
  const selectionAt = (position) => {
    if (canFast) {
      const level = position * (last + 0.5) - 0.5
      return {
        fast: level < -0.25,
        index: Math.max(0, Math.min(last, Math.round(level))),
      }
    }
    return { fast: false, index: Math.max(0, Math.min(last, Math.round(position * last))) }
  }
  const steps = {
    ArrowRight: 1,
    ArrowLeft: -1,
    ArrowUp: 1,
    ArrowDown: -1,
    Home: -levels.length,
    End: levels.length,
  }

  const resetPointer = () => {
    const active = pointer.current
    if (!active) return
    active.detent?.cancel()
    if (frame.current) cancelAnimationFrame(frame.current)
    frame.current = 0
    pointer.current = null
    if (canFast && active.fast !== active.initialFast) setFast(active.initialFast)
    snap.current = { index, fast: active.initialFast }
    setDragging(false)
  }

  const paintPointer = () => {
    frame.current = 0
    const active = pointer.current
    const trackNode = track.current
    const knobNode = knob.current
    if (!active?.moved || !trackNode || !knobNode) return
    const rect = trackNode.getBoundingClientRect()
    const travel = Math.max(0, rect.width - knobNode.offsetWidth)
    const position = Math.max(
      0,
      Math.min(1, (active.clientX - rect.left - knobNode.offsetWidth / 2) / Math.max(1, travel))
    )
    const { fast: nextFast, index: next } = selectionAt(position)
    const crossed = active.lastIndex !== next || active.fast !== nextFast
    active.lastIndex = next
    trackNode.style.setProperty('--at', String(position))
    trackNode.dataset.tier = levels[next]
    trackNode.toggleAttribute('data-fast', nextFast)
    for (const [i, stop] of trackNode.querySelectorAll(':scope > i').entries()) {
      stop.toggleAttribute('data-on', !nextFast && i <= next)
    }
    knobNode.style.transform = `translateX(${position * travel}px)`
    const nextLabel = nextFast ? 'Fast' : labelFor(next)
    slider.current?.setAttribute('aria-valuenow', String(next))
    slider.current?.setAttribute('aria-valuetext', nextLabel)
    slider.current?.setAttribute('title', nextLabel)
    if (hint.current) hint.current.textContent = nextLabel
    if (canFast && active.fast !== nextFast) {
      active.fast = nextFast
      setFast(nextFast)
    }
    if (crossed && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      active.detent?.cancel()
      active.detent = knobNode.animate(
        [
          { scale: '1' },
          { scale: '1.06', offset: 0.18 },
          { scale: '1.06', offset: 0.78 },
          { scale: '1', offset: 1 },
        ],
        { duration: 120, easing: 'ease-out' }
      )
    }
  }

  const queuePointerPaint = () => {
    if (!frame.current) frame.current = requestAnimationFrame(paintPointer)
  }

  useLayoutEffect(() => {
    if (dragging || !track.current || !knob.current) return
    const target = snap.current ?? { index, fast: activeFast }
    const targetIndex = Math.max(0, Math.min(last, target.index))
    const targetFast = canFast && target.fast
    const fraction = positionFor(targetIndex, targetFast)
    const trackNode = track.current
    const knobNode = knob.current
    const travel = Math.max(0, trackNode.clientWidth - knobNode.offsetWidth)
    trackNode.style.setProperty('--at', String(fraction))
    trackNode.dataset.tier = levels[targetIndex]
    trackNode.toggleAttribute('data-fast', targetFast)
    for (const [i, stop] of trackNode.querySelectorAll(':scope > i').entries()) {
      stop.toggleAttribute('data-on', !targetFast && i <= targetIndex)
    }
    knobNode.style.transform = `translateX(${fraction * travel}px)`
    const targetLabel = targetFast ? 'Fast' : labelFor(targetIndex)
    slider.current?.setAttribute('aria-valuenow', String(targetIndex))
    slider.current?.setAttribute('aria-valuetext', targetLabel)
    slider.current?.setAttribute('title', targetLabel)
    snap.current = null
  }, [activeFast, canFast, dragging, index, last, levels])

  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current)
      pointer.current?.detent?.cancel()
    },
    []
  )

  const pointerDown = (event) => {
    if (event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    pointer.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      clientX: event.clientX,
      moved: false,
      dragging: false,
      lastIndex: index,
      fast: activeFast,
      initialFast: activeFast,
      detent: null,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const pointerMove = (event) => {
    const active = pointer.current
    if (!active || active.id !== event.pointerId) return
    if (!active.moved && Math.hypot(event.clientX - active.x, event.clientY - active.y) <= 3) return
    active.moved = true
    active.clientX = event.clientX
    if (!active.dragging) {
      active.dragging = true
      setDragging(true)
    }
    queuePointerPaint()
  }

  const pointerUp = (event, canceled = false) => {
    const active = pointer.current
    if (!active || active.id !== event.pointerId) return
    if (frame.current) cancelAnimationFrame(frame.current)
    frame.current = 0
    let selection = { index, fast: active.fast }
    if (active.moved && !canceled) {
      const rect = track.current?.getBoundingClientRect()
      if (rect && knob.current) {
        const travel = Math.max(1, rect.width - knob.current.offsetWidth)
        const position = Math.max(
          0,
          Math.min(1, (event.clientX - rect.left - knob.current.offsetWidth / 2) / travel)
        )
        selection = selectionAt(position)
      }
    }
    pointer.current = null
    if (canceled) {
      if (canFast && active.fast !== active.initialFast) setFast(active.initialFast)
      selection = { index, fast: active.initialFast }
    } else if (active.moved && canFast && active.fast !== selection.fast) {
      setFast(selection.fast)
    }
    snap.current = selection
    setDragging(false)
    if (!active.moved && !canceled) toggle()
    else if (active.moved && !canceled) pick(selection.index)
  }

  return (
    <div
      ref={slider}
      className="effortInline modelLabel"
      role="slider"
      tabIndex={0}
      aria-label="Effort"
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={activeFast ? 0 : index}
      aria-valuetext={label}
      aria-haspopup="dialog"
      aria-controls={ariaControls}
      aria-expanded={open}
      title={label}
      data-value={model?.id || ''}
      data-effort={value}
      data-dragging={dragging || undefined}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={(event) => pointerUp(event, true)}
      onLostPointerCapture={resetPointer}
      onBlur={resetPointer}
      onClick={(event) => {
        if (event.detail) return
        toggle()
      }}
      onKeyDown={(event) => {
        if (!Object.hasOwn(steps, event.key)) {
          if (['Enter', ' '].includes(event.key)) {
            event.preventDefault()
            if (!event.repeat) toggle()
          }
          return
        }
        event.preventDefault()
        if (event.key === 'Home' || event.key === 'End') {
          if (activeFast) setFast(false)
          pick(event.key === 'Home' ? 0 : last)
        } else if (activeFast) {
          if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
            setFast(false)
            pick(0)
          }
        } else if (canFast && index === 0 && (event.key === 'ArrowLeft' || event.key === 'ArrowDown')) {
          setFast(true)
        } else {
          pick(index + steps[event.key])
        }
      }}
    >
      <div
        ref={track}
        className="effortTrack"
        data-tier={levels[index]}
        data-fast={activeFast || undefined}
        style={{ '--at': positionFor(index) }}
        aria-hidden="true"
      >
        <div className="effortFill" />
        {levels.map((level, i) => (
          <i
            key={level}
            style={{ '--stop': positionFor(i, false) }}
            data-on={!activeFast && i <= index ? '' : undefined}
          />
        ))}
        <div ref={knob} className="effortKnob">
          {activeFast ? <Zap className="effortFastIcon" size={14} /> : icon}
        </div>
        {dragging && canFast && (
          <span ref={hint} className="effortHint">
            {label}
          </span>
        )}
      </div>
    </div>
  )
}

export function ModelControl({ options, value, choose, effort }) {
  const id = useId()
  const root = useRef(null)
  const panel = useRef(null)
  const [open, setOpen] = useState(false)
  const closeControls = () => setOpen(false)
  const toggle = () => setOpen((current) => !current)
  useEffect(() => {
    const show = () => setOpen(true)
    const outside = (event) => {
      if (!root.current?.contains(event.target)) setOpen(false)
    }
    const keydown = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('openModelMenu', show)
    window.addEventListener('closeModelMenu', closeControls)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', keydown, true)
    return () => {
      window.removeEventListener('openModelMenu', show)
      window.removeEventListener('closeModelMenu', closeControls)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', keydown, true)
    }
  }, [])
  const models = options.filter((row) => row[4])
  const actions = options
    .filter((row) => row[0] && !row[4])
    .map(([key, name]) => [
      key,
      key === 'add'
        ? name.startsWith('Reconnect')
          ? 'Reconnect'
          : name.startsWith('Sync')
            ? 'Sync'
            : name.startsWith('Add')
              ? 'Add key'
              : name.startsWith('Sign in')
                ? 'Sign in'
                : name
        : 'Add model',
      key === 'add' ? <RefreshCw /> : <Plus />,
    ])
  const selected = models.find((option) => option[0] === value)
  const slider =
    effort || {
      levels: ['default'],
      value: 'default',
      model: selected?.[4],
      change: () => {},
    }
  const row = ([key, name, icon, detail, model]) => (
    <button
      key={key}
      type="button"
      className="modelRow"
      data-model={model ? key : undefined}
      data-action={model ? undefined : key}
      aria-pressed={model ? key === value : undefined}
      title={model ? detail : undefined}
      onClick={() => {
        choose(key)
        setOpen(false)
      }}
    >
      {icon}
      <span className="modelRowText">
        <span className="modelRowName">{name}</span>
        {model && (
          <small className="modelMeta">
            {detail}
            {detail && modelSummary(model) ? ' · ' : ''}
            {modelSummary(model)}
          </small>
        )}
      </span>
      {model && key === value && <Check />}
    </button>
  )
  return (
    <div ref={root} className="modelControlWrap" data-open={open || undefined}>
      <div className="modelPill" data-open={open || undefined}>
        <div
          ref={panel}
          id={id}
          className="modelPanel"
          role="dialog"
          aria-label="Choose model"
          data-open={open || undefined}
          hidden={!open}
          onKeyDown={(event) => {
            if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
            const rows = [...panel.current.querySelectorAll('.modelRow')]
            const step = event.key === 'ArrowDown' ? 1 : -1
            event.preventDefault()
            rows[(rows.indexOf(event.target) + step + rows.length) % rows.length]?.focus()
          }}
        >
          <div className="modelRows">{models.map(row)}</div>
          <div className="modelActions">{actions.map(row)}</div>
        </div>
        <EffortSlider {...slider} icon={selected?.[2]} open={open} toggle={toggle} ariaControls={id} />
      </div>
    </div>
  )
}
