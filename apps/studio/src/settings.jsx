import { preemptiveMode } from '../main/shared/preload.cjs'
import { Experimental, predictTopics } from './predict'
import { ModelInfo } from './model-specs'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  FlaskConical,
  Bell,
  ChevronDown,
  ChevronRight,
  CircleUserRound,
  Cpu,
  FolderCog,
  FolderOpen,
  Gauge,
  HardDrive,
  Info,
  Keyboard,
  MessageCircle,
  MonitorSmartphone,
  MousePointer2,
  PanelLeft,
  Plug,
  RefreshCw,
  Search,
  Settings as Gear,
  Smartphone,
  SquareTerminal,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { version } from '../package.json'
import { Appearance } from './appearance'
import { AccountConnections } from './account-connections'
import { PhoneSettings } from './phone-settings'
import { Keys, openOnWeb } from './keys'
import { ModelIcon } from './model-icon'
import { modelLabel } from '../main/model-label.cjs'
import { compactAt } from '../main/shared/model-specs.cjs'
import { clampHandoffAt, normalizeLimitlessHandoff } from '../main/shared/limitless-handoff.cjs'
import { isAbliteratedModel } from './marketplace/model-access.js'
import { projectName } from './palette.mjs'
import { AllowedApps, AllowedWebsites, ControlStatus } from './services'
import {
  ChatText,
  KeyboardShortcuts,
  PreferenceSwitch,
  preferenceOptions,
  shortcutLabel,
  shortcuts,
  SwitchRow,
  UsagePanel,
  useChatDisplay,
  useStored,
} from './studio'
import { ShellPicker } from './terminal'
import { call, GitHubIcon, Icon, Wordmark, useLoad } from './ui'
import { EngineSettings, BrowserSettings, Choice, Typography, Personalization } from './studio-settings'
import './settings.css'

