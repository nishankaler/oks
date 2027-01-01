import { useLayoutEffect, useRef, useState } from 'react'
import { call } from './ui'
import { draftLimit, shortEditLimit, warmRequest } from '../main/shared/preload.cjs'

const modes = {
  balanced: { threshold: 0.75, delay: 50, pause: 420, pausedThreshold: 0.08 },
  aggressive: { threshold: 0.5, delay: 0, pause: 260, pausedThreshold: 0.06 },
}

// Only edits in the live composer can trigger a request. Loading a saved draft,
// recalling history or switching models must never submit the existing text.
export function usePreemptive(setting, draft, options, earlyCloud) {
  const mode = modes[setting]
  const [early, setEarly] = useState(false)
  const worker = useRef()
  const edit = useRef()
  const revision = useRef(0)
  const attachmentKey = JSON.stringify([
    options?.refs || [],
    !!options?.hasImages,
    options?.tags || [],
  ])

  useLayoutEffect(() => {
    if (!options) return
    let disposed = false
    let timer
    const schedule = () => {
      const now = new Date()
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      timer = setTimeout(() => {
        setEarly(false)
        call('preemptive', 'cancel').catch(() => {})
        if (!disposed) schedule()
      }, Math.max(1, midnight.getTime() - now.getTime() + 25))
    }
    schedule()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [options?.id, options?.project])

  useLayoutEffect(() => {
    if (!mode) return
    let disposed = false
    call('preemptive', 'configure', setting, earlyCloud)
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
  }, [mode, earlyCloud])

  // Local, project-scoped search follows the current text, independent of the
  // speculative request. Focus never starts a provider call.
  useLayoutEffect(() => {
    if (!options?.preload) return
    return () => {
      call('preemptive', 'discard', { project: options.project, model: options.model }).catch(() => {})
    }
  }, [options?.preload, options?.project, options?.model, options?.id])

  useLayoutEffect(() => {
    if (!options?.preload) return
    const prepare = () => {
      if (document.documentElement.hasAttribute('data-screen-locked')) return
      const text = draft.trim()
      call('preemptive', 'prepare', {
        id: options.id,
        project: options.project,
        model: options.model,
        mode: options.mode,
        refs: options.refs,
        tags: options.tags,
        text: text.length <= draftLimit && !/^[!/]/.test(text) ? text : '',
      }).catch(() => {})
    }
    prepare()
    window.addEventListener('focus', prepare)
    document.addEventListener('studio:lockchange', prepare)
    return () => {
      window.removeEventListener('focus', prepare)
      document.removeEventListener('studio:lockchange', prepare)
    }
  }, [
    draft,
    options?.preload,
    options?.project,
    options?.model,
    options?.id,
    options?.mode,
    attachmentKey,
  ])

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
      // Very short greetings and arithmetic can score low even after a pause.
      // Keep the normal confidence thresholds for open-ended fragments.
      const confident = data.score >= mode.threshold
      const paused = data.paused >= mode.pausedThreshold && /\S+\s+\S+\s+\S+/.test(draft)
      const simple =
        setting === 'aggressive' &&
        /^(?:hi|hello|hey|thanks|thank you|say hi|\d+(?:\.\d+)? *[+*/×÷-] *\d+(?:\.\d+)?)[!?.]?$/i.test(
          draft
        )
      if (!confident && !paused && !simple) return
      timer = setTimeout(
        () => {
          if (
            document.hidden ||
            !document.hasFocus() ||
            document.documentElement.hasAttribute('data-screen-locked')
          )
            return
          if (!earlyCloud) {
            // Only the warmup hint crosses IPC. The draft and score stay local.
            call(...warmRequest(options)).catch(() => {})
            return
          }
          started = true
          timer = setTimeout(cancel, 15000)
          call('preemptive', 'start', { ...options, text: draft.trim() })
            .then((startedAt) => {
              if (started && startedAt) setEarly(startedAt)
            })
            .catch(cancel)
        },
        // A punctuation mark inside a long, still-growing draft is a poor
        // reason to spend a model call. Enter always bypasses this timer.
        confident && !(options.preload && (options.mode === 'edit' || draft.length > 400))
          ? mode.delay
          : mode.pause
      )
    }
    // A pause in a project edit can cost an entire discarded call.
    // Keep searching while typing and let Send commit the final wording.
    const longEdit = draft.length > shortEditLimit || /[\r\n]/.test(draft)
    if (options.localOnly || longEdit) reader.postMessage({ reset: true })
    else reader.postMessage({ ...input, id, pause: mode.pause })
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
    earlyCloud,
    draft,
    options?.localOnly,
    attachmentKey,
    options?.preload,
    options?.project,
    options?.id,
    options?.botId,
    options?.model,
    options?.mode,
    options?.accessToken,
    options?.limitless,
    options?.autoEdit,
    options?.ultrafast,
    options?.limitlessHandoff,
    options?.reasoningSummary,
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
    return !earlyCloud && options && !options.localOnly &&
      field.value.length <= shortEditLimit && !/[\r\n]/.test(field.value)
  }
  return { early, scoreEdit }
}
