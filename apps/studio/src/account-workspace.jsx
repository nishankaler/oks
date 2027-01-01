import { useEffect, useState, useRef, useSyncExternalStore } from 'react'
import { GitFork, MessageCircle, Palette, Star } from 'lucide-react'
import { Icon, Modal, call } from './ui'
import { AppearanceEditor } from './account-avatar'
import { BotAvatar } from './bot-avatar'
import { botPortrait } from './bot-work-state.mjs'
import {
  accountRows,
  appearance,
  branchRequest,
  draftKey,
  draftModel,
  modelKey,
  needsReview,
  sendTurn,
  visibleTurn,
} from './account-records.mjs'
import { watchRecords } from './account-poll.mjs'
import './account-workspace.css'

// The sidebar yields polling to the open workspace. Only the selected thread's
// messages are read, and neither surface sends messages to the local runner.
function useRecords(owner, { paused = false, selected = '', pending = false, live = false }) {
  const [data, setData] = useState({ records: [], models: [], computers: [] })
  const [chat, setChat] = useState()
  const [offline, setOffline] = useState(false)
  const [revision, bump] = useState(0)
  const record = data.records.find((row) => row.id === selected)
  const current =
    record && chat?.id === selected && (chat.version >= record.version || live || offline) ? chat : null

  useEffect(() => {
    if (paused) return
    return watchRecords(window, {
      selected,
      known: current,
      pending,
      live,
      load: (body) => call('accountChat', owner, body),
      publish: (result, detail) => {
        setData({ ...result, loaded: true, refreshed: revision })
        setChat(detail)
      },
      setOffline,
    })
  }, [owner, paused, selected, pending, live, revision])
  function accept(row) {
    if (!Array.isArray(row?.items) || !row.id || row.kind === 'project') return
    const { items, instructions, ...summary } = row
    setChat(row)
    setData((latest) => ({
      ...latest,
      records: [summary, ...latest.records.filter((item) => item.id !== row.id)],
    }))
  }
  return {
    data,
    record,
    current,
    offline,
    ready: data.refreshed === revision,
    accept,
    refresh: () => bump((n) => n + 1),
  }
}

