// OpenKey · adapted from scripts/logo.mjs at fb7638d (OpenKey main).
// Preserve the 3D positions before the CLI projects the dots into braille.
const { PI, sin, cos, abs, round, min, max } = Math
const TAU = 2 * PI
const clamp = (x) => min(1, max(0, x))
const ease = (x) => (1 - cos(PI * clamp(x))) / 2
const bell = (x) => sin(PI * clamp(x)) ** 2
const wrap = (x) => x - Math.floor(x)
const mix = (from, to, amount) => from + (to - from) * amount

// Polar form of brand/OpenKey-07-Dots-Black.svg. Keep all 72 dots and their
// individual radii, so a downloaded copy works without a file or network read.
const rings = [
  [16, 152, 24],
  [24, 193, 13],
  [32, 232, 8],
]
const logo = rings.flatMap(([count, distance, radius], ring) =>
  Array.from({ length: count }, (_, index) => ({
    ring,
    index,
    count,
    distance,
    radius,
    angle: (TAU * index) / count,
  }))
)

const original = {
  orbit: 'Counter-rotating rings',
  bloom: 'Six petals folding inward',
  gyro: 'Three independent gimbals',
  wave: 'A travelling sine wave',
  spiral: 'A tightening vortex',
  pulse: 'A double heartbeat',
  chase: 'A highlight running around the rim',
  flip: 'A full turn around the vertical axis',
  ripple: 'An expanding radial pulse',
  pendulum: 'Rings swinging from a shared pivot',
  scan: 'A band of light sweeping over the mark',
  helix: 'Opposite edges twisting in depth',
  bounce: 'A soft landing and rebound',
  shutter: 'Alternating sectors closing like an iris',
  sparkle: 'Individual dots catching the light',
  tilt: 'A rolling change of perspective',
  rain: 'Staggered falling dots',
  clockwork: 'Three rings ticking in sequence',
  fan: 'A staggered angular fold',
  tide: 'An elliptical swell turning around the center',
  scatter: 'Dots releasing and snapping into place',
  eclipse: 'A curved shadow crossing the rings',
  glitch: 'Short horizontal displacements',
  breathe: 'Slow synchronized breathing',
}
const encore = {
  juggle: 'Three rings separating and circling one another',
  curl: 'A page curling over a travelling cylinder',
  duet: 'Neighboring dots waltzing in pairs',
  lens: 'A magnifying lens passing over the dots',
  stack: 'Three hoops separating along their shared axis',
  current: 'A moving pocket of tightly packed dots',
  quarters: 'Four sections spinning around their own pivots',
  aftershock: 'Two circular waves from opposite points on the rim',
  mobius: 'A half-twist travelling around a ribbon',
  notch: 'A deep indentation circling the rim',
  relay: 'A wave of quarter-turn handoffs around each ring',
  pinball: 'The mark ricocheting between the edges',
  book: 'Two rigid leaves closing along a spine',
  ricochet: 'Diminishing impacts on opposite sides',
  hourglass: 'Two streams of dots trading places through the center',
  beacon: 'Twin shafts of light sweeping the rings',
  coin: 'A spinning coin wobbling on its rim',
  exchange: 'The inner and outer rings trading places',
  zipper: 'A travelling pinch closing and reopening the mark',
  fountain: 'Beads vaulting to the opposite side of each ring',
  tumble: 'A tumbling disc banking through a full turn',
  harmonics: 'Three rippling lobes splitting into seven',
  eddy: 'A whirlpool travelling around the inner ring',
  pleats: 'The mark folding into a concertina',
}
const transformations = {
  blink: 'A curious eye looking both ways and blinking',
  cube: 'A turning cube twisted between its opposite faces',
  butterfly: 'Two pairs of wings beating around a slender body',
  galaxy: 'Four spiral arms spinning around a bright core',
  cradle: 'A row of pendulums passing an impulse end to end',
  jellyfish: 'A pulsing bell with five drifting tendrils',
  infinity: 'Two bright pulses weaving through a figure eight',
  gravity: 'A cascade of beads bouncing into rows, then lifting off',
  sunflower: 'A spiral of seeds opening into eight petals',
  clock: 'The three rings winding into a ticking clock',
  trefoil: 'A strand of light threading a three-lobed knot',
  flock: 'Six birds climbing in a loose formation',
  rally: 'A tiny version of the mark bouncing between paddles',
  torus: 'A smoke ring rolling inside out as it tips',
  equalizer: 'Twelve columns pulsing to a silent beat',
  snowflake: 'Six ice crystals branching and catching the light',
  dna: 'A ladder winding into a spinning double helix',
  bonsai: 'A branching canopy growing and bending in the wind',
  wormhole: 'A twisting tunnel with a pulse racing out of its core',
  rosette: 'Eight spinning wheels opening like a kaleidoscope',
  dandelion: 'A gust lifting seed heads off a curved stem',
  globe: 'A globe turning from night into day',
  fission: 'Twin miniature marks separating and rejoining',
  firework: 'A rising comet bursting into twelve falling trails',
}
// Studio follows the CLI welcome order. Blink follows the initial ring reveal.
export const sequence = Object.keys({ ...transformations, ...original, ...encore })
export const isTransformation = (name) => Object.hasOwn(transformations, name)

