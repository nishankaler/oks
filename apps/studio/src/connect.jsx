import { useEffect, useRef, useState } from 'react'
import { Plug } from 'lucide-react'
import { call, Modal, Spinner } from './ui'
import { AppIcon } from './app-icon'
import { presets } from '../main/shared/apps.cjs'

export function Connect({ target, close, done }) {
  const preset = Object.hasOwn(presets, target.preset) ? presets[target.preset] : null
  const request = useRef(null)
  useEffect(
    () => () => {
      if (request.current) call('cancelAppLink', request.current).catch(() => {})
      request.current = null
    },
    []
  )
  const [vault, useVault] = useState(false)
  const [type, choose] = useState(preset?.type || target.type || 'http'),
    [url, setUrl] = useState(preset?.url || target.url || ''),
    [busy, working] = useState(false),
    [error, fail] = useState('')
  async function submit(e) {
    e.preventDefault()
    if (request.current) return
    const id = crypto.randomUUID()
    request.current = id
    const form = e.currentTarget
    const data = new FormData(form)
    const values = data.getAll('credential')
    data.delete('credential')
    const input = Object.fromEntries(data)
    for (const field of form.querySelectorAll('input[type=password]')) field.value = ''
    working(true)
    fail('')
    try {
      const result = await call(
        'connectService',
        {
          ...input,
          type,
          ...(preset && { preset: target.preset, values }),
        },
        id
      )
      if (request.current === id && result) done(result)
    } catch (err) {
      if (request.current === id) fail(err.message)
    } finally {
      if (request.current === id) {
        request.current = null
        working(false)
      }
    }
  }
  return (
    <Modal title={'Connect ' + (target.name || 'a service')} close={close}>
      <form onSubmit={submit}>
        {preset ? (
          <input type="hidden" name="name" value={target.name} />
        ) : (
          <>
            <label>
              Name
              <input name="name" defaultValue={target.name} required maxLength={80} />
            </label>
            <label>
              Connection
              <select value={type} disabled={busy} onChange={(e) => choose(e.target.value)}>
                <option value="http">Remote MCP server</option>
                <option value="sse">Server-sent events (SSE)</option>
                <option value="stdio">Local MCP command</option>
              </select>
            </label>
          </>
        )}
        {type !== 'stdio' ? (
          <>
            <label>
              {preset ? 'Connect to' : 'Provider MCP URL'}
              <input
                name="url"
                required
                type="url"
                value={url}
                readOnly={!!preset}
                tabIndex={preset ? -1 : undefined}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/mcp"
              />
            </label>
            {!preset && (
              <>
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
                      Use an official endpoint. Sign in with the provider if prompted. Some providers
                      require an access token or a registered client. Credentials are encrypted on this Mac.
                    </small>
                  </>
                )}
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
                readOnly={!!preset}
                defaultValue={preset?.command || target.command || ''}
                placeholder="/usr/local/bin/node"
              />
            </label>
            <label>
              Arguments
              <input
                name="args"
                placeholder='["/path/to/server.js"]'
                readOnly={!!preset}
                defaultValue={preset ? JSON.stringify(preset.args) : ''}
              />
            </label>
            <small>
              Only use commands you trust. Arguments are stored locally as plain text. Keep credentials out
              of them.
            </small>
          </>
        )}
        {preset?.fields?.map((field, index) => (
          <label key={index}>
            {field.label}
            <input type="password" name="credential" required autoComplete="off" maxLength={8192} />
          </label>
        ))}
        {!!preset?.fields?.length && (
          <small>
            Studio encrypts these fields on this Mac and shares them only with the selected provider.
          </small>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="row footer">
          <button type="button" className="button" onClick={close}>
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
