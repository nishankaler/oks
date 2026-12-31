const { createHash } = require('node:crypto')
const os = require('node:os')
const endpoint = 'https://openkey.site/api/openkey/workspace'

async function available(signal) {
  const response = await fetch(endpoint + '/hello', {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
  })
  return response.ok && (await response.json()).capabilities?.includes('accountSync')
}

async function request(token, body) {
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(body.op === 'send' ? 180000 : 12000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) throw Error(data.error?.message || 'Could not sync account chats.')
  return data
}

// Electron's main process owns the session. Remote text is never dispatched
// to the local tool runner, even when a synced agent shares a local name.
class AccountWorkspace {
  connect(owner, token) {
    if (this.token === token && this.owner === owner) return
    clearInterval(this.timer)
    this.token = token
    this.owner = owner
    if (!token) return
    const announce = () =>
      request(token, { op: 'presence', name: os.hostname().slice(0, 80) || 'Studio' }).catch(() => {})
    announce()
    this.timer = setInterval(announce, 45000)
    this.timer.unref()
  }
  logout() {
    if (this.token) request(this.token, { op: 'logout' }).catch(() => {})
    this.connect()
  }
  async action(owner, body, vault) {
    const token = this.token
    if (!token || owner !== this.owner) throw Error('Sign in again to sync chats.')
    if (!['list', 'read', 'send', 'agent', 'project', 'stop', 'edit', 'delete', 'import'].includes(body?.op))
      throw Error('Unknown account chat action.')
    const data = await request(token, body)
    if (this.token !== token) throw Error('OpenKey account changed.')
    if (body.op !== 'list') return data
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
