import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Bug,
  CodeXml,
  Cpu,
  FileText,
  MessageCircle,
  Route,
  SpellCheck,
  TextSearch,
  WandSparkles,
} from 'lucide-react'
import { unsafe } from '../main/shared/text-safety.cjs'
import { cancelLocal, runLocal, usePredictPrefs } from './predict'
import { Icon, Modal, Spinner } from './ui'
import './predict-composer.css'

const tools = [
  ['offline', 'Ask offline', MessageCircle, 'Question'],
  ['improve', 'Improve prompt', WandSparkles, 'Draft'],
  ['spelling', 'Fix typos', SpellCheck, 'Draft'],
  ['route', 'Recommend a model', Route, 'Task'],
  ['summary', 'Summarize recent chat', FileText],
  ['explain', 'Explain code', TextSearch, 'Paste code'],
  ['code', 'Write code', CodeXml, 'What should the code do?'],
  ['debug', 'Debug code', Bug, 'Paste code and any error message'],
]

export function usePredictComposer({ rows, blocked, shell, draft, setDraft, textarea, models }) {
  const prefs = usePredictPrefs()
  const [panel, open] = useState('')
  const [hint, show] = useState(null)
  const typed = useRef('')
  const cancel = useRef()
  const prior = useRef()
  const available = prefs.enabled && !shell
  const actions = tools.filter(([task]) => prefs[task])
  const tool = actions.find(([task]) => task === panel)
  const active = available && !blocked && !panel
  useEffect(() => {
    if (!available || (panel && panel !== 'menu' && !tool)) open('')
  }, [available, panel, tool])
  const messages = useMemo(
    () =>
      available && (!blocked || panel)
        ? rows
            .filter(
              (row) => (row.type === 'userMessage' || row.type === 'agentMessage') && row.text && !row.live
            )
            .slice(-6)
        : [],
    [rows, available, blocked, panel]
  )
  const context = messages
    .map((row) => (row.type === 'userMessage' ? 'User: ' : 'Assistant: ') + row.text.slice(-1200))
    .join('\n')
    .slice(-4000)
  const reply = messages.at(-1)
  const next =
    active &&
    prefs.predict &&
    !draft &&
    reply?.type === 'agentMessage' &&
    reply.turn?.status === 'completed' &&
    !reply.turn.local &&
    reply.id
  const complete = active && prefs.complete && draft.length <= 160 && /^\p{L}[^\n]{3,}$/u.test(draft)

  useLayoutEffect(() => {
    const edited = typed.current === draft
    typed.current = ''
    show(null)
    if (!next && !(complete && edited)) return
    if (next && prior.current?.id === next && prior.current.personal === prefs.personal) {
      show(prior.current.hint)
      return
    }
    if (unsafe(draft) || (next && unsafe(context))) return
    const field = textarea.current
    if (!field) return
    let sent = false
    let dismissed = false
    const ready = () =>
      !dismissed &&
      !document.hidden &&
      !document.documentElement.hasAttribute('data-screen-locked') &&
      field.value === draft &&
      (!draft || (document.activeElement === field && field.selectionStart === draft.length))
    const timer = setTimeout(
      async () => {
        if (!ready()) return
        sent = true
        const result = await runLocal(
          next ? 'predict' : 'complete',
          { context: next ? context : '', text: draft },
          'chat'
        ).catch(() => null)
        sent = false
        if (!ready() || !result) return
        const suggestion = result.text?.trim() && !unsafe(result.text) ? result : null
        if (next) prior.current = { id: next, personal: prefs.personal, hint: suggestion }
        show(suggestion)
      },
      next ? 120 : 350
    )
    const stop = () => {
      dismissed = true
      clearTimeout(timer)
      if (sent) cancelLocal('chat')
      sent = false
    }
    cancel.current = stop
    return () => {
      stop()
      cancel.current = null
    }
  }, [next, complete, context, draft, textarea, prefs.personal])

  const dismiss = () => {
    cancel.current?.()
    if (next) prior.current = { id: next, personal: prefs.personal, hint: null }
    show(null)
  }
  const close = () => {
    open('')
    textarea.current?.focus()
  }
  useEffect(() => {
    if (panel !== 'menu') return
    const escape = (e) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [panel])
  const accept = () => {
    const field = textarea.current
    if (!hint || field.value !== draft || field.selectionStart !== draft.length) return
    dismiss()
    // Use the draft setter directly. Synthetic input would also score the text for cloud preemption.
    setDraft(draft + hint.text)
    field.focus()
  }
  return {
    open: !!panel,
    hint,
    edit(e) {
      const el = e.currentTarget
      if (
        !e.nativeEvent.isComposing &&
        e.nativeEvent.inputType === 'insertText' &&
        el.selectionStart === el.value.length
      )
        typed.current = el.value
    },
    select(e) {
      if (e.currentTarget.selectionStart !== e.currentTarget.value.length) dismiss()
    },
    dismiss,
    key(e) {
      if (!hint || e.metaKey || e.shiftKey || e.altKey || e.ctrlKey) return false
      if (e.key !== 'Tab' && e.key !== 'Escape') return false
      e.preventDefault()
      if (e.key === 'Tab') accept()
      else dismiss()
      return true
    },
    ghost: hint && (
      <div className="predictGhost" dir="auto" role="status">
        <span aria-hidden="true">{draft}</span>
        <wbr />
        {hint.text}
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={accept}
          aria-label="Accept local suggestion"
          title={
            hint.personal
              ? 'Personalized next prompt · Tab to accept or Escape to dismiss'
              : 'Accept with Tab or dismiss with Escape'
          }
        >
          <kbd>Tab</kbd> {Math.round(hint.ms)} ms
        </button>
      </div>
    ),
    button: available && actions.length > 0 && (
      <div className="relative">
        <Icon title="Local AI" active={!!panel} onClick={() => open('menu')}>
          <Cpu />
        </Icon>
        {panel === 'menu' && (
          <>
            <div className="dismiss" onClick={close} />
            <div className="menu predictMenu">
              <small>On this Mac</small>
              {actions.map(([task, label, Symbol], i) => (
                <button
                  type="button"
                  key={task}
                  autoFocus={i === 0}
                  disabled={(task === 'summary' && !context) || (task === 'route' && !models.length)}
                  onClick={() => open(task)}
                >
                  <Symbol />
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    ),
    dialog: available && tool && <LocalTool {...{ tool, context, draft, setDraft, models, close }} />,
  }
}

function LocalTool({ tool, context, draft, setDraft, models, close }) {
  const [task, title, , label] = tool
  const summary = task === 'summary'
  const [text, edit] = useState(summary ? '' : draft)
  const [output, set] = useState(null)
  const [busy, load] = useState(false)
  const [copied, copy] = useState(false)
  const allowed = summary || (!!text.trim() && text.length <= 3500)
  const rewrite = task === 'improve' || task === 'spelling'
  const run = async () => {
    load(true)
    copy(false)
    set(null)
    const result = await runLocal(
      task,
      {
        text,
        context: summary ? context : '',
        models:
          task === 'route'
            ? [...new Set(models.map((m) => m.label).filter(Boolean))].slice(0, 16)
            : undefined,
      },
      'tools'
    ).catch((error) => ({ error: error.message }))
    set(result)
    load(false)
  }
  useEffect(() => {
    if (allowed) run()
    return () => {
      cancelLocal('tools')
    }
  }, [])
  return (
    <Modal title={title} close={close}>
      <small>
        {summary
          ? 'Uses recent messages from this chat on your Mac.'
          : 'Uses only the text below on your Mac. No files attached.'}
      </small>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (allowed && !busy) run()
        }}
      >
        {!summary && (
          <label>
            {label}
            <textarea
              autoFocus
              readOnly={busy}
              value={text}
              rows={3}
              onChange={(e) => {
                edit(e.target.value)
                set(null)
              }}
            />
            {text.length > 3500 && <small>Shorten the input to 3,500 characters or fewer.</small>}
          </label>
        )}
        {output?.error && (
          <p role="alert" className="error">
            {output.error}
          </p>
        )}
        {output?.text && (
          <div className="predictOutput" role="status">
            <pre>{output.text}</pre>
            <small>Local AI · {Math.round(output.ms)} ms</small>
          </div>
        )}
        {output?.truncated && (
          <p role="alert">The reply reached the local output limit. Try a shorter request.</p>
        )}
        {!busy && output && !output.text && !output.error && !output.truncated && (
          <p role="status">
            {output.cancelled ? 'Local generation stopped.' : 'No suggestion. Try a different prompt.'}
          </p>
        )}
        {output?.text && (
          <small>This small model can make factual and calculation errors. Check its answers.</small>
        )}
        <div className="row footer">
          {busy ? (
            <span className="row grow">
              <Spinner /> Working locally…
            </span>
          ) : (
            <button
              className={'button' + (output?.text ? '' : ' primary')}
              type="submit"
              disabled={!allowed}
            >
              {output?.text ? 'Try again' : 'Run locally'}
            </button>
          )}
          <span className="grow" />
          {output?.text && (
            <>
              <button
                type="button"
                className="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(output.text)
                  copy(true)
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
              {rewrite && !output.truncated && (
                <button
                  type="button"
                  className="button primary"
                  onClick={() => {
                    setDraft(output.text)
                    close()
                  }}
                >
                  Use draft
                </button>
              )}
            </>
          )}
          <button type="button" className="button" onClick={close}>
            {busy ? 'Cancel' : 'Close'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
