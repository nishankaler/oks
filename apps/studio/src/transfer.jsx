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
    ['skills', 'skills'],
    ['plugins', 'plugins'],
    ['instructions', 'instruction sets'],
    ['signIns', 'sign-ins'],
    ['permissions', 'command rules'],
  ]
  const parts = labels.filter(([key]) => counts[key]).map(([key, label]) => `${counts[key]} ${label}`)
  return parts.length ? `Moved ${parts.join(', ')}.` : 'Everything selected was already in Studio.'
}

export function Transfer({ onDone = () => {}, onEmpty = () => {}, setPrefs, close, modal = false }) {
  const [state, setState] = useState({ loading: true })
  const [selected, setSelected] = useState({})
  const [open, setOpen] = useState({})
  const [progress, setProgress] = useState(false)
  const [result, setResult] = useState(null)
  useEffect(() => {
    let alive = true
    call('migrate', 'scan').then(
      (data) => {
        if (!alive) return
        const items = allItems(data.sources)
        setSelected(Object.fromEntries(items.map((item) => [item.id, !item.existing])))
        setOpen(Object.fromEntries(data.sources.map((source) => [source.id, true])))
        setState({ data })
        if (!data.sources.length) onEmpty()
      },
      (error) => alive && setState({ error: error.message })
    )
    return () => {
      alive = false
    }
  }, [])
  async function transfer() {
    setProgress(true)
    try {
      const value = await call(
        'migrate',
        'apply',
        state.data.token,
        Object.keys(selected).filter((id) => selected[id])
      )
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
  if (state.error)
    return (
      <div className="transferError" role="alert">
        {state.error}
      </div>
    )
  if (!state.data.sources.length)
    return <p className="transferEmpty">No supported apps were found on this Mac.</p>
  return (
    <div className="transfer">
      {!result ? (
        <>
          <p className="transferIntro">
            Choose what to bring into Studio. Connections are imported disabled.
          </p>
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
                            onChange={(event) =>
                              setSelected((old) => ({ ...old, [item.id]: event.target.checked }))
                            }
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
            <button className="button primary" disabled={progress} onClick={transfer}>
              {progress ? (
                <>
                  <Spinner /> Transferring…
                </>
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
