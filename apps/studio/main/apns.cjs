const http2 = require('node:http2')
const { sign } = require('node:crypto')

const endpoints = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
}
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')

class APNs {
  constructor({ privateKey, keyId, endpoint, ca, now = () => Date.now(), idle = 30000 }) {
    Object.assign(this, { privateKey, keyId, endpoint, ca, now, idle })
    this.sessions = new Map()
    this.providerToken = ''
    this.providerTokenExpires = 0
  }
  jwt() {
    const now = Math.floor(this.now() / 1000)
    if (this.providerToken && this.providerTokenExpires > now) return this.providerToken
    const message = encode({ alg: 'ES256', kid: this.keyId }) + '.' + encode({ iss: 'Z32Z82XA66', iat: now })
    const signature = sign('sha256', Buffer.from(message), {
      key: this.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url')
    this.providerToken = message + '.' + signature
    this.providerTokenExpires = now + 50 * 60
    return this.providerToken
  }
  session(environment) {
    const current = this.sessions.get(environment)
    if (current && !current.session.closed && !current.session.destroyed) {
      clearTimeout(current.timer)
      current.timer = null
      return current
    }
    const endpoint = typeof this.endpoint === 'function'
      ? this.endpoint(environment)
      : this.endpoint || endpoints[environment]
    const session = http2.connect(endpoint, this.ca ? { ca: this.ca } : {})
    const row = { session, timer: null }
    this.sessions.set(environment, row)
    session.on('close', () => {
      clearTimeout(row.timer)
      if (this.sessions.get(environment) === row) this.sessions.delete(environment)
    })
    session.on('error', () => {
      clearTimeout(row.timer)
      if (this.sessions.get(environment) === row) this.sessions.delete(environment)
    })
    return row
  }
  idleSession(environment, row) {
    clearTimeout(row.timer)
    row.timer = setTimeout(() => row.session.close(), this.idle)
    row.timer.unref?.()
  }
  async request(environment, apnsToken, payload, type) {
    const row = this.session(environment)
    const activity = type === 'liveactivity'
    const update = activity && payload.aps.event === 'update'
    return new Promise((resolve, reject) => {
      const request = row.session.request({
        ':method': 'POST',
        ':path': '/3/device/' + apnsToken,
        'apns-topic': activity ? 'com.nrth.openkey.push-type.liveactivity' : 'com.nrth.openkey',
        'apns-push-type': activity ? 'liveactivity' : 'alert',
        'apns-priority': update ? '5' : '10',
        'apns-expiration': update ? '0' : String(Math.floor(this.now() / 1000) + (activity ? 120 : 3600)),
        authorization: 'bearer ' + this.jwt(),
        'content-type': 'application/json',
      })
      const chunks = []
      let status = 0
      request.on('response', (headers) => {
        status = Number(headers[':status'] || 0)
      })
      request.on('data', (chunk) => chunks.push(chunk))
      request.once('error', (error) => {
        this.idleSession(environment, row)
        reject(error)
      })
      request.once('end', () => {
        this.idleSession(environment, row)
        let body = {}
        try {
          body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
        } catch {}
        resolve({ status, reason: typeof body.reason === 'string' ? body.reason : '' })
      })
      request.end(JSON.stringify(payload))
    })
  }
  async send(registration, payload, type, canRetry) {
    const result = await this.request(registration.environment, registration.token, payload, type)
    if (
      result.status === 403 &&
      ['ExpiredProviderToken', 'InvalidProviderToken'].includes(result.reason) &&
      (!canRetry || canRetry())
    ) {
      this.providerToken = ''
      this.providerTokenExpires = 0
      return this.request(registration.environment, registration.token, payload, type)
    }
    return result
  }
  close() {
    for (const row of this.sessions.values()) {
      clearTimeout(row.timer)
      row.session.close()
    }
    this.sessions.clear()
  }
}

module.exports = { APNs }
