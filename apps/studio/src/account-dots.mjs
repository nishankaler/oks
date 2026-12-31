// Resting positions in the iPhone logo's 230-unit canvas. Keep the original
// seventy surrounding marks at preview size, thinning them for small rows.
function spiral(i) {
  const k = i % 10
  const t = k / 9
  const a = Math.floor(i / 10) * ((2 * Math.PI) / 7) + 1.28 * t
  const r = 66 + 40 * t - 1.8 * Math.sin(t * 3)
  return [Math.sin(a) * r, -Math.cos(a) * r, 5.3 - 2.4 * t, k % 2 === 1]
}

function lotus(i) {
  if (i >= 56) {
    const a = ((i - 56) * Math.PI) / 7
    return [61 * Math.sin(a), -61 * Math.cos(a), 3.9, true]
  }
  const a = (i * Math.PI) / 28
  const u = Math.cos(a * 7)
  const r = 71 + 32 * (1 - 0.25 * (1 - u) ** 2)
  return [r * Math.sin(a), -r * Math.cos(a), 4.7 + 0.45 * u, i % 2 === 1]
}

function kite(i) {
  if (i < 52) {
    const outer = i < 32
    const n = outer ? 8 : 5
    const slot = outer ? i : i - 32
    const t = (slot % n) / n
    const side = Math.floor(slot / n)
    const x = (side % 2 === 0 ? t : 1 - t) * (side < 2 ? 1 : -1)
    const y = (side % 2 === 1 ? t : 1 - t) * (side === 1 || side === 2 ? 1 : -1)
    const scale = outer ? 1 : 0.775
    return [99 * x * scale, (y < 0 ? 79 : 77) * y * scale - 22, outer ? 6.1 : 4.2, !outer || slot % 2 === 1]
  }
  const t = ((i < 62 ? i - 52 : i < 66 ? 3 : 7) + 1) / 10
  const x = 17 * t * Math.sin(t * 5.8)
  const y = 55 + 53 * t
  if (i < 62) return [x, y, 2.25, i % 2 === 0]
  const knot = (i - 62) % 4
  return [x + (knot < 2 ? -10 : 10), y + (knot % 2 === 0 ? -4 : 4), 3.6, knot % 2 === 0]
}

function squid(i) {
  if (i < 27) {
    const t = ((i - 13) * Math.PI) / 26
    const arc = Math.cos(t)
    return [71 * Math.sin(t), 22 - 106 * arc - 16 * arc ** 10, 5.6, i % 2 === 1]
  }
  if (i < 39) {
    const t = (((i - 27) % 6) + 1) / 7
    const fin = 48 + 23 * t + 32 * Math.sin(t * Math.PI)
    return [i < 33 ? -fin : fin, -75 + 82 * t, 4.7, (i - 27) % 2 === 1]
  }
  if (i < 45) return [(i - 39) * 20 - 50, 22, 5.8, false]
  const strand = Math.floor((i - 45) / 5) - 2
  const step = (i - 45) % 5
  const t = (step + 1) / 5
  const sway = 11 * t * Math.sin(-4 * t + 0.6 * strand)
  return [strand * 30 + sway, 22 + (81 - 7 * Math.abs(strand)) * t, 5.7 - 1.75 * t, step % 2 === 1]
}

const formation = (point, eyes = 0) => {
  const dots = Array.from({ length: 70 }, (_, i) => point(i))
  return { dots, eyes, compact: dots.filter((dot) => !dot[3]) }
}
export const formations = new Map([
  ['spiral', formation(spiral)],
  ['lotus', formation(lotus)],
  ['kite', formation(kite, -16)],
  ['squid', formation(squid, -8)],
])
