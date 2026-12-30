import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown, Plus, RefreshCw, Store, TriangleAlert } from 'lucide-react'
import { chatEffortNames } from './studio'
import { SpecLine } from './model-specs'
import './model-control.css'

function EffortSlider({
  levels,
  value,
  change,
  fullAccess,
  holdDisabled,
  holdHint,
  onFullHold,
  input,
  pulse,
}) {
  const last = Math.max(1, levels.length - 1)
  const index = Math.max(0, levels.indexOf(value))
  // The knob follows the pointer freely, then glides to the nearest level.
  const [drag, move] = useState(null)
  const pick = (i) => change(levels[Math.max(0, Math.min(levels.length - 1, i))])
  useEffect(() => {
    const target = input.current
    if (!target) return
    target.addEventListener('studio:full-hold', onFullHold)
    return () => target.removeEventListener('studio:full-hold', onFullHold)
  }, [onFullHold])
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
        <span>{chatEffortNames[levels[index]]}</span>
      </div>
      <div className="effortTrack" style={{ '--at': (drag ?? index) / last }}>
        <div className="effortFill" />
        {levels.map((level, i) => (
          <i key={level} style={{ '--stop': i / last }} data-on={i <= (drag ?? index) || undefined} />
        ))}
        <div className={'effortKnob' + (pulse ? ' pulse' : '')} data-full={fullAccess || undefined}>
          {fullAccess && <TriangleAlert />}
        </div>
        <input
          ref={input}
          type="range"
          aria-label="Effort"
          aria-valuetext={chatEffortNames[levels[index]]}
          title={holdHint}
          aria-disabled={holdDisabled || undefined}
          data-full-hold=""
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
            // Up and Down move through the menu instead.
            if (!Object.hasOwn(steps, e.key)) return
            e.preventDefault()
            pick(index + steps[e.key])
          }}
        />
      </div>
      <div className="row effortEnds" aria-hidden="true">
        <small className="grow">{levels.length < 2 ? 'This model has one level' : 'Faster'}</small>
        {levels.length > 1 && <small>Smarter</small>}
      </div>
    </div>
  )
}

export function ModelControl({ options, value, choose, children, effort, permission, fullAccess }) {
  const id = useId()
  const panel = useRef(null)
  const input = useRef(null)
  const pulseTimer = useRef()
  const [expanded, expand] = useState(false)
  const [pulse, setPulse] = useState(false)
  useEffect(() => () => clearTimeout(pulseTimer.current), [])
  useEffect(() => {
    const open = () => {
      if (!panel.current?.matches(':popover-open')) panel.current?.showPopover()
    }
    window.addEventListener('openModelMenu', open)
    return () => window.removeEventListener('openModelMenu', open)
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
        : key === 'provider'
          ? 'Add model'
          : 'Get more',
      key === 'add' ? <RefreshCw /> : key === 'provider' ? <Plus /> : <Store />,
    ])
  const selected = models.find((option) => option[0] === value)
  const pointToSlider = () => {
    input.current?.focus()
    clearTimeout(pulseTimer.current)
    setPulse(true)
    pulseTimer.current = setTimeout(() => setPulse(false), 600)
  }
  const row = ([key, name, icon, detail, model]) => (
    <button
      key={key}
      type="button"
      className="modelRow"
      data-model={model ? key : undefined}
      data-action={model ? undefined : key}
      aria-pressed={model ? key === value : undefined}
      onClick={() => {
        choose(key)
        if (model) expand(false)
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
        {effort && <span className="effortName">{chatEffortNames[effort.value]}</span>}
        {fullAccess && <TriangleAlert className="fullAccessIcon" />}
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
          const all = [
            ...panel.current.querySelectorAll(
              'input:enabled, .permissionSegments button:not(:disabled), .currentModel, .modelRow'
            ),
          ]
          all[(all.indexOf(e.target) + step + all.length) % all.length].focus()
        }}
        onToggle={(e) => {
          if (e.newState !== 'open') return
          panel.current.querySelector('input:enabled')?.focus()
        }}
      >
        {effort && (
          <EffortSlider
            {...effort}
            input={input}
            fullAccess={fullAccess}
            holdDisabled={permission?.holdDisabled ?? true}
            holdHint={permission?.hint}
            onFullHold={() => permission?.choose('full')}
            pulse={pulse}
          />
        )}
        {permission && (
          <div className="permissionControl">
            <strong>Permissions</strong>
            <div className="permissionSegments" role="group" aria-label="File permissions">
              <button
                type="button"
                aria-pressed={permission.value === 'read'}
                disabled={permission.disabled}
                onClick={() => permission.choose('read')}
              >
                Read Only
              </button>
              <button
                type="button"
                aria-pressed={permission.value === 'edit'}
                disabled={permission.disabled}
                onClick={() => permission.choose('edit')}
              >
                Default
              </button>
              <button
                type="button"
                className="fullPermission"
                aria-pressed={fullAccess}
                aria-disabled="true"
                title={permission.hint}
                onClick={pointToSlider}
              >
                <TriangleAlert />
                Full Access
              </button>
            </div>
            <small className="permissionHint">{permission.hint}</small>
          </div>
        )}
        <button
          type="button"
          className="currentModel"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          {selected?.[2]}
          <span className="currentModelText">
            {selected?.[1] || 'Choose model'}
            {selected?.[3] && <small>{selected[3]}</small>}
          </span>
          <ChevronDown />
        </button>
        {expanded && <div className="modelRows">{models.map(row)}</div>}
        <div className="modelActions">{actions.map(row)}</div>
      </div>
    </>
  )
}
