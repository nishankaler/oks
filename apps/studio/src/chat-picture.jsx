import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Expand, FileCode2 } from 'lucide-react'
import { call } from './ui'
import './chat-picture.css'

// Illustrations are often a single SVG wrapped in an HTML page. Parse in an
// inert template, never insert that document into Studio or navigate to it.
function pictureSource(file) {
  if (!file || !/\.(?:svg|html?)$/i.test(file.name) || !/<(?:svg|img)\b/i.test(file.text)) return
  const template = document.createElement('template')
  template.innerHTML = file.text
  const doc = template.content
  if (doc.querySelector('script, iframe, object, embed, form, canvas, foreignObject')) return
  const image = doc.querySelector('svg, img')
  if (!image) return
  image.remove()
  if (doc.querySelector('svg, img')) return
  const styles = [...doc.querySelectorAll('style')].map((el) => el.textContent).join('\n')
  for (const el of doc.querySelectorAll('style, title, figcaption')) el.remove()
  // A document with prose and a logo is still a document.
  if (doc.textContent.trim()) return
  if (image.localName === 'img') {
    const src = image.getAttribute('src')
    return /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(src) ? src : undefined
  }
  // Retain a simple backdrop without importing page styles or external resources.
  const color = styles.match(/\bbody\s*\{[^}]*?\bbackground(?:-color)?\s*:\s*([^;}]+)/i)?.[1]
  if (color && CSS.supports('color', color)) image.style.backgroundColor = color
  const svg = new XMLSerializer().serializeToString(image)
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.toWellFormed())
}

export function usePicture(file) {
  return useMemo(() => pictureSource(file), [file])
}

function Thumbnail({ src, label, open, fallback }) {
  const [failed, fail] = useState(false)
  const [ratio, setRatio] = useState(1)
  if (!src || failed) return fallback
  return (
    <button
      className="chatPicture"
      style={{ '--ratio': ratio }}
      onClick={open}
      aria-label={'View image · ' + label}
    >
      <img
        src={src}
        alt={label}
        onLoad={({ currentTarget: img }) => setRatio(img.naturalWidth / img.naturalHeight || 1)}
        onError={() => fail(true)}
      />
      <Expand aria-hidden="true" />
    </button>
  )
}

export function ArtifactResult({ item, command }) {
  const { title, files } = item.artifact
  const src = usePicture(files[0])
  const open = () => command('artifacts', item.id)
  return (
    <Thumbnail
      src={src}
      label={title}
      open={open}
      fallback={
        <button className="button artifactFile" onClick={open}>
          <FileCode2 />
          <span className="grow">{title}</span>
          <span>
            {files.length} {files.length === 1 ? 'file' : 'files'}
          </span>
        </button>
      }
    />
  )
}

export function GeneratedMedia({ name, command }) {
  const [src, load] = useState(null)
  const host = useRef(null)
  useEffect(() => {
    if (!/\.(png|jpg|webp)$/i.test(name)) return
    // Don't read every full-size file in the gallery when reopening a long chat.
    let active = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      call('mediaRead', name).then(
        (url) => active && load(url),
        () => {}
      )
    })
    observer.observe(host.current)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [name])
  const open = () => command('gallery', name)
  return (
    <div ref={host}>
      <Thumbnail
        src={src}
        label="Generated image"
        open={open}
        fallback={
          <button className="button" onClick={open}>
            View generated media
          </button>
        }
      />
    </div>
  )
}

export function PictureViewer({ src, title, notice, showSource }) {
  const photo = useRef(null)
  const [ready, setReady] = useState(false)
  const [failed, fail] = useState(false)
  function download() {
    try {
      const img = photo.current
      const canvas = document.createElement('canvas')
      const longest = Math.max(img.naturalWidth, img.naturalHeight)
      const scale = src.startsWith('data:image/svg+xml') ? 2048 / longest : Math.min(1, 4096 / longest)
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
      canvas.toBlob((blob) => {
        if (!blob) return notice('Could not save this picture.')
        const link = document.createElement('a')
        link.download = (title.replace(/[\\/:]/g, '-').slice(0, 80) || 'Image') + '.png'
        link.href = URL.createObjectURL(blob)
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      })
    } catch {
      notice('Could not save this picture.')
    }
  }
  return (
    <div className="pictureViewer">
      {failed ? (
        <p>Image preview unavailable. You can still save the original file.</p>
      ) : (
        <img ref={photo} src={src} alt={title} onLoad={() => setReady(true)} onError={() => fail(true)} />
      )}
      <div className="row">
        <button className="button" onClick={showSource}>
          <FileCode2 /> Show source
        </button>
        <button className="button primary" disabled={!ready} onClick={download}>
          <Download /> Save PNG
        </button>
      </div>
    </div>
  )
}
