import { useEffect, useRef, useState } from 'react'
import { Magnet, Move3d, Rotate3d, Scaling } from 'lucide-react'
import { Icon, useLoad } from './ui'

const modes = {
  Position: { label: 'Move', icon: Move3d },
  Size: { label: 'Resize', icon: Scaling },
  Orientation: { label: 'Rotate', icon: Rotate3d },
}
const axes = ['X', 'Y', 'Z']
const unit = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]
const colors = ['#fc635c', '#38d78d', '#5fa5ff']

export function TransformTools({ mode, change, snap, toggle, disabled }) {
  return (
    <>
      {Object.entries(modes).map(([key, item]) => (
        <button
          key={key}
          className="button"
          disabled={disabled}
          aria-pressed={key === mode}
          onClick={() => change(key)}
        >
          <item.icon />
          {item.label}
        </button>
      ))}
      <Icon
        title={snap ? 'Disable snapping' : 'Enable snapping'}
        active={snap}
        disabled={disabled}
        onClick={() => toggle(!snap)}
      >
        <Magnet />
      </Icon>
      <button className="button" onClick={() => change(null)}>
        Done
      </button>
    </>
  )
}

// Roblox Orientation uses Y, X, Z Euler order. The columns are the local
// axes of the part, used for both the outline and the resize handles.
function basis(angles) {
  const [x, y, z] = angles.map((a) => (a * Math.PI) / 180)
  const [sx, sy, sz] = [Math.sin(x), Math.sin(y), Math.sin(z)]
  const [cx, cy, cz] = [Math.cos(x), Math.cos(y), Math.cos(z)]
  return [
    [cy * cz + sy * sx * sz, cx * sz, -sy * cz + cy * sx * sz],
    [-cy * sz + sy * sx * cz, cx * cz, sy * sz + cy * sx * cz],
    [sy * cx, -sx, cy * cx],
  ]
}

function geometry(data, rect, mode, preview) {
  const vector = (key) => (key === mode && preview ? preview : data[key].split(',').map(Number))
  const center = vector('Position')
  const size = vector('Size')
  const local = basis(vector('Orientation'))
  const m = data.camera
  const focal = rect.height / 2 / Math.tan((data.fov * Math.PI) / 360)
  const project = (point) => {
    const offset = point.map((n, i) => n - m[i])
    const dot = (axis) => offset.reduce((sum, n, i) => sum + n * m[3 + i * 3 + axis], 0)
    const depth = -dot(2)
    if (depth < 0.05) return
    return {
      x: rect.width / 2 + (dot(0) * focal) / depth,
      y: rect.height / 2 - (dot(1) * focal) / depth,
      scale: focal / depth,
    }
  }
  const origin = project(center)
  if (
    !origin ||
    (!preview && (origin.x < 0 || origin.y < 0 || origin.x > rect.width || origin.y > rect.height))
  )
    return
  const corners = Array.from({ length: 8 }, (_, i) =>
    project(
      center.map((v, k) =>
        local.reduce((n, axis, j) => n + axis[k] * size[j] * (i & (1 << j) ? 0.5 : -0.5), v)
      )
    )
  )
  const lines = corners
    .flatMap((start, i) =>
      unit.flatMap((_, j) => {
        const end = corners[i | (1 << j)]
        return start && end && start !== end
          ? ['M' + start.x + ' ' + start.y + 'L' + end.x + ' ' + end.y]
          : []
      })
    )
    .join('')
  const handles = (mode === 'Size' ? local : unit).map((axis, i) => {
    const end = project(center.map((v, j) => v + axis[j]))
    const dx = (end?.x ?? origin.x) - origin.x
    const dy = (end?.y ?? origin.y) - origin.y
    const distance = Math.hypot(dx, dy)
    const [x, y] = distance > 0.5 ? [dx / distance, dy / distance] : [Math.SQRT1_2, Math.SQRT1_2]
    const scale = Math.max(distance, origin.scale * 0.3)
    const length = Math.min(76, rect.height * 0.21)
    return { x: origin.x + x * length, y: origin.y + y * length, dx: x, dy: y, scale, i }
  })
  return { origin, lines, handles }
}

