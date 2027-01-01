const dns = require('node:dns').promises
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const { redact } = require('./stream.cjs')

const maxBytes = 2 * 1024 * 1024
const maxChars = 16000
const maxRedirects = 5
const timeoutMs = 15000

function ipv4Number(address) {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return null
  return parts.reduce((value, part) => value * 256 + part, 0)
}

function ipv6Number(address) {
  let value = address.toLowerCase().split('%')[0]
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':')
    const ipv4 = ipv4Number(value.slice(lastColon + 1))
    if (ipv4 === null) return null
    value =
      value.slice(0, lastColon + 1) +
      ((ipv4 >>> 16) & 0xffff).toString(16) +
      ':' +
      (ipv4 & 0xffff).toString(16)
  }
  const halves = value.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves[1] ? halves[1].split(':') : []
  const missing = 8 - left.length - right.length
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null
  const groups = [...left, ...Array(missing).fill('0'), ...right]
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null
  return groups.reduce((result, group) => (result << 16n) | BigInt('0x' + group), 0n)
}

function inRange(value, start, end) {
  return value >= start && value <= end
}

function unsafeIPv4(address) {
  const value = ipv4Number(address)
  if (value === null) return true
  const first = value >>> 24
  const second = (value >>> 16) & 255
  const third = (value >>> 8) & 255
  return (
    first === 168 && second === 63 && third === 129 && (value & 255) === 16 ||
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 0) ||
    (first === 192 && second === 168) ||
    (first === 192 && second === 88 && ((value >>> 8) & 255) === 99) ||
    (first === 192 && second === 2) ||
    (first === 198 && (second === 18 || second === 19)) ||
    (first === 198 && second === 51 && ((value >>> 8) & 255) === 100) ||
    (first === 203 && second === 0 && ((value >>> 8) & 255) === 113) ||
    first >= 224
  )
}

function unsafeIPv6(address) {
  const value = ipv6Number(address)
  if (value === null) return true
  const prefix = (bits) => value >> BigInt(128 - bits)
  if (prefix(96) === 0xffffn) return true
  if (prefix(96) === 0n) {
    const mapped = Number(value & 0xffffffffn)
    const embedded = [mapped >>> 24, (mapped >>> 16) & 255, (mapped >>> 8) & 255, mapped & 255].join('.')
    return unsafeIPv4(embedded)
  }
  return (
    !inRange(value, 0x20000000000000000000000000000000n, 0x3fffffffffffffffffffffffffffffffn) ||
    prefix(32) === 0x20010db8n ||
    prefix(23) === 0x100080n ||
    prefix(16) === 0x2002n ||
    prefix(20) === 0x3fff0n
  )
}

function unsafeAddress(address) {
  const family = net.isIP(address)
  return family === 4 ? unsafeIPv4(address) : family === 6 ? unsafeIPv6(address) : true
}

function parseURL(input, base) {
  if (typeof input !== 'string' || input.length > 8192) throw Error('Enter a valid web address.')
  let url
  try {
    url = new URL(input, base)
  } catch {
    throw Error('Enter a valid web address.')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw Error('Only public HTTP and HTTPS pages can be fetched.')
  return url
}

function domain(input) {
  const host = parseURL(input).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (net.isIP(host) && unsafeAddress(host))
    throw Error('This web address resolves to a restricted network.')
  return host
}

function timeoutSignal(parent, duration = timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(Error('Web fetch timed out.')), duration)
  const cancel = () => controller.abort(parent.reason || Error('Web fetch stopped.'))
  if (parent?.aborted) cancel()
  else parent?.addEventListener('abort', cancel, { once: true })
  return {
    signal: controller.signal,
    close() {
      clearTimeout(timer)
      parent?.removeEventListener('abort', cancel)
    },
  }
}

function waitFor(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason || Error('Web fetch stopped.'))
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason || Error('Web fetch stopped.'))
    signal.addEventListener('abort', cancel, { once: true })
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener('abort', cancel)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', cancel)
        reject(error)
      }
    )
  })
}

