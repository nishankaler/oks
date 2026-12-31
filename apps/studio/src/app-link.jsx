import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { appDetail, browserApps, links, publicTools } from '../main/shared/apps.cjs'
import { Connect } from './connect'
import { AppIcon } from './app-icon'
import { Spinner, call } from './ui'
import './app-link.css'

export function AppLink(props) {
  if (!props.account && !props.saved && !Object.hasOwn(links, props.name))
    return (
      <Connect target={{ name: props.name, preset: props.name }} close={props.close} done={props.done} />
    )
  return <Link {...props} />
}
function Link({ name, account, saved, close, done, autoStart = false }) {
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
      const row = account
        ? await call('linkChatGPTApp', account.id, id)
        : saved
          ? await call('reconnectService', saved.id, id)
          : await call('linkApp', name, id)
      if (active.current !== id) return
      active.current = null
      if (!row) return close()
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
        <AppIcon app={saved || { provider: name, name }} tile />
        <div className="grow" role="status">
          <strong>
            {busy ? 'Connecting to ' + name + '…' : (saved ? 'Reconnect ' : 'Connect ') + name + '?'}
          </strong>
          <small>{signInDetail(name, account, busy, saved)}</small>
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

function signInDetail(name, account, busy, saved) {
  if (account)
    return account.available
      ? 'Studio will check which tools you can use through ChatGPT.'
      : 'Finish setup in your browser. Studio will connect automatically when ChatGPT confirms access.'
  if (saved?.app && Object.hasOwn(links, saved.app)) return signInDetail(saved.app, null, busy)
  if (saved)
    return saved.command
      ? 'Studio will start your saved command and check the available tools.'
      : 'Studio will verify your saved connection. Follow any sign-in prompts in your browser.'
  if (!busy) return appDetail(name) + ' Your connection is saved on this Mac.'
  if (Object.hasOwn(publicTools, name)) return 'Checking available tools. No sign-in required.'
  if (browserApps[name]) return 'Finish signing in through Chrome. Studio will check for your workspace.'
  return 'Finish signing in to ' + name + ' in your browser. Studio will verify access.'
}
