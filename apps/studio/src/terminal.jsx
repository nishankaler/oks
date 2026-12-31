import { useRef, useState, useEffect } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import {
  MessageSquarePlus,
  RotateCw,
  Check,
  CircleAlert,
  LoaderCircle,
  Play,
  Globe,
  Columns2,
  SquareTerminal,
  Plus,
  X,
  ChevronDown,
  Maximize2,
  Minimize2,
} from 'lucide-react'
import { call, Icon } from './ui'

function colors() {
  const { backgroundColor, color, colorScheme } = getComputedStyle(document.documentElement)
  const dark = colorScheme === 'dark'
  return {
    background: backgroundColor,
    foreground: color,
    cursor: color,
    selectionBackground: dark ? '#5a5d65' : '#cbdffa',
    black: '#252525',
    white: '#dfdfdf',
    red: dark ? '#fa948c' : '#b84035',
    green: dark ? '#84d0a7' : '#20844c',
    blue: dark ? '#90bbff' : '#305ec1',
    cyan: dark ? '#8dd5dd' : '#15768a',
    yellow: dark ? '#e7be80' : '#88600d',
    magenta: dark ? '#cea6fa' : '#924fb9',
  }
}
function Shell({ title, update, reviewed, tab, active, visible, notice, theme, onFocus, handles }) {
  const host = useRef(),
    term = useRef()
  const { id, project } = tab
  useEffect(() => {
    const terminal = new XTerm({
      theme: colors(),
      fontFamily: 'Menlo, monospace',
      fontSize: 12,
      lineHeight: 1.16,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: false,
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(host.current)
    handles.current.set(id, terminal)
    terminal.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || !e.metaKey) return true
      if (e.key === 'a') {
        terminal.selectAll()
        e.preventDefault()
        return false
      }
      if (e.shiftKey && ['Home', 'End'].includes(e.key)) {
        e.key === 'Home' ? terminal.scrollToTop() : terminal.scrollToBottom()
        e.preventDefault()
        return false
      }
      return true
    })
    term.current = terminal
    let alive = true,
      started = false
    function resize() {
      if (!host.current?.clientWidth || !host.current.clientHeight) return
      fit.fit()
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(host.current)
    const off = window.studio.terminal((event) => {
      if (event.id !== id) return
      if ('data' in event) {
        if (event.server) update({ server: event.server })
        terminal.write(event.data)
      } else if (event.running) {
        started = true
        update({ status: 'running', watching: true })
        terminal.writeln('\r\n[Rebuilding · ' + tab.action.name + ']')
      } else if (event.stopped) {
        started = false
        update({ status: 'stopped', watching: false })
        terminal.writeln('\r\n' + event.stopped)
        notice(event.stopped)
      } else {
        started = !!event.watching
        const failed = event.exitCode !== 0 || !!event.signal
        const status = event.pending ? 'queued' : failed ? 'failed' : 'passed'
        update({ status, watching: event.watching, server: undefined })
        const reason = event.signal ? 'Signal ' + event.signal : event.exitCode
        terminal.writeln('\r\n[Process exited · ' + reason + ']')
        if (event.watching)
          terminal.writeln(
            event.pending ? 'Rebuild queued.' : 'Watching for edits. Close this tab to stop.'
          )
        if (tab.action && failed && !event.pending)
          notice(tab.action.name + ' failed. See Terminal for details.')
      }
    })
    terminal.onTitleChange((text) => title(text.replace(/[\x00-\x1f]/g, '').slice(0, 60)))
    terminal.onData((data) => {
      if (started) call('terminalInput', id, data).catch((e) => notice(e.message, true))
    })
    terminal.onResize(({ cols, rows }) => {
      if (started) call('terminalSize', id, cols, rows).catch((e) => notice(e.message, true))
    })
    call('terminal', id, project, terminal.cols, terminal.rows, tab.action, tab.shell)
      .then((ok) => {
        if (!alive) return call('terminalClose', id)
        if (tab.action) reviewed(!!ok)
        if (!ok) return
        started = true
        update({ status: 'running', watching: !!tab.action?.watch, target: ok.server })
      })
      .catch((e) => {
        if (alive) {
          update({ status: 'stopped' })
          terminal.writeln(e.message)
          if (tab.action) {
            reviewed(false)
            notice(e.message, true)
          }
        }
      })
    return () => {
      alive = false
      observer.disconnect()
      off()
      handles.current.delete(id)
      terminal.dispose()
      call('terminalClose', id).catch(() => {})
    }
  }, [id])
  useEffect(() => {
    if (active) term.current?.focus()
  }, [active])
  useEffect(() => {
    // The appearance hook resolves System and custom colors before this effect.
    term.current.options.theme = colors()
  }, [theme])
  return <div className="terminalHost" hidden={!visible} ref={host} onPointerDown={onFocus} />
}

