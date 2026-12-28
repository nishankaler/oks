import { modelSummary } from './model-specs'
import { useLayoutEffect, useRef, useState } from 'react'
import { Check, RotateCcw, X } from 'lucide-react'
import { modelLabel } from '../main/model-label.cjs'
import { call, Icon, Spinner, useLoad } from './ui'
import { lineStarts, position } from './edit-tools.mjs'
import './editor-assist.css'

function capture(box) {
  const { value, selectionStart: start, selectionEnd: end } = box
  const { line, column } = position(lineStarts(value), start)
  return {
    value,
    start,
    end,
    line,
    column,
    selected: value.slice(start, end),
    before: value.slice(Math.max(0, start - 2000), start).replace(/^[\udc00-\udfff]/, ''),
    after: value.slice(end, end + 2000).replace(/[\ud800-\udbff]$/, ''),
  }
}

export function EditorAssist({ area, project, path, draft, apply, pending, close }) {
  const [source, target] = useState(() => capture(area.current))
  const [complete, setComplete] = useState(false)
  const [instruction, write] = useState('')
  const [includeContext, include] = useState(false)
  const [choice, choose] = useState(() => localStorage.getItem('preferredModel'))
  const [proposal, review] = useState('')
  const [error, fail] = useState('')
  const [locked, lock] = useState('')
  const [unlocking, wait] = useState(false)
  const [busy, working] = useState(false)
  const active = useRef(null)
  const keys = useLoad(() => call('keys'))
  const options = keys.data || []
  const model = options.find((m) => m.id === choice) || options[0]
  const { selected, line, column } = source
  const stale = source.value !== draft
  const language = /\.([a-z0-9][a-z0-9+#_-]{0,15})$/i.exec(path)?.[1].toLowerCase() || 'text'
  const operation = selected ? 'edit' : complete ? 'complete' : 'generate'
  const before = includeContext ? source.before : ''
  const after = includeContext ? source.after : ''
  const missing = operation === 'complete' ? !before && !after : !instruction.trim()
  const blocked = pending || stale || busy || unlocking || !model || missing || selected.length > 12000

  function cancel() {
    const id = active.current
    active.current = null
    if (id) call('editorAssist', project, 'cancel', { id }).catch(() => {})
  }
  useLayoutEffect(() => cancel, [project, path])
  useLayoutEffect(() => {
    if (stale && active.current) {
      cancel()
      working(false)
    }
  }, [stale])

  function retarget() {
    target(capture(area.current))
    review('')
    fail('')
    include(false)
    setComplete(false)
  }
  async function request() {
    if (active.current || blocked || area.current.value !== source.value) return
    const id = crypto.randomUUID()
    active.current = id
    working(true)
    review('')
    fail('')
    lock('')
    try {
      const result = await call('editorAssist', project, 'request', {
        id,
        model: model.id,
        operation,
        language,
        instruction,
        selected,
        includeContext,
        before,
        after,
      })
      if (active.current === id && result) review(result)
    } catch (e) {
      if (active.current !== id) return
      if (e.message.includes('Saved model locked')) lock(model.id)
      fail(e.message)
    } finally {
      if (active.current === id) {
        active.current = null
        working(false)
      }
    }
  }
  async function unlock() {
    wait(true)
    try {
      await call('unlockModel', locked)
      lock('')
      fail('')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  function accept() {
    if (!proposal || stale || pending || area.current.value !== source.value) return
    const { start, end } = source
    if (
      apply({
        from: start,
        to: end,
        text: proposal,
        anchor: start,
        focus: start + proposal.length,
        requireUndo: true,
      })
    )
      close()
  }

  return (
    <section
      className={'editorAssist scroll' + (proposal ? ' reviewing' : '')}
      aria-label="Inline code assistance"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="row">
        <b className="grow">
          {selected ? 'Edit selection' : 'Insert at cursor'} · {line}:{column}
        </b>
        <Icon title="Close inline edit" onClick={close}>
          <X />
        </Icon>
      </div>
      {stale && <div role="alert">The draft changed. Choose a new position to continue.</div>}
      {(stale || (!busy && !proposal)) && (
        <button type="button" className="link" onClick={retarget}>
          Use current cursor or selection
        </button>
      )}
      {proposal ? (
        <>
          <small role="status">
            {model?.model} · Accept edits the draft. Save separately to write the file.
          </small>
          <div className="assistComparison">
            <div>
              <b>Original</b>
              <pre aria-label="Original code">{selected || 'Insertion at ' + line + ':' + column}</pre>
            </div>
            <div>
              <b>Proposed</b>
              <pre aria-label="Proposed code">{proposal}</pre>
            </div>
          </div>
          {proposal === selected && <small>The proposal matches the selection.</small>}
          <div className="assistButtons row">
            <button className="button" type="button" onClick={close}>
              Reject
            </button>
            <button className="button" type="button" onClick={() => review('')}>
              Refine
            </button>
            <button className="button" type="button" disabled={blocked} onClick={request}>
              <RotateCcw /> Retry
            </button>
            <button
              className="button assistAction"
              type="button"
              disabled={stale || pending || proposal === selected}
              onClick={accept}
            >
              <Check /> Accept
            </button>
          </div>
        </>
      ) : (
        <>
          {!selected && (
            <div className="row">
              <button
                type="button"
                aria-pressed={!complete}
                disabled={busy}
                onClick={() => setComplete(false)}
              >
                Generate
              </button>
              <button
                type="button"
                aria-pressed={complete}
                disabled={busy}
                onClick={() => setComplete(true)}
              >
                Complete at cursor
              </button>
            </div>
          )}
          <textarea
            aria-label="Inline instruction"
            autoFocus
            disabled={busy}
            placeholder={
              selected
                ? 'How should the selection change?'
                : complete
                  ? 'Optional guidance for the completion'
                  : 'Describe the code to insert'
            }
            maxLength={2000}
            value={instruction}
            onChange={(e) => write(e.target.value)}
          />
          {keys.loading ? (
            <small>Loading models…</small>
          ) : keys.error ? (
            <div role="alert">
              {keys.error}{' '}
              <button type="button" className="link" onClick={keys.refresh}>
                Retry
              </button>
            </div>
          ) : !model ? (
            <small>Connect a model in Settings to request code.</small>
          ) : (
            <>
              <select
                aria-label="Inline model"
                value={model.id}
                disabled={busy || unlocking}
                onChange={(e) => {
                  choose(e.target.value)
                  lock('')
                  fail('')
                }}
              >
                {options.map((m) => (
                  <option key={m.id} value={m.id}>
                    {modelLabel(m.model)} · {m.label} · {modelSummary(m)}
                  </option>
                ))}
              </select>
              <small>{model.base || 'OpenKey'} · One completion may incur charges, even if stopped.</small>
            </>
          )}
          <label className="assistContext">
            <input
              type="checkbox"
              checked={includeContext}
              disabled={busy}
              onChange={(e) => include(e.target.checked)}
            />
            Include nearby code ({source.before.length} characters before, {source.after.length} after)
          </label>
          {complete && missing && (
            <small>Completion needs nearby code. Include it above or choose Generate.</small>
          )}
          {selected.length > 12000 ? (
            <div role="alert">Select up to 12,000 characters.</div>
          ) : (
            <details>
              <summary>
                Review input · {language}, instruction and {selected.length + before.length + after.length}{' '}
                code characters
              </summary>
              <small>Studio sends only these fields with its inline editing instructions.</small>
              {instruction && (
                <>
                  <b>Instruction</b>
                  <pre>{instruction}</pre>
                </>
              )}
              {before && (
                <>
                  <b>Before</b>
                  <pre>{before}</pre>
                </>
              )}
              {selected && (
                <>
                  <b>Selection</b>
                  <pre>{selected}</pre>
                </>
              )}
              {after && (
                <>
                  <b>After</b>
                  <pre>{after}</pre>
                </>
              )}
            </details>
          )}
          {error && <div role="alert">{error}</div>}
          <div className="assistButtons row">
            {busy ? (
              <>
                <small className="grow" role="status">
                  Waiting for approval or response…
                </small>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    cancel()
                    working(false)
                  }}
                >
                  <Spinner /> Stop
                </button>
              </>
            ) : locked ? (
              <button type="button" disabled={unlocking} className="button" onClick={unlock}>
                Unlock model
              </button>
            ) : (
              <button type="button" className="button assistAction" disabled={blocked} onClick={request}>
                Request suggestion
              </button>
            )}
          </div>
        </>
      )}
    </section>
  )
}
