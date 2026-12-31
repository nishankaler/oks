import { useState } from 'react'
import { appNames, publicApp } from '../main/shared/apps.cjs'
import { AppLink } from './app-link'
import { ConnectorIcon } from './connector-icon'

const bindingKey = (pack, target) => 'studio.packBinding.' + pack.id + '.' + target.name
export function clearPackBindings(pack) {
  for (const target of pack.apps || []) localStorage.removeItem(bindingKey(pack, target))
}

// Imported app references are names only. Pick the real Studio connection here.
export function PackApp({ target, pack, connections, accounts = [], usePlugin, connect, refresh, notice }) {
  const provider = appNames.find((name) => name === (target.provider || target.name))
  const matches = accounts.filter((app) => app.name.toLowerCase() === target.name.toLowerCase())
  const account = matches.length === 1 && matches[0]
  const [reviewing, review] = useState(null)
  const key = bindingKey(pack, target)
  const [id, bind] = useState(() => localStorage.getItem(key) || '')
  const available = connections.filter((row) => !row.disabled)
  const match = provider && connections.find((row) => row.app === provider)
  const row = id ? available.find((r) => r.id === id) : match && !match.disabled ? match : null
  function change(id) {
    if (id) localStorage.setItem(key, id)
    else localStorage.removeItem(key)
    bind(id)
  }
  return (
    <div className="packApp entry">
      <div className="connectorHeading">
        <ConnectorIcon item={target} small />
        <strong>{target.name}</strong>
      </div>
      <small>
        App reference ·{' '}
        {provider
          ? 'Studio offers ' + provider + ' through Studio Plugins.'
          : 'Choose an equivalent connection in Studio.'}
      </small>
      {!pack.token && (
        <>
          {reviewing ? (
            <AppLink
              {...reviewing}
              close={() => review(null)}
              done={(connected) => {
                review(null)
                change(connected.id)
                refresh()
                notice(connected.name + ' connected')
              }}
            />
          ) : (
            <>
              {match?.disabled && !id && <small>Enable {provider} in Plugins to use it here.</small>}
              {id && !row && <small>The saved connection is unavailable. Choose another tool.</small>}
              <div className="row packAppActions">
                {(available.length > 0 || id) && (
                  <select
                    aria-label={'Tool for ' + target.name}
                    value={row?.id || id}
                    onChange={(e) => change(e.target.value)}
                  >
                    <option value="">
                      {match && !match.disabled ? 'Use matching Studio app' : 'Choose a connection'}
                    </option>
                    {id && !row && (
                      <option value={id} disabled>
                        Unavailable
                      </option>
                    )}
                    {available.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · {item.app || item.provider || 'MCP'}
                      </option>
                    ))}
                  </select>
                )}
                {row && (
                  <button
                    className="button"
                    onClick={() =>
                      usePlugin({ kind: 'connection', id: row.id, name: row.name, provider: row.provider })
                    }
                  >
                    Use in chat
                  </button>
                )}
                {provider && !match && (
                  <button className="button" onClick={() => review({ name: provider })}>
                    Review {provider}
                  </button>
                )}
                {row && !row.connected && !publicApp(row) && (
                  <button className="button" onClick={() => review({ name: row.name, saved: row })}>
                    Reconnect {row.name}
                  </button>
                )}
                {account && !account.connected && (account.available || account.canInstall) && (
                  <button className="button" onClick={() => review({ name: account.name, account })}>
                    Review {account.name} through ChatGPT
                  </button>
                )}
                <button
                  className="button"
                  onClick={() =>
                    connect({ name: target.name.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) })
                  }
                >
                  Add MCP server
                </button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
