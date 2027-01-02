import { pluginLabel } from './plugin-label.mjs'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Blocks,
  BookOpen,
  Bot,
  Calculator,
  CalendarDays,
  CircleCheck,
  CircleAlert,
  CircleDashed,
  ChevronDown,
  FilePenLine,
  FileText,
  FolderSearch,
  GitCompare,
  Globe,
  ListChecks,
  Monitor,
  Plug,
  Search,
  Terminal,
} from 'lucide-react'
import { AppIcon } from './app-icon'
import { chatEffortNames } from '../main/shared/effort.cjs'
import { call } from './ui'
import { checkUpdate } from './chat-progress.mjs'
import './chat-activity.css'

const operations = {
  read: [FileText, 'Reading', 'Read'],
  list: [FolderSearch, 'Listing', 'Listed'],
  glob: [FolderSearch, 'Finding files', 'Found files'],
  find: [FolderSearch, 'Finding files', 'Found files'],
  grep: [Search, 'Searching', 'Searched'],
  locate: [FolderSearch, 'Checking predicted locations', 'Checked predicted locations'],
  symbols: [Search, 'Looking up symbols', 'Looked up symbols'],
  diff: [GitCompare, 'Checking changes', 'Checked changes'],
  edit: [FilePenLine, 'Editing', 'Edited'],
  write: [FilePenLine, 'Writing', 'Wrote'],
  patch: [FilePenLine, 'Applying patch', 'Applied patch'],
  skill: [BookOpen, 'Loading skill', 'Loaded skill'],
  plugin: [Blocks, 'Loading plugin', 'Loaded plugin'],
  websearch: [Globe, 'Searching the web', 'Searched the web'],
  webfetch: [Globe, 'Fetching page', 'Fetched page'],
  compute: [Calculator, 'Calculating', 'Calculated'],
  calendar_events: [CalendarDays, 'Checking calendar', 'Checked calendar'],
  create: [FilePenLine, 'Creating', 'Created'],
  replace: [FilePenLine, 'Editing', 'Edited'],
  format: [FilePenLine, 'Checking formatting', 'Checked formatting'],
  research: [Search, 'Checking research', 'Checked research'],
  generate: [Blocks, 'Generating media', 'Generated media'],
  delegate: [Bot, 'Delegating to', 'Delegated to'],
  message: [Bot, 'Sending a message', 'Message sent'],
  orchestrate: [Bot, 'Coordinating agents', 'Coordinated agents'],
  tasks: [ListChecks, 'Updating plan', 'Updated plan'],
  app: [Plug, 'Using', 'Used'],
  mcp: [Plug, 'Calling', 'Called'],
  connect: [Plug, 'Connecting', 'Connected'],
  tools: [Plug, 'Finding tools', 'Checked tools'],
}
// Say what computer use did in plain words, as [doing, did, failed].
const macSteps = {
  launch: ['Opening', 'Opened', 'Couldn’t open'],
  inspect: ['Looking at', 'Looked at', 'Couldn’t read'],
  windows: ['Finding windows in', 'Found windows in', 'Couldn’t list windows in'],
  menus: ['Checking menus in', 'Checked menus in', 'Couldn’t read menus in'],
  screenshot: ['Taking a screenshot', 'Took a screenshot', 'Couldn’t take a screenshot'],
  press: ['Pressing', 'Pressed', 'Couldn’t press'],
  windowClick: ['Clicking', 'Clicked', 'Couldn’t click'],
  click: ['Clicking', 'Clicked', 'Couldn’t click'],
  setText: ['Filling in', 'Filled in', 'Couldn’t fill in'],
  insertText: ['Adding text to', 'Added text to', 'Couldn’t add text to'],
  type: ['Typing', 'Typed', 'Couldn’t type'],
  key: ['Pressing a key', 'Pressed a key', 'Couldn’t press a key'],
  scroll: ['Scrolling', 'Scrolled', 'Couldn’t scroll'],
  scrollTo: ['Scrolling', 'Scrolled', 'Couldn’t scroll'],
  drag: ['Dragging', 'Dragged', 'Couldn’t drag'],
  move: ['Moving the pointer', 'Moved the pointer', 'Couldn’t move the pointer'],
  showMenu: ['Opening the menu for', 'Opened the menu for', 'Couldn’t open the menu for'],
  raise: ['Bringing up', 'Brought up', 'Couldn’t bring up'],
  focus: ['Switching to', 'Switched to', 'Couldn’t switch to'],
  apps: ['Checking open apps', 'Checked open apps', 'Couldn’t list open apps'],
  displays: ['Checking displays', 'Checked displays', 'Couldn’t list displays'],
}
const named = ['launch', 'inspect', 'windows', 'menus', 'focus']
export function macStep({ step, status }) {
  const verbs = Object.hasOwn(macSteps, step.action) && macSteps[step.action]
  if (!verbs) return ''
  const verb = verbs[status === 'inProgress' ? 0 : status === 'completed' ? 1 : 2]
  const app = step.name || step.app?.split('.').at(-1)
  if (named.includes(step.action)) return verb + ' ' + app
  return [verb, step.target, app && 'in ' + app].filter(Boolean).join(' ')
}
const macIcons = new Map()
function MacIcon({ app }) {
  const [src, setSrc] = useState()
  useEffect(() => {
    if (!app) return
    if (!macIcons.has(app))
      macIcons.set(
        app,
        call('macAppIcon', app).catch(() => null)
      )
    let current = true
    macIcons.get(app).then((value) => current && setSrc(value))
    return () => (current = false)
  }, [app])
  return src ? <img className="macIcon" src={src} alt="" draggable={false} /> : <Monitor />
}
const icons = { tool: Plug, browser: Globe, computer: Monitor, file: FilePenLine }
const browserActions = {
  'browser open': ['Opening preview', 'Opened preview'],
  'browser resize': ['Resizing preview', 'Resized preview'],
  'browser click': ['Clicking in preview', 'Clicked in preview'],
}

