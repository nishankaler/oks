import { useEffect, useState } from 'react'
import qrcode from 'qrcode-generator'
import { call } from './ui'

export function PhoneSettings() {
  const [status, setStatus] = useState({ enabled: false, port: 7443, devices: [], pending: [] })
  const [pairing, setPairing] = useState(null)
  const [port, setPort] = useState('7443')
  const [error, setError] = useState('')
  const refresh = () => call('phone', 'status').then((value) => {
    setStatus(value)
    setPort(String(value.port || 7443))
  }).catch((e) => setError(e.message))
  useEffect(() => {
    refresh()
    return window.studio?.listen((event) => {
      if (event.method === 'phone/status') setStatus(event.params)
    })
  }, [])
  const run = async (action, value) => {
    setError('')
    try {
      const next = await call('phone', action, value)
      if (action === 'pair') setPairing(next)
      else setStatus(next)
      return next
    } catch (e) {
      setError(e.message)
    }
  }
  const qr = pairing && (() => {
    const code = qrcode(0, 'M')
    code.addData(pairing.url)
    code.make()
    return code.createDataURL(5, 3)
  })()
  return (
    <section className="phoneSettings">
      <h3>Phone API</h3>
      <p>Securely pair the OpenKey iPhone app on your LAN or Tailscale network.</p>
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
        <p>Addresses: {status.hosts.join(', ') || 'No available IPv4 interfaces'}</p>
        <p>Certificate fingerprint: <code>{status.fingerprint}</code></p>
        <button className="button" onClick={() => run('pair')}>Pair iPhone</button>
      </>}
      {qr && <div className="phonePair">
        <img src={qr} alt="OpenKey iPhone pairing QR code" />
        <p>Scan this code in OpenKey on your iPhone. It expires in five minutes.</p>
      </div>}
      {status.pending.map((row) => <div className="row entry" key={row.deviceId}>
        <span className="grow"><strong>Allow {row.name}?</strong><small>Code {row.code}</small></span>
        <button className="button" onClick={() => run('approve', { deviceId: row.deviceId })}>Allow</button>
        <button className="button" onClick={() => run('deny', { deviceId: row.deviceId })}>Deny</button>
      </div>)}
      {status.devices.map((device) => <div className="row entry" key={device.id}>
        <span className="grow"><strong>{device.name}</strong><small>Last seen {device.lastSeen ? new Date(device.lastSeen).toLocaleString() : 'Never'}</small></span>
        <button className="button" onClick={() => run('remove', { id: device.id })}>Remove</button>
      </div>)}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
