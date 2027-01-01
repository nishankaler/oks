import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Bug, CodeXml, Cpu, FileText, MessageCircle, Plus, TextSearch, WandSparkles, X } from 'lucide-react'
import { unsafe } from '../main/shared/text-safety.cjs'
import { cancelLocal, runLocal, usePredictPrefs } from './predict'
import { call, Icon, Spinner } from './ui'
import { PredictSide } from './predict-side'
import { CodeBlock } from './chat-tools'
import './predict-composer.css'

const tools = [
  ['offline', 'Ask offline', MessageCircle, 'Ask', 'Ask about code or this chat…'],
  ['improve', 'Improve prompt', WandSparkles],
  ['summary', 'Summarize recent chat', FileText],
  ['explain', 'Explain code', TextSearch, 'Explain', 'Paste code or ask about code in this chat…'],
  ['code', 'Write code', CodeXml, 'Write', 'What should the code do?'],
  ['debug', 'Debug code', Bug, 'Debug', 'Describe a bug or paste an error…'],
]

export const CodeActions = createContext(null)

export function SuggestedFiles({ project, draft, refs, addRefs, textarea }) {
  const [matches, show] = useState([])
  useEffect(() => {
    if (/^[/!\s]/.test(draft) || unsafe(draft)) return
    let running = false
    const timer = setTimeout(async () => {
      if (
        document.hidden ||
        document.activeElement !== textarea.current ||
        document.documentElement.hasAttribute('data-screen-locked')
      )
        return
      running = true
      const result = await call('predict', 'files', project, draft.replace(/\s+/g, ' ')).catch(() => [])
      if (running) show(result)
      running = false
    }, 550)
    return () => {
      clearTimeout(timer)
      if (running) cancelLocal('files')
      running = false
    }
  }, [project, draft, textarea])
  const files = matches.filter((row) => !refs.includes(row.path))
  if (!files.length) return null
  return (
    <div className="row predictFiles" role="group" aria-label="Suggested project files">
      <span>Suggested</span>
      {files.map((file) => (
        <button
          type="button"
          className="row"
          key={file.path}
          title={'Attach ' + file.path + ' · Match on line ' + file.line}
          aria-label={'Attach ' + file.path}
          onClick={() => {
            addRefs([...refs, file.path])
            textarea.current?.focus()
          }}
        >
          <Plus size={13} />
          <span>
            <bdi>{file.path}</bdi>
          </span>
        </button>
      ))}
      <Icon
        title="Dismiss suggested files"
        onClick={() => {
          show([])
          textarea.current?.focus()
        }}
      >
        <X />
      </Icon>
    </div>
  )
}

export function PredictCode({ children }) {
  const actions = useContext(CodeActions)
  const snippet = children?.props?.children
  const block = <CodeBlock>{children}</CodeBlock>
  if (!actions || typeof snippet !== 'string' || !snippet.trim()) return block
  return (
    <div className="predictCode">
      {block}
      <div className="row predictCodeTools">
        {tools
          .filter(([key]) => actions[key])
          .map(([task, label, Symbol]) => (
            <Icon
              key={task}
              title={label + ' offline'}
              onClick={() => actions.open({ task, draft: snippet.trimEnd() })}
            >
              <Symbol />
            </Icon>
          ))}
      </div>
    </div>
  )
}

