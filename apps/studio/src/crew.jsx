import { useEffect, useState } from 'react'
import { Activity, Cloud, Pencil, Plus } from 'lucide-react'
import { ModelIcon } from './model-icon'
import { elapsed } from './chat-activity'
import { call, Icon, Modal, useLoad } from './ui'
import { PluginMenu } from './plugin-menu'
import { BotAvatar } from './bot-avatar'
import { AppearanceEditor } from './account-avatar'
import { blank, rules, templates } from './bot-templates.mjs'
import { botWorkState } from './bot-work-state.mjs'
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

function avatarState(agent, chats, sessions) {
  const { waiting, working, live } = agentState(chats, sessions)
  const latest = [...(live?.items || [])].reverse()
  const current = latest.find((item) => item.status === 'inProgress' && item.operation)
  return {
    working,
    attention: waiting,
    expression: agent.error
      ? 'concerned'
      : current
        ? botWorkState({ busy: true, operation: current.operation })
        : undefined,
  }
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
  const [now, setNow] = useState(Date.now())
  const [cloudRuns, setCloudRuns] = useState([])
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    let alive = true
    const refresh = () => call('codexCloudRuns').then((runs) => alive && setCloudRuns(runs)).catch(() => {})
    refresh()
    const stop = window.studio.listen((event) => {
      if (event.method === 'codexCloud/changed') refresh()
    })
    return () => {
      alive = false
      stop()
    }
  }, [])
  const messages = chats.flatMap((chat) => {
    const recipient = agents.find((agent) => agent.project === chat.project)
    return (sessions[chat.id]?.items || []).flatMap((item) => {
      if (item.type !== 'userMessage') return []
      const text =
        typeof item.text === 'string'
          ? item.text
          : Array.isArray(item.content)
            ? item.content.map((part) => part.text || '').join('')
            : typeof item.content === 'string'
              ? item.content
              : ''
      const match = text.match(/^(?:Message|Reply) from ([^,\n(]+)[^\n]*\n([\s\S]*)/)
      const sender = agents.find((agent) => agent.name === match?.[1])
      if (!recipient || !sender || sender.id === recipient.id) return []
      const preview = (match[2] || '').replace(/(?:openkey_p1|ok_live_p1)\.[\w-]+/g, '[redacted]')
      return [{ from: sender.name, to: recipient.name, preview: preview.slice(0, 100), updated: chat.updated }]
    })
  })
  const message = messages.sort((a, b) => (a.updated || 0) - (b.updated || 0)).at(-1)
  return (
    <Modal title="Bot activity" close={close}>
      <div className="crewActivity">
        {!agents.length ? (
          <div className="crewEmpty">
            <p>No bots yet.</p>
            <button className="button primary" onClick={() => edit({})}>
              Create a bot
            </button>
          </div>
        ) : agents.map((agent) => {
          const own = chats.filter((c) => c.project === agent.project && !c.parent)
          const { waiting, working, live } = agentState(own, sessions)
          const session = live || sessions[own[0]?.id]
          const latest = [...(session?.items || [])].reverse()
          const current = latest.find((item) => item.status === 'inProgress' && item.operation)
          const label = (item) => {
            if (['shell', 'run', 'bash'].includes(item.operation))
              return item.status === 'inProgress' ? 'Running a command' : 'Ran a command'
            const rawTarget = (item.title || item.step?.target || '').replace(/^[\w-]+ · /, '')
            const target = rawTarget.toLowerCase() === item.operation ? '' : rawTarget
            const verbs = {
              read: ['Reading', 'Read'],
              edit: ['Editing', 'Edited'],
              write: ['Writing', 'Wrote'],
              patch: ['Updating', 'Updated'],
              grep: ['Searching', 'Searched'],
              glob: ['Finding files in', 'Found files in'],
              browser: ['Using preview', 'Used preview'],
              message: ['Sending a message', 'Sent a message'],
            }[item.operation] || item.operation || 'Worked on'
            const safe = target.replace(/(?:openkey_p1|ok_live_p1)\.[\w-]+/g, '[redacted]')
            const verb = Array.isArray(verbs) ? verbs[item.status === 'inProgress' ? 0 : 1] : verbs
            return [verb, safe].filter(Boolean).join(' ')
          }
          const steps = latest.filter((item) => item.operation || item.step).slice(0, 3).reverse()
          const last = latest[0]
          const lastStep = steps.at(-1)
          const status = agent.error ? 'Error' : waiting ? 'Waiting for approval' : working ? 'Working' :
            last?.type === 'agentMessage' &&
            (last.status === 'completed' || last.turn?.status === 'completed')
              ? 'Done'
              : 'Idle'
          const duration =
            status === 'Done' ? last?.turn?.duration : session?.started ? now - session.started : undefined
          const time = Number.isFinite(duration)
            ? duration < 1000
              ? duration > 0 ? Math.round(duration) + 'ms' : '<1ms'
              : elapsed(duration)
            : status === 'Done'
              ? '—'
              : own[0]?.updated ? elapsed(now - own[0].updated) : '—'
          const currentText =
            status === 'Error' ? agent.error :
              status === 'Waiting for approval' ? 'Waiting for your approval' :
                status === 'Done' ? (lastStep ? label(lastStep) : 'Finished') :
                  current ? label(current) :
                    session?.progress || (own[0] ? own[0].title : 'No active chat')
          return (
            <section className="crewCard" key={agent.id} aria-label={agent.name}>
              <div className="row crewCardHeader">
                <span className="crewAvatar">
                  <BotAvatar value={agent.appearance} {...avatarState(agent, own, sessions)} size={36} />
                </span>
                <b className="grow">{agent.name}</b>
                {agent.model && <ModelIcon model={agent.model} />}
                <span className={'crewState ' + status.toLowerCase().replaceAll(' ', '-')}>{status}</span>
              </div>
              <p className="crewCurrent" aria-live="polite">
                {currentText}
              </p>
              <small>{time}</small>
              {!!steps.length && (
                <ol className="crewTimeline">
                  {steps.map((item, index) => <li key={item.id || index}>{label(item)}</li>)}
                </ol>
              )}
              <div className="row crewActions">
                <button className="button" disabled={!working} onClick={() => call('crewStop', agent.id)}>Stop</button>
                <button className="button primary" onClick={() => open(agent, own[0])}>Open chat</button>
              </div>
            </section>
          )
        })}
        {cloudRuns.map((run) => (
          <section className="crewCard codexCloudCard" key={run.id} aria-label="Cloud computer activity">
            <div className="row crewCardHeader">
              <span className="crewAvatar"><Cloud /></span>
              <b className="grow">Cloud computer</b>
              <span className={'crewState ' + run.status}>{run.status}</span>
            </div>
            <p className="crewCurrent" aria-live="polite">{run.currentStep || run.status}</p>
            {run.error && <p className="error">{run.error}</p>}
            {run.finalText && <p className="codexCloudFinal">{run.finalText}</p>}
            {!!run.steps?.length && (
              <ol className="crewTimeline">
                {run.steps.slice(-3).map((step, index) => <li key={index}>{step}</li>)}
              </ol>
            )}
            <div className="row crewActions">
              {run.status === 'running' && (
                <button className="button" onClick={() => call('codexCloudStop', run.id)}>Stop</button>
              )}
              {run.url && (
                <button className="button primary" onClick={() => call('openCodexCloudUrl', run.url)}>
                  Open in ChatGPT
                </button>
              )}
            </div>
          </section>
        ))}
        {message && <div className="crewMessage" aria-live="polite">
          <span>{message.from} <b>→</b> {message.to}</span>
          <small>{message.preview || 'Agent message'}</small>
        </div>}
      </div>
    </Modal>
  )
}

