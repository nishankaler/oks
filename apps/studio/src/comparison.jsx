import { SpecLine } from './model-specs'
import { useEffect, useRef } from 'react'
import { ArrowRight, ArrowLeftRight, Clipboard, PanelRightClose, Square, AppWindow } from 'lucide-react'
import { Icon, call, Spinner, useLoad } from './ui'
import { timeline } from './timeline.mjs'
import './comparison.css'

export function Companion({ chat, choices, session, pick, swap, close, insert, notice }) {
  const state = useLoad(() => call('history', chat.id), [chat.id, session?.busy])
  const items = state.data
    ? timeline(
        { [chat.id]: session },
        { method: 'history', params: { turns: state.data, threadId: chat.id } }
      )[chat.id].items
    : session?.items || []
  const messages = items.filter((i) => ['userMessage', 'agentMessage', 'plan'].includes(i.type) && i.text)
  const stream = useRef(),
    stick = useRef(true)
  useEffect(() => {
    if (stick.current && stream.current) stream.current.scrollTop = stream.current.scrollHeight
  }, [session?.items, state.data])
  return (
    <aside className="companion" aria-label="Chat alongside">
      <div className="row besideHeader">
        <select
          className="grow"
          aria-label="Chat alongside"
          value={chat.id}
          onChange={(e) => pick(e.target.value)}
        >
          {choices.map((c) => (
            <option value={c.id} key={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <Icon title="Swap chats" onClick={swap}>
          <ArrowLeftRight />
        </Icon>
        <Icon title="Pop out chat" onClick={() => call('popChat', chat.id).catch((e) => notice(e.message, true))}>
          <AppWindow />
        </Icon>
        <Icon title="Close side chat" onClick={close}>
          <PanelRightClose />
        </Icon>
      </div>
      <div
        className="scroll grow besideStream"
        ref={stream}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 56
        }}
      >
        {messages.map((item) => (
          <div key={item.id} className={item.type === 'userMessage' ? 'besidePrompt' : 'besideReply'}>
            {item.text}
            <div className="row">
              <Icon title="Copy text" onClick={() => navigator.clipboard.writeText(item.text)}>
                <Clipboard />
              </Icon>
              <button className="link" onClick={() => insert(item.text)}>
                Quote in Draft
              </button>
            </div>
          </div>
        ))}
        {session?.busy && (
          <div className="row">
            <Spinner />
            {session.progress || 'Working'}
            <Icon
              title="Stop side chat"
              onClick={() => call('stop', chat.id).catch((e) => notice(e.message, true))}
            >
              <Square />
            </Icon>
          </div>
        )}
        {state.loading && !messages.length && <Spinner />}
        {(state.error || session?.error) && <p className="error">{state.error || session.error}</p>}
      </div>
      <button className="button" onClick={swap}>
        {session?.requests?.length ? 'Review Pending Request' : 'Continue in Chat'}
        <ArrowRight />
      </button>
    </aside>
  )
}

import { useState } from 'react'
import { Check, GitFork } from 'lucide-react'
import { Modal } from './ui'
import { ModelIcon } from './model-icon'
import { chatEffortNames, supportsEffort } from '../main/shared/effort.cjs'
export function Compare({ models, preferred, project, initial, update, close, library, sessions, open }) {
  const [prompt, type] = useState(initial.replace(/\/compare\s*$/, ''))
  const [effort, choose] = useState('default'),
    [mode, switchMode] = useState('read')
  const [ids, pick] = useState(() =>
    [models.find((m) => m.id === preferred) || models[0]].filter(Boolean).map((m) => m.id)
  )
  const [busy, setBusy] = useState(false),
    [error, fail] = useState('')
  const levels = Object.entries(chatEffortNames).filter(([level]) =>
    ids.every((id) =>
      supportsEffort(
        models.find((m) => m.id === id),
        level
      )
    )
  )
  const supported = levels.some(([level]) => level === effort)
  const warm = models.length > 1 && (ids.find((id) => /^(key|cli)-/.test(id)) || ids[0])
  const composing = !!prompt.trim()
  useEffect(() => {
    if (warm) call('prepareOpenKey', project.id, warm, composing).catch(() => {})
  }, [project.id, warm, composing])
  const rows = library.chats.filter((c) => c.comparison?.batch && !c.archived)
  const batches = [
    ...new Set(
      rows
        .filter((c) => [c.comparison.origin, c.project].includes(project.id))
        .map((c) => c.comparison.batch)
    ),
  ]
  async function run() {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      const result = await call('compare', {
        project: project.id,
        text: prompt,
        ids,
        effort,
        isolated: mode === 'trees',
      })
      if (!result) return
      update(result.library)
      const errors = result.results.filter((r) => r.error)
      if (errors.length) {
        fail(
          errors.map((r) => r.label + ' · ' + r.error + (r.folder ? ' (' + r.folder + ')' : '')).join('\n')
        )
        pick([])
        return
      }
      open(...result.results.map((r) => result.library.chats.find((c) => c.id === r.id)))
    } catch (e) {
      fail(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Compare Models"
      close={() => {
        if (!busy) close()
      }}
    >
      <p>
        Start a fresh chat for each model with the prompt below. Each run can use paid credits. Attachments
        and prior turns stay here.
      </p>
      <textarea
        autoFocus
        aria-label="Comparison prompt"
        rows={4}
        placeholder="Ask the same question across models…"
        value={prompt}
        disabled={busy}
        maxLength={100000}
        onChange={(e) => type(e.target.value)}
      />
      <div className="compareChoices scroll">
        {models.map((m) => (
          <button
            className={'row full ' + (ids.includes(m.id) ? 'chosen' : '')}
            key={m.id}
            disabled={busy || (!ids.includes(m.id) && ids.length === 4)}
            aria-pressed={ids.includes(m.id)}
            onClick={() => pick(ids.includes(m.id) ? ids.filter((id) => id !== m.id) : [...ids, m.id])}
          >
            <ModelIcon model={m.model} />
            <span className="grow">
              {m.label}
              <SpecLine model={m} />
            </span>
            <small>{m.keyLabel}</small>
            {ids.includes(m.id) && <Check />}
          </button>
        ))}
        {models.length < 2 && <p>Add at least two models to compare replies.</p>}
      </div>
      <div className="row">
        <select
          className="grow"
          aria-label="Comparison workspace"
          value={mode}
          disabled={busy || project.noFolder}
          onChange={(e) => switchMode(e.target.value)}
        >
          <option value="read">
            {project.noFolder ? 'No folder · Separate chats' : 'Read Only · Same Project'}
          </option>
          {!project.noFolder && <option value="trees">Separate Git Worktrees</option>}
        </select>
        <select
          aria-label="Comparison effort"
          value={effort}
          disabled={busy}
          onChange={(e) => choose(e.target.value)}
        >
          {!supported && (
            <option value={effort} disabled>
              Choose a shared effort
            </option>
          )}
          {levels.map(([id, label]) => (
            <option key={id} value={id}>
              {label} Effort
            </option>
          ))}
        </select>
      </div>
      {mode === 'trees' && (
        <p>
          Each branch starts at HEAD with Default Permissions. Local uncommitted edits stay in this
          checkout.
        </p>
      )}
      {error && <p className="error">{error}</p>}
      <div className="row footer">
        <button
          className="button primary"
          disabled={busy || !supported || !prompt.trim() || ids.length < 2}
          onClick={run}
        >
          {busy ? <Spinner /> : <GitFork />}Run Comparison · {ids.length}
        </button>
      </div>
      {batches.length > 0 && <h3>Recent Comparisons</h3>}
      {batches.slice(0, 10).map((batch) => {
        const chats = rows.filter((c) => c.comparison.batch === batch)
        return (
          <section key={batch}>
            <div className="row">
              <b className="grow">{chats[0].title.split(' · ').slice(1).join(' · ')}</b>
              {chats.length > 1 && (
                <button className="button" disabled={busy} onClick={() => open(...chats)}>
                  Side by Side
                </button>
              )}
            </div>
            {chats.map((c) => (
              <button key={c.id} className="row entry full left" disabled={busy} onClick={() => open(c)}>
                <span className="grow">
                  {c.comparison.model}
                  <small>
                    {c.comparison.branch} {c.comparison.sha.slice(0, 8)}
                  </small>
                </span>
                {sessions[c.id]?.requests?.length ? (
                  'Approval'
                ) : sessions[c.id]?.busy ? (
                  <Spinner />
                ) : (
                  <ArrowRight />
                )}
              </button>
            ))}
          </section>
        )
      })}
    </Modal>
  )
}
