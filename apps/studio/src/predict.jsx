import { useEffect, useState, useSyncExternalStore } from 'react'
import { Cpu, LockKeyhole } from 'lucide-react'
import { call, Spinner } from './ui'
import { SwitchRow } from './studio'
import './predict.css'

let preferences = { enabled: false }
const listeners = new Set()
function update(prefs) {
  preferences = prefs
  for (const fn of listeners) fn()
}
function subscribe(fn) {
  listeners.add(fn)
  if (listeners.size === 1) {
    const off = window.studio.listen((event) => {
      if (event.method === 'predict/settings') update(event.params)
    })
    subscribe.stop = off
    call('predict', 'status')
      .then((s) => update(s.prefs))
      .catch(() => {})
  }
  return () => {
    listeners.delete(fn)
    if (!listeners.size) subscribe.stop?.()
  }
}
export function usePredictPrefs() {
  return useSyncExternalStore(subscribe, () => preferences)
}
export function runLocal(task, input, channel = 'chat') {
  return call('predict', 'run', channel, task, input)
}
export function cancelLocal(channel) {
  return call('predict', 'cancel', channel).catch(() => {})
}

const sections = [
  [
    'Suggestions',
    [
      [
        'predict',
        'Next prompt',
        'Suggest a follow-up for an unresolved issue. Tab inserts it for review. Escape dismisses it.',
      ],
      ['complete', 'Complete as you type', 'Suggest a few words when you pause at the end of a draft.'],
      [
        'files',
        'Suggest relevant files',
        'Search this project on your Mac as you type. Choose a suggestion to attach the file.',
      ],
      [
        'locate',
        'Predict tool calls',
        'Prepare a file or symbol search while the model thinks. It can request matching paths and line numbers.',
      ],
      ['short', 'Short predictions', 'Limit next prompts to 32 tokens.'],
      ['context', 'Compact context', 'Use up to 1,400 characters from recent messages for next prompts.'],
    ],
  ],
  [
    'Local AI menu',
    [
      [
        'improve',
        'Improve prompt',
        'Clarify wording and fix typos. Press Tab to replace your draft or Escape to dismiss.',
      ],
      ['summary', 'Summarize recent chat', 'Recap the latest messages and open tasks.'],
      [
        'offline',
        'Ask offline',
        'Ask about this chat and matching project code. Source excerpts stay on this Mac.',
      ],
      [
        'explain',
        'Explain code',
        'Explain a snippet from the conversation or your draft in the side chat.',
      ],
      ['code', 'Write code', 'Write and copy a snippet in the side chat.'],
      ['debug', 'Debug code', 'Diagnose code and errors with follow-up questions in the side chat.'],
    ],
  ],
  [
    'Workspace',
    [
      [
        'compact',
        'Compact conversations locally',
        'Use this Mac for /compact and automatic compaction. The selected model receives the summary with later messages. Turn on Automatic compaction in Chats & storage to run it before sending.',
      ],
      ['title', 'Chat titles', 'Show a local title under the original name of chats you open.'],
      ['category', 'Chat categories', 'Add a searchable category to the sidebar. Labels stay on this Mac.'],
      ['commit', 'Draft commit messages', 'Generate a subject from staged changes in Source Control.'],
    ],
  ],
  [
    'Power and memory',
    [
      [
        'idle',
        'Unload after one minute',
        'Release idle model memory. Prepared draft files stay available.',
      ],
      [
        'pressure',
        'Respond to memory pressure',
        'Skip cold suggestions and unload after 10 idle seconds during a warning, or immediately at critical pressure.',
      ],
      ['lowPower', 'Battery saver', 'Pause local AI while macOS Low Power Mode is on.'],
    ],
  ],
]
export const predictTopics = sections.flatMap(([, rows]) => rows.map(([, label]) => label))
const sample =
  'User: run the build\nAssistant: The build failed because the Navbar import is missing in App.tsx.'
const mb = (n) => (n ? Math.round(n / 1000000).toLocaleString() + ' MB' : '—')

