import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { ConnectorIcon } from './connector-icon'
import { call, Spinner } from './ui'
import './setup.css'

function allItems(sources) {
  return sources.flatMap((source) => source.groups.flatMap((group) => group.items))
}

function summary(counts) {
  const labels = [
    ['projects', 'projects'],
    ['connections', 'connections'],
    ['sessions', 'chats'],
    ['context', 'context notes'],
    ['connected', 'linked apps'],
    ['skills', 'skills'],
    ['plugins', 'plugins'],
    ['instructions', 'instruction sets'],
    ['signIns', 'sign-ins'],
    ['permissions', 'command rules'],
  ]
  const parts = labels.filter(([key]) => counts[key]).map(([key, label]) => `${counts[key]} ${label}`)
  const messages = []
  if (parts.length) messages.push(`Moved ${parts.join(', ')}.`)
  if (counts.manual) messages.push(`${counts.manual} connections need setup.`)
  if (counts.skipped) messages.push(`${counts.skipped} skipped.`)
  if (counts.limited) messages.push('Scanned the first 5,000 sessions per folder.')
  return messages.join(' ') || 'No new items to transfer.'
}

export function QuickTransfer({ onConnections, onImported, disabled }) {
  const [busy, setBusy] = useState('')
  const [status, setStatus] = useState('')
  async function run(action) {
    setBusy(action)
    setStatus('')
    try {
      const [local, apps] = await Promise.allSettled([
        call('migrate', action),
        action === 'all' && onConnections ? onConnections() : null,
      ])
      if (local.status === 'fulfilled' && !local.value) return
      const result = local.status === 'fulfilled' ? local.value : {}
      const linked = apps.status === 'fulfilled' ? apps.value : null
      const messages = []
      if (local.status === 'rejected') messages.push(local.reason.message)
      if (local.status === 'fulfilled' || linked?.connected)
        messages.push(
          summary({
            ...result,
            connected: linked?.connected,
            skipped: (result.skipped || 0) + (linked?.skipped || 0),
          })
        )
      if (linked?.signedOut) messages.push('Sign in to ChatGPT in Studio to link your apps.')
      if (apps.status === 'rejected') messages.push('Check your ChatGPT connection to link apps.')
      setStatus(messages.join(' '))
      onImported?.(await call('library'))
    } catch (error) {
      setStatus(error.message)
    } finally {
      setBusy('')
    }
  }
  return (
    <section className="quickTransfer" aria-label="Transfer from other apps" aria-busy={!!busy}>
      <div className="quickTransferActions">
        <button className="button primary" disabled={disabled || !!busy} onClick={() => run('all')}>
          {busy === 'all' ? (
            <>
              <Spinner /> Transferring…
            </>
          ) : (
            'Transfer everything'
          )}
        </button>
        <button className="button" disabled={disabled || !!busy} onClick={() => run('exports')}>
          {busy === 'exports' ? (
            <>
              <Spinner /> Importing…
            </>
          ) : (
            'Import ChatGPT or Claude export'
          )}
        </button>
      </div>
      <small>
        Copy chats, memory notes, projects, instructions and plugins from Codex, Claude Code and other local
        apps.
        {onConnections && ' Link authorized ChatGPT apps and reconnect them on this Mac.'} New servers stay
        off until approved. Paired devices can see imported chats.
      </small>
      <details>
        <summary>Moving chats from the cloud?</summary>
        <small>Signing in links apps. To bring in older chats, request your data, then import the downloaded ZIP or JSON above.</small>
        <div className="quickTransferActions">
          <button className="button" onClick={() => call('migrate', 'chatgpt-export-help').catch((e) => setStatus(e.message))}>ChatGPT export guide</button>
          <button className="button" onClick={() => call('migrate', 'claude-export-help').catch((e) => setStatus(e.message))}>Claude export guide</button>
        </div>
      </details>
      {status && <div role="status">{status}</div>}
    </section>
  )
}

