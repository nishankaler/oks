import { useLayoutEffect, useRef, useState } from 'react'
import { call } from './ui'

const modes = {
  balanced: { threshold: 0.75, delay: 50, pause: 420, pausedThreshold: 0.08 },
  aggressive: { threshold: 0.5, delay: 0, pause: 260, pausedThreshold: 0.06 },
}

// Only edits in the live composer can trigger a request. Loading a saved draft,
// recalling history or switching models must never submit the existing text.
export function usePreemptive(setting, draft, options) {
  const mode = modes[setting]
  const [early, setEarly] = useState(false)
  const worker = useRef()
  const edit = useRef()
  const revision = useRef(0)
  useLayoutEffect(() => {
    if (!mode) return
    let disposed = false
    call('preemptive', 'configure', setting)
      .then((enabled) => {
        if (disposed || !enabled) return
        const reader = new Worker('prompter.js')
        worker.current = reader
        reader.onerror = () => {
          reader.terminate()
          worker.current = null
        }
      })
      .catch(() => {})
    return () => {
      disposed = true
      worker.current?.terminate()
      worker.current = null
      call('preemptive', 'configure', 'off').catch(() => {})
    }
  }, [mode])

  useLayoutEffect(() => {
    const reader = worker.current
    const input = edit.current
    edit.current = null
    if (!reader) return
    if (!options || !input || input.text !== draft || !/^[^/!\s]/.test(draft)) {
      reader.postMessage({ reset: true })
      return
    }
    const id = ++revision.current
    let timer,
      started = false
    const cancel = () => {
      clearTimeout(timer)
      reader.onmessage = null
      if (started) {
        setEarly(false)
        call('preemptive', 'cancel').catch(() => {})
      }
      started = false
    }
    reader.onmessage = ({ data }) => {
      if (data.id !== id || input.selectionStart !== draft.length || /\s$/.test(draft)) return
      // Requests without a question mark often peak during a pause. Only
      // use the lower threshold for multi-word drafts after typing stops.
      const confident = data.score >= mode.threshold
      if (!confident && !(data.paused >= mode.pausedThreshold && /\S+\s+\S+\s+\S+/.test(draft))) return
      timer = setTimeout(() => {
        if (
          document.hidden ||
          !document.hasFocus() ||
          document.documentElement.hasAttribute('data-screen-locked')
        )
          return
        started = true
        timer = setTimeout(cancel, 15000)
        call('preemptive', 'start', { ...options, text: draft.trim() })
          .then((active) => {
            if (started && active) setEarly(true)
          })
          .catch(cancel)
      }, confident ? mode.delay : mode.pause)
    }
    reader.postMessage({ ...input, id, pause: mode.pause })
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', cancel)
    document.addEventListener('studio:lockchange', cancel)
    return () => {
      cancel()
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', cancel)
      document.removeEventListener('studio:lockchange', cancel)
    }
  }, [
    mode,
    draft,
    options?.project,
    options?.id,
    options?.model,
    options?.mode,
    options?.plan,
    options?.fast,
    options?.effort,
    options?.progressUpdates,
    options?.autoCompact,
    options?.compactWhen,
  ])

  function scoreEdit(event) {
    if (!worker.current || event.nativeEvent.isComposing) return
    const field = event.currentTarget
    edit.current = {
      text: field.value,
      at: performance.now(),
      source: event.nativeEvent.inputType === 'insertFromPaste' ? 'pasted' : 'typed',
      selectionStart: field.selectionStart,
      selectionEnd: field.selectionEnd,
    }
  }
  return { early, scoreEdit }
}
