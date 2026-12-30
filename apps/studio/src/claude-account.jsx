import { useEffect, useState } from 'react'
import { ArrowUpRight, LogOut } from 'lucide-react'
import { ModelIcon } from './model-icon'
import { call, Link, Spinner } from './ui'
import './chatgpt-account.css'

export function ClaudePanel({ ready, onChoose }) {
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
  async function run(method) {
    fail('')
    request(true)
    try {
      const status = await call(method)
      if (status) set(status)
    } catch (e) {
      fail(e.message)
    } finally {
      request(false)
    }
  }
  const signingIn = account?.state === 'browser'
  const busy = pending || signingIn
  const message = error || account?.message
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
            {signingIn ? 'Finish in your browser' : pending ? 'Updating…' : 'Checking Claude Code…'}
            {signingIn && (
              <button className="button" onClick={() => call('cancelClaude').catch((e) => fail(e.message))}>
                Cancel
              </button>
            )}
          </div>
        ) : account?.connected ? (
          <button className="button primary gptChoose" disabled={!ready} onClick={onChoose}>
            Ask Claude Code
          </button>
        ) : account?.installed ? (
          <button className="button" onClick={() => run('connectClaude')}>
            Sign in with Claude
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
      {account?.connected && (
        <div className="row gptActions">
          <small className="grow">
            {ready
              ? 'Claude Code can read files in your open project.'
              : 'Open a project to ask Claude Code.'}{' '}
            This sign-in is shared with your terminal.
          </small>
          <button className="button" disabled={busy} onClick={() => run('disconnectClaude')}>
            <LogOut />
            Sign out
          </button>
        </div>
      )}
    </section>
  )
}
