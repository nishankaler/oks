import { memo, useId, useState } from 'react'
import { eyeRadius, formations } from './account-dots.mjs'
import { appearance, customInk, inks, outlines, outlineTint } from './account-records.mjs'
import { BotAvatar } from './bot-avatar'

const ring = formations.get('ring')

function entranceStyle([x, y, r], [ringX, ringY], [toX, toY, toR], alpha = 1) {
  return {
    '--mark-x': x + 'px',
    '--mark-y': y + 'px',
    '--mark-r': r + 'px',
    '--ring-x': ringX + 'px',
    '--ring-y': ringY + 'px',
    '--to-x': toX + 'px',
    '--to-y': toY + 'px',
    '--to-r': toR + 'px',
    '--to-alpha': alpha,
  }
}

// Match the iPhone's 230-unit mark. Keep the outline and both eyes in the
// same gradient, leaving the interior transparent against any background.
export const AccountAvatar = memo(function AccountAvatar({ value, busy, entrance = false }) {
  const [shape, ink] = value.split('/')
  const id = useId()
  const pose = formations.get(shape) ?? ring
  return (
    <svg
      className="accountAvatar"
      data-ink={ink}
      style={
        customInk(ink)
          ? { color: 'light-dark(' + outlineTint(ink, false) + ',' + outlineTint(ink, true) + ')' }
          : undefined
      }
      data-busy={!!busy}
      viewBox="-115 -115 230 230"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={'dots' + id} gradientUnits="userSpaceOnUse" x1="-66" y1="-77" x2="66" y2="77">
          <stop stopColor="currentColor" />
          <stop offset="1" stopColor="var(--portrait-end,currentColor)" />
        </linearGradient>
      </defs>
      {/* Only a new outline restarts the entrance. Color edits reuse the same circles. */}
      <g key={shape} fill={'url(#dots' + id + ')'} className={entrance ? 'accountArrival' : undefined}>
        <g className="accountContour">
          {pose.dots.map(([x, y, r], i) => (
            <circle
              key={i}
              cx={x}
              cy={y}
              r={r}
              opacity={pose.alpha[i]}
              style={
                entrance
                  ? entranceStyle(pose.origins[i], ring.dots[i], pose.dots[i], pose.alpha[i])
                  : undefined
              }
            />
          ))}
        </g>
        {[-1, 1].map((side) => (
          <circle
            key={side}
            cx={side * pose.spacing}
            cy={pose.eyes}
            r={eyeRadius}
            style={
              entrance
                ? entranceStyle(
                    [side * 68, 0, 10.7],
                    [side * ring.spacing, ring.eyes],
                    [side * pose.spacing, pose.eyes, eyeRadius]
                  )
                : undefined
            }
          />
        ))}
      </g>
    </svg>
  )
})

export function AppearanceEditor({
  styles = [],
  target,
  save,
  close,
  pending,
  offline,
  value: initialValue,
  onChange,
  label,
  inline = false,
}) {
  // Hold the version shown when editing began. A concurrent edit must conflict.
  const latest = styles.find((row) => row.target === target)?.version ?? 0
  const [version, setVersion] = useState(latest)
  const changed = latest !== version
  const [localValue, setLocalValue] = useState(() => appearance(styles, target))
  const controlled = typeof onChange === 'function'
  const value = controlled ? initialValue || 'ring/graphite' : localValue
  const choose = (next) => (controlled ? onChange(next) : setLocalValue(next))
  const [shape, ink] = value.split('/')
  return (
    <div className="accountEditor">
      <small>{label || (target === 'default' ? 'Default appearance' : 'Bot appearance')}</small>
      {changed && (
        <div className="row">
          <BotAvatar value={appearance(styles, target)} size={40} />
          <small className="grow" role="status">
            Appearance changed on another device.
          </small>
          <button type="button" disabled={pending || offline} onClick={() => setVersion(latest)}>
            Keep my edits
          </button>
        </div>
      )}
      <div className="row">
        <BotAvatar value={value} size={40} introduction />
        <select
          aria-label="Bot shape"
          disabled={pending}
          value={shape}
          onChange={(e) => choose(e.target.value + '/' + ink)}
        >
          {outlines.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Bot color"
          disabled={pending}
          value={ink}
          onChange={(e) => choose(shape + '/' + e.target.value)}
        >
          {customInk(ink) && <option value={ink}>{ink.toUpperCase()}</option>}
          {inks.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <input
          type="color"
          aria-label="Custom bot color"
          title="Custom color"
          disabled={pending}
          value={customInk(ink) ? ink : '#5774ff'}
          onChange={(e) => choose(shape + '/' + e.target.value)}
        />
      </div>
      {!inline && (
        <div className="row">
          <button
            type="button"
            disabled={pending || !version || offline || changed}
            onClick={() => save({ op: 'style', target, version, value: '' })}
          >
            {target === 'default' ? 'Reset' : 'Use default'}
          </button>
          <span className="grow" />
          <button type="button" disabled={pending} onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            disabled={pending || offline || changed}
            onClick={() => save({ op: 'style', target, version, value })}
          >
            Save
          </button>
        </div>
      )}
    </div>
  )
}