const groups = [
  [
    'Account',
    [
      {
        id: 'account',
        Glyph: CircleUserRound,
        title: 'Account',
        description: 'Manage your OpenKey account, models and connected accounts.',
        topics: [
          'Profile',
          'Switch account',
          'Sign in',
          'Sign out',
          'Sync models',
          'Connected accounts',
          'Membership',
          'OpenKey wallet',
          'Unlock model',
          'Get more models',
        ],
        keywords:
          'ChatGPT Codex Claude Anthropic Devin CLI balance plan billing top up purchases marketplace',
      },
      {
        id: 'providers',
        Glyph: Cpu,
        title: 'Model providers',
        description: 'Connect a local model or use a provider’s API directly.',
        topics: ['Connect a model', 'Connected models', 'Marketplace'],
        keywords: 'API endpoint base URL keys Anthropic Gemini chat completions responses',
      },
      {
        id: 'usage',
        Glyph: Gauge,
        title: 'Model usage',
        description: 'Review token counts, estimated costs and tool activity.',
        topics: ['Token counts', 'Model prices', 'Your Year in Studio'],
        keywords: 'ChatGPT Codex Claude Devin plan limits spending breakdown rates recap',
      },
    ],
  ],
  [
    'App',
    [
      {
        id: 'general',
        Glyph: Gear,
        title: 'General',
        description: 'Choose how Studio starts, handles pasted text and runs commands.',
        topics: [
          'Default shell',
          'Save command-line client',
          'Keep running in the background',
          'Open at login',
          'Coding engine',
          'OpenCode',
          'Follow-up messages',
          'Send messages with',
          'Keep Mac awake',
          'While bots work',
          'Always while Studio is open',
          'Keep running with the lid closed',
          'Enter',
          'Queue',
          'Steer',
        ],
        keywords: 'workspace preferences terminal zsh bash',
        toggles: ['restore', 'collapsePaste', 'terminalTitle', 'cli'],
      },
      {
        id: 'appearance',
        Glyph: Sun,
        title: 'Appearance',
        description: 'Customize the colors and text in your workspace.',
        topics: [
          'Theme',
          'Background',
          'Chat text',
          'Text rendering',
          'Accent color',
          'Code font',
          'Interface font',
          'Font size',
          'Pointer cursors',
        ],
        keywords: 'light dark system font serif monospace',
        toggles: ['motion', 'hideScroll'],
      },
      {
        id: 'notifications',
        Glyph: Bell,
        title: 'Notifications',
        description: 'Choose which updates you receive on this Mac.',
        topics: ['Replies', 'Approvals', 'Pull requests'],
        keywords: 'alerts reviews',
        toggles: ['notifications'],
      },
      {
        id: 'chat',
        Glyph: MessageCircle,
        title: 'Chat & voice',
        description: 'Customize chat activity, spoken replies and dictation.',
        topics: [
          'Preemptive generation',
          'Tool activity',
          'Progress updates',
          'Group inspections',
          'Show thinking',
          'Speaking rate',
          'Dictation',
        ],
        keywords:
          'experimental drafts steps verbosity compact detailed reasoning read aloud speed speech microphone transcription',
      },
      {
        id: 'performance',
        Glyph: Gauge,
        title: 'Reply performance',
        description: 'Review response timing samples stored in memory on this Mac.',
        topics: ['Sample count', 'Median response time', '95th percentile', 'Clear traces'],
        keywords: 'reply response performance latency timing median percentile p95',
      },
      {
        id: 'experimental',
        Glyph: FlaskConical,
        title: 'Experimental',
        description: 'Try local suggestions and tools on this Mac. Review generated text before using it.',
        topics: [
          'Local AI',
          'Test prediction',
          'Train on this Mac',
          'Personalized next prompts',
          ...predictTopics,
        ],
        keywords:
          'qwen mlx memory speed benchmark autocomplete offline typing training codex claude fine tune',
      },
      {
        id: 'shortcuts',
        Glyph: Keyboard,
        title: 'Keyboard shortcuts',
        description: 'Select a shortcut, then press ⌘ or ⌃ with a key to change it.',
        topics: ['Chat shortcuts', 'Reset shortcuts'],
        keywords:
          'bindings hotkeys keys inbox focus back forward previous message unread presets close reopen',
        toggles: ['keyGrid', 'keyPending'],
      },
      {
        id: 'browser',
        Glyph: MonitorSmartphone,
        title: 'Browser',
        description: 'Choose which sites the built-in browser can open for a chat.',
        topics: ['Browser control', 'Local sites', 'Blocked addresses'],
        keywords: 'block domains web internet permissions',
      },
      {
        id: 'computer',
        Glyph: MousePointer2,
        title: 'Computer use',
        description: 'Manage the macOS permissions Studio uses to control this Mac.',
        topics: ['Accessibility', 'Screen Recording', 'Stop active control turns'],
        keywords: 'screenshots browser mouse keyboard privacy',
      },
      {
        id: 'connections',
        Glyph: Plug,
        title: 'Connections',
        description: 'Manage the apps and tools available in Studio.',
        topics: ['Plugins and connected apps', 'MCP servers', 'GitHub', 'Extensions'],
        keywords: 'integrations ChatGPT Codex Claude Anthropic',
      },
    ],
  ],
  [
    'Workspace',
    [
      {
        id: 'projects',
        Glyph: FolderCog,
        title: 'Projects',
        description: 'Manage local folders and defaults for new chats.',
        topics: ['Project repositories', 'Sidebar views', 'Local projects', 'Git worktrees', 'Automations'],
        keywords: 'filter model effort pin remove folders',
      },
      {
        id: 'instructions',
        Glyph: SquareTerminal,
        title: 'Personalization',
        description: 'Set personal instructions and manage what Studio remembers.',
        topics: ['Local instructions', 'Agents', 'Skills', 'Prompts', 'Memory', 'AGENTS.md'],
        keywords: 'markdown',
      },
      {
        id: 'devices',
        Glyph: MonitorSmartphone,
        title: 'Devices',
        description: 'Connect another device to your workspace.',
        topics: ['Studio Companion', 'Paired Macs'],
        keywords: 'remote browser phone tablet ssh',
      },
      {
        id: 'phone',
        Glyph: Smartphone,
        title: 'Phone',
        description: 'Pair the OpenKey iPhone app over your local network.',
        topics: ['Phone API', 'Pair iPhone', 'Connected devices'],
        keywords: 'iPhone mobile HTTPS QR pairing',
      },
    ],
  ],
  [
    'Data & privacy',
    [
      {
        id: 'data',
        Glyph: HardDrive,
        title: 'Chats & storage',
        description: 'Manage chat history and drafts stored on this Mac.',
        topics: ['Archived chats', 'Import T3 Conversations', 'Chat transcripts'],
        keywords: 'data privacy memory archive context window threshold tokens',
        toggles: ['restoreDrafts', 'autoCompact'],
      },
    ],
  ],
  [
    'Support',
    [
      {
        id: 'about',
        Glyph: Info,
        title: 'About Studio',
        description: 'OpenKey Studio for Mac · Version ' + version,
        topics: ['Studio updates', 'Diagnostics', 'Console and logs', 'Studio guide'],
        keywords: 'support help release logs version',
        toggles: ['performance', 'updateChecks'],
      },
    ],
  ],
]
const sections = groups.flatMap(([, items]) => items)
const compactWindow = matchMedia('(max-width: 699px)')

const accountLinks = sections.filter(({ id }) => ['account', 'providers', 'usage'].includes(id))

export function AccountMenu({ choose }) {
  return (
    <>
      <button className="brandButton" popoverTarget="account-links" aria-label="OpenKey account menu">
        <Wordmark />
        <ChevronDown />
      </button>
      <div id="account-links" className="menu" popover="auto">
        {accountLinks.map(({ id, title, Glyph }) => (
          <button key={id} onClick={() => choose(id)}>
            <Glyph />
            {title}
          </button>
        ))}
      </div>
    </>
  )
}

