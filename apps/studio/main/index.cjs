const {
  app,
  nativeTheme,
  powerMonitor,
  powerSaveBlocker,
  Notification,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  Menu,
  protocol,
  session,
  safeStorage,
} = require('electron')
const { takeConfiguredKey, macLoginKey } = require('./configured-key.cjs')
let configuredKey = takeConfiguredKey(
  process.env,
  app.isPackaged && !process.env.STUDIO_DATA_DIR && process.platform === 'darwin' ? macLoginKey : null
)
if (process.env.STUDIO_DATA_DIR) configuredKey = ''
const path = require('node:path')
const fs = require('node:fs')
const { setTimeout: delay } = require('node:timers/promises')
const { Integrations } = require('./integrations.cjs')
const {
  Library,
  files,
  preview,
  localPath,
  branch,
  branches,
  switchBranch,
  changes,
  diff,
  gh,
  repos,
  clone,
} = require('./library.cjs')

const { Vault } = require('./openkey.cjs')
const { AccountSync, SessionStore } = require('./account-sync.cjs')
let runtimes, claude, gemini, accountSync, chatgpt, chatgptApps, codexCloud, appDirectoryRequest, appDirectoryError
async function refreshChatGPTApps() {
  if (!chatgpt?.account || chatgpt.local) return []
  if (!appDirectoryRequest) {
    appDirectoryRequest = chatgptApps
      .refresh()
      .then(
        (apps) => {
          appDirectoryError = ''
          return apps
        },
        (error) => {
          if (chatgpt.account) appDirectoryError = 'Could not load your ChatGPT apps. Refresh to retry.'
          throw error
        }
      )
      .finally(() => {
        appDirectoryRequest = null
      })
  }
  return appDirectoryRequest
}
const { Agent, unattended } = require('./agent.cjs')
const { Preemptive } = require('./preemptive.cjs')
const { draftLimit } = require('./shared/preload.cjs')
const preemptive = new Preemptive()
const prompterInstalled = fs.existsSync(path.join(__dirname, '../build/prompter.js'))
const { Toolkit } = require('./toolkit.cjs')
const { Connections, providers } = require('./connections.cjs')
const { links } = require('./shared/apps.cjs')
const { countThreadSearchOccurrences, findThreadSearchOccurrences } = require('./shared/threadSearch.mjs')
const { findFiles } = require('./workspace-tools.cjs')
const { computer, checkBrowser } = require('./control.cjs')
const { desktopInvoker, ControlStop } = require('./mac-input.cjs')
const { command } = require('./commands.cjs')
const { Schedules } = require('./schedules.cjs')
const { Models } = require('./models.cjs')
const { modelLabel } = require('./model-label.cjs')
const { profiles, saveProfile } = require('./profiles.cjs')
const { archive, restore } = require('./archive.cjs')
const { Terminals } = require('./runtime.cjs')
const { launchers, approvedCommand, currentAction } = require('./launchers.cjs')
const { Previews } = require('./previews.cjs')
const { Workspace, schemes } = require('./openbot.cjs')
const openBot = new Workspace()
protocol.registerSchemesAsPrivileged([
  ...schemes,
  {
    scheme: 'studio-site',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
])
const previews = new Previews()
const panes = new (require('./preview-pane.cjs').PreviewPanes)()
const { Queue } = require('./queue.cjs')
const { grep, templates, template, markdown } = require('./context.cjs')
const { trees, removeTree, transfer } = require('./workspaces.cjs')
const { Shares, saveBundle, artifact } = require('./outputs.cjs')
const { LocalCommands } = require('./cli.cjs')
let cli, extra
let screenLocked, studioVideo
const { desktop, log } = require('./desktop.cjs')
async function requestComputerAccess(kind, signal) {
  if (!['accessibility', 'screen'].includes(kind)) throw Error('Unknown computer permission.')
  if (process.platform !== 'darwin') return false
  const screen = kind === 'screen'
  const permission = screen ? 'screen' : 'trusted'
  const requested = await computer(
    { action: screen ? 'authorizeScreen' : 'authorize' },
    signal
  )
  if (requested[permission]) return true
  signal?.throwIfAborted()
  await shell.openExternal(
    screen
      ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
      : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
  )
  const deadline = Date.now() + 120000
  while (Date.now() < deadline) {
    await delay(Math.min(2000, deadline - Date.now()), undefined, signal ? { signal } : undefined)
    signal?.throwIfAborted()
    const status = await computer({ action: 'status' }, signal)
    if (status[permission]) return true
  }
  return false
}
const windows = new Set(),
  closed = [],
  owners = new Map(),
  microphones = new Set()
const trusted = (wc) => [...windows].find((w) => !w.isDestroyed() && w.webContents === wc)
function clearWriting() {
  for (const win of windows) preemptive.writing.close(win)
}
const broadcast = (message) => {
  if (message.method === 'keys/updated' || message.method === 'account/status') clearWriting()
  if (message.method === 'keys/updated') openBot.sync()
  for (const win of windows) if (!win.isDestroyed()) win.webContents.send('studio:event', message)
}
openBot.on('agents', (nav) => broadcast({ method: 'openbot/agents', params: nav }))
function setScreenLocked(locked) {
  screenLocked = locked
  predict.locked = locked
  if (locked) {
    phone?.account.cancel()
    phone?.chatGPT?.cancel()
    predict.controller?.abort()
    predict.stop()
  }
  if (locked)
    for (const win of windows) {
      win.preload?.clear()
      preemptive.reset(win)
    }
  for (const win of windows) if (!win.isDestroyed()) win.webContents.send('studio:screen-locked', locked)
}
function projectChanged(project, edits = true, built = false) {
  if (!project) return
  broadcast({ method: 'project/changed', params: { project, built } })
  if (edits && terminals?.changed(project)) return
  previews.changed(project)
  panes.changed(project)
  if (tools?.browsers.windows.size) {
    for (const chat of library.data.chats) {
      if (chat.project !== project) continue
      tools.browsers.changed(chat.id)
    }
  }
}
function reset(id) {
  agent.shellJobs?.close(id)
  shares.stop(id)
  revokeBundles(id)
  tools.browsers.close(id)
  agent.disableFullAccess(id)
  queue.rows.delete(id)
  queue.notify(id)
}
const savedAccess = () => new (require('./saved-access.cjs').SavedAccess)(agent.home)
const savedAccessIds = () => savedAccess().list()
function rememberFullAccess(id, enabled) {
  savedAccess().set(id, enabled)
}
async function service() {
  if (
    !cli.server &&
    (await ask(
      'Start Local commands?',
      'Processes running under your macOS account can list projects and chat names. Requests to use a model or export a conversation require review.',
      'Start'
    ))
  ) {
    await cli.start()
    broadcast({ method: 'service/state', params: { enabled: true } })
  }
}
const { Metrics, capture, totals } = require('./metrics.cjs')
const metrics = new Metrics()
const guests = new (require('./guest.cjs').Guests)(broadcast)
const shares = new Shares()
const bundleShares = new Shares()
const bundleKey = (id, itemId) => id + '/' + itemId
function revokeBundles(id) {
  guests.stop(id)
  for (const key of bundleShares.rows.keys()) if (key.startsWith(id + '/')) bundleShares.stop(key)
}
function bundleItem(turns, itemId) {
  return require('./artifacts.cjs').getBundle(
    turns.flatMap((t) => t.items),
    itemId
  )
}
async function confirmRemove(item) {
  return ask(
    'Remove “' + item.artifact.title + '” from this chat?',
    'This removes this version and revokes its local link. Other versions, conversation text and exported files will remain.',
    'Remove'
  )
}
let settingsWindow
let notifications = {}
let window,
  library,
  integrations,
  vault,
  agent,
  connections,
  gameDev,
  tools,
  models,
  schedules,
  crew,
  sequences,
  scheduleTimer,
  terminals,
  queue,
  phone,
  searchController
let pendingPhonePushArgs
let phonePushImport = Promise.resolve()
function importPhonePushArgs(argv) {
  const key = argv.find((arg) => arg.startsWith('--phone-push-key='))
  const keyId = argv.find((arg) => arg.startsWith('--phone-push-key-id='))
  if (!key && !keyId) return
  if (!phone) {
    pendingPhonePushArgs = argv
    return
  }
  phonePushImport = phonePushImport.then(async () => {
    const show = (type, message) => {
      const owner = window && !window.isDestroyed() ? window : null
      const options = { type, message }
      return owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options)
    }
    try {
      await phone.importPushKey(key?.slice('--phone-push-key='.length), keyId?.slice('--phone-push-key-id='.length))
      await show('info', 'Phone notifications are set up')
    } catch (error) {
      await show('error', error.message || 'Could not set up Phone notifications.')
    }
  })
}
const busy = () =>
  extra?.busy() ||
  projectBusy() ||
  agent?.active.size > 0 ||
  agent?.consults.size > 0 ||
  terminals?.tabs.size > 0
const running = new Set()
let blocker,
  keepAwake = 'off',
  lidSleep,
  lidQuit = false
