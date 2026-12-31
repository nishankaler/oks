import { Check, Mic, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { call, Icon, Spinner } from './ui'
import { shortcutLabel, shortcuts } from './studio'
import './dictation.css'

// Grant microphone access only while opening the stream. Closing a chat, including
// while macOS is asking for access, discards its recording and any late result.
export function useRecording(transcribe, insert, fail) {
  const current = useRef()
  const [phase, set] = useState('')
  function stop() {
    const recorder = current.current?.recorder
    if (recorder?.state === 'recording') recorder.stop()
    recorder?.stream.getTracks().forEach((track) => track.stop())
  }
  function cancel() {
    stop()
    current.current = null
    set('')
  }
  useEffect(() => {
    const lock = () => {
      if (document.documentElement.hasAttribute('data-screen-locked')) cancel()
    }
    document.addEventListener('studio:lockchange', lock)
    return () => {
      document.removeEventListener('studio:lockchange', lock)
      cancel()
    }
  }, [])
  async function capture() {
    if (current.current || document.documentElement.hasAttribute('data-screen-locked')) return
    const take = {}
    current.current = take
    set('Starting')
    try {
      const stream = await call('microphone', true)
        .then(() => current.current === take && navigator.mediaDevices.getUserMedia({ audio: true }))
        .finally(() => call('microphone', false))
      if (!stream) return
      if (current.current !== take) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      const blob = await new Promise((resolve, reject) => {
        const chunks = []
        const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' })
        take.recorder = recorder
        recorder.ondataavailable = (e) => chunks.push(e.data)
        recorder.onerror = () => reject(Error('Could not record audio. Check your microphone.'))
        recorder.start()
        set('Recording')
        const limit = setTimeout(stop, 180000)
        recorder.onstop = () => {
          clearTimeout(limit)
          resolve(new Blob(chunks))
        }
      }).finally(() => stream.getTracks().forEach((track) => track.stop()))
      if (current.current !== take) return
      set('Transcribing')
      const result = await transcribe(await blob.arrayBuffer())
      if (current.current === take) insert(result)
    } catch (error) {
      if (current.current === take) fail(error)
    } finally {
      if (current.current === take) cancel()
    }
  }
  return { phase, capture, stop, cancel, stream: current.current?.recorder?.stream }
}

async function localTranscript(audio) {
  const decoder = new OfflineAudioContext(1, 1, 16000)
  const decoded = await decoder.decodeAudioData(audio)
  const samples = Int16Array.from(decoded.getChannelData(0), (value) =>
    Math.round(Math.min(1, Math.max(-1, value)) * 32767)
  )
  return call('transcribeLocal', samples)
}

function Levels({ stream }) {
  const canvas = useRef()
  const [elapsed, tick] = useState(0)
  useEffect(() => {
    const clock = setInterval(() => tick((time) => time + 1), 1000)
    const ctx = new AudioContext()
    const analyzer = ctx.createAnalyser()
    analyzer.fftSize = 1024
    ctx.createMediaStreamSource(stream).connect(analyzer)
    const samples = new Float32Array(analyzer.fftSize)
    const chart = canvas.current.getContext('2d')
    chart.fillStyle = getComputedStyle(canvas.current).color
    const meter = setInterval(() => {
      analyzer.getFloatTimeDomainData(samples)
      const level = Math.sqrt(samples.reduce((sum, n) => sum + n * n, 0) / samples.length)
      const h = Math.max(4, Math.min(32, level * 260))
      chart.clearRect(0, 0, 8, 36)
      chart.drawImage(chart.canvas, -8, 0)
      chart.clearRect(136, 0, 8, 36)
      chart.fillRect(138, 18 - h / 2, 4, h)
    }, 65)
    return () => {
      clearInterval(meter)
      clearInterval(clock)
      ctx.close()
    }
  }, [stream])
  return (
    <>
      <canvas width="144" height="36" aria-hidden="true" ref={canvas} />
      <time>
        {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
      </time>
    </>
  )
}

export function Dictation({ textarea, setDraft, notice, shortcut = shortcuts.dictation, stopReading }) {
  const recording = useRecording(
    localTranscript,
    (text) => {
      const input = textarea.current
      if (!input) return
      const before = input.value.slice(0, input.selectionStart)
      const after = input.value.slice(input.selectionEnd)
      const head = before + (/\S$/.test(before) ? ' ' : '') + text
      setDraft(head + (/^\S/.test(after) ? ' ' : '') + after)
      requestAnimationFrame(() => {
        input.focus()
        input.setSelectionRange(head.length, head.length)
      })
    },
    (error) => notice(error.message, true)
  )
  const active = recording.phase === 'Recording'
  function toggle() {
    if (active) return recording.stop()
    if (recording.phase) return
    stopReading()
    textarea.current?.focus()
    recording.capture()
  }
  useEffect(() => {
    const onKey = (event) => {
      if (!recording.phase || event.isComposing) return
      if (event.key === 'Enter' && event.target === textarea.current && !event.shiftKey) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (active && !event.repeat) recording.stop()
        return
      }
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      recording.cancel()
    }
    window.addEventListener('toggleDictation', toggle)
    if (recording.phase) window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('toggleDictation', toggle)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [recording.phase])
  if (!recording.phase)
    return (
      <button
        type="button"
        className="icon dictate"
        aria-label="Dictate"
        aria-keyshortcuts={shortcut.replace('Ctrl', 'Control').replace('Key', '')}
        title={'Dictate (' + shortcutLabel(shortcut) + ')'}
        onClick={toggle}
      >
        <Mic />
      </button>
    )
  return (
    <div className="row voiceDraft" aria-label="Dictation" role="group">
      <Icon title="Cancel dictation" onClick={recording.cancel}>
        <X />
      </Icon>
      {active ? (
        <>
          <Levels stream={recording.stream} />
          <Icon title="Insert dictation" onClick={recording.stop}>
            <Check />
          </Icon>
        </>
      ) : (
        <span className="row" role="status">
          <Spinner />
          {recording.phase}…
        </span>
      )}
    </div>
  )
}
