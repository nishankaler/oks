const { Ajv } = require(process.versions.electron ? '../build/ai-sdk.cjs' : './ai-sdk.mjs')
const timers = require('node:timers/promises')
const ajv = new Ajv({ ownProperties: true })
const validators = new WeakMap()

const str = { type: 'string' }
const bool = { type: 'boolean' }
const num = { type: 'integer' }
const obj = { type: 'object' }
const array = (items) => ({ type: 'array', items })
const choice = (...values) => ({ type: 'string', enum: values })
const fields = (properties, required = []) => ({ type: 'object', properties, required })
const tool = (name, description, properties = {}, required) => ({
  name,
  description,
  inputSchema: fields(properties, required),
})
const query = { query: str }
const file = { path: str }
const id = { id: str }
const ask = { question: str, options: array(str), multiple: bool }
const edit = { ...file, before: str, after: str }
const point = { x: num, y: num, toX: num, toY: num, count: num }
const connected = { server: str, tool: str, arguments: obj }

const calendar = tool(
  'calendar_events',
  'Read events from the user’s Mac calendar for today, tomorrow, a weekday, or YYYY-MM-DD. days is 1–14. Use only when explicitly asked. If the result says calendar_not_connected, offer Connect Calendar and never invent events.',
  { range: str, days: num },
  ['range']
)

const { apps, folders, actions } = require('./apple.cjs')
const apple = tool(
  'apple',
  'Perform a requested Apple action on this Mac. events or reminders: range (today, tomorrow, weekday or YYYY-MM-DD), optional days 1–14. addEvent: title, start and end. addReminder: title and optional due. Use ISO timestamps with offsets. contact: name and field. mailSubjects or noteTitles: search inbox subjects or private unlocked Notes titles by requested query, max five results. newNote: title and plain text body. shortcuts: list up to 20 names only. reveal: folder in Finder. dictionary: query. mailDraft or messageDraft: body, optional recipient, optional subject for mail. User finishes in the Mac app. Never claim delivery. maps: query. open: app, launch only. No bodies, Messages history or Home control.',
  {
    action: choice(...actions),
    range: str, days: num, title: str, start: str, end: str, due: str,
    name: str, field: choice('email', 'phone'), recipient: str, subject: str, body: str,
    query: str, app: choice(...apps), folder: choice(...folders),
  },
  ['action']
)

