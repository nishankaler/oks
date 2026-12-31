import { useId, useState } from 'react'
import { formations } from './account-dots.mjs'
import { appearance, customInk, inks, outlines, outlineTint } from './account-records.mjs'

// Resting poses from the iPhone's 230-unit OpenKey mark. The two halves
// share their control points and seven landmarks. Two dots become eyes.
const contours = {
  bunny: [
    -40,
    23,
    [
      [6, -40, 12, -39],
      [15, -95, 39, -95],
      [68, -96, 52, -21],
      [74, -5, 74, 26],
      [74, 83, 0, 83],
    ],
    [
      [12, -84],
      [44, -107],
      [72, -71],
      [68, -34],
      [88, 6],
      [81, 59],
      [37, 92],
    ],
  ],
  bear: [
    -57,
    11,
    [
      [13, -57, 29, -52],
      [36, -82, 62, -80],
      [88, -79, 88, -52],
      [88, -32, 69, -24],
      [80, -6, 80, 17],
      [80, 79, 0, 79],
    ],
    [
      [16, -73],
      [60, -94],
      [100, -64],
      [92, -23],
      [94, 18],
      [79, 63],
      [31, 92],
    ],
  ],
  sprout: [
    -65,
    23,
    [
      [18, -99, 60, -94],
      [59, -52, 13, -49],
      [6, -48, 7, -40],
      [72, -39, 72, 21],
      [72, 82, 0, 82],
    ],
    [
      [14, -98],
      [48, -106],
      [69, -69],
      [56, -38],
      [84, 1],
      [78, 55],
      [35, 91],
    ],
  ],
  cloud: [
    -64,
    10,
    [
      [41, -64, 47, -28],
      [87, -31, 89, 10],
      [90, 49, 52, 52],
      [33, 80, 0, 60],
    ],
    [
      [22, -75],
      [52, -54],
      [91, -32],
      [104, 8],
      [92, 48],
      [59, 74],
      [20, 83],
    ],
  ],
  ghost: [
    -80,
    -5,
    [
      [71, -80, 71, -7],
      [70, 28, 82, 50],
      [92, 80, 63, 77],
      [55, 77, 44, 67],
      [31, 56, 21, 69],
      [11, 81, 0, 81],
    ],
    [
      [23, -92],
      [64, -72],
      [85, -32],
      [88, 14],
      [100, 60],
      [64, 92],
      [19, 93],
    ],
  ],
  butterfly: [
    -37,
    3,
    [
      [58, -101, 80, -73],
      [109, -34, 58, 8],
      [96, 40, 62, 72],
      [35, 92, 0, 48],
    ],
    [
      [20, -76],
      [59, -95],
      [95, -76],
      [105, -37],
      [83, 6],
      [88, 58],
      [42, 94],
    ],
  ],
  fox: [
    -44,
    5,
    [
      [12, -44, 23, -40],
      [42, -67, 66, -81],
      [75, -86, 75, -73],
      [77, -48, 66, -15],
      [71, -3, 86, 7],
      [78, 13, 68, 15],
      [78, 23, 81, 27],
      [54, 31, 31, 58],
      [16, 76, 0, 78],
    ],
    [
      [15, -59],
      [51, -88],
      [90, -65],
      [86, -20],
      [97, 23],
      [60, 57],
      [20, 87],
    ],
  ],
  mushroom: [
    -81,
    47,
    [
      [61, -81, 86, -16],
      [104, 25, 48, 21],
      [61, 82, 0, 82],
    ],
    [
      [20, -93],
      [65, -72],
      [96, -33],
      [101, 13],
      [65, 44],
      [50, 77],
      [17, 94],
    ],
  ],
  axolotl: [
    -47,
    10,
    [
      [25, -47, 44, -33],
      [43, -72, 68, -72],
      [87, -66, 64, -23],
      [95, -45, 98, -22],
      [101, -5, 71, 2],
      [103, 1, 96, 23],
      [90, 40, 66, 27],
      [58, 65, 0, 65],
    ],
    [
      [20, -61],
      [69, -86],
      [106, -44],
      [110, 1],
      [93, 49],
      [56, 69],
      [18, 79],
    ],
  ],
  manta: [
    -49,
    -9,
    [
      [12, -49, 20, -67],
      [31, -83, 39, -43],
      [53, -37, 92, -26],
      [108, -22, 94, -6],
      [63, 31, 28, 39],
      [11, 43, 7, 63],
      [4, 94, 0, 94],
    ],
    [
      [11, -79],
      [53, -59],
      [96, -42],
      [99, 9],
      [65, 39],
      [32, 54],
      [15, 82],
    ],
  ],
}

