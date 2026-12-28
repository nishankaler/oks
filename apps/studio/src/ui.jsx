import { useState, useEffect } from 'react'
import { AlertCircle, LoaderCircle, Search, X, GitFork } from 'lucide-react'
export const call = window.studio.call
export function useLoad(fetch, keys = []) {
  const [state, set] = useState({ loading: true })
  const [revision, refresh] = useState(0)
  const requestKey = JSON.stringify([...keys, revision])
  useEffect(() => {
    let alive = true
    set({ loading: true })
    Promise.resolve()
      .then(fetch)
      .then(
        (data) => {
          if (alive) set({ data, requestKey })
        },
        (error) => {
          if (alive) set({ error: error.message, requestKey })
        }
      )
    return () => {
      alive = false
    }
  }, [...keys, revision])
  const current = state.requestKey === requestKey ? state : { loading: true }
  return { ...current, refresh: () => refresh((r) => r + 1) }
}
export function Load({ state, label = 'Loading…', children }) {
  if (state.loading)
    return (
      <div className="waiting">
        <Spinner />
        {label}
      </div>
    )
  if (state.error)
    return (
      <div className="error">
        <AlertCircle />
        {state.error}
        <button onClick={state.refresh}>Retry</button>
      </div>
    )
  return children(state.data)
}
export function Spinner() {
  return <LoaderCircle className="spin" />
}
export function Icon({ title, children, onClick, active, disabled }) {
  return (
    <button
      type="button"
      className={'icon' + (active ? ' active' : '')}
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
export function Filter({ value, set, placeholder, focus = false }) {
  return (
    <div className="filter">
      <Search />
      <input
        autoFocus={focus}
        placeholder={placeholder}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
      {value && (
        <Icon title="Clear" onClick={() => set('')}>
          <X />
        </Icon>
      )}
    </div>
  )
}
export function GitHubIcon() {
  return (
    <svg className="github" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 1C5.9 1 1 6 1 12.1c0 4.9 3.2 9.1 7.6 10.5.6.1.8-.2.8-.5v-2.2c-3.1.7-3.8-1.3-3.8-1.3-.5-1.3-1.2-1.6-1.2-1.6-1-.7.1-.7.1-.7 1.1.1 1.7 1.2 1.7 1.2 1 1.7 2.6 1.2 3.2.9.1-.7.4-1.2.7-1.5-2.5-.3-5.1-1.2-5.1-5.5 0-1.2.4-2.2 1.1-3-.1-.3-.5-1.4.1-3 0 0 .9-.3 3.1 1.1a11 11 0 015.6 0C17 5.1 18 5.4 18 5.4c.6 1.6.2 2.7.1 3 .7.8 1.1 1.8 1.1 3 0 4.3-2.6 5.2-5.1 5.5.4.3.7 1 .7 2.1v3.1c0 .3.2.7.8.5A11.1 11.1 0 0023 12.1C23 6 18.1 1 12 1Z" />
    </svg>
  )
}
export function matches(s, value) {
  return s?.toLowerCase().includes(value.trim().toLowerCase())
}
export function Modal({ title, close, children }) {
  useEffect(() => {
    const esc = (e) => {
      if (e.defaultPrevented || e.target.closest?.('select:open')) return
      if (e.key === 'Escape') close()
      if (e.key === 'Enter' && !e.isComposing && e.target.matches?.('input,textarea') && !e.shiftKey) {
        const form = e.target.closest('form')
        if (form && (e.target.tagName === 'INPUT' || e.metaKey || e.ctrlKey)) {
          const submit = form.querySelector('button[type="submit"],button.primary:not([type="button"])')
          if (submit && !submit.disabled) {
            e.preventDefault()
            submit.click()
          }
        }
      }
      if (
        !['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageDown', 'PageUp'].includes(e.key) ||
        e.metaKey ||
        e.altKey ||
        e.ctrlKey ||
        e.shiftKey
      )
        return
      const overlay = document.querySelector('.modal')
      if (
        !overlay ||
        overlay.querySelector('.jumpList') ||
        e.target.matches?.('select,textarea,input:not(.filter input)')
      )
        return
      const choices = [...overlay.querySelectorAll('button.entry:not(:disabled)')]
      if (!choices.length) return
      const current = choices.indexOf(document.activeElement)
      const delta = { ArrowUp: -1, ArrowDown: 1, PageUp: -6, PageDown: 6 }[e.key]
      const index =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? choices.length - 1
            : current < 0
              ? delta < 0
                ? choices.length - 1
                : 0
              : Math.min(choices.length - 1, Math.max(0, current + delta))
      e.preventDefault()
      choices[index].focus()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [close])
  return (
    <div
      className="veil"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section role="dialog" aria-modal="true" aria-label={title} className="modal">
        <div className="row">
          <h2 className="grow">{title}</h2>
          <Icon title="Close" onClick={close}>
            <X />
          </Icon>
        </div>
        {children}
      </section>
    </div>
  )
}
export function Link({ url, children }) {
  return (
    <button
      className="link"
      onClick={() =>
        call('external', url).catch((e) =>
          window.dispatchEvent(new CustomEvent('notice', { detail: e.message }))
        )
      }
    >
      {children}
    </button>
  )
}
export function RepoGlyph() {
  return (
    <span className="tile">
      <GitFork />
    </span>
  )
}
export function Wordmark() {
  return <span className="studioWordmark">OpenKey</span>
}
