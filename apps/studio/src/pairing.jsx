import { modelSummary } from './model-specs'
import { useState, useMemo } from 'react'
import { Smartphone, Copy, Check, Monitor, ShieldCheck } from 'lucide-react'
import qr from 'qrcode-generator'
import { Modal, call, Load, useLoad, Spinner } from './ui'
import './pairing.css'
function Code({ value }) {
  const { size, path } = useMemo(() => {
    const code = qr(0, 'M')
    code.addData(value)
    code.make()
    const n = code.getModuleCount()
    let path = ''
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) if (code.isDark(i, j)) path += 'M' + (j + 4) + ' ' + (i + 4) + 'h1v1h-1Z'
    return { size: n + 8, path }
  }, [value])
  return (
    <svg
      className="pairCode"
      viewBox={'0 0 ' + size + ' ' + size}
      shapeRendering="crispEdges"
      role="img"
      aria-label="Scan to pair"
    >
      <path fill="black" d={path} />
    </svg>
  )
}
export function Pairing({ library, project, state, models, close, notice }) {
  const running = state.running
  const [device, change] = useState('local'),
    [port, setPort] = useState('39871'),
    [origin, address] = useState(''),
    [folder, select] = useState(project?.id || library.projects[0]?.id || '')
  const [grant, allow] = useState({}),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const bg = useLoad(() => call('hostState'))
  async function act(name, data) {
    if (busy) return
    wait(true)
    fail('')
    try {
      if (name === 'keep' || name === 'login') {
        await call('hostState', name, data)
        bg.refresh()
      } else await call('companion', name, data)
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="Studio Companion" close={close}>
      <div className="pairStudio">
        {!running ? (
          <>
            <p>Follow one project from another browser. Each device needs your approval here.</p>
            <label>
              Project
              <select
                aria-label="Companion project"
                value={folder}
                onChange={(e) => select(e.target.value)}
              >
                {library.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="tabs">
              {[
                ['local', Monitor, 'This Mac'],
                ['proxy', Smartphone, 'Phone or Tablet'],
              ].map(([v, Symbol, name]) => (
                <button
                  key={v}
                  disabled={busy}
                  className={device === v ? 'chosen' : ''}
                  onClick={() => change(v)}
                >
                  <Symbol />
                  {name}
                </button>
              ))}
            </div>
            {device === 'proxy' ? (
              <>
                <p>
                  Use a private HTTPS address you control. Forward its entire origin to the local port below
                  with a trusted reverse proxy. Studio only listens on this Mac.
                </p>
                <label>
                  Private HTTPS Origin
                  <input
                    value={origin}
                    onChange={(e) => address(e.target.value)}
                    placeholder="https://studio.example.net"
                  />
                </label>
                <label>
                  Loopback Port
                  <input
                    type="number"
                    min="1024"
                    max="65535"
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                  />
                </label>
                <small>
                  Proxy target · http://127.0.0.1:{port} · Use a dedicated origin with no other apps or
                  scripts.
                </small>
              </>
            ) : (
              <small>Pair a browser on this Mac through a temporary loopback address.</small>
            )}
            <div className="row footer">
              <button
                className="button primary"
                disabled={busy || !folder || (device === 'proxy' && !origin.trim())}
                onClick={() =>
                  act('start', {
                    project: folder,
                    proxy: device === 'proxy' ? origin.trim() : '',
                    port: Number(port),
                  })
                }
              >
                Create Pairing Link
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="row">
              <b className="grow">{state.project.name}</b>
              <span className="pairLive">Live</span>
            </div>
            <small>Ends at {new Date(state.expires).toLocaleTimeString()} or when Studio quits.</small>
            {state.clients.map((c) => (
              <div className="deviceCard" key={c.id}>
                <div className="row">
                  <Smartphone />
                  <strong className="grow">{c.name}</strong>
                  {!c.approved ? <code>{c.code}</code> : <Check />}
                </div>
                {c.approved ? (
                  <div className="row">
                    <small className="grow">
                      {c.modelName ? c.modelName + ' · ' + c.remaining + ' questions left' : 'View Only'}
                    </small>
                    <button className="button" disabled={busy} onClick={() => act('revoke', { id: c.id })}>
                      Revoke
                    </button>
                  </div>
                ) : (
                  <>
                    <p>
                      Match the code on your device. Approval shares recent text in all active and future
                      chats in this project.
                    </p>
                    <label>
                      Browser Access
                      <select
                        aria-label="Browser access"
                        value={grant[c.id] || ''}
                        onChange={(e) => allow({ ...grant, [c.id]: e.target.value })}
                      >
                        <option value="">View Only</option>
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>
                            Ask · {m.label} · {m.keyLabel} · {modelSummary(m)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {grant[c.id] && (
                      <small>
                        Allow up to 10 new read-only chats. The model can read project files. Provider
                        charges may apply.
                      </small>
                    )}
                    <div className="row footer">
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() => act('revoke', { id: c.id })}
                      >
                        Deny
                      </button>
                      <button
                        className="button primary"
                        disabled={busy}
                        onClick={() => act('approve', { id: c.id, model: grant[c.id] })}
                      >
                        <ShieldCheck />
                        Approve Browser
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
            {state.link ? (
              <div className="pairInvite">
                {state.origin.startsWith('https:') && <Code value={state.link} />}
                <p>
                  {state.origin.startsWith('https:')
                    ? 'Scan the code or open this link on your device.'
                    : 'Open the link in another browser on this Mac.'}{' '}
                  Use it once within five minutes.
                </p>
                <div className="row">
                  <input
                    className="grow"
                    aria-label="Pairing link"
                    readOnly
                    value={state.link}
                    onFocus={(e) => e.target.select()}
                  />
                  <button
                    className="button"
                    onClick={() =>
                      navigator.clipboard
                        .writeText(state.link)
                        .then(() => notice('Pairing link copied.'))
                        .catch((e) => fail(e.message))
                    }
                  >
                    <Copy />
                    Copy
                  </button>
                </div>
              </div>
            ) : null}
            <div className="row footer">
              <button disabled={busy} className="button" onClick={() => act('stop')}>
                Stop Sharing
              </button>
              <button
                disabled={busy || state.clients.length >= 6}
                className="button"
                onClick={() => act('invite')}
              >
                New Link
              </button>
            </div>
          </>
        )}
        <div className="pairHost">
          <b>Background Activity</b>
          <Load state={bg}>
            {(s) => (
              <>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={s.enabled}
                    disabled={busy}
                    onChange={(e) => act('keep', e.target.checked)}
                  />
                  Keep Studio running when the last window closes
                </label>
                <small>
                  Chats, terminals, schedules and paired browsers stay active. Click the Dock icon to
                  reopen. Press ⌘Q to quit.
                </small>
                {s.loginAvailable && (
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={s.login}
                      disabled={busy}
                      onChange={(e) => act('login', e.target.checked)}
                    />
                    Open Studio at Login
                  </label>
                )}
              </>
            )}
          </Load>
        </div>
        {busy && <Spinner />}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