function contour([top, eyes, arcs, points]) {
  const back = arcs
    .map(([x, y], i) => {
      const [, , end, height] = arcs[i - 1] ?? [0, 0, 0, top]
      return [-x, y, -end, height]
    })
    .reverse()
  const body = 'M0 ' + top + ' Q' + [...arcs, ...back].map((curve) => curve.join(' ')).join(' ') + ' Z'
  return {
    body,
    eyes,
    dots: points.flatMap(([x, y]) => [
      [x, y, 8.7],
      [-x, y, 8.7],
    ]),
  }
}

function radial(shape, i, count) {
  const { PI, sin, cos, acos, abs, exp } = Math
  const angle = (2 * i * PI) / count
  const a =
    count !== 14
      ? angle
      : shape === 'heart'
        ? angle + PI / 14
        : shape === 'cat'
          ? ({ 1: 0.31, 2: 0.76, 12: 2 * PI - 0.76, 13: 2 * PI - 0.31 }[i] ?? angle)
          : angle
  const t = acos(cos(a))
  const scale = {
    ring: 1,
    classic: 1,
    cushion: 0.94 / (1 - 0.5 * sin(2 * a) ** 2) ** 0.25,
    bloom: 0.91 + 0.09 * cos(6 * a),
    star: 0.85 + 0.15 * cos(4 * a),
    heart: 0.86 + 0.2 * cos(2 * t - 2) - 0.34 * exp(-5 * t) + 0.245 * exp(-3.4 * (PI - t)),
    droplet: 0.865 - 0.125 * cos(a) + 0.261 * exp(-5 * t),
    cat: 0.86 - 0.1 * cos(2 * a) + 0.43 * Math.max(0, 1 - abs(t - 0.76) / 0.32),
  }[shape]
  const r = (count === 14 ? 96 : 78) * scale
  return [Math.round(r * sin(a) * 10) / 10, -Math.round(r * cos(a) * 10) / 10, 10 * scale]
}

// Build each silhouette only once, including in a long agent directory.
const poses = Object.fromEntries(
  outlines
    .filter((shape) => !formations.has(shape) && !['planet', 'jellyfish'].includes(shape))
    .map((shape) => {
      if (contours[shape]) return [shape, contour(contours[shape])]
      const path = Array.from({ length: 64 }, (_, i) => radial(shape, i, 64).slice(0, 2).join(' '))
      const body = shape === 'classic' ? null : 'M' + path.join(' L') + 'Z'
      const dots = Array.from({ length: 14 }, (_, i) => radial(shape, i, 14))
      return [shape, { body, dots, eyes: 0 }]
    })
)

function Jellyfish({ body, line }) {
  return (
    <>
      <g fill="none" stroke={line} strokeWidth="15" strokeLinecap="round" opacity=".86">
        {[-2, -1, 0, 1, 2].map((i) => (
          <path key={i} d={'M' + i * 34 + ' 10 q14 20 0 39 t0 ' + (47 - 13 * Math.abs(i))} />
        ))}
      </g>
      <path
        fill={body}
        stroke={line}
        strokeWidth="4"
        strokeLinejoin="round"
        d="M-94 8 A94 99 0 0 1 94 8 Q71 28 47 8 Q24 28 0 8 Q-24 28 -47 8 Q-71 28 -94 8 Z"
      />
      {[-2, -1, 0, 1, 2].map((i) => (
        <circle key={i} cx={76 * Math.sin(i * 0.57)} cy={8 - 82 * Math.cos(i * 0.57)} r="5" fill="white" />
      ))}
    </>
  )
}

function Orbit({ line, front }) {
  return (
    <g transform="rotate(-13)" stroke={line}>
      <path
        fill="none"
        strokeWidth="8"
        opacity=".65"
        d={front ? 'M-97 0A97 45 0 0 0 97 0' : 'M-97 0A97 45 0 0 1 97 0'}
      />
      {Array.from({ length: 7 }, (_, i) => {
        const a = ((i + 0.5) * Math.PI) / 7
        return (
          <circle
            key={i}
            cx={97 * Math.cos(a)}
            cy={(front ? 45 : -45) * Math.sin(a)}
            r="9"
            fill={line}
            stroke={front ? 'white' : 'none'}
            strokeWidth="2"
          />
        )
      })}
    </g>
  )
}

