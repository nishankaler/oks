import { SpecLine, ModelInfo, modelSummary } from './model-specs'
import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { ArrowRight, Check, File, Plus, ShieldCheck, Eye, Trash2, FolderOpen } from 'lucide-react'
import { call, useLoad, Modal, Filter, Icon, Load, Spinner } from './ui'
import { modelLabel } from '../main/model-label.cjs'
import { AppIcon } from './app-icon'
import { ModelIcon } from './model-icon'

// Discovered IDs are suggestions. A provider can also accept a manually entered ID.
function ModelId({ ids }) {
  const [value, setValue] = useState('')
  const [open, show] = useState(false)
  const [active, highlight] = useState(-1)
  const input = useRef(null)
  const list = useRef(null)
  const query = value.toLowerCase()
  const matches = ids.filter(({ id }) => id.toLowerCase().includes(query))
  const selected = ids.find(({ id }) => id === value.trim()) || { id: value.trim() }
  const visible = open && matches.length > 0
  useLayoutEffect(() => {
    if (ids.length) {
      input.current.focus()
      show(true)
    }
    highlight(-1)
  }, [ids])
  useLayoutEffect(() => {
    const menu = list.current
    if (visible) menu.showPopover()
    else menu.hidePopover()
  }, [visible])
  useLayoutEffect(() => {
    if (visible && active >= 0) list.current.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active, visible])
  function close() {
    show(false)
    highlight(-1)
  }
  function choose(id) {
    setValue(id)
    close()
  }
  function navigate(e) {
    if (e.nativeEvent.isComposing || !matches.length) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const last = matches.length - 1
      show(true)
      highlight(
        e.key === 'ArrowDown' ? Math.min(active + 1, last) : active < 0 ? last : Math.max(0, active - 1)
      )
    } else if (visible && e.key === 'Enter' && matches[active]) choose(matches[active].id)
    else if (visible && e.key === 'Escape') close()
    else return
    e.preventDefault()
  }
  return (
    <>
      <label>
        Model ID
        <input
          ref={input}
          name="model"
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-controls="providerModels"
          aria-expanded={visible}
          aria-activedescendant={visible && active >= 0 ? 'suggestion-' + active : undefined}
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            highlight(-1)
            show(true)
          }}
          onFocus={() => show(true)}
          onClick={() => show(true)}
          onBlur={close}
          onKeyDown={navigate}
          required
          maxLength={200}
          placeholder="Use the exact model name"
        />
      </label>
      {value.trim() && <ModelInfo key={selected.id} model={selected} />}
      <div
        ref={list}
        id="providerModels"
        className="modelSuggestions"
        popover="manual"
        role="listbox"
        aria-label="Discovered models"
        onMouseDown={(e) => e.preventDefault()}
      >
        {visible &&
          matches.map(({ id, specs }, i) => (
            <div
              key={id}
              role="option"
              id={'suggestion-' + i}
              aria-selected={i === active}
              onClick={() => choose(id)}
            >
              <ModelIcon model={id} />
              <span>
                {id}
                <SpecLine model={{ id, specs }} />
              </span>
            </div>
          ))}
      </div>
    </>
  )
}

