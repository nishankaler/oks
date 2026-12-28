// Each transition records both selections, since moving the caret between two
// edits must not change the range restored by Redo. Offsets are UTF-16 units.
export function snapshot(box) {
  return {
    value: box.value,
    start: box.selectionStart,
    end: box.selectionEnd,
    direction: box.selectionDirection || 'none',
  }
}

function samePosition(a, b) {
  return a.start === b.start && a.end === b.end
}

function groupType(before, after, inputType) {
  if (before.start !== before.end || after.start !== after.end) return
  const delta = after.value.length - before.value.length
  if (
    inputType === 'insertText' &&
    delta > 0 &&
    after.start === before.start + delta &&
    !after.value.slice(before.start, after.start).includes('\n')
  )
    return inputType
  if (
    inputType === 'deleteContentBackward' &&
    delta < 0 &&
    after.start === before.start + delta &&
    !before.value.slice(after.start, before.start).includes('\n')
  )
    return inputType
  if (
    inputType === 'deleteContentForward' &&
    delta < 0 &&
    after.start === before.start &&
    !before.value.slice(before.start, before.start - delta).includes('\n')
  )
    return inputType
}

export class EditorHistory {
  constructor(value, { maxEntries = 100, maxUnits = 8 * 1024 * 1024 } = {}) {
    this.current = { value, start: 0, end: 0, direction: 'none' }
    this.steps = []
    this.index = 0
    this.units = 0
    this.maxEntries = maxEntries
    this.maxUnits = maxUnits
  }

  get canUndo() {
    return this.index > 0
  }
  get canRedo() {
    return this.index < this.steps.length
  }

  observe(state) {
    if (this.composing || state.value !== this.current.value) return
    if (!samePosition(this.current, state)) this.group = null
    this.current = state
  }

  capture(state) {
    this.observe(state)
    this.pending = this.current
  }

  startComposition(state) {
    if (this.composing) return
    this.capture(state)
    this.composing = this.current
    this.group = null
  }

  finishComposition(state) {
    if (!this.composing) return this.current
    const before = this.composing
    this.composing = null
    return this.record(before, state, 'composition')
  }

  input(state, type, time) {
    // Some native edit menus deliver an input event *after* replacing the
    // control value. Never record that browser value as a new edit.
    if (type === 'historyUndo') return this.move('undo')
    if (type === 'historyRedo') return this.move('redo')
    if (this.composing) return state
    return this.record(this.pending || this.current, state, type, time)
  }

  replace(before, edit) {
    if (this.composing || before.value !== this.current.value) return
    const { from, to, text, anchor, focus } = edit
    const value = before.value.slice(0, from) + text + before.value.slice(to)
    return this.record(
      before,
      {
        value,
        start: Math.min(anchor, focus),
        end: Math.max(anchor, focus),
        direction: anchor > focus ? 'backward' : 'none',
      },
      'command'
    )
  }

  record(before, after, type, time = Date.now()) {
    this.pending = null
    if (before.value === after.value) {
      this.observe(after)
      return after
    }
    const kind = groupType(before, after, type)
    const merge =
      this.group &&
      time >= this.group.time &&
      time - this.group.time <= 900 &&
      ((kind && kind === this.group.kind && samePosition(before, this.current)) ||
        (type === 'insertFromComposition' && this.group.kind === 'composition'))

    // Drop only the redo branch. Canceled compositions and no-op edits keep it.
    if (merge) this.index--
    for (const step of this.steps.splice(this.index)) {
      this.units -= step.units
      if (merge) before = step.before
    }

    const units = before.value.length + after.value.length
    this.steps.push({ before, after, units })
    this.units += units
    // Count both ends even if two snapshots share an immutable string.
    while (this.steps.length && (this.steps.length > this.maxEntries || this.units > this.maxUnits))
      this.units -= this.steps.shift().units
    this.index = this.steps.length
    this.current = after
    this.group = this.index ? { kind: type === 'composition' ? type : kind, time } : null
    return after
  }

  move(action) {
    if (this.composing) return
    this.pending = null
    this.group = null
    if (action === 'undo' && this.canUndo) this.current = this.steps[--this.index].before
    if (action === 'redo' && this.canRedo) this.current = this.steps[this.index++].after
    return this.current
  }
}
