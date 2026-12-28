import { useEffect, useMemo, useRef, useState } from 'react'
import { FileCode2, Play, RefreshCw, Square } from 'lucide-react'
import { call, Modal, Spinner, useLoad } from './ui'
import { matchingLanguageServers } from '../main/plugin-lsp.cjs'
import './project-tools.css'
import './language-tools.css'

const views = {
  definition: 'Definition',
  references: 'References',
  hover: 'Hover',
  completion: 'Completions',
  diagnostic: 'Diagnostics',
  rename: 'Rename',
}

function RenamePreview({ plan, review }) {
  return (
    <>
      <div className="row">
        <small className="grow" role="status">
          {plan.count} {plan.count === 1 ? 'edit' : 'edits'} in {plan.rows.length}{' '}
          {plan.rows.length === 1 ? 'file' : 'files'}
        </small>
        <button className="button primary" onClick={review}>
          Review rename
        </button>
      </div>
      <div className="languageRename scroll" aria-label="Rename preview">
        {plan.rows.map(({ path, samples }) => (
          <section key={path}>
            <strong>{path}</strong>
            {samples.map(({ line, column, left, right }) => (
              <div key={line + ':' + column}>
                <small>
                  {line}:{column}
                </small>
                <code>
                  {left}
                  <del>{plan.oldName}</del> → <ins>{plan.newName}</ins>
                  {right}
                </code>
              </div>
            ))}
          </section>
        ))}
      </div>
    </>
  )
}

function Results({ view, data, openFile }) {
  if (view === 'diagnostic' && data.rows === null)
    return <div className="empty">Waiting for diagnostics. Some servers don’t publish them.</div>
  if (data.text) return <pre className="languageText scroll">{data.text}</pre>
  if (!data.rows?.length)
    return (
      <div className="empty">
        {view === 'diagnostic' ? 'No diagnostics reported.' : 'No results in this project.'}
      </div>
    )
  return (
    <div className="ptResults scroll">
      {data.rows.map((row, index) => {
        const location = [row.path, row.line, row.column].join(':')
        return (
          <div className="ptResult" key={index}>
            <button
              className="row entry full left"
              onClick={() => openFile(row.path, row.line, row.column)}
            >
              <FileCode2 className={row.level === 'error' ? 'ptError' : 'muted'} />
              <span className="grow">
                <strong title={row.message || location}>{row.message || location}</strong>
                {row.message && (
                  <small>
                    {row.level} · {location}
                  </small>
                )}
              </span>
            </button>
          </div>
        )
      })}
      {data.rows.length === 100 && <small>Showing the first 100 results.</small>}
    </div>
  )
}

