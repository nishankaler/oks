import { normalizeSearchText, scoreQueryMatch } from '../main/shared/searchRanking.mjs'
export const builtins = [
  {
    kind: 'builtin',
    id: 'browser',
    name: 'Web browser',
    description: 'Use tabs, links, forms and screenshots on public or local sites',
  },
  {
    kind: 'builtin',
    id: 'computer',
    name: 'Computer use',
    description: 'Control Mac apps, capture one window or a display, and browse the web',
  },
]
export function trigger(text, caret, shell = false, noFolder = false) {
  const left = text.slice(0, caret)
  const github = left.match(/(?:^|\s)#([\p{L}\p{N}_-]{1,80})$/u)
  if (!shell && !noFolder && github)
    return { char: '#', query: github[1], start: caret - github[1].length - 1, end: caret }
  const match = left.match(/(?:^|\s)([@/$])([^\s@]*)$/u)
  if (!match) return null
  return { char: match[1], query: match[2], start: caret - match[2].length - 1, end: caret }
}
export const projectName = (name) => (/^openkey\s*-\s*studio$/i.test(name) ? 'OpenKey Studio' : name)
export const folderCommands = new Set([
  'acp', 'claude', 'devin', 'terminal', 'new-terminal', 'terminal-title', 'suspend', 'shell', 'actions',
  'quick', 'open', 'find', 'path', 'git', 'files', 'ide-context', 'diff', 'repositories',
  'review', 'init', 'worktree', 'worktrees', 'branch', 'preview', 'editor', 'auto',
  'automations', 'codebase', 'workflows', 'knowledge', 'tasks', 'symbols', 'tests', 'problems',
  'review-notes', 'project-tools', 'project-defaults', 'replace', 'debug', 'language', 'explore', 'undo', 'redo',
])
export function commands({ active, plan, noFolder = false }) {
  const cmd = (name, description) => ({ name, description, id: name, kind: 'command' })
  return [
    cmd('plan', plan ? 'Leave plan mode' : noFolder ? 'Propose a plan' : 'Inspect the project and propose a plan'),
    cmd('web', 'Choose a search provider or MCP tool for this message'),
    cmd('details', 'Toggle completed tool activity'),
    cmd('import-editor', 'Import projects and connections from VS Code, Cursor, Windsurf or Antigravity'),
    cmd('import-t3','Select and import conversations from a local T3 database'),
    cmd('repositories','Link Git repositories or open a multi-repository worktree group'),
    cmd('companion', 'Pair a phone or browser and manage background activity'),
    cmd('agents', 'Open Agents to manage teams, channels and tasks'),
    cmd('triage', 'Troubleshoot Studio and draft an issue with optional diagnostics'),
    cmd('help', 'View shortcuts and commands'),
    cmd('login', 'Sync models with your saved OpenKey account or sign in'),
    cmd('project-tools', 'Open project tools and shortcuts'),
    cmd('tasks', 'Plan tasks and run reviewed agent sessions'),
    cmd('codebase', 'Find project sources and add selected excerpts to a question'),
    cmd('knowledge', 'Explore the project wiki, notes and playbooks'),
    cmd('replace', 'Preview, apply and undo replacements across project files'),
    cmd('symbols', 'Find declarations across the project'),
    cmd('language', 'Use a language server for navigation, rename and diagnostics'),
    cmd('debug', 'Set breakpoints and step through a local Node script'),
    cmd('tests', 'Run project scripts and tests'),
    cmd('problems', 'Inspect diagnostics and navigate to source'),
    cmd('review-notes', 'Comment on changes and track your review'),
    cmd('workflows', 'Chain model steps, review answers and resume saved work'),
    cmd('automations', 'Schedule tasks for this project'),
    cmd('devin', 'Ask Devin using your Devin account and credits'),
    cmd('claude', 'Ask Claude Code using your installed CLI'),
    cmd('acp', 'Run an installed external coding agent with optional chat context'),
    cmd('build', 'Return to chat from plan mode'),
    cmd('explore', 'Inspect project files in read-only mode'),
    cmd('effort', 'Change reasoning effort on supported models'),
    cmd('terminal', 'Toggle the project terminal'),
    cmd('actions', 'Run apps, build projects and rebuild after chat edits'),
    cmd('preview', 'Preview a website or local server on phone, tablet or desktop'),
    cmd('new-terminal', 'Start another shell in this project'),
    cmd('shell', 'Run a local command from the composer'),
    cmd('provider', 'Connect or remove a model provider'),
    cmd('quick', 'Open a file by name or line number'),
    cmd('path', 'Copy the project path'),
    cmd('import', 'Import Studio JSON or a Codex, Claude Code or Pi JSONL session'),
    cmd('stash', 'Set this draft aside temporarily'),
    cmd('pop', 'Bring back the latest stashed draft'),
    cmd('next', 'Next open chat'),
    cmd('previous', 'Previous open chat'),
    cmd('unread', 'Jump to an unread reply'),
    cmd('reopen', 'Reopen a recently closed chat'),
    cmd('find', 'Search text in project files'),
    cmd('theme', 'Choose a light, dark or system appearance'),
    cmd('screenshot', 'Select a window or region to mark up and attach'),
    cmd('copy-prompt-link', 'Copy a link to the current prompt text'),
    cmd('guests', 'Create or revoke a local guest link and review suggested replies'),
    cmd('views', 'Save sidebar filters for status, project, group and title'),
    cmd('project-defaults', 'Pin this project or set the default model and effort'),
    ...(active ? [cmd('organize', 'Group, snooze, settle or wake this chat')] : []),
    cmd('compare', noFolder ? 'Compare replies to one prompt in separate chats' : 'Run one prompt on several models, optionally in separate worktrees'),
    cmd('beside', 'Read another chat side by side and quote replies'),
    cmd('git', 'Stage, commit, push, review pull requests and issues'),
    ...(active ? [cmd('pop-out', 'Open this chat in a new window')] : []),
    cmd('review', 'Review uncommitted changes'),
    cmd('browser', 'Browse the web or test a local site'),
    cmd('computer', 'Control Mac apps, mouse and keyboard, take screenshots or browse'),
    cmd('model', 'Choose a model'),
    cmd('reasoning', 'Show or hide public model summaries'),
    cmd('ide-context', 'Include the file open in the inspector'),
    cmd('persistent', 'Keep a local goal across follow-ups'),
    cmd('goal', 'Keep the next message as a goal for future turns'),
    ...(active?.goal
      ? [
          cmd(active.goal.status === 'paused' ? 'resume' : 'pause', 'Change chat goal status'),
          cmd('clear', 'Remove the chat goal'),
        ]
      : []),
    cmd('permissions', 'Switch between read only and default permissions'),
    cmd('plugins', 'Browse and connect plugins'),
    cmd('mcp', 'Manage MCP servers'),
    cmd('files', 'Reference project files'),
    cmd('text-files', 'Review individual text files and add them to your draft'),
    cmd('diff', 'Show project files and changes'),
    cmd('status', 'Chat, model and token information'),
    cmd('wrapped', 'Your Year in Studio · See activity and save a recap card'),
    cmd('usage', 'Compare usage by model, tool and project'),
    ...(active
      ? [
          cmd('copy', 'Copy this conversation as Markdown'),
          cmd('export-json', 'Save a portable text transcript'),
          cmd('title', 'Generate a new chat title with the selected model'),
          cmd('jump', 'Find a message in this conversation'),
          cmd('background', 'Keep working on this chat in the background'),
          cmd('close', 'Close the chat tab'),
          cmd('undo', 'Revert the last turn and recorded file changes'),
          cmd('redo', 'Restore a reverted turn and its edits'),
          cmd('export', 'Save the conversation as Markdown'),
          cmd('side', 'Start a side conversation with this context'),
          cmd('fork', 'Copy this conversation into a new chat'),
          cmd('compact', 'Summarize earlier messages with the selected model'),
          cmd('btw', 'Ask a side question outside the conversation'),
          cmd('trim', 'Keep only the last two turns in context'),
          cmd('rename', 'Edit chat title'),
          cmd('pin', active.pinned ? 'Unpin chat' : 'Pin chat'),
          cmd('archive', active.archived ? 'Restore chat' : 'Archive chat'),
          cmd(
            'memories',
            active.memoryOff ? 'Include previous messages' : 'Omit previous messages from requests'
          ),
        ]
      : []),
    ...Object.entries({
      'external-draft': 'Edit your draft in the default text editor',
      activity: 'Select a terminal, script, shell command or running agent',
      'recent-model-back': 'Cycle recent models in reverse',
      verbosity: 'Cycle compact, normal and detailed transcript views',
      group: 'Group consecutive inspection steps',
      slots: 'Assign fast switching shortcuts for up to nine chats',
      shortcuts: 'Keyboard commands · ⌘J',
      window: 'Open another Studio window',
      'reopen-window': 'Reopen the last closed window',
      location: 'Select a project, worktree or paired Mac',
      machines: 'Pair a Mac and work on remote projects',
      scripts: 'Run isolated JavaScript or cancel an active script',
      extensions: 'Manage local extensions, errors and updates',
      apps: 'Open an interactive app from a connected MCP server',
      generate: 'Create an image or video with a connected provider',
      dictate: 'Record a voice draft and transcribe it',
      gallery: 'Browse generated images and videos',
      guide: 'Read the Studio guide',
      console: 'View, export or clear Studio logs',
      'clear-log': 'Clear the Studio console',
      logs: 'Export Studio logs',
      scrap: 'Open your local scratchpad',
      'paste-summary': 'Toggle collapsed text pastes',
      scrollbar: 'Toggle the conversation scrollbar',
      suspend: 'Suspend the active terminal command',
      'terminal-title': 'Toggle shell titles on terminal tabs',
      'restart-service': 'Restart Local commands',
      updates: 'Check releases or install a local update',
      'auto-accept': 'Toggle full access for this chat and model',
      back: 'Go back in chat history',
      forward: 'Go forward in chat history',
      inbox: 'Unread replies and running chats',
      'previous-unread': 'Previous unread chat',
      closed: 'Search recently closed tabs',
      archived: 'Browse archived chats',
      worktrees: 'Open, create or remove a Git worktree',
      preferences: 'Notifications, shortcuts and workspace behavior',
      play: 'Take a break and match code symbols',
      'settings-window': 'Open workspace preferences in a separate window',
      compose: 'Edit a longer prompt',
      'last-user': 'Jump to your most recent message',
      open: 'Open a project file',
      connect: 'Connect a provider',
      fast: 'Set priority model speed',
      performance: 'Toggle the live performance monitor',
      text: 'Cycle text rendering and font smoothing',
      reload: 'Refresh the workspace and current chat',
      diagnostics: 'Inspect, open or export a diagnostic capture and event log',
      presets: 'Save and apply model and effort presets',
      speed: 'Cycle default and priority service',
      focus: 'Focus the message field',
      media: 'Browse image attachments and previews',
      editor: 'Open the inspected file in your default text editor',
      stashes: 'Review and remove saved drafts',
      normal: 'Return to normal chat input',
      auto: 'Allow direct edits for the next reply',
      'clear-context': 'Remove attached files and inspector context',
      'recent-model': 'Cycle recently selected models',
      ...(active
        ? {
            delete: 'Permanently delete this conversation',
            cd: 'Set the working folder for this chat',
            move: 'Move the transcript to another project',
            share: 'Create a read-only link on this Mac',
            unshare: 'Revoke the local chat link',
            artifacts: 'View, share or save files from this chat',
            'copy-id': 'Copy the local chat ID',
            children: 'Browse related research and side chats',
            parent: 'Go to the parent chat',
            'next-child': 'Next related chat',
            'previous-child': 'Previous related chat',
            'previous-message': 'Go to the previous message',
            'next-message': 'Go to the next message',
            ...(active.id ? { stop: 'Stop the current reply' } : {}),
          }
        : {}),
    }).map(([k, v]) => cmd(k, v)),
    cmd('new', 'Start a new chat'),
    cmd('init', 'Draft AGENTS.md for this project'),
    cmd('project', 'Choose a project'),
    cmd('local', 'Choose a local workspace'),
    cmd('branch', 'Choose or create a Git branch'),
    cmd('worktree', 'Start from HEAD in a new Git worktree'),
    cmd('chat', 'Chat without a project folder'),
    cmd('scratch', 'Start in a private scratch folder'),
    cmd('search', 'Search chats'),
    cmd('settings', 'Manage preferences and accounts'),
    cmd('feedback', 'Send feedback or save a local copy'),
  ].filter((entry) => !noFolder || !folderCommands.has(entry.id))
}
export function rank(rows, query) {
  const q = normalizeSearchText(query)
  if (!q) return rows
  return rows
    .map((row) => {
      const score = scoreQueryMatch({
        value: normalizeSearchText(row.name),
        query: q,
        exactBase: 0,
        prefixBase: 100,
        boundaryBase: 200,
        includesBase: 300,
        fuzzyBase: 500,
      })
      const other = normalizeSearchText([row.name, row.description, row.kind].join(' '))
      const detail = q.split(' ').every((word) => other.includes(word)) ? 400 : Infinity
      const path = ['file', 'folder'].includes(row.kind) ? 650 : Infinity
      return { row, score: Math.min(score ?? Infinity, detail, path) }
    })
    .filter((r) => Number.isFinite(r.score))
    .sort((a, b) => a.score - b.score)
    .map((r) => r.row)
}