function RecordList({ data, project, selected, pending, open, compact, editDefault }) {
  return ['agent', 'chat'].map((type) => {
    const rows = accountRows(data, type, project)
    if (!rows.length && (compact || type === 'chat')) return null
    return (
      <section key={type}>
        <div className="row accountSection">
          <h3 className="grow">
            {compact
              ? type === 'chat'
                ? 'Recent account chats'
                : 'Account bots'
              : type === 'chat'
                ? 'Recent'
                : 'Bots'}
          </h3>
          {type === 'agent' && editDefault && (
            <button
              disabled={pending}
              className="icon"
              title="Default bot appearance"
              aria-label="Default bot appearance"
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
              <BotAvatar value={appearance(data.styles, row.id)} working={row.busy} size={30} />
            ) : (
              <MessageCircle />
            )}
            <span className="grow">{row.title}</span>
            {type === 'agent' && row.id === data.agentOrder?.main && (
              <Star className="accountMain" role="img" aria-label="Main bot" fill="currentColor" />
            )}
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
  const [unfiled, setUnfiled] = useState(false)
  const [restoring, restore] = useState('')
  const [kind, setKind] = useState('chat')
  const [saving, setSaving] = useState(false)
  const [editing, edit] = useState('')
  const [error, fail] = useState('')
  const slot = restoring || draftKey(selected, kind, project)
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.read(slot))
  const { title, text } = draft
  const pending = draft.pending || saving
  const { data, current, record, offline, ready, accept, refresh } = useRecords(owner, {
    selected: selected || draft.running,
    pending,
    live: draft.turn?.running,
  })
  const visible = visibleTurn(current, draft)
  const main = record?.kind === 'agent' && data.agentOrder?.main === record.id
  const list = useRef()
  const following = useRef(true)
  const action = (body) => call('accountChat', owner, body)
  const projects = data.records.filter((row) => row.kind === 'project')
  const removed = !!project && ready && !projects.some((row) => row.id === project)
  const orphans = drafts.removedProjects(data)
  const removedThreads = drafts.removedThreads(data)
  const choice = draftModel(data.models, draft, current)
  const review = needsReview(draft, current)
  const recovered = draft.attempt && data.records.find((row) => row.id === draft.attempt)
  const canSubmit =
    ready &&
    !pending &&
    !editing &&
    !offline &&
    (!removed || !!selected || unfiled) &&
    !review &&
    !recovered &&
    (!selected || current) &&
    !current?.busy &&
    (kind === 'project' || choice) &&
    (kind !== 'chat' || !!text.trim())
  const updateDraft = (fields) =>
    drafts.edit(slot, fields, selected ? { version: current?.version, choice: current } : { choice })

  useEffect(() => {
    if (list.current && following.current) list.current.scrollTop = list.current.scrollHeight
  }, [current?.version, draft.turn, selected])

  function open(id, type = 'chat', folder = removed ? '' : project) {
    if (id !== selected) following.current = true
    setProject(folder)
    setUnfiled(false)
    restore('')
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

  async function saveAgentPreference(body) {
    setSaving(true)
    fail('')
    try {
      await action(body)
      edit('')
    } catch (error) {
      fail(error.message)
    } finally {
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
    if (!canSubmit || drafts.read(slot) !== draft) return
    following.current = true
    const id = selected || draft.attempt || crypto.randomUUID()
    const body = {
      id,
      version: current?.version || 0,
      op: kind === 'chat' ? 'send' : kind,
      title,
      project: removed ? undefined : project || undefined,
      model: choice?.model,
      source: choice?.source,
      text,
      instructions: kind === 'agent' ? text : undefined,
    }
    fail('')
    try {
      const result = await drafts.send(slot, (preview) => sendTurn(window.studio, owner, body, preview), id)
      accept(result)
      if (kind === 'project') {
        open('', 'chat', result.id)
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
            New bot
          </button>
          <button disabled={pending} onClick={() => open('', 'project')}>
            New project
          </button>
          <select
            aria-label="Project"
            value={project}
            disabled={pending}
            onChange={(e) => open('', 'chat', e.target.value)}
          >
            <option value="">All projects</option>
            {removed && (
              <option value={project} disabled>
                Removed project
              </option>
            )}
            {projects.map((row) => (
              <option key={row.id} value={row.id}>
                {row.title}
              </option>
            ))}
          </select>
          {orphans.length > 0 && (
            <section>
              <h3>Drafts from removed projects</h3>
              {orphans.map((item, index) => (
                <button
                  type="button"
                  key={item.slot}
                  className="accountRow"
                  aria-current={item.slot === slot}
                  disabled={pending || item.pending || item.slot === slot}
                  onClick={() => open('', item.kind, item.project)}
                >
                  {item.kind === 'agent' ? 'Bot' : item.kind === 'project' ? 'Project' : 'Chat'} draft{' '}
                  {index + 1}
                </button>
              ))}
            </section>
          )}
          {removedThreads.length > 0 && (
            <section>
              <h3>Drafts from removed conversations</h3>
              {removedThreads.map((id, index) => (
                <button
                  type="button"
                  key={id}
                  className="accountRow"
                  aria-current={id === slot}
                  disabled={pending || id === slot}
                  onClick={() => open(id, 'chat', '')}
                >
                  Message draft {index + 1}
                </button>
              ))}
            </section>
          )}
          <RecordList
            data={data}
            project={removed ? '' : project}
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
                  {pc.name} · {offline ? 'Unknown' : pc.online ? 'Online' : 'Offline'}
                </p>
              ))}
            </details>
          )}
        </aside>
        <form onSubmit={submit}>
          {record && (
            <div className="row accountHeading">
              {record.kind === 'agent' && (
                <BotAvatar value={appearance(data.styles, record.id)} size={30} {...botPortrait(visible || record)} />
              )}
              <strong className="grow">{record.title}</strong>
              {record.kind === 'agent' && data.agentOrder?.ids.includes(record.id) && (
                <Icon
                  title={main ? 'Main bot' : 'Set as main bot'}
                  disabled={main || pending || offline || !ready || !!editing}
                  onClick={() =>
                    saveAgentPreference({ op: 'agentOrder', ...data.agentOrder, main: record.id })
                  }
                >
                  <Star aria-hidden="true" fill={main ? 'currentColor' : 'none'} />
                </Icon>
              )}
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
              offline={offline}
              save={saveAgentPreference}
            />
          )}
          {kind !== 'chat' && (
            <input
              aria-label="Name"
              required
              placeholder="Name"
              value={title}
              disabled={pending}
              onChange={(e) => updateDraft({ title: e.target.value })}
            />
          )}
          {kind !== 'project' && (
            <select
              aria-label="Model"
              disabled={!!selected || pending}
              value={choice ? modelKey(choice) : ''}
              onChange={(e) => drafts.edit(slot, { model: e.target.value })}
            >
              {!choice && <option value="">Choose an active model</option>}
              {data.models.map((row) => (
                <option key={modelKey(row)} value={modelKey(row)}>
                  {row.model} · {row.label}
                </option>
              ))}
            </select>
          )}
          {localChat && !selected && !restoring && ready && !removed && kind === 'chat' && choice && (
            <button type="button" disabled={pending || offline} onClick={copy}>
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
                {item.type === 'assistant' &&
                  item.status === 'partial' &&
                  (!visible.busy || index < visible.items.length - 1) && (
                    <small className="accountPartial">Partial reply</small>
                  )}
                {data.chatBranches &&
                  item.type === 'assistant' &&
                  item.status !== 'partial' &&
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
          {selected && removedThreads.includes(selected) && !recovered && (
            <button
              type="button"
              disabled={offline || !ready || pending}
              onClick={() => {
                // Keep the original slot separate from an unfinished New chat.
                // The next explicit send gets a fresh ID and no prior context.
                open('', 'chat', '')
                restore(selected)
              }}
            >
              Use draft in a new chat
            </button>
          )}
          {restoring && !recovered && !pending && (
            <small role="status">
              Only this draft will go into the new chat. Review the model before sending.
            </small>
          )}
          {removed && !selected && !pending && !recovered && (
            <div className="row">
              <small role="status" className="grow">
                {unfiled ? 'This draft will be saved outside a project.' : 'This project was removed.'}
              </small>
              {!unfiled && (
                <button
                  type="button"
                  disabled={offline || !ready}
                  onClick={() => {
                    // Keep this slot until success. An existing unfiled draft
                    // must stay independent even if this send is interrupted.
                    if (title || text) setUnfiled(true)
                    else open('', kind, '')
                  }}
                >
                  Continue without project
                </button>
              )}
            </div>
          )}
          {recovered && !pending && (
            <div className="row">
              <small role="status" className="grow">
                Your previous attempt created{' '}
                {recovered.kind === 'agent'
                  ? 'a bot'
                  : recovered.kind === 'project'
                    ? 'a project'
                    : 'a chat'}
                .
              </small>
              <button
                type="button"
                onClick={() =>
                  recovered.kind === 'project' ? open('', 'chat', recovered.id) : open(recovered.id)
                }
              >
                {recovered.kind === 'project'
                  ? 'Open project'
                  : recovered.kind === 'agent'
                    ? 'Review bot'
                    : 'Review chat'}
              </button>
              <button type="button" onClick={() => drafts.edit(slot, { attempt: undefined })}>
                Start separately
              </button>
            </div>
          )}
          {review && !offline && !current.busy && (
            <div className="row">
              <small role="status" className="grow">
                This conversation changed. Review the latest messages and model before sending.
              </small>
              <button
                type="button"
                disabled={pending}
                onClick={() => drafts.edit(slot, { version: current.version })}
              >
                Keep draft
              </button>
            </div>
          )}
          {kind !== 'project' && (
            <textarea
              disabled={pending}
              rows={3}
              value={draft.turn ? '' : text}
              aria-label={kind === 'agent' ? 'Bot instructions' : 'Message'}
              required={kind === 'chat' && !draft.turn}
              placeholder={
                draft.turn ? 'Replying…' : kind === 'agent' ? 'Bot instructions' : 'Ask OpenKey'
              }
              onChange={(e) => updateDraft({ text: e.target.value })}
            />
          )}
          {visible?.busy ? (
            <button type="button" className="button" disabled={saving || !visible.running} onClick={stop}>
              Stop
            </button>
          ) : (
            <button type="submit" className="button primary" disabled={!canSubmit}>
              {kind === 'chat' ? 'Send' : 'Create'}
            </button>
          )}
        </form>
      </div>
    </Modal>
  )
}
