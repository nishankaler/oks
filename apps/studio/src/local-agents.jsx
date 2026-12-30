import { createContext, useContext, useEffect, useState } from 'react'
import { RefreshCw, SquareTerminal } from 'lucide-react'
import { call, Spinner } from './ui'
import { ModelIcon } from './model-icon'

const Local = createContext()

export function LocalAgents({ children, open, hasFolder }) {
  const [rows, setRows] = useState([])
  const [checking, setChecking] = useState(true)
  const [revision, scan] = useState(0)
  const refresh = () => scan((n) => n + 1)
  useEffect(() => {
    let active = true
    const started = Date.now()
    setChecking(true)
    call('localAgents', revision > 0)
      .then((items) => {
        if (active) setRows(items)
      })
      .catch(() => {
        if (active) setRows([])
      })
      .finally(() => {
        if (active) setChecking(false)
      })
    // Recheck after a trip to Terminal without running a polling loop.
    function focus() {
      if (Date.now() - started > 60000) refresh()
    }
    window.addEventListener('focus', focus)
    return () => {
      active = false
      window.removeEventListener('focus', focus)
    }
  }, [revision])
  return <Local.Provider value={{ rows, checking, refresh, open, hasFolder }}>{children}</Local.Provider>
}

export function useLocalAgents() {
  return useContext(Local)
}

export function LocalAgentRows({ usage, firstTime }) {
  const local = useLocalAgents()
  const rows = local.rows.filter((row) => row.connected || (!usage && !firstTime))
  if (!rows.length) return null
  return (
    <section className="localAgents" aria-label="Local agents">
      <div className="row">
        <strong className="grow">On this Mac</strong>
        <button className="button" disabled={local.checking} onClick={local.refresh}>
          {local.checking ? <Spinner /> : <RefreshCw />} Check again
        </button>
      </div>
      {rows.map((row) => {
        const activity = usage?.rows.filter((item) => item.agent === row.id)
        const tokens = activity?.reduce((sum, item) => sum + item.tokens, 0)
        const turns = activity?.reduce((sum, item) => sum + item.turns, 0)
        return (
          <div key={row.id} className="row entry">
            {row.id === 'devin' ? <SquareTerminal /> : <ModelIcon model="claude" />}
            <div className="grow">
              <strong>
                {row.name}
                {row.plan ? ' · ' + row.plan : ''}
              </strong>
              <small>
                {row.connected ? (
                  'Connected through the CLI'
                ) : row.connected === false ? (
                  <>
                    Sign in with <code>{row.id} auth login</code> in Terminal.
                  </>
                ) : (
                  'Couldn’t verify the CLI sign-in.'
                )}
              </small>
              {usage && (
                <small>
                  {turns ? turns.toLocaleString() + (turns === 1 ? ' turn · ' : ' turns · ') : ''}
                  {tokens
                    ? tokens.toLocaleString() + ' tokens reported in Studio'
                    : 'No tokens reported in Studio for this range'}
                </small>
              )}
            </div>
            {row.connected && !usage && (
              <button className="button" onClick={() => local.open(row.id)}>
                {local.hasFolder ? 'Ask ' + row.name : 'Open folder to use ' + row.name}
              </button>
            )}
          </div>
        )
      })}
    </section>
  )
}
