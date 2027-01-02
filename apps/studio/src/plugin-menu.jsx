import { pluginLabel } from './plugin-label.mjs'
import { forwardRef, useId, useImperativeHandle, useRef, useState } from 'react'
import { Check, ChevronDown, Plug, Plus } from 'lucide-react'
import { call, useLoad } from './ui'
import { useConnections } from './services'
import { ConnectorIcon, connectorName } from './connector-icon'
import './plugin-menu.css'

const menuLabel = (row) =>
  row.kind === 'plugin' ? pluginLabel(connectorName(row)) : connectorName(row)
const added = (tag) => ['plugin', 'connection'].includes(tag.kind)
const same = (a, b) => a.kind === b.kind && a.id === b.id

function Rows({ tags, setTags, browse }) {
  const [query, search] = useState('')
  const plugins = useLoad(() => call('plugins', false))
  const connections = useConnections()
  const loading = plugins.loading || connections.loading
  const q = query.trim().toLowerCase()
  const hits = [
    ...(connections.data?.rows || []).map((row) => ({ ...row, kind: 'connection' })),
    ...(plugins.data || []).map((row) => ({ ...row, kind: 'plugin' })),
  ].filter((row) =>
    [row.name, row.summary, row.category, ...(row.tools || [])].some((value) =>
      value?.toLowerCase().includes(q)
    )
  )
  return (
    <>
      <input
        type="search"
        autoFocus
        aria-label="Search plugins and tools"
        placeholder="Search plugins"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <div className="pluginRows">
        {[plugins, connections].map(
          (state, i) =>
            state.error && (
              <button type="button" className="button" key={i} onClick={state.refresh}>
                Retry {i ? 'connections' : 'plugins'}
              </button>
            )
        )}
        {loading && <p role="status">Loading plugins…</p>}
        {!hits.length && !loading && (
          <p>{q ? 'No matching plugins.' : 'No plugins yet. Add your first one.'}</p>
        )}
        {hits.map((row) => {
          const { id, name, kind, provider, tools, disabled } = row
          const on = tags.some((t) => same(row, t))
          return (
            <button
              type="button"
              key={kind + id}
              aria-pressed={on}
              disabled={disabled && !on}
              onClick={() =>
                setTags(on ? tags.filter((t) => !same(row, t)) : [...tags, { id, name, kind, provider }])
              }
            >
              <ConnectorIcon item={row} small />
              <span>
                {menuLabel(row)}
                <small>
                  {disabled ? 'Off' : tools ? tools.length + ' tools' : row.summary || 'Installed'}
                </small>
              </span>
              {on ? <Check /> : <Plus />}
            </button>
          )
        })}
      </div>
      {browse && (
        <button type="button" className="pluginBrowse" onClick={browse}>
          <Plug />
          Browse all plugins
        </button>
      )}
    </>
  )
}

// Adding a plugin applies to the next message straight away.
export const PluginMenu = forwardRef(function PluginMenu(
  { tags, setTags, manage, showButton = true },
  ref
) {
  const id = useId()
  const panel = useRef(null)
  const [open, show] = useState(false)
  const chosen = tags.filter(added)
  useImperativeHandle(ref, () => ({
    open: () => panel.current?.showPopover(),
    close: () => panel.current?.hidePopover(),
  }))
  return (
    <>
      {showButton && (
        <button
          type="button"
          className="pluginButton"
          popoverTarget={id}
          aria-label={chosen.length ? 'Plugins · ' + chosen.length : 'Plugins'}
        >
          {chosen.length ? (
            chosen.slice(0, 4).map((tag) => <ConnectorIcon key={tag.kind + tag.id} item={tag} small />)
          ) : (
            <Plug />
          )}
          <span className="controlLabel">
            {chosen.length === 1
              ? menuLabel(chosen[0])
              : 'Plugins' + (chosen.length ? ' · ' + chosen.length : '')}
          </span>
          <ChevronDown />
        </button>
      )}
      <div
        ref={panel}
        id={id}
        popover="auto"
        className="pluginMenu"
        role="dialog"
        aria-label="Add plugins"
        onToggle={(e) => show(e.newState === 'open')}
      >
        {open && <Rows {...{ tags, setTags }} browse={manage} />}
      </div>
    </>
  )
})
