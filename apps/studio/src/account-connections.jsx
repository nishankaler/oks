import { useState } from 'react'
import { SquareTerminal } from 'lucide-react'
import { ChatGPTPanel } from './chatgpt-account'
import { ClaudePanel as ClaudePlanPanel } from './claude-account'
import { LocalAgentRows, useLocalAgents } from './local-agents'
import { ModelIcon } from './model-icon'
import { call, Link, Spinner } from './ui'
import { modelLabel } from '../main/model-label.cjs'

const anthropic = { base: 'https://api.anthropic.com/v1', protocol: 'messages', label: 'Anthropic' }

export function AccountConnections({
  keys,
  updateKeys,
  onChoose,
  firstTime,
  openKey = true,
  claudeReady,
  openClaude,
}) {
  const [expanded, setExpanded] = useState('')
  const toggle = (name) => setExpanded((value) => (value === name ? '' : name))
  const expand = (name) => setExpanded(name)
  if (firstTime) {
    if (!openKey)
      return (
        <>
          <ChatGPTPanel detectedOnly onChoose={onChoose} />
          {openClaude && <ClaudePlanPanel ready={claudeReady} onChoose={openClaude} />}
          <LocalAgentRows firstTime />
        </>
      )
    return (
      <section className="accountConnections" aria-label="Optional connections">
        <h3>Optional connections</h3>
        <ChatGPTPanel onChoose={onChoose} />
        <LocalAgentRows firstTime />
        {openClaude && <ClaudePlanPanel ready={claudeReady} onChoose={openClaude} />}
        <ClaudePanel
          models={(keys || []).filter(
            (k) => k.base === anthropic.base && k.protocol === anthropic.protocol
          )}
          updateKeys={updateKeys}
          onChoose={onChoose}
        />
        <small>You can skip this and connect later in Settings → Account.</small>
      </section>
    )
  }
  return (
    <section className="accountConnections" aria-label="Accounts">
      <h3>Accounts</h3>
      <ChatGPTPanel
        compact
        expanded={expanded === 'chatgpt'}
        onToggle={() => toggle('chatgpt')}
        onExpand={() => expand('chatgpt')}
        onChoose={onChoose}
      />
      {openClaude && (
        <ClaudePlanPanel
          compact
          expanded={expanded === 'claude'}
          onToggle={() => toggle('claude')}
          onExpand={() => expand('claude')}
          ready={claudeReady}
          onChoose={openClaude}
        />
      )}
      <ClaudePanel
        compact
        expanded={expanded === 'anthropic'}
        onToggle={() => toggle('anthropic')}
        onExpand={() => expand('anthropic')}
        models={(keys || []).filter((k) => k.base === anthropic.base && k.protocol === anthropic.protocol)}
        updateKeys={updateKeys}
        onChoose={onChoose}
      />
      <LocalAgentAccount expanded={expanded === 'local'} onToggle={() => toggle('local')} />
    </section>
  )
}

