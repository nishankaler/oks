// Only the server's one-use proof authorizes the optical response. CRC
// filters camera errors before any bytes are sent. Never log the frames.
function frames(image) {
  const [, visual, nonce] = image.split(':')
  return Array.from({ length: 8 }, (_, index) => {
    const word = parseInt(nonce.slice(index * 4, index * 4 + 4), 16)
    let crc = 65535
    for (const byte of [...Buffer.from(visual), index, word >> 8, word & 255]) {
      crc ^= byte << 8
      for (let k = 0; k < 8; k++) crc = ((crc << 1) ^ (crc & 32768 ? 0x1021 : 0)) & 65535
    }
    const bits = ((index * 65536 + word) * 32768 + (crc & 32767)).toString(2).padStart(34, '0')
    return Array.from({ length: 72 }, (_, i) => {
      if (i >= 68) return { x: i & 1 ? .78 : -.78, y: i & 2 ? .78 : -.78, r: .078, light: 2 }
      const [n, offset, radius] = i < 12 ? [12, 0, .32] : i < 36 ? [24, 12, .60] : [32, 36, .89]
      const a = (i - offset + .5) * 2 * Math.PI / n
      const light = Number(bits[i >> 1]) ^ (i & 1)
      return { x: Math.cos(a) * radius, y: Math.sin(a) * radius, r: light ? .046 : .028, light }
    })
  })
}
module.exports = { frames }
