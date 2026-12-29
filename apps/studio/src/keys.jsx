import { ModelInfo } from './model-specs'
import { useState, useEffect } from 'react'
import {
  UserRoundCog,
  LogIn,
  LogOut,
  RefreshCw,
  LockKeyholeOpen,
  ArrowUpRight,
  Store,
  Wallet,
} from 'lucide-react'
import { MembershipBadge } from './membership-badge'
import './account.css'
import { ChatGPTPanel } from './chatgpt-account'
import { ClaudePanel } from './claude-account'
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
  return status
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
    notice(error.message)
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

function Profile({ account, syncing, notice }) {
  const { profile } = account
  const plan = profile?.membership
  const pending = syncing && !profile
  const connected = (account.saved && !account.needsSignIn) || !!profile
  const status = !connected
    ? 'Sign in to view your membership'
    : pending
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
          <small>{connected ? 'Available balance · USD' : 'Sign in to view your balance'}</small>
        </div>
        {connected && (
          <strong className="accountBalance">{pending ? '…' : balance(profile?.walletCents)}</strong>
        )}
        <button className="button" onClick={() => openOnWeb(walletUrl, notice)}>
          Top up on web <ArrowUpRight />
        </button>
      </div>
    </section>
  )
}
export function KeyDialog({ close, done, switchAccount, browse }) {
  const account = useAccount()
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
        if (data.synced && !data.unavailable && !data.warning) close()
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
  return (
    <Modal title="OpenKey Studio" close={close}>
      {error ? (
        <p className="error">{error}</p>
      ) : report ? (
        <>
          <p>
            {report.synced ? 'Connected ' + report.synced + ' models.' : 'No available models were synced.'}
          </p>
          {report.warning && <p className="error">{report.warning}</p>}
          {report.unavailable > 0 && (
            <p>{report.unavailable} unavailable. Check your purchases on OpenKey and try syncing again.</p>
          )}
          <Link url="https://openkey.site/console/keys">View OpenKey purchases ↗</Link>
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
        <button className="button" onClick={close}>
          {error || report ? 'Close' : 'Cancel'}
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
      notice(e.message)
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

export function Keys({ keys: models, updateKeys, addKey, notice, browse, useAccountModel, modal, project }) {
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
      notice(e.message)
    } finally {
      setUnlocking(null)
    }
  }
  const account = useAccount(models)
  const keys = models.filter((key) => !key.base)
  const shared = Map.groupBy(
    keys.filter((key) => key.payAsYouGo),
    (key) => key.allocation
  )
  const syncing = account.state === 'syncing' || account.state === 'signin'
  return (
    <>
      <ChatGPTPanel onChoose={useAccountModel} />
      <ClaudePanel ready={!!project && !project.noFolder} onChoose={() => modal('claude')} />
      <h3>Details</h3>
      <div className="row entry syncRow">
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
                : 'Sign in to sync models automatically on this Mac.')}
          </small>
        </div>
        <button className="button" disabled={syncing} onClick={() => addKey(account.needsSignIn)}>
          {syncing ? (
            <>
              <Spinner /> Syncing…
            </>
          ) : account.needsSignIn ? (
            <>
              <LogIn />
              Reconnect OpenKey
            </>
          ) : account.saved ? (
            <>
              <RefreshCw />
              Sync models
            </>
          ) : (
            <>
              <LogIn />
              Sign in to OpenKey
            </>
          )}
        </button>
      </div>
      <Profile account={account} syncing={syncing} notice={notice} />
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
      {(account.saved || account.hasKeys) && (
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
                  .catch((e) => notice(e.message))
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
