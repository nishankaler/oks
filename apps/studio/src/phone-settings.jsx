import { useEffect, useState } from 'react'
import qrcode from 'qrcode-generator'
import { SwitchRow } from './studio'
import { call } from './ui'

export function PhoneSettings() {
  const [status, setStatus] = useState({
    enabled: false,
    port: 7443,
    devices: [],
    pending: [],
    push: { configured: false, keyId: '' },
  })
  const [pairing, setPairing] = useState(null)
  const [port, setPort] = useState('7443')
  const [pushKeyId, setPushKeyId] = useState('')
  const [error, setError] = useState('')
  const refresh = () => call('phone', 'status').then((value) => {
    setStatus(value)
    setPort(String(value.port || 7443))
    setPushKeyId(value.push?.keyId || '')
  }).catch((e) => setError(e.message))
  useEffect(() => {
    refresh()
    return window.studio?.listen((event) => {
      if (event.method === 'phone/status') {
        setStatus(event.params)
        setPushKeyId(event.params.push?.keyId || '')
      }
    })
  }, [])
  useEffect(() => {
    if (!pairing) return
    const hosts = new URL(pairing.url).searchParams.get('h')?.split(',') || []
    if (!status.enabled || !hosts.some((host) => status.hosts.includes(host))) {
      setPairing(null)
      return
    }
    const expiry = setTimeout(() => setPairing(null), Math.max(0, pairing.expires - Date.now()))
    return () => clearTimeout(expiry)
  }, [pairing, status.enabled, status.hosts])
  const run = async (action, value) => {
    setError('')
    try {
      const next = await call('phone', action, value)
      if (action === 'pair') setPairing(next)
      else {
        setStatus(next)
        if (action === 'choose-push-key' || action === 'remove-push-key')
          setPushKeyId(next.push?.keyId || '')
      }
      return next
    } catch (e) {
      setError(e.message)
    }
  }
  const qr = pairing && (() => {
    const code = qrcode(0, 'M')
    code.addData(pairing.url)
    code.make()
    // Keep a four-module white border even in dark mode.
    return code.createDataURL(5, 20)
  })()
  return (
    <section className="phoneSettings">
      <h3>iPhone connections</h3>
      <p>Sign in to OpenKey on the same Wi-Fi. Approve each iPhone once on this Mac to reconnect automatically.</p>
      <label className="row entry">
        <span className="grow"><strong>HTTPS port</strong><small>Default 7443</small></span>
        <input aria-label="Phone HTTPS port" type="number" min="1024" max="65535" value={port} onChange={(e) => setPort(e.target.value)} />
      </label>
      <div className="row entry">
        <button className="button" onClick={() => run(status.enabled ? 'stop' : 'start', { port: Number(port) })}>
          {status.enabled ? 'Turn off Phone' : 'Turn on Phone'}
        </button>
        <span>{status.enabled ? 'On' : 'Off'}</span>
      </div>
      {status.enabled && <>
        {status.account && (
          <SwitchRow
            label="Connect with my account"
            description={status.account.enabled && !status.account.ready
              ? 'Waiting for account sync…'
              : 'Make this Mac available to your iPhone on the same network.'}
            checked={status.account.enabled}
            change={(enabled) => run('account-access', { session: status.account.session, enabled })}
          />
        )}
        {status.account?.enabled && (
          <SwitchRow
            label="Use away from home"
            description={!status.account.remoteEnabled ? 'Connect on the local network only.'
              : !status.account.paired ? 'Approve an iPhone on the same Wi-Fi first.'
              : status.account.remoteReady ? 'Ready. Keep Studio open for encrypted remote access.'
              : 'Remote connection unavailable. Local access still works.'}
            checked={status.account.remoteEnabled}
            change={(enabled) => run('remote-access', { session: status.account.session, enabled })}
          />
        )}
        <details>
          <summary>Connection details</summary>
          <p>{status.hosts.length ? 'Addresses: ' + status.hosts.join(', ') : 'Waiting for a network. Phone will retry automatically.'}</p>
          <p>Certificate fingerprint: <code>{status.fingerprint}</code></p>
        </details>
        <button className="button" onClick={() => run('pair')}>Pair iPhone</button>
      </>}
      <details className="phoneNotifications">
        <summary>Notifications</summary>
        <label className="row entry">
          <span className="grow"><strong>Apple Key ID</strong><small>10-character Key ID</small></span>
          <input
            aria-label="Apple Key ID"
            maxLength={10}
            value={pushKeyId}
            onChange={(e) => setPushKeyId(e.target.value.toUpperCase())}
          />
        </label>
        <div className="row entry">
          <button className="button" onClick={() => run('choose-push-key', { keyId: pushKeyId.trim() })}>
            Choose key file…
          </button>
          <button
            className="button"
            disabled={!status.push?.configured && !status.push?.keyId}
            onClick={() => run('remove-push-key')}
          >
            Remove key
          </button>
          <span>{status.push?.configured ? 'Set up' : 'Not set up'}</span>
        </div>
      </details>
      {qr && <div className="phonePair">
        <img src={qr} alt="OpenKey iPhone pairing QR code" style={{ maxWidth: '100%', height: 'auto' }} />
        <p>Scan this code in OpenKey on your iPhone. It expires in five minutes.</p>
      </div>}
      {status.pending.map((row) => <div className="row entry" key={row.deviceId}>
        <span className="grow"><strong>Allow {row.name}?</strong><small>Code {row.code}</small></span>
        <button className="button" onClick={() => run('approve', { deviceId: row.deviceId })}>Allow</button>
        <button className="button" onClick={() => run('deny', { deviceId: row.deviceId })}>Deny</button>
      </div>)}
      {status.devices.map((device) => <div className="row entry" key={device.id}>
        <span className="grow"><strong>{device.name}{status.devices.filter((row) => row.name === device.name).length > 1 && ' · ' + device.id.slice(-6)}</strong>
          <small>{device.online ? 'Connected' : device.lastSeen ? 'Last seen ' + new Date(device.lastSeen).toLocaleString() : 'Never connected'}</small></span>
        <button className="button" onClick={() => run('remove', { id: device.id })}>Remove</button>
      </div>)}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
