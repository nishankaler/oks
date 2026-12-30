import { useState } from 'react'
import { ChatGPTPanel } from './chatgpt-account'
import { ClaudePanel as ClaudePlanPanel } from './claude-account'
import { LocalAgentRows } from './local-agents'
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
  if (!openKey)
    return (
      <>
        <ChatGPTPanel detectedOnly={!!firstTime} onChoose={onChoose} />
        {openClaude && <ClaudePlanPanel ready={claudeReady} onChoose={openClaude} />}
        <LocalAgentRows firstTime={firstTime} />
      </>
    )
  return (
    <section className="accountConnections" aria-label="Optional connections">
      <h3>Optional connections</h3>
      <ChatGPTPanel onChoose={onChoose} />
      <LocalAgentRows firstTime={firstTime} />
      {openClaude && <ClaudePlanPanel ready={claudeReady} onChoose={openClaude} />}
      <ClaudePanel
        models={keys.filter((k) => k.base === anthropic.base && k.protocol === anthropic.protocol)}
        updateKeys={updateKeys}
        onChoose={onChoose}
      />
      {firstTime && <small>You can skip this and connect later in Settings → Account.</small>}
    </section>
  )
}

function ClaudePanel({ models, updateKeys, onChoose }) {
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
          </div>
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
          <button className="button primary claudeChoose" onClick={() => onChoose(current.id)}>
            Use in chat
          </button>
        </div>
      ) : null}
      {adding && <Link url="https://platform.claude.com/keys/api-keys">Get an Anthropic API key ↗</Link>}
    </section>
  )
}