function Classic({ line }) {
  return [
    [14, 70, 7.3, 0.94],
    [24, 88.5, 5.1, 0.7],
    [32, 104, 3, 0.45],
  ].map(([count, radius, dot, opacity]) => (
    <g key={count} opacity={opacity} fill={line}>
      {Array.from({ length: count }, (_, i) => {
        const a = (2 * Math.PI * i) / count
        return <circle key={i} cx={Math.sin(a) * radius} cy={-Math.cos(a) * radius} r={dot} />
      })}
    </g>
  ))
}

function Highlights({ shape }) {
  if (shape === 'mushroom') {
    return (
      <g fill="white">
        <path d="M48 21 Q61 82 0 82 Q-61 82 -48 21 Q0 5 48 21" fillOpacity=".56" />
        <g fillOpacity=".85">
          <circle cy="-60" r="10" />
          <circle cx="-38" cy="-38" r="14" />
          <circle cx="38" cy="-38" r="14" />
        </g>
      </g>
    )
  }
  const line = {
    fox: 'M40 -34 Q50 -52 63 -62 Q63 -46 56 -23 Z M60 20 Q35 23 9 52',
    axolotl: 'M53 -30 L65 -57 M64 -12 L86 -21 M67 12 L85 19',
    manta: 'M46 -22 Q70 -18 84 -16',
  }[shape]
  if (!line) return null
  return (
    <g
      stroke="white"
      strokeWidth="6"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
      opacity=".67"
    >
      <path d={line} />
      <path d={line} transform="scale(-1 1)" />
    </g>
  )
}

export function AccountAvatar({ value, busy, preview = false }) {
  const [shape, ink] = value.split('/')
  const id = useId()
  const body = 'url(#core' + id + ')'
  const line = 'url(#dots' + id + ')'
  const formation = formations.get(shape)
  const pose = formation ?? poses[shape]
  const classic = shape === 'classic' || !!formation
  const pearl = ink === 'graphite'
  const custom = customInk(ink)
  const blend = inks.indexOf(ink) >= inks.indexOf('lagoon')
  const eyes = shape === 'jellyfish' ? -27 : shape === 'planet' ? -7 : (pose?.eyes ?? 0)
  return (
    <svg
      className="accountAvatar"
      data-ink={ink}
      style={
        custom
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
        <radialGradient id={'core' + id} gradientUnits="userSpaceOnUse" cx="-32" cy="-44" r="142">
          <stop stopColor="white" />
          <stop offset={pearl ? '.38' : '.15'} stopColor="#edf2ff" />
          {custom && <stop offset=".76" stopColor={'color-mix(in srgb,' + ink + ' 79%,white)'} />}
          {blend && <stop offset=".53" stopColor="color-mix(in srgb,currentColor 80%,white)" />}
          <stop
            offset="1"
            stopColor={
              pearl
                ? '#b0bfe6'
                : blend
                  ? 'color-mix(in srgb,var(--portrait-end) 86%,white)'
                  : custom
                    ? 'color-mix(in srgb,currentColor 79%,white)'
                    : 'currentColor'
            }
          />
        </radialGradient>
      </defs>
      {shape === 'jellyfish' && <Jellyfish body={body} line={line} />}
      {shape === 'planet' && (
        <>
          <Orbit line={line} front={false} />
          <circle r="71" fill={body} />
          <Orbit line={line} front />
        </>
      )}
      {pose?.body && <path d={pose.body} fill={body} />}
      {contours[shape] && <Highlights shape={shape} />}
      {formation ? (
        (preview ? formation.dots : formation.compact).map(([x, y, r, detail], i) => (
          <circle
            key={i}
            cx={x}
            cy={y}
            r={preview ? r : r * 1.52}
            fill={line}
            opacity={detail ? '.74' : '.94'}
          />
        ))
      ) : classic && preview ? (
        <Classic line={line} />
      ) : (
        pose?.dots.map(([x, y, r], i) => (
          <circle key={i} cx={x} cy={y} r={r} fill={line} opacity={classic ? '.96' : '.78'} />
        ))
      )}
      {[-1, 1].map((side) => (
        <ellipse
          key={side}
          cx={side * (formation ? 27 : classic ? 30 : 23)}
          cy={eyes - 5}
          rx={formation && preview ? '15.7' : classic ? '18' : '15'}
          ry={formation && preview ? '15.7' : classic ? '18' : '21'}
          fill={classic ? line : '#0c0d16'}
        />
      ))}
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
        <AccountAvatar value={value} preview />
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
          {customInk(ink) && <option value={ink}>{ink.toUpperCase()}</option>}
          {inks.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <input
          type="color"
          aria-label="Custom agent color"
          title="Custom color"
          disabled={pending}
          value={customInk(ink) ? ink : '#5774ff'}
          onChange={(e) => setValue(shape + '/' + e.target.value)}
        />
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
