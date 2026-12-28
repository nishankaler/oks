import { useEffect, useRef, useState } from 'react'
import { Pencil, MoveUpRight, Square, Crop, Undo2, Redo2, RectangleHorizontal } from 'lucide-react'
import { Icon, Modal } from './ui'
import { imageUrl } from './chat-tools'
import './markup.css'

const tools = { Arrow: MoveUpRight, Pen: Pencil, Box: Square, Cover: RectangleHorizontal, Crop }
const colors = { Coral: '#ff493d', Gold: '#ffb900', Blue: '#007aff', White: '#ffffff', Black: '#171717' }
function draw(ctx, mark, width) {
  const { points, tool, color } = mark
  const [x, y] = points[0],
    [u, v] = points.at(-1)
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineJoin = ctx.lineCap = 'round'
  ctx.lineWidth = width
  ctx.beginPath()
  if (tool === 'Cover') {
    ctx.fillStyle = colors.Black
    ctx.fillRect(
      Math.floor(Math.min(x, u)),
      Math.floor(Math.min(y, v)),
      Math.ceil(Math.abs(u - x)) + 1,
      Math.ceil(Math.abs(v - y)) + 1
    )
  } else if (tool === 'Crop') {
    ctx.strokeStyle = 'white'
    ctx.setLineDash([width * 2, width])
    ctx.strokeRect(x, y, u - x, v - y)
  } else if (tool === 'Box') ctx.strokeRect(x, y, u - x, v - y)
  else {
    ctx.moveTo(x, y)
    if (tool === 'Pen') {
      for (const [a, b] of points) ctx.lineTo(a, b)
    } else {
      const theta = Math.atan2(v - y, u - x),
        l = Math.min(Math.hypot(v - y, u - x) * 0.45, width * 5)
      ctx.lineTo(u, v)
      for (const d of [-0.53, 0.53]) {
        ctx.moveTo(u, v)
        ctx.lineTo(u - l * Math.cos(theta + d), v - l * Math.sin(theta + d))
      }
    }
    ctx.stroke()
  }
  ctx.restore()
}
export function Markup({ image, close, save, adding }) {
  const canvas = useRef(),
    source = useRef(),
    stroke = useRef(),
    area = useRef()
  const [ready, loaded] = useState(false),
    [error, fail] = useState('')
  const [tool, choose] = useState('Arrow'),
    [color, pick] = useState(colors.Coral)
  const [history, update] = useState([]),
    [index, move] = useState(0)
  function paint() {
    const el = canvas.current,
      img = source.current
    if (!img || !el) return
    const steps = history.slice(0, index)
    const [x, y, w, h] = (area.current = steps.findLast((s) => s.crop)?.crop || [
      0,
      0,
      img.width,
      img.height,
    ])
    if (el.width !== w || el.height !== h) {
      el.width = w
      el.height = h
    }
    const ctx = el.getContext('2d')
    ctx.clearRect(0, 0, w, h)
    ctx.save()
    ctx.translate(-x, -y)
    ctx.drawImage(img, 0, 0)
    for (const mark of steps) if (!mark.crop) draw(ctx, mark, mark.width)
    if (stroke.current) draw(ctx, stroke.current, stroke.current.width)
    ctx.restore()
  }
  useEffect(() => {
    let mounted = true
    const img = new Image()
    img.onload = () => {
      if (!mounted) return
      if (img.width * img.height > 32000000 || Math.max(img.width, img.height) > 16384)
        return fail('This image is too large to edit. Choose a smaller image.')
      source.current = img
      loaded(true)
    }
    img.onerror = () => mounted && fail('Could not open this image.')
    img.src = imageUrl(image)
    return () => {
      mounted = false
    }
  }, [image])
  useEffect(() => {
    if (ready) paint()
  }, [ready, history, index])
  function point(e) {
    const r = canvas.current.getBoundingClientRect(),
      [x, y, w, h] = area.current
    return [
      x + w * Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y + h * Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    ]
  }
  function start(e) {
    if (!ready || stroke.current || e.button !== 0) return
    fail('')
    e.currentTarget.setPointerCapture(e.pointerId)
    stroke.current = {
      tool,
      color,
      points: [point(e)],
      width: Math.max(2, (3.6 * canvas.current.width) / canvas.current.clientWidth),
      id: e.pointerId,
    }
  }
  function drag(e) {
    const mark = stroke.current
    if (!mark || mark.id !== e.pointerId) return
    if (mark.tool === 'Pen') mark.points.push(point(e))
    else mark.points[1] = point(e)
    paint()
  }
  function end(e) {
    const mark = stroke.current
    if (!mark || mark.id !== e.pointerId) return
    stroke.current = null
    if (e.type === 'pointercancel') return paint()
    const [x, y] = mark.points[0],
      [u, v] = point(e)
    if (Math.hypot(u - x, v - y) < 2) return paint()
    mark.points.push([u, v])
    if (tool === 'Crop') {
      if (Math.abs(x - u) < 4 || Math.abs(y - v) < 4) return paint()
      mark.crop = [
        Math.floor(Math.min(x, u)),
        Math.floor(Math.min(y, v)),
        Math.floor(Math.abs(x - u)),
        Math.floor(Math.abs(y - v)),
      ]
      choose('Arrow')
    }
    update([...history.slice(0, index), mark])
    move(index + 1)
  }
  function apply() {
    try {
      if (!index && image.data.length <= 8 * 1024 * 1024) return save(image)
      let mimeType = 'image/png'
      let data = canvas.current.toDataURL(mimeType).split(',')[1]
      if (data?.length > 8 * 1024 * 1024) {
        mimeType = 'image/webp'
        data = canvas.current.toDataURL(mimeType, 0.93).split(',')[1]
      }
      if (!data) throw Error('Could not process this image. Crop to a smaller area.')
      save({ mimeType, data })
    } catch (e) {
      fail(e.message)
    }
  }
  return (
    <Modal title={adding ? 'Review Screenshot' : 'Edit Image'} close={close}>
      <div className="markup">
        <div className="row markupBar">
          {Object.entries(tools).map(([name, Symbol]) => (
            <button key={name} title={name} aria-pressed={tool === name} onClick={() => choose(name)}>
              <Symbol />
              {name}
            </button>
          ))}
          <div className="grow" />
          {Object.entries(colors).map(([name, hex]) => (
            <button
              key={name}
              className="swatch"
              disabled={['Cover', 'Crop'].includes(tool)}
              aria-pressed={color === hex}
              title={name}
              style={{ backgroundColor: hex }}
              onClick={() => pick(hex)}
            />
          ))}
          <Icon title="Undo Markup" disabled={!index} onClick={() => move(index - 1)}>
            <Undo2 />
          </Icon>
          <Icon title="Redo Markup" disabled={index === history.length} onClick={() => move(index + 1)}>
            <Redo2 />
          </Icon>
        </div>
        <div className="canvasBox">
          <canvas
            ref={canvas}
            aria-label="Image to annotate"
            onPointerDown={start}
            onPointerMove={drag}
            onPointerUp={end}
            onPointerCancel={end}
          />
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="row footer">
          <small className="grow">
            {tool === 'Crop'
              ? 'Drag to keep an area.'
              : tool === 'Cover'
                ? 'Drag a solid box over private details.'
                : 'Drag on the image to mark it up.'}{' '}
            Changes stay in your draft.
          </small>
          <button className="button" onClick={close}>
            Cancel
          </button>
          <button className="button primary" disabled={!ready} onClick={apply}>
            {adding ? 'Add to Draft' : 'Apply Changes'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
