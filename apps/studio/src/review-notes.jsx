import { useEffect, useRef, useState } from 'react'
import { Check, CircleCheck, FileCode2, MessageSquare, RefreshCw } from 'lucide-react'
import { call, Icon, Load, Modal, useLoad } from './ui'
import './review-notes.css'

const selectable = (t) => !t.resolved && !t.stale
const position = (t) => (t.side === 'old' ? 'Removed line ' : 'Line ') + t.line

function Patch({ data, start, selected, locked, threads }) {
  const [limit, show] = useState(400)
  const badges = new Set(threads.filter((t) => !t.stale).map((t) => t.side + t.line))
  return (
    <>
      {data.rows.slice(0, limit).map((r, i) => {
        if (!(r.left || r.right))
          return (
            <div className="rnMeta" key={i}>
              {r.text}
            </div>
          )
        const side = r.right ? 'new' : 'old'
        const line = r.right || r.left
        const anchor = { side, line }
        const active = selected?.line === line && selected?.side === side
        return (
          <button
            type="button"
            className={'rnLine ' + (!r.left ? 'add' : !r.right ? 'del' : '')}
            key={i}
            aria-label={'Comment on ' + position(anchor).toLowerCase()}
            disabled={locked}
            aria-pressed={active}
            onClick={() => start(anchor)}
          >
            <span>{badges.has(side + line) && <MessageSquare />}</span>
            <span>{r.left}</span>
            <span>{r.right}</span>
            <code>{r.text}</code>
          </button>
        )
      })}
      {limit < data.rows.length ? (
        <button className="button" onClick={() => show(limit + 400)}>
          Show more lines
        </button>
      ) : data.partial ? (
        <small>Showing the first 10,000 lines. Open the working file for more.</small>
      ) : (
        !data.rows.length && <div className="empty">Empty file</div>
      )}
    </>
  )
}

