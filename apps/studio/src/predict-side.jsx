import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { ArrowUp, Check, Clipboard, Cpu, MessagesSquare, Square, SquarePen, X } from 'lucide-react'
import { unsafe } from '../main/shared/text-safety.cjs'
import { CodeBlock } from './chat-tools'
import { warm } from './cold.mjs'
import { cancelLocal, runLocal } from './predict'
import { Icon, Spinner } from './ui'
import './predict-side.css'

// Load older messages on demand without altering which page is visible in the main chat.
async function transcript(items, limit) {
  const message = (row) => !row.live && ['userMessage', 'agentMessage'].includes(row.type)
  let start = items.length
  let size = 0
  while (start && size < limit) {
    const row = items[--start]
    if (message(row) && row.text) size += row.text.length
  }
  const text = (await warm(items, start))
    .slice(start)
    .filter((row) => message(row) && row.text && !unsafe(row.text))
    .map((row) => (row.type === 'userMessage' ? 'User: ' : 'Assistant: ') + row.text)
    .join('\n')
  return { context: text.slice(-limit), clipped: start > 0 || text.length > limit }
}

const markdown = {
  pre: CodeBlock,
  a: ({ children }) => <span>{children}</span>,
  img: ({ alt }) => <span>{alt}</span>,
}

function Reply({ content, truncated, sources }) {
  const [copied, copy] = useState(false)
  return (
    <div className="agentMsg">
      {sources?.length > 0 && (
        <div className="predictSources" aria-label="Project excerpts used">
          {sources.map((row) => (
            <code key={row.path + ':' + row.start}>
              {row.path}:{row.start}
            </code>
          ))}
        </div>
      )}
      <Markdown remarkPlugins={[gfm]} components={markdown}>
        {content}
      </Markdown>
      {truncated && <small>Reply limit reached. Ask for a shorter example.</small>}
      <Icon
        title="Copy reply"
        onClick={async () => {
          await navigator.clipboard.writeText(content)
          copy(true)
          setTimeout(() => copy(false), 1600)
        }}
      >
        {copied ? <Check /> : <Clipboard />}
      </Icon>
    </div>
  )
}