function applySleepPolicy() {
  if (keepAwake === 'always' || (keepAwake === 'agents' && running.size)) {
    blocker ??= powerSaveBlocker.start('prevent-app-suspension')
  } else if (blocker !== undefined) {
    powerSaveBlocker.stop(blocker)
    blocker = undefined
  }
}
const emit = (msg) => {
  if (msg.method === 'turn/started' || msg.method === 'turn/completed') {
    if (msg.method === 'turn/started') {
      running.add(msg.params.turnId)
    } else running.delete(msg.params.turnId)
    applySleepPolicy()
  }
  metrics.record(msg.method)
  if (
    ((notifications.replies && msg.method === 'turn/completed') ||
      (notifications.approvals && msg.method === 'approval')) &&
    (notifications.always || !window?.isFocused()) &&
    Notification.isSupported()
  ) {
    const note = new Notification({
      title: 'OpenKey Studio',
      body:
        msg.method === 'approval'
          ? 'A chat needs your input.'
          : msg.params.turn.status === 'completed'
            ? 'A reply is ready.'
            : 'A reply stopped.',
    })
    note.on('click', () => {
      if (!window || window.isDestroyed()) return
      window.show()
      window.focus()
      window.webContents.send('studio:event', {
        method: 'navigate',
        params: { threadId: msg.params.threadId },
      })
    })
    note.show()
  }
  if (msg.method === 'turn/completed') {
    const { turn } = msg.params
    // An interrupted reply may already have written files. Pure conversations
    // must leave the user's page, including any unsubmitted form, alone.
    if (turn.items.some((i) => i.type === 'fileChange' || i.checkpoint || i.checkpoints?.length))
      projectChanged(turn.project)
    else if (
      turn.items.some(
        (i) =>
          i.snapshotSkipped ||
          (i.aggregatedOutput?.startsWith('Exit 0') &&
            (i.operation === 'shell' ||
              (i.operation === 'run' && i.command.startsWith('Build or package'))))
      )
    )
      projectChanged(turn.project, false)
    queue?.completed(msg.params)
    schedules?.completed(msg.params)
    watches.fixes?.completed(msg.params)
    sequences?.completed(msg.params)
  }
  if (!msg.method.toLowerCase().includes('delta')) log(msg.method, msg.params?.turn?.error?.message || '')
  companion.event(msg)
  guests.event(msg)
  phone?.event(msg)
  broadcast(msg)
}
const askIn = (owner) => (message, detail, button) => ask(message, detail, button, owner)
async function ask(message, detail, button, owner = window) {
  if (unattended.getStore()) return true
  const { response } = await dialog.showMessageBox(owner, {
    message,
    detail,
    type: 'question',
    buttons: ['Cancel', button],
    defaultId: 0,
    cancelId: 0,
  })
  return response === 1
}
async function directory(title) {
  const { filePaths } = await dialog.showOpenDialog(window, {
    title,
    properties: ['openDirectory', 'createDirectory'],
  })
  return filePaths[0]
}
async function external(raw) {
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password)
    throw Error('Only HTTPS links are supported.')
  return shell.openExternal(url.href)
}
const appSignIns = new Map()
async function connectApp(requestId, open) {
  if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId) || appSignIns.has(requestId))
    throw Error('Invalid sign-in request.')
  const controller = new AbortController()
  appSignIns.set(requestId, controller)
  const parent = window
  const cancel = () => controller.abort()
  parent.once('closed', cancel)
  try {
    const row = await open(controller.signal)
    if (!controller.signal.aborted && !parent.isDestroyed()) parent.focus()
    return row
  } finally {
    parent.removeListener('closed', cancel)
    appSignIns.delete(requestId)
  }
}
const scm = require('./revisions.cjs')
const folderProject = (id) => {
  const project = library.project(id)
  if (project.noFolder) throw Error('Open a project folder to use this tool.')
  return project
}
const root = (id) => folderProject(id).root
function contextRoot(id) {
  const project = library.project(id)
  return project.noFolder ? null : project.root
}
const prChanged = (project, number, message) => {
  const text = message ? 'PR #' + number + ' · ' + message : ''
  broadcast({ method: 'pr/changed', params: { project, number, message: text } })
  if (
    text &&
    notifications.reviews &&
    (notifications.always || !window?.isFocused()) &&
    Notification.isSupported()
  )
    new Notification({ title: 'OpenKey Studio', body: text }).show()
}
const watches = new (require('./pr-watch.cjs').Watches)(root, prChanged)
let background
const companion = new (require('./companion.cjs').Companion)({
  get library() {
    return library
  },
  get agent() {
    return agent
  },
  models: () => models.list(),
  async submit(options) {
    const chat = await queue.send(options)
    emit({ method: 'chat/updated', params: { threadId: chat.id, chat } })
    return chat
  },
  notify: (state) => broadcast({ method: 'companion/state', params: state }),
})
let editorImports, migration
const t3Imports = new (require('./t3-import.cjs').Imports)()
let linkedDraft
const { closeProjectTools, projectToolsBusy, projectTools } = require('./project-tools.cjs')
const { closeProjectDebug, projectDebugBusy, projectDebug } = require('./project-debug.cjs')
const { closeLanguageTools, languageToolsBusy, languageTools } = require('./language-tools.cjs')
const projectBusy = (id) => projectToolsBusy(id) || projectDebugBusy(id) || languageToolsBusy(id)
function projectContext(id) {
  const project = folderProject(id)
  return { project, root: project.root, dir: app.getPath('userData') }
}
const handlers = {
  replyTraces(action) {
    const { traces } = require('./traces.cjs')
    if (action === 'summary') return traces.summary()
    if (action === 'clear') return traces.clear()
    throw Error('Choose a reply trace action.')
  },
  prompterInstalled: () => prompterInstalled,
  async projectReplace(id, action, value) {
    const result = await require('./project-replace.cjs').projectReplace(
      { ...projectContext(id), ask },
      action,
      value
    )
    if (result?.changed) projectChanged(id)
    return result
  },
  codeContext: (id, question) => require('./code-context.cjs').codeContext(projectContext(id), question),
  projectTools: (id, action, value) => projectTools({ ...projectContext(id), ask }, action, value),
  knowledge: (id, action, value) => require('./knowledge.cjs').knowledge(projectContext(id), action, value),
  reviewNotes: (id, action, value) =>
    require('./review-notes.cjs').reviewNotes(projectContext(id), action, value),
  taskBoard: (id, action, value) =>
    require('./task-board.cjs').taskBoard(
      { ...projectContext(id), library, agent, models, queue, ask },
      action,
      value
    ),
  takeLinkedDraft() {
    const text = linkedDraft
    linkedDraft = undefined
    return text
  },
  workflows: (project, action, value) => {
    library.project(project)
    if (action === 'list') return sequences.list(project)
    if (action === 'create') return sequences.create(project, value)
    return sequences.change(project, value, action)
  },
  selectClip: () => require('./screen-clip.cjs').selectClip(),
  chooseAgentConfig: () => directory('Choose a trusted CLI sign-in and configuration folder'),
  resumeOptions: (id) => require('./external-session.cjs').resumeOptions(agent, id),
  installedAgents: () => {
    const downloaded = runtimes.find('claude')
    return { ...(downloaded && { claude: downloaded }), ...require('./cli-provider.cjs').installed() }
  },
  localAgents(refresh) {
    if (process.env.STUDIO_DATA_DIR) return []
    if (refresh && chatgpt.local) chatgpt.scheduleUsage()
    if (refresh && !chatgpt.local) chatgpt.discover()
    return require('./cli-provider.cjs').localAgents()
  },
  devinModels: () => (process.env.STUDIO_DATA_DIR ? [] : require('./cli-provider.cjs').devinModels()),
  externalSession: (options) =>
    require('./external-session.cjs').runExternal(agent, queue, options, ask, openBot),
  async chooseAgent() {
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Choose an ACP executable',
      properties: ['openFile'],
    })
    return filePaths[0]
  },
  popChat(id) {
    const chat = library.chat(id)
    if (chat.archived) throw Error('Restore this chat first.')
    createWindow({ key: require('node:crypto').randomUUID(), current: chat.project, chat: id })
  },
  newWindow(restore = false) {
    if (restore && !closed.length) throw Error('No recently closed window.')
    createWindow(
      restore ? closed.pop() : { key: require('node:crypto').randomUUID(), current: window.view.current }
    )
  },
  microphone() {},
  transcribeLocal(samples) {
    if (!(samples instanceof Int16Array) || !samples.length || samples.length > 181 * 16000)
      throw Error('Record up to three minutes of speech.')
    const binary = path.join(__dirname, '../build/StudioDictation').replace(/\.asar[/]/, '.asar.unpacked/')
    return new Promise((resolve, reject) => {
      const child = require('node:child_process').execFile(
        binary,
        [],
        { timeout: 45000 },
        (error, output) => {
          if (error?.code === 2)
            return reject(
              Error(
                'Enable Dictation in Mac Keyboard settings on macOS 26 or later, or use /dictate with a provider.'
              )
            )
          if (error)
            return reject(Error('Local dictation failed. Try again or use /dictate with a provider.'))
          if (!output.trim()) return reject(Error('No speech detected. Try recording again.'))
          resolve(output.trim())
        }
      )
      // A Mac without the language pack can exit before reading any samples.
      child.stdin.on('error', () => {})
      child.stdin.end(samples)
    })
  },
  async deleteChat(id) {
    const chat = library.chat(id)
    if (agent.active.has(id) || agent.consults.has(id)) throw Error('Finish the current reply first.')
    if (
      !(await ask(
        'Delete this chat permanently?',
        chat.title +
          '\nThe transcript and its edit history will be deleted from this Mac. Independent copies and project files will remain.',
        'Delete'
      ))
    )
      return
    if (agent.active.has(id) || agent.consults.has(id) || library.chat(id) !== chat)
      throw Error('The chat changed.')
    rememberFullAccess(id, false)
    reset(id)
    handlers.clearDraft(id)
    const file = agent.file(id)
    fs.rmSync(file, { force: true })
    agent.engine.forget(id)
    library.data.chats = library.data.chats.filter((c) => c.id !== id)
    for (const other of library.data.chats) if (other.parent === id) delete other.parent
    library.save()
    emit({ method: 'chat/deleted', params: { threadId: id } })
    return library.data
  },
  preferencesWindow() {
    if (settingsWindow && !settingsWindow.isDestroyed()) return settingsWindow.show()
    const prefs = (settingsWindow = new BrowserWindow({
      title: 'Studio preferences',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff',
      width: 520,
      height: 680,
      minWidth: 440,
      minHeight: 440,
      parent: window,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    }))
    prefs.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    prefs.webContents.on('will-navigate', (e) => e.preventDefault())
    prefs.once('ready-to-show', () => prefs.show())
    prefs.once('closed', () => {
      settingsWindow = null
    })
    return prefs.loadFile(path.join(__dirname, '../build/index.html'), { hash: 'workspace-preferences' })
  },
  localCommands: async (enabled) => {
    if (enabled === true) await cli.start()
    else cli.close()
  },
  async saveClient() {
    const { filePath } = await dialog.showSaveDialog(window, { defaultPath: 'openkey-cli.cjs' })
    if (!filePath) return
    fs.writeFileSync(filePath, fs.readFileSync(path.join(__dirname, 'openkey-cli.cjs')), { mode: 0o700 })
    shell.showItemInFolder(filePath)
    return true
  },
  engineStatus: () => agent.engine.status(),
  prepareOpenKey(projectId, modelId, composing) {
    if (typeof modelId !== 'string' || (modelId !== 'studio:auto' && !/^(key|cli|provider|chatgpt)-/.test(modelId))) return
    const project = library.project(projectId)
    // Warming is opportunistic. No draft, attachments or credentials enter it.
    agent.engine.warm(project.root).catch(() => {})
    require('./engine/prepare.cjs').prepareTransport(modelId, () => models.list(), composing === true)
  },
  behavior: (options) => {
    keepAwake = ['agents', 'always'].includes(options.keepAwake)
      ? options.keepAwake
      : options.awake === true
        ? 'agents'
        : 'off'
    applySleepPolicy()
    tools.browsing = ['off', 'local'].includes(options.browsing) ? options.browsing : 'review'
    tools.blockedSites = new Set(
      String(options.blockedSites || '')
        .toLowerCase()
        .split(/[\s,]+/)
        .filter(Boolean)
    )
    if (agent.defaultMemoryOff !== (options.memoryOff === true)) clearWriting()
    agent.defaultMemoryOff = options.memoryOff === true
  },
  lidSleep: (enabled) =>
    enabled === undefined ? lidSleep.status() : lidSleep.set(enabled),
  personalInstructions: () => agent.instructions || '',
  saveInstructions: (value) => {
    if (
      typeof value !== 'string' ||
      value.length > 12000 ||
      require('./stream.cjs').redact(value) !== value
    )
      throw Error('Use up to 12,000 characters. Keep credentials out of personal instructions.')
    if (value && !fs.existsSync(agent.instructionFile))
      fs.mkdirSync(path.dirname(agent.instructionFile), { recursive: true })
    fs.writeFileSync(agent.instructionFile + '.tmp', value, { mode: 0o600 })
    fs.renameSync(agent.instructionFile + '.tmp', agent.instructionFile)
    clearWriting()
    agent.instructions = value
  },
  notifications: (enabled, categories) => {
    notifications = {
      always: categories?.always === true,
      replies: enabled === true && categories?.replies !== false,
      approvals: enabled === true && categories?.approvals !== false,
      reviews: enabled === true && categories?.reviews !== false,
    }
  },
  renameService: (id, name) => connections.rename(id, name),
  toggleService: (id) => connections.toggle(id),
  recap: (year) => require('./recap.cjs').recap(agent, year),
  async savePreviewCapture(bytes, movie) {
    const ext = movie ? 'webm' : 'png'
    const signature = Buffer.from(movie ? '1a45dfa3' : '89504e470d0a1a0a', 'hex')
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.length > 48 * 1024 * 1024 ||
      !Buffer.from(bytes.subarray(0, signature.length)).equals(signature)
    )
      throw Error('Choose a smaller preview capture.')
    const { filePath } = await dialog.showSaveDialog(window, {
      title: 'Save preview',
      defaultPath: 'Preview.' + ext,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    })
    if (!filePath) return false
    if (!filePath.toLowerCase().endsWith('.' + ext)) throw Error('Use the .' + ext + ' file extension.')
    await fs.promises.writeFile(filePath, bytes)
    return true
  },
  saveRecap: (year, bytes) => require('./recap.cjs').saveCard(window, year, bytes),
  usage: (id, days) => totals(agent, id, days, undefined, true),
  metrics: () => metrics.read(app.getVersion(), agent, connections, terminals),
  async diagnostics(action) {
    if (action === 'save') {
      const { filePath } = await dialog.showSaveDialog(window, {
        defaultPath: 'OpenKey Studio diagnostics.json',
      })
      if (filePath) fs.writeFileSync(filePath, JSON.stringify(handlers.metrics(), null, 2), { mode: 0o600 })
      return !!filePath
    }
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Open diagnostics',
      properties: ['openFile'],
      filters: [{ name: 'Studio diagnostic capture', extensions: ['json'] }],
    })
    if (!filePaths[0]) return
    if (fs.statSync(filePaths[0]).size > 128 * 1024) throw Error('Choose a smaller capture.')
    return capture(JSON.parse(fs.readFileSync(filePaths[0], 'utf8')))
  },
  hostState: (action, on) => (action ? background.set(action, on) : background.status()),
  phone: async (action, data) => {
    if (action === 'settings-page') {
      phone.setPhoneSettingsOpen(data)
      return phone.status()
    }
    if (action === 'choose-push-key') {
      const { filePaths } = await dialog.showOpenDialog(window, {
        title: 'Choose Apple Push Notification key',
        properties: ['openFile'],
        filters: [{ name: 'Apple Push Notification key', extensions: ['p8'] }],
      })
      if (!filePaths[0]) return phone.status()
      return phone.importPushKey(filePaths[0], data?.keyId)
    }
    return phone.configure(action, data)
  },
  async companion(action, data = {}) {
    if (action === 'status') return companion.status()
    if (action === 'stop') return companion.stop()
    if (action === 'invite') return companion.invite()
    if (action === 'revoke') return companion.revoke(data.id)
    if (action === 'start') {
      const p = library.project(data.project)
      if (
        data.proxy &&
        !(await ask(
          'Pair through a private HTTPS address?',
          p.name +
            '\n' +
            data.proxy +
            '\nOnly use a dedicated, trusted proxy. It can see all shared text and pairing tokens. The listener on this Mac will stop after eight hours.',
          'Start Companion'
        ))
      )
        return
      if (library.project(data.project) !== p) throw Error('Project changed.')
      return companion.start(p, data.proxy, data.port)
    }
    if (action === 'approve') {
      let model
      if (data.model) {
        const m = models.list().find((row) => row.id === data.model)
        if (!m) throw Error('Select an available model.')
        model = { ...m, name: modelLabel(m.model) }
        const c = companion.client(data.id)
        if (!c || c.approved) throw Error('Pair again.')
        if (
          !(await ask(
            'Allow read-only questions?',
            c.name +
              ' · ' +
              c.code +
              '\n' +
              companion.project.name +
              ' · ' +
              model.name +
              ' · ' +
              (m.base || 'OpenKey') +
              '\nThis browser can run up to ten new read-only chats with Scout, read this project and incur model charges. It cannot approve actions or run shell commands.',
            'Allow Questions'
          ))
        )
          return
      }
      return companion.approve(data.id, model)
    }
    throw Error('Unknown companion action.')
  },
  guestRooms: () => guests.list(),
  async guest(id, action, key) {
    if (action === 'stop') return guests.stop(id)
    const chat = library.chat(id)
    if (chat.archived) throw Error('Restore the chat first.')
    if (action === 'get') return guests.get(id)
    if (action === 'accept' || action === 'dismiss') return guests.dismiss(id, key)
    if (action !== 'start') throw Error('Unknown guest action.')
    const project = chat.project
    if (
      !(await ask(
        'Share this chat live?',
        'A guest with this single-use local link can read recent and new messages for one hour, including any private text. They can suggest follow-ups. No other chats, attachments or tool access are included.\n\n' +
          chat.title,
        'Create Link'
      ))
    )
      return
    if (library.chat(id) !== chat || chat.project !== project || chat.archived)
      throw Error('Chat changed. Try again.')
    return guests.start(id, () => {
      if (!library.data.chats.includes(chat) || chat.archived || chat.project !== project) return null
      return {
        title: chat.title,
        items: agent
          .history(id)
          .slice(-80)
          .flatMap((t) => t.items),
        busy: agent.active.has(id),
      }
    })
  },
  async share(id, action) {
    const chat = library.chat(id)
    if (action === 'stop') return shares.stop(id)
    if (
      action === 'start' &&
      (await ask(
        'Create a read-only link on this Mac?',
        'Anyone on this Mac with the link can view the current message text for one hour or until you stop sharing or quit Studio. Review the chat for private content first.',
        'Create link'
      ))
    )
      return shares.start(library.chat(id), agent.history(id))
    return shares.get(chat.id)
  },
  async bundleLink(id, itemId, action) {
    const key = bundleKey(id, itemId)
    if (action === 'stop') return bundleShares.stop(key)
    if (action !== 'start') return bundleShares.get(key)
    const chat = library.chat(id)
    const item = bundleItem(agent.history(id), itemId)
    const { title, files } = item.artifact
    if (
      !(await ask(
        'Create a local link for “' + title + '”?',
        'Anyone on this Mac with this link can read all ' +
          files.length +
          ' files for up to an hour. The page shows plain source. Review the files for private data before sharing.',
        'Create link'
      ))
    )
      return
    if (
      library.chat(id) !== chat ||
      agent.active.has(id) ||
      JSON.stringify(bundleItem(agent.history(id), itemId).artifact) !== JSON.stringify(item.artifact)
    )
      throw Error('Chat changed. Try again.')
    return bundleShares.start({ id: key, title }, [
      { items: files.map((f) => ({ type: 'agentMessage', text: f.name + '\n\n' + f.text })) },
    ])
  },
  async removeBundle(id, itemId) {
    const idle = () => {
      library.chat(id)
      if (agent.active.has(id) || agent.consults.has(id)) throw Error('Finish the reply first.')
    }
    idle()
    const previous = bundleItem(agent.history(id), itemId)
    if (!(await confirmRemove(previous))) return false
    idle()
    const turns = agent.history(id, true)
    const item = bundleItem(turns, itemId)
    if (JSON.stringify(item.artifact) !== JSON.stringify(previous.artifact))
      throw Error('Chat changed. Try again.')
    delete item.artifact
    agent.saveHistory(id, turns)
    bundleShares.stop(bundleKey(id, itemId))
    emit({ method: 'item/completed', params: { threadId: id, item } })
    return true
  },
  async saveArtifact(id, itemId) {
    const item = agent
      .history(id)
      .flatMap((t) => t.items)
      .find((i) => i.id === itemId)?.artifact
    if (!item) throw Error('Finish the reply before saving this artifact.')
    const output = artifact({
      title: item.title,
      files: Object.fromEntries(item.files.map((f) => [f.name, f.text])),
    })
    const folder = await directory('Save artifact in a new folder')
    if (!folder) return
    const saved = await saveBundle(fs.realpathSync(folder), output)
    shell.showItemInFolder(saved)
    return saved
  },
  trees: (project) => trees(root(project), app.getPath('userData')),
  async moveToTree(id, folder) {
    const chat = library.chat(id)
    const project = chat.project
    if (!(await handlers.trees(project)).some((t) => t.folder === folder))
      throw Error('Worktree unavailable.')
    return command(
      { library, agent, queue, ask, reset, directory: async () => folder },
      'cd',
      id,
      project,
      null
    )
  },
  async openTree(project, folder) {
    if (!(await handlers.trees(project)).some((t) => t.folder === folder))
      throw Error('Worktree unavailable.')
    library.open(folder)
    return library.data
  },
  removeTree: (project, folder) =>
    removeTree(root(project), app.getPath('userData'), folder, ask, (f) =>
      library.data.projects.some((p) => p.root === f || p.root.startsWith(f + path.sep))
    ),
  transfer: (id, dest) => transfer(agent, id, dest, ask, queue.rows),
  async editor(project, file) {
    const target = await localPath(root(project), file)
    await preview(root(project), file)
    await require('node:util').promisify(require('node:child_process').execFile)('/usr/bin/open', [
      '-t',
      target,
    ])
  },
  registry: require('./registry.cjs').searchRegistry,
  library: () => library.data,
  findFiles: (id, q) => findFiles(root(id), q),
  skills: (id) => tools.skills(contextRoot(id)),
  prompts: () => tools.prompts(),
  prompt: (name) => tools.prompt(name),
  async grep(id, q, regex = false) {
    searchController?.abort()
    searchController = new AbortController()
    return (regex ? require('./pattern.cjs').search : grep)(root(id), q, searchController.signal)
  },
  templates: (id) => templates(root(id)),
  template: (id, name, args) => template(root(id), name, args),
  crew: () => crew.list(),
  crewCreate: (input) => crew.create(input),
  crewUpdate: (id, input) => crew.update(id, input),
  crewReorder(ids) {
    if (!Array.isArray(ids) || ids.length > 200 || ids.some((id) => typeof id !== 'string'))
      throw Error('Reorder every bot once.')
    return crew.reorder(ids)
  },
  crewStop: (id) => crew.stop(id),
  crewFiles: (id) => crew.files(id),
  async crewRemove(id) {
    if (
      !(await ask(
        'Delete ' + crew.get(id).name + '?',
        'Its chats are deleted. Its files move to the Trash.',
        'Delete'
      ))
    )
      return crew.list()
    await shell.trashItem(crew.remove(id))
    return crew.list()
  },
  schedules: (project) => schedules.list(project),
  schedule: (project, data) => schedules.create(project, data),
  scheduleReview: (project, id, run, action, token) => schedules.review(project, id, run, action, token),
  scheduleChange: (project, id, action) => schedules.update(project, id, action),
  profiles: (id) => profiles(tools.dir, contextRoot(id)),
  saveProfile: (...args) => saveProfile(tools.dir, ...args),
  copyChat: (id) => markdown(library.chat(id), agent.history(id)),
  editorImport(action, token, ids) {
    editorImports ||= new (require('./editor-import.cjs').EditorImports)({ library, connections })
    if (action === 'scan') return editorImports.scan()
    if (action === 'apply') return { ...editorImports.apply(token, ids), library: library.data }
    throw Error('Unknown import action.')
  },
  async migrate(action, token, ids) {
    if (action === 'chatgpt-export-help') return shell.openExternal('https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data')
    if (action === 'claude-export-help') return shell.openExternal('https://support.claude.com/en/articles/9450526-export-your-claude-data')
    migration ||= new (require('./migrate.cjs').Migrate)({
      home: process.env.STUDIO_TEST_MIGRATE_HOME || app.getPath('home'),
      support: process.env.STUDIO_TEST_MIGRATE_SUPPORT || app.getPath('appData'),
      dir: app.getPath('userData'),
      library,
      connections,
      agent,
      packs: integrations.packs,
    })
    const transferred = (result) => {
      if (result.sessions || result.context) phone?.event({ method: 'chat/updated', params: {} })
      if (result.projects || result.plugins || result.connections || result.skills)
        phone?.event({ method: 'catalog/changed', params: {} })
      return { ...result, library: library.data }
    }
    if (action === 'all') return transferred(await migration.all())
    if (action === 'exports') {
      const { filePaths } = await dialog.showOpenDialog(window, {
        title: 'Import ChatGPT or Claude exports',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Chat exports', extensions: ['zip', 'json'] }],
      })
      if (!filePaths.length) return
      return transferred(await migration.exports(filePaths))
    }
    if (action === 'scan') return migration.scan()
    if (action === 'apply') {
      const result = await migration.apply(token, ids)
      for (const provider of result.signInProviders || []) await handlers.setProviderSignIn(provider, true)
      return { ...result, library: library.data }
    }
    if (action === 'autoSkills') return migration.autoImportSkills()
    if (action === 'undoAutoSkills') return migration.undoAutoImportSkills()
    throw Error('Unknown transfer action.')
  },
  async setProviderSignIn(provider, shared) {
    migration ||= new (require('./migrate.cjs').Migrate)({
      home: process.env.STUDIO_TEST_MIGRATE_HOME || app.getPath('home'),
      support: process.env.STUDIO_TEST_MIGRATE_SUPPORT || app.getPath('appData'),
      dir: app.getPath('userData'),
      library,
      connections,
      agent,
      packs: integrations.packs,
    })
    if (!['codex', 'claude', 'gemini'].includes(provider)) throw Error('Unknown sign-in provider.')
    migration.setSignIn(provider, shared)
    if (provider === 'codex') {
      if (shared) {
        fs.rmSync(chatgpt.optOut, { force: true })
        chatgpt.discover(true)?.catch(() => {})
      } else if (chatgpt.local) await chatgpt.disconnect()
      return chatgpt.status()
    }
    if (provider === 'claude') return claude.setSharedHome(shared)
    return gemini.setSharedHome(shared)
  },
  async t3Import(project, action, token, ids) {
    library.project(project)
    if (action === 'open') {
      const { filePaths } = await dialog.showOpenDialog(window, {
        title: 'Choose a T3 database',
        properties: ['openFile', 'showHiddenFiles'],
        filters: [{ name: 'T3 SQLite database', extensions: ['sqlite', 'db', 'sqlite3'] }],
      })
      if (filePaths[0]) return t3Imports.open(project, filePaths[0], library)
      return
    }
    if (action === 'apply') return t3Imports.apply(agent, project, token, ids, ask)
    throw Error('Unknown import action.')
  },
  async importChat(project) {
    library.project(project)
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Import chat',
      properties: ['openFile'],
      filters: [{ name: 'Studio or agent transcript', extensions: ['json', 'jsonl', 'ndjson'] }],
    })
    if (!filePaths[0]) return
    if (fs.statSync(filePaths[0]).size > 32 * 1024 * 1024) throw Error('Choose a transcript under 32 MB.')
    const raw = fs.readFileSync(filePaths[0], 'utf8').replace(/^\uFEFF/, '')
    const data = /\.(?:jsonl|ndjson)$/i.test(filePaths[0])
      ? require('./session-import.cjs').agentTranscript(raw)
      : JSON.parse(raw)
    if (
      !(await ask(
        'Import this conversation?',
        String(data?.title || '').slice(0, 90) +
          '\n\nOnly message text is imported. Future prompts can send that text to the selected model. Import transcripts you trust.',
        'Import'
      ))
    )
      return
    return restore(agent, project, data)
  },
  async exportChat(id, json = false) {
    const chat = library.chat(id)
    const { filePath } = await dialog.showSaveDialog(window, {
      defaultPath: chat.title.replace(/[\\/:]/g, '-') + (json ? '.json' : '.md'),
      filters: [
        json
          ? { name: 'Studio transcript', extensions: ['json'] }
          : { name: 'Markdown', extensions: ['md'] },
      ],
    })
    if (!filePath) return false
    fs.writeFileSync(filePath, (json ? archive : markdown)(chat, agent.history(id)), { mode: 0o600 })
    return true
  },
  chatExcerpt(project, id) {
    const chat = library.chat(id)
    if (chat.project !== project || chat.archived) throw Error('Select a chat from this project.')
    const turn = agent.history(id).findLast((t) => t.items.some((i) => i.type === 'agentMessage' && i.text))
    if (!turn) throw Error('This chat has no replies to quote.')
    const question = turn.items.find((i) => i.type === 'userMessage')?.content?.[0]?.text || ''
    const answer = turn.items.findLast((i) => i.type === 'agentMessage' && i.text).text
    const clip = (text) => (text.length > 4000 ? text.slice(0, 4000) + '…' : text)
    return require('./stream.cjs').redact([clip(question), clip(answer)].filter(Boolean).join('\n\n'))
  },
  async searchChats(raw) {
    const q = raw.trim().slice(0, 256),
      rows = []
    if (!q) return []
    for (const chat of library.data.chats) {
      if (countThreadSearchOccurrences(chat.title, q)) continue
      const body = await fs.promises.readFile(agent.file(chat.id), 'utf8').catch(() => null)
      if (!body) continue
      try {
        const text = JSON.parse(body)
          .filter((t) => !t.undone)
          .flatMap((t) => t.items)
          .map((i) =>
            i.type === 'userMessage' ? i.content[0].text : i.type === 'agentMessage' ? i.text : ''
          )
          .find((s) => countThreadSearchOccurrences(s, q))
        if (text) {
          const start = Math.max(0, findThreadSearchOccurrences(text, q)[0] - 36)
          rows.push({ id: chat.id, snippet: text.slice(start, start + 120) })
        }
      } catch {}
      if (rows.length >= 80) break
    }
    return rows
  },
  consult: (...args) => agent.consult(...args),
  cancelConsult: (id) => agent.consults.get(id)?.abort(),
  steer: (id, text) => agent.steer(id, text),
  queued: (id, key, action) => queue.change(id, key, action),
  launchers: (id) => launchers(folderProject(id)),
  previewOptions: (id) => previews.options(id ? folderProject(id) : null),
  previewControl: (id, key, action) => previews.control(id ? folderProject(id) : null, key, action),
  previewSite: (url, size, id, automatic, folder) =>
    previews.open(id ? folderProject(id) : null, url, size, automatic, folder),
  async terminal(id, pid, cols, rows, action, shell) {
    const project = folderProject(pid)
    let server
    const command = action
      ? await approvedCommand(project, action, ask, (url) => {
          server = url
        })
      : null
    if (action && !command) return false
    if (library.project(pid) !== project) throw Error('Project changed.')
    const verify = async () => {
      await currentAction(project, action)
      if (library.project(pid).root !== project.root || fs.realpathSync(project.root) !== project.root)
        throw Error('Project changed.')
    }
    terminals.start(
      id,
      project,
      cols,
      rows,
      command,
      shell,
      action?.watch === true ? verify : null,
      action?.web === true
    )
    return server ? { server } : true
  },
  terminalInput: (...args) => terminals.input(...args),
  terminalSize: (...args) => terminals.resize(...args),
  terminalClose: (id) => terminals.close(id),
  terminalRebuild(id) {
    const tab = terminals.tabs.get(id)
    if (!tab?.watch || tab.closing) throw Error('Choose an active automatic build.')
    terminals.changed(tab.project)
  },
  async command(name, id, project, messageId) {
    const result = await command(
      { library, agent, queue, dir: app.getPath('userData'), ask, directory, reset },
      name,
      id,
      project,
      messageId
    )
    if (result?.filesRestored) projectChanged(project)
    return result
  },
  async feedback(text) {
    const { filePath } = await dialog.showSaveDialog(window, { defaultPath: 'OpenKey Studio feedback.txt' })
    if (filePath) fs.writeFileSync(filePath, text, { mode: 0o600 })
    return !!filePath
  },
  checkBrowser,
  computerApps: () => tools.appGrants.list(),
  macAppIcon: async (name) => {
    if (process.platform !== 'darwin' || typeof name !== 'string') return null
    const match = await computer({ action: 'resolve', name })
    return (await app.getFileIcon(match.path, { size: 'normal' })).toDataURL()
  },
  removeComputerApp: (app) => tools.appGrants.remove(app),
  websites: () => tools.siteGrants.list(),
  removeWebsite: (host) => tools.siteGrants.remove(host),
  computerStatus: async (request = false) => {
    if (request === 'calendar') {
      if (process.platform !== 'darwin') throw Error('Calendar settings require macOS.')
      await shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars'
      )
      return { calendarSettingsOpened: true }
    }
    const action = request === 'screen' ? 'authorizeScreen' : request === true ? 'authorize' : 'status'
    const result = await computer({ action })
    if (request === true && !result.trusted)
      await shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
      )
    if (request === 'screen' && !result.screen)
      await shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
      )
    return {
      ...result,
      screenSupported: process.platform !== 'darwin' || parseInt(process.getSystemVersion(), 10) >= 14,
    }
  },
  async revealFolder(folder) {
    if (!['prompts', 'skills', 'agents'].includes(folder)) throw Error('Unknown folder.')
    const error = await shell.openPath(path.join(tools.dir, folder))
    if (error) throw Error(error)
  },
  async connections(includeApps = false) {
    if (includeApps === true && chatgpt.account && !chatgptApps.list().length)
      await refreshChatGPTApps().catch(() => {}) // Keep native plugins accessible while account apps are offline.
    return {
      rows: connections.list(),
      providers,
      accountApps: chatgptApps.list(),
      appError: appDirectoryError,
    }
  },
  refreshChatGPTApps,
  linkAvailableApps(requestId) {
    return connectApp(requestId, async (signal) => {
      if (!chatgpt.account || chatgpt.local || chatgpt.sessionOnly) return { connected: 0, skipped: 0, signedOut: true }
      const session = chatgptApps.session.signal
      // Permissions may have changed in ChatGPT since the directory was opened.
      await refreshChatGPTApps()
      session.throwIfAborted()
      return chatgptApps.linkAll(signal)
    })
  },
  linkChatGPTApp(id, requestId) {
    return connectApp(requestId, async (signal) => {
      const app = chatgptApps.list().find((a) => a.id === id && (a.available || a.canInstall))
      if (!app) throw Error('Refresh your ChatGPT apps in Plugins.')
      const session = chatgptApps.session.signal
      if (
        !(await ask(
          'Use ' + app.name + ' through ChatGPT?',
          (app.available ? '' : 'Finish setup in your browser. ') +
            'Studio will connect this app for this session. You will review each call before its results go to the model you choose.',
          app.available ? 'Use app' : 'Connect'
        ))
      )
        return null
      session.throwIfAborted()
      const row = await chatgptApps.connect(id, signal)
      connections.changed()
      return row
    })
  },
  linkApp: (name, requestId) => connectApp(requestId, (signal) => connections.link(name, signal)),
  cancelAppLink: (requestId) => appSignIns.get(requestId)?.abort(),
  connectService(input, requestId = require('node:crypto').randomUUID()) {
    return connectApp(requestId, async (signal) => {
      const detail =
        input.type === 'stdio' ? JSON.stringify([input.command, input.args]) : new URL(input.url).origin
      if (
        !(await ask(
          'Connect ' + input.name + '?',
          detail +
            (input.opRef?.trim()
              ? '\nUse 1Password field ' +
                input.opRef.trim() +
                ' as the provider token for this endpoint whenever it connects.'
              : '') +
            '\nOnly connect trusted providers. Local commands can run with your Mac permissions. Tool results are shared with the selected model after approval.',
          'Connect'
        ))
      )
        return null
      signal.throwIfAborted()
      return connections.add(input, signal)
    })
  },
  async disconnectService(id) {
    const row = connections.list().find((r) => r.id === id)
    if (
      row &&
      (await ask(
        'Disconnect ' + row.name + '?',
        row.chatgpt
          ? 'Remove this connection for the current Studio session. Your ChatGPT app authorization stays in place.'
          : 'Remove the saved connection and credentials from this Mac. You can revoke access at the provider.',
        'Disconnect'
      ))
    )
      await connections.remove(id)
  },
  reconnectService(id, requestId = require('node:crypto').randomUUID()) {
    return connectApp(requestId, async (signal) => {
      const saved = connections.list().find((row) => row.id === id)
      if (saved?.app && Object.hasOwn(links, saved.app) && !saved.command)
        return connections.link(saved.app, signal)
      if (
        !(await ask(
          'Connect to this server?',
          connections.target(id) +
            '\nStudio will start the server or contact its provider to refresh the available tools.',
          'Connect'
        ))
      )
        return null
      await connections.get(id, true, signal)
      signal.throwIfAborted()
      connections.changed()
      return connections.list().find((row) => row.id === id)
    })
  },
  async checkService(id) {
    const row = await handlers.reconnectService(id)
    return row?.tools ?? null
  },
  keys: () => models.list(),
  async unlockModel(id) {
    await models.unlock(id)
    return true
  },
  discoverModels: (input) => models.discover(input, ask, true),
  connectModel: (input) => models.add(input, ask),
  async disconnectModel(id) {
    if (agent.active.size || agent.consults.size) throw Error('Finish active chats first.')
    if (
      await ask(
        'Disconnect this model?',
        'Remove its saved credentials from this Mac. Existing conversations stay here.',
        'Disconnect'
      )
    )
      return models.remove(id)
    return models.list()
  },
  chatGPTStatus: () => chatgpt.status(),
  connectChatGPT(mode) {
    if (mode === 'local') return chatgpt.discover(true)
    const owner = window
    return chatgpt.refresh(true, {
      sessionOnly: mode === 'session',
      onReturn() {
        if (!owner || owner.isDestroyed()) return
        if (owner.isMinimized()) owner.restore()
        owner.show()
        owner.focus()
      },
    })
  },
  refreshChatGPT: () => chatgpt.refresh(),
  cancelChatGPT: () => chatgpt.cancel(),
  async disconnectChatGPT() {
    const checkIdle = () => {
      if (agent.active.size || agent.consults.size) throw Error('Finish active chats before signing out.')
    }
    checkIdle()
    const local = chatgpt.local
    if (
      await ask(
        local ? 'Disconnect Codex from Studio?' : 'Sign out of ChatGPT?',
        local
          ? 'Studio will stop using this account until you reconnect. You’ll stay signed in to Codex.'
          : 'Disconnect ChatGPT models and apps from Studio. Your conversations and other apps’ sign-ins stay on this Mac.',
        local ? 'Disconnect' : 'Sign out'
      )
    ) {
      checkIdle()
      chatgptApps.saveSelection(new Map())
      await chatgpt.disconnect()
    }
    return chatgpt.status()
  },
  claudeStatus: () => claude.status(),
  connectClaude(billing) {
    const owner = window
    const onReturn = () => {
      if (!owner || owner.isDestroyed()) return
      if (owner.isMinimized()) owner.restore()
      owner.show()
      owner.focus()
    }
    return claude.connect(onReturn, billing)
  },
  cancelClaude: () => claude.cancel(),
  async disconnectClaude() {
    if (agent.active.size) throw Error('Finish active chats before signing out.')
    if (
      await ask(
        claude.sharedHome ? 'Sign out of Claude Code?' : 'Sign out of Studio Claude?',
        claude.sharedHome
          ? 'Studio shares this sign-in with Claude Code in your terminal. Signing out here signs you out there too.'
          : 'Disconnect Studio’s Claude sign-in. Claude Code in your terminal stays signed in.',
        'Sign out'
      )
    )
      return claude.disconnect()
    return claude.status()
  },
  geminiStatus: () => gemini.status(),
  connectGemini() {
    const owner = window
    return gemini.connect(() => {
      if (!owner || owner.isDestroyed()) return
      if (owner.isMinimized()) owner.restore()
      owner.show()
      owner.focus()
    })
  },
  setGeminiProject(id) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(id))
      throw Error('Enter a valid Google Cloud project ID.')
    return gemini.setProject(id)
  },
  codexCloudRuns: () => codexCloud?.list() || [],
  codexCloudStop: (id) => codexCloud?.stop(id) || false,
  codexCloudAvailable: () => !!codexCloud?.available(),
  codexCloudEnabled: () => codexCloud?.enabled !== false,
  setCodexCloudEnabled(enabled) {
    const value = codexCloud.setEnabled(enabled)
    broadcast({ method: 'codexCloud/settings', params: { enabled: value } })
    return value
  },
  codexCloudProject(id) {
    const project = library.project(id || library.data.current)
    const repo = require('./codex-cloud.cjs').repoFromOrigin(project.root)
    return {
      id: project.id,
      name: project.name,
      repo,
      setup: !repo,
      ready: codexCloud?.isReady(project.id) || false,
      message: repo ? '' : require('./codex-cloud.cjs').setupMessage,
    }
  },
  async codexCloudSetup(id) {
    if (typeof id !== 'string' || !id) throw Error('Choose a project to set up.')
    const project = library.project(id)
    const result = await require('./codex-cloud-setup.cjs').setupProject(project.root, project.name, {
      ask,
      progress: (message) =>
        broadcast({ method: 'codexCloud/setup', params: { projectId: project.id, message } }),
    })
    return result
  },
  async codexCloudFollowUp(id, prompt) {
    return require('./codex-cloud-actions.cjs').followUpCloudRun(codexCloud, id, prompt)
  },
  codexCloudPreview() {
    if (!process.env.STUDIO_TEST_PREVIEWS) throw Error('Preview is unavailable.')
    const project = library.project(library.data.current)
    const run = {
      id: 'codex-cloud-preview',
      cwd: project.root,
      threadId: '12345678-1234-1234-1234-123456789abc',
      status: 'running',
      prompt: 'Update the project files and verify the change.',
      project: project.name,
      projectId: project.id,
      repo: '21ar/TMS',
      chatId: library.data.chats[0]?.id || '',
      currentStep: 'Updating the project files',
      steps: ['Reviewed the repository'],
      finalText: 'The cloud computer is working on the requested change.',
      started: Date.now(),
    }
    codexCloud.runs.set(run.id, run)
    broadcast({ method: 'chatgpt/status', params: { connected: true } })
    codexCloud.update(run)
    return codexCloud.public(run)
  },
  codexCloudEnvironment: () =>
    library.project(library.data.current).codexCloudEnvironment || '',
  setCodexCloudEnvironment(id) {
    if (typeof id !== 'string' || (id && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)))
      throw Error('Enter a valid cloud computer environment ID.')
    const project = library.project(library.data.current)
    project.codexCloudEnvironment = id || undefined
    library.save()
    return project.codexCloudEnvironment || ''
  },
  async codexCloudStart(prompt, threadId, projectId) {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000)
      throw Error('Enter a cloud computer task of up to 32,000 characters.')
    const chat = threadId ? library.chat(threadId) : null
    if (
      chat?.mode === 'read' ||
      (chat?.profile && !['build', 'plan'].includes(chat.profile))
    )
      throw Error('The cloud computer is unavailable in Read Only.')
    const project = library.project(chat?.project || projectId || library.data.current)
    const fullAccess = !!chat && (chat.limitless || agent.grants.has(chat.id))
    if (
      !fullAccess &&
      !(await ask(
        'Start a chargeable cloud computer task?',
        "This runs on Codex using the GitHub repository and your ChatGPT plan.",
        'Start task'
      ))
    )
      throw Error('Action declined.')
    return require('./codex-cloud-actions.cjs').startCloudRun(codexCloud, project, prompt, chat?.id || '')
  },
  openCodexCloudUrl(url) {
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      throw Error('Invalid cloud computer URL.')
    }
    if (parsed.protocol !== 'https:' || !['chatgpt.com', 'chat.openai.com'].includes(parsed.hostname))
      throw Error('Invalid cloud computer URL.')
    return previews.open(null, parsed.href)
  },
  cancelGemini: () => gemini.cancel(),
  async disconnectGemini() {
    if (agent.active.size || agent.consults.size) throw Error('Finish active chats before signing out.')
    if (
      await ask(
        'Sign out of Gemini?',
        'Studio will remove the Gemini CLI sign-in stored in its own account folder.',
        'Sign out'
      )
    )
      return gemini.disconnect()
    return gemini.status()
  },
  accountStatus: () => accountSync.status(),
  async copyToAccount(owner, id, model, source, project) {
    const chat = library.chat(id)
    const detail = phone.chatDetail(chat)
    if (detail.chat.busy) throw Error('Wait for the local reply to finish.')
    const items = detail.items
      .filter((item) => ['user', 'assistant'].includes(item.type) && item.text?.trim())
      .map(({ type, text }) => ({ type, text }))
    if (!items.length) throw Error('This chat has no text to copy.')
    if (!await ask('Copy this chat to OpenKey?',
      'The text of ' + items.length + ' messages in “' + detail.chat.title +
      '” will sync to signed-in devices. Long messages may be shortened. Files and tool results stay on this Mac.',
      'Copy messages')) return
    return accountSync.workspace.action(owner, {
      op: 'import', id: require('node:crypto').randomUUID(), version: 0,
      title: detail.chat.title, items, model, source, project,
    }, vault)
  },
  accountChat: (owner, body, progress) => accountSync.workspace.action(owner, body, vault, progress),
  paygBalance: (id) => vault.balance(id),
  async marketplace(model) {
    const data = await accountSync.marketplace(model)
    if (model === undefined && vault.rememberCatalog(data?.models))
      broadcast({ method: 'keys/updated', params: {} })
    return data
  },
  purchaseModel: (order) => accountSync.purchase(order, ask),
  async refreshAccount() {
    if (accountSync.busy || agent.active.size || agent.consults.size) return
    await accountSync.sync()
  },
  async signIn(switchAccount = false, wallet = false, upgrade = false) {
    if (accountSync.busy) throw Error('Already syncing models.')
    if (agent.active.size || agent.consults.size) throw Error('Finish active OpenKey chats first.')
    if (app.isPackaged && !process.env.STUDIO_DATA_DIR && !app.isDefaultProtocolClient('openkey-studio'))
      app.setAsDefaultProtocolClient('openkey-studio')
    const result = await accountSync.sync({
      interactive: true,
      switchAccount: switchAccount === true,
      wallet: wallet === true,
      upgrade: upgrade === true,
    })
    if (window && !window.isDestroyed()) {
      window.show()
      window.focus()
    }
    return { ...result, keys: models.list() }
  },
  cancelSignIn: () => accountSync.cancel(),
  async signOut() {
    if (accountSync.busy || agent.active.size || agent.consults.size)
      throw Error('Finish active chats or sync first.')
    if (
      await ask(
        'Sign out of OpenKey?',
        'Stop automatic sync, forget your session and remove all OpenKey model keys stored in Studio on this Mac, including previously imported keys. Existing purchases remain active. Sign back in to use active purchases, including keys marked as saved.',
        'Sign out'
      )
    ) {
      if (accountSync.busy || agent.active.size || agent.consults.size)
        throw Error('Finish active chats or sync first.')
      accountSync.forget()
      vault.save([])
      models.cli?.clear()
      broadcast({ method: 'keys/updated', params: {} })
    }
    return models.list()
  },
  async destination() {
    const folder = await directory('Add destination project')
    if (!folder) return
    const before = library.data.current
    library.open(folder)
    library.data.current = before
    return library.save()
  },
  async open() {
    const folder = await directory('Open a project')
    if (!folder) return
    library.open(folder)
    return library.data
  },
  select(id) {
    library.project(id)
    library.data.current = id
    return library.save()
  },
  async forget(id) {
    const p = folderProject(id)
    if (library.data.chats.some((c) => c.project === id && agent.active.has(c.id)))
      throw Error('Finish the running chat first.')
    if (
      await ask(
        'Remove ' + p.name + ' from Studio?',
        'Its files stay on disk. Studio will hide the project and its chats.',
        'Remove'
      )
    ) {
      for (const c of library.data.chats)
        if (c.project === id) {
          shares.stop(c.id)
          revokeBundles(c.id)
          agent.shellJobs?.close(c.id)
          tools.browsers.close(c.id)
          agent.disableFullAccess(c.id)
          queue.rows.delete(c.id)
        }
      agent.disableFullAccess(id)
      terminals.dispose(id)
      closeProjectTools(id)
      closeProjectDebug(id)
      closeLanguageTools(id)
      require('./project-replace.cjs').closeProjectReplace(id)
      previews.closeProject(id)
      panes.closeProject(id)
      schedules.removeProject(id)
      library.data.projects = library.data.projects.filter((p) => p.id !== id)
      library.data.chats = library.data.chats.filter((c) => c.project !== id)
      if (library.data.current === id) library.data.current = library.data.projects[0]?.id || null
    }
    library.ensureSelection()
    return library.save()
  },
  async hideChat(id) {
    if (agent.active.has(id)) throw Error('Stop the running chat first.')
    if (await ask('Remove chat from Studio?', 'The local transcript will stay on disk.', 'Remove')) {
      shares.stop(id)
      revokeBundles(id)
      agent.shellJobs?.close(id)
      tools.browsers.close(id)
      agent.disableFullAccess(id)
      queue.rows.delete(id)
      library.data.chats = library.data.chats.filter((c) => c.id !== id)
    }
    return library.save()
  },
  rename(id, title) {
    if (!title.trim()) throw Error('Enter a title.')
    library.chat(id).title = title.trim().slice(0, 90)
    return library.save()
  },
  async explorer(id, action, value) {
    const result = await require('./explorer.cjs').explorer({ root: root(id), ask }, action, value)
    if (result && ['create', 'mkdir', 'rename', 'duplicate'].includes(action)) projectChanged(id)
    return result
  },
  files: (id, rel) => files(root(id), rel),
  async formatDraft(id, file, text) {
    folderProject(id)
    if (typeof file !== 'string' || typeof text !== 'string' || Buffer.byteLength(text) > 512 * 1024)
      throw Error('Choose a text file up to 512 KB.')
    // The build bundles Prettier and its built-in parsers. Do not evaluate
    // configuration or load packages from the edited project.
    const { formatted } = require('../build/format.cjs')
    const result = await formatted(file, text)
    if (Buffer.byteLength(result) > 512 * 1024) throw Error('Formatted text would exceed the editor limit.')
    return result
  },
  async saveText(id, rel, from, to) {
    const saved = await require('./file-editor.cjs').saveText(root(id), rel, from, to, ask)
    if (saved && from !== to) projectChanged(id)
    return saved
  },
  previewMarkup: (text) => require('./file-editor.cjs').previewMarkup(text),
  preview: (id, rel) => preview(root(id), rel),
  watchPR: (id, action, data) => watches.change(id, action, data),
  fixPR: (id, action, data) => watches.fix(id, action, data),
  reviewPRFix: (id, number, action, token) => watches.fixes.review(id, number, action, token),
  sourceControl: (id, action, data) =>
    require('./source-control.cjs').sourceControl(
      root(id),
      action,
      data,
      ask,
      () =>
        !projectBusy(id) &&
        library.data.projects.some((p) => p.id === id) &&
        !library.data.chats.some(
          (c) => c.project === id && (agent.active.has(c.id) || queue.rows.has(c.id))
        )
    ),
  branch: (id) => branch(root(id)),
  branches: (id) => branches(root(id)),
  async switchBranch(id, name, create) {
    const next = await switchBranch(
      root(id),
      name,
      !!create,
      ask,
      () =>
        !library.data.chats.some((c) => c.project === id && agent.active.has(c.id)) &&
        !projectBusy(id) &&
        ![...terminals.tabs.values()].some((t) => t.project === id)
    )
    if (next) projectChanged(id)
    return next
  },
  async repoGroup(id, action, value) {
    const group = require('./repo-group.cjs')
    const p = folderProject(id)
    if (action === 'list') return group.list(p)
    if (action === 'add' || action === 'workspace') {
      const { filePaths } = await dialog.showOpenDialog(
        window,
        action === 'add'
          ? { title: 'Choose repositories', properties: ['openDirectory', 'multiSelections'] }
          : {
              title: 'Choose a workspace',
              properties: ['openFile'],
              filters: [{ name: 'VS Code workspace', extensions: ['code-workspace'] }],
            }
      )
      if (!filePaths.length) return
      return group.add(
        library,
        p,
        action === 'add' ? filePaths : await group.readWorkspace(filePaths[0]),
        ask
      )
    }
    if (action === 'unlink') {
      p.repositories = p.repositories?.filter((dir) => dir !== value)
      library.save()
      return
    }
    if (action === 'open') {
      if (!(await group.list(p)).some((r) => r.root === value && !r.missing))
        throw Error('Choose an available repository.')
      library.open(value)
      return library.data
    }
    if (action === 'create') return group.create(library, p, app.getPath('userData'), value, ask)
    throw Error('Unknown repository action.')
  },
  repositories: (id) => scm.repositories(root(id)),
  gitOverview: async (id, repo) => scm.overview(await scm.repoRoot(root(id), repo)),
  reviewAction: async (id, repo, name, params) => {
    if (!['stage', 'unstage', 'commit'].includes(name)) throw Error('Choose a review action.')
    const dir = await scm.repoRoot(root(id), repo)
    return require('./source-control.cjs').sourceControl(
      dir,
      name,
      params,
      ask,
      () =>
        !projectBusy(id) &&
        library.data.projects.some((p) => p.id === id) &&
        !library.data.chats.some(
          (c) =>
            (c.project === id || library.data.projects.find((p) => p.id === c.project)?.root === dir) &&
            (agent.active.has(c.id) || queue.rows.has(c.id))
        )
    )
  },
  turnReviews: (id, thread) => scm.savedReview(agent, id, thread),
  changes: async (id, source, repo, thread) =>
    !repo && source?.startsWith('turn:')
      ? scm.savedReview(agent, id, thread, source.slice(5))
      : scm.review(await scm.repoRoot(root(id), repo), source),
  diff: async (id, rel, source, repo, thread) =>
    !repo && source?.startsWith('turn:')
      ? scm.savedReview(agent, id, thread, source.slice(5), rel)
      : scm.review(await scm.repoRoot(root(id), repo), source, rel),
  async reveal(id, rel) {
    const file = await localPath(root(id), rel)
    if (rel) shell.showItemInFolder(file)
    else await shell.openPath(file)
  },
  async attach(id) {
    const dir = root(id)
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Reference a project file',
      defaultPath: dir,
      properties: ['openFile', 'multiSelections'],
    })
    return Promise.all(
      filePaths.map(async (file) => path.relative(dir, await localPath(dir, path.relative(dir, file))))
    )
  },
  github: async () => (await gh(['api', 'user', '--jq', '.login'])).trim(),
  repos,
  async clone(name) {
    const parent = await directory('Choose where to clone ' + name)
    if (!parent) return null
    library.open(await clone(name, parent))
    return library.data
  },
  enableFullAccess: async (scope, owner) => {
    if (queue.rows.has(scope.id) && !agent.active.has(scope.id))
      throw Error('Finish queued messages before enabling full access.')
    const granted = await agent.enableFullAccess(scope, async () => {
      // The preload confirms the hold before forwarding this request.
      return !owner.isDestroyed() && owner.view.current === scope.project
    })
    if (granted) rememberFullAccess(scope.id, true)
    return granted
  },
  // The renderer can only ask for access the user already turned on by hand.
  restoreFullAccess: async (scope) =>
    savedAccess().canRestore(scope) &&
    !queue.rows.has(scope.id) &&
    agent.enableFullAccess(scope, async () => savedAccess().canRestore(scope)),
  leaveFullAccess: (id) => {
    rememberFullAccess(id, false)
    for (const key of new Set([id, ...agent.leavingFullAccess(id)])) queue.disableFullAccess(key)
    agent.leaveFullAccess(id)
  },
  disableFullAccess: (id) => queue.disableFullAccess(id),
  compare: (options) =>
    require('./compare.cjs').compare(
      { library, models, queue, ask, dir: app.getPath('userData') },
      options
    ),
  async send(options, source) {
    options = agent.withConnections(options)
    const candidate = preemptive.submit(source, options, screenLocked === false ? agent : undefined)
    source.preload?.clear()
    // Validate plugin attachments before the renderer clears a draft or enqueues it.
    if (options.tags?.some((t) => t.kind === 'plugin')) {
      const tags =
        options.accessToken === undefined
          ? options.tags
          : [
              { kind: 'builtin', id: 'computer' },
              { kind: 'builtin', id: 'browser' },
              ...options.tags.filter((t) => t.kind !== 'builtin'),
            ]
      await tools.context(tags, contextRoot(options.project), options.mode)
    }
    // Wait for a pass already being refreshed on launch, without delaying other models.
    if (!options.shell && !candidate?.takeWriting && vault.needsSync(options.model)) {
      if (accountSync.pending) await accountSync.pending.catch(() => {})
      else if (!accountSync.needsSignIn && !accountSync.busy && !agent.active.size && !agent.consults.size)
        await accountSync.sync().catch(() => {})
    }
    try {
      const chat = await queue.send(options, candidate)
      if (!options.id && chat?.id && agent.moveDraftGrant(options.project, chat.id))
        rememberFullAccess(chat.id, true)
      return chat
    } catch (error) {
      candidate?.cancel()
      throw error
    }
  },
  history: (id) => agent.history(id),
  react: (id, messageId, emoji) => agent.react(id, messageId, emoji),
  stop: (id) => agent.stop(id),
  respond: (id, allow) => agent.respond(id, allow),
  editorAccessibility: () => app.accessibilitySupportEnabled,
  editorSnippets: (file) => integrations.packs.snippets(file),
  editorLanguage: (file) => integrations.packs.language(file),
  async pluginPacks(action, value) {
    const packs = integrations.packs
    switch (action) {
      case 'list':
        return packs.list()
      case 'language-servers':
        return packs.languageServers()
      case 'catalog':
        return packs.catalog.list()
      case 'catalog-art':
        return packs.catalog.artwork(value)
      case 'catalog-refresh':
        return packs.catalog.refresh(value)
      case 'catalog-scan':
        return packs.catalog.scan()
      case 'catalog-add':
        return packs.catalog.add(value)
      case 'catalog-remove':
        return packs.catalog.remove(value)
      case 'catalog-inspect':
        return packs.inspectCatalog(value)
      case 'catalog-batch':
        return packs.reviewBatch(value, true)
      case 'batch-preview':
        return packs.batchPreview(value)
      case 'catalog-pick': {
        const { filePaths } = await dialog.showOpenDialog(window, {
          title: 'Choose a plugin source',
          properties: ['openFile', 'openDirectory', 'showHiddenFiles', 'multiSelections'],
          filters: [{ name: 'Marketplace manifests', extensions: ['json'] }],
        })
        return filePaths.length ? packs.catalog.scan(filePaths) : null
      }
      case 'scan':
        return packs.scan()
      case 'review-batch':
        return packs.reviewBatch(value)
      case 'import-batch':
        return packs.importBatch(value, ask)
      case 'cancel-batch':
        if (packs.batch?.token === value) packs.batch = null
        return true
      case 'installed':
        return packs.installed(value)
      case 'inspect':
        return packs.inspect(value)
      case 'install':
        return packs.install(value, ask)
      case 'remove':
        return packs.remove(value, ask)
      case 'pick': {
        const { filePaths } = await dialog.showOpenDialog(window, {
          title: 'Inspect a local plugin',
          properties: ['openFile', 'openDirectory', 'showHiddenFiles'],
          filters: [
            {
              name: 'Plugin files',
              extensions: [
                'json',
                'jsonc',
                'zip',
                'vsix',
                'md',
                'mdc',
                'markdown',
                'code-snippets',
                'tmTheme',
              ],
            },
          ],
        })
        return filePaths[0] ? packs.inspect(null, filePaths[0]) : null
      }
      default:
        throw Error('Unknown plugin action.')
    }
  },
  async selectionSize(tags) {
    if (!Array.isArray(tags) || !tags.length || tags.length > 1000)
      throw Error('Choose between 1 and 1,000 plugins and connections.')
    const saved = {
      plugin: new Map(integrations.plugins().map((row) => [row.id, row])),
      connection: new Map(connections.list().map((row) => [row.id, row])),
    }
    for (const item of tags) {
      const row = ['plugin', 'connection'].includes(item?.kind) && saved[item.kind].get(item.id)
      if (!row || row.disabled || row.name !== item.name)
        throw Error('A plugin or connection changed. Refresh Plugins and review the set.')
    }
    // Counting available definitions must never sign in, connect, or launch a process.
    return (await tools.context(tags, null, 'edit', true)).length
  },
  plugins: (browse) => integrations.plugins(browse),
  details: (id) => integrations.details(id),
  async pluginChange(id, install) {
    const row = integrations.details(id)
    if (
      !(await ask(
        (install ? 'Install ' : 'Uninstall ') + row.name + '?',
        install
          ? 'Studio stores these instructions locally. Selecting the plugin sends them to your model.'
          : 'Remove these instructions from Studio. Any original Markdown file stays on disk.',
        install ? 'Install' : 'Uninstall'
      ))
    )
      return false
    integrations.change(id, install)
    emit({ method: 'plugins/updated', params: {} })
    return true
  },
  async importPlugin() {
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Import a Markdown plugin',
      properties: ['openFile'],
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    const file = filePaths[0]
    if (
      !file ||
      !(await ask(
        'Import this plugin?',
        file +
          '\nStudio will copy its text. Selecting the plugin sends these instructions to your model. Only import files you trust.',
        'Import'
      ))
    )
      return false
    integrations.importFile(file)
    emit({ method: 'plugins/updated', params: {} })
    return true
  },
  external,
}
function createWindow(view = { key: '', current: library.data.current }) {
  const win = new BrowserWindow({
    title: 'OpenKey Studio',
    width: 1310,
    height: 852,
    minWidth: 520,
    minHeight: 620,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 19 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  // The first Chromium paint can be just the document background. Wait for
  // React's workspace commit too, but still reveal the reload UI on failure.
  const painted = Promise.withResolvers()
  const workspace = Promise.withResolvers()
  win.workspaceReady = workspace.resolve
  win.once('ready-to-show', () => painted.resolve())
  win.on('show', () => win.webContents.invalidate())
  win.on('restore', () => win.webContents.invalidate())
  win.webContents.once('did-finish-load', async () => {
    await Promise.race([
      Promise.all([painted.promise, workspace.promise]),
      delay(1500, undefined, { ref: false }),
    ])
    delete win.workspaceReady
    if (win.isDestroyed()) return
    win.show()
    if (!view.key)
      require('./agent-tools.cjs')
        .warmValidators()
        .catch((error) => log('Tool validation warm-up', error.message))
    // When Studio starts on a locked Mac, Electron can report idle and omit the show event.
    if (screenLocked !== undefined || !win.isVisible()) return
    computer({ action: 'lockStatus' })
      .then(({ locked }) => {
        if (screenLocked === undefined) setScreenLocked(locked)
      })
      .catch(() => {})
  })
  const syncFullscreen = () => win.webContents.send('studio:fullscreen', win.isFullScreen())
  win.on('enter-full-screen', syncFullscreen)
  win.on('leave-full-screen', syncFullscreen)
  win.webContents.on('did-finish-load', () => {
    syncFullscreen()
    if (screenLocked) win.webContents.send('studio:screen-locked', true)
  })
  win.webContents.on('render-process-gone', () => {
    win.preload?.clear()
    win.preload = null
    predict.cancel(win)
    preemptive.reset(win)
    panes.forget(win)
  })
  win.webContents.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) {
      preemptive.reset(win)
      panes.forget(win)
    }
  })
  win.on('blur', () => {
    // Retain local file matching, discard speculative replies and the writer.
    preemptive.reset(win)
  })
  win.on('closed', () => {
    predict.cancel(win)
    win.preload?.clear()
    localCode.cancel(win)
    preemptive.reset(win)
    panes.forget(win)
    windows.delete(win)
    closed.push(view)
    if (closed.length > 12) closed.shift()
    if (window === win) window = [...windows].at(-1)
    for (const [id, owner] of owners) if (owner === win) terminals.close(id)
    microphones.delete(win)
    if (!windows.size) {
      tools?.browsers.closeAll()
      previews.closeAll()
      require('./mcp-view.cjs').closeApps()
    }
  })
  win.on('close', (e) => {
    if (background?.hide(win, windows.size === 1)) {
      e.preventDefault()
      // Only a closed window gets a new chat. Focusing or unminimizing
      // an open window must leave the current conversation alone.
      win.once('show', () => win.webContents.send('studio:event', { method: 'chat/new' }))
      return
    }
    if (
      windows.size === 1 &&
      (busy() || openBot.view) &&
      dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['Keep working', 'Quit'],
        cancelId: 0,
        message: openBot.view
          ? 'Quit Studio and stop agents, active chats, tasks and terminals?'
          : 'Quit Studio and stop active chats, tasks and terminals?',
        detail:
          openBot.view && !background.enabled
            ? 'To keep agents working after you close the window, turn on Keep running in the background in Settings → General.'
            : '',
      }) === 0
    ) {
      e.preventDefault()
      background.quitting = false
    }
  })
  win.view = view
  windows.add(win)
  window = win
  win.on('focus', () => {
    window = win
    if (accountSync?.lastSync && Date.now() - accountSync.lastSync > 60000)
      handlers.refreshAccount().catch(() => {})
  })
  win.webContents.on('console-message', (d) => log('renderer ' + d.level, d.message))
  win.webContents.on('render-process-gone', (_e, d) => log('renderer exited', d.reason))
  win.webContents.once('did-finish-load', () => {
    if (!view.key && process.argv.includes('--studio-service'))
      service().catch((e) => log('service', e.message))
  })
  win.loadFile(path.join(__dirname, '../build/index.html'), {
    query: {
      view: view.key,
      chat: view.chat || '',
      // The primary window offers setup once per Studio profile, across app updates.
      setup:
        !view.key && !view.chat && !process.argv.includes('--studio-service')
          ? process.env.STUDIO_DATA_DIR
            ? process.env.STUDIO_TEST_SETUP || ''
            : app.isPackaged
              ? '1'
              : ''
          : '',
    },
  })
}
app.setName('OpenKey Studio')
// Keep development, OpenCode Studio and the previous standalone Mac app independent.
const studioData = process.env.STUDIO_DATA_DIR
  ? path.resolve(process.env.STUDIO_DATA_DIR)
  : path.join(
      app.getPath('appData'),
      app.isPackaged ? 'OpenKey Studio (OpenCode)' : 'OpenKey Studio Development'
    )