async function resolvePublic(hostname, lookup) {
  const host = hostname.replace(/^\[|\]$/g, '')
  const family = net.isIP(host)
  const rows = family ? [{ address: host, family }] : await lookup(host)
  const addresses = Array.isArray(rows) ? rows : [rows]
  if (!addresses.length || addresses.some((row) => !row?.address || unsafeAddress(row.address)))
    throw Error('This web address resolves to a restricted network.')
  return addresses[0]
}

function requestPage(url, address, signal) {
  const transport = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = transport.get(
      url,
      {
        signal,
        headers: {
          accept: 'text/html, application/xhtml+xml, text/plain, application/json;q=0.9',
          'accept-encoding': 'identity',
        },
        lookup: (_host, options, callback) =>
          options.all
            ? callback(null, [address])
            : callback(null, address.address, address.family),
      },
      (res) => {
        const length = Number(res.headers['content-length'])
        if (Number.isFinite(length) && length > maxBytes) {
          res.destroy()
          reject(Error('The web page is larger than 2 MB.'))
          return
        }
        const chunks = []
        let size = 0
        res.on('data', (chunk) => {
          size += chunk.length
          if (size > maxBytes) {
            res.destroy(Error('The web page is larger than 2 MB.'))
            return
          }
          chunks.push(chunk)
        })
        res.on('error', reject)
        res.on('end', () =>
          resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) })
        )
      }
    )
    req.on('error', reject)
  })
}

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity) => {
    const lower = entity.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    if (lower === 'nbsp') return ' '
    const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number(lower.slice(1))
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })
}

function readableHTML(source, base) {
  return decodeEntities(
    source
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|nav|svg|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_match, attrs, contents) => {
        const match = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
        const text = contents.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
        if (!match) return text
        try {
          const link = new URL(match[1] || match[2] || match[3], base)
          return ['http:', 'https:'].includes(link.protocol) ? `${text} (${link.href})` : text
        } catch {
          return text
        }
      })
      .replace(/<(?:br|\/p|\/div|\/h[1-6]|\/li|\/tr|\/section|\/article)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .replace(/[ \t\r\f\v]+/g, ' ')
      .replace(/\n\s+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )
}

function readableText(source, type, url) {
  if (/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type)) return readableHTML(source, url)
  if (/^(?:text\/|application\/(?:json|xml))/i.test(type)) return decodeEntities(source)
  throw Error('This page did not return readable text.')
}

async function fetchWebpage(input, signal, deps = {}) {
  const timeout = timeoutSignal(signal, deps.timeoutMs || timeoutMs)
  const lookup =
    deps.lookup ||
    (async (host) => {
      const { address, family } = await dns.lookup(host, { all: false, verbatim: true })
      return [{ address, family }]
    })
  const request = deps.request || requestPage
  try {
    let url = parseURL(input)
    for (let redirects = 0; ; redirects++) {
      const address = await waitFor(resolvePublic(url.hostname, lookup), timeout.signal)
      const response = await request(url, address, timeout.signal)
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (redirects >= maxRedirects) throw Error('The web page redirected too many times.')
        const location = response.headers.location
        if (!location) throw Error('The web page returned an invalid redirect.')
        url = parseURL(location, url)
        continue
      }
      if (response.status < 200 || response.status >= 300)
        throw Error(`The web page returned HTTP ${response.status}.`)
      const body = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body || '')
      if (body.length > maxBytes) throw Error('The web page is larger than 2 MB.')
      const type = String(response.headers['content-type'] || '')
      const text = readableText(body.toString('utf8'), type, url.href)
      return redact(text).slice(0, maxChars)
    }
  } catch (error) {
    if (timeout.signal.aborted && !signal?.aborted) throw Error('Web fetch timed out.')
    throw error
  } finally {
    timeout.close()
  }
}

module.exports = { fetchWebpage, domain, unsafeAddress }
