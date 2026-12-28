import { useState } from 'react'
import { providers } from '../main/shared/apps.cjs'
import { AppLink } from './app-link'
import { ConnectorIcon } from './connector-icon'

const bindingKey = (pack, target) => 'studio.packBinding.' + pack.id + '.' + target.name
export function clearPackBindings(pack) {
  for (const target of pack.apps || []) localStorage.removeItem(bindingKey(pack, target))
}

// Imported app references are names only. Pick the real Studio connection here.
export function PackApp({ target, pack, connections, usePlugin, connect, refresh, notice }) {
  const provider = Object.hasOwn(providers, target.provider) ? target.provider : null
  const [reviewing, review] = useState(false)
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
          ? 'Studio offers ' + provider + ' with a separate sign-in.'
          : 'Choose an equivalent connection in Studio.'}
      </small>
      {!pack.token && (
        <>
          {reviewing && provider ? (
            <AppLink
              name={provider}
              close={() => review(false)}
              done={(connected) => {
                review(false)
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
                  <button className="button" onClick={() => review(true)}>
                    Review {provider}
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