fs.mkdirSync(studioData, { recursive: true, mode: 0o700 })
app.setPath('userData', studioData)
const { LocalCompletion } = require('./local-completion.cjs')
const localCode = new LocalCompletion(studioData)
const { Predict } = require('./predict.cjs')
const predict = new Predict(
  path.join(app.getPath('appData'), 'OpenKey Studio', 'LocalPredict'),
  studioData,
  (params) => broadcast({ method: 'predict/settings', params })
)
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('open-url', (event, raw) => {
    if (!raw.startsWith('openkey-studio://')) return
    event.preventDefault()
    const text = require('./prompt-link.cjs').promptFromURL(raw)
    if (!text) return
    linkedDraft = text
    if (window && !window.isDestroyed()) {
      window.show()
      window.focus()
      window.webContents.send('studio:event', { method: 'draft/link', params: {} })
    }
  })
  app.on('second-instance', (_e, argv) => {
    importPhonePushArgs(argv)
    const serviceLaunch = argv.includes('--studio-service')
    if (cli && serviceLaunch) service().catch((e) => log('service', e.message))
    const project = argv.find((s) => s.startsWith('--project='))?.slice(10)
    if (library && project) {
      try {
        const opened = library.open(project)
        if (window?.view) {
          if (window.view.current !== opened.id) preemptive.writing.close(window)
          window.view.current = opened.id
        }
        window?.webContents.send('studio:event', { method: 'library/changed', params: {} })
      } catch (e) {
        log('open project', e.message)
      }
    }
    if (window?.isVisible() && !serviceLaunch && !argv.some((arg) => arg.startsWith('openkey-studio://')))
      window.webContents.send('studio:event', { method: 'chat/new' })
    window?.restore()
    window?.show()
    window?.focus()
  })
  app
    .whenReady()
    .then(async () => {
      const initial = powerMonitor.getSystemIdleState(1)
      if (process.platform !== 'darwin' || initial !== 'idle') screenLocked = initial === 'locked'
      powerMonitor.on('suspend', () => {
        predict.controller?.abort()
        predict.stop()
      })
      powerMonitor.on('lock-screen', () => setScreenLocked(true))
      powerMonitor.on('unlock-screen', () => setScreenLocked(false))
      const recording = (wc, p) => p === 'media' && microphones.has(trusted(wc))
      const clipboardWrite = (wc, p) => p === 'clipboard-sanitized-write' && !!trusted(wc)
      if (!process.env.STUDIO_DATA_DIR) {
        const network = session.fromPartition('openkey-api', { cache: false })
        network.setPermissionRequestHandler((_window, _permission, reply) => reply(false))
        require('./openkey.cjs').useTransport(network)
      }
      studioVideo = require('./roblox-stream.cjs').robloxStream(session.defaultSession, (frame) =>
        !screenLocked && [...windows].some((win) => !win.isDestroyed() && win.webContents.mainFrame === frame)
      )
      session.defaultSession.setPermissionRequestHandler((wc, p, cb, d) =>
        cb(
          studioVideo.permits(wc, p) ||
            clipboardWrite(wc, p) ||
            (recording(wc, p) && d.mediaTypes?.join() === 'audio')
        )
      )
      session.defaultSession.setPermissionCheckHandler(
        (wc, p, _origin, d) =>
          studioVideo.permits(wc, p) ||
          clipboardWrite(wc, p) ||
          (recording(wc, p) && d.mediaType === 'audio')
      )
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          {
            label: 'OpenKey Studio',
            submenu: [
              { role: 'about' },
              {
                label: 'Settings…',
                accelerator: 'CmdOrCtrl+,',
                click: () =>
                  window?.webContents.send('studio:event', { method: 'settings/open', params: {} }),
              },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'quit' },
            ],
          },
          { role: 'editMenu' },
          {
            label: 'View',
            submenu: [
              {
                label: 'Agents',
                accelerator: 'CmdOrCtrl+Alt+O',
                click: () => window && openBot.toggle(window, models),
              },
              {
                label: 'New Studio window',
                accelerator: 'CmdOrCtrl+Shift+N',
                click: () => handlers.newWindow(),
              },
              {
                label: 'Reopen closed window',
                accelerator: 'CmdOrCtrl+Alt+Shift+T',
                click: () => {
                  if (closed.length) handlers.newWindow(true)
                },
              },
              { role: 'resetZoom' },
              { role: 'zoomIn' },
              { role: 'zoomOut' },
              { role: 'togglefullscreen' },
            ],
          },
          { role: 'windowMenu' },
        ])
      )
      const data = app.getPath('userData')
      fs.mkdirSync(data, { recursive: true, mode: 0o700 })
      const reopen = () => {
        if (window && !window.isDestroyed()) {
          window.show()
          window.focus()
        }
      }
      background = new (require('./background.cjs').Background)(app, data, reopen)
      app.on('activate', reopen)
      library = new Library(data)
      vault = new Vault(data, safeStorage, configuredKey)
      configuredKey = ''
      connections = new Connections(data, safeStorage, async (raw, provider) => {
        const url = new URL(raw)
        if (url.protocol !== 'https:' || url.username || url.password)
          throw Error('Unsupported authorization URL.')
        if (
          provider &&
          (url.origin === new URL(links[provider]).origin ||
            (provider === 'Mobbin' &&
              url.origin === 'https://ujasntkfphywizsdaapi.supabase.co' &&
              url.pathname === '/auth/v1/oauth/authorize') ||
            (provider === 'Airtable' && url.origin === 'https://airtable.com') ||
            (provider === 'Figma' && url.origin === 'https://www.figma.com') ||
            (provider === 'Supabase' &&
              url.origin === 'https://api.supabase.com' &&
              url.pathname === '/v1/oauth/authorize') ||
            (provider === 'Vercel' &&
              url.origin === 'https://vercel.com' &&
              url.pathname === '/oauth/device'))
        )
          return external(url.href)
        const { response } = await dialog.showMessageBox(window, {
          message: 'Authorize this connection?',
          detail:
            url.origin +
            '\nOpen this provider in your browser or copy a temporary authorization link. Keep it private.',
          buttons: ['Open browser', 'Copy sign-in link', 'Cancel'],
          cancelId: 2,
          defaultId: 0,
        })
        if (response === 1) return require('electron').clipboard.writeText(url.href)
        if (response === 0) return external(url.href)
        throw Error('Sign-in cancelled.')
      })
      connections.unattended = () => unattended.getStore()
      connections.accountApps = async () => (await handlers.connections(true)).accountApps
      connections.changed = () => emit({ method: 'connection/updated', params: {} })
      connections.migrate(library)
      integrations = new Integrations(data)
      try {
        require('./plugin-defaults.cjs').installDefaults(data, integrations, connections)
      } catch (error) {
        console.warn('Could not install bundled plugins.', error.code || error.name)
      }
      integrations.packs = new (require('./plugin-packs.cjs').PluginPacks)(data)
      let migratedSignIns = []
      try {
        migratedSignIns = JSON.parse(
          fs.readFileSync(path.join(app.getPath('userData'), 'migrate-state.json'), 'utf8')
        ).signIns
      } catch {}
      if (!Array.isArray(migratedSignIns)) migratedSignIns = []
      tools = new Toolkit(data, connections, integrations)
      tools.requestComputerAccess = requestComputerAccess
      openBot.tools = tools
      openBot.approve = async (detail) => {
        if (!(await ask('Allow this Agents request?', detail, 'Allow once')))
          throw Error('Request declined.')
      }
      tools.browsers.embed = (tab, thread, url) =>
        panes.browser(tab, thread, library.chat(thread).project, url)
      tools.browsers.canEmbed = (thread) => panes.canEmbed(thread)
      tools.computer.invoke = desktopInvoker(computer, windows)
      if (process.platform === 'darwin')
        tools.computer.pointer = new (require('./pointer.cjs').Pointer)({
          BrowserWindow,
          screen: require('electron').screen,
        })
      runtimes = new (require('./runtimes.cjs').Runtimes)(data)
      claude = new (require('./claude-account.cjs').ClaudeAccount)({
        dir: data,
        sharedHome: migratedSignIns.includes('claude'),
        runtimes,
        emit: (params) => broadcast({ method: 'claude/status', params }),
      })
      openBot.claudeConfig = () => claude.configHome()
      gemini = new (require('./gemini-account.cjs').GeminiAccount)({
        dir: data,
        sharedHome: migratedSignIns.includes('gemini'),
        runtimes,
        notify: (status, changed) => {
          broadcast({ method: 'gemini/status', params: status })
          if (changed) broadcast({ method: 'keys/updated', params: {} })
        },
      })
      chatgpt = new (require('./chatgpt-account.cjs').ChatGPTAccount)({
        dir: data,
        runtimes,
        codexHome: process.env.STUDIO_DATA_DIR
          ? undefined
          : path.isAbsolute(process.env.CODEX_HOME || '')
            ? process.env.CODEX_HOME
            : path.join(app.getPath('home'), '.codex'),
        openExternal: (url) => {
          if (!app.isPackaged || process.platform !== 'darwin' || process.env.STUDIO_DATA_DIR)
            return shell.openExternal(url)
          return require('node:util')
            .promisify(require('node:child_process').execFile)('/usr/bin/open', ['-a', 'Safari', url])
            .catch(() => shell.openExternal(url))
        },
        clearApps: () => {
          appDirectoryError = ''
          chatgptApps?.clear()
        },
        notify: (status, changed) => {
          broadcast({ method: 'chatgpt/status', params: status })
          if (status.state === 'ready') chatgptApps?.restore().catch(() => {})
          if (changed) broadcast({ method: 'keys/updated', params: {} })
        },
      })
      codexCloud = new (require('./codex-cloud.cjs').CodexCloud)({
        dir: data,
        runtimes,
        chatgpt,
        resolveProject: (id) => {
          try {
            return library.project(id).root
          } catch {
            return ''
          }
        },
        notify: (run) => broadcast({ method: 'codexCloud/changed', params: { run } }),
      })
      connections.chatgptApps = chatgptApps = new (require('./chatgpt-apps.cjs').ChatGPTApps)({
        changed: () => connections.changed?.(),
        dir: data,
        owner: () => !chatgpt.local && !chatgpt.sessionOnly && chatgpt.account?.id,
        server: () => chatgpt.appServer(),
        openExternal: (url) => shell.openExternal(url),
      })
      // Custom profiles and tests must never inherit the user's terminal account.
      const terminalModels =
        app.isPackaged && process.platform === 'darwin' && !process.env.STUDIO_DATA_DIR
          ? new (require('./cli-models.cjs').CliModels)(
              path.join(app.getPath('home'), '.openkey', 'models.json')
            )
          : null
      models = new Models(data, safeStorage, vault, chatgpt, terminalModels, gemini)
      agent = new Agent(data, library, models, require('./stream.cjs').paceUpdates(emit), tools)
      agent.tools.searchChatGPTAvailable = () => !!chatgpt.account
      agent.tools.searchChatGPT = (query, signal) =>
        require('./chatgpt-search.cjs').searchWithChatGPT(chatgpt.appServer(), query, signal)
      agent.codexCloud = codexCloud
      agent.predict = predict
      predict.locked = screenLocked
      crew = agent.crew = new (require('./crew.cjs').Crew)(data, agent)
      tools.controlStop = new ControlStop(require('electron').globalShortcut, (id) => agent.stop(id))
      tools.controlActive = (threadId) => emit({ method: 'studio/control', params: { threadId } })
      accountSync = new AccountSync({
        store: new SessionStore(data),
        vault,
        canApply: () => !agent.active.size && !agent.consults.size,
        open: (url) => shell.openExternal(url),
        notify: (status) => {
          broadcast({ method: 'account/status', params: status })
          if (status.state === 'ready') broadcast({ method: 'keys/updated', params: {} })
        },
      })
      powerMonitor.on('resume', () => {
        accountSync.workspace.announce()
        if (!accountSync.needsSignIn) handlers.refreshAccount().catch(() => {})
      })
      agent.removeArtifact = async (id, item, signal) => {
        if (!(await confirmRemove(item))) throw Error('Action declined.')
        signal.throwIfAborted()
        bundleShares.stop(bundleKey(id, item.id))
        delete item.artifact
      }
      agent.moveChat = async (current, op, turns, signal) => {
        const target = library.chat(op.id || current.id)
        const project = current.project
        const folder = op.folder
        const check = async () => {
          const rows = await handlers.trees(project)
          signal.throwIfAborted()
          if (
            folder === root(project) ||
            !rows.some((t) => t.folder === folder) ||
            fs.realpathSync(folder) !== folder
          )
            throw Error('Choose another Git worktree.')
          if (
            library.chat(target.id) !== target ||
            target.project !== project ||
            target.archived ||
            agent.consults.has(target.id) ||
            (target !== current && agent.active.has(target.id)) ||
            queue.rows.has(target.id)
          )
            throw Error('Choose a project chat without pending work.')
        }
        await check()
        if (
          !(await ask(
            'Move “' + target.title + '” to this worktree?',
            folder +
              '\nThe history will remain with the chat. Future requests can include earlier messages. This clears access grants and stops background commands for the chat.' +
              (target === current ? ' This reply will end.' : ''),
            'Move chat'
          ))
        )
          throw Error('Action declined.')
        await check()
        require('./commands.cjs').relocate(
          { library, agent, reset },
          target,
          folder,
          target === current ? turns : agent.history(target.id, true)
        )
        emit({ method: 'library/changed', params: {} })
        emit({ method: 'navigate', params: { threadId: target.id } })
        return target === current
      }
      cli = new LocalCommands({
        agent,
        connections,
        version: app.getVersion(),
        ask,
        tools: {
          knowledge: handlers.knowledge,
          taskBoard: handlers.taskBoard,
          workflows: handlers.workflows,
          reviewNotes: handlers.reviewNotes,
          projectTools: handlers.projectTools,
          codeContext: handlers.codeContext,
        },
        panel: (name) => {
          if (!window || window.isDestroyed()) throw Error('Open the Studio window first.')
          window.show()
          window.webContents.send('studio:event', { method: 'panel/open', params: { name } })
        },
        navigate: (chat) => {
          if (!window || window.isDestroyed()) return
          window.show()
          window.webContents.send('studio:event', { method: 'navigate', params: { threadId: chat.id } })
        },
      })
      queue = new Queue(agent, emit)
      phone = new (require('./phone.cjs').Phone)({
        dir: data,
        library,
        agent,
        queue,
        models: () => models.list(),
        crew,
        plugins: () => integrations.plugins(),
        phoneConnections: () => connections.phoneRows(),
        chatCreated: (chat) => broadcast({ method: 'chat/updated', params: { threadId: chat.id, chat } }),
        bundledGuides: () => integrations.plugins(true),
        installGuide: async (id, valid) => {
          const guide = integrations.plugins(true).find((row) => row.id === id && !row.installed)
          if (!guide || !(await ask('Install ' + guide.name + ' for this iPhone?',
            'Studio stores the bundled instructions locally. Selecting this plugin sends its instructions to the model.',
            'Install')) || !valid()) return false
          integrations.change(id, true)
          return true
        },
        compare: (options) =>
          require('./compare.cjs').compare({ library, models, queue, ask, dir: data }, options),
        sequences: () => sequences,
        usage: () =>
          require('./phone.cjs').phoneUsage(chatgpt.status(), accountSync.status().profile),
        version: app.getVersion(),
        storage: require('./credentials.cjs').quietStorage(safeStorage),
        workspace: accountSync.workspace,
        chatgpt,
        approveChatGPT: async (code, signal) => {
          const owner = window
          if (screenLocked || signal.aborted || !owner || owner.isDestroyed()) return false
          owner.show()
          const { response } = await dialog.showMessageBox(owner, {
            type: 'question',
            message: 'Sign in to ChatGPT from your iPhone?',
            detail: 'Only allow if your iPhone shows ' + code + '. Finish on OpenAI’s site on your iPhone. Studio will keep the ChatGPT connection on this Mac and paired devices can use the plan. Studio may download Codex to continue.',
            buttons: ['Cancel', 'Allow'],
            defaultId: 0,
            cancelId: 0,
            signal,
          })
          return response === 1 && !screenLocked && !signal.aborted && !owner.isDestroyed()
        },
        // Never delegate trust to ask(), which supports unattended tasks.
        approveAccount: async (code, signal, visual) => {
          const owner = window
          if (screenLocked || signal.aborted || !owner || owner.isDestroyed()) return false
          owner.show()
          const method = visual ? await require('./visual-pair.cjs').showScan(owner, signal, visual) : 'code'
          if (!method || screenLocked || signal.aborted || owner.isDestroyed()) return false
          const parent = method === 'scan' ? visual.window : owner
          if (!parent || parent.isDestroyed()) return false
          const { response } = await dialog.showMessageBox(parent, {
            type: 'question',
            message: method === 'scan' ? 'Allow this iPhone?' : `Allow iPhone ${code}?`,
            detail: (method === 'scan' ? 'Scan verified. ' : 'Match the code on your phone. ') +
              'Allows chats, Mac actions, approvals and paid models.',
            buttons: ['Cancel', 'Allow'],
            defaultId: 0,
            cancelId: 0,
            signal,
          })
          return response === 1 && !screenLocked && !signal.aborted && !owner.isDestroyed() && !parent.isDestroyed()
        },
        grantFullAccess: async (scope) => {
          const granted = await agent.enableFullAccess(scope, async () => true)
          if (!granted) return null
          rememberFullAccess(scope.id, true)
          return agent.grants.get(scope.id || scope.project)
        },
        leaveFullAccess: (id) => {
          rememberFullAccess(id, false)
          for (const key of new Set([id, ...agent.leavingFullAccess(id)])) queue.disableFullAccess(key)
          agent.leaveFullAccess(id)
        },
        notify: (status) => broadcast({ method: 'phone/status', params: status }),
        isWindowFocused: () => !!window && !window.isDestroyed() && window.isFocused(),
      })
      importPhonePushArgs(pendingPhonePushArgs || process.argv)
      pendingPhonePushArgs = null
      phone.restore().catch((error) => log('Phone listener unavailable', error.message))
      schedules = new Schedules(data, agent, ask)
      sequences = new (require('./sequences.cjs').Sequences)(agent, ask)
      agent.schedules = schedules
      watches.fixes = new (require('./pr-fix.cjs').Fixes)({ agent, home: data, ask, notify: prChanged })
      scheduleTimer = setInterval(() => {
        // Also pick up purchases made on another device while Studio stays open.
        if (
          (accountSync.state === 'error' && !accountSync.needsSignIn && accountSync.store.exists()) ||
          (window?.isFocused() && accountSync.state === 'ready' && Date.now() - accountSync.lastSync >= 300000)
        )
          handlers.refreshAccount().catch(() => {})
        if (!accountSync.busy && !window?.isDestroyed()) {
          crew.tick().catch((e) => console.error('Agent update failed', e.message))
          schedules.tick().catch((e) => console.error('Schedule update failed', e.message))
        }
      }, 30000)
      scheduleTimer.unref()
      terminals = new Terminals(
        (data) => {
          const owner = owners.get(data.id)
          if (owner && !owner.isDestroyed()) owner.webContents.send('studio:terminal', data)
          if (data.stopped || ('exitCode' in data && !data.watching)) owners.delete(data.id)
        },
        (project) => projectChanged(project, false, true)
      )
      if (process.platform === 'darwin') app.dock.setIcon(path.join(__dirname, '../build/icon.png'))
      lidSleep = new (require('./lid-sleep.cjs').LidSleep)({
        file: path.join(app.getPath('userData'), 'lid-sleep.json'),
      })
      await lidSleep.restore().catch((error) => log('Could not restore lid-close sleep setting', error.message))
      for (const arg of process.argv.filter((s) => s.startsWith('--project='))) library.open(arg.slice(10))
      library.ensureSelection()
      // Let local engine startup overlap the first window and account sync.
      // No prompt, model discovery, key decryption or paid request is needed.
      if (vault.keys.some((row) => !row.hidden) || terminalModels?.entries().length) {
        agent.engine.warm(library.project(library.data.current).root).catch(() => {})
        require('./openkey.cjs').preconnect()
        // Give the loopback listener a chance to spawn OpenCode before
        // synchronous window construction. Never wait for engine readiness.
        await new Promise((resolve) => setImmediate(resolve))
      }
      extra = desktop({
        parent: () => window,
        signingIn: () => accountSync.busy,
        handlers,
        agent,
        cli,
        connections,
        models,
        ask,
        vault,
        busy,
        emit,
        schedules,
      })
      Object.assign(handlers, extra.handlers)
      log('Studio started', app.getVersion())
      process.on('warning', (warning) => log('Process warning', warning.message))
      process.on('uncaughtExceptionMonitor', (error) => log('Process error', error.stack))
      app.on('child-process-gone', (_e, d) => log(d.type, d.reason))
      for (const key of ['warn', 'error', 'info', 'log']) {
        const write = console[key].bind(console)
        console[key] = (...args) => {
          log('Main · ' + key, require('node:util').format(...args))
          write(...args)
        }
      }
      ipcMain.handle('studio:invoke', async (event, key, args) => {
        const source = trusted(event.sender)
        const isPrefs =
          key === 'saveClient' &&
          settingsWindow &&
          !settingsWindow.isDestroyed() &&
          event.senderFrame === settingsWindow.webContents.mainFrame
        if (
          (!isPrefs && (!source || event.senderFrame !== source.webContents.mainFrame)) ||
          (!Object.hasOwn(handlers, key) &&
            ![
              'gameDev',
              'workspaceRendered',
              'openBot',
              'previewPane',
              'editorAssist',
              'projectDebug',
              'languageTools',
              'temporaryChat',
              'preemptive',
              'localCode',
              'predict',
            ].includes(key))
        )
          return { error: 'Unknown operation' }
        try {
          if (key === 'workspaceRendered') {
            source.webContents.invalidate()
            source.workspaceReady?.()
            return { value: true }
          }
          if (key === 'temporaryChat') {
            if (screenLocked && args[1] !== null) return { error: 'Unlock Studio to continue.' }
            preemptive.reset(source)
            source.preload?.clear()
            const { temporaryWindow } = require('./temporary-window.cjs')
            return { value: await temporaryWindow(source, event.senderFrame, models, args[0], args[1]) }
          }
          if (key === 'accountChat') {
            const [owner, body, request] = args
            const web = source.webContents
            const frame = event.senderFrame
            // Progress belongs to this requester alone. Never broadcast
            // private account text to other Studio windows or local tools.
            const progress =
              body?.op === 'send' && typeof request === 'string' && request.length === 36
                ? (preview) => {
                    if (web.isDestroyed() || web.mainFrame !== frame) return
                    web.send('studio:account-progress', { owner, request, preview })
                  }
                : undefined
            return { value: await handlers.accountChat(owner, body, progress) }
          }
          if (key === 'preemptive') {
            const [action, options] = args
            if (action === 'tools') {
              // No Folder can reuse in-memory labels without enlisting the draft or file planner.
              if (
                screenLocked ||
                !source.isFocused() ||
                !options?.project ||
                source.view.current !== options.project ||
                !library.project(options.project).noFolder ||
                !Array.isArray(options.ids) ||
                !options.ids.length ||
                options.ids.length > 1000 ||
                !options.ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 256) ||
                !['read', 'edit', 'full'].includes(options.mode)
              )
                return { value: false }
              tools.prepare(options.ids.map((id) => ({ kind: 'connection', id })), options.mode)
              return { value: true }
            }
            if (action === 'writing' || action === 'warmWriting') {
              if (screenLocked !== false || !source.preemptive) return { value: false }
              // Preparation is local and fire-and-forget. Never transfer the
              // helper response to a renderer before an actual Send.
              if (action === 'warmWriting') preemptive.writing.warm(source, agent, options)
              else preemptive.prepareWriting(source, agent, options).catch(() => {})
              return { value: true }
            }
            if (action === 'discard') {
              if (source.preload?.matches(options)) source.preload.clear()
              return { value: true }
            }
            if (action === 'files' || action === 'prepare' || action === 'restore' || action === 'status') {
              if (!source.preemptive || source.view.current !== options.project) return { value: false }
              if (action !== 'restore' && screenLocked) return { value: false }
              if (action === 'files' && !source.isFocused()) return { value: false }
              if (action === 'status')
                return { value: source.preload?.status(options) || { state: 'idle' } }
              if (action === 'prepare') {
                if (!source.preload?.matches(options) || typeof options.text !== 'string')
                  return { value: false }
                if (!options.text || options.text.length > draftLimit) {
                  source.preload.clear()
                  return { value: false }
                }
                if (options.tags?.length && source.isFocused())
                  tools.prepare(options.tags, options.mode, options.text)
                await source.preload.prepare(options)
                return { value: true }
              }
              preemptive.cancel(source)
              source.preload?.clear()
              source.preload = null
              const project = folderProject(options.project)
              const key = require('node:crypto')
                .createHash('sha256')
                .update(JSON.stringify([project.id, project.root]))
                .digest('hex')
              const saved = path.join(studioData, 'preload-' + key)
              if (action === 'files' && !options.enable) {
                fs.rmSync(saved, { force: true })
                for (const win of windows) {
                  if (win.preload?.project.id !== project.id) continue
                  preemptive.cancel(win)
                  win.preload.clear()
                  win.preload = null
                }
                return { value: false }
              }
              if (action === 'restore' && !fs.existsSync(saved)) return { value: false }
              const planner = predict.canBatch ? predict : null
              if (!planner && localCode.status() !== 'ready') throw Error('Install Local AI first.')
              if (
                action === 'files' &&
                !(await askIn(source)(
                  'Preload files from ' + project.name + '?',
                  'This Mac will remember your choice for this project across restarts and model changes. ' +
                    (planner
                      ? 'Studio uses local search for clear matches and Qwen3.5 for requested patch splits. ' +
                        (planner.reranker ? 'Qwen3 Reranker can compare ambiguous files. ' : '')
                      : 'While you type, Studio searches locally and uses Qwen for ambiguous matches. ') +
                    'Studio prepares up to six project excerpts, including related tests and styles. Each includes its path and up to seven lines. It can warm attached files and cached tool descriptions without executing tools. The selected model receives excerpts at Send. If you turn on early cloud replies, short drafts and excerpts can go to the model before Send. Filters can miss sensitive information. Enable only for code you can share.',
                  'Enable for this project'
                ))
              )
                return { value: false }
              if (action === 'files') {
                if (screenLocked || source.view.current !== options.project || !source.preemptive)
                  return { value: false }
                fs.writeFileSync(saved, '', { mode: 0o600 })
              }
              const { FilePreload } = require('./file-preload.cjs')
              source.preload = new FilePreload(project, options.model, localCode, planner)
              return { value: true }
            }
            if (
              action === 'start' &&
              source.preemptive &&
              !screenLocked &&
              source.isFocused() &&
              source.view.current === options.project &&
              !queue.rows.has(options.id)
            ) {
              return { value: await preemptive.start(source, agent, options) }
            }
            preemptive.cancel(source)
            if (action === 'configure') {
              preemptive.writing.close(source)
              source.preload?.clear()
              source.preload = null
              source.preemptive = prompterInstalled && ['balanced', 'aggressive'].includes(options)
              source.allowEarly = source.preemptive && args[2] === true
            }
            return { value: action === 'configure' && source.preemptive }
          }
          if (key === 'gameDev') {
            if (!source || screenLocked || isPrefs) throw Error('Open GameDev in Studio.')
            gameDev ??= require('./roblox.cjs').gameDev(connections, studioVideo)
            return { value: await gameDev(args[0], args[1], event.senderFrame) }
          }
          if (key === 'openBot') {
            if (args[0] === 'list') return { value: await openBot.list(models) }
            if (args[0] === 'theme') return { value: await openBot.theme(source, args[1]) }
            if (args[0] === 'layout') return { value: openBot.place(source, args[1], args[2], args[3]) }
            if (args[0] === 'go') return { value: await openBot.navigate(source, args[1], args[2]) }
            if (args[0] === 'menu') return { value: openBot.actions(source, ...args.slice(1)) }
            if (args[0] === 'close') return { value: openBot.owner === source && openBot.back() }
            openBot.toggle(source, models)
            return { value: true }
          }
          if (key === 'languageTools') {
            const [id, action, value] = args
            if (action !== 'stop' && source.view.current !== id)
              throw Error('Switch to this project first.')
            const choose = async () => {
              const { filePaths } = await dialog.showOpenDialog(source, {
                title: 'Choose a trusted language server',
                properties: ['openFile'],
              })
              return filePaths[0]
            }
            const ctx = {
              ...projectContext(id),
              owner: source,
              ask: askIn(source),
              choose,
              languageServers: () => handlers.pluginPacks('language-servers'),
            }
            const result = await languageTools(ctx, action, value)
            if (result?.changed) projectChanged(id)
            return { value: result }
          }
          if (key === 'projectDebug') {
            const [id, action, value] = args
            if (action !== 'stop' && source.view.current !== id)
              throw Error('Switch to this project first.')
            return {
              value: await projectDebug(
                { ...projectContext(id), owner: source, ask: askIn(source) },
                action,
                value
              ),
            }
          }
          if (key === 'predict') {
            const [action, channel, task, input] = args
            if (action === 'warm')
              return { value: !screenLocked && source.isFocused() && (await predict.warm()) }
            if (action === 'save') return { value: predict.save(channel, task) }
            if (action === 'files')
              return { value: await predict.files(source, folderProject(channel), task) }
            if (action === 'train' || action === 'install') {
              if (screenLocked) throw Error('Unlock this Mac to set up local AI.')
              return { value: predict.start(action, channel) }
            }
            if (action === 'cancelSetup') predict.controller?.abort()
            if (action === 'run') {
              if (screenLocked) throw Error('Unlock this Mac to run local AI.')
              if (channel === 'tools' && input?.project)
                return { value: await predict.ask(source, folderProject(input.project), task, input) }
              return { value: await predict.run(source, channel, task, input) }
            }
            if (action === 'cancel') predict.cancel(source, channel)
            if (action === 'unload') predict.stop()
            return { value: predict.status() }
          }
          if (key === 'localCode') {
            const [action, input] = args
            if (action === 'status') return { value: localCode.status() }
            if (action === 'download') {
              if (
                await askIn(source)(
                  'Download Qwen2.5-Coder for local suggestions?',
                  'Downloads the 531 MB base model from the Ollama registry. Nearby code stays on this Mac. No account or API key is needed.',
                  'Download'
                )
              )
                return { value: await localCode.download() }
              return { value: localCode.status() }
            }
            if (action === 'cancelDownload') localCode.install?.abort()
            if (action === 'stop') localCode.stop()
            if (action === 'cancel') localCode.cancel(source)
            if (action === 'warm' && localCode.status() === 'ready') localCode.start()
            if (action === 'complete') {
              if (source.view.current !== input.project) throw Error('Switch to this project first.')
              folderProject(input.project)
              return { value: await localCode.complete(source, input.before, input.after) }
            }
            return { value: localCode.status() }
          }
          if (key === 'editorAssist') {
            const [id, action, value] = args
            if (action !== 'cancel' && source.view.current !== id)
              throw Error('Switch to this project first.')
            const ctx = { project: folderProject(id), agent, ask: askIn(source), models, owner: source }
            return { value: await require('./editor-assist.cjs').editorAssist(ctx, action, value) }
          }
          if (key === 'previewPane') {
            const [project, action, data] = args
            if (source.view.current !== project && action !== 'close')
              throw Error('Switch to this project first.')
            const result = await panes.control(
              source,
              action === 'open' && data.folder !== undefined ? folderProject(project) : { id: project },
              action,
              data
            )
            return { value: action === 'frame' ? result : true }
          }
          if (key === 'microphone') {
            if (args[0] === true) microphones.add(source)
            else microphones.delete(source)
            return { value: true }
          }
          if (
            key.startsWith('terminal') &&
            key !== 'terminal' &&
            owners.has(args[0]) &&
            owners.get(args[0]) !== source
          )
            throw Error('Terminal belongs to another window.')
          const value =
            key === 'enableFullAccess'
              ? await handlers.enableFullAccess(args[0], source)
              : key === 'send'
                ? await handlers.send(args[0], source)
                : await handlers[key](...args)
          for (const id of guests.rooms.keys())
            if (!library.data.chats.some((c) => c.id === id && !c.archived)) guests.stop(id)
          if (key === 'terminal' && value) {
            if (source.isDestroyed()) await terminals.close(args[0])
            else owners.set(args[0], source)
          }
          const data =
            value === library.data ? value : value?.library === library.data ? value.library : null
          if (data && source) {
            const previous = source.view.current
            if (
              ['select', 'open', 'openTree', 'repoGroup', 'moveToTree', 'clone', 'transfer'].includes(
                key
              ) ||
              (key === 'command' && ['cd', 'chat', 'scratch', 'worktree'].includes(args[0])) ||
              !data.projects.some((p) => p.id === source.view.current)
            )
              source.view.current =
                key === 'command' && args[0] === 'cd' ? library.chat(args[1]).project : data.current
            const resolved = { ...data, current: source.view.current }
            if (previous !== source.view.current) preemptive.writing.close(source)
            if (key !== 'library')
              for (const other of windows)
                if (other !== source)
                  other.webContents.send('studio:event', { method: 'library/changed', params: {} })
            return { value: value === data ? resolved : { ...value, library: resolved } }
          }
          return { value }
        } catch (e) {
          // A temporary provider error can include an excerpt of the private request.
          if (key !== 'temporaryChat') log('Failure · ' + key, e.message)
          return { error: e.message, ...(typeof e.code === 'string' ? { code: e.code } : {}) }
        }
      })
      createWindow()
      // Serve cached models immediately, even offline. Only run once per launch.
      chatgpt.start()
      accountSync.sync().catch(() => {}) // A recoverable status is shown under OpenKey account.
    })
    .catch((e) => {
      dialog.showErrorBox('Cannot start Studio', e.message)
      app.quit()
    })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    codexCloud?.flush()
    if (!lidSleep?.enabled || lidQuit) return
    event.preventDefault()
    lidQuit = true
    lidSleep.set(false).catch((error) => log('Could not restore normal sleep on quit', error.message)).finally(() => app.quit())
  })
  let draining
  app.on('will-quit', (event) => {
    if (terminals?.tabs.size) {
      event.preventDefault()
      draining ??= terminals.dispose().then(() => app.quit())
      return
    }
    gemini?.shutdown()
    localCode.install?.abort()
    localCode.stop()
    predict.controller?.abort()
    predict.stop()
    closeProjectTools()
    closeProjectDebug()
    closeLanguageTools()
    clearInterval(scheduleTimer)
    accountSync?.cancel()
    phone?.dispose()
    accountSync?.workspace.disconnect()
    agent?.engine.close()
    running.clear()
    applySleepPolicy()
    chatgpt?.shutdown()
    claude?.cancel()
    for (const id of agent?.active.keys() || []) agent.stop(id)
    for (const c of agent?.consults.values() || []) c.abort()
    extra?.shutdown()
    cli?.close()
    openBot.close()
    vault?.credentials.clear()
    vault?.configured.clear()
    models?.credentials.clear()
    models?.cli?.clear()
    watches.close()
    companion.stop()
    guests.close()
    shares.close()
    bundleShares.close()
    connections?.close()
  })
}
