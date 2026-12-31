import { useEffect, useRef, useState } from 'react'

// The renderer normally gets the viewport bounds from the native window tree.
// With Accessibility off, locate a single Studio reference frame inside the
// window locally. This runs only on setup or layout changes, never per frame.
async function locate(video, bounds, tool, model) {
  const result = await tool('screen_capture', { datamodel_type: model, capture_id: 'OpenKeyLayout' })
  if (!result.images[0]) throw Error('Cannot locate the Studio viewport. Show the 3D scene and retry.')
  const reference = new Image()
  reference.src = result.images[0]
  await reference.decode()
  const scale = Math.min(1, 1280 / bounds.width)
  const sample = (element, size) => {
    const width = Math.round(size.width * scale)
    const height = Math.round(size.height * scale)
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d', { willReadFrequently: true })
    context.drawImage(element, 0, 0, width, height)
    return { width, height, data: context.getImageData(0, 0, width, height).data }
  }
  const window = sample(video, bounds)
  const scene = sample(reference, bounds.size)
  const maxX = window.width - scene.width
  const maxY = window.height - scene.height
  let best = { score: Infinity, x: 0, y: 0 }
  function search(left, top, right, bottom, step) {
    const stride = Math.max(2, Math.floor(Math.min(scene.height, scene.width) / (step > 1 ? 16 : 42)))
    const samples = []
    for (let y = 2; y < scene.height - 2; y += stride) {
      for (let x = 2; x < scene.width - 2; x += stride) {
        const i = (y * scene.width + x) * 4
        samples.push((y * window.width + x) * 4, scene.data[i], scene.data[i + 1], scene.data[i + 2])
      }
    }
    best.score = Infinity
    for (let y = Math.max(0, top); y <= Math.min(maxY, bottom); y += step) {
      for (let x = Math.max(0, left); x <= Math.min(maxX, right); x += step) {
        let error = 0
        const offset = (y * window.width + x) * 4
        for (let i = 0; i < samples.length; i += 4) {
          const j = offset + samples[i]
          error += Math.min(
            150,
            Math.abs(samples[i + 1] - window.data[j]) +
              Math.abs(samples[i + 2] - window.data[j + 1]) +
              Math.abs(samples[i + 3] - window.data[j + 2])
          )
          if (error >= best.score) break
        }
        if (error < best.score) best = { x, y, score: error }
      }
    }
    return best.score / (samples.length / 4)
  }
  search(0, 0, maxX, maxY, 6)
  if (search(best.x - 7, best.y - 7, best.x + 7, best.y + 7, 1) > 65)
    throw Error('Show the 3D scene in Roblox Studio and retry video.')
  return { x: Math.round(best.x / scale), y: Math.round(best.y / scale) }
}

export function useStudioVideo({ enabled, model, stream, tool, tick }) {
  const video = useRef()
  const [region, set] = useState()
  const [problem, fail] = useState('')
  const [visible, display] = useState(!document.hidden)
  useEffect(() => {
    const change = () =>
      display(!document.hidden && !document.documentElement.hasAttribute('data-screen-locked'))
    change()
    document.addEventListener('visibilitychange', change)
    document.addEventListener('studio:lockchange', change)
    return () => {
      document.removeEventListener('visibilitychange', change)
      document.removeEventListener('studio:lockchange', change)
    }
  }, [])
  useEffect(() => {
    set(null)
    fail('')
    if (!enabled || !visible) return
    const node = video.current
    let alive = true
    let media
    let last
    let refresh
    let checking = false
    function release() {
      alive = false
      clearTimeout(refresh)
      window.removeEventListener('focus', verify)
      node.removeEventListener('resize', verify)
      for (const track of media?.getTracks() || []) track.stop()
      if (node.srcObject === media) node.srcObject = null
    }
    function fallback(error) {
      if (!alive) return
      release()
      set(null)
      fail(error.message || 'Could not start the Studio video.')
    }
    async function update(info) {
      if (!alive) return
      if (last && last.window !== info.window) throw Error('Roblox Studio changed windows. Restart video.')
      if (info.size.width > info.width || info.size.height > info.height)
        throw Error('Show the Studio viewport and retry.')
      if (last && JSON.stringify(last) === JSON.stringify(info)) return
      const crop = info.crop || (await locate(node, info, tool, model))
      if (!alive) return
      last = info
      set({ ...info, crop, model })
    }
    // Studio can briefly report the previous model while Play starts or
    // stops. Keep the current window live until Studio confirms the switch.
    async function inspect(action) {
      for (let attempt = 0; alive; attempt++) {
        const info = await stream(action, model)
        if (!info.changing) return info
        if (attempt === 12) throw Error('Roblox is still changing modes. Retry video in a moment.')
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
    }
    async function verify() {
      if (!alive || checking) return
      clearTimeout(refresh)
      checking = true
      try {
        await update(await inspect('region'))
      } catch (error) {
        fallback(error)
      } finally {
        checking = false
        if (alive) refresh = setTimeout(verify, 5000)
      }
    }
    async function start() {
      const info = await inspect('video')
      if (!alive) return
      media = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 60, max: 60 },
          width: { ideal: 2560, max: 2560 },
          height: { ideal: 1600, max: 1600 },
        },
        audio: false,
      })
      if (!alive) return release()
      const [track] = media.getVideoTracks()
      if (track.getSettings().displaySurface !== 'window')
        throw Error('Only Roblox Studio window video is supported.')
      track.onended = () => fallback(Error('Studio video stopped. Show the place and retry.'))
      node.srcObject = media
      refresh = setTimeout(
        () => fallback(Error('Studio video timed out. Show the 3D viewport and retry.')),
        6000
      )
      await node.play()
      if (!alive) return
      clearTimeout(refresh)
      await update(info)
      if (!alive) return
      node.addEventListener('resize', verify)
      window.addEventListener('focus', verify)
      refresh = setTimeout(verify, 5000)
    }
    start().catch(fallback)
    return release
  }, [enabled, visible, model, tick])
  return { video, region: region?.model === model ? region : null, problem, visible }
}

export function VideoRate({ video }) {
  const [rate, show] = useState()
  useEffect(() => {
    const node = video.current
    let count = 0,
      last = performance.now(),
      handle
    function frame(time) {
      count++
      const elapsed = time - last
      if (elapsed >= 1000) {
        show(Math.round((count * 1000) / elapsed))
        count = 0
        last = time
      }
      handle = node.requestVideoFrameCallback(frame)
    }
    handle = node.requestVideoFrameCallback(frame)
    return () => node.cancelVideoFrameCallback(handle)
  }, [video])
  return <small>Live{rate != null ? ' · ' + rate + ' fps' : ''}</small>
}

export function videoStyle(region) {
  if (!region) return { visibility: 'hidden' }
  const { width, height, size, crop } = region
  return {
    width: (100 * width) / size.width + '%',
    height: (100 * height) / size.height + '%',
    left: (-100 * crop.x) / size.width + '%',
    top: (-100 * crop.y) / size.height + '%',
  }
}
