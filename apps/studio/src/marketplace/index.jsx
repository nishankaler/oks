// Adapted from OpenKey's marketplace (b235e77). Web links leave Studio through
// the system browser. All catalog requests go through fixed, read-only IPC.
import { useEffect, useState } from 'react'
import { LogIn, RefreshCw, Wallet, ArrowUpRight } from 'lucide-react'
import { balance, openOnWeb, PlanLabel, useAccount, walletUrl } from '../keys'
import { useStored } from '../studio'
import { call, Spinner } from '../ui'
import { marketplaceAccess } from './model-access'
import Marketplace from './marketplace'
import { ModelDetails } from './details'
import { WalletPurchase } from './wallet-purchase'
import { useMarketPrices } from './pricing'
import './studio-market.css'

function marketHelp(account, access, syncing) {
  if (account.needsSignIn) return 'Reconnect your OpenKey account to verify your membership.'
  if (account.state === 'error') return account.message
  if (access === null) {
    if (syncing || !account.state) return 'Checking membership…'
    return 'OpenKey couldn’t verify model access. Sync models to try again.'
  }
  return 'Buy prepaid model keys with your OpenKey wallet. Top up on the web.'
}

export function ModelMarketplace({ keys, useModel, addKey, notice }) {
  const account = useAccount()
  const syncing = account.state === 'syncing' || account.state === 'signin'
  const profile = account.profile
  const access = marketplaceAccess(account)
  const [purchase, buyModel] = useState(null)
  const [favorite, save] = useStored('marketFavorites', [])
  // The main process skips signed-out sessions, active chats and in-flight syncs.
  useEffect(() => {
    call('refreshAccount').catch(() => {}) // Errors arrive via account/status.
  }, [])
  useEffect(() => {
    if (!account.saved || syncing || purchase || account.needsSignIn) return
    function refresh() {
      if (!account.lastSync || Date.now() - account.lastSync > 30000) call('refreshAccount').catch(() => {})
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [account, syncing, purchase])
  const connected = new Map()
  for (const key of keys) {
    if (key.base) continue
    if (!connected.has(key.model)) connected.set(key.model, [])
    connected.get(key.model).push(key)
  }
  const actions = {
    connected,
    favorite,
    toggleFavorite: (id) =>
      save((list) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id])),
    buyModel,
    useModel,
    copy: (id) =>
      navigator.clipboard.writeText(id).then(
        () => notice('Model ID copied.'),
        () => notice('Couldn’t copy the model ID.')
      ),
    hasMaxAccess: access,
    hasMembership: !!profile?.membership,
  }
  return (
    <div className="scroll studioMarket">
      <div className="marketContent">
        <div className="row marketHeader">
          <h1 className="grow">Marketplace</h1>
          <PlanLabel plan={profile?.membership} />
          {profile?.walletCents != null && (
            <button className="button" title="Top up on web" onClick={() => openOnWeb(walletUrl, notice)}>
              <Wallet /> {balance(profile.walletCents)} <ArrowUpRight />
            </button>
          )}
          <button className="button" disabled={syncing} onClick={() => addKey(account.needsSignIn)}>
            {syncing ? (
              <>
                <Spinner /> Syncing…
              </>
            ) : account.needsSignIn ? (
              <>
                <LogIn /> Reconnect OpenKey
              </>
            ) : account.saved ? (
              <>
                <RefreshCw /> Sync models
              </>
            ) : (
              <>
                <LogIn /> Sign in to OpenKey
              </>
            )}
          </button>
        </div>
        <p className="marketHelp" role="status">
          {marketHelp(account, access, syncing)}
        </p>
        {account.state && <Browser key={profile?.atCost ? 'cost' : 'standard'} actions={actions} />}
        {purchase && (
          <WalletPurchase
            model={purchase}
            account={account}
            close={() => buyModel(null)}
            useModel={useModel}
            notice={notice}
          />
        )}
      </div>
    </div>
  )
}

function Browser({ actions }) {
  const catalog = useMarketPrices()
  const [id, select] = useState(null)
  const model = id && catalog.models.find((m) => m.id === id)
  return (
    <>
      <Marketplace catalog={catalog} {...actions} openModel={(m) => select(m.id)} />
      {model && (
        <ModelDetails
          key={id}
          model={model}
          actions={actions}
          quote={catalog.quotes[id]}
          metrics={catalog.metrics[id]}
          unverified={catalog.unverified}
          close={() => select(null)}
        />
      )}
    </>
  )
}
