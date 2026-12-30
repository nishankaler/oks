import { useEffect, useState } from 'react'
import { Activity, Bot, Pencil, Plus } from 'lucide-react'
import { call, Icon, Modal, useLoad } from './ui'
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

function agentState(chats, sessions) {
  const waiting = chats.some((c) => sessions[c.id]?.requests?.length)
  const live = chats.map((c) => sessions[c.id]).find((s) => s?.busy)
  return { waiting, working: !!live, live, text: waiting ? 'Needs your answer' : live ? 'Working' : '' }
}

function CrewFiles({ agent, working }) {
  const files = useLoad(() => call('crewFiles', agent.id), [agent.id, working])
  if (!files.data?.length) return null
  return (
    <div className="crewFiles">
      {files.data.map((file) => (
        <button
          type="button"
          className="button"
          key={file.name}
          title={'Show ' + file.name + ' in its folder'}
          onClick={() => call('reveal', agent.project, file.name).catch(() => {})}
        >
          {file.name}
        </button>
      ))}
    </div>
  )
}

export function CrewActivity({ agents, chats, sessions, open, edit, close }) {
  return (
    <Modal title="Agent activity" close={close}>
      <div className="crewActivity">
        {agents.map((agent) => {
          const own = chats.filter((c) => c.project === agent.project && !c.parent)
          const { waiting, working, live, text } = agentState(own, sessions)
          const today = (agent.starts || []).filter((t) => Date.now() - t < 86400000).length
          return (
            <section key={agent.id} aria-label={agent.name}>
              <div className="row">
                <Bot />
                <b className="grow">{agent.name}</b>
                {working && (
                  <button type="button" className="button" onClick={() => call('crewStop', agent.id)}>
                    Stop
                  </button>
                )}
                <button type="button" className="button" onClick={() => edit(agent)}>
                  Edit
                </button>
                <button type="button" className="button primary" onClick={() => open(agent, own[0])}>
                  Open
                </button>
              </div>
              <p aria-live="polite">
                {waiting
                  ? text
                  : working
                    ? live.progress || text
                    : own[0]
                      ? 'Idle · ' + own[0].title
                      : 'Idle'}
              </p>
              <small>
                {agent.daily
                  ? 'Started on its own ' + today + ' of ' + agent.daily + ' times in the last 24 hours'
                  : 'Only works when you or another agent messages it'}
              </small>
              {agent.error && <p role="alert">{agent.error}</p>}
              <CrewFiles agent={agent} working={working} />
            </section>
          )
        })}
      </div>
    </Modal>
  )
}

export function CrewList({ agents, chats, sessions, unread, active, open, edit, watch }) {
  return (
    <section className="crewList" aria-label="Agents">
      <div className="row sideTitle">
        <span className="grow">Agents</span>
        {!!agents.length && (
          <Icon title="Agent activity" onClick={watch}>
            <Activity />
          </Icon>
        )}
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
        const own = chats.filter((c) => c.project === agent.project && !c.parent)
        const { waiting, working, text } = agentState(own, sessions)
        const status = text || (own.some((c) => unread.includes(c.id)) ? 'New reply' : '')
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
  const [form, set] = useState({
    name: '',
    instructions: '',
    tags: [],
    daily: 0,
    model: models[0]?.id,
    ...agent,
  })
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
    const { name, instructions, tags, model, daily } = form
    const input = { name, instructions, tags, model, daily }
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
        <label>
          Look for work on its own
          <select value={form.daily} onChange={(e) => change({ daily: Number(e.target.value) })}>
            <option value={0}>Off</option>
            {[1, 2, 4, 8, 12, 24, 48].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? 'Once a day' : 'Up to ' + n + ' times a day'}
              </option>
            ))}
          </select>
          <small>Each start uses your plan or credits. Studio must be running.</small>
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