export function Provider({ keys, save, close, choose }) {
  const [busy, set] = useState(false),
    [error, fail] = useState('')
  const [ids, choices] = useState([])
  const direct = keys.filter((k) => k.base && k.protocol !== 'chatgpt')
  return (
    <Modal title="Model providers" close={close}>
      {direct.map((k) => (
        <div className="entry row" key={k.id}>
          <button
            className="grow left"
            onClick={() => {
              choose(k.id)
              close()
            }}
          >
            <ModelIcon model={k.model} />
            <b>{modelLabel(k.model)}</b>
            <small>
              {k.label} · {k.base}
            </small>
            <SpecLine model={k} />
          </button>
          <Icon
            title="Disconnect model"
            onClick={async () => {
              try {
                save(await call('disconnectModel', k.id))
              } catch (e) {
                fail(e.message)
              }
            }}
          >
            <Trash2 />
          </Icon>
        </div>
      ))}
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          set(true)
          try {
            const result = await call('connectModel', Object.fromEntries(new FormData(e.currentTarget)))
            if (result) {
              save(result.keys)
              choose(result.id)
              close()
            }
          } catch (e) {
            fail(e.message)
          } finally {
            set(false)
          }
        }}
      >
        <p>
          Connect a model API using its versioned base URL. Select its model in any chat to send messages
          and tool results directly to that provider.
        </p>
        <label>
          API format
          <select name="protocol" onChange={() => choices([])}>
            <option value="chat">Chat Completions</option>
            <option value="responses">Responses</option>
            <option value="messages">Anthropic Messages</option>
            <option value="gemini">Gemini Generate Content</option>
          </select>
        </label>
        <label>
          API base URL
          <input
            autoFocus
            type="url"
            required
            name="base"
            onChange={() => choices([])}
            placeholder="https://api.example.com/v1"
          />
        </label>
        <ModelId ids={ids} />
        <label>
          Provider name
          <input name="label" maxLength={60} placeholder="Optional" />
        </label>
        <label>
          API key
          <input name="key" type="password" autoComplete="off" placeholder="Optional for local servers" />
        </label>
        <small>Keys are encrypted on this Mac. Use OpenKey sign-in for prepaid models.</small>
        {error && <p className="error">{error}</p>}
        <div className="row footer">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={async (e) => {
              const form = e.currentTarget.form
              const data = Object.fromEntries(new FormData(form))
              set(true)
              fail('')
              try {
                const found = await call('discoverModels', data)
                if (
                  found &&
                  data.base === form.elements.base.value &&
                  data.protocol === form.elements.protocol.value
                ) {
                  choices(found)
                }
              } catch (e) {
                fail(e.message)
              } finally {
                set(false)
              }
            }}
          >
            {ids.length ? ids.length + ' models found' : 'Find models'}
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? <Spinner /> : 'Connect model'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Agents({ current, agents, select, close, refresh }) {
  const [creating, create] = useState(false),
    [error, fail] = useState('')
  return (
    <Modal title={creating ? 'Create an agent' : 'Choose an agent'} close={close}>
      {creating ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            const { name, prompt, access } = Object.fromEntries(new FormData(e.currentTarget))
            try {
              const id = await call('saveProfile', name, prompt, access)
              refresh()
              select(id)
              close()
            } catch (e) {
              fail(e.message)
            }
          }}
        >
          <label>
            Name
            <input required name="name" maxLength={40} placeholder="Documentation editor" autoFocus />
          </label>
          <label>
            Instructions
            <textarea
              name="prompt"
              required
              maxLength={15000}
              rows={5}
              placeholder="What should this agent focus on?"
            />
          </label>
          <label>
            Access
            <select name="access">
              <option value="read">Read Only</option>
              <option value="edit">Request Permission for Changes</option>
            </select>
          </label>
          <small>
            Personal agents are available across projects. Edit their Markdown files from Settings.
          </small>
          {error && <p className="error">{error}</p>}
          <div className="row footer">
            <button type="button" className="button" onClick={() => create(false)}>
              Back
            </button>
            <button className="button primary">Save agent</button>
          </div>
        </form>
      ) : (
        <>
          {agents.map((a) => (
            <div key={a.id}>
              <button
                className="row entry full left"
                onClick={() => {
                  select(a.id)
                  close()
                }}
              >
                {a.readOnly ? <Eye /> : <ShieldCheck />}
                <span className="grow">
                  <strong>{a.name}</strong>
                  <small>
                    {a.description}
                    {a.file ? ' · ' + a.file : ''}
                  </small>
                </span>
                {current === a.id && <Check />}
              </button>
              {a.source && (
                <details className="action">
                  <summary>View instructions</summary>
                  <pre>{a.prompt}</pre>
                </details>
              )}
            </div>
          ))}
          <div className="row footer">
            <button className="button" onClick={refresh}>
              Reload
            </button>
            <button className="button" onClick={() => call('revealFolder', 'agents')}>
              <FolderOpen />
              Agents folder
            </button>
            <button className="button primary" onClick={() => create(true)}>
              <Plus />
              New agent
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
import { findThreadSearchOccurrences } from '../main/shared/threadSearch.mjs'
export function Jump({ items, jump, close }) {
  const [q, filter] = useState('')
  const term = q.trim().slice(0, 256)
  const matches = items.flatMap((m) => {
    if (!['userMessage', 'agentMessage'].includes(m.type)) return []
    const lengths = []
    const hits = findThreadSearchOccurrences(m.text, term, lengths)
    if (term && !hits.length) return []
    const pos = hits[0] ?? 0
    return [{ ...m, pos, length: lengths[0] || 0, total: hits.length }]
  })
  return (
    <Modal title="Jump to message" close={close}>
      <Filter focus value={q} set={filter} placeholder="Find in this chat" />
      <div className="jumpList scroll">
        {matches.map((m) => (
          <button
            key={m.id}
            className="entry left full"
            onClick={() => {
              close()
              jump(m.id)
            }}
          >
            <span className="grow">
              <strong>{m.type === 'userMessage' ? 'You' : 'OpenKey'}</strong>
              {m.total > 1 && <small>{m.total} matches</small>}
              <small>
                {m.text.slice(Math.max(0, m.pos - 45), m.pos)}
                <mark>{m.text.slice(m.pos, m.pos + m.length)}</mark>
                {m.text.slice(m.pos + m.length, m.pos + m.length + 135)}
              </small>
            </span>
            <ArrowRight />
          </button>
        ))}
        {!matches.length && <div className="empty">No matching messages</div>}
      </div>
    </Modal>
  )
}
export function QuickOpen({ project, open, close }) {
  const [q, filter] = useState(''),
    [index, highlight] = useState(0)
  const state = useLoad(() => call('findFiles', project, q.split(':')[0]), [project, q])
  const files = (state.data || []).filter((f) => !f.dir)
  function choose(f) {
    if (f) open(f.path, parseInt(q.split(':')[1]) || undefined)
  }
  useEffect(() => {
    document.querySelector('.jumpList .chosen')?.scrollIntoView({ block: 'nearest' })
  }, [index])
  return (
    <Modal title="Quick open" close={close}>
      <div
        onKeyDown={(e) => {
          if (e.key === 'Enter') choose(files[index])
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            highlight(Math.max(0, Math.min(files.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1))))
          }
        }}
      >
        <Filter
          value={q}
          set={(v) => {
            filter(v)
            highlight(0)
          }}
          placeholder="Filename or path:line"
          focus
        />
        <div className="jumpList scroll">
          <Load state={state}>
            {() =>
              files.length ? (
                files.map((f, i) => (
                  <button
                    className={'entry full left ' + (i === index ? 'chosen' : '')}
                    key={f.path}
                    onClick={() => choose(f)}
                  >
                    <File />
                    <span className="grow">{f.path}</span>
                  </button>
                ))
              ) : (
                <div className="empty">No files found</div>
              )
            }
          </Load>
        </div>
      </div>
    </Modal>
  )
}

