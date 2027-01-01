import { ModelInfo } from './model-specs'
import { useState, useEffect } from 'react'
import { UserRoundCog, LogOut, RefreshCw, LockKeyholeOpen, ArrowUpRight, Store, Wallet } from 'lucide-react'
import { MembershipBadge } from './membership-badge'
import './account.css'
import { AccountConnections } from './account-connections'
import { ModelIcon } from './model-icon'
import { call, Icon, Modal, Link, Spinner } from './ui'
import { modelLabel } from '../main/model-label.cjs'
export function useAccount(keys) {
  const [status, setStatus] = useState({})
  useEffect(() => {
    let current = true
    const stop = window.studio.listen((event) => {
      if (event.method === 'account/status') {
        current = false
        setStatus(event.params)
      }
    })
    call('accountStatus')
      .then((value) => {
        if (current) setStatus(value)
      })
      .catch(() => {})
    return () => {
      current = false
      stop()
    }
  }, [keys])
  return {
    ...status,
    connected: !status.needsSignIn && !!(status.saved || status.profile),
    syncing: status.state === 'syncing' || status.state === 'signin',
  }
}

export function OpenKeyMark() {
  return <span className="openKeyMark" aria-hidden="true" />
}

export function OpenKeyAction({ account, onClick }) {
  if (!account.state) return null
  if (account.syncing)
    return (
      <button className="button" disabled>
        <Spinner /> {account.state === 'signin' ? 'Signing in…' : 'Syncing…'}
      </button>
    )
  if (account.connected)
    return (
      <button className="button" onClick={() => onClick(false)}>
        <RefreshCw /> Sync models
      </button>
    )
  return (
    <button
      type="button"
      className="button primary openKeySignIn"
      onClick={() => onClick(account.needsSignIn)}
    >
      <OpenKeyMark />
      {account.needsSignIn ? 'Reconnect OpenKey' : 'Sign in with OpenKey'}
    </button>
  )
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
export function balance(cents) {
  return cents == null ? 'Unavailable' : usd.format(cents / 100)
}

// Return from a web top-up or model page without starting another browser login.
export function openOnWeb(url, notice) {
  window.addEventListener('focus', syncOnReturn, { once: true })
  call('external', url).catch((error) => {
    window.removeEventListener('focus', syncOnReturn)
    notice(error.message, true)
  })
}
function syncOnReturn() {
  call('refreshAccount').catch(() => {}) // The account section reports sync errors.
}

export const walletUrl = 'https://openkey.site/wallet/fund'

export function PlanLabel({ plan }) {
  if (!plan) return null
  return (
    <span className="row planLabel">
      <MembershipBadge tier={plan.id} />
      {plan.id[0].toUpperCase() + plan.id.slice(1)} membership
    </span>
  )
}

function Profile({ account, syncing, notice, updateKeys }) {
  const { profile } = account
  const identified = profile?.accountId || profile?.workspace
  const [upgrading, setUpgrading] = useState(false)
  async function enableSync() {
    setUpgrading(true)
    try {
      const result = await call('signIn', false, false, true)
      updateKeys(result.keys)
      notice('Account sync is on.')
    } catch (error) {
      if (!error.message.includes('cancelled')) notice(error.message, true)
    } finally {
      setUpgrading(false)
    }
  }
  const plan = profile?.membership
  const pending = syncing && !profile
  const status = pending
    ? 'Checking membership…'
    : plan === undefined
      ? 'Membership unavailable'
      : plan === null
        ? 'No active membership'
        : 'Active'
  const renewal =
    plan?.renewalAt &&
    new Date(plan.renewalAt).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
  const notes = [
    status,
    plan?.interval && (plan.interval === 'year' ? 'Annual' : 'Monthly'),
    plan?.creditCents != null && balance(plan.creditCents) + ' monthly credit',
    renewal && (plan.status === 'canceling' ? 'Ends ' : 'Renews ') + renewal,
  ]
  return (
    <section className="listing accountProfile" aria-label="OpenKey profile">
      {profile && (
        <div className="entry row">
          <div className="grow">
            <strong>Account sync</strong>
            <small>
              {upgrading
                ? 'Approve sync in your browser.'
                : profile.historySync
                  ? 'Account chats and bots sync automatically across your devices.'
                  : profile.workspace
                    ? 'Account chats and bots sync automatically. Approve sync for earlier account history.'
                    : identified
                      ? 'Sync account chats and bots across your devices. Local files and tools stay private.'
                      : 'Sync models to verify your current account before enabling chat sync.'}
            </small>
          </div>
          {upgrading ? (
            <button className="button" onClick={() => call('cancelSignIn').catch(() => {})}>
              Cancel
            </button>
          ) : (
            identified &&
            !profile.historySync && (
              <button className="button" disabled={syncing} onClick={enableSync}>
                {profile.workspace ? 'Update sync' : 'Enable sync'}
              </button>
            )
          )}
        </div>
      )}
      <div className="entry row">
        <div className="grow">
          <strong>Membership</strong>
          <small>{notes.filter(Boolean).join(' · ')}</small>
        </div>
        <PlanLabel plan={plan} />
      </div>
      <div className="entry row">
        <div className="grow">
          <strong>OpenKey wallet</strong>
          <small>Available balance · USD</small>
        </div>
        <strong className="accountBalance">{pending ? '…' : balance(profile?.walletCents)}</strong>
        <button className="button" onClick={() => openOnWeb(walletUrl, notice)}>
          Top up on web <ArrowUpRight />
        </button>
      </div>
    </section>
  )
}
export function KeyDialog({ account, close, done, switchAccount, browse, returnToAccount, children }) {
  const signingIn = !account.connected && !switchAccount
  const [offerConnections] = useState(
    () => signingIn && !returnToAccount && localStorage.getItem('studio.setup') !== 'signed-in'
  )
  const [error, fail] = useState(''),
    [report, result] = useState(null)
  useEffect(() => {
    let active = true
    let pending = true
    call('signIn', switchAccount).then(
      (data) => {
        pending = false
        if (!active) return
        done(data.keys)
        if (
          !offerConnections &&
          (signingIn || returnToAccount || data.synced) &&
          !data.unavailable &&
          !data.warning
        )
          close(true)
        else result(data)
      },
      (e) => {
        pending = false
        if (active) fail(e.message)
      }
    )
    return () => {
      active = false
      if (pending) call('cancelSignIn').catch(() => {})
    }
  }, [])
  const dismiss = () => close(!!report)
  return (
    <Modal title={report && offerConnections ? 'Signed in with OpenKey' : 'OpenKey Studio'} close={dismiss}>
      {error ? (
        <p className="error">{error}</p>
      ) : report ? (
        <>
          {(!offerConnections || report.synced > 0) && (
            <p>
              {report.synced
                ? 'Synced ' + report.synced + ' OpenKey ' + (report.synced === 1 ? 'model.' : 'models.')
                : 'No available models were synced.'}
            </p>
          )}
          {report.warning && <p className="error">{report.warning}</p>}
          {report.unavailable > 0 && (
            <p>{report.unavailable} unavailable. Check your purchases on OpenKey and try syncing again.</p>
          )}
          {offerConnections ? (
            children
          ) : (
            <Link url="https://openkey.site/console/keys">View OpenKey purchases ↗</Link>
          )}
        </>
      ) : (
        <>
          <p className="row">
            <Spinner />{' '}
            {account.state === 'signin' ? 'Finish signing in through your browser.' : 'Syncing models…'}
          </p>
          {account.state === 'signin' && (
            <small>
              OpenKey uses your signed-in browser account. Otherwise, sign in with Google, GitHub or email.
              Allow the browser to open OpenKey Studio to finish.
            </small>
          )}
        </>
      )}
      <div className="row footer">
        {report && !report.synced && browse && (
          <button
            className="button"
            onClick={() => {
              close()
              browse()
            }}
          >
            <Store /> Get more models
          </button>
        )}
        <button className={report && offerConnections ? 'button primary' : 'button'} onClick={dismiss}>
          {report && offerConnections ? 'Done' : error || report ? 'Close' : 'Cancel'}
        </button>
      </div>
    </Modal>
  )
}
function PrepaidBalance({ models, useAccountModel, notice, sync, syncing }) {
  const [credit, setCredit] = useState(null)
  const [reading, setReading] = useState(false)
  const first = models[0]
  async function check() {
    setReading(true)
    try {
      setCredit(await call('paygBalance', first.id))
    } catch (e) {
      setCredit(null)
      notice(e.message, true)
    } finally {
      setReading(false)
    }
  }
  const amount = (micros) => (micros > 0 && micros < 10000 ? '<$0.01' : usd.format(micros / 1000000))
  return (
    <div className="row entry paygKey">
      <Wallet size={18} />
      <div className="grow">
        <strong>{first.label}</strong>
        <small role="status">
          {credit ? amount(credit.remaining) + ' left of ' + amount(credit.total) : 'One balance'} ·{' '}
          {models.length} {models.length === 1 ? 'model' : 'models'}
        </small>
      </div>
      {first.needsSync ? (
        <button className="button" disabled={syncing} onClick={sync}>
          Sync
        </button>
      ) : (
        <>
          <button className="button" onClick={check} disabled={reading || syncing}>
            {reading ? <Spinner /> : credit ? <RefreshCw size={14} /> : null}
            {credit ? 'Refresh' : 'Check balance'}
          </button>
          <select
            aria-label={'Use a model from ' + first.label}
            value=""
            onChange={(event) => useAccountModel(event.target.value)}
          >
            <option value="" disabled>
              Use in chat
            </option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {modelLabel(m.model)}
              </option>
            ))}
          </select>
        </>
      )}
    </div>
  )
}

