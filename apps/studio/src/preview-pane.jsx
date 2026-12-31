import { Capture } from './preview-capture'
import './preview-inspect.css'
import './preview-pane.css'
import { Search, RotateCw, ChevronUp, ChevronDown, MousePointer2, Terminal, Trash2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  CircleAlert,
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
import { httpAddress } from './preview-url.mjs'

export const devices = [
  ['desktop', 'Desktop', '1280 × 800', Monitor],
  ['tablet', 'Tablet', '768 × 1024', Tablet],
  ['phone', 'Phone', '390 × 844', Smartphone],
]

function browserAddress(value) {
  const address = httpAddress(value)
  const url = address && URL.parse(address)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  url.search = ''
  url.hash = ''
  return url.href
}

// Edits can create the first static index.html. Discovery may open that file,
// but only a user action in Project actions or Website previews can run a script.
export function usePreview(source, thread, launch, picker, notice, reveal, lastBrowserUrl, saveBrowserUrl) {
  const project = source?.id
  const [page, set] = useState()
  const row = useRef()
  const [narrow, compact] = useState(false)
  const [view, setView] = useState('auto')
  const recent = useRef(new Map())
  const activeThread = useRef(thread)
  const pendingBrowser = useRef(false)
  const saveBrowserUrlRef = useRef(saveBrowserUrl)
  activeThread.current = thread
  saveBrowserUrlRef.current = saveBrowserUrl
  function showChat(only) {
    setView(only ? 'chat' : 'auto')
  }
  const current = useRef()
  function rememberAddress(value, owner = activeThread.current) {
    const address = browserAddress(value)
    if (!address) return
    if (owner) recent.current.set(owner, address)
    saveBrowserUrlRef.current?.(address)
  }
  function open(target, foreground = true) {
    const state = current.current
    if (state?.project !== project) return false
    state.chosen = true
    state.key = target.key || crypto.randomUUID()
    state.thread = target.thread
    if (target.url) rememberAddress(target.url, target.thread || activeThread.current)
    if (foreground) reveal()
    showChat(false)
    set({ project, ...state.preferences, ...target, key: state.key })
    return true
  }
  function openBrowser(fallback = lastBrowserUrl) {
    const url =
      browserAddress(recent.current.get(thread)) || browserAddress(fallback) || 'https://www.google.com/'
    if (!current.current || current.current.project !== project) {
      pendingBrowser.current = true
      return false
    }
    pendingBrowser.current = false
    return open({ url, thread, automatic: false })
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
      if (source.noFolder || state.dismissed || state.chosen) return
      try {
        const { folders, auto, desktop } = await call('previewOptions', project)
        if (current.current !== state || state.dismissed || state.chosen) return
        if (picker.current?.web) return
        const built = change?.built
        if (!desktop && folders.length && (built || !auto)) {
          const folder = !built && folders.includes('') ? '' : folders[0]
          open({ folder }, false)
        }
      } catch (error) {
        if (change && current.current === state) notice(error.message, true)
      }
    }
    const off = window.studio.listen(({ method, params }) => {
      if (method === 'project/changed' && params.project === project) detectStatic(params)
      if (
        method === 'preview/status' &&
        params.project === project &&
        params.key === state.key &&
        params.address
      )
        rememberAddress(params.address, state.thread || activeThread.current)
      if (method === 'preview/status' && params.project === project && params.closed) {
        const resumed = params.resume && { project, key: crypto.randomUUID(), ...params.resume }
        set((value) =>
          value?.key !== params.key ? value : resumed && { ...resumed, thread: value.thread }
        )
      }
    })
    const link = (e) => open({ url: e.detail })
    window.addEventListener('studio:preview', link)
    detectStatic()
    return () => {
      off()
      window.removeEventListener('studio:preview', link)
      current.current = undefined
    }
  }, [project])
  useLayoutEffect(() => {
    if (!project || !pendingBrowser.current) return
    pendingBrowser.current = false
    openBrowser(lastBrowserUrl)
  }, [project, thread, lastBrowserUrl])
  useLayoutEffect(() => {
    if (!project) return
    // A controlled page is offered again after the main process starts watching
    // its chat. Reusing its key before then tries to attach to the previous chat.
    set((value) => (value?.browser && value.thread !== thread ? undefined : value))
    const off = window.studio.listen(({ method, params }) => {
      if (method !== 'preview/browser' || params.project !== project || params.thread !== thread) return
      open(params)
    })
    call('previewPane', project, 'watch', { thread }).catch(() => {})
    return off
  }, [project, thread])
  const selected = page?.project === project && (!page?.thread || page.thread === thread) ? page : undefined
  useLayoutEffect(() => {
    if (!selected) return
    const node = row.current
    let tabbed
    const measure = () => {
      const width = node.clientWidth
      if (!width) return
      // Allow 350px for chat, 334px for side chat and 310px for the browser.
      const side = width < 1000 && !!node.querySelector(':scope > .predictSide')
      compact(side || width < 664)
      // On first measurement the browser itself just opened. Switch to side
      // chat only if it opens later or a resize leaves too little room.
      if (tabbed !== undefined && side !== tabbed)
        setView((current) => (current === 'chat' ? current : side ? 'side' : 'auto'))
      tabbed = side
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    const panels = new MutationObserver(measure)
    panels.observe(node, { childList: true })
    measure()
    return () => {
      panels.disconnect()
      observer.disconnect()
    }
  }, [selected?.key])
  return {
    page: selected,
    row,
    compact: !!selected && narrow,
    chatOnly: view !== 'auto',
    showChat,
    preferences: current.current?.preferences,
    remember(size, automatic) {
      if (current.current?.project === project) current.current.preferences = { size, automatic }
    },
    rememberUrl: rememberAddress,
    openBrowser,
    open,
    start,
    terminal,
    close() {
      if (current.current) current.current.dismissed = true
      if (selected?.browser) call('previewPane', project, 'dismiss', { key: selected.key }).catch(() => {})
      set(undefined)
    },
  }
}

