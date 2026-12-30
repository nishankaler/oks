const { app, BrowserWindow, Menu, safeStorage, session, WebContentsView } = require('electron')
const { EventEmitter } = require('node:events')
const { existsSync, mkdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { log } = require('./desktop.cjs')
const { quietStorage } = require('./credentials.cjs')

// Chromium requires these before app.ready, even when the workspace is loaded later.
const schemes = [
  'app',
  'attachment',
  'remote-attachment',
  'visual',
  'remote-visual',
  'game-engine',
  'video',
  'avatar',
  'remote-avatar',
  'server-logo',
  'remote-server-logo',
].map((name) => ({
  scheme: 'openbot-' + name,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: !name.endsWith('visual'),
    corsEnabled: name.endsWith('attachment') || name === 'game-engine',
    stream: name.endsWith('attachment') || name === 'visual' || name === 'video',
  },
}))

// Electron's app and session are process-wide. Scope OpenBot's profile, version,
// native assets and renderer permissions without changing the Studio defaults.
function scoped(target, values) {
  return new Proxy(target, {
    get(object, key) {
      if (Object.hasOwn(values, key)) return values[key]
      const value = object[key]
      return typeof value === 'function' ? value.bind(object) : value
    },
  })
}

const tools = {
  dashboard: 'Dashboard',
  workflows: 'Workflows',
  tasks: 'Threads',
  schedule: 'Schedule',
  library: 'Library',
  'game-studio': 'App Studio',
  crm: 'CRM',
  email: 'Email',
  marketplace: 'Agent marketplace',
  usage: 'Usage',
  credits: 'Credits',
  providers: 'Providers',
  'server-settings': 'Server settings',
  settings: 'Agent settings',
}

function rows(items) {
  return items.flatMap((item) => {
    if (typeof item?.id !== 'string' || typeof item.name !== 'string') return []
    const art = item.portrait
    const portrait =
      typeof art?.shape === 'string' && typeof art.expression === 'string' && typeof art.color === 'string'
        ? { shape: art.shape, expression: art.expression, color: art.color, flat: art.flat === true }
        : null
    return [{ id: item.id, name: item.name, unread: !!item.unread, state: item.state, portrait }]
  })
}

