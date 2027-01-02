const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const { consumeTurn, confirmedStop } = require('./account-stream.cjs')
const path = require('node:path')
const endpoint = 'https://openkey.site/api/openkey/workspace'

async function available(signal, history = false) {
  const response = await fetch(endpoint + '/hello', {
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
  })
  if (!response.ok) return false
  const { capabilities } = await response.json()
  return (
    Array.isArray(capabilities) &&
    capabilities.includes('accountSync') &&
    (!history || capabilities.includes('historySync'))
  )
}

// An installation is independent of the login, computer name and hardware.
// A read-only data directory can still announce via the original name-only API.
function installation(dir) {
  if (!dir) return
  const file = path.join(dir, 'studio-installation')
  try {
    if (fs.existsSync(file)) {
      const id = fs.readFileSync(file, 'utf8').trim()
      if (/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) return id
    }
    const id = randomUUID()
    const tmp = file + '.' + id
    fs.writeFileSync(tmp, id, { mode: 0o600, flag: 'wx' })
    fs.renameSync(tmp, file)
    return id
  } catch {
    return undefined
  }
}

async function request(token, body, progress, session) {
  const live = body.op === 'send' && typeof progress === 'function'
  const timeout = AbortSignal.timeout(body.op === 'send' ? 180000 : 12000)
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: session ? AbortSignal.any([session, timeout]) : timeout,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      ...(live && { Accept: 'application/x-ndjson' }),
    },
    body: JSON.stringify(body),
  })
  if (
    live &&
    response.ok &&
    response.headers.get('content-type')?.split(';')[0].trim() === 'application/x-ndjson'
  )
    return consumeTurn(response.body, body, progress)
  if (response.ok) {
    if (['offerStudio', 'claimStudio'].includes(body.op) && response.status !== 200)
      throw Error('Studio is unavailable.')
    return response.json()
  }
  const data = await response.json().catch(() => null)
  throw Object.assign(Error(data?.error?.message || 'Could not sync account chats.'), {
    status: response.status,
  })
}

const hostedID = (id) => typeof id === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)

// A saved order may predate a creation or deletion. Keep the remaining
// positions and append only hosted agents from this authenticated list.
function projectOrder(data) {
  if (data.agentOrder === undefined) return data
  const { agentOrder, ...list } = data
  if (
    !Number.isInteger(agentOrder?.version) ||
    agentOrder.version < 0 ||
    agentOrder.version > 2147483647 ||
    !Array.isArray(agentOrder.ids) ||
    agentOrder.ids.length > 1000 ||
    (agentOrder.version === 0 && agentOrder.ids.length !== 0) ||
    !agentOrder.ids.every(hostedID) ||
    new Set(agentOrder.ids).size !== agentOrder.ids.length ||
    (agentOrder.main !== null && !agentOrder.ids.includes(agentOrder.main))
  )
    return list
  const current = new Set(
    data.records.filter((row) => row.kind === 'agent' && hostedID(row.id)).map((row) => row.id)
  )
  if (current.size > 1000) return list
  const ids = [...new Set([...agentOrder.ids.filter((id) => current.has(id)), ...current])]
  const main = current.has(agentOrder.main) ? agentOrder.main : null
  return { ...list, agentOrder: { version: agentOrder.version, ids, main } }
}

function sameIDs(expected, ids) {
  return Array.isArray(ids) && expected.length === ids.length && expected.every((id, i) => id === ids[i])
}

const orderConflict = 'Bot order changed on another device. Review the updated list before trying again.'
const orderDisabled = 'Choosing a main bot is currently unavailable.'

// The renderer can choose a main bot, but cannot submit local bots or
// accidentally save a project filter as the account's entire rotation.
function mainBotRequest(order, body) {
  if (!order || order.version === 2147483647) throw Error(orderDisabled)
  if (order.version !== body.version || !sameIDs(order.ids, body.ids)) throw Error(orderConflict)
  if (!order.ids.includes(body.main)) throw Error('Choose a bot from this account.')
  return { op: 'agentOrder', version: order.version, ids: order.ids, main: body.main }
}

