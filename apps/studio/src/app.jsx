import { AgentBar } from './agents'
import { CrewActivity, CrewEditor, CrewList, useCrew } from './crew'
import { useWorkspaceStyle } from './studio-settings'
import { useEditorPalette } from './plugin-packs'
import { ProjectHub, isProjectTool } from './project-hub'
import { GameDev } from './game-dev'
import { CloudComputer } from './cloud-computer'
import { Gamepad2 } from 'lucide-react'
import { Recap } from './recap'
import { T3Import } from './t3-import'
import { Transfer } from './transfer'
import { Repositories } from './repo-group'
import { Pairing } from './pairing'
import { Smartphone } from 'lucide-react'
import { Triage } from './triage'
import { promptLink } from '../main/prompt-link.cjs'
import { GuestsDialog } from './guests'
import { Users } from 'lucide-react'
import { useOrganizer, OrganizeDialog, Folders, ResizeSide } from './organizer'
import { useLocalLabels } from './predict-organize'
import { ListFilter, Layers } from 'lucide-react'
import { Compare, Companion } from './comparison'
import { Columns2 } from 'lucide-react'
import { SourceControl } from './source-control'
import { GitPullRequest, AppWindow } from 'lucide-react'
import { Workflows } from './sequences'
import { Launchers, LocalPreview } from './launchers'
import { PreviewPane, usePreview } from './preview-pane'
import { quoteMessage } from './writing.mjs'
import { ExternalAgent } from './external-agent'
import { LocalAgents } from './local-agents'
import { BotAvatar } from './bot-avatar'
import { botPortrait } from './bot-work-state.mjs'
import { Pairs } from './pairs'
import {
  stored,
  usePreferences,
  Preferences,
  HistoryList,
  Worktrees,
  FolderDialog,
  Share,
  Gallery,
  Outputs,
  Diagnostics,
  Usage,
  MonitorStats,
  shortcuts,
  chord,
} from './studio'
import { Provider, QuickOpen, Automations, Branches } from './workflows'
import { createRoot } from 'react-dom/client'
import { Component, useRef, useEffect, useMemo, useReducer, useState } from 'react'
import {
  ArrowRight,
  Cloud,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  Puzzle,
  Store,
  Play,
  Globe,
  Search,
  Settings as Gear,
  SquarePen,
  TriangleAlert,
  SquareTerminal,
  Download,
  GitFork,
  Pin,
  Archive,
  Undo2,
  Redo2,
  Trash2,
  X,
} from 'lucide-react'
import { call, Filter, GitHubIcon, Icon, Modal, Spinner, Wordmark, matches, useLoad } from './ui'
import { GitHub, Plugins, Servers } from './catalog'
import { AccountSidebar, AccountWorkspace } from './account-workspace'
import { accountDrafts } from './account-records.mjs'
import { KeyDialog, useAccount } from './keys'
import { AccountConnections } from './account-connections'
import { Chat } from './chat'
import { Inspector } from './inspector'
import { blank, timeline } from './timeline.mjs'
import { folderCommands, projectName } from './palette.mjs'
import { performShortcut } from './shortcut-actions.mjs'
import { chatPanels } from '../main/shared/cli-panels.cjs'
import { modelLabel } from '../main/model-label.cjs'
import { Dock } from './terminal'
import './app.css'
import './openbot.css'
import './workspace.css'
import './appearance.css'
import './dropdown.css'
import { Appearance, useAppearance } from './appearance'
import { ModelMarketplace } from './marketplace'
import { AccountMenu, Settings } from './settings'

