const { randomInt } = require('node:crypto')

const requestID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const lifetime = 5 * 60 * 1000

// The desktop app owns one Codex account. Reuse an existing connection,
// never sign it out or switch accounts from a paired device. Sign-in
// progress belongs to one phone and stays out of status and event feeds.
class PhoneChatGPT {
  constructor(phone, service, approve) {
    this.phone = phone
    this.service = service
    this.approve = approve
  }

  status() {
    const status = this.service.status()
    if (!status.connected) return { state: this.service.busy || this.attempt ? 'busy' : 'disconnected' }
    const limits = status.limits.find((row) => row.id === 'codex')
    return {
      state: 'connected',
      ...(status.plan && { plan: status.plan }),
      windows: (limits?.windows || []).map(({ remaining, minutes, resetsAt }) => ({
        remaining, minutes, resetsAt,
      })),
    }
  }

  cancel(deviceID) {
    const row = this.attempt
    if (!row || (deviceID && row.device.id !== deviceID)) return
    this.attempt = undefined
    clearTimeout(row.timer)
    row.progress = { state: 'cancelled' }
    row.controller.abort()
  }

  active(row) {
    if (this.attempt !== row) return false
    if (row.expires > this.phone.now() && this.phone.devices.includes(row.device) &&
        !this.phone.account.denial(row.device)) return true
    this.cancel()
    return false
  }

  action(device, body, send) {
    if (Object.keys(body).length !== 2 || !['start', 'status', 'cancel'].includes(body.action) ||
        typeof body.requestId !== 'string' || !requestID.test(body.requestId)) return send(400)
    if (!this.phone.devices.includes(device) || this.phone.account.denial(device)) return send(401)
    const id = body.requestId.toLowerCase()
    const current = this.attempt
    if (current && this.active(current) && current.device === device && current.id === id) {
      if (body.action === 'cancel') {
        this.cancel()
        return send(200, { state: 'cancelled' })
      }
      const progress = current.progress
      if (progress.state === 'declined' || progress.state === 'failed') this.cancel()
      return send(200, progress)
    }
    if (body.action !== 'start') return send(200, this.service.status().connected ? this.status() : { state: 'expired' })
    const status = this.status()
    if (status.state !== 'disconnected') return send(200, status)
    if (this.phone.now() < this.nextPrompt) return send(429)
    this.nextPrompt = this.phone.now() + 10000
    const confirmation = String(randomInt(100000, 1000000))
    const row = {
      device, id, controller: new AbortController(),
      expires: this.phone.now() + lifetime,
      progress: { state: 'approval', confirmation },
    }
    row.timer = setTimeout(() => {
      if (this.attempt === row) this.cancel()
    }, lifetime)
    row.timer.unref?.()
    this.attempt = row
    send(202, row.progress)
    this.start(row).catch(() => {
      if (this.active(row)) row.progress = { state: 'failed' }
    })
  }

  async start(row) {
    const cancel = row.controller.signal
    const allowed = await this.approve(row.progress.confirmation, cancel)
    if (!this.active(row)) return
    if (!allowed) {
      row.progress = { state: 'declined' }
      return
    }
    if (this.service.status().connected) return this.cancel()
    row.progress = { state: 'preparing' }
    await this.service.refresh(true, {
      cancel,
      onDeviceCode: (userCode) => {
        if (this.active(row)) row.progress = { state: 'verification', userCode }
      },
      onReturn: () => {
        if (this.active(row)) row.progress = { state: 'preparing' }
      },
    })
    if (!this.active(row)) return
    if (this.service.status().connected) this.cancel()
    else row.progress = { state: 'failed' }
  }
}

module.exports = { PhoneChatGPT }