export function Keys({
  account,
  keys: models,
  updateKeys,
  addKey,
  notice,
  browse,
  useAccountModel,
  modal,
  project,
}) {
  const [unlocking, setUnlocking] = useState(null)
  async function unlock(id) {
    if (unlocking) return
    setUnlocking(id)
    try {
      await call('unlockModel', id)
      notice(
        id.startsWith('cli-') ? 'OpenKey CLI connection verified.' : 'Model unlocked for this session.'
      )
    } catch (e) {
      notice(e.message, true)
    } finally {
      setUnlocking(null)
    }
  }
  const keys = models.filter((key) => !key.base)
  const shared = Map.groupBy(
    keys.filter((key) => key.payAsYouGo),
    (key) => key.allocation
  )
  const syncing = account.syncing
  return (
    <>
      <div className="row entry syncRow">
        {account.connected && <OpenKeyMark />}
        <div className="grow">
          <strong>OpenKey account</strong>
          <small>
            {account.message ||
              (account.saved
                ? 'Syncs automatically on launch' +
                  (account.lastSync
                    ? ' · Last synced ' +
                      new Date(account.lastSync).toLocaleTimeString([], {
                        hour: 'numeric',
                        minute: '2-digit',
                      })
                    : '')
                : 'Sign in to sync models, account chats and bots across your devices.')}
          </small>
        </div>
        <OpenKeyAction account={account} onClick={addKey} />
      </div>
      {account.connected && <Profile account={account} syncing={syncing} notice={notice} updateKeys={updateKeys} />}
      <AccountConnections
        openKey={account.connected}
        claudeReady={!!project && !project.noFolder}
        openClaude={() => modal('claude')}
        keys={models}
        updateKeys={updateKeys}
        onChoose={useAccountModel}
      />
      <div className="row settingsHeading accountHeading">
        <h3 className="grow">OpenKey models</h3>
        <button className="button" onClick={browse}>
          <Store />
          Get more models
        </button>
      </div>
      <div className="listing accountModels">
        {[...shared].map(([id, group]) => (
          <PrepaidBalance
            key={id}
            models={group}
            useAccountModel={useAccountModel}
            notice={notice}
            sync={() => addKey(account.needsSignIn)}
            syncing={syncing}
          />
        ))}
        {keys.length ? (
          keys
            .filter((k) => !k.payAsYouGo)
            .map((k) => (
              <div className="entry row" key={k.id}>
                <ModelIcon model={k.model} />
                <div className="grow">
                  <strong>{modelLabel(k.model)}</strong>
                  <ModelInfo model={k} />
                </div>
                <small>{k.label}</small>
                {k.cli ? (
                  <button className="button" disabled={!!unlocking} onClick={() => unlock(k.id)}>
                    {unlocking === k.id ? 'Checking…' : 'Test connection'}
                  </button>
                ) : k.needsSync ? (
                  <button className="button" disabled={syncing} onClick={() => addKey(account.needsSignIn)}>
                    {account.needsSignIn ? 'Reconnect' : 'Sync'}
                  </button>
                ) : k.configured ? (
                  <small title="Uses OPENKEY_API_KEY for this model">Connected automatically</small>
                ) : (
                  <Icon title="Unlock model" disabled={!!unlocking} onClick={() => unlock(k.id)}>
                    {unlocking === k.id ? <Spinner /> : <LockKeyholeOpen />}
                  </Icon>
                )}
              </div>
            ))
        ) : (
          <p className="sub">
            {account.needsSignIn
              ? 'Reconnect to check your available models.'
              : account.saved
                ? 'No available prepaid models on this account.'
                : 'Sign in through your browser to sync your available prepaid models.'}
          </p>
        )}
      </div>
      {(account.connected || account.saved || account.hasKeys) && (
        <>
          <h3>Session</h3>
          <div className="row entry">
            <strong className="grow">This Mac</strong>
            {account.saved && !account.needsSignIn && (
              <button
                className="button"
                title="Switch OpenKey account"
                disabled={syncing}
                onClick={() => addKey(true)}
              >
                <UserRoundCog /> Switch account
              </button>
            )}
            <button
              className="button"
              title="Sign out"
              disabled={syncing}
              onClick={() =>
                call('signOut')
                  .then(updateKeys)
                  .catch((e) => notice(e.message, true))
              }
            >
              <LogOut /> Sign out
            </button>
          </div>
        </>
      )}
    </>
  )
}