function LocalAgentAccount({ expanded, onToggle }) {
  const local = useLocalAgents()
  const agents = local?.rows || []
  const connected = agents.filter((agent) => agent.connected)
  const status = !local
    ? 'Checking for local agents…'
    : local.checking
      ? 'Checking for local agents…'
      : connected.length
        ? 'Connected · ' + connected.map((agent) => agent.name).join(', ')
        : agents.length
          ? agents.length + ' detected · Not connected'
          : 'No local agents detected'
  return (
    <section className="accountProvider" aria-label="Detected local agents">
      <div className="accountProviderRow">
        <SquareTerminal aria-hidden="true" />
        <button
          className="accountIdentity"
          aria-label={(expanded ? 'Collapse' : 'Expand') + ' local agent details'}
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <strong>Local agents</strong>
          <small title={status}>{status}</small>
        </button>
        <button className="button" onClick={onToggle}>
          Manage
        </button>
      </div>
      {expanded && (
        <div className="accountProviderDetails">
          {local?.checking ? (
            <div className="row" role="status">
              <Spinner /> Checking for local agents…
            </div>
          ) : agents.length ? (
            <LocalAgentRows />
          ) : (
            <div className="row entry">
              <small className="grow">No local agents detected.</small>
              <button className="button" onClick={() => local?.refresh()}>
                Check again
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function ClaudePanel({
  models,
  updateKeys,
  onChoose,
  compact = false,
  expanded = false,
  onToggle,
  onExpand,
}) {
  const [adding, setAdding] = useState(false)
  const [choices, setChoices] = useState([])
  const [selected, select] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const current = models.find((m) => m.id === selected) || models[0]
  function edit(open) {
    setAdding(open)
    setChoices([])
    fail('')
  }
  async function connect(event) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const key = data.get('key').trim()
    if (!key) return fail('Enter your Anthropic API key.')
    setBusy(true)
    fail('')
    try {
      if (!choices.length) {
        const available = await call('discoverModels', { ...anthropic, key })
        if (available) setChoices(available)
        return
      }
      const result = await call('connectModel', { ...anthropic, key, model: data.get('model') })
      if (!result) return
      updateKeys(result.keys)
      select(result.id)
      edit(false)
    } catch (error) {
      fail(error.message)
    } finally {
      setBusy(false)
    }
  }
  const details = (
    <>
      {adding ? (
        <form onSubmit={connect}>
          <label>
            Anthropic API key
            <input
              autoFocus
              required
              name="key"
              type="password"
              autoComplete="off"
              readOnly={busy}
              onChange={() => {
                if (choices.length) setChoices([])
                fail('')
              }}
            />
          </label>
          {choices.length > 0 && (
            <label>
              Claude model
              <select name="model" disabled={busy}>
                {choices.map(({ id }) => (
                  <option key={id} value={id}>
                    {modelLabel(id)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <small>Anthropic bills API usage separately from Claude subscriptions.</small>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="row">
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? <Spinner /> : choices.length ? 'Connect model' : 'Find models'}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => edit(false)}>
              Cancel
            </button>
          </div>
          <Link url="https://platform.claude.com/keys/api-keys">Get an Anthropic API key ↗</Link>
        </form>
      ) : current ? (
        <div className="row">
          <select aria-label="Claude model" value={current.id} onChange={(e) => select(e.target.value)}>
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {modelLabel(model.model)}
              </option>
            ))}
          </select>
          <button className="button primary claudeChoose" onClick={() => onChoose?.(current.id)}>
            Use in chat
          </button>
          <button className="button" onClick={() => edit(true)}>
            Add model
          </button>
        </div>
      ) : (
        <small>Add an Anthropic API key to use Claude models directly.</small>
      )}
    </>
  )
  if (compact)
    return (
      <section className="accountProvider" aria-label="Anthropic API key">
        <div className="accountProviderRow">
          <ModelIcon model="claude" />
          <button
            className="accountIdentity"
            aria-label={(expanded ? 'Collapse' : 'Expand') + ' Anthropic API key details'}
            aria-expanded={expanded}
            onClick={onToggle}
          >
            <strong>Anthropic API key</strong>
            <small>{current ? 'Connected · ' + modelLabel(current.model) : 'Not connected'}</small>
          </button>
          <button
            className="button claudeConnect"
            disabled={busy}
            onClick={() => {
              if (current) onToggle()
              else {
                onExpand()
                edit(true)
              }
            }}
          >
            {current ? 'Manage' : 'Add key'}
          </button>
        </div>
        {expanded && <div className="accountProviderDetails claudePanel">{details}</div>}
      </section>
    )
  return (
    <section className="claudePanel" aria-label="Claude account">
      <div className="row">
        <ModelIcon model="claude" />
        <div className="grow">
          <strong>Claude</strong>
          <small>{current ? 'Connected through Anthropic' : 'Use your Anthropic API key.'}</small>
        </div>
        <button className="button claudeConnect" disabled={busy} onClick={() => edit(!adding)}>
          {adding ? 'Cancel' : current ? 'Add model' : 'Connect Claude'}
        </button>
      </div>
      {details}
    </section>
  )
}
