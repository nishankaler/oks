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
export function ChatGPTPanel({ usageOnly = false, onChoose }) {
  const [attempt, retry] = useState(0)
  const account = useChatGPT(attempt)
  const [selected, pick] = useState('')
  const [error, fail] = useState('')
  const [pending, request] = useState('')
  const connected = account?.connected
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
  if (usageOnly && !connected) return null
  if (!account)
    return (
      <div role="status">
        <Spinner /> Checking ChatGPT…
      </div>
    )
  if (account.unavailable)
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
    enabled,
    sessionOnly,
    offerSession,
  } = account
  const busy = !!pending || !!progress[state]
  const choice = models.find((m) => m.id === selected) || models[0]
  return (
    <section className="gptPanel" aria-label={usageOnly ? 'ChatGPT usage' : 'ChatGPT account'}>
      <div className="row gptTop">
        <ModelIcon model="gpt" />
        <div className="grow">
          <strong>ChatGPT{plan ? ' · ' + plan : ''}</strong>
          {connected && !usageOnly && (
            <small>{[email, workspace].filter(Boolean).join(' · ') || 'Connected'}</small>
          )}
          {usageOnly && <small>Account usage across Codex</small>}
          {!connected && !busy && <small>Use the Codex allowance included in your ChatGPT plan.</small>}
        </div>
        {busy ? (
          <div className="row gptBusy" role="status">
            <Spinner />
            {progress[state] || 'Updating…'}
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
        ) : installed || downloadSize ? (
          <button className="button gptSignIn" onClick={() => run('connectChatGPT')}>
            Sign in with ChatGPT
          </button>
        ) : (
          <Link url="https://developers.openai.com/codex/cli/">
            Install Codex CLI <ArrowUpRight />
          </Link>
        )}
      </div>
      {!usageOnly && (
        <small className="gptNote">
          Studio {version}
          {account.codexVersion && ' · Codex ' + account.codexVersion}
        </small>
      )}
      {!usageOnly && sessionOnly ? (
        <small className="gptNote">
          Session only. Quitting Studio signs you out. ChatGPT apps need a saved sign-in.
        </small>
      ) : (
        !usageOnly &&
        !connected && (
          <small className="gptNote">
            {installed
              ? 'Sign in through your browser. Studio uses a separate Codex profile and saves this sign-in in your Mac Keychain.'
              : downloadSize
                ? `Studio downloads OpenAI’s official Codex component first (${Math.round(downloadSize / 1e6)} MB), then opens your browser to sign in. You don’t need to install Codex.`
                : 'Install or update the official Codex CLI, then reopen Account. Studio checks the standard Codex and Homebrew locations.'}
          </small>
        )
      )}
      {(error || message) && (
        <p className="gptAlert" role="alert">
          {error || message}
        </p>
      )}
      {!usageOnly && installed && !busy && !connected && offerSession && (
        <div className="row gptActions">
          <small className="grow">
            Skip Keychain and use ChatGPT until Studio quits. ChatGPT apps require a saved login.
          </small>
          <button className="button gptSession" onClick={() => run('connectChatGPT', 'session')}>
            Sign in for this session
          </button>
        </div>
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
      {!usageOnly && (enabled || (sessionOnly && connected)) && (
        <div className="row gptActions">
          <small className="grow">
            ChatGPT models use your plan’s Codex limits and applicable credits. Messages, attachments and
            approved tool results go to OpenAI.
          </small>
          <button className="button gptSignOut" disabled={busy} onClick={() => run('disconnectChatGPT')}>
            <LogOut />
            Sign out
          </button>
        </div>
      )}
    </section>
  )
}