export function elapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's'
}

export function ActivityGroup({ group, open, toggle, children, bot = false }) {
  const { duration, status, performance, tokens, input, cached, output } = group.turn
  const count = group.steps.length
  const steps = count === 1 ? '1 step' : count + ' steps'
  const web = group.steps.some((step) => ['websearch', 'webfetch'].includes(step.operation))
  const browser = group.steps.some((step) => step.operation === 'browser')
  const calendarDisconnected = group.steps.some(needsCalendar)
  const summary = web ? 'Searched the web' : browser ? 'Used the browser' : 'Used tools'
  const prefix =
    status === 'interrupted' ? 'Stopped after ' : status === 'failed' ? 'Failed after ' : 'Worked for '
  const timed = Number.isFinite(duration) && duration >= 1000
  return (
    <div className="turnActivity">
      <button
        type="button"
        className={'activityToggle' + (bot ? ' botActivityToggle' : '')}
        aria-expanded={open}
        aria-controls={'steps-' + group.id}
        onClick={toggle}
      >
        {bot ? summary + ' · ' + steps : timed ? prefix + elapsed(duration) : steps}
        <ChevronDown aria-hidden="true" />
      </button>
      {calendarDisconnected && <ConnectCalendar />}
      <div id={'steps-' + group.id} className="activitySteps" hidden={!open}>
        {open && !!tokens && (
          <div className="activityUsage">
            {performance && (
              <div>
                {[
                  performance.model,
                  chatEffortNames[performance.effort],
                  performance.fast ? 'Fast' : 'Standard',
                  performance.preloaded && 'Files preloaded',
                  performance.calls + (performance.calls === 1 ? ' model call' : ' model calls'),
                  !!performance.batches && performance.batches + (performance.batches === 1 ? ' batch' : ' batches'),
                ].filter(Boolean).join(' · ')}
              </div>
            )}
            {tokens.toLocaleString()} tokens
            {Number.isFinite(cached) && Number.isFinite(input) && Number.isFinite(output) &&
              ' · ' + (input - cached).toLocaleString() + ' uncached input · ' + cached.toLocaleString() +
              ' cached input · ' + output.toLocaleString() + ' output'}
          </div>
        )}
        {children}
      </div>
    </div>
  )
}

function needsCalendar(item) {
  return (
    item.operation === 'calendar_events' &&
    typeof item.detail === 'string' &&
    item.detail.includes('calendar_not_connected')
  )
}