export function ReviewNotes({ project, close, insert, openFile }) {
  const [repo, repository] = useState('')
  const [source, compare] = useState('all')
  const [file, choose] = useState('')
  const [selected, select] = useState([])
  const [editor, edit] = useState(null)
  const [note, type] = useState('')
  const [confirm, remove] = useState('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [changed, warn] = useState(false)
  const [revision, bump] = useState(0)
  const [updated, update] = useState(null)
  const [discard, prompt] = useState(false)
  const input = useRef()
  const repos = useLoad(() => call('repositories', project.id), [project.id])
  const overview = useLoad(() => call('gitOverview', project.id, repo), [project.id, repo, revision])
  const run = (action, value) => call('reviewNotes', project.id, action, { repo, source, ...value })
  const list = useLoad(() => run('list'), [project.id, repo, source, revision])
  const { files = [], threads = [] } = updated || list.data || {}
  const current = files.find((f) => f.path === file) || files[0]
  const name = current?.path
  const fullName = repo ? repo + '/' + name : name
  const patch = useLoad(
    () => (name && !current.missing ? run('patch', { path: name }) : null),
    [project.id, repo, source, name, current?.missing, revision]
  )
  const version = patch.data?.version
  const notes = threads.filter((t) => t.path === name)
  const open = threads.filter(selectable)
  const chosen = open.filter((t) => selected.includes(t.id)).map((t) => t.id)
  const counts = new Map()
  for (const t of threads) counts.set(t.path, (counts.get(t.path) || 0) + 1)
  const locked = busy || !!editor
  const stale = !!(current?.version && version && current.version !== version)
  const ready = !locked && version && !stale
  useEffect(() => {
    const changed = () => warn(true)
    window.addEventListener('gitChanged', changed)
    return () => window.removeEventListener('gitChanged', changed)
  }, [])
  useEffect(() => {
    if (editor) input.current?.focus()
  }, [editor])

  function switchFile(name) {
    choose(name)
    remove('')
    fail('')
  }
  function changeScope(next, base) {
    repository(next)
    compare(base)
    switchFile('')
    update(null)
    select([])
    warn(false)
  }
  function cancel() {
    type('')
    edit(null)
    prompt(false)
    fail('')
  }
  function start(anchor) {
    edit(anchor)
    remove('')
    fail('')
  }
  async function act(action, value = {}) {
    if (busy) return
    wait(true)
    fail('')
    try {
      if (action === 'draft') {
        const draft = await run('draft', { ids: chosen })
        return insert(draft)
      }
      if (action === 'refresh') {
        update(null)
        bump((r) => r + 1)
        warn(false)
        return
      }
      await run(action, { path: name, version, ...value })
      cancel()
      remove('')
      const next = await run('list')
      update(next)
      select((ids) => ids.filter((id) => next.threads.some((t) => t.id === id && selectable(t))))
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }

  return (
    <Modal
      title="Review notes"
      close={() => {
        if (!busy) editor && note.trim() ? prompt(true) : close()
      }}
    >
      <div className="row rnBar">
        {!!repos.data?.length && (
          <select
            aria-label="Review repository"
            disabled={locked}
            value={repo}
            onChange={(e) => changeScope(e.target.value, 'all')}
          >
            <option value="">Project root</option>
            {repos.data.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        )}
        <select
          aria-label="Review comparison"
          disabled={locked}
          value={source}
          onChange={(e) => changeScope(repo, e.target.value)}
        >
          <option value="all">All uncommitted changes</option>
          <option value="staged">Staged changes</option>
          <option value="working">Unstaged changes</option>
          {!!overview.data?.bases.length && (
            <optgroup label="Base branch">
              {overview.data.bases.map((b) => (
                <option key={b.name} value={'base:' + b.id}>
                  {b.name} → HEAD
                </option>
              ))}
            </optgroup>
          )}
          {!!overview.data?.commits.length && (
            <optgroup label="Commits">
              {overview.data.commits.map((c) => (
                <option key={c.id} value={'commit:' + c.id}>
                  {c.id.slice(0, 8)} · {c.title}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <small className="grow">
          {files.filter((f) => f.reviewed).length} of {files.filter((f) => !f.missing).length} reviewed
        </small>
        <Icon title="Refresh review" disabled={locked} onClick={() => act('refresh')}>
          <RefreshCw />
        </Icon>
      </div>
      {(changed || stale) && (
        <small role="status">Changes detected. Refresh the review to check your notes.</small>
      )}
      <Load state={list} label="Checking review notes…">
        {() =>
          !current ? (
            <div className="empty">No changes in this comparison.</div>
          ) : (
            <div className="rnWorkspace">
              <div className="rnFiles scroll">
                {files.map((f) => (
                  <button
                    key={f.path}
                    disabled={locked}
                    className="row entry"
                    aria-current={f.path === name ? 'true' : undefined}
                    title={f.path}
                    onClick={() => switchFile(f.path)}
                  >
                    {f.reviewed ? (
                      <Check aria-label="Reviewed" />
                    ) : (
                      <code>{f.missing ? '–' : f.status}</code>
                    )}
                    <span className="grow">{f.path}</span>
                    {counts.has(f.path) && <small>{counts.get(f.path)}</small>}
                  </button>
                ))}
              </div>
              <div className="rnBody">
                <div className="row rnHeader">
                  <select
                    aria-label="Review file"
                    className="grow"
                    value={name}
                    disabled={locked}
                    onChange={(e) => switchFile(e.target.value)}
                  >
                    {files.map((f) => (
                      <option key={f.path}>{f.path}</option>
                    ))}
                  </select>
                  <b className="grow" title={name}>
                    {name}
                  </b>
                  {!current.missing && current.status !== 'D' && (
                    <Icon title="Open working file" disabled={locked} onClick={() => openFile(fullName, 1)}>
                      <FileCode2 />
                    </Icon>
                  )}
                  {!current.missing && (
                    <button
                      className="button"
                      disabled={!ready || patch.data.partial}
                      aria-pressed={current.reviewed}
                      onClick={() => act('mark', { reviewed: !current.reviewed })}
                    >
                      <CircleCheck />
                      {current.reviewed ? 'Reviewed' : 'Mark reviewed'}
                    </button>
                  )}
                </div>
                <div className="rnPatch scroll" key={name}>
                  {current.missing ? (
                    <div className="empty">This file is no longer in the diff.</div>
                  ) : (
                    <Load state={patch} label="Reading patch…">
                      {(data) => (
                        <Patch {...{ data, start, selected: editor, locked: !ready, threads: notes }} />
                      )}
                    </Load>
                  )}
                </div>
                {editor ? (
                  <form
                    className="rnComposer"
                    onSubmit={(e) => {
                      e.preventDefault()
                      act(editor.id ? 'reply' : 'add', { ...editor, text: note })
                    }}
                  >
                    <small>
                      {editor.id ? 'Reply' : 'New note'} · {position(editor)}
                    </small>
                    <textarea
                      ref={input}
                      aria-label="Review comment"
                      rows={3}
                      value={note}
                      maxLength={3000}
                      required
                      placeholder="What needs attention?"
                      disabled={busy}
                      onChange={(e) => type(e.target.value)}
                    />
                    <div className="row">
                      <span className="grow" />
                      {discard && (
                        <button type="button" className="button danger" onClick={close}>
                          Discard and close
                        </button>
                      )}
                      <button type="button" className="button" disabled={busy} onClick={cancel}>
                        Cancel
                      </button>
                      <button type="submit" className="button primary" disabled={busy || !note.trim()}>
                        {editor.id ? 'Save reply' : 'Save note'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="rnThreads scroll" key={'notes:' + name}>
                    {!notes.length && <small>Choose a line to leave a local note.</small>}
                    {notes.map((t) => {
                      const ref = { id: t.id, revision: t.revision }
                      return (
                        <article key={t.id}>
                          <div className="row">
                            <input
                              type="checkbox"
                              aria-label={'Include ' + position(t).toLowerCase() + ' in draft'}
                              disabled={
                                busy ||
                                !selectable(t) ||
                                stale ||
                                (chosen.length >= 24 && !chosen.includes(t.id))
                              }
                              checked={chosen.includes(t.id)}
                              onChange={(e) =>
                                select(
                                  e.target.checked ? [...chosen, t.id] : chosen.filter((i) => i !== t.id)
                                )
                              }
                            />
                            <b>{position(t)}</b>
                            {(t.stale || stale) && <small>Outdated</small>}
                            {t.resolved && <small>Resolved</small>}
                            <span className="grow" />
                            {!stale && !t.stale && t.side === 'new' && (
                              <button
                                className="link"
                                disabled={busy}
                                onClick={() => openFile(fullName, t.line)}
                              >
                                Open working file
                              </button>
                            )}
                          </div>
                          {t.comments.map((s, i) => (
                            <p key={i}>{s}</p>
                          ))}
                          <div className="row">
                            {selectable(t) && (
                              <button
                                className="link"
                                disabled={!ready}
                                onClick={() => start({ ...ref, line: t.line, side: t.side })}
                              >
                                Reply
                              </button>
                            )}
                            <button
                              className="link"
                              disabled={busy}
                              onClick={() => act('resolve', { ...ref, resolved: !t.resolved })}
                            >
                              {t.resolved ? 'Reopen' : 'Resolve'}
                            </button>
                            <span className="grow" />
                            {confirm === t.id ? (
                              <>
                                <button className="link" disabled={busy} onClick={() => remove('')}>
                                  Keep
                                </button>
                                <button
                                  className="link danger"
                                  disabled={busy}
                                  onClick={() => act('remove', ref)}
                                >
                                  Delete thread
                                </button>
                              </>
                            ) : (
                              <button className="link" disabled={busy} onClick={() => remove(t.id)}>
                                Remove
                              </button>
                            )}
                          </div>
                        </article>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          )
        }
      </Load>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {!!files.length && (
        <div className="row rnFooter">
          <small className="grow">
            Local only · {open.length} open · {threads.filter((t) => t.stale).length} outdated
          </small>
          <button
            className="link"
            disabled={locked || !open.length}
            onClick={() => select(chosen.length ? [] : open.slice(0, 24).map((t) => t.id))}
          >
            {chosen.length ? 'Clear selection' : open.length > 24 ? 'Select first 24' : 'Select open'}
          </button>
          <button
            className="button primary"
            disabled={
              locked ||
              !chosen.length ||
              chosen.length > 24 ||
              (stale && notes.some((t) => chosen.includes(t.id)))
            }
            onClick={() => act('draft')}
          >
            Add to draft{chosen.length ? ' · ' + chosen.length : ''}
          </button>
        </div>
      )}
    </Modal>
  )
}
