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
  ultrafast = false,
  setUltrafast = () => {},
  canUltrafast = false,
}) {
  const last = Math.max(1, levels.length - 1)
  const index = Math.max(0, levels.indexOf(value))
  const activeUltrafast = ultrafast && canUltrafast
  const activeFast = (fast || ultrafast) && (canFast || canUltrafast)
  const activeSpeed = activeUltrafast ? 'ultrafast' : activeFast ? 'fast' : ''
  const slider = useRef(null)
  const track = useRef(null)
  const knob = useRef(null)
  const pointer = useRef(null)
  const frame = useRef(0)
  const snap = useRef(null)
  const [dragging, setDragging] = useState(false)
  const pick = (i) => change(levels[Math.max(0, Math.min(levels.length - 1, i))])
  const labelFor = (i) => effortLabel(model, levels[i])
  const label = labelFor(index) + (activeSpeed ? ' · ' + (activeUltrafast ? 'Ultrafast' : 'Fast') : '')
  const positionFor = (i) => i / last
  const selectionAt = (position) => Math.max(0, Math.min(last, Math.round(position * last)))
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
    if (frame.current) cancelAnimationFrame(frame.current)
    clearTimeout(active.dipTimer)
    active.detent?.cancel()
    if (knob.current) knob.current.style.translate = '0 0'
    frame.current = 0
    pointer.current = null
    if (active.speed !== active.initialSpeed) {
      setFast(active.initialSpeed !== '')
      setUltrafast(active.initialSpeed === 'ultrafast')
    }
    snap.current = { index, speed: active.initialSpeed }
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
    const next = active.axis === 'horizontal' ? selectionAt(position) : active.lastIndex
    if (active.axis === 'horizontal') {
      trackNode.style.setProperty('--at', String(position))
      knobNode.style.transform = `translateX(${position * travel}px)`
    }
    const deltaY = active.clientY - active.y
    let nextSpeed = active.speed
    if ((canFast || canUltrafast) && active.axis === 'vertical') {
      if (active.initialSpeed === 'ultrafast')
        nextSpeed =
          canUltrafast && deltaY > -18
            ? 'ultrafast'
            : canFast && canUltrafast && deltaY > -36
              ? 'fast'
              : ''
      else if (active.initialSpeed === 'fast')
        nextSpeed = canUltrafast && deltaY >= 18 ? 'ultrafast' : deltaY <= -18 ? '' : 'fast'
      else
        nextSpeed =
          canUltrafast && deltaY >= 36
            ? 'ultrafast'
            : canFast && deltaY >= 18
              ? 'fast'
              : ''
    }
    const crossedLevel = active.axis === 'horizontal' && active.lastIndex !== next
    const crossedFast = active.speed !== nextSpeed
    const nextFast = nextSpeed !== ''
    active.lastIndex = next
    trackNode.dataset.tier = levels[next]
    trackNode.toggleAttribute('data-fast', nextFast)
    for (const [i, stop] of trackNode.querySelectorAll(':scope > i').entries())
      stop.toggleAttribute('data-on', i <= next)
    const nextLabel = labelFor(next) + (nextSpeed ? ' · ' + (nextSpeed === 'ultrafast' ? 'Ultrafast' : 'Fast') : '')
    slider.current?.setAttribute('aria-valuenow', String(next))
    slider.current?.setAttribute('aria-valuetext', nextLabel)
    if (crossedFast) {
      active.speed = nextSpeed
      active.fast = nextFast
      setFast(nextFast)
      setUltrafast(nextSpeed === 'ultrafast')
      if (
        !active.fastBumped &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        active.fastBumped = true
        knobNode.style.translate = '0 4px'
        clearTimeout(active.dipTimer)
        active.dipTimer = setTimeout(() => {
          if (knobNode.isConnected) knobNode.style.translate = '0 0'
        }, 120)
        active.detent?.cancel()
        active.detent = knobNode.animate(
          [
            { scale: '1' },
            { scale: '1.06', offset: 0.18 },
            { scale: '1.06', offset: 0.78 },
            { scale: '1' },
          ],
          { duration: 120, easing: 'ease-out' }
        )
      }
    }
    if (crossedLevel && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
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
    const target = snap.current ?? { index, speed: activeSpeed }
    const targetIndex = Math.max(0, Math.min(last, target.index))
    const targetSpeed = canFast || canUltrafast ? target.speed : ''
    const targetFast = targetSpeed !== ''
    const fraction = positionFor(targetIndex)
    const trackNode = track.current
    const knobNode = knob.current
    const travel = Math.max(0, trackNode.clientWidth - knobNode.offsetWidth)
    trackNode.style.setProperty('--at', String(fraction))
    trackNode.dataset.tier = levels[targetIndex]
    trackNode.toggleAttribute('data-fast', targetFast)
    for (const [i, stop] of trackNode.querySelectorAll(':scope > i').entries()) {
      stop.toggleAttribute('data-on', i <= targetIndex)
    }
    knobNode.style.transform = `translateX(${fraction * travel}px)`
    const targetLabel =
      labelFor(targetIndex) +
      (targetSpeed ? ' · ' + (targetSpeed === 'ultrafast' ? 'Ultrafast' : 'Fast') : '')
    slider.current?.setAttribute('aria-valuenow', String(targetIndex))
    slider.current?.setAttribute('aria-valuetext', targetLabel)
    snap.current = null
  }, [activeFast, activeSpeed, canFast, canUltrafast, dragging, index, last, levels])

  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current)
      clearTimeout(pointer.current?.dipTimer)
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
      speed: activeSpeed,
      initialSpeed: activeSpeed,
      fast: activeFast,
      initialFast: activeFast,
      detent: null,
      axis: null,
      fastBumped: false,
      dipTimer: null,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const pointerMove = (event) => {
    const active = pointer.current
    if (!active || active.id !== event.pointerId) return
    if (!active.moved && Math.hypot(event.clientX - active.x, event.clientY - active.y) <= 3) return
    active.moved = true
    active.clientX = event.clientX
    active.clientY = event.clientY
    if (!active.axis && Math.hypot(event.clientX - active.x, event.clientY - active.y) >= 6)
      active.axis =
        Math.abs(event.clientX - active.x) >= Math.abs(event.clientY - active.y)
          ? 'horizontal'
          : 'vertical'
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
    active.clientX = event.clientX
    active.clientY = event.clientY
    if (!active.axis && Math.hypot(event.clientX - active.x, event.clientY - active.y) >= 6)
      active.axis =
        Math.abs(event.clientX - active.x) >= Math.abs(event.clientY - active.y)
          ? 'horizontal'
          : 'vertical'
    if (active.axis === 'vertical' && (canFast || canUltrafast)) {
      const deltaY = active.clientY - active.y
      active.speed =
        active.initialSpeed === 'ultrafast'
          ? canUltrafast && deltaY > -18
            ? 'ultrafast'
            : canFast && canUltrafast && deltaY > -36
              ? 'fast'
              : ''
          : active.initialSpeed === 'fast'
            ? canUltrafast && deltaY >= 18
              ? 'ultrafast'
              : deltaY <= -18
                ? ''
                : 'fast'
            : canUltrafast && deltaY >= 36
              ? 'ultrafast'
              : canFast && deltaY >= 18
                ? 'fast'
                : ''
    }
    let selection = { index: active.lastIndex, speed: active.speed }
    if (active.axis === 'horizontal' && !canceled) {
      const rect = track.current?.getBoundingClientRect()
      if (rect && knob.current) {
        const travel = Math.max(1, rect.width - knob.current.offsetWidth)
        const position = Math.max(
          0,
          Math.min(1, (event.clientX - rect.left - knob.current.offsetWidth / 2) / travel)
        )
        selection = { index: selectionAt(position), speed: active.initialSpeed }
      }
    }
    pointer.current = null
    if (canceled) {
      clearTimeout(active.dipTimer)
      if (knob.current) knob.current.style.translate = '0 0'
      if (active.speed !== active.initialSpeed) {
        setFast(active.initialSpeed !== '')
        setUltrafast(active.initialSpeed === 'ultrafast')
      }
      selection = { index, speed: active.initialSpeed }
    } else if (active.moved && active.speed !== active.initialSpeed) {
      setFast(selection.speed !== '')
      setUltrafast(selection.speed === 'ultrafast')
    }
    snap.current = selection
    setDragging(false)
    if (!active.moved && !canceled) toggle()
    else if (active.moved && !canceled) pick(selection.index)
  }

  return (
    <div className="effortControlRow">
      <span className="effortSpeedMarker">
        {canFast && (
          <button
            type="button"
            className="effortSpeedButton"
            aria-label={'Speed: ' + (activeUltrafast ? 'Ultrafast' : activeFast ? 'Fast' : 'Normal')}
            aria-pressed={activeFast}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation()
              if (activeUltrafast) {
                setFast(false)
                setUltrafast(false)
              } else if (activeFast && canUltrafast) {
                setFast(true)
                setUltrafast(true)
              } else if (activeFast) {
                setFast(false)
                setUltrafast(false)
              } else {
                setFast(true)
                setUltrafast(false)
              }
            }}
          >
            {activeUltrafast ? (
              <span className="effortSpeedMarkerTriple" aria-hidden="true">
                {[0, 1, 2].map((key) => (
                  <Zap key={key} size={9} strokeWidth={1.5} fill="currentColor" />
                ))}
              </span>
            ) : (
              <Zap
                size={12}
                strokeWidth={1.5}
                fill={activeFast ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
            )}
          </button>
        )}
      </span>
      <div
        ref={slider}
        className="effortInline modelLabel"
        role="slider"
        tabIndex={0}
        aria-label="Effort"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={index}
        aria-valuetext={label}
        aria-haspopup="dialog"
        aria-controls={ariaControls}
        aria-expanded={open}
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
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            if (canFast || canUltrafast) {
              setFast(event.key === 'ArrowUp' && canFast)
              setUltrafast(false)
            }
          } else if (event.key === 'Home' || event.key === 'End') {
            pick(event.key === 'Home' ? 0 : last)
          } else pick(index + steps[event.key])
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
              style={{ '--stop': positionFor(i) }}
              data-on={i <= index ? '' : undefined}
            />
          ))}
          <div ref={knob} className="effortKnob">
            {icon}
          </div>
        </div>
      </div>
    </div>
  )
}

export function ModelControl({
  options,
  value,
  choose,
  effort,
  label = 'Auto',
  mode = '',
  chooseMode = () => {},
  limitlessDisabled = false,
  limitlessHint = '',
}) {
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
          <div className="modelModeSwitch" role="group" aria-label="Model mode">
            <button
              type="button"
              aria-pressed={mode === 'auto'}
              onClick={() => chooseMode('auto')}
            >
              {label}
            </button>
            <button
              type="button"
              aria-pressed={mode === 'limitless'}
              disabled={limitlessDisabled}
              title={limitlessDisabled ? limitlessHint : undefined}
              onClick={() => chooseMode('limitless')}
            >
              Limitless
            </button>
          </div>
          {limitlessDisabled && <small className="modelModeHint">{limitlessHint}</small>}
          <div className="modelListTitle">Choose a model</div>
          <div className="modelRows">{models.map(row)}</div>
          <div className="modelActions">{actions.map(row)}</div>
        </div>
        <EffortSlider {...slider} icon={selected?.[2]} open={open} toggle={toggle} ariaControls={id} />
      </div>
    </div>
  )
}