function searchSettings(terms) {
  const matches = (text) => terms.every((word) => text.toLowerCase().includes(word))
  const results = new Map()
  for (const { id, title, description, keywords, topics, toggles = [] } of sections) {
    if (matches(title)) {
      results.set(id, '')
      continue
    }
    const options = toggles.map((key) => preferenceOptions[key])
    const labels = [...topics, ...options.map(([label]) => label)]
    const index = [title, description, keywords, ...topics, ...options.flat()].join(' ')
    if (matches(index)) results.set(id, labels.find(matches))
  }
  return results
}

export function Settings(props) {
  const { section, setSection, back, blocked, notice } = props
  const { title, description } = sections.find(({ id }) => id === section)
  useEffect(() => {
    call('phone', 'settings-page', section === 'phone').catch(() => {})
    return () => call('phone', 'settings-page', false).catch(() => {})
  }, [section])
  const [query, search] = useState('')
  const [compact, resize] = useState(compactWindow.matches)
  const [collapsed, collapse] = useState(false)
  const [drawer, showDrawer] = useState(false)
  const visible = compact ? drawer : !collapsed
  const field = useRef(null)
  const nav = useRef(null)
  const detail = useRef(null)
  const terms = query.trim().toLowerCase().split(/\s+/)
  const results = searchSettings(terms)
  useEffect(() => {
    function onResize() {
      resize(compactWindow.matches)
      showDrawer(false)
    }
    compactWindow.addEventListener('change', onResize)
    return () => compactWindow.removeEventListener('change', onResize)
  }, [])
  useEffect(() => {
    if (visible && !query) nav.current.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [visible, section, query])
  function toggle() {
    if (visible) search('')
    if (compact) showDrawer(!drawer)
    else collapse(!collapsed)
  }
  function choose(id) {
    setSection(id)
    search('')
    showDrawer(false)
    detail.current.scrollTop = 0
    if (compact || query) requestAnimationFrame(() => detail.current?.focus())
  }
  useEffect(() => {
    if (blocked) return
    function key(e) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.target.closest?.('select:open') ||
        document.querySelector('.veil, dialog[open]')
      )
        return
      if (e.key === 'Escape') {
        if (visible && query) search('')
        else if (drawer) showDrawer(false)
        else back()
      } else if (e.metaKey && (e.key === 'f' || e.key === ',')) {
        if (!visible) toggle()
        requestAnimationFrame(() => field.current?.select())
      } else if (e.metaKey && e.key === 'b') toggle()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  function navigate(e) {
    if (e.isComposing) return
    if (e.key === 'Enter' && e.target === field.current && results.size) {
      e.preventDefault()
      choose(results.keys().next().value)
    }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key) || e.metaKey) return
    const choices = [field.current, ...nav.current.querySelectorAll('[data-section]')]
    const current = choices.indexOf(e.target)
    if (current < 0) return
    e.preventDefault()
    choices[(current + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length].focus()
  }
  const sideButton = (
    <button
      className="icon"
      title="Toggle settings sidebar (⌘B)"
      aria-label="Toggle settings sidebar"
      aria-expanded={visible}
      aria-controls="settings-sidebar"
      onClick={toggle}
    >
      <PanelLeft />
    </button>
  )
  const backButton = (
    <button className="settingsBack" onClick={back}>
      <ArrowLeft /> Back to app
    </button>
  )
  return (
    <div className="settingsView" inert={blocked}>
      {compact && drawer && (
        <button className="settingsShade" onClick={toggle} aria-label="Close settings sidebar" />
      )}
      <aside id="settings-sidebar" hidden={!visible} onKeyDown={navigate}>
        <div className="traffic">{visible && sideButton}</div>
        {visible && (
          <div className="row sidebarBrand">
            <Wordmark />
          </div>
        )}
        {visible && backButton}
        <div className="settingsSearch">
          <Search />
          <input
            ref={field}
            placeholder="Search"
            aria-label="Search settings"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              nav.current.scrollTop = 0
            }}
          />
          {query && (
            <Icon
              title="Clear search"
              onClick={() => {
                search('')
                field.current.focus()
              }}
            >
              <X />
            </Icon>
          )}
        </div>
        <nav className="scroll" ref={nav} aria-label="Settings">
          {!query.trim() && (
            <div className="settingsGroup">
              <h2>Profile</h2>
              <button
                title="Open your purchases on openkey.site"
                onClick={() => openOnWeb('https://openkey.site/console/keys', notice)}
              >
                <span className="settingsMark" aria-hidden="true" /> OpenKey console <ArrowUpRight />
              </button>
            </div>
          )}
          {groups.map(([label, items]) => {
            const choices = items.filter(({ id }) => results.has(id))
            return choices.length ? (
              <div className="settingsGroup" key={label}>
                <h2>{label}</h2>
                {choices.map(({ id, Glyph, title }) => (
                  <button
                    key={id}
                    data-section={id}
                    aria-current={section === id ? 'page' : undefined}
                    onClick={() => choose(id)}
                  >
                    <Glyph />
                    <span>
                      {title}
                      {results.get(id) && <small>{results.get(id)}</small>}
                    </span>
                  </button>
                ))}
              </div>
            ) : null
          })}
          {!results.size && <p role="status">No matching settings</p>}
        </nav>
      </aside>
      <main className="settingsMain" inert={compact && drawer}>
        <div className="settingsBar">
          {!visible && (
            <>
              {sideButton}
              <Wordmark />
              {backButton}
            </>
          )}
        </div>
        <section
          className="settingsDetail scroll"
          aria-labelledby="settings-title"
          ref={detail}
          tabIndex={-1}
        >
          <div className="settingsContent" key={section}>
            <h1 id="settings-title">{title}</h1>
            <p className="settingsDescription" title={description}>
              {description}
            </p>
            <SettingsContent {...props} />
          </div>
        </section>
      </main>
    </div>
  )
}

