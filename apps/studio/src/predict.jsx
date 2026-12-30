import { useEffect, useState, useSyncExternalStore } from 'react'
import { Cpu } from 'lucide-react'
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
        'Suggest a follow-up after a reply. Press Tab to use it or Escape to dismiss.',
      ],
      [
        'personal',
        'Personalized next prompts',
        'Use the adapter trained on your Codex conversations for next prompts only.',
      ],
      ['complete', 'Complete as you type', 'Suggest a few words when you pause at the end of a draft.'],
      ['short', 'Short predictions', 'Limit next prompts to 32 tokens.'],
      ['context', 'Compact context', 'Use up to 1,400 characters from recent messages for next prompts.'],
    ],
  ],
  [
    'Local AI menu',
    [
      ['improve', 'Improve prompt', 'Preview a clearer version of your draft.'],
      ['spelling', 'Fix typos', 'Review spelling and grammar corrections.'],
      ['route', 'Recommend a model', 'Suggest a model for a task. Your current selection stays in place.'],
      ['summary', 'Summarize recent chat', 'Recap the latest messages and open tasks.'],
      ['offline', 'Ask offline', 'Answer a question on this Mac without tools or web access.'],
      ['explain', 'Explain code', 'Describe a pasted snippet.'],
      ['code', 'Write code', 'Draft a small example for review.'],
      ['debug', 'Debug code', 'Suggest a fix for pasted code or errors.'],
    ],
  ],
  [
    'Workspace',
    [
      ['title', 'Chat titles', 'Show a local title under the original name of chats you open.'],
      ['category', 'Chat categories', 'Add a searchable category to the sidebar. Labels stay on this Mac.'],
      ['commit', 'Draft commit messages', 'Generate a subject from staged changes in Source Control.'],
    ],
  ],
  [
    'Power and memory',
    [
      ['idle', 'Unload after five minutes', 'Release model memory after five minutes without a request.'],
      [
        'pressure',
        'Respond to memory pressure',
        'Unload after 30 idle seconds during a warning, or immediately at critical pressure.',
      ],
      ['lowPower', 'Battery saver', 'Pause local AI while macOS Low Power Mode is on.'],
    ],
  ],
]
export const predictTopics = sections.flatMap(([, rows]) => rows.map(([, label]) => label))
const sample =
  'User: run the build\nAssistant: The build failed because the Navbar import is missing in App.tsx.'
const mb = (n) => (n ? Math.round(n / 1000000).toLocaleString() + ' MB' : '—')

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
      setStatus(await call('predict', ...args))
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
    return <p className="entry">Qwen3.5-0.8B and its local MLX runtime are not installed for this Mac.</p>
  const change = (key) => (value) => action('save', key, value)
  const current = status.loaded ? status.last : null
  const prediction = status.prediction?.personal === prefs.personal ? status.prediction : null
  return (
    <>
      <SwitchRow
        label="Local AI"
        description="Qwen3.5-0.8B · 4-bit MLX · Loads on first use. Find the chip icon in the composer."
        checked={prefs.enabled}
        change={change('enabled')}
      />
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
              {status.busy ? 'Working…' : status.loaded ? 'In memory' : 'Unloaded'}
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
          {rows
            .filter(([key]) => key !== 'personal' || status.personalAvailable)
            .map(([key, name, description]) => (
              <SwitchRow
                key={key}
                label={name}
                description={description}
                checked={!!prefs[key]}
                disabled={!prefs.enabled || (key === 'personal' && !prefs.predict)}
                change={change(key)}
              />
            ))}
        </div>
      ))}
    </>
  )
}