export function CrewList({ agents, chats, sessions, unread, active, open, edit, watch }) {
  const [dragging, setDragging] = useState()
  const [drop, setDrop] = useState()
  const move = (source, target, side = 'before') => {
    if (source === target) return
    const ids = agents.map((agent) => agent.id).filter((id) => id !== source)
    const index = ids.indexOf(target)
    if (index < 0) return
    ids.splice(index + Number(side === 'after'), 0, source)
    call('crewReorder', ids).catch(() => {})
  }
  const shift = (id, direction) => {
    const ids = agents.map((agent) => agent.id)
    const index = ids.indexOf(id)
    const next = index + direction
    if (next < 0 || next >= ids.length) return
    const current = ids[index]
    ids[index] = ids[next]
    ids[next] = current
    call('crewReorder', ids).catch(() => {})
  }
  return (
    <section className="crewList" aria-label="Bots">
      <div className="row sideTitle">
        <span className="grow">Bots</span>
        {!!agents.length && (
          <Icon title="Bot activity" onClick={watch}>
            <Activity />
          </Icon>
        )}
        <Icon title="New bot" onClick={() => edit({})}>
          <Plus />
        </Icon>
      </div>
      {!agents.length && (
        <button className="row addProject" onClick={() => edit({})}>
          <Plus />
          Create a bot
        </button>
      )}
      {agents.map((agent) => {
        const own = chats.filter((c) => c.project === agent.project && !c.parent)
        const { waiting, working, text } = agentState(own, sessions)
        const status = text || (own.some((c) => unread.includes(c.id)) ? 'New reply' : '')
        return (
          <div
            className={
              'row folder' +
              (active === agent.project ? ' chosen' : '') +
              (drop?.id === agent.id ? ' drop-' + drop.side : '')
            }
            key={agent.id}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', agent.id)
              setDragging(agent.id)
            }}
            onDragOver={(event) => {
              if (!dragging || dragging === agent.id) return
              event.preventDefault()
              setDrop({
                id: agent.id,
                side: event.clientY < event.currentTarget.getBoundingClientRect().top + event.currentTarget.offsetHeight / 2
                  ? 'before'
                  : 'after',
              })
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setDrop(null)
            }}
            onDrop={(event) => {
              event.preventDefault()
              const source = event.dataTransfer.getData('text/plain') || dragging
              if (source && drop?.id === agent.id) move(source, agent.id, drop.side)
              setDragging(null)
              setDrop(null)
            }}
            onDragEnd={() => {
              setDragging(null)
              setDrop(null)
            }}
          >
            <button
              className="grow row agentRow"
              aria-current={active === agent.project ? 'page' : undefined}
              onClick={() => open(agent, own[0])}
              onKeyDown={(event) => {
                if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
                event.preventDefault()
                shift(agent.id, event.key === 'ArrowUp' ? -1 : 1)
              }}
            >
              <BotAvatar value={agent.appearance} {...avatarState(agent, own, sessions)} size={24} />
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

export function CrewEditor({ agent, savedAppearance, models, close, created }) {
  const [form, set] = useState({
    ...blank,
    model: models[0]?.id,
    ...agent,
  })
  // Let a phone update the live preview until a local appearance edit begins.
  // Other form changes should never write back a stale portrait.
  const [previousAppearance, beginAppearance] = useState()
  const saved = savedAppearance || agent.appearance
  const appearance = agent.id && !previousAppearance ? saved : form.appearance
  const conflict = previousAppearance && saved !== previousAppearance && appearance !== saved
  const [choosingTemplate, chooseTemplate] = useState(!agent.id)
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
    if (conflict) return
    const { name, instructions, tags, model, daily, rules: selectedRules, customRules } = form
    const input = {
      name,
      instructions,
      tags,
      model,
      daily,
      rules: selectedRules,
      customRules,
      ...(!agent.id && appearance && { appearance }),
      ...(agent.id && previousAppearance && appearance !== saved && { appearance, previousAppearance }),
    }
    run(async () => {
      if (agent.id) return call('crewUpdate', agent.id, input)
      await created(await call('crewCreate', input))
    })
  }
  if (choosingTemplate)
    return (
      <Modal title="New bot" close={close}>
        <div className="botTemplates">
          {templates.map((template) => (
            <button
              type="button"
              className="row botTemplate"
              key={template.id}
              onClick={() => {
                set({ ...blank, model: models[0]?.id, ...template })
                chooseTemplate(false)
              }}
            >
              <BotAvatar value={template.appearance} size={36} />
              <span className="grow">
                <b>{template.name}</b>
                <small>{template.instructions}</small>
              </span>
            </button>
          ))}
          <button
            type="button"
            className="row botTemplate"
            onClick={() => {
              set({ ...blank, model: models[0]?.id, appearance: 'ring/graphite' })
              chooseTemplate(false)
            }}
          >
            <Plus />
            <span className="grow">
              <b>Blank</b>
              <small>Start with a blank bot.</small>
            </span>
          </button>
        </div>
      </Modal>
    )
  return (
    <Modal title={agent.id ? 'Edit bot' : 'New bot'} close={close}>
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
        <AppearanceEditor
          target="bot"
          label="Bot appearance"
          value={appearance || 'ring/graphite'}
          onChange={(next) => {
            if (agent.id) beginAppearance(next === saved ? undefined : previousAppearance || saved)
            change({ appearance: next })
          }}
          pending={busy}
          inline
        />
        {conflict && (
          <div className="row">
            <BotAvatar value={saved} size={40} />
            <small role="status" className="grow">Appearance changed on another device.</small>
            <button type="button" onClick={() => beginAppearance(undefined)}>Use saved look</button>
            <button type="button" onClick={() => beginAppearance(saved)}>Keep my edits</button>
          </div>
        )}
        <fieldset className="botRuleChoices">
          <legend>Rules</legend>
          {Object.entries(rules).map(([id, text]) => (
            <label className="row" key={id}>
              <input
                type="checkbox"
                checked={form.rules.includes(id)}
                onChange={(event) =>
                  change({
                    rules: event.target.checked
                      ? [...form.rules, id]
                      : form.rules.filter((rule) => rule !== id),
                  })
                }
              />
              <span>{text}</span>
            </label>
          ))}
          <label>
            Custom rules
            <textarea
              rows={3}
              maxLength={4000}
              value={form.customRules}
              onChange={(event) => change({ customRules: event.target.value })}
            />
          </label>
        </fieldset>
        <small>
          Full Access is set in the bot’s chat, with the permissions button. It applies to this bot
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
          <button className="button primary" disabled={busy || !!conflict || !form.name.trim()}>
            {agent.id ? 'Save' : 'Create bot'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
