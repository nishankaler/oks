const { randomInt, randomUUID } = require('node:crypto')

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const confirmed = (value, key) => value?.[key] === true && Object.keys(value).length === 1

// Account discovery is only a way to request the ordinary Phone permission.
// Never send local addresses, device credentials or the LAN verifier to sync.
class PhoneAccount {
  constructor(phone, workspace, approve) {
    this.phone = phone
    this.workspace = workspace
    this.approve = approve
    this.directory = Promise.resolve()
    this.attempts = []
    this.checking = new Map()
    this.dialogs = Promise.resolve()
  }

  connect(session) {
    if (this.phone.platform !== 'darwin' || !this.approve) return
    if (this.phone.settings.accountScope !== session.scope) this.disable()
    this.session = session
    this.nonce = randomUUID()
    this.activate()
    this.phone.changed()
  }

  disconnect({ preserveDevices = false } = {}) {
    // An account-only listener must not survive sign-out. A manually enabled
    // QR listener has its own independent lifetime.
    if (this.phone.automaticAccount && !this.phone.settings.enabled && this.phone.network)
      this.phone.stop(false, { preserveDevices }).catch(() => {})
    this.disable(preserveDevices)
    this.session = undefined
    this.phone.changed()
  }

  status() {
    if (!this.session) return
    return {
      session: this.nonce, enabled: !!this.service, ready: this.live(),
      remoteEnabled: !this.phone.settings.remoteDisabled,
      remoteReady: !!this.remote?.ready,
      paired: this.paired(),
    }
  }

  paired() {
    return !!this.session && this.phone.devices.some((d) => d.accountScope === this.session.scope)
  }

  setRemote(value) {
    if (!this.session || value?.session !== this.nonce || typeof value.enabled !== 'boolean')
      throw Error('Check your OpenKey account.')
    const settings = { ...this.phone.settings, remoteDisabled: !value.enabled }
    this.phone.save(this.phone.settingsFile, settings)
    this.phone.settings = settings
    this.refreshRemote()
    this.phone.changed()
  }

  stopRemote() {
    this.remote?.abort()
    this.remote = undefined
  }

  refreshRemote() {
    if (!this.live() || this.phone.settings.remoteDisabled || !this.paired() || !this.session.transport)
      return this.stopRemote()
    if (this.remote) return
    const controller = this.remote = new AbortController()
    const reset = () => {
      if (this.remote === controller) this.stopRemote()
    }
    require('./studio-transport.cjs').listen(this.phone, this.service, controller).then(reset, reset)
  }

  configure(value) {
    const { phone, session } = this
    if (
      !session ||
      value?.session !== this.nonce ||
      !phone.servers?.length ||
      typeof value.enabled !== 'boolean'
    )
      throw Error('Check your OpenKey account and Phone settings.')
    if (value.enabled === !!this.service) return
    phone.settings.accountDisabled = !value.enabled
    phone.save(phone.settingsFile, phone.settings)
    if (value.enabled) {
      const settings = { ...phone.settings, accountScope: session.scope }
      phone.save(phone.settingsFile, settings)
      phone.settings = settings
      this.activate()
      session.renew()
    } else {
      this.disable()
    }
    phone.changed()
  }

  activate() {
    const { phone, session } = this
    if (!session || !phone.servers?.length || phone.settings.accountScope !== session.scope) return
    this.stopRemote()
    this.cancel()
    this.service = { id: randomUUID(), session, until: 0 }
    phone.stopAdvertiser()
    phone.advertise()
  }

  // Serialize offer/hide so that a slow publish cannot re-open a disabled
  // directory entry or an old hide remove a new one after rapid toggles.
  async heartbeat() {
    // Called only after the server acknowledged this exact macOS session's
    // presence. This advertises the service, never grants device access.
    const { phone, session } = this
    if (!this.service && session && phone.automaticAccount && !phone.settings.phoneDisabled &&
        !phone.settings.accountDisabled && !this.starting) {
      this.starting = true
      try {
        if (!phone.network && !phone.settings.enabled) await phone.start(phone.settings.port, session)
        if (this.session !== session || phone.settings.phoneDisabled || phone.settings.accountDisabled ||
            !phone.servers?.length) return
        if (!this.service) {
          phone.settings.accountScope = session.scope
          phone.save(phone.settingsFile, phone.settings)
          this.activate()
        }
      } finally {
        this.starting = false
      }
    }
    const { service } = this
    if (!service) return
    this.directory = this.directory
      .then(async () => {
        if (service !== this.service) return
        phone.advertise()
        if (!phone.advertiser) return
        const until = phone.now() + 90000
        const result = await service.session.offer(service.id, phone.fingerprint)
        if (service !== this.service || !confirmed(result, 'available') || until <= phone.now()) return
        const wasReady = this.live()
        if (service.until && !wasReady) this.pause()
        service.until = until
        this.refreshRemote()
        clearTimeout(this.timer)
        this.timer = setTimeout(() => this.pause(), until - phone.now())
        this.timer.unref()
        if (!wasReady) phone.changed()
      })
      .catch(() => {})
    return this.directory
  }

  live(service = this.service) {
    return !!service && service === this.service && service.until > this.phone.now()
  }

