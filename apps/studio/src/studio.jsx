import { useState, useEffect } from 'react'
import { effortNames, chatEffortNames } from '../main/shared/effort.cjs'
import { normalizeLimitlessHandoff } from '../main/shared/limitless-handoff.cjs'
import {
  ArrowRight,
  Check,
  ChevronRight,
  Clipboard,
  Download,
  Folder,
  GitBranch,
  Trash2,
  RotateCcw,
} from 'lucide-react'
import { call, Icon, Load, Modal, useLoad, Filter, matches } from './ui'
import { imageUrl } from './chat-tools'
import { PictureViewer, usePicture } from './chat-picture'
import './studio.css'
import { UsageBreakdown } from './usage'
import { ChatGPTPanel } from './chatgpt-account'
import { LocalAgentRows } from './local-agents'
import { previewMarkup } from './file-editor'
import { shortcutBindings, shortcutLabels } from './shortcut-actions.mjs'

export function stored(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem('studio.' + key)) ?? fallback
  } catch {
    return fallback
  }
}
export function useStored(key, fallback) {
  const [value, set] = useState(() => stored(key, fallback))
  useEffect(() => {
    localStorage.setItem('studio.' + key, JSON.stringify(value))
  }, [value])
  return [value, set]
}
// Share the existing chat preferences with Settings, including the two older, unprefixed keys.
export function useChatDisplay() {
  const [grouped, group] = useStored('grouped', false)
  const [updates, showUpdates] = useStored('progressUpdates', true)
  const [level, setLevel] = useStored('verbosity', 'normal')
  const [summaries, setSummaries] = useState(() => localStorage.getItem('showSummaries') !== 'false')
  const [concise, setConcise] = useState(() => localStorage.getItem('compactView') === 'true')
  function showSummaries(value) {
    localStorage.setItem('showSummaries', String(value))
    setSummaries(value)
  }
  function hideTools(value) {
    localStorage.setItem('compactView', String(value))
    setConcise(value)
  }
  function verbosity(value) {
    setLevel(value)
    hideTools(value === 'compact')
  }
  return { grouped, group, level, verbosity, updates, showUpdates, summaries, showSummaries, concise, hideTools }
}
export function HistoryList({ kind, rows, projects, sessions, close, select, mark }) {
  const [query, filter] = useState('')
  const matching = rows.filter(
    (c) => matches(c.title, query) || matches(projects.find((p) => p.id === c.project)?.name, query)
  )
  return (
    <Modal
      title={
        {
          tabs: 'Open chats',
          closed: 'Recently closed',
          archived: 'Archived chats',
          inbox: 'Inbox',
          children: 'Research and side chats',
          move: 'Move chat to project',
        }[kind]
      }
      close={close}
    >
      <Filter value={query} set={filter} focus placeholder="Filter by project or title" />
      {matching.map((row) => (
        <button
          key={row.id}
          className="row entry full left"
          onClick={() => select(row)}
          onKeyDown={(e) => {
            if (e.ctrlKey && e.key === 'd' && sessions[row.id]?.busy) {
              e.preventDefault()
              call('stop', row.id)
            }
          }}
        >
          <span className="grow">
            <strong>{row.title}</strong>
            <small>
              {projects.find((p) => p.id === row.project)?.name} · {new Date(row.updated).toLocaleString()}
            </small>
          </span>
          {kind === 'inbox' && (
            <small>
              {sessions[row.id]?.requests.length
                ? 'Needs input'
                : sessions[row.id]?.busy
                  ? 'Running'
                  : sessions[row.id]?.error
                    ? 'Failed'
                    : 'Unread'}
            </small>
          )}
          <ChevronRight />
        </button>
      ))}
      {!matching.length && (
        <div className="empty">
          {query ? 'No results' : kind === 'inbox' ? 'All caught up' : 'No chats here yet'}
        </div>
      )}
      {rows.some((row) => sessions[row.id]?.busy) && (
        <small>Use ↑ ↓ to select a running chat and Ctrl+D to stop it.</small>
      )}
      {kind === 'inbox' && rows.length > 0 && (
        <div className="row footer">
          <button className="button" onClick={() => mark([])}>
            Mark all read
          </button>
        </div>
      )}
    </Modal>
  )
}