export function Transform({ trail, mode, snap, explore, run, record, revision }) {
  const keys = trail.map((item) => item.key)
  const [rect, size] = useState()
  const [draft, preview] = useState()
  const overlay = useRef()
  const drag = useRef()
  const bounds = useLoad(() => explore({ action: 'bounds', keys }), [keys.at(-1), revision])
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => size(entry.contentRect))
    observer.observe(overlay.current)
    const cancel = () => {
      drag.current = null
      preview(null)
    }
    window.addEventListener('blur', cancel)
    return () => {
      observer.disconnect()
      window.removeEventListener('blur', cancel)
    }
  }, [])
  const data = bounds.data
  const scene = data?.camera && rect && geometry(data, rect, mode, draft?.value)
  const hint =
    bounds.error || data?.hint || (!bounds.loading && rect && !scene ? 'Bring the part into view' : null)
  function start(e, handle) {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    document.activeElement?.blur()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { ...handle, x: e.clientX, y: e.clientY, initial: data[mode].split(',').map(Number) }
  }
  function moved(e) {
    const d = drag.current
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y
    const rotate = mode === 'Orientation'
    const step = snap && !e.altKey ? (rotate ? 15 : 1) : rotate ? 1 : 0.01
    const amount = rotate
      ? (dx - dy) * 0.65
      : ((dx * d.dx + dy * d.dy) / d.scale) * (mode === 'Size' ? 2 : 1)
    const delta = Math.round(amount / step) * step
    const value = d.initial.slice()
    const result = value[d.i] + delta
    value[d.i] = Number((mode === 'Size' ? Math.max(0.05, result) : result).toFixed(4))
    return { value, index: d.i, changed: delta !== 0 && value[d.i] !== d.initial[d.i] }
  }
  function move(e) {
    if (!drag.current) return
    e.stopPropagation()
    preview(moved(e))
  }
  function end(e) {
    if (!drag.current) return
    e.stopPropagation()
    const result = moved(e)
    drag.current = null
    preview(null)
    if (!result.changed) return
    const change = {
      action: 'property',
      transform: true,
      property: mode,
      before: data[mode],
      value: result.value.join(', '),
    }
    run('Updating part…', async () => {
      const saved = await explore({ ...change, keys, compact: true })
      change.value = saved.properties.find((item) => item.key === mode).value
      record({ label: modes[mode].label + ' part', keys, path: data.path, change })
    })
  }
  return (
    <>
      <svg ref={overlay} className="gdGizmo" aria-label={modes[mode].label + ' part'}>
        {scene && (
          <>
            <path d={scene.lines} stroke="rgba(0,0,0,0.6)" strokeWidth="3.5" fill="none" />
            <path d={scene.lines} stroke="white" strokeWidth="1.5" fill="none" />
            {scene.handles.map((h) => (
              <g
                key={h.i}
                className="gdAxis"
                aria-label={modes[mode].label + ' ' + axes[h.i]}
                onPointerDown={(e) => start(e, h)}
                onPointerMove={move}
                onPointerUp={end}
                onLostPointerCapture={() => {
                  drag.current = null
                  preview(null)
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <line
                  x1={scene.origin.x}
                  y1={scene.origin.y}
                  x2={h.x}
                  y2={h.y}
                  stroke={colors[h.i]}
                  strokeWidth="3"
                />
                <circle cx={h.x} cy={h.y} r="11" fill={colors[h.i]} stroke="white" strokeWidth="1.5" />
                <text
                  x={h.x}
                  y={h.y}
                  fill="#111"
                  fontSize="12"
                  fontWeight="600"
                  textAnchor="middle"
                  dy=".34em"
                >
                  {axes[h.i]}
                </text>
              </g>
            ))}
          </>
        )}
      </svg>
      {hint ? (
        <span className="gdHint">{hint}</span>
      ) : (
        draft && (
          <span className="gdHint">
            {axes[draft.index]} · {draft.value[draft.index]}
            {mode === 'Orientation' ? '°' : ' studs'}
          </span>
        )
      )}
    </>
  )
}
