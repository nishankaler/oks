const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const { consumeTurn } = require('./account-stream.cjs')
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

async function request(token, body, progress) {
  const live = body.op === 'send' && typeof progress === 'function'
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(body.op === 'send' ? 180000 : 12000),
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
  if (response.ok) return response.json()
  const data = await response.json().catch(() => null)
  throw Object.assign(Error(data?.error?.message || 'Could not sync account chats.'), {
    status: response.status,
  })
}

// Electron's main process owns the session. Remote text is never dispatched
// to the local tool runner, even when a synced agent shares a local name.
class AccountWorkspace {
  constructor(dir, recheck) {
    this.dir = dir
    this.recheck = recheck
    this.epoch = 0
  }
  async perform(owner, body, progress) {
    const { token, epoch } = this
    if (!token || owner !== this.owner) throw Error('Sign in again to sync chats.')
    try {
      const check = () => {
        if (this.epoch !== epoch || this.token !== token || this.owner !== owner)
          throw Error('OpenKey account changed.')
      }
      const data = await request(
        token,
        body,
        progress &&
          ((preview) => {
            check()
            progress(preview)
          })
      )
      check()
      return data
    } catch (error) {
      if (
        this.epoch === epoch &&
        this.token === token &&
        this.owner === owner &&
        [401, 403].includes(error.status)
      )
        this.recheck?.()
      throw error
    }
  }
  announce() {
    if (!this.token) return
    this.installation ??= installation(this.dir)
    const platform = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform]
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
    }).catch(() => {})
  }
  connect(owner, token) {
    if (this.token === token && this.owner === owner) return
    if (this.token && this.token !== token) this.logout()
    else this.disconnect()
    if (!token || !owner) return
    this.token = token
    this.owner = owner
    this.announce()
    this.timer = setInterval(() => this.announce(), 45000)
    this.timer.unref()
  }
  disconnect() {
    clearInterval(this.timer)
    this.epoch++
    this.snapshot = undefined
    this.token = undefined
    this.owner = undefined
  }
  logout() {
    if (this.token) request(this.token, { op: 'logout' }).catch(() => {})
    this.disconnect()
  }
  async action(owner, body, vault, progress) {
    if (
      ![
        'list',
        'read',
        'send',
        'agent',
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
    const result = await this.perform(owner, { op: 'list', revision: snapshot?.revision || '' })
    if (this.epoch !== epoch) throw Error('OpenKey account changed.')
    if (result.unchanged && (!snapshot || result.revision !== snapshot.revision))
      throw Error('Could not verify account chats.')
    const data = result.unchanged ? snapshot : result
    if (Array.isArray(data.records) && data.revision && this.snapshot === snapshot) this.snapshot = data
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
