import { useEffect, useId, useRef, useState } from 'react'
import { Check, Plus, RefreshCw } from 'lucide-react'
import { effortLabel } from '../main/shared/effort.cjs'
import { modelSummary } from './model-specs'
import './model-control.css'

function EffortSlider({ levels, model, value, change }) {
  const last = Math.max(1, levels.length - 1)
  const index = Math.max(0, levels.indexOf(value))
  // The knob follows the pointer freely, then glides to the nearest level.
  const [drag, move] = useState(null)
  const pick = (i) => change(levels[Math.max(0, Math.min(levels.length - 1, i))])
  const steps = {
    ArrowRight: 1,
    ArrowLeft: -1,
    ArrowUp: 1,
    ArrowDown: -1,
    Home: -levels.length,
    End: levels.length,
  }
  const label = effortLabel(model, levels[Math.round(drag ?? index)])
  return (
    <div className="effortInline" data-dragging={drag !== null || undefined}>
      <div className="effortTrack" style={{ '--at': (drag ?? index) / last }} title={label}>
        <div className="effortFill" />
        {levels.map((level, i) => (
          <i key={level} style={{ '--stop': i / last }} data-on={i <= (drag ?? index) || undefined} />
        ))}
        <div className="effortKnob" />
        <input
          type="range"
          aria-label="Effort"
          aria-valuetext={label}
          title={label}
          min="0"
          max={last}
          step="any"
          value={drag ?? index}
          onChange={(e) => {
            const at = Number(e.target.value)
            move(at)
            if (Math.round(at) !== index) pick(Math.round(at))
          }}
          onPointerUp={() => move(null)}
          onPointerCancel={() => move(null)}
          onBlur={() => move(null)}
          onKeyDown={(e) => {
            if (!Object.hasOwn(steps, e.key)) return
            e.preventDefault()
            pick(index + steps[e.key])
          }}
        />
      </div>
    </div>
  )
}

export function ModelControl({ options, value, choose, children, effort }) {
  const id = useId()
  const panel = useRef(null)
  const closeControls = () => {
    if (panel.current?.matches(':popover-open')) panel.current.hidePopover()
  }
  useEffect(() => {
    const open = () => {
      if (!panel.current?.matches(':popover-open')) panel.current?.showPopover()
    }
    window.addEventListener('openModelMenu', open)
    window.addEventListener('closeModelMenu', closeControls)
    return () => {
      window.removeEventListener('openModelMenu', open)
      window.removeEventListener('closeModelMenu', closeControls)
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
        closeControls()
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
    <>
      <div className="modelControlWrap">
        <div className="modelPill">
          {effort && <EffortSlider {...effort} />}
          <button
            type="button"
            className="modelLabel"
            data-value={value}
            aria-label={'Model: ' + (selected?.[1] || 'Choose model')}
            popoverTarget={id}
          >
            {children}
          </button>
        </div>
      </div>
      <div
        ref={panel}
        id={id}
        popover="auto"
        className="modelPanel"
        role="dialog"
        aria-label="Choose model"
        onKeyDown={(e) => {
          if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
          const rows = [...panel.current.querySelectorAll('.modelRow')]
          const step = e.key === 'ArrowDown' ? 1 : -1
          e.preventDefault()
          rows[(rows.indexOf(e.target) + step + rows.length) % rows.length]?.focus()
        }}
      >
        <div className="modelRows">{models.map(row)}</div>
        <div className="modelActions">{actions.map(row)}</div>
      </div>
    </>
  )
}
