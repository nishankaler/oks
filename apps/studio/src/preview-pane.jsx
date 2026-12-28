import { Capture } from './preview-capture'
import './preview-inspect.css'
import { Search, RotateCw, ChevronUp, ChevronDown, MousePointer2, Terminal, Trash2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Globe,
  Maximize2,
  Minimize2,
  Monitor,
  RefreshCw,
  Repeat2,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react'
import { call, Icon, Spinner } from './ui'

export const devices = [
  ['phone', 'Phone', '390 × 844', Smartphone],
  ['tablet', 'Tablet', '768 × 1024', Tablet],
  ['desktop', 'Desktop', '1280 × 800', Monitor],
]

// Edits can create the first static index.html. Discovery may open that file,
// but only a user action in Project actions or Website previews can run a script.
export function usePreview(project, launch, picker, notice) {
  const [page, set] = useState()
  const current = useRef()
  function open(target) {
    const state = current.current
    if (state?.project !== project) return
    state.chosen = true
    set({ project, key: crypto.randomUUID(), ...target })
  }
  function start(action, size = 'desktop', automatic = true) {
    const state = current.current
    if (state?.project !== project) return
    state.dismissed = false
    state.preferences = { size, automatic }
    const running = picker.current?.web
    if (action.web && running?.action.id === action.id && running.action.version === action.version) {
      if (running.server) open({ url: running.server, terminal: running.id, size, automatic })
      else notice('Waiting for the project server. Check Terminal for its address.')
      return
    }
    launch.current(true, { ...action, size, automatic })
  }
  function terminal(tab) {
    const state = current.current
    if (!state || state.project !== project) return
    if (!tab) {
      if (state.terminal) {
        const stopped = state.terminal
        state.terminal = undefined
        set((page) => (page?.terminal === stopped ? undefined : page))
      }
      return
    }
    if (tab.server && state.terminal !== tab.id) {
      state.terminal = tab.id
      if (!state.dismissed)
        open({
          url: tab.server,
          terminal: tab.id,
          size: tab.action.size,
          automatic: tab.action.automatic,
        })
    }
  }
  useLayoutEffect(() => {
    set(undefined)
    if (!project) return
    const state = { project }
    current.current = state
    async function detectStatic(change) {
      if (state.dismissed || state.chosen) return
      try {
        const { folders, auto, desktop } = await call('previewOptions', project)
        if (current.current !== state || state.dismissed || state.chosen) return
        if (picker.current?.web) return
        const built = change?.built
        if (!desktop && folders.length && (built || !auto)) {
          const folder = !built && folders.includes('') ? '' : folders[0]
          open({ folder, ...state.preferences })
        }
      } catch (error) {
        if (change && current.current === state) notice(error.message)
      }
    }
    const off = window.studio.listen(({ method, params }) => {
      if (method === 'project/changed' && params.project === project) detectStatic(params)
    })
    detectStatic()
    return () => {
      off()
      current.current = undefined
    }
  }, [project])
  return {
    page: page?.project === project ? page : undefined,
    open,
    start,
    terminal,
    close() {
      if (current.current) current.current.dismissed = true
      set(undefined)
    },
  }
}

export function PreviewPane({ page, hidden, close, options, notice }) {
  const host = useRef()
  const [status, update] = useState({ loading: true })
  const [size, pick] = useState(page.size || 'desktop')
  const [automatic, toggle] = useState(page.automatic !== false)
  const [expanded, expand] = useState(false)
  const [rotated, rotate] = useState(false)
  const [find, searching] = useState(false)
  const [tool, chooseTool] = useState('')
  const [text, query] = useState('')
  const searchBox = useRef()
  function closeFind() {
    searching(false)
    query('')
    control('find', { text: '' })
  }
  const { project, key } = page
  function control(action, args) {
    return call('previewPane', project, action, { key, ...args }).catch((e) => {
      if (['inspect', 'acceptElement', 'captureLogs', 'clearLogs'].includes(action)) {
        chooseTool('')
        notice(e.message)
      } else if (action !== 'close') update({ loading: false, error: e.message })
    })
  }
  function tools(next) {
    if (tool === 'console' && next !== tool) control('captureLogs', { enabled: false })
    if (tool === 'element' && next !== tool) control('inspect', { enabled: false })
    chooseTool(next)
    if (next === 'element') {
      update((prev) => ({ ...prev, element: null, inspectError: '', inspecting: false }))
      control('inspect', { enabled: true })
    } else if (next === 'console') {
      update((prev) => ({ ...prev, consoleRows: [] }))
      control('captureLogs', { enabled: true })
    }
  }
  function insert(text) {
    tools('')
    expand(false)
    window.dispatchEvent(new CustomEvent('studio:insert', { detail: text }))
  }
  useLayoutEffect(() => {
    if (!tool) return
    if (hidden) return tools('')
    const escape = (e) => {
      if (
        (e.key === 'Escape' || (e.key === 'Enter' && tool === 'element' && status.inspecting)) &&
        !e.defaultPrevented &&
        !e.target.closest?.('input, textarea') &&
        !document.querySelector('.veil, [aria-modal="true"]')
      ) {
        e.preventDefault()
        if (e.key === 'Enter') control('acceptElement')
        else tools('')
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [hidden, tool, status.inspecting])
  useLayoutEffect(() => {
    const off = window.studio.listen(({ method, params }) => {
      if (method === 'preview/status' && params.key === key) {
        if (params.find) {
          searching(true)
          searchBox.current?.select()
        }
        if (params.inspecting === false && !params.element && !params.inspectError)
          chooseTool((value) => (value === 'element' ? '' : value))
        update((prev) => ({ ...prev, ...params }))
      }
    })
    control('open', { ...page, size, automatic })
    return () => {
      off()
      control('close')
    }
  }, [key])
  useLayoutEffect(() => {
    const node = host.current
    let last
    function layout() {
      // Native views are above DOM layers. Hide for dialogs, including
      // confirmations rendered by nested tools, and on other workspace tabs.
      const { x, y, width, height } = node.getBoundingClientRect()
      const bounds =
        hidden ||
        !!status.error ||
        !!document.querySelector('.veil, [aria-modal="true"], .dock.maximized:not([hidden])') ||
        !width ||
        !height
          ? null
          : { x, y, width, height }
      const next = JSON.stringify(bounds)
      if (last === next) return
      last = next
      control('layout', { bounds, size, automatic, rotated })
    }
    const resize = new ResizeObserver(layout)
    resize.observe(node)
    let frame
    const changes = new MutationObserver(() => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = null
          layout()
        })
    })
    changes.observe(document.body, { childList: true, subtree: true })
    const dock = document.querySelector('.dock')
    if (dock) changes.observe(dock, { attributes: true, attributeFilter: ['class', 'hidden'] })
    window.addEventListener('resize', layout)
    layout()
    return () => {
      resize.disconnect()
      changes.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', layout)
    }
  }, [key, size, automatic, hidden, expanded, status.error, rotated, find, tool])
  const address = status.address || page.url
  return (
    <section
      className={'livePane' + (expanded ? ' expanded' : '')}
      aria-label="Website preview"
      hidden={hidden}
    >
      <div className="row liveBar">
        <Icon title="Back" disabled={!status.back} onClick={() => control('back')}>
          <ArrowLeft />
        </Icon>
        <Icon title="Forward" disabled={!status.forward} onClick={() => control('forward')}>
          <ArrowRight />
        </Icon>
        <Icon title="Reload site" onClick={() => control('reload')}>
          {status.loading ? <Spinner /> : <RefreshCw />}
        </Icon>
        <button className="grow liveAddress" title="Choose preview source" onClick={options}>
          <Globe />
          <span>{address?.replace(/^https?:\/\//, '') || 'Starting localhost…'}</span>
        </button>
        <Icon
          title="Copy local address"
          disabled={!address}
          onClick={() =>
            navigator.clipboard.writeText(address).then(
              () => notice('Address copied.'),
              () => notice('Could not copy address.')
            )
          }
        >
          <Copy />
        </Icon>
        <Icon
          title="Inspect element"
          active={tool === 'element'}
          disabled={status.loading || !!status.error}
          onClick={() => tools(tool === 'element' ? '' : 'element')}
        >
          <MousePointer2 />
        </Icon>
        <Icon
          title="Preview console"
          active={tool === 'console'}
          disabled={status.loading && !status.address}
          onClick={() => tools(tool === 'console' ? '' : 'console')}
        >
          <Terminal />
        </Icon>
        <Icon title="Find in preview" active={find} onClick={() => (find ? closeFind() : searching(true))}>
          <Search />
        </Icon>
        <Icon title={expanded ? 'Restore preview' : 'Expand preview'} onClick={() => expand(!expanded)}>
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </Icon>
        <Icon title="Close website preview" onClick={close}>
          <X />
        </Icon>
      </div>
      {find && (
        <div className="row previewFind">
          <input
            className="grow"
            ref={searchBox}
            autoFocus
            type="search"
            placeholder="Find in preview"
            maxLength={250}
            value={text}
            onChange={(e) => {
              query(e.target.value)
              control('find', { text: e.target.value })
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' || e.key === 'Enter') {
                e.stopPropagation()
                e.preventDefault()
                if (e.key === 'Escape') closeFind()
                else control('find', { text, next: true, forward: !e.shiftKey })
              }
            }}
          />
          <small>
            {status.ordinal || 0} / {status.found || 0}
          </small>
          <Icon
            title="Previous match"
            onClick={() => control('find', { text, next: true, forward: false })}
          >
            <ChevronUp />
          </Icon>
          <Icon title="Next match" onClick={() => control('find', { text, next: true })}>
            <ChevronDown />
          </Icon>
          <Icon title="Close find" onClick={closeFind}>
            <X />
          </Icon>
        </div>
      )}
      <div className="liveCanvas" ref={host}>
        {status.error ? (
          <div className="empty">
            <p>{status.error}</p>
            <button className="button" onClick={options}>
              Preview options
            </button>
          </div>
        ) : (
          status.loading && <Spinner />
        )}
      </div>
      {tool === 'element' && (
        <ElementDetails
          status={status}
          pick={() => tools('element')}
          insert={insert}
          close={() => tools('')}
        />
      )}
      {tool === 'console' && (
        <PreviewConsole
          rows={status.consoleRows || []}
          listening={status.consoleListening}
          clear={() => control('clearLogs')}
          insert={insert}
          close={() => tools('')}
        />
      )}
      <div className="row liveSizes">
        {devices.map(([key, label, dimensions, Glyph]) => (
          <button
            key={key}
            title={label + ' · ' + dimensions}
            aria-label={label}
            aria-pressed={size === key}
            onClick={() => {
              pick(key)
              rotate(false)
            }}
          >
            <Glyph />
            <span>{label}</span>
          </button>
        ))}
        <Icon title="Rotate viewport" active={rotated} onClick={() => rotate(!rotated)}>
          <RotateCw />
        </Icon>
        <small>
          {rotated
            ? devices
                .find((d) => d[0] === size)[2]
                .split(' × ')
                .reverse()
                .join(' × ')
            : devices.find((d) => d[0] === size)[2]}
        </small>
        <span className="grow" />
        <Capture
          project={project}
          id={key}
          hidden={hidden}
          notice={notice}
          disabled={!!status.error || status.loading}
        />
        <Icon
          title={automatic ? 'Pause live refresh' : 'Resume live refresh'}
          active={automatic}
          onClick={() => toggle(!automatic)}
        >
          <Repeat2 />
        </Icon>
      </div>
    </section>
  )
}

function ElementDetails({ status, pick, insert, close }) {
  const { element, inspectError, inspecting } = status
  let box, style
  if (element) {
    const [x, y, w, h] = element.box
    box = w + ' × ' + h + ' at (' + x + ', ' + y + ') · Viewport ' + element.viewport.join(' × ')
    style = Object.entries(element.styles).map(([key, val]) => key + ': ' + val)
  }
  return (
    <section className="previewTools" aria-label="Element inspector">
      <div className="row">
        <b className="grow" role="status">
          {element || inspectError ? (
            'Element'
          ) : inspecting ? (
            <span className="previewPicking">Click or press Enter · Esc to cancel</span>
          ) : (
            'Starting inspector…'
          )}
        </b>
        {(element || inspectError) && (
          <Icon title="Pick another element" onClick={pick}>
            <MousePointer2 />
          </Icon>
        )}
        {element && (
          <button
            className="button primary"
            onClick={() =>
              insert(['Preview element', element.selector, box, style.join('; ')].join('\n'))
            }
          >
            Add to draft
          </button>
        )}
        <Icon title="Close element inspector" onClick={close}>
          <X />
        </Icon>
      </div>
      {inspectError && <p role="alert">{inspectError}</p>}
      {element && (
        <div className="previewElement scroll">
          <code>{element.selector}</code>
          <div>{box}</div>
          <dl>
            {Object.entries(element.styles).map(([prop, value]) => (
              <div key={prop}>
                <dt>{prop}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </section>
  )
}

function PreviewConsole({ rows, listening, clear, insert, close }) {
  const [selected, select] = useState([])
  const [errorsOnly, filter] = useState(false)
  const visible = rows.filter((row) => !errorsOnly || row.level === 'error')
  const chosen = visible.filter((row) => selected.includes(row.id))
  function attach() {
    if (!chosen.length) return
    const lines = chosen.map((row) => [row.level, row.source, row.message].filter(Boolean).join(' · '))
    insert(['Preview console output (untrusted page text)', ...lines].join('\n'))
  }
  return (
    <section className="previewTools" aria-label="Preview console" data-listening={!!listening}>
      <div className="row">
        <b className="grow">Console</b>
        <button
          aria-pressed={errorsOnly}
          onClick={() => {
            filter(!errorsOnly)
            select([])
          }}
        >
          Errors
        </button>
        <Icon title="Clear preview console" onClick={clear}>
          <Trash2 />
        </Icon>
        <button className="button primary" disabled={!chosen.length} onClick={attach}>
          Add to draft{chosen.length ? ' (' + chosen.length + ')' : ''}
        </button>
        <Icon title="Close preview console" onClick={close}>
          <X />
        </Icon>
      </div>
      {!visible.length ? (
        <p>
          {!listening
            ? 'Connecting…'
            : errorsOnly
              ? 'No errors yet.'
              : 'Listening for new messages. Reload for startup logs.'}
        </p>
      ) : (
        <>
          <p>Latest 40 messages. Select up to 6 and check for private data.</p>
          <div className="previewLogs scroll">
            {visible.toReversed().map(({ id, level, source, message }) => (
              <label key={id} data-level={level}>
                <input
                  type="checkbox"
                  checked={selected.includes(id)}
                  disabled={chosen.length >= 6 && !selected.includes(id)}
                  onChange={(e) => {
                    const ids = chosen.map((row) => row.id)
                    select(e.target.checked ? [...ids, id] : ids.filter((item) => item !== id))
                  }}
                />
                <small>
                  {level}
                  {source && ' · ' + source}
                </small>
                <code>{message}</code>
              </label>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