function ScheduleReview({ project, row, run, back, open }) {
  const state = useLoad(() => call('scheduleReview', project, row.id, run.id), [run.id])
  const [busy, set] = useState(false)
  const [error, fail] = useState('')
  async function finish(action) {
    set(true)
    fail('')
    try {
      if (await call('scheduleReview', project, row.id, run.id, action, state.data.token)) back()
    } catch (e) {
      fail(e.message)
    } finally {
      set(false)
    }
  }
  return (
    <>
      <p>
        {row.name} · {new Date(run.time).toLocaleString()}. Apply adds these changes to your project without
        committing them.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <Load state={state}>
        {(data) => (
          <>
            <pre className="patchPreview scroll" style={{ maxHeight: '50vh' }}>
              {data.patch.split('\n').map((line, i) => (
                <div key={i} className={lineClass(line)}>
                  {line || ' '}
                </div>
              ))}
            </pre>
            {data.truncated && (
              <p>This is only the first part. Open the chat to see every file before you apply.</p>
            )}
          </>
        )}
      </Load>
      <div className="row footer">
        <button className="button" onClick={back}>
          Back
        </button>
        <button className="button" onClick={() => open(run.id)}>
          Open chat
        </button>
        <button className="button" disabled={busy || !state.data} onClick={() => finish('discard')}>
          Discard
        </button>
        <button className="button primary" disabled={busy || !state.data} onClick={() => finish('apply')}>
          Apply to project
        </button>
      </div>
    </>
  )
}
function lineClass(line) {
  if (line.startsWith('diff --git ')) return 'fileRow'
  if (line.startsWith('+++') || line.startsWith('---')) return ''
  return line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : ''
}