function ConnectCalendar() {
  return (
    <button
      type="button"
      className="link"
      onClick={() =>
        call('computerStatus', 'calendar').catch((error) =>
          window.dispatchEvent(new CustomEvent('notice', { detail: error.message }))
        )
      }
    >
      Connect Calendar
    </button>
  )
}

export function phase(session) {
  const active = session.items.slice(-70).filter((i) => i.status === 'inProgress')
  if (active.length > 1) return 'Running ' + active.length + ' tools'
  const item = active[0]
  if (!item) {
    // A late tool completion can reset progress while a summary is streaming.
    const last = session.items.at(-1)
    if (last?.type === 'summary' && last.live) return 'Thinking'
    return session.progress || 'Starting OpenCode'
  }
  if (isCommand(item)) return 'Running command'
  if (item.step) return macStep(item) || 'Using your Mac'
  if (item.operation === 'message') return 'Sending a message'
  if (item.operation === 'delegate' || item.operation === 'orchestrate') return 'Coordinating agents'
  if (item.progress) return item.progress
  if (item.operation === 'connect') return session.progress
  if (item.operation === 'skill' && !item.title) return 'Listing skills'
  return operations[item.operation]?.[1] || session.progress || 'Working'
}

function Output({ item }) {
  const box = useRef(null)
  const follow = useRef(true)
  const command = isCommand(item)
  const raw = command ? item.detail?.replace(/\x1b\[[\d;:]*m/g, '') : item.detail
  const structured = !item.live && !command && item.type !== 'file'
  const text = useMemo(() => {
    if (!structured || !raw || raw.length > 32768 || !/^[\[{]/.test(raw) || raw.includes('\n')) return raw
    try {
      const data = JSON.parse(raw)
      // Preserve the original if parsing would change numbers, duplicate keys or escapes.
      if (JSON.stringify(data) !== raw) return raw
      const pretty = JSON.stringify(data, null, 2)
      return pretty.length <= 65536 ? pretty : raw
    } catch {
      return raw
    }
  }, [raw, structured])
  useEffect(() => {
    const el = box.current
    if (el && item.live && follow.current) el.scrollTop = el.scrollHeight
  }, [item.detail, item.live])
  return (
    <pre
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28
      }}
    >
      {text || (item.live ? 'Waiting for output…' : 'No output')}
    </pre>
  )
}

function Changes({ diff }) {
  const added = diff.match(/^\+(?!\+\+ )/gm)?.length || 0
  const removed = diff.match(/^-(?!-- )/gm)?.length || 0
  return added || removed ? (
    <small className="changeCounts">
      {added > 0 && <span className="added">+{added}</span>} {removed > 0 && <span>−{removed}</span>}
    </small>
  ) : null
}

function CheckUpdate({ result }) {
  const Icon =
    result.tone === 'passed' ? CircleCheck : result.tone === 'failed' ? CircleAlert : CircleDashed
  return (
    <span className={'checkUpdate ' + result.tone} role="status" aria-atomic="true">
      <Icon aria-hidden="true" />
      <span>{result.text}</span>
    </span>
  )
}

function isCommand(item) {
  return ['shell', 'run', 'bash'].includes(item.operation) || (item.type === 'command' && !item.operation)
}

function commandLabel(item, command, approval) {
  if (approval) return 'Awaiting command approval'
  if (item.background) return 'Started a background command'
  if (item.status === 'declined') return 'Command declined'
  if (item.status === 'stopped' || item.status === 'interrupted') return 'Command stopped'
  const running = item.status === 'inProgress'
  const failed = item.status === 'failed' || item.exit
  if (/^(which |command -v )/.test(command)) {
    if (failed) return 'Tool lookup failed'
    return running ? 'Checking available tools' : 'Checked available tools'
  }
  if (failed) return 'Command failed'
  if (/^git status\b/.test(command)) return running ? 'Checking Git status' : 'Checked Git status'
  return running ? 'Running a command' : 'Ran a command'
}

function CommandActivity({ item, indicator, approval, check, className }) {
  // A stream update or a nonzero exit must never change the user's disclosure choice.
  const [expanded, expand] = useState(false)
  const result = check && !approval && checkUpdate(item)
  const command = (item.title || '').replace(/^(?:shell|run|bash) · /, '')
  return (
    <details className={className + ' commandActivity'} onToggle={(e) => expand(e.currentTarget.open)}>
      <summary className="toolHeader">
        {result ? (
          <CheckUpdate result={result} />
        ) : (
          <>
            <Terminal />
            <span className="grow">{commandLabel(item, command, approval)}</span>
          </>
        )}
        {indicator}
        {item.status !== 'inProgress' && item.duration >= 1000 && <small>{elapsed(item.duration)}</small>}
        <ChevronDown className="toolChevron" />
      </summary>
      {expanded && (
        <div className="commandDetails">
          {item.progress && <p className="summaryText">{item.progress}</p>}
          {item.workdir && <small>{item.workdir}</small>}
          {command && <code>{command}</code>}
          <Output item={item} />
          {item.exit != null && <small className="toolStatus">Exit {item.exit}</small>}
          {item.skipped && <small>No file snapshot for this command.</small>}
        </div>
      )}
    </details>
  )
}

export function ToolActivity({ item, detailed, indicator, approval, check }) {
  const op = item.operation
  const live = item.status === 'inProgress'
  const failed = item.status === 'failed'
  const className = 'action toolActivity' + (live ? ' running' : failed ? ' failed' : '')
  if (isCommand(item)) return <CommandActivity {...{ item, indicator, approval, check, className }} />
  const info = Object.hasOwn(operations, op) && operations[op]
  const Glyph = info?.[0] || icons[item.type] || Blocks
  let title = item.title || ''
  if (op === 'plugin') title = pluginLabel(title)
  if (op === 'calendar_events') title = title.replace(/^Read Mac Calendar(?: · )?/, '')
  if (op === 'delegate') title = title.replace(/^Ask /, '')
  if (info && item.type !== 'file' && op !== 'skill' && op !== 'plugin') {
    if (title.startsWith(op + ' · ')) title = title.slice(op.length + 3)
    else if (title.startsWith(op + ' ')) title = title.slice(op.length + 1)
    else if (title === op) title = ''
  }
  let label = info?.[live ? 1 : 2]
  if (op === 'skill' && !title) label = live ? 'Listing skills' : 'Listed skills'
  if (item.background) label = 'Started in background'
  if (!live && item.status !== 'completed')
    label = op === 'calendar_events' ? 'Calendar' : info || !title ? op : ''
  if (op === 'artifact' && title === 'artifact list' && (live || item.status === 'completed'))
    title = live ? 'Checking saved files' : 'Checked saved files'
  if (op === 'browser' && Object.hasOwn(browserActions, title) && (live || item.status === 'completed'))
    title = browserActions[title][live ? 0 : 1]
  const mac = item.step && macStep(item)
  if (mac) {
    label = ''
    title = mac
  }
  const status =
    item.exit != null
      ? 'Exit ' + item.exit
      : !live && item.status !== 'completed' && !(mac && failed)
        ? item.status
        : ''
  const expandable = !!item.detail || !!item.progress
  const split = ['read', 'edit', 'write'].includes(op) ? title.lastIndexOf('/') + 1 : 0
  const header = (
    <>
      {item.step ? <MacIcon app={item.step.app} /> : item.provider ? <AppIcon app={item} /> : <Glyph />}
      {label && <span>{label}</span>}
      <span className="grow toolTarget" title={title}>
        {split > 0 && split < title.length ? (
          <>
            <span className="toolDirectory">{title.slice(0, split)}</span>
            {title.slice(split)}
          </>
        ) : (
          title
        )}
      </span>
      {item.type === 'file' && item.detail && <Changes diff={item.detail} />}
      {indicator}
      {status && <small className="toolStatus">{status}</small>}
      {!live && item.duration >= 1000 && <small>{elapsed(item.duration)}</small>}
      {expandable && <ChevronDown className="toolChevron" />}
    </>
  )
  if (!expandable)
    return (
      <div className={className}>
        <div className="toolHeader">{header}</div>
      </div>
    )
  return (
    <>
      <details className={className} open={detailed}>
        <summary className="toolHeader">{header}</summary>
        {item.progress && <p className="summaryText">{item.progress}</p>}
        {item.detail && <Output item={item} />}
      </details>
      {(!item.turn?.id || item.turn.local) && needsCalendar(item) && <ConnectCalendar />}
    </>
  )
}
