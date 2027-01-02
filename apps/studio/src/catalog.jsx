import { pluginLabel } from './plugin-label.mjs'
import { PluginIcon, pluginWebsite } from './plugin-icon'
import { connectionStatus, linkedApp } from '../main/shared/apps.cjs'
import { ConnectorIcon } from './connector-icon'
import { QuickTransfer } from './transfer'
import { ToolSets } from './tool-sets'
import { PluginPacks } from './plugin-packs'
import { AppLink } from './app-link'
import { Registry } from './registry'
import { Connect } from './connect'
import { Services, useConnections } from './services'
import { useEffect, useState } from 'react'
import { ArrowUpRight, Download, LockKeyhole, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { call, useLoad, Load, Icon, Filter, GitHubIcon, Modal, Spinner, matches, RepoGlyph } from './ui'

function Page({ name, description, action, children }) {
  return (
    <div className="scroll page">
      <div className="content">
        <div className="row pageHead">
          <h1 className="grow">{name}</h1>
          {action}
        </div>
        <p className="sub">{description}</p>
        {children}
      </div>
    </div>
  )
}
function Subset({ rows, children, empty = 'No matching results.' }) {
  const [amount, more] = useState(36)
  return rows.length ? (
    <>
      {rows.slice(0, amount).map(children)}
      {rows.length > amount && (
        <button className="button more" onClick={() => more(amount + 36)}>
          Show more
        </button>
      )}
    </>
  ) : (
    <div className="empty">{empty}</div>
  )
}
export function GitHub({ open, notice }) {
  const [query, set] = useState(''),
    [busy, working] = useState('')
  const account = useLoad(() => call('github'))
  const repos = useLoad(() => call('repos'))
  async function clone(name) {
    working(name)
    try {
      const next = await call('clone', name)
      if (next) open(next)
    } catch (e) {
      notice(e.message, true)
    } finally {
      working('')
    }
  }
  return (
    <Page
      name="GitHub"
      description="Choose a repository to clone into a local project."
      action={
        <button
          className="button"
          onClick={() => {
            repos.refresh()
            account.refresh()
          }}
        >
          <RefreshCw />
          Refresh
        </button>
      }
    >
      <div className="row profile">
        <GitHubIcon />
        <strong>
          {account.data ? '@' + account.data : account.loading ? 'Checking account…' : 'GitHub CLI'}
        </strong>
        {account.data && <span className="good">Connected</span>}
      </div>
      <div className="row controls">
        <Filter value={query} set={set} placeholder="Filter recent repositories or enter owner/repo" />
        {query.includes('/') && (
          <button disabled={!!busy} className="button primary" onClick={() => clone(query)}>
            Clone
          </button>
        )}
      </div>
      {busy && (
        <div className="waiting">
          <Spinner />
          Cloning {busy}…
        </div>
      )}
      <Load state={repos} label="Getting repositories…">
        {(list) => (
          <div className="listing">
            <Subset
              rows={list.filter((r) => matches(r.name, query))}
              empty="Enter an owner/repository or a GitHub URL above to clone it."
            >
              {(r) => (
                <div className="row entry" key={r.name}>
                  <RepoGlyph />
                  <div className="grow">
                    <strong>
                      {r.name}
                      {r.private && <LockKeyhole className="tiny" />}
                    </strong>
                    <small>
                      {[r.language, r.description].filter(Boolean).join(' · ') || 'GitHub repository'}
                    </small>
                  </div>
                  <Icon
                    title="View on GitHub"
                    onClick={() => call('external', 'https://github.com/' + r.name)}
                  >
                    <ArrowUpRight />
                  </Icon>
                  <button className="button" disabled={!!busy} onClick={() => clone(r.name)}>
                    <Download />
                    Clone
                  </button>
                </div>
              )}
            </Subset>
          </div>
        )}
      </Load>
    </Page>
  )
}
function PluginDetail({ p, close, refresh, usePlugin, notice, services, connect }) {
  const website = pluginWebsite(p.id)
  const account = p.provider
  const url = services.data?.providers?.[account]
  const linked = account && services.data?.rows?.find((r) => linkedApp(r, account))
  const [linking, link] = useState(false)
  const detail = useLoad(() => call('details', p.id), [p.id])
  const [busy, setBusy] = useState(false)
  async function change() {
    setBusy(true)
    try {
      if (await call('pluginChange', p.id, !p.installed)) {
        refresh()
        close()
      }
    } catch (e) {
      notice(e.message, true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={pluginLabel(p.name)} close={close}>
      <div className="row pluginDetailHeading">
        <PluginIcon plugin={p} tile />
        <small className="grow">
          {p.source} · {p.category || 'Instructions'}
        </small>
        {website && (
          <button
            className="button pluginSite"
            title={'Open ' + website}
            onClick={() => call('external', website).catch((e) => notice(e.message, true))}
          >
            {new URL(website).hostname.replace(/^www\./, '')} <ArrowUpRight />
          </button>
        )}
      </div>
      {p.requires && (
        <p className="sub">
          {linked?.disabled && p.provider ? 'Enable ' + p.provider + ' in Apps first.' : p.requires}
        </p>
      )}
      {url &&
        (linked && (linked.connected || linked.disabled) ? (
          <p>
            {linked.name} · {connectionStatus(linked)}
          </p>
        ) : linking ? (
          <AppLink
            name={account}
            saved={linked}
            autoStart
            close={() => link(false)}
            done={(row) => {
              services.refresh()
              link(false)
              notice(row.name + ' connected')
            }}
          />
        ) : (
          <div className="row entry">
            <strong className="grow">{account}</strong>
            <button
              className="button"
              onClick={() => {
                close()
                connect({ name: account, provider: account, url })
              }}
            >
              MCP
            </button>
            <button className="button primary appConnect" onClick={() => link(true)}>
              {linked ? 'Reconnect' : 'Connect'}
            </button>
          </div>
        ))}

      <Load state={detail} label="Opening plugin…">
        {(row) => (
          <>
            {!p.category && row.instructions.length > 35000 && (
              <small>Chat uses the first 35,000 characters.</small>
            )}
            <p className="pluginText">{row.instructions}</p>
          </>
        )}
      </Load>
      <div className="row footer">
        <button
          className={'button ' + (p.installed ? 'danger' : 'primary')}
          onClick={change}
          disabled={busy}
        >
          {busy ? <Spinner /> : p.installed ? <Trash2 /> : <Plus />}
          {p.installed ? 'Uninstall' : 'Install'}
        </button>
        {p.installed && linked && !linked.disabled && (
          <button
            className="button"
            disabled={busy}
            onClick={() => usePlugin([p, { ...linked, kind: 'connection' }])}
          >
            Use with {account}
          </button>
        )}
        {p.installed && (
          <button className="button primary" disabled={busy} onClick={() => usePlugin(p)}>
            Use in chat
          </button>
        )}
      </div>
    </Modal>
  )
}
export function Plugins({ onImported, extensions, usePlugin, insert, notice, projectTools }) {
  const [query, setQuery] = useState('')
  const [selected, select] = useState(null)
  const [target, connect] = useState(null)
  const [adding, add] = useState(false)
  const [browsing, browse] = useState(false)
  const [linking, setLinking] = useState(false)
  const services = useConnections()
  const active = (services.data?.rows || []).filter((row) => row.connected && !row.disabled)
  async function linkApps() {
    setLinking(true)
    try {
      const result = await call('linkAvailableApps', crypto.randomUUID())
      if (result.signedOut) notice('Sign in to ChatGPT in Studio to link your apps.')
      else if (result.skipped) notice(`${result.connected} linked · ${result.skipped} unavailable`)
      else notice(result.connected ? `${result.connected} linked on this Mac` : 'No new apps to link.')
      services.refresh()
    } catch (error) {
      notice(error.message, true)
    } finally {
      setLinking(false)
    }
  }
  // Wait to load thousands of public listings until the directory is requested.
  // Re-read cached rows after it finishes so concurrent edits stay current.
  useEffect(() => {
    if (!browsing) return
    let active = true
    call('connections', true).then(
      () => {
        if (active) services.refresh()
      },
      (error) => {
        if (active) notice(error.message, true)
      }
    )
    return () => {
      active = false
    }
  }, [browsing])
  const list = useLoad(async () => {
    if (!browsing) return []
    const [studio, saved] = await Promise.all([call('plugins', true), call('plugins', false)])
    return [...new Map([...studio, ...saved].map((p) => [p.id, p])).values()]
  }, [browsing])
  function connected(row) {
    connect(null)
    services.refresh()
    notice(row.name + ' connected · ' + row.tools.length + ' tools')
  }
  return (
    <Page
      name="Plugins"
      description="Studio finds the right connected app as you chat. You review each app request."
      action={
        browsing ? (
          <>
            <button className="button" onClick={() => browse(false)}>
              Overview
            </button>
            <ToolSets
              plugins={list.data?.filter((p) => p.installed) || []}
              connections={services.data?.rows || []}
              {...{ usePlugin, notice }}
            />
            <button className="button" onClick={() => add(true)}>
              <Plus />
              Add plugin
            </button>
          </>
        ) : (
          <button className="button browsePlugins" onClick={() => browse(true)}>
            Browse plugins
          </button>
        )
      }
    >
      {!browsing && (
        <>
          <QuickTransfer
            disabled={linking}
            onConnections={() => call('linkAvailableApps', crypto.randomUUID())}
            onImported={(library) => {
              onImported(library)
              services.refresh()
              list.refresh()
            }}
          />
          <div className="linkedApps">
            <div className="row">
              <h3 className="grow">Connected apps{active.length ? ' · ' + active.length : ''}</h3>
              <button className="link" title="Reconnect these apps on this Mac when Studio opens" disabled={linking} onClick={linkApps}>
                {linking ? 'Linking…' : 'Link authorized apps'}
              </button>
            </div>
            {services.error && <Load state={services} />}
            {!active.length && !services.loading && !services.error && (
              <p className="sub">Link your ChatGPT apps without importing chats or files.</p>
            )}
            {active.map((row) => (
              <button
                className="linkedApp"
                key={row.id}
                onClick={() => {
                  setQuery(row.name.replace(/ \(ChatGPT\)$/i, ''))
                  browse(true)
                }}
              >
                <ConnectorIcon
                  item={{ name: row.name.replace(/ \(ChatGPT\)$/i, ''), provider: row.provider }}
                  small
                />
                <span className="grow">{row.name}</span>
                <small>
                  {row.tools.length} {row.tools.length === 1 ? 'tool' : 'tools'}
                </small>
              </button>
            ))}
          </div>
        </>
      )}
      {browsing && (
        <>
          <PluginPacks
            {...{
              query,
              setQuery,
              list,
              services,
              usePlugin,
              insert,
              connect,
              notice,
              projectTools,
              select,
            }}
            adding={adding}
            closeAdd={() => add(false)}
            extensions={extensions}
          />
          <Registry key={query} {...{ query, connect, connected }} />
        </>
      )}
      {target && <Connect target={target} close={() => connect(null)} done={connected} />}
      {selected && (
        <PluginDetail
          services={services}
          connect={connect}
          p={selected}
          close={() => select(null)}
          refresh={list.refresh}
          {...{ usePlugin, notice }}
        />
      )}
    </Page>
  )
}

export function Servers({ notice }) {
  const [query, set] = useState('')
  const [target, connect] = useState(null)
  const services = useConnections()
  function connected(row) {
    connect(null)
    services.refresh()
    set('')
    notice(row.name + ' connected · ' + row.tools.length + ' tools')
  }
  return (
    <Page
      name="MCP servers"
      description="Connect directly to a provider or run a local MCP command. Select a saved server with @ in chat."
      action={
        <button className="button primary" onClick={() => connect({})}>
          <Plus />
          Add server
        </button>
      }
    >
      <div className="row controls">
        <Filter value={query} set={set} placeholder="Filter servers and tools" />
        <Icon title="Refresh" onClick={services.refresh}>
          <RefreshCw />
        </Icon>
      </div>
      <Load state={services} label="Loading connections…">
        {(data) => (
          <Services
            {...{ query, data, connect, notice }}
            serversOnly
            providers
            refresh={services.refresh}
          />
        )}
      </Load>
      {target && <Connect target={target} close={() => connect(null)} done={connected} />}
    </Page>
  )
}
