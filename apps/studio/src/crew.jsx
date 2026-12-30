import { useEffect, useState } from 'react'
import { Bot, Pencil, Plus } from 'lucide-react'
import { call, Icon, Modal } from './ui'
import { PluginMenu } from './plugin-menu'
import './crew.css'

export function useCrew() {
  const [agents, set] = useState([])
  useEffect(() => {
    call('crew')
      .then(set)
      .catch(() => {})
    return window.studio.listen?.((event) => {
      if (event.method === 'crew/changed') set(event.params.agents)
    })
  }, [])
  return agents
}

export function CrewList({ agents, chats, sessions, unread, active, open, edit }) {
  return (
    <section className="crewList" aria-label="Agents">
      <div className="row sideTitle">
        <span className="grow">Agents</span>
        <Icon title="New agent" onClick={() => edit({})}>
          <Plus />
        </Icon>
      </div>
      {!agents.length && (
        <button className="row addProject" onClick={() => edit({})}>
          <Plus />
          Create an agent
        </button>
      )}
      {agents.map((agent) => {
        const own = chats.filter((c) => c.project === agent.project)
        const waiting = own.some((c) => sessions[c.id]?.requests?.length)
        const working = own.some((c) => sessions[c.id]?.busy)
        const status = waiting
          ? 'Needs your answer'
          : working
            ? 'Working'
            : own.some((c) => unread.includes(c.id))
              ? 'New reply'
              : ''
        return (
          <div className={'row folder' + (active === agent.project ? ' chosen' : '')} key={agent.id}>
            <button
              className="grow row agentRow"
              aria-current={active === agent.project ? 'page' : undefined}
              onClick={() => open(agent, own[0])}
            >
              <Bot />
              <span className="grow">{agent.name}</span>
              {status && (
                <span
                  className={'agentDot' + (waiting ? ' waiting' : working ? ' working' : '')}
                  role="img"
                  aria-label={status}
                  title={status}
                />
              )}
            </button>
            <Icon title={'Edit ' + agent.name} onClick={() => edit(agent)}>
              <Pencil />
            </Icon>
          </div>
        )
      })}
    </section>
  )
}

export function CrewEditor({ agent, models, close, created }) {
  const [form, set] = useState({ name: '', instructions: '', tags: [], model: models[0]?.id, ...agent })
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const change = (patch) => set((old) => ({ ...old, ...patch }))
  async function run(action) {
    wait(true)
    fail('')
    try {
      await action()
      close()
    } catch (e) {
      fail(e.message)
      wait(false)
    }
  }
  function save(event) {
    event.preventDefault()
    const { name, instructions, tags, model } = form
    const input = { name, instructions, tags, model }
    run(async () => {
      if (agent.id) return call('crewUpdate', agent.id, input)
      await created(await call('crewCreate', input))
    })
  }
  return (
    <Modal title={agent.id ? 'Edit agent' : 'New agent'} close={close}>
      <form className="crewEditor" onSubmit={save}>
        <label>
          Name
          <input
            autoFocus
            required
            maxLength={40}
            value={form.name}
            onChange={(e) => change({ name: e.target.value })}
          />
        </label>
        <label>
          What should it do?
          <textarea
            rows={6}
            maxLength={15000}
            placeholder="Its job, how you like things done, and anything it should always know"
            value={form.instructions}
            onChange={(e) => change({ instructions: e.target.value })}
          />
        </label>
        <label>
          Model
          <select value={form.model || ''} onChange={(e) => change({ model: e.target.value })}>
            {!models.length && <option value="">Connect a model in Settings</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label || m.model}
              </option>
            ))}
          </select>
        </label>
        <div className="row">
          <span className="grow">Plugins it can use</span>
          <PluginMenu tags={form.tags} setTags={(tags) => change({ tags })} />
        </div>
        <small>
          Full Access is set in the agent’s chat, with the permissions button. It applies to this agent
          only.
        </small>
        {error && <p role="alert">{error}</p>}
        <div className="row">
          {agent.id && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => run(() => call('crewRemove', agent.id))}
            >
              Delete
            </button>
          )}
          <span className="grow" />
          <button className="button primary" disabled={busy || !form.name.trim()}>
            {agent.id ? 'Save' : 'Create agent'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