export function FolderDialog({ project, active, close, done }) {
  const [rel, choose] = useState(active.cwd || '')
  const list = useLoad(() => call('files', project.id, rel), [project.id, rel])
  return (
    <Modal title="Chat working folder" close={close}>
      <p>Start agent tools and shell commands in this folder. Attachments still use project paths.</p>
      <div className="row crumbs">
        <button className="link" onClick={() => choose('')}>
          {project.name}
        </button>
        {rel
          .split('/')
          .filter(Boolean)
          .map((s, i, a) => (
            <button className="link" key={i} onClick={() => choose(a.slice(0, i + 1).join('/'))}>
              / {s}
            </button>
          ))}
      </div>
      <Load state={list}>
        {(rows) => (
          <div className="scroll jumpList">
            {rows
              .filter((r) => r.dir)
              .map((row) => (
                <button key={row.path} className="row entry full left" onClick={() => choose(row.path)}>
                  <Folder />
                  <span className="grow">{row.name}</span>
                  <ChevronRight />
                </button>
              ))}
            {!rows.some((r) => r.dir) && <div className="empty">No subfolders</div>}
          </div>
        )}
      </Load>
      <div className="row footer">
        <button className="button" onClick={() => done(null)}>
          Other folder…
        </button>
        <button className="button" onClick={() => done('')}>
          Reset to project
        </button>
        <button className="button primary" disabled={!list.data} onClick={() => done(rel)}>
          Use folder
        </button>
      </div>
    </Modal>
  )
}

