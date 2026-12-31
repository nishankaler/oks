import { useEffect, useState, useRef } from 'react'
import { Modal, call } from './ui'
import './account-workspace.css'

const key = (row) => row.source + '/' + row.model
export function AccountWorkspace({ owner, close, localChat }) {
  const [data, setData] = useState({ records: [], models: [], computers: [] })
  const [chat, setChat] = useState()
  const [selected, select] = useState('')
  const [project, setProject] = useState('')
  const [model, setModel] = useState('')
  const [kind, setKind] = useState('chat')
  const [title, setTitle] = useState('')
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  const [error, fail] = useState('')
  const [offline, setOffline] = useState(false)
  const [revision, refresh] = useState(0)
  const list = useRef()
  const action = (body) => call('accountChat', owner, body)
  const current = chat?.id === selected ? chat : null
  const projects = data.records.filter((row) => row.kind === 'project')
  const choice = data.models.find(
    (row) => key(row) === (current ? key(current) : model || key(data.models[0] || {}))
  )

  useEffect(() => {
    let live = true
    let timer
    async function sync() {
      let busy = pending
      try {
        const result = await action({ op: 'list' })
        if (!live) return
        setData(result)
        const item = result.records.find((row) => row.id === selected)
        if (item) {
          busy ||= item.busy
          if (item.version !== current?.version || item.busy !== current?.busy) {
            const record = await action({ op: 'read', id: item.id })
            if (live) setChat(record)
          }
        } else if (!pending && selected) {
          select('')
          setChat(null)
          setDraft('')
        }
        if (live) setOffline(false)
      } catch {
        if (live) setOffline(true)
      }
      if (live) timer = setTimeout(sync, busy ? 1200 : 8000)
    }
    sync()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [owner, selected, pending, revision, current?.version, current?.busy])

  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }, [current?.version, selected])

  function open(id, type = 'chat') {
    setKind(type)
    setTitle('')
    fail('')
    setChat(null)
    setDraft('')
    select(id)
  }

  async function copy() {
    setPending(true)
    try {
      const result = await call('copyToAccount', owner, localChat.id, choice.model, choice.source, project)
      if (result) {
        open(result.id)
        setChat(result)
      }
    } catch (error) {
      fail(error.message)
    } finally {
      setPending(false)
    }
  }

  async function submit(event) {
    event.preventDefault()
    if (pending || (selected && !current)) return
    const id = selected || crypto.randomUUID()
    const body = {
      id,
      version: current?.version || 0,
      op: kind === 'chat' ? 'send' : kind,
      title,
      project: project || undefined,
      model: choice?.model,
      source: choice?.source,
      text: draft,
      instructions: kind === 'agent' ? draft : undefined,
    }
    if (kind === 'chat') select(id)
    fail('')
    setPending(true)
    try {
      const result = await action(body)
      if (kind === 'project') {
        setProject(result.id)
        open('')
      } else {
        open(result.id)
        setChat(result)
      }
    } catch (error) {
      fail(error.message)
    } finally {
      setPending(false)
      refresh((n) => n + 1)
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
          {['agent', 'chat'].map((type) => (
            <section key={type}>
              <h3>{type === 'chat' ? 'Recent' : 'Agents'}</h3>
              {data.records
                .filter((row) => row.kind === type && (!project || row.project === project))
                .map((row) => (
                  <button
                    key={row.id}
                    disabled={pending}
                    aria-current={selected === row.id}
                    onClick={() => open(row.id)}
                  >
                    {row.busy && '● '}
                    {row.title}
                  </button>
                ))}
            </section>
          ))}
          <h3>Computers</h3>
          {data.computers.map((pc) => (
            <p key={pc.id}>
              {pc.name} · {pc.online ? 'Online' : 'Offline'}
            </p>
          ))}
        </aside>
        <form onSubmit={submit}>
          {kind !== 'chat' && (
            <input
              aria-label="Name"
              required
              placeholder="Name"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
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
              <p>{current?.title || 'Account chats sync across your signed-in devices.'}</p>
            )}
          </div>
          {offline && <p role="status">Sync paused. Reconnecting…</p>}
          {error && <p role="alert">{error}</p>}
          {kind !== 'project' && (
            <textarea
              disabled={pending}
              rows={3}
              value={draft}
              required={kind === 'chat'}
              placeholder={kind === 'agent' ? 'Agent instructions' : 'Ask OpenKey'}
              onChange={(e) => setDraft(e.target.value)}
            />
          )}
          {current?.busy ? (
            <button
              type="button"
              onClick={() =>
                action({ op: 'stop', id: selected, running: current.running })
                  .then(() => refresh((n) => n + 1))
                  .catch((e) => fail(e.message))
              }
            >
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="button primary"
              disabled={pending || (selected && !current) || (kind !== 'project' && !choice)}
            >
              {kind === 'chat' ? 'Send' : 'Create'}
            </button>
          )}
        </form>
      </div>
    </Modal>
  )
}