  denial(device) {
    if (!Object.hasOwn(device, 'accountScope')) return
    if (
      !device.accountScope ||
      device.accountScope !== this.phone.settings.accountScope ||
      (this.session && this.session.scope !== device.accountScope) ||
      !this.phone.devices.includes(device)
    )
      return 401
    // A cold start or missed heartbeat must not make iOS forget a saved approval.
    if (!this.session || !this.live()) return 503
  }

  pause() {
    this.stopRemote()
    clearTimeout(this.timer)
    if (this.service) this.service.until = 0
    this.cancel()
    for (const device of this.phone.devices)
      if (Object.hasOwn(device, 'accountScope')) this.phone.closeDevice(device.id)
    this.phone.changed()
  }

  disable(preserve = false) {
    const { phone, service } = this
    if (service) {
      this.service = undefined
      this.pause()
      this.directory = this.directory.then(() => service.session.hide()).catch(() => {})
      phone.stopAdvertiser()
      if (phone.servers?.length) phone.advertise()
    }
    if (
      preserve ||
      (!phone.settings.accountScope &&
        !phone.devices.some((device) => Object.hasOwn(device, 'accountScope')))
    )
      return
    delete phone.settings.accountScope
    phone.devices = phone.devices.filter((device) => !Object.hasOwn(device, 'accountScope'))
    // A storage failure cannot leave a live listener authorized.
    try {
      phone.save(phone.settingsFile, phone.settings)
    } catch {}
    try {
      phone.save(phone.devicesFile, phone.devices)
    } catch {}
  }

  // Ordinary quit retains only grant-bound device digests. They cannot be
  // used until the same login has a fresh, successful presence and offer.
  dispose() {
    this.workspace?.bindStudio(undefined)
    this.disable(true)
    this.session = undefined
  }

  cancel(pending) {
    if (!pending) {
      this.checking.clear()
      for (const row of this.phone.pending.values()) if (row.account) this.cancel(row)
      return
    }
    if (!pending.account || this.phone.pending.get(pending.key) !== pending) return false
    this.phone.pending.delete(pending.key)
    clearTimeout(pending.timer)
    pending.controller.abort()
    return true
  }

  busy(id) {
    for (const row of this.checking.values()) if (row.id === id) return true
    for (const row of this.phone.pending.values())
      if (row.deviceId === id && row.expires > Date.now() && !row.denied) return true
    return false
  }

  nextCode() {
    const codes = new Set([...this.phone.pending.values()].map((p) => p.code))
    let code
    do code = String(randomInt(100000, 1000000))
    while (codes.has(code))
    return code
  }

  async begin(service, challenge, body, send, scan = false) {
    const { phone } = this
    if (!this.live(service)) return send(401)
    if (
      body.name !== 'iPhone' ||
      typeof body.deviceId !== 'string' ||
      !uuid.test(body.deviceId) ||
      Object.keys(body).length !== 2
    )
      return send(400)
    if (phone.devices.some((row) => row.id === body.deviceId)) return send(401)
    const now = phone.now()
    this.attempts = this.attempts.filter((time) => now - time < 60000)
    const key = 'account:' + challenge
    if (this.attempts.length >= 6 || this.checking.has(key) || phone.pending.has(key) || this.busy(body.deviceId))
      return send(429)
    this.attempts.push(now)
    const claim = { id: body.deviceId }
    this.checking.set(key, claim)
    try {
      const result = await service.session.claim(service.id, challenge)
      if (this.checking.get(key) !== claim || !this.live(service) || !confirmed(result, 'accepted') ||
          phone.devices.some((row) => row.id === body.deviceId)) return send(401)
    } catch {
      return send(401)
    } finally {
      if (this.checking.get(key) === claim) this.checking.delete(key)
    }
    const pending = {
      key,
      account: service,
      deviceId: body.deviceId,
      name: 'iPhone',
      code: this.nextCode(),
      visual: scan ? require('./visual-pair.cjs').visualPair() : undefined,
      expires: Date.now() + (scan ? 45000 : 60000),
      controller: new AbortController(),
    }
    phone.pending.set(pending.key, pending)
    pending.timer = setTimeout(() => this.cancel(pending), pending.expires - Date.now())
    pending.timer.unref()
    send(202, { code: pending.code, ...pending.visual?.status() })
    // Claims run independently. Display one sheet at a time, each with its own deadline.
    this.dialogs = this.dialogs.then(() => this.review(pending)).catch(() => this.cancel(pending))
  }

  async review(pending) {
    const { account: service } = pending
    if (pending.controller.signal.aborted || pending.expires <= Date.now() || !this.live(service))
      return this.cancel(pending)
    try {
      const allowed = await this.approve(pending.code, pending.controller.signal, pending.visual)
      if (pending.visual?.status().visual) return this.cancel(pending)
      if (pending.controller.signal.aborted) return
      if (allowed === true && this.live(service) && pending.expires > Date.now()) {
        pending.approved = true
        // Polling may now issue the grant. The next phone's modal has to
        // wait for the retained scan window to finish revealing or close.
        return pending.visual?.closed
      }
    } catch {}
    this.cancel(pending)
  }
}

module.exports = { PhoneAccount }
