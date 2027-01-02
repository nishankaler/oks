const { phonePlugins, bindPhoneTurn, suggestPhone } = require('./phone-plugins.cjs')
const { cardGuidance } = require('./phone-cards.cjs')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const https = require('node:https')
const childProcess = require('node:child_process')
const { execFileSync } = childProcess
const {
  createHash,
  createPrivateKey,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} = require('node:crypto')
const { redact } = require('./stream.cjs')
const { validateImages } = require('./context.cjs')
const { modelSpecs } = require('./shared/model-specs.cjs')
const { modelEfforts } = require('./shared/effort.cjs')
const { autoEfforts } = require('./shared/auto-route.cjs')
const { isAbliteratedModel } = require('./shared/model-access.cjs')
const { APNs } = require('./apns.cjs')
const { PhoneQuestions } = require('./phone-questions.cjs')
const { PhoneReplies } = require('./phone-replies.cjs')
const { PhoneActivities } = require('./phone-activities.cjs')
const { validAppearance } = require('./bot-data.cjs')
const { PhoneAccount } = require('./phone-account.cjs')
const { PhoneChatGPT } = require('./phone-chatgpt.cjs')

function phoneUsage(status = {}, profile = {}) {
  const membership = profile?.membership?.id
  const plan = status.plan || (
    typeof membership === 'string' ? membership.replace(/^\w/, (first) => first.toUpperCase()) : undefined
  )
  const modelIds = new Map((status.models || []).flatMap((model) => [
    [model.id, model.id],
    ...(typeof model.model === 'string' ? [[model.model, model.id]] : []),
  ]))
  const models = (status.limits || []).flatMap((limit) => {
    const window = limit.windows?.[0]
    const id = modelIds.get(limit.id)
    return window && id ? [{
      id,
      remainingPercent: window.remaining,
      ...(window.resetsAt && { resetsAt: window.resetsAt }),
    }] : []
  })
  return {
    ...(plan && { plan }),
    ...(Number.isSafeInteger(profile?.walletCents) && profile.walletCents >= 0 && {
      balanceUSD: profile.walletCents / 100,
    }),
    ...(models.length && { models }),
  }
}

const token = () => randomBytes(32).toString('base64url')
const hash = (value) => createHash('sha256').update(value).digest('hex')
const autoModel = 'studio:auto'
const photoTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
const photoLimit = 8 * 1024 * 1024
const chunkLimit = 32768
const safeText = (value, limit = 20000) => {
  let text = ''
  let size = 0
  for (const char of redact(String(value || ''))) {
    const bytes = Buffer.byteLength(char)
    if (size + bytes > limit) break
    text += char
    size += bytes
  }
  return text
}
const failure = (status, message) => Object.assign(Error(message), { status })
function turnOutcome(turn) {
  if (['interrupted', 'stopped', 'cancelled'].includes(turn?.status)) return 'interrupted'
  if (turn?.error || turn?.status === 'failed') return 'failed'
  if (turn?.status === 'completed') return 'completed'
}

// An edit starts as commandExecution and finishes as fileChange. Match its
// original ID without ever sending diffs, checkpoints, paths or tool output.
function editReceipt(item) {
  if (typeof item.id !== 'string' || !/^[\w-]{1,128}$/.test(item.id)) return null
  const title = ['edit', 'write', 'patch', 'format'].includes(item.operation) ? item.operation : 'edit'
  return { id: item.id, type: 'tool', title, status: turnOutcome(item) || 'inProgress' }
}

