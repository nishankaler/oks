const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { amountError } = require('./wallet.cjs')
const { loginItem } = require('./mac-login.cjs')
const { withoutPrompt } = require('./credentials.cjs')
const {
  browserLogin,
  refreshSession,
  syncPurchases,
  ExpiredSession,
  validRefresh,
  marketplace,
  spendWallet,
} = require('./account.cjs')

function sessionItem(...args) {
  return withoutPrompt(() => require('../build/keychain.node').sessionItem(...args))
}

// The profile contains only a random Keychain lookup ID. This session is
// independent from model credentials, exports and the user's browser profile.
class SessionStore {
  constructor(dir, item = sessionItem, stable = item === sessionItem ? loginItem : item) {
    this.dir = dir
    this.file = path.join(dir, 'studio-account.json')
    this.item = item
    this.stable = stable
  }
  exists() {
    return fs.existsSync(this.file)
  }
  reference() {
    if (!this.exists()) return null
    const { id, store } = JSON.parse(fs.readFileSync(this.file, 'utf8'))
    if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
      throw Error('Invalid OpenKey session reference.')
    return { id, item: store === 'login' ? this.stable : this.item }
  }
  id() {
    return this.reference()?.id
  }
  read() {
    const ref = this.reference()
    if (!ref) return null
    this.migrate = ref.item !== this.stable
    const bytes = ref.item(ref.id)
    if (!bytes) throw new ExpiredSession()
    try {
      const refresh = bytes.toString()
      if (!validRefresh(refresh)) throw new ExpiredSession()
      return refresh
    } finally {
      bytes.fill(0)
    }
  }
  save(refresh, replace = false, beforeReplace) {
    if (!validRefresh(refresh)) throw Error('Missing OpenKey session.')
    let previous
    try {
      previous = this.reference()
    } catch (error) {
      if (!replace) throw error
    }
    const id = replace || previous?.item !== this.stable ? randomUUID() : previous.id
    const bytes = Buffer.from(refresh)
    try {
      this.stable(id, bytes)
    } finally {
      bytes.fill(0)
    }
    this.migrate = false
    if (id === previous?.id) return
    const tmp = this.file + '.' + id
    try {
      fs.writeFileSync(tmp, JSON.stringify({ id, store: 'login' }), { mode: 0o600, flag: 'wx' })
      beforeReplace?.()
      fs.renameSync(tmp, this.file)
    } catch (error) {
      this.removeItem({ id, item: this.stable })
      fs.rmSync(tmp, { force: true })
      throw error
    }
    if (previous) this.removeItem(previous)
  }
  removeItem({ id, item }) {
    // An older build's Keychain item may be inaccessible. Never prompt or
    // restore a detached reference after sign-out or account replacement.
    try {
      item(id, null)
    } catch {}
  }
  clear() {
    let ref
    try {
      ref = this.reference()
    } catch {}
    fs.rmSync(this.file, { force: true })
    if (ref) this.removeItem(ref)
  }
}

const unavailable = 'Reconnect OpenKey to sync your wallet and purchases.'
const unsaved =
  'Models synced, but Studio couldn’t save your session in Keychain. Sign in again to enable automatic sync.'
const { AccountWorkspace, available } = require('./account-workspace.cjs')