export function Automations({ project, models, preferred, close, open }) {
  const state = useLoad(() => call('schedules', project), [project])
  const [creating, create] = useState(false)
  const [reviewing, review] = useState(null)
  const [error, fail] = useState('')
  const [busy, set] = useState(false)
  const first = new Date(creating?.when > Date.now() ? creating.when : Date.now() + 3600000)
  const local = new Date(first.getTime() - first.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  async function update(id, action) {
    try {
      await call('scheduleChange', project, id, action)
      state.refresh()
    } catch (e) {
      fail(e.message)
    }
  }
  if (reviewing)
    return (
      <Modal title="Review scheduled changes" close={close}>
        <ScheduleReview
          project={project}
          {...reviewing}
          open={(id) => {
            close()
            open(id)
          }}
          back={() => {
            review(null)
            state.refresh()
          }}
        />
      </Modal>
    )
  return (
    <Modal title={creating ? 'Schedule a task' : 'Project automations'} close={close}>
      <p>
        Run project tasks while Studio is running. Each run starts a chat. Read-only tasks use up to six
        model requests, and tasks that edit use up to 30. Missed runs are combined into one.
      </p>
      {error && <p className="error">{error}</p>}
      {creating ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            const data = Object.fromEntries(new FormData(e.currentTarget))
            if (creating.id) data.id = creating.id
            data.when = new Date(data.when).getTime()
            data.edits = data.edits === 'yes'
            set(true)
            fail('')
            try {
              if (await call('schedule', project, data)) {
                create(false)
                state.refresh()
              }
            } catch (e) {
              fail(e.message)
            } finally {
              set(false)
            }
          }}
        >
          <label>
            Task name
            <input
              required
              autoFocus
              name="name"
              defaultValue={creating.name}
              maxLength={80}
              placeholder="Review changes"
            />
          </label>
          <label>
            Instructions
            <textarea
              required
              name="text"
              defaultValue={creating.text}
              maxLength={10000}
              placeholder="Check the latest changes for regressions and missing tests."
            />
          </label>
          <label>
            Model
            <select name="model" defaultValue={creating.model || preferred || ''} required>
              <option value="">Choose a model</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  <ModelIcon model={m.model} />
                  <span>
                    {m.label} · {m.keyLabel} · {modelSummary(m)}
                  </span>
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            <label className="grow">
              Start on this Mac
              <input required type="datetime-local" name="when" defaultValue={local} />
            </label>
            <label>
              Repeat
              <select name="frequency" defaultValue={creating.frequency}>
                <option value="once">Once</option>
                <option value="hourly">Every hour</option>
                <option value="daily">Every 24 hours</option>
                <option value="weekly">Every 7 days</option>
              </select>
            </label>
          </div>
          <label>
            Changes
            <select name="edits" defaultValue={creating.edits ? 'yes' : 'no'}>
              <option value="no">Read only</option>
              <option value="yes">Edit files in a separate copy</option>
            </select>
            <small>
              Edits start from your last commit and go in a new Git worktree. Your own files don’t change
              until you review and apply them. Tasks can’t run commands.
            </small>
          </label>
          <div className="row footer">
            <button className="button" type="button" onClick={() => create(false)}>
              Cancel
            </button>
            <button className="button primary" disabled={busy}>
              Review task
            </button>
          </div>
        </form>
      ) : (
        <>
          <Load state={state}>
            {(rows) =>
              rows.length ? (
                rows.map((r) => (
                  <div className="entry row" key={r.id}>
                    <span className="grow">
                      <strong>{r.name}</strong>
                      <small>
                        {r.running
                          ? 'Running'
                          : r.enabled
                            ? 'Next · ' + new Date(r.when).toLocaleString()
                            : r.error || (r.count && r.frequency === 'once' ? 'Completed' : 'Paused')}
                      </small>
                      <small>
                        {r.frequency} · {r.edits ? 'Edits files' : 'Read only'} · {r.count} runs
                      </small>
                      <details className="action">
                        <summary>Instructions</summary>
                        <p>{r.text}</p>
                        <div className="row">
                          <button className="button" disabled={r.running} onClick={() => create(r)}>
                            Edit
                          </button>
                          <button
                            className="button"
                            disabled={r.running}
                            onClick={() => update(r.id, 'run')}
                          >
                            Run now
                          </button>
                        </div>
                        {r.history?.map((h) => (
                          <button key={h.id} className="entry full left" onClick={() => open(h.id)}>
                            {new Date(h.time).toLocaleString()} · {h.status || 'Started'}
                            {h.manual ? ' · Manual' : ''}
                            {h.files > 0
                              ? ' · ' + h.files + (h.files === 1 ? ' file' : ' files') + ' to review'
                              : h.files === 0
                                ? h.review
                                  ? ' · Changes ' + h.review
                                  : ' · No changes'
                                : ''}
                          </button>
                        ))}
                      </details>
                    </span>
                    {r.history?.some((h) => h.files > 0) && (
                      <button
                        className="button primary"
                        disabled={r.running}
                        onClick={() => review({ row: r, run: r.history.find((h) => h.files > 0) })}
                      >
                        Review changes
                      </button>
                    )}
                    {r.chat && (
                      <button
                        className="button"
                        onClick={() => {
                          close()
                          open(r.chat)
                        }}
                      >
                        Last chat
                      </button>
                    )}
                    {!(r.count && r.frequency === 'once') && (
                      <button
                        className="button"
                        onClick={() => update(r.id, r.enabled ? 'pause' : 'resume')}
                      >
                        {r.enabled ? 'Pause' : 'Resume'}
                      </button>
                    )}
                    <Icon title="Remove schedule" onClick={() => update(r.id, 'remove')}>
                      <Trash2 />
                    </Icon>
                  </div>
                ))
              ) : (
                <div className="empty">No tasks scheduled for this project</div>
              )
            }
          </Load>
          <div className="row footer">
            <button className="button" onClick={state.refresh}>
              Refresh
            </button>
            <button className="button primary" onClick={() => create(true)}>
              <Plus />
              New task
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}

export function Branches({ project, current, close, done }) {
  const state = useLoad(() => call('branches', project.id), [project.id])
  const [q, filter] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  async function choose(name, create = false) {
    wait(true)
    fail('')
    try {
      if (await call('switchBranch', project.id, name, create)) done()
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="Git branches" close={close}>
      <Filter focus value={q} set={filter} placeholder="Find or create a local branch" />
      <Load state={state}>
        {(rows) => (
          <div className="jumpList scroll">
            {q.trim() && !rows.includes(q.trim()) && (
              <button className="row entry full" disabled={busy} onClick={() => choose(q.trim(), true)}>
                <Plus />
                Create {q.trim()}
              </button>
            )}
            {rows
              .filter((n) => n.toLowerCase().includes(q.trim().toLowerCase()))
              .map((n) => (
                <button
                  className="row entry full left"
                  key={n}
                  disabled={busy || n === current}
                  onClick={() => choose(n)}
                >
                  <span className="grow">{n}</span>
                  {n === current && <Check />}
                </button>
              ))}
          </div>
        )}
      </Load>
      {error && <p className="error">{error}</p>}
    </Modal>
  )
}

export function WebSearch({ close, choose, go }) {
  const state = useLoad(async () => {
    const [{ rows }, models] = await Promise.all([call('connections'), call('keys')])
    return { rows, models }
  })
  return (
    <Modal title="Web search" close={close}>
      <p>
        Choose a search tool or a direct Responses model with web search. Check what the provider can
        access. Searches may incur charges.
      </p>
      <Load state={state}>
        {({ rows, models }) => {
          const options = rows
            .filter((r) => !r.disabled)
            .flatMap((row) =>
              row.tools
                .filter((tool) => /search/i.test(tool))
                .map((tool) => ({
                  id: JSON.stringify([row.id, tool]),
                  kind: 'web',
                  provider: row.provider,
                  name: row.name + ' · ' + tool,
                }))
            )
          for (const m of models.filter((m) => m.base && m.protocol === 'responses'))
            options.push({
              id: JSON.stringify(['responses', m.id]),
              kind: 'web',
              name: m.label + ' · ' + m.model,
            })
          return options.length ? (
            options.map((o) => (
              <button
                className="entry left full"
                key={o.id}
                onClick={() => {
                  choose(o)
                  close()
                }}
              >
                {o.provider && <AppIcon app={o} />}
                {o.name}
              </button>
            ))
          ) : (
            <div className="empty">No search tools connected</div>
          )
        }}
      </Load>
      <div className="row footer">
        <button
          className="button primary"
          onClick={() => {
            close()
            go('MCP servers')
          }}
        >
          Manage MCP servers
        </button>
      </div>
    </Modal>
  )
}
export function Help({ close }) {
  return (
    <Modal title="Studio shortcuts" close={close}>
      {[
        ['Commands', '⇧⌘P'],
        ['Choose an agent', '/agent'],
        ['Cycle agents', '⇧Tab'],
        ['Cycle effort', '⌃T'],
        ['Favorite models', '/model · F2'],
        ['Search conversations', '⌘K'],
        ['Find in chat', '⌘F'],
        ['Quick open', '⌘P'],
        ['Find in project', '⇧⌘F'],
        ['Next chat tab', '⌃Tab'],
        ['Select chat tab', '⌘1–9, 0'],
        ['Model presets', '⌥⌘1–9'],
        ['Back or forward', '⌘[ / ⌘]'],
        ['Previous or next message', '⌥⌘↑ / ↓'],
        ['Inbox', '⇧⌘I'],
        ['Usage', '⇧⌘U'],
        ['Reopen chat', '⇧⌘T'],
        ['Toggle terminal', '⌃\u0060'],
        ['Schedule a review', '/automations'],
        ['Manage providers', '/provider'],
        ['Ask a side question', '/btw'],
        ['Stash and restore draft', '/stash · /pop'],
        ['Review changes', '/diff'],
        ['Restore an edit', '/undo · /redo'],
      ].map(([label, key]) => (
        <div key={key} className="row shortcut">
          <span className="grow">{label}</span>
          <kbd>{key}</kbd>
        </div>
      ))}
    </Modal>
  )
}
