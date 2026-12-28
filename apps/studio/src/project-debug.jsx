import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight, ExternalLink, Pause, Play, RefreshCw, Square } from 'lucide-react'
import { call, Icon, Load, Modal, Spinner, useLoad } from './ui'
import './project-debug.css'

// Keep the gutter keyboard-accessible while limiting DOM work for large source files.
const Listing = memo(function Listing({ lines, points, locked, toggle, focus, file }) {
  const view = useRef(null)
  const [first, scroll] = useState(0)
  useEffect(() => {
    view.current.scrollTop = Math.max(0, (focus - 4) * 23)
    scroll(Math.max(0, Math.floor(view.current.scrollTop / 23) - 4))
  }, [focus, file])
  return (
    <div
      className="debugLines scroll"
      ref={view}
      role="group"
      aria-label="Source breakpoints"
      onScroll={(e) => scroll(Math.max(0, Math.floor(e.currentTarget.scrollTop / 23) - 4))}
    >
      <div style={{ height: lines.length * 23, paddingTop: first * 23 }}>
        {lines.slice(first, first + 40).map((text, index) => {
          const line = first + index + 1
          const marked = points.includes(line)
          return (
            <div className={line === focus ? 'debugLine focused' : 'debugLine'} key={line}>
              <button
                title={(marked ? 'Clear' : 'Set') + ' breakpoint at line ' + line}
                aria-label={'Breakpoint line ' + line}
                aria-pressed={marked}
                disabled={locked}
                onClick={() => toggle(line)}
              >
                <span />
                {line}
              </button>
              <code>{text}</code>
            </div>
          )
        })}
      </div>
    </div>
  )
})

function PauseDetails({ job, select, active }) {
  return (
    <div className="debugDetails">
      <div>
        <strong>Call stack</strong>
        <div className="scroll">
          {job.stack.map((frame, i) => (
            <button
              key={i}
              title={frame.path + ':' + frame.line}
              aria-pressed={i === active}
              onClick={() => select(i)}
            >
              <ChevronRight />
              <span className="grow">
                {frame.name}
                <small>
                  {frame.path}:{frame.line}
                </small>
              </span>
            </button>
          ))}
          {!job.stack.length && <small>Paused outside project source.</small>}
        </div>
      </div>
      <div>
        <strong>Locals · top frame</strong>
        <div className="scroll">
          {job.locals.map((item) => (
            <div className="row" key={item.name}>
              <code className="grow" title={item.name}>
                {item.name}
              </code>
              <code>{item.display}</code>
            </div>
          ))}
          {!job.locals.length && <small>No local values available.</small>}
        </div>
      </div>
    </div>
  )
}