export function Worktrees({ project, close, open, create }) {
  const state = useLoad(() => call('trees', project.id), [project.id])
  const [error, fail] = useState(''),
    [name, set] = useState(''),
    [busy, wait] = useState(false)
  async function act(row, remove) {
    wait(true)
    fail('')
    try {
      const value = await call(remove ? 'removeTree' : 'openTree', project.id, row.folder)
      if (remove) state.refresh()
      else open(value)
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="Git worktrees" close={close}>
      <Load state={state}>
        {(rows) => (
          <>
            {rows.map((row) => (
              <div className="row entry" key={row.folder}>
                <GitBranch />
                <button
                  className="grow left"
                  title={row.folder}
                  disabled={busy || project.root === row.folder}
                  onClick={() => act(row, false)}
                >
                  <strong>
                    {row.branch || 'Detached'} · {row.head}
                    {row.main ? ' · Primary' : ''}
                  </strong>
                  <small>{row.folder}</small>
                </button>
                {row.folder === project.root ? (
                  <Check />
                ) : row.managed && !row.locked && row.branch ? (
                  <Icon title="Remove clean worktree" disabled={busy} onClick={() => act(row, true)}>
                    <Trash2 />
                  </Icon>
                ) : (
                  <Icon title="Open worktree" disabled={busy} onClick={() => act(row, false)}>
                    <ArrowRight />
                  </Icon>
                )}
              </div>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                create(name.trim())
              }}
            >
              <label>
                New branch
                <input
                  placeholder="Leave empty for detached HEAD"
                  value={name}
                  onChange={(e) => set(e.target.value)}
                />
              </label>
              <div className="row footer">
                <button
                  className="button"
                  type="button"
                  onClick={() => set('studio/' + Date.now().toString(36))}
                >
                  Generate name
                </button>
                <button className="button primary" disabled={busy}>
                  Create worktree
                </button>
              </div>
            </form>
          </>
        )}
      </Load>
      {error && <p className="error">{error}</p>}
    </Modal>
  )
}

export function Share({ active, close, notice }) {
  const state = useLoad(() => call('share', active.id), [active.id])
  const update = (action) =>
    call('share', active.id, action)
      .then(state.refresh)
      .catch((e) => notice(e.message, true))
  return (
    <Modal title="Share a copy on this Mac" close={close}>
      <p>
        The link shows a snapshot of messages without tools or attachments. Anyone on this Mac with the link
        can read it until you revoke it, quit Studio, or an hour passes.
      </p>
      <Load state={state}>
        {(url) =>
          url ? (
            <>
              <input readOnly value={url} onFocus={(e) => e.target.select()} />
              <div className="row footer">
                <button className="button danger" onClick={() => update('stop')}>
                  Stop sharing
                </button>
                <button
                  className="button primary"
                  onClick={() => navigator.clipboard.writeText(url).then(() => notice('Link copied.'))}
                >
                  Copy link
                </button>
              </div>
            </>
          ) : (
            <div className="row footer">
              <button className="button primary" onClick={() => update('start')}>
                Create link
              </button>
            </div>
          )
        }
      </Load>
    </Modal>
  )
}

export function Outputs({ active, session, close, notice, selected }) {
  const rows = session.items.filter((i) => i.artifact).reverse()
  const [key, open] = useState(selected || rows[0]?.id),
    [index, select] = useState(0)
  const row = rows.find((i) => i.id === key) || rows[0]
  const file = row?.artifact.files[index] || row?.artifact.files[0]
  const src = usePicture(file)
  const [source, showSource] = useState(null)
  const preview = src && source !== file
  const link = useLoad(() => (row ? call('bundleLink', active.id, row.id) : null), [active.id, row?.id])
  const share = async () => {
    try {
      const url = await call('bundleLink', active.id, row.id, link.data ? 'stop' : 'start')
      link.refresh()
      if (url) {
        await navigator.clipboard.writeText(url)
        notice('Local link copied. Expires in one hour.')
      }
    } catch (e) {
      notice(e.message, true)
    }
  }
  return (
    <Modal title={preview ? row.artifact.title : 'Artifacts'} close={close}>
      {row ? (
        <div className="outputViewer">
          <div className="row" hidden={!!preview && rows.length === 1}>
            <select
              className="grow"
              aria-label="Artifact"
              value={row.id}
              onChange={(e) => {
                open(e.target.value)
                select(0)
                showSource(null)
              }}
            >
              {rows.map((r, i) => (
                <option value={r.id} key={r.id}>
                  {rows.length - i} · {r.artifact.title}
                </option>
              ))}
            </select>
            <Icon
              title="Save files"
              disabled={session.busy}
              onClick={() => call('saveArtifact', active.id, row.id).catch((e) => notice(e.message, true))}
            >
              <Download />
            </Icon>
            <Icon
              title="Remove this version"
              disabled={session.busy}
              onClick={async () => {
                try {
                  if (await call('removeBundle', active.id, row.id)) {
                    select(0)
                    open(null)
                  }
                } catch (e) {
                  notice(e.message, true)
                }
              }}
            >
              <Trash2 />
            </Icon>
          </div>
          <div className="row scroll outputTabs" hidden={!!preview && row.artifact.files.length === 1}>
            {row.artifact.files.map((f, i) => (
              <button
                key={i}
                className={'button ' + (index === i ? 'chosen' : '')}
                onClick={() => {
                  select(i)
                  showSource(null)
                }}
              >
                {f.name}
              </button>
            ))}
          </div>
          {preview ? (
            <PictureViewer
              key={row.id + ':' + index}
              src={src}
              title={row.artifact.title}
              notice={notice}
              showSource={() => showSource(file)}
            />
          ) : (
            <pre className="scroll">{file?.text}</pre>
          )}
          {!src && /\.(html?|svg)$/i.test(file?.name) && (
            <button className="button" onClick={() => previewMarkup(file.text)}>
              Static preview
            </button>
          )}
          <div className="row outputActions" hidden={!!preview}>
            {src ? (
              <button className="button" onClick={() => showSource(null)}>
                Show image
              </button>
            ) : (
              <small className="grow">
                Source preview · {row.artifact.files.length}{' '}
                {row.artifact.files.length === 1 ? 'file' : 'files'}
              </small>
            )}
            {link.data && (
              <button
                className="button"
                onClick={() => navigator.clipboard.writeText(link.data).then(() => notice('Link copied.'))}
              >
                Copy link
              </button>
            )}
            <button className="button" disabled={session.busy || link.loading} onClick={share}>
              {link.data ? 'Revoke link' : 'Share locally'}
            </button>
            <button
              className="button"
              onClick={() => navigator.clipboard.writeText(file.text).then(() => notice('Copied.'))}
            >
              <Clipboard />
              Copy
            </button>
          </div>
        </div>
      ) : (
        <div className="empty">Ask for a report or code bundle as an artifact to keep it here.</div>
      )}
    </Modal>
  )
}

export function Gallery({ generated, session, images, start, close }) {
  const urls = [...session.items.flatMap((i) => i.images || []), ...images].map(imageUrl)
  if (session.preview?.image) urls.push(session.preview.image)
  const [i, select] = useState(Math.max(0, start ? urls.indexOf(start) : urls.length - 1)),
    [zoom, expand] = useState(false)
  return (
    <Modal title="Images" close={close}>
      <button className="link" onClick={generated}>
        Generated images and videos →
      </button>
      {!urls.length ? (
        <div className="empty">No images in this chat</div>
      ) : (
        <div className="outputViewer">
          <div className="scroll imageViewer">
            <img
              alt={'Image ' + (i + 1)}
              src={urls[i]}
              className={zoom ? 'zoomed' : ''}
              onClick={() => expand(!zoom)}
            />
          </div>
          <div className="row footer">
            <small className="grow">
              {i + 1} of {urls.length} · Click to zoom
            </small>
            <button className="button" disabled={!i} onClick={() => select(i - 1)}>
              Previous
            </button>
            <button className="button" disabled={i >= urls.length - 1} onClick={() => select(i + 1)}>
              Next
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}

export { effortNames, chatEffortNames }

export function Presets({ models, presets, save, apply, selected, effort, close }) {
  return (
    <Modal title="Model presets" close={close}>
      <p>Save the current model and effort to a slot. Press ⌥⌘ and its number to switch.</p>
      {Array.from({ length: 9 }, (_, i) => {
        const row = presets[i],
          model = models.find((m) => m.id === row?.model)
        return (
          <div className="row entry" key={i}>
            <kbd>{i + 1}</kbd>
            <button className="grow left" disabled={!model} onClick={() => apply(i)}>
              {row ? model?.label || 'Model disconnected' : 'Empty'}
              {row && (
                <small>
                  {model?.keyLabel} · {chatEffortNames[row.effort] || effortNames.default} Effort
                </small>
              )}
            </button>
            {row && (
              <Icon title="Clear preset" onClick={() => save({ ...presets, [i]: null })}>
                <Trash2 />
              </Icon>
            )}
            <button
              className="button"
              disabled={!selected}
              onClick={() => save({ ...presets, [i]: { model: selected.id, effort } })}
            >
              {row ? 'Replace' : 'Save here'}
            </button>
          </div>
        )
      })}
    </Modal>
  )
}

const fmt = (value) => value.toLocaleString()
export function Usage({ project, close }) {
  return (
    <Modal title="Usage" close={close}>
      <UsagePanel project={project} />
    </Modal>
  )
}
export function UsagePanel({ project }) {
  const [days, range] = useState(30),
    [scope, choose] = useState(project?.id || '')
  const [prices, setPrices] = useStored('modelRates', {})
  const usage = useLoad(() => call('usage', scope, days), [scope, days])
  // The reply can be visible before the agent saves its final token counts.
  useEffect(
    () =>
      window.studio.listen(({ method, params }) => {
        if (method === 'turn/completed' && (!scope || params.turn.project === scope)) usage.refresh()
      }),
    [scope]
  )
  return (
    <>
      <ChatGPTPanel usageOnly />
      <div className="row usageScope">
        <select aria-label="Project" value={scope} onChange={(e) => choose(e.target.value)}>
          {project && <option value={project.id}>{project.name}</option>}
          <option value="">All projects</option>
        </select>
        <select aria-label="Range" value={days} onChange={(e) => range(+e.target.value)}>
          <option value={1}>Last 24 hours</option>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
          <option value={0}>All time</option>
        </select>
      </div>
      <Load state={usage}>
        {(data) => (
          <>
            <LocalAgentRows usage={data} />
            <h3>
              {fmt(data.rows.reduce((n, r) => n + r.tokens, 0))} reported tokens · {data.chats}{' '}
              {data.chats === 1 ? 'chat' : 'chats'}
            </h3>
            <UsageBreakdown {...{ data, prices, setPrices }} />
            {!!data.tools.length && <h3>Tools</h3>}
            {data.tools.map(([name, count]) => (
              <div key={name} className="row entry">
                <span className="grow">{name}</span>
                {count}
              </div>
            ))}
            <p>
              Saved turns with timestamps, including archived and undone work. Some models omit token
              counts. Side questions and generated titles are excluded.
            </p>
            {!!data.skipped && <small>{data.skipped} unavailable or large chats skipped</small>}
          </>
        )}
      </Load>
    </>
  )
}

export function Diagnostics({ close, notice, triage }) {
  const [saved, open] = useState(null)
  const live = useLoad(() => call('metrics'))
  async function act(key) {
    try {
      const data = await call('diagnostics', key)
      if (data && key === 'save') notice('Saved diagnostic capture.')
      else if (data) open(data)
    } catch (e) {
      notice(e.message, true)
    }
  }
  return (
    <Modal title="Diagnostics" close={close}>
      <Load state={live}>
        {(now) => {
          const { format, version, time, events, ...counts } = saved || now
          return (
            <>
              <div className="row">
                <strong className="grow">
                  {saved ? 'Saved capture' : 'Studio'} · {version}
                </strong>
                <Icon
                  title="Refresh live capture"
                  onClick={() => {
                    open(null)
                    live.refresh()
                  }}
                >
                  <RotateCcw />
                </Icon>
              </div>
              <small>{new Date(time).toLocaleString()}</small>
              <div className="metricList">
                {Object.entries(counts).map(([k, v]) => (
                  <div className="row" key={k}>
                    <span className="grow">
                      {k === 'memoryMB' ? 'Memory (MB)' : k === 'uptime' ? 'Uptime (s)' : k}
                    </span>
                    <b>{fmt(v)}</b>
                  </div>
                ))}
              </div>
              <details>
                <summary>Recent events · {events.length}</summary>
                {events.toReversed().map((e, i) => (
                  <div className="row entry" key={i}>
                    <span className="grow">{e.method}</span>
                    <small>{new Date(e.time).toLocaleTimeString()}</small>
                  </div>
                ))}
              </details>
              <p>
                Captures contain counts, times and event types. Chat text, filenames, keys and command
                output stay private.
              </p>
              <div className="row footer">
                <button className="button" onClick={triage}>
                  Troubleshoot
                </button>
                <button className="button" onClick={() => act('open')}>
                  Open capture
                </button>
                <button className="button primary" onClick={() => act('save')}>
                  Save live capture
                </button>
              </div>
            </>
          )
        }}
      </Load>
    </Modal>
  )
}
export function MonitorStats() {
  const [values, set] = useState()
  const [frames, report] = useState('')
  useEffect(() => {
    let job,
      previous,
      start,
      count = 0,
      slow = 0
    function measure(t) {
      if (!previous || t - previous > 1000) {
        start = t
        count = 0
        slow = 0
      }
      if (previous && t - previous > 32) slow++
      previous = t
      count++
      if (t - start >= 1000) {
        report(
          Math.round((count * 1000) / (t - start)) +
            ' fps · ' +
            ((t - start) / count).toFixed(1) +
            ' ms · ' +
            slow +
            ' slow'
        )
        start = t
        count = 0
        slow = 0
      }
      job = requestAnimationFrame(measure)
    }
    job = requestAnimationFrame(measure)
    return () => cancelAnimationFrame(job)
  }, [])
  useEffect(() => {
    const update = () =>
      !document.hidden &&
      call('metrics')
        .then(set)
        .catch(() => {})
    update()
    const interval = setInterval(update, 2500)
    return () => clearInterval(interval)
  }, [])
  return values ? (
    <small className="perfStats">
      {values.memoryMB} MB · {values.running} active · {frames}
    </small>
  ) : null
}

export const shortcuts = {
  ...shortcutBindings,
  shortcuts: 'Meta+KeyJ',
  back: 'Meta+BracketLeft',
  forward: 'Meta+BracketRight',
  inbox: 'Meta+Shift+KeyI',
  closed: 'Meta+Shift+KeyY',
  reopen: 'Meta+Shift+KeyT',
  focus: 'Meta+KeyL',
  previousMessage: 'Meta+Alt+ArrowUp',
  nextMessage: 'Meta+Alt+ArrowDown',
  previousUser: 'Meta+Shift+ArrowUp',
  nextUser: 'Meta+Shift+ArrowDown',
  unread: 'Meta+Shift+BracketRight',
  'previous-unread': 'Meta+Shift+BracketLeft',
  presets: 'Meta+Shift+KeyM',
  dictation: 'Meta+Shift+KeyD',
  usage: 'Meta+Shift+KeyU',
  close: 'Meta+KeyW',
}
export function chord(e) {
  return [e.metaKey && 'Meta', e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.code]
    .filter(Boolean)
    .join('+')
}
export function shortcutLabel(binding) {
  return binding
    .replace('Meta', '⌘')
    .replace('Alt', '⌥')
    .replace('Shift', '⇧')
    .replace('Ctrl', '⌃')
    .replace('Key', '')
    .replace('Arrow', '')
    .replace('BracketLeft', '[')
    .replace('BracketRight', ']')
    .replace('Comma', ',')
    .replace('Slash', '/')
    .replace('Period', '.')
    .replaceAll('+', ' ')
}
const initialPrefs = {
  restore: true,
  text: 'system',
  motion: true,
  keepAwake: 'off',
  limitlessHandoff: { model: 'auto', at: 150000 },
}
function readPreferences() {
  const saved = stored('prefs', initialPrefs)
  const normalized = { ...saved, limitlessHandoff: normalizeLimitlessHandoff(saved.limitlessHandoff) }
  if (['off', 'agents', 'always'].includes(saved.keepAwake)) {
    if (JSON.stringify(normalized.limitlessHandoff) !== JSON.stringify(saved.limitlessHandoff))
      localStorage.setItem('studio.prefs', JSON.stringify(normalized))
    return normalized
  }
  const migrated = { ...normalized, keepAwake: saved.awake === true ? 'agents' : 'off' }
  delete migrated.awake
  localStorage.setItem('studio.prefs', JSON.stringify(migrated))
  return migrated
}
export function usePreferences() {
  const [prefs, change] = useState(readPreferences)
  useEffect(() => {
    const receive = (e) => {
      if (e.key === 'studio.prefs') change(readPreferences())
    }
    window.addEventListener('storage', receive)
    return () => window.removeEventListener('storage', receive)
  }, [])
  function set(update) {
    const next = { ...(typeof update === 'function' ? update(prefs) : update) }
    delete next.awake
    localStorage.setItem('studio.prefs', JSON.stringify(next))
    change(next)
  }
  return [prefs, set]
}
const workspaceOptions = [
  [
    'cli',
    'Local commands',
    'Let processes running as your Mac user list models, projects, chat titles and tools. Studio asks before runs, stops and exports.',
  ],
  [
    'notifications',
    'Mac notifications',
    'Allow alerts when Studio is in the background. Chat messages stay private.',
  ],
  ['restore', 'Restore tabs', 'Keep recent tabs available behind a new chat in your last project.'],
  ['motion', 'Interface animations', 'Use transitions and animations in the workspace.'],
  ['performance', 'Performance monitor', 'Show memory, active replies, frame time and slow frames.'],
  [
    'autoCompact',
    'Automatic compaction',
    'Summarize earlier messages before sending. Requires chat memory. Uses one extra model request unless Compact conversations locally is on in Experimental.',
  ],
  [
    'restoreDrafts',
    'Restore text drafts',
    'Encrypt unsent text on this Mac and reload it when opening a chat. Attachments and permissions stay temporary.',
  ],
]
export const preferenceOptions = Object.fromEntries(
  [
    ...workspaceOptions,
    ['hideScroll', 'Hide scrollbars', 'Hide the scrollbar in conversations.'],
    [
      'collapsePaste',
      'Collapse long pastes',
      'Show large blocks of pasted text as a summary in the composer.',
    ],
    ['terminalTitle', 'Terminal titles', 'Use the title reported by each shell for its terminal tab.'],
    [
      'updateChecks',
      'Automatic update checks',
      'Check GitHub for new releases once a day while Studio is open.',
    ],
    ['keyGrid', 'Grid layout', 'Show the keyboard command menu as a grid.'],
    ['keyPending', 'Show shortcut prefix', 'Include the prefix next to each command in the keyboard menu.'],
  ].map(([key, ...labels]) => [key, labels])
)

export function SwitchRow({ label, description, checked, disabled, change }) {
  return (
    <button
      className="row entry full left"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => change(!checked)}
    >
      <span className="grow">
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
      <span className="preferenceToggle" aria-hidden="true" />
    </button>
  )
}

export function PreferenceSwitch({ name, prefs, set, notice }) {
  const [label, description] = preferenceOptions[name]
  return (
    <>
      <SwitchRow
        {...{ label, description }}
        checked={!!prefs[name]}
        change={(value) => set({ ...prefs, [name]: value })}
      />
      {name === 'cli' && prefs.cli && (
        <button className="button" onClick={() => call('saveClient').catch((e) => notice(e.message, true))}>
          Save command-line client · Node.js
        </button>
      )}
    </>
  )
}

export function ChatText({ prefs, set }) {
  return (
    <label className="row entry">
      <span className="grow">Chat text</span>
      <select
        aria-label="Chat text"
        value={prefs.text || 'system'}
        onChange={(e) => set({ ...prefs, text: e.target.value })}
      >
        <option value="system">System</option>
        <option value="serif">Serif</option>
        <option value="mono">Monospace</option>
      </select>
    </label>
  )
}

export function Preferences({ prefs, set, close, notice }) {
  return (
    <Modal title="Workspace preferences" close={close}>
      {workspaceOptions.map(([name]) => (
        <PreferenceSwitch key={name} {...{ name, prefs, set, notice }} />
      ))}
      <ChatText {...{ prefs, set }} />
      <h3>Keyboard shortcuts</h3>
      <KeyboardShortcuts {...{ prefs, set, notice }} />
    </Modal>
  )
}

export function KeyboardShortcuts({ prefs, set, notice }) {
  const [listen, record] = useState()
  const [query, search] = useState('')
  const change = (key, value) => set({ ...prefs, [key]: value })
  const bindings = { ...shortcuts, ...prefs.keys }
  return (
    <>
      <input className="shortcutQuery" type="search" aria-label="Search shortcuts" placeholder="Find a command or press a shortcut"
        value={query} onChange={e => search(e.target.value)}
        onKeyDown={e => {
          const cyclePermission = e.shiftKey && e.code === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey
          if (!cyclePermission && (!(e.metaKey || e.ctrlKey) || ['Meta','Control','Shift','Alt'].includes(e.key))) return
          e.stopPropagation()
          e.preventDefault()
          search(chord(e))
        }} />
      {Object.entries(bindings).filter(([k,v]) => (k + ' ' + v).toLowerCase().includes(query.toLowerCase().replaceAll(' ',''))).map(([k, v]) => (
        <button
          key={k}
          className="row entry full left shortcut"
          onBlur={() => record(null)}
          onClick={() => record(k)}
          onKeyDown={(e) => {
            if (listen !== k) return
            if (e.key === 'Escape') {
              e.preventDefault()
              record(null)
              return
            }
            const cyclePermission = e.shiftKey && e.code === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey
            if (!cyclePermission && !e.metaKey && !e.ctrlKey) return
            e.preventDefault()
            if (e.code === 'Tab' && !cyclePermission) return
            if (!/^(Key[A-Z]|Arrow(Up|Down|Left|Right)|Bracket(Left|Right)|Comma|Slash|Period|Tab)$/.test(e.code)) return
            const code = chord(e)
            if (
              Object.entries(bindings).some(([key, b]) => key !== k && b === code) ||
              (/^(Meta\+Key[AXCVZBNKOPFQH]|Meta\+Shift\+Key[PFZ]|Ctrl\+KeyT)$/.test(code) && shortcuts[k] !== code)
            )
              return notice('That shortcut is already in use.')
            change('keys', { ...prefs.keys, [k]: code })
            record(null)
          }}
        >
          <span className="grow">
            {shortcutLabels[k] ||
              k
                .replace(/([A-Z])/g, ' $1')
                .replace('-', ' ')
                .toLowerCase()}
          </span>
          <kbd>
            {listen === k ? 'Press ⌘ or ⌃ with a key' : shortcutLabel(v)}
          </kbd>
        </button>
      ))}
      <div className="row footer">
        <button className="button" onClick={() => change('keys', {})}>
          Reset shortcuts
        </button>
      </div>
    </>
  )
}
