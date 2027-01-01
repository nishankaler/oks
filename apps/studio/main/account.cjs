const { withoutPrompt } = require('./credentials.cjs')
const { createHash, randomBytes } = require('node:crypto')
const api = 'https://openkey.site/api/openkey/'
const hosts = ['https://boaipsqogfxmxexytvuk.supabase.co', 'https://auth.openkey.site']

async function openkey(route, token, checkoutId, signal) {
  const timeout = AbortSignal.timeout(20000)
  const options = {
    cache: 'no-store',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: token ? { Authorization: 'Bearer ' + token } : {},
  }
  if (checkoutId) {
    options.method = 'POST'
    options.headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify({ checkoutId })
  }
  let destination = route
  if (token?.startsWith('oks1.')) {
    if (route === 'account') destination = 'studio/models'
    else if (route === 'prepaid-delivery') destination = 'studio/delivery'
    else throw Error('Invalid Studio request.')
  }
  const res = await fetch(api + destination, options)
  if (res.status === 401 && route === 'account') throw new ExpiredSession()
  if (res.status === 403 && route === 'account') throw new ExpiredSession('Check your account status on OpenKey.')
  if (!res.ok) throw Error('OpenKey could not load your account. Try syncing again.')
  return res.json()
}

class ExpiredSession extends Error {
  constructor(message = 'Your OpenKey session expired. Sign in again to sync.') {
    super(message)
  }
}
function validRefresh(value) {
  return typeof value === 'string' && /^[!-~]{8,4096}$/.test(value)
}
function sessionOf(data) {
  if (!validToken(data?.access_token)) return null
  return {
    access_token: data.access_token,
    refresh_token: validRefresh(data.refresh_token) ? data.refresh_token : null,
  }
}

function validToken(token) {
  return typeof token === 'string' && /^[\w.-]{20,16000}$/.test(token)
}

async function authConfig(signal) {
  const config = await openkey('config', null, null, signal)
  if (!config.auth || !hosts.includes(config.supabaseUrl) || !/^[\w.-]+$/.test(config.supabaseKey || ''))
    throw Error('OpenKey sign-in is unavailable.')
  return config
}

async function refreshSession(refresh, signal) {
  if (!validRefresh(refresh)) throw new ExpiredSession()
  // New grants are scoped to Studio. Older sessions still support token rotation.
  if (refresh.startsWith('oks1.')) return { access_token: refresh, refresh_token: refresh }
  const config = await authConfig(signal)
  const response = await fetch(config.supabaseUrl + '/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    headers: { apikey: config.supabaseKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: refresh }),
  })
  const body = await response.json().catch(() => null)
  if (!response.ok) {
    if (
      [400, 401, 403].includes(response.status) &&
      (body?.error === 'invalid_grant' ||
        [
          'refresh_token_not_found',
          'refresh_token_already_used',
          'session_not_found',
          'session_expired',
          'user_not_found',
          'bad_jwt',
        ].includes(body?.error_code ?? body?.code))
    )
      throw new ExpiredSession()
    throw Error('OpenKey could not refresh your session. Try syncing again.')
  }
  const session = sessionOf(body)
  if (!session?.refresh_token) throw Error('OpenKey did not return a complete session.')
  return session
}

// The website can authorize key sync, but cannot choose the callback destination.
// Each attempt listens only while Studio is waiting for this specific state.
async function browserLogin(open, signal, { switchAccount, wallet, workspace = true } = {}, app = require('electron').app) {
  signal.throwIfAborted()
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const params = new URLSearchParams({ state, challenge })
  if (switchAccount) params.set('switch', '1')
  if (workspace) params.set('workspace', '1')
  if (wallet) params.set('wallet', '1')
  const result = Promise.withResolvers()
  result.promise.catch(() => {})
  function receive(event, raw) {
    const base = 'openkey-studio://signin#'
    if (typeof raw !== 'string' || !raw.startsWith(base) || raw.length > 2300) return
    event.preventDefault()
    const values = new URLSearchParams(raw.slice(base.length))
    if (signal.aborted || values.size !== 2 || values.get('state') !== state) return
    const grant = values.get('grant')
    if (!grant || !/^[-\w.]{100,2048}$/.test(grant)) return
    const credential = 'oks1.' + verifier + '.' + grant
    result.resolve({ access_token: credential, refresh_token: credential })
  }
  const cancel = () => result.reject(Error('Sign-in closed.'))
  app.on('open-url', receive)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await open('https://openkey.site/studio-login#' + params)
    return await result.promise
  } finally {
    signal.removeEventListener('abort', cancel)
    app.off('open-url', receive)
  }
}