// Each motion begins and ends on the brand mark. Phase is time in cycles,
// independent of terminal speed. Lighting and depth belong to the dots.
export function logoDots(name, phase) {
  const t = wrap(phase)
  const turn = TAU * t
  const swell = bell(t)
  const gate = ease(t * 5) * ease((1 - t) * 5)

  if (isTransformation(name)) return transformDots(name, t, turn, swell, gate)
  return logo.map(({ ring, index, count, distance, radius, angle }) => {
    let a = angle,
      d = distance,
      size = radius,
      light = 1
    const seed = wrap((index + 13 * ring) * 0.61803398875 + ring * 0.27)
    const lag = ring * 0.12
    const rolling = bell((t - lag) / 0.76)

    switch (name) {
      case 'orbit':
        a += PI * ease(t) * [1, -0.75, 0.5][ring]
        break
      case 'bloom': {
        const petal = cos(6 * angle + (ring * PI) / 6)
        d *= 1 - rolling * (0.25 + 0.21 * petal)
        a += rolling * (0.23 + 0.06 * sin(6 * angle))
        break
      }
      case 'spiral': {
        const fold = bell((t - (0.23 * index) / count) / 0.77)
        a += fold * (3.7 - ring * 0.8)
        d *= 1 - fold * (0.84 - 0.08 * ring)
        size *= 1 - 0.48 * fold
        break
      }
      case 'pulse': {
        const beat = bell((t - 0.08) / 0.28) + 0.62 * bell((t - 0.39) / 0.22)
        d *= 1 - 0.19 * beat
        size *= 1 + 0.64 * beat
        light -= 0.36 * (swell - beat)
        break
      }
      case 'chase': {
        const trail = wrap(t - (angle + PI / 2) / TAU - ring * 0.046)
        const beam = (1 - trail) ** 5 * ease(trail / 0.045)
        size *= 1 + gate * (1.1 * beam - 0.34)
        light -= gate * (0.88 - 0.88 * beam)
        d -= 13 * gate * beam
        break
      }
      case 'ripple': {
        const crest = bell((t - lag * 1.8) / 0.56)
        d -= crest * 55
        size *= 1 + crest * 0.66
        light -= gate * (1 - crest) * 0.48
        break
      }
      case 'shutter': {
        const side = index % 2 === 0 ? 1 : -1
        d *= 1 - swell * (side === 1 ? 0.59 : 0.16)
        a += ((side * (ring + 1) * PI) / 6) * swell
        break
      }
      case 'sparkle': {
        const glint = (0.5 + 0.5 * cos(2 * turn + TAU * seed)) ** 4
        light -= gate * 0.78 * (1 - glint)
        size *= 1 + gate * (1.15 * glint - 0.36)
        break
      }
      case 'clockwork': {
        const ticks = 4 * t
        const step = Math.floor(ticks) + ease((wrap(ticks) - ring * 0.2) / 0.55)
        a += ((ring === 1 ? -1 : 1) * step * TAU) / count
        d -= 20 * bell((wrap(ticks) - ring * 0.2) / 0.55)
        break
      }
      case 'fan':
        a -= (angle - PI) * 0.76 * rolling
        a += ring * rolling * 0.35
        size *= 1 - 0.35 * rolling
        break
      case 'breathe':
        d *= 1 - 0.18 * swell
        size *= 1 + 0.28 * swell
        light -= 0.28 * swell
        break
      case 'notch': {
        const offset = angle - 1.6 * turn
        const dent = gate * ((1 + cos(offset)) / 2) ** 8
        d -= 93 * dent
        a += 0.21 * sin(2 * offset) * dent
        size *= 1 - 0.38 * dent
        break
      }
      case 'duet': {
        const side = index % 2 === 0 ? 1 : -1
        const spin = TAU * ease((t - 0.08 * ring) / 0.84)
        a += (side * (1 - cos(spin)) * PI) / count
        d += side * (20 - 3 * ring) * sin(spin) - (60 - 21 * ring) * gate
        size *= 1 - 0.34 * gate
        break
      }
      case 'exchange': {
        const pass = bell((t - 0.2) / 0.6)
        d += ring === 2 ? -128 * gate : (ring === 0 ? 72 : -12) * pass
        // Stagger the spokes where the rings cross.
        a += gate * (0.56 * sin(turn) + [PI / 48, 0, -PI / 32][ring])
        break
      }
      case 'current': {
        const offset = angle - 1.5 * turn + ring * 0.55
        a -= 0.64 * gate * sin(offset)
        size *= 1 - 0.56 * gate * max(0, cos(offset)) ** 2
        light -= 0.34 * gate * (1 - cos(offset))
        break
      }
      case 'ricochet': {
        const side = (1 + cos(angle - PI / 4)) / 2
        const u = t - 0.035 * ring
        const hit = bell(u / 0.33) + 0.62 * bell((u - 0.5) / 0.28)
        const echo = 0.82 * bell((u - 0.24) / 0.33) + 0.39 * bell((u - 0.72) / 0.21)
        const impact = hit * side ** 3 + echo * (1 - side) ** 3
        d -= 96 * impact
        size *= 1 - 0.5 * impact
        break
      }
      case 'harmonics': {
        const blend = swell ** 2
        const crest = (1 - blend) * cos(3 * angle - turn) + blend * cos(7 * angle + turn)
        d -= 32 * gate * (1 - crest)
        size *= 1 - 0.17 * gate * (1 - crest)
        break
      }
      case 'beacon': {
        const beam = cos(angle - turn - ring * 0.14) ** 14
        light -= gate * 0.87 * (1 - beam)
        size *= 1 + gate * (1.25 * beam - 0.25)
        d -= gate * 29 * (1 - beam)
        break
      }
    }

    let x = d * cos(a),
      y = d * sin(a),
      z = 0
    switch (name) {
      case 'gyro':
      case 'tilt':
      case 'flip': {
        // Rotate the point around a diameter, then project back into the plane.
        // A half-turn reflects the ring. Snap its axis to half a dot spacing
        // so the reflected dots align with the starting frame on every ring.
        const axis =
          name === 'gyro' ? (round((ring * count) / 3) * PI) / count : name === 'tilt' ? turn : PI / 2
        const rotation =
          name === 'gyro'
            ? PI * ease(t) * (ring === 1 ? -1 : 1)
            : name === 'tilt'
              ? 1.06 * swell
              : TAU * ease(t)
        const along = d * cos(a - axis),
          across = d * sin(a - axis)
        x = along * cos(axis) - across * cos(rotation) * sin(axis)
        y = along * sin(axis) + across * cos(rotation) * cos(axis)
        z = across * sin(rotation)
        break
      }
      case 'wave':
        y = y * (1 - 0.21 * gate) + 47 * gate * sin(x / 61 - 2 * turn)
        break
      case 'pendulum': {
        const swing = 0.57 * sin(2 * turn - lag * 4) * gate
        const scale = 1 - 0.37 * gate
        x = scale * d * cos(a + swing) - 152 * sin(swing)
        y = scale * d * sin(a + swing) + 152 * (cos(swing) - 1)
        break
      }
      case 'scan': {
        const band = Math.exp(-(((y + 0.3 * x - 355 * (2 * t - 1)) / 58) ** 2))
        light -= gate * 0.8 * (1 - band)
        size *= 1 + gate * (1.05 * band - 0.3)
        break
      }
      case 'helix': {
        const twist = 2.17 * sin(y / 104 - turn) * gate
        z = x * sin(twist)
        x *= cos(twist)
        y += 0.12 * z
        break
      }
      case 'bounce': {
        const flight = wrap(t + 0.5)
        const squash = bell((flight - 0.88) / 0.24) + bell((flight + 0.12) / 0.24)
        x *= 1 - swell * (0.26 - 0.16 * squash)
        y =
          y * (1 - swell * (0.26 + 0.2 * squash)) +
          64 * swell +
          46 * squash -
          138 * gate * flight * (1 - flight)
        break
      }
      case 'rain': {
        const fall = ease((t - 0.44 * seed) / 0.56)
        const h = wrap((y + 256) / 512 + fall)
        y = h * 512 - 256
        const visible = mix(
          1,
          ease((min(h, 1 - h) - 0.018) / 0.076),
          ease(fall / 0.08) * ease((1 - fall) / 0.08)
        )
        size *= visible
        light *= visible
        break
      }
      case 'tide': {
        const bend = 0.31 * swell * d * cos(a - turn)
        x -= bend * cos(turn)
        y -= bend * sin(turn)
        break
      }
      case 'scatter': {
        const release = bell((t - 0.29 * seed) / 0.71)
        const direction = TAU * seed
        x += release * (224 * cos(direction) - x)
        y += release * (224 * sin(direction) - y)
        size *= 1 - 0.38 * release
        break
      }
      case 'eclipse': {
        const shadow = ease((310 - Math.hypot(x - 520 * (2 * t - 1), y + 130)) / 100)
        light -= 0.91 * shadow * gate
        size *= 1 - 0.38 * shadow * gate
        break
      }
      case 'glitch': {
        const band = Math.floor(y / 42)
        const shiftAt = (tick) => {
          const offset = sin(61 * band + 49 * tick)
          return abs(offset) > 0.78 ? offset : 0
        }
        const tick = Math.floor(t * 20)
        const shift = mix(shiftAt(tick), shiftAt(tick + 1), ease(wrap(t * 20)))
        const burst = bell((t - 0.1) / 0.26) + bell((t - 0.5) / 0.32)
        x = x * (1 - 0.14 * burst) + shift * 37 * burst
        break
      }
      case 'curl': {
        // Preserve arc length past the moving diagonal crease.
        const axis = -PI / 8
        const arc = max(0, d * cos(a - axis) - 232 + 334 * swell)
        const bend = arc / 89
        const shift = 89 * sin(bend) - arc
        x += shift * cos(axis)
        y += shift * sin(axis)
        z = 89 * (cos(bend) - 1)
        light -= 0.11 * (1 - cos(bend))
        break
      }
      case 'book': {
        // Lift each rigid half about the spine, then tip the whole book.
        const fold = swell * (1.16 + (x < 0 ? 1 : -1) * 0.45 * sin(turn))
        const lean = 0.67 * swell
        const lift = -abs(x) * sin(fold)
        x *= cos(fold)
        z = y * sin(lean) + lift * cos(lean)
        y = y * cos(lean) - lift * sin(lean)
        break
      }
      case 'mobius': {
        // Swap the sides of the strip once per lap about its centerline.
        const twist = a / 2 + turn
        const width = (d - 193) * (1 + 0.44 * swell)
        const radial = 193 - 40 * swell + width * (1 + swell * (cos(twist) - 1))
        const lift = swell * (width * sin(twist) + 38 * sin(2 * a - turn))
        const tilt = 1.12 * swell
        const along = radial * sin(a)
        x = radial * cos(a)
        y = along * cos(tilt) - lift * sin(tilt)
        z = along * sin(tilt) + lift * cos(tilt)
        break
      }
      case 'coin': {
        // The instantaneous rim contact stays fixed as the coin precesses.
        const azimuth = turn * (1 + t)
        const tip = 0.96 * gate * (1 - 0.3 * ease(t))
        const offset = d * cos(a - azimuth) - 232
        const along = 232 + offset * cos(tip)
        const across = d * sin(a - azimuth)
        x = along * cos(azimuth) - across * sin(azimuth)
        y = along * sin(azimuth) + across * cos(azimuth)
        z = offset * sin(tip)
        light -= z / 900
        break
      }
      case 'stack': {
        // Tilt a coaxial stack and pull the camera back as it opens.
        const tilt = 1.29 * swell
        const slide = (ring - 1) * 123 * swell
        const zoom = 1 - 0.15 * swell
        const along = y * zoom
        x *= zoom
        y = along * cos(tilt) - slide * sin(tilt)
        z = along * sin(tilt) + slide * cos(tilt)
        size *= zoom
        break
      }
      case 'tumble': {
        // Compose yaw, pitch and bank as rigid rotations in three planes.
        const yaw = TAU * ease(t)
        const pitch = 0.8 * swell - 0.43 * sin(yaw)
        const bank = -0.93 * swell * sin(yaw + 0.7)
        const side = x * cos(yaw)
        const lift = x * sin(yaw)
        const down = y * cos(pitch) - lift * sin(pitch)
        z = y * sin(pitch) + lift * cos(pitch)
        x = side * cos(bank) - down * sin(bank)
        y = side * sin(bank) + down * cos(bank)
        break
      }
      case 'juggle': {
        const path = turn + (ring * TAU) / 3
        const scale = 1 - gate * 0.54
        x = scale * x + 126 * gate * cos(path)
        y = scale * y + 126 * gate * sin(path)
        size *= 1 - gate * 0.3
        break
      }
      case 'zipper': {
        const pinch = bell((t - (0.46 * (y + 232)) / 464) / 0.54)
        x *= 1 - 0.95 * pinch
        light -= 0.52 * pinch
        break
      }
      case 'lens': {
        const dx = x - 650 * (t - 0.5),
          dy = y - 80 * sin(turn)
        const focus = gate * Math.exp(-(dx * dx + dy * dy) / (2 * 87 ** 2))
        x = x * (1 - 0.22 * gate) + dx * focus
        y = y * (1 - 0.22 * gate) + dy * focus
        size *= 1 + 0.95 * focus
        light -= 0.55 * (gate - focus)
        break
      }
      case 'relay': {
        const handoff = ease((t - (0.62 * index) / count) / 0.38)
        const side = ring === 1 ? -1 : 1
        const startX = x
        x = mix(x, -side * y, handoff)
        y = mix(y, side * startX, handoff)
        size *= 1 + 0.55 * sin(PI * handoff)
        break
      }
      case 'quarters': {
        const sector = Math.floor((4 * index) / count)
        const pivot = ((sector + 0.5) * PI) / 2
        const px = 116 * cos(pivot),
          py = 116 * sin(pivot)
        const rotation = TAU * ease(t) * (sector % 2 ? 1 : -1)
        const scale = 1 - 0.17 * gate
        const dx = x - px,
          dy = y - py
        x = px + scale * (dx * cos(rotation) - dy * sin(rotation))
        y = py + scale * (dx * sin(rotation) + dy * cos(rotation))
        break
      }
      case 'hourglass': {
        const progress = ease((t - (0.42 * abs(y)) / 232) / 0.58)
        const height = 1 - 2 * progress
        // Keep separate lanes through the waist of the hourglass.
        const throat = 1 - height * height
        x = x * height ** 3 + throat * (ring - 1) * 18 + 23 * throat * sin(2 * angle)
        y = y * height + 31 * throat * cos(angle)
        size *= 0.55 + 0.45 * abs(height)
        break
      }
      case 'pinball': {
        // A triangle wave reflects the center at the four walls.
        const path = (p) => 1 - 4 * abs(wrap(p) - 0.5)
        x = x * (1 - 0.66 * gate) + 151 * gate * path(2 * t + 0.17)
        y = y * (1 - 0.66 * gate) + 151 * gate * path(1.5 * t + 0.39)
        size *= 1 - 0.52 * gate
        break
      }
      case 'fountain': {
        const flight = ease((t - (0.47 * (y + 232)) / 464) / 0.53)
        const lift = 4 * flight * (1 - flight)
        x *= 1 - 2 * flight
        y = mix(y, -208 + 29 * sin(angle), lift)
        x += 45 * lift * cos(angle)
        size *= 1 - 0.44 * lift
        light -= 0.42 * lift
        break
      }
      case 'aftershock': {
        for (const side of [-1, 1]) {
          const dx = x - side * 152
          const distance = Math.hypot(dx, y)
          const delay = distance / 900 + (side === 1 ? 0.33 : 0)
          const wave = bell((t - delay) / 0.24)
          const pull = (71 * wave) / max(71, distance)
          x -= pull * dx
          y -= pull * y
          size *= 1 + wave * 0.65
        }
        break
      }
      case 'pleats': {
        const bend = 1.28 * swell
        const panel = wrap((x + 56) / 112)
        z = (28 - 112 * abs(panel - 0.5)) * sin(bend)
        x *= cos(bend)
        light -= 0.6 * swell * (panel < 0.5 ? 1 : 0)
        break
      }
      case 'eddy': {
        const px = 133 * cos(turn),
          py = 133 * sin(turn)
        const dx = x - px,
          dy = y - py
        const twist = 4.8 * gate * Math.exp(-(dx * dx + dy * dy) / (2 * 76 ** 2))
        x = (px + dx * cos(twist) - dy * sin(twist)) * (1 - 0.22 * gate)
        y = (py + dx * sin(twist) + dy * cos(twist)) * (1 - 0.22 * gate)
        break
      }
    }
    return project(x, y, z, size, light)
  })
}

