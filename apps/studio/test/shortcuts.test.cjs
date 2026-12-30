const { test } = require('node:test')
const assert = require('node:assert/strict')

test('every built-in shortcut invokes its registered action', async () => {
  const { performShortcut, shortcutActions, shortcutBindings, shortcutLabels } =
    await import('../src/shortcut-actions.mjs')
  const expected = {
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
  assert.deepEqual(Object.values(shortcutLabels), [
    'Toggle sidebar',
    'Toggle side browser',
    'Open settings',
    'Model menu',
    'Raise effort',
    'Lower effort',
    'Cycle permission',
    'Stop current turn',
    'Agents',
    'Search chats',
    'New chat',
  ])
  const expectedBindings = {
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
  assert.deepEqual(shortcutActions, expected)
  assert.deepEqual(shortcutBindings, expectedBindings)
  for (const [binding, action] of Object.entries(expected)) {
    const calls = []
    assert.equal(performShortcut(binding, { [action]: () => calls.push(action) }), true)
    assert.deepEqual(calls, [action])
  }
})
