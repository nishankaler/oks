import { useEffect, useState } from 'react'
import { ArrowUpRight, Check, ChevronDown, CircleAlert, LoaderCircle, Square } from 'lucide-react'
import { call } from './ui'
import { elapsed, runError, setupMessage, setupUrl, statusLabel } from './cloud-computer-utils.mjs'
import './cloud-computer.css'

export function CloudComputer({ project, openChat, signIn, notice }) {
  const [runs, setRuns] = useState([])
  const [details, setDetails] = useState({ name: '', repo: '', setup: true })
  const [prompt, setPrompt] = useState('')
  const [followUps, setFollowUps] = useState({})
  const [busy, setBusy] = useState(false)
  const [setupProgress, setSetupProgress] = useState('')
  const [needsGitHubSignIn, setNeedsGitHubSignIn] = useState(false)
  useEffect(() => {
    let alive = true
    const refresh = () => call('codexCloudRuns').then((rows) => alive && setRuns(rows)).catch(() => {})
    const stop = window.studio.listen(({ method, params }) => {
      if (method === 'codexCloud/changed') {
        setRuns((rows) => {
          const next = rows.filter((run) => run.id !== params.run.id)
          return [params.run, ...next].sort((a, b) => b.started - a.started)
        })
        if (params.run.status === 'completed' && params.run.projectId === project?.id)
          setDetails((value) => ({ ...value, ready: true }))
      }
      if (method === 'codexCloud/setup' && params.projectId === project?.id)
        setSetupProgress(params.message)
    })
    refresh()
    call('codexCloudProject', project?.id)
      .then((value) => alive && setDetails(value))
      .catch(() => {})
    return () => {
      alive = false
      stop()
    }
  }, [project?.id])

  async function setup(projectId = project?.id) {
    if (!projectId || busy) return
    setBusy(true)
    try {
      const result = await call('codexCloudSetup', projectId)
      if (result?.signIn) {
        setNeedsGitHubSignIn(true)
        return
      }
      setNeedsGitHubSignIn(false)
      if (projectId === project?.id)
        setDetails(await call('codexCloudProject', projectId))
      await call('openCodexCloudUrl', setupUrl)
    } catch (error) {
      notice(error.message, true)
    } finally {
      setBusy(false)
      setSetupProgress('')
    }
  }

  async function start(event) {
    event.preventDefault()
    if (!prompt.trim() || busy) return
    setBusy(true)
    try {
      await call('codexCloudStart', prompt.trim(), '', project?.id)
      setPrompt('')
    } catch (error) {
      notice(error.message, true)
    } finally {
      setBusy(false)
    }
  }
  async function followUp(run) {
    const value = (followUps[run.id] || '').trim()
    if (!value || busy) return
    setBusy(true)
    try {
      await call('codexCloudFollowUp', run.id, value)
      setFollowUps((rows) => ({ ...rows, [run.id]: '' }))
    } catch (error) {
      notice(error.message, true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="cloudComputerPage">
      <header>
        <h1>Cloud computer</h1>
        <p>
          Runs on Codex with your ChatGPT plan.
          {details.ready && <span className="cloudReady">Ready</span>}
        </p>
      </header>
      {details.setup ? (
        <section className="cloudSetup">
          <CircleAlert />
          <div>
            <strong>Set up this project for a cloud computer</strong>
            <p>{setupMessage}</p>
            <button className="link" onClick={() => call('openCodexCloudUrl', setupUrl)}>
              Open Codex environments <ArrowUpRight />
            </button>
            <button className="button primary" disabled={busy} onClick={() => setup()}>
              {busy ? <LoaderCircle /> : <Check />} Set up
            </button>
            {needsGitHubSignIn && (
              <button className="button" onClick={() => signIn?.()}>Sign in to GitHub</button>
            )}
            {setupProgress && <small>{setupProgress}</small>}
          </div>
        </section>
      ) : (
        <form className="cloudTask" onSubmit={start}>
          <label htmlFor="cloud-prompt">Describe a coding task for {details.repo || details.name}</label>
          <textarea
            id="cloud-prompt"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="Describe a coding task…"
            rows={3}
          />
          <div className="row">
            <small className="grow">Cloud computer can work while this Mac is busy or asleep.</small>
            <button className="button primary" disabled={busy || !prompt.trim()}>
              {busy ? <LoaderCircle /> : <Check />} Start task
            </button>
          </div>
        </form>
      )}
      {!details.setup && needsGitHubSignIn && (
        <section className="cloudSetup">
          <CircleAlert />
          <div>
            <p>Sign in to GitHub to create a private repository for this project.</p>
            <button className="button" onClick={() => signIn?.()}>Sign in to GitHub</button>
          </div>
        </section>
      )}
      <section className="cloudRuns" aria-label="Cloud computer runs">
        <h2>Runs</h2>
        {!runs.length ? (
          <p className="empty">No cloud computer runs yet.</p>
        ) : (
          runs.map((run) => {
            const error = runError(run.error)
            return (
              <article className="cloudRun" key={run.id}>
                <div className="row">
                  <strong className="grow">{run.prompt || 'Cloud computer task'}</strong>
                  <span className={'cloudStatus ' + run.status}>{statusLabel(run.status)}</span>
                </div>
                <small>{[run.repo, run.project, elapsed(run)].filter(Boolean).join(' · ')}</small>
                {run.currentStep && <p className="cloudCurrent">{run.currentStep}</p>}
                {!!run.steps?.length && (
                  <div className="cloudSteps">
                    {run.steps.slice(-3).map((step, index) => <small key={run.id + '-' + index}>{step}</small>)}
                    {run.steps.length > 3 && (
                      <details>
                        <summary><ChevronDown /> Show all steps</summary>
                        {run.steps.slice(0, -3).map((step, index) => <small key={run.id + '-old-' + index}>{step}</small>)}
                      </details>
                    )}
                  </div>
                )}
                {run.finalText && <p className="cloudFinal">{run.finalText}</p>}
                {error.text && (
                  <p className="cloudError">
                    {error.text}
                    {error.setup && (
                      <>
                        <button className="link" onClick={() => call('openCodexCloudUrl', setupUrl)}>
                          Open Codex environments <ArrowUpRight />
                        </button>
                        <button className="button" disabled={busy} onClick={() => setup(run.projectId)}>
                          {busy ? <LoaderCircle /> : <Check />} Set up
                        </button>
                      </>
                    )}
                  </p>
                )}
                <div className="row cloudActions">
                  {(run.status === 'running' || run.status === 'stopping') && (
                    <button className="button" onClick={() => call('codexCloudStop', run.id)}><Square /> Stop</button>
                  )}
                  {run.chatId && <button className="button" onClick={() => openChat(run.chatId)}>Open chat</button>}
                  {run.threadId && (
                    <div className="cloudFollow grow">
                      <input
                        aria-label="Follow-up task"
                        placeholder="Ask a follow-up…"
                        value={followUps[run.id] || ''}
                        onChange={(event) => setFollowUps((rows) => ({ ...rows, [run.id]: event.target.value }))}
                      />
                      <button className="button" disabled={busy || !(followUps[run.id] || '').trim()} onClick={() => followUp(run)}>
                        Continue
                      </button>
                    </div>
                  )}
                </div>
              </article>
            )
          })
        )}
      </section>
    </main>
  )
}