function Action({ title, hint, onClick, disabled = false, children }) {
  return (
    <button className="row entry full left" onClick={onClick} disabled={disabled}>
      <span className="grow">
        <strong>{title}</strong>
        {hint && <small>{hint}</small>}
      </span>
      {children}
      <ChevronRight />
    </button>
  )
}

function BackgroundSettings({ notice }) {
  const host = useLoad(() => call('hostState'))
  const change = (action) => (on) =>
    call('hostState', action, on)
      .then(host.refresh)
      .catch((e) => notice(e.message, true))
  return (
    <>
      <h3>Background</h3>
      <SwitchRow
        label="Keep running in the background"
        description="Bots and scheduled checks continue after you close the last window. Quitting Studio stops them. Your Mac must stay awake."
        checked={!!host.data?.enabled}
        disabled={!host.data}
        change={change('keep')}
      />
      {host.data?.loginAvailable && (
        <SwitchRow
          label="Open at login"
          description="Start Studio when you sign in to this Mac."
          checked={!!host.data.login}
          change={change('login')}
        />
      )}
    </>
  )
}

function GitHubAccount() {
  const github = useLoad(() => call('github'))
  return (
    <div className="row entry">
      <GitHubIcon />
      <div className="grow">
        <strong>GitHub</strong>
        <small>{github.data || github.error || 'Checking account…'}</small>
      </div>
      {github.data && <span className="good">Connected</span>}
      <Icon title="Refresh GitHub" onClick={github.refresh}>
        <RefreshCw />
      </Icon>
    </div>
  )
}

