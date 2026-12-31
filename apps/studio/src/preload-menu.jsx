import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronLeft, ChevronRight, FileText, X } from 'lucide-react'
import { chatEffortNames } from '../main/shared/effort.cjs'
import { elapsed } from './chat-activity'
import { requestUsage } from './request-usage.mjs'
import { call } from './ui'
import './preload-menu.css'

const states = {
  idle: 'Waiting for a draft',
  scanning: 'Searching locally…',
  ready: 'Ready',
  filtered: 'Skipped by privacy filter',
  changed: 'Files changed',
  'no-match': 'No matching files',
  error: 'Search unavailable',
}
const outcomes = {
  hit: 'Hit',
  'on-send': 'Recovered at Send',
  timeout: 'Miss · Search timed out',
  filtered: 'Skipped by privacy filter',
  changed: 'Miss · Files changed',
  'no-match': 'No matching files',
  error: 'Miss · Search failed',
  ineligible: 'Skipped · Ineligible request',
  skipped: 'Skipped',
}

function time(ms) {
  if (ms == null) return 'Not recorded'
  if (ms < 1000) return Math.round(ms) + ' ms'
  return ms < 60000 ? (ms / 1000).toFixed(3) + ' s' : elapsed(ms)
}

function DraftAge({ since }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(timer)
  }, [])
  return (
    <span className="preloadReady">Started early · {(Math.max(0, now - since) / 1000).toFixed(1)} s</span>
  )
}

function DraftFiles({ message, draft, early }) {
  const [status, setStatus] = useState()
  const text = draft.trim()
  useEffect(() => {
    if (!text) return
    const { project, model, id } = message
    let closed = false
    let timer
    const read = async () => {
      clearTimeout(timer)
      const result = await call('preemptive', 'status', { project, model, id, text }).catch(() => null)
      if (closed) return
      setStatus(result || { state: 'idle' })
      // Refresh only while this popover is mounted. A background file
      // change can invalidate a formerly ready selection.
      timer = setTimeout(read, result?.state === 'scanning' ? 250 : 3000)
    }
    read()
    window.addEventListener('focus', read)
    document.addEventListener('studio:lockchange', read)
    return () => {
      closed = true
      clearTimeout(timer)
      window.removeEventListener('focus', read)
      document.removeEventListener('studio:lockchange', read)
    }
  }, [text, message.project, message.model, message.id])
  const state = text ? status?.state || 'scanning' : 'idle'
  const files = text && status?.files
  return (
    <section>
      {text && (
        <div className="row">
          <strong className="grow">Draft generation</strong>
          {early ? (
            <DraftAge since={early} />
          ) : (
            <span>{state === 'ready' ? 'Prepared locally' : 'Waiting for Send'}</span>
          )}
        </div>
      )}
      <div className="row">
        <strong className="grow">Local files</strong>
        <span aria-live="polite" className={state === 'ready' ? 'preloadReady' : undefined}>
          {files?.length && state === 'scanning' ? 'Refreshing…' : states[state]}
        </span>
      </div>
      {status?.snippets > 0 && text && (
        <div className="row">
          <span className="grow">{status.partial ? 'Partial context' : 'Local context'}</span>
          <span>
            {status.snippets} {status.snippets === 1 ? 'excerpt' : 'excerpts'} ·{' '}
            {status.characters.toLocaleString()} chars
          </span>
        </div>
      )}
      {files &&
        files.map((file) => (
          <div key={file} className="row preloadFile">
            <FileText />
            <span title={file}>{file}</span>
          </div>
        ))}
    </section>
  )
}

function generation(turn) {
  const stats = turn.performance
  if (stats.startedEarly == null) return 'Not recorded'
  if (!stats.startedEarly) return 'Started at Send'
  if (stats.reusedEarly) return 'Started early · Reused'
  return turn.busy ? 'Started early' : 'Started early · Not reused'
}

function savingsNote(stats) {
  if (!stats.reusedEarly) return 'Only reused responses count toward savings.'
  if (stats.earlyTimingSource === 'provider-log')
    return 'Recovered from provider logs. Savings count model work before Studio recorded the request.'
  if (stats.provider !== 'chatgpt')
    return 'Counts time before Send up to the response headers. Streaming time is excluded.'
  return 'Counts work before Send, excluding time the finished reply sat waiting.'
}