// Avoid rereading a locked model during automatic sync. The match is tied
// to both the server's checkout prefix and the previously verified ciphertext.
function purchaseTag(prefix, row) {
  return createHash('sha256').update(prefix).update(row.secret).digest('hex')
}

// Legacy web sessions receive the full account. Only these fields can cross IPC.
function profileOf({ accountId, workspace, historySync, walletCents, autoReload, hasMaxAccess, canPurchase, policyVersion }, studio) {
  const uuid = (value) => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
  const authorized = studio && uuid(workspace) && (accountId === undefined || workspace === accountId)
  const cents = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null)
  // Older account responses expose a verified Ultra grant separately.
  // A null activePlan explicitly means there is no active membership.
  const plan =
    autoReload?.activePlan === undefined && autoReload?.grantedPlan === 'ultra'
      ? { id: 'ultra', status: 'granted' }
      : autoReload?.activePlan
  let membership
  if (plan === null) membership = null
  else if (
    plan &&
    ['lite', 'pro', 'max', 'ultra', 'enterprise'].includes(plan.id) &&
    ['active', 'canceling', 'granted'].includes(plan.status)
  ) {
    const granted = plan.status === 'granted'
    const date = Date.parse(plan.renewalAt)
    if (granted || date > Date.now())
      membership = {
        id: plan.id,
        status: plan.status,
        interval: granted ? null : plan.billingInterval === 'year' ? 'year' : 'month',
        renewalAt: granted ? null : date,
        creditCents: granted ? null : cents(plan.monthlyCreditCents),
      }
  }
  return {
    ...(uuid(accountId) && { accountId }),
    ...(authorized && { workspace }),
    ...(authorized && workspace === accountId && historySync === true && { historySync: true }),
    walletCents: cents(walletCents),
    canPurchase: canPurchase === true,
    policyVersion:
      typeof policyVersion === 'string' && /^\d{4}-\d{2}-\d{2}(-v[1-9]\d*)?$/.test(policyVersion)
        ? policyVersion
        : null,
    membership,
    // Only fall back to a verified plan when the service omits its access decision.
    hasMaxAccess:
      hasMaxAccess === true ||
      (hasMaxAccess === undefined && ['pro', 'max', 'ultra', 'enterprise'].includes(membership?.id)),
    atCost: autoReload?.atCost === true,
  }
}

