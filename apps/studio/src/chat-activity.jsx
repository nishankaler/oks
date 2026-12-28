import { useEffect, useRef } from 'react'
import {
  Blocks,
  BookOpen,
  Bot,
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
import { checkUpdate } from './chat-progress.mjs'
import './chat-activity.css'

const operations = {
  shell: [Terminal, 'Running', 'Ran'],
  run: [Terminal, 'Running', 'Ran'],
  read: [FileText, 'Reading', 'Read'],
  list: [FolderSearch, 'Listing', 'Listed'],
  glob: [FolderSearch, 'Finding files', 'Found files'],
  find: [FolderSearch, 'Finding files', 'Found files'],
  grep: [Search, 'Searching', 'Searched'],
  symbols: [Search, 'Looking up symbols', 'Looked up symbols'],
  diff: [GitCompare, 'Checking changes', 'Checked changes'],
  edit: [FilePenLine, 'Editing', 'Edited'],
  write: [FilePenLine, 'Writing', 'Wrote'],
  patch: [FilePenLine, 'Applying patch', 'Applied patch'],
  skill: [BookOpen, 'Loading skill', 'Loaded skill'],
  plugin: [Blocks, 'Loading plugin', 'Loaded plugin'],
  websearch: [Globe, 'Searching the web', 'Searched the web'],
  delegate: [Bot, 'Delegating to', 'Delegated to'],
  tasks: [ListChecks, 'Updating plan', 'Updated plan'],
  app: [Plug, 'Using', 'Used'],
  mcp: [Plug, 'Calling', 'Called'],
  connect: [Plug, 'Connecting', 'Connected'],
  tools: [Plug, 'Finding tools', 'Checked tools'],
}
const icons = { tool: Plug, browser: Globe, computer: Monitor, file: FilePenLine }

export function elapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's'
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
  if (item.progress) return item.progress
  if (item.operation === 'shell') return 'Running command'
  if (item.operation === 'connect') return session.progress
  if (item.operation === 'skill' && !item.title) return 'Listing skills'
  return operations[item.operation]?.[1] || session.progress || 'Working'
}

function Output({ item, terminal }) {
  const box = useRef(null)
  const follow = useRef(true)
  useEffect(() => {
    const el = box.current
    if (el && item.live && terminal && follow.current) el.scrollTop = el.scrollHeight
  }, [item.detail, item.live, terminal])
  if (!terminal && !item.detail) return null
  return (
    <pre
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28
      }}
    >
      {terminal && item.workdir && (
        <span className="executed">
          {item.workdir}
          {'\n'}
        </span>
      )}
      {item.detail || (item.live ? 'Waiting for output…' : 'No output')}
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

export function CheckUpdate({ item }) {
  const result = checkUpdate(item)
  if (!result) return null
  const Icon =
    result.tone === 'passed' ? CircleCheck : result.tone === 'failed' ? CircleAlert : CircleDashed
  return (
    <div className={'checkUpdate ' + result.tone} role="status" aria-atomic="true">
      <Icon aria-hidden="true" />
      <span>{result.text}</span>
    </div>
  )
}

export function ToolActivity({ item, detailed, indicator, approval }) {
  const op = item.operation
  const terminal = op === 'shell' || op === 'run'
  const live = item.status === 'inProgress'
  const failed = item.status === 'failed'
  const info = operations[op]
  const Glyph = info?.[0] || icons[item.type] || Blocks
  let title = item.title || ''
  if (info && item.type !== 'file' && op !== 'skill' && op !== 'plugin') {
    if (title.startsWith(op + ' · ')) title = title.slice(op.length + 3)
    else if (title.startsWith(op + ' ') && !terminal) title = title.slice(op.length + 1)
    else if (title === op && !terminal) title = ''
  }
  let label = info?.[live ? 1 : 2]
  if (op === 'skill' && !title) label = live ? 'Listing skills' : 'Listed skills'
  if (item.background) label = 'Started in background'
  if (approval && terminal) label = 'Command'
  if (!live && item.status !== 'completed') label = terminal ? 'Command' : op
  const status =
    item.exit != null ? 'Exit ' + item.exit : !live && item.status !== 'completed' ? item.status : ''
  const expandable = terminal || !!item.detail || !!item.progress
  const header = (
    <>
      {item.provider ? <AppIcon app={item} /> : <Glyph />}
      {label && <span>{label}</span>}
      <span className="grow toolTarget" title={title}>
        {terminal ? <code>{title}</code> : title}
      </span>
      {item.type === 'file' && <Changes diff={item.detail} />}
      {indicator}
      {status && <small className="toolStatus">{status}</small>}
      {!live && item.duration >= 1000 && <small>{elapsed(item.duration)}</small>}
      {expandable && <ChevronDown className="toolChevron" />}
    </>
  )
  const className = 'action toolActivity' + (live ? ' running' : failed ? ' failed' : '')
  if (!expandable)
    return (
      <div className={className}>
        <div className="toolHeader">{header}</div>
      </div>
    )
  return (
    <details className={className} open={detailed || (terminal && ((live && !approval) || failed))}>
      <summary className="toolHeader">{header}</summary>
      {item.progress && <p className="summaryText">{item.progress}</p>}
      <Output {...{ item, terminal }} />
    </details>
  )
}
