const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { browserApps } = require('./shared/apps.cjs')

// Each provider gets a new, private profile. Never attach to the user's
// everyday tabs or export cookies, form fields or sign-in URLs.
function directory(root, id) {
  if (!/^studio-[a-f0-9-]{36}$/.test(id)) throw Error('Invalid browser profile.')
  return path.join(root, 'app-profiles', id)
}
async function forget(root, id) {
  await fs.promises.rm(directory(root, id), { recursive: true, force: true, maxRetries: 3 })
}
const workspaces = {
  Asana: ['^/[01]/', '[role="navigation"], .Sidebar, [data-testid="sidebar"]'],
  GitHub: [
    '^/(dashboard|notifications|issues|pulls|orgs|[\\w.-]+/[\\w.-]+|search|$)',
    'meta[name="user-login"][content]:not([content=""])',
  ],
  Gmail: ['^/mail/u/\\d+/', '[role="main"], [role="navigation"]'],
  'Google Calendar': ['^/calendar/u/\\d+/', '[role="main"], [role="grid"]'],
  'Google Drive': ['^/drive/u/\\d+/', '[role="main"], [role="tree"]'],
  HubSpot: [
    '^/(home|contacts|reports-dashboard|dashboard|sales|marketing|crm|tasks|deals|objects)/\\d+',
    '#nav-skip,nav,[role="navigation"],[data-test-id="navigation"]',
  ],
  Slack: ['^/client/[A-Z0-9]+', '[data-qa="channel_sidebar"], [data-qa="team_menu"], .p-client_workspace'],
  Zoom: [
    '^/(meeting|webinar|recording|profile|user)(/|$)',
    '#leftMenu, .left-menu, a[href*="/profile"], a[href*="/signout"]',
  ],
}
function rules(name) {
  const [pathname, selector] = workspaces[name]
  return { origin: new URL(browserApps[name]).origin, pathname, selector }
}
// Runs only in the browser's isolated realm. Check again in the same task
// as each read, so a redirect to a login or another site cannot race a read.
function visiblePage({ origin, pathname, selector }, action, query) {
  if (
    location.origin !== origin ||
    !new RegExp(pathname).test(location.pathname) ||
    /\/(login|auth|signin|settings|security|oauth|password|account|tokens|secrets|authorize)(\/|$)/i.test(
      location.pathname
    ) ||
    !document.querySelector(selector) ||
    document.querySelector('input[type="password"],input[autocomplete="one-time-code"]')
  )
    return null
  if (action === 'verify') return true
  const text = (document.querySelector('[role="main"],main') || document.body).innerText
  if (action === 'find_on_page')
    return text
      .split('\n')
      .filter((x) => x.toLowerCase().includes(query.toLowerCase()))
      .slice(0, 80)
      .join('\n')
      .slice(0, 10000)
  return text.slice(0, 12000)
}
const searchTargets = {
  Gmail: (q) => 'https://mail.google.com/mail/u/0/#search/' + q,
  'Google Drive': (q) => 'https://drive.google.com/drive/u/0/search?q=' + q,
  'Google Calendar': (q) => 'https://calendar.google.com/calendar/u/0/r/search?q=' + q,
  GitHub: (q) => 'https://github.com/search?q=' + q,
}
function tool(name, description, query = false) {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: query ? { query: { type: 'string', minLength: 1, maxLength: 200 } } : {},
      required: query ? ['query'] : [],
      additionalProperties: false,
    },
  }
}
async function launch(dir) {
  const { launch } = require('../build/chrome.cjs')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return launch({
    channel: 'chrome',
    headless: false,
    pipe: true,
    userDataDir: dir,
    defaultViewport: null,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-background-mode',
      '--disk-cache-size=16777216',
    ],
    timeout: 30000,
    downloadBehavior: { policy: 'deny' },
  })
}
async function connectBrowser({ root, row, interactive, signal, start = launch, onClose }) {
  const name = row.app,
    home = browserApps[name]
  if (!home) throw Error('Choose a browser app.')
  const dir = directory(root, row.id)
  signal.throwIfAborted()
  const browser = await start(dir).catch(() => {
    throw Error('Could not open Google Chrome. Install Chrome or use MCP.')
  })
  let closing
  const close = () => (closing ||= browser.close().catch(() => {}))
  const cancel = () => {
    void close()
  }
  signal.addEventListener('abort', cancel, { once: true })
  const policy = rules(name)
  const expired = () => Error('Sign in to ' + name + ' in its Studio Chrome window and try again.')
  const read = async (page, action, query) => {
    if (!page || page.isClosed() || URL.parse(page.url())?.origin !== policy.origin) return null
    return page
      .mainFrame()
      .isolatedRealm()
      .evaluate(visiblePage, policy, action, query)
      .catch(() => null)
  }
  let page
  const verify = async () => browser.connected && (await read(page, 'verify')) === true
  async function waitForWorkspace(operation, prompt) {
    const deadline = Date.now() + (prompt ? 240000 : 15000)
    for (;;) {
      operation.throwIfAborted()
      if (!browser.connected) throw Error('Sign-in closed.')
      for (const tab of await browser.pages()) {
        if (await read(tab, 'verify')) {
          operation.throwIfAborted()
          page = tab
          return
        }
      }
      if (Date.now() > deadline) throw expired()
      await delay(600, undefined, { signal: operation })
    }
  }
  async function signIn(operation) {
    operation.throwIfAborted()
    if (!browser.connected) throw Error('Sign-in closed.')
    if (await verify()) return
    // Preserve a login already in progress. Leave unrelated tabs untouched.
    const url = page.isClosed() ? null : URL.parse(page.url())
    const login =
      url?.origin === policy.origin && /^\/(login|auth|signin|oauth|authorize)(\/|$)/i.test(url.pathname)
    const tab = login ? page : await browser.newPage()
    operation.throwIfAborted()
    await tab.bringToFront()
    operation.throwIfAborted()
    if (!login) void tab.goto(home, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
    await waitForWorkspace(operation, true)
  }
  try {
    signal.throwIfAborted()
    browser.once('disconnected', () => onClose?.())
    page = (await browser.pages())[0] || (await browser.newPage())
    await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {})
    await waitForWorkspace(signal, interactive)
    signal.throwIfAborted()
    const tools = [
      tool('read_page', 'Read visible text on the current signed-in ' + name + ' page.'),
      tool('find_on_page', 'Find matching lines on the current ' + name + ' page.', true),
      tool('open_home', 'Open the signed-in ' + name + ' home page in Chrome.'),
    ]
    if (searchTargets[name])
      tools.push(tool('search', 'Search ' + name + ' in the signed-in browser.', true))
    async function invoke(action, args, operation) {
      operation.throwIfAborted()
      const needsQuery = ['search', 'find_on_page'].includes(action)
      if (
        !tools.some((t) => t.name === action) ||
        Object.keys(args).some((k) => !needsQuery || k !== 'query') ||
        (needsQuery && (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 200))
      )
        throw Error('Invalid browser request.')
      if (!(await verify())) throw expired()
      if (action === 'open_home' || action === 'search') {
        const target = action === 'open_home' ? home : searchTargets[name](encodeURIComponent(args.query))
        operation.throwIfAborted()
        await page.bringToFront()
        await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {
          throw expired()
        })
        await page.waitForNetworkIdle({ idleTime: 600, timeout: 5000, signal: operation }).catch(() => {})
      }
      operation.throwIfAborted()
      const result = await read(page, action, args.query)
      if (result === null) throw expired()
      return JSON.stringify({ app: name, text: result })
    }
    return { tools, client: { close, invoke, verify, signIn } }
  } catch (error) {
    await close()
    signal.throwIfAborted()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
module.exports = { connectBrowser, forget, rules, visiblePage }
