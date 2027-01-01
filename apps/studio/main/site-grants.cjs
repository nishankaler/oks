const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

function hostname(value) {
  if (typeof value !== 'string') throw Error('Enter a hostname without a scheme or path.')
  const host = value.trim().toLowerCase().replace(/\.$/, '')
  const ipv6 = host.startsWith('[') && host.endsWith(']') && net.isIP(host.slice(1, -1)) === 6
  const labels = host.split('.')
  if (
    !host ||
    host.length > 253 ||
    (!ipv6 &&
      labels.some(
        (label) => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
      ))
  )
    throw Error('Enter a hostname without a scheme or path.')
  return host
}

class SiteGrants {
  constructor(dir) {
    this.file = path.join(dir, 'web-sites.json')
  }
  list() {
    try {
      const rows = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!Array.isArray(rows)) return []
      return [
        ...new Set(
          rows.flatMap((row) => {
            try {
              return [hostname(row)]
            } catch {
              return []
            }
          })
        ),
      ]
    } catch {
      return []
    }
  }
  has(host) {
    return this.list().includes(hostname(host))
  }
  save(rows) {
    const file = this.file + '.tmp'
    fs.writeFileSync(file, JSON.stringify(rows), { mode: 0o600 })
    fs.chmodSync(file, 0o600)
    fs.renameSync(file, this.file)
  }
  add(host) {
    const allowed = hostname(host)
    this.save([...new Set([...this.list(), allowed])])
  }
  remove(host) {
    const denied = hostname(host)
    const rows = this.list().filter((entry) => entry !== denied)
    this.save(rows)
    return rows
  }
}

module.exports = { SiteGrants }