export function usePredictComposer({
  rows,
  items,
  project,
  refs,
  blocked,
  shell,
  draft,
  setDraft,
  textarea,
}) {
  const prefs = usePredictPrefs()
  const [menu, toggle] = useState(false)
  const [side, open] = useState(null)
  const [rewrite, review] = useState(null)
  const [hint, show] = useState(null)
  const typed = useRef('')
  const warmed = useRef(-Infinity)
  const cancel = useRef()
  const prior = useRef()
  const available = prefs.enabled && !shell
  const actions = tools.filter(([task]) => prefs[task])
  const codeActions = useMemo(
    () =>
      available && (prefs.explain || prefs.debug)
        ? { explain: prefs.explain, debug: prefs.debug, open }
        : null,
    [available, prefs.explain, prefs.debug]
  )
  const active = available && !blocked && !menu && !side && !rewrite
  const improving = available && prefs.improve && rewrite?.draft === draft
  const model = prefs.personal ? prefs.adapterId || 'personal' : 'base'
  useEffect(() => {
    if (!available) toggle(false)
    if (side && (!available || !prefs[side.task])) open(null)
  }, [available, prefs, side])
  useEffect(() => {
    if (!improving) {
      review(null)
      return
    }
    let live = true
    runLocal('improve', { text: draft })
      .catch((error) => ({ error: error.message }))
      .then((result) => {
        if (!live) return
        const error =
          result.error ||
          (result.cancelled
            ? 'Stopped.'
            : result.truncated
              ? 'Try a shorter prompt.'
              : !result.text || result.text.trim() === draft.trim()
                ? 'No changes suggested.'
                : '')
        review({ draft, text: error ? '' : result.text, error })
      })
    return () => {
      live = false
      cancelLocal('chat')
    }
  }, [improving, draft])
  const messages = useMemo(
    () =>
      available && (!blocked || menu)
        ? rows
            .filter(
              (row) => (row.type === 'userMessage' || row.type === 'agentMessage') && row.text && !row.live
            )
            .slice(-6)
        : [],
    [rows, available, blocked, menu]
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
    if (next && prior.current?.id === next && prior.current.model === model) {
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
    // Overlap cold MLX startup with typing. Keep the existing pause and
    // cancellation checks for the actual completion, including sensitive text.
    if (complete && ready() && performance.now() - warmed.current >= 10000) {
      warmed.current = performance.now()
      call('predict', 'warm').catch(() => {})
    }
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
        if (next) prior.current = { id: next, model, hint: suggestion }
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
  }, [next, complete, context, draft, textarea, model])

  const dismiss = () => {
    cancel.current?.()
    if (next) prior.current = { id: next, model, hint: null }
    show(null)
    review(null)
  }
  const close = () => {
    toggle(false)
    textarea.current?.focus()
  }
  useEffect(() => {
    if (!menu) return
    const escape = (e) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [menu])
  const accept = () => {
    const field = textarea.current
    if (!field || field.readOnly || field.value !== draft) return
    if (improving ? !rewrite.text : !hint || field.selectionStart !== draft.length) return
    dismiss()
    // Use the draft setter directly. Synthetic input would also score the text for cloud preemption.
    setDraft(improving ? rewrite.text : draft + hint.text)
    field.focus()
  }
  return {
    open: !!(menu || side || rewrite),
    suggestFiles: available && prefs.files,
    hint,
    codeActions,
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
      if (!improving && e.currentTarget.selectionStart !== e.currentTarget.value.length) dismiss()
    },
    dismiss,
    key(e) {
      if ((!hint && !improving) || e.metaKey || e.shiftKey || e.altKey || e.ctrlKey) return false
      if (e.key !== 'Escape' && (e.key !== 'Tab' || (!hint && !rewrite?.text))) return false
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
          <kbd>Tab</kbd>
        </button>
      </div>
    ),
    rewrite: improving && (
      <div className="predictRewrite" role="status" onMouseDown={(e) => e.preventDefault()}>
        {rewrite.text ? (
          <button
            type="button"
            aria-label="Accept improved prompt"
            title="Tab to replace your draft · Escape to dismiss"
            onClick={accept}
          >
            <span dir="auto">{rewrite.text}</span>
            <kbd>Tab</kbd>
          </button>
        ) : (
          <small className="row">
            {rewrite.error || (
              <>
                <Spinner /> Improving prompt…
              </>
            )}
          </small>
        )}
      </div>
    ),
    button: available && actions.length > 0 && (
      <div className="relative">
        <Icon title="Local AI" active={!!(menu || side || rewrite)} onClick={() => toggle(true)}>
          <Cpu />
        </Icon>
        {menu && (
          <>
            <div className="dismiss" onClick={close} />
            <div className="menu predictMenu">
              <small>On this Mac</small>
              {actions.map(([task, label, Symbol], i) => (
                <button
                  type="button"
                  key={task}
                  autoFocus={i === 0}
                  disabled={
                    (task === 'summary' && !context) ||
                    (task === 'improve' && (!draft.trim() || draft.length > 3500))
                  }
                  title={task === 'improve' ? 'Write a draft up to 3,500 characters first' : undefined}
                  onClick={() => {
                    toggle(false)
                    if (task === 'improve') {
                      textarea.current?.focus()
                      review({ draft })
                    } else open({ task, draft })
                  }}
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
    side: available && side && (
      <PredictSide
        start={side}
        items={items}
        project={project}
        refs={refs}
        actions={actions}
        close={() => {
          open(null)
          textarea.current?.focus()
        }}
      />
    ),
  }
}