class AccountSync {
  constructor({ store, vault, open, canApply, notify, login = browserLogin }) {
    Object.assign(this, { store, vault, open, canApply, notify, login })
    this.workspace = new AccountWorkspace(store.dir, () => {
      if (!this.busy && !this.needsSignIn) this.sync().catch(() => {})
    })
    this.state = 'idle'
    this.needsSignIn = false
    this.catalog = new AbortController()
  }
  status() {
    return {
      saved: this.store.exists(),
      hasKeys: this.vault.keys.length > 0,
      state: this.state,
      needsSignIn: this.needsSignIn,
      lastSync: this.lastSync,
      profile: this.profile,
      message: this.message,
    }
  }
  update(state, message) {
    this.state = state
    this.message = message
    this.notify(this.status())
  }
  get busy() {
    return !!this.controller || !!this.purchasing
  }
  cancel() {
    this.controller?.abort()
  }
  setProfile(profile, token) {
    this.workspace.connect(profile?.workspace, profile?.workspace && token?.startsWith('oks1.') ? token : undefined)
    this.profile = profile
    this.walletToken = profile?.canPurchase && token?.startsWith('oks1.') ? token : undefined
    // Standard prices are public. Only account-specific rates require a credential.
    const next = profile?.atCost ? token : undefined
    if (this.rateToken === next) return
    this.catalog.abort()
    this.catalog = new AbortController()
    this.rateToken = next
  }
  marketplace(model) {
    return marketplace(model, this.rateToken, this.catalog.signal)
  }
  async purchase({ modelId, amountCents, lastSync, payAsYouGo = false, slippageBps }, ask) {
    if (this.busy || !this.canApply()) throw Error('Finish active chats or sync first.')
    if (typeof modelId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,199}$/.test(modelId))
      throw Error('Choose a marketplace model.')
    if (
      typeof payAsYouGo !== 'boolean' ||
      (payAsYouGo ? ![0, 500, 1000, 2000].includes(slippageBps) : slippageBps !== undefined)
    )
      throw Error('Choose a valid key type and price tolerance.')
    const token = this.walletToken
    const profile = this.profile
    if (!token || !profile?.policyVersion || !this.store.exists())
      throw Error('Connect your OpenKey wallet first.')
    const valid = () =>
      lastSync === this.lastSync &&
      this.profile === profile &&
      this.canApply() &&
      this.store.read() === token
    if (!valid()) throw Error('Your account changed. Check your balance and try again.')
    const error = amountError(amountCents, profile)
    if (error) throw Error(error)
    const usd = (amount) => '$' + (amount / 100).toFixed(2)
    this.purchasing = true
    try {
      const approved = await ask(
        payAsYouGo
          ? 'Buy ' + usd(amountCents) + ' of OpenKey™ credit?'
          : 'Buy ' + usd(amountCents) + ' of credit for ' + modelId + '?',
        (payAsYouGo
          ? 'One balance for eligible models, starting with ' +
            modelId +
            '. Each model’s price limit is set at first use with ' +
            slippageBps / 100 +
            '% tolerance. '
          : 'This creates a new prepaid key. ') +
          'Your OpenKey wallet will go from ' +
          usd(profile.walletCents) +
          ' to ' +
          usd(profile.walletCents - amountCents) +
          '. By confirming, you agree to the OpenKey Terms of Service.',
        'Buy for ' + usd(amountCents)
      )
      if (!approved) return { status: 'cancelled' }
      if (!valid()) throw Error('Your account changed. Review the purchase again.')
      const requestId = randomUUID()
      const status = await spendWallet(token, {
        requestId,
        modelId,
        amountCents,
        ...(payAsYouGo ? { payAsYouGo, slippageBps } : {}),
        acceptedTermsVersion: profile.policyVersion,
      })
      // Key issuance can finish after the wallet is debited. Only poll reads.
      const pending = status === 'received' || status === 'unknown'
      for (const wait of pending ? [0, 800, 1800, 3200] : [0]) {
        if (wait) await delay(wait)
        try {
          if (!this.canApply() || this.store.read() !== token) break
          await this.sync()
        } catch {
          break
        }
        const key = this.vault.keys.find(
          (k) => !k.hidden && k.model === modelId && k.purchase === 'reload:' + requestId
        )
        if (key) return { status: 'ready', key: key.id }
      }
      return { status }
    } finally {
      this.purchasing = false
    }
  }
  forget() {
    this.workspace.logout()
    this.cancel()
    this.store.clear()
    this.needsSignIn = false
    this.lastSync = undefined
    this.setProfile()
    this.update('idle')
  }
  // Only an explicit sign-in can open a browser. Concurrent refreshes would
  // consume the same rotating token, so all windows share this operation.
  sync({ interactive = false, switchAccount = false, wallet = false, upgrade = false } = {}) {
    if (this.pending) return this.pending
    if (!interactive && !this.store.exists()) return Promise.resolve(null)
    this.controller = new AbortController()
    const signal = AbortSignal.any([
      this.controller.signal,
      AbortSignal.timeout(interactive ? 300000 : 60000),
    ])
    this.pending = this.run(interactive, switchAccount, signal, wallet, upgrade).finally(() => {
      this.controller = null
      this.pending = null
    })
    return this.pending
  }
  async run(interactive, switchAccount, signal, wallet = false, upgrade = false) {
    // A locally signed update can lose access to an earlier build's Keychain
    // item. Only a user action may start recovery. Confirm the browser account
    // before replacing a session, even when the browser is already signed in.
    if (interactive && this.needsSignIn && !wallet) switchAccount = true
    const browser = interactive && (upgrade || wallet || switchAccount || !this.store.exists())
    const owner = this.profile?.accountId ?? this.profile?.workspace
    // Enable sync needs a workspace. Only Update sync requests earlier history.
    const requireHistory = upgrade && !!this.profile?.workspace
    // Some legacy model sessions have no account ID until their next refresh.
    // An upgrade must never substitute the browser's account for that owner.
    if (upgrade && !owner)
      throw Error('Sync models to verify your current account before enabling chat sync.')
    const replacing = browser && this.store.exists()
    this.update(browser ? 'signin' : 'syncing')
    let problem
    try {
      let session
      if (browser) {
        // Ask for sync on every new sign-in. A cold capability endpoint
        // shouldn't silently leave a new device with a models-only login.
        const workspace = await available(signal, requireHistory).catch(() => {
          signal.throwIfAborted()
          return available(signal, requireHistory).catch(() => false)
        })
        signal.throwIfAborted()
        if (!workspace && (upgrade || this.profile?.workspace)) {
          problem = 'Chat sync is unavailable. Your current sign-in is unchanged.'
          throw Error(problem)
        }
        // Renew an existing wallet permission only through the same consent page.
        if (upgrade) wallet = this.profile?.canPurchase === true
        session = await this.login(this.open, signal, { switchAccount, wallet, ...(workspace && { workspace }) })
        signal.throwIfAborted()
        this.update('syncing')
      } else {
        let refresh
        try {
          refresh = this.store.read()
          this.needsSignIn = false
        } catch (e) {
          if (!(e instanceof ExpiredSession)) {
            this.needsSignIn = true
            problem = unavailable
          }
          throw e
        }
        session = await refreshSession(refresh, signal)
        signal.throwIfAborted()
        // Commit rotation before requesting the account, even if that request fails.
        try {
          if (session.refresh_token !== refresh) this.store.save(session.refresh_token)
          else if (this.store.migrate) {
            // Migrate only after a permitted read. Keep a working legacy login
            // if macOS cannot save a replacement.
            try {
              this.store.save(refresh, true)
            } catch {}
          }
        } catch (error) {
          this.needsSignIn = true
          problem = unavailable
          throw error
        }
      }
      const result = await syncPurchases(this.vault, session.access_token, signal, this.canApply, {
        validate: (profile) => {
          if (
            upgrade &&
            (owner !== profile.accountId || owner !== profile.workspace || (requireHistory && !profile.historySync))
          ) {
            problem = 'Approve sync for your current OpenKey account. Your sign-in is unchanged.'
            throw Error(problem)
          }
          if (browser && this.profile?.workspace && !profile.workspace) {
            problem = 'Chat sync was not approved. Your current sign-in is unchanged.'
            throw Error(problem)
          }
        },
        commit: (save) => {
          if (!replacing) return save()
          // Stage the replacement in Keychain before touching the active models.
          // Do not retire the old grant until both stores have accepted the new login.
          const previous = this.vault.keys
          try {
            this.store.save(session.refresh_token, true, save)
          } catch (error) {
            if (this.vault.keys !== previous) this.vault.save(previous)
            throw error
          }
        },
      })
      if (browser && !result.profile?.workspace && result.profile?.accountId)
        result.warning ||= 'Models connected. Chat sync is off. Choose Enable sync in Settings → Account to reconnect.'
      if (browser && !replacing) {
        try {
          this.store.save(session.refresh_token, true)
        } catch {
          this.store.clear()
          result.warning = unsaved
        }
      }
      this.needsSignIn = false
      this.setProfile(result.profile, session.access_token)
      this.lastSync = Date.now()
      this.update(
        'ready',
        result.warning ||
          (result.unavailable ? 'Some purchases are unavailable. Check your OpenKey purchases.' : '')
      )
      return result
    } catch (error) {
      if (this.controller.signal.aborted) {
        if (this.state !== 'idle') this.update(this.profile ? 'ready' : 'idle', this.needsSignIn ? unavailable : undefined)
        throw Error('Sync cancelled.')
      }
      if (!browser && this.needsSignIn && !(error instanceof ExpiredSession)) {
        // A blocked Keychain read requires reconnection. Pause access without
        // revoking the saved session in case storage becomes available again.
        this.workspace.disconnect()
        this.setProfile()
      }
      if (error instanceof ExpiredSession && !browser) {
        this.setProfile()
        this.store.clear()
        this.needsSignIn = true
        problem = error.message
      }
      // The first failed read can also happen during manual Sync. Retry once
      // through the browser, never for automatic refresh or a network error.
      if (this.needsSignIn && interactive && !browser && !signal.aborted)
        return this.run(true, true, signal)
      problem ||= signal.aborted
        ? 'Sync timed out. Try again.'
        : 'Couldn’t sync models. Your saved models are unchanged. Try again.'
      this.update('error', problem)
      throw Error(problem)
    }
  }
}
module.exports = { SessionStore, AccountSync }