function ChatSettings({ keys, prefs, setPrefs, modal }) {
  const { grouped, group, level, verbosity, updates, showUpdates, summaries, showSummaries, concise } =
    useChatDisplay()
  const [media, setMedia] = useStored('mediaModels', {})
  const prompter = useLoad(() => call('prompterInstalled'))
  const preemptive = preemptiveMode(prefs.preemptive, prompter.data)
  const providers = keys.filter((key) => key.base && ['chat', 'responses'].includes(key.protocol || 'chat'))
  return (
    <>
      <h3>Conversation</h3>
      <label className="row entry">
        <span className="grow">
          <strong>Reasoning summary</strong>
          <small>For ChatGPT models with reasoning support.</small>
        </span>
        <select
          aria-label="Reasoning summary"
          value={prefs.reasoningSummary || 'auto'}
          onChange={(e) => setPrefs({ ...prefs, reasoningSummary: e.target.value })}
        >
          <option value="auto">Auto</option>
          <option value="concise">Concise</option>
          <option value="detailed">Detailed</option>
          <option value="off">Off</option>
        </select>
      </label>
      <label className="row entry">
        <span className="grow">
          <strong>Tool activity</strong>
          <small>
            Normal groups runs of three or more reads, searches and commands while working. Compact hides
            completed tools. Detailed expands results.
          </small>
        </span>
        <select
          aria-label="Tool activity"
          value={concise ? 'compact' : level === 'detailed' ? 'detailed' : 'normal'}
          onChange={(e) => verbosity(e.target.value)}
        >
          <option value="compact">Compact</option>
          <option value="normal">Normal</option>
          <option value="detailed">Detailed</option>
        </select>
      </label>
      <SwitchRow
        label="Progress updates"
        description="Show messages between tool calls and live results from tests, builds, type checks and linting."
        checked={updates}
        change={showUpdates}
      />
      <SwitchRow
        label="Group inspections"
        description="Group consecutive inspections in the expanded history too, starting with two steps."
        checked={grouped}
        change={group}
      />
      <SwitchRow
        label="Show thinking"
        description="Show public reasoning summaries when the model provides them; private reasoning is never exposed."
        checked={summaries}
        change={showSummaries}
      />
      {prompter.data && (
        <>
          <h3>Experimental</h3>
          <label className="row entry">
            <span className="grow">
              <strong>Preemptive generation</strong>
              <small>
                Studio estimates when you’re ready to send on this Mac and warms the connection.
                Enable Preload files separately to prepare related code and tests.
              </small>
              <small>
                On supported Macs, Auto can prepare short “Proofread:” and “Summarize in one sentence:”
                replies on device in a new No Folder chat. If the reply isn’t ready when you send,
                Auto may use a provider.
              </small>
              <small>
                Cloud generation waits for Send by default. Open Preload on to see the selected files, model
                calls, tokens and estimated cost.
              </small>
            </span>
            <select
              aria-label="Preemptive generation"
              value={preemptive}
              onChange={(e) => setPrefs({ ...prefs, preemptive: e.target.value })}
            >
              <option value="off">Off</option>
              <option value="balanced">Balanced</option>
              <option value="aggressive">Aggressive</option>
            </select>
          </label>
          {preemptive !== 'off' && (
            <SwitchRow
              label="Early cloud replies for short drafts"
              description="Share short single-line drafts, context and eligible excerpts before Send. Balanced waits for a pause and Aggressive starts sooner. Cancelled drafts may still use quota. Longer drafts and all actions wait for Send."
              checked={prefs.earlyCloud === true}
              change={(earlyCloud) => setPrefs({ ...prefs, earlyCloud })}
            />
          )}
        </>
      )}
      <h3>Dictation</h3>
      <p>
        Click the microphone or press{' '}
        <kbd>{shortcutLabel(prefs.keys?.dictation || shortcuts.dictation)}</kbd> to dictate on this Mac.
        Press again to insert, or Escape to cancel. Requires an installed dictation language on macOS 26 or
        later. Use /dictate to record with a provider below.
      </p>
      {providers.length ? (
        providers.map((key) => (
          <label className="row entry" key={key.id}>
            <span className="grow">
              <strong>{key.label || key.base}</strong>
              <small>Transcription model for /dictate</small>
            </span>
            <input
              className="dictationModel"
              aria-label={'Transcription model · ' + (key.label || key.base)}
              placeholder="Model ID"
              value={media[key.id + 'dictation'] || ''}
              onChange={(e) => setMedia({ ...media, [key.id + 'dictation']: e.target.value })}
            />
          </label>
        ))
      ) : (
        <Action
          title="Connect a model"
          hint="Connect a compatible provider to transcribe voice drafts with /dictate."
          onClick={() => modal('provider')}
        />
      )}
    </>
  )
}

function ReplyPerformance() {
  const [summary, setSummary] = useState()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    const stop = window.studio.listen((event) => {
      if (event.method === 'studio/traces') setSummary(event.params)
    })
    call('replyTraces', 'summary')
      .then((value) => active && setSummary(value))
      .catch((failure) => active && setError(failure.message))
    return () => {
      active = false
      stop()
    }
  }, [])
  async function clear() {
    try {
      setSummary(await call('replyTraces', 'clear'))
      setError('')
    } catch (failure) {
      setError(failure.message)
    }
  }
  const spans = summary?.spans || {}
  const rows = [
    ['Acknowledgement', spans.ack],
    ['First assistant text', spans.firstText],
    ['First tool result', spans.firstToolResult],
    ['Final reply', spans.final],
  ]
  const duration = (value) => (Number.isFinite(value) ? `${value} ms` : '—')
  return (
    <>
      <h3>Reply performance</h3>
      <div className="row entry">
        <span className="grow">
          <strong>Sample count</strong>
          <small>Recent turns, stored only in memory on this Mac.</small>
        </span>
        <span>{summary?.sampleCount ?? 0}</span>
      </div>
      {rows.map(([label, span]) => (
        <div className="row entry" key={label}>
          <span className="grow">
            <strong>{label}</strong>
            <small>
              Median {duration(span?.median)} · p95 {duration(span?.p95)}
            </small>
          </span>
          <span>{span?.count ?? 0} samples</span>
        </div>
      ))}
      {error && <p role="status">{error}</p>}
      <button className="button" type="button" onClick={clear} disabled={!summary?.sampleCount}>
        Clear
      </button>
    </>
  )
}

