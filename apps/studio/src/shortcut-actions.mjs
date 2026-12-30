export const shortcutBindings = {
  sidebar: 'Meta+KeyB',
  browser: 'Meta+Shift+KeyB',
  settings: 'Meta+Comma',
  model: 'Meta+Slash',
  raiseEffort: 'Meta+Alt+BracketRight',
  lowerEffort: 'Meta+Alt+BracketLeft',
  cyclePermission: 'Shift+Tab',
  stop: 'Meta+Period',
  agents: 'Meta+Shift+KeyA',
  search: 'Meta+KeyK',
  chat: 'Meta+KeyN',
}
export const shortcutActions = {
  sidebar: 'toggleSidebar',
  browser: 'toggleBrowser',
  settings: 'openSettings',
  model: 'openModelMenu',
  raiseEffort: 'raiseEffort',
  lowerEffort: 'lowerEffort',
  cyclePermission: 'cyclePermission',
  stop: 'stop',
  agents: 'agents',
  search: 'search',
  chat: 'chat',
}
export const shortcutLabels = {
  sidebar: 'Toggle sidebar',
  browser: 'Toggle side browser',
  settings: 'Open settings',
  model: 'Model menu',
  raiseEffort: 'Raise effort',
  lowerEffort: 'Lower effort',
  cyclePermission: 'Cycle permission',
  stop: 'Stop current turn',
  agents: 'Agents',
  search: 'Search chats',
  chat: 'New chat',
}
export function performShortcut(binding, handlers) {
  const action = shortcutActions[binding]
  if (!action || typeof handlers[action] !== 'function') return false
  handlers[action]()
  return true
}