function Splitter({ pane }) {
  const [width, setWidth] = useState(() => Number(localStorage.getItem('previewWidth')) || 50)
  function resize(next) {
    const value = Math.round(Math.min(68, Math.max(32, next)))
    setWidth(value)
    pane.current.closest('main').style.setProperty('--preview-ratio', value / 100)
    return value
  }
  useEffect(() => {
    resize(width)
  }, [])
  function save(value) {
    localStorage.setItem('previewWidth', resize(value))
  }
  return (
    <div
      className="liveSplitter"
      role="separator"
      aria-label="Resize preview"
      title="Drag to resize • Double-click to reset"
      aria-orientation="vertical"
      aria-valuemin={32}
      aria-valuemax={68}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const parent = pane.current.parentElement
        const row = parent.getBoundingClientRect()
        const side = parent.querySelector(':scope > .predictSide')?.getBoundingClientRect().width || 0
        resize((100 * (row.right - e.clientX)) / (row.width - side))
      }}
      onLostPointerCapture={() => save(width)}
      onDoubleClick={() => save(50)}
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(e.key)) return
        e.preventDefault()
        save(e.key === 'Home' ? 50 : width + (e.key === 'ArrowLeft' ? 4 : -4))
      }}
    />
  )
}

export function PreviewPane({ page, hidden: covered, close, options, notice, live, chatOnly, reviewing }) {
  const hidden = covered || chatOnly
  const pane = useRef()
  const host = useRef()
  const [status, update] = useState({ loading: true })
  const [size, pick] = useState(page.size || 'desktop')
  const [automatic, toggle] = useState(page.automatic !== false)
  const [wide, expand] = useState(false)
  const expanded = wide && !reviewing
  const [rotated, rotate] = useState(!!page.rotated)
  const [fit, setFit] = useState(true)
  const fill = fit && size === 'desktop' && !rotated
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
        notice(e.message, true)
      } else if (action !== 'close')
        update({ loading: false, error: e.message, retryOpen: action === 'open' })
    })
  }
  function reload() {
    if (!status.retryOpen) return control('reload')
    update({ loading: true })
    control('open', { ...page, size, automatic })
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
    if (live.compact) live.showChat(true)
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
        if (params.device) {
          pick(params.device)
          rotate(params.rotated)
        }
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
    if (!page.browser) live.remember(size, automatic)
  }, [size, automatic])
  useLayoutEffect(() => {
    const node = host.current
    const overlays = '.veil, [aria-modal="true"], .dock.maximized:not([hidden])'
    let last
    function layout() {
      // Native views are above DOM layers. Hide for dialogs, including
      // confirmations rendered by nested tools, and on other workspace tabs.
      const { x, y, width, height } = node.getBoundingClientRect()
      const bounds =
        hidden || !!status.error || !!document.querySelector(overlays) || !width || !height
          ? null
          : { x, y, width, height }
      const next = JSON.stringify(bounds)
      if (last === next) return
      last = next
      control('layout', { bounds, size, automatic, rotated, fill })
    }
    const resize = new ResizeObserver(layout)
    resize.observe(node)
    // A portrait viewport can move sideways without changing its own size.
    resize.observe(pane.current)
    resize.observe(pane.current.parentElement)
    let frame
    // Streaming chat output should not force a layout read for every token.
    const changes = new MutationObserver((mutations) => {
      if (frame) return
      const overlayChanged = (child) =>
        child.nodeType === 1 && (child.matches(overlays) || child.querySelector(overlays))
      if (
        mutations.some(
          (m) => m.type === 'attributes' || [...m.addedNodes, ...m.removedNodes].some(overlayChanged)
        )
      )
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
  }, [key, size, automatic, hidden, expanded, live.compact, status.error, rotated, fill, find, tool])
  const address = status.address || page.url
  const dims = devices
    .find((d) => d[0] === size)[2]
    .split(' × ')
    .map(Number)
  const [width, height] = rotated ? dims.reverse() : dims
  const statusLabel = status.error
    ? 'Offline'
    : status.loading
      ? 'Loading'
      : page.browser
        ? 'Chat browser'
        : automatic
          ? 'Live'
          : 'Manual'
  return (
    <section
      ref={pane}
      id="side-browser"
      className={'livePane' + (live.compact ? ' compact' : expanded ? ' expanded' : '')}
      aria-label="Website preview"
      hidden={hidden}
      data-device={size}
      data-fit={fill}
    >
      <Splitter pane={pane} />
      <div className="row liveBar">
        <Icon title="Back" disabled={!status.back} onClick={() => control('back')}>
          <ArrowLeft />
        </Icon>
        <Icon title="Forward" disabled={!status.forward} onClick={() => control('forward')}>
          <ArrowRight />
        </Icon>
        <Icon title="Reload site" onClick={reload}>
          {status.loading ? <Spinner /> : <RefreshCw />}
        </Icon>
        <div className="row grow liveLocation">
          <button className="grow liveAddress" title="Choose preview source" onClick={options}>
            <span className="siteIcon" aria-hidden="true">
              {status.icon ? <img src={status.icon} alt="" /> : <Globe />}
            </span>
            <span>{address?.replace(/^https?:\/\//, '').replace(/\/$/, '') || 'Starting localhost…'}</span>
          </button>
          <Icon title="Open in default browser" disabled={!address} onClick={() => control('openExternal')}>
            <ExternalLink />
          </Icon>
        </div>
        {!live.compact && (
          <Icon title={expanded ? 'Restore preview' : 'Expand preview'} onClick={() => expand(!expanded)}>
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </Icon>
        )}
        <Icon title="Close website preview" onClick={close}>
          <X />
        </Icon>
      </div>
      <div className="row liveSizes">
        <div className="row liveDevices" role="group" aria-label="Preview device">
          {devices.map(([key, label, dimensions, Glyph]) => (
            <button
              key={key}
              title={label + ' · ' + (key === 'desktop' && fit ? 'Fit to pane' : dimensions)}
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
        </div>
        <span className="grow" />
        {size === 'desktop' && !rotated ? (
          <select
            className="desktopViewport"
            aria-label="Desktop viewport"
            value={fit ? 'fit' : 'fixed'}
            onChange={(event) => setFit(event.target.value === 'fit')}
          >
            <option value="fit">Fit to pane</option>
            <option value="fixed">{width} × {height}</option>
          </select>
        ) : (
          <small>{width} × {height}</small>
        )}
        <Icon title="Rotate viewport" active={rotated} onClick={() => rotate(!rotated)}>
          <RotateCw />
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
      <div className="liveStage">
        <div className="liveFrame">
          <div
            className="liveCanvas"
            ref={host}
            style={{ '--ratio': width / height, '--max': width + 'px' }}
            hidden={!!status.error}
          >
            {status.loading && <Spinner />}
          </div>
          {status.error && (
            <div className="liveError" role="alert">
              <CircleAlert />
              <strong>Preview unavailable</strong>
              <p>{status.error}</p>
              <div className="row">
                <button className="button" onClick={options}>
                  Change source
                </button>
                <button className="button primary" onClick={reload}>
                  Retry
                </button>
              </div>
            </div>
          )}
        </div>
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
      <div className="row liveTools">
        <div className="row liveState" role="status" data-status={statusLabel}>
          <i />
          {statusLabel}
        </div>
        <span className="grow" />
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
        <span className="liveRule" />
        <Capture
          project={project}
          id={key}
          hidden={hidden}
          notice={notice}
          disabled={!!status.error || status.loading}
        />
        {!page.browser && (
          <Icon
            title={automatic ? 'Pause live refresh' : 'Resume live refresh'}
            active={automatic}
            onClick={() => toggle(!automatic)}
          >
            <Repeat2 />
          </Icon>
        )}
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
            onClick={() => insert(['Preview element', element.selector, box, style.join('; ')].join('\n'))}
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