export function Transfer({
  onDone = () => {},
  onEmpty = () => {},
  onImported,
  setPrefs,
  close,
  modal = false,
}) {
  const [custom, setCustom] = useState(false)
  const [state, setState] = useState({ loading: true })
  const [selected, setSelected] = useState({})
  const [defaults, setDefaults] = useState({})
  const [open, setOpen] = useState({})
  const [progress, setProgress] = useState(false)
  const [result, setResult] = useState(null)
  useEffect(() => {
    let alive = true
    call('migrate', 'scan').then(
      (data) => {
        if (!alive) return
        const items = allItems(data.sources)
        const initial = Object.fromEntries(
          items.map((item) => [
            item.id,
            !item.existing && !item.manual && !['sign-in', 'permission'].includes(item.kind),
          ])
        )
        setDefaults(initial)
        setSelected(initial)
        setOpen({})
        setState({ data })
        if (!data.sources.length) onEmpty()
      },
      (error) => alive && setState({ error: error.message })
    )
    return () => {
      alive = false
    }
  }, [])
  async function transfer(action) {
    setProgress(true)
    try {
      const value =
        action === 'exports' || !custom
          ? await call('migrate', action)
          : await call(
              'migrate',
              'apply',
              state.data.token,
              Object.keys(selected).filter((id) => selected[id])
            )
      if (!value) return
      onImported?.(value.library)
      if (value.commandAllow?.length || value.commandDeny?.length)
        setPrefs?.((prefs) => ({
          ...prefs,
          commandAllow: [
            ...new Set([
              ...(prefs.commandAllow ? prefs.commandAllow.split('\n') : []),
              ...value.commandAllow,
            ]),
          ].join('\n'),
          commandDeny: [
            ...new Set([...(prefs.commandDeny ? prefs.commandDeny.split('\n') : []), ...value.commandDeny]),
          ].join('\n'),
        }))
      setResult(value)
    } catch (error) {
      setState((old) => ({ ...old, error: error.message }))
    } finally {
      setProgress(false)
    }
  }
  if (state.loading)
    return (
      <div className="transferWaiting">
        <Spinner /> Detecting apps…
      </div>
    )
  if (state.error && !state.data)
    return (
      <div className="transferError" role="alert">
        {state.error}
      </div>
    )
  return (
    <div className="transfer">
      {!result ? (
        <>
          <p className="transferIntro">
            {custom
              ? 'Transfer the selected items. The list shows up to 50 recent chats per source.'
              : 'Bring over local chats, memory notes, instructions, plugins and projects. Sign-ins and command permissions stay unchanged.'}{' '}
            New servers stay off until approved. Paired devices can see imported chats.
          </p>
          <button className="link" disabled={progress} onClick={() => transfer('exports')}>
            Import ChatGPT or Claude export
          </button>
          {state.data.sources.map((source) => (
            <section className="transferSource" key={source.id}>
              <button
                className="transferSourceHead"
                aria-expanded={!!open[source.id]}
                onClick={() => setOpen((old) => ({ ...old, [source.id]: !old[source.id] }))}
              >
                <ConnectorIcon item={{ id: source.id, name: source.name, source: source.name }} />
                <span className="grow">
                  <strong>{source.name}</strong>
                  <small>
                    {source.groups
                      .map((group) => `${group.items.length} ${group.label.toLowerCase()}`)
                      .join(' · ')}
                  </small>
                </span>
                {open[source.id] ? <ChevronDown /> : <ChevronRight />}
              </button>
              {open[source.id] && (
                <div className="transferItems">
                  {source.groups.map((group) => (
                    <div className="transferGroup" key={group.label}>
                      <strong>{group.label}</strong>
                      {group.items.map((item) => (
                        <label
                          className={'transferItem' + (item.existing ? ' existing' : '')}
                          key={item.id}
                        >
                          <input
                            type="checkbox"
                            checked={!!selected[item.id]}
                            disabled={item.existing}
                            onChange={(event) => {
                              setCustom(true)
                              setSelected((old) => ({ ...old, [item.id]: event.target.checked }))
                            }}
                          />
                          <span>{item.label}</span>
                          {item.manual && <small>{item.manual}</small>}
                          {item.existing && <small>Already in Studio</small>}
                        </label>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </section>
          ))}
          {state.error && (
            <p className="transferError" role="alert">
              {state.error}
            </p>
          )}
          <footer className="transferFooter">
            <button className="button" onClick={close || onDone}>
              Cancel
            </button>
            {custom && (
              <button
                className="button"
                disabled={progress}
                onClick={() => {
                  setCustom(false)
                  setOpen({})
                  setSelected(defaults)
                }}
              >
                Reset
              </button>
            )}
            <button className="button primary" disabled={progress} onClick={() => transfer('all')}>
              {progress ? (
                <>
                  <Spinner /> Transferring…
                </>
              ) : custom ? (
                'Transfer selected'
              ) : (
                'Transfer everything'
              )}
            </button>
          </footer>
        </>
      ) : (
        <div className="transferSummary" role="status">
          <p>{summary(result)}</p>
          <button className="button primary" onClick={close || onDone}>
            {modal ? 'Done' : 'Continue to Account'}
          </button>
        </div>
      )}
    </div>
  )
}
