import { useEffect, useId, useRef, useState } from 'react'
import { Check, Plus, RefreshCw } from 'lucide-react'
import { effortLabel } from '../main/shared/effort.cjs'
import { modelSummary } from './model-specs'
import './model-control.css'

function EffortSlider({ levels, model, value, change, icon, open, toggle, ariaControls }) {
  const last = Math.max(1, levels.length - 1)
  const index = Math.max(0, levels.indexOf(value))
  const track = useRef(null)
  const pointer = useRef(null)
  const [drag, move] = useState(null)
  const at = drag ?? index
  const pick = (i) => change(levels[Math.max(0, Math.min(levels.length - 1, i))])
  const steps = {
    ArrowRight: 1,
    ArrowLeft: -1,
    ArrowUp: 1,
    ArrowDown: -1,
    Home: -levels.length,
    End: levels.length,
  }
  const label = effortLabel(model, levels[Math.round(at)])
  const updatePointer = (event) => {
    const rect = track.current?.getBoundingClientRect()
    if (!rect) return
    const thumb = 22
    const position = Math.max(0, Math.min(1, (event.clientX - rect.left - thumb / 2) / Math.max(1, rect.width - thumb)))
    const next = Math.round(position * last)
    move(next)
    if (next !== index) pick(next)
  }
  const pointerDown = (event) => {
    if (event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const pointerMove = (event) => {
    const active = pointer.current
    if (!active || active.id !== event.pointerId) return
    if (!active.moved && Math.hypot(event.clientX - active.x, event.clientY - active.y) <= 3) return
    active.moved = true
    updatePointer(event)
  }
  const pointerUp = (event, canceled = false) => {
    const active = pointer.current
    if (!active || active.id !== event.pointerId) return
    if (active.moved && !canceled) updatePointer(event)
    pointer.current = null
    move(null)
    if (!active.moved && !canceled) {
      toggle()
    }
  }
  return (
    <div
      className="effortInline modelLabel"
      role="slider"
      tabIndex={0}
      aria-label="Effort"
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={Math.round(at)}
      aria-valuetext={label}
      aria-haspopup="dialog"
      aria-controls={ariaControls}
      aria-expanded={open}
      title={label}
      data-value={model?.id || ''}
      data-effort={value}
      data-dragging={drag !== null || undefined}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={(event) => pointerUp(event, true)}
      onLostPointerCapture={() => {
        pointer.current = null
        move(null)
      }}
      onBlur={() => {
        pointer.current = null
        move(null)
      }}
      onClick={(event) => {
        if (event.detail) return
        toggle()
      }}
      onKeyDown={(event) => {
        if (Object.hasOwn(steps, event.key)) {
          event.preventDefault()
          pick(index + steps[event.key])
        } else if (['Enter', ' '].includes(event.key)) {
          event.preventDefault()
          if (!event.repeat) toggle()
        }
      }}
    >
      <div
        ref={track}
        className="effortTrack"
        data-tier={levels[Math.round(at)]}
        style={{ '--at': at / last }}
        aria-hidden="true"
      >
        <div className="effortFill" />
        {levels.map((level, i) => (
          <i key={level} style={{ '--stop': i / last }} data-on={i <= at || undefined} />
        ))}
        <div className="effortKnob">{icon}</div>
        {drag !== null && <span className="effortHint">{label}</span>}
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
