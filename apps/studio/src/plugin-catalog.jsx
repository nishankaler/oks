import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FolderOpen, Library, RefreshCw, ScanSearch, Trash2, X } from 'lucide-react'
import { call, Filter, Icon, Load, Modal, Spinner, useLoad } from './ui'
import { AppLink } from './app-link'
import { Services } from './services'
import { builtins } from './palette.mjs'
import { PluginCard } from './plugin-card'
import { pluginLibrary, filterLibrary } from './plugin-library.mjs'
import { presets } from '../main/shared/apps.cjs'
import { connectorName, ConnectorIcon } from './connector-icon'
import './plugin-catalog.css'

const empty = { rows: [], markets: [], issues: [] }
const initialRows = 60
const views = [
  ['', 'All'],
  ['installed', 'Installed'],
  ['apps', 'Apps'],
  ['updates', 'Updates'],
  ['local', 'On this Mac'],
  ['guides', 'Guides'],
]
const count = (n) => n.toLocaleString('en-US')
const catalog = (action, value) => call('pluginPacks', action, value)
function Sources({ data, close, mutate, busy, error, choose }) {
  const [repo, setRepo] = useState('')
  return (
    <Modal
      title="Plugin sources"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="marketSource">
        <p className="sub">
          Add a public GitHub repository with a plugin or marketplace manifest. Studio detects the format
          and saves the public index on this Mac. Local scans last until Studio closes.
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            const value = repo.trim()
            if (!value) return
            const result = await mutate('catalog-add', { repo: value })
            if (result) {
              setRepo('')
              const added = result.markets.find(
                (m) =>
                  m.repo.toLowerCase() ===
                  value
                    .replace(/^https:\/\/github.com\//, '')
                    .replace(/\.git$/i, '')
                    .toLowerCase()
              )
              if (added) choose(added.id)
            }
          }}
        >
          <div className="row marketAdd">
            <input
              aria-label="GitHub repository"
              value={repo}
              placeholder="owner/repository"
              disabled={busy}
              onChange={(e) => setRepo(e.target.value)}
            />
            <button type="submit" className="button primary" disabled={busy || !repo.trim()}>
              Add source
            </button>
          </div>
        </form>
        <div className="row marketActions">
          <button type="button" className="button" disabled={busy} onClick={() => mutate('catalog-pick')}>
            <FolderOpen />
            Choose local source
          </button>
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => mutate('catalog-refresh')}
          >
            <RefreshCw />
            Refresh public indexes
          </button>
          {busy && <Spinner />}
        </div>
        <p className="sub">
          Public refresh contacts GitHub without signing in. Removing a source keeps your imported plugins.
        </p>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {!!data.issues.length && (
          <div role="status" className="marketWarning">
            {data.issues.join(' ')}
          </div>
        )}
        <div className="marketSourceList">
          {data.markets.map((m) => (
            <div className="row entry" key={m.id}>
              <button className="grow marketSourceName" disabled={busy} onClick={() => choose(m.id)}>
                <strong>
                  {m.label}
                  {m.legacy ? ' · Legacy' : ''}
                </strong>
                <small>
                  {[m.local ? 'On this Mac' : m.repo, m.sha.slice(0, 8), count(m.count) + ' listings']
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </button>
              {!m.local && (
                <Icon
                  title={'Refresh ' + m.label}
                  disabled={busy}
                  onClick={() => mutate('catalog-refresh', m.id)}
                >
                  <RefreshCw />
                </Icon>
              )}
              {!m.builtin && (
                <Icon
                  title={'Remove ' + m.label}
                  disabled={busy}
                  onClick={() => mutate('catalog-remove', m.id)}
                >
                  <Trash2 />
                </Icon>
              )}
            </div>
          ))}
        </div>
      </div>
    </Modal>
  )
}

