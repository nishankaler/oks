import { useEffect, useState } from 'react'
import { Globe, Monitor, RefreshCw, Unplug, ShieldCheck } from 'lucide-react'
import { call, Modal, Spinner, Icon, matches, useLoad } from './ui'
import { builtins } from './palette.mjs'
import { AppIcon } from './app-icon'
import { AppLink } from './app-link'
import {
  linkedApp,
  browserApps,
  connectionStatus,
  publicApp,
  publicTools,
  requestedApp,
} from '../main/shared/apps.cjs'
export function useConnections(project) {
  const services = useLoad(() => call('connections'), [project])
  useEffect(
    () =>
      window.studio.listen(({ method }) => {
        if (method === 'connection/updated') services.refresh()
      }),
    []
  )
  return services
}
// Resolve saved names locally first. Only a submitted request can load the
// hosted directory, and the user still reviews the exact app before sign-in.
export async function requestedLink(text) {
  const native = requestedApp(text)
  const data = await call('connections')
  const name = requestedApp(
    text,
    data.rows.map((row) => row.name)
  )
  const saved = data.rows.find((row) => (native ? row.app === native : row.name === name))
  if (saved?.disabled) throw Error('Enable ' + saved.name + ' in Plugins first.')
  if (saved) return { name: saved.name, saved }
  if (native) return { name: native }
  const directory = data.accountApps.length ? data : await call('connections', true)
  const target = requestedApp(
    text,
    directory.accountApps.map((row) => row.name)
  )
  const account = directory.accountApps.find((row) => row.name === target)
  if (!account) return
  const existing = directory.rows.find((row) => row.id === account.connectionId)
  if (existing?.disabled) throw Error('Enable ' + existing.name + ' in Plugins first.')
  if (existing) return { name: existing.name, saved: existing }
  if (!account.available && !account.canInstall)
    throw Error(account.name + ' is unavailable through ChatGPT.')
  return { name: account.name, account }
}
export function AllowedApps({ notice }) {
  const apps = useLoad(() => call('computerApps'))
  async function remove(app) {
    try {
      await call('removeComputerApp', app)
      apps.refresh()
    } catch (error) {
      notice(error.message, true)
    }
  }
  return (
    <>
      <h3>Always allowed apps</h3>
      {apps.data?.map((row) => (
        <div key={row.app} className="entry row">
          <Monitor />
          <div className="grow">
            <strong>{row.name}</strong>
            {row.name !== row.app && <small>{row.app}</small>}
          </div>
          <button className="button" aria-label={'Remove ' + row.name} onClick={() => remove(row.app)}>
            Remove
          </button>
        </div>
      ))}
      {apps.data?.length === 0 && <p>No apps yet. Choose Always allow when Studio asks to use an app.</p>}
    </>
  )
}
export function AllowedWebsites({ notice }) {
  const websites = useLoad(() => call('websites'))
  async function remove(host) {
    try {
      await call('removeWebsite', host)
      websites.refresh()
    } catch (error) {
      notice(error.message, true)
    }
  }
  return (
    <>
      <h3>Always allowed websites</h3>
      {websites.data?.map((host) => (
        <div key={host} className="entry row">
          <Globe />
          <div className="grow">
            <strong>{host}</strong>
          </div>
          <button className="button" aria-label={'Remove ' + host} onClick={() => remove(host)}>
            Remove
          </button>
        </div>
      ))}
      {websites.data?.length === 0 && (
        <p>No websites yet. Choose Always allow this site when Studio asks for web access.</p>
      )}
    </>
  )
}
export function ControlStatus({ notice }) {
  const status = useLoad(() => call('computerStatus'))
  const [browser, setBrowser] = useState('idle')
  const [requesting, setRequesting] = useState('')
  async function checkBrowser() {
    setBrowser('checking')
    try {
      await call('checkBrowser')
      setBrowser('ready')
    } catch {
      setBrowser('error')
    }
  }
  async function allow(field, request) {
    setRequesting(field)
    try {
      await call('computerStatus', request)
      status.refresh()
    } catch (error) {
      notice(error.message, true)
    } finally {
      setRequesting('')
    }
  }
  useEffect(() => {
    window.addEventListener('focus', status.refresh)
    return () => window.removeEventListener('focus', status.refresh)
  }, [status.refresh])
  const permissions = [
    ['trusted', 'Accessibility', 'Control apps, the mouse and keyboard with /computer.', true],
    [
      'screen',
      'Screen Recording',
      'Screenshots can share visible content with your selected model.',
      'screen',
    ],
  ]
  return (
    <>
      <h3>Web browser</h3>
      <div className="entry row">
        <Globe />
        <div className="grow" role="status">
          <strong>{browser === 'ready' ? 'Browser check passed' : 'Isolated browser'}</strong>
          {browser === 'error' ? (
            <small className="error">
              Couldn’t interact with a test page. Restart Studio and check again.
            </small>
          ) : (
            <small>
              {browser === 'ready'
                ? 'Studio opened a local page and clicked a control. Type /browser to use it in chat.'
                : 'Type /browser in chat. Browsing works without Mac permissions. This check stays on your Mac.'}
            </small>
          )}
        </div>
        <button className="button" disabled={browser === 'checking'} onClick={checkBrowser}>
          {browser === 'checking' ? (
            <>
              <Spinner /> Checking…
            </>
          ) : (
            'Test browser'
          )}
        </button>
      </div>
      <h3>Mac permissions</h3>
      <div className="entry row">
        <Monitor />
        <div className="grow">
          <strong>Permission status</strong>
          <small>Allow OpenKey Studio in System Settings. Reopen Studio if macOS asks.</small>
          {status.error && (
            <small className="error" role="alert">
              {status.error}
            </small>
          )}
        </div>
        {status.loading && <Spinner />}
        <Icon title="Check computer permissions" onClick={status.refresh}>
          <RefreshCw />
        </Icon>
      </div>
      {permissions.map(([field, title, hint, request]) => (
        <div key={field} className="entry row">
          <ShieldCheck />
          <div className="grow">
            <strong>{title}</strong>
            <small>{hint}</small>
          </div>
          {!status.data ? (
            <small>{status.loading ? 'Checking…' : 'Unavailable'}</small>
          ) : field === 'screen' && status.data.screenSupported === false ? (
            <small>Requires macOS 14 or later</small>
          ) : status.data[field] ? (
            <span className="good">Allowed</span>
          ) : (
            <button
              className="button"
              aria-label={'Request ' + title}
              disabled={!!requesting}
              onClick={() => allow(field, request)}
            >
              {requesting === field && <Spinner />}
              Allow access
            </button>
          )}
        </div>
      ))}
    </>
  )
}
export function Services({ data, query, usePlugin, connect, refresh, notice, serversOnly, providers }) {
  const [app, link] = useState(null)
  const [expanded, show] = useState(null),
    [busy, wait] = useState(null)
  async function update(row, remove) {
    wait(row.id)
    try {
      if (remove === 'toggle') await call('toggleService', row.id)
      else if (remove) await call('disconnectService', row.id)
      else {
        const tools = await call('checkService', row.id)
        if (tools) notice(tools.length + ' tools available from ' + row.name + '.')
      }
      refresh()
    } catch (e) {
      if (row.chatgpt) refresh()
      notice(e.message, true)
    } finally {
      wait(null)
    }
  }
  const all = data?.rows || []
  const rows = all.filter((r) => !serversOnly || (!r.app && !r.chatgpt))
  const available = Object.entries(data?.providers || {}).filter(
    ([name, url]) =>
      matches(name, query) &&
      !rows.some((r) => (serversOnly ? r.url === new URL(url).href : linkedApp(r, name, url)))
  )
  const local = [
    ...(serversOnly || providers ? [] : builtins),
    ...rows.map((r) => ({ ...r, kind: 'connection' })),
  ].filter((r) => matches(r.name, query) || r.tools?.some((name) => matches(name, query)))
  return (
    <>
      {local.length > 0 && (
        <>
          <h3>{serversOnly ? 'Saved servers' : providers ? 'Connected apps' : 'Tools and connections'}</h3>
          <div className="listing">
            {local.map((r) => (
              <div className="server" key={r.id}>
                <div className="row entry">
                  {r.kind === 'connection' ? (
                    <AppIcon app={r} tile />
                  ) : (
                    <span className="tile">{r.id === 'browser' ? <Globe /> : <Monitor />}</span>
                  )}
                  <div className="grow">
                    <strong>{r.name}</strong>
                    {r.tools ? (
                      <button className="link" onClick={() => show(expanded === r.id ? null : r.id)}>
                        {r.chatgpt && 'This session · '}
                        {browserApps[r.app] && 'Chrome · '}
                        {r.account && '@' + r.account + ' · '}
                        {r.tools.length} tools · {connectionStatus(r)}
                      </button>
                    ) : (
                      <small>{r.description}</small>
                    )}
                  </div>
                  {r.tools && (
                    <>
                      <button className="button" disabled={!!busy} onClick={() => update(r, 'toggle')}>
                        {r.disabled ? 'Enable' : 'Disable'}
                      </button>
                      {!r.disabled && !r.connected && !publicApp(r) ? (
                        <button
                          className="button"
                          disabled={!!busy}
                          onClick={() => link({ name: r.name, saved: r })}
                        >
                          Reconnect
                        </button>
                      ) : (
                        <Icon
                          title="Test connection"
                          disabled={!!busy || r.disabled}
                          onClick={() => update(r, false)}
                        >
                          {busy === r.id ? <Spinner /> : <RefreshCw />}
                        </Icon>
                      )}
                      <Icon title="Disconnect" disabled={!!busy} onClick={() => update(r, true)}>
                        <Unplug />
                      </Icon>
                    </>
                  )}
                  {usePlugin && !r.disabled && (
                    <button className="button" onClick={() => usePlugin(r)}>
                      Use in chat
                    </button>
                  )}
                </div>
                {r.apps?.length > 0 && (
                  <div className="appViews">
                    {r.apps
                      .filter((tool) => matches(r.name, query) || matches(tool, query))
                      .map((tool) => (
                        <button
                          key={tool}
                          className="button"
                          disabled={!!busy}
                          onClick={async () => {
                            wait(r.id)
                            try {
                              await call('openApp', r.id, tool)
                              refresh()
                            } catch (e) {
                              notice(e.message, true)
                            } finally {
                              wait(null)
                            }
                          }}
                        >
                          <Monitor /> Open {tool}
                        </button>
                      ))}
                  </div>
                )}
                {r.tools && expanded === r.id && (
                  <div className="tools">
                    <p>{r.chatgpt ? 'Connected through ChatGPT for this session.' : r.url || r.command}</p>
                    {!r.chatgpt && (
                      <button
                        className="link"
                        onClick={async () => {
                          try {
                            await call('watchService', r.id)
                            refresh()
                          } catch (e) {
                            notice(e.message, true)
                          }
                        }}
                      >
                        {r.watch ? 'Stop event alerts' : 'Notify on server changes'}
                      </button>
                    )}
                    <form
                      className="row"
                      onSubmit={async (e) => {
                        e.preventDefault()
                        try {
                          await call('renameService', r.id, e.currentTarget.elements.name.value)
                          refresh()
                        } catch (e) {
                          notice(e.message, true)
                        }
                      }}
                    >
                      <input
                        name="name"
                        defaultValue={r.name}
                        aria-label="Connection name"
                        maxLength={80}
                        required
                      />
                      <button className="button">Rename</button>
                      {!r.chatgpt && (
                        <button
                          className="button"
                          type="button"
                          onClick={() =>
                            navigator.clipboard
                              .writeText(r.url || r.command)
                              .then(() => notice('Connection target copied.'))
                          }
                        >
                          Copy target
                        </button>
                      )}
                    </form>
                    {!r.chatgpt && (
                      <details>
                        <summary>Recent events · {r.events?.length || 0}</summary>
                        <button className="button" onClick={refresh}>
                          Refresh events
                        </button>
                        {r.events?.map((e, i) => (
                          <p key={i}>
                            {e.method} · {new Date(e.time).toLocaleTimeString()}
                          </p>
                        ))}
                      </details>
                    )}
                    {r.tools
                      .filter((t) => matches(r.name, query) || matches(t, query))
                      .map((t) => (
                        <code key={t}>{t}</code>
                      ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {!local.length && (!available.length || !providers) && <div className="empty">No matches.</div>}
      {providers && available.length > 0 && (
        <>
          <h3>Connect directly</h3>
          <div className="listing">
            {available.map(([name, url]) => (
              <div key={name} className="row entry">
                <AppIcon app={{ provider: name }} tile />
                <div className="grow">
                  <strong>{name}</strong>
                  <small>
                    {serversOnly
                      ? new URL(url).hostname
                      : name === 'Vercel'
                        ? 'Vercel CLI · Teams, projects and deployments'
                        : browserApps[name]
                          ? 'Chrome · Read and search the signed-in page'
                          : Object.hasOwn(publicTools, name)
                            ? 'No sign-in required'
                            : 'Browser sign-in · Provider tools'}
                  </small>
                </div>
                <button
                  className="button"
                  onClick={() =>
                    connect({
                      name: all.some((r) => r.name === name) ? name + ' (MCP)' : name,
                      url,
                      provider: name,
                    })
                  }
                >
                  {serversOnly ? 'Set up MCP' : 'MCP'}
                </button>
                {!serversOnly && (
                  <button
                    className="button primary appConnect"
                    disabled={!!app}
                    onClick={() => link({ name })}
                  >
                    Connect
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {app && (
        <Modal title="App sign-in" close={() => link(null)}>
          <AppLink
            {...app}
            autoStart
            close={() => link(null)}
            done={(row) => {
              link(null)
              refresh()
              notice(row.name + ' connected · ' + row.tools.length + ' tools')
            }}
          />
        </Modal>
      )}
    </>
  )
}
