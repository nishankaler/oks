import { presets } from '../main/acp-presets.cjs'
import { useState } from 'react'
import { effortNames, useStored } from './studio'
import { call, Modal, Spinner, useLoad } from './ui'
import { useLocalAgents } from './local-agents'
import { SquareTerminal } from 'lucide-react'

export function ExternalAgent({ project, active, draft, done, close, initial = 'acp' }) {
  const tools = useLoad(() => call('installedAgents'))
  const [provider, set] = useState(initial === 'devin' ? 'acp' : initial)
  const [paths, edit] = useState({
    acp: initial === 'devin' ? undefined : localStorage.getItem('lastAgentExecutable') || '',
  })
  const [preset, select] = useState(initial === 'devin' ? 'devin' : '')
  const [args, changeArgs] = useState(initial === 'devin' ? '["acp"]' : '')
  const program =
    paths[provider] ?? tools.data?.[provider === 'acp' && preset === 'devin' ? 'devin' : provider] ?? ''
  const choose = (value) => edit((p) => ({ ...p, [provider]: value }))
  const native = provider !== 'acp'
  const available = useLoad(() => (active?.id ? call('resumeOptions', active.id) : null), [active?.id])
  const [loadPrevious, setLoadPrevious] = useState(false)
  const canResume = !native && available.data && (preset !== 'devin' || available.data.program === program)
  const resume = !!canResume && loadPrevious
  const [folders, saveFolders] = useStored('cliSignIns', {})
  const [selected, switchTo] = useState({})
  const folder = selected[provider] || ''
  const local = useLocalAgents()
  const id = native ? provider : preset
  const account = local.rows.find((row) => row.id === id)
  const standard = program === tools.data?.[id] && (native ? !folder : args === '["acp"]')
  const connected = standard && account?.connected
  const devin = !!connected && id === 'devin'
  const models = useLoad(() => (devin && !resume ? call('devinModels') : []), [devin, resume])
  const profiles = folders[provider] || []
  const selectFolder = (value) => switchTo((current) => ({ ...current, [provider]: value }))
  function setup(id) {
    const entry = presets.find((row) => row.id === id)
    select(id)
    edit((paths) => ({ ...paths, acp: tools.data?.[entry?.id] || '' }))
    changeArgs(entry ? JSON.stringify(entry.args) : '')
    fail('')
  }
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  async function submit(e) {
    e.preventDefault()
    if (busy) return
    const data = new FormData(e.currentTarget)
    fail('')
    wait(true)
    try {
      const result = await call('externalSession', {
        provider,
        effort: data.get('effort') || 'default',
        project: project.id,
        id: active?.id,
        program: program.trim(),
        model: data.get('model'),
        args: native || resume ? [] : JSON.parse(data.get('args') || '[]'),
        config: native ? folder : undefined,
        resume,
        text: data.get('text'),
        include: data.has('include'),
      })
      if (result) {
        if (!native) localStorage.setItem('lastAgentExecutable', program.trim())
        done(result)
      }
    } catch (e) {
      fail(e instanceof SyntaxError ? 'Use a JSON array of arguments.' : e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="External Agents"
      close={() => {
        if (!busy) close()
      }}
    >
      <p>
        Use an installed agent in {project.name} with its own sign-in and billing. Only run programs you
        trust.
      </p>
      <div className="tabs">
        {[
          ['acp', 'ACP'],
          ['claude', 'Claude Code'],
          ['devin', 'Devin'],
        ].map(([id, label]) => (
          <button
            key={id}
            disabled={busy || (id === 'devin' && !tools.data)}
            className={
              (provider === 'acp' && preset === 'devin' ? 'devin' : provider) === id ? 'chosen' : ''
            }
            onClick={() => {
              setLoadPrevious(false)
              set(id === 'devin' ? 'acp' : id)
              if (id === 'devin') setup(id)
              if (id === 'acp' && preset === 'devin') setup('')
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {connected ? (
        <p role="status">
          Connected through {account.name}
          {account.plan ? ' · ' + account.plan : ''}.{' '}
          {devin ? 'Uses your Devin credits.' : 'Claude Code can read, search and list files.'}
        </p>
      ) : id === 'devin' ? (
        <p>
          Uses the selected CLI’s Devin account and credits.{' '}
          {!program && !tools.loading && 'Install Devin CLI or choose its executable.'}
          {standard && account?.connected === false && (
            <>
              Sign in with <code>devin auth login</code> in Terminal.
            </>
          )}
        </p>
      ) : (
        native && (
          <p>Requests only Read, Glob and Grep tools from Claude Code. No Studio credentials are passed.</p>
        )
      )}
      <form onSubmit={submit}>
        {native && (
          <div>
            <label>
              Sign-in Profile
              <select
                aria-label="Sign-in Profile"
                value={folder}
                disabled={busy}
                onChange={(e) => selectFolder(e.target.value)}
              >
                <option value="">Default CLI Account</option>
                {profiles.map((p) => (
                  <option key={p.path} value={p.path}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {folder && (
              <label>
                Profile Name
                <input
                  disabled={busy}
                  maxLength={64}
                  value={profiles.find((p) => p.path === folder)?.name || ''}
                  onChange={(e) =>
                    saveFolders({
                      ...folders,
                      [provider]: profiles.map((p) =>
                        p.path === folder ? { ...p, name: e.target.value } : p
                      ),
                    })
                  }
                />
                <small>{folder}</small>
              </label>
            )}
            <div className="row">
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={async () => {
                  try {
                    const path = await call('chooseAgentConfig')
                    if (!path) return
                    if (!profiles.some((p) => p.path === path))
                      saveFolders({
                        ...folders,
                        [provider]: [...profiles, { path, name: path.split('/').pop() || 'Profile' }],
                      })
                    selectFolder(path)
                  } catch (e) {
                    fail(e.message)
                  }
                }}
              >
                Add Sign-in Folder…
              </button>
              {folder && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => {
                    saveFolders({ ...folders, [provider]: profiles.filter((p) => p.path !== folder) })
                    selectFolder('')
                  }}
                >
                  Forget Profile
                </button>
              )}
            </div>
            <small>
              Choose a trusted CLAUDE_CONFIG_DIR folder already signed in with the CLI. Studio remembers its
              name and path on this Mac.
            </small>
          </div>
        )}
        {canResume && (
          <label className="row">
            <input
              type="checkbox"
              disabled={busy}
              checked={resume}
              onChange={(e) => setLoadPrevious(e.target.checked)}
            />
            Resume Last ACP Session
          </label>
        )}
        {resume ? (
          <p>
            {available.data.program} · {available.data.model || 'Agent default'}
            <br />
            The agent restores its own conversation. Studio sends only your new prompt.
          </p>
        ) : (
          <>
            <details open={!connected}>
              <summary>Launch settings</summary>
              {!native && (
                <>
                  <label>
                    Agent Setup
                    <select
                      aria-label="ACP template"
                      value={preset}
                      onChange={(e) => setup(e.target.value)}
                      disabled={busy || tools.loading}
                    >
                      <option value="">Custom ACP Agent</option>
                      {presets.map((row) => (
                        <option key={row.id} value={row.id}>
                          {row.name}
                          {tools.data?.[row.id] ? ' · Found' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  {preset && (
                    <small>
                      {!program ? 'Choose the installed ' + preset + ' executable. ' : ''}Check that your
                      version supports these ACP arguments. Agents that support session loading can resume
                      while Studio stays open.
                    </small>
                  )}
                </>
              )}
              <label>
                Executable
                <div className="row">
                  <input
                    className="grow"
                    required
                    value={program}
                    onChange={(e) => choose(e.target.value)}
                    placeholder="/absolute/path/to/agent"
                  />
                  <button
                    type="button"
                    className="button"
                    onClick={async () => {
                      try {
                        const value = await call('chooseAgent')
                        if (value) choose(value)
                      } catch (e) {
                        fail(e.message)
                      }
                    }}
                  >
                    Choose…
                  </button>
                </div>
              </label>
              {!native && (
                <label>
                  Arguments · JSON array
                  <input
                    name="args"
                    value={args}
                    onChange={(e) => changeArgs(e.target.value)}
                    placeholder='["acp"]'
                    autoComplete="off"
                  />
                </label>
              )}
            </details>
            <label>
              {devin ? 'Devin model' : 'Model ID'}
              <input
                key={id}
                name="model"
                list={devin ? 'devin-models' : undefined}
                placeholder={devin && models.loading ? 'Loading models…' : 'Agent default'}
                autoComplete="off"
              />
              {devin && (
                <datalist id="devin-models">
                  {models.data?.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.label}
                    </option>
                  ))}
                </datalist>
              )}
            </label>
          </>
        )}
        {native && (
          <label>
            Effort
            <select name="effort">
              {Object.entries(effortNames).map(([id, name]) => (
                <option key={id} value={id}>
                  {name} Effort
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Prompt
          <textarea
            autoFocus
            required
            name="text"
            rows={4}
            maxLength={68000}
            defaultValue={draft.replace(/\/(acp|claude|devin)\s*$/, '')}
          />
        </label>
        {active && !resume && (
          <label className="row">
            <input type="checkbox" name="include" />
            Include recent chat text · up to 16 messages
          </label>
        )}
        <small>
          Studio saves this turn in {active ? 'the current chat' : 'a new chat'}. Use /
          {id === 'devin' ? 'devin' : provider} for each external turn. Keep secrets out of arguments and
          prompts.
        </small>
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        <div className="row footer">
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? <Spinner /> : <SquareTerminal />}Review launch
          </button>
        </div>
      </form>
    </Modal>
  )
}
