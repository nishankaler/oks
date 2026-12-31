import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Braces,
  Sparkles,
  ArrowDown,
  ArrowUp,
  CodeXml,
  IndentDecrease,
  IndentIncrease,
  Keyboard,
  ListTree,
  MessageSquareCode,
  Redo2,
  Search,
  Undo2,
  X,
} from 'lucide-react'
import { call, Icon, Modal, useLoad } from './ui'
import {
  commentMarker,
  findMatches,
  insertSuggestion,
  lineEdit,
  lineStarts,
  nextMatch,
  outline,
  position,
  preferredIndent,
  replaceAll,
  selectionPrompt,
  suggestions,
  wordPrefix,
} from './edit-tools.mjs'
import { MergeConflicts } from './merge-conflicts.jsx'
import './file-editor.css'
import { GhostText, useLocalCompletion } from './local-completion'
import { EditorAssist } from './editor-assist'
import { HighlightLayer, useHighlighting } from './editor-highlight'
import { adjacentPair, lexCode } from './editor-syntax.mjs'
import { EditorHistory, snapshot } from './editor-history.mjs'

export function previewMarkup(text) {
  call('previewMarkup', text).catch((e) =>
    window.dispatchEvent(new CustomEvent('notice', { detail: e.message }))
  )
}

const rowHeight = 21
const pad = 10

