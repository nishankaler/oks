import { useId, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { effortLabel } from '../main/shared/effort.cjs'
import { SpecLine } from './model-specs'
import './model-control.css'

function EffortSlider({ levels, value, change, model }) {
  const last = Math.max(1, levels.length - 1)
  const index = Math.max(0, levels.indexOf(value))
  // The knob follows the pointer freely, then glides to the nearest level.
  const [drag, move] = useState(null)
  const pick = (i) => change(levels[Math.max(0, Math.min(levels.length - 1, i))])
  const steps = {
    ArrowRight: 1,
    ArrowLeft: -1,
    Home: -levels.length,
    End: levels.length,
  }
  return (
    <div className="effort" data-dragging={drag !== null || undefined}>
      <div className="row">
        <strong className="grow">Effort</strong>
        <span>{effortLabel(model, levels[index])}</span>
      </div>
      <div className="effortTrack" style={{ '--at': (drag ?? index) / last }}>
        <div className="effortFill" />
        {levels.map((level, i) => (
          <i key={level} style={{ '--stop': i / last }} data-on={i <= (drag ?? index) || undefined} />
        ))}
        <div className="effortKnob" />
        <input
          type="range"
          aria-label="Effort"
          aria-valuetext={effortLabel(model, levels[index])}
          min="0"
          max={last}
          step="any"
          value={drag ?? index}
          disabled={levels.length < 2}
          onChange={(e) => {
            const at = Number(e.target.value)
            move(at)
            if (Math.round(at) !== index) pick(Math.round(at))
          }}
          onPointerUp={() => move(null)}
          onPointerCancel={() => move(null)}
          onBlur={() => move(null)}
          onKeyDown={(e) => {
            // Up and Down move through the menu instead.
            if (!Object.hasOwn(steps, e.key)) return
            e.preventDefault()
            pick(index + steps[e.key])
          }}
        />
      </div>
      <div className="row effortEnds" aria-hidden="true">
        <small className="grow">{levels.length < 2 ? 'This model has one level' : 'Default'}</small>
        {levels.length > 1 && <small>{effortLabel(model, levels.at(-1))}</small>}
      </div>
    </div>
  )
}

export function ModelControl({ options, value, choose, children, effort }) {
  const id = useId()
  const panel = useRef(null)
  const models = options.filter((row) => row[4])
  const actions = options.filter((row) => row[0] && !row[4])
  const row = ([key, name, icon, detail, model]) => (
    <button
      key={key}
      type="button"
      className="modelRow"
      data-model={model ? key : undefined}
      data-action={model ? undefined : key}
      aria-pressed={model ? key === value : undefined}
      onClick={() => {
        panel.current.hidePopover()
        choose(key)
      }}
    >
      {icon}
      <span>
        {name}
        {model && (
          <small className="modelMeta">
            {detail} <SpecLine model={model} />
          </small>
        )}
      </span>
      {model && key === value && <Check />}
    </button>
  )
  return (
    <>
      <button
        type="button"
        className="modelControl"
        popoverTarget={id}
        aria-label="Model and effort"
        data-value={value}
      >
        {children}
        {effort && <span className="effortName">{effortLabel(effort.model, effort.value)}</span>}
        <ChevronDown />
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        className="modelPanel"
        role="dialog"
        aria-label="Model and effort"
        onKeyDown={(e) => {
          const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
          if (!step) return
          e.preventDefault()
          const all = [...panel.current.querySelectorAll('input:enabled, .modelRow')]
          all[(all.indexOf(e.target) + step + all.length) % all.length].focus()
        }}
        onToggle={(e) => {
          if (e.newState !== 'open') return
          panel.current.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
          panel.current.querySelector('input:enabled')?.focus()
        }}
      >
        {effort && <EffortSlider {...effort} />}
        <div className="modelRows">{models.map(row)}</div>
        <div className="modelActions">{actions.map(row)}</div>
      </div>
    </>
  )
}