const project = [
  tool(
    'locate',
    'Get predicted project file paths and line numbers for the original user request. Use for an initial source search. Matches are approximate, verify with read or grep.'
  ),
  tool('list', 'List a project directory. Defaults to the root.', file),
  tool('read', 'Read a text file at an optional character offset.', { ...file, offset: num }, ['path']),
  tool('find', 'Find files by name.', query),
  tool('glob', 'Match paths with a glob.', { pattern: str }, ['pattern']),
  tool('grep', 'Search file contents.', { ...query, regex: bool }, ['query']),
  tool('diff', 'Git diff for a path or status when omitted.', file),
  tool('symbols', 'List symbols in a file.', file, ['path']),
  tool('format', 'Check formatting. Set check to false to apply in edit mode.', { ...file, check: bool }, [
    'path',
  ]),
  tool('compute', 'Run pure JavaScript with input. Return a value.', { source: str, input: {} }, [
    'source',
  ]),
  tool(
    'tasks',
    'Replace the public task list for multistep work.',
    {
      entries: array(
        fields({ content: str, status: choice('pending', 'in_progress', 'completed') }, [
          'content',
          'status',
        ])
      ),
    },
    ['entries']
  ),
]
const interactive = [
  tool('question', 'Ask only when needed. Use questions for a group. Never ask for secrets.', {
    ...ask,
    questions: array(fields(ask, ['question'])),
  }),
  tool(
    'delegate',
    'Request independent read-only research. Supply id to continue.',
    {
      agent: choice('explore', 'review', 'general'),
      prompt: str,
      id: str,
      background: bool,
    },
    ['prompt']
  ),
  tool('research', 'Check a research chat.', { ...id, action: choice('status', 'wait', 'cancel') }, ['id']),
  tool(
    'orchestrate',
    'JavaScript returning up to three {agent,prompt} assignments. Optional combine receives results as input.',
    {
      source: str,
      input: {},
      combine: str,
    },
    ['source']
  ),
  tool('sessions', 'Search previous project chats.', query, ['query']),
  tool('session', 'Read recent messages from another project chat.', id, ['id']),
  tool('skill', 'List skills or load by id.', id),
  tool(
    'cd',
    'Change the working folder starting with the next user message. Null resets it.',
    { path: { type: ['string', 'null'] } },
    ['path']
  ),
  tool('models', 'List connected models.', { ...query, provider: str, offset: num, limit: num }),
  tool('rename', 'Rename this chat or another project chat by id.', { ...id, title: str }, ['title']),
  tool(
    'artifact',
    'Manage local text bundles. Provide a map of filenames to text or a directory. Delete only by request.',
    {
      action: choice('create', 'list', 'read', 'update', 'delete'),
      ...id,
      title: str,
      files: obj,
      directory: str,
      entry: str,
      ...file,
      offset: num,
    }
  ),
]
const writable = [
  tool('replace', 'Replace unique exact text in a file.', edit, ['path', 'before', 'after']),
  tool('create', 'Write a new text file.', { ...file, content: str }, ['path', 'content']),
  tool('patch', 'Apply up to ten file edits, a unified diff, or rename from one path to another.', {
    edits: array(
      fields({ studio: choice('replace', 'create'), ...edit, content: str }, ['studio', 'path'])
    ),
    unified: str,
    from: str,
    to: str,
  }),
  tool(
    'run',
    'Run an executable with its arguments. Background only on request, without checkpoints.',
    {
      argv: array(str),
      background: bool,
    },
    ['argv']
  ),
  tool('job', 'Manage a background command.', { ...id, action: choice('status', 'wait', 'cancel') }, [
    'id',
    'action',
  ]),
  tool(
    'codex_cloud',
    "Run a coding task on a cloud computer (Codex Cloud, uses the user's ChatGPT plan) for this project's GitHub repository. Prefer it for long or heavy work such as large refactors, full test suites, or parallel tasks that should keep running while the Mac is busy or asleep. It cannot use this Mac's files outside the repo, apps, or screen.",
    { action: choice('start', 'follow_up', 'status'), prompt: str, threadId: str, id: str },
    ['action']
  ),
  tool('message', 'Send a prompt to another project chat.', { ...id, text: str }, ['id', 'text']),
  tool('interrupt', 'Stop another running project chat.', id, ['id']),
  tool(
    'move',
    'Move a chat to an absolute worktree path. Moving this chat ends the turn.',
    { ...id, folder: str },
    ['folder']
  ),
  tool(
    'worktrees',
    'Manage Git worktrees. Use action init only when the user asks to set up Git in a folder that has no repository.',
    { action: choice('init', 'list', 'create', 'remove'), branch: str, folder: str },
    ['action']
  ),
  tool(
    'automation',
    'Schedule read-only checks on request. Supply an ISO start time with timezone.',
    {
      action: choice('list', 'create', 'update', 'pause', 'resume', 'remove'),
      ...id,
      name: str,
      prompt: str,
      start: str,
      frequency: choice('once', 'hourly', 'daily', 'weekly'),
    },
    ['action']
  ),
  tool('extension', 'List local commands or invoke one.', { ...id, command: str, input: {} }),
  tool('machine', 'List paired Macs or use remote command, copy, move or forwarding arguments.', {
    ...id,
    args: array(str),
  }),
  tool('mediaModels', 'List direct media providers.'),
  tool(
    'generate',
    'Generate media only on explicit request. Use a direct provider id.',
    {
      kind: choice('image', 'video'),
      provider: str,
      model: str,
      prompt: str,
    },
    ['kind', 'provider', 'model', 'prompt']
  ),
  tool(
    'connect',
    'Request a named app from Plugins, for example GitHub or Canva. Studio handles approval and sign-in.',
    { app: str },
    ['app']
  ),
]
const discover = tool(
  'tools',
  'Discover selected tools. Search by tool or server name for schemas. Pass server to scope the search. If nextOffset is returned, repeat with offset to continue.',
  { ...query, server: str, offset: { type: 'integer', minimum: 0 } }
)
const connections = [
  tool('app', 'Call a selected app. Discover its schema with tools first.', connected, ['server', 'tool']),
  tool('mcp', 'Call a selected MCP tool. Discover its schema with tools first.', connected, [
    'server',
    'tool',
  ]),
  tool('events', 'List recent events for a selected connection.', { server: str }, ['server']),
]
const web = tool(
  'websearch',
  'Search the web and cite sources. Use webfetch to read a public page when a result needs more detail.',
  query,
  ['query']
)
const webfetch = tool('webfetch', 'Read a public HTTP or HTTPS web page.', { url: str }, ['url'])
const browser = tool(
  'browser',
  'Open websites and local previews beside chat with action open. On local open or inspect, widths (up to 5 CSS widths, 320–2560) returns overflow, visible controls with heights, wrapped and clipped labels, then restores the device. closedMenus lists matching labels inside collapsed navigation, without opening it or verifying visibility. Use resize with device to switch, click with current ref or selector, inspect for full text and fresh refs.',
  {
    action: choice(...require('./browser-input.cjs').browserActions),
    tab: num,
    url: str,
    newTab: bool,
    device: choice('phone', 'tablet', 'desktop'),
    widths: array(num),
    ref: str,
    selector: str,
    text: str,
    key: str,
    direction: str,
    ...point,
  },
  ['action']
)
const computer = tool(
  'computer',
  'Control the Mac. Inspect the target app first. Prefer current accessibility refs and window actions. Changes return the updated controls, so verify there. Stop on unexpected focus changes or user intervention.',
  {
    action: { type: 'string', enum: require('./mac-input.cjs').computerActions },
    app: str,
    menu: str,
    query: str,
    ref: str,
    refs: array(str),
    path: str,
    label: str,
    text: str,
    key: str,
    modifiers: array(str),
    window: num,
    display: num,
    region: fields({ x: num, y: num, width: num, height: num }),
    button: str,
    ...point,
    toDisplay: num,
    deltaX: num,
    deltaY: num,
    percent: num,
    axis: str,
  },
  ['action']
)

