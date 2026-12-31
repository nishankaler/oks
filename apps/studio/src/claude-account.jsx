import { useEffect, useState } from 'react'
import { ArrowUpRight, LogOut } from 'lucide-react'
import { ModelIcon } from './model-icon'
import { call, Link, Spinner } from './ui'
import './chatgpt-account.css'

export function ClaudePanel({ ready, onChoose, compact = false, expanded = false, onToggle, onExpand }) {
  const [account, set] = useState(null)
  const [error, fail] = useState('')
  const [pending, request] = useState(false)
  useEffect(() => {
    const check = () =>
      call('claudeStatus')
        .then(set)
        .catch((e) => fail(e.message))
    const stop = window.studio.listen(({ method, params }) => {
      if (method === 'claude/status') set(params)
    })
    check()
    window.addEventListener('focus', check)
    return () => {
      window.removeEventListener('focus', check)
      stop()
    }
  }, [])
  async function run(method, ...args) {
    fail('')
    request(true)
    try {
      const status = await call(method, ...args)
      if (status) set(status)
    } catch (e) {
      fail(e.message)
    } finally {
      request(false)
    }
  }
  const downloading = account?.state === 'downloading'
  const signingIn = account?.state === 'browser'
  const busy = pending || signingIn || downloading
  const available = account?.installed || !!account?.downloadSize
  const message = error || account?.message
  if (compact) {
    const status = !account
      ? 'Checking Claude Code…'
      : account.connected
        ? account.usingSharedSignIn
          ? 'Using your Claude Code sign-in'
          : 'Signed in · ' + (account.plan || 'Claude plan')
        : busy
          ? 'Updating…'
          : available
            ? message || 'Not connected'
            : message || 'Not installed'
    const action = !account ? (
      <button className="button" disabled>
        <Spinner />
      </button>
    ) : busy ? (
      <div className="row gptBusy" role="status">
        <Spinner />
        {downloading ? 'Downloading Claude Code…' : signingIn ? 'Finish in your browser' : 'Updating…'}
      </div>
    ) : account?.connected ? (
      <button className="button" onClick={onToggle}>
        Manage
      </button>
    ) : available ? (
      <button
        className="button claudePlanSignIn"
        onClick={() => {
          onExpand()
          run('connectClaude')
        }}
      >
        Sign in
      </button>
    ) : (
      <Link url="https://code.claude.com/docs/en/setup">
        Install
        <ArrowUpRight />
      </Link>
    )
    return (
      <section className="accountProvider" aria-label="Claude plan">
        <div className="accountProviderRow">
          <ModelIcon model="claude" />
          <button
            className="accountIdentity"
            aria-label={(expanded ? 'Collapse' : 'Expand') + ' Claude plan details'}
            aria-expanded={expanded}
            onClick={onToggle}
          >
            <strong>Claude plan</strong>
            <small title={status}>{status}</small>
          </button>
          {action}
        </div>
        {expanded && (
          <div className="accountProviderDetails">
            {message && (
              <p className="gptAlert" role="alert">
                {message}
              </p>
            )}
            <ClaudePanel ready={ready} onChoose={onChoose} />
            {!account?.connected && !message && (
              <small className="accountDetailStatus">
                Sign in to use your Claude plan through Claude Code.
              </small>
            )}
            {account && (
              <button
                className="link"
                disabled={busy}
                onClick={() => run('setProviderSignIn', 'claude', !account.usingSharedSignIn)}
              >
                {account.usingSharedSignIn
                  ? 'Use a separate Studio sign-in'
                  : 'Use your Claude Code sign-in'}
              </button>
            )}
          </div>
        )}
      </section>
    )
  }
  return (
    <section className="gptPanel" aria-label="Claude account">
      <div className="row gptTop">
        <ModelIcon model="claude" />
        <div className="grow">
          <strong>Claude{account?.plan ? ' · ' + account.plan : ''}</strong>
          <small>
            {account?.connected
              ? [account.email, account.organization].filter(Boolean).join(' · ') || 'Connected'
              : 'Use your Claude plan through Claude Code.'}
          </small>
        </div>
        {busy || (!account && !error) ? (
          <div className="row gptBusy" role="status">
            <Spinner />
            {downloading
              ? `Downloading Claude Code… ${account.progress}%`
              : signingIn
                ? 'Finish in your browser'
                : pending
                  ? 'Updating…'
                  : 'Checking Claude Code…'}
            {(signingIn || downloading) && (
              <button className="button" onClick={() => call('cancelClaude').catch((e) => fail(e.message))}>
                Cancel
              </button>
            )}
          </div>
        ) : account?.connected ? (
          <button className="button primary gptChoose" disabled={!ready} onClick={onChoose}>
            Ask Claude Code
          </button>
        ) : available ? (
          <button className="button" onClick={() => run('connectClaude')}>
            Sign in to Claude Code
          </button>
        ) : (
          <Link url="https://code.claude.com/docs/en/setup">
            Install Claude Code <ArrowUpRight />
          </Link>
        )}
      </div>
      {message && (
        <p className="gptAlert" role="alert">
          {message}
        </p>
      )}
      {available && !account.connected && (
        <div className="row gptActions">
          <small className="grow">
            {account.installed
              ? 'Claude Code opens your browser to sign in and keeps the sign-in itself.'
              : `Studio downloads Anthropic’s official Claude Code first (${Math.round(account.downloadSize / 1e6)} MB), which then opens your browser to sign in. Anthropic’s terms apply.`}
          </small>
          <button className="button" disabled={busy} onClick={() => run('connectClaude', 'console')}>
            Use API billing instead
          </button>
        </div>
      )}
      {account?.connected && (
        <div className="row gptActions">
          <small className="grow">
            {ready
              ? 'Claude Code can read files in your open project.'
              : 'Open a project to ask Claude Code.'}{' '}
            {account.usingSharedSignIn
              ? 'This sign-in is shared with your terminal.'
              : 'This sign-in is separate from Claude Code in your terminal.'}
          </small>
          {account.usingSharedSignIn ? (
            <button
              className="button"
              disabled={busy}
              onClick={() => run('setProviderSignIn', 'claude', false)}
            >
              Use a separate Studio sign-in
            </button>
          ) : (
            <button className="button" disabled={busy} onClick={() => run('disconnectClaude')}>
              <LogOut />
              Sign out
            </button>
          )}
        </div>
      )}
    </section>
  )
}