// Keep only visible line numbers in the DOM, including for large generated files.
function Gutter({ area, count, active }) {
  const [view, set] = useState({ top: 0, height: 0 })
  useEffect(() => {
    const box = area.current
    const update = () => set({ top: box.scrollTop, height: box.clientHeight })
    const resize = new ResizeObserver(update)
    resize.observe(box)
    box.addEventListener('scroll', update)
    update()
    return () => {
      resize.disconnect()
      box.removeEventListener('scroll', update)
    }
  }, [])
  const first = Math.floor(view.top / rowHeight)
  const length = Math.min(count - first, Math.ceil(view.height / rowHeight) + 1)
  return (
    <div
      className="editGutter"
      aria-hidden="true"
      style={{ minWidth: Math.max(2, String(count).length) + 'ch' }}
    >
      <div style={{ transform: 'translateY(' + (pad - (view.top % rowHeight)) + 'px)' }}>
        {Array.from({ length }, (_, i) => {
          const n = first + i + 1
          return (
            <div key={n} className={active === n ? 'current' : ''}>
              {n}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const luauSnippets = [
  { prefix: 'service', name: 'Get service', body: 'local Players = game:GetService("Players")' },
  { prefix: 'player', name: 'Player joined', body: 'Players.PlayerAdded:Connect(function(player)\n\tprint(player.Name)\nend)' },
  { prefix: 'function', name: 'Local function', body: 'local function run()\n\t\nend' },
  { prefix: 'module', name: 'ModuleScript', body: 'local module = {}\n\nreturn module' },
  { prefix: 'part', name: 'Anchored part', body: 'local part = Instance.new("Part")\npart.Anchored = true\npart.Parent = workspace' },
  { prefix: 'each', name: 'Iterate children', body: 'for _, child in workspace:GetChildren() do\n\tprint(child.Name)\nend' },
]

function Picker({ mode, draft, path, starts, initial, commands, choose, close }) {
  const [query, filter] = useState(initial)
  const [index, highlight] = useState(0)
  const snippets = useLoad(() => (mode === 'insert' ? call('editorSnippets', path) : []), [mode, path])
  const rows = useMemo(() => {
    if (mode === 'outline') return outline(draft, starts, path, query)
    if (mode === 'insert') {
      const rows = snippets.data || []
      return suggestions(draft, /\.luau$/i.test(path) ? [...luauSnippets, ...rows] : rows, query)
    }
    return commands.filter((row) => row.name.toLowerCase().includes(query.trim().toLowerCase()))
  }, [mode, draft, starts, path, query, snippets.data, commands])
  const selected = useRef()
  const active = Math.min(index, rows.length - 1)
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' })
  }, [active, query])
  const label = {
    outline: 'Go to line or symbol',
    insert: 'Insert a snippet or local word',
    commands: 'Editor commands',
  }[mode]
  return (
    <div className="editPicker">
      <div className="row">
        <input
          type="text"
          aria-label={label}
          placeholder={mode === 'outline' ? 'Type a symbol, line number or line:column' : label}
          autoFocus
          onFocus={(e) => e.target.select()}
          value={query}
          onChange={(e) => {
            filter(e.target.value)
            highlight(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              e.preventDefault()
              if (rows[active]) choose(rows[active])
            } else if (['ArrowDown', 'ArrowUp'].includes(e.key) && rows.length) {
              e.preventDefault()
              highlight((active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
            }
          }}
        />
        <Icon title="Close editor commands" onClick={close}>
          <X />
        </Icon>
      </div>
      <div className="editChoices scroll">
        {rows.map((row, i) => (
          <button
            type="button"
            className="row"
            aria-current={i === active}
            ref={i === active ? selected : null}
            key={i}
            title={row.description || row.name}
            onClick={() => choose(row)}
          >
            <span className="grow">{row.name}</span>
            <small>{row.line || row.shortcut || row.prefix || 'Local word'}</small>
          </button>
        ))}
        {!rows.length && (
          <small role="status">
            {mode === 'insert' && snippets.loading
              ? 'Loading snippets…'
              : mode === 'insert' && !query
                ? 'Type a prefix to complete a word from this file.'
                : mode === 'outline'
                  ? 'No matching declarations. Enter a line number to jump.'
                  : 'No matches'}
          </small>
        )}
        {snippets.error && <small role="alert">Snippets unavailable. {snippets.error}</small>}
      </div>
    </div>
  )
}

export function FileEditor({
  project,
  path,
  text,
  close,
  saved,
  saveSource,
  onSelection,
  initialLine = 1,
  initialColumn = 1,
  language,
}) {
  const original = useMemo(() => text.replace(/\r\n/g, '\n'), [text])
  const [draft, type] = useState(original),
    [error, fail] = useState(''),
    [pending, wait] = useState(false),
    [discard, warn] = useState(false)
  const [indent, setIndent] = useState(() => preferredIndent(original))
  const [tabFocus, setTabFocus] = useState(false)
  const [panel, show] = useState('')
  const [term, find] = useState('')
  const [replacement, replace] = useState('')
  const [matchCase, setCase] = useState(false)
  const [whole, setWhole] = useState(false)
  const [status, report] = useState('')
  const [selection, select] = useState({ start: 0, end: 0 })
  const area = useRef()
  const search = useRef()
  const [timeline] = useState(() => new EditorHistory(original))
  const beforeBlur = useRef()
  const insertion = useRef()
  const handled = useRef()
  const { start, end } = selection
  const local = useLocalCompletion({
    area, project, draft, start, end, fail,
    blocked: !!panel || pending || discard || tabFocus || timeline.composing,
  })
  const starts = useMemo(() => lineStarts(draft), [draft])
  const cursor = position(starts, start)
  const tabSize = indent === '\t' ? 4 : indent.length
  const { syntax, pair, compose, control } = useHighlighting(path, draft, start, end)
  const custom = useLoad(() => call('editorLanguage', path), [path])
  const marker = commentMarker(path) || custom.data?.lineComment
  const dirty = draft !== original
  const canFormat = /\.(?:[cm]?[jt]s|[jt]sx|json|css|scss|md|html)$/i.test(path)
  const crlf = text.includes('\r\n')
  const mixed = /\r(?!\n)/.test(text) || (crlf && /(^|[^\r])\n/.test(text))
  const hits = useMemo(
    () => (panel === 'find' ? findMatches(draft, term, matchCase, whole) : []),
    [panel, draft, term, matchCase, whole]
  )
  const hit = end - start === term.length ? hits.indexOf(start) : -1

  function dismiss() {
    if (pending) return
    show('')
    if (dirty) warn(true)
    else close()
  }
  function hidePanel() {
    show('')
    area.current.focus()
  }
  useEffect(() => {
    // The portal's React parent is the inspector. Don't let its Escape handler drop a dirty draft.
    const modal = area.current.closest('.modal')
    const escape = (e) => {
      if (e.key !== 'Escape' || e.isComposing || e.target.closest('select:open')) return
      e.preventDefault()
      e.stopPropagation()
      if (panel) hidePanel()
      else if (discard) warn(false)
      else dismiss()
    }
    modal.addEventListener('keydown', escape, true)
    return () => modal.removeEventListener('keydown', escape, true)
  })
  async function save(e) {
    e.preventDefault()
    if (!dirty || pending || mixed) return
    fail('')
    wait(true)
    try {
      const value = crlf ? draft.replaceAll('\n', '\r\n') : draft
      if (saveSource) return await saveSource(value)
      if (await call('saveText', project, path, text, value)) {
        window.dispatchEvent(new Event('gitChanged'))
        saved()
      }
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  function offsetAt(value, line, column) {
    const lines = lineStarts(value)
    const index = Math.max(0, Math.min(lines.length - 1, line - 1))
    const end = lines[index + 1] === undefined ? value.length : lines[index + 1] - 1
    return Math.min(end, lines[index] + Math.max(0, column - 1))
  }
  useLayoutEffect(() => {
    reveal(offsetAt(original, initialLine, initialColumn))
  }, [])
  async function formatDocument() {
    if (!canFormat || pending || timeline.composing) return
    const before = snapshot(area.current)
    const positionBefore = position(starts, before.start)
    show('')
    fail('')
    wait(true)
    try {
      const value = await call('formatDraft', project, path, before.value)
      if (!area.current) return
      if (value === before.value) return report('Already formatted')
      const offset = offsetAt(value, positionBefore.line, positionBefore.column)
      if (apply({ from: 0, to: before.value.length, text: value, anchor: offset, focus: offset }, before))
        report('Formatted draft · Undo to revert')
    } catch (error) {
      fail(error.message)
    } finally {
      wait(false)
    }
  }
  function inspectLanguage() {
    if (dirty) return fail('Save this draft before opening language tools for the file.')
    const { line, column } = position(starts, area.current.selectionStart)
    close()
    language({ path, line, column })
  }
  function syncSelection() {
    const box = area.current
    timeline.observe(snapshot(box))
    const start = box.selectionStart,
      end = box.selectionEnd
    select((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
  }
  useEffect(() => {
    // Native selectionchange includes programmatic selections and edits made
    // while a picker or an accessibility control holds keyboard focus.
    const box = area.current
    box.addEventListener('selectionchange', syncSelection)
    return () => box.removeEventListener('selectionchange', syncSelection)
  }, [])
  function reflect(state) {
    type(state.value)
    syncSelection()
    warn(false)
    report('')
    fail('')
  }
  function restore(state) {
    if (!state) return
    const box = area.current
    if (box.value !== state.value) box.value = state.value
    reveal(state.start, state.end, true, state.direction)
    reflect(state)
  }
  function changed(e) {
    const inputType = e.nativeEvent.inputType
    local.edited.current = !e.nativeEvent.isComposing && inputType === 'insertText'
    if (inputType === 'historyUndo' || inputType === 'historyRedo') {
      const next =
        handled.current === inputType || pending
          ? timeline.current
          : timeline.input(snapshot(area.current), inputType)
      handled.current = null
      restore(next)
      return
    }
    reflect(timeline.input(snapshot(area.current), inputType))
  }
  function finishComposition() {
    if (!timeline.composing) return
    compose(false)
    reflect(timeline.finishComposition(snapshot(area.current)))
  }
  useLayoutEffect(() => {
    const box = area.current
    // React's synthetic beforeInput does not consistently expose inputType.
    const before = (e) => {
      if (e.isComposing || timeline.composing) return
      const kind = e.inputType
      if (kind === 'historyUndo' || kind === 'historyRedo') {
        if (!e.cancelable) return // onChange restores the local snapshot
        e.preventDefault()
        if (box.readOnly) return
        handled.current = kind
        queueMicrotask(() => {
          handled.current = null
        })
        history(kind === 'historyUndo' ? 'undo' : 'redo')
      } else {
        handled.current = null
        timeline.capture(snapshot(box))
      }
    }
    box.addEventListener('beforeinput', before)
    return () => box.removeEventListener('beforeinput', before)
  })
  function reveal(offset, to = offset, focus = true, direction = 'none') {
    const box = area.current
    if (focus) box.focus({ preventScroll: true })
    box.setSelectionRange(offset, to, direction)
    syncSelection()
    const lines = box.value === draft ? starts : lineStarts(box.value)
    const { line } = position(lines, offset)
    const top = (line - 1) * rowHeight + pad
    if (top < box.scrollTop || top + rowHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = top - box.clientHeight / 2
    const prefix = box.value.slice(lines[line - 1], offset)
    const ctx = document.createElement('canvas').getContext('2d')
    const style = getComputedStyle(box)
    ctx.font = style.fontSize + ' ' + style.fontFamily
    const x = ctx.measureText(
      prefix.replaceAll('\t', ' '.repeat(indent === '\t' ? 4 : indent.length))
    ).width
    if (x < box.scrollLeft || x + 30 > box.scrollLeft + box.clientWidth)
      box.scrollLeft = x - box.clientWidth / 2
  }
  useLayoutEffect(() => {
    if (panel !== 'find' || !hits.length || document.activeElement === area.current) return
    const next = nextMatch(hits, area.current.selectionStart)
    reveal(next, next + term.length, false)
  }, [hits, panel, term])
  function apply(edit, before = snapshot(area.current)) {
    if (!edit || pending || timeline.composing) return false
    const length = before.value.length - (edit.to - edit.from) + edit.text.length
    if (length > 512 * 1024 && length > before.value.length) {
      fail('Edit would exceed the 512 KB file limit.')
      return false
    }
    const after = area.current.value === before.value && timeline.replace(before, edit)
    if (!after) {
      fail('The draft changed. Review the selection and try again.')
      return false
    }
    restore(after)
    return true
  }
  function jumpBracket() {
    const { selectionStart, selectionEnd } = area.current
    const match = adjacentPair(syntax || lexCode(path, draft), selectionStart, selectionEnd)
    if (match) {
      reveal(match[1])
      report('')
    } else report('Place the cursor beside a matching bracket.')
  }
  function editLines(action) {
    const box = area.current
    apply(lineEdit(box.value, box.selectionStart, box.selectionEnd, action, indent, marker))
  }
  function history(action) {
    if (!pending && !timeline.composing) restore(timeline.move(action))
  }
  function open(mode) {
    if (mode === 'insert') {
      const box = area.current
      insertion.current =
        document.activeElement !== box && beforeBlur.current?.value === box.value
          ? beforeBlur.current
          : snapshot(box)
    }
    if (mode === 'find') {
      const selected = draft.slice(start, end)
      if (selected && selected.length <= 1024 && !selected.includes('\n')) find(selected)
      if (panel === mode) {
        search.current.focus()
        search.current.select()
      }
    }
    show(mode)
  }
  function step(backwards) {
    const next = nextMatch(hits, backwards || hit < 0 ? start : end, backwards)
    if (next !== undefined) reveal(next, next + term.length)
  }
  function replaceMatch(all) {
    if (!hits.length || pending) return
    try {
      if (all) {
        apply(replaceAll(draft, hits, term, replacement))
        report('Replaced ' + hits.length + (hits.length === 1 ? ' match' : ' matches'))
      } else {
        if (hit < 0) return step(false)
        const after = start + replacement.length
        if (!apply({ from: start, to: end, text: replacement, anchor: after, focus: after })) return
        const next = nextMatch(findMatches(area.current.value, term, matchCase, whole), after)
        if (next !== undefined) reveal(next, next + term.length)
      }
    } catch (e) {
      fail(e.message)
    }
  }
  function ask(action) {
    try {
      const detail = selectionPrompt(action, draft, start, end, path, starts)
      if (onSelection) onSelection(detail)
      else window.dispatchEvent(new CustomEvent('studio:insert', { detail }))
      report('Added selection to chat draft')
      fail('')
    } catch (e) {
      fail(e.message)
    }
  }
  const prefix =
    panel === 'insert'
      ? wordPrefix(insertion.current.value, insertion.current.start, insertion.current.end)
      : ''
  const commands = [
    { name: 'Inline edit or completion', shortcut: '⌘K', mode: 'assist' },
    { name: 'Find and replace', shortcut: '⌘F', mode: 'find' },
    { name: 'Go to line or symbol', shortcut: '⌃G · ⇧⌘O', mode: 'outline' },
    { name: 'Insert a snippet or local word', shortcut: '⌃Space', mode: 'insert' },
    { name: 'Jump to matching bracket', shortcut: '⇧⌘\\', action: 'bracket' },
    ...(canFormat ? [{ name: 'Format document', shortcut: '⇧⌥F', action: 'format' }] : []),
    ...(language ? [{ name: 'Language tools for saved file', shortcut: 'F12', action: 'language' }] : []),
    { name: 'Duplicate lines', shortcut: '⌘D', action: 'duplicate' },
    { name: 'Move lines up', shortcut: '⌥↑', action: 'up' },
    { name: 'Move lines down', shortcut: '⌥↓', action: 'down' },
    { name: 'Indent lines', shortcut: '⌘]', action: 'indent' },
    { name: 'Outdent lines', shortcut: '⌘[', action: 'outdent' },
    ...(marker ? [{ name: 'Toggle line comment', shortcut: '⌘/', action: 'comment' }] : []),
    { name: tabFocus ? 'Tab inserts indentation' : 'Tab moves focus', shortcut: '⌃M', action: 'tabFocus' },
  ]
  function choose(row) {
    if (row.mode) return open(row.mode)
    hidePanel()
    if (row.action === 'tabFocus') setTabFocus(!tabFocus)
    else if (row.action === 'bracket') jumpBracket()
    else if (row.action === 'format') formatDocument()
    else if (row.action === 'language') inspectLanguage()
    else if (row.action) editLines(row.action)
    else if (row.line) reveal(row.offset)
    else {
      try {
        const completion = (row.prefix || row.name).toLowerCase().startsWith(prefix.toLowerCase())
        const target = insertion.current
        const edit = insertSuggestion(target.value, target.start, target.end, row, completion ? prefix : '')
        apply(edit, target)
      } catch (e) {
        fail(e.message)
      }
    }
  }
  function key(e) {
    e.stopPropagation()
    if (e.defaultPrevented || e.nativeEvent.isComposing || pending) return
    const cmd = e.metaKey || e.ctrlKey
    const editing = e.target === area.current
    if (cmd && (e.code === 'KeyS' || (editing && e.key === 'Enter'))) return save(e)
    const action = () => {
      if (cmd && e.code === 'KeyF') return open('find')
      if (cmd && e.code === 'KeyK') return open('assist')
      if (((e.metaKey && e.code === 'KeyG') || e.key === 'F3') && panel === 'find') return step(e.shiftKey)
      if ((e.ctrlKey && e.code === 'KeyG') || (cmd && e.shiftKey && e.code === 'KeyO'))
        return open('outline')
      if (!editing) return false
      if (local.suggestion && e.key === 'Escape') return local.dismiss()
      if (local.suggestion && e.key === 'Tab' && !tabFocus && !cmd && !e.altKey && !e.shiftKey) {
        const box = area.current
        if (box.value === draft && box.selectionStart === start && box.selectionEnd === start) {
          const after = start + local.suggestion.length
          return apply({ from: start, to: start, text: local.suggestion, anchor: after, focus: after })
        }
      }
      if (cmd && !e.altKey && (e.code === 'KeyZ' || e.key.toLowerCase() === 'z'))
        return history(e.shiftKey ? 'redo' : 'undo')
      if (e.ctrlKey && !e.altKey && e.code === 'KeyY') return history('redo')
      if (canFormat && e.shiftKey && e.altKey && !cmd && e.code === 'KeyF') return formatDocument()
      if (language && e.key === 'F12') return inspectLanguage()
      if (e.ctrlKey && e.code === 'KeyM') {
        setTabFocus(!tabFocus)
        report(tabFocus ? 'Tab inserts indentation' : 'Tab moves focus')
        return
      }
      if (e.ctrlKey && e.code === 'Space') return open('insert')
      if (e.altKey && !cmd && e.key === 'ArrowUp') return editLines('up')
      if (e.altKey && !cmd && e.key === 'ArrowDown') return editLines('down')
      if (cmd) {
        if (e.code === 'Backslash' && e.shiftKey) return jumpBracket()
        if (e.code === 'KeyD') return editLines('duplicate')
        if (e.code === 'Slash' && marker) return editLines('comment')
        if (e.code === 'BracketLeft') return editLines('outdent')
        if (e.code === 'BracketRight') return editLines('indent')
      } else if (e.key === 'Tab' && !tabFocus) {
        return editLines(e.shiftKey ? 'outdent' : 'tab')
      } else if (e.key === 'Enter' && !e.altKey && !e.shiftKey) {
        const box = area.current
        const edit = lineEdit(box.value, box.selectionStart, box.selectionEnd, 'newline', indent, marker)
        if (edit) {
          apply(edit)
          return
        }
      }
      return false
    }
    if (action() !== false) e.preventDefault()
  }
  return createPortal(
    <Modal title={'Edit ' + path} close={dismiss}>
      <form onSubmit={save} className="fileEdit" onKeyDown={key}>
        <div className="editBar row" role="group" aria-label="Editor tools">
          <Icon title="Undo (⌘Z)" disabled={pending || !timeline.canUndo} onClick={() => history('undo')}>
            <Undo2 />
          </Icon>
          <Icon title="Redo (⇧⌘Z)" disabled={pending || !timeline.canRedo} onClick={() => history('redo')}>
            <Redo2 />
          </Icon>
          <span className="editRule" />
          <Icon title="Find and replace (⌘F)" active={panel === 'find'} onClick={() => open('find')}>
            <Search />
          </Icon>
          <Icon
            title="Go to line or symbol (⌃G)"
            active={panel === 'outline'}
            onClick={() => open('outline')}
          >
            <ListTree />
          </Icon>
          <Icon
            title="Insert a snippet or local word (⌃Space)"
            active={panel === 'insert'}
            onClick={() => open('insert')}
          >
            <CodeXml />
          </Icon>
          <span className="editRule" />
          <Icon title="Outdent lines (⌘[)" disabled={pending} onClick={() => editLines('outdent')}>
            <IndentDecrease />
          </Icon>
          <Icon title="Indent lines (⌘])" disabled={pending} onClick={() => editLines('indent')}>
            <IndentIncrease />
          </Icon>
          {marker && (
            <Icon title="Toggle line comment (⌘/)" disabled={pending} onClick={() => editLines('comment')}>
              <MessageSquareCode />
            </Icon>
          )}
          <button
            className="assistTrigger"
            type="button"
            title="Inline edit or completion (⌘K)"
            aria-expanded={panel === 'assist'}
            disabled={pending}
            onClick={() => (panel === 'assist' ? hidePanel() : open('assist'))}
          >
            <Sparkles /> Inline edit <kbd>⌘K</kbd>
          </button>
          {local.button}
          <span className="grow" />
          {canFormat && (
            <Icon title="Format document (⇧⌥F)" disabled={pending} onClick={formatDocument}>
              <Braces />
            </Icon>
          )}
          <select aria-label="Indentation" value={indent} onChange={(e) => setIndent(e.target.value)}>
            <option value="  ">2 spaces</option>
            <option value="    ">4 spaces</option>
            <option value={'\t'}>Tabs</option>
          </select>
          <Icon title="Editor commands" active={panel === 'commands'} onClick={() => open('commands')}>
            <Keyboard />
          </Icon>
        </div>
        {panel === 'find' && (
          <div
            className="editSearch"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.target.tagName === 'INPUT') {
                e.preventDefault()
                if (e.target === search.current) step(e.shiftKey)
                else replaceMatch(false)
              }
            }}
          >
            <div className="row">
              <input
                ref={search}
                aria-label="Find in file"
                placeholder="Find"
                autoFocus
                onFocus={(e) => e.target.select()}
                value={term}
                maxLength={1024}
                onChange={(e) => find(e.target.value)}
              />
              <button
                type="button"
                aria-label="Match case"
                title="Match case"
                aria-pressed={matchCase}
                onClick={() => setCase(!matchCase)}
              >
                Aa
              </button>
              <button
                type="button"
                aria-label="Whole words"
                title="Whole words"
                aria-pressed={whole}
                onClick={() => setWhole(!whole)}
              >
                ab
              </button>
              <small role="status">
                {hit >= 0
                  ? hit + 1 + ' of ' + hits.length
                  : hits.length + (hits.length === 1 ? ' match' : ' matches')}
              </small>
              <Icon title="Previous match (⇧⌘G)" disabled={!hits.length} onClick={() => step(true)}>
                <ArrowUp />
              </Icon>
              <Icon title="Next match (⌘G)" disabled={!hits.length} onClick={() => step(false)}>
                <ArrowDown />
              </Icon>
              <Icon title="Close find" onClick={hidePanel}>
                <X />
              </Icon>
            </div>
            <div className="row">
              <input
                aria-label="Replacement"
                placeholder="Replace with"
                value={replacement}
                maxLength={8192}
                onChange={(e) => replace(e.target.value)}
              />
              <button type="button" disabled={!hits.length || pending} onClick={() => replaceMatch(false)}>
                {hit < 0 ? 'Find next' : 'Replace'}
              </button>
              <button type="button" disabled={!hits.length || pending} onClick={() => replaceMatch(true)}>
                Replace all
              </button>
            </div>
          </div>
        )}
        <MergeConflicts {...{ draft, start, apply, reveal, pending }} />
        <div className="editBody" style={{ '--edit-row': rowHeight + 'px', '--edit-pad': pad + 'px' }}>
          <Gutter area={area} count={starts.length} active={cursor.line} />
          <div className="editSurface">
            <textarea
              ref={area}
              aria-label="File contents"
              aria-description="Control M switches Tab between indentation and moving focus."
              autoFocus
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              wrap="off"
              style={{ tabSize }}
              onCompositionStart={() => {
                timeline.startComposition(snapshot(area.current))
                compose(true)
              }}
              onCompositionEnd={finishComposition}
              onBlur={() => {
                finishComposition()
                beforeBlur.current = snapshot(area.current)
              }}
              value={draft}
              readOnly={pending}
              onChange={changed}
              onSelect={syncSelection}
              onPointerDown={() => {
                if (panel !== 'find' && panel !== 'assist') show('')
              }}
            />
            {local.suggestion && (
              <GhostText
                area={area}
                prefix={draft.slice(starts[cursor.line - 1], start)}
                line={cursor.line}
                tabSize={tabSize}
                text={local.suggestion}
              />
            )}
            {syntax && <HighlightLayer {...{ area, text: draft, syntax, pair, tabSize }} />}
          </div>
          {panel === 'assist' && (
            <EditorAssist
              key={project + '/' + path}
              {...{ area, project, path, draft, apply, pending }}
              close={hidePanel}
            />
          )}
          {panel && panel !== 'find' && panel !== 'assist' && (
            <Picker
              key={panel}
              mode={panel}
              initial={prefix}
              {...{ draft, path, starts, commands, choose }}
              close={hidePanel}
            />
          )}
        </div>
        <div className="editStatus row">
          <button type="button" title="Go to line or symbol" onClick={() => open('outline')}>
            Ln {cursor.line}, Col {cursor.column}
          </button>
          <small className="grow" role="status">
            {local.suggestion
              ? 'Tab to accept · Esc to dismiss'
              : local.loading
                ? 'Completing on this Mac…'
                : status || (end > start ? end - start + ' selected' : 'Select code to add it to a chat draft')}
          </small>
          {['Explain', 'Refactor', 'Test'].map((name) => (
            <button
              type="button"
              key={name}
              disabled={end <= start || pending}
              title={name + ' selection in chat draft'}
              onClick={() => ask(name)}
            >
              {name}
            </button>
          ))}
        </div>
        {mixed && <p>Use the external editor to preserve mixed line endings.</p>}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="row footer">
          <small className="grow">
            {custom.data?.name && <span className="customLanguage">{custom.data.name} · </span>}
            {starts.length} {starts.length > 1 ? 'lines' : 'line'} ·{' '}
            {mixed ? 'Mixed' : crlf ? 'CRLF' : 'LF'}
            {dirty ? ' · Unsaved' : ''}
          </small>
          {control}
          {discard && (
            <>
              <button
                type="button"
                className="button"
                onClick={() => {
                  warn(false)
                  area.current.focus()
                }}
              >
                Keep editing
              </button>
              <button type="button" className="button" onClick={close} disabled={pending}>
                Discard edits
              </button>
            </>
          )}
          <button type="submit" className="button primary" disabled={pending || !dirty || mixed}>
            Save
          </button>
        </div>
      </form>
    </Modal>,
    document.body
  )
}