const phases = {
  runtime: 'Installing MLX…',
  model: 'Downloading Qwen3.5…',
  reranker: 'Downloading Qwen3 Reranker…',
  verifying: 'Verifying model files…',
  reading: 'Finding usable follow-ups…',
  training: 'Training on this Mac…',
  validating: 'Checking predictions on held-out chats…',
}
const sources = { codex: 'Codex', claude: 'Claude Code' }

function Setup({ status, action, training = false }) {
  const { prefs, installed, personalAvailable } = status
  const setup = status.setup?.action === (training ? 'train' : 'install') ? status.setup : null
  const [source, setSource] = useState(setup?.source || prefs.source || 'codex')
  const working = phases[setup?.phase]
  if (!status.supported) return <p className="entry">Local AI requires a Mac with Apple silicon.</p>
  return (
    <section className="predictStats predictSetup" aria-label={training ? 'Training' : 'Local AI setup'}>
      <div className="row">
        <LockKeyhole size={15} />
        <strong>
          {training ? 'Train on this Mac' : installed ? 'Rank project files' : 'Set up Local AI'}
        </strong>
      </div>
      {training ? (
        <>
          <p>
            Studio reads the selected history only when you start. Chats stay on this Mac. Saved weights can
            retain details from your conversations.
          </p>
          <small>
            Requires 24 usable follow-ups across at least two chats. Local AI pauses for a few minutes.{' '}
            {personalAvailable
              ? 'A successful run replaces the current personalized model.'
              : 'A successful run turns on personalized suggestions.'}
          </small>
        </>
      ) : installed ? (
        <p>
          Download Qwen3-Reranker-0.6B (347 MB) from Hugging Face. With Preload files on, Qwen3.5 groups
          related edits and the reranker scores matching files on this Mac.
        </p>
      ) : (
        <p>
          Download Qwen3.5-0.8B and Qwen3-Reranker-0.6B from Hugging Face and MLX from PyPI. You’ll need
          Python 3.11–3.14 and 2 GB free. Training and predictions work offline.
        </p>
      )}
      <div className="row predictSetupControls">
        {training && (
          <select
            aria-label="Local chat history"
            disabled={!!working}
            value={working ? setup.source : source}
            onChange={(e) => setSource(e.target.value)}
          >
            {Object.entries(sources).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        )}
        {working ? (
          <>
            <span className="row grow" role="status">
              <Spinner />
              {working}
            </span>
            <button className="button" onClick={() => action('cancelSetup')}>
              Cancel
            </button>
          </>
        ) : (
          <button
            className="button primary"
            disabled={!!phases[status.setup?.phase]}
            onClick={() => (training ? action('train', source) : action('install'))}
          >
            {training ? 'Train locally' : 'Download and install'}
          </button>
        )}
      </div>
      {!!working && !!setup.total && (
        <div className="row">
          <progress className="grow" aria-label="Training progress" value={setup.step} max={setup.total} />
          <small>
            {Math.round((100 * setup.step) / setup.total)}% · {setup.examples} examples
          </small>
        </div>
      )}
      {setup?.phase === 'error' && (
        <p role="alert" className="error">
          {setup.error}
        </p>
      )}
      {setup?.phase === 'cancelled' && (
        <small role="status">
          {training ? 'Training cancelled. Your model is unchanged.' : 'Installation cancelled.'}
        </small>
      )}
      {setup?.phase === 'done' && setup.action === 'train' && (
        <small role="status">
          Training complete. {prefs.examples} examples from {sources[prefs.source]}.
        </small>
      )}
      {training && personalAvailable && (
        <SwitchRow
          label="Personalized next prompts"
          description={
            'Use your ' +
            (sources[prefs.source] || 'Codex') +
            ' model for next prompts only. Turn off to return to the original model.'
          }
          checked={prefs.personal}
          disabled={!!working}
          change={(value) => action('save', 'personal', value)}
        />
      )}
    </section>
  )
}

export function Experimental() {
  const prefs = usePredictPrefs()
  const [status, setStatus] = useState()
  const [error, fail] = useState('')
  const [demo, show] = useState()
  const [testing, test] = useState(false)
  useEffect(() => {
    let live = true
    const refresh = () =>
      call('predict', 'status')
        .then((s) => {
          if (live) setStatus(s)
        })
        .catch((e) => fail(e.message))
    refresh()
    const timer = setInterval(refresh, 1500)
    return () => {
      live = false
      clearInterval(timer)
      cancelLocal('benchmark')
    }
  }, [])
  async function action(...args) {
    fail('')
    try {
      const next = await call('predict', ...args)
      setStatus(next)
      if (args[0] === 'train') show(null)
    } catch (e) {
      fail(e.message)
    }
  }
  async function benchmark() {
    test(true)
    fail('')
    show(null)
    try {
      const result = await runLocal('predict', { context: sample, text: '' }, 'benchmark')
      if (!result.cancelled) show(result)
    } catch (e) {
      fail(e.message)
    } finally {
      test(false)
      call('predict', 'status')
        .then(setStatus)
        .catch(() => {})
    }
  }
  if (!status) return error ? <p className="error">{error}</p> : <Spinner />
  if (!status.installed)
    return (
      <>
        <Setup {...{ status, action }} />
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </>
    )
  const change = (key) => (value) => action('save', key, value)
  const current = status.loaded ? status.last : null
  const prediction = status.prediction?.personal === prefs.personal ? status.prediction : null
  return (
    <>
      <SwitchRow
        label="Local AI"
        description={
          status.reranker
            ? 'Qwen3.5-0.8B · 4-bit MLX · Preload files uses Qwen3-Reranker-0.6B to rank matches on this Mac.'
            : 'Qwen3.5-0.8B · 4-bit MLX · Loads on first use. Find the chip icon in the composer.'
        }
        checked={prefs.enabled}
        change={change('enabled')}
      />
      {prefs.enabled && !status.reranker && <Setup {...{ status, action }} />}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {prefs.enabled && (
        <div className="predictStats">
          <div className="row">
            <Cpu size={16} />
            <strong className="grow">
              {phases[status.setup?.phase]
                ? status.setup.action === 'train'
                  ? 'Training'
                  : 'Installing'
                : status.busy
                  ? 'Working…'
                  : status.loaded
                    ? 'In memory'
                    : 'Unloaded'}
            </strong>
            <button
              className="button"
              disabled={!status.loaded || status.busy}
              onClick={() => action('unload')}
            >
              Unload
            </button>
            <button
              className="button"
              disabled={!prefs.predict || testing || status.busy}
              onClick={benchmark}
            >
              {testing ? 'Testing…' : 'Test prediction'}
            </button>
          </div>
          <dl>
            <div>
              <dt>Last prediction</dt>
              <dd>{prediction ? prediction.ms.toLocaleString() + ' ms' : '—'}</dd>
            </div>
            <div>
              <dt>After request</dt>
              <dd>{mb(current?.bytes)}</dd>
            </div>
            <div>
              <dt>Peak memory</dt>
              <dd>{mb(current?.peak)}</dd>
            </div>
          </dl>
          <small>
            {status.pause ||
              'Memory covers the model process since it loaded. Timing includes startup for a cold prediction.'}
          </small>
          {demo && demo.personal === prefs.personal && (
            <div className="predictDemo" role="status">
              <small>Sample reply</small>
              <p>{sample.split('Assistant: ')[1]}</p>
              <small>
                Suggested prompt · {demo.personal ? 'Personalized' : 'Original'} ·{' '}
                {demo.cold ? 'Cold' : 'Warm'} · {demo.ms} ms
              </small>
              <p>{demo.text || 'No suggestion'}</p>
            </div>
          )}
        </div>
      )}
      {sections.map(([label, rows]) => (
        <div key={label}>
          <h3>{label}</h3>
          {rows.map(([key, name, description]) => (
            <div key={key}>
              <SwitchRow
                label={name}
                description={description}
                checked={!!prefs[key]}
                disabled={!prefs.enabled}
                change={change(key)}
              />
              {key === 'predict' && prefs.enabled && prefs.predict && (
                <Setup training {...{ status, action }} />
              )}
            </div>
          ))}
        </div>
      ))}
    </>
  )
}
