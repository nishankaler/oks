// Build the exact request displayed for review. Never forward arbitrary model
// properties (permission prompts, PIDs or unreviewed input) to the helper.
const pointer = ['move', 'click', 'drag', 'scroll']
const foreground = [...pointer, 'screenshot', 'focus', 'type', 'key']
const allowed = [
  ...foreground,
  'launch',
  'displays',
  'apps',
  'inspect',
  'menus',
  'raise',
  'press',
  'setText',
  'insertText',
  'showMenu',
  'scrollTo',
  'windows',
  'windowClick',
]
function integer(value, field, min = 0, max = 65535) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw Error('Enter an integer for ' + field + ' between ' + min + ' and ' + max + '.')
  return value
}
function request(input) {
  const { action, app, text, modifiers, region, button, key } = input
  if (!allowed.includes(action)) throw Error('Unsupported computer action.')
  const op = { action }
  if (input.query !== undefined && typeof input.query !== 'string') throw Error('Use text for query.')
  const mouse = pointer.includes(action)
  const windowTarget =
    action === 'windowClick' ||
    (action === 'screenshot' && (app !== undefined || input.window !== undefined))
  if (mouse ? app !== undefined : windowTarget || !['apps', 'displays', 'screenshot'].includes(action)) {
    if (typeof app !== 'string' || !app.trim()) throw Error('Choose an app by name or bundle ID.')
    op.app = app
  }
  if (action === 'menus' && input.menu !== undefined) {
    if (typeof input.menu !== 'string' || !input.menu.trim()) throw Error('Choose a menu title.')
    op.menu = input.menu
  }
  if (windowTarget) {
    if (input.display !== undefined || region !== undefined)
      throw Error('Choose a window or a display region.')
    op.window = integer(input.window, 'window ID from windows', 1, 0xffffffff)
    if (action === 'windowClick') {
      op.x = integer(input.x, 'x')
      op.y = integer(input.y, 'y')
    }
  } else if (mouse || action === 'screenshot') {
    if (input.display !== undefined) op.display = integer(input.display, 'display', 1, 0xffffffff)
    if (action === 'screenshot' && region !== undefined) {
      op.region = {
        x: integer(region?.x, 'region.x'),
        y: integer(region?.y, 'region.y'),
        width: integer(region?.width, 'width', 1),
        height: integer(region?.height, 'height', 1),
      }
    }
  }
  if (mouse) {
    op.x = integer(input.x, 'x')
    op.y = integer(input.y, 'y')
    if (action === 'drag' || action === 'click') {
      if (button !== undefined && !['left', 'right', 'middle'].includes(button))
        throw Error('Choose left, right or middle.')
      op.button = button ?? 'left'
    }
    if (action === 'click') op.count = integer(input.count ?? 1, 'count', 1, 3)
    if (action === 'drag') {
      op.toX = integer(input.toX, 'toX')
      op.toY = integer(input.toY, 'toY')
      if (input.toDisplay !== undefined) op.toDisplay = integer(input.toDisplay, 'toDisplay', 1, 0xffffffff)
    }
    if (action === 'scroll') {
      op.deltaX = integer(input.deltaX ?? 0, 'deltaX', -5000, 5000)
      op.deltaY = integer(input.deltaY ?? 0, 'deltaY', -5000, 5000)
      if (!op.deltaX && !op.deltaY) throw Error('Use a nonzero deltaX or deltaY.')
    }
  }
  if (action === 'scrollTo') {
    op.percent = integer(input.percent, 'percent', 0, 100)
    if (input.axis !== undefined && !['horizontal', 'vertical'].includes(input.axis))
      throw Error('Choose a horizontal or vertical scroll bar.')
    op.axis = input.axis || 'vertical'
  }
  if (input.refs !== undefined) {
    const { refs } = input
    if (action !== 'press') throw Error('Use refs only with press.')
    if (
      !Array.isArray(refs) ||
      !refs.length ||
      refs.length > 20 ||
      !refs.every((r) => typeof r === 'string')
    )
      throw Error('Use 1–20 current control refs.')
    if (input.ref !== undefined) throw Error('Use ref or refs, not both.')
    op.refs = [...refs]
  }
  if (action === 'type' || action === 'insertText') {
    if (typeof text !== 'string' || !text.length || text.length > 4096)
      throw Error('Enter 1–4096 characters.')
    op.text = text
  }
  if (action === 'key') {
    if (typeof key !== 'string' || !key || key.length > 16) throw Error('Enter one key.')
    op.key = key.toLowerCase()
  }
  if ((mouse || action === 'key') && modifiers !== undefined) {
    if (
      !Array.isArray(modifiers) ||
      !modifiers.every((m) => ['command', 'shift', 'option', 'control'].includes(m))
    )
      throw Error('Use an array of command, shift, option or control modifiers.')
    op.modifiers = [...new Set(modifiers)]
  }
  return op
}

// The approval UI would otherwise be the front window for every screenshot
// and click. Restore only windows we hid, without taking focus from the target.
function desktopInvoker(invoke, windows) {
  let active = false
  return async (op, signal) => {
    if (!foreground.includes(op.action) || op.window) return invoke(op, signal)
    if (active) throw Error('Another computer action is in progress. Try again.')
    active = true
    const hidden = []
    try {
      for (const win of windows) {
        if (win.isDestroyed() || !win.isVisible() || win.isMinimized()) continue
        win.hide()
        hidden.push(win)
      }
      if (hidden.length) await require('node:timers/promises').setTimeout(160, undefined, { signal })
      signal.throwIfAborted()
      return await invoke(op, signal)
    } finally {
      active = false
      for (const win of hidden) if (!win.isDestroyed()) win.showInactive()
    }
  }
}

// The user can stop control even while Studio is behind the target. Register
// only during approved control turns. Never intercept or record other keys.
class ControlStop {
  constructor(shortcuts, stop) {
    this.shortcuts = shortcuts
    this.stop = stop
    this.key = 'Control+Alt+Escape'
    this.turns = new Map()
  }
  begin(id, signal) {
    if (this.turns.has(signal)) return
    if (!this.turns.size) {
      try {
        if (
          this.shortcuts.isRegistered(this.key) ||
          !this.shortcuts.register(this.key, () => {
            for (const cancel of [...this.turns.values()]) this.stop(cancel)
          })
        )
          return
      } catch {
        // The regular Stop button remains available if macOS owns the chord.
        return
      }
    }
    this.turns.set(signal, id)
    return true
  }
  end(signal) {
    if (this.turns.delete(signal) && !this.turns.size) this.shortcuts.unregister(this.key)
  }
}
module.exports = { foreground, computerActions: [...allowed], request, desktopInvoker, ControlStop }
