const { isIPv4 } = require('node:net')

// Do not advertise physical carrier NAT interfaces or public listeners as VPN
// routes. This is a route suggestion, never authentication or proof of reachability.
function privateRoutes(interfaces, hosts) {
  const tunnel = new Set()
  for (const [key, rows] of Object.entries(interfaces)) {
    if (!/^(?:utun\d+|tailscale\d*)$/.test(key)) continue
    for (const { address, internal } of rows || []) {
      if (internal || !isIPv4(address)) continue
      const [network, subnet] = address.split('.').map(Number)
      if (network === 100 && subnet >= 64 && subnet <= 127) tunnel.add(address)
    }
  }
  return [...new Set(hosts)]
    .filter((host) => {
      const [ip, port, ...extra] = host.split(':')
      return !extra.length && tunnel.has(ip) && /^\d{4,5}$/.test(port) && +port >= 1024 && +port <= 65535
    })
    .slice(0, 4)
}

module.exports = { privateRoutes }