// Only narrow the catalog when the user has explicitly restricted the work.
// A missing search hit must never prevent a fresh read of another file.
function projectScope(text) {
  if (
    /\b(?:preview(?! area\b)|browse|browser|web ?search|search (?:the )?web|online|computer use|screenshot|generate (?:an? )?image|open (?:it|the|a) |plugin tools|connected apps|send (?:it|an?|the)|publish|other chats?|use (?:my |the )?(?:app|plugin|skill))\b|https?:\/\//i.test(
      text
    )
  )
    return
  const noCommands =
    /\b(?:no|skip|without(?: running)?|do not run|don['’]?t run) (?:any )?(?:shell|commands?)\b/i.test(text)
  if (
    /\b(?:files?\b|project\b|repo\b|codebase\b|source\b|src\/)/i.test(text) &&
    (/\bno (?:commands? (?:or |and )?edits?|edits? (?:or |and )?commands?)\s*(?:[.?!]|$)/im.test(text) ||
      (noCommands && /\b(?:read[ -]only|no edits?)\s*(?:[.?!]|$)/im.test(text)))
  )
    return 'read'
  if (
    /\bdirect (?:file )?(?:edits?|access) only\b/i.test(text) ||
    (noCommands &&
      /\b(?:direct(?:ly)?|(?:change|edit|replace) only|no external|(?:commands?|shell)[, ]+(?:tests?|external))\b/i.test(
        text
      ))
  )
    return 'edit'
}

// Filter the wire catalog as well as checking permissions at execution time.
// Rebuild the selection after connect, which can add tools during this reply.
function agentTools(mode, child, tags, unattendedEdits = false, fullAccess = false, platform = process.platform) {
  const projectTools = platform === 'darwin' && !child && !unattendedEdits ? [...project, calendar] : project
  if (child) {
    if (!unattendedEdits && !fullAccess) return projectTools
    const tools = [...projectTools, ...writable]
    const enabled = tags.filter((t) => t.kind === 'builtin').map((t) => t.id)
    if (tags.some((t) => t.kind === 'web') || enabled.includes('websearch')) tools.push(web)
    if (
      tags.some((t) => t.kind === 'web') ||
      enabled.includes('websearch') ||
      enabled.includes('webfetch')
    )
      tools.push(webfetch)
    return tools
  }
  const tools = [...projectTools, ...interactive]
  const connected = tags.some((t) => t.kind === 'connection')
  if (connected || mode !== 'read') tools.push(discover)
  if (connected && mode !== 'read') tools.push(...connections)
  if (mode === 'read') return tools
  if (platform === 'darwin' && !unattendedEdits) tools.push(apple)
  tools.push(...writable)
  const enabled = tags.filter((t) => t.kind === 'builtin').map((t) => t.id)
  if (tags.some((t) => t.kind === 'web') || enabled.includes('websearch')) tools.push(web)
  if (
    tags.some((t) => t.kind === 'web') ||
    enabled.includes('websearch') ||
    enabled.includes('webfetch')
  )
    tools.push(webfetch)
  if (enabled.includes('computer')) tools.push(computer)
  if (enabled.includes('browser') || enabled.includes('computer')) tools.push(browser)
  return tools
}
function validator(definition) {
  if (!validators.has(definition)) validators.set(definition, ajv.compile(definition.inputSchema))
  return validators.get(definition)
}

// Compile only Studio-owned schemas. The app and MCP definitions are fixed
// envelopes. Provider schemas and the live permission set never enter this queue.
let warming
function warmValidators() {
  return (warming ??= compileCommon())
}
async function compileCommon() {
  const common = [discover, web, webfetch, browser, computer, ...connections]
  for (const definition of common) {
    if (validators.has(definition)) continue
    await timers.setImmediate(undefined, { ref: false })
    validator(definition)
  }
}

function validateCall(tools, { name, input }) {
  const definition = tools.find((tool) => tool.name === name)
  if (!definition) throw Error('This tool is unavailable in the current chat.')
  const validate = validator(definition)
  if (!validate(input) || Object.hasOwn(input, 'studio'))
    throw Error('Check the arguments for ' + name + '. ' + ajv.errorsText(validate.errors))
}
module.exports = { agentTools, validateCall, projectScope, warmValidators }