export function ProjectDebug({ project, close, openFile }) {
  const [entry, choose] = useState('')
  const [points, mark] = useState([1])
  const [job, update] = useState(null)
  const [busy, wait] = useState('')
  const [ready, loaded] = useState(false)
  const [error, fail] = useState('')
  const [selected, select] = useState(null)
  const [revision, refresh] = useState(0)
  const live = useRef(null)
  const mounted = useRef(false)
  const output = useRef(null)
  const request = useCallback(
    (action, value) => call('projectDebug', project.id, action, value),
    [project.id]
  )
  const files = useLoad(() => request('files'), [project.id, revision])
  const active = !!job?.active
  const paused = job?.state === 'paused'
  const index = selected?.sequence === job?.sequence ? selected?.index || 0 : 0
  const frame = paused ? job.stack[index] : null
  const file = frame?.path || entry
  const source = useLoad(() => (file ? request('source', file) : null), [file, project.id, revision])
  const locked = active || !!busy
  const commandDisabled = !!busy || !!job?.command || job?.state === 'stopping'

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (live.current) request('stop', live.current).catch(() => {})
    }
  }, [request])
  useEffect(() => {
    if (busy) return
    let closed = false,
      timer
    async function poll() {
      try {
        const next = await request('status')
        if (closed) return
        live.current = next?.active ? next.id : null
        if (!ready && next) {
          choose(next.path)
          mark(next.lines)
        }
        update(next)
        loaded(true)
        if (next?.active) timer = setTimeout(poll, 400)
      } catch (e) {
        if (!closed) fail(e.message)
      }
    }
    poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [request, busy, revision, ready])
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight
  }, [job?.output])

  const toggle = useCallback((line) => {
    mark((old) =>
      old.includes(line)
        ? old.filter((i) => i !== line)
        : old.length < 20
          ? [...old, line].sort((a, b) => a - b)
          : old
    )
  }, [])
  async function act(action) {
    if (busy) return
    wait(action)
    fail('')
    try {
      const value =
        action === 'start' ? { path: entry, version: source.data.version, lines: points } : job.id
      const next = await request(action, value)
      if (!next) return
      if (!mounted.current) {
        if (next.active) await request('stop', next.id)
        return
      }
      live.current = next.active ? next.id : null
      select(null)
      update(next)
    } catch (e) {
      fail(e.message)
    } finally {
      wait('')
    }
  }
  function finish(open = false) {
    if (busy) return
    if (open) openFile(file, frame?.line || 1)
    else close()
  }
  return (
    <Modal title="Node debugger" close={() => finish()}>
      <div className="projectDebug">
        <Load state={files} label="Finding JavaScript files…">
          {({ paths, limited }) => (
            <>
              <div className="row">
                <select
                  className="grow"
                  aria-label="Debug entry file"
                  value={entry}
                  disabled={locked || !ready}
                  onChange={(e) => {
                    choose(e.target.value)
                    mark([1])
                    select(null)
                    fail('')
                  }}
                >
                  <option value="">Choose a JavaScript entry file</option>
                  {entry && !paths.includes(entry) && <option value={entry}>{entry}</option>}
                  {paths.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <Icon title="Refresh source files" disabled={locked} onClick={() => refresh((v) => v + 1)}>
                  <RefreshCw />
                </Icon>
                {!active && (
                  <button
                    className="button primary"
                    onClick={() => act('start')}
                    disabled={locked || !source.data || !ready}
                  >
                    {busy ? <Spinner /> : <Play />} Start debugging
                  </button>
                )}
              </div>
              {!paths.length && <small>No .js, .cjs or .mjs files found in this project.</small>}
              {limited && <small>File list limited to 500 scripts and 200 folders.</small>}
            </>
          )}
        </Load>
        {job && (active || job.path === entry) && (
          <div className="row debugActions">
            <strong role="status">
              {job.command ? 'Waiting for ' + job.command + '…' : job.reason || job.state}
            </strong>
            {active && (
              <>
                <span className="grow" />
                {paused ? (
                  <>
                    <button className="button" disabled={commandDisabled} onClick={() => act('continue')}>
                      <Play /> Continue
                    </button>
                    <button className="button" disabled={commandDisabled} onClick={() => act('step')}>
                      Step over
                    </button>
                    <button className="button" disabled={commandDisabled} onClick={() => act('into')}>
                      Step into
                    </button>
                    <button className="button" disabled={commandDisabled} onClick={() => act('out')}>
                      Step out
                    </button>
                  </>
                ) : (
                  <button
                    className="button"
                    disabled={commandDisabled || job.state !== 'running'}
                    onClick={() => act('pause')}
                  >
                    <Pause /> Pause
                  </button>
                )}
                <button
                  className="button"
                  disabled={!!busy || job.state === 'stopping'}
                  onClick={() => act('stop')}
                >
                  <Square /> Stop
                </button>
              </>
            )}
          </div>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {file && (
          <Load state={source} label="Reading source…">
            {(data) => (
              <>
                <div className="row debugInfo">
                  <small className="grow" title={file}>
                    {frame
                      ? file + ':' + frame.line
                      : points.length + '/20 breakpoints · select a line number'}
                  </small>
                  {!locked && (
                    <button className="link" onClick={() => mark([])} disabled={!points.length}>
                      Clear all
                    </button>
                  )}
                  <button className="link" disabled={!!busy} onClick={() => finish(true)}>
                    <ExternalLink /> {active ? 'Stop and open file' : 'Open file'}
                  </button>
                </div>
                {active && file === entry && data.version !== job.version && (
                  <small>File changed on disk. Line numbers refer to the launched version.</small>
                )}
                <Listing
                  file={file}
                  lines={data.lines}
                  focus={frame?.line || 0}
                  points={file === entry ? points : []}
                  toggle={toggle}
                  locked={locked}
                />
              </>
            )}
          </Load>
        )}
        {paused && (
          <PauseDetails
            job={job}
            active={index}
            select={(i) => select({ index: i, sequence: job.sequence })}
          />
        )}
        {job?.output && job.path === entry && (
          <pre ref={output} className="debugOutput scroll">
            {job.output}
          </pre>
        )}
        <small>
          {active
            ? 'Closing this panel stops the debug process. String contents and private fields are hidden in Locals.'
            : 'Run trusted files only. Node executes with your Mac permissions. Sessions stop after 10 minutes.'}
        </small>
      </div>
    </Modal>
  )
}
