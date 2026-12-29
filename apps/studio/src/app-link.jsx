import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { appDetail, browserApps, links, publicTools } from '../main/shared/apps.cjs'
import { Connect } from './connect'
import { AppIcon } from './app-icon'
import { Spinner, call } from './ui'
import './app-link.css'

export function AppLink(props) {
  if (!Object.hasOwn(links, props.name))
    return (
      <Connect target={{ name: props.name, preset: props.name }} close={props.close} done={props.done} />
    )
  return <Link {...props} />
}
function Link({ name, close, done, autoStart = false }) {
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const active = useRef(null)
  const complete = useRef(done)
  complete.current = done
  useEffect(
    () => () => {
      const id = active.current
      active.current = null
      if (id) call('cancelAppLink', id).catch(() => {})
    },
    []
  )
  useEffect(() => {
    if (!autoStart) return
    const task = setTimeout(connect, 0)
    return () => clearTimeout(task)
  }, [autoStart])
  async function connect() {
    if (active.current) return
    const id = crypto.randomUUID()
    active.current = id
    setBusy(true)
    fail('')
    try {
      const row = await call('linkApp', name, id)
      if (active.current !== id) return
      active.current = null
      complete.current(row)
    } catch (error) {
      if (active.current !== id) return
      active.current = null
      setBusy(false)
      fail(error.message)
    }
  }
  return (
    <section className="appLink" aria-label={'Connect ' + name}>
      <div className="row">
        <AppIcon app={{ provider: name, name }} tile />
        <div className="grow" role="status">
          <strong>{busy ? 'Connecting to ' + name + '…' : 'Connect ' + name + '?'}</strong>
          <small>
            {busy
              ? Object.hasOwn(publicTools, name)
                ? 'Checking available tools. No sign-in required.'
                : browserApps[name]
                  ? 'Finish signing in through Chrome. Studio will check for your workspace.'
                  : 'Finish signing in through Safari. Studio will verify the connection.'
              : appDetail(name) + ' Your connection is saved on this Mac.'}
          </small>
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button className="button" type="button" onClick={close}>
          Cancel
        </button>
        <button className="button primary appConnect" type="button" disabled={busy} onClick={connect}>
          {busy ? <Spinner /> : <ArrowUpRight />}
          {busy ? 'Connecting…' : error ? 'Try again' : 'Connect'}
        </button>
      </div>
    </section>
  )
}
