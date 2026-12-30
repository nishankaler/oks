import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { call } from './ui'

const key = 'studio.localCompletion'

export function useLocalCompletion({ area, project, draft, start, end, blocked, fail }) {
  const [state, setState] = useState('')
  const [enabled, enable] = useState(() => localStorage.getItem(key) === 'on')
  const [suggestion, suggest] = useState('')
  const [loading, load] = useState(false)
  const edited = useRef(false)
  const installing = useRef(false)
  const active = enabled && state === 'ready'
  useEffect(() => {
    call('localCode', 'status')
      .then(setState)
      .catch(() => {})
    const sync = (e) => {
      if (e.key === key) {
        enable(e.newValue === 'on')
        call('localCode', 'status')
          .then(setState)
          .catch(() => {})
      }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  useEffect(() => {
    if (active) call('localCode', 'warm').catch(() => {})
  }, [active])
  useEffect(() => {
    if (state !== 'downloading' || installing.current) return
    const timer = setInterval(
      () =>
        call('localCode', 'status')
          .then(setState)
          .catch(() => {}),
      1000
    )
    return () => clearInterval(timer)
  }, [state])

  async function toggle() {
    try {
      if (state === 'downloading') return await call('localCode', 'cancelDownload')
      if (state === 'missing') {
        installing.current = true
        setState('downloading')
        const status = await call('localCode', 'download')
        setState(status)
        if (status !== 'ready') return
      }
      enable(!active)
      localStorage.setItem(key, active ? 'off' : 'on')
      if (active) await call('localCode', 'stop')
      area.current?.focus()
    } catch (error) {
      setState(await call('localCode', 'status'))
      fail(error.message)
    } finally {
      installing.current = false
    }
  }

  useLayoutEffect(() => {
    const typed = edited.current
    edited.current = false
    suggest('')
    load(false)
    const box = area.current
    if (!active || blocked || !typed || start !== end || !start || document.activeElement !== box) return
    // Only display ghost text at line ends, without obscuring existing code.
    if (start < draft.length && draft[start] !== '\n') return
    const before = draft.slice(Math.max(0, start - 1000), start)
    if (!before.trim()) return
    let cancelled = false
    const timer = setTimeout(async () => {
      load(true)
      try {
        const text = await call('localCode', 'complete', {
          project,
          before,
          after: draft.slice(start, start + 400),
        })
        if (
          !cancelled &&
          document.activeElement === box &&
          box.selectionStart === start &&
          box.value === draft
        )
          suggest(text)
      } catch (error) {
        if (!cancelled) fail(error.message)
      } finally {
        if (!cancelled) load(false)
      }
    }, 200)
    const cancel = () => {
      if (cancelled) return
      cancelled = true
      clearTimeout(timer)
      load(false)
      suggest('')
      call('localCode', 'cancel').catch(() => {})
    }
    box.addEventListener('blur', cancel)
    box.addEventListener('compositionstart', cancel)
    return () => {
      box.removeEventListener('blur', cancel)
      box.removeEventListener('compositionstart', cancel)
      cancel()
    }
  }, [draft, start, end, blocked, active, project])

  const button = state && state !== 'unavailable' && (
    <button
      className="assistTrigger"
      type="button"
      aria-pressed={active}
      onClick={toggle}
      title={
        state === 'downloading'
          ? 'Cancel download'
          : active
            ? 'Turn off local autocomplete'
            : 'Complete code on this Mac with Qwen2.5-Coder'
      }
    >
      {state === 'missing'
        ? 'Local AI · 531 MB'
        : state === 'downloading'
          ? 'Cancel download'
          : active
            ? 'Local AI on'
            : 'Local AI off'}
    </button>
  )
  return { edited, suggestion, loading, button, dismiss: () => suggest('') }
}

export function GhostText({ area, line, prefix, tabSize, text }) {
  const layer = useRef()
  useLayoutEffect(() => {
    const box = area.current
    const update = () => {
      layer.current.style.transform = 'translate(' + -box.scrollLeft + 'px,' + -box.scrollTop + 'px)'
    }
    update()
    box.addEventListener('scroll', update)
    return () => box.removeEventListener('scroll', update)
  }, [area])
  return (
    <div className="editGhost" aria-hidden="true">
      <div
        className="editRuns"
        ref={layer}
        style={{ tabSize, position: 'absolute', top: 'calc(' + (line - 1) + ' * var(--edit-row))' }}
      >
        <span style={{ visibility: 'hidden' }}>{prefix}</span>
        {text}
      </div>
    </div>
  )
}