class Workspace extends EventEmitter {
  nav = {}
  async list(models) {
    // Expanding the sidebar starts the agent list without taking over the chat.
    this.starting ??= this.start(models)
    await this.starting
    return this.nav
  }
  async navigate(owner, action, id) {
    if (owner !== this.owner && this.starting) await this.toggle(owner)
    if (owner !== this.owner || !this.visible()) return
    if (this.inset?.drawer) this.dismissDrawer()
    this.view.webContents.focus()
    this.view.webContents.send('studio:agents-go', action, id)
  }
  dismissDrawer = () => this.owner?.webContents.send('studio:event', { method: 'openbot/dismiss' })
  actions(owner, x, y, kind, id) {
    if (!this.nav.agents && (owner !== this.owner || !this.visible())) return
    const action = (label, name) => ({ label, click: () => this.navigate(owner, name, id) })
    const group = (keys) =>
      keys.filter((key) => this.nav.tools?.includes(key)).map((key) => action(tools[key], key))
    const sections = [
      [
        action('New agent', 'new'),
        ...(this.nav.canChannel ? [action('New channel', 'create-channel')] : []),
        action('Organize agents', 'organize'),
      ],
      group([
        'dashboard',
        'workflows',
        'tasks',
        'schedule',
        'library',
        'game-studio',
        'crm',
        'email',
        'marketplace',
      ]),
      group(['usage', 'credits', 'providers', 'server-settings', 'settings']),
    ]
    const template =
      kind === 'agent'
        ? [
            ...(this.nav.canThread ? [action('New thread', 'new-thread')] : []),
            action('Edit agent', 'edit'),
            action('Organize agents', 'organize'),
          ]
        : kind === 'channel'
          ? [action('Edit channel', 'edit-channel'), action('Organize channels', 'organize')]
          : sections
              .filter((items) => items.length)
              .flatMap((items, i) => (i ? [{ type: 'separator' }, ...items] : items))
    const scale = owner.webContents.getZoomFactor()
    Menu.buildFromTemplate(template).popup({
      window: owner,
      x: Math.round(x * scale),
      y: Math.round(y * scale),
    })
  }
  update(data) {
    if (Array.isArray(data?.tools)) {
      this.nav.tools = Object.keys(tools).filter((key) => data.tools.includes(key))
      this.nav.page = Object.hasOwn(tools, data.page) ? tools[data.page] : undefined
      this.nav.ownSidebar = [
        'settings',
        'providers',
        'server-settings',
        'marketplace',
        'library',
        'email',
      ].includes(data.page)
    }
    if (typeof data?.panel === 'boolean' || data?.panel === null) this.nav.panel = data.panel
    if (Array.isArray(data?.agents) && Array.isArray(data.channels)) {
      Object.assign(this.nav, {
        agents: rows(data.agents),
        channels: rows(data.channels),
        canChannel: !!data.canChannel,
        canThread: !!data.canThread,
        selected: data.selected,
        setup: !!data.setup,
        cancel: !!data.cancel,
      })
      this.emit('agents', this.nav)
    }
    if (this.visible()) this.status('open')
  }
  toggle(owner, models) {
    if (this.owner === owner) return this.back()
    this.back()
    this.owner = owner
    this.inset = null
    this.studioMenu = Menu.getApplicationMenu()
    owner.on('resize', this.layout)
    owner.on('focus', this.focus)
    owner.on('blur', this.blur)
    owner.once('closed', this.back)
    this.status('loading')
    return this.list(models)
      .then(() => {
        if (owner !== this.owner) return
        this.view.setVisible(!!this.inset)
        owner.contentView.addChildView(this.view)
        this.layout()
        this.window.emit('show')
        this.focus()
        this.sync()
        this.status('open')
      })
      .catch((error) => {
        log('OpenBot startup', error.message)
        if (owner === this.owner) this.status('failed')
      })
  }
  status(state) {
    if (this.owner && !this.owner.isDestroyed())
      this.owner.webContents.send('studio:event', {
        method: 'openbot/status',
        params: { state, count: this.gateway?.provider()?.models.length || 0, nav: this.nav },
      })
  }
  sync() {
    this.gateway
      ?.sync()
      .then(() => {
        if (this.owner && this.visible()) this.status('open')
      })
      .catch((error) => log('OpenBot models', error.message))
  }
  visible = () => !!this.owner?.contentView.children.includes(this.view)
  focus = () => {
    if (!this.visible()) return
    if (this.menu) Menu.setApplicationMenu(this.menu)
    this.view.webContents.focus()
    this.window.emit('focus')
  }
  blur = () => {
    Menu.setApplicationMenu(this.studioMenu)
    this.window?.emit('blur')
  }
  back = () => {
    const owner = this.owner
    if (!owner) return
    owner.off('resize', this.layout)
    owner.off('focus', this.focus)
    owner.off('blur', this.blur)
    owner.off('closed', this.back)
    this.blur()
    this.status('closed')
    if (!owner.isDestroyed()) {
      if (this.visible()) owner.contentView.removeChildView(this.view)
      owner.webContents.focus()
    }
    this.owner = undefined
    this.window?.emit('hide')
  }
  theme(owner, { scale, ...colors }) {
    if (this.owner !== owner) return
    if (Number.isFinite(scale) && scale > 0 && scale !== this.scale) {
      this.scale = scale
      this.layout()
    }
    const vars = Object.entries(colors)
      .filter(([key, value]) => /^[a-z]+$/.test(key) && /^[a-z0-9#, .%()'"-]+$/i.test(value))
      .map(([key, value]) => '--studio-' + key + ':' + value)
    const css =
      ':root[data-studio]{' +
      '--studio-mark:url(data:image/svg+xml;base64,' +
      readFileSync(path.join(__dirname, '../build/agents-mark.svg'), 'base64') +
      ');' +
      vars.join(';') +
      '}' +
      readFileSync(path.join(__dirname, 'agents.css'), 'utf8')
    if (this.css === css) return
    this.css = css
    if (this.view && !this.view.webContents.isLoadingMainFrame()) return this.applyTheme()
  }
  async applyTheme() {
    if (!this.css) return
    const wc = this.view.webContents
    const previous = this.stylesheet
    this.stylesheet = await wc.insertCSS(this.css)
    if (previous) await wc.removeInsertedCSS(previous)
  }
  place(owner, x, y, covered = 0) {
    if (this.owner !== owner || !Number.isFinite(x) || !Number.isFinite(y)) return
    const scale = owner.webContents.getZoomFactor()
    this.inset = { x: Math.round(x * scale), y: Math.round(y * scale), drawer: Math.round(covered * scale) }
    this.layout()
  }
  layout = () => {
    if (!this.owner || !this.view || !this.inset) return
    const zoom = this.owner.webContents.getZoomFactor() * (this.scale || 1)
    const wc = this.view.webContents
    if (Math.abs(wc.getZoomFactor() - zoom) > 0.001) wc.setZoomFactor(zoom)
    const [width, height] = this.owner.getContentSize()
    const x = Math.max(0, Math.min(width - 1, this.inset.x))
    const y = Math.max(0, Math.min(height - 1, this.inset.y))
    const drawer = Math.min(this.inset.drawer, width - x - 1)
    this.view.setBounds({ x: x + drawer, y, width: width - x - drawer, height: height - y })
    this.view.setVisible(true)
    if (drawer / zoom !== this.drawer) {
      this.drawer = drawer / zoom
      wc.send('studio:agents-drawer', this.drawer)
    }
    this.window.emit('resize')
  }
  // The official controller targets a BrowserWindow. Its renderer and browser
  // children live in one movable view. The host owns close, resize and focus.
  createWindow = (options) => {
    const view = new WebContentsView({ webPreferences: options.webPreferences })
    this.view = view
    this.drawer = 0
    const wc = view.webContents
    wc.ipc.on('studio:agents-nav', (event, data) => {
      if (event.senderFrame === wc.mainFrame) this.update(data)
    })
    wc.ipc.on('studio:agents-dismiss', (event) => {
      if (event.senderFrame === wc.mainFrame && this.drawer) this.dismissDrawer()
    })
    wc.on('dom-ready', () => {
      this.stylesheet = undefined
      this.applyTheme().catch((error) => log('Agents theme', error.message))
    })
    wc.on('render-process-gone', (_, info) => log('OpenBot renderer', info.reason))
    const events = new EventEmitter()
    const bounds = () => {
      const area = view.getBounds()
      const parent = this.owner?.getContentBounds()
      return parent ? { ...area, x: parent.x, y: parent.y + area.y } : area
    }
    const window = Object.assign(events, {
      webContents: wc,
      contentView: view,
      loadURL: (...args) => wc.loadURL(...args),
      isDestroyed: () => wc.isDestroyed(),
      isVisible: () => this.visible() && this.owner.isVisible(),
      isFocused: () => this.visible() && this.owner.isFocused(),
      getBounds: bounds,
      getContentBounds: bounds,
      getNormalBounds: bounds,
      getContentSize: () => [view.getBounds().width, view.getBounds().height],
      setMinimumSize: () => {},
      show: () => this.owner?.show(),
      focus: this.focus,
      hide: this.back,
      close: this.back,
      isMinimized: () => this.owner?.isMinimized() ?? false,
      isFullScreen: () => this.owner?.isFullScreen() ?? false,
    })
    this.window = new Proxy(window, {
      get: (target, key) => {
        if (key in target) return target[key]
        const value = this.owner?.[key]
        return typeof value === 'function' ? value.bind(this.owner) : value
      },
    })
    this.layout()
    return this.window
  }
  async start(models) {
    const root = path.resolve(__dirname, '..')
    const resourcesPath =
      path.basename(root) === 'app.asar'
        ? path.resolve(root, '../OpenBot')
        : path.join(require('../scripts/openbot.cjs').bundle, 'Contents/Resources')
    const archive = path.join(resourcesPath, 'app.asar')
    if (!existsSync(archive)) throw Error('Build the OpenBot workspace before starting Studio.')
    const data = path.join(app.getPath('userData'), 'OpenBot')
    mkdirSync(data, { recursive: true, mode: 0o700 })
    const profile = session.fromPath(data)
    profile.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'agent-nav.cjs') })
    const { openBotModels } = require('./openbot-models.cjs')
    this.gateway = await openBotModels(models, this.tools, this.approve)
    const cli = require('./engine/runtime.cjs').runtime()
    const startup = Promise.withResolvers()
    const version = require(path.join(archive, 'package.json')).version
    globalThis.openKeyStudio = {
      ...this.gateway,
      resourcesPath,
      devin: require('./cli-provider.cjs').installed().devin,
      cli: cli.args.length ? undefined : cli.file,
      app: scoped(app, {
        getPath: (name) => (name === 'userData' ? data : app.getPath(name)),
        getVersion: () => version,
        getAppPath: () => archive,
        isPackaged: true,
      }),
      session: scoped(session, { defaultSession: profile }),
      safeStorage: quietStorage(safeStorage),
      createWindow: this.createWindow,
      windows: () => [
        ...(this.window ? [this.window] : []),
        ...BrowserWindow.getAllWindows().filter((win) => win.webContents.session === profile),
      ],
      parent: () => this.owner ?? null,
      sidebar: () => this.owner?.webContents.send('studio:event', { method: 'openbot/sidebar' }),
      back: this.back,
      settings: () => {
        const owner = this.owner
        this.back()
        owner?.webContents.send('studio:event', { method: 'settings/open', params: {} })
      },
      setMenu: (menu) => {
        this.menu = menu
        if (this.visible() && this.owner.isFocused()) Menu.setApplicationMenu(menu)
      },
      ready: startup.resolve,
      failed: startup.reject,
    }
    try {
      await import(pathToFileURL(path.join(archive, 'out/main/index.js')).href)
      await startup.promise
    } finally {
      delete globalThis.openKeyStudio
    }
  }
  close() {
    this.back()
    this.gateway?.close()
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close()
  }
}

module.exports = { Workspace, schemes }
