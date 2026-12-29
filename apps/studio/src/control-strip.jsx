import { useState } from 'react'
import { Globe, Monitor, Plug, ShieldCheck, Square, TriangleAlert, Check } from 'lucide-react'
import { call, Modal, useLoad } from './ui'
import { builtins } from './palette.mjs'
import { ControlStatus } from './services'
import './control-strip.css'

function ChatPlugins({ tags, setTags, manage, close }) {
  const [query, search] = useState('')
  const [draft, select] = useState(tags)
  const plugins = useLoad(() => call('plugins', false))
  const connections = useLoad(() => call('connections'))
  const rows = [
    ...(connections.data?.rows || []).map((row) => ({ ...row, kind: 'connection' })),
    ...(plugins.data || []).map((row) => ({ ...row, kind: 'plugin' })),
  ]
  const q = query.trim().toLowerCase()
  const hits = rows.filter((row) =>
    [row.name, row.summary, row.category, ...(row.tools || [])].some((value) =>
      value?.toLowerCase().includes(q)
    )
  )
  const same = (a, b) => a.kind === b.kind && a.id === b.id
  const chosen = draft.filter((t) => ['plugin', 'connection'].includes(t.kind))
  return (
    <Modal title="Plugins for this message" close={close}>
      <div className="quickPlugins">
        <input
          type="search"
          autoFocus
          aria-label="Search plugins and tools"
          placeholder="Search plugins, apps and tools"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div className="quickResults">
          {[plugins, connections].map(
            (state, i) =>
              state.error && (
                <button className="button" key={i} onClick={state.refresh}>
                  Retry {i ? 'connections' : 'plugins'}
                </button>
              )
          )}
          {(plugins.loading || connections.loading) && <p role="status">Loading tools…</p>}
          {!hits.length && !plugins.loading && !connections.loading && (
            <p>
              {q
                ? 'No matching tools. Try a different search.'
                : 'Open the catalog to install a plugin or connect an app.'}
            </p>
          )}
          {hits.map((row) => {
            const { id, name, kind, provider, tools, disabled } = row
            const on = draft.some((t) => same(row, t))
            const matching = q && tools?.filter((tool) => tool.toLowerCase().includes(q))
            return (
              <button
                type="button"
                key={kind + id}
                aria-pressed={on}
                disabled={disabled && !on}
                onClick={() =>
                  select(on ? draft.filter((t) => !same(row, t)) : [...draft, { id, name, kind, provider }])
                }
              >
                <Plug size={16} />
                <span>
                  <strong>{name}</strong>
                  <small>
                    {tools
                      ? [
                          disabled ? 'Disabled' : row.connected ? 'Connected' : 'Saved',
                          tools.length + ' tools',
                        ].join(' · ')
                      : row.summary || row.source || 'Installed'}
                  </small>
                  {!!matching?.length && <small>{matching.slice(0, 3).join(', ')}</small>}
                </span>
                {on && <Check size={16} />}
              </button>
            )
          })}
        </div>
        <div className="row">
          <button
            className="button"
            onClick={() => {
              close()
              manage()
            }}
          >
            Manage plugins
          </button>
          <span className="grow" />
          <button
            className="button primary"
            onClick={() => {
              setTags(draft)
              close()
            }}
          >
            Apply ({chosen.length})
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function ControlStrip({
  unlimited,
  fullAccess,
  changing,
  accessUnavailable,
  choosePermission,
  tags,
  setTags,
  notice,
  readOnly,
  controlling,
  stop,
  manage,
}) {
  const [panel, open] = useState('')
  const close = () => open('')
  const desktop = tags.some((t) => t.kind === 'builtin' && t.id === 'computer')
  const count = tags.filter((t) => ['plugin', 'connection'].includes(t.kind)).length
  return (
    <>
      <div className="controlStrip" role="group" aria-label="Chat tools">
        {builtins.map((item) => {
          const selected = tags.some((t) => t.kind === 'builtin' && t.id === item.id)
          const included = fullAccess || (desktop && item.id === 'browser')
          const name = item.id === 'computer' ? 'Computer use' : 'Browser'
          return (
            <button
              key={item.id}
              type="button"
              aria-label={name}
              disabled={included || readOnly}
              title={
                readOnly
                  ? 'Switch to Default Permissions'
                  : included
                    ? 'Already included'
                    : item.description
              }
              aria-pressed={selected || included}
              onClick={() =>
                setTags(
                  selected ? tags.filter((t) => t.kind !== 'builtin' || t.id !== item.id) : [...tags, item]
                )
              }
            >
              {item.id === 'computer' ? <Monitor /> : <Globe />}
              <span className="controlLabel">{name}</span>
            </button>
          )
        })}
        <button
          type="button"
          aria-label={count ? 'Plugins · ' + count : 'Plugins'}
          title="Plugins for this message"
          onClick={() => open('plugins')}
        >
          <Plug />
          <span className="controlLabel">Plugins</span>
          {count || null}
        </button>
        <button
          type="button"
          aria-label="Check Mac permissions"
          title="Check Mac permissions and test browser"
          onClick={() => open('permissions')}
        >
          <ShieldCheck />
        </button>
        {unlimited && (
          <small
            className="stepBudget"
            title="Paid calls use credit until completion or Stop. To cap a turn, end the message with Max model calls: 4"
          >
            Unlimited steps · usage applies
          </small>
        )}
        <button
          key={String(fullAccess)}
          type="button"
          className="fullToggle"
          aria-pressed={fullAccess}
          data-grant={fullAccess ? undefined : ''}
          disabled={changing || (!fullAccess && !!accessUnavailable)}
          title={
            fullAccess
              ? 'Return to default permissions'
              : accessUnavailable || 'Hold for 1.5s · Mouse or Enter'
          }
          onClick={fullAccess ? () => choosePermission('edit') : undefined}
        >
          <TriangleAlert />
          {fullAccess ? 'Exit Full Access' : 'Full Access'}
        </button>
      </div>
      {controlling && (
        <div className="controlLive" role="status">
          Computer control active · ⌃⌥Esc
          <button type="button" onClick={stop}>
            <Square size={12} />
            Stop control
          </button>
        </div>
      )}
      {panel === 'plugins' && <ChatPlugins {...{ tags, setTags, manage, close }} />}
      {panel === 'permissions' && (
        <Modal title="Computer use" close={close}>
          <div className="studioSetup">
            <ControlStatus notice={notice} />
          </div>
        </Modal>
      )}
    </>
  )
}
