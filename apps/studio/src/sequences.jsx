import { modelSummary } from './model-specs'
import { useState, useEffect } from 'react'
import { ArrowRight, Plus, Trash2, Play, Square, RotateCcw } from 'lucide-react'
import { call, Icon, Modal, Load, useLoad } from './ui'
import { agentNames } from '../main/shared/studio-agents.cjs'

export function Workflows({ project, models, preferred, open, close }) {
  const [editing, edit] = useState(false),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const [steps, change] = useState([
    { profile: 'explore', text: '' },
    { profile: 'review', text: '' },
  ])
  const state = useLoad(() => call('workflows', project.id, 'list'), [project.id])
  useEffect(
    () =>
      window.studio.listen((e) => {
        if (e.method === 'turn/completed' || e.method === 'chat/updated') state.refresh()
      }),
    []
  )
  async function act(action, value) {
    if (busy) return
    wait(true)
    fail('')
    try {
      await call('workflows', project.id, action, value)
      if (action === 'create') {
        edit(false)
        change([
          { profile: 'explore', text: '' },
          { profile: 'review', text: '' },
        ])
      }
      state.refresh()
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="Workflows" close={close}>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const form = new FormData(e.target)
            act('create', {
              name: form.get('name'),
              steps,
              model: form.get('model'),
              automatic: form.has('auto'),
            })
          }}
        >
          <label>
            Workflow name
            <input name="name" autoFocus placeholder="Review a release" maxLength={100} required />
          </label>
          <label>
            Model
            <select name="model" defaultValue={preferred} required>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} · {m.keyLabel} · {modelSummary(m)}
                </option>
              ))}
            </select>
          </label>
          {steps.map((s, i) => {
            const patch = (val) => change(steps.with(i, { ...s, ...val }))
            return (
              <div key={i}>
                <div className="row">
                  <b>Step {i + 1}</b>
                  <select
                    aria-label={'Step ' + (i + 1) + ' agent'}
                    value={s.profile}
                    onChange={(e) => patch({ profile: e.target.value })}
                  >
                    {['explore', 'plan', 'review', 'build'].map((p) => (
                      <option key={p} value={p}>
                        {agentNames[p]} · {p === 'build' ? 'Ask before changes' : 'Read only'}
                      </option>
                    ))}
                  </select>
                  <Icon
                    disabled={steps.length === 2}
                    title="Remove step"
                    onClick={() => change(steps.filter((_, n) => n !== i))}
                  >
                    <Trash2 />
                  </Icon>
                </div>
                <textarea
                  required
                  rows={2}
                  value={s.text}
                  maxLength={6000}
                  onChange={(e) => patch({ text: e.target.value })}
                  placeholder={i ? 'Use the preceding answer to…' : 'Start by…'}
                />
              </div>
            )
          })}
          <button
            type="button"
            className="link"
            disabled={steps.length === 8}
            onClick={() => change([...steps, { profile: 'explore', text: '' }])}
          >
            <Plus />
            Add step
          </button>
          {!steps.some((s) => s.profile === 'build') && (
            <label className="row">
              <input name="auto" type="checkbox" />
              Continue automatically through read-only steps
            </label>
          )}
          <div className="row footer">
            <button type="button" onClick={() => edit(false)}>
              Back
            </button>
            <button type="submit" className="button primary" disabled={busy || !models.length}>
              Save workflow
            </button>
          </div>
        </form>
      ) : (
        <>
          <p>
            Run a sequence of chats in {project.name}. Each step receives the previous answer. Review each
            step or run read-only steps together. Each chat can use paid credits.
          </p>
          <Load state={state}>
            {(rows) =>
              rows.map((row) => (
                <section className="workflowRow" key={row.id}>
                  <div className="row">
                    <b className="grow">{row.name}</b>
                    <small>
                      {row.index}/{row.steps.length} · {row.status}
                    </small>
                    {row.status !== 'running' && (
                      <Icon disabled={busy} title="Remove workflow" onClick={() => act('remove', row.id)}>
                        <Trash2 />
                      </Icon>
                    )}
                  </div>
                  {row.steps.map((step, i) => (
                    <details key={i}>
                      <summary>
                        {i < row.index ? '✓ ' : ''}
                        {i + 1}. {agentNames[step.profile]} · {step.text.slice(0, 56)}
                      </summary>
                      <p>{step.text}</p>
                      {step.answer && <p>{step.answer}</p>}
                      {step.chat && (
                        <button className="link" onClick={() => open(step.chat)}>
                          Open chat
                          <ArrowRight />
                        </button>
                      )}
                    </details>
                  ))}
                  {row.error && <small className="error">{row.error}</small>}
                  <div className="row footer">
                    {row.status === 'running' ? (
                      <button className="button" disabled={busy} onClick={() => act('stop', row.id)}>
                        <Square />
                        Stop
                      </button>
                    ) : row.status === 'complete' ? (
                      <button className="button" disabled={busy} onClick={() => act('restart', row.id)}>
                        <RotateCcw />
                        Copy for another run
                      </button>
                    ) : (
                      <button className="button" disabled={busy} onClick={() => act('run', row.id)}>
                        <Play />
                        {row.automatic ? 'Run remaining steps' : 'Review step ' + (row.index + 1)}
                      </button>
                    )}
                  </div>
                </section>
              ))
            }
          </Load>
          <button className="button primary" disabled={busy} onClick={() => edit(true)}>
            <Plus />
            New workflow
          </button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </Modal>
  )
}
