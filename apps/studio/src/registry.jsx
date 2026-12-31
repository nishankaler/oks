import { useEffect, useRef, useState } from 'react'
import { call, Spinner } from './ui'
import { Globe } from 'lucide-react'
export function Registry({ query, connect, connected }) {
  const [state, set] = useState(null)
  const [pending, start] = useState(null)
  const [error, fail] = useState('')
  const request = useRef(null)
  function cancel() {
    if (!request.current) return
    call('cancelAppLink', request.current).catch(() => {})
    request.current = null
  }
  useEffect(() => cancel, [])
  async function direct(row) {
    if (request.current) return
    const id = crypto.randomUUID()
    request.current = id
    start(row.url)
    fail('')
    try {
      const linked = await call('connectService', { name: row.name, url: row.url, type: row.type }, id)
      if (request.current === id && linked) connected(linked)
    } catch (e) {
      if (request.current === id) fail(e.message)
    } finally {
      if (request.current === id) {
        request.current = null
        start(null)
      }
    }
  }
  async function search(cursor = '') {
    set((prev) => ({ busy: true, rows: prev?.rows || [] }))
    try {
      const data = await call('registry', query, cursor)
      set((prev) => ({
        ...data,
        rows: [...new Map([...prev.rows, ...data.rows].map((r) => [r.url, r])).values()],
      }))
    } catch (e) {
      set({ error: e.message, rows: [] })
    }
  }
  return (
    <section className="registry">
      <div className="row">
        <h3 className="grow">MCP Registry</h3>
        <button className="button" disabled={state?.busy || !!pending} onClick={() => search()}>
          {state?.busy ? <Spinner /> : <Globe />}
          {query ? 'Search registry' : 'Browse registry'}
        </button>
      </div>
      <small>
        Search sends the filter above to the public registry. Check the publisher and host before connecting
        to a third-party server.
      </small>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {state?.error && <p className="error">{state.error}</p>}
      {state?.rows.length > 0 && (
        <div className="listing">
          {state.rows.map((row) => (
            <div className="entry row" key={row.url}>
              <div className="grow">
                <strong>{row.name}</strong>
                <small>
                  {row.publisher} · {new URL(row.url).hostname}
                </small>
                <p>{row.description}</p>
              </div>
              <button className="button" disabled={!!pending} onClick={() => connect(row)}>
                MCP
              </button>
              <button
                className="button primary appConnect"
                disabled={!!pending && pending !== row.url}
                onClick={() => {
                  if (!pending) return direct(row)
                  cancel()
                  start(null)
                }}
              >
                {pending === row.url ? 'Cancel connection' : 'Connect'}
              </button>
            </div>
          ))}
        </div>
      )}
      {state && !state.busy && !state.error && !state.rows.length && (
        <p className="empty">No compatible remote servers on this page.</p>
      )}
      {state?.cursor && (
        <button className="button more" onClick={() => search(state.cursor)}>
          Show more servers
        </button>
      )}
    </section>
  )
}
