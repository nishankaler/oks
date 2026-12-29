import { modelSummary } from './model-specs'
import { useEffect, useRef, useState } from 'react'
import {
  ChevronRight,
  Folder,
  Server,
  Square,
  Play,
  FileCode2,
  Check,
  Mic,
  Maximize2,
  PictureInPicture2,
  ArrowUpRight,
} from 'lucide-react'
import { AppIcon } from './app-icon'
import { ModelIcon } from './model-icon'
import { call, Modal, Load, useLoad, Spinner, Icon } from './ui'
import { useStored } from './studio'
import { StudioGuide } from './studio-guide'
import { version } from '../package.json'
import './extra.css'

const titles = {
  slots: 'Quick switch',
  activity: 'Activity',
  extensions: 'Extensions',
  scripts: 'Scripts',
  machines: 'Paired Macs',
  location: 'Choose a location',
  generate: 'Generate media',
  dictate: 'Dictation',
  gallery: 'Generated media',
  console: 'Studio console',
  scrap: 'Scratchpad',
  guide: 'Studio guide',
  apps: 'Connected apps',
  shortcuts: 'Keyboard commands',
  updates: 'Studio updates',
}
export const extraDialogs = Object.keys(titles)
const notify = (e) => window.dispatchEvent(new CustomEvent('notice', { detail: e.message || String(e) }))
export function Extra(props) {
  const { dialog, close, insert, notice, project, projects, switchTo, open, modal, runCommand } = props
  const [release, found] = useState(null)
  const [error, fail] = useState('')
  const [working, busy] = useState(false)
  const active = useRef(true)
  useEffect(
    () => () => {
      active.current = false
    },
    []
  )
  async function run(fn) {
    if (working) return
    fail('')
    busy(true)
    try {
      await fn()
    } catch (e) {
      fail(e.message)
    } finally {
      busy(false)
    }
  }
  const options = {
    ...props,
    run,
    working,
    insert: (value) => {
      if (active.current) insert(value)
    },
    modal: (name) => {
      if (active.current) modal(name)
    },
  }
  const go = (name) => {
    close()
    runCommand(name)
  }
  return (
    <Modal title={titles[dialog]} close={close}>
      {dialog === 'slots' && (
        <>
          <p>Press ⌘J followed by a number to open an assigned chat.</p>
          {Array.from({ length: 9 }, (_, i) => i + 1).map((n) => {
            const chat = props.library.chats.find((c) => c.id === props.slots[n] && !c.archived)
            return (
              <div className="row entry" key={n}>
                <kbd>{n}</kbd>
                <button className="grow left" disabled={!chat} onClick={() => props.slot(n)}>
                  {chat?.title || 'Unassigned'}
                </button>
                {props.active && (
                  <button className="link" onClick={() => props.slot(n, true)}>
                    Assign current
                  </button>
                )}
              </div>
            )
          })}
        </>
      )}
      {dialog === 'activity' && <ActivityList {...options} />}
      {dialog === 'location' && (
        <>
          {projects.map((p) => (
            <button
              className="row entry full left"
              key={p.id}
              onClick={() => {
                close()
                switchTo(p.id)
              }}
            >
              <Folder />
              <span className="grow">
                {p.name}
                <small>{p.noFolder ? 'Chat without a project' : p.root}</small>
              </span>
              {p.id === project?.id && <Check />}
            </button>
          ))}
          <button
            className="row entry full"
            onClick={() => {
              close()
              open()
            }}
          >
            Open another folder…
          </button>
          <button className="row entry full" onClick={() => modal('machines')}>
            <Server />
            Paired Macs <ChevronRight />
          </button>
          {project && !project.noFolder && (
            <button className="row entry full" onClick={() => modal('worktrees')}>
              Git worktrees
            </button>
          )}
        </>
      )}
      {dialog === 'machines' && <Hosts {...options} />}
      {['extensions', 'scripts'].includes(dialog) && <Scripts {...options} />}
      {['generate', 'dictate'].includes(dialog) && <Generate {...options} />}
      {dialog === 'gallery' && <Gallery {...options} />}
      {dialog === 'shortcuts' && <Leader {...options} go={go} />}
      {['console', 'scrap', 'guide', 'apps'].includes(dialog) && <Utility {...options} />}
      {dialog === 'updates' && (
        <>
          <strong>Installed version · OpenKey Studio {version}</strong>
          <p>
            Choose a newer OpenKey Studio app from a trusted source. Studio checks the version, bundle ID
            and local signature before asking to replace this copy. Your projects and settings stay in
            place.
          </p>
          {release && <p>{release.message}</p>}
          <label>
            <span>
              <input
                type="checkbox"
                checked={!!props.prefs.updateChecks}
                onChange={(e) => props.setPrefs({ ...props.prefs, updateChecks: e.target.checked })}
              />{' '}
              Check GitHub daily while Studio is open
            </span>
          </label>
          <button
            className="link"
            disabled={working}
            onClick={() => run(async () => found(await call('checkUpdates')))}
          >
            Check for updates
          </button>
          {release?.download && (
            <button className="button" onClick={() => run(() => call('external', release.download))}>
              Download {release.version}
            </button>
          )}
          <div className="row footer">
            <button
              className="button"
              onClick={() =>
                run(() => call('external', 'https://github.com/nishankaler/oks/releases'))
              }
            >
              View releases <ArrowUpRight />
            </button>
            <button
              className="button primary"
              disabled={working}
              onClick={() => run(() => call('upgrade'))}
            >
              Choose update…
            </button>
          </div>
        </>
      )}
      {working && (
        <div className="waiting">
          <Spinner />
          Working…
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </Modal>
  )
}
function Utility({ dialog, run, insert, notice, working }) {
  const [text, set] = useStored('scrap', '')
  const state = useLoad(async () => {
    if (dialog === 'apps') {
      const [apps, { rows }] = await Promise.all([call('apps'), call('connections')])
      return { apps, saved: rows.filter((r) => !r.disabled && !r.apps.length) }
    }
    return dialog === 'scrap' ? null : call(dialog === 'console' ? 'logs' : dialog)
  }, [dialog])
  if (dialog === 'scrap')
    return (
      <>
        <textarea
          className="scriptSource"
          value={text}
          autoFocus
          onChange={(e) => set(e.target.value)}
          placeholder="Notes saved on this Mac"
        />
        <div className="row footer">
          <button className="button" onClick={() => set('')}>
            Clear
          </button>
          <button className="button primary" onClick={() => insert(text)} disabled={!text}>
            Insert into draft
          </button>
        </div>
      </>
    )
  return (
    <Load state={state}>
      {(data) =>
        dialog === 'guide' ? <StudioGuide source={data} /> : dialog === 'apps' ? (
          <>
            {!data.apps.length && (
              <p>
                No interactive app views found. Check a saved connection or add an MCP server in Plugins →
                Apps. Tool-only connections are available in chat.
              </p>
            )}
            {data.apps.map((d) => (
              <button
                className="entry row full"
                key={d.server + d.tool}
                disabled={working}
                onClick={() =>
                  run(async () => {
                    await call('openApp', d.server, d.tool)
                    state.refresh()
                  })
                }
              >
                <AppIcon app={d} />
                {d.name} · {d.tool}
                {!d.connected && ' · Reconnect'}
              </button>
            ))}
            {data.saved.map((row) => (
              <button
                key={row.id}
                disabled={working}
                className="entry row full"
                onClick={() =>
                  run(async () => {
                    const tools = await call('checkService', row.id)
                    if (!tools) return
                    const apps = await call('apps')
                    if (!apps.some((app) => app.server === row.id))
                      notice(row.name + ' offers tools without interactive views.')
                    state.refresh()
                  })
                }
              >
                <AppIcon app={row} /> Check {row.name} for apps
              </button>
            ))}
            <button className="button" onClick={state.refresh}>
              Refresh
            </button>
          </>
        ) : (
          <>
            <pre className="extraOutput scroll">
              {Array.isArray(data) ? data.join('\n') || 'No log entries.' : data}
            </pre>
            {dialog === 'console' && (
              <div className="row footer">
                <button
                  className="button"
                  onClick={() =>
                    run(async () => {
                      await call('logs', 'clear')
                      state.refresh()
                    })
                  }
                >
                  Clear
                </button>
                <button className="button" onClick={state.refresh}>
                  Refresh
                </button>
                <button
                  className="button primary"
                  onClick={() =>
                    run(async () => {
                      if (await call('saveLogs')) notice('Log saved.')
                    })
                  }
                >
                  Export logs…
                </button>
              </div>
            )}
          </>
        )
      }
    </Load>
  )
}
const groups = {
  Workspace: {
    n: 'new',
    l: 'location',
    w: 'window',
    r: 'reopen-window',
    t: 'terminal',
    b: 'worktrees',
    h: 'guide',
    s: 'preferences',
    p: 'performance',
    c: 'console',
    u: 'updates',
  },
  Conversation: {
    i: 'inbox',
    k: 'search',
    a: 'archived',
    j: 'next',
    p: 'previous',
    b: 'back',
    f: 'forward',
    s: 'scrap',
    v: 'paste-summary',
    l: 'scrollbar',
    z: 'focus',
  },
  Tools: {
    g: 'generate',
    d: 'dictate',
    m: 'gallery',
    a: 'apps',
    e: 'extensions',
    s: 'scripts',
    p: 'machines',
    t: 'new-terminal',
    c: 'suspend',
    r: 'reload',
    u: 'usage',
  },
}
function Leader({ go, prefs, setPrefs, close, slot }) {
  const [index, move] = useState(0)
  const names = Object.keys(groups),
    name = names[index],
    choices = groups[name]
  useEffect(() => {
    const key = (e) => {
      if (e.metaKey && e.key === 'j') {
        e.preventDefault()
        return close()
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return
      if (/^[1-9]$/.test(e.key)) {
        e.preventDefault()
        return slot(e.key)
      }
      if (e.key === '[' || e.key === ']')
        move((index + (e.key === ']' ? 1 : -1) + names.length) % names.length)
      else if (e.key === '\\') setPrefs({ ...prefs, keyGrid: !prefs.keyGrid })
      else if (e.key === '?') setPrefs({ ...prefs, keyPending: !prefs.keyPending })
      else if (Object.hasOwn(choices, e.key)) go(choices[e.key])
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return (
    <>
      <div className="row">
        {names.map((n, i) => (
          <button key={n} className={'button ' + (i === index ? 'primary' : '')} onClick={() => move(i)}>
            {n}
          </button>
        ))}
      </div>
      <div className={'scroll leaderList ' + (prefs.keyGrid ? 'keyGrid' : '')}>
        {Object.entries(choices).map(([k, action]) => (
          <button key={k} className="row entry full left" onClick={() => go(action)}>
            <kbd>
              {prefs.keyPending ? '⌘J ' : ''}
              {k.toUpperCase()}
            </kbd>
            {action.replaceAll('-', ' ')}
          </button>
        ))}
      </div>
      <small>1–9 Chat · [ ] Group · \ Layout · ? Show prefix · ↑ ↓ Select · ↵ Run</small>
    </>
  )
}
function ShellJobs() {
  const [rows, set] = useState([])
  useEffect(() => {
    let active = true
    const tick = () => {
      if (!document.hidden)
        call('shellJobs')
          .then((rows) => {
            if (active) set(rows)
          })
          .catch(notify)
    }
    tick()
    const timer = setInterval(tick, 750)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [])
  const [id, select] = useState(null)
  return rows.map((row) => (
    <div key={row.id}>
      <button
        className="row entry full left"
        onClick={() => select(id === row.id ? null : row.id)}
        onKeyDown={(e) => {
          if (e.ctrlKey && e.key === 'd') {
            e.preventDefault()
            call('stopJob', row.id).catch(notify)
          }
        }}
      >
        <span className="grow">{row.label}</span>
        <small>{row.status}</small>
      </button>
      {id === row.id && (
        <>
          <pre className="extraOutput scroll">{row.output || 'No output yet'}</pre>
          {row.status === 'running' && (
            <button className="button" onClick={() => call('stopJob', row.id).catch(notify)}>
              Stop command
            </button>
          )}
        </>
      )}
    </div>
  ))
}
function ActivityList({ library, sessions, terminals, selectChat, close }) {
  const [, update] = useState(0)
  const rows = [
    ...(terminals?.list || []).map((t) => ({
      key: t.id,
      title: t.name,
      open: () => terminals.open(t.id),
      stop: () => {
        terminals.close(t.id)
        close()
      },
    })),
    ...library.chats
      .filter((c) => sessions[c.id]?.busy || c.parent)
      .map((c) => ({
        key: c.id,
        title: c.title,
        open: () => selectChat(c),
        stop: sessions[c.id]?.busy
          ? () =>
              call('stop', c.id)
                .then(() => update((i) => i + 1))
                .catch(notify)
          : undefined,
      })),
  ]
  return (
    <>
      <p>Use ↑ ↓ to select, Enter to open and Ctrl+D to stop a running item.</p>
      {rows.map((r) => (
        <button
          key={r.key}
          className="row entry left full"
          onClick={() => {
            close()
            r.open()
          }}
          onKeyDown={(e) => {
            if (e.ctrlKey && e.key === 'd' && r.stop) {
              e.preventDefault()
              r.stop()
            }
          }}
        >
          <span className="grow">{r.title}</span>
          {r.stop && <small>Running</small>}
          <ChevronRight />
        </button>
      ))}
      {!rows.length && <small>No open chats or terminal tabs in progress.</small>}
      <ShellJobs />
      <Jobs />
    </>
  )
}
function Jobs() {
  const [rows, set] = useState([]),
    [index, select] = useState(0)
  useEffect(() => {
    let alive = true
    const load = () => {
      if (!document.hidden)
        call('jobs')
          .then((data) => {
            if (alive) set(data)
          })
          .catch(notify)
    }
    load()
    const timer = setInterval(load, 300)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])
  if (!rows.length) return null
  return (
    <div
      className="scriptJobs"
      tabIndex={0}
      onKeyDown={(e) => {
        if (!['ArrowUp', 'ArrowDown', 'Delete', 'Backspace'].includes(e.key)) return
        e.preventDefault()
        if (e.key.startsWith('Arrow'))
          select((index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
        else call('cancelJob', rows[index % rows.length].id).catch(notify)
      }}
    >
      <small>Active requests · ↑ ↓ Select · Delete to cancel locally</small>
      {rows.map((r, i) => (
        <div
          key={r.id}
          onClick={() => select(i)}
          className={'row entry ' + (index % rows.length === i ? 'selected' : '')}
        >
          <Spinner />
          <span className="grow">{r.label}</span>
          <Icon title="Cancel request" onClick={() => call('cancelJob', r.id).catch(notify)}>
            <Square />
          </Icon>
        </div>
      ))}
    </div>
  )
}
function Scripts({ dialog, modal, run, insert, working }) {
  const list = useLoad(() => call('extensions'), [])
  const [which, pick] = useState(''),
    [input, setInput] = useState(''),
    [source, edit] = useState('return input'),
    [output, show] = useState('')
  const action = (action, id) =>
    run(async () => {
      try {
        await call('extensions', action, id)
      } finally {
        list.refresh()
      }
    })
  return (
    <>
      {dialog === 'extensions' ? (
        <>
          <p>Install a local JSON extension. Its commands run in isolation with the input you provide.</p>
          <Load state={list}>
            {(rows) =>
              rows.map((r) => (
                <section className="entry" key={r.id}>
                  <strong>
                    {r.name} · {r.version}
                  </strong>
                  <small>
                    {r.enabled ? (r.active ? 'Running' : 'Ready on demand') : 'Disabled'} ·{' '}
                    {r.commands.join(', ')}
                  </small>
                  {r.description && <p>{r.description}</p>}
                  {r.error && <p className="error">{r.error}</p>}
                  {r.available && <p>Update available · {r.available}</p>}
                  <div className="row extraRow">
                    {['toggle', 'check', 'update', 'remove'].map((op) => (
                      <button
                        className="button"
                        key={op}
                        disabled={working}
                        onClick={() => action(op, r.id)}
                      >
                        {op === 'toggle'
                          ? r.enabled
                            ? 'Disable'
                            : 'Enable'
                          : op[0].toUpperCase() + op.slice(1)}
                      </button>
                    ))}
                  </div>
                </section>
              ))
            }
          </Load>
          <div className="row footer">
            <button className="button" onClick={() => modal('scripts')}>
              Run scripts
            </button>
            <button className="button primary" onClick={() => action('add')}>
              Install extension…
            </button>
          </div>
        </>
      ) : (
        <>
          <label>
            Command
            <select value={which} onChange={(e) => pick(e.target.value)}>
              <option value="">JavaScript</option>
              {list.data
                ?.filter((r) => r.enabled)
                .flatMap((r) =>
                  r.commands.map((cmd) => (
                    <option key={r.id + cmd} value={r.id + ':' + cmd}>
                      {r.name} · {cmd}
                    </option>
                  ))
                )}
            </select>
          </label>
          {!which && (
            <label>
              Function body
              <textarea
                className="scriptSource"
                spellCheck={false}
                value={source}
                onChange={(e) => edit(e.target.value)}
              />
            </label>
          )}
          <label>
            Input · JSON or plain text
            <textarea value={input} onChange={(e) => setInput(e.target.value)} />
          </label>
          {output && <pre className="extraOutput scroll">{output}</pre>}
          <div className="row footer">
            <button className="button" onClick={() => modal('extensions')}>
              Extensions
            </button>
            {output && (
              <button className="button" onClick={() => insert(output)}>
                Insert result
              </button>
            )}
            <button
              className="button primary"
              disabled={working}
              onClick={() =>
                run(async () => {
                  let arg = input
                  try {
                    arg = JSON.parse(input)
                  } catch {}
                  show('')
                  const data = which
                    ? await call('invoke', ...which.split(':'), arg)
                    : await call('execute', source, arg)
                  show(typeof data === 'string' ? data : JSON.stringify(data, null, 2))
                })
              }
            >
              <Play /> Run
            </button>
          </div>
        </>
      )}
      <Jobs />
    </>
  )
}
function MachineTools({ host, remote, local, run, working, notice }) {
  const [from, source] = useState(''),
    [to, target] = useState(''),
    [pull, reverse] = useState(false)
  const [localPort, here] = useState(''),
    [remotePort, there] = useState('')
  const forwards = useLoad(() => call('machines', 'forwards'), [])
  const transfer = (op) =>
    run(async () => {
      const a = 'local:' + local + '/' + from,
        b = host + ':' + remote + '/' + to
      const data = await call('machines', op, ...(pull ? [b, a] : [a, b]))
      if (data) notice('Transfer complete.')
    })
  return (
    <details className="machineTools">
      <summary>Files and ports</summary>
      <p>
        Transfer a file between the open project on this Mac and the selected remote project. Choose a new
        destination path.
      </p>
      <label>
        This Mac
        <input value={from} onChange={(e) => source(e.target.value)} placeholder="Project file path" />
      </label>
      <label>
        {host}
        <input value={to} onChange={(e) => target(e.target.value)} placeholder="Remote project file path" />
      </label>
      <div className="row">
        <button className="button grow" onClick={() => reverse(!pull)}>
          {pull ? '← Receive' : 'Send →'}
        </button>
        {['copy', 'move'].map((op) => (
          <button
            key={op}
            className="button"
            disabled={working || !from || !to || !local || !remote}
            onClick={() => transfer(op)}
          >
            {op === 'copy' ? 'Copy' : 'Move'}
          </button>
        ))}
      </div>
      <p>Forward a local port to a loopback service on {host}.</p>
      <div className="row">
        <input
          type="number"
          min="1"
          max="65535"
          placeholder="Local"
          value={localPort}
          onChange={(e) => here(e.target.value)}
        />
        <input
          type="number"
          min="1"
          max="65535"
          placeholder="Remote"
          value={remotePort}
          onChange={(e) => there(e.target.value)}
        />
        <button
          className="button"
          disabled={working}
          onClick={() =>
            run(async () => {
              await call('machines', 'forward', host, localPort, remotePort)
              forwards.refresh()
            })
          }
        >
          Forward
        </button>
      </div>
      {forwards.data
        ?.filter((f) => f.host === host)
        .map((f) => (
          <div className="row entry" key={f.id}>
            <span className="grow">
              {f.from} → {f.to}
            </span>
            <button
              className="link"
              onClick={() =>
                run(async () => {
                  await call('machines', 'unforward', f.id)
                  forwards.refresh()
                })
              }
            >
              Stop
            </button>
          </div>
        ))}
    </details>
  )
}
function Hosts({ run, working, insert, project: local, notice }) {
  const list = useLoad(() => call('machines'), [])
  const [host, edit] = useState(''),
    [id, choose] = useState(''),
    [project, pick] = useState(''),
    [model, select] = useState(''),
    [chat, resume] = useState(''),
    [text, set] = useState(''),
    [reply, show] = useState(''),
    [data, update] = useState(null)
  const change = (...args) =>
    run(async () => {
      await call('machines', ...args)
      list.refresh()
      edit('')
      choose('')
    })
  function connect(row) {
    run(async () => {
      const projects = await call('remote', row.id, ['projects'])
      const models = await call('remote', row.id, ['models'])
      const chats = await call('remote', row.id, ['sessions'])
      update({ row, projects, models, chats })
      pick(projects[0]?.id || '')
      select(models[0]?.id || '')
      resume('')
      show('')
    })
  }
  if (data)
    return (
      <>
        <button className="link" onClick={() => update(null)}>
          ‹ All machines
        </button>
        <h3>{data.row.host}</h3>
        <label>
          Remote project
          <select
            value={project}
            onChange={(e) => {
              pick(e.target.value)
              resume('')
            }}
          >
            {data.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.noFolder ? 'No folder' : p.root}
              </option>
            ))}
          </select>
        </label>
        <MachineTools
          key={project}
          {...{ working, notice, run }}
          host={data.row.host}
          local={local?.noFolder ? null : local?.id}
          remote={data.projects.find((p) => p.id === project && !p.noFolder)?.id || null}
        />
        <label>
          Conversation
          <select value={chat} onChange={(e) => resume(e.target.value)}>
            <option value="">New chat</option>
            {data.chats
              .filter((c) => c.project === project && !c.archived)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
          </select>
        </label>
        {!chat && (
          <label>
            Model
            <select value={model} onChange={(e) => select(e.target.value)}>
              {data.models.map((m) => (
                <option key={m.id} value={m.id}>
                  <ModelIcon model={m.model} />
                  <span>{m.model} · {modelSummary(m)}</span>
                </option>
              ))}
            </select>
          </label>
        )}
        {reply && <pre className="extraOutput scroll">{reply}</pre>}
        <textarea
          value={text}
          onChange={(e) => set(e.target.value)}
          placeholder="Ask about the remote project…"
        />
        <div className="row footer">
          {reply && (
            <button className="button" onClick={() => insert(reply)}>
              Insert reply
            </button>
          )}
          <button
            disabled={working || !text.trim() || !project || (!model && !chat)}
            className="button primary"
            onClick={() =>
              run(async () => {
                const r = await call(
                  'remote',
                  data.row.id,
                  chat ? ['continue', chat, text] : ['run', project, model, text]
                )
                show(r.text || r.status)
                if (!chat)
                  update({
                    ...data,
                    chats: [...data.chats, { id: r.id, project, title: text.slice(0, 40) }],
                  })
                resume(r.id)
                set('')
              })
            }
          >
            Send read-only request
          </button>
        </div>
      </>
    )
  return (
    <>
      <p>
        Connect to another Mac with Studio, Local commands and Node installed. Use a trusted host from your
        SSH configuration.
      </p>
      <Load state={list}>
        {(rows) =>
          rows.map((row) => (
            <div className="entry row" key={row.id}>
              <button className="row grow left" onClick={() => connect(row)}>
                <Server />
                {row.host}
                <small>{row.version}</small>
              </button>
              <button
                className="link"
                onClick={() => {
                  edit(row.host)
                  choose(row.id)
                }}
              >
                Edit
              </button>
              <button className="link" onClick={() => change('remove', row.id)}>
                Remove
              </button>
            </div>
          ))
        }
      </Load>
      <form
        className="row footer"
        onSubmit={(e) => {
          e.preventDefault()
          change(...(id ? ['update', id, host] : ['add', host]))
        }}
      >
        <input required value={host} placeholder="SSH host alias" onChange={(e) => edit(e.target.value)} />
        <button className="button primary" disabled={working}>
          {id ? 'Update' : 'Pair Mac'}
        </button>
      </form>
    </>
  )
}
function Generate({ dialog, models, run, working, insert, modal, close, runCommand }) {
  const providers = models.filter((m) => m.base && ['chat', 'responses'].includes(m.protocol || 'chat'))
  const [provider, pick] = useState(providers[0]?.id || '')
  const [kind, choose] = useState(dialog === 'dictate' ? 'dictation' : 'image')
  const [defaults, save] = useStored('mediaModels', {})
  const model = defaults[provider + kind] || ''
  const [prompt, set] = useState(''),
    [recording, record] = useState(false),
    [audio, store] = useState()
  const rec = useRef(),
    alive = useRef(true)
  function stop() {
    const r = rec.current
    if (r?.state === 'recording') r.stop()
    r?.stream.getTracks().forEach((t) => t.stop())
    call('microphone', false).catch(notify)
  }
  useEffect(
    () => () => {
      alive.current = false
      stop()
    },
    []
  )
  async function capture() {
    await call('microphone', true)
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!alive.current) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      const r = (rec.current = new MediaRecorder(stream, { mimeType: 'audio/webm' }))
      const chunks = []
      r.ondataavailable = (e) => chunks.push(e.data)
      const timer = setTimeout(stop, 180000)
      r.onstop = async () => {
        clearTimeout(timer)
        record(false)
        store(new Uint8Array(await new Blob(chunks).arrayBuffer()))
      }
      r.start()
      record(true)
      store(null)
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop())
      throw e
    } finally {
      await call('microphone', false)
    }
  }
  if (!providers.length)
    return (
      <>
        <p>
          Connect a compatible direct provider for{' '}
          {kind === 'dictation' ? 'speech transcription' : 'image and video generation'}. Its existing API
          base and credential will be used.
        </p>
        <button
          className="button primary"
          onClick={() => {
            close()
            runCommand('provider')
          }}
        >
          Connect provider
        </button>
      </>
    )
  return (
    <>
      {kind !== 'dictation' && (
        <div className="row">
          {['image', 'video'].map((k) => (
            <button key={k} className={'button ' + (kind === k ? 'primary' : '')} onClick={() => choose(k)}>
              {k === 'video' ? 'Video' : 'Image'}
            </button>
          ))}
        </div>
      )}
      <label>
        Connection
        <select value={provider} onChange={(e) => pick(e.target.value)}>
          {providers.map((p) => (
            <option value={p.id} key={p.id}>
              {p.keyLabel} · {p.base}
            </option>
          ))}
        </select>
      </label>
      <label>
        Model ID
        <input
          value={model}
          onChange={(e) => save({ ...defaults, [provider + kind]: e.target.value })}
          placeholder={'Enter a ' + kind + ' model ID'}
        />
      </label>
      {kind === 'dictation' ? (
        <>
          <p>Record up to three minutes. Review the destination before sending audio for transcription.</p>
          <button className="button" disabled={working} onClick={() => (recording ? stop() : run(capture))}>
            {recording ? (
              <>
                <Square /> Stop recording
              </>
            ) : (
              <>
                <Mic />
                {audio ? 'Record again' : 'Record'}
              </>
            )}
          </button>
        </>
      ) : (
        <label>
          Prompt
          <textarea
            value={prompt}
            onChange={(e) => set(e.target.value)}
            placeholder={'Describe the ' + kind + '…'}
          />
        </label>
      )}
      <div className="row footer">
        {kind !== 'dictation' && (
          <button className="button" onClick={() => modal('gallery')}>
            Gallery
          </button>
        )}
        <button
          disabled={working || !model.trim() || (kind === 'dictation' ? !audio : !prompt.trim())}
          className="button primary"
          onClick={() =>
            run(async () => {
              const result = await call('generate', { provider, model, kind, prompt, audio })
              if (kind === 'dictation') insert(result)
              else modal('gallery')
            })
          }
        >
          {kind === 'dictation' ? 'Transcribe into draft' : 'Generate ' + kind}
        </button>
      </div>
      <Jobs />
    </>
  )
}
function Gallery({ start, modal, run }) {
  const rows = useLoad(() => call('mediaList'), [])
  const [selection, pick] = useState(start)
  const name = selection || rows.data?.[0]?.name
  const data = useLoad(() => (name ? call('mediaRead', name) : null), [name])
  const video = useRef()
  const [pip, set] = useState(false)
  return (
    <Load state={rows}>
      {(items) => (
        <>
          {!items.length ? (
            <p>Images and videos you generate on this Mac will appear here.</p>
          ) : (
            <>
              <select aria-label="Saved media" value={name} onChange={(e) => pick(e.target.value)}>
                {items.map((i) => (
                  <option key={i.name} value={i.name}>
                    {new Date(i.time).toLocaleString()} · {i.name.slice(-8)}
                  </option>
                ))}
              </select>
              <Load state={data}>
                {(url) =>
                  name.endsWith('.mp4') ? (
                    <video
                      ref={video}
                      className="generated"
                      controls
                      src={url}
                      onEnterPictureInPicture={() => set(true)}
                      onLeavePictureInPicture={() => set(false)}
                    />
                  ) : (
                    <img className="generated" src={url} />
                  )
                }
              </Load>
            </>
          )}
          <div className="row footer">
            {name?.endsWith('.mp4') && (
              <>
                <Icon
                  title={pip ? 'Close picture in picture' : 'Picture in picture'}
                  onClick={() =>
                    run(async () => {
                      if (document.pictureInPictureElement) {
                        await document.exitPictureInPicture()
                        set(false)
                      } else {
                        await video.current.requestPictureInPicture()
                        set(true)
                      }
                    })
                  }
                >
                  <PictureInPicture2 />
                </Icon>
                <Icon
                  title="Expand video"
                  onClick={() =>
                    run(async () => {
                      if (document.pictureInPictureElement) await document.exitPictureInPicture()
                      set(false)
                      await video.current.requestFullscreen()
                    })
                  }
                >
                  <Maximize2 />
                </Icon>
              </>
            )}
            {name && (
              <button className="button" onClick={() => call('mediaReveal', name).catch(notify)}>
                Show in Finder
              </button>
            )}
            <button className="button primary" onClick={() => modal('generate')}>
              Generate…
            </button>
          </div>
        </>
      )}
    </Load>
  )
}