export function ShellPicker({ shell, chooseShell, compact }) {
  return (
    <select
      aria-label="Shell for new terminals"
      value={shell}
      style={compact ? { width: 80 } : undefined}
      onChange={(e) => chooseShell(e.target.value)}
    >
      <option value="">Default</option>
      {['zsh', 'bash', 'sh'].map((s) => (
        <option key={s} value={'/bin/' + s}>
          {s}
        </option>
      ))}
    </select>
  )
}

export function Dock({
  shell,
  chooseShell,
  command,
  picker,
  titles,
  project,
  projects,
  visible,
  show,
  notice,
  theme,
  launchRef,
  onWeb,
}) {
  const [tabs, list] = useState([]),
    [selected, select] = useState(null),
    [large, expand] = useState(false)
  const handles = useRef(new Map())
  const [split, pair] = useState(null)
  const [labels, rename] = useState({})
  useEffect(() => {
    function suspend() {
      if (!active || !visible) return
      call('terminalInput', active.id, '\x1a')
        .then(() => notice('Sent Ctrl+Z. Use fg in the shell to resume.'))
        .catch((e) => notice(e.message, true))
    }
    window.addEventListener('terminalSuspend', suspend)
    return () => window.removeEventListener('terminalSuspend', suspend)
  })
  // Mount the PTY listener before asking for approval. Keep a pending action
  // out of the tab bar, focus and split layout until the user accepts.
  const currentProject = useRef(project)
  currentProject.current = project
  const projectTabs = tabs.filter((t) => t.project === project)
  const local = projectTabs.filter((t) => !t.reviewing)
  const active = local.find((t) => t.id === selected) || local.at(-1)
  const other =
    split && local.find((t) => split.includes(t.id) && t !== active && split.includes(active?.id))
  useEffect(() => {
    const cycle = (e) => {
      if (
        !visible ||
        !active ||
        !e.metaKey ||
        !e.shiftKey ||
        !['BracketLeft', 'BracketRight'].includes(e.code)
      )
        return
      select(
        local[(local.indexOf(active) + (e.code === 'BracketRight' ? 1 : -1) + local.length) % local.length]
          .id
      )
      e.preventDefault()
    }
    window.addEventListener('keydown', cycle)
    return () => window.removeEventListener('keydown', cycle)
  })
  function reveal(tab) {
    if (currentProject.current !== tab.project) return
    select(tab.id)
    show(true)
  }
  const add = (action, replace) => {
    if (!project) return
    const tab = { id: 'term-' + crypto.randomUUID(), project, action, shell, reviewing: !!action, replace }
    list((rows) => [...rows, tab])
    if (!action) reveal(tab)
    return tab.id
  }
  function reviewed(tab, approved) {
    if (!approved) return list((rows) => rows.filter((t) => t.id !== tab.id))
    list((rows) =>
      rows
        .filter((t) => t.id !== tab.replace)
        .map((t) => (t.id === tab.id ? { ...t, reviewing: false } : t))
    )
    reveal(tab)
  }
  const webTab = projectTabs.findLast((tab) => tab.action?.web && (!tab.status || tab.status === 'running'))
  const web = webTab && {
    ...webTab,
    server: webTab.status === 'running' ? webTab.target || webTab.server : undefined,
  }
  useEffect(() => {
    if (!web?.server || web.target) return onWeb(web)
    // Avoid treating an incomplete port at the end of a PTY chunk as the URL.
    const timer = setTimeout(() => onWeb(web), 250)
    return () => clearTimeout(timer)
  }, [project, web?.id, web?.server])
  picker.current = {
    web,
    cleanup: local
      .filter((t) => t.action?.stopOnSettle && t.status === 'running')
      .map((t) => ({ id: t.id, name: t.action.name })),
    server:
      (active?.status === 'running' && active.target) ||
      active?.server ||
      web?.server ||
      local.findLast((t) => t.server)?.server,
    list: local.map((t, i) => ({ id: t.id, name: labels[t.id] || 'Terminal ' + (i + 1) })),
    open: (id) => {
      select(id)
      show(true)
    },
    close,
  }
  launchRef.current = (create = false, action) => {
    if (create || !local.length) add(action)
    else show(!visible)
  }
  useEffect(() => {
    list((rows) => rows.filter((t) => projects.some((p) => p.id === t.project)))
  }, [projects])
  function close(id) {
    list((current) => current.filter((t) => t.id !== id))
    if (local.length === 1) {
      show(false)
      expand(false)
    }
  }
  return (
    <section className={'dock ' + (large ? 'maximized' : '')} hidden={!visible || !active}>
      <div className="row dockBar">
        <div className="row grow scroll">
          {local.map((t) => (
            <div key={t.id} className={'row terminalTab ' + (active === t ? 'chosen' : '')}>
              <button onClick={() => select(t.id)}>
                {t.action && t.status === 'running' ? (
                  <LoaderCircle className="spin" />
                ) : t.action && t.status === 'passed' ? (
                  <Check className="passed" />
                ) : t.action && t.status === 'failed' ? (
                  <CircleAlert className="failed" />
                ) : (
                  <SquareTerminal />
                )}
                {t.action?.name || (titles && labels[t.id]) || 'Terminal ' + (local.indexOf(t) + 1)}
              </button>
              <Icon title="Close terminal" onClick={() => close(t.id)}>
                <X />
              </Icon>
            </div>
          ))}
        </div>
        {active?.action && (
          <>
            <span role="status" className={'runStatus ' + active.status}>
              {active.watching && 'Auto-build · '}
              {active.status || 'Review'}
            </span>
            {active.status && !['running', 'queued'].includes(active.status) && (
              <Icon
                title="Run again"
                onClick={() => {
                  if (active.watching)
                    return call('terminalRebuild', active.id).catch((e) => notice(e.message, true))
                  add(active.action, active.id)
                }}
              >
                <RotateCw />
              </Icon>
            )}
          </>
        )}
        <ShellPicker shell={shell} chooseShell={chooseShell} compact />
        <Icon title="Project actions" onClick={() => command('actions')}>
          <Play />
        </Icon>
        <Icon
          title="Preview local site"
          onClick={() => {
            const url = active?.target || active?.action?.previewUrl || active?.server
            if (!url) return command('preview')
            window.dispatchEvent(new CustomEvent('studio:preview', { detail: url }))
          }}
        >
          <Globe />
        </Icon>
        <Icon
          title="Quote selected terminal text"
          onClick={() => {
            const text = handles.current.get(active?.id)?.getSelection()
            if (!text) return notice('Select text in the terminal first.')
            command('quote', text)
          }}
        >
          <MessageSquarePlus />
        </Icon>
        <Icon
          title={other ? 'Show one terminal' : 'Split terminal'}
          active={!!other}
          onClick={() => pair(other ? null : [active.id, local.findLast((t) => t !== active)?.id || add()])}
        >
          <Columns2 />
        </Icon>
        <Icon title="New terminal" onClick={() => add()}>
          <Plus />
        </Icon>
        <Icon title={large ? 'Restore terminal' : 'Expand terminal'} onClick={() => expand(!large)}>
          {large ? <Minimize2 /> : <Maximize2 />}
        </Icon>
        <Icon title="Hide terminal" onClick={() => show(false)}>
          <ChevronDown />
        </Icon>
      </div>
      <div className="terminalPanes">
        {tabs.map((tab) => (
          <Shell
            title={(name) => rename((prev) => ({ ...prev, [tab.id]: name }))}
            update={(next) => list((rows) => rows.map((t) => (t.id === tab.id ? { ...t, ...next } : t)))}
            key={tab.id}
            reviewed={(approved) => reviewed(tab, approved)}
            active={visible && tab === active}
            visible={visible && (tab === active || tab === other)}
            onFocus={() => select(tab.id)}
            {...{ tab, notice, theme, handles }}
          />
        ))}
      </div>
    </section>
  )
}
