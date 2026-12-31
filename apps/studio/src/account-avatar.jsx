import { useState } from 'react'
import { appearance, inks, outlines } from './account-records.mjs'

// The same 14 outline dots, two eyes and 230-unit canvas as iOS AgentAppearance.
function dot(shape, index) {
  const { PI, sin, cos, acos, abs, exp } = Math
  const angle = ((2 * index + (shape === 'heart' ? 1 : 0)) * PI) / 14
  const a =
    shape === 'cat' ? ({ 1: 0.31, 2: 0.76, 12: 2 * PI - 0.76, 13: 2 * PI - 0.31 }[index] ?? angle) : angle
  const t = acos(cos(a))
  const scale = {
    ring: 1,
    cushion: 0.94 / (1 - 0.5 * sin(2 * a) ** 2) ** 0.25,
    bloom: 0.91 + 0.09 * cos(6 * a),
    star: 0.85 + 0.15 * cos(4 * a),
    heart: 0.86 + 0.2 * cos(2 * t - 2) - 0.34 * exp(-5 * t) + 0.245 * exp(-3.4 * (PI - t)),
    droplet: 0.865 - 0.125 * cos(a) + 0.261 * exp(-5 * t),
    cat: 0.86 - 0.1 * cos(2 * a) + 0.43 * Math.max(0, 1 - abs(t - 0.76) / 0.32),
  }[shape]
  return [96 * sin(a) * scale, -96 * cos(a) * scale, 10 * scale]
}

const faces = Object.fromEntries(
  outlines
    .filter((shape) => shape !== 'jellyfish')
    .map((shape) => {
      const points = Array.from({ length: 14 }, (_, i) => dot(shape, i))
      return [
        shape,
        <>
          <polygon opacity=".1" points={points.map(([x, y]) => x + ',' + y).join(' ')} />
          {points.map(([x, y, r], i) => (
            <circle key={i} cx={x} cy={y} r={r} opacity=".8" />
          ))}
        </>,
      ]
    })
)

function Jellyfish() {
  return (
    <>
      <g fill="none" stroke="currentColor" strokeWidth="15" strokeLinecap="round" opacity=".78">
        {[-2, -1, 0, 1, 2].map((i) => (
          <path key={i} d={'M' + i * 34 + ' 10 q14 20 0 39 t0 ' + (47 - 13 * Math.abs(i))} />
        ))}
      </g>
      <path
        fillOpacity=".16"
        stroke="currentColor"
        strokeWidth="11"
        strokeLinejoin="round"
        d="M-94 8 A94 99 0 0 1 94 8 Q71 28 47 8 Q24 28 0 8 Q-24 28 -47 8 Q-71 28 -94 8 Z"
      />
      {[-2, -1, 0, 1, 2].map((i) => (
        <circle key={i} cx={94 * Math.sin(i * 0.51)} cy={8 - 99 * Math.cos(i * 0.51)} r="10" />
      ))}
    </>
  )
}

export function AccountAvatar({ value, busy }) {
  const [shape, ink] = value.split('/')
  return (
    <svg
      className="accountAvatar"
      data-ink={ink}
      data-busy={!!busy}
      viewBox="-115 -115 230 230"
      fill="currentColor"
      aria-hidden="true"
    >
      {shape === 'jellyfish' ? <Jellyfish /> : faces[shape]}
      <g transform={shape === 'jellyfish' ? 'translate(0 -28)' : undefined}>
        <ellipse cx="-29" rx="14" ry="21" />
        <ellipse cx="29" rx="14" ry="21" />
      </g>
    </svg>
  )
}

export function AppearanceEditor({ styles, target, save, close, pending, offline }) {
  // Hold the version shown when editing began. A concurrent edit must conflict.
  const latest = styles.find((row) => row.target === target)?.version ?? 0
  const [version, setVersion] = useState(latest)
  const changed = latest !== version
  const [value, setValue] = useState(() => appearance(styles, target))
  const [shape, ink] = value.split('/')
  return (
    <div className="accountEditor">
      <small>{target === 'default' ? 'Default appearance' : 'Agent appearance'}</small>
      {changed && (
        <div className="row">
          <AccountAvatar value={appearance(styles, target)} />
          <small className="grow" role="status">
            Appearance changed on another device.
          </small>
          <button type="button" disabled={pending || offline} onClick={() => setVersion(latest)}>
            Keep my edits
          </button>
        </div>
      )}
      <div className="row">
        <AccountAvatar value={value} />
        <select
          aria-label="Agent shape"
          disabled={pending}
          value={shape}
          onChange={(e) => setValue(e.target.value + '/' + ink)}
        >
          {outlines.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Agent color"
          disabled={pending}
          value={ink}
          onChange={(e) => setValue(shape + '/' + e.target.value)}
        >
          {inks.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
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
    </div>
  )
}