import { countThreadSearchOccurrences } from '../main/shared/threadSearch.mjs'
function SearchChats({ library, rows, describe, close, select }) {
  const [query, filter] = useState('')
  const [term, setTerm] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setTerm(query), 180)
    return () => clearTimeout(t)
  }, [query])
  const results = useLoad(() => (term.trim() ? call('searchChats', term) : []), [term])
  const snippets = new Map((term === query ? results.data || [] : []).map((s) => [s.id, s.snippet]))
  const items = library.chats.filter(
    (c) =>
      !query.trim() ||
      countThreadSearchOccurrences(c.title, query.trim().slice(0, 256)) ||
      matches(describe(c), query) ||
      matches(rows?.[c.id]?.group, query) ||
      snippets.has(c.id)
  )
  return (
    <Modal title="Search chats" close={close}>
      <Filter value={query} set={filter} focus placeholder="Search titles, groups and messages" />
      {items.length ? (
        items.map((c) => (
          <button key={c.id} className="row entry full left" onClick={() => select(c)}>
            <span className="grow">
              {c.archived ? 'Archived · ' : ''}
              {c.title}
              {describe(c) && <small>{describe(c)}</small>}
              {snippets.has(c.id) && <small>{snippets.get(c.id)}</small>}
            </span>
            <small>{projectName(library.projects.find((p) => p.id === c.project)?.name)}</small>
          </button>
        ))
      ) : (
        <div className="empty">
          {term !== query || results.loading ? 'Searching…' : 'No matching chats'}
        </div>
      )}
    </Modal>
  )
}
function ChatRow({ chat, select, active, session, manage, unread, label, peek, leave }) {
  const d = new Date(chat.updated)
  return (
    <div className={'row chatRow ' + (active ? 'chosen' : '')}>
      <button
        className="grow"
        aria-label={chat.title}
        aria-description={label || undefined}
        aria-current={active ? 'page' : undefined}
        onMouseEnter={(event) => peek(event, chat)}
        onMouseLeave={leave}
        onMouseDown={leave}
        onClick={() => select(chat)}
      >
        {chat.pinned ? '◆ ' : ''}
        {chat.title}
        {label && <span className="localChatLabel">{label}</span>}
      </button>
      {session?.grant && <TriangleAlert className="accessMark" aria-label="Full access enabled" />}
      <div className="chatRowEnd">
        {unread || session?.requests.length ? (
          <span className="dot" />
        ) : session?.busy ? (
          <Spinner />
        ) : (
          <small>
            {d.toDateString() === new Date().toDateString()
              ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
              : d.toLocaleDateString([], { month: 'short', day: 'numeric' })}
          </small>
        )}
        <Icon title="Chat options" onClick={() => manage(chat)}>
          <Ellipsis />
        </Icon>
      </div>
    </div>
  )
}
import { Extra, extraDialogs } from './extra'
const viewId = new URLSearchParams(location.search).get('view')
const workspaceKey = viewId ? 'workspace.' + viewId : 'workspace'
import { StudioSetup } from './setup'
const offerSetup = new URLSearchParams(location.search).get('setup')
function App() {
  useEditorPalette()
  const [library, setLibrary] = useState({ projects: [], chats: [], servers: [] })
  const [cloudAvailable, setCloudAvailable] = useState(false)
  const [accessibilityNeeded, setAccessibilityNeeded] = useState(false)
  useEffect(() => {
    let alive = true
    const stop = window.studio.listen(({ method, params }) => {
      if (method === 'chatgpt/status') setCloudAvailable(!!params.connected)
    })
    call('codexCloudAvailable')
      .then((value) => alive && setCloudAvailable(value))
      .catch(() => {})
    return () => {
      alive = false
      stop()
    }
  }, [])
  useEffect(() => {
    if (!accessibilityNeeded) return
    let alive = true
    const check = () =>
      call('computerStatus')
        .then((status) => alive && status.trusted && setAccessibilityNeeded(false))
        .catch(() => {})
    window.addEventListener('focus', check)
    return () => {
      alive = false
      window.removeEventListener('focus', check)
    }
  }, [accessibilityNeeded])
  const [phoneStatus, setPhoneStatus] = useState({ devices: [] })
  const detectedPhone = phoneStatus.detectedIPhone
    ? 'iPhone'
    : phoneStatus.detectedIPad
      ? 'iPad'
      : null
  const [pages, setPages] = useState(['Chat']),
    [id, select] = useState(null),
    [sidebar, show] = useState(true),
    [panel, toggle] = useState(false)
  const page = pages.at(-1)
  const inSettings = page === 'Settings'
  const [openBot, setOpenBot] = useState(null)
  const crew = useCrew()
  const [editingAgent, editAgent] = useState(null)
  const [watching, watchAgents] = useState(false)
  const openBotSurface = useRef()
  const [small, narrow] = useState(() => innerWidth < 768)
  const [drawer, pull] = useState(false)
  const inOpenBot = !!openBot
  const localSidebar = openBot?.nav.ownSidebar
  const covered = small && drawer && !localSidebar
  useEffect(() => {
    if (!inOpenBot) return
    const surface = openBotSurface.current
    const resize = new ResizeObserver(() => {
      const bounds = surface.getBoundingClientRect()
      const drawerWidth = covered
        ? document.querySelector('.shell > .side').getBoundingClientRect().width
        : 0
      call('openBot', 'layout', bounds.x, bounds.y, drawerWidth).catch((error) => notice(error.message, true))
    })
    resize.observe(surface)
    return () => resize.disconnect()
  }, [inOpenBot, covered])
  const [section, setSection] = useState('account')
  // Settings can open a catalog and can itself be entered from one. Avoid loops on Back.
  function go(next) {
    setPages((path) => (path.includes(next) ? path.slice(0, path.indexOf(next) + 1) : [...path, next]))
  }
  const back = () => setPages((path) => (path.length > 1 ? path.slice(0, -1) : path))
  const browse = () => go('Marketplace')
  const [toast, showToast] = useState(''),
    [toastError, showToastError] = useState(false),
    [autoSkillsUndo, setAutoSkillsUndo] = useState(false),
    [dialog, modal] = useState(''),
    [collapsed, fold] = useState([]),
    [adding, menu] = useState(false)
  const toastTimer = useRef()
  function notice(message, error = false, keepUndo = false) {
    clearTimeout(toastTimer.current)
    if (!keepUndo) setAutoSkillsUndo(false)
    showToast(message)
    showToastError(!!error)
    if (message && !error && !keepUndo) toastTimer.current = setTimeout(() => showToast(''), 3000)
  }
  useEffect(() => {
    let live = true
    call('migrate', 'autoSkills')
      .then((result) => {
        if (!live || !result?.skills) return
        setAutoSkillsUndo(true)
        notice(`Imported ${result.skills} skills from Codex and Claude Code`, false, true)
      })
      .catch((error) => {
        if (live) notice(error.message, true)
      })
    return () => {
      live = false
    }
  }, [])
  const [dock, showDock] = useState(false),
    launch = useRef()
  const terminalPicker = useRef()
  const [shell, setShell] = useState(() => localStorage.getItem('terminalShell') || '')
  function chooseShell(value) {
    localStorage.setItem('terminalShell', value)
    setShell(value)
  }
  const [serverUrl, server] = useState('')
  const [editorId, editing] = useState('')
  const [slots, assign] = useState(() => stored('slots', {}))
  function slot(number, save = false) {
    if (save && active) {
      const next = { ...slots, [number]: active.id }
      localStorage.setItem('studio.slots', JSON.stringify(next))
      assign(next)
      notice('Chat assigned to ⌘J ' + number)
    } else {
      const chat = library.chats.find((c) => c.id === slots[number] && !c.archived)
      if (chat) selectChat(chat)
      else notice('Choose /slots to assign this shortcut.')
    }
    modal('')
  }
  const [besideId, setBeside] = useState(null)
  const [panelMode, setPanelMode] = useState('Files')
  const appearance = useAppearance()
  const [targetFile, openFile] = useState(null)
  const [languageTarget, setLanguageTarget] = useState(null)
  useEffect(() => {
    if (dialog !== 'language') setLanguageTarget(null)
  }, [dialog])
  const [prefs, setPrefs] = usePreferences()
  useWorkspaceStyle(prefs)
  useEffect(() => {
    call('lidSleep')
      .then(({ enabled }) => setPrefs({ ...stored('prefs', {}), lidClosed: enabled }))
      .catch(() => {})
  }, [])
  useEffect(() => {
    if (!inOpenBot) return
    const root = document.documentElement
    const style = getComputedStyle(root)
    // Resolve light-dark() and custom backgrounds in the owning Studio window.
    const probe = document.createElement('span')
    root.append(probe)
    const colors = [
      'bg',
      'side',
      'fg',
      'secondary',
      'faint',
      'soft',
      'border',
      'line',
      'hover',
      'selected',
      'red',
      'green',
      'composer',
    ]
    const theme = Object.fromEntries(
      colors.map((key) => {
        probe.style.color = 'var(--' + (key === 'composer' ? 'composer-bg' : key) + ')'
        return [key, getComputedStyle(probe).color]
      })
    )
    probe.remove()
    call('openBot', 'theme', {
      ...theme,
      scheme: style.colorScheme,
      font: style.fontFamily,
      code: style.getPropertyValue('--studio-code-font'),
      codesize: style.getPropertyValue('--studio-code-size'),
      scale: Number(style.zoom),
      pointer: prefs.noPointer ? 'default' : 'pointer',
      accent: style.getPropertyValue('--studio-accent'),
    }).catch((error) => notice(error.message, true))
  }, [
    inOpenBot,
    appearance.color,
    appearance.isGrey,
    appearance.mode,
    prefs.accent,
    prefs.uiFont,
    prefs.codeFont,
    prefs.uiSize,
    prefs.codeSize,
    prefs.noPointer,
  ])
  useEffect(() => {
    call('behavior', {
      keepAwake: prefs.keepAwake || (prefs.awake ? 'agents' : 'off'),
      browsing: prefs.browsing,
      blockedSites: prefs.blockedSites,
      memoryOff: prefs.memoryOff,
    }).catch((e) => notice(e.message, true))
  }, [prefs.keepAwake, prefs.awake, prefs.browsing, prefs.blockedSites, prefs.memoryOff])
  const [card, previewTab] = useState(null)
  const hover = useRef({})
  function leaveTab() {
    clearTimeout(hover.current.timer)
    previewTab(null)
  }
  function peekTab(e, chat) {
    leaveTab()
    const { left, bottom } = e.currentTarget.getBoundingClientRect()
    const composerTop = document.querySelector('.composer')?.getBoundingClientRect().top ?? innerHeight
    const room = Math.max(0, composerTop - 16)
    const top = Math.max(8, Math.min(bottom + 6, composerTop - Math.min(120, room) - 8))
    hover.current.timer = setTimeout(
      () => previewTab({ chat, left: Math.max(8, Math.min(left, innerWidth - 320)), top }),
      700
    )
  }
  useEffect(() => {
    const media = matchMedia('(max-width:767px)')
    const resize = () => {
      narrow(media.matches)
      pull(false)
      leaveTab()
    }
    media.addEventListener('change', resize)
    return () => {
      media.removeEventListener('change', resize)
      clearTimeout(hover.current.timer)
    }
  }, [])
  const [tip, suggest] = useState(null)
  useEffect(() => {
    const first = stored('firstRun', Date.now())
    localStorage.setItem('studio.firstRun', String(first))
    const check = () => {
      if (
        !document.hasFocus() ||
        Date.now() - first < 3600000 ||
        Date.now() - stored('tipTime', 0) < 86400000 ||
        document.querySelector('.veil')
      )
        return
      const tips = [
        ['Press ⌘J to browse keyboard commands.', 'shortcuts'],
        ['Assign up to nine chat shortcuts.', 'slots'],
        ['Run a local command extension.', 'extensions'],
      ]
      const i = stored('tipIndex', 0)
      if (tips[i]) {
        suggest(tips[i])
        localStorage.setItem('studio.tipIndex', String(i + 1))
        localStorage.setItem('studio.tipTime', String(Date.now()))
      }
    }
    const timer = setInterval(check, 60000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!prefs.updateChecks) return
    const check = async () => {
      if (document.hidden || Date.now() - stored('releaseCheck', 0) < 86400000) return
      localStorage.setItem('studio.releaseCheck', String(Date.now()))
      try {
        const data = await call('checkUpdates')
        if (data.newer) notice(data.message + ' Open /updates to install.')
      } catch {}
    }
    check()
    const timer = setInterval(check, 3600000)
    return () => clearInterval(timer)
  }, [prefs.updateChecks])
  const [ready, loaded] = useState(false)
  const [greetingKey, advanceGreeting] = useReducer((n) => n + 1, 0)
  const [trail, navigate] = useState({ list: [], index: -1 })
  const [media, view] = useState(null)
  const [recent, tabs] = useState([])
  const [closed, remember] = useState([])
  const [unread, mark] = useState([])
  useEffect(() => {
    call('localCommands', !!prefs.cli).catch((e) => {
      notice(e.message, true)
      setPrefs((old) => ({ ...old, cli: false }))
    })
  }, [prefs.cli])
  useEffect(() => {
    call('notifications', !!prefs.notifications, prefs.alerts).catch((e) => notice(e.message, true))
  }, [prefs.notifications, prefs.alerts])
  useEffect(() => {
    if (!ready) return
    localStorage.setItem(
      'studio.' + workspaceKey,
      JSON.stringify({ recent, closed, unread, id, project: library.current, sidebar, collapsed })
    )
  }, [ready, recent, closed, unread, id, library.current, sidebar, collapsed])
  useEffect(() => {
    if (!ready || page !== 'Chat' || !library.current) return
    const entry = { id, project: library.current }
    navigate((t) => {
      const last = t.list[t.index]
      if (last?.id === id && last?.project === entry.project) return t
      const list = [...t.list.slice(0, t.index + 1), entry].slice(-100)
      return { list, index: list.length - 1 }
    })
  }, [id, library.current, ready, page])
  async function travel(step) {
    for (let index = trail.index + step; index >= 0 && index < trail.list.length; index += step) {
      const row = trail.list[index],
        chat = library.chats.find((c) => c.id === row.id)
      if (!library.projects.some((p) => p.id === row.project) || (row.id && chat?.project !== row.project))
        continue
      navigate({ ...trail, index })
      await switchTo(row.project, chat)
      return
    }
  }
  const [savedDrafts, setSavedDrafts] = useState({})
  const [pictures, setPictures] = useState({})

  const [inspected, inspect] = useState('')
  const [shareFile, share] = useState(false)
  useEffect(() => {
    share(false)
    showDock(false)
    inspect('')
    openFile(null)
  }, [library.current])
  const [sessions, dispatch] = useReducer(timeline, {})
  const [lifecycle, suggestActions] = useState(null)
  const org = useOrganizer(library, sessions, unread, (project) =>
    suggestActions({ project, kind: 'cleanup' })
  )
  useEffect(() => {
    if (!lifecycle || lifecycle.project !== library.current) return
    let alive = true
    call('launchers', lifecycle.project)
      .then(({ rows }) => {
        if (!alive) return
        const actions = rows.filter((row) => row[lifecycle.kind])
        const running = lifecycle.kind === 'cleanup' ? terminalPicker.current?.cleanup || [] : []
        if (actions.length || running.length)
          modal((current) => current || { type: 'projectEvent', ...lifecycle, actions, running })
      })
      .catch(() => {})
      .finally(() => {
        if (alive) suggestActions(null)
      })
    return () => {
      alive = false
    }
  }, [lifecycle, library.current])
  const [linked, previewLink] = useState('')
  const [remote, setRemote] = useState({ running: false })
  useEffect(() => {
    call('companion', 'status')
      .then(setRemote)
      .catch((e) => notice(e.message, true))
  }, [])
  const [rooms, guests] = useState([])
  const guest = rooms.find((r) => r.id === id)
  useEffect(() => {
    call('guestRooms')
      .then(guests)
      .catch((e) => notice(e.message, true))
  }, [])
  const [failedHistory, failHistory] = useState(null),
    [pending, sendPending] = useState({}),
    [focus, bump] = useState(0)
  const [drafts, write] = useState({}),
    [mentions, tag] = useState({}),
    [refs, attach] = useState({})
  const composers = useRef()
  composers.current = { drafts, mentions, refs, pictures, pending }
  const [keys, updateKeys] = useState([]),
    [preferred, chooseModel] = useState(() => {
      const id = localStorage.getItem('preferredModel')
      return /^(key|provider|chatgpt|cli)-/.test(id) ? id : ''
    })
  const account = useAccount(keys)
  const owner = account.connected && account.profile?.workspace
  const accountSession = useMemo(() => owner && { scope: Symbol(), drafts: accountDrafts() }, [owner])
  const [accountTarget, setAccountTarget] = useState()
  function openAccountChat(id = '') {
    setAccountTarget({ scope: accountSession.scope, id })
    modal('account-chats')
  }
  const accountOpen = accountSession && dialog === 'account-chats' && accountTarget?.scope === accountSession.scope
  useEffect(() => {
    if (!account.state) return
    // Older builds stored an installation ID here. Any value means setup was already offered.
    const stage = localStorage.getItem('studio.setup')
    if (stage === 'signed-in') return
    if (account.connected) {
      localStorage.setItem('studio.setup', 'signed-in')
      return
    }
    if (!offerSetup || stage) return
    localStorage.setItem('studio.setup', 'seen')
    if (!account.needsSignIn) modal('studio-setup')
  }, [account.state, account.connected, account.needsSignIn])
  useEffect(() => {
    localStorage.setItem('preferredModel', preferred)
  }, [preferred])
  const [marketChoice, setMarketChoice] = useState('')
  useEffect(() => {
    if (!marketChoice) return
    window.dispatchEvent(new CustomEvent('chooseModel', { detail: marketChoice }))
    setMarketChoice('')
  }, [marketChoice])
  const project = library.projects.find((p) => p.id === library.current)
  const folder = project?.noFolder ? null : project
  const agentProjects = new Set([
    ...library.projects.filter((p) => p.agent).map((p) => p.id),
    ...crew.map((agent) => agent.project),
  ])
  const live = usePreview(
    project,
    id,
    launch,
    terminalPicker,
    notice,
    () => {
      toggle(false)
      setBeside(null)
    },
    prefs.lastBrowserUrl,
    (url) => setPrefs((old) => (old.lastBrowserUrl === url ? old : { ...old, lastBrowserUrl: url }))
  )
  const active = library.chats.find((c) => c.id === id)
  const agentProject = agentProjects.has(project?.id) || agentProjects.has(active?.project)
  const agent = crew.find((row) => row.project === (active?.project || project?.id))
  const headerTitle = agentProject ? agent?.name || project?.name || active?.title : active?.title
  const parentChat = active?.parent && library.chats.find((c) => c.id === active.parent)
  const current = id || project?.id || 'new'
  const persisted = useRef(new Map())
  const draftWarning = useRef(false)
  // Keep unsent choices across navigation. Never copy grants or one-turn approvals.
  const composerChoices = useRef(new Map())
  useEffect(() => {
    if (!prefs.restoreDrafts || !ready || !project || Object.hasOwn(drafts, current)) return
    const key = current
    call('loadDraft', key)
      .then((value) => {
        persisted.current.set(key, value)
        write((prev) => (Object.hasOwn(prev, key) ? prev : { ...prev, [key]: value }))
      })
      .catch((e) => notice(e.message, true))
  }, [ready, current, prefs.restoreDrafts])
  useEffect(() => {
    if (!prefs.restoreDrafts || !ready) return
    const save = () => {
      for (const [key, value] of Object.entries(drafts)) {
        if (key === 'new' || pending[key] || persisted.current.get(key) === value) continue
        if (!library.projects.some((p) => p.id === key) && !library.chats.some((c) => c.id === key))
          continue
        call('saveDraft', key, value)
          .then(() => {
            persisted.current.set(key, value)
            draftWarning.current = false
          })
          .catch((e) => {
            if (draftWarning.current) return
            draftWarning.current = true
            notice('Drafts aren’t being saved. ' + e.message, true)
          })
      }
    }
    const timer = setTimeout(save, 250)
    window.addEventListener('beforeunload', save)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('beforeunload', save)
    }
  }, [ready, drafts, prefs.restoreDrafts, library, pending])
  const activeView = useRef(current)
  activeView.current = current
  // The Studio event subscription lives for the window. Use the current
  // project and preserve an open dialog, including unsaved changes.
  const openPanel = useRef()
  openPanel.current = (name) => {
    if (dialog || org.dialog || document.querySelector('.veil, dialog[open]'))
      return notice('Close the current dialog before opening ' + name + '.')
    if (
      !active &&
      ['organize', 'artifacts', 'cd', 'share', 'move', 'children', 'pop-out', 'unshare'].includes(name)
    )
      return notice('Choose a desktop conversation first.')
    if (!folder && (folderCommands.has(name) || name === 'cd'))
      return notice('Open a project folder to use this command.')
    if (page !== 'Chat' && (chatPanels.includes(name) || name === 'find' || name === 'diff'))
      return notice('Open Chat to use this command.')
    if (chatPanels.includes(name))
      return window.dispatchEvent(new CustomEvent('commands', { detail: name }))
    if (name === 'tabs' || name === 'cd') return modal(name)
    if (name === 'mcp') return go('MCP servers')
    if (name === 'plugins') return go('Plugins')
    if (name === 'settings') return go('Settings')
    return runCommand(name)
  }
  const destinations = useLoad(
    () => (dialog === 'move' && folder ? call('trees', folder.id).catch(() => []) : []),
    [dialog === 'move', project?.id]
  )
  const branch = useLoad(() => (folder ? call('branch', folder.id) : null), [folder?.id, page])
  const session = sessions[current] || blank
  const loading = !!id && !session.loaded && failedHistory !== id
  useEffect(() => {
    // A new chat surface and its transcript can commit in separate frames.
    // Request a native repaint on these transitions, never on each streamed token.
    if (ready) call('workspaceRendered').catch((e) => notice(e.message, true))
  }, [ready, page, inOpenBot, current, loading])
  const labels = useLocalLabels(page === 'Chat' && !inOpenBot && active?.id, session)
  // Discard an unsent grant when leaving the new-chat composer.
  useEffect(() => {
    if (id || !project || page !== 'Chat' || !session.grant) return
    return () => {
      call('disableFullAccess', current).catch((e) => notice(e.message, true))
    }
    // Replacing a model-specific grant via another hold keeps the composer
    // open. Cleaning up on object identity would revoke the new grant too.
  }, [current, page, !!session.grant])
  useEffect(() => {
    const park = () => dispatch({ method: 'park', params: { threadId: current } })
    const timer = setTimeout(park, 30000)
    const hide = () => {
      if (document.hidden) park()
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [current])
  const inbox = library.chats
    .filter((c) => unread.includes(c.id) || sessions[c.id]?.requests.length || sessions[c.id]?.busy)
    .sort((a, b) => Number(!!sessions[b.id]?.requests.length) - Number(!!sessions[a.id]?.requests.length))
  const opened = recent
    .map((key) => library.chats.find((c) => c.id === key && !c.archived))
    .filter((chat) => chat && !agentProjects.has(chat.project))
  useEffect(() => {
    if (!id || page !== 'Chat') return
    tabs((list) => (list.includes(id) ? list : [...list.slice(-9), id]))
    remember((list) => list.filter((k) => k !== id))
    mark((list) => list.filter((c) => c !== id))
  }, [id, page])
  function closeTab(chat) {
    const next = opened.filter((c) => c.id !== chat.id)
    tabs(next.map((c) => c.id))
    remember((list) => [...list.filter((k) => k !== chat.id).slice(-39), chat.id])
    if (id === chat.id) {
      if (next.length) selectChat(next.at(-1))
      else fresh()
    }
  }
  function stepTab(direction) {
    if (!opened.length) return
    const i = opened.findIndex((c) => c.id === id)
    selectChat(opened[(i + direction + opened.length) % opened.length])
  }
  const models = useMemo(
    () =>
      keys.map((k) => ({
        ...k,
        label: modelLabel(k.model),
        keyLabel: k.label,
      })),
    [keys]
  )
  const setDraft = (value) => write((prev) => ({ ...prev, [current]: value }))
  const setMention = (value) => tag((prev) => ({ ...prev, [current]: value }))
  const addRefs = (value) => attach((prev) => ({ ...prev, [current]: value }))
  const addImages = (value) => setPictures((prev) => ({ ...prev, [current]: value }))
  function insertText(text, close = true) {
    if (typeof text !== 'string' || !text.trim()) return
    const next = [drafts[current], text].filter(Boolean).join('\n\n')
    if (next.length > 100000) return notice('Shorten the draft before adding this selection.')
    setDraft(next)
    if (close) modal('')
    go('Chat')
    if (close || !document.querySelector('.fileEdit')) bump((n) => n + 1)
    else notice('Selection added to the chat draft.')
  }
  useEffect(() => {
    const add = (event) => insertText(event.detail, false)
    window.addEventListener('studio:insert', add)
    return () => window.removeEventListener('studio:insert', add)
  })
  function navigateToFile(path, line, column) {
    modal('')
    go('Chat')
    setBeside(null)
    setPanelMode('Files')
    openFile({ path, line, column })
    toggle(true)
  }
  function showComposer() {
    go('Chat')
    select(null)
    advanceGreeting()
    bump((n) => n + 1)
    modal('')
    menu(false)
    pull(false)
  }
  function fresh() {
    showComposer()
    if (!id) {
      if (session.grant) call('disableFullAccess', current).catch((e) => notice(e.message, true))
      addImages([])
      setDraft('')
      setMention([])
      addRefs([])
    }
  }
  function openLibrary(next) {
    if (!next) return
    setLibrary(next)
    select(null)
    go('Chat')
    modal('')
    bump((n) => n + 1)
  }
  async function open() {
    menu(false)
    try {
      const next = await call('open')
      if (!next?.current) return
      openLibrary(next)
      return true
    } catch (e) {
      notice(e.message, true)
    }
  }
  const selecting = useRef(null)
  async function switchTo(pid, chat = null) {
    // A same-project tab needs no workspace write. If a project switch is
    // pending, even a click back to the displayed project must reach the host.
    if (pid !== library.current || selecting.current) {
      const request = call('select', pid)
      selecting.current = request
      try {
        const next = await request
        if (selecting.current !== request) return
        setLibrary(next)
      } catch (e) {
        if (selecting.current === request) notice(e.message, true)
        return
      } finally {
        if (selecting.current === request) selecting.current = null
      }
    }
    select(chat?.id || null)
    if (!chat) advanceGreeting()
    go('Chat')
    modal('')
    bump((n) => n + 1)
  }
  function forget(pid) {
    call('forget', pid)
      .then((next) => {
        setLibrary(next)
        if (!next.chats.some((c) => c.id === id)) select(null)
      })
      .catch((e) => notice(e.message, true))
  }
  function saveKeys(next) {
    updateKeys(next)
    if (!next.some((k) => k.id === preferred)) chooseModel('')
    bump((n) => n + 1)
  }
  useEffect(() => {
    call('library')
      .then((data) => {
        const saved = stored(workspaceKey, {})
        const valid = (ids) =>
          Array.isArray(ids) ? ids.filter((k) => data.chats.some((c) => c.id === k)) : []
        remember(valid(saved.closed))
        mark(valid(saved.unread))
        if (prefs.restore) {
          tabs(valid(saved.recent))
          // The main window always starts on the last project's welcome
          // screen. Only a reopened secondary window resumes its selection.
          if (
            viewId &&
            saved.project === data.current &&
            data.chats.some((c) => c.id === saved.id && c.project === data.current && !c.archived)
          )
            select(saved.id)
          if (Array.isArray(saved.collapsed)) fold(saved.collapsed)
          show(saved.sidebar !== false)
        }
        const popped = new URLSearchParams(location.search).get('chat')
        if (
          popped &&
          data.chats.some((c) => c.id === popped && c.project === data.current && !c.archived)
        ) {
          select(popped)
          show(false)
        }
        setLibrary(data)
        loaded(true)
      })
      .catch((e) => notice(e.message, true))
    call('keys')
      .then(updateKeys)
      .catch((e) => notice(e.message, true))
    call('phone', 'status')
      .then(setPhoneStatus)
      .catch(() => {})
    const onNotice = (e) => {
      const detail = e.detail
      notice(typeof detail === 'string' ? detail : detail?.message, !!detail?.error)
    }
    window.addEventListener('notice', onNotice)
    const receiveLink = () =>
      call('takeLinkedDraft')
        .then((text) => {
          if (text) previewLink(text)
        })
        .catch((e) => notice(e.message, true))
    if (!viewId) receiveLink()
    const stop = window.studio.listen((event) => {
      if (event.method === 'phone/status') return setPhoneStatus(event.params)
      if (event.method === 'computer/accessibility-needed') return setAccessibilityNeeded(true)
      if (event.method === 'openbot/dismiss') return pull(false)
      if (event.method === 'openbot/sidebar') return (innerWidth < 768 ? pull : show)((value) => !value)
      if (event.method === 'openbot/status')
        return setOpenBot(event.params.state === 'closed' ? null : event.params)
      if (event.method === 'chat/new') return showComposer()
      if (event.method === 'settings/open') return go('Settings')
      if (event.method === 'panel/open') return openPanel.current(event.params.name)
      if (event.method === 'pr/changed') return event.params.message && notice(event.params.message)
      if (['project/changed', 'preview/status', 'preview/browser', 'tasks/changed'].includes(event.method))
        return
      if (event.method === 'draft/link') return receiveLink()
      if (event.method === 'companion/state') return setRemote(event.params)
      if (event.method === 'guest/changed') return guests(event.params.rooms)
      if (event.method === 'connection/event') return notice(event.params.message)
      if (event.method === 'service/state')
        return setPrefs({ ...stored('prefs', {}), cli: event.params.enabled })
      if (event.method === 'model/select') {
        chooseModel(event.params.id)
        window.dispatchEvent(new CustomEvent('chooseModel', { detail: event.params.id }))
        return
      }
      if (event.method === 'keys/updated') return void call('keys').then(updateKeys)
      if (event.method === 'library/changed')
        return void call('library').then((data) => {
          setLibrary(data)
          select((id) => (data.chats.some((c) => c.id === id && c.project === data.current) ? id : null))
        })
      if (event.method === 'chat/deleted') {
        const key = event.params.threadId
        labels.forget(key)
        select((prev) => (prev === key ? null : prev))
        for (const set of [write, attach, tag, setPictures, setSavedDrafts])
          set((old) => {
            const next = { ...old }
            delete next[key]
            return next
          })
        for (const set of [mark, tabs, remember]) set((ids) => ids.filter((id) => id !== key))
        setLibrary((data) => ({ ...data, chats: data.chats.filter((c) => c.id !== key) }))
        dispatch(event)
        return
      }
      if (event.method === 'navigate') {
        call('library').then((data) => {
          const chat = data.chats.find((c) => c.id === event.params.threadId)
          if (chat) selectChat(chat)
        })
        return
      }
      if (event.method === 'chat/updated') {
        const { chat } = event.params
        if (chat)
          setLibrary((prev) => ({ ...prev, chats: [chat, ...prev.chats.filter((c) => c.id !== chat.id)] }))
        if (event.params.threadId) dispatch(event)
        return
      }
      if (event.method === 'turn/completed' && event.params.threadId !== activeView.current)
        mark((list) => [...new Set([...list, event.params.threadId])])
      dispatch(event)
    })
    return () => {
      stop()
      window.removeEventListener('notice', onNotice)
    }
  }, [])
  useEffect(() => () => clearTimeout(toastTimer.current), [])
  useEffect(() => {
    let live = true
    failHistory(null)
    if (!id || session.loaded) return
    call('history', id)
      .then((turns) => {
        if (live) dispatch({ method: 'history', params: { threadId: id, turns } })
      })
      .catch((e) => {
        if (!live) return
        failHistory(id)
        notice(e.message, true)
      })
    return () => {
      live = false
    }
  }, [id, session.loaded])
  useEffect(() => {
    const key = (e) => {
      if (document.querySelector('.openBotWorkspace')) {
        if (e.key === 'Escape') pull(false)
        return
      }
      if (e.defaultPrevented || e.target.closest?.('select:open')) return
      if (inSettings && (e.key === 'Escape' || (e.metaKey && ['b', ','].includes(e.key)))) return
      if (e.key === 'Escape') {
        menu(false)
        if (!org.dialog) org.check([])
        return
      }
      if (dialog || org.dialog || document.querySelector('.veil, dialog[open]')) return
      if (isChat && e.metaKey && e.altKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault()
        if (e.key === 'ArrowRight') {
          toggle(true)
          requestAnimationFrame(() => document.querySelector('.inspector .tree')?.focus())
        } else document.querySelector('textarea[aria-label=Message]')?.focus()
        return
      }
      if (isChat && !e.defaultPrevented && !e.isComposing && !e.target.closest?.('.xterm')) {
        const binding = Object.entries({ ...shortcuts, ...prefs.keys }).find(
          ([key, code]) =>
            code === chord(e) &&
            (key !== 'cyclePermission' || e.target.matches?.('textarea[aria-label="Message"]'))
        )?.[0]
        if (binding && project && (binding !== 'close' || active)) {
          e.preventDefault()
          if (binding === 'dictation') {
            if (!e.repeat) window.dispatchEvent(new Event('toggleDictation'))
            return
          }
          if (['previousMessage', 'nextMessage', 'previousUser', 'nextUser', 'presets'].includes(binding))
            window.dispatchEvent(new CustomEvent('chatShortcut', { detail: binding }))
          else if (
            !performShortcut(binding, {
              toggleSidebar: toggleSide,
              toggleBrowser,
              openSettings: () => go('Settings'),
              openModelMenu: () => window.dispatchEvent(new Event('openModelMenu')),
              raiseEffort: () =>
                window.dispatchEvent(new CustomEvent('chatShortcut', { detail: 'raiseEffort' })),
              lowerEffort: () =>
                window.dispatchEvent(new CustomEvent('chatShortcut', { detail: 'lowerEffort' })),
              cyclePermission: () =>
                window.dispatchEvent(new CustomEvent('chatShortcut', { detail: 'cyclePermission' })),
              stop: () => window.dispatchEvent(new CustomEvent('chatShortcut', { detail: 'stop' })),
              agents: () => runCommand('agents'),
              search: () => modal('search'),
              chat: () => runCommand('chat'),
            })
          )
            runCommand(binding)
          return
        }
      }
      if (isChat && folder && e.key === '~' && e.ctrlKey) {
        e.preventDefault()
        launch.current()
        return
      }
      if (isChat && folder && e.code === 'Backquote' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        launch.current()
        return
      }
      if (isChat && e.ctrlKey && e.key === 'Tab') {
        e.preventDefault()
        stepTab(e.shiftKey ? -1 : 1)
        return
      }
      if (
        isChat &&
        e.metaKey &&
        !e.altKey &&
        /^Digit[0-9]$/.test(e.code) &&
        opened[(Number(e.code.at(-1)) || 10) - 1]
      ) {
        e.preventDefault()
        selectChat(opened[(Number(e.code.at(-1)) || 10) - 1])
        return
      }
      if (!e.metaKey) return
      if (isChat && folder && e.code === 'KeyP' && !e.shiftKey) {
        e.preventDefault()
        modal('quick')
        return
      }
      if (isChat && active && e.code === 'KeyF' && !e.shiftKey) {
        e.preventDefault()
        window.dispatchEvent(new Event('jump'))
        return
      }
      if (isChat && e.shiftKey && e.code === 'KeyT') {
        e.preventDefault()
        runCommand('reopen')
        return
      }
      if (isChat && project && e.shiftKey && e.code === 'KeyP') {
        e.preventDefault()
        window.dispatchEvent(new Event('commands'))
        return
      }
      if (isChat && project && e.shiftKey && e.code === 'KeyF') {
        e.preventDefault()
        runCommand('find')
        return
      }
      switch (e.key) {
        case 'o':
          open()
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  function stashComposer(ignore = []) {
    const latest = composers.current
    const draft = {
      text: latest.drafts[current] || '',
      tags: latest.mentions[current] || [],
      refs: latest.refs[current] || [],
      images: latest.pictures[current] || [],
    }
    if (
      (!draft.text.trim() || ignore.includes(draft.text.trim())) &&
      !draft.tags.length &&
      !draft.refs.length &&
      !draft.images.length
    )
      return false
    setSavedDrafts((prev) => ({ ...prev, [current]: [...(prev[current] || []).slice(-4), draft] }))
    return true
  }
  async function send(options, onLocked, advance = false) {
    if (pending[current]) return
    // Let the next draft start while Studio validates the submitted one.
    sendPending((prev) => ({ ...prev, [current]: options.text }))
    setDraft('')
    addImages([])
    // Leave selected controls visible for follow-ups, scoped to this conversation.
    const pinned = (options.tags || []).filter(t => t.kind === 'builtin' || t.robloxStudio)
    setMention(advance ? [] : pinned)
    addRefs([])
    try {
      const chat = await call('send', {
        ...options,
        autoCompact: !!prefs.autoCompact,
        compactWhen: prefs.compactWhen,
      })
      composerChoices.current.delete(current)
      if (advance && pinned.length) tag((prev) => ({ ...prev, [chat.id]: pinned }))
      // A new chat starts under the project key until the host assigns its ID.
      if (chat.id !== current && !advance) {
        for (const set of [write, attach, tag, setPictures]) {
          set((prev) => {
            const value = prev[current]
            if (!value?.length) return prev
            return { ...prev, [current]: typeof value === 'string' ? '' : [], [chat.id]: value }
          })
        }
      }
      setLibrary((prev) => ({ ...prev, chats: [chat, ...prev.chats.filter((c) => c.id !== chat.id)] }))
      if (activeView.current === current) {
        if (!advance) select(chat.id)
        else {
          const list = library.chats.filter((c) => !c.archived)
          const next = id && list[list.findIndex((c) => c.id === id) + 1]
          if (next) await switchTo(next.project, next)
          else {
            select(null)
            bump((n) => n + 1)
          }
        }
      }
      fold((v) => v.filter((p) => p !== chat.project))
      return true
    } catch (e) {
      // Keep the two messages separate, especially when the first was a shell command.
      const stash = composers.current.pending[current] && stashComposer()
      setDraft(drafts[current] || '')
      addImages(pictures[current] || [])
      setMention(mentions[current] || [])
      addRefs(refs[current] || [])
      if (e.message.startsWith('Sync models to refresh access')) modal('key')
      else if (e.message.startsWith('Saved model locked.') && onLocked) onLocked(options.model)
      else if (!stash) notice(e.message, true)
      if (stash) notice(e.message + ' Your follow-up is in Saved drafts.', true)
      return false
    } finally {
      sendPending((prev) => {
        const next = { ...prev }
        delete next[current]
        return next
      })
    }
  }
  async function runCommand(name, messageId, target = active) {
    try {
      if (name === 'gamedev' || name === 'roblox') {
        modal('')
        return go('GameDev')
      }
      if (name === 'agents') return await call('openBot')
      if (name === 'chat') {
        if (project?.noFolder) return id ? fresh() : go('Chat')
        const result = await call('command', 'chat', null, project.id)
        openLibrary(result.library)
        return
      }
      if (name === 'preview') {
        toggle(false)
        setBeside(null)
        server(messageId || terminalPicker.current?.server || '')
        return modal('preview')
      }
      if (project?.noFolder && folderCommands.has(name))
        return notice('Open a project folder to use this command.')
      if (name === 'cd' && project?.noFolder) messageId = null
      if (isProjectTool(name)) return folder ? modal(name) : notice('Open a project first.')
      if (name === 'workflows') return project ? modal(name) : notice('Open a project first.')
      if (['acp', 'claude', 'devin'].includes(name))
        return project ? modal(name) : notice('Open a project first.')
      if (name === 'actions') return project ? modal('actions') : notice('Open a project first.')
      if (name === 'quote') {
        const next = [drafts[current], quoteMessage(messageId)].filter(Boolean).join('\n\n')
        if (next.length > 100000) return notice('Select a shorter passage to quote.')
        setDraft(next)
        bump((n) => n + 1)
        return
      }
      if (name === 'external-draft') {
        editing(await call('draftEditor', 'start', messageId ?? drafts[current] ?? ''))
        return modal('external-draft')
      }
      if (name === 'open-app')
        return await call('openApp', messageId.view.server, messageId.view.tool, target.id, messageId.id)
      if (extraDialogs.includes(name)) {
        if (name === 'gallery') view(messageId)
        return modal(name)
      }
      if (['scrollbar', 'paste-summary', 'terminal-title'].includes(name)) {
        const key = {
          scrollbar: 'hideScroll',
          'paste-summary': 'collapsePaste',
          'terminal-title': 'terminalTitle',
        }[name]
        const value = !prefs[key]
        setPrefs({ ...prefs, [key]: value })
        return notice(name + ' · ' + ((name === 'scrollbar' ? !value : value) ? 'On' : 'Off'))
      }
      if (name === 'suspend') {
        if (!dock) return notice('Open a terminal first.')
        return window.dispatchEvent(new Event('terminalSuspend'))
      }
      if (name === 'restart-service') return notice((await call('restartService')) || 'Restart cancelled.')
      if (name === 'logs') {
        if (await call('saveLogs')) notice('Log saved.')
        return
      }
      if (name === 'clear-log') {
        await call('logs', 'clear')
        return notice('Console cleared.')
      }
      if (name === 'window' || name === 'reopen-window')
        return await call('newWindow', name === 'reopen-window')
      if (name === 'delete') {
        const next = await call('deleteChat', target.id)
        if (next) setLibrary(next)
        return
      }
      if (name === 'back' || name === 'forward') return travel(name === 'back' ? -1 : 1)
      if (name === 'focus') return bump((n) => n + 1)
      if (name === 'reload') {
        const data = await call('reload')
        setLibrary(data)
        updateKeys(await call('keys'))
        branch.refresh()
        if (active && !session.busy)
          dispatch({
            method: 'history',
            params: { threadId: id, turns: await call('history', id), replace: true },
          })
        return notice('Workspace refreshed.')
      }
      if (name === 'play') return modal('play')
      if (name === 'settings-window') return await call('preferencesWindow')
      if (name === 'performance') return setPrefs({ ...prefs, performance: !prefs.performance })
      if (name === 'text') {
        const modes = ['auto', 'precision', 'legibility', 'speed']
        const render = modes[(modes.indexOf(prefs.render || 'auto') + 1) % modes.length]
        setPrefs({ ...prefs, render })
        return notice('Text rendering · ' + render)
      }
      if (name === 'editor') {
        if (!inspected || !panelOpen) return notice('Open a project file first with ⌘P.')
        return await call('editor', project.id, inspected)
      }
      if (name === 'unshare') {
        await call('share', id, 'stop')
        return notice('Sharing stopped.')
      }
      if (name === 'copy-id') {
        await navigator.clipboard.writeText(id)
        return notice('Chat ID copied.')
      }
      if (name === 'parent' || name === 'next-child' || name === 'previous-child') {
        const root = active.parent || id
        const rows = library.chats.filter((c) => c.parent === root && !c.archived)
        const i = rows.findIndex((c) => c.id === id)
        const next =
          name === 'parent'
            ? library.chats.find((c) => c.id === active.parent)
            : rows[i === -1 ? 0 : (i + (name === 'next-child' ? 1 : -1) + rows.length) % rows.length]
        return next ? selectChat(next) : notice('No related chat available.')
      }
      if (name === 'media' || name === 'artifacts') {
        view(messageId)
        return modal(name)
      }
      if (
        (name === 'cd' && messageId === undefined) ||
        [
          'preferences',
          'diagnostics',
          'triage',
          'inbox',
          'closed',
          'archived',
          'children',
          'worktrees',
          'usage',
          'wrapped',
          'share',
          'move',
        ].includes(name)
      )
        return modal(name)
      if (name === 'copy-prompt-link') {
        await navigator.clipboard.writeText(promptLink(messageId))
        return notice('Prompt link copied. Anyone with the link can read the text.')
      }
      if (name === 'prompt-preview') return previewLink(messageId)
      if (name === 'import-editor' || name === 'transfer') return modal('transfer')
      if (name === 'import-t3') return project ? modal(name) : notice('Open a destination project first.')
      if (name === 'repositories') return project ? modal(name) : notice('Open a project first.')
      if (name === 'companion') return modal(name)
      if (name === 'guests') return modal('guests')
      if (name === 'views') return org.open({ filters: true })
      if (name === 'project-defaults')
        return project ? org.open({ project }) : notice('Open a project first.')
      if (name === 'organize' && target) return org.open({ ids: [target.id] })
      if (name === 'compare') return project ? modal('compare') : notice('Open a project first.')
      if (name === 'beside') return alongside(!target || target.id === id ? besideChoices[0] : target)
      if (name === 'pop-out' && target) return await call('popChat', target.id)
      if (name === 'git') return project ? modal('git') : notice('Open a project first.')
      if (name === 'new') return runCommand('chat')
      if (name === 'search') return modal('search')
      if (name === 'rename') return agentProject ? undefined : modal(active)
      if (name === 'theme') return modal('theme')
      if (name === 'terminal' || name === 'new-terminal') return launch.current(name === 'new-terminal')
      if (name === 'login') return addKey()
      if (['provider', 'quick', 'automations', 'branch'].includes(name)) return modal(name)
      if (name === 'copy') {
        await navigator.clipboard.writeText(await call('copyChat', target.id))
        return notice('Conversation copied.')
      }
      if (name === 'path') {
        await navigator.clipboard.writeText(project.root)
        return notice('Project path copied.')
      }
      if (name === 'background') return fresh()
      if (name === 'next' || name === 'previous') return stepTab(name === 'next' ? 1 : -1)
      if (name === 'close') return closeTab(target)
      if (name === 'child') {
        const chat = library.chats.find((c) => c.id === messageId)
        return chat ? selectChat(chat) : notice('Chat unavailable.')
      }
      if (name === 'unread' || name === 'previous-unread') {
        const rows = library.chats.filter((c) => !c.archived),
          i = rows.findIndex((c) => c.id === id)
        const ordered = [...rows.slice(i + 1), ...rows.slice(0, i + 1)]
        const chat = (name === 'unread' ? ordered : ordered.reverse()).find((c) => unread.includes(c.id))
        return chat ? selectChat(chat) : notice('No unread replies.')
      }
      if (name === 'reopen') {
        const list = closed
        const chat = list
          .slice()
          .reverse()
          .map((k) => library.chats.find((c) => c.id === k))
          .find(Boolean)
        if (!chat) return notice(name === 'unread' ? 'No unread replies.' : 'No recently closed chat.')
        if (name === 'reopen') remember((list) => list.filter((k) => k !== chat.id))
        return selectChat(chat)
      }
      if (name === 'import') {
        const chat = await call('importChat', project.id)
        if (chat) {
          setLibrary(await call('library'))
          select(chat.id)
        }
        return
      }
      if (name === 'title') {
        if (agentProject) return
        const next = await call('rename', target.id, messageId)
        setLibrary(next)
        return
      }
      if (['diff', 'find'].includes(name)) {
        setPanelMode(name === 'find' ? 'Search' : 'Changes')
        return toggle(true)
      }
      if (name === 'export' || name === 'export-json') {
        if (await call('exportChat', target.id, name === 'export-json')) notice('Conversation saved.')
        return
      }
      const result = await call('command', name, target?.id, target?.project || project.id, messageId)
      if (!result) return
      setLibrary(result.library)
      if (result.history) {
        dispatch({
          method: 'history',
          params: { threadId: target.id, turns: result.history, replace: true },
        })
        if (result.restored) {
          if (stashComposer(['/undo', '/redo'])) {
            notice('Draft set aside. Use /pop to restore it.')
          }
          setMention([])
          setDraft(result.restored.content[0].text)
          addImages(result.restored.images || [])
          addRefs(result.restored.refs || [])
        } else if (result.redo) {
          setDraft('')
          addImages([])
          addRefs([])
        }
        bump((n) => n + 1)
      }
      if (result.selected !== undefined) {
        if (target?.id === id || name === 'fork' || name === 'side') select(result.selected)
      } else openLibrary(result.library)
      if (name === 'worktree') suggestActions({ project: result.library.current, kind: 'setup' })
      if (result.message) notice(result.message)
    } catch (e) {
      notice(e.message, true)
    }
  }
  const addKey = (changeAccount) => modal(changeAccount === true ? 'switch-account' : 'key')
  function selectAccountModel(key) {
    chooseModel(key)
    setMarketChoice(key)
    go('Chat')
    modal('')
    bump((n) => n + 1)
  }
  function openAccount() {
    setSection('account')
    go('Settings')
  }
  const selectChat = (chat) => switchTo(chat.project, chat)
  const isChat = page === 'Chat'
  const panelOpen = folder && panel && isChat
  const besideChoices = library.chats
    .filter((c) => !c.archived && c.id !== id)
    .sort(
      (a, b) =>
        Number(!!active?.comparison && b.comparison?.batch === active.comparison.batch) -
        Number(!!active?.comparison && a.comparison?.batch === active.comparison.batch)
    )
  const beside = besideId && besideChoices.find((c) => c.id === besideId)
  const chatOnly = live.chatOnly || (live.compact && session.requests.length > 0)
  const browserVisible = !!live.page && !panelOpen && !beside && !chatOnly
  const slim = small || live.compact
  function toggleBrowser() {
    if (!live.page) {
      if (slim) showDock(false)
      live.openBrowser()
      return
    }
    toggle(false)
    setBeside(null)
    if (slim) showDock(false)
    live.showChat(browserVisible)
  }
  const browserTab = (
    <button
      className="browserTab"
      title={!live.page ? 'Show side browser' : browserVisible ? 'Hide side browser' : 'Show side browser'}
      aria-pressed={browserVisible}
      aria-controls={live.page ? 'side-browser' : undefined}
      disabled={slim && !!session.requests.length}
      onClick={toggleBrowser}
    >
      <Globe />
      Browser
    </button>
  )
  function alongside(chat) {
    if (!chat) return notice('Open another chat first.')
    toggle(false)
    setBeside(chat.id)
  }
  const visibleSide = !localSidebar && (small ? drawer : sidebar)
  const toggleSide = () => (small ? pull(!drawer) : show(!sidebar))
  useEffect(() => {
    pull(false)
    leaveTab()
  }, [page, id, dialog, library.current, inOpenBot])
  const sideButton = (
    <Icon title="Toggle sidebar (⌘B)" onClick={toggleSide}>
      <PanelLeft />
    </Icon>
  )
  async function askLocalAgent(id) {
    if (!folder && !(await open())) return
    go('Chat')
    modal(id)
  }
  const renderChat = (tags = mentions[current] || [], setTags = setMention, suspended = false) => (
    <Chat
      key={current}
      suspended={inOpenBot || !!dialog || suspended}
      composerChoices={composerChoices}
      greetingKey={ready ? greetingKey : null}
      prefs={prefs}
      stashed={savedDrafts[current] || []}
      stash={(next) => setSavedDrafts((rows) => ({ ...rows, [current]: next }))}
      project={project}
      agentProject={agentProject}
      bot={crew.find((a) => a.project === project?.id)}
      projects={library.projects}
      chats={library.chats}
      switchTo={switchTo}
      open={open}
      go={go}
      active={active}
      session={session}
      historyLoading={loading}
      send={send}
      pending={pending[current]}
      dispatch={dispatch}
      models={models}
      notice={notice}
      draft={drafts[current] || ''}
      setDraft={setDraft}
      tags={tags}
      setTags={setTags}
      command={runCommand}
      images={pictures[current] || []}
      addImages={addImages}
      shareFile={!!folder && shareFile}
      inspected={panelOpen ? inspected : ''}
      share={(value) => {
        share(value)
        if (value) toggle(true)
      }}
      refs={refs[current] || []}
      addRefs={addRefs}
      focus={focus}
      addKey={addKey}
      account={account}
      connectModels={openAccount}
      browse={browse}
      defaults={org.data.projects?.[project?.id]}
      preferred={preferred}
      chooseModel={chooseModel}
      branch={branch.data}
    />
  )
  const workspace = (
    <div
      className={'shell' + (prefs.motion ? '' : ' still')}
      data-text={prefs.text}
      data-render={prefs.render}
      data-scroll={prefs.hideScroll ? 'hidden' : 'visible'}
    >
      {accessibilityNeeded && (
        <div className="accessibilityBanner" role="status">
          <span>Studio needs Accessibility to control apps</span>
          <button onClick={() => call('computerStatus', true).catch((error) => notice(error.message, true))}>
            Open Settings
          </button>
        </div>
      )}
      {inSettings && !inOpenBot && (
        <Settings
          {...{ section, setSection, back, go, modal, browse, notice }}
          {...{ library, project, org, forget, open, keys, addKey, account }}
          {...{ appearance, prefs, setPrefs, shell, chooseShell }}
          updateKeys={saveKeys}
          useAccountModel={selectAccountModel}
          blocked={!!(dialog || org.dialog)}
        />
      )}
      {(!inSettings || inOpenBot) && covered && (
        <button className="drawerShade" aria-label="Close sidebar" onClick={() => pull(false)} />
      )}
      {(!inSettings || inOpenBot) && visibleSide && (
        <aside
          onClickCapture={(event) => {
            if (!inOpenBot || event.target.closest('.traffic, .agentSection, .sideResize, .agentControl'))
              return
            if (event.target.closest('button, a')) call('openBot', 'close')
          }}
          className="side"
          style={small ? undefined : { flexBasis: Math.min(org.width, innerWidth * 0.48) }}
        >
          {!small && <ResizeSide org={org} hide={() => show(false)} />}
          <div className="traffic">{sideButton}</div>
          <div className="row sidebarBrand">
            <AccountMenu
              choose={(id) => {
                setSection(id)
                go('Settings')
              }}
            />
            {openBot ? (
              <div className="row agentControl">
                <Icon
                  title="Organize bots"
                  disabled={!openBot.nav.agents}
                  onClick={() => agentAction('organize')}
                >
                  <ListFilter />
                </Icon>
                <Icon
                  title="Search bots"
                  disabled={!openBot.nav.agents}
                  onClick={() => agentAction('search')}
                >
                  <Search />
                </Icon>
              </div>
            ) : (
              <>
                <Icon
                  title="Sidebar Views"
                  active={Object.values(org.view).some(Boolean)}
                  onClick={() => org.open({ filters: true })}
                >
                  <ListFilter />
                </Icon>
                <Icon title="Search chats (⌘K)" onClick={() => modal('search')}>
                  <Search />
                </Icon>
              </>
            )}
          </div>
          <nav>
            <button onClick={() => runCommand('chat')}>
              <SquarePen />
              New chat<kbd>⌘N</kbd>
            </button>
            {phoneStatus.devices?.find((device) => device.online) ? (
              <div className="phonePresence" role="status">
                <Smartphone />
                {phoneStatus.devices.find((device) => device.online).name} · Online
              </div>
            ) : detectedPhone && !phoneStatus.devices?.length ? (
              <button
                className="phonePresence"
                onClick={() => {
                  setSection('phone')
                  go('Settings')
                }}
              >
                <Smartphone />
                {detectedPhone} connected · Pair
              </button>
            ) : null}
            {accountSession && (
              <button disabled={account.syncing} onClick={() => openAccountChat()}>
                <Cloud />
                Account chats
              </button>
            )}
            {remote.running && (
              <button onClick={() => modal('companion')}>
                <Smartphone />
                Companion<kbd>{remote.clients.filter((c) => !c.approved).length || 'Live'}</kbd>
              </button>
            )}
            {rooms.length > 0 && (
              <button onClick={() => modal('guests')}>
                <Users />
                Guest Links<kbd>{rooms.reduce((sum, r) => sum + r.pending, 0) || rooms.length}</kbd>
              </button>
            )}
            {cloudAvailable && (
              <button
                className={!inOpenBot && page === 'Cloud computer' ? 'chosen' : ''}
                aria-current={!inOpenBot && page === 'Cloud computer' ? 'page' : undefined}
                onClick={() => go('Cloud computer')}
              >
                <Cloud />
                Cloud computer
              </button>
            )}
            <button className={!inOpenBot && page === 'GameDev' ? 'chosen' : ''}
              aria-current={!inOpenBot && page === 'GameDev' ? 'page' : undefined}
              onClick={() => go('GameDev')}>
              <Gamepad2 />
              GameDev
            </button>
            <button className={!inOpenBot && page === 'Plugins' ? 'chosen' : ''} onClick={() => go('Plugins')}>
              <Puzzle />
              Plugins
            </button>
            <button
              className={!inOpenBot && page === 'Marketplace' ? 'chosen' : ''}
              aria-current={!inOpenBot && page === 'Marketplace' ? 'page' : undefined}
              onClick={browse}
            >
              <Store />
              Marketplace
            </button>
          </nav>
          {accountSession && (
            <AccountSidebar key={owner} owner={owner} paused={accountOpen} open={openAccountChat} />
          )}
          {!openBot && (
            <CrewList
              {...{ sessions, unread }}
              agents={crew}
              chats={library.chats.filter((c) => !c.archived)}
              active={isChat ? project?.id : null}
              open={(agent, chat) => switchTo(agent.project, chat)}
              edit={editAgent}
              watch={() => watchAgents(true)}
            />
          )}
          <div className="relative row sideTitle">
            <span className="grow">Projects</span>
            <Icon title="Add project" onClick={() => menu(!adding)}>
              <FolderPlus />
            </Icon>
            {adding && (
              <>
                <div className="dismiss" onClick={() => menu(false)} />
                <div className="menu projectsMenu">
                  <button onClick={open}>
                    <FolderOpen />
                    Open folder
                  </button>
                  <button
                    onClick={() => {
                      menu(false)
                      go('GitHub')
                    }}
                  >
                    <GitHubIcon />
                    Clone from GitHub
                  </button>
                </div>
              </>
            )}
          </div>
          <Folders
            {...{ org, library, collapsed, fold, project, switchTo, open }}
            active={!inOpenBot && isChat ? id : undefined}
            renderChat={(chat) => (
              <ChatRow
                key={chat.id}
                chat={chat}
                session={sessions[chat.id]}
                label={labels.describe(chat)}
                unread={unread.includes(chat.id)}
                select={selectChat}
                active={!inOpenBot && isChat && id === chat.id}
                manage={modal}
                peek={peekTab}
                leave={leaveTab}
              />
            )}
          />
          <nav className="bottomnav">
            <button className={page === 'MCP servers' ? 'chosen' : ''} onClick={() => go('Settings')}>
              <Gear />
              Settings<kbd>⌘,</kbd>
            </button>
          </nav>
        </aside>
      )}
      {watching && !editingAgent && (
        <CrewActivity
          {...{ sessions }}
          agents={crew}
          chats={library.chats.filter((c) => !c.archived)}
          open={(agent, chat) => {
            watchAgents(false)
            switchTo(agent.project, chat)
          }}
          edit={editAgent}
          close={() => watchAgents(false)}
        />
      )}
      {editingAgent && (
        <CrewEditor
          agent={editingAgent}
          savedAppearance={crew.find((row) => row.id === editingAgent.id)?.appearance}
          models={models}
          close={() => editAgent(null)}
          created={(agent) => switchTo(agent.project)}
        />
      )}
      {openBot && (
        <section className="openBotWorkspace" aria-label="Bots">
          <AgentBar
            workspace={openBot}
            plugins={async () => {
              await call('openBot', 'close')
              go('Plugins')
            }}
            go={agentAction}
            back={() => runCommand('agents')}
            sidebar={!visibleSide && !localSidebar && sideButton}
            small={small}
            appearance={appearance}
            connect={async () => {
              await call('openBot', 'close')
              openAccount()
            }}
          />
          <div className="openBotSurface" ref={openBotSurface}>
            {openBot.state !== 'open' && (
              <div className="openBotProgress" role="status">
                <BotAvatar value="ring/graphite" size={30} />
                {openBot.state === 'failed'
                  ? window.studio.platform === 'darwin'
                    ? 'Bots could not start. Restart Studio to try again.'
                    : 'Bots need a Mac.'
                  : 'Opening Bots…'}
              </div>
            )}
          </div>
        </section>
      )}
      <main hidden={inSettings || inOpenBot}>
        <header className={'row ' + (visibleSide ? '' : 'noSide')}>
          {!visibleSide && !inSettings && (
            <>
              {sideButton}
              <Wordmark />
            </>
          )}
          {!isChat && (
            <Icon title="Back" onClick={back}>
              <ChevronLeft />
            </Icon>
          )}
          {isChat && (
            <>
              {trail.list.length > 1 && (
                <div className="row historyButtons">
                  <Icon title="Back in history" disabled={!trail.index} onClick={() => travel(-1)}>
                    <ChevronLeft />
                  </Icon>
                  <Icon
                    title="Forward in history"
                    disabled={trail.index >= trail.list.length - 1}
                    onClick={() => travel(1)}
                  >
                    <ChevronRight />
                  </Icon>
                </div>
              )}
              {parentChat && (
                <button className="button" onClick={() => selectChat(parentChat)}>
                  <ChevronLeft />
                  Main chat
                </button>
              )}
              {guest && (
                <button title="Manage guest link" className="button" onClick={() => modal('guests')}>
                  <Users />
                  {guest.pending ? guest.pending + ' pending' : 'Sharing'}
                </button>
              )}
              {headerTitle && (
                <>
                  {agentProject && agent && <BotAvatar value={agent.appearance} size={20} {...botPortrait(session, { error: agent.error })} />}
                  <b>{headerTitle}</b>
                </>
              )}
              {active && (
                <Icon title="Chat options" onClick={() => modal(active)}>
                  <Ellipsis />
                </Icon>
              )}
            </>
          )}
          <span className="grow" />
          {prefs.performance && <MonitorStats />}
          {!agentProject && isChat && project && !slim && (
            <div className="browserTabs row">
              {browserTab}
              {live.page && (
                <Icon title="Website previews" onClick={() => runCommand('preview', live.page.url)}>
                  <ChevronDown />
                </Icon>
              )}
            </div>
          )}
          {!agentProject && isChat && folder && (
            <>
              <Icon title="Source Control" onClick={() => modal('git')}>
                <GitPullRequest />
              </Icon>
              <Icon title="Build and run project" onClick={() => runCommand('actions')}>
                <Play />
              </Icon>
              <Icon title="Terminal (⌃`)" active={dock} onClick={() => launch.current()}>
                <SquareTerminal />
              </Icon>
              <button
                className="openFinder"
                onClick={() => call('reveal', project.id)}
                title="Open in Finder"
              >
                <FolderOpen />
                Open
              </button>
              <Icon title="Files and changes" active={panel} onClick={() => toggle(!panel)}>
                <PanelRight />
              </Icon>
            </>
          )}
        </header>
        {isChat && slim && (
          <div className="row slimTabs">
            <button
              className={!panelOpen && !browserVisible ? 'chosen' : ''}
              onClick={() => {
                live.showChat(true)
                toggle(false)
                showDock(false)
              }}
            >
              Chat
            </button>
            {!agentProject && project && browserTab}
            {!agentProject && folder && (
              <button
                className={'changesTab' + (panel ? ' chosen' : '')}
                onClick={() => {
                  setPanelMode('Changes')
                  toggle(true)
                }}
              >
                Changes
              </button>
            )}
            {!agentProject && <button onClick={() => modal('tabs')}>Tabs · {opened.length}</button>}
            <button onClick={() => modal('shortcuts')}>More</button>
          </div>
        )}
        {card && (
          <div className="tabCard" style={{ top: card.top, left: card.left }}>
            <strong>{card.chat.title}</strong>
            <small>{library.projects.find((p) => p.id === card.chat.project)?.name}</small>
            <small>
              {library.projects.find((p) => !p.noFolder && p.id === card.chat.project)?.root}
              {card.chat.cwd ? '/' + card.chat.cwd : ''}
            </small>
          </div>
        )}
        <div className="mainRow" ref={live.row}>
          {isChat && renderChat()}
          {live.page && (
            <PreviewPane
              key={live.page.key}
              page={live.page}
              hidden={inOpenBot || !isChat || !!panelOpen || !!beside || !!drawer}
              options={() => runCommand('preview', live.page.url)}
              close={live.close}
              notice={notice}
              live={live}
              chatOnly={chatOnly}
              reviewing={!!session.requests.length}
            />
          )}
          {isChat && beside && !panelOpen && (
            <Companion
              key={beside.id}
              chat={beside}
              choices={besideChoices}
              session={sessions[beside.id]}
              pick={setBeside}
              close={() => setBeside(null)}
              swap={() => {
                setBeside(id)
                selectChat(beside)
              }}
              notice={notice}
              insert={(text) => {
                setDraft(
                  [
                    drafts[current],
                    text
                      .split('\n')
                      .map((line) => '> ' + line)
                      .join('\n') + '\n\n',
                  ]
                    .filter(Boolean)
                    .join('\n\n')
                )
                bump((n) => n + 1)
                if (small) setBeside(null)
              }}
            />
          )}
          {panelOpen && (
            <Inspector
              key={project.id + panelMode}
              thread={id}
              project={project.id}
              initialMode={panelMode}
              targetFile={targetFile}
              language={(location) => {
                setLanguageTarget({ ...location, project: project.id })
                modal('language')
              }}
              insert={(text) => {
                setDraft([drafts[current], text].filter(Boolean).join('\n\n'))
                bump((n) => n + 1)
              }}
              inspect={inspect}
              close={() => toggle(false)}
              attach={(f) => {
                addRefs([...new Set([...(refs[current] || []), f])])
                bump((n) => n + 1)
              }}
            />
          )}
          {page === 'GameDev' && (
            <GameDev
              project={project?.id}
              notice={notice}
              suspended={inOpenBot || !!dialog || !!covered}
              current={current}
              messages={session.items.length}
              tags={mentions[current] || []}
              setTags={setMention}
              renderChat={renderChat}
              chat={(text, stay) => {
                if (!project) return notice('Choose a chat first.')
                if (text) {
                  const value = [drafts[current], text].filter(Boolean).join('\n\n')
                  if (value.length > 100000) return notice('Shorten your draft first.')
                  setDraft(value)
                }
                if (!stay) bump(n => n + 1)
              }}
            />
          )}
          {page === 'Cloud computer' && (
            <CloudComputer
              project={project}
              signIn={() => go('GitHub')}
              openChat={(chatId) => {
                const chat = library.chats.find((row) => row.id === chatId)
                if (chat) {
                  selectChat(chat)
                  go('Chat')
                }
              }}
              notice={notice}
            />
          )}
          {page === 'GitHub' && <GitHub open={openLibrary} notice={notice} />}
          {page === 'Plugins' && (
            <Plugins
              onImported={setLibrary}
              projectTools={() => runCommand('project-tools')}
              insert={insertText}
              extensions={() => modal('extensions')}
              notice={notice}
              usePlugin={(selection) => {
                if (!project) {
                  notice('Choose a chat before adding a tool.')
                  return false
                }
                const list = [...(mentions[current] || [])]
                for (const p of Array.isArray(selection) ? selection : [selection]) {
                  const kind = p.kind || 'plugin'
                  if (!list.some((t) => t.id === p.id && t.kind === kind))
                    list.push({ name: p.name, id: p.id, kind, provider: p.provider })
                }
                setMention(list)
                go('Chat')
                bump((n) => n + 1)
                return true
              }}
            />
          )}
          {page === 'Marketplace' && (
            <ModelMarketplace
              account={account}
              keys={keys}
              addKey={addKey}
              notice={notice}
              useModel={selectAccountModel}
            />
          )}
          {page === 'MCP servers' && <Servers notice={notice} />}
        </div>
        <Dock
          picker={terminalPicker}
          onWeb={live.terminal}
          command={runCommand}
          titles={prefs.terminalTitle}
          shell={shell}
          chooseShell={chooseShell}
          visible={!!folder && isChat && dock}
          show={showDock}
          project={folder?.id}
          projects={library.projects}
          launchRef={launch}
          theme={appearance.mode + appearance.color}
          notice={notice}
        />
      </main>
      {extraDialogs.includes(dialog) && (
        <Extra
          slot={slot}
          slots={slots}
          library={library}
          active={active}
          sessions={sessions}
          terminals={terminalPicker.current}
          selectChat={selectChat}
          key={dialog}
          {...{ dialog, notice, prefs, setPrefs, modal, project, models, open, switchTo, runCommand }}
          start={media}
          projects={library.projects}
          close={() => modal('')}
          insert={(text) => {
            write((prev) => ({
              ...prev,
              [current]: [prev[current]?.replace(/\/(dictate|scripts|scrap|machines)\s*$/, ''), text]
                .filter(Boolean)
                .join('\n'),
            }))
            modal('')
            bump((n) => n + 1)
          }}
        />
      )}
      {dialog?.type === 'projectEvent' && dialog.project === project?.id && (
        <Modal
          title={dialog.kind === 'setup' ? 'Set Up Worktree' : 'Project Cleanup'}
          close={() => modal('')}
        >
          <p>
            {project.name} has project actions for this step. Review a command before it runs in Terminal.
          </p>
          {dialog.running.map((tab) => (
            <button
              className="row entry full left"
              key={tab.id}
              onClick={() => {
                terminalPicker.current?.close(tab.id)
                modal('')
              }}
            >
              Stop {tab.name} and Close Terminal
            </button>
          ))}
          {dialog.actions.map((row) => (
            <button
              key={row.id}
              className="row entry full left"
              onClick={() => {
                modal('')
                launch.current(true, row)
              }}
            >
              <Play />
              <span className="grow">
                <b>{row.name}</b>
                <small>
                  {row.command} · {row.source}
                </small>
              </span>
            </button>
          ))}
          <div className="row footer">
            <button className="button" onClick={() => modal('')}>
              Skip
            </button>
          </div>
        </Modal>
      )}
      {folder && isProjectTool(dialog) && (
        <ProjectHub
          key={folder.id}
          {...{ dialog, modal, models, preferred }}
          project={folder}
          open={selectChat}
          openFile={navigateToFile}
          languageTarget={languageTarget?.project === folder.id ? languageTarget : undefined}
          insert={(text) => insertText(text)}
          close={() => modal('')}
        />
      )}
      {dialog === 'actions' && folder && (
        <Launchers
          project={project}
          close={() => modal('')}
          launch={(row) => (row.web ? live.start(row) : launch.current(true, row))}
          preview={(url) => {
            if (!url) return runCommand('preview')
            modal('')
            live.open({ url })
          }}
        />
      )}
      {dialog === 'preview' && (
        <LocalPreview
          key={project?.id}
          project={folder}
          initial={serverUrl}
          live={live}
          actions={() => modal('actions')}
          close={() => modal('')}
        />
      )}
      {dialog === 'workflows' && project && (
        <Workflows
          {...{ project, models, preferred }}
          close={() => modal('')}
          open={(chatId) => {
            const chat = library.chats.find((c) => c.id === chatId)
            if (chat) selectChat(chat)
            else notice('Chat unavailable.')
          }}
        />
      )}
      {['acp', 'claude', 'devin'].includes(dialog) && project && (
        <ExternalAgent
          initial={dialog}
          {...{ project, active }}
          draft={drafts[current] || ''}
          close={() => modal('')}
          done={({ library, chat }) => {
            setLibrary(library)
            select(chat.id)
            modal('')
            bump((n) => n + 1)
          }}
        />
      )}
      {dialog === 'external-draft' && (
        <Modal
          title="Edit draft"
          close={() => {
            call('draftEditor', 'cancel', editorId).catch(() => {})
            modal('')
          }}
        >
          <p>
            Save your edits in the text editor, then bring the draft back here. Closing this dialog removes
            the temporary file.
          </p>
          <div className="row footer">
            <button
              className="button primary"
              onClick={async () => {
                try {
                  setDraft(await call('draftEditor', 'load', editorId))
                  modal('')
                  bump((n) => n + 1)
                } catch (e) {
                  notice(e.message, true)
                }
              }}
            >
              Load saved draft
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'play' && <Pairs close={() => modal('')} />}
      {dialog === 'preferences' && (
        <Preferences prefs={prefs} set={setPrefs} close={() => modal('')} notice={notice} />
      )}
      {dialog === 'wrapped' && <Recap close={() => modal('')} />}
      {dialog === 'usage' && <Usage project={project} close={() => modal('')} />}
      {dialog === 'diagnostics' && (
        <Diagnostics triage={() => modal('triage')} close={() => modal('')} notice={notice} />
      )}
      {dialog === 'triage' && (
        <Triage
          close={() => modal('')}
          notice={notice}
          insert={(value) => {
            const next = [drafts[current], value].filter(Boolean).join('\n\n')
            if (next.length > 100000) return notice('Shorten the current draft first.')
            setDraft(next)
            go('Chat')
            modal('')
            bump((n) => n + 1)
          }}
        />
      )}
      {dialog === 'media' && (
        <Gallery
          generated={() => {
            view(null)
            modal('gallery')
          }}
          session={session}
          images={pictures[current] || []}
          start={media}
          close={() => modal('')}
        />
      )}
      {active && dialog === 'artifacts' && (
        <Outputs
          active={active}
          session={session}
          selected={media}
          close={() => modal('')}
          notice={notice}
        />
      )}
      {linked && ready && !dialog && !org.dialog && (
        <Modal title="Review Linked Prompt" close={() => previewLink('')}>
          <p>Check this text before using it. Only the text will be added to your current draft.</p>
          <textarea aria-label="Linked prompt" className="linkedPrompt" value={linked} rows={7} readOnly />
          <div className="row footer">
            <button className="button" onClick={() => previewLink('')}>
              Cancel
            </button>
            <button
              className="button primary"
              onClick={() => {
                go('Chat')
                setDraft([drafts[current], linked].filter(Boolean).join('\n\n'))
                previewLink('')
                bump((n) => n + 1)
              }}
            >
              Add to Draft
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'transfer' && (
        <Modal title="Transfer from other apps" close={() => modal('')}>
          <Transfer modal onImported={setLibrary} close={() => modal('')} setPrefs={setPrefs} />
        </Modal>
      )}
      {dialog === 'import-t3' && project && (
        <T3Import
          project={project}
          close={() => modal('')}
          done={(result) => {
            setLibrary(result.library)
            modal('')
            const latest = result.chats.find((c) => !c.archived)
            if (latest) {
              select(latest.id)
              go('Chat')
            }
            notice(
              'Imported ' +
                result.chats.length +
                ' chats.' +
                (result.skipped ? ' Skipped ' + result.skipped + ' empty or duplicate chats.' : '')
            )
          }}
        />
      )}
      {dialog === 'companion' && (
        <Pairing {...{ project, library, models, notice }} state={remote} close={() => modal('')} />
      )}
      {dialog === 'guests' && (
        <GuestsDialog
          {...{ active, rooms, library, notice }}
          close={() => modal('')}
          insert={(text) => {
            setDraft([drafts[current], text].filter(Boolean).join('\n\n'))
            bump((n) => n + 1)
          }}
          select={selectChat}
        />
      )}
      {active && dialog === 'share' && <Share active={active} close={() => modal('')} notice={notice} />}
      {active && dialog === 'cd' && (
        <FolderDialog
          project={project}
          active={active}
          close={() => modal('')}
          done={(rel) => {
            modal('')
            runCommand('cd', rel)
          }}
        />
      )}
      {active && dialog === 'move' && (
        <Modal title="Move chat to project" close={() => modal('')}>
          {destinations.loading && <p>Checking worktrees…</p>}
          {destinations.data?.some((row) => row.folder !== project.root) && (
            <>
              <p>
                Move this chat and its history to a Git worktree. Existing checkpoints remain tied to the
                original project.
              </p>
              {destinations.data
                .filter((row) => row.folder !== project.root)
                .map((row) => (
                  <button
                    className="row entry full left"
                    title="Move with history"
                    key={row.folder}
                    onClick={async () => {
                      try {
                        const result = await call('moveToTree', active.id, row.folder)
                        if (result) {
                          setLibrary(result.library)
                          setMention([])
                          addRefs([])
                          modal('')
                        }
                      } catch (e) {
                        notice(e.message, true)
                      }
                    }}
                  >
                    <Folder />
                    <span className="grow">
                      {row.branch || 'Detached'}
                      <small>{row.folder}</small>
                    </span>
                  </button>
                ))}
            </>
          )}
          {!destinations.loading && library.projects.some((p) => p.id !== project.id) && (
            <p>Copy text to another project and archive the original with its undo history.</p>
          )}
          {library.projects
            .filter((p) => !destinations.loading && p.id !== project.id)
            .map((p) => (
              <button
                title="Copy text and archive original"
                key={p.id}
                className="entry row full left"
                onClick={async () => {
                  try {
                    const chat = await call('transfer', active.id, p.id)
                    if (chat) selectChat(chat)
                  } catch (e) {
                    notice(e.message, true)
                  }
                }}
              >
                <Folder />
                <span className="grow">
                  {p.name}
                  <small>{p.noFolder ? 'Chat without a project' : p.root}</small>
                </span>
              </button>
            ))}
          <div className="row footer">
            <button
              className="button"
              onClick={() => {
                destinations.refresh()
                call('library').then(setLibrary)
              }}
            >
              Refresh
            </button>
            {folder && (
              <button className="button" onClick={() => modal('worktrees')}>
                Manage worktrees
              </button>
            )}
            <button
              className="button"
              onClick={async () => {
                const data = await call('destination')
                if (data) setLibrary(data)
              }}
            >
              Add folder…
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'compare' && project && (
        <Compare
          {...{ models, preferred, project, library, sessions }}
          initial={drafts[current] || ''}
          close={() => modal('')}
          update={setLibrary}
          open={(a, b) => {
            if (b) alongside(b)
            else setBeside(null)
            selectChat(a)
          }}
        />
      )}
      {dialog === 'git' && folder && (
        <SourceControl
          key={project.id}
          project={project}
          models={models}
          preferred={preferred}
          open={(key) => runCommand('child', key)}
          close={() => modal('')}
          repositories={() => modal('repositories')}
          branches={() => modal('branch')}
          changed={() => {
            branch.refresh()
            window.dispatchEvent(new Event('gitChanged'))
          }}
          insert={(text) => {
            setDraft([drafts[current], text].filter(Boolean).join('\n\n'))
            modal('')
            bump((n) => n + 1)
          }}
        />
      )}
      {dialog === 'repositories' && folder && (
        <Repositories key={project.id} project={project} close={() => modal('')} open={openLibrary} />
      )}
      {dialog === 'worktrees' && folder && (
        <Worktrees
          project={project}
          close={() => modal('')}
          open={openLibrary}
          create={(name) => {
            modal('')
            runCommand('worktree', name)
          }}
        />
      )}
      {['closed', 'archived', 'inbox', 'children', 'tabs'].includes(dialog) && (
        <HistoryList
          kind={dialog}
          rows={
            dialog === 'tabs'
              ? opened
              : dialog === 'closed'
                ? closed
                    .toReversed()
                    .map((k) => library.chats.find((c) => c.id === k))
                    .filter(Boolean)
                : dialog === 'archived'
                  ? library.chats.filter((c) => c.archived)
                  : dialog === 'children'
                    ? library.chats.filter((c) => c.parent === (active?.parent || id) && c.parent)
                    : inbox
          }
          sessions={sessions}
          projects={library.projects}
          mark={mark}
          select={selectChat}
          close={() => modal('')}
        />
      )}
      {dialog === 'theme' && (
        <Modal title="Appearance" close={() => modal('')}>
          <Appearance appearance={appearance} />
        </Modal>
      )}
      {dialog === 'search' && (
        <SearchChats
          library={library}
          rows={org.data.rows}
          describe={labels.describe}
          close={() => modal('')}
          select={selectChat}
        />
      )}
      {dialog === 'branch' && project && (
        <Branches
          project={project}
          current={branch.data}
          done={() => {
            branch.refresh()
            toggle(false)
            openFile(null)
            modal('')
            notice('Branch updated.')
          }}
          close={() => modal('')}
        />
      )}
      {dialog === 'automations' && project && (
        <Automations
          project={project.id}
          models={models}
          preferred={preferred}
          close={() => modal('')}
          open={(key) => runCommand('child', key)}
        />
      )}
      {accountOpen && (
        <AccountWorkspace key={owner} owner={owner} initial={accountTarget.id} drafts={accountSession.drafts}
          localChat={library.chats.find((chat) => chat.id === id)} close={() => modal('')} />
      )}
      {dialog === 'studio-setup' && (
        <StudioSetup
          notice={notice}
          account={account}
          keys={keys}
          updateKeys={saveKeys}
          setPrefs={setPrefs}
          choose={(key) => {
            chooseModel(key)
            setMarketChoice(key)
          }}
          finish={(action, setupStep) => {
            if (action === 'key') {
              sessionStorage.setItem('studio.setupStep', String(setupStep))
              return modal('setup-key')
            }
            sessionStorage.removeItem('studio.setupStep')
            modal('')
            if (action === 'done') go('Chat')
          }}
        />
      )}
      {dialog === 'provider' && (
        <Provider
          keys={keys}
          save={saveKeys}
          choose={(key) => {
            chooseModel(key)
            window.dispatchEvent(new CustomEvent('chooseModel', { detail: key }))
          }}
          close={() => modal('')}
        />
      )}
      {dialog === 'quick' && project && (
        <QuickOpen project={project.id} close={() => modal('')} open={navigateToFile} />
      )}
      {(dialog === 'key' || dialog === 'switch-account' || dialog === 'setup-key') && (
        <KeyDialog
          account={account}
          returnToAccount={
            dialog === 'setup-key' || (dialog === 'key' && inSettings && section === 'account')
          }
          switchAccount={dialog === 'switch-account'}
          browse={page === 'Marketplace' ? undefined : browse}
          close={(signedIn) => {
            if (dialog === 'setup-key' && signedIn) return modal('studio-setup')
            sessionStorage.removeItem('studio.setupStep')
            modal('')
          }}
          done={(next) => {
            saveKeys(next)
            const key = next.some((k) => !k.base && k.id === preferred)
              ? preferred
              : next.find((k) => !k.base)?.id || ''
            chooseModel(key)
            window.dispatchEvent(new CustomEvent('chooseModel', { detail: key }))
          }}
        >
          {account.connected && (
            <AccountConnections firstTime keys={keys} updateKeys={saveKeys} onChoose={selectAccountModel} />
          )}
        </KeyDialog>
      )}
      {dialog?.id && (
        <Modal title="Chat options" close={() => modal('')}>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              if (agentProjects.has(dialog.project)) return
              setLibrary(await call('rename', dialog.id, e.target.elements.title.value))
              modal('')
            }}
          >
            {!agentProjects.has(dialog.project) && (
              <label>
                Title
                <input required autoFocus name="title" defaultValue={dialog.title} />
              </label>
            )}
            <div className="chatActions">
              {[
                ['pin', dialog.pinned ? 'Unpin' : 'Pin', Pin],
                ['organize', 'Organize Chat', Layers],
                ['beside', 'Open Alongside', Columns2],
                ['pop-out', 'Open in New Window', AppWindow],
                ['delete', 'Delete permanently', Trash2],
                ['archive', dialog.archived ? 'Restore' : 'Archive', Archive],
                ['export', 'Export Markdown', Download],
                ...(dialog.id === id
                  ? [
                      ['fork', 'Fork chat', GitFork],
                      ['move', 'Move chat', Folder],
                      ['guests', 'Guest Links', Users],
                      ['share', 'Share locally', ArrowRight],
                      ['artifacts', 'Artifacts', Download],
                      ...(folder
                        ? [
                            ['undo', 'Undo turn', Undo2],
                            ['redo', 'Redo turn', Redo2],
                          ]
                        : []),
                    ]
                  : []),
              ].map(([name, label, Glyph]) => (
                <button
                  type="button"
                  key={name}
                  onClick={() => {
                    modal('')
                    runCommand(name, undefined, dialog)
                  }}
                >
                  <Glyph />
                  {label}
                </button>
              ))}
            </div>
            <div className="row footer">
              <button
                className="button danger"
                type="button"
                onClick={async () => {
                  try {
                    const next = await call('hideChat', dialog.id)
                    setLibrary(next)
                    if (!next.chats.find((c) => c.id === id)) select(null)
                    modal('')
                  } catch (e) {
                    notice(e.message, true)
                  }
                }}
              >
                <Trash2 />
                Remove
              </button>
              {!agentProjects.has(dialog.project) && (
                <button className="button primary">
                  <Pencil />
                  Rename
                </button>
              )}
            </div>
          </form>
        </Modal>
      )}
      {org.dialog && <OrganizeDialog {...{ org, library, sessions, models }} />}
      {org.undo && !toast && !dialog && !org.dialog && (
        <div role="status" className="toast row">
          {org.undo.description}
          <button className="link" onClick={org.reset}>
            Undo
          </button>
        </div>
      )}
      {!inSettings && tip && !toast && !dialog && !org.undo && !org.dialog && (
        <div className="toast row">
          <span>{tip[0]}</span>
          <button
            className="link"
            onClick={() => {
              modal(tip[1])
              suggest(null)
            }}
          >
            Open
          </button>
          <Icon title="Dismiss tip" onClick={() => suggest(null)}>
            <X />
          </Icon>
        </div>
      )}
      {toast && (
        <div className="toast row" role={toastError ? 'alert' : 'status'} data-error={toastError || undefined}>
          {toast}
          {autoSkillsUndo && (
            <button
              className="link"
              onClick={() =>
                call('migrate', 'undoAutoSkills')
                  .then(() => notice('Undo complete.'))
                  .catch((error) => notice(error.message, true))
              }
            >
              Undo
            </button>
          )}
          <Icon title="Dismiss" onClick={() => notice('')}>
            <X />
          </Icon>
        </div>
      )}
    </div>
  )
  return (
    <LocalAgents open={askLocalAgent} hasFolder={!!folder}>
      {workspace}
    </LocalAgents>
  )
}
function PreferenceWindow() {
  const [prefs, set] = usePreferences()
  const [error, notice] = useState('')
  useAppearance()
  return (
    <div className="shell detachedPreferences">
      <Preferences {...{ prefs, set, notice }} close={() => window.close()} />
      {error && (
        <div className="toast" onClick={() => notice('')}>
          {error}
        </div>
      )}
    </div>
  )
}
// A renderer error must leave the user a way back without clearing their profile.
class StudioWindow extends Component {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main role="alert" style={{ padding: '12vh 10vw', WebkitAppRegion: 'no-drag' }}>
        <h1>Studio couldn’t display this window</h1>
        <p>Reload to reopen the workspace. Unsaved edits may be lost.</p>
        <button className="button primary" onClick={() => location.reload()}>Reload window</button>
      </main>
    )
  }
}

createRoot(document.getElementById('root')).render(
  <StudioWindow>
    {location.hash === '#workspace-preferences' ? <PreferenceWindow /> : <App />}
  </StudioWindow>
)
