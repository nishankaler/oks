import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { call } from './ui'
import './temporary-chat.css'
import { markdownProseDirection } from '../main/shared/textDirection.mjs'

// A private exchange never enters the persisted draft, chat or account stores.
// The parent keeps rendering the same composer, keyboard and model selector.
export function useTemporaryChat(savedDraft, saveDraft, notice) {
  const [enabled, enable] = useState(false)
  const [draft, change] = useState('')
  const [messages, update] = useState([])
  const [partial, preview] = useState(null)
  const current = useRef()
  const busy = partial !== null

  const abort = () => {
    const pending = current.current
    if (!pending) return
    current.current = null
    pending.close()
    call('temporaryChat', pending.id, null).catch(() => {})
  }
  useEffect(() => {
    return abort
  }, [])
  function toggle() {
    abort()
    preview(null)
    update([])
    change(enabled ? '' : savedDraft)
    enable(!enabled)
  }
  function cancel() {
    abort()
    preview(null)
    // Don't pair the next question with a cancelled, partial answer.
    if (messages.at(-1)?.role === 'user') {
      if (!draft) change(messages.at(-1).content)
      update(messages.slice(0, -1))
    }
  }
  async function send({ model, effort, fast, ultrafast }, locked) {
    const content = draft.trim()
    if (!enabled || current.current || !content) return
    const next = [...messages, { role: 'user', content }]
    const id = crypto.randomUUID()
    let text = ''
    let frame = 0
    const off = window.studio.temporaryProgress(id, (delta) => {
      text += delta
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        if (current.current?.id === id) preview(text)
      })
    })
    const close = () => { off(); cancelAnimationFrame(frame) }
    current.current = { id, close }
    update(next)
    preview('')
    change('')
    try {
      const answer = await call('temporaryChat', id, { model, effort, fast, ultrafast, messages: next })
      if (current.current?.id !== id) return
      update([...next, { role: 'assistant', content: answer }])
    } catch (error) {
      if (current.current?.id !== id) return
      update(messages)
      change((value) => value || draft)
      if (error.message.startsWith('Saved model locked.')) locked(model)
      else notice(error.message, true)
    } finally {
      if (current.current?.id === id) {
        close()
        current.current = null
        preview(null)
      }
    }
  }
  return {
    enabled, toggle, busy, messages, partial, cancel, send,
    draft: enabled ? draft : savedDraft,
    setDraft: enabled ? change : saveDraft,
  }
}

export function TemporaryExchange({ chat }) {
  if (!chat.enabled || !chat.messages.length) return null
  return (
    <section aria-label="Temporary messages" className="temporaryExchange">
      {chat.messages.map(({ role, content }, i) => role === 'user' ? (
        <div key={i} className="userMsg" dir={markdownProseDirection(content)}>{content}</div>
      ) : (
        <div key={i} className="agentMsg" dir={markdownProseDirection(content)}>
          <Markdown remarkPlugins={[[gfm, { singleTilde: false }]]} skipHtml components={{ img: () => null, a: ({ children }) => <span>{children}</span> }}>{content}</Markdown>
        </div>
      ))}
      {chat.busy && <div className="userText" role="status" dir="auto" style={{ whiteSpace: 'pre-wrap' }}>{chat.partial || 'Thinking…'}</div>}
    </section>
  )
}
