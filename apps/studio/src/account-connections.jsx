import { useEffect, useState } from 'react'
import { SquareTerminal } from 'lucide-react'
import { ChatGPTPanel } from './chatgpt-account'
import { ClaudePanel as ClaudePlanPanel } from './claude-account'
import { LocalAgentRows, useLocalAgents } from './local-agents'
import { ModelIcon } from './model-icon'
import { call, Link, Spinner } from './ui'
import { modelLabel } from '../main/model-label.cjs'

const anthropic = { base: 'https://api.anthropic.com/v1', protocol: 'messages', label: 'Anthropic' }
const google = {
  base: 'https://generativelanguage.googleapis.com/v1beta',
  protocol: 'gemini',
  label: 'Gemini',
}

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
          <GeminiPanel models={keys || []} updateKeys={updateKeys} onChoose={onChoose} />
          {openClaude && <ClaudePlanPanel ready={claudeReady} onChoose={openClaude} />}
          <LocalAgentRows firstTime />
        </>
      )
    return (
      <section className="accountConnections" aria-label="Optional connections">
        <h3>Optional connections</h3>
        <ChatGPTPanel onChoose={onChoose} />
        <GeminiPanel models={keys || []} updateKeys={updateKeys} onChoose={onChoose} />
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
      <GeminiPanel
        models={keys || []}
        updateKeys={updateKeys}
        onChoose={onChoose}
        compact
        expanded={expanded === 'gemini'}
        onToggle={() => toggle('gemini')}
        onExpand={() => expand('gemini')}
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

function GeminiPanel({
  models,
  updateKeys,
  onChoose,
  compact = false,
  expanded = true,
  onToggle = () => {},
  onExpand = () => {},
}) {
  const [account, setAccount] = useState(null)
  const [error, fail] = useState(null)
  const [pending, request] = useState('')
  const [projectId, setProjectId] = useState('')
  const [keyAddRequest, setKeyAddRequest] = useState(0)
  const personalUnsupported = error?.code === 'gemini-personal-unsupported'
  const updateAccount = (status) => {
    setAccount(status)
    setProjectId(status?.project || '')
  }
  const signedIn = models.filter((model) => model.protocol === 'gemini-acp')
  const keyed = models.filter((model) => model.base === google.base && model.protocol === 'gemini')
  useEffect(() => {
    let initial = true
    const stop = window.studio.listen(({ method, params }) => {
      if (method !== 'gemini/status') return
      initial = false
      updateAccount(params)
    })
    call('geminiStatus')
      .then((status) => {
        if (initial) updateAccount(status)
      })
      .catch((e) => {
        if (initial) updateAccount({ message: e.message })
      })
    return () => {
      initial = false
      stop()
    }
  }, [])
  async function run(method, ...args) {
    fail('')
    request(method)
    try {
      const result = await call(method, ...args)
      if (result && typeof result === 'object' && 'connected' in result) updateAccount(result)
      if (method === 'disconnectModel') updateKeys(result)
    } catch (e) {
      if (method === 'connectGemini') onExpand()
      fail({ message: e.message, code: e.code })
    } finally {
      request('')
    }
  }
  async function connectWithProject() {
    try {
      updateAccount(await call('setGeminiProject', projectId))
      await run('connectGemini')
    } catch (e) {
      onExpand()
      fail({ message: e.message, code: e.code })
    }
  }
  function useApiKey() {
    onExpand()
    setKeyAddRequest((value) => value + 1)
  }
  const busy = !!pending || ['browser', 'downloading'].includes(account?.state)
  const status = !account
    ? 'Checking Gemini…'
    : account.connected
      ? account.usingSharedSignIn
        ? 'Using your Gemini CLI sign-in'
        : 'Signed in with Google'
      : keyed.length
        ? 'API key · ' + keyed.length + (keyed.length === 1 ? ' model' : ' models')
        : busy
          ? account.state === 'downloading'
            ? 'Downloading Gemini CLI… ' + (account.progress ?? 0) + '%'
            : 'Finish sign-in in your browser'
          : 'Not connected'
  if (compact)
    return (
      <section className="accountProvider" aria-label="Gemini account">
        <div className="accountProviderRow">
          <ModelIcon model="gemini" />
          <button
            className="accountIdentity"
            aria-label={(expanded ? 'Collapse' : 'Expand') + ' Gemini details'}
            aria-expanded={expanded}
            onClick={onToggle}
          >
            <strong>Gemini</strong>
            <small title={status}>{status}</small>
          </button>
          <button
            className="button"
            disabled={busy}
            onClick={() => {
              if (account?.connected) onToggle()
              else {
                onExpand()
                run('connectGemini')
              }
            }}
          >
            {busy ? <Spinner /> : account?.connected ? 'Manage' : 'Sign in with Google'}
          </button>
        </div>
        {expanded && (
          <div className="accountProviderDetails">
            {error && (
              <p className="gptAlert" role="alert">
                {error.message}
              </p>
            )}
            {personalUnsupported && (
              <div className="geminiRecovery">
                <div className="row">
                  <button className="button" onClick={useApiKey}>
                    Use an API key
                  </button>
                  <Link url="https://aistudio.google.com/apikey">Get an API key ↗</Link>
                </div>
                <label>
                  Use a Google Cloud project
                  <input
                    aria-label="Google Cloud project ID"
                    value={projectId}
                    onChange={(event) => setProjectId(event.target.value)}
                    placeholder="project-id"
                    disabled={busy}
                  />
                </label>
                <button className="button" disabled={busy || !projectId} onClick={connectWithProject}>
                  {busy ? <Spinner /> : 'Sign in with Google'}
                </button>
              </div>
            )}
            {(account?.connected || busy) && (
              <div className="row">
                {account?.connected && !account.usingSharedSignIn && (
                  <button className="button" disabled={busy} onClick={() => run('disconnectGemini')}>
                    Sign out
                  </button>
                )}
                {busy && (
                  <>
                    <small role="status">{status}</small>
                    <button className="button" onClick={() => run('cancelGemini')}>
                      Cancel
                    </button>
                  </>
                )}
              </div>
            )}
            {account?.connected && (
              <div className="geminiModels">
                <strong>Available models</strong>
                <span>
                  {signedIn.length
                    ? signedIn.map((model) => model.modelLabel || model.label).join(' · ')
                    : 'Gemini models are unavailable.'}
                </span>
              </div>
            )}
            {account && (
              <button
                className="link"
                disabled={busy}
                onClick={() => run('setProviderSignIn', 'gemini', !account.usingSharedSignIn)}
              >
                {account.usingSharedSignIn
                  ? 'Use a separate Studio sign-in'
                  : 'Use your Gemini CLI sign-in'}
              </button>
            )}
            <GeminiKeyPanel
              models={keyed}
              updateKeys={updateKeys}
              onChoose={onChoose}
              addRequest={keyAddRequest}
            />
          </div>
        )}
      </section>
    )
  return (
    <section className="gptPanel" aria-label="Gemini account">
      <div className="row gptTop">
        <ModelIcon model="gemini" />
        <div className="grow">
          <strong>Gemini</strong>
          <small>{status}</small>
        </div>
        <button className="button" disabled={busy} onClick={() => run('connectGemini')}>
          {busy ? <Spinner /> : account?.connected ? 'Manage' : 'Sign in with Google'}
        </button>
      </div>
      {error && (
        <p className="gptAlert" role="alert">
          {error.message}
        </p>
      )}
      {personalUnsupported && (
        <div className="geminiRecovery">
          <div className="row">
            <button className="button" onClick={useApiKey}>
              Use an API key
            </button>
            <Link url="https://aistudio.google.com/apikey">Get an API key ↗</Link>
          </div>
          <label>
            Use a Google Cloud project
            <input
              aria-label="Google Cloud project ID"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              placeholder="project-id"
              disabled={busy}
            />
          </label>
          <button className="button" disabled={busy || !projectId} onClick={connectWithProject}>
            {busy ? <Spinner /> : 'Sign in with Google'}
          </button>
        </div>
      )}
      <GeminiKeyPanel
        models={keyed}
        updateKeys={updateKeys}
        onChoose={onChoose}
        addRequest={keyAddRequest}
      />
    </section>
  )
}

function GeminiKeyPanel({ models, updateKeys, onChoose, addRequest = 0 }) {
  const [adding, setAdding] = useState(false)
  const [choices, setChoices] = useState([])
  const [selected, select] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const current = models.find((model) => model.id === selected) || models[0]
  useEffect(() => {
    if (!addRequest) return
    setAdding(true)
    setChoices([])
    fail('')
  }, [addRequest])
  function edit(open) {
    setAdding(open)
    setChoices([])
    fail('')
  }
  async function connect(event) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const key = String(data.get('key') || '').trim()
    if (!key) return fail('Enter your Gemini API key.')
    setBusy(true)
    fail('')
    try {
      if (!choices.length) {
        setChoices((await call('discoverModels', { ...google, key })) || [])
        return
      }
      const result = await call('connectModel', {
        ...google,
        key,
        model: data.get('model'),
        label: 'Gemini · ' + modelLabel(String(data.get('model') || '')),
      })
      if (!result) return
      updateKeys(result.keys)
      select(result.id)
      edit(false)
    } catch (e) {
      fail(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="geminiKeyPanel">
      <div className="row">
        <strong className="grow">Gemini API key</strong>
        {!adding && (
          <button className="button" onClick={() => edit(true)}>
            {current ? 'Add key' : 'Add API key'}
          </button>
        )}
      </div>
      {adding ? (
        <form onSubmit={connect}>
          <label>
            Gemini API key
            <input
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
              Gemini model
              <select name="model" disabled={busy}>
                {choices.map(({ id }) => (
                  <option key={id} value={id}>
                    {modelLabel(id)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="row">
            <button className="button primary" disabled={busy}>
              {busy ? <Spinner /> : choices.length ? 'Connect model' : 'Find models'}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => edit(false)}>
              Cancel
            </button>
            <Link url="https://aistudio.google.com/apikey">Get an API key ↗</Link>
          </div>
        </form>
      ) : current ? (
        <div className="row">
          <select
            aria-label="Gemini model"
            value={current.id}
            onChange={(event) => select(event.target.value)}
          >
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {modelLabel(model.model)}
              </option>
            ))}
          </select>
          <button className="button primary" onClick={() => onChoose?.(current.id)}>
            Use in chat
          </button>
          <button
            className="button"
            onClick={() =>
              call('disconnectModel', current.id)
                .then(updateKeys)
                .catch((e) => fail(e.message))
            }
          >
            Remove
          </button>
        </div>
      ) : (
        <small>Add a Gemini API key to use Gemini models directly.</small>
      )}
      {error && !adding && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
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
