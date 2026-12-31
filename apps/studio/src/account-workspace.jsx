import { useEffect, useState, useRef, useSyncExternalStore } from 'react'
import { GitFork, MessageCircle, Palette } from 'lucide-react'
import { Modal, call } from './ui'
import { AccountAvatar, AppearanceEditor } from './account-avatar'
import { appearance, branchRequest, draftKey, sendTurn, visibleTurn } from './account-records.mjs'
import './account-workspace.css'

const key = (row) => row.source + '/' + row.model

// The sidebar yields polling to the open workspace. Only the selected thread's
// messages are read, and neither surface sends messages to the local runner.
function useRecords(owner, { paused = false, selected = '', pending = false, live = false }) {
  const [data, setData] = useState({ records: [], models: [], computers: [] })
  const [chat, setChat] = useState()
  const [offline, setOffline] = useState(false)
  const [revision, bump] = useState(0)
  const record = data.records.find((row) => row.id === selected)
  const current = record && chat?.id === selected && (chat.version >= record.version || live) ? chat : null
  // A panel reopened mid-turn still needs its first snapshot. A mounted
  // panel with the selected transcript doesn't need to poll during a stream.
  const suspended = paused || (live && !!current)

  useEffect(() => {
    if (suspended) return
    let generation = 0
    let timer
    let known = current
    async function sync() {
      const run = ++generation
      clearTimeout(timer)
      if (document.hidden || !document.hasFocus()) return
      let busy = pending
      try {
        const result = await call('accountChat', owner, { op: 'list' })
        if (run !== generation) return
        setData({ ...result, loaded: true })
        busy ||= result.records.some((row) => row.busy)
        const item = result.records.find((row) => row.id === selected)
        if (!item) {
          known = null
          setChat(null)
        } else if (item.version !== known?.version || item.busy !== known?.busy) {
          const detail = await call('accountChat', owner, { op: 'read', id: item.id })
          if (run !== generation) return
          if (detail.id !== item.id || detail.version < item.version || !Array.isArray(detail.items))
            throw Error('Conversation changed. Refreshing…')
          known = detail
          setChat(detail)
        }
        setOffline(false)
      } catch {
        if (run !== generation) return
        setOffline(true)
      }
      timer = setTimeout(sync, busy ? 1200 : 8000)
    }
    function pause() {
      generation++
      clearTimeout(timer)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    window.addEventListener('blur', pause)
    return () => {
      pause()
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
      window.removeEventListener('blur', pause)
    }
  }, [owner, suspended, selected, pending, revision])
  function accept(row) {
    if (!Array.isArray(row?.items) || !row.id || row.kind === 'project') return
    const { items, instructions, ...summary } = row
    setChat(row)
    setData((latest) => ({
      ...latest,
      records: [summary, ...latest.records.filter((item) => item.id !== row.id)],
    }))
  }
  return { data, record, current, offline, accept, refresh: () => bump((n) => n + 1) }
}

function RecordList({ data, project, selected, pending, open, compact, editDefault }) {
  return ['agent', 'chat'].map((type) => {
    const rows = data.records.filter((row) => row.kind === type && (!project || row.project === project))
    if (!rows.length && (compact || type === 'chat')) return null
    return (
      <section key={type}>
        <div className="row accountSection">
          <h3 className="grow">
            {compact
              ? type === 'chat'
                ? 'Recent account chats'
                : 'Account agents'
              : type === 'chat'
                ? 'Recent'
                : 'Agents'}
          </h3>
          {type === 'agent' && editDefault && (
            <button
              disabled={pending}
              className="icon"
              title="Default agent appearance"
              aria-label="Default agent appearance"
              onClick={editDefault}
            >
              <Palette />
            </button>
          )}
        </div>
        {(compact ? rows.slice(0, 3) : rows).map((row) => (
          <button
            type="button"
            key={row.id}
            className="accountRow"
            disabled={pending}
            aria-current={selected === row.id}
            onClick={() => open(row.id)}
          >
            {type === 'agent' ? (
              <AccountAvatar value={appearance(data.styles, row.id)} busy={row.busy} />
            ) : (
              <MessageCircle />
            )}
            <span className="grow">{row.title}</span>
            {row.busy && <span aria-label="Working" role="img" className="accountBusy" />}
          </button>
        ))}
      </section>
    )
  })
}

export function AccountSidebar({ owner, paused, open }) {
  const { data, offline } = useRecords(owner, { paused })
  if (!offline && !data.records.some((row) => row.kind !== 'project')) return null
  return (
    <div className="accountRecents">
      <RecordList compact data={data} open={open} />
      {offline && <small role="status">Reconnecting…</small>}
    </div>
  )
}

export function AccountWorkspace({ owner, close, localChat, initial, drafts }) {
  const [selected, select] = useState(initial)
  const [project, setProject] = useState('')
  const [model, setModel] = useState('')
  const [kind, setKind] = useState('chat')
  const [saving, setSaving] = useState(false)
  const [editing, edit] = useState('')
  const [error, fail] = useState('')
  const slot = draftKey(selected, kind, project)
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.read(slot))
  const { title, text } = draft
  const pending = draft.pending || saving
  const { data, current, record, offline, accept, refresh } = useRecords(owner, {
    selected: selected || draft.running,
    pending,
    live: !!draft.turn,
  })
  const visible = visibleTurn(current, draft)
  const list = useRef()
  const following = useRef(true)
  const action = (body) => call('accountChat', owner, body)
  const projects = data.records.filter((row) => row.kind === 'project')
  const choice = data.models.find(
    (row) => key(row) === (current ? key(current) : model || key(data.models[0] || {}))
  )

  useEffect(() => {
    if (list.current && following.current) list.current.scrollTop = list.current.scrollHeight
  }, [current?.version, draft.turn, selected])

  function open(id, type = 'chat') {
    if (id !== selected) following.current = true
    setKind(type)
    edit('')
    fail('')
    select(id)
  }

  async function copy() {
    setSaving(true)
    try {
      const result = await call('copyToAccount', owner, localChat.id, choice.model, choice.source, project)
      if (result) open(result.id)
    } catch (error) {
      fail(error.message)
    } finally {
      setSaving(false)
    }
  }

  async function saveStyle(body) {
    setSaving(true)
    fail('')
    try {
      await action(body)
    } catch (error) {
      fail(error.message)
    } finally {
      edit('')
      setSaving(false)
      refresh()
    }
  }

  async function branch(through) {
    if (!data.chatBranches || pending || editing || offline) return
    const body = branchRequest(current, through)
    if (!body) return
    setSaving(true)
    fail('')
    try {
      const result = await action(body)
      if (result.id !== body.id || result.kind !== 'chat')
        throw Error('Check the chat list before retrying.')
      accept(result)
      open(result.id)
    } catch (error) {
      fail(error.message)
    } finally {
      setSaving(false)
      refresh()
    }
  }

  async function stop() {
    if (!visible?.running || saving) return
    setSaving(true)
    try {
      await action({ op: 'stop', id: visible.id, running: visible.running })
    } catch (error) {
      fail(error.message)
    } finally {
      setSaving(false)
      refresh()
    }
  }

  async function submit(event) {
    event.preventDefault()
    if (
      pending ||
      editing ||
      offline ||
      (selected && !current) ||
      current?.busy ||
      (kind !== 'project' && !choice) ||
      (kind === 'chat' && !text.trim())
    )
      return
    following.current = true
    const id = selected || crypto.randomUUID()
    const body = {
      id,
      version: current?.version || 0,
      op: kind === 'chat' ? 'send' : kind,
      title,
      project: project || undefined,
      model: choice?.model,
      source: choice?.source,
      text,
      instructions: kind === 'agent' ? text : undefined,
    }
    fail('')
    try {
      const result = await drafts.send(
        slot,
        (preview) => sendTurn(window.studio, owner, body, preview),
        kind === 'chat' ? id : undefined
      )
      accept(result)
      if (kind === 'project') {
        setProject(result.id)
        open('')
      } else {
        open(result.id)
      }
    } catch (error) {
      fail(error.message)
    } finally {
      refresh()
    }
  }
  return (
    <Modal title="Account chats" close={close}>
      <div className="accountWorkspace">
        <aside>
          <button disabled={pending} onClick={() => open('')}>
            New chat
          </button>
          <button disabled={pending} onClick={() => open('', 'agent')}>
            New agent
          </button>
          <button disabled={pending} onClick={() => open('', 'project')}>
            New project
          </button>
          <select
            aria-label="Project"
            value={project}
            disabled={pending}
            onChange={(e) => {
              setProject(e.target.value)
              open('')
            }}
          >
            <option value="">All projects</option>
            {projects.map((row) => (
              <option key={row.id} value={row.id}>
                {row.title}
              </option>
            ))}
          </select>
          <RecordList
            data={data}
            project={project}
            selected={selected}
            pending={pending}
            open={open}
            editDefault={data.styles && (() => edit('default'))}
          />
          {data.computers.length > 0 && (
            <details>
              <summary>Computers</summary>
              {data.computers.map((pc) => (
                <p key={pc.id}>
                  {pc.name} · {pc.online ? 'Online' : 'Offline'}
                </p>
              ))}
            </details>
          )}
        </aside>
        <form onSubmit={submit}>
          {record && (
            <div className="row accountHeading">
              {record.kind === 'agent' && (
                <AccountAvatar value={appearance(data.styles, record.id)} busy={record.busy} />
              )}
              <strong className="grow">{record.title}</strong>
              {record.kind === 'agent' && data.styles && (
                <button type="button" disabled={pending} onClick={() => edit(record.id)}>
                  Appearance
                </button>
              )}
            </div>
          )}
          {editing && data.styles && (
            <AppearanceEditor
              key={editing}
              target={editing}
              styles={data.styles}
              close={() => edit('')}
              pending={pending}
              save={saveStyle}
            />
          )}
          {kind !== 'chat' && (
            <input
              aria-label="Name"
              required
              placeholder="Name"
              value={title}
              disabled={pending}
              onChange={(e) => drafts.edit(slot, { title: e.target.value })}
            />
          )}
          {kind !== 'project' && (
            <select
              aria-label="Model"
              disabled={!!selected || pending}
              value={choice ? key(choice) : ''}
              onChange={(e) => setModel(e.target.value)}
            >
              {!choice && <option value="">Choose an active model</option>}
              {data.models.map((row) => (
                <option key={key(row)} value={key(row)}>
                  {row.model} · {row.label}
                </option>
              ))}
            </select>
          )}
          {localChat && !selected && kind === 'chat' && choice && (
            <button type="button" disabled={pending} onClick={copy}>
              Copy local chat “{localChat.title || 'New chat'}”
            </button>
          )}
          <div
            className="accountMessages"
            ref={list}
            onScroll={({ currentTarget: el }) => {
              following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
            }}
          >
            {visible?.items.map((item, index) => (
              <div key={item.id} data-role={item.type}>
                {item.text || item.title}
                {data.chatBranches &&
                  item.type === 'assistant' &&
                  !visible.busy &&
                  index > 0 &&
                  visible.items[index + 1]?.status !== 'failed' && (
                    <button
                      type="button"
                      className="accountBranch"
                      disabled={pending || offline || !!editing}
                      onClick={() => branch(item.id)}
                      title="Start a separate chat through this reply"
                    >
                      <GitFork aria-hidden="true" />
                      Branch from this reply
                    </button>
                  )}
              </div>
            ))}
            {!visible?.items.length && (
              <p>
                {selected && !current
                  ? data.loaded && !record
                    ? 'This conversation is unavailable.'
                    : 'Loading…'
                  : current?.title || 'Account chats sync across your signed-in devices.'}
              </p>
            )}
          </div>
          {offline && <p role="status">Sync paused. Reconnecting…</p>}
          {error && <p role="alert">{error}</p>}
          {kind !== 'project' && (
            <textarea
              disabled={pending}
              rows={3}
              value={draft.turn ? '' : text}
              aria-label={kind === 'agent' ? 'Agent instructions' : 'Message'}
              required={kind === 'chat' && !draft.turn}
              placeholder={
                draft.turn ? 'Replying…' : kind === 'agent' ? 'Agent instructions' : 'Ask OpenKey'
              }
              onChange={(e) => drafts.edit(slot, { text: e.target.value })}
            />
          )}
          {visible?.busy ? (
            <button type="button" className="button" disabled={saving || !visible.running} onClick={stop}>
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="button primary"
              disabled={
                pending ||
                offline ||
                (selected && !current) ||
                (kind !== 'project' && !choice) ||
                (kind === 'chat' && !text.trim()) ||
                !!editing
              }
            >
              {kind === 'chat' ? 'Send' : 'Create'}
            </button>
          )}
        </form>
      </div>
    </Modal>
  )
}
