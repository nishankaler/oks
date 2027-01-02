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
    // 40 position bits. The continuous outer orbit establishes perspective.
    // A five-bit framing prefix and CRC are camera checks, never credentials.
    const bits = '10110' + ((index * 65536 + word) * 65536 + crc).toString(2).padStart(35, '0')
    return Array.from({ length: 72 }, (_, i) => {
      const [n, offset, radius] = i < 16 ? [16, 0, .34] : i < 40 ? [24, 16, .62] : [32, 40, .91]
      const angle = (i - offset) * 2 * Math.PI / n
      const rho = radius + (i >= 40 ? 0 : bits[i] === '1' ? .042 : -.042)
      return { x: Math.cos(angle) * rho, y: Math.sin(angle) * rho, r: .034 }
    })
  })
}
module.exports = { frames }