export function PredictSide({ start, items, project, refs, actions, close }) {
  const modes = actions.filter(([, , , name]) => name)
  const [task, choose] = useState(start.task)
  const mode = modes.find(([key]) => key === task) || modes[0]
  const [text, edit] = useState('')
  const [history, update] = useState([])
  const [pending, send] = useState(null)
  const [error, fail] = useState('')
  const [search, include] = useState(true)
  const field = useRef()
  const stream = useRef()
  const long = text.length > 3500

  useEffect(() => {
    const summary = start.task === 'summary'
    const draft = summary ? 'Summarize recent chat' : start.draft
    choose(summary ? 'offline' : start.task)
    edit(summary ? '' : draft)
    fail('')
    send(draft.trim() && draft.length <= 3500 ? { task: start.task, text: draft } : null)
    field.current?.focus()
  }, [start])

  // Each request snapshots the current conversation. Main chat updates should never resubmit it.
  useEffect(() => {
    if (!pending) return
    let live = true
    async function ask() {
      const { context, clipped } = await transcript(items, pending.task === 'summary' ? 4000 : 50000)
      if (!live) return
      const previous = history.at(-1)?.sources?.map((row) => row.path) || []
      const result = await runLocal(
        pending.task,
        {
          text: pending.text,
          project: search && pending.task !== 'summary' ? project : undefined,
          refs: refs.length || !/\b(this|it|that|those|these)\b/i.test(pending.text) ? refs : previous,
          context,
          history: history.slice(-20).map(({ role, content }) => ({ role, content })),
        },
        'tools'
      )
      if (!live) return
      if (!result.text)
        throw Error(result.cancelled ? 'Stopped.' : 'No reply. Try rephrasing your question.')
      update([
        ...history,
        { role: 'user', content: pending.text },
        {
          role: 'assistant',
          content: result.text,
          sources: result.sources,
          truncated: result.truncated,
          clipped:
            clipped ||
            result.clipped ||
            history.length > 20 ||
            history.some((m) => m.content.length > 3500),
        },
      ])
      edit('')
      fail('')
    }
    ask()
      .catch((e) => {
        if (live) fail(e.message)
      })
      .finally(() => {
        if (live) send(null)
      })
    return () => {
      live = false
      cancelLocal('tools')
    }
  }, [pending])

  useEffect(() => {
    stream.current.scrollTop = stream.current.scrollHeight
  }, [history, pending, error])

  function submit() {
    if (pending || long || !text.trim()) return
    fail('')
    send({ task: mode[0], text })
    field.current?.focus()
  }

  return (
    <aside
      className="predictSide"
      aria-label="Offline side chat"
      onKeyDown={(e) => {
        if (['Escape', 'Enter', 'Tab'].includes(e.key)) e.stopPropagation()
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) close()
      }}
    >
      <div className="row predictSideHeader">
        <MessagesSquare />
        <strong className="grow">Side chat</strong>
        <small className="row">
          <Cpu /> On this Mac
        </small>
        <Icon
          title="Clear side chat"
          disabled={!history.length || !!pending}
          onClick={() => {
            update([])
            edit('')
            fail('')
            field.current?.focus()
          }}
        >
          <SquarePen />
        </Icon>
        <Icon title="Close side chat" onClick={close}>
          <X />
        </Icon>
      </div>
      <div className="scroll predictThread" ref={stream} role="log" aria-label="Offline replies">
        {!history.length && !pending && !error && (
          <div className="predictIntro">
            <strong>{mode?.[1] || 'Summarize recent chat'}</strong>
            <p>
              {project && search
                ? 'Name a file or function, attach a file in the main chat, or ask about the open file.'
                : 'Ask about the main chat or paste a snippet.'}{' '}
              Closing this panel clears the side chat.
            </p>
          </div>
        )}
        {history.map((row, i) =>
          row.role === 'user' ? (
            <div className="userMsg" key={i} dir="auto">
              {row.content}
            </div>
          ) : (
            <Reply key={i} {...row} />
          )
        )}
        {pending && (
          <>
            <div className="userMsg" dir="auto">
              {pending.text}
            </div>
            <div className="waiting">
              <Spinner /> Working locally…
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </div>
      {mode && (
        <form
          className="predictAsk"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          {modes.length > 1 && (
            <div className="row predictModes" role="group" aria-label="Offline tools">
              {modes.map(([key, label, Symbol, name]) => (
                <button
                  type="button"
                  key={key}
                  title={label}
                  aria-label={label}
                  aria-pressed={mode[0] === key}
                  disabled={!!pending}
                  onClick={() => {
                    choose(key)
                    field.current?.focus()
                  }}
                >
                  <Symbol /> {name}
                </button>
              ))}
            </div>
          )}
          <div className="row predictInput">
            <textarea
              ref={field}
              rows={2}
              aria-label="Offline message"
              dir="auto"
              placeholder={pending ? 'Working locally…' : mode[4]}
              value={pending ? '' : text}
              readOnly={!!pending}
              onChange={(e) => edit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  submit()
                }
              }}
            />
            {pending ? (
              <button
                type="button"
                className="send"
                title="Stop"
                aria-label="Stop offline reply"
                onClick={() => {
                  send(null)
                  field.current?.focus()
                }}
              >
                <Square fill="currentColor" />
              </button>
            ) : (
              <button
                type="submit"
                className="send"
                aria-label="Send offline"
                disabled={!text.trim() || long}
              >
                <ArrowUp />
              </button>
            )}
          </div>
          {long && <small>Shorten your message to 3,500 characters or fewer.</small>}
        </form>
      )}
      <small className="predictSideNote">
        {project && (
          <label>
            <input
              type="checkbox"
              checked={search}
              disabled={!!pending}
              onChange={(e) => include(e.target.checked)}
            />
            Search project
          </label>
        )}
        {history.at(-1)?.clipped
          ? 'Older context shortened · '
          : search && history.at(-1)?.sources?.length === 0
            ? 'No matching files · '
            : ''}
        Read-only · Offline
      </small>
    </aside>
  )
}
