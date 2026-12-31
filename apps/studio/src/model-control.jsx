import { useEffect, useId, useRef, useState } from 'react'
import { Check, Eye, Plus, RefreshCw, Shield, TriangleAlert } from 'lucide-react'
import { effortLabel } from '../main/shared/effort.cjs'
import { SpecLine } from './model-specs'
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
  return (
    <div className="effortInline" data-dragging={drag !== null || undefined}>
      <span className="effortValue">{effortLabel(model, levels[Math.round(drag ?? index)])}</span>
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

export function ModelControl({ options, value, choose, children, effort, permission, fullAccess, context }) {
  const id = useId()
  const panel = useRef(null)
  const permissionButton = useRef(null)
  const holdStarted = useRef(null)
  const closeControls = () => {
    if (panel.current?.matches(':popover-open')) panel.current.hidePopover()
  }
  useEffect(() => {
    const target = permissionButton.current
    if (!target) return
    const grant = () => permission?.choose('full')
    target.addEventListener('studio:full-hold', grant)
    return () => target.removeEventListener('studio:full-hold', grant)
  }, [permission])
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
      onClick={() => {
        choose(key)
        closeControls()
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
  const state = fullAccess ? 'Full Access' : permission?.value === 'read' ? 'Read Only' : 'Default'
  const contextLimit = context?.limit ?? context?.size ?? 0
  const contextHint = context?.used != null && contextLimit
    ? `Context · ${context.used.toLocaleString()} of ${contextLimit.toLocaleString()} tokens used`
    : 'Context usage not reported'
  const permissionTitle = fullAccess
    ? `Permissions: Full Access · ${contextHint} · Click to return to Default`
    : `Permissions: ${state} · ${contextHint} · ${permission?.hint || 'Hold for 1.5 seconds to enable Full Access'}`
  return (
    <>
      {permission && (
        <button
          ref={permissionButton}
          type="button"
          className="contextRingButton"
          data-full-hold=""
          aria-label={'Permissions: ' + state}
          aria-pressed={fullAccess || undefined}
          aria-disabled={permission.holdDisabled || undefined}
          title={permissionTitle}
          style={{ '--context-used': `${(context?.limit ?? context?.size) ? Math.min(100, (context.used / (context.limit ?? context.size)) * 100) : 0}%` }}
          disabled={permission.disabled}
          onPointerDown={() => {
            holdStarted.current = performance.now()
            closeControls()
          }}
          onKeyDown={(event) => {
            if (['Enter', ' '].includes(event.key)) {
              holdStarted.current = performance.now()
              closeControls()
            }
            if (event.key === 'Escape') holdStarted.current = null
          }}
          onBlur={() => {
            holdStarted.current = null
          }}
          onClick={() => {
            const held = holdStarted.current !== null && performance.now() - holdStarted.current >= 1500
            holdStarted.current = null
            if (held) return
            permission.choose(fullAccess ? 'edit' : permission.value === 'read' ? 'edit' : 'read')
          }}
        >
          <span className="contextUsageArc" aria-hidden="true" />
          {fullAccess ? <TriangleAlert /> : permission.value === 'read' ? <Eye /> : <Shield />}
        </button>
      )}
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
