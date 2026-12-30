const { redact } = require('./stream.cjs')
const { chatPanels } = require('./shared/cli-panels.cjs')

// These are the same operations as the desktop project views. Keep model
// runs, shell jobs, deletes and automatic workflow execution out of this API.
const features = new Map([
  ['knowledge', ['list', 'wiki', 'excerpt', 'draft', 'save']],
  ['tasks', ['list', 'create', 'move', 'edit']],
  ['review-notes', ['list', 'draft', 'patch', 'add', 'reply', 'resolve', 'mark']],
  ['workflows', ['list', 'create']],
  ['symbols', ['list']],
  ['tests', ['list']],
  ['problems', ['list']],
  ['codebase', ['search']],
])

const panels = [
  'project-tools',
  'codebase',
  'knowledge',
  'tasks',
  'review-notes',
  'workflows',
  'tests',
  'problems',
  'symbols',
  'quick',
  'find',
  'diff',
  'replace',
  'debug',
  'language',
  'actions',
  'project-defaults',
  'repositories',
  'worktrees',
  'git',
  'branch',
  'acp',
  'claude',
  'automations',
  'import-t3',
  'import-editor',
  'plugins',
  'settings',
  'provider',
  'preferences',
  'diagnostics',
  'triage',
  'usage',
  'wrapped',
  'shortcuts',
  'theme',
  'activity',
  'companion',
  'guests',
  'artifacts',
  'media',
  'gallery',
  'search',
  'archived',
  'tabs',
  'closed',
  'inbox',
  'compare',
  'views',
  'guide',
  'scrap',
  'apps',
  'machines',
  'location',
  'scripts',
  'extensions',
  'console',
  'slots',
  'generate',
  'dictate',
  'organize',
  'cd',
  'share',
  'move',
  'children',
  'play',
  'updates',
  'mcp',
  'preview',
  ...chatPanels,
]

// These act on the current window. Never accept arbitrary renderer commands,
// arguments, script text, model actions or a target from a remote editor.
const actions = new Map([
  ['agents', 'Toggle the desktop Agents workspace and its connected models.'],
  ['logs', 'Choose where to export a copy of the Studio logs.'],
  ['window', 'Open a new Studio window.'],
  ['reopen-window', 'Reopen the last closed Studio window.'],
  ['settings-window', 'Open a separate preferences window.'],
  ['pop-out', 'Open the current desktop chat in a new window.'],
  ['back', 'Go back in desktop chat history.'],
  ['forward', 'Go forward in desktop chat history.'],
  ['unread', 'Select the next unread desktop chat.'],
  ['previous-unread', 'Select the previous unread desktop chat.'],
  ['focus', 'Focus the desktop message field.'],
  ['performance', 'Toggle the live performance monitor.'],
  ['scrollbar', 'Toggle the conversation scrollbar.'],
  ['paste-summary', 'Toggle folding large pastes.'],
  ['text', 'Cycle text rendering and smoothing.'],
  ['terminal-title', 'Toggle shell titles for desktop terminals.'],
  ['reload', 'Refresh the desktop workspace and current chat.'],
  ['suspend', 'Suspend the foreground process in the active desktop terminal.'],
  ['restart-service', 'Request a Local commands restart. Connected clients may disconnect.'],
  ['clear-log', 'Permanently clear the local Studio console log.'],
  ['unshare', 'Revoke the local share link for the current desktop chat.'],
])

async function desktopAction(client, name, live) {
  if (!name || name === 'list') return Object.fromEntries(actions)
  if (!actions.has(name)) throw Error('Choose a desktop command from action list.')
  const detail = actions.get(name) + '\n\nRequested by a local command for this Studio window.'
  if (!live() || !(await client.ask('Run this desktop command?', detail, 'Continue')) || !live())
    throw Error('Cancelled.')
  client.panel(name)
  return { requested: name }
}

async function projectCommand(client, id, feature, args, live) {
  const project = client.agent.library.project(id)
  if (project.noFolder || !project.root) throw Error('Open a project folder first.')
  const root = project.root
  const search = feature === 'codebase'
  const action = search ? 'search' : (args[0] ?? 'list')
  if (!features.get(feature)?.includes(action) || args.length > (search ? 1 : 2))
    throw Error('Choose a supported project tool and action.')
  const input = search ? args[0] : (args[1] ?? '{}')
  if (!input?.trim() || input.length > 32000 || redact(input) !== input)
    throw Error('Provide a short request without credentials.')
  const value = search ? input : JSON.parse(input)
  if (!search && (!value || typeof value !== 'object' || Array.isArray(value)))
    throw Error('Pass one JSON object for this project action.')
  const decoded = JSON.stringify(value)
  if (redact(decoded) !== decoded || /\boks1\./.test(decoded))
    throw Error('Provide a short request without credentials.')
  if (feature === 'workflows' && action === 'create' && value.automatic)
    throw Error('Create automatic workflows in Studio.')
  const write = ['save', 'create', 'edit', 'move', 'add', 'reply', 'resolve', 'mark'].includes(action)
  const detail = [
    root,
    feature + ' · ' + action,
    write
      ? 'This command will change local project records. Review the supplied fields below.'
      : 'This may include project text or private notes.',
    'The result will be returned to a local command. No model or project script will run.',
    search ? input : JSON.stringify(value, null, 2),
  ].join('\n\n')
  if (
    !live() ||
    !(await client.ask(
      write ? 'Save project changes?' : 'Share project data?',
      detail,
      write ? 'Save' : 'Share'
    )) ||
    !live()
  )
    throw Error('Cancelled.')
  if (client.agent.library.project(id).root !== root) throw Error('Project changed. Review again.')
  const tools = client.tools
  switch (feature) {
    case 'knowledge':
      return tools.knowledge(id, action, value)
    case 'tasks':
      return tools.taskBoard(id, action, value)
    case 'workflows':
      return tools.workflows(id, action, value)
    case 'review-notes':
      return (await tools.reviewNotes(id, action, value)) ?? { saved: true }
    case 'codebase':
      return tools.codeContext(id, input)
    case 'problems': {
      const last = await tools.projectTools(id, 'status')
      return last ? { name: last.name, status: last.status, problems: last.problems } : { problems: [] }
    }
    default:
      return tools.projectTools(id, feature)
  }
}

module.exports = { panels, projectCommand, desktopAction }
