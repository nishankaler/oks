import { useEffect, useState, useRef, useSyncExternalStore } from 'react'
import { MessageCircle, Palette } from 'lucide-react'
import { Modal, call } from './ui'
import { AccountAvatar, AppearanceEditor } from './account-avatar'
import { appearance, draftKey } from './account-records.mjs'
import './account-workspace.css'

const key = (row) => row.source + '/' + row.model

// The sidebar yields polling to the open workspace. Only the selected thread's
// messages are read, and neither surface sends messages to the local runner.
function useRecords(owner, { paused = false, selected = '', pending = false }) {
  const [data, setData] = useState({ records: [], models: [], computers: [] })
  const [chat, setChat] = useState()
  const [offline, setOffline] = useState(false)
  const [revision, bump] = useState(0)
  const record = data.records.find((row) => row.id === selected)
  const current = record && chat?.id === selected ? chat : null

  useEffect(() => {
    if (paused) return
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
  }, [owner, paused, selected, pending, revision])
  return { data, record, current, offline, refresh: () => bump((n) => n + 1) }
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
  const { data, current, record, offline, refresh } = useRecords(owner, {
    selected: selected || draft.running,
    pending,
  })
  const list = useRef()
  const action = (body) => call('accountChat', owner, body)
  const projects = data.records.filter((row) => row.kind === 'project')
  const choice = data.models.find(
    (row) => key(row) === (current ? key(current) : model || key(data.models[0] || {}))
  )

  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }, [current?.version, selected])

  function open(id, type = 'chat') {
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

  async function stop() {
    setSaving(true)
    try {
      await action({ op: 'stop', id: current.id, running: current.running })
    } catch (error) {
      fail(error.message)
    } finally {
      setSaving(false)
      refresh()
    }
  }

  async function submit(event) {
    event.preventDefault()
    if (pending || editing || (selected && !current)) return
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
      const result = await drafts.send(slot, () => action(body), kind === 'chat' ? id : undefined)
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
          <div className="accountMessages" ref={list}>
            {current?.items.map((item) => (
              <div key={item.id} data-role={item.type}>
                {item.text || item.title}
              </div>
            ))}
            {!current?.items.length && (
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
              value={text}
              required={kind === 'chat'}
              placeholder={kind === 'agent' ? 'Agent instructions' : 'Ask OpenKey'}
              onChange={(e) => drafts.edit(slot, { text: e.target.value })}
            />
          )}
          {current?.busy ? (
            <button type="button" disabled={saving} onClick={stop}>
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="button primary"
              disabled={pending || (selected && !current) || (kind !== 'project' && !choice) || !!editing}
            >
              {kind === 'chat' ? 'Send' : 'Create'}
            </button>
          )}
        </form>
      </div>
    </Modal>
  )
}
