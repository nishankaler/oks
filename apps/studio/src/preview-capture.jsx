import { useState, useRef, useEffect } from 'react'
import { Video, Square, Camera } from 'lucide-react'
import { Icon, call } from './ui'

// Only the isolated preview supplies pixels. Never acquire a screen or microphone stream.
export function Capture({ project, id, hidden, notice, disabled }) {
  const current = useRef(null)
  const [seconds, show] = useState(null)
  const [saving, setSaving] = useState(false)
  const frame = () => call('previewPane', project, 'frame', { key: id })
  const save = async (bytes, movie) => {
    setSaving(true)
    try {
      if (await call('savePreviewCapture', bytes, movie))
        notice(movie ? 'Saved preview recording.' : 'Saved preview image.')
    } catch (e) {
      notice(e.message, true)
    } finally {
      setSaving(false)
    }
  }
  async function screenshot() {
    try {
      const image = await call('previewPane', project, 'frame', { key: id, png: true })
      if (image?.length) await save(image, false)
    } catch (e) {
      notice(e.message, true)
    }
  }
  function stop() {
    const job = current.current
    if (!job) return
    current.current = null
    clearTimeout(job.timer)
    clearInterval(job.clock)
    show(null)
    if (job.recorder && job.recorder.state !== 'inactive') job.recorder.stop()
    for (const track of job.stream?.getTracks() || []) track.stop()
  }
  useEffect(() => {
    if (hidden) stop()
    return () => stop()
  }, [hidden, id])
  function record() {
    if (current.current) return stop()
    if (!MediaRecorder.isTypeSupported('video/webm;codecs=vp8')) return notice('Video capture unavailable.')
    const job = { started: performance.now() }
    current.current = job
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { alpha: false })
    show(0)
    const chunks = []
    let total = 0
    job.clock = setInterval(() => {
      const n = Math.floor((performance.now() - job.started) / 1000)
      if (n >= 60) stop()
      else show(n)
    }, 500)
    async function tick() {
      const started = performance.now()
      try {
        const bytes = await frame()
        if (current.current !== job) return
        if (!bytes?.length) return stop()
        const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
        try {
          if (current.current !== job) return
          if (!job.recorder) {
            canvas.width = 2 * Math.ceil(image.width / 2)
            canvas.height = 2 * Math.ceil(image.height / 2)
            job.stream = canvas.captureStream(15)
            job.recorder = new MediaRecorder(job.stream, {
              mimeType: 'video/webm;codecs=vp8',
              videoBitsPerSecond: 3500000,
            })
            job.recorder.ondataavailable = ({ data }) => {
              if (!data.size) return
              total += data.size
              chunks.push(data)
              if (total >= 36000000 && current.current === job) stop()
            }
            job.recorder.onstop = async () => {
              if (total) await save(new Uint8Array(await new Blob(chunks).arrayBuffer()), true)
              else notice('Preview recording was empty.')
            }
            job.recorder.onerror = () => {
              if (current.current === job) stop()
              notice('Could not encode the preview.')
            }
            job.recorder.start(1000)
          }
          const scale = Math.min(canvas.width / image.width, canvas.height / image.height)
          const w = image.width * scale,
            h = image.height * scale
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          ctx.drawImage(image, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h)
        } finally {
          image.close()
        }
        job.timer = setTimeout(tick, Math.max(0, 1000 / 15 - (performance.now() - started)))
      } catch (e) {
        if (current.current === job) {
          stop()
          notice(e.message, true)
        }
      }
    }
    tick()
  }
  return (
    <>
      <Icon
        title="Save preview image"
        disabled={saving || disabled || seconds !== null}
        onClick={screenshot}
      >
        <Camera />
      </Icon>
      {seconds !== null ? (
        <button onClick={stop} className="stopCapture" title="Stop and save recording">
          <Square fill="currentColor" />
          0:{String(seconds).padStart(2, '0')}
        </button>
      ) : (
        <Icon
          title="Record preview · Up to 60 seconds without sound"
          disabled={disabled || saving}
          onClick={record}
        >
          <Video />
        </Icon>
      )}
    </>
  )
}