// In set three, each dot can take a new role. Use its stable index across
// all three rings to choreograph the transition out of the mark and back.
function transformDots(name, t, turn, swell, gate) {
  return logo.map(({ ring, index, count, distance: d, radius, angle }, i) => {
    let x = d * cos(angle),
      y = d * sin(angle),
      z = 0
    let size = radius,
      light = 1
    switch (name) {
      case 'blink': {
        const open = 1 - bell((t - 0.46) / 0.145)
        const gaze = 64 * (2 * ease((t - 0.36) / 0.11) - ease((t - 0.21) / 0.08) - ease((t - 0.69) / 0.09))
        if (ring === 2) {
          const side = index < 16 ? 1 : -1
          const u = (index % 16) / 8 - 1
          x = mix(x, -side * (225 * u + 7 * (1 - open)), gate)
          y = mix(y, side * 112 * (1 - u * u) * open, gate)
          size = mix(size, 5 + 6 * open, gate)
        } else {
          const r = ring === 1 ? 76 : 28 + 7 * sin(2 * turn)
          x = mix(x, gaze + r * cos(angle), gate)
          y = mix(y, open * r * sin(angle), gate)
          size = mix(size, ring === 1 ? 8 : 14, gate)
          const iris = ease((open - 0.09) / 0.49)
          light *= iris
        }
        break
      }
      case 'cube': {
        // Six beads per edge. Assemble one axis at a time, then twist the faces.
        const edge = Math.floor(i / 6),
          axis = Math.floor(edge / 4)
        const frame = ease((t - axis * 0.035) / 0.21) * ease((1 - t - (2 - axis) * 0.035) / 0.21)
        const u = ((i % 6) - 2.5) / 3
        const p = edge & 1 ? 1 : -1,
          q = edge & 2 ? 1 : -1
        const side = axis === 0 ? u : axis === 1 ? p : q
        const down = axis === 1 ? u : axis === 2 ? p : q
        const back = axis === 2 ? u : axis === 0 ? p : q
        const yaw = 0.64 + 1.8 * ease((t - 0.22) / 0.56) + 0.82 * down * bell((t - 0.32) / 0.36)
        const pitch = 0.49 + 0.17 * sin(turn)
        const lift = side * sin(yaw) + back * cos(yaw)
        x = mix(x, 129 * (side * cos(yaw) - back * sin(yaw)), frame)
        y = mix(y, 129 * (down * cos(pitch) - lift * sin(pitch)), frame)
        z = frame * 129 * (down * sin(pitch) + lift * cos(pitch))
        size = mix(size, 15, frame)
        light -= 0.24 * frame
        break
      }
      case 'butterfly': {
        let dx, dy
        if (i < 8) {
          dx = 0
          dy = 23 * i - 75
        } else if (i < 16) {
          const u = ((i % 4) + 1) / 4
          dx = (i < 12 ? -1 : 1) * (30 * u + 29 * u * u)
          dy = -75 - 93 * u
        } else {
          const upper = (i - 16) % 28 < 14
          const phi = (TAU * ((i - 16) % 14)) / 14
          const reach = (1 - cos(phi)) / 2
          const width = 0.76 - 0.24 * cos(3 * turn - (upper ? 0 : 0.46))
          dx = (i < 44 ? -1 : 1) * (23 + width * (12 + (upper ? 143 : 103) * reach - 25 * sin(phi)))
          dy = (upper ? -1 : 1) * (28 + 113 * reach + 39 * sin(phi))
        }
        x = mix(x, dx, gate)
        y = mix(y, dy + 12 * sin(2 * turn), gate)
        size = mix(size, i < 8 ? 18 : i < 16 ? 9 : 14, gate)
        break
      }
      case 'galaxy': {
        const reach = Math.floor(i / 4) / 17
        const twist = (i * PI) / 2 + 4.3 * (1 - reach) + turn * (1.9 - 0.68 * reach)
        const r = 17 + 195 * reach
        const tilt = 0.68 + 0.43 * cos(turn)
        x = mix(x, r * cos(twist), gate)
        y = mix(y, r * sin(twist) * cos(tilt), gate)
        z = gate * r * sin(twist) * sin(tilt)
        size = mix(size, 14 - 7 * reach, gate)
        break
      }
      case 'cradle': {
        // Six equal pendulums. Transfer motion at the bottom of each swing.
        const bob = Math.floor(i / 12),
          bead = i % 12
        const swing = 0.55 * sin(3 * turn)
        const angle = bob === 0 ? min(0, swing) : bob === 5 ? max(0, swing) : 0
        const length = bead < 4 ? bead * 39 : 166
        const rim = bead < 4 ? 0 : 17
        x = mix(x, (bob - 2.5) * 54 + length * sin(angle) + rim * cos((bead * PI) / 4), gate)
        y = mix(y, length * cos(angle) - 89 + rim * sin((bead * PI) / 4), gate)
        size = mix(size, bead < 4 ? 6 : 9, gate)
        light -= bead < 4 ? gate * 0.52 : 0
        break
      }
      case 'jellyfish': {
        const stroke = 0.5 - 0.5 * cos(3 * turn)
        const rim = 158 - 39 * stroke
        const base = -29 + 17 * sin(3 * turn)
        const drift = 16 * sin(turn)
        let dx, dy
        if (i < 25) {
          const arch = (PI * i) / 24
          dx = -rim * cos(arch)
          dy = -(119 + 35 * stroke) * sin(arch)
        } else if (i < 37) {
          const u = (i - 24) / 13
          dx = rim * (2 * u - 1)
          dy = 16 * sin(5 * PI * u) ** 2
        } else {
          const strand = Math.floor((i - 37) / 7) - 2
          const u = (((i - 37) % 7) + 1) / 7
          dx = strand * rim * 0.35 * (1 - 0.27 * u) + 24 * u * sin(3 * turn - 6 * u + 0.47 * strand)
          dy = (199 - 16 * abs(strand)) * u + 10
        }
        x = mix(x, drift + dx, gate)
        y = mix(y, base + dy, gate)
        size = mix(size, i < 25 ? 16 : i < 37 ? 12 : 9, gate)
        break
      }
      case 'infinity': {
        const phase = (TAU * i) / 72 + turn * 1.17
        const pulse = (0.5 + 0.5 * cos((i * TAU) / 36)) ** 5
        x = mix(x, 212 * sin(phase), gate)
        y = mix(y, 115 * sin(2 * phase), gate)
        z = 105 * gate * cos(phase)
        size = mix(size, 8 + 10 * pulse, gate)
        light -= 0.52 * gate * (1 - pulse)
        break
      }
      case 'gravity': {
        const seed = wrap(i * 0.61803398875)
        const row = Math.floor(i / 18)
        const floor = 217 - 26 * row
        // Constant acceleration to the floor, then two shorter ballistic arcs.
        const drop = 0.08 + 0.34 * Math.sqrt(abs(floor - y) / 452)
        const time = t - 0.025 * seed
        const fall = clamp(time / drop)
        const bounce = (u) => 4 * clamp(u) * (1 - clamp(u))
        const flight = 0.19 * bounce((time - drop) / 0.145) + 0.045 * bounce((time - drop - 0.145) / 0.07)
        const rise = ease((t - 0.66 - 0.1 * seed) / 0.24)
        const slide = ease(fall) * (1 - rise)
        x = mix(x, ((i % 18) - 8.5) * 25 + (row % 2) * 11, slide)
        y = mix(y, mix(y, floor, fall * fall) - abs(floor - y) * flight, 1 - rise)
        size = mix(size, 11, slide)
        break
      }
      case 'sunflower': {
        const open = ease((t - i / 900) / 0.2) * ease((1 - t - i / 900) / 0.2)
        const core = i < 24
        const petal = ((Math.floor(i / 6) - 4) * PI) / 4 + 0.23 * sin(turn)
        const phi = core ? i * PI * (3 - Math.sqrt(5)) + 0.6 * turn : petal
        const reach = core
          ? 77 * Math.sqrt((i + 0.5) / 24) * (1 + 0.06 * sin(3 * turn - i / 9))
          : 153 + cos((i * TAU) / 6) * (53 + 12 * cos(2 * turn - phi))
        const width = core ? 0 : 44 * sin((i * TAU) / 6)
        x = mix(x, reach * cos(phi) - width * sin(phi), open)
        y = mix(y, reach * sin(phi) + width * cos(phi), open)
        size = mix(size, core ? 9 : 17 + 4 * cos((i * TAU) / 6), open)
        break
      }
      case 'clock': {
        const tick = 12 * t
        const seconds = Math.floor(tick) + ease(wrap(tick) / 0.42)
        const hand =
          i < 36 ? (TAU * i) / 36 : i < 44 ? -1.1 + t * 0.6 : i < 56 ? 0.7 + t * 2.1 : (seconds * TAU) / 12
        const r = i < 36 ? 209 : i < 44 ? (i - 36) * 13 : i < 56 ? (i - 43) * 13 : (i - 55) * 11
        x = mix(x, r * sin(hand), gate)
        y = mix(y, -r * cos(hand), gate)
        size = mix(size, i < 36 ? (i % 3 ? 6 : 15) : i < 44 ? 11 : i < 56 ? 8 : 5, gate)
        light -= i >= 56 ? 0.42 * gate : 0
        break
      }
      case 'trefoil': {
        // Three over-under crossings, with a glint following the strand.
        const knot = ease(t / 0.27) * ease((1 - t) / 0.27)
        const u = (TAU * i) / 72 + 0.22 * sin(turn)
        const spin = 0.72 * sin(turn)
        const pitch = 0.5 * sin(2 * turn - 0.32)
        const side = 72 * (sin(u) + 2 * sin(2 * u))
        const down = 72 * (cos(u) - 2 * cos(2 * u))
        const lift = -113 * sin(3 * u)
        const along = down * cos(pitch) - lift * sin(pitch)
        const glint = (0.5 + 0.5 * cos(u - 2 * turn)) ** 9
        x = mix(x, side * cos(spin) - along * sin(spin), knot)
        y = mix(y, side * sin(spin) + along * cos(spin), knot)
        z = knot * (down * sin(pitch) + lift * cos(pitch))
        size = mix(size, 14 + 5 * glint, knot)
        light -= knot * (0.27 - 0.24 * glint)
        break
      }
      case 'flock': {
        const bird = Math.floor(i / 12),
          part = i % 12
        const row = bird === 0 ? 0 : bird < 3 ? 1 : 2
        const wing = part === 11 ? 0 : (part - 5) / 5
        const beat = 3 * turn - 0.42 * bird
        const center = [0, -65, 65, -130, 0, 130][bird]
        const rise = part === 11 ? 22 : -38 * abs(wing) * cos(beat) - 21 * sin(PI * abs(wing))
        x = mix(x, center + 49 * wing + 10 * sin(turn - row * 0.5), gate)
        y = mix(y, 105 * (row - 1) + 44 * (0.5 - t) + rise, gate)
        size = mix(size, part === 5 ? 19 : 13 - 5 * abs(wing), gate)
        break
      }
      case 'rally': {
        const reflect = (p) => 1 - 4 * abs(wrap(p) - 0.5)
        const bx = 154 * reflect(2.5 * t),
          by = 148 * reflect(1.5 * t + 0.25)
        if (ring === 0) {
          const side = index < 8 ? -1 : 1
          x = mix(x, 214 * side, gate)
          y = mix(y, by * (0.64 + (0.36 * side * bx) / 154) + ((index % 8) - 3.5) * 17, gate)
          size = mix(size, 11, gate)
        } else if (ring === 1) {
          const layer = index < 4 ? 1 : index < 12 ? 2 : 3
          const theta = (index * TAU) / (4 * layer) + 3 * turn
          const r = 15 * layer
          x = mix(x, bx + r * cos(theta), gate)
          y = mix(y, by + r * sin(theta), gate)
          size = mix(size, 10 - 2 * layer, gate)
        } else {
          x = mix(x, ((index % 16) - 7.5) * 28, gate)
          y = mix(y, index < 16 ? 205 : -205, gate)
          light -= gate * 0.55
        }
        break
      }
      case 'torus': {
        // Four strands roll around the tube while the ring turns edge-on.
        const smoke = ease(t / 0.24) * ease((1 - t) / 0.24)
        const roll = ease((t - 0.14) / 0.72)
        const u = (TAU * Math.floor(i / 4)) / 18 + 0.4 * sin(turn)
        const v = ((i % 4) * PI) / 2 + 0.32 * sin(3 * u) + TAU * roll
        const tube = 38 + 23 * swell
        const radial = 155 - 19 * swell + tube * cos(v)
        const lift = tube * sin(v)
        const pitch = 0.21 + 2.12 * ease((t - 0.24) / 0.52)
        const down = radial * sin(u)
        x = mix(x, radial * cos(u), smoke)
        y = mix(y, down * cos(pitch) - lift * sin(pitch), smoke)
        z = smoke * (down * sin(pitch) + lift * cos(pitch))
        size = mix(size, 14 + 3 * sin(v), smoke)
        light -= smoke * (0.25 - 0.16 * sin(v))
        break
      }
      case 'equalizer': {
        const bar = i % 12,
          level = Math.floor(i / 12)
        const beat = (0.5 + 0.5 * cos(6 * turn - bar * 0.86)) ** 2
        const height = 115 + 94 * (1 + sin(bar * 0.59 + 2 * turn)) + 91 * beat
        x = mix(x, 38 * (bar - 5.5), gate)
        y = mix(y, 181 - (level * height) / 5, gate)
        size = mix(size, level === 5 ? 14 : 11, gate)
        light -= gate * (5 - level) * 0.11
        break
      }
      case 'snowflake': {
        const arm = Math.floor(i / 12),
          k = i % 12
        const theta = (arm * PI) / 3 + turn * 0.3
        const branch = k < 6 ? 0 : k % 2 ? 1 : -1
        const node = k < 6 ? k : Math.floor(k / 2)
        const along = k < 6 ? 25 + node * 39 : k < 8 ? 102 : k < 10 ? 129 : 185
        const across = branch * (node === 4 ? 56 : 28)
        const grow = ease((t - 0.023 * node) / 0.18) * ease((1 - t - 0.023 * node) / 0.18)
        x = mix(x, along * cos(theta) - across * sin(theta), grow)
        y = mix(y, along * sin(theta) + across * cos(theta), grow)
        size = mix(size, 10 + 6 * cos(theta * 3 + node - turn * 3) ** 8, grow)
        break
      }
      case 'dna': {
        // Two 24-bead rails and eight three-bead crosspieces share the twist.
        const ladder = ease(t / 0.25) * ease((1 - t) / 0.25)
        const rung = i >= 48
        const step = rung ? 1 + 3 * Math.floor((i - 48) / 3) : i % 24
        const across = rung ? ((i % 3) - 1) / 2 : i < 24 ? 1 : -1
        const u = (2 * step) / 23 - 1
        const wind = ease((t - 0.19) / 0.27)
        const twist = 1.65 * PI * u * wind + 4.5 * ease((t - 0.38) / 0.48)
        const tilt = -0.23 - 0.48 * sin(turn)
        const side = (184 + 18 * wind) * u,
          down = 79 * across * cos(twist)
        x = mix(x, side * cos(tilt) - down * sin(tilt), ladder)
        y = mix(y, side * sin(tilt) + down * cos(tilt), ladder)
        z = ladder * 79 * across * sin(twist)
        size = mix(size, rung ? 8 : 17, ladder)
        light -= ladder * (rung ? 0.46 : 0.12)
        break
      }
      case 'bonsai': {
        // The eight-dot trunk forks into two branches of 6 + 2 × (5 + 2 × 4) dots.
        const side = i < 40 ? -1 : 1
        const limb = (i - 8) % 32
        const twig = (limb - 6) % 13
        const level = i < 8 ? 0 : limb < 6 ? 1 : twig < 5 ? 2 : 3
        const bend = 0.56 + (limb < 19 ? 0.72 : -0.72)
        const tip = bend + (twig < 9 ? 0.61 : -0.61)
        const a = level === 0 ? 0 : 18 * min(6, limb + 1)
        const b = level < 2 ? 0 : 18 * min(5, twig + 1)
        const c = level < 3 ? 0 : 17 * (((twig - 5) % 4) + 1)
        const px = side * (a * sin(0.56) + b * sin(bend) + c * sin(tip))
        const py = 206 - 20 * min(i, 7) - a * cos(0.56) - b * cos(bend) - c * cos(tip)
        const wind = (206 - py) / 400
        const grow = ease((t - level * 0.065) / 0.24) * ease((1 - t - level * 0.045) / 0.21)
        x = mix(x, px + 35 * wind ** 2 * sin(2 * turn - wind + px / 103), grow)
        y = mix(y, py + 7 * wind * sin(3 * turn + px / 49), grow)
        size = mix(size, level === 3 && c === 68 ? 15 : 13 - 1.65 * level, grow)
        break
      }
      case 'wormhole': {
        // Six hoops recede along a curved axis. A wave runs toward the viewer.
        const near = Math.floor(i / 12) / 5
        const tunnel = ease((t - 0.065 * near) / 0.21) * ease((1 - t - 0.065 * (1 - near)) / 0.21)
        const flare = bell((t - 0.14 - 0.43 * near) / 0.31)
        const bend = 73 * (1 - near) ** 1.5
        const r = 37 + 145 * near + 12 * flare * (1 - near)
        const heading = 1.35 * turn
        const spin = (TAU * (i % 12)) / 12 + 1.83 * (1 - near) + 1.52 * ease(t) + 0.24 * flare
        x = mix(x, bend * cos(heading) + r * cos(spin), tunnel)
        y = mix(y, bend * sin(heading) + r * sin(spin), tunnel)
        z = tunnel * (-236 + 362 * near + 23 * flare * (1 - near))
        size = mix(size, 10 + 6 * near + 5 * flare, tunnel)
        light -= tunnel * (0.16 + 0.22 * near - 0.42 * flare)
        break
      }
      case 'rosette': {
        const sector = i % 8,
          petal = Math.floor(i / 8)
        const bearing = (sector * PI) / 4 + turn * 0.5
        const spin = bearing + (petal * PI) / 4 + (sector % 2 ? 1 : -1) * turn * 2
        const reach = 136 + 33 * cos(turn * 2)
        const r = petal === 8 ? 0 : 48 + 7 * cos(3 * turn)
        x = mix(x, reach * cos(bearing) + r * cos(spin), gate)
        y = mix(y, reach * sin(bearing) + r * sin(spin), gate)
        size = mix(size, petal === 8 ? 19 : 10, gate)
        break
      }
      case 'dandelion': {
        const sway = 12 * sin(2 * turn)
        let dx = -96 + sway,
          dy = -48
        if (i < 8) {
          const u = i / 7
          dx -= 25 * sin(PI * u) + u * sway
          dy += 222 * u
        } else {
          const tuft = Math.floor(i / 8) - 1,
            part = i % 8
          const phi = -PI / 2 + (tuft - 3.5) * 0.68
          const lift = ease((t - 0.19 - (7 - tuft) * 0.051) / 0.32)
          const wind = -1.16 + 0.45 * sin(3 * turn + tuft)
          const spin = mix(phi, wind, lift)
          const across = part < 3 ? 0 : (part - 5) * 12
          const along = part < 3 ? (part - 2) * 20 : 22 - 0.014 * across ** 2
          const tx = [1, 74, 143, 19, 103, 171, 12, 100][tuft]
          const ty = [-142, -110, -93, -38, -14, 32, 77, 116][tuft]
          dx =
            mix(dx + 74 * cos(phi), tx + 10 * sin(turn + tuft), lift) +
            along * cos(spin) -
            across * sin(spin)
          dy =
            mix(dy + 74 * sin(phi), ty - 14 * sin(2 * turn + tuft), lift) +
            along * sin(spin) +
            across * cos(spin)
        }
        x = mix(x, dx, gate)
        y = mix(y, dy, gate)
        size = mix(size, i < 8 ? 14 : i % 8 === 0 ? 14 : i % 8 < 3 ? 8 : 10, gate)
        break
      }
      case 'globe': {
        // A golden-angle spiral spreads the 72 points evenly over a sphere.
        const shell = ease((t - ring * 0.025) / 0.23) * ease((1 - t - (2 - ring) * 0.025) / 0.23)
        const latitude = (i + 0.5) / 36 - 1
        const longitude = i * PI * (3 - Math.sqrt(5)) + 3.9 * ease((t - 0.15) / 0.7)
        const belt = Math.sqrt(1 - latitude * latitude)
        const east = belt * cos(longitude),
          front = belt * sin(longitude)
        const tilt = 0.42 * sin(turn - 0.6)
        const r = 201 + 13 * bell((t - 0.22) / 0.48)
        x = mix(x, r * (east * cos(tilt) - latitude * sin(tilt)), shell)
        y = mix(y, r * (latitude * cos(tilt) + east * sin(tilt)), shell)
        z = shell * r * front
        size = mix(size, 15 + 4 * front, shell)
        light -= shell * (0.25 + 0.16 * east + 0.09 * latitude)
        break
      }
      case 'fission': {
        // Each semicircle opens into a complete copy with 8, 12 and 16 dots.
        const side = cos(angle + PI / count) > 0 ? 1 : -1
        const split = ease(t / 0.29) * ease((1 - t) / 0.29)
        const tilt = 0.64 * sin(2 * turn)
        const reach = d * (0.44 + 0.025 * sin(3 * turn))
        const phi = 2 * angle + side * 0.52 * sin(turn) + (ring === 1 ? PI / 12 : 0)
        x = mix(x, side * (126 * cos(tilt) + reach * cos(phi)), split)
        y = mix(y, side * (126 * sin(tilt) + reach * sin(phi)), split)
        size *= 1 - 0.46 * split
        break
      }
      case 'firework': {
        const ray = i % 12,
          trail = Math.floor(i / 12) / 5
        const launch = ease((t - 0.21) / 0.23)
        const blast = ease((t - 0.42 - 0.075 * trail) / 0.28)
        const reach = (207 - 151 * trail) * blast
        const heading = (ray * TAU) / 12 + 0.36 * trail * (1 - blast) + 0.15 * blast
        const spread = (62 - 50 * trail) * (1 - blast) + reach
        const envelope = ease(t / 0.19) * ease((1 - t) / 0.21)
        x = mix(x, -115 * (1 - launch) + spread * cos(heading), envelope)
        y = mix(y, 164 - 244 * launch + spread * sin(heading) + 100 * blast ** 2, envelope)
        size = mix(size, 3.6 + (9 - 7 * trail) * blast, envelope)
        light -= envelope * 0.72 * trail
        break
      }
    }
    return project(x, y, z, size, light)
  })
}

function project(x, y, z, size, light) {
  return { x, y, z, r: size, light }
}
