import { ModelInfo, modelSummary } from './model-specs'
import { useEffect, useState } from 'react'
import { RefreshCw, LogOut, ArrowUpRight } from 'lucide-react'
import { ModelIcon } from './model-icon'
import { call, Link, Spinner } from './ui'
import { modelLabel } from '../main/model-label.cjs'
import { version } from '../package.json'
import './chatgpt-account.css'

function useChatGPT(attempt) {
  const [account, set] = useState(null)
  useEffect(() => {
    let initial = true
    const stop = window.studio.listen(({ method, params }) => {
      if (method !== 'chatgpt/status') return
      initial = false
      set(params)
    })
    call('chatGPTStatus')
      .then((data) => {
        if (initial) set(data)
      })
      .catch(() => {
        if (initial) set({ unavailable: true })
      })
    return () => {
      initial = false
      stop()
    }
  }, [attempt])
  return account
}
function duration(minutes, index) {
  if (!minutes) return index ? 'Secondary limit' : 'Primary limit'
  if (minutes === 10080) return 'Weekly'
  if (minutes === 1440) return 'Daily'
  if (minutes % 1440 === 0) return minutes / 1440 + ' days'
  if (minutes % 60 === 0) return minutes / 60 + (minutes === 60 ? ' hour' : ' hours')
  return minutes + (minutes === 1 ? ' minute' : ' minutes')
}
function Windows({ group }) {
  return (
    <div className="planLimits">
      <strong>{group.name}</strong>
      <div className="planWindows">
        {group.windows.map(({ minutes, remaining, resetsAt }, i) => {
          const title = duration(minutes, i)
          return (
            <div key={i}>
              <div className="row">
                <span className="grow">{title}</span>
                <b>{remaining.toLocaleString(undefined, { maximumFractionDigits: 1 })}% left</b>
              </div>
              <progress
                aria-label={group.name + ' · ' + title + ' remaining'}
                max="100"
                value={remaining}
              />
              <small>
                {resetsAt ? (
                  <>
                    Resets{' '}
                    <time dateTime={new Date(resetsAt).toISOString()}>
                      {new Date(resetsAt).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </time>
                  </>
                ) : (
                  'Reset time unavailable'
                )}
              </small>
            </div>
          )
        })}
      </div>
    </div>
  )
}
const progress = {
  downloading: 'Downloading Codex…',
  connecting: 'Checking Codex…',
  browser: 'Finish in your browser',
  verifying: 'Verifying account…',
  loadingModels: 'Loading models…',
  refreshing: 'Updating usage…',
  disconnecting: 'Signing out…',
}
export function ChatGPTPanel({
  usageOnly = false,
  detectedOnly = false,
  onChoose,
  compact = false,
  expanded = false,
  onToggle,
  onExpand,
}) {
  const [attempt, retry] = useState(0)
  const account = useChatGPT(attempt)
  const [cloudEnabled, setCloudEnabled] = useState(true)
  const [selected, pick] = useState('')
  const [error, fail] = useState('')
  const [pending, request] = useState('')
  const [showInstall, setShowInstall] = useState(false)
  const connected = account?.connected
  useEffect(() => {
    if (usageOnly) return
    let alive = true
    const stop = window.studio.listen(({ method, params }) => {
      if (method === 'codexCloud/settings') setCloudEnabled(params.enabled !== false)
    })
    call('codexCloudEnabled')
      .then((value) => alive && setCloudEnabled(value !== false))
      .catch(() => {})
    return () => {
      alive = false
      stop()
    }
  }, [usageOnly])
  async function enableCloud(value) {
    setCloudEnabled(value)
    try {
      await call('setCodexCloudEnabled', value)
    } catch {
      setCloudEnabled(!value)
    }
  }
  async function run(method, ...args) {
    fail('')
    request(method)
    try {
      await call(method, ...args)
    } catch (e) {
      fail(e.message)
    } finally {
      request('')
    }
  }
  const canReuse = account?.installed && account.canDiscover && !account.enabled
  if ((usageOnly || detectedOnly) && !connected && !canReuse && !account?.enabled) return null
  if (!account) {
    if (compact)
      return (
        <section className="accountProvider" aria-label="ChatGPT account">
          <div className="accountProviderRow">
            <ModelIcon model="gpt" />
            <div className="accountIdentity">
              <strong>ChatGPT</strong>
              <small>Checking connection…</small>
            </div>
            <button className="button" disabled>
              <Spinner />
            </button>
          </div>
        </section>
      )
    return (
      <div role="status">
        <Spinner /> Checking ChatGPT…
      </div>
    )
  }
  if (account.unavailable) {
    if (compact)
      return (
        <section className="accountProvider" aria-label="ChatGPT account">
          <div className="accountProviderRow">
            <ModelIcon model="gpt" />
            <div className="accountIdentity">
              <strong>ChatGPT</strong>
              <small>Couldn’t check the connection.</small>
            </div>
            <button className="button" onClick={() => retry(attempt + 1)}>
              Retry
            </button>
          </div>
        </section>
      )
    return (
      <section className="gptPanel" aria-label="ChatGPT account">
        <p className="gptAlert" role="alert">
          Couldn’t check the ChatGPT connection.
        </p>
        <button className="button" onClick={() => retry(attempt + 1)}>
          Retry
        </button>
      </section>
    )
  }
  const {
    state,
    plan,
    email,
    workspace,
    installed,
    downloadSize,
    models,
    limits,
    summary,
    message,
    updated,
    sessionOnly,
    local,
    offerSession,
  } = account
  const busy = !!pending || !!progress[state]
  const choice = models.find((m) => m.id === selected) || models[0]
  if (compact) {
    const status = connected
      ? local
        ? 'Using your Codex sign-in'
        : ['Signed in', plan].filter(Boolean).join(' · ')
      : busy
        ? progress[state] || 'Updating…'
        : error || message || (installed ? 'Codex available · Not connected' : 'Not connected')
    const action = busy ? (
      <div className="row gptBusy" role="status">
        <Spinner />
        {progress[state] || 'Updating…'}
      </div>
    ) : connected ? (
      <button className="button" onClick={onToggle}>
        Manage
      </button>
    ) : canReuse ? (
      <button
        className="button gptLocal"
        onClick={() => {
          onExpand()
          run('connectChatGPT', 'local')
        }}
      >
        Sign in
      </button>
    ) : !installed && showInstall ? (
      <button className="button" onClick={() => retry(attempt + 1)}>
        <RefreshCw /> Check again
      </button>
    ) : (
      <button
        className="button gptSignIn"
        onClick={() => {
          onExpand()
          if (installed || downloadSize) run('connectChatGPT')
          else setShowInstall(true)
        }}
      >
        Sign in
      </button>
    )
    return (
      <section className="accountProvider" aria-label="ChatGPT account">
        <div className="accountProviderRow">
          <ModelIcon model="gpt" />
          <button
            className="accountIdentity"
            aria-label={(expanded ? 'Collapse' : 'Expand') + ' ChatGPT details'}
            aria-expanded={expanded}
            onClick={onToggle}
          >
            <strong>ChatGPT</strong>
            <small title={status}>{status}</small>
          </button>
          {action}
        </div>
        {expanded && (
          <div className="accountProviderDetails">
            {connected && (
              <button className="button gptRefresh" onClick={() => run('refreshChatGPT')}>
                <RefreshCw /> Refresh
              </button>
            )}
            <ChatGPTPanel onChoose={onChoose} />
            {local && (
              <button className="link" onClick={() => run('setProviderSignIn', 'codex', false)}>
                Use a separate Studio sign-in
              </button>
            )}
            {!connected && !busy && (
              <small className="accountDetailStatus">
                Sign in with ChatGPT to see available models and plan usage.
              </small>
            )}
            {!installed && !downloadSize && showInstall && (
              <small>
                <Link url="https://developers.openai.com/codex/cli/">
                  Install Codex CLI <ArrowUpRight />
                </Link>{' '}
                to sign in with your ChatGPT plan, then choose Check again.
              </small>
            )}
          </div>
        )}
      </section>
    )
  }
  const signOut = (
    <button
      className="button gptSignOut"
      aria-label={local ? 'Disconnect Codex from Studio' : 'Sign out of ChatGPT'}
      disabled={busy}
      onClick={() => run('disconnectChatGPT')}
    >
      <LogOut />
      {local ? 'Disconnect' : 'Sign out'}
    </button>
  )
  return (
    <section className="gptPanel" aria-label={usageOnly ? 'ChatGPT usage' : 'ChatGPT account'}>
      <div className="row gptTop">
        <ModelIcon model="gpt" />
        <div className="grow">
          <strong>ChatGPT{plan ? ' · ' + plan : ''}</strong>
          {connected && !usageOnly && (
            <small>
              {[local && 'Connected through Codex', email, workspace].filter(Boolean).join(' · ') ||
                'Connected'}
            </small>
          )}
          {usageOnly && connected && <small>Account usage across Codex</small>}
          {!connected && !busy && <small>Use your ChatGPT plan’s Codex allowance.</small>}
        </div>
        {busy ? (
          <div className="row gptBusy" role="status">
            <Spinner />
            {local && state === 'disconnecting' ? 'Disconnecting…' : progress[state] || 'Updating…'}
            {state === 'downloading' && ' ' + account.progress + '%'}
            {['downloading', 'browser', 'verifying'].includes(state) && (
              <button
                className="button"
                onClick={() => call('cancelChatGPT').catch((e) => fail(e.message))}
              >
                Cancel
              </button>
            )}
          </div>
        ) : connected ? (
          <button className="button gptRefresh" onClick={() => run('refreshChatGPT')}>
            <RefreshCw />
            Refresh
          </button>
        ) : canReuse ? (
          <button className="button gptLocal" onClick={() => run('connectChatGPT', 'local')}>
            Use Codex sign-in
          </button>
        ) : !installed && showInstall ? (
          <button className="button" onClick={() => retry(attempt + 1)}>
            <RefreshCw /> Check again
          </button>
        ) : (
          <button
            className="button gptSignIn"
            onClick={() => (installed || downloadSize ? run('connectChatGPT') : setShowInstall(true))}
          >
            Connect ChatGPT
          </button>
        )}
      </div>
      {!usageOnly && canReuse && !connected && !busy && (
        <button className="link" onClick={() => run('connectChatGPT')}>
          Sign in to ChatGPT separately
        </button>
      )}
      {!usageOnly && (connected || message || error) && (
        <small className="gptNote">
          Studio {version}
          {account.codexVersion && ' · Codex ' + account.codexVersion}
        </small>
      )}
      {!usageOnly && !connected && !installed && !!downloadSize && (
        <small className="gptNote">
          Studio downloads OpenAI’s official Codex component first ({Math.round(downloadSize / 1e6)} MB),
          then opens your browser. You don’t need to install Codex.
        </small>
      )}
      {!connected && !installed && !downloadSize && showInstall && (
        <small>
          <Link url="https://developers.openai.com/codex/cli/">
            Install Codex CLI <ArrowUpRight />
          </Link>{' '}
          to sign in with your ChatGPT plan, then choose Check again.
        </small>
      )}
      {!usageOnly && sessionOnly && (
        <small className="gptNote">
          Session only. Quitting Studio signs you out. ChatGPT apps need a saved sign-in.
        </small>
      )}
      {!connected && installed && busy && !sessionOnly && !local && (
        <small className="gptNote">
          Studio uses a separate Codex profile and saves this sign-in in your Mac Keychain.
        </small>
      )}
      {(error || message) && (
        <p className="gptAlert" role="alert">
          {error || message}
        </p>
      )}
      {!usageOnly && installed && !busy && !connected && offerSession && (
        <details open={!!(error || message)}>
          <summary>Sign in without saving to Keychain</summary>
          <div className="row gptActions">
            <small className="grow">
              Use ChatGPT until Studio quits. ChatGPT apps require a saved login.
            </small>
            <button className="button gptSession" onClick={() => run('connectChatGPT', 'session')}>
              Sign in for this session
            </button>
          </div>
        </details>
      )}
      {connected && (
        <>
          {!!limits.length && <Windows group={limits[0]} />}
          {limits.length > 1 && (
            <details>
              <summary>Other limits ({limits.length - 1})</summary>
              {limits.slice(1).map((group) => (
                <Windows key={group.id} group={group} />
              ))}
            </details>
          )}
          {!limits.length && !busy && (
            <small>ChatGPT hasn’t reported usage limits. Refresh to check again.</small>
          )}
          {summary && (
            <div className="gptSummary">
              {summary.lifetime != null && (
                <span>
                  <b>{summary.lifetime.toLocaleString()}</b> lifetime tokens
                </span>
              )}
              {summary.peak != null && (
                <span>
                  <b>{summary.peak.toLocaleString()}</b> peak daily tokens
                </span>
              )}
            </div>
          )}
          {updated && (
            <small>
              Updated {new Date(updated).toLocaleString(undefined, { hour: 'numeric', minute: '2-digit' })}{' '}
              · Account-wide usage
            </small>
          )}
          {!usageOnly && connected && <CodexCloudEnvironment />}
          {!usageOnly && connected && (
            <label className="row entry">
              <span className="grow">
                <strong>Let chats and bots use the cloud computer</strong>
                <small>Uses your ChatGPT plan for GitHub projects.</small>
              </span>
              <input
                type="checkbox"
                aria-label="Let chats and bots use the cloud computer"
                checked={cloudEnabled}
                onChange={(event) => enableCloud(event.target.checked)}
              />
            </label>
          )}
          {!usageOnly && choice && onChoose && (
            <div>
              <div className="row gptPick">
                <select aria-label="ChatGPT model" value={choice.id} onChange={(e) => pick(e.target.value)}>
                  {models.map((row) => (
                    <option key={row.id} value={row.id}>
                      {modelLabel(row.model)} · {modelSummary(row)}
                    </option>
                  ))}
                </select>
                <button
                  className="button primary gptChoose"
                  disabled={busy && state !== 'refreshing'}
                  onClick={() => onChoose(choice.id)}
                >
                  Use in chat
                </button>
              </div>
              <ModelInfo key={choice.id} model={choice} caption="Model specifications" />
            </div>
          )}
        </>
      )}
      {!usageOnly && (account.enabled || connected) && (
        <div className="row gptActions">
          <small className="grow">
            ChatGPT models use your plan’s Codex limits and applicable credits. Messages, attachments and
            approved tool results go to OpenAI. {local && 'ChatGPT apps require a separate Studio sign-in.'}
          </small>
          {signOut}
        </div>
      )}
    </section>
  )
}

function CodexCloudEnvironment() {
  const [value, setValue] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    call('codexCloudEnvironment')
      .then((saved) => alive && setValue(saved || ''))
      .catch((e) => alive && setError(e.message))
    return () => {
      alive = false
    }
  }, [])
  async function save() {
    setPending(true)
    setError('')
    try {
      const saved = await call('setCodexCloudEnvironment', value.trim())
      setValue(saved || '')
    } catch (e) {
      setError(e.message)
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="gptCloudEnvironment">
      <label>
        <strong>Cloud computer environment</strong>
        <input
          aria-label="Cloud computer environment"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Optional · use the project’s GitHub repository"
          maxLength={128}
        />
      </label>
      <small>Tasks run in OpenAI's cloud on your GitHub repo and use your ChatGPT plan.</small>
      {error && <small className="gptAlert" role="alert">{error}</small>}
      <button className="button" disabled={pending} onClick={save}>
        {pending ? 'Saving…' : 'Save environment'}
      </button>
    </div>
  )
}