function Requests({ session }) {
  const [index, select] = useState(0)
  const requests = session.items
    .filter((item) => item.type === 'userMessage' && !item.steer && item.turn && !item.turn.local)
    .map((item) => item.turn)
    .reverse()
  if (session.busy) requests.unshift(session)
  const turn = requests[index] || requests[0]
  if (!turn)
    return (
      <p>
        After Send, you’ll see whether Studio reused the response, plus token counts and estimated cost.
      </p>
    )
  const stats = turn.performance
  const { rate, usd } = requestUsage(turn)
  const outcome = outcomes[stats?.preloadStatus] || (stats?.preloaded ? 'Hit' : 'No excerpts recorded')
  return (
    <section>
      <div className="row">
        <strong className="grow">
          {turn.busy
            ? 'Current request'
            : !index
              ? 'Last request'
              : 'Request ' + (requests.length - index) + ' of ' + requests.length}
        </strong>
        {turn.duration != null && <span>After Send · {time(turn.duration)}</span>}
        {requests.length > 1 && (
          <>
            <button
              type="button"
              aria-label="Older request"
              disabled={index >= requests.length - 1}
              onClick={() => select(index + 1)}
            >
              <ChevronLeft />
            </button>
            <button
              type="button"
              aria-label="Newer request"
              disabled={!index}
              onClick={() => select(index - 1)}
            >
              <ChevronRight />
            </button>
          </>
        )}
      </div>
      {stats && (
        <>
          <p>
            {[stats.model, chatEffortNames[stats.effort], stats.fast ? 'Fast' : 'Standard']
              .filter(Boolean)
              .join(' · ')}
          </p>
          <dl>
            <dt>Generation</dt>
            <dd className={stats.reusedEarly ? 'preloadReady' : undefined}>{generation(turn)}</dd>
            <dt>Head start</dt>
            <dd>{time(stats.earlyLeadMs)}</dd>
            <dt>Est. wait saved</dt>
            <dd className={stats.earlySavedMs > 0 ? 'preloadReady' : undefined}>
              {time(stats.earlySavedMs)}
            </dd>
            <dt>File preload</dt>
            <dd className={stats.preloaded ? 'preloadReady' : undefined}>
              {outcome}
              {stats.preloadFiles > 0 &&
                ' · ' + stats.preloadFiles + (stats.preloadFiles === 1 ? ' file' : ' files')}
            </dd>
            <dt>Model calls / batches</dt>
            <dd>
              {stats.calls} / {stats.batches}
            </dd>
            {stats.staggered > 0 && (
              <>
                <dt>Checks run in sequence</dt>
                <dd>{stats.staggered}</dd>
              </>
            )}
            {stats.repairs > 0 && (
              <>
                <dt>Response retries</dt>
                <dd>{stats.repairs}</dd>
              </>
            )}
            {stats.reusedChars > 0 && (
              <>
                <dt>Repeated history reused</dt>
                <dd>{stats.reusedChars.toLocaleString()} chars</dd>
              </>
            )}
            {stats.omittedChars > 0 && (
              <>
                <dt>Preview text omitted</dt>
                <dd>{stats.omittedChars.toLocaleString()} chars</dd>
              </>
            )}
          </dl>
          {stats.earlyLeadMs > 0 && <p>{savingsNote(stats)}</p>}
        </>
      )}
      {rate == null ? (
        <p>{turn.busy ? 'Waiting for token counts…' : 'No cache data available.'}</p>
      ) : (
        <>
          <div className="row">
            <strong className="grow">Input cache hit rate</strong>
            <strong>{(rate * 100).toFixed(1)}%</strong>
          </div>
          <div className="preloadBar">
            <div style={{ width: rate * 100 + '%' }} />
          </div>
          <dl>
            <dt>Cached input</dt>
            <dd>{turn.cached.toLocaleString()}</dd>
            <dt>Uncached input</dt>
            <dd>{(turn.input - turn.cached).toLocaleString()}</dd>
            <dt>Output</dt>
            <dd>{turn.output?.toLocaleString() ?? '—'}</dd>
            <dt>Total tokens</dt>
            <dd>{turn.tokens?.toLocaleString() ?? '—'}</dd>
          </dl>
          <div className="row">
            <strong className="grow">Estimated cost{turn.busy ? ' so far' : ''}</strong>
            <strong>
              {usd == null ? 'Unavailable' : usd < 0.0001 ? '<$0.0001' : '$' + usd.toFixed(4)}
            </strong>
          </div>
          {usd != null && <p>USD at OpenAI API rates. Your plan may differ.</p>}
        </>
      )}
    </section>
  )
}

export function PreloadMenu({ enabled, disabled, change, message, draft, early, session }) {
  const id = useId()
  const [open, show] = useState(false)
  return (
    <>
      <button
        type="button"
        className="preloadButton"
        title={enabled ? 'Preload diagnostics' : 'Preload project files with Qwen'}
        aria-pressed={enabled}
        aria-haspopup={enabled ? 'dialog' : undefined}
        popoverTarget={enabled ? id : undefined}
        disabled={disabled}
        onClick={enabled ? undefined : () => change(true)}
      >
        <span>{enabled ? 'Preload on' : 'Preload files'}</span>
        {enabled && <ChevronDown />}
      </button>
      {createPortal(
        <div
          id={id}
          popover="auto"
          className="preloadPanel"
          role="dialog"
          aria-label="Preload diagnostics"
          onToggle={(event) => show(event.newState === 'open')}
        >
          <div className="row preloadTitle">
            <strong className="grow">Preload diagnostics</strong>
            <button
              type="button"
              popoverTarget={id}
              popoverTargetAction="hide"
              aria-label="Close diagnostics"
            >
              <X />
            </button>
          </div>
          {open && enabled && (
            <>
              <DraftFiles message={message} draft={draft} early={early} />
              <Requests session={session} />
              <button
                type="button"
                className="preloadOff"
                popoverTarget={id}
                popoverTargetAction="hide"
                onClick={() => change(false)}
              >
                Turn off preload for this project
              </button>
            </>
          )}
        </div>,
        document.body
      )}
    </>
  )
}
