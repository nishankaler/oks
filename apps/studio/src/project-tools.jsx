import { useEffect, useState } from 'react'
import {
  CircleAlert,
  Copy,
  FileCode2,
  ListPlus,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  TriangleAlert,
} from 'lucide-react'
import { call, Filter, Icon, Load, Modal, useLoad } from './ui'
import './project-tools.css'

const tabs = { symbols: 'Symbols', tests: 'Tests & tasks', problems: 'Problems' }
const prompts = {
  symbols: 'Filter declarations by name, kind or file',
  tests: 'Filter by task, test or command',
  problems: 'Filter diagnostics by message or path',
}

function Results({ rows, truncated, skipped, tab, query, openFile, insert, run, disabled, fail }) {
  const [limit, more] = useState(100)
  const filter = query.trim().toLowerCase()
  const results = rows.filter((row) =>
    [row.path, row.name, row.kind, row.command, row.message, row.level].some((s) =>
      s?.toLowerCase().includes(filter)
    )
  )
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text)
      window.dispatchEvent(new CustomEvent('notice', { detail: 'Diagnostic copied.' }))
    } catch {
      fail('Could not copy the diagnostic.')
    }
  }
  const empty = {
    symbols: 'No recognized declarations in the scanned source files.',
    tests: 'No supported test files or task scripts found.',
    problems: 'No linked diagnostics found. Check the task output for other messages.',
  }
  return (
    <>
      <small className="ptSummary">
        {results.length} {results.length === 1 ? 'result' : 'results'}
        {truncated && ' · Scan limit reached. Some files are omitted.'}
        {skipped > 0 && ' · Some scripts were unreadable or not supported.'}
      </small>
      <div className="ptResults scroll">
        {!results.length && <div className="empty">{filter ? 'No matches.' : empty[tab]}</div>}
        {results.slice(0, limit).map((row, index) => {
          const location =
            row.path + (row.line ? ':' + row.line : '') + (row.column ? ':' + row.column : '')
          const diagnostic = location + ' · ' + row.message
          const Glyph = row.level === 'error' ? CircleAlert : row.level ? TriangleAlert : FileCode2
          return (
            <div className="row ptResult" key={row.id || location + index}>
              <button
                className="row entry grow left"
                onClick={() => openFile(row.path, row.line || 1)}
                title={'Open ' + location}
              >
                <Glyph className={row.level === 'error' ? 'ptError' : 'muted'} />
                <span className="grow">
                  <strong title={row.message || row.name}>{row.message || row.name}</strong>
                  <small title={row.command}>
                    {row.kind && row.kind + ' · '}
                    {location}
                    {tab === 'tests' && ' · ' + (row.command || 'Open source')}
                  </small>
                </span>
              </button>
              {row.command && (
                <Icon title={'Run ' + row.command} disabled={disabled} onClick={() => run('run', row.id)}>
                  <Play />
                </Icon>
              )}
              {row.message && (
                <>
                  <Icon title="Copy diagnostic" onClick={() => copy(diagnostic)}>
                    <Copy />
                  </Icon>
                  <Icon title="Add diagnostic to draft" onClick={() => insert(diagnostic)}>
                    <ListPlus />
                  </Icon>
                </>
              )}
            </div>
          )
        })}
        {results.length > limit && (
          <button className="button full" onClick={() => more(limit + 100)}>
            Show more
          </button>
        )}
      </div>
    </>
  )
}

function TaskStatus({ job, busy, run, choose, tab }) {
  const running = job.status === 'running'
  return (
    <section className="ptJob" aria-label="Latest project task">
      <div className="row">
        <div className="grow">
          <strong title={job.command}>{job.name}</strong>
          <small role="status" className={'ptState ' + job.status}>
            {job.status}
          </small>
        </div>
        {tab !== 'problems' && (
          <button className="button" onClick={() => choose('problems')}>
            {job.problems.length} {job.problems.length === 1 ? 'problem' : 'problems'}
          </button>
        )}
        <button
          className="button"
          disabled={busy}
          onClick={() => (running ? run('stop', job.id) : run('run', job.task))}
        >
          {running ? <Square /> : <RotateCcw />}
          {running ? 'Stop' : 'Rerun'}
        </button>
      </div>
      <details>
        <summary>Task output · last 24,000 characters</summary>
        <pre className="scroll">{job.command + '\n' + job.output}</pre>
      </details>
    </section>
  )
}

export function ProjectTools({ project, close, insert, openFile, initial = 'symbols' }) {
  const [tab, select] = useState(initial)
  const [query, filter] = useState('')
  const [job, update] = useState(null)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const request = (action, value) => call('projectTools', project.id, action, value)
  const state = useLoad(
    () => (tab === 'problems' ? { rows: [] } : request(tab)),
    [tab, project.id, revision]
  )
  useEffect(() => {
    if (busy) return
    let closed = false,
      timer
    async function poll() {
      try {
        const latest = await request('status')
        if (closed) return
        update(latest)
        if (latest?.status === 'running') timer = setTimeout(poll, 750)
      } catch (e) {
        if (!closed) fail(e.message)
      }
    }
    poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [project.id, busy, revision, tab])

  function choose(next) {
    select(next)
    filter('')
    fail('')
  }
  async function run(action, id) {
    if (busy) return
    wait(true)
    fail('')
    try {
      update(await request(action, id))
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="Project tools" close={close}>
      <div className="projectTools">
        <div className="row ptNav">
          <div className="tabs" role="group" aria-label="Project views">
            {Object.entries(tabs).map(([id, label]) => (
              <button
                key={id}
                aria-pressed={id === tab}
                className={id === tab ? 'chosen' : ''}
                onClick={() => choose(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="grow" />
          <Icon
            title="Refresh project tools"
            onClick={() => {
              fail('')
              refresh((n) => n + 1)
            }}
          >
            <RefreshCw />
          </Icon>
        </div>
        {job && tab !== 'symbols' && (
          <TaskStatus job={job} busy={busy} run={run} choose={choose} tab={tab} />
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {tab === 'problems' && !job ? (
          <div className="empty">
            Run a test or task to find problems in this project.
            <button className="button" onClick={() => choose('tests')}>
              Browse tasks
            </button>
          </div>
        ) : (
          <>
            <Filter key={tab} value={query} set={filter} placeholder={prompts[tab]} focus />
            <Load state={state} label="Scanning project…">
              {(data) => (
                <Results
                  key={tab + query}
                  {...(tab === 'problems' ? { rows: job.problems } : data)}
                  tab={tab}
                  query={query}
                  run={run}
                  disabled={busy || job?.status === 'running'}
                  fail={fail}
                  insert={insert}
                  openFile={openFile}
                />
              )}
            </Load>
            {tab === 'tests' && (
              <small>Open a file to inspect it. Press play to review the command before running.</small>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