export function LanguageTools({ project, close, openFile, initial }) {
  const [file, setFile] = useState(initial?.path || '')
  const [line, setLine] = useState(initial?.line || 1)
  const [column, setColumn] = useState(initial?.column || 1)
  const [args, setArgs] = useState('')
  const [files, setFiles] = useState([])
  const [choice, setChoice] = useState(-1)
  const suggestions = useLoad(() => call('pluginPacks', 'language-servers'), [project.id])
  const matches = useMemo(() => matchingLanguageServers(suggestions.data, file), [suggestions.data, file])
  const chosen = matches[choice]
  const [server, setServer] = useState(null)
  const [view, select] = useState('')
  const [result, show] = useState(null)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [newName, rename] = useState('')
  const [notice, report] = useState('')
  const active = useRef(null)
  const request = (action, id, data) => call('languageTools', project.id, action, { id, ...data })

  useEffect(() => {
    if (server || busy) return
    let alive = true
    const timer = setTimeout(async () => {
      const rows = await call('findFiles', project.id, file).catch(() => [])
      if (alive) setFiles(rows.filter((row) => !row.dir))
    }, 200)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [file, project.id, server, busy])

  useEffect(
    () => () => {
      const id = active.current
      active.current = null
      if (id) request('stop', id).catch(() => {})
    },
    [project.id]
  )

  useEffect(() => {
    if (!server || busy) return
    const id = active.current
    let closed = false,
      timer
    async function poll() {
      const latest = await request('status', id).catch(() => request('stop', id).catch(() => null))
      if (closed || id !== active.current) return
      if (!latest) {
        active.current = null
        setServer(null)
        fail(
          (message) =>
            message || 'Language server stopped. Check the executable and arguments, then start again.'
        )
      } else {
        setServer(latest)
        timer = setTimeout(poll, 1200)
      }
    }
    timer = setTimeout(poll, 500)
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [!!server, busy, project.id])

  async function run(action) {
    if (busy && action !== 'stop') return
    const id = active.current || crypto.randomUUID()
    active.current = id
    wait(true)
    fail('')
    show(null)
    report('')
    select(action === 'start' ? 'diagnostic' : action === 'applyRename' ? 'rename' : action)
    try {
      const data =
        action === 'start'
          ? { path: file, args: args.split('\n').filter(Boolean) }
          : action === 'applyRename'
            ? { token: result.token }
            : { line: Number(line), column: Number(column) }
      if (action === 'rename') data.newName = newName
      if (action === 'start' && chosen) data.languageId = chosen.languageId
      const response = await request(action, id, data)
      if (id !== active.current) return
      if (action === 'applyRename') {
        if (!response.changed) return report('Rename cancelled. Preview to review again.')
        window.dispatchEvent(new Event('gitChanged'))
        active.current = null
        setServer(null)
        rename('')
        if (response.error) fail(response.error)
        else
          report(
            'Renamed ' +
              response.count +
              (response.count === 1 ? ' occurrence.' : ' occurrences.') +
              ' Use /replace to undo this batch.'
          )
      } else if (['start', 'stop', 'diagnostic'].includes(action)) {
        fail('')
        setServer(response)
        if (!response) active.current = null
      } else show(response)
    } catch (e) {
      if (id !== active.current) return
      if (action === 'start') active.current = null
      fail(e.message)
    } finally {
      if (!active.current || active.current === id) wait(false)
    }
  }

  function reposition(set, value) {
    set(value)
    if (view === 'rename') show(null)
    else if (view !== 'diagnostic') select('')
    report('')
    fail('')
  }

  return (
    <Modal title="Language tools" close={close}>
      <div className="projectTools languageTools">
        {!server ? (
          <>
            <p>
              Inspect a saved file up to 256 KB with a local language server. Unsaved edits stay in the
              editor.
            </p>
            <label>
              Project file
              <input
                autoFocus
                maxLength={512}
                disabled={busy}
                value={file}
                list="languageFiles"
                placeholder="src/main.ts"
                onChange={(e) => {
                  setFile(e.target.value)
                  setChoice(-1)
                  setLine(1)
                  setColumn(1)
                }}
              />
            </label>
            <datalist id="languageFiles">
              {files.map((row) => (
                <option key={row.path} value={row.path} />
              ))}
            </datalist>
            {matches.length > 0 && (
              <label>
                Imported language server · optional
                <select
                  aria-label="Imported language server"
                  style={{ minWidth: 0, maxWidth: '100%' }}
                  disabled={busy}
                  value={choice}
                  onChange={(e) => {
                    setChoice(Number(e.target.value))
                    fail('')
                  }}
                >
                  <option value={-1}>Manual setup · detect language from file</option>
                  {matches.map((row, index) => (
                    <option key={index} value={index}>
                      {row.packName} · {row.name} · {row.languageId}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {chosen && (
              <div className="ptJob">
                <div className="row">
                  <label className="grow">
                    Suggested executable
                    <input readOnly value={chosen.command} />
                  </label>
                  <label className="grow">
                    Language ID
                    <input readOnly value={chosen.languageId} />
                  </label>
                </div>
                <small>Studio imports only the suggestion. Enter any required arguments yourself.</small>
              </div>
            )}
            {suggestions.error && (
              <small>Imported suggestions are unavailable. You can still choose a server manually.</small>
            )}
            <label>
              Server arguments · optional, one per line
              <textarea
                rows={2}
                maxLength={1032}
                disabled={busy}
                value={args}
                placeholder="--stdio"
                spellCheck={false}
                onChange={(e) => setArgs(e.target.value)}
              />
            </label>
            <small>
              Choose an installed executable that uses standard input and output. Review its permissions
              before starting.
            </small>
            <button className="button primary" disabled={busy || !file} onClick={() => run('start')}>
              {busy ? <Spinner /> : <Play />} {busy ? 'Starting…' : 'Choose language server…'}
            </button>
          </>
        ) : (
          <>
            <section className="ptJob row" aria-label="Active language server">
              <div className="grow">
                <strong title={file}>{file}</strong>
                <small>{server.server} · Saved snapshot · Stops on close or after 15 min</small>
              </div>
              <button className="button" disabled={view === 'stop'} onClick={() => run('stop')}>
                <Square />
                Stop
              </button>
            </section>
            <div className="row">
              <label>
                Line
                <input
                  type="number"
                  min="1"
                  value={line}
                  disabled={busy}
                  onChange={(e) => reposition(setLine, e.target.value)}
                />
              </label>
              <label>
                Column
                <input
                  type="number"
                  min="1"
                  value={column}
                  disabled={busy}
                  onChange={(e) => reposition(setColumn, e.target.value)}
                />
              </label>
              <small>Positions start at 1. Columns use UTF-16.</small>
            </div>
            <div className="row ptNav">
              <div className="tabs" role="group" aria-label="Language queries">
                {Object.entries(views).map(([key, label]) => (
                  <button
                    key={key}
                    disabled={busy}
                    className={view === key ? 'chosen' : ''}
                    aria-pressed={view === key}
                    onClick={() => {
                      if (key !== 'rename') return run(key)
                      select('rename')
                      show(null)
                      fail('')
                      report('')
                    }}
                  >
                    {key === 'diagnostic' && server.pull && <RefreshCw />}
                    {label}
                  </button>
                ))}
              </div>
              {busy && <Spinner />}
            </div>
            {view === 'rename' && (
              <>
                <div className="row">
                  <label className="grow">
                    New identifier
                    <input
                      autoFocus
                      aria-label="New identifier"
                      value={newName}
                      disabled={busy}
                      maxLength={128}
                      spellCheck={false}
                      onChange={(e) => reposition(rename, e.target.value)}
                    />
                  </label>
                  <button className="button" disabled={busy || !newName} onClick={() => run('rename')}>
                    Preview rename
                  </button>
                </div>
                <small>
                  Save drafts first. Rename updates saved files, stops the server and replaces the project’s
                  last batch undo.
                </small>
                {!busy && result && <RenamePreview plan={result} review={() => run('applyRename')} />}
              </>
            )}
            {!busy &&
              view &&
              view !== 'rename' &&
              (result || view === 'diagnostic') &&
              (view === 'diagnostic' && server.pull && !server.diagnostics ? (
                <button className="button" onClick={() => run('diagnostic')}>
                  Check diagnostics
                </button>
              ) : (
                <Results view={view} data={result || { rows: server.diagnostics }} openFile={openFile} />
              ))}
          </>
        )}
        {notice && <p role="status">{notice}</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
