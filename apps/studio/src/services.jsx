import { useEffect, useState } from 'react'
import { Globe, Monitor, Plug, RefreshCw, Unplug, ShieldCheck } from 'lucide-react'
import { call, Modal, Spinner, Icon, matches, useLoad } from './ui'
import { builtins } from './palette.mjs'
import { AppIcon } from './app-icon'
import { AppLink } from './app-link'
import { linkedApp, browserApps, connectionStatus, publicTools } from '../main/shared/apps.cjs'
export function Connect({ target, close, done }) {
  const [vault, useVault] = useState(false)
  const [type, choose] = useState(target.type === 'stdio' ? 'stdio' : 'http'),
    [url, setUrl] = useState(target.url || ''),
    [busy, working] = useState(false),
    [error, fail] = useState('')
  async function submit(e) {
    e.preventDefault()
    const form = e.currentTarget
    const input = Object.fromEntries(new FormData(form))
    if (form.elements.token) form.elements.token.value = ''
    working(true)
    fail('')
    try {
      const result = await call('connectService', { ...input, type })
      if (result) done(result)
    } catch (err) {
      fail(err.message)
    } finally {
      working(false)
    }
  }
  return (
    <Modal title={'Connect ' + (target.name || 'a service')} close={close}>
      <form onSubmit={submit}>
        <label>
          Name
          <input name="name" defaultValue={target.name} required maxLength={80} />
        </label>
        <label>
          Connection
          <select value={type} onChange={(e) => choose(e.target.value)}>
            <option value="http">Remote MCP server</option>
            <option value="stdio">Local MCP command</option>
          </select>
        </label>
        {type === 'http' ? (
          <>
            <label>
              Provider MCP URL
              <input
                name="url"
                required
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/mcp"
              />
            </label>
            <label className="row">
              <input type="checkbox" checked={vault} onChange={(e) => useVault(e.target.checked)} />
              Use 1Password
            </label>
            {vault ? (
              <>
                <label>
                  1Password Field
                  <input
                    required
                    name="opRef"
                    maxLength={600}
                    autoComplete="off"
                    placeholder="op://Vault/Item/Field"
                  />
                </label>
                <label>
                  Account (optional)
                  <input
                    name="opAccount"
                    autoComplete="off"
                    maxLength={180}
                    placeholder="my.1password.com"
                  />
                </label>
                <small>
                  Studio stores the encrypted reference and asks the 1Password CLI for the token on
                  connection. It sends the token only to this HTTPS endpoint.
                </small>
              </>
            ) : (
              <>
                <label>
                  Provider access token (optional)
                  <input
                    type="password"
                    name="token"
                    autoComplete="off"
                    placeholder="Leave blank for browser sign-in"
                  />
                </label>
                <label>
                  Or use a token environment variable
                  <input name="tokenEnv" placeholder="MY_MCP_TOKEN" autoComplete="off" />
                </label>
                <small>
                  Use an official endpoint. Sign in with the provider if prompted. Some providers require an
                  access token or a registered client. Credentials are encrypted on this Mac.
                </small>
              </>
            )}
          </>
        ) : (
          <>
            <label>
              Executable
              <input
                name="command"
                required
                defaultValue={target.command || ''}
                placeholder="/usr/local/bin/node"
              />
            </label>
            <label>
              Arguments
              <input name="args" placeholder='["/path/to/server.js"]' />
            </label>
            <small>
              Only use commands you trust. Arguments are stored locally as plain text. Keep credentials out
              of them.
            </small>
          </>
        )}
        {error && <p className="error">{error}</p>}
        <div className="row footer">
          <button type="button" className="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? (
              <Spinner />
            ) : target.provider && type === 'http' && url === target.url ? (
              <AppIcon app={target} />
            ) : (
              <Plug />
            )}
            {busy ? 'Connecting…' : 'Connect'}
          </button>
        </div>
      </form>
    </Modal>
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
      notice(error.message)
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
  const [app, link] = useState('')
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
      notice(e.message)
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
                      <Icon
                        title="Test connection"
                        disabled={!!busy || r.disabled}
                        onClick={() => update(r, false)}
                      >
                        {busy === r.id ? <Spinner /> : <RefreshCw />}
                      </Icon>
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
                              notice(e.message)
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
                            notice(e.message)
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
                          notice(e.message)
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
                  <button className="button primary appConnect" disabled={!!app} onClick={() => link(name)}>
                    Connect
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {app && (
        <Modal title="App sign-in" close={() => link('')}>
          <AppLink
            key={app}
            autoStart
            name={app}
            close={() => link('')}
            done={(row) => {
              link('')
              refresh()
              notice(row.name + ' connected · ' + row.tools.length + ' tools')
            }}
          />
        </Modal>
      )}
    </>
  )
}
