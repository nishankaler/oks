import { tagLabel } from './plugin-label.mjs'
import { EditResult, PreviewResult } from './turn-result'
import { TemporaryExchange, useTemporaryChat } from './temporary-chat'
import { Dictation } from './dictation'
import { CodeActions, PredictCode, SuggestedFiles, usePredictComposer } from './predict-composer'
import { usePredictPrefs } from './predict'
import { usePreemptive } from './preemptive'
import { PreloadMenu } from './preload-menu'
import { PluginMenu } from './plugin-menu'
import { ModelControl } from './model-control'
import { ChatModelDetails, ContextMeter, SpecLine } from './model-specs'
import { Markup } from './markup'
import { ChatGPTPanel } from './chatgpt-account'
import { OpenKeyAction, OpenKeyMark } from './keys'
import { ActivityGroup, ToolActivity, elapsed, phase } from './chat-activity'
import { ArtifactResult, GeneratedMedia } from './chat-picture'
import { activityRows, pageStart, progressMessages } from './chat-progress.mjs'
import { ReviewTextFiles } from './text-files.jsx'
import { readTextFiles } from './text-files.mjs'
import { promptFromURL } from '../main/prompt-link.cjs'
import { ReplyControls } from './reply-controls'
import { AnswerBlock } from './answer-card'
import './chat-markdown.css'
import { markdownEdit, quoteMessage } from './writing.mjs'
import { markdownProseDirection } from '../main/shared/textDirection.mjs'
import { cool, warm } from './cold.mjs'
import { chatEffortNames, Presets, useChatDisplay, useStored } from './studio'
import { effortLabel, supportsEffort, supportsPriority } from '../main/shared/effort.cjs'
import { autoEfforts } from '../main/shared/auto-route.cjs'
import { isAbliteratedModel } from './marketplace/model-access.js'
import { modelLabel } from '../main/model-label.cjs'
import { modelSpecs } from '../main/shared/model-specs.cjs'
import { WelcomeMark } from './logo/WelcomeMark'
import { BotAvatar } from './bot-avatar'
import { botPortrait } from './bot-work-state.mjs'
import { nextGreeting, timeOfDay } from './greetings.mjs'
import { Jump, WebSearch, Help } from './workflows'
import { useState, useRef, useEffect, useCallback, useLayoutEffect, useMemo, memo } from 'react'
import Markdown from 'react-markdown'
import { localAddress } from './preview-url.mjs'
import gfm from 'remark-gfm'
import {
  Star,
  Store,
  GitBranch,
  Monitor,
  ImagePlus,
  ScanLine,
  VenetianMask,
  ListPlus,
  Blocks,
  CornerUpRight,
  ArrowUp,
  Check,
  ChevronDown,
  Clipboard,
  FileCode2,
  FolderOpen,
  FolderSearch,
  Globe,
  PanelRightOpen,
  Paperclip,
  Plug,
  Plus,
  Square,
  Terminal,
  X,
} from 'lucide-react'
import { preemptiveMode } from '../main/shared/preload.cjs'
import { call, Icon, GitHubIcon, Spinner, Link, Modal, useLoad } from './ui'
import { Palette } from './palette'
import { AppIcon } from './app-icon'
import { ConnectorIcon } from './connector-icon'
import { AppLink } from './app-link'
import { requestedLink } from './services'
import { connectionTerm, requestedApp } from '../main/shared/apps.cjs'
import { chatPanels } from '../main/shared/cli-panels.cjs'
import { ModelIcon } from './model-icon'
import { trigger, builtins, commands, projectName } from './palette.mjs'
import { Pending, Question, Tasks, UserMessage, TemplateDialog, readImages, imageUrl } from './chat-tools'
const effortLevels = Object.keys(chatEffortNames)
const permissionNames = { read: 'Read Only', edit: 'Default Permissions', full: 'Full Access' }
const MarkdownBody = memo(Markdown)
const markdownPlugins = [[gfm, { singleTilde: false }]]
const markdown = {
  pre: PredictCode,
  a: ({ href, children }) => {
    const local = localAddress(href)
    if (local)
      return (
        <button
          className="link previewLink"
          title="Preview beside chat"
          onClick={() => window.dispatchEvent(new CustomEvent('studio:preview', { detail: local }))}
        >
          {children} <PanelRightOpen />
        </button>
      )
    return href?.startsWith('https://') ? <Link url={href}>{children}</Link> : <code>{children}</code>
  },
  img: ({ alt }) => <span>{alt}</span>,
}
function TagIcon({ tag }) {
  if (tag.kind === 'plugin' || tag.kind === 'skill' || tag.kind === 'connection' || tag.provider)
    return <ConnectorIcon item={tag} small />
  if (tag.kind === 'builtin') return tag.id === 'browser' ? <Globe /> : <Monitor />
  return tag.kind === 'web' ? <Globe /> : <Blocks />
}
function Activity({ session, inline = false }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    let timer
    const update = () => {
      clearTimeout(timer)
      if (document.hidden) return
      tick(Date.now())
      timer = setTimeout(update, document.hasFocus() ? 1000 : 5000)
    }
    update()
    for (const event of ['visibilitychange', 'focus', 'blur']) window.addEventListener(event, update)
    return () => {
      clearTimeout(timer)
      for (const event of ['visibilitychange', 'focus', 'blur']) window.removeEventListener(event, update)
    }
  }, [])
  return (
    <span className="row activity" role="status" aria-label={inline ? phase(session) : undefined}>
      <Spinner />
      {!inline && <span className="phase">{phase(session)}</span>}
      {session.step && <small>Step {session.step}</small>}
      {session.started && (
        <small aria-hidden="true">
          {session.step ? '· ' : ''}
          {elapsed(now - session.started)}
        </small>
      )}
    </span>
  )
}
function Status({ session, active, selected, mode, close }) {
  const otherModel = session.context?.model && session.context.model !== selected?.id
  return (
    <Modal title="Chat status" close={close}>
      <p>
        {selected?.label || 'No model selected'} · {permissionNames[mode]}
      </p>
      <ChatModelDetails model={selected} context={session.context} />
      <small>{otherModel ? 'Last turn · Previous model' : active?.id || 'New chat'}</small>
      <p>
        {session.tokens ? session.tokens.toLocaleString() + ' tokens reported' : 'No usage reported yet'}
      </p>
      {!!(session.input || session.output) && (
        <p>
          {session.input?.toLocaleString() || 0} input · {session.output?.toLocaleString() || 0} output
        </p>
      )}
      {selected?.protocol === 'chatgpt' ? (
        <ChatGPTPanel usageOnly />
      ) : (
        selected?.base && <p>{selected.base}</p>
      )}
      {!!session.total && <small>{session.total.toLocaleString()} tokens across completed turns</small>}
      {selected?.keyLabel && !selected.base && <Link url="https://openkey.site/">OpenKey usage ↗</Link>}
    </Modal>
  )
}
function groupItems(items, grouped, live = false) {
  if (!grouped && !live) return items
  const rows = []
  for (const row of items) {
    const operation = row.operation || row.title?.split(' ', 1)[0]
    const inspect = /^(read|list|find|grep|symbols|glob|diff|locate)$/.test(operation)
    const command = live && !row.turn && /^(shell|run|bash)$/.test(operation) && row.exit === 0
    if (
      row.type !== 'command' ||
      row.status !== 'completed' ||
      row.check ||
      row.background ||
      row.exit ||
      row.skipped ||
      (!inspect && !command)
    ) {
      rows.push(row)
      continue
    }
    const last = rows.at(-1)
    const group =
      last?.type === 'exploration' ? last : { type: 'exploration', id: row.id, steps: [], counts: {} }
    if (group !== last) rows.push(group)
    group.steps.push(row)
    const kind = command
      ? 'command'
      : operation === 'read'
        ? 'read'
        : operation === 'diff'
          ? 'diff'
          : 'search'
    group.counts[kind] = (group.counts[kind] || 0) + 1
  }
  return rows.flatMap((row) =>
    row.type === 'exploration' && row.steps.length < (grouped ? 2 : 3) ? row.steps : row
  )
}
function useThrottledMessageText(text, live) {
  const [displayed, show] = useState(text)
  const latest = useRef(text)
  const last = useRef(0)
  const timer = useRef()
  const frame = useRef()
  latest.current = text
  useEffect(() => {
    if (!live) {
      clearTimeout(timer.current)
      timer.current = undefined
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = undefined
      last.current = 0
      show(text)
      return
    }
    if (timer.current != null || frame.current != null || latest.current === displayed) return
    const delay = Math.max(0, 90 - (performance.now() - last.current))
    timer.current = setTimeout(() => {
      timer.current = undefined
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined
        last.current = performance.now()
        show(latest.current)
      })
    }, delay)
  }, [text, live, displayed])
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      timer.current = undefined
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = undefined
    },
    []
  )
  // The completion event may replace the last delta, including an entire card.
  return live ? displayed : text
}
const reactionEmojis = ['👍', '❤️', '😂', '😮', '😢', '👎']
function MessageReactions({ item, chatId, notice, text }) {
  const [pending, setPending] = useState(false)
  const [copied, setCopied] = useState(false)
  const reactions = Array.isArray(item.reactions) ? item.reactions : []
  const selected = new Set(reactions.map((reaction) => reaction.emoji))
  async function toggle(emoji) {
    if (pending || !chatId) return
    setPending(true)
    try {
      await call('react', chatId, item.id, emoji)
    } catch (error) {
      notice(error.message, true)
    } finally {
      setPending(false)
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch (error) {
      notice(error.message, true)
    }
  }
  return (
    <div className="messageInteractions">
      {!!reactions.length && (
        <div className="messageReactionBadges">
          {reactions.map(({ emoji }) => (
            <button
              key={emoji}
              type="button"
              className="messageReactionBadge"
              title={`Remove ${emoji} reaction`}
              aria-label={`Remove ${emoji} reaction`}
              disabled={pending}
              onClick={() => toggle(emoji)}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
      <div className="tapbackPill" role="toolbar" aria-label="Message actions">
        {reactionEmojis.map((emoji) => (
          <button
            key={emoji}
            type="button"
            aria-label={`React with ${emoji}`}
            aria-pressed={selected.has(emoji)}
            disabled={pending}
            onClick={() => toggle(emoji)}
          >
            {emoji}
          </button>
        ))}
        <button
          type="button"
          className="tapbackCopy"
          title={copied ? 'Copied message' : 'Copy message'}
          aria-label={copied ? 'Copied message' : 'Copy message'}
          onClick={copy}
        >
          {copied ? <Check /> : <Clipboard />}
        </button>
      </div>
    </div>
  )
}
const Message = memo(function Message({
  item,
  reply,
  command,
  bot,
  threadId,
  notice,
  detailed,
  thinking,
  activity,
  approval,
  interim,
  check,
  canUndo,
  group = { first: true, last: true },
}) {
  const result = item.turn?.result?.answer === item.id ? item.turn.result : null
  const [copied, set] = useState(false)
  const [fresh, setFresh] = useState(false)
  const wasLive = useRef(item.live)
  const displayedText = useThrottledMessageText(item.text || '', !!item.live)
  const components = useMemo(
    () => ({
      ...markdown,
      pre: (props) => (
        <AnswerBlock code={props.children} reply={reply} live={item.live} Link={Link}>
          <PredictCode {...props} />
        </AnswerBlock>
      ),
    }),
    [reply, item.live]
  )
  useEffect(() => {
    if (wasLive.current && !item.live && bot) setFresh(true)
    wasLive.current = item.live
  }, [item.live, bot])
  if (item.type === 'tasks') return <Tasks entries={item.entries} />
  if (item.type === 'agentMessage' || item.type === 'plan') {
    if (!item.text || (bot && item.type === 'agentMessage' && item.live)) return null
    const content = (
      <>
        {result?.preview && <PreviewResult preview={result.preview} />}
        <MarkdownBody remarkPlugins={markdownPlugins} components={item.type === 'agentMessage' ? components : markdown}>
          {displayedText}
        </MarkdownBody>
        {result?.edits && <EditResult edits={result.edits} command={command} canUndo={canUndo} />}
        {(!bot || item.type !== 'agentMessage') && (
          <Icon
            title="Copy message"
            onClick={async () => {
              await navigator.clipboard.writeText(item.text)
              set(true)
              setTimeout(() => set(false), 1600)
            }}
          >
            {copied ? <Check /> : <Clipboard />}
          </Icon>
        )}
        {!item.live && !interim && !bot && <ReplyControls command={command} text={item.text} />}
      </>
    )
    const botReply = bot && item.type === 'agentMessage'
    const bubble = (
      <div
        data-message={item.id}
        dir={markdownProseDirection(displayedText)}
        className={
          botReply
            ? 'agentMsg botReplyBubble' + (fresh ? ' botReplyPop' : '')
            : item.live
              ? 'agentMsg live'
              : interim
                ? 'agentMsg progressUpdate'
                : 'agentMsg'
        }
        tabIndex={botReply ? 0 : undefined}
      >
        {content}
      </div>
    )
    if (botReply)
      return (
        <div
          className={
            'botReplyRow ' +
            (group.first ? 'messageGroupStart' : 'messageGroupContinue') +
            (group.last ? ' messageGroupEnd' : '')
          }
          data-group-last={group.last}
        >
          {group.last ? (
            <BotAvatar value={bot.appearance} size={28} />
          ) : (
            <span className="botReplyAvatarSpacer" aria-hidden="true" />
          )}
          <div className="botReplyContent">
            {bubble}
            {!item.live && !interim && (
              <MessageReactions item={item} chatId={threadId} notice={notice} text={item.text} />
            )}
          </div>
        </div>
      )
    return <div className={undefined}>{bubble}</div>
  }
  if (item.type === 'summary')
    return (
      <details className="action modelSummary" open={!!thinking}>
        <summary>
          {thinking ? <Activity session={thinking} /> : 'Model summary'}
          <ChevronDown />
        </summary>
        <p className="summaryText" dir="auto">
          {item.text}
        </p>
      </details>
    )
  if (item.artifact) return <ArtifactResult item={item} command={command} />
  if (item.media) return <GeneratedMedia key={item.media} name={item.media} command={command} />
  return (
    <ToolActivity
      item={item}
      detailed={detailed}
      approval={approval}
      check={check}
      indicator={activity && <Activity session={activity} inline />}
    />
  )
})
function ToolResult({ item, command, image }) {
  return (
    <>
      {item.view && (
        <button className="button" onClick={() => command('open-app', item)}>
          Open interactive app
        </button>
      )}
      {item.child && (
        <button className="button" onClick={() => command('child', item.child)}>
          Open research chat
        </button>
      )}
      {!!item.images?.length && (
        <div className="row imageStrip">
          {item.images.map((img, i) => (
            <img key={i} alt={'Answer attachment ' + (i + 1)} src={imageUrl(img)} />
          ))}
        </div>
      )}
      {image && (
        <img
          className="previewImage"
          alt={item.type === 'computer' ? 'Mac screenshot' : 'Browser preview'}
          src={image}
        />
      )}
    </>
  )
}
function Approval({ request, resolve }) {
  const [full, expand] = useState(false)
  const { p } = request
  if (p.form) return <Question {...{ request, resolve }} />
  if (p.connectApp)
    return (
      <div className="appLink">
        <div className="row">
          <AppIcon app={{ provider: p.connectApp }} tile />
          <div className="grow">
            <strong>
              {p.retrySignIn
                ? 'Reconnect ' + p.connectApp + '?'
                : 'Use ' + p.connectApp + ' for this reply?'}
            </strong>
            <small>{p.reason}</small>
          </div>
        </div>
        <div className="row">
          <button className="button" onClick={() => resolve(false)}>
            Decline
          </button>
          <button className="button primary appConnect" onClick={() => resolve(true)}>
            {p.retrySignIn ? 'Try again' : 'Connect'}
          </button>
        </div>
      </div>
    )
  if (p.webfetchDomain)
    return (
      <div className="appLink">
        <strong>Let {p.webfetchLabel} read {p.webfetchDomain}?</strong>
        <div className="row">
          <button className="button" onClick={() => resolve(false)}>
            Decline
          </button>
          <button className="button" onClick={() => resolve(true)}>
            Allow once
          </button>
          <button className="button primary" onClick={() => resolve('chat')}>
            Allow for this chat
          </button>
          <button className="button primary" onClick={() => resolve('site')}>
            Always allow this site
          </button>
        </div>
      </div>
    )
  return (
    <div className={'approval' + (full ? ' expandedApproval' : '')}>
      <div className="row">
        <strong className="grow">{p.app ? `Let Studio use ${p.app.name}?` : 'Allow this action?'}</strong>
        <button className="link" onClick={() => expand(!full)}>
          {full ? 'Restore' : 'Expand'}
        </button>
      </div>
      {p.cwd && <small>{p.cwd}</small>}
      <p>
        {p.app
          ? 'Studio works in this app in the background. What it reads goes to the selected model. Mouse, keyboard and full-screen actions still ask each time.'
          : p.reason}
      </p>
      {p.patch ? (
        <pre className="patchPreview">
          {p.command.split('\n').map((line, i) => (
            <div
              key={i}
              className={
                line.startsWith('--- ')
                  ? 'fileRow'
                  : line.startsWith('+')
                    ? 'add'
                    : line.startsWith('-')
                      ? 'del'
                      : ''
              }
            >
              {line || ' '}
            </div>
          ))}
        </pre>
      ) : (
        <pre>{p.command}</pre>
      )}
      <div className="row">
        <button className="button" onClick={() => resolve(false)}>
          Decline
        </button>
        {p.patch && (
          <button className="button" onClick={() => resolve('edits')}>
            Allow edits this reply
          </button>
        )}
        {p.app && (
          <>
            <button className="button" onClick={() => resolve('always')}>
              Always allow
            </button>
            <button className="button" onClick={() => resolve('app')}>
              Allow for this reply
            </button>
          </>
        )}
        <button className="button primary" onClick={() => resolve(true)}>
          Allow once
        </button>
      </div>
    </div>
  )
}
const PickerOptions = memo(function PickerOptions({ options }) {
  return options.map(([id, name, icon, detail, model]) => (
    <option key={id} value={id}>
      {icon}
      <span>
        {name}
        {detail && <small> · {detail}</small>}
        {model && (
          <>
            {' '}
            <SpecLine model={model} />
          </>
        )}
      </span>
    </option>
  ))
})
function Picker({ label, value, change, children, options }) {
  return (
    <select className="picker" aria-label={label} onChange={(e) => change(e.target.value)} value={value}>
      <button type="button">
        {children}
        <ChevronDown />
      </button>
      <PickerOptions options={options} />
    </select>
  )
}
function readGreeting() {
  const period = timeOfDay(new Date().getHours())
  const key = 'studio.greeting.' + period
  return { key, text: nextGreeting(period, localStorage.getItem(key)) }
}
function Greeting({ idle }) {
  const [line, show] = useState(readGreeting)
  useEffect(() => {
    localStorage.setItem(line.key, line.text)
  }, [line])
  useEffect(() => {
    if (!idle) return
    const timer = setInterval(() => {
      if (document.hidden || document.documentElement.hasAttribute('data-screen-locked')) return
      show(readGreeting())
    }, 60000)
    return () => clearInterval(timer)
  }, [idle])
  return line.text
}
// Changing composer state must not invalidate the memoized Markdown and code
// blocks in every older message. Clicks still use the latest chat's handlers.
const Prompt = memo(UserMessage)
function useMessageAction(action) {
  const current = useRef(action)
  useLayoutEffect(() => {
    current.current = action
  }, [action])
  return useCallback((...args) => current.current(...args), [])
}
export function Chat({
  suspended,
  agentProject,
  greetingKey,
  composerChoices,
  project,
  bot,
  projects,
  chats,
  switchTo,
  open,
  go,
  active,
  session,
  historyLoading,
  send,
  pending,
  dispatch,
  models,
  stashed,
  stash,
  notice,
  draft: savedDraft,
  setDraft: saveDraft,
  tags,
  setTags,
  command,
  images,
  addImages,
  shareFile,
  share,
  inspected,
  refs,
  addRefs,
  focus,
  addKey,
  account,
  connectModels,
  browse,
  preferred,
  defaults,
  branch,
  chooseModel,
  prefs,
}) {
  const { grouped, group, level, verbosity, updates, summaries, showSummaries, concise, hideTools } =
    useChatDisplay()
  const temporary = useTemporaryChat(savedDraft, saveDraft, notice)
  const { draft, setDraft } = temporary
  const messageCommand = useMessageAction(command)
  const reuseMessage = useMessageAction(reuse)
  const draftReply = useMessageAction((text) => {
    if (shell) return notice('Switch to Write message before adding a reply.')
    window.dispatchEvent(new CustomEvent('studio:insert', { detail: text }))
  })
  const threadId = active?.id || project?.id
  const previous = composerChoices.current.get(threadId)
  const choices = previous?.project === project?.id ? previous : null
  const [modelId, pickModel] = useState(
    session.grant?.model ||
      choices?.model ||
      active?.model ||
      (bot?.model === 'studio:auto' ? 'studio:auto' : models.find((m) => m.id === bot?.model)?.id) ||
      (!active && models.find((m) => m.id === defaults?.model)?.id) ||
      preferred ||
      'studio:auto'
  )
  const [fast, setFast] = useState(choices?.fast ?? !!active?.fast),
    [ultrafast, setUltrafast] = useState(choices?.ultrafast ?? !!active?.ultrafast),
    [autoEdit, allow] = useState(false)
  const [presets, savePresets] = useStored('presets', {})
  const [recentModels, setRecent] = useStored('recentModels', [])
  function model(id, track = true) {
    if (id !== modelId) {
      setFast(false)
      setUltrafast(false)
      allow(false)
    }
    pickModel(id)
    if (track) setRecent((v) => [id, ...v.filter((k) => k !== id)].slice(0, 20))
  }
  useEffect(() => {
    if (active?.handoff?.to && modelId === active.handoff.from) model(active.handoff.to, false)
  }, [active?.handoff?.to, active?.handoff?.from, modelId])
  function apply(i) {
    const row = presets[i]
    if (!row || !models.some((m) => m.id === row.model)) return modal('presets')
    model(row.model)
    chooseModel(row.model)
    setEffort(row.effort)
    modal('')
    notice('Preset ' + (i + 1) + ' applied.')
  }
  // Older read-only chats can have mode "edit" and rely on their saved role for the restriction.
  const restricted = active?.profile && !['build', 'plan'].includes(active.profile)
  const [mode, permission] = useState(
    !session.grant &&
      (choices?.mode ?? (restricted ? 'read' : active?.mode) ?? prefs.permissions) === 'read'
      ? 'read'
      : 'edit'
  )
  const [limitless, setLimitless] = useState(choices?.limitless ?? !!active?.limitless)
  const [manualModelMode, setManualModelMode] = useState(false)
  useEffect(() => setManualModelMode(false), [threadId])
  const [mentionTags, setMentionTags] = useState(() => new Set())
  const [limitlessPhase, setLimitlessPhase] = useState()
  const [limitlessDirection, setLimitlessDirection] = useState()
  const [limitlessStart, setLimitlessStart] = useState(0)
  const previousLimitless = useRef(null)
  useLayoutEffect(() => {
    const entering = limitless
    if (previousLimitless.current === null && !entering) {
      previousLimitless.current = false
      return
    }
    if (previousLimitless.current === entering) return
    previousLimitless.current = entering
    const start = performance.now()
    setLimitlessStart(start)
    setLimitlessDirection(entering ? 'enter' : 'exit')
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setLimitlessPhase(entering ? 'settle' : undefined)
      return
    }
    setLimitlessPhase(entering ? 'arrange' : undefined)
    const timers = entering
      ? [
          setTimeout(() => setLimitlessPhase('ignite'), 900),
          setTimeout(() => setLimitlessPhase('hold'), 1500),
          setTimeout(() => setLimitlessPhase('settle'), 2700),
        ]
      : []
    return () => timers.forEach(clearTimeout)
  }, [limitless])
  const showLimitless = limitless || (limitlessDirection === 'exit' && !!limitlessPhase)
  const [downgradeFromLimitless, setDowngradeFromLimitless] = useState(false)
  const [plan, setPlan] = useState(choices?.plan ?? !!(active?.plan || active?.profile === 'plan'))
  const [menu, toggle] = useState(false)
  const textarea = useRef(),
    pluginMenu = useRef(null),
    scroll = useRef(),
    stick = useRef(true)
  const [favorites, favorite] = useState(() => JSON.parse(localStorage.getItem('modelFavorites') || '[]'))
  const options = useMemo(
    () => models.toSorted((a, b) => Number(favorites.includes(b.id)) - Number(favorites.includes(a.id))),
    [models, favorites]
  )
  const toggleFavorite = (id) => {
    const list = favorites.includes(id) ? favorites.filter((k) => k !== id) : [...favorites, id]
    favorite(list)
    localStorage.setItem('modelFavorites', JSON.stringify(list))
  }
  const selected = modelId
    ? modelId === 'studio:auto'
      ? { id: 'studio:auto', label: 'Auto', model: 'studio:auto' }
      : models.find((m) => m.id === modelId)
    : models.find((m) => !m.base) || models.find((m) => !active && m.protocol === 'chatgpt' && m.local)
  const abliteratedModel = isAbliteratedModel(selected)
  const limitlessRows = models
    .filter((row) => isAbliteratedModel(row))
    .toSorted((left, right) => (modelSpecs(right).context || 0) - (modelSpecs(left).context || 0))
  const limitlessTarget = abliteratedModel ? selected : limitlessRows[0]
  const missing = !selected
  const modelOptions = useMemo(
    () => [
      ...(missing ? [['', 'Choose model']] : []),
      ...options.map((m) => [m.id, m.label, <ModelIcon model={m.model} />, m.keyLabel, m]),
      [
        'add',
        account.needsSignIn
          ? 'Reconnect OpenKey…'
          : account.connected
            ? 'Sync OpenKey models…'
            : 'Sign in with OpenKey…',
        <OpenKeyMark />,
      ],
      ['provider', 'Connect model…', <Plus />],
    ],
    [options, missing, account.connected, account.needsSignIn]
  )
  const accountModel = selected?.protocol === 'chatgpt'
  const autoLevels = useMemo(() => autoEfforts(models), [models])
  const allowedEfforts =
    selected?.id === 'studio:auto'
      ? autoLevels
      : ['gemini', 'gemini-acp'].includes(selected?.protocol)
        ? ['default']
        : effortLevels.filter((level) => supportsEffort(selected, level))
  const [changing, change] = useState(false)
  const [effort, setEffort] = useState(
    choices?.effort || active?.effort || (!active && defaults?.effort) || 'default'
  )
  const previousDefaults = useRef(defaults)
  useEffect(() => {
    const prior = previousDefaults.current
    previousDefaults.current = defaults
    if (active || session.grant || draft || images.length || refs.length || tags.length) return
    if (prior?.model !== defaults?.model)
      model(models.find((m) => m.id === defaults?.model)?.id || preferred || 'studio:auto', false)
    if (prior?.effort !== defaults?.effort) setEffort(defaults?.effort || 'default')
  }, [defaults])
  useEffect(() => {
    if (selected && selected.id !== 'studio:auto' && !allowedEfforts.includes(effort)) setEffort('default')
  }, [selected?.id, effort, selected?.efforts])
  const [shell, setShell] = useState(false)
  const prepared = useRef(null)
  function prepareOpenKey(value) {
    if (shell || !project || !selected || (value !== undefined && !/^[^/!\s]/.test(value))) return
    const now = performance.now()
    const last = prepared.current
    const composing = value !== undefined
    if (
      last?.project === project.id &&
      last.model === selected.id &&
      (!composing || last.composing) &&
      now - last.time < 30000
    )
      return
    prepared.current = { project: project.id, model: selected.id, time: now, composing }
    call('prepareOpenKey', project.id, selected.id, composing).catch(() => {})
  }
  // Let the welcome screen paint first. Also cover paste-and-send and opening
  // a previously hidden window after the local server's idle timeout.
  useEffect(() => {
    if (shell || !project || !selected) return
    let timer
    const prepare = () => {
      clearTimeout(timer)
      if (!document.hidden && document.hasFocus()) timer = setTimeout(() => prepareOpenKey(), 150)
    }
    prepare()
    window.addEventListener('focus', prepare)
    document.addEventListener('visibilitychange', prepare)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', prepare)
      document.removeEventListener('visibilitychange', prepare)
    }
  }, [shell, project?.id, selected?.id])
  useEffect(() => {
    const select = (e) => model(e.detail)
    window.addEventListener('chooseModel', select)
    return () => window.removeEventListener('chooseModel', select)
  }, [])
  const running = session.busy || !!pending || temporary.busy
  const last = session.items.at(-1)
  const request = session.requests[0]
  const thinking = summaries && session.busy && last?.type === 'summary' && last.live
  const [dialog, modal] = useState('')
  const [depth, unpack] = useState(70)
  const [foldPaste, collapse] = useState(false)
  const [expanded, expand] = useState(() => new Set())
  function setActivity(id, open) {
    stick.current = false
    expand((prev) => {
      const next = new Set(prev)
      if (open) next.add(id)
      else next.delete(id)
      return next
    })
  }
  const first = pageStart(session.items, session.items.length - depth)
  const interim = useMemo(() => progressMessages(session.items, first), [session.items, first])
  const rows = useMemo(
    () =>
      groupItems(
        activityRows(
          session.items
            .slice(first)
            .filter((item) => !item.cold)
            .filter((item) => updates || !interim.has(item.id))
            .filter((item) => summaries || item.type !== 'summary')
            .filter(
              (item) =>
                !concise ||
                item.artifact ||
                item.media ||
                item.view ||
                item.id === session.preview?.itemId ||
                item.images?.length ||
                (updates && item.check) ||
                !['command', 'tool', 'browser', 'computer'].includes(item.type) ||
                item.child ||
                item.status !== 'completed'
            ),
          interim,
          session.preview?.itemId
        ),
        grouped,
        running && !concise && level === 'normal'
      ),
    [
      session.items,
      session.preview?.itemId,
      first,
      interim,
      grouped,
      updates,
      summaries,
      concise,
      running,
      level,
    ]
  )
  const loadingPage = useRef(false)
  useEffect(() => {
    if (!active || running || first < 1 || dialog) return
    let mounted = true
    const handle = requestIdleCallback(async () => {
      try {
        const items = await cool(session.items, first)
        if (items && mounted && !loadingPage.current)
          dispatch({ method: 'page', params: { threadId: active.id, source: session.items, items } })
      } catch {}
    })
    return () => {
      mounted = false
      cancelIdleCallback(handle)
    }
  }, [first, active?.id, running, dialog, session.items])
  async function restoreRows(start) {
    const items = await warm(session.items, start)
    if (items !== session.items)
      dispatch({ method: 'page', params: { threadId: active.id, source: session.items, items } })
  }
  async function earlier() {
    const el = scroll.current
    if (!el || !first || loadingPage.current) return
    loadingPage.current = true
    try {
      await restoreRows(pageStart(session.items, first - 70))
    } catch (e) {
      notice(e.message, true)
      return
    } finally {
      loadingPage.current = false
    }
    const before = el.scrollHeight
    stick.current = false
    unpack(session.items.length - first + 70)
    requestAnimationFrame(() => {
      el.scrollTop += el.scrollHeight - before
    })
  }
  const jump = async (id) => {
    const index = session.items.findIndex((i) => i.id === id)
    if (index < 0) return
    stick.current = false
    if (index < first) {
      await restoreRows(pageStart(session.items, index - 20))
      unpack(session.items.length - index + 20)
    }
    const turn = session.items[index].turn
    if (turn && (index < first ? progressMessages(session.items, index) : interim).has(id))
      setActivity(turn.id, true)
    requestAnimationFrame(() => {
      const node = scroll.current?.querySelector('[data-message="' + CSS.escape(id) + '"]')
      if (!node) return
      node.scrollIntoView({ block: 'center' })
      node.animate([{ opacity: 0.42 }, { opacity: 1 }], { duration: 450 })
    })
  }
  useEffect(() => {
    if (dialog === 'jump' && session.items.some((i) => i.cold))
      restoreRows(0).catch((e) => notice(e.message, true))
  }, [dialog, session.items])
  useEffect(() => {
    function show() {
      if (active) modal('jump')
    }
    window.addEventListener('jump', show)
    return () => window.removeEventListener('jump', show)
  }, [active?.id])
  const lastJump = useRef(null)
  function stepMessage(name) {
    if (first && name.startsWith('previous') && session.items[first]?.id === lastJump.current) earlier()
    const nodes = [
      ...(scroll.current?.querySelectorAll(
        name.endsWith('User') ? '.userBlock[data-message]' : '[data-message]'
      ) || []),
    ]
    if (!nodes.length) return
    const step = name.startsWith('previous') ? -1 : 1
    const index = nodes.findIndex((n) => n.dataset.message === lastJump.current)
    const next =
      nodes[
        index < 0
          ? step === 1
            ? 0
            : nodes.length - 1
          : Math.max(0, Math.min(nodes.length - 1, index + step))
      ]
    lastJump.current = next.dataset.message
    jump(lastJump.current)
  }
  useEffect(() => {
    const choose = (e) => {
      if (e.metaKey && e.altKey && /^Digit[1-9]$/.test(e.code) && !document.querySelector('.veil')) {
        e.preventDefault()
        apply(Number(e.code.slice(-1)) - 1)
      }
    }
    const action = (e) => {
      if (e.detail === 'presets') return modal('presets')
      if (e.detail === 'raiseEffort' || e.detail === 'lowerEffort') {
        if (!allowedEfforts.length) return
        const index = allowedEfforts.indexOf(effort)
        const step = e.detail === 'raiseEffort' ? 1 : -1
        return setEffort(allowedEfforts[Math.max(0, Math.min(allowedEfforts.length - 1, index + step))])
      }
      if (e.detail === 'cyclePermission') {
        if (!plan && !changing)
          choosePermission(fullAccess ? 'edit' : accessMode === 'edit' ? 'read' : 'edit')
        return
      }
      if (e.detail === 'stop') {
        if (temporary.busy || (active && (running || session.compacting))) stop()
        return
      }
      stepMessage(e.detail)
    }
    window.addEventListener('keydown', choose)
    window.addEventListener('chatShortcut', action)
    return () => {
      window.removeEventListener('keydown', choose)
      window.removeEventListener('chatShortcut', action)
    }
  })
  function stop() {
    textarea.current?.focus()
    if (temporary.busy) return temporary.cancel()
    return call(session.compacting ? 'cancelConsult' : 'stop', active.id).catch((e) => notice(e.message, true))
  }
  async function steer() {
    textarea.current?.focus()
    change(true)
    try {
      await call('steer', active.id, draft)
      setDraft('')
    } catch (e) {
      notice(e.message, true)
    } finally {
      change(false)
    }
  }
  const input = useRef(),
    historyIndex = useRef(-1),
    original = useRef('')
  const textPicker = useRef(null)
  const [filesToReview, reviewFiles] = useState(null)
  const textRequest = useRef(0)
  async function attachText(files) {
    if (!files.length) return
    if (shell) return notice('Switch to Write message before adding text files.')
    const request = ++textRequest.current
    try {
      const selected = await readTextFiles(files)
      if (textPicker.current && request === textRequest.current) reviewFiles(selected)
    } catch (e) {
      if (textPicker.current && request === textRequest.current) notice(e.message, true)
    }
  }
  const [editImage, editPhoto] = useState(null)
  async function screenClip() {
    toggle(false)
    if (images.length >= 4) return notice('Remove an image before adding another.')
    try {
      const image = await call('selectClip')
      if (image) editPhoto({ image, index: -1 })
    } catch (e) {
      notice(e.message, true)
    }
  }
  function saveImage(image) {
    const { index } = editImage
    if (index >= 0 && images[index] !== editImage.image)
      throw Error('This attachment changed. Reopen it and try again.')
    const next = index < 0 ? [...images, image] : images.map((v, i) => (i === index ? image : v))
    if (next.length > 4 || next.reduce((count, v) => count + v.data.length, 0) > 8 * 1024 * 1024)
      throw Error('Choose up to four images, 6 MB combined. Try cropping the selection.')
    addImages(next)
    editPhoto(null)
    textarea.current?.focus()
  }
  const attachImages = (files) =>
    readImages(files, images)
      .then(addImages)
      .catch((e) => notice(e.message, true))
  const [custom, template] = useState(null)
  useEffect(() => {
    function show(event) {
      if (!textarea.current) return
      if (chatPanels.includes(event.detail)) return modal(event.detail)
      const el = textarea.current
      el.focus()
      popup({ char: '/', start: el.selectionStart, end: el.selectionStart, query: '', global: true })
    }
    window.addEventListener('commands', show)
    return () => window.removeEventListener('commands', show)
  }, [])
  const grant = session.grant
  const fullAccess = bot
    ? (!!bot.full || ['full-access', 'limitless'].includes(bot.permission)) && !plan
    : !!grant &&
      (grant.model === selected?.id ||
        active?.handoff?.to === selected?.id ||
        downgradeFromLimitless) &&
      grant.profile === 'build' &&
      !plan
  const accessMode = limitless && fullAccess ? 'limitless' : fullAccess ? 'full' : plan ? 'read' : mode
  const accessUnavailable = !selected
    ? 'Choose a model first'
    : plan
      ? 'Leave plan mode to enable full access'
      : (pending && !active) || (!running && session.queue?.length)
        ? 'Finish pending replies first'
        : ''
  const [warning, showWarning] = useState(false)
  useEffect(() => {
    if (!fullAccess) {
      showWarning(false)
      if (
        grant &&
        !limitless &&
        !downgradeFromLimitless &&
        (!selected || grant.model === selected.id)
      )
        call('disableFullAccess', threadId).catch((e) => notice(e.message, true))
    }
  }, [grant, fullAccess, threadId, limitless, downgradeFromLimitless, selected?.id])
  useEffect(() => {
    if (!limitless || !selected || abliteratedModel || active?.handoff?.to === selected.id) return
    setLimitless(false)
    setDowngradeFromLimitless(!!grant && !bot)
    if (bot?.permission === 'limitless')
      call('crewUpdate', bot.id, { permission: 'full-access' }).catch((e) => notice(e.message, true))
    notice('Limitless needs an abliterated model')
  }, [limitless, selected?.id, abliteratedModel, bot?.id, bot?.permission, grant])
  // Only explicitly saved chat grants restore automatically.
  useEffect(() => {
    const grantMatches = grant && grant.model === selected?.id && grant.profile === 'build'
    if (bot || running || grantMatches || !project || accessUnavailable || mode === 'read') return
    if (!active?.id && !['full', 'limitless'].includes(prefs.permissions)) return
    call('restoreFullAccess', {
      project: project.id,
      id: active?.id,
      model: selected.id,
      profile: 'build',
      defaultFull: prefs.permissions === 'full',
      defaultLimitless: prefs.permissions === 'limitless',
    }).then((restored) => {
      setDowngradeFromLimitless(false)
      if (restored && !active?.id && prefs.permissions === 'limitless' && abliteratedModel)
        setLimitless(true)
    }).catch(() => {
      setDowngradeFromLimitless(false)
    })
  }, [
    grant,
    threadId,
    selected?.id,
    running,
    accessUnavailable,
    mode,
    prefs.permissions,
    abliteratedModel,
    active?.id,
  ])
  async function choosePermission(nextMode, target = selected) {
    if (changing || !project || (nextMode === accessMode && target?.id === selected?.id)) return
    if (nextMode === 'limitless' && !isAbliteratedModel(target))
      return notice('Limitless needs an abliterated model')
    if (bot) {
      change(true)
      try {
        const nextPermission =
          nextMode === 'limitless' ? 'limitless' : nextMode === 'full' ? 'full-access' : 'default'
        await call('crewUpdate', bot.id, { permission: nextPermission })
        setLimitless(nextMode === 'limitless')
        permission(nextMode === 'read' ? 'read' : 'edit')
        if (nextMode === 'full') showWarning(true)
      } catch (e) {
        notice(e.message, true)
      } finally {
        change(false)
      }
      return
    }
    if (!['full', 'limitless'].includes(nextMode) && !grant) {
      if (nextMode === 'read') allow(false)
      call('leaveFullAccess', threadId).catch((e) => notice(e.message, true))
      setLimitless(false)
      return permission(nextMode)
    }
    if (['full', 'limitless'].includes(nextMode) && accessUnavailable) return notice(accessUnavailable)
    change(true)
    try {
      if (!['full', 'limitless'].includes(nextMode)) {
        await call('leaveFullAccess', threadId)
        setLimitless(false)
        permission(nextMode)
      } else if (
        (fullAccess && grant && grant.model === target.id) ||
        (await call('enableFullAccess', {
          project: project.id,
          id: active?.id,
          model: target.id,
          profile: 'build',
        }))
      ) {
        permission('edit')
        setLimitless(nextMode === 'limitless')
        allow(false)
        showWarning(nextMode === 'full')
      }
    } catch (e) {
      notice(e.message, true)
    } finally {
      change(false)
      textarea.current?.focus()
    }
  }
  const home = !active && !pending && !temporary.messages.length
  useEffect(() => {
    textarea.current?.focus()
  }, [focus])
  useEffect(() => {
    const el = scroll.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [session.items, session.busy, session.error, pending, temporary.messages, temporary.partial])
  const [locked, setLocked] = useState(null)
  const terminalMatches = models.filter((m) => m.cli && m.model === selected?.model)
  const terminalModel = terminalMatches.length === 1 ? terminalMatches[0] : null
  const [unlocking, setUnlocking] = useState(false)
  const [appLink, linkApp] = useState(null)
  const [findingApp, findApp] = useState(false)
  const [goal, setGoal] = useState(!!choices?.goal)
  const plain = !shell && !goal && !images.length && !tags.length && !shareFile
  const canSteer = !temporary.enabled && session.busy && plain && !refs.length && draft.length <= 10000
  const steerOnEnter = canSteer && prefs.followUp === 'steer' && !session.queue?.length
  const directApp = !temporary.enabled && !shell && !running && requestedApp(draft)
  const lookupApp = directApp || (!temporary.enabled && !shell && !running && connectionTerm(draft) && !/\badd\b/i.test(draft))
  const message = {
    id: active?.id,
    project: project?.id,
    model: selected?.id,
    effort,
    fast,
    ultrafast,
    limitlessHandoff: prefs.limitlessHandoff,
    reasoningSummary: prefs.reasoningSummary || 'auto',
    progressUpdates: updates,
    mode,
    plan,
  }
  const routedModel = session.items.findLast((item) => item.turn?.routedModel)?.turn?.routedModel
  const autoLabel =
    modelId === 'studio:auto' && routedModel
      ? 'Auto · ' + modelLabel(models.find((row) => row.id === routedModel)?.model || routedModel)
      : 'Auto'
  const contextModel =
    modelId === 'studio:auto' && routedModel
      ? models.find((row) => row.id === routedModel) || selected
      : selected
  const selectModelMode = (next) => {
    setManualModelMode(false)
    if (next === 'auto') {
      model('studio:auto')
      setLimitless(false)
      if (bot?.permission === 'limitless')
        call('crewUpdate', bot.id, { permission: 'full-access' }).catch((e) => notice(e.message, true))
      chooseModel('studio:auto')
      return
    }
    if (!limitlessTarget) return notice('Limitless needs an abliterated model')
    model(limitlessTarget.id)
    chooseModel(limitlessTarget.id)
    choosePermission('limitless', limitlessTarget)
  }
  const idle = !running && !session.compacting && !session.queue?.length && !historyLoading && !changing
  const composing =
    idle && !shell && !goal && !images.length && !shareFile && !suspended && !directApp && !appLink
  const writing = composing && !refs.length && !tags.length
  const [match, popup] = useState(null)
  const blocked =
    temporary.enabled ||
    !composing ||
    tags.length ||
    dialog ||
    match ||
    menu ||
    filesToReview ||
    editImage ||
    session.error ||
    session.interrupted ||
    session.requests.length ||
    (foldPaste && draft)
  const predict = usePredictComposer({
    rows,
    project: project?.noFolder ? undefined : project?.id,
    refs: inspected ? [...new Set([...refs, inspected])] : refs,
    shell,
    draft: temporary.enabled ? '' : draft,
    setDraft,
    textarea,
    items: session.items,
    blocked: !!(blocked || refs.length),
  })
  const canPrepare =
    !temporary.enabled && project && selected && composing && !predict.open && (!dialog || dialog === 'compose')
  const prompter = useLoad(() => call('prompterInstalled'))
  const localMode = temporary.enabled ? 'off' : preemptiveMode(prefs.preemptive, prompter.data)
  const [filesOn, setFilesOn] = useState(false)
  const fileProject =
    !bot && !project?.noFolder && !active?.cwd && localMode !== 'off'
      ? project?.id
      : undefined
  // No Folder has no file preload. Only a selection change should warm cached
  // connection metadata, independent of typing and cloud reply preferences.
  const toolProject =
    project?.noFolder && !active?.cwd && !bot && !shell && !suspended && !temporary.enabled &&
    prefs.preemptive !== 'off'
      ? project.id
      : undefined
  const toolMode = plan ? 'read' : mode
  const toolIds = useMemo(() => {
    if (!toolProject) return
    const ids = new Set(tags.filter((tag) => tag.kind === 'connection').map((tag) => tag.id))
    if (ids.size) return JSON.stringify([...ids].sort())
  }, [tags, toolProject])
  useEffect(() => {
    if (!toolIds) return
    const handle = requestIdleCallback(() => {
      if (document.documentElement.hasAttribute('data-screen-locked')) return
      call('preemptive', 'tools', { project: toolProject, mode: toolMode, ids: JSON.parse(toolIds) })
        .catch(() => {})
    })
    return () => cancelIdleCallback(handle)
  }, [toolProject, toolMode, toolIds])
  const canStart = canPrepare && writing
  const preload = !!(
    filesOn &&
    fileProject &&
    selected &&
    !shell &&
    !goal &&
    !images.length &&
    !shareFile &&
    !directApp &&
    !appLink
  )
  const preemptive = usePreemptive(
    localMode,
    temporary.enabled ? '' : draft,
    canStart
      ? {
          ...message,
          preload,
          botId: bot?.id,
          refs,
          tags,
          hasImages: images.length > 0,
          accessToken: fullAccess && !bot ? grant.token : undefined,
          limitless: limitless && fullAccess && abliteratedModel,
          autoEdit: !fullAccess && autoEdit && !shell && mode === 'edit' && !plan,
          autoCompact: !!prefs.autoCompact,
          compactWhen: prefs.compactWhen,
        }
      : preload
        ? { ...message, preload, refs, tags: tags.map(({ kind, id }) => ({ kind, id })), localOnly: true }
        : null,
    prefs.earlyCloud === true,
    project?.noFolder === true
  )
  useLayoutEffect(() => {
    setFilesOn(false)
    if (!fileProject || !selected) return
    let current = true
    call('preemptive', 'restore', { project: fileProject, model: selected.id })
      .then((enabled) => {
        if (current) setFilesOn(enabled)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [fileProject, selected?.id, localMode, prefs.earlyCloud])
  useEffect(() => linkApp(null), [greetingKey])
  async function unlockModel() {
    if (!locked || unlocking) return
    setUnlocking(true)
    try {
      await call('unlockModel', locked)
      setLocked(null)
      textarea.current?.focus()
      notice('Model unlocked. Send when you’re ready.')
    } catch (e) {
      notice(e.message, true)
    } finally {
      setUnlocking(false)
    }
  }
  async function submit(event, delivery = 'auto') {
    if (temporary.enabled) {
      if (running || !draft.trim() || changing || historyLoading || session.compacting) return
      if (!selected) return notice('Connect a model to send.')
      if (!plain || refs.length) return notice('Temporary chat supports text only. Remove attachments and tools first.')
      textarea.current?.focus()
      historyIndex.current = -1
      stick.current = true
      return temporary.send(message, setLocked)
    }
    if (appLink || findingApp) return
    if (lookupApp && !changing && !historyLoading) {
      popup(null)
      findApp(true)
      try {
        const target = await requestedLink(draft)
        if (textarea.current?.value !== draft) return
        if (target) return linkApp({ ...target, request: draft })
      } catch (error) {
        return notice(error.message)
      } finally {
        findApp(false)
      }
    }
    const cloudTask = draft.trim().match(/^\/cloud(?:\s+([\s\S]+))?$/i)
    if (cloudTask) {
      if (mode === 'read') return notice('The cloud computer is unavailable in Read Only.', true)
      if (!cloudTask[1]?.trim()) return notice('Use /cloud followed by a coding task.')
      if (pending || session.compacting || historyLoading || changing) return
      try {
        const result = await call('codexCloudStart', cloudTask[1].trim(), active?.id)
        setDraft('')
        if (result.status === 'failed') notice(result.error || 'Cloud computer task failed.', true)
        else if (result.status === 'stopped') notice('Cloud computer task stopped.')
        else notice(result.finalText || 'Cloud computer task finished.')
      } catch (error) {
        notice(error.message, true)
      }
      return
    }
    if (draft.trim() && !selected && !shell && !historyLoading && !changing)
      return notice(
        options.length ? 'Choose a model to send.' : 'Connect a model to send. Your draft stays here.'
      )
    if (
      !draft.trim() ||
      pending ||
      session.compacting ||
      (!selected && !shell) ||
      historyLoading ||
      changing
    )
      return
    if (
      shell &&
      (mode === 'read' || plan || refs.length || images.length || tags.length || shareFile || goal)
    )
      return notice(
        'Use default permissions outside plan mode and remove attachments before running a command.'
      )
    if (delivery === 'auto' && steerOnEnter) return steer()
    if (!shell && selected?.id === 'studio:auto' && !allowedEfforts.includes(effort))
      return allowedEfforts.length ? modal('effort') : notice('Connect an available text model to use Auto.')
    textarea.current?.focus()
    historyIndex.current = -1
    popup(null)
    if (!project) return open()
    stick.current = true
    const paths = shareFile && inspected ? [...new Set([...refs, inspected])] : refs
    const sent = await send(
      {
        ...message,
        ...(writing && preload && { preload: true }),
        text: draft.trim(),
        refs: paths,
        images,
        botId: bot?.id,
        accessToken: fullAccess && !bot ? grant.token : undefined,
        limitless: limitless && fullAccess && abliteratedModel,
        autoEdit: !fullAccess && autoEdit && !shell && mode === 'edit' && !plan,
        commandAllow: prefs.commandAllow || '',
        commandDeny: prefs.commandDeny || '',
        shell,
        ...(bot && fullAccess && { mode: 'edit' }),
        tags,
        mentionTags: tags
          .filter((tag) => mentionTags.has(tagKey(tag)))
          .map(({ kind, id }) => ({ kind, id })),
        goal,
      },
      setLocked,
      !running && !!(event?.metaKey || event?.ctrlKey)
    )
    if (!sent) return
    setLocked(null)
    collapse(false)
    showWarning(false)
    setGoal(false)
    allow(false)
    setShell(false)
  }
  useEffect(() => {
    if (!threadId || !project) return
    const saved = composerChoices.current
    saved.delete(threadId)
    if (saved.size >= 128) saved.delete(saved.keys().next().value)
    saved.set(threadId, {
      project: project.id,
      model: selected?.id || modelId,
      plan,
      effort,
      fast,
      ultrafast,
      goal,
      mode: mode === 'read' ? 'read' : 'edit',
      limitless,
    })
  }, [threadId, project?.id, selected?.id, modelId, plan, effort, fast, ultrafast, goal, mode, limitless])
  const available = commands({ active, plan, noFolder: project?.noFolder, canRename: !agentProject })
  function restore(options) {
    setDraft(options.text)
    setTagSelection(options.tags || [])
    addImages(options.images || [])
    addRefs(project?.noFolder ? [] : options.refs || [])
    if (options.profile || options.plan !== undefined) {
      setPlan(options.plan ?? options.profile === 'plan')
      setEffort(options.effort || 'default')
      setShell(!project?.noFolder && !!options.shell)
    }
    if (options.model) {
      model(options.model)
      permission(options.profile && !['build', 'plan'].includes(options.profile) ? 'read' : options.mode)
      setGoal(options.goal)
    }
    textarea.current.focus()
  }
  function reuse(item) {
    if (draft || refs.length || images.length || tags.length)
      return notice('Clear your draft before reusing a prompt.')
    restore(item)
  }
  const tagKey = (tag) => tag.kind + tag.id
  function setTagSelection(next) {
    const selected = typeof next === 'function' ? next(tags) : next
    setTags(selected)
    const keys = new Set(selected.map(tagKey))
    setMentionTags((current) => new Set([...current].filter((key) => keys.has(key))))
  }
  function addTag(tag, mentioned = false) {
    const key = tagKey(tag)
    setMentionTags((current) => {
      const next = new Set(current)
      if (mentioned) next.add(key)
      else next.delete(key)
      return next
    })
    if (!tags.some((t) => t.id === tag.id && t.kind === tag.kind)) setTags([...tags, tag])
  }
  const composerTags = tags.filter((tag) => !mentionTags.has(tagKey(tag)))
  function attach() {
    call('attach', project.id)
      .then((paths) => addRefs([...new Set([...refs, ...paths])]))
      .catch((e) => notice(e.message, true))
  }
  function choose(row) {
    const before = draft.slice(0, match.start),
      after = draft.slice(match.end)
    popup(null)
    function replace(value = '') {
      setDraft(before + value + after)
      requestAnimationFrame(() => {
        const el = textarea.current
        // A command can open a dialog or picker before the next frame.
        // Let that control keep keyboard focus.
        if (
          el &&
          !document.querySelector('.modal, select:open') &&
          (document.activeElement === el || document.activeElement === document.body)
        ) {
          el.focus()
          el.setSelectionRange(before.length + value.length, before.length + value.length)
        }
      })
    }
    if (row.kind === 'chat') {
      return call('chatExcerpt', project.id, row.id)
        .then((text) => {
          if (textarea.current?.value !== draft) return notice('The draft changed. Choose the chat again.')
          replace((before ? '\n' : '') + quoteMessage(row.name + '\n' + text))
        })
        .catch((e) => notice(e.message, true))
    }
    if (row.kind === 'github') return replace(row.name + ' ' + row.url + ' ')
    if (!['app', 'model', 'template', 'file', 'folder', 'prompt', 'command'].includes(row.kind)) {
      replace('@' + (row.name || row.id))
      return addTag(row, true)
    }
    if (!match.global) replace()
    if (row.kind === 'app') return linkApp({ name: row.name, account: row.account, saved: row.saved })
    if (row.kind === 'model') {
      model(row.id)
      chooseModel(row.id)
      return
    }
    if (row.kind === 'template') return template({ row, insert: replace })
    if (['file', 'folder'].includes(row.kind)) return addRefs([...new Set([...refs, row.id])])
    if (row.kind === 'prompt')
      return call('prompt', row.id)
        .then(replace)
        .catch((e) => notice(e.message, true))
    if (row.kind !== 'command') return addTag(row, true)
    switch (row.id) {
      case 'screenshot':
        return screenClip()
      case 'text-files':
        if (shell) return notice('Switch to Write message before adding text files.')
        return textPicker.current.click()
      case 'copy-prompt-link':
        return command('copy-prompt-link', match.global ? draft : before + after)
      case 'compose':
        return modal('compose')
      case 'last-user': {
        const last = session.items.findLast((i) => i.type === 'userMessage')
        if (last) jump(last.id)
        else notice('No messages yet.')
        return
      }
      case 'auto-accept':
        if (fullAccess) return choosePermission('edit')
        if (accessUnavailable) return notice(accessUnavailable)
        return notice('Hold the context ring for 1.5 seconds to enable Full Access.')
      case 'speed':
        if (fast || ultrafast) {
          setFast(false)
          setUltrafast(false)
          return notice('Default model speed.')
        }
        return modal('speed')
      case 'fast':
        if (fast) return notice('Priority speed is already on.')
        return modal('speed')
      case 'connect':
        return command('provider')
      case 'open':
        return command('quick')
      case 'stop':
        return stop()
      case 'next-message':
        return stepMessage('nextMessage')
      case 'previous-message':
        return stepMessage('previousMessage')
      case 'clear-context':
        addRefs([])
        return share(false)
      case 'normal':
        return setShell(false)
      case 'auto':
        if (fullAccess) return notice('Full access already allows direct edits.')
        return modal('auto')
      case 'presets':
      case 'stashes':
        return modal(row.id)
      case 'recent-model-back':
      case 'recent-model': {
        const ids = [...new Set([...recentModels, selected?.id])].filter((id) =>
          models.some((m) => m.id === id)
        )
        if (ids.length < 2) return notice('Select a second model first.')
        const other =
          ids[(ids.indexOf(selected?.id) + ids.length + (row.id === 'recent-model' ? 1 : -1)) % ids.length]
        setRecent(ids)
        model(other, false)
        return chooseModel(other)
      }
      case 'group':
        group(!grouped)
        return notice(grouped ? 'Inspection steps shown separately.' : 'Inspection steps grouped.')
      case 'verbosity': {
        const next = { normal: 'detailed', detailed: 'compact', compact: 'normal' }[level] || 'normal'
        verbosity(next)
        return notice('Activity · ' + next)
      }
      case 'external-draft':
        return command(row.id, match.global ? draft : before + after)
      case 'details':
        hideTools(!concise)
        return
      case 'web':
      case 'help':
      case 'jump':
      case 'effort':
        return modal(row.id)
      case 'shell':
        return setShell(!shell)
      case 'build':
        return setPlan(false)
      case 'explore':
        if (plan) return
        return choosePermission('read')
      case 'stash': {
        const text = before + after
        if (!text.trim() && !refs.length && !tags.length && !images.length)
          return notice('Type a draft first.')
        stash([...stashed.slice(-4), { text, refs, images, tags }])
        setDraft('')
        addRefs([])
        addImages([])
        setTagSelection([])
        return notice('Draft set aside for this chat.')
      }
      case 'pop': {
        if (!stashed.length) return notice('No drafts set aside.')
        if ((before + after).trim() || refs.length || tags.length || images.length)
          return notice('Clear your draft first.')
        restore(stashed.at(-1))
        stash(stashed.slice(0, -1))
        return
      }
      case 'browser':
      case 'computer':
        return addTag(builtins.find((b) => b.id === row.id))
      case 'files':
        return attach()
      case 'plugins':
        return go('Plugins')
      case 'settings':
        return go('Settings')
      case 'mcp':
        return go('MCP servers')
      case 'project':
      case 'local':
        return modal('project')
      case 'status':
        return modal('status')
      case 'feedback':
        return modal('feedback')
      case 'title':
      case 'compact':
      case 'btw':
        return selected ? modal(row.id) : addKey()
      case 'plan':
        return setPlan(!plan)
      case 'reasoning':
        showSummaries(!summaries)
        return notice(
          summaries
            ? 'Thinking summaries hidden.'
            : 'Showing public summaries when the model provides them.'
        )
      case 'ide-context':
        return share(!shareFile)
      case 'persistent':
      case 'goal':
        return setGoal(!goal)
      case 'permissions':
        return choosePermission(accessMode === 'edit' ? 'read' : 'edit')
      case 'model':
        return modal('model')
      case 'review':
        choosePermission('read')
        return replace(
          'Review my uncommitted changes for bugs and regressions. Report findings with file and line references. '
        )
      case 'init':
        return replace(
          'Inspect this project and draft a concise AGENTS.md with its build, test and contribution instructions. '
        )
      default:
        command(row.id)
    }
  }
  useEffect(() => {
    const el = scroll.current
    if (!el) return
    const obs = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    obs.observe(el.firstElementChild)
    return () => obs.disconnect()
  }, [home])
  const inline = running && !request && last?.status === 'inProgress' && last.operation !== 'connect'
  const messageGroups = useMemo(() => {
    const speaker = (item) =>
      item?.type === 'userMessage' ? 'user' : item?.type === 'agentMessage' ? 'bot' : null
    const groups = new Map()
    if (!bot) return groups
    rows.forEach((item, index) => {
      const current = speaker(item)
      if (!current) return
      groups.set(item.id, {
        first: speaker(rows[index - 1]) !== current,
        last: speaker(rows[index + 1]) !== current,
      })
    })
    return groups
  }, [rows, bot])
  async function resolve(allow) {
    try {
      await call('respond', request.id, allow)
      dispatch({ method: 'approval/resolved', params: { threadId: active.id, requestId: request.id } })
    } catch (e) {
      notice(e.message, true)
    }
  }
  function renderRow(item) {
    if (item.type === 'activity') {
      const open = expanded.has(item.id)
      return (
        <ActivityGroup
          key={'activity-' + item.id}
          group={item}
          bot={!!bot}
          open={open}
          toggle={() => setActivity(item.id, !open)}
        >
          {open && groupItems(item.steps, grouped).map(renderRow)}
        </ActivityGroup>
      )
    }
    if (item.type === 'result')
      return (
        <ToolResult
          key={'result-' + item.id}
          item={item.item}
          command={messageCommand}
          image={session.preview?.itemId === item.id ? session.preview.image : null}
        />
      )
    return item.type === 'exploration' ? (
      <details
        className="action exploration"
        key={'explore-' + item.id}
        open={level === 'detailed' || undefined}
      >
        <summary>
          <FolderSearch aria-hidden="true" />
          <span>
            {Object.entries(item.counts)
              .map(
                ([kind, count]) => count + ' ' + kind + (count === 1 ? '' : kind === 'search' ? 'es' : 's')
              )
              .join(' · ')}
          </span>
          <ChevronDown aria-hidden="true" />
        </summary>
        <div className="activitySteps">{item.steps.map(renderRow)}</div>
      </details>
    ) : item.type === 'userMessage' ? (
      <Prompt
        key={item.id}
        item={item}
        bot={!!bot}
        group={messageGroups.get(item.id) || { first: true, last: true }}
        botActions={
          bot && (
            <MessageReactions
              item={item}
              chatId={active?.id}
              notice={notice}
              text={item.text || ''}
            />
          )
        }
        renderTagIcon={(tag) => <TagIcon tag={tag} />}
        command={messageCommand}
        reuse={reuseMessage}
        allowFork={!running}
        allowUndo={!running && !project.noFolder}
      />
    ) : (
      <Message
        key={item.id}
        reply={interim.has(item.id) ? undefined : draftReply}
        item={item}
        detailed={level === 'detailed'}
        bot={bot}
        group={messageGroups.get(item.id) || { first: true, last: true }}
        threadId={active?.id}
        notice={notice}
        canUndo={!running && !project.noFolder && item.turn?.id === last?.turn?.id}
        interim={interim.has(item.id)}
        check={updates && item.check}
        thinking={thinking && item === last ? session : null}
        activity={inline && item === last ? session : null}
        approval={!!request && item === last && item.live}
        command={messageCommand}
      />
    )
  }
  const handoff = active?.handoff || session.handoff
  const handoffModel = handoff && models.find((model) => model.id === handoff.to)
  const chat = (
    <div
      className={'chat ' + (home ? 'home' : 'conversation') + (bot ? ' botChat' : '')}
      data-limitless-phase={limitlessPhase || undefined}
      data-limitless-direction={limitlessDirection || undefined}
    >
      {home ? (
        <div className="welcome">
          {bot && !warning && (!showLimitless || limitlessPhase === 'settle') ? (
            <BotAvatar value={bot.appearance} introduction size={144} />
          ) : (
            <WelcomeMark
              idle={prefs.motion !== false && !draft}
              warning={warning}
              onWarningEnd={showWarning}
              limitless={limitless}
              limitlessVisible={showLimitless}
              limitlessStart={limitlessStart}
            />
          )}
          {greetingKey !== null && !bot && (
            <h1>
              <Greeting key={greetingKey} idle={!draft} />
            </h1>
          )}
          {bot?.instructions && <p className="agentJob">{bot.instructions}</p>}
        </div>
      ) : (
        <div
          className={'scroll messages' + (bot ? ' botMessages' : '')}
          tabIndex={0}
          onKeyDown={(e) => {
            if (
              e.target !== e.currentTarget ||
              !['d', 'u'].includes(e.key) ||
              e.metaKey ||
              e.ctrlKey ||
              e.altKey
            )
              return
            e.preventDefault()
            e.currentTarget.scrollBy(0, e.currentTarget.clientHeight * (e.key === 'd' ? 0.5 : -0.5))
          }}
          onClick={(e) => {
            if (e.target.matches('.imageStrip img,.previewImage')) command('media', e.target.src)
          }}
          ref={scroll}
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
            if (el.scrollTop < 60 && !stick.current && first) earlier()
          }}
        >
          {bot && (
            <div className="botPresence">
              <div className="botPresenceFace">
                <BotAvatar value={bot.appearance} size={44} {...botPortrait(session)} />
              </div>
              <strong className="botNameGlass">{bot.name}</strong>
            </div>
          )}
          <div className="measure">
            {handoff && (
              <div className="handoffNote" role="status">
                Moved to {modelLabel(handoffModel?.model || handoff.to)} at{' '}
                {Math.round(handoff.used / 1000)}K tokens to keep going.
              </div>
            )}
            {concise && (
              <button
                className="link"
                onClick={() => {
                  hideTools(false)
                }}
              >
                Show completed tools
              </button>
            )}
            {historyLoading && (
              <div className="waiting">
                <Spinner />
                Opening chat…
              </div>
            )}
            {first > 0 && (
              <button className="link" onClick={earlier}>
                Show earlier activity · {first}
              </button>
            )}
            <CodeActions.Provider value={predict.codeActions}>{rows.map(renderRow)}</CodeActions.Provider>
            <TemporaryExchange chat={temporary} />
            {pending && !session.busy &&
              (bot ? (
                <div
                  className="userBlock botUserMessage messageGroupStart messageGroupEnd"
                  data-group-last="true"
                >
                  <div className="userMsg botUserBubble">{pending}</div>
                </div>
              ) : (
                <div className="userMsg">{pending}</div>
              ))}
            {session.error &&
              (/^(Step|Action) limit reached\./.test(session.error) &&
              !active?.memoryOff &&
              !active?.parent ? (
                <div className="stepResume">
                  <span>
                    The previous turn reached its limit. You can now continue without a step limit. Paid
                    calls still use credit.
                  </span>
                  <button
                    className="button"
                    disabled={running || !!draft.trim() || shell}
                    onClick={() => {
                      const recent = session.items.slice(
                        session.items.findLastIndex((i) => i.type === 'userMessage') + 1
                      )
                      const actions = recent
                        .filter(
                          (i) =>
                            i.status === 'completed' &&
                            ['browser', 'computer'].includes(i.operation || i.type)
                        )
                        .map(
                          (i) =>
                            (i.title || i.command)?.match(/^(browser|computer) [a-zA-Z]+\b/)?.[0] ||
                            i.operation
                        )
                        .filter(Boolean)
                      const summary = actions.length
                        ? ' Completed actions in order: ' + actions.slice(-48).join(', ') + '.'
                        : ''
                      const start = actions.some((a) => a.startsWith('computer '))
                        ? 'Use computer use to continue'
                        : actions.length
                          ? 'Use the browser to continue'
                          : 'Continue'
                      setDraft(
                        start +
                          ' the previous task from where it stopped.' +
                          summary +
                          ' Check the current state before acting. Do not repeat completed changes. Ask me if the prior state is unclear.'
                      )
                      textarea.current?.focus()
                    }}
                  >
                    Draft continuation
                  </button>
                </div>
              ) : /unclear tool request|printed a command as plain text|invalid structured reply|invalid or duplicate tool request/i.test(
                  session.error
                ) ? (
                <div className="stepResume">
                  <span>{session.error} For a written answer, retry with tools disabled.</span>
                  <button
                    className="button"
                    disabled={running || !!draft.trim() || shell}
                    onClick={() => {
                      const previous = session.items.findLast((i) => i.type === 'userMessage')?.text
                      if (!previous) return notice('Enter your question starting with Text only:')
                      setDraft('Text only: ' + previous.replace(/^text only:\s*/i, ''))
                      textarea.current?.focus()
                    }}
                  >
                    Draft text-only retry
                  </button>
                </div>
              ) : (
                <div className="error">{session.error}</div>
              ))}
            {session.interrupted && <small>Stopped</small>}
            {session.compacting ? (
              <span className="row activity" role="status">
                <Spinner /> Compacting context…
              </span>
            ) : (
              running &&
                !request &&
                !thinking &&
                (!inline || !!bot) &&
                (bot && session.busy ? (
                  <div
                    className="botTypingRow messageGroupStart messageGroupEnd"
                    role="status"
                    aria-label={bot.name + ' is typing'}
                  >
                    <BotAvatar value={bot.appearance} size={28} {...botPortrait(session)} />
                    <div className="botTypingBubble">
                      <span className="typingDots" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                    </div>
                  </div>
                ) : (
                  <Activity session={session} />
                ))
            )}
          </div>
        </div>
      )}
      {project ? (
        <div className="measure bottom">
          <Pending
            session={session}
            id={active?.id}
            hasDraft={!!(draft || refs.length || images.length || tags.length)}
            restore={restore}
            notice={notice}
          />
          {selected && (selected.needsSync || locked === selected.id) && !shell && !running && (
            <div className="row activity" role="status">
              <span className="grow">
                {terminalModel && !grant
                  ? 'This model is also available from your terminal.'
                  : selected.needsSync
                    ? 'Reconnect to use this Studio session.'
                    : 'This saved key is locked.'}
              </span>
              {terminalModel && !grant && (
                <button
                  className="button"
                  type="button"
                  onClick={() => {
                    model(terminalModel.id)
                    chooseModel(terminalModel.id)
                    setLocked(null)
                    textarea.current?.focus()
                  }}
                >
                  Use OpenKey CLI
                </button>
              )}
              {selected.needsSync ? (
                <button className="button" type="button" onClick={() => addKey(account.needsSignIn)}>
                  Reconnect
                </button>
              ) : (
                <button className="button" type="button" onClick={unlockModel} disabled={unlocking}>
                  {unlocking ? 'Unlocking…' : 'Unlock model'}
                </button>
              )}
            </div>
          )}
          {appLink && (
            <AppLink
              key={appLink.name}
              name={appLink.name}
              account={appLink.account}
              saved={appLink.saved}
              close={() => linkApp(null)}
              done={(row) => {
                if (draft === appLink.request) setDraft('')
                addTag({ kind: 'connection', id: row.id, provider: row.provider, name: row.name })
                linkApp(null)
                notice(
                  row.name +
                    ' connected' +
                    (row.account ? ' as @' + row.account : '') +
                    ' · Ready for your next message'
                )
                textarea.current?.focus()
              }}
            />
          )}
          {request && <Approval key={request.id} request={request} resolve={resolve} />}
          {active?.goal && (
            <div className="row activity">
              <span className="grow">
                {active?.goal.status} · {active?.goal.objective}
              </span>
              <button onClick={() => command(active?.goal.status === 'paused' ? 'resume' : 'pause')}>
                {active?.goal.status === 'paused' ? 'Resume' : 'Pause'}
              </button>
              <button onClick={() => command('clear')}>Clear</button>
            </div>
          )}
          <div
            className="composer"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              if (e.dataTransfer.files.length) {
                e.preventDefault()
                const items = Array.from(e.dataTransfer.files)
                if (items.every((file) => file.type.startsWith('image/'))) attachImages(items)
                else attachText(items)
              }
            }}
          >
            {!home && warning && (
              <WelcomeMark idle={false} warning={warning} onWarningEnd={showWarning} transient />
            )}
            <input
              hidden
              type="file"
              multiple
              aria-label="Choose text files"
              ref={textPicker}
              onChange={(e) => {
                attachText(Array.from(e.target.files))
                e.target.value = ''
              }}
            />
            <input
              hidden
              ref={input}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                attachImages(e.target.files)
                e.target.value = ''
              }}
            />
            {!!images.length && (
              <div className="row imageStrip">
                {images.map((img, i) => (
                  <div key={i} className="editablePhoto">
                    <button title="Edit image" onClick={() => editPhoto({ image: img, index: i })}>
                      <img alt={'Attachment ' + (i + 1)} src={imageUrl(img)} />
                    </button>
                    <button
                      className="removePhoto"
                      title="Remove image"
                      aria-label="Remove image"
                      onClick={() => addImages(images.filter((_, j) => i !== j))}
                    >
                      <X />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {match && (
              <Palette
                match={match}
                choose={choose}
                project={project.id}
                noFolder={project.noFolder}
                commands={available}
                models={shell ? [] : options}
                chats={
                  shell
                    ? []
                    : chats.filter((c) => c.project === project.id && !c.archived && c.id !== active?.id)
                }
                textarea={textarea}
                onClose={() => popup(null)}
              />
            )}
            {(autoEdit || shareFile || shell || plan || goal || refs.length > 0) && (
              <div className="row chips">
                {autoEdit && (
                  <button className="modeChip" onClick={() => allow(false)}>
                    Edits allowed · Next reply <X />
                  </button>
                )}
                {shareFile && (
                  <button className="modeChip" onClick={() => share(false)}>
                    <FileCode2 />
                    {inspected || 'Open a file in the inspector'}
                    <X />
                  </button>
                )}
                {shell && (
                  <button className="modeChip" onClick={() => setShell(false)}>
                    <Terminal />
                    Shell command · runs locally <X />
                  </button>
                )}
                {plan && (
                  <button className="modeChip" onClick={() => setPlan(false)}>
                    Plan only <X />
                  </button>
                )}
                {goal && (
                  <button className="modeChip" onClick={() => setGoal(false)}>
                    Goal <X />
                  </button>
                )}
                {refs.map((f) => (
                  <button key={f} onClick={() => addRefs(refs.filter((v) => v !== f))}>
                    <FileCode2 />
                    {f}
                    <X />
                  </button>
                ))}
              </div>
            )}
            {composerTags.length > 0 && (
              <div className="row selectedTags" aria-label="Selected plugins and tools">
                {composerTags.map((tag) => (
                  <button
                    type="button"
                    key={tag.kind + tag.id}
                    aria-label={'Remove ' + tagLabel(tag)}
                    onClick={() => setTagSelection(tags.filter((item) => item !== tag))}
                  >
                    <TagIcon tag={tag} />
                    <span>{tagLabel(tag)}</span>
                    <X />
                  </button>
                ))}
              </div>
            )}
            {foldPaste && draft && (
              <div className="row pastePreview">
                <FileCode2 />
                <span className="grow">
                  {draft.split('\n').length} lines · {draft.length.toLocaleString()} characters
                </span>
                <button
                  onClick={() => {
                    collapse(false)
                    textarea.current?.focus()
                  }}
                >
                  Expand
                </button>
              </div>
            )}
            <div className="predictField">
              {predict.ghost}
              <textarea
                style={
                  foldPaste && draft
                    ? { maxHeight: 36, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }
                    : undefined
                }
                rows={2}
                autoFocus
                ref={textarea}
                placeholder={
                  predict.hint
                    ? ''
                    : shell
                      ? fullAccess
                        ? 'Enter a command to run immediately…'
                        : 'Enter a command to review and run…'
                      : bot
                        ? 'Message ' + bot.name
                        : home
                          ? 'Ask anything, @ for plugins and context, / for commands'
                        : steerOnEnter
                          ? 'Steer the current reply…'
                          : running
                            ? 'Queue a follow-up…'
                            : 'Ask a follow-up…'
                }
                onPaste={(e) => {
                  if (e.clipboardData.files.length) {
                    e.preventDefault()
                    attachImages(e.clipboardData.files)
                  } else {
                    const text = e.clipboardData.getData('text/plain')
                    const linked = !temporary.enabled && promptFromURL(text.trim())
                    if (linked && !shell) {
                      e.preventDefault()
                      command('prompt-preview', linked)
                      return
                    }
                    collapse(
                      prefs.collapsePaste && !shell && (text.length > 500 || text.split('\n').length > 8)
                    )
                  }
                }}
                aria-label="Message"
                dir={shell ? 'ltr' : markdownProseDirection(draft)}
                aria-expanded={!!match}
                aria-controls={match ? 'choices' : undefined}
                aria-autocomplete={predict.hint ? 'inline' : 'list'}
                onSelect={predict.select}
                onCompositionStart={predict.dismiss}
                value={draft}
                readOnly={changing}
                onChange={(e) => {
                  historyIndex.current = -1
                  if (e.nativeEvent.inputType !== 'insertFromPaste') collapse(false)
                  if (temporary.enabled) {
                    setDraft(e.target.value)
                    return
                  }
                  predict.edit(e)
                  const scoring = preemptive.scoreEdit(e)
                  setDraft(e.target.value)
                  if (scoring !== 'local') prepareOpenKey(scoring ? undefined : e.target.value)
                  popup(trigger(e.target.value, e.target.selectionStart, shell, project.noFolder))
                }}
                onClick={(e) =>
                  !temporary.enabled && popup(trigger(e.target.value, e.target.selectionStart, shell, project.noFolder))
                }
                onBlur={() => {
                  if (draft) predict.dismiss()
                  popup(null)
                }}
                onKeyDown={(e) => {
                  if (e.defaultPrevented || e.nativeEvent.isComposing) return
                  if (!temporary.enabled && predict.key(e)) return
                  if (!match && !shell && !changing) {
                    const el = e.currentTarget
                    const replacement = markdownEdit(draft, el.selectionStart, el.selectionEnd, e)
                    if (replacement) {
                      e.preventDefault()
                      const { from, to, text, anchor, focus } = replacement
                      el.setSelectionRange(from, to)
                      if (!document.execCommand(text ? 'insertText' : 'delete', false, text))
                        setDraft(draft.slice(0, from) + text + draft.slice(to))
                      el.setSelectionRange(anchor, focus)
                      return
                    }
                  }
                  if (e.metaKey && e.shiftKey && e.code === 'KeyK') {
                    e.preventDefault()
                    const t = e.currentTarget
                    const start = draft.slice(0, t.selectionStart).lastIndexOf('\n') + 1
                    const end = draft.indexOf('\n', t.selectionEnd)
                    setDraft(draft.slice(0, start) + draft.slice(end < 0 ? draft.length : end + 1))
                    requestAnimationFrame(() => t.setSelectionRange(start, start))
                    return
                  }
                  if (!match && e.key === 'F2' && options.length) {
                    e.preventDefault()
                    const picks = options.some((o) => favorites.includes(o.id))
                      ? options.filter((o) => favorites.includes(o.id))
                      : options
                    const i = picks.findIndex((o) => o.id === selected?.id)
                    const next =
                      picks[i < 0 ? 0 : (i + (e.shiftKey ? -1 : 1) + picks.length) % picks.length]
                    model(next.id)
                    chooseModel(next.id)
                    return
                  }
                  if (!match && e.ctrlKey && e.key === 't' && allowedEfforts.length) {
                    e.preventDefault()
                    setEffort(allowedEfforts[(allowedEfforts.indexOf(effort) + 1) % allowedEfforts.length])
                    return
                  }
                  if (
                    !match &&
                    !e.metaKey &&
                    !e.shiftKey &&
                    !temporary.enabled &&
                    ['ArrowUp', 'ArrowDown'].includes(e.key) &&
                    ((e.key === 'ArrowUp' && e.currentTarget.selectionStart === 0) ||
                      (e.key === 'ArrowDown' &&
                        historyIndex.current >= 0 &&
                        e.currentTarget.selectionEnd === draft.length))
                  ) {
                    const messages = session.items.filter((i) => i.type === 'userMessage').reverse()
                    if (messages.length) {
                      if (historyIndex.current < 0) original.current = draft
                      historyIndex.current = Math.min(
                        messages.length - 1,
                        Math.max(-1, historyIndex.current + (e.key === 'ArrowUp' ? 1 : -1))
                      )
                      setDraft(messages[historyIndex.current]?.text ?? original.current)
                      e.preventDefault()
                      requestAnimationFrame(() => {
                        const el = textarea.current
                        if (el) {
                          const pos = e.key === 'ArrowUp' ? 0 : el.value.length
                          el.setSelectionRange(pos, pos)
                        }
                      })
                      return
                    }
                  }
                  if (
                    match?.global &&
                    !e.metaKey &&
                    !e.ctrlKey &&
                    (e.key.length === 1 || e.key === 'Backspace')
                  ) {
                    e.preventDefault()
                    popup({
                      ...match,
                      query: e.key === 'Backspace' ? match.query.slice(0, -1) : match.query + e.key,
                    })
                    return
                  }
                  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) popup(null)
                  if (match && match.char !== '#' && e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    return
                  }
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    if (
                      !(e.metaKey || e.ctrlKey) &&
                      (prefs.sendKey === 'command' ||
                        (prefs.sendKey === 'multiline' && draft.includes('\n')))
                    )
                      return
                    e.preventDefault()
                    submit(
                      prefs.sendKey === 'command' || (prefs.sendKey === 'multiline' && draft.includes('\n'))
                        ? undefined
                        : e
                    )
                  }
                }}
              />
            </div>
            {predict.rewrite}
            {predict.suggestFiles &&
              !blocked &&
              !predict.open &&
              !bot &&
              project &&
              !project.noFolder &&
              draft.length >= 5 &&
              draft.length <= 400 &&
              refs.length < 30 && (
                <SuggestedFiles
                  key={JSON.stringify([project.id, active?.id, draft])}
                  project={project.id}
                  {...{ draft, refs, addRefs, textarea }}
                />
              )}
            <div className="row toolbar">
              <div className="relative pluginMenuAnchor">
                <Icon title="Add context" onClick={() => toggle(!menu)}>
                  <Plus />
                </Icon>
                <PluginMenu
                  ref={pluginMenu}
                  tags={tags}
                  setTags={setTagSelection}
                  manage={() => go('Plugins')}
                  showButton={false}
                />
                {menu && (
                  <>
                    <div className="dismiss" onClick={() => toggle(false)} />
                    <div className="menu">
                      {!project.noFolder && (
                        <button
                          onClick={() => {
                            toggle(false)
                            attach()
                          }}
                        >
                          <Paperclip />
                          Reference files
                        </button>
                      )}
                      {!shell && (
                        <button
                          onClick={() => {
                            toggle(false)
                            textPicker.current.click()
                          }}
                        >
                          <FileCode2 />
                          Add text files
                        </button>
                      )}
                      <button
                        onClick={() => {
                          toggle(false)
                          input.current.click()
                        }}
                      >
                        <ImagePlus />
                        Attach images
                      </button>
                      <button onClick={screenClip}>
                        <ScanLine />
                        Screenshot
                      </button>
                      <button
                        onClick={() => {
                          toggle(false)
                          command('compare')
                        }}
                      >
                        <GitBranch />
                        Compare Models
                      </button>
                      {!project.noFolder && (
                        <button
                          onClick={() => {
                            toggle(false)
                            command('automations')
                          }}
                        >
                          <ListPlus />
                          Automations
                        </button>
                      )}
                      <button
                        onClick={() => {
                          toggle(false)
                          command('provider')
                        }}
                      >
                        <Plug />
                        Connect model
                      </button>
                      {!project.noFolder && (
                        <button
                          onClick={() => {
                            toggle(false)
                            setShell(!shell)
                          }}
                        >
                          <Terminal />
                          {shell ? 'Write message' : 'Run shell command'}
                        </button>
                      )}
                      {builtins.map((b) => (
                        <button
                          key={b.id}
                          onClick={() => {
                            toggle(false)
                            addTag(b)
                            textarea.current.focus()
                          }}
                        >
                          {b.id === 'browser' ? <Globe /> : <Monitor />}
                          {b.name}
                        </button>
                      ))}
                      <button
                        onClick={() => {
                          toggle(false)
                          pluginMenu.current.open()
                        }}
                      >
                        <Plug />
                        Plugins
                      </button>
                    </div>
                  </>
                )}
              </div>
              {predict.button}
              <span className="grow" />
              {modelOptions.length ? (
                <ModelControl
                  value={selected?.id || ''}
                  label={autoLabel}
                  mode={
                    manualModelMode
                      ? ''
                      : modelId === 'studio:auto'
                        ? 'auto'
                        : limitless || active?.handoff?.to === selected?.id
                          ? 'limitless'
                          : ''
                  }
                  chooseMode={selectModelMode}
                  limitlessDisabled={!limitlessTarget}
                  limitlessHint="Limitless needs an abliterated model"
                  choose={(v) => {
                    if (v === 'add') return addKey(account.needsSignIn)
                    if (v === 'market') return browse()
                    if (v === 'provider') return command('provider')
                    setManualModelMode(true)
                    setLimitless(false)
                    model(v)
                    chooseModel(v)
                  }}
                  options={modelOptions}
                  effort={
                    !shell && selected && allowedEfforts.length
                      ? {
                          levels: allowedEfforts,
                          value: effort,
                          change: setEffort,
                          model: selected,
                          fast,
                          setFast,
                          canFast: supportsPriority(selected),
                          ultrafast,
                          setUltrafast,
                          canUltrafast: selected?.ultrafast === true,
                        }
                      : undefined
                  }
                />
              ) : (
                <>
                  <Icon title="Get more models" onClick={browse}>
                    <Store />
                  </Icon>
                  {account.connected ? (
                    <button className="modelAdd" onClick={connectModels}>
                      <Plug /> Connect models
                    </button>
                  ) : (
                    <OpenKeyAction account={account} onClick={addKey} />
                  )}
                </>
              )}
              {!shell && (active || selected) && (
                <ContextMeter
                  model={contextModel}
                  {...{ session, active, running, prefs }}
                  fullAccess={fullAccess}
                  limitlessVisible={showLimitless}
                  permission={
                    !shell
                      ? {
                          value: accessMode,
                          disabled: !!(plan || changing),
                          holdDisabled: !!(plan || changing || accessUnavailable),
                          hint:
                            !abliteratedModel
                              ? 'Limitless needs an abliterated model'
                              : accessMode === 'limitless'
                                ? 'Limitless is on'
                                : fullAccess
                                  ? 'Hold the context ring for 2 seconds to enable Limitless'
                                  : 'Hold the context ring for 1.5 seconds to enable Full Access; hold again for Limitless',
                          canLimitless: fullAccess && abliteratedModel && !limitless,
                          choose: choosePermission,
                        }
                      : undefined
                  }
                  status={() => modal('status')}
                  compact={() => modal('compact')}
                  fresh={() => command('new')}
                />
              )}
              {!shell && !suspended && !dialog && !pending && (
                <Dictation
                  key={greetingKey}
                  {...{ textarea, setDraft, notice }}
                  shortcut={prefs.keys?.dictation}
                />
              )}
              {canSteer && draft.trim() && (
                <button
                  type="button"
                  className="followUp"
                  title="Steer current reply"
                  aria-label="Steer current reply"
                  data-default={steerOnEnter}
                  disabled={!!pending || changing}
                  onClick={steer}
                >
                  <CornerUpRight />
                  <span>Steer</span>
                </button>
              )}
              {!temporary.enabled && running && draft.trim() && (
                <button
                  type="button"
                  className="followUp"
                  title="Queue message"
                  aria-label="Queue message"
                  data-default={!steerOnEnter}
                  disabled={!!pending || (!shell && !selected) || changing}
                  onClick={() => submit(null, 'queue')}
                >
                  <ListPlus />
                  <span>Queue</span>
                </button>
              )}
              {running || session.compacting ? (
                <button
                  className="send"
                  title="Stop"
                  disabled={!temporary.busy && (!active || (!!pending && !session.compacting))}
                  onClick={stop}
                >
                  <Square fill="currentColor" />
                </button>
              ) : (
                <button
                  className="send"
                  aria-label="Send message"
                  title={shell || selected || lookupApp ? 'Send message' : 'Connect a model to send'}
                  disabled={
                    !!appLink ||
                    findingApp ||
                    !draft.trim() ||
                    (!shell && !selected && !lookupApp) ||
                    historyLoading ||
                    changing
                  }
                  onClick={submit}
                >
                  <ArrowUp />
                </button>
              )}
            </div>
          </div>
          <div className="row location">
            {bot ? null : project.noFolder ? (
              <button
                title={active ? 'Attach a folder to this chat' : 'Open a project folder'}
                onClick={() => (active ? command('cd', null) : open())}
              >
                <FolderOpen />
                <span>{active ? 'Attach folder' : 'No folder · Open folder'}</span>
              </button>
            ) : home ? (
              <Picker
                label="Project"
                value={project.id}
                change={(value) => (value === 'no-folder' ? command('chat') : switchTo(value))}
                options={[
                  ...projects
                    .filter((p) => !p.noFolder && !p.agent)
                    .map((p) => [p.id, projectName(p.name), <FolderOpen />]),
                  ['no-folder', 'No folder'],
                ]}
              >
                <FolderOpen />
                <span>{projectName(project.name)}</span>
              </Picker>
            ) : (
              <button title="Chat working folder" onClick={() => command('cd')}>
                <Monitor />
                <span>{active?.cwd || 'Local'}</span>
              </button>
            )}
            {fileProject && !shell && selected && (
              <PreloadMenu
                key={threadId}
                enabled={filesOn}
                early={preemptive.early}
                disabled={!canPrepare && !filesOn}
                message={message}
                session={session}
                draft={draft}
                change={async (enable) => {
                  try {
                    setFilesOn(await call('preemptive', 'files', { ...message, enable }))
                  } catch (error) {
                    notice(error.message, true)
                  }
                }}
              />
            )}
            <button
              type="button"
              className="temporaryMode"
              aria-label="Temporary chat"
              aria-pressed={temporary.enabled}
              title={temporary.enabled
                ? 'Temporary · text only. Leave to clear these replies. Your model provider may retain requests.'
                : 'Use temporary chat without saved history or project context'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                popup(null)
                historyIndex.current = -1
                predict.dismiss()
                temporary.toggle()
              }}
            >
              <VenetianMask aria-hidden="true" />
              <span>{temporary.enabled ? 'Temporary' : 'Personalized'}</span>
            </button>
            {branch && (
              <button title="Choose branch" className="branchName" onClick={() => command('branch')}>
                <GitBranch />
                <span>{branch}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="connectProject">
          {!models.length && (
            <div className="row" style={{ marginBottom: 12 }}>
              {account.connected ? (
                <button className="button" onClick={connectModels}>
                  <Plug /> Connect models
                </button>
              ) : (
                <OpenKeyAction account={account} onClick={addKey} />
              )}
              <button className="button" onClick={browse}>
                <Store />
                Get more models
              </button>
            </div>
          )}
          <div className="row">
            <button className="button primary" onClick={open}>
              <FolderOpen />
              Open folder
            </button>
            <button className="button" onClick={() => go('GitHub')}>
              <GitHubIcon />
              Clone repository
            </button>
          </div>
        </div>
      )}
      {dialog === 'help' && <Help close={() => modal('')} />}
      {dialog === 'web' && (
        <WebSearch
          close={() => modal('')}
          go={go}
          choose={(row) => setTagSelection([...tags.filter((t) => t.kind !== 'web'), row])}
        />
      )}
      {dialog === 'jump' && (
        <Jump items={session.items.filter((i) => !i.cold)} jump={jump} close={() => modal('')} />
      )}
      {filesToReview && !shell && (
        <ReviewTextFiles
          files={filesToReview}
          draft={draft}
          setDraft={setDraft}
          close={() => {
            reviewFiles(null)
            textarea.current?.focus()
          }}
        />
      )}
      {editImage && (
        <Markup
          image={editImage.image}
          adding={editImage.index < 0}
          close={() => editPhoto(null)}
          save={saveImage}
        />
      )}
      {dialog === 'compose' && (
        <Modal title="Edit prompt" close={() => modal('')}>
          <textarea
            className="promptEditor"
            autoFocus
            value={draft}
            onChange={(e) => {
              if (temporary.enabled) return setDraft(e.target.value)
              const scoring = preemptive.scoreEdit(e)
              setDraft(e.target.value)
              if (scoring !== 'local') prepareOpenKey(scoring ? undefined : e.target.value)
            }}
            placeholder="Write a message"
          />
          <div className="row footer">
            <small className="grow">{draft.length.toLocaleString()} characters</small>
            <button
              className="button primary"
              onClick={() => {
                modal('')
                textarea.current?.focus()
              }}
            >
              Done
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'presets' && (
        <Presets
          {...{ models, presets, selected, effort, apply }}
          save={savePresets}
          close={() => modal('')}
        />
      )}
      {dialog === 'auto' && (
        <Modal title="Allow direct edits" close={() => modal('')}>
          <p>
            Studio can apply direct file edits without another prompt for the next reply in this project.
            Commands, external tools and other actions still need approval.
          </p>
          <div className="row footer">
            <button
              className="button"
              onClick={() => {
                allow(false)
                modal('')
              }}
            >
              Ask each time
            </button>
            <button
              className="button primary"
              disabled={plan || mode === 'read' || shell}
              onClick={() => {
                allow(true)
                modal('')
              }}
            >
              Allow next reply
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'speed' && (
        <Modal title="Model speed" close={() => modal('')}>
          <p>
            Priority service may cost more or use more credits. Switching models resets speed.
            {accountModel
              ? selected.priority
                ? ' This model supports Codex Fast. Standard speed is used unless you enable it.'
                : ' This ChatGPT model does not offer Fast.'
              : ' The selected endpoint may decline or ignore a priority request.'}
          </p>
          <div className="row footer">
            <button
              className="button"
              onClick={() => {
                setFast(false)
                setUltrafast(false)
                modal('')
              }}
            >
              Default
            </button>
            <button
              className="button primary"
              disabled={!supportsPriority(selected)}
              onClick={() => {
                setFast(true)
                setUltrafast(false)
                modal('')
              }}
            >
              Use priority
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'stashes' && (
        <Modal title="Saved drafts" close={() => modal('')}>
          {!stashed.length && <div className="empty">Use /stash to set a draft aside in this chat.</div>}
          {stashed.map((row, i) => (
            <div key={i} className="row entry">
              <button
                className="grow left"
                onClick={() => {
                  if (draft.trim() || images.length || tags.length || refs.length)
                    return notice('Clear your draft first.')
                  restore(row)
                  stash(stashed.filter((_, j) => j !== i))
                  modal('')
                }}
              >
                {row.text || 'Attachments'}
                <small>
                  {row.refs.length} files · {row.images.length} images
                </small>
              </button>
              <Icon title="Delete draft" onClick={() => stash(stashed.filter((_, j) => j !== i))}>
                <X />
              </Icon>
            </div>
          ))}
        </Modal>
      )}
      {dialog === 'effort' && (
        <Modal title="Reasoning Effort" close={() => modal('')}>
          {selected?.id === 'studio:auto' && !allowedEfforts.includes(effort) && (
            <p>Your saved effort is unavailable. Choose another level to continue.</p>
          )}
          <p>
            Default uses the model’s normal behavior. Choose an effort level only if the model supports it.
            Higher levels can use more tokens.
          </p>
          {allowedEfforts.map((v) => (
            <button
              key={v}
              className="entry row full"
              onClick={() => {
                setEffort(v)
                modal('')
              }}
            >
              {effortLabel(selected, v)}
              {v === effort && <Check />}
            </button>
          ))}
        </Modal>
      )}
      {['compact', 'btw', 'title'].includes(dialog) && (
        <Consult command={command} id={active.id} model={selected} kind={dialog} close={() => modal('')} />
      )}
      {custom && <TemplateDialog {...custom} project={project.id} close={() => template(null)} />}
      {dialog === 'status' && (
        <Status {...{ session, active, selected, mode: accessMode }} close={() => modal('')} />
      )}
      {dialog === 'feedback' && (
        <Modal title="Feedback" close={() => modal('')}>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              if (await call('feedback', e.target.elements.body.value)) modal('')
            }}
          >
            <textarea name="body" required autoFocus placeholder="What could OpenKey Studio improve?" />
            <div className="row footer">
              <button className="button">Save to file</button>
              <button
                type="button"
                className="button primary"
                onClick={async (e) => {
                  const text = e.currentTarget.form.elements.body.value
                  try {
                    if (text.trim()) await navigator.clipboard.writeText(text)
                    await call('external', 'https://github.com/nishankaler/openkey-studio/issues/new')
                    notice('Review and submit your feedback in the browser.')
                  } catch (e) {
                    notice(e.message, true)
                  }
                }}
              >
                Copy and open GitHub
              </button>
            </div>
          </form>
        </Modal>
      )}
      {['model', 'project'].includes(dialog) && (
        <Modal title={'Choose ' + dialog} close={() => modal('')}>
          {(dialog === 'model' ? options : projects).map((o) => (
            <div className="row" key={o.id}>
              <button
                className="row entry grow left"
                onClick={() => {
                  modal('')
                  if (dialog === 'model') {
                    model(o.id)
                    chooseModel(o.id)
                  } else switchTo(o.id)
                }}
              >
                {dialog === 'model' && <ModelIcon model={o.model} />}
                <span className="grow">
                  {o.label || projectName(o.name)}
                  <small>
                    {o.keyLabel} {o.base}
                  </small>
                  {dialog === 'model' && <SpecLine model={o} />}
                </span>
                {selected?.id === o.id && <Check />}
              </button>
              {dialog === 'model' && (
                <Icon
                  title={favorites.includes(o.id) ? 'Remove favorite' : 'Favorite model'}
                  onClick={() => toggleFavorite(o.id)}
                >
                  <Star fill={favorites.includes(o.id) ? 'currentColor' : 'none'} />
                </Icon>
              )}
            </div>
          ))}
          {dialog === 'model' && (
            <>
              <small>Press F2 to cycle favorites or all connected models.</small>
              <div className="row footer" style={{ flexWrap: 'wrap' }}>
                <button className="button" onClick={browse}>
                  <Store />
                  Get more models
                </button>
                <button className="button" onClick={() => modal('presets')}>
                  Presets
                </button>
                <button
                  className="button"
                  onClick={() => {
                    modal('')
                    command('provider')
                  }}
                >
                  Connect model
                </button>
                <OpenKeyAction
                  account={account}
                  onClick={(reconnect) => {
                    modal('')
                    addKey(reconnect)
                  }}
                />
              </div>
            </>
          )}
          {dialog === 'project' && (
            <button
              className="button"
              onClick={() => {
                modal('')
                open()
              }}
            >
              Open folder
            </button>
          )}
        </Modal>
      )}
    </div>
  )
  return (
    <>
      {chat}
      {predict.side}
    </>
  )
}

function Consult({ id, model, kind, close, command }) {
  const prefs = usePredictPrefs()
  const compact = kind === 'compact',
    title = kind === 'title'
  const [answer, show] = useState(''),
    [busy, set] = useState(false),
    [error, fail] = useState('')
  return (
    <Modal
      title={title ? 'Generate a chat title' : compact ? 'Compact conversation' : 'Side question'}
      close={() => {
        if (busy) call('cancelConsult', id)
        close()
      }}
    >
      {answer ? (
        <>
          <small>
            {compact
              ? 'Summary saved · The last two turns stay in context.'
              : 'This answer stays outside the transcript.'}
          </small>
          <div className="agentMsg">
            <Markdown remarkPlugins={markdownPlugins} components={markdown}>
              {answer}
            </Markdown>
          </div>
          <button className="button" onClick={() => navigator.clipboard.writeText(answer)}>
            <Clipboard />
            Copy
          </button>
        </>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            set(true)
            fail('')
            try {
              const value = await call('consult', id, model.id, kind, e.target.elements.question?.value)
              if (title) {
                await command('title', value)
                close()
              } else show(value)
            } catch (e) {
              fail(e.message)
            } finally {
              set(false)
            }
          }}
        >
          <p>
            {title
              ? 'Use the conversation to replace the current title.'
              : compact
                ? 'Save a summary of earlier messages for future requests. Your full transcript stays on this Mac.'
                : 'Ask about this chat without adding a turn or using tools.'}
          </p>
          {!compact && !title && (
            <textarea
              name="question"
              autoFocus
              required
              placeholder="Ask a quick question…"
              maxLength={10000}
            />
          )}
          <small>
            {compact && prefs.enabled && prefs.compact ? (
              'Summarizes on this Mac. Future requests include the summary.'
            ) : (
              <>
                Uses one request on {model.label} · {model.keyLabel}
              </>
            )}
          </small>
          {error && <p className="error">{error}</p>}
          <div className="row footer">
            <button disabled={busy} className="button primary">
              {busy ? <Spinner /> : title ? 'Generate' : compact ? 'Summarize' : 'Ask'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