// Electron's main process owns the session. Remote text is never dispatched
// to the local tool runner, even when a synced agent shares a local name.
class AccountWorkspace {
  constructor(dir, recheck, platform = process.platform) {
    this.dir = dir
    this.platform = platform
    this.recheck = recheck
    this.epoch = 0
    this.listSequence = 0
    this.lastList = 0
    this.streams = new Set()
  }
  async perform(owner, body, progress) {
    const { token, epoch, snapshot } = this
    if (!token || owner !== this.owner) throw Error('Sign in again to sync chats.')
    const stream = body.op === 'send' && progress ? { controller: new AbortController() } : undefined
    const session = this.session.signal
    try {
      const check = () => {
        if (this.epoch !== epoch || this.token !== token || this.owner !== owner)
          throw Error('OpenKey account changed.')
      }
      const payload = body.op === 'agentOrder' ? mainBotRequest(snapshot?.agentOrder, body) : body
      const data = await request(
        token,
        payload,
        stream &&
          ((preview) => {
            check()
            if (stream.stopped) return
            if (!stream.accepted) {
              const { id, running, version, photo } = preview
              stream.accepted = { id, running, version, photo }
              this.streams.add(stream)
            }
            stream.accepted.answer = preview.answer
            progress(preview)
          }),
        stream ? AbortSignal.any([session, stream.controller.signal]) : session
      )
      check()
      if (body.op === 'agentOrder') {
        if (
          data?.version !== payload.version + 1 ||
          data.main !== payload.main ||
          !sameIDs(payload.ids, data.ids)
        )
          throw Error('Could not verify the main bot. Check the account list before retrying.')
        const saved = { version: data.version, ids: data.ids, main: data.main }
        // A poll started before the save can still report the old revision
        // as unchanged. Supersede it without rolling back a newer window.
        if (this.snapshot?.agentOrder?.version === payload.version) {
          this.snapshot = projectOrder({ ...this.snapshot, agentOrder: saved, revision: '' })
          this.lastList = ++this.listSequence
        }
        return saved
      }
      if (body.op === 'read') {
        const row = snapshot?.records.find((item) => item.id === body.id)
        if (
          data?.id !== body.id ||
          !Array.isArray(data.items) ||
          !Number.isSafeInteger(data.version) ||
          data.version < (row?.version ?? 1)
        )
          throw Error('Could not verify account conversation.')
      }
      if ((body.op === 'read' || body.op === 'stop') && data?.id === body.id) {
        for (const active of this.streams) {
          if (body.op === 'stop' && active.accepted.running !== body.running) continue
          if (active.stopped || !confirmedStop(data, active.accepted)) continue
          // Stop has already committed. Release only the matching request,
          // returning the idle transcript to its originating window.
          active.stopped = data
          active.controller.abort()
        }
      }
      return stream?.stopped ?? data
    } catch (error) {
      if (this.epoch !== epoch) throw Error('OpenKey account changed.')
      if (stream?.stopped) return stream.stopped
      if (body.op === 'agentOrder') {
        if (error.status === 409) error.message = orderConflict
        if (error.status === 503) error.message = orderDisabled
      }
      if (body.op === 'read' && this.snapshot === snapshot) this.snapshot = undefined
      if ([401, 403].includes(error.status)) {
        if (error.status === 401 || ['presence', 'offerStudio', 'claimStudio'].includes(body.op))
          this.studio?.disconnect()
        this.recheck?.()
      }
      throw error
    } finally {
      if (stream) this.streams.delete(stream)
    }
  }
  // Deliberately not part of action(). Only main-process Phone can make
  // or consume a Studio offer. A profile or computer name is not a grant.
  bindStudio(studio) {
    this.studio = studio
    if (studio && this.token) this.connectStudio()
  }
  connectStudio() {
    if (!this.studio || this.platform !== 'darwin') return
    const { owner, token, epoch } = this
    const post = (body) => {
      if (this.epoch !== epoch) throw Error('OpenKey account changed.')
      return this.perform(owner, body)
    }
    this.studio.connect({
      transport: require('./studio-transport.cjs').transport(endpoint, token, this.session.signal),
      scope: createHash('sha256')
        .update(JSON.stringify(['studio-phone', owner, token]))
        .digest('hex'),
      renew: () => this.epoch === epoch && this.announce(),
      offer: (service, fingerprint) => post({ op: 'offerStudio', service, fingerprint }),
      claim: (service, challenge) => post({ op: 'claimStudio', service, challenge }),
      // Disable also runs during disconnect, when the session signal aborts.
      hide: () => request(token, { op: 'hideStudio' }),
    })
  }
  announce() {
    if (!this.token) return
    this.installation ??= installation(this.dir)
    const platform = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[this.platform]
    const epoch = this.epoch
    const label = Array.from(
      os
        .hostname()
        .split('.')[0]
        .replace(/[\x00-\x1f\x7f]/g, '')
        .trim() ||
        platform ||
        'Computer'
    )
    while (Buffer.byteLength(label.join('')) > 80) label.pop()
    return this.perform(this.owner, {
      op: 'presence',
      name: label.join(''),
      ...(this.installation && { installation: this.installation, platform }),
    })
      .then((result) => {
        if (
          epoch === this.epoch &&
          platform === 'macOS' &&
          this.installation &&
          result &&
          typeof result === 'object' &&
          !Array.isArray(result) &&
          !Object.keys(result).length
        )
          return this.studio?.heartbeat()
      })
      .catch(() => {})
  }
  connect(owner, token) {
    if (this.token === token && this.owner === owner) {
      if (!token) this.studio?.disconnect()
      else if (this.studio && !this.studio.session) this.connectStudio()
      return
    }
    if (this.token && this.token !== token) this.logout()
    else this.disconnect()
    if (!token || !owner) return
    this.session = new AbortController()
    this.token = token
    this.owner = owner
    this.connectStudio()
    this.announce()
    this.timer = setInterval(() => this.announce(), 45000)
    this.timer.unref()
  }
  disconnect({ preserveDevices = false } = {}) {
    clearInterval(this.timer)
    if (this.token) this.studio?.disconnect({ preserveDevices })
    this.epoch++
    this.streams.clear()
    this.session?.abort()
    this.session = undefined
    this.snapshot = undefined
    this.token = undefined
    this.owner = undefined
  }
  logout() {
    if (this.token) request(this.token, { op: 'logout' }).catch(() => {})
    else this.studio?.disconnect()
    this.disconnect()
  }
  async action(owner, body, vault, progress) {
    if (
      ![
        'list',
        'read',
        'send',
        'agent',
        'agentOrder',
        'project',
        'stop',
        'edit',
        'delete',
        'import',
        'style',
        'branch',
      ].includes(body?.op)
    )
      throw Error('Unknown account chat action.')
    if (body.op !== 'list') return this.perform(owner, body, progress)
    // A revision belongs to one continuous sign-in. Always ask the authenticated
    // service before reusing a snapshot, even when the workspace looks idle.
    const { epoch, snapshot } = this
    const sequence = ++this.listSequence
    const result = await this.perform(owner, {
      op: 'list',
      revision: snapshot?.revision || '',
      // Probe on the first list. Older deployments can skip the optional
      // lookup on every subsequent heartbeat for this sign-in.
      includeAgentOrder: !snapshot || snapshot.agentOrder ? true : undefined,
    })
    if (this.epoch !== epoch) throw Error('OpenKey account changed.')
    // A delayed unchanged response only validates the revision it requested.
    // Another window may already have installed a newer verified list.
    const superseded = sequence < this.lastList
    const source = superseded || result?.unchanged ? this.snapshot : result
    if (
      !Array.isArray(source?.records) ||
      (result?.unchanged
        ? !snapshot?.revision || result.revision !== snapshot.revision
        : !Array.isArray(result?.records))
    ) {
      if (!superseded && this.snapshot === snapshot) this.snapshot = undefined
      throw Error('Could not verify account chats.')
    }
    const data = source === this.snapshot ? source : projectOrder(source)
    if (!superseded) {
      this.lastList = sequence
      this.snapshot = data.revision || data.agentOrder ? data : undefined
    }
    const models = vault.keys
      .filter((key) => !key.hidden && key.purchase)
      .map((key) => ({
        model: key.model,
        label: key.label,
        source: createHash('sha256').update(key.purchase).digest('hex'),
      }))
    return { ...data, models }
  }
}

module.exports = { AccountWorkspace, available }