function SettingsContent({
  section,
  modal,
  account,
  keys,
  updateKeys,
  useAccountModel,
  addKey,
  notice,
  browse,
  go,
  prefs,
  setPrefs,
  appearance,
  project,
  org,
  open,
  library,
  forget,
  shell,
  chooseShell,
}) {
  const options = { prefs, set: setPrefs, notice }
  const handoff = normalizeLimitlessHandoff(prefs.limitlessHandoff)
  const handoffModels = (keys || []).filter(
    (key) => key?.id && !key.needsSync && key.disabled !== true && !isAbliteratedModel(key)
  )
  const handoffModel =
    handoff.model === 'auto' || handoffModels.some((key) => key.id === handoff.model)
      ? handoff.model
      : 'auto'
  const toggle = (name) => <PreferenceSwitch name={name} {...options} />
  const action = (id, title, hint, needsProject = false) => {
    const disabled = needsProject && (!project || (needsProject === 'folder' && project.noFolder))
    return (
      <Action
        title={title}
        hint={disabled ? 'Open a project first.' : hint}
        disabled={disabled}
        onClick={() => modal(id)}
      />
    )
  }
  switch (section) {
    case 'account':
      return (
        <Keys {...{ account, keys, updateKeys, addKey, notice, browse, useAccountModel, modal, project }} />
      )
    case 'providers': {
      const direct = keys.filter((key) => key.base && key.protocol !== 'chatgpt')
      return (
        <>
          <h3>Direct connections</h3>
          <Action
            title="Connect a model"
            hint="Use a Chat Completions, Responses, Anthropic Messages or Gemini endpoint."
            onClick={() => modal('provider')}
          />
          {direct.length > 0 && <h3>Connected models</h3>}
          {direct.map((key) => (
            <div className="row entry" key={key.id}>
              <ModelIcon model={key.model} />
              <div className="grow">
                <strong>{modelLabel(key.model)}</strong>
                <small>{key.label}</small>
                <ModelInfo model={key} />
              </div>
              <button className="button" onClick={() => modal('provider')}>
                Manage
              </button>
            </div>
          ))}
          <h3>OpenKey</h3>
          <Action
            title="Get more models"
            hint="Browse the marketplace and compare prices."
            onClick={browse}
          />
        </>
      )
    }
    case 'usage':
      return (
        <>
          <UsagePanel project={project} />
          <h3>Recap</h3>
          {action('wrapped', 'Your Year in Studio', 'See highlights from your chat history.')}
        </>
      )
    case 'general':
      return (
        <>
          <Action
            title="Transfer from other apps"
            hint="Bring projects, connections, chats, instructions and plugins into Studio."
            onClick={() => modal('transfer')}
          />
          <h3>Workspace</h3>
          {toggle('restore')}
          {toggle('collapsePaste')}
          <label className="row entry">
            <span className="grow">
              <strong>Keep Mac awake</strong>
              <small>Choose when Studio prevents system sleep. The display can still turn off.</small>
            </span>
            <select
              aria-label="Keep Mac awake"
              value={prefs.keepAwake || (prefs.awake ? 'agents' : 'off')}
              onChange={(event) => setPrefs({ ...prefs, keepAwake: event.target.value })}
            >
              <option value="off">Off</option>
              <option value="agents">While bots work</option>
              <option value="always">Always while Studio is open</option>
            </select>
          </label>
          <SwitchRow
            label="Keep running with the lid closed"
            description="Requires administrator access and prevents sleep while the lid is closed."
            checked={prefs.lidClosed === true}
            change={async (enabled) => {
              try {
                const status = await call('lidSleep', enabled)
                setPrefs({ ...prefs, lidClosed: status.enabled })
              } catch (error) {
                notice(error.message, true)
              }
            }}
          />
          <BackgroundSettings notice={notice} />
          <EngineSettings {...options} />
          <h3>Terminal</h3>
          <label className="row entry">
            <span className="grow">
              <strong>Default shell</strong>
              <small>Applies to new terminals.</small>
            </span>
            <ShellPicker {...{ shell, chooseShell }} />
          </label>
          {toggle('terminalTitle')}
          {toggle('cli')}
        </>
      )
    case 'phone':
      return <PhoneSettings />
    case 'notifications':
      return (
        <>
          <h3>Delivery</h3>
          {toggle('notifications')}
          <SwitchRow
            label="Notify while using Studio"
            description="Also show alerts when a Studio window is in front."
            checked={!!prefs.alerts?.always}
            disabled={!prefs.notifications}
            change={(always) => setPrefs({ ...prefs, alerts: { ...prefs.alerts, always } })}
          />
          <h3>Activity</h3>
          {[
            ['replies', 'Replies', 'When a reply finishes or stops.'],
            ['approvals', 'Approvals', 'When a chat needs your input.'],
            ['reviews', 'Pull requests', 'When a pull request you’re watching changes.'],
          ].map(([id, label, description]) => (
            <SwitchRow
              key={id}
              {...{ label, description }}
              checked={prefs.alerts?.[id] !== false}
              disabled={!prefs.notifications}
              change={(value) => setPrefs({ ...prefs, alerts: { ...prefs.alerts, [id]: value } })}
            />
          ))}
        </>
      )
    case 'experimental':
      return <Experimental />
    case 'chat':
      return <ChatSettings {...{ keys, prefs, setPrefs, modal }} />
    case 'appearance':
      return (
        <>
          <h3>Colors</h3>
          <Appearance appearance={appearance} />
          <Typography {...options} />
          <h3>Conversation</h3>
          <ChatText {...options} />
          <label className="row entry">
            <span className="grow">Text rendering</span>
            <select
              aria-label="Text rendering"
              value={prefs.render || 'auto'}
              onChange={(e) => setPrefs({ ...prefs, render: e.target.value })}
            >
              <option value="auto">Automatic</option>
              <option value="legibility">Legibility</option>
              <option value="precision">Precision</option>
              <option value="speed">Speed</option>
            </select>
          </label>
          {toggle('motion')}
          {toggle('hideScroll')}
        </>
      )
    case 'shortcuts':
      return (
        <>
          <h3>Chat shortcuts</h3>
          <KeyboardShortcuts {...options} />
          <h3>Keyboard command menu</h3>
          {toggle('keyGrid')}
          {toggle('keyPending')}
        </>
      )
    case 'browser':
      return <BrowserSettings {...options} />
    case 'performance':
      return <ReplyPerformance />
    case 'computer':
      return (
        <>
          <h3>Permissions</h3>
          <label className="row entry">
            <span className="grow">
              <strong>Default permission for new chats</strong>
              <small>Full Access and Limitless need to be turned on by holding the ring once first.</small>
            </span>
            <select
              aria-label="Default permission for new chats"
              value={['read', 'full', 'limitless'].includes(prefs.permissions) ? prefs.permissions : 'edit'}
              onChange={(e) => setPrefs({ ...prefs, permissions: e.target.value })}
            >
              <option value="read">Read Only</option>
              <option value="edit">Default</option>
              <option value="full">Full Access</option>
              <option value="limitless">Limitless (abliterated models only)</option>
            </select>
          </label>
          <label className="row entry">
            <span className="grow">
              <strong>Limitless handoff model</strong>
              <small>Switch models when a Limitless chat reaches its context threshold.</small>
            </span>
            <select
              aria-label="Limitless handoff model"
              value={handoffModel}
              onChange={(e) =>
                setPrefs({
                  ...prefs,
                  limitlessHandoff: { ...handoff, model: e.target.value },
                })
              }
            >
              <option value="auto">Auto (best available)</option>
              {handoffModels.map((key) => (
                <option key={key.id} value={key.id}>
                  {key.label || modelLabel(key.model || key.id)}
                </option>
              ))}
            </select>
          </label>
          <label className="row entry">
            <span className="grow">
              <strong>Limitless handoff threshold</strong>
              <small>{Math.round(handoff.at / 1000)}K tokens</small>
            </span>
            <input
              aria-label="Limitless handoff threshold"
              type="range"
              min="100000"
              max="200000"
              step="1000"
              value={handoff.at}
              onChange={(e) =>
                setPrefs({
                  ...prefs,
                  limitlessHandoff: { ...handoff, at: clampHandoffAt(e.target.value) },
                })
              }
            />
          </label>
          <label className="row entry commandRulesEntry">
            <span className="grow">
              <strong>Allowed command prefixes</strong>
              <small>One prefix per line. Matching commands skip approval in Default mode.</small>
            </span>
            <textarea
              aria-label="Allowed command prefixes"
              value={prefs.commandAllow || ''}
              onChange={(e) => setPrefs({ ...prefs, commandAllow: e.target.value })}
              rows={3}
              spellCheck={false}
            />
          </label>
          <label className="row entry commandRulesEntry">
            <span className="grow">
              <strong>Denied command prefixes</strong>
              <small>One prefix per line. Matching commands are refused in Default mode.</small>
            </span>
            <textarea
              aria-label="Denied command prefixes"
              value={prefs.commandDeny || ''}
              onChange={(e) => setPrefs({ ...prefs, commandDeny: e.target.value })}
              rows={3}
              spellCheck={false}
            />
          </label>
          <button className="button" onClick={() => modal('studio-setup')}>
            Run setup again
          </button>
          <ControlStatus notice={notice} />
          <AllowedApps notice={notice} />
          <AllowedWebsites notice={notice} />
          <h3>Using computer control</h3>
          <div className="row entry">
            <div className="grow">
              <strong>Start a control session</strong>
              <small>
                Type /computer in chat for Mac controls and browsing. Use Default Permissions outside plan
                mode, then allow each app once, for one reply or always.
              </small>
            </div>
          </div>
          <div className="row entry">
            <span className="grow">Stop active control turns</span>
            <kbd>⌃ ⌥ Esc</kbd>
          </div>
        </>
      )
    case 'connections':
      return (
        <>
          <AccountConnections
            openKey={account.connected}
            keys={keys}
            updateKeys={updateKeys}
            onChoose={useAccountModel}
            claudeReady={!!project && !project.noFolder}
            openClaude={() => modal('claude')}
          />
          <h3>Apps and tools</h3>
          <Action
            title="Plugins and connected apps"
            hint="Browse the catalog and connect services."
            onClick={() => go('Plugins')}
          />
          {action('apps', 'Connected apps', 'Review your connected services.')}
          <Action
            title="MCP servers"
            hint="Manage local and remote tool servers."
            onClick={() => go('MCP servers')}
          />
          {action('extensions', 'Extensions', 'Manage local Studio extensions.')}
          <h3>Other accounts</h3>
          <GitHubAccount />
        </>
      )
    case 'projects':
      return (
        <>
          <h3>Workspace</h3>
          <Action
            title="Sidebar views"
            hint="Filter and organize projects and chats."
            onClick={() => org.open({ filters: true })}
          />
          {action(
            'repositories',
            'Project repositories',
            'Manage the repositories for the current project.',
            'folder'
          )}
          {action('worktrees', 'Git worktrees', 'Create or open an isolated working directory.', 'folder')}
          {action('automations', 'Automations', 'Manage scheduled project checks.', 'folder')}
          <div className="row settingsHeading">
            <h3 className="grow">Local projects</h3>
            <button className="button" onClick={open}>
              <FolderOpen /> Open folder
            </button>
          </div>
          {!library.projects.some((p) => !p.noFolder) && (
            <p className="sub">Open a folder to set project defaults.</p>
          )}
          {library.projects
            .filter((p) => !p.noFolder)
            .map((p) => (
              <div className="row entry" key={p.id}>
                <div className="grow">
                  <strong>{projectName(p.name)}</strong>
                  <small>{p.root}</small>
                </div>
                <Icon
                  title={'Project settings · ' + projectName(p.name)}
                  onClick={() => org.open({ project: p })}
                >
                  <FolderCog />
                </Icon>
                <Icon title="Remove project" onClick={() => forget(p.id)}>
                  <Trash2 />
                </Icon>
              </div>
            ))}
        </>
      )
    case 'instructions':
      return (
        <>
          <Personalization {...options} />
          <h3>Personal folders</h3>
          {[
            ['agents', 'Agents', 'Open your personal agent instruction files.'],
            [
              'skills',
              'Skills',
              'Add Markdown files or folders with SKILL.md. Select a skill with $ in chat.',
            ],
            ['prompts', 'Prompts', 'Add Markdown files to insert with / in chat.'],
          ].map(([folder, title, hint]) => (
            <Action
              key={folder}
              {...{ title, hint }}
              onClick={() => call('revealFolder', folder).catch((e) => notice(e.message, true))}
            />
          ))}
        </>
      )
    case 'devices':
      return (
        <>
          <h3>Pairing</h3>
          {action(
            'companion',
            'Studio Companion',
            'Pair a browser, phone or tablet and review its access.'
          )}
          {action('machines', 'Paired Macs', 'Manage remote workspaces on other Macs.')}
        </>
      )
    case 'data':
      return (
        <>
          <h3>Chat history</h3>
          {action('archived', 'Archived chats', 'Review archived conversations across all projects.')}
          {action(
            'import-t3',
            'Import T3 Conversations',
            'Copy selected conversations into the current project.',
            true
          )}
          <h3>Local storage</h3>
          <div className="row entry">
            <div className="grow">
              <strong>Chat transcripts</strong>
              <small>
                Studio stores chat transcripts on this Mac.
                {library.externalChats?.length > 0 &&
                  ' ' +
                    library.externalChats.length +
                    ' older chat references are preserved in workspace.json. Their transcripts were stored externally.'}
              </small>
            </div>
            <span className="muted">
              {library.chats.length} {library.chats.length === 1 ? 'chat' : 'chats'}
            </span>
          </div>
          {toggle('restoreDrafts')}
          {toggle('autoCompact')}
          {prefs.autoCompact && (
            <Choice
              {...options}
              name="compactWhen"
              label="Compact when"
              hint={
                prefs.compactWhen === 'context'
                  ? 'Uses the last measured request for the selected model. Skips unknown windows and keeps the last two turns.'
                  : 'Keep the last two turns and summarize the rest.'
              }
              choices={{ turns: 'After 8 turns', context: 'At ' + compactAt + '% of context' }}
            />
          )}
        </>
      )
    case 'about':
      return (
        <>
          <h3>Updates</h3>
          {toggle('updateChecks')}
          {action('updates', 'Studio updates', 'Check for a new version or install an update.')}
          <h3>Help and support</h3>
          {action('guide', 'Studio guide', 'Browse features, commands and setup instructions.')}
          {action('diagnostics', 'Diagnostics', 'Review system metrics and save a diagnostic report.')}
          {action('console', 'Console and logs', 'Inspect recent events and export logs.')}
          {toggle('performance')}
        </>
      )
  }
}
