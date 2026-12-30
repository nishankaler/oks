import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, CheckCircle2, Wallet, X } from 'lucide-react'
import { balance, openOnWeb, OpenKeyMark, walletUrl } from '../keys'
import { call, Link, Spinner } from '../ui'
import { amountError, maximumCents, parseCents } from '../../main/wallet.cjs'
import { isAbliteratedModel, marketplaceAccess } from './model-access'
import { CompanyMark } from './market-controls'
import { modelLabel } from './pricing'
import { ModelSummary } from './model-specs'

const errors = {
  balance: 'Your available credit changed. Review the updated balance.',
  terms: 'OpenKey updated its terms. Review them before trying again.',
  denied: 'Wallet access was denied. Check your membership and account status.',
  expired: 'Your session expired. Sign in again.',
  unavailable: 'This model or amount is no longer available.',
  paused: 'New OpenKey™ purchases are paused. Try again later.',
  starter: 'No supplier fits this price limit. Choose a different starting model or try again later.',
}

export function WalletPurchase({ model, account, close, useModel, notice }) {
  const ref = useRef(null)
  const [phase, setPhase] = useState('')
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [amount, edit] = useState(null)
  const [payAsYouGo, setPayAsYouGo] = useState(false)
  const [slippageBps, setTolerance] = useState(500)
  const { profile } = account
  const available = profile?.walletCents
  const value = amount ?? (Math.min(2000, available || 2000) / 100).toFixed(2)
  const cents = parseCents(value)
  const problem = amountError(cents, profile)
  const connected = account.saved && profile?.canPurchase && profile.policyVersion
  const access = isAbliteratedModel(model) ? marketplaceAccess(account) : true
  const busy = !!phase || ['signin', 'syncing'].includes(account.state)
  const topUp = () => openOnWeb(walletUrl, notice)
  const name = modelLabel(model)

  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])

  function dismiss() {
    if (phase === 'buy') return
    if (phase === 'connect') call('cancelSignIn').catch(() => {})
    close()
  }

  async function connect() {
    setPhase('connect')
    setError('')
    try {
      const sync = await call('signIn', false, true)
      if (!sync.profile?.canPurchase || !sync.profile.policyVersion || sync.warning)
        setError(sync.warning || 'Wallet purchases are unavailable. Try connecting again later.')
      edit(null)
    } catch (e) {
      setError(e.message)
      // Restore the previous read-only profile if the browser login was cancelled.
      call('refreshAccount').catch(() => {})
    } finally {
      setPhase('')
    }
  }

  async function buy() {
    if (busy || problem || !connected || !access) return
    setPhase('buy')
    setError('')
    try {
      const purchase = await call('purchaseModel', {
        modelId: model.id,
        amountCents: cents,
        lastSync: account.lastSync,
        ...(payAsYouGo ? { payAsYouGo, slippageBps } : {}),
      })
      if (errors[purchase.status]) setError(errors[purchase.status])
      else if (purchase.status !== 'cancelled') setResult({ ...purchase, cents })
    } catch (e) {
      setError(e.message)
    } finally {
      setPhase('')
    }
  }

  const choose = (value) => {
    edit(value)
    setError('')
  }
  return (
    <dialog
      ref={ref}
      className="walletPurchase"
      aria-labelledby="walletModel"
      onCancel={(event) => {
        event.preventDefault()
        dismiss()
      }}
    >
      <div className="row">
        <CompanyMark name={model.brand} modelId={model.id} />
        <h2 className="grow" id="walletModel">
          {name}
        </h2>
        <button
          className="icon-button"
          aria-label="Close purchase"
          disabled={phase === 'buy'}
          onClick={dismiss}
        >
          <X />
        </button>
      </div>
      <p>
        {payAsYouGo ? 'OpenKey™ · Starting model' : 'New prepaid key · Automatic routing'}
        <ModelSummary model={model} />
      </p>
      {available != null && (
        <div className="row walletSummary">
          <Wallet />
          <span className="grow">OpenKey wallet</span>
          <strong>{balance(available)}</strong>
        </div>
      )}
      {result ? (
        <section role="status">
          {result.status === 'ready' ? (
            <>
              <h3 className="row">
                <CheckCircle2 /> Your key is ready
              </h3>
              <p>
                {balance(result.cents)}{' '}
                {payAsYouGo
                  ? 'is shared across your eligible chat models.'
                  : 'of prepaid credit is available for ' + name + '.'}
              </p>
              <button className="button primary" onClick={() => useModel(result.key)}>
                Use in chat
              </button>
            </>
          ) : (
            <>
              <h3>{result.status === 'received' ? 'Purchase received' : 'Checking your purchase'}</h3>
              <p>
                {result.status === 'received'
                  ? 'Your key is still being prepared.'
                  : 'Studio couldn’t confirm the result.'}{' '}
                Sync models again or check your purchases before buying another key.
              </p>
              <Link url="https://openkey.site/console/keys">View OpenKey purchases ↗</Link>
            </>
          )}
        </section>
      ) : phase === 'buy' ? (
        <p role="status" className="row">
          <Spinner /> Confirming purchase and syncing your key…
        </p>
      ) : busy ? (
        <p role="status" className="row">
          <Spinner />
          {phase === 'connect' ? 'Allow wallet purchases in your browser.' : 'Syncing your wallet…'}
        </p>
      ) : access === null ? (
        <p>Return to Marketplace and verify your membership before buying this model.</p>
      ) : !access ? (
        <p>This model requires Pro or higher.</p>
      ) : available === 0 ? (
        <section>
          <p>Add credit to your OpenKey wallet to buy this model.</p>
          <button className="button primary" onClick={topUp}>
            Top up on web <ArrowUpRight />
          </button>
        </section>
      ) : !connected ? (
        <section>
          <p>
            Allow Studio to spend wallet credit on model keys. You’ll review and confirm each purchase here.
          </p>
          <button className="button primary" onClick={connect}>
            {!account.saved && <OpenKeyMark />}
            {account.saved ? 'Connect wallet' : 'Sign in with OpenKey'} <ArrowUpRight />
          </button>
        </section>
      ) : available == null ? (
        <section>
          <p>Wallet balance unavailable.</p>
          <button
            className="button"
            onClick={() => call('refreshAccount').catch((e) => setError(e.message))}
          >
            Refresh balance
          </button>
        </section>
      ) : (
        <>
          {model.type === 'Text' && (
            <div className="walletKeyType">
              <label className="row">
                <span className="grow">Key type</span>
                <select
                  value={payAsYouGo ? 'payg' : 'fixed'}
                  onChange={(event) => {
                    setPayAsYouGo(event.target.value === 'payg')
                    setError('')
                  }}
                >
                  <option value="fixed">This model only</option>
                  <option value="payg">OpenKey™</option>
                </select>
              </label>
              {payAsYouGo && (
                <>
                  <label className="row">
                    <span className="grow">Price tolerance</span>
                    <select
                      value={slippageBps}
                      onChange={(event) => {
                        setTolerance(Number(event.target.value))
                        setError('')
                      }}
                    >
                      {[0, 500, 1000, 2000].map((n) => (
                        <option key={n} value={n}>
                          {n / 100}%
                        </option>
                      ))}
                    </select>
                  </label>
                  <small>
                    Eligible models share one balance. Each model’s rates are capped at its first-use prices
                    plus {slippageBps / 100}%.
                  </small>
                </>
              )}
            </div>
          )}
          <label htmlFor="walletAmount">{payAsYouGo ? 'Shared credit (USD)' : 'Model credit (USD)'}</label>
          <div className="row walletAmount">
            <span>$</span>
            <input
              id="walletAmount"
              inputMode="decimal"
              value={value}
              maxLength={7}
              onFocus={(e) => e.target.select()}
              onChange={(e) => choose(e.target.value)}
            />
            {available <= maximumCents && (
              <button className="link" onClick={() => choose((available / 100).toFixed(2))}>
                Use all
              </button>
            )}
          </div>
          <div className="walletPresets">
            {[5, 10, 20, 50].map((dollars) => (
              <button
                className="button"
                key={dollars}
                aria-pressed={cents === dollars * 100}
                onClick={() => choose(dollars.toFixed(2))}
              >
                ${dollars}
              </button>
            ))}
          </div>
          {problem ? (
            <p role="status">
              {problem}{' '}
              {cents > available && (
                <button className="link" onClick={topUp}>
                  Top up on web ↗
                </button>
              )}
            </p>
          ) : (
            <div className="row">
              <span className="grow">Wallet after purchase</span>
              <strong>{balance(available - cents)}</strong>
            </div>
          )}
          <p>
            By confirming, you agree to OpenKey’s{' '}
            <Link url="https://openkey.site/terms/">Terms of Service</Link>.
          </p>
          <button className="button primary" disabled={!!problem} onClick={buy}>
            {problem ? 'Review purchase' : 'Review purchase · ' + balance(cents)}
          </button>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </dialog>
  )
}