function chunkBytes(value) {
  if (
    typeof value !== 'string' ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  )
    throw failure(400, 'Invalid base64 chunk.')
  const bytes = Buffer.from(value, 'base64')
  if (bytes.toString('base64') !== value) throw failure(400, 'Invalid base64 chunk.')
  if (!bytes.length) throw failure(400, 'Empty photo chunk.')
  if (bytes.length > chunkLimit) throw failure(413, 'Photo chunks are limited to 32,768 bytes.')
  return bytes
}
function hasImageMagic(bytes, mimeType) {
  if (mimeType === 'image/png')
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  if (mimeType === 'image/jpeg')
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  return (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
}

class Phone {
  constructor({
    dir,
    library,
    agent,
    queue,
    models,
    crew,
    plugins,
    phoneConnections, bundledGuides, installGuide, chatCreated,
    compare,
    sequences,
    usage,
    version,
    grantFullAccess,
    leaveFullAccess,
    notify = () => {},
    now = () => Date.now(),
    storage,
    apns,
    workspace,
    approveAccount,
    automaticAccount = true,
    chatgpt,
    approveChatGPT,
    platform = process.platform,
    execFile = childProcess.execFile,
    spawn = childProcess.spawn,
    isWindowFocused = () => false,
  }) {
    Object.assign(this, {
      library,
      agent,
      queue,
      models,
      crew,
      plugins,
      phoneConnections, bundledGuides, installGuide, chatCreated,
      compare,
      sequences,
      usage,
      version,
      grantFullAccess,
      leaveFullAccess,
      notify,
      now,
      storage,
    })
    this.automaticAccount = automaticAccount
    this.platform = platform
    this.execFile = execFile
    this.spawn = spawn
    this.isWindowFocused = isWindowFocused
    this.phoneSettingsOpen = false
    this.detectedIPhone = false
    this.detectedIPad = false
    this.ioregBusy = false
    this.presenceTimer =
      platform === 'darwin' ? setInterval(() => this.pollIPhone(), 5000) : null
    this.presenceTimer?.unref()
    this.dir = path.join(dir, 'phone')
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    this.uploadDir = path.join(this.dir, 'uploads')
    fs.mkdirSync(this.uploadDir, { recursive: true, mode: 0o700 })
    fs.chmodSync(this.uploadDir, 0o700)
    for (const name of fs.readdirSync(this.uploadDir))
      fs.rmSync(path.join(this.uploadDir, name), { recursive: true, force: true })
    this.settingsFile = path.join(this.dir, 'settings.json')
    this.devicesFile = path.join(this.dir, 'devices.json')
    this.settings = { enabled: false, port: 7443, pushKeyId: '', ...this.read(this.settingsFile, {}) }
    this.devices = this.read(this.devicesFile, [])
    this.streams = new Map()
    this.rate = new Map()
    this.events = []
    this.eventId = 0
    this.turns = new WeakMap()
    this.activities = new PhoneActivities(this)
    this.replies = new PhoneReplies(this)
    this.questions = new PhoneQuestions(this)
    if (chatgpt && approveChatGPT) this.chatGPT = new PhoneChatGPT(this, chatgpt, approveChatGPT)
    this.pending = new Map()
    this.approvals = new Map()
    this.photos = new Map()
    this.skillCatalog = []
    this.pushKeyFile = path.join(this.dir, 'apns-key.enc')
    this.pushKey = ''
    this.apns = apns || null
    this.advertiser = null
    this.loadPushKey()
    this.account = new PhoneAccount(this, workspace, approveAccount)
    workspace?.bindStudio(this.account)
  }
  pollIPhone() {
    if (
      this.platform !== 'darwin' ||
      (!this.phoneSettingsOpen && !this.isWindowFocused()) ||
      this.ioregBusy
    )
      return
    this.ioregBusy = true
    this.execFile(
      'ioreg',
      ['-p', 'IOUSB', '-w0'],
      { encoding: 'utf8', timeout: 3000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout = '') => {
        this.ioregBusy = false
        if (error) return
        const detectedIPhone = /"[^"]*Product Name"\s*=\s*"[^"]*\biPhone\b[^"]*"/i.test(stdout)
        const detectedIPad = /"[^"]*Product Name"\s*=\s*"[^"]*\biPad\b[^"]*"/i.test(stdout)
        if (detectedIPhone === this.detectedIPhone && detectedIPad === this.detectedIPad) return
        this.detectedIPhone = detectedIPhone
        this.detectedIPad = detectedIPad
        this.changed()
      }
    )
  }
  setPhoneSettingsOpen(open) {
    this.phoneSettingsOpen = open === true
    if (this.phoneSettingsOpen) this.pollIPhone()
  }
  advertise() {
    if (this.platform !== 'darwin' || this.advertiser || !this.servers?.length) return
    const service = this.account.service
    const child = this.spawn(
      'dns-sd',
      service
        ? ['-R', 'OpenKey-' + service.id, '_openkey._tcp.', 'local.', String(this.settings.port)]
        : ['-R', 'OpenKey Studio', '_openkey._tcp', 'local', String(this.settings.port)],
      { stdio: 'ignore' }
    )
    this.advertiser = child
    child.once('error', () => {
      if (this.advertiser === child) this.advertiser = null
    })
    child.once('exit', () => {
      if (this.advertiser === child) this.advertiser = null
    })
  }
  stopAdvertiser() {
    const child = this.advertiser
    this.advertiser = null
    child?.kill()
  }
  dispose() {
    clearInterval(this.presenceTimer)
    this.presenceTimer = null
    return this.stop(true)
  }
  read(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      return fallback
    }
  }
  save(file, value) {
    const temp = file + '.tmp'
    fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 })
    fs.renameSync(temp, file)
  }
  secureStorageAvailable() {
    try {
      return (
        this.storage?.isEncryptionAvailable() &&
        this.storage.getSelectedStorageBackend?.() !== 'basic_text'
      )
    } catch {
      return false
    }
  }
  loadPushKey() {
    if (!this.settings.pushKeyId || !fs.existsSync(this.pushKeyFile) || !this.secureStorageAvailable())
      return
    try {
      this.pushKey = this.storage.decryptString(fs.readFileSync(this.pushKeyFile))
      this.apns = new APNs({ privateKey: this.pushKey, keyId: this.settings.pushKeyId })
    } catch {
      this.pushKey = ''
      this.apns = null
    }
  }
  async importPushKey(filePath, keyId) {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== '.p8')
      throw Error('Choose an absolute .p8 key file.')
    if (typeof keyId !== 'string' || !/^[A-Z0-9]{10}$/.test(keyId))
      throw Error('Enter the 10-character Apple Key ID.')
    if (!this.secureStorageAvailable()) throw Error('Secure credential storage is unavailable.')
    let key
    try {
      key = fs.readFileSync(filePath).toString()
    } catch {
      throw Error('Could not read the Apple key file.')
    }
    if (!key.trimStart().startsWith('-----BEGIN PRIVATE KEY-----'))
      throw Error('Choose a valid P-256 PKCS#8 key file.')
    let parsed
    try {
      parsed = createPrivateKey(key)
    } catch {
      throw Error('Choose a valid P-256 PKCS#8 key file.')
    }
    if (
      parsed.asymmetricKeyType !== 'ec' ||
      parsed.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
    )
      throw Error('Choose a valid P-256 PKCS#8 key file.')
    let encrypted
    try {
      encrypted = this.storage.encryptString(key)
    } catch {
      throw Error('Could not store the Apple key securely.')
    }
    fs.writeFileSync(this.pushKeyFile + '.tmp', encrypted, { mode: 0o600 })
    fs.renameSync(this.pushKeyFile + '.tmp', this.pushKeyFile)
    this.settings = { ...this.settings, pushKeyId: keyId }
    this.save(this.settingsFile, this.settings)
    this.pushKey = key
    this.activities.clear()
    this.replies.clear()
    this.questions.clear()
    this.apns?.close()
    this.apns = new APNs({ privateKey: key, keyId })
    this.changed()
    return this.status()
  }
  removePushKey() {
    this.activities.clear()
    this.replies.clear()
    this.questions.clear()
    this.apns?.close()
    this.apns = null
    this.pushKey = ''
    this.settings = { ...this.settings, pushKeyId: '' }
    this.save(this.settingsFile, this.settings)
    fs.rmSync(this.pushKeyFile, { force: true })
    this.changed()
  }
  pushConfigured() {
    return !!(this.pushKey && this.settings.pushKeyId && this.apns)
  }
  registerPush(device, body) {
    if (body.environment !== 'sandbox' && body.environment !== 'production')
      throw failure(400, 'Choose a valid push environment.')
    if (
      !Array.isArray(body.events) ||
      body.events.some((event) => !['approval', 'agent/completed', 'chat/completed'].includes(event)) ||
      new Set(body.events).size !== body.events.length
    )
      throw failure(400, 'Choose valid notification events.')
    if (body.apnsToken === null && body.events.length === 0) {
      this.activities.remove(device.id)
      this.replies.forget(device)
      delete device.push
      this.save(this.devicesFile, this.devices)
      return {}
    }
    if (
      typeof body.apnsToken !== 'string' ||
      body.apnsToken.length < 64 ||
      body.apnsToken.length > 200 ||
      body.apnsToken.length % 2 ||
      !/^[\da-f]+$/i.test(body.apnsToken)
    )
      throw failure(400, 'Choose a valid Apple push token.')
    const preferences = this.replies.registration(body)
    if (!preferences || (body.questionReplies !== undefined && (typeof body.questionReplies !== 'boolean' ||
        (body.questionReplies && (!preferences.replyPreviews || !body.events.includes('approval'))))) ||
        (body.events.includes('chat/completed') &&
        (!preferences.replyScope || !body.events.includes('agent/completed'))))
      throw failure(400, 'Choose valid reply preferences.')
    // A background reply may wake the app and repeat an identical APNs
    // registration before the button is delivered. Preserve the exact turn,
    // its Island and its one-use offer in that case only.
    const current = device.push
    if (preferences.replyScope && current?.replyScope === preferences.replyScope &&
        current.replyPreviews === preferences.replyPreviews && !!current.questionReplies === !!body.questionReplies &&
        current.environment === body.environment && current.token === body.apnsToken.toLowerCase() &&
        current.events.length === body.events.length && current.events.every((event) => body.events.includes(event))) return {}
    if (preferences.replyScope !== device.push?.replyScope || body.environment !== device.push?.environment ||
        device.push?.events.some((event) => !body.events.includes(event)))
      this.replies.forget(device)
    this.activities.remove(device.id)
    device.push = {
      ...preferences,
      ...(body.questionReplies && { questionReplies: true }),
      token: body.apnsToken.toLowerCase(),
      environment: body.environment,
      events: body.events.slice(),
    }
    this.save(this.devicesFile, this.devices)
    return {}
  }
  removePushRegistration(deviceId) {
    const device = this.devices.find((row) => row.id === deviceId)
    if (!device?.push) return
    this.activities.remove(deviceId)
    this.replies.forget(device)
    delete device.push
    this.save(this.devicesFile, this.devices)
  }
  sendPush(event, payload, answer, recipient) {
    if (!this.pushConfigured()) return
    const local = new Map()
    for (const device of this.devices) {
      if (recipient && recipient !== device) continue
      if (!device.push?.events.includes(event) || this.account.denial(device)) continue
      const registration = device.push
      const message = answer ? this.replies.alert(device, payload, answer) :
        event === 'approval' ? this.questions.alert(device, payload) : payload
      if (this.streams.get(device.id)?.size) {
        // Deliver private reply metadata to this device only. It must not
        // enter the shared replay buffer or a different phone's stream.
        if (message.replyId) local.set(device, {
          replyId: message.replyId, replyScope: message.replyScope,
          ...(message.aps.alert !== payload.aps.alert && { excerpt: message.aps.alert.body }),
        })
        continue
      }
      this.apns
        .send(registration, message)
        .then((result) => {
          if (!this.devices.includes(device) || device.push !== registration) return
          if (result.status === 410 || (result.status === 400 && result.reason === 'BadDeviceToken'))
            this.removePushRegistration(device.id)
        })
        .catch(() => {})
    }
    return local
  }
  async certificate(named = fs.existsSync(path.join(this.dir, 'server-named.crt'))) {
    const stem = path.join(this.dir, named ? 'server-named' : 'server')
    const keyFile = stem + '.key'
    const certFile = stem + '.crt'
    const existing = fs.existsSync(keyFile) && fs.existsSync(certFile)
    if (!existing) {
      execFileSync('openssl', [
        'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
        '-pkeyopt', 'ec_param_enc:named_curve',
        '-keyout', keyFile, '-out', certFile, '-days', '3650', '-nodes', '-subj', '/CN=OpenKey Studio',
      ], { stdio: 'ignore' })
    }
    fs.chmodSync(keyFile, 0o600)
    fs.chmodSync(certFile, 0o600)
    const cert = fs.readFileSync(certFile)
    const key = fs.readFileSync(keyFile)
    // LibreSSL previously wrote explicit parameters that Electron cannot
    // decode. Retain all working pins and leave the original files intact.
    if (existing && !named && !this.devices.length) {
      try {
        require('node:tls').createSecureContext({ key, cert })
      } catch (error) {
        if (error.message.includes('DECODE_ERROR')) return this.certificate(true)
        throw error
      }
    }
    const der = cert.toString().match(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/)
    if (!der) throw Error('Phone certificate is invalid.')
    const bytes = Buffer.from(der[1].replace(/\s/g, ''), 'base64')
    return {
      key,
      cert,
      fingerprint: createHash('sha256').update(bytes).digest('hex'),
    }
  }
  addresses() {
    return [...new Set(Object.values(os.networkInterfaces()).flatMap((rows) =>
      (rows || [])
        .filter((row) => (row.family === 'IPv4' || row.family === 4) && !row.internal)
        .map((row) => row.address)
    ))]
  }
  status() {
    const current = new Set(this.addresses())
    const hosts = (this.servers || []).map((server) => server.address?.()?.address)
      .filter((host) => current.has(host)).map((host) => host + ':' + this.settings.port)
    return {
      enabled: !!this.network || !!this.servers?.length,
      port: this.settings.port,
      fingerprint: this.fingerprint || '',
      hosts,
      privateRoutes: require('./phone-routes.cjs').privateRoutes(os.networkInterfaces(), hosts),
      push: { configured: this.pushConfigured(), keyId: this.settings.pushKeyId || '' },
      detectedIPhone: this.detectedIPhone,
      detectedIPad: this.detectedIPad,
      account: this.account.status(),
      pending: [...this.pending.values()]
        .filter((row) => !row.account && row.deviceId && row.expires > Date.now())
        .map(({ name, code, expires, deviceId }) => ({ name, code, expires, deviceId })),
      devices: this.devices.filter((device) =>
        !Object.hasOwn(device, 'accountScope') || this.account.session?.scope === device.accountScope
      ).map(({ id, name, lastSeen }) => ({
        id,
        name,
        lastSeen,
        online: !!this.streams.get(id)?.size,
      })),
    }
  }
  async configure(action, value) {
    if (action === 'status') return this.status()
    if (action === 'remote-access') {
      this.account.setRemote(value)
      return this.status()
    }
    if (action === 'account-access') {
      this.account.configure(value)
      return this.status()
    }
    if (action === 'pair') {
      await this.refreshListeners()
      return this.pairLink()
    }
    if (action === 'approve' || action === 'deny') {
      const row = [...this.pending.values()].find((p) => !p.account && p.deviceId === value.deviceId)
      if (!row || row.expires <= Date.now()) throw Error('Pairing request expired.')
      row.approved = action === 'approve'
      row.denied = action === 'deny'
      return this.status()
    }
    if (action === 'remove') {
      this.remove(value.id)
      return this.status()
    }
    if (action === 'remove-push-key') {
      this.removePushKey()
      return this.status()
    }
    if (action === 'stop') {
      this.settings.phoneDisabled = true
      await this.stop()
      this.settings = { ...this.settings, enabled: false }
      this.save(this.settingsFile, this.settings)
      return this.status()
    }
    if (action === 'start') {
      const port = Number(value?.port ?? this.settings.port)
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Use a port from 1024 to 65535.')
      await this.stop()
      this.settings = { ...this.settings, enabled: true, port, phoneDisabled: false }
      this.save(this.settingsFile, this.settings)
      try {
        await this.start(port)
      } catch (error) {
        this.settings.enabled = false
        this.save(this.settingsFile, this.settings)
        throw error
      }
      return this.status()
    }
    throw Error('Unknown Phone action.')
  }
  async restore() {
    if (this.settings.enabled) {
      try {
        await this.start(this.settings.port)
      } catch (error) {
        this.settings.enabled = false
        this.save(this.settingsFile, this.settings)
        throw error
      }
    }
  }
  async start(port, accountSession) {
    const opening = this.opening = {}
    const tls = await this.certificate()
    const catalog = await this.refreshCatalog()
    if (this.opening !== opening || (accountSession && this.account.session !== accountSession)) return
    this.fingerprint = tls.fingerprint
    this.catalogEtag = catalog.etag
    this.servers = []
    const network = this.network = { tls, port }
    try {
      await this.refreshListeners()
      if (this.network !== network) return
      this.settings.port = network.port
      this.save(this.settingsFile, this.settings)
      network.timer = setInterval(() => this.refreshListeners().catch(() => {}), 5000)
      network.timer.unref()
      this.catalogTimer = setInterval(async () => {
        // A fresh GET on connect catches changes while all phones were asleep.
        if (!this.streams.size || this.catalogRead) return
        try {
          const next = (await this.refreshCatalog()).etag
          if (next !== this.catalogEtag) {
            this.catalogEtag = next
            this.event({ method: 'catalog/changed', params: { etag: next } })
          }
        } catch {}
      }, 1000)
      this.photoTimer = setInterval(() => this.expirePhotos(), 30000)
      this.changed()
    } catch (error) {
      await this.stop()
      throw error
    }
  }
  // DHCP and VPN changes do not move an existing HTTPS listener. Keep live
  // interfaces, pair grants and streams intact while adding new addresses.
  // Never replace per-interface listeners with a wildcard bind.
  async refreshListeners() {
    const network = this.network
    if (!network) return
    if (network.refresh) return network.refresh
    network.refresh = this.bindListeners(network).finally(() => { network.refresh = null })
    return network.refresh
  }
  async bindListeners(network) {
    const addresses = new Set(this.addresses())
    const previous = this.servers.length
    this.servers = this.servers.filter((server) => {
      if (addresses.delete(server.address()?.address)) return true
      server.close()
      server.closeAllConnections()
      return false
    })
    if (previous === this.servers.length && !addresses.size) return
    const retained = this.servers.length
    let failure
    for (const address of addresses) {
      const server = https.createServer({
        key: network.tls.key, cert: network.tls.cert, minVersion: 'TLSv1.2',
      }, (req, res) => this.servers.includes(server) ? this.handle(req, res) : res.destroy())
      try {
        await new Promise((resolve, reject) => {
          server.once('error', reject)
          server.listen(network.port, address, resolve)
        })
      } catch (error) {
        if (this.network !== network) return
        failure = error
        continue
      }
      if (this.network !== network) {
        server.close()
        return
      }
      network.port = server.address().port
      this.settings.port = network.port
      this.servers.push(server)
    }
    if (!this.servers.length) {
      this.stopAdvertiser()
      if (failure && !network.timer && failure.code !== 'EADDRNOTAVAIL') throw failure
    } else if (!previous) {
      if (!this.account.service) this.account.activate()
      // A Mac signed in before Wi-Fi was ready has no offer yet.
      // Verify presence now instead of waiting for the next 45-second tick.
      if (this.account.service || (this.automaticAccount && !this.settings.phoneDisabled &&
          !this.settings.accountDisabled && !this.account.starting)) this.account.session?.renew()
      this.advertise()
    }
    // A newly bound route (including a VPN) can recover a failed relay
    // immediately. Keep live streams on the existing relay uninterrupted.
    if (this.servers.length > retained && this.account.remote && !this.account.remote.ready) {
      this.account.stopRemote()
      this.account.refreshRemote()
    }
    this.changed()
  }
  async stop(quitting = false, { preserveDevices = false } = {}) {
    this.opening = undefined
    const network = this.network
    this.network = null
    clearInterval(network?.timer)
    this.stopAdvertiser()
    this.chatGPT?.cancel()
    this.activities.clear()
    this.replies.clear()
    this.questions.clear()
    clearInterval(this.catalogTimer)
    clearInterval(this.photoTimer)
    this.catalogTimer = null
    this.photoTimer = null
    const servers = this.servers || []
    this.servers = []
    if (quitting) this.account.dispose()
    else this.account.disable(preserveDevices)
    for (const rows of this.streams.values()) for (const res of rows) res.end()
    this.streams.clear()
    this.pending.clear()
    this.clearPhotos()
    this.changed()
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
    await network?.refresh
  }
  changed() {
    this.notify(this.status())
  }
  pairLink() {
    if (!this.network) throw Error('Turn on Phone first.')
    const { privateRoutes, hosts: all } = this.status()
    const hosts = [...new Set([...privateRoutes, ...all])].slice(0, 16)
    if (!hosts.length) throw Error('Join a Wi-Fi or Ethernet network, then try pairing again.')
    for (const [key, row] of this.pending) if (row.expires <= Date.now()) {
      if (row.account) this.account.cancel(row)
      else this.pending.delete(key)
    }
    const secret = token()
    const expires = Date.now() + 300000
    this.pending.set(secret, { secret, expires, approved: false })
    const url = new URL('openkey://pair')
    url.searchParams.set('v', '1')
    url.searchParams.set('h', hosts.join(','))
    url.searchParams.set('fp', this.fingerprint)
    url.searchParams.set('s', secret)
    this.changed()
    return { url: url.href, secret, expires }
  }
  deviceFor(req) {
    const raw = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')?.[1]
    if (!raw) return null
    const digest = Buffer.from(hash(raw), 'hex')
    const row = this.devices.find((device) => {
      // A stale device record cannot authenticate or block a newer approval.
      if (typeof device.tokenSha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(device.tokenSha256)) return false
      const saved = Buffer.from(device.tokenSha256, 'hex')
      return saved.length === digest.length && timingSafeEqual(saved, digest)
    })
    return row ? { row } : null
  }
  async body(req, required = false) {
    if (req.headers['content-type'] !== 'application/json') return null
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > 65536) throw Object.assign(Error('Too large.'), { status: 413 })
      chunks.push(chunk)
    }
    try {
      const json = Buffer.concat(chunks).toString()
      return JSON.parse(!json && !required ? '{}' : json)
    } catch {
      throw Object.assign(Error('Bad JSON.'), { status: 400 })
    }
  }
  createPhoto(deviceId, body) {
    if (!photoTypes.has(body.mimeType)) throw failure(415, 'Choose a JPEG, PNG or WebP image.')
    if (!Number.isSafeInteger(body.size) || body.size < 1) throw failure(400, 'Check the photo size.')
    if (body.size > photoLimit) throw failure(413, 'Photos are limited to 8 MiB.')
    this.expirePhotos()
    if ([...this.photos.values()].filter((row) => row.deviceId === deviceId).length >= 8)
      throw failure(429, 'A device can have up to eight unfinished uploads.')
    const id = randomBytes(16).toString('hex')
    const file = path.join(this.uploadDir, id)
    fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
    const now = this.now()
    this.photos.set(id, {
      id,
      deviceId,
      mimeType: body.mimeType,
      size: body.size,
      received: 0,
      created: now,
      expires: now + 15 * 60 * 1000,
      file,
      complete: false,
    })
    return { id }
  }
  appendPhotoChunk(deviceId, id, body) {
    this.expirePhotos()
    const photo = this.photos.get(id)
    if (!photo || photo.deviceId !== deviceId) throw failure(404, 'Photo upload not found.')
    if (photo.complete || !Number.isSafeInteger(body.offset) || body.offset !== photo.received)
      throw failure(409, 'Photo chunk offset does not match.')
    const bytes = chunkBytes(body.base64)
    if (photo.received + bytes.length > photo.size) {
      this.discardPhoto(id)
      throw failure(422, 'Photo size does not match.')
    }
    fs.appendFileSync(photo.file, bytes)
    photo.received += bytes.length
    if (photo.received === photo.size) {
      const image = fs.readFileSync(photo.file)
      if (!hasImageMagic(image, photo.mimeType)) {
        this.discardPhoto(id)
        throw failure(422, 'Photo data does not match its declared type.')
      }
      photo.complete = true
    }
    return { nextOffset: photo.received, complete: photo.complete }
  }
  photosFor(deviceId, ids) {
    if (ids === undefined) return { rows: [], images: [] }
    if (!Array.isArray(ids) || ids.length > 4 || ids.some((id) => typeof id !== 'string'))
      throw failure(400, 'Choose up to four photos.')
    if (new Set(ids).size !== ids.length) throw failure(400, 'Choose each photo once.')
    this.expirePhotos()
    const rows = ids.map((id) => {
      const photo = this.photos.get(id)
      if (!photo || photo.deviceId !== deviceId) throw failure(404, 'Photo upload not found.')
      if (!photo.complete) throw failure(409, 'Photo upload is not complete.')
      return photo
    })
    const images = validateImages(
      rows.map((photo) => ({
        mimeType: photo.mimeType,
        data: fs.readFileSync(photo.file).toString('base64'),
      }))
    )
    return { rows, images }
  }
  supportsImages(id) {
    if (id === autoModel) return true
    const model = this.models().find((row) => row.id === id)
    return !!model && modelSpecs(model).inputs.includes('image')
  }
  limitlessModelAllowed(chat, model) {
    if (chat?.handoff?.to === model || chat?.handoff?.from === model) return true
    return isAbliteratedModel(this.models().find((row) => row.id === model))
  }
  hasModel(id, effort = 'default') {
    const rows = this.models()
    if (id !== autoModel) return rows.some((row) => row.id === id)
    return autoEfforts(rows).includes(effort)
  }
  turnEffort(model, requested, chat) {
    const value = requested === undefined ? (chat?.model === model && chat?.effort) || 'default' : requested
    if (model === autoModel) {
      if (this.hasModel(model, value)) return value
      throw failure(422, 'Choose a supported effort for Auto.')
    }
    if (value === 'default') return value
    const row = this.models().find((entry) => entry.id === model)
    if (row && modelEfforts(row).includes(value)) return value
    if (requested === undefined) return 'default'
    throw failure(422, 'Choose a supported effort for this model.')
  }
  discardPhoto(id) {
    const photo = this.photos.get(id)
    if (!photo) return
    this.photos.delete(id)
    try {
      fs.unlinkSync(photo.file)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  consumePhotos(rows) {
    for (const photo of rows) this.discardPhoto(photo.id)
  }
  clearPhotos() {
    for (const id of this.photos.keys()) this.discardPhoto(id)
  }
  expirePhotos() {
    const now = this.now()
    for (const [id, photo] of this.photos) if (photo.expires <= now) this.discardPhoto(id)
  }
  queuedCheck(device, opening, selectors, tags) {
    const until = this.now() + 15 * 60_000
    const validate = () => {
      if (selectors?.length && this.now() >= until)
        throw Error('Phone plugin selection expired. Select the plugins again.')
      // A re-paired device can have the same ID. Require the original
      // approval and listener lifetime, including after a manual resume.
      if (!opening || this.opening !== opening || !this.devices.includes(device) || this.account.denial(device))
        throw Error('Phone access changed. Review the queued message in Studio.')
      if (!selectors?.length) return
      const plugins = phonePlugins(this, safeText)
      for (const [index, id] of selectors.entries()) {
        const current = plugins.get(id)?.tag
        const selected = tags[index]
        if (!current || current.kind !== selected.kind || current.id !== selected.id || current.name !== selected.name)
          throw Error('Phone plugins changed. Review the queued message and reselect its plugins.')
      }
    }
    if (tags) bindPhoneTurn(tags, validate)
    return validate
  }
  async handle(req, res) {
    const received = performance.now()
    const opening = this.opening
    let auth
    const denial = () => auth && this.account.denial(auth.row)
    const send = (status, value = {}) => {
      if (res.destroyed) return
      const blocked = denial()
      if (blocked) {
        status = blocked
        value = {}
      }
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const url = new URL(req.url, 'https://phone.invalid')
    const pathName = url.pathname
    const route = `${req.method} ${pathName}`
    const accountPair = route === 'POST /v1/pair/account'
    const cancelPair = route === 'POST /v1/pair/account/cancel'
    const service = this.account.service
    if ((accountPair || cancelPair) && !this.account.live(service)) return send(404)
    const pushRoute = route === 'POST /v1/push' && this.pushConfigured()
    const questionRoute = route === 'POST /v1/push/question' && this.pushConfigured()
    const replyRoute = route === 'POST /v1/push/reply' && this.pushConfigured()
    const activityRoute = route === 'POST /v1/push/activity' && this.pushConfigured()
    const codexCloud = this.agent.codexCloud
    const codexCloudAvailable = !!codexCloud?.available()
    const cloudRunAction = codexCloudAvailable && req.method === 'POST' &&
      /^\/v1\/cloud\/runs\/[^/]+\/(?:stop|follow-up)$/.test(pathName)
    const known = [
      ...(this.installGuide ? ['POST /v1/plugins/install'] : []),
      ...(this.chatGPT ? ['GET /v1/chatgpt', 'POST /v1/chatgpt/login'] : []),
      'GET /v1/hello', 'GET /v1/catalog', 'GET /v1/chats', 'GET /v1/events', 'GET /v1/approvals',
      'GET /v1/usage',
      ...(codexCloudAvailable ? ['GET /v1/cloud/runs', 'POST /v1/cloud/runs'] : []),
      'POST /v1/pair', 'POST /v1/pair/account', 'POST /v1/pair/account/cancel', 'POST /v1/pair/status', 'POST /v1/photos',
      ...['POST'].flatMap((method) => [
        `${method} /v1/chats`, `${method} /v1/chats/:id/messages`, `${method} /v1/chats/:id/stop`,
        `${method} /v1/approvals/:id`,
      ]),
    ]
    const detail = req.method === 'GET' && /^\/v1\/chats\/[^/]+$/.test(pathName)
    const chatAction = req.method === 'POST' && /^\/v1\/chats\/[^/]+\/(?:messages|stop)$/.test(pathName)
    const approvalAction = req.method === 'POST' && /^\/v1\/approvals\/[^/]+$/.test(pathName)
    const photoChunk = req.method === 'POST' && /^\/v1\/photos\/[^/]+\/chunks$/.test(pathName)
    const chatPatch = req.method === 'PATCH' && /^\/v1\/chats\/[^/]+$/.test(pathName)
    const chatBranch = req.method === 'POST' && /^\/v1\/chats\/[^/]+\/branches$/.test(pathName)
    const chatRetry = req.method === 'POST' && /^\/v1\/chats\/[^/]+\/retry$/.test(pathName)
    const chatCompare = req.method === 'POST' && /^\/v1\/chats\/[^/]+\/compare$/.test(pathName)
    const conversationRoute = req.method === 'POST' && typeof this.crew?.openConversation === 'function' &&
      /^\/v1\/agents\/[A-Za-z0-9_-]+\/conversation$/.test(pathName)
    const agentModelRoute = req.method === 'PATCH' && typeof this.crew?.update === 'function' &&
      /^\/v1\/agents\/[A-Za-z0-9_-]+\/model$/.test(pathName)
    const appearanceRoute = req.method === 'PATCH' && typeof this.crew?.update === 'function' &&
      /^\/v1\/agents\/[A-Za-z0-9_-]+\/appearance$/.test(pathName)
    const agentRunsRoute = /^\/v1\/agents\/[^/]+\/runs$/.test(pathName)
    if (!known.includes(route) && !detail && !chatAction && !approvalAction && !photoChunk && !pushRoute && !activityRoute && !replyRoute && !questionRoute &&
      !chatPatch && !chatBranch && !chatRetry && !chatCompare && !appearanceRoute && !agentModelRoute && !conversationRoute &&
      !(agentRunsRoute && ['GET', 'POST'].includes(req.method)) && !cloudRunAction)
      return send(404)
    try {
      let pending
      let pairingSecret
      if (accountPair || cancelPair || route === 'POST /v1/pair' || route === 'POST /v1/pair/status') {
        pairingSecret = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]
        if (!pairingSecret) return send(401)
        if (cancelPair || (route === 'POST /v1/pair/status' && !this.pending.has(pairingSecret)))
          pairingSecret = 'account:' + hash(pairingSecret)
        if (!accountPair && !(cancelPair && this.account.checking.has(pairingSecret))) {
          pending = this.pending.get(pairingSecret)
          if (!pending || pending.expires <= Date.now() || (route === 'POST /v1/pair' && pending.deviceId)) return send(401)
        }
      } else {
        auth = this.deviceFor(req)
        if (!auth || denial()) return send(401)
        const now = Date.now()
        auth.row.lastSeen = now
        const requests = (this.rate.get(auth.row.id) || []).filter((time) => now - time < 1000)
        if (requests.length >= 20) return send(429)
        requests.push(now)
        this.rate.set(auth.row.id, requests)
        this.save(this.devicesFile, this.devices)
      }
      const registration = (activityRoute || replyRoute || questionRoute) && auth.row.push
      const body = ['POST', 'PATCH'].includes(req.method) ? await this.body(req, cancelPair) : {}
      if (denial()) return send(401)
      if (['POST', 'PATCH'].includes(req.method) && !body) return send(415)
      if (accountPair) return this.account.begin(service, hash(pairingSecret), body, send,
        req.headers['x-openkey-visual'] === '4')
      if (pending && (this.pending.get(pairingSecret) !== pending || pending.expires <= Date.now())) return send(401)
      if (cancelPair) {
        if (typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) return send(400)
        if (!this.account.live(service)) return send(401)
        // The cloud claim can still be in flight when the phone closes its
        // sheet. Retiring that claim also prevents its late result from opening one.
        if (this.account.checking.delete(pairingSecret)) return send(200)
        pending = this.pending.get(pairingSecret)
        if (pending?.account !== service || !this.account.cancel(pending)) return send(401)
        return send(200)
      }
      if (route === 'POST /v1/pair') {
        if (typeof body.name !== 'string' || typeof body.deviceId !== 'string' || !body.deviceId.trim()) return send(400)
        if (this.account.busy(safeText(body.deviceId, 100))) return send(429)
        pending.name = safeText(body.name, 80) || 'iPhone'
        pending.deviceId = safeText(body.deviceId, 100)
        if (!pending.deviceId) return send(400)
        pending.code = this.account.nextCode()
        this.changed()
        return send(202, { code: pending.code })
      }
      if (route === 'POST /v1/pair/status') {
        if (pending.account && (!this.account.live(pending.account) ||
            this.devices.some((row) => row.id === pending.deviceId))) return send(401)
        if (pending.denied) {
          this.pending.delete(pairingSecret)
          return send(401)
        }
        if (pending.visual) {
          const waiting = pending.visual.status().visual
          if (!pending.visual.submit(body)) {
            if (!pending.visual.expired) return send(400)
            this.account.cancel(pending)
            return send(401)
          }
          if (waiting && !pending.visual.status().visual) {
            // Repeated polls or a repeated proof can never extend this window.
            clearTimeout(pending.timer)
            pending.expires = Math.min(pending.expires, Date.now() + 15000)
            pending.timer = setTimeout(() => this.account.cancel(pending), pending.expires - Date.now())
            pending.timer.unref()
          }
        }
        if (!pending.approved) return send(202, { code: pending.code, ...pending.visual?.status() })
        if (pending.visual?.window?.isDestroyed()) {
          this.account.cancel(pending)
          return send(401)
        }
        const deviceToken = token()
        const device = {
          id: pending.deviceId, name: pending.name, created: Date.now(), lastSeen: Date.now(),
          tokenSha256: hash(deviceToken),
          ...(pending.account && { accountScope: pending.account.session.scope }),
        }
        this.chatGPT?.cancel(device.id)
        this.activities.remove(device.id)
        for (const res of this.streams.get(device.id) || []) res.end()
        this.streams.delete(device.id)
        this.devices = [...this.devices.filter((row) => row.id !== device.id), device]
        this.save(this.devicesFile, this.devices)
        pending.visual?.prepareGrant?.()
        if (pending.account) this.account.cancel(pending)
        else this.pending.delete(pairingSecret)
        this.account.refreshRemote()
        this.changed()
        let timing
        if (pending.visual?.status().verified) {
          const serverTime = Date.now()
          const now = performance.now()
          timing = { serverTime, revealAt: serverTime + 850, serverProcessingMS: Math.round(now - received) }
          // Both displays sample the same point in the live scan, even if
          // the Mac corrected its wall clock while waiting for approval.
          const { startedAt, epoch } = pending.visual
          if (Number.isFinite(startedAt)) timing.scanMS = Math.round(now - startedAt) + 850
          else if (Number.isSafeInteger(epoch)) timing.scanMS = timing.revealAt - epoch
          const notify = pending.visual.onGrant
          if (notify) res.once('finish', () => notify(timing.revealAt, timing.scanMS))
        }
        return send(200, { ...timing, token: deviceToken, deviceId: device.id, studioName: safeText(this.library.data.name || 'OpenKey Studio', 150) })
      }
      const { row } = auth
      if (route === 'GET /v1/chatgpt') return send(200, this.chatGPT.status())
      if (route === 'POST /v1/chatgpt/login') return this.chatGPT.action(row, body, send)
      if (pushRoute) return send(200, this.registerPush(row, body))
      if (questionRoute) return send(this.questions.answer(row, registration, body))
      if (replyRoute) return send(await this.replies.send(row, registration, body))
      if (activityRoute) return send(this.activities.register(row, registration, body))
      if (route === 'GET /v1/hello')
        return send(200, {
          protocol: 1,
          privateRoutes: this.status().privateRoutes,
          studio: { name: safeText(this.library.data.name || 'OpenKey Studio', 150), version: this.version },
          capabilities: ['catalog', 'chats', 'events', 'approvals', 'photos', 'turnOptions', 'answerDetail', 'answerCards', 'richCards', 'chatOrganization', 'chatBranches', 'followUps', 'pendingApprovals', 'questions', 'agentRuns', 'agentPermissions',
            ...(this.installGuide ? ['installGuide'] : []),
            ...(typeof this.crew?.update === 'function' ? ['agentAppearance', 'agentModel'] : []),
            ...(typeof this.crew?.openConversation === 'function' ? ['agentConversation'] : []),
            'usage', 'modelDetails', 'turnUsage', ...(this.chatGPT ? ['chatGPTLogin'] : []), ...(codexCloudAvailable ? ['codexCloud', 'codexCloudTasks'] : []), ...(this.pushConfigured() ? ['push', 'liveActivityPush', 'agentReplies', 'chatReplies', 'liveReplyUpdates', 'questionReplies'] : [])],
        })
      if (route === 'GET /v1/cloud/runs')
        return send(200, { runs: codexCloud.list().map((run) => this.phoneCloudRun(codexCloud, run)) })
      if (route === 'POST /v1/cloud/runs') {
        if (typeof body.projectId !== 'string' || typeof body.prompt !== 'string') return send(400)
        const projectId = safeText(body.projectId, 200)
        const prompt = safeText(body.prompt, 20000)
        if (!projectId || !prompt.trim() || Buffer.byteLength(body.prompt) > 20000) return send(400)
        const project = this.library.data.projects.find((item) => item.id === projectId)
        if (!project) return send(404)
        try {
          const run = await require('./codex-cloud-actions.cjs').startCloudRun(codexCloud, project, prompt, '', true)
          return send(201, { run: this.phoneCloudRun(codexCloud, run) })
        } catch (error) {
          if (error.status === 409 || error.message === require('./codex-cloud.cjs').setupMessage)
            return send(409, { error: require('./codex-cloud.cjs').setupMessage })
          throw error
        }
      }
      if (cloudRunAction) {
        const [, , , , id, action] = pathName.split('/')
        const run = codexCloud.status(decodeURIComponent(id))
        if (!run) return send(404)
        if (action === 'stop') {
          codexCloud.stop(decodeURIComponent(id))
          return send(200, { run: this.phoneCloudRun(codexCloud, codexCloud.status(decodeURIComponent(id))) })
        }
        if (typeof body.prompt !== 'string') return send(400)
        const prompt = safeText(body.prompt, 20000)
        if (!prompt.trim() || Buffer.byteLength(body.prompt) > 20000) return send(400)
        try {
          const next = await require('./codex-cloud-actions.cjs').followUpCloudRun(codexCloud, decodeURIComponent(id), prompt, true)
          return send(200, { run: this.phoneCloudRun(codexCloud, next) })
        } catch (error) {
          if (error.message === require('./codex-cloud.cjs').setupMessage)
            return send(409, { error: require('./codex-cloud.cjs').setupMessage })
          throw error
        }
      }
      if (route === 'POST /v1/plugins/install') {
        const guide = phonePlugins(this, safeText).get(body?.id)?.item
        if (!guide?.installable || Object.keys(body).length !== 1) return send(422)
        if (this.installing) return send(409)
        this.installing = true
        try {
          const valid = () => !res.destroyed && this.devices.includes(row) && !denial() &&
            phonePlugins(this, safeText).get(guide.id)?.item.installable === true
          if (!valid() || !(await this.installGuide(guide.id, valid))) return send(409)
          this.event({ method: 'plugins/updated', params: {} })
          return send(200)
        } finally {
          this.installing = false
        }
      }
      if (route === 'GET /v1/catalog') {
        const catalog = await this.refreshCatalog()
        this.catalogEtag = catalog.etag
        res.setHeader('ETag', `"${catalog.etag}"`)
        return send(200, catalog)
      }
      if (route === 'GET /v1/approvals')
        return send(200, { requests: [...(this.agent.requestDetails || new Map())].map(([id, detail]) => {
          const question = this.questions.frame(row, detail?.threadId, id)
          return { ...this.approvalInfo(id, detail), ...(question && { question }) }
        }) })
      if (route === 'GET /v1/usage') {
        const usage = this.usage ? await this.usage() : {}
        const models = (Array.isArray(usage.models) ? usage.models : []).flatMap((row) => {
          if (
            typeof row?.id !== 'string' ||
            typeof row.remainingPercent !== 'number' ||
            !Number.isFinite(row.remainingPercent) ||
            row.remainingPercent < 0 ||
            row.remainingPercent > 100
          )
            return []
          const id = safeText(row.id, 160)
          if (!id) return []
          const resetsAt = Number.isSafeInteger(row.resetsAt) && row.resetsAt > 0 && row.resetsAt < 8640000000000
            ? row.resetsAt
            : undefined
          return [{
            id,
            remainingPercent: row.remainingPercent,
            ...(resetsAt && { resetsAt }),
          }]
        })
        return send(200, {
          ...(typeof usage.plan === 'string' && safeText(usage.plan, 80) && { plan: safeText(usage.plan, 80) }),
          ...(typeof usage.balanceUSD === 'number' && Number.isFinite(usage.balanceUSD) && usage.balanceUSD >= 0 && { balanceUSD: usage.balanceUSD }),
          ...(models.length && { models }),
        })
      }
      if (conversationRoute) {
        if (typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) return send(400)
        const id = pathName.split('/')[3]
        if (!this.crew.list().some((row) => row.id === id)) return send(404)
        return send(200, { chatId: this.crew.openConversation(id).id })
      }
      if (agentModelRoute) {
        // A model preference must never change access, start a turn or
        // redirect existing scheduled, queued or privileged work.
        const { previous, value } = body
        if (Object.keys(body).length !== 2 || typeof previous !== 'string' || previous.length > 150 ||
          typeof value !== 'string' || !value || value.length > 150) return send(400)
        const agent = this.crew.list().find((item) => item.id === pathName.split('/')[3])
        if (!agent) return send(404)
        const chat = this.crew.conversation(agent)
        if (agent.full || agent.permission !== 'default' || agent.daily ||
          chat?.limitless || this.agent.grants?.has(chat?.id)) return send(403)
        if (agent.working || chat?.handoff?.to || this.crew.starting?.has(agent.id) ||
          this.crew.mail?.some((item) => item.to === agent.id) ||
          (chat && (this.queue.rows.has(chat.id) || this.agent.consults?.has(chat.id)))) return send(409)
        const current = agent.model || chat?.model || ''
        if (current !== previous && agent.model !== value) return send(409)
        const available = this.models()
        const allowed = value === autoModel
          ? autoEfforts(available, available.map((entry) => modelSpecs(entry))).length > 0
          : available.some((entry) => entry.id === value && isAbliteratedModel(entry))
        if (!allowed) return send(422)
        if (agent.model !== value) this.crew.update(agent.id, { model: value })
        return send(200, { model: value })
      }
      if (appearanceRoute) {
        // A trusted phone may change only the portrait. Never forward the
        // request body to Crew, which also owns permissions and instructions.
        const { previous, value } = body
        if (Object.keys(body).length !== 2 || !validAppearance(previous) || !validAppearance(value))
          return send(400)
        const agent = this.crew.list().find((row) => row.id === pathName.split('/')[3])
        if (!agent) return send(404)
        if (agent.appearance !== value) {
          if (agent.appearance !== previous) return send(409)
          this.crew.update(agent.id, { appearance: value })
        }
        return send(200, { appearance: value })
      }
      if (agentRunsRoute) {
        const agentId = decodeURIComponent(pathName.split('/')[3])
        const agent = this.crew.list().find((row) => row.id === agentId)
        if (!agent) return send(404)
        const sequences = typeof this.sequences === 'function' ? this.sequences() : this.sequences
        const workflows = sequences?.list(agent.project) || []
        if (req.method === 'GET') {
          const runs = workflows.flatMap((workflow) => {
            const chatId = workflow.steps?.[workflow.index]?.chat || workflow.steps?.findLast((step) => step.chat)?.chat
            if (workflow.status === 'ready' && !chatId) return []
            const chat = chatId && this.library.data.chats.find((row) => row.id === chatId)
            return [{
              id: workflow.runId || workflow.id,
              chatId: chatId || '',
              status: safeText(workflow.status || 'ready', 40),
              title: safeText(workflow.name, 100),
              updated: chat?.updated || workflow.updated || 0,
            }]
          })
          return send(200, {
            runs,
            workflows: workflows.map((workflow) => ({
              id: workflow.id,
              name: safeText(workflow.name, 100),
              nextRun: workflow.nextRun ?? null,
            })),
          })
        }
        const workflowId = body.workflowId
        if (typeof workflowId !== 'string' || !workflows.some((workflow) => workflow.id === workflowId))
          return send(404)
        await sequences.change(agent.project, workflowId, 'run')
        const workflow = sequences.list(agent.project).find((item) => item.id === workflowId)
        const chatId = workflow?.steps?.[workflow.index]?.chat || workflow?.steps?.findLast((step) => step.chat)?.chat
        if (!chatId) return send(409, { error: 'Workflow was not started.' })
        return send(200, { id: workflow.runId || workflow.id, chatId })
      }
      if (route === 'GET /v1/chats') {
        const before = Number(url.searchParams.get('before') || Infinity)
        const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') || 50)))
        const query = safeText(url.searchParams.get('query') || '', 200).toLowerCase()
        const archived = url.searchParams.get('archived') === 'true'
        const chats = this.library.data.chats.filter((c) => !!c.archived === archived && !c.parent && c.updated < before &&
          (!query || safeText(c.title || '', 150).toLowerCase().includes(query)))
          .sort((a, b) => b.updated - a.updated).slice(0, limit).map((c) => this.chatSummary(c))
        return send(200, { chats })
      }
      if (chatPatch) {
        const chat = this.library.chat(decodeURIComponent(pathName.split('/').at(-1)))
        const bot = this.crew.of(chat.project)
        if (bot && (Object.hasOwn(body, 'title') || body.archived === true || Object.hasOwn(body, 'project')))
          return send(422, { error: 'Agent chats cannot be renamed, archived or moved.' })
        const edits = {}
        if (Object.hasOwn(body, 'title')) {
          const title = safeText(body.title, 90).trim()
          if (!title) return send(422, { error: 'Enter a title.' })
          edits.title = title
        }
        if (Object.hasOwn(body, 'pinned')) {
          if (typeof body.pinned !== 'boolean') return send(422, { error: 'Pinned must be a boolean.' })
          edits.pinned = body.pinned
        }
        if (Object.hasOwn(body, 'archived')) {
          if (typeof body.archived !== 'boolean') return send(422, { error: 'Archived must be a boolean.' })
          if (body.archived && (this.agent.active.has(chat.id) || this.queue.rows.has(chat.id)))
            return send(422, { error: 'Finish the current reply before archiving this chat.' })
          edits.archived = body.archived
        }
        if (Object.hasOwn(body, 'project')) {
          const project = this.library.data.projects.find((item) => item.id === body.project)
          if (!project) return send(422, { error: 'Project unavailable.' })
          if (this.agent.active.has(chat.id) || this.queue.rows.has(chat.id))
            return send(422, { error: 'Finish the current reply before moving this chat.' })
          require('./commands.cjs').relocate(
            {
              library: this.library,
              agent: this.agent,
              reset: (id) => {
                this.queue.rows.delete(id)
                this.agent.disableFullAccess(id)
              },
            },
            chat,
            project.root,
            this.agent.history(chat.id, true)
          )
        }
        Object.assign(chat, edits)
        this.updateChat(chat)
        return send(200, { chat: this.chatSummary(chat) })
      }
      if (chatBranch || chatRetry || chatCompare) {
        const chatId = decodeURIComponent(pathName.split('/')[3])
        const chat = this.library.chat(chatId)
        if (chat.archived || chat.parent) return send(404)
        if (chatBranch) {
          if (typeof body.throughItemId !== 'string' || !body.throughItemId)
            return send(422, { error: 'Choose an item to branch from.' })
          const result = await require('./commands.cjs').command(
            { library: this.library, agent: this.agent, queue: this.queue, dir: this.dir },
            'fork',
            chat.id,
            chat.project,
            body.throughItemId
          )
          const branch = this.library.chat(result.selected)
          this.updateChat(branch)
          return send(201, { id: branch.id })
        }
        if (chatRetry) {
          const items = this.agent.history(chat.id).flatMap((turn) => turn.items)
          const index = items.findIndex((item) => item.id === body.itemId)
          if (index < 0) return send(404)
          const user = items.slice(0, index + 1).reverse().find((item) => item.type === 'userMessage')
          const text = user?.content?.filter((item) => item.type === 'text').map((item) => item.text).join('\n')
          if (!text) return send(422, { error: 'No user message is available to retry.' })
          const tags = []
          const sent = await this.queue.send({
            id: chat.id, project: chat.project, text, model: body.model || chat.model,
            mode: chat.mode || 'edit', effort: chat.effort || 'default', tags, images: [],
          }, undefined, this.queuedCheck(row, opening, [], tags))
          return send(202, { id: sent.id })
        }
        if (typeof this.compare !== 'function') return send(404)
        const result = await this.compare({
          project: chat.project, text: body.text, ids: body.modelIds,
          effort: chat.effort || 'default', isolated: false,
        })
        const chatIds = (result?.results || []).flatMap((item) => item.id ? [item.id] : [])
        for (const id of chatIds) {
          const compared = this.library.chat(id)
          this.event({ method: 'chat/updated', params: { threadId: id, chat: compared } })
        }
        return send(201, { chatIds })
      }
      if (detail) {
        const chat = this.library.chat(decodeURIComponent(pathName.split('/').at(-1)))
        if (!chat) return send(404)
        return chat.archived || chat.parent ? send(404) : send(200, this.chatDetail(chat))
      }
      if (route === 'GET /v1/events') return this.stream(req, res, row.id)
      const parts = pathName.split('/').filter(Boolean)
      if (route === 'POST /v1/photos') return send(201, this.createPhoto(row.id, body))
      if (photoChunk) return send(200, this.appendPhotoChunk(row.id, decodeURIComponent(parts[2]), body))
      if (route === 'POST /v1/chats') {
        if (typeof body.text !== 'string' || !body.text.trim()) return send(400)
        if (body.permission !== undefined && !['read-only', 'default', 'full-access', 'limitless'].includes(body.permission)) return send(400)
        const project = body.project ? this.library.project(body.project) : this.library.data.projects.find((p) => p.noFolder)
        if (!project) return send(404)
        const model = body.model || this.models()[0]?.id
        const effort = this.turnEffort(model, body.effort)
        if (body.permission === 'limitless' && !isAbliteratedModel(this.models().find((row) => row.id === model)))
          return send(422, { error: 'Limitless needs an abliterated model.' })
        const turn = await this.turnOptions(body, project, body.permission)
        if (denial()) return send(401)
        const photos = this.photosFor(row.id, body.photoIds)
        if (photos.images.length && !this.supportsImages(model))
          return send(422, { error: 'This model does not accept photos.' })
        const accessToken = await this.accessToken(body.permission, { project: project.id, model }, row.accountScope)
        if (denial()) return send(401)
        const validate = this.queuedCheck(row, opening, turn.selectors ?? body.pluginIds, turn.tags)
        validate()
        const chat = await this.queue.send({ project: project.id, text: turn.text, model, effort, mode: turn.mode, plan: turn.plan, ...turn.presentation, accessToken, limitless: body.permission === 'limitless', tags: turn.tags, images: photos.images })
        this.chatCreated?.(chat)
        this.replies.started(row, chat)
        this.consumePhotos(photos.rows)
        return send(201, { id: chat.id })
      }
      if (parts[1] === 'chats' && parts[3] === 'messages' && req.method === 'POST') {
        const chat = this.library.chat(decodeURIComponent(parts[2]))
        if (!chat) return send(404)
        if (chat.archived || chat.parent) return send(404)
        if (typeof body.text !== 'string' || !body.text.trim()) return send(400)
        if (body.permission !== undefined && !['read-only', 'default', 'full-access', 'limitless'].includes(body.permission)) return send(400)
        const photos = this.photosFor(row.id, body.photoIds)
        const permission = body.permission || this.chatPermission(chat)
        const turn = await this.turnOptions(body, this.library.project(chat.project), permission, chat)
        if (denial()) return send(401)
        if (body.delivery !== undefined) {
          if (!['steer', 'queue'].includes(body.delivery))
            return send(422, { error: 'Choose steer or queue delivery.' })
          if (body.delivery === 'steer') {
            if (photos.images.length || turn.tags.length || body.mode)
              return send(422, { error: 'Steer accepts plain text only.' })
            await this.agent.steer(chat.id, turn.text)
            this.event({ method: 'chat/updated', params: { threadId: chat.id, chat } })
            return send(202, { queuedId: randomUUID() })
          }
        }
        const validate = this.queuedCheck(row, opening, turn.selectors ?? body.pluginIds, turn.tags)
        validate()
        const bot = this.crew.of(chat.project)
        if (bot) {
          if (permission === 'full-access' && !bot.full) return send(403, { error: 'Enable Full Access for this agent in Studio.' })
          const model = body.model || bot.model || chat.model || this.models()[0]?.id
          const effort = this.turnEffort(model, body.effort, chat)
          if (permission === 'limitless' && !this.limitlessModelAllowed(chat, model))
            return send(422, { error: 'Limitless needs an abliterated model.' })
          if (permission === 'limitless' && bot.permission !== 'limitless')
            return send(403, { error: 'Enable Limitless for this agent in Studio.' })
          if (photos.images.length && !this.supportsImages(model))
            return send(422, { error: 'This model does not accept photos.' })
          if (body.delivery === 'queue') {
            const queuedId = this.queue.enqueue({
              id: chat.id, project: chat.project, text: turn.text, model,
              effort, mode: turn.mode, plan: turn.plan, ...turn.presentation,
              tags: turn.tags, images: photos.images,
            }, validate)
            this.consumePhotos(photos.rows)
            this.event({ method: 'chat/updated', params: { threadId: chat.id, chat } })
            return send(202, { queuedId })
          }
          const id = this.crew.phoneSend(bot.id, {
            text: turn.text,
            model,
            effort,
            permission,
            mode: turn.mode,
            plan: turn.plan, ...turn.presentation,
            tags: turn.tags,
            images: photos.images,
          })
          this.consumePhotos(photos.rows)
          return send(202, { id })
        }
        const model = body.model || chat.model || this.models()[0]?.id
        const effort = this.turnEffort(model, body.effort, chat)
        if (permission === 'limitless' && !this.limitlessModelAllowed(chat, model))
          return send(422, { error: 'Limitless needs an abliterated model.' })
        if (photos.images.length && !this.supportsImages(model))
          return send(422, { error: 'This model does not accept photos.' })
        const accessToken = await this.accessToken(permission, { project: chat.project, id: chat.id, model, profile: chat.profile || 'build' }, row.accountScope)
        if (denial()) return send(401)
        validate()
        if (body.delivery === 'queue') {
          const queuedId = this.queue.enqueue({
            id: chat.id, project: chat.project, text: turn.text, model,
            effort, mode: turn.mode, plan: turn.plan, ...turn.presentation,
            accessToken, limitless: permission === 'limitless', tags: turn.tags, images: photos.images,
          }, validate)
          this.consumePhotos(photos.rows)
          this.event({ method: 'chat/updated', params: { threadId: chat.id, chat } })
          return send(202, { queuedId })
        }
        const idle = !this.agent.active.has(chat.id) && !this.queue.rows.has(chat.id)
        const sent = await this.queue.send({ id: chat.id, project: chat.project, text: turn.text, model, effort, mode: turn.mode, plan: turn.plan, ...turn.presentation, accessToken, limitless: permission === 'limitless', tags: turn.tags, images: photos.images }, undefined, validate)
        if (idle) this.replies.started(row, sent)
        this.consumePhotos(photos.rows)
        return send(202, { id: sent.id })
      }
      if (parts[1] === 'chats' && parts[3] === 'stop' && req.method === 'POST') {
        if (!this.library.chat(decodeURIComponent(parts[2]))) return send(404)
        this.agent.stop(decodeURIComponent(parts[2]))
        return send(200)
      }
      if (parts[1] === 'approvals' && req.method === 'POST') {
        const requestId = decodeURIComponent(parts[2])
        const pending = this.agent.requestDetails?.get(requestId)
        if (body.choiceId !== undefined) {
          if (!pending?.form || typeof body.choiceId !== 'string') return send(422, { error: 'Choose one of the available options.' })
          const choices = Object.entries(pending.form.properties || {}).flatMap(([key, field]) =>
            (field.oneOf || []).map((option) => ({ key, field, value: option.const }))
          ).filter((choice) => choice.value === body.choiceId)
          if (choices.length !== 1) return send(422, { error: 'Choose one of the available options.' })
          const choice = choices[0]
          this.agent.respond(requestId, { [choice.key]: choice.field.type === 'array' ? [choice.value] : choice.value })
        } else {
          if (!['allow', 'deny'].includes(body.decision)) return send(400)
          this.agent.respond(requestId, body.decision === 'allow')
        }
        return send(200)
      }
      return send(404)
    } catch (error) {
      return send(error.status || 400, { error: safeText(error.message, 300) })
    }
  }
  permission(value) {
    return value === 'read-only' || value === 'read' ? 'read' : 'edit'
  }
  chatPermission(chat) {
    const bot = this.crew.of(chat.project)
    const model = this.models().find((row) => row.id === chat.model)
    if (chat.limitless && (isAbliteratedModel(model) || chat.handoff?.to === chat.model)) return 'limitless'
    const botModel = bot?.model || chat.model
    if (
      bot?.permission === 'limitless' &&
      (isAbliteratedModel(this.models().find((row) => row.id === botModel)) || chat.handoff?.to === botModel)
    )
      return 'limitless'
    const grant = this.agent.grants?.get(chat.id) || this.agent.grants?.get(chat.project)
    return bot?.full || bot?.permission === 'full-access' || !!grant
      ? 'full-access'
      : chat.mode === 'read'
        ? 'read-only'
        : 'default'
  }
  chatHandoff(chat) {
    if (
      typeof chat?.handoff?.from !== 'string' ||
      typeof chat.handoff.to !== 'string' ||
      !Number.isFinite(chat.handoff.used)
    )
      return
    return {
      from: safeText(chat.handoff.from, 150),
      to: safeText(chat.handoff.to, 150),
      used: chat.handoff.used,
    }
  }
  async accessToken(permission, scope, accountScope) {
    if (!['full-access', 'limitless'].includes(permission)) {
      this.leaveFullAccess?.(scope.id || scope.project)
      return undefined
    }
    const key = scope.id || scope.project
    if (accountScope && permission === 'limitless' && (!scope.id || !this.library.chat(scope.id).limitless))
      throw failure(403, 'Enable Limitless in Studio first.')
    const grant = this.agent.grants?.get(key) || (scope.id && this.agent.grants?.get(scope.project))
    if (grant && grant.model === scope.model && grant.profile === (scope.profile || 'build')) return grant.token
    if (accountScope) throw failure(403, 'Enable Full Access in Studio first.')
    const result = await this.grantFullAccess?.({ ...scope, profile: scope.profile || 'build' })
    if (!result?.token) throw Object.assign(Error('Full Access is unavailable for this chat.'), { status: 403 })
    return result.token
  }
  chatSummary(chat) {
    const bot = this.crew.of(chat.project)
    const handoff = this.chatHandoff(chat)
    return {
      id: chat.id, title: safeText(chat.title || 'New chat', 150), updated: chat.updated || 0,
      busy: this.agent.active.has(chat.id), attention: [...this.approvals.values()].includes(chat.id),
      project: chat.project, agent: bot?.id || null, pinned: !!chat.pinned, archived: !!chat.archived,
      ...(handoff && { handoff }),
    }
  }
  chatHeader(chat, turns) {
    // A live update only needs metadata. Consult old turns for legacy
    // context fields, never for the transcript or queued messages.
    const reported = chat.context?.used != null && chat.context?.limit
      ? undefined
      : (turns ?? this.agent.history(chat.id)).findLast((turn) => turn.context)?.context
    const model = this.models().find((row) => row.id === chat.model)
    const context = {
      used: Number(chat.context?.used ?? reported?.used ?? 0),
      limit: Number(chat.context?.limit || reported?.size || model?.specs?.context || model?.specs?.maxInput || 0),
    }
    const handoff = this.chatHandoff(chat)
    return {
      id: chat.id, title: safeText(chat.title || 'New chat', 150), updated: chat.updated || 0,
      model: chat.model, effort: chat.effort || 'default', permission: this.chatPermission(chat),
      busy: this.agent.active.has(chat.id), context, agent: this.crew.of(chat.project)?.id || null,
      ...(handoff && { handoff }),
    }
  }
  chatDetail(chat) {
    const turns = this.agent.history(chat.id)
    // The current turn only enters history on completion. Tie its ID to the
    // actual execution controller so a later reply cannot inherit that ID.
    const active = this.agent.active.get(chat.id)
    const id = active ? this.turns.get(active)?.id : turns.at(-1)?.id
    const status = active ? 'inProgress' : turnOutcome(turns.at(-1))
    const items = turns.flatMap((turn) => {
      const usage = this.turnUsage(turn)
      const lastAssistant = turn.items.findLast((item) => item.type === 'agentMessage')?.id
      return turn.items.map((item) => {
      if (item.type === 'userMessage') return { id: item.id, type: 'user', text: safeText(item.content?.filter((v) => v.type === 'text').map((v) => v.text).join('\n')) }
      if (item.type === 'agentMessage') return { id: item.id, type: 'assistant', text: safeText(item.text), ...(item.id === lastAssistant && Object.keys(usage).length && { usage }) }
      if (item.type === 'fileChange') return editReceipt(item)
      if (['commandExecution', 'toolCall'].includes(item.type)) return { id: item.id, type: 'tool', title: safeText(item.command || item.operation || 'Tool', 200), status: safeText(item.status || 'completed', 40), detail: safeText(item.aggregatedOutput || item.detail || '', 4096) }
      return null
      })
    }).flat().filter(Boolean)
    const queued = (this.queue.rows.get(chat.id)?.items || []).map(({ key, options }) => ({
      id: key, text: safeText(options.text, 200), delivery: 'queue',
    }))
    return {
      chat: this.chatHeader(chat, turns),
      items, queued,
      ...(status && typeof id === 'string' && /^[\w-]{1,128}$/.test(id) && { turn: { id, status } }),
    }
  }
  turnUsage(turn) {
    const values = {
      inputTokens: turn.input,
      outputTokens: turn.output,
      cachedTokens: turn.cached,
      calls: turn.performance?.calls ?? turn.calls,
      elapsedMs: turn.finished && turn.started ? turn.finished - turn.started : undefined,
    }
    return Object.fromEntries(Object.entries(values).filter(([, value]) =>
      Number.isSafeInteger(value) && value >= 0
    ))
  }
  phoneCloudRun(codexCloud, run) {
    if (!run) return null
    const value = codexCloud.public(run)
    return {
      ...value,
      threadId: value.threadId ? safeText(value.threadId, 200) : undefined,
      status: safeText(value.status, 80),
      steps: (value.steps || []).map((step) =>
        typeof step === 'string' ? safeText(step, 400) : this.redactObject(step)
      ),
      finalText: value.finalText ? safeText(value.finalText) : undefined,
      currentStep: value.currentStep ? safeText(value.currentStep, 200) : undefined,
      error: value.error ? safeText(value.error) : undefined,
      prompt: value.prompt ? safeText(value.prompt) : undefined,
      project: value.project ? safeText(value.project, 150) : undefined,
      repo: value.repo ? safeText(value.repo, 300) : undefined,
      url: value.url ? safeText(value.url, 1000) : undefined,
    }
  }
  // Only called for devices that opted into previews. A project can
  // contain other chats, so verify the bot's current conversation, too.
  activityPortrait(thread) {
    const chat = this.library.chat(thread)
    if (!chat || chat.id !== thread || chat.archived || chat.parent) return
    const bot = this.crew?.of(chat.project)
    if (!bot || this.crew.conversation(bot)?.id !== thread) return
    const name = safeText(bot.name, 64).replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, ' ').trim()
    return {
      name: Array.from(name).slice(0, 32).join('') || 'Agent',
      look: validAppearance(bot.appearance) ? bot.appearance : 'ring/graphite',
    }
  }

  catalog() {
    const available = this.models()
    const specifications = available.map((row) => modelSpecs(row))
    const levels = autoEfforts(available, specifications)
    const models = available.map((row, index) => {
      const specs = specifications[index]
      const contextLimit = specs.context || specs.maxInput
      const inputUSDPerMillion = row.inputUSDPerMillion ?? row.specs?.inputUSDPerMillion
      const outputUSDPerMillion = row.outputUSDPerMillion ?? row.specs?.outputUSDPerMillion
      const efforts = modelEfforts(row, specs)
      // ChatGPT and provider labels identify an account, often shared by
      // every row. The phone needs the concrete model to distinguish them.
      const account = row.protocol || row.cli || row.id.startsWith('key-')
      const provider = row.provider || (account && row.label !== row.model && row.label) ||
        (row.id.startsWith('key-') ? 'OpenKey' : row.id.split('-')[0])
      return {
        id: row.id, name: safeText(account ? row.model : row.label || row.model, 150), provider: safeText(provider, 80),
        ...(row.protocol === 'chatgpt' && { chatGPT: true }),
        efforts, defaultEffort: efforts.includes(row.defaultEffort) ? row.defaultEffort : 'default',
        images: specs.inputs.includes('image'),
        supportsImages: specs.inputs.includes('image'),
        abliterated: isAbliteratedModel(row),
        ...(Number.isSafeInteger(contextLimit) && contextLimit > 0 && { contextLimit }),
        ...(Number.isFinite(inputUSDPerMillion) && inputUSDPerMillion >= 0 && { inputUSDPerMillion }),
        ...(Number.isFinite(outputUSDPerMillion) && outputUSDPerMillion >= 0 && { outputUSDPerMillion }),
      }
    })
    if (levels.length)
      models.unshift({
        id: autoModel,
        name: 'Auto',
        provider: 'OpenKey Studio',
        auto: true,
        efforts: levels,
        defaultEffort: 'default',
        images: false,
        supportsImages: false,
        abliterated: false,
    })
    const agents = this.crew.list().map((row) => {
      const chat = this.crew.conversation(row)
      const model = chat?.handoff?.to || row.model || chat?.model
      return {
        id: row.id,
        name: safeText(row.name, 100),
        model: safeText(model || '', 150),
        chatId: chat?.id || '',
        busy: row.working,
        ...(validAppearance(row.appearance) && { appearance: row.appearance }),
        fullAccess: row.full === true || row.permission === 'full-access' || row.permission === 'limitless',
        limitless: row.permission === 'limitless' && (
          isAbliteratedModel(available.find((entry) => entry.id === model)) || chat?.handoff?.to === model
        ),
      }
    })
    const plugins = Array.from(phonePlugins(this, safeText).values(), ({ item }) => item)
    const value = {
      models, permissions: ['read-only', 'default', 'full-access', 'limitless'], agents, plugins,
      chatModes: [
        { id: 'plan', name: 'Plan' },
        { id: 'explore', name: 'Explore' },
        { id: 'text-only', name: 'Text only' },
      ],
      skills: this.skillCatalog,
      projects: this.library.data.projects.map(({ id, name }) => ({ id, name: safeText(name, 150) })),
    }
    value.etag = hash(JSON.stringify(value))
    return value
  }
  refreshCatalog() {
    if (!this.catalogRead) {
      this.catalogRead = this.readCatalog().finally(() => { this.catalogRead = null })
    }
    return this.catalogRead
  }
  async readCatalog() {
    const roots = this.library.data.projects
      .filter((project) => !project.noFolder)
      .map((project) => project.root)
    const rows = await Promise.all(
      [null, ...roots].map((root) => this.agent.tools?.skills(root) || [])
    )
    this.skillCatalog = [...new Map(rows.flat().map((skill) => [skill.id, {
      id: skill.id,
      name: safeText(skill.name, 120),
    }])).values()]
    return this.catalog()
  }
  async turnOptions(body, project, permission, chat) {
    const mode = body.mode
    if (body.answerCard !== undefined &&
        (!cardGuidance(body.answerCard) || body.delivery === 'steer' || mode === 'text-only'))
      throw failure(422, 'Choose a supported answer format.')
    if (body.answerDetail !== undefined &&
        (!['brief', 'thorough'].includes(body.answerDetail) || body.delivery === 'steer' ||
         (body.effort !== undefined && body.effort !== 'default')))
      throw failure(422, 'Choose answer detail or a supported reasoning effort.')
    if (mode !== undefined && !['plan', 'explore', 'text-only'].includes(mode))
      throw Object.assign(Error('Choose a supported chat mode.'), { status: 422 })
    const pluginIds = body.pluginIds ?? []
    const skillIds = body.skillIds ?? []
    if (
      !Array.isArray(pluginIds) ||
      !Array.isArray(skillIds) ||
      pluginIds.some((id) => typeof id !== 'string') ||
      skillIds.some((id) => typeof id !== 'string') ||
      new Set(pluginIds).size !== pluginIds.length ||
      new Set(skillIds).size !== skillIds.length
    )
      throw Object.assign(Error('Choose available plugins and skills.'), { status: 422 })
    const skills = skillIds.length ? await this.agent.tools?.skills(project.noFolder ? null : project.root) || [] : []
    const plugins = pluginIds.length ? phonePlugins(this, safeText) : null
    const chatPermission = mode === 'plan' || mode === 'explore' ? 'read' : this.permission(permission)
    if (
      pluginIds.some((id) => !plugins.get(id)?.tag) ||
      skillIds.some((id) => !skills.some((row) => row.id === id)) ||
      (mode === 'text-only' && (pluginIds.length || skillIds.length))
    )
      throw Object.assign(Error('Choose available plugins and skills.'), { status: 422 })
    const tags = [
      ...pluginIds.map((id) => plugins.get(id).tag),
      ...skillIds.map((id) => ({ kind: 'skill', id })),
    ]
    const selectors = suggestPhone(this, safeText, body, project, chatPermission, tags, chat)
    if (chatPermission === 'read' && tags.some((tag) => tag.kind === 'connection'))
      throw failure(422, 'Connections need Default permissions. Check your selection.')
    if (tags.length) await this.agent.tools?.context(tags, project.noFolder ? null : project.root, chatPermission)
    return {
      tags,
      ...(selectors && { selectors }),
      plan: mode === 'plan',
      mode: chatPermission,
      presentation: {
        ...(body.answerCard && { answerCard: body.answerCard }),
        ...(body.answerDetail && { answerDetail: body.answerDetail }),
      },
      text: mode === 'text-only' ? 'Text only: ' + body.text : body.text,
    }
  }
  updateChat(chat) {
    this.library.save()
    this.event({ method: 'chat/updated', params: { threadId: chat.id, chat } })
    return chat
  }
  approvalInfo(requestId, detail = {}) {
    const threadId = detail.threadId || ''
    const form = detail.form
    const question = detail.kind === 'studio/question' || !!form
    const title = safeText(detail.title || (question ? 'A question needs an answer' : 'Review action'), 200)
    let summary = 'Review a requested action'
    if (question) summary = 'Answer a question from the agent'
    else if (detail.action === 'command') {
      let projectName = 'No folder'
      const chat = this.library.data.chats.find((row) => row.id === threadId)
      if (chat) projectName = this.library.data.projects.find((row) => row.id === chat.project)?.name || projectName
      summary = 'Run a command in ' + safeText(projectName, 100)
    } else if (detail.action === 'edit') summary = 'Review project file changes'
    else if (detail.action === 'connect') summary = title
    else if (detail.action === 'connection') summary = safeText(detail.summary || 'Review on your Mac', 80)
    const choices = question
      ? [...new Map(Object.values(form?.properties || {}).flatMap((field) =>
          (field.oneOf || []).map((option) => [
            String(option.const),
            { id: safeText(option.const, 120), label: safeText(option.title, 160) },
          ])
        )).values()]
      : undefined
    return {
      requestId,
      threadId,
      kind: question ? 'studio/question' : safeText(detail.kind || 'tool', 80),
      title,
      summary: safeText(summary, 200),
      ...(choices && { choices }),
    }
  }
  stream(req, res, deviceId) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' })
    res.flushHeaders?.()
    if (!this.streams.size) require('./engine/prepare.cjs').phoneReady(this)
    const last = Number(req.headers['last-event-id'] || 0)
    for (const event of this.events.filter((row) => row.id > last)) this.writeEvent(res, event)
    const rows = this.streams.get(deviceId) || new Set()
    rows.add(res)
    this.streams.set(deviceId, rows)
    this.activities.streamChanged(deviceId)
    this.changed()
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15000)
    res.on('close', () => {
      clearInterval(heartbeat)
      rows.delete(res)
      if (!rows.size && this.streams.get(deviceId) === rows) {
        this.streams.delete(deviceId)
        this.activities.streamChanged(deviceId)
      }
      this.changed()
    })
  }
  writeEvent(res, event) {
    res.write(`id: ${event.id}\nevent: ${event.method}\ndata: ${JSON.stringify(event)}\n\n`)
  }
  event(message) {
    if (!message) return
    if (message.method === 'approval') {
      const threadId = message.params?.threadId
      const requestId = message.id || message.params?.requestId
      if (threadId && requestId) this.approvals.set(requestId, threadId)
      if (threadId && requestId)
        this.sendPush('approval', {
          aps: { alert: { title: 'OpenKey', body: 'Approval requested' }, sound: 'default' },
          event: 'approval',
          threadId,
          requestId,
        })
    }
    const outcome = message.method === 'turn/completed' && turnOutcome(message.params?.turn)
    if (message.method === 'turn/started' || message.method === 'turn/completed') {
      const active = this.agent.active.get(message.params?.threadId)
      const id = message.params?.turnId || message.params?.turn?.id
      if (active && typeof active === 'object' && id) {
        if (message.method === 'turn/started') this.turns.set(active, { id, step: 'thinking' })
        else if (this.turns.has(active) && this.turns.get(active).id !== id) return
      }
    }
    if (message.method === 'turn/started') this.replies.invalidate(message.params?.threadId)
    let localAnswers
    if (outcome && this.crew) {
      const threadId = message.params?.threadId
      const chat = threadId && this.library.chat(threadId)
      const bot = chat && this.crew.of(chat.project)
      if (bot && this.crew.conversation(bot)?.id === threadId) {
        const result = { completed: 'finished', interrupted: 'stopped', failed: 'failed' }[outcome]
        localAnswers = this.sendPush('agent/completed', {
          aps: { alert: { title: 'OpenKey', body: safeText(bot.name, 80) + ' ' + result } },
          event: 'agent/completed',
          threadId,
          status: outcome,
        }, { turn: message.params.turn, chat, bot })
      } else if (!bot && chat && !chat.archived && !chat.parent && outcome === 'completed') {
        const turn = message.params.turn
        const recipient = this.replies.origin(threadId, turn)
        if (recipient) localAnswers = this.sendPush('chat/completed', {
          aps: { alert: { title: 'OpenKey', body: 'Studio reply ready' } },
          event: 'chat/completed', threadId, status: outcome,
        }, { turn, chat }, recipient)
      }
    }
    const methods = ['turn/started', 'turn/completed', 'item/started', 'item/completed', 'item/agentMessage/delta', 'item/commandExecution/outputDelta', 'approval', 'approval/resolved', 'chat/updated', 'studio/handoff', 'codexCloud/changed', 'crew/changed', 'catalog/changed']
    if (!methods.includes(message.method)) {
      if (['models/updated', 'model/updated', 'keys/updated', 'plugins/updated', 'plugin/updated', 'connection/updated', 'library/changed', 'project/updated', 'agents/updated', 'agent/updated'].includes(message.method)) {
        const next = this.catalog().etag
        if (this.catalogEtag && next !== this.catalogEtag) {
          this.catalogEtag = next
          this.event({ method: 'catalog/changed', params: { etag: next } })
        }
      }
      return
    }
    if (message.method === 'approval/resolved') this.approvals.delete(message.params?.requestId)
    this.activities.event(message, outcome)
    const input = message.params || {}
    let params
    if (message.method === 'turn/started' || message.method === 'turn/completed') {
      const usage = message.method === 'turn/completed' ? this.turnUsage(input.turn || {}) : {}
      params = {
        threadId: safeText(input.threadId, 200),
        turnId: safeText(input.turnId || input.turn?.id, 200),
        turn: {
          id: safeText(input.turn?.id || input.turnId, 200),
          status: message.method === 'turn/started' ? 'inProgress' : outcome,
          error: !!input.turn?.error,
          ...(Object.keys(usage).length && { usage }),
        },
      }
    } else if (input.item) {
      const item = input.item.type === 'fileChange'
        ? editReceipt(input.item)
        : this.summarizeItem(this.redactObject(input.item))
      if (!item) return
      params = { ...this.redactObject({ threadId: input.threadId, turnId: input.turnId }), item }
    } else params = this.redactObject(input)
    if (message.method === 'approval')
      params = this.approvalInfo(
        message.id,
        this.agent.requestDetails?.get(message.id) || { threadId: params.threadId, kind: message.kind }
      )
    if (message.method === 'crew/changed') params = { agents: this.catalog().agents }
    if (message.method === 'catalog/changed') params = { etag: this.catalog().etag }
    if (message.method === 'item/commandExecution/outputDelta') params = { ...params, delta: safeText(params.delta, 2048) }
    if (message.method === 'chat/updated' && params.chat) {
      const chat = params.chat
      params = {
        threadId: params.threadId || chat.id,
        chat: { ...this.chatSummary(chat), ...this.chatHeader(chat) },
      }
    }
    const event = { id: ++this.eventId, method: message.method, params }
    this.events.push(event)
    if (this.events.length > 1000) this.events.shift()
    for (const [id, rows] of this.streams) {
      const device = this.devices.find((device) => device.id === id)
      if (device && this.account.denial(device)) continue
      const answer = localAnswers?.get(device)
      const question = message.method === 'approval' && this.questions.frame(device, params.threadId, message.id)
      const frame = answer ? { ...event, params: { ...params, answer } } :
        question ? { ...event, params: { ...params, question } } : event
      for (const res of rows) this.writeEvent(res, frame)
    }
    // Streaming output changes the transcript only. Avoid rebuilding every
    // plugin, project and model for each token. Turn boundaries still refresh.
    if (message.method.endsWith('/delta')) return
    const next = this.catalog().etag
    if (this.catalogEtag && next !== this.catalogEtag && message.method !== 'catalog/changed') {
      this.catalogEtag = next
      this.event({ method: 'catalog/changed', params: { etag: next } })
    } else this.catalogEtag = next
  }
  redactObject(value) {
    if (typeof value === 'string') return safeText(value, 20000)
    if (Array.isArray(value)) return value.map((item) => this.redactObject(item))
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !/^(?:path|cwd|root|command|token|key|env|headers)$/i.test(key))
      .map(([key, item]) => [key, this.redactObject(item)]))
  }
  summarizeItem(item) {
    if (item.type === 'userMessage') {
      return { id: item.id, type: item.type, text: safeText(item.content?.filter((v) => v.type === 'text').map((v) => v.text).join('\n')) }
    }
    if (item.type === 'agentMessage') return { id: item.id, type: item.type, text: safeText(item.text) }
    if (!['commandExecution', 'toolCall'].includes(item.type)) return null
    return { id: item.id, type: 'tool', title: safeText(item.command || item.operation || 'Tool', 200), status: safeText(item.status || 'running', 40), detail: safeText(item.aggregatedOutput || item.detail || '', 4096) }
  }
  remove(id) {
    this.devices = this.devices.filter((row) => row.id !== id)
    this.closeDevice(id)
    this.account.refreshRemote()
    this.save(this.devicesFile, this.devices)
    this.changed()
  }
  closeDevice(id) {
    this.chatGPT?.cancel(id)
    this.activities.remove(id)
    for (const res of this.streams.get(id) || []) res.end()
    this.streams.delete(id)
    for (const [photoId, photo] of this.photos) if (photo.deviceId === id) this.discardPhoto(photoId)
    this.rate.delete(id)
  }
}

module.exports = { Phone, phoneUsage }