// A lost response may follow a committed debit. Only retry with the exact
// same request ID, then reconcile against the signed-in user's model list.
async function spendWallet(token, order) {
  if (!token?.startsWith('oks1.')) throw new ExpiredSession()
  const body = JSON.stringify(order)
  for (let attempt = 0; attempt < 2; attempt++) {
    let response, result
    try {
      response = await fetch(api + 'studio/purchase', {
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(order.payAsYouGo ? 60000 : 20000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body,
      })
      result = await response.json()
    } catch {
      continue
    }
    if (response.ok && result?.checkoutId === 'reload:' + order.requestId) return 'received'
    // A rejection on a retry cannot rule out an earlier successful purchase.
    if (!attempt && result?.error?.code === 'payg_paused') return 'paused'
    if (!attempt && result?.error?.code === 'starter_unavailable') return 'starter'
    if (attempt || response.status >= 500 || response.ok) break
    if (response.status === 401) return 'expired'
    if (response.status === 402) return 'balance'
    if (response.status === 403) return 'denied'
    if (result?.error?.code === 'terms_changed') return 'terms'
    if (response.status === 400 || response.status === 404) return 'unavailable'
    break
  }
  return 'unknown'
}

async function marketplace(model, token, signal) {
  if (model !== undefined && (typeof model !== 'string' || !model.trim() || model.length > 200))
    throw Error('Invalid marketplace model.')
  const path = model === undefined ? 'prices?view=browse' : 'model-stats?' + new URLSearchParams({ model })
  const response = await fetch(api + path, {
    redirect: 'error',
    cache: 'no-store',
    headers: token ? { Authorization: 'Bearer ' + token } : {},
    signal: AbortSignal.any([signal, AbortSignal.timeout(model ? 45000 : 12000)]),
  })
  if (!response.ok) throw Error('Marketplace unavailable.')
  const data = await response.json()
  if (model && data.model !== model) throw Error('Invalid marketplace response.')
  return data
}

async function syncPurchases(vault, token, signal, canApply = () => true, { validate, commit } = {}) {
  const original = vault.keys
  const account = await openkey('account', token, null, signal)
  if (account.suspended) throw new ExpiredSession('Check your billing status on OpenKey.')
  if (!Array.isArray(account.proxyKeys) || !Array.isArray(account.payments))
    throw Error('OpenKey could not list your models.')
  const profile = profileOf(account, token.startsWith('oks1.'))
  validate?.(profile)
  const paid = new Map()
  for (const p of account.payments) {
    if (
      p.livemode === true &&
      Number(p.amount_micros) > 0 &&
      Number(p.refunded_micros) === 0 &&
      (p.payAsYouGo === true ||
        p.model_id === null ||
        (typeof p.model_id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,199}$/.test(p.model_id)))
    )
      paid.set(p.checkout_id, p)
  }
  const rows = []
  const temporary = new Map()
  let unavailable = 0
  for (const purchase of account.proxyKeys) {
    if (purchase.state !== 'active') continue
    const { checkout_id: id, key_prefix: prefix } = purchase
    if (
      typeof id !== 'string' ||
      !id ||
      !paid.has(id) ||
      !/^(openkey_p1|ok_live_p1)\.[\w-]{8}$/.test(prefix)
    ) {
      unavailable++
      continue
    }
    const payment = paid.get(id)
    const payg = payment.payAsYouGo === true
    const model = payg ? null : payment.model_id
    paid.delete(id)
    // A pass is restricted to this Studio session. Keep the same model IDs
    // when the user renews their login, without replacing a permanent key.
    const access =
      token.startsWith('oks1.') &&
      purchase.delivery_state === null &&
      typeof purchase.access === 'string' &&
      /^openkey_p1\._studio1_[\w-]{64,780}$/.test(purchase.access)
        ? purchase.access
        : null
    const sessionTag = access && createHash('sha256').update(token).digest('hex')
    const matches = (k) => {
      if (
        k.sessionOnly ||
        typeof k.secret !== 'string' ||
        !k.secret ||
        (k.studioSession && (k.studioSession !== sessionTag || k.purchase !== id)) ||
        (model !== null && k.model !== model) ||
        (k.purchase && k.purchase !== id)
      )
        return false
      // An old encrypted session pass may still match its tag after the
      // Keychain item becomes inaccessible. Renew it from the same purchase.
      if (k.purchase === id && k.purchaseTag === purchaseTag(prefix, k)) {
        if (!payg && k.studioSession && access) {
          try {
            vault.credentials.read(k, vault.storage)
          } catch {
            return false
          }
        }
        return true
      }
      try {
        return (vault.configured.read(k, original) ?? vault.credentials.read(k, vault.storage)).startsWith(
          prefix
        )
      } catch {
        // A different locked key must not prevent the rest of the sync.
        return false
      }
    }
    // A PAYG purchase has a changing catalog but only one credential. On
    // sync, read a single bound copy, even for a key with hundreds of models.
    const cached = payg ? [] : original.filter(matches)
    if (cached.length) {
      for (const item of cached)
        rows.push({ ...item, purchase: id, purchaseTag: purchaseTag(prefix, item) })
      continue
    }
    const saved = payg && original.find(matches)
    let shared, key
    if (saved) {
      try {
        key = vault.credentials.read(saved, vault.storage)
        shared = saved
      } catch {
        // An inaccessible key can still be renewed from the signed-in purchase.
      }
    }
    if (!key && !access && purchase.delivery_state !== 'ready') {
      unavailable++
      continue
    }
    // Never acknowledge or revoke a purchase. The website erases acknowledged deliveries.
    const usingPass = shared ? !!shared.studioSession : !!access
    const credential = key || access
    const delivery = credential
      ? { state: 'ready', key: credential }
      : await openkey('prepaid-delivery', token, id, signal).catch(() => null)
    signal.throwIfAborted()
    if (
      delivery?.state !== 'ready' ||
      typeof delivery.key !== 'string' ||
      (!usingPass && !delivery.key.startsWith(prefix))
    ) {
      unavailable++
      continue
    }
    // General prepaid purchases have no fixed model. Ask the gateway which models the key authorizes.
    const metadata = new Map()
    const models =
      model === null
        ? await require('./openkey.cjs')
            .request(delivery.key, null, signal, null, null, null, metadata)
            .catch((error) => {
              // The account just confirmed this purchase. A temporary discovery
              // outage must not remove the models already bound to it.
              if (payg && (error.status === 0 || error.status === 429 || error.status >= 500)) {
                for (const row of original) {
                  if (row.hidden || !row.payAsYouGo || row.purchase !== id) continue
                  if (row.sessionOnly && usingPass && row.studioSession === sessionTag) {
                    temporary.set(row.id, delivery.key)
                    rows.push(row)
                  } else if (shared && row.secret === shared.secret) rows.push(row)
                }
              }
              return []
            })
        : [model]
    signal.throwIfAborted()
    if (!models.length) {
      unavailable++
      continue
    }
    const previous = new Map(
      original
        .filter((k) => k.purchase === id && (k.studioSession || k.sessionOnly || (payg && shared)))
        .map((k) => [k.model, k.id])
    )
    withoutPrompt(() => {
      for (const allowed of models) {
        const row = vault.purchase(id, delivery.key, allowed, shared)
        if (metadata.has(allowed)) row.specs = metadata.get(allowed)
        if (previous.has(allowed)) row.id = previous.get(allowed)
        if (row.sessionOnly) temporary.set(row.id, delivery.key)
        if (usingPass) {
          row.studioSession = sessionTag
          row.label = 'OpenKey • ' + prefix.slice(-6)
        }
        if (payg) {
          row.payAsYouGo = true
          row.label = 'OpenKey™ · ' + prefix.slice(-6)
          shared ||= row
        }
        rows.push(row.sessionOnly ? row : { ...row, purchaseTag: purchaseTag(prefix, row) })
      }
    })
  }
  signal.throwIfAborted()
  if (original !== vault.keys) throw Error('Saved models changed. Try syncing again.')
  // Retain encrypted copies from other sign-ins. Never mix their models into this account.
  const visible = new Set(rows.map((row) => row.id))
  const other = vault.keys.filter((k) => !visible.has(k.id))
  const next = [
    ...rows.map((r) => ({ ...r, hidden: false })),
    ...other.map((r) => ({ ...r, hidden: true })),
  ]
  // An unchanged sync must not discard a model that was unlocked for this launch.
  const changed = JSON.stringify(next) !== JSON.stringify(original)
  if (changed && !canApply()) throw Error('Finish active chats before updating models.')
  const save = () => {
    if (changed) vault.save(next)
  }
  if (commit) commit(save)
  else save()
  // Bind to the committed rows only. No credential crosses IPC or goes into
  // the profile, and cancelled or stale syncs cannot populate the cache.
  for (const row of vault.keys) {
    if (temporary.has(row.id)) vault.credentials.rememberPurchase(row, temporary.get(row.id))
  }
  return { keys: vault.list(), unavailable, synced: rows.length, profile }
}
module.exports = {
  browserLogin,
  syncPurchases,
  refreshSession,
  ExpiredSession,
  validRefresh,
  marketplace,
  spendWallet,
}