export function PluginCatalog({
  query,
  setQuery,
  revision,
  run,
  busy: otherBusy,
  installed,
  list,
  services,
  notice,
  requestError,
  select,
  connect,
  usePlugin,
  projectTools,
}) {
  const loaded = useLoad(() => catalog('catalog'))
  const [updated, show] = useState(null)
  const data = updated || loaded.data || empty
  const [source, setSource] = useState('')
  const [status, setStatus] = useState('')
  const [choices, choose] = useState(new Map())
  const [rendered, setRendered] = useState(initialRows)
  const [modal, manage] = useState(false)
  const [app, link] = useState('')
  const [connectionId, manageConnection] = useState('')
  const [operation, start] = useState('')
  const [error, fail] = useState('')
  const [selected, check] = useState([])
  const [selecting, setSelecting] = useState(false)
  const sentinel = useRef(null)
  const requestedArt = useRef(new Set())
  const [images, setImages] = useState({})
  const busy = otherBusy || !!operation || loaded.loading
  const market = useMemo(() => new Map(data.markets.map((m) => [m.id, m])), [data])
  const chosen = market.get(source)
  const connection = services.data?.rows.find((r) => r.id === connectionId)
  const accounts = !!(services.data?.accountApps?.length || services.data?.appError)
  const cards = useMemo(
    () =>
      pluginLibrary(
        {
          data,
          installed: installed.data || [],
          plugins: list.data || [],
          services: { ...(services.data || empty), presets },
          builtins,
        },
        connectorName
      ),
    [data, installed.data, list.data, services.data]
  )
  const filtered = useMemo(
    () => filterLibrary(cards, { query, source, status, choices }),
    [cards, query, source, status, choices]
  )
  const rows = filtered.length > 200 ? filtered.slice(0, rendered) : filtered
  const pickable = filtered.filter((r) => r.listing && !r.listing.reason)
  const selectedRows = filtered.flatMap((r) => (selected.includes(r.listing?.id) ? [r.listing] : []))
  const remote = selectedRows.filter((r) => r.remote).length
  const tooMany = remote > 12 || selectedRows.length > 1024
  const local = status === 'local' ? filtered.filter((r) => r.listing.local && !r.listing.reason) : []
  const loadArtwork = useCallback((id) => {
    if (!id || requestedArt.current.has(id)) return
    requestedArt.current.add(id)
    catalog('catalog-art', [id])
      .then((result) => {
        if (result?.[id]) setImages((previous) => ({ ...previous, [id]: result[id] }))
      })
      .catch(() => requestedArt.current.delete(id))
  }, [])
  useEffect(() => {
    setRendered(initialRows)
    check([])
  }, [filtered])
  useEffect(() => {
    if (filtered.length <= 200 || rendered >= filtered.length) return
    if (typeof IntersectionObserver === 'undefined') {
      setRendered(filtered.length)
      return
    }
    const node = sentinel.current
    if (!node) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting)
          setRendered((previous) => Math.min(filtered.length, previous + initialRows))
      },
      { rootMargin: '480px 0px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [filtered.length, rendered])
  useEffect(() => {
    check([])
  }, [installed.data])
  useEffect(() => {
    if (revision) {
      setSource('')
      setStatus('')
    }
  }, [revision])
  function changeSource(id, nextStatus = '') {
    setSource(id)
    setStatus(nextStatus)
    setQuery('')
    manage(false)
    check([])
  }
  async function mutate(action, value) {
    if (busy) return
    start(action)
    fail('')
    try {
      const result = await catalog(action, value)
      if (!result) return
      show(result)
      check([])
      choose(new Map())
      if (source && !result.markets.some((m) => m.id === source)) setSource('')
      if (action === 'catalog-scan' || action === 'catalog-pick') {
        requestedArt.current.clear()
        setImages({})
        const found = result.markets.filter((m) => m.local)
        if (found.length) changeSource('', 'local')
        notice(count(found.length) + (found.length === 1 ? ' local source' : ' local sources'))
      } else if (action === 'catalog-refresh' && !result.issues.length)
        notice(value ? 'Source refreshed.' : 'Public sources refreshed.')
      return result
    } catch (e) {
      fail(e.message)
    } finally {
      start('')
    }
  }
  async function refresh() {
    if (busy) return
    fail('')
    start('refresh')
    try {
      if (accounts) await call('refreshChatGPTApps')
    } catch (e) {
      fail(e.message)
    } finally {
      services.refresh()
      list.refresh()
      installed.refresh()
      show(null)
      loaded.refresh()
      start('')
    }
  }
  async function accountAction(account) {
    if (busy) return
    fail('')
    start('account')
    try {
      if (account.available) {
        await call('linkChatGPTApp', account.id)
        services.refresh()
      } else {
        await call('openChatGPTApp', account.id)
        notice('After setup, refresh apps to use ' + account.name + ' in Studio.')
      }
    } catch (e) {
      fail(e.message)
    } finally {
      start('')
    }
  }
  return (
    <section className="pluginMarkets" aria-label="Plugin library">
      {!source && !query && !status && services.data?.providers && (
        <div className="studioApps" aria-label="Connect an app">
          <div className="row">
            <strong className="grow">Connect an app</strong>
            <button className="button" onClick={() => setStatus('apps')}>
              All apps
            </button>
          </div>
          <div className="studioAppChoices">
            {['GitHub', 'Figma', 'Linear', 'Slack', 'Notion', 'Google Drive'].map((name) => {
              const item = cards.find((card) => card.provider?.name === name)
              if (!item) return null
              const row = item.connection
              return (
                <button
                  key={name}
                  disabled={busy}
                  title={(row ? 'Manage ' : 'Connect ') + name}
                  onClick={() => (row ? manageConnection(row.id) : link(name))}
                >
                  <ConnectorIcon item={{ name }} small />
                  <span>{name}</span>
                  {row && !row.disabled && <span className="connectedDot" aria-label="Connected" />}
                </button>
              )
            })}
          </div>
        </div>
      )}
      <div className="tabs pluginViews" role="group" aria-label="Plugin status">
        {views.map(([id, label]) => (
          <button
            key={id}
            className={status === id ? 'chosen' : ''}
            aria-pressed={status === id}
            disabled={busy}
            onClick={() => setStatus(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="row controls pluginControls">
        <Filter value={query} set={setQuery} placeholder="Search plugins" />
        <button
          className="button"
          title="Scan this Mac"
          aria-label="Scan this Mac"
          disabled={busy}
          onClick={() => mutate('catalog-scan')}
        >
          <ScanSearch />
          <span>Scan this Mac</span>
        </button>
        <button
          className="button"
          title="Sources"
          aria-label="Sources"
          disabled={busy}
          onClick={() => {
            fail('')
            manage(true)
          }}
        >
          <Library />
          <span>Sources</span>
        </button>
        <button
          className={'icon' + (accounts ? ' accountRefresh' : '')}
          title={accounts ? 'Refresh apps' : 'Refresh'}
          aria-label={accounts ? 'Refresh apps' : 'Refresh'}
          disabled={busy}
          onClick={refresh}
        >
          {operation === 'refresh' ? <Spinner /> : <RefreshCw />}
        </button>
      </div>
      {chosen && (
        <button className="button activeSource" onClick={() => changeSource('')}>
          {chosen.repo || chosen.label}
          <X />
        </button>
      )}
      {[loaded, installed, list, services].map((state, i) => state.error && <Load key={i} state={state} />)}
      {services.data?.appError && (
        <div className="marketWarning" role="status">
          {services.data.appError}{' '}
          <button className="link" disabled={busy} onClick={refresh}>
            Refresh apps
          </button>
        </div>
      )}
      {!modal && (error || requestError) && (
        <p className="error" role="alert">
          {error || requestError}
        </p>
      )}
      {!modal && !!data.issues.length && (
        <div className="marketWarning" role="status">
          {data.issues.join(' ')}
        </div>
      )}
      <div className="row marketBar">
        <strong className="grow" role="status">
          {count(filtered.length)} {filtered.length === 1 ? 'plugin' : 'plugins'}
        </strong>
        {busy && <Spinner />}
        {selectedRows.length > 0 && (
          <>
            <button className="button" disabled={busy} onClick={() => check([])}>
              Clear
            </button>
            <button
              className="button primary"
              disabled={busy || tooMany}
              onClick={() =>
                run(
                  'catalog-batch',
                  selectedRows.map((r) => r.id)
                )
              }
            >
              Review selected ({selectedRows.length})
            </button>
          </>
        )}
        {!!local.length && !selectedRows.length && local.length <= 1024 && (
          <button
            className="button primary"
            disabled={busy}
            onClick={() =>
              run(
                'catalog-batch',
                local.map((r) => r.listing.id)
              )
            }
          >
            Review all local ({count(local.length)})
          </button>
        )}
        {local.length > 1024 && <small>Filter to 1,024 plugins for a single review.</small>}
        {(selecting || pickable.length > 0) && (
          <button
            className="button"
            disabled={busy}
            aria-pressed={selecting}
            onClick={() => {
              check([])
              setSelecting(!selecting)
            }}
          >
            {selecting ? 'Done' : 'Select'}
          </button>
        )}
        {selecting && pickable.length > 0 && (
          <button
            className="button"
            disabled={busy}
            onClick={() => check([...new Set([...selected, ...pickable.map((r) => r.listing.id)])])}
          >
            Select all
          </button>
        )}
      </div>
      {!!selectedRows.length && (
        <p className={tooMany ? 'marketWarning' : 'marketNote'}>
          {remote} GitHub · {selectedRows.length - remote} local. Review up to 12 GitHub plugins and 1,024
          total per batch.
        </p>
      )}
      {rows.length === 0 && !busy && (
        <p className="empty">
          {query || source
            ? 'No plugins match. Try a different search or clear your filters.'
            : status === 'updates'
              ? 'No plugin updates found.'
              : status === 'local'
                ? 'No plugins found on this Mac yet. Choose Scan this Mac to look for them.'
                : 'No plugins here yet.'}
        </p>
      )}
      <div className="marketRows">
        {rows.map((card) => (
          <PluginCard
            key={card.id}
            {...{ card, busy, run, select, connect, link, accountAction, usePlugin, projectTools }}
            markets={market}
            services={services.data || empty}
            manage={manageConnection}
            localIcon={images[card.listing?.id]}
            loadArtwork={loadArtwork}
            selecting={selecting}
            checked={selected.includes(card.listing?.id)}
            toggle={(value) =>
              check(
                value ? [...selected, card.listing.id] : selected.filter((id) => id !== card.listing.id)
              )
            }
            choose={(value) => {
              check(selected.filter((id) => id !== card.listing.id))
              choose(new Map(choices).set(card.id, value))
            }}
          />
        ))}
        {filtered.length > rows.length && (
          <div className="marketSentinel" ref={sentinel} aria-hidden="true" />
        )}
      </div>
      <p className="marketNote">
        Inspect reads files from this Mac or public GitHub. Review before importing. Scripts and hooks stay
        off. Connections require separate approval.
      </p>
      {modal && (
        <Sources {...{ data, mutate, busy, error }} close={() => manage(false)} choose={changeSource} />
      )}
      {connection && (
        <Modal title="Manage connection" close={() => manageConnection('')}>
          <Services
            data={{ rows: [connection] }}
            providers
            query=""
            {...{ usePlugin, connect, notice }}
            refresh={services.refresh}
          />
        </Modal>
      )}
      {app && (
        <Modal title="App sign-in" close={() => link('')}>
          <AppLink
            autoStart
            name={app}
            close={() => link('')}
            done={(row) => {
              link('')
              services.refresh()
              notice(row.name + ' connected · ' + row.tools.length + ' tools')
            }}
          />
        </Modal>
      )}
    </section>
  )
}
