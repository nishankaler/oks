import { useState, useRef, useEffect } from 'react'
import { call, useLoad, Load, Modal } from './ui'
import { Download } from 'lucide-react'
const fmt = (n) => n.toLocaleString()
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
// The exported surface is exactly the preview. Only aggregate counts and a year enter the canvas.
function draw(el, data) {
  const ctx = el.getContext('2d')
  ctx.setTransform(3, 0, 0, 3, 0, 0)
  ctx.fillStyle = '#131717'
  ctx.fillRect(0, 0, 500, 355)
  const type = (text, x, y, size, weight = 500, color = '#f0f6f3', width = 450) => {
    ctx.fillStyle = color
    ctx.font = weight + ' ' + size + 'px -apple-system,system-ui,sans-serif'
    ctx.fillText(text, x, y, width)
  }
  const mint = '#aff2d7',
    muted = '#b6c4bf'
  for (let j = 0; j < 6; j++)
    for (let i = 0; i < 6; i++) {
      const r = Math.hypot(i - 2.5, j - 2.5)
      if (r > 3.2 || r < 1.1) continue
      ctx.fillStyle = mint
      ctx.beginPath()
      ctx.arc(29 + i * 4, 24 + j * 4, 1.59, 0, Math.PI * 2)
      ctx.fill()
    }
  type('OpenKey Studio', 60, 39, 15, 600)
  type('YEAR IN REVIEW   /   ' + data.year, 324, 38, 12, 600, muted, 150)
  type(fmt(data.turns), 25, 109, 58, 600, mint, 280)
  type(data.turns === 1 ? 'turn in Studio' : 'turns in Studio', 28, 134, 16, 500)
  type(fmt(data.days), 327, 105, 39, 600)
  type(data.days === 1 ? 'active day' : 'active days', 328, 131, 15, 500, muted)
  const max = Math.max(...data.months, 1)
  data.months.forEach((value, i) => {
    const x = 29 + i * 38
    for (let j = 0; j < 10; j++) {
      ctx.fillStyle = j < Math.ceil((10 * value) / max) ? mint : '#293433'
      for (let k = 0; k < 4; k++) {
        ctx.beginPath()
        ctx.arc(x + k * 7, 232 - j * 8, 2.5, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    type(months[i], x - 1, 254, 11, 500, muted)
  })
  ctx.fillStyle = '#343e3b'
  ctx.fillRect(28, 271, 444, 1)
  ;[
    [data.chats, 'Chats'],
    [data.streak, 'Longest streak · days'],
    [data.tokens, 'Reported tokens'],
  ].forEach(([n, k], i) => {
    const x = [28, 155, 327][i]
    type(fmt(n), x, 310, 23, 550, '#f0f6f3', 143)
    type(k, x, 330, 12, 500, muted)
  })
}
function Card({ data }) {
  const canvas = useRef(null)
  const [info, setInfo] = useState('')
  useEffect(() => {
    if (canvas.current) draw(canvas.current, data)
  }, [data])
  const hour = data.hours.indexOf(Math.max(...data.hours))
  if (!data.turns)
    return (
      <p>
        No saved activity in {data.year}.{data.skipped ? ' Some histories were unavailable.' : ''}
      </p>
    )
  async function save() {
    try {
      const blob = await new Promise((resolve) => canvas.current.toBlob(resolve))
      setInfo(
        (await call('saveRecap', data.year, new Uint8Array(await blob.arrayBuffer())))
          ? 'Saved your recap.'
          : ''
      )
    } catch (e) {
      setInfo(e.message)
    }
  }
  return (
    <>
      <canvas
        ref={canvas}
        className="yearCard"
        style={{ display: 'block', width: '100%', borderRadius: 18, marginTop: 16 }}
        width={1500}
        height={1065}
        role="img"
        aria-label={
          fmt(data.turns) +
          ' turns in ' +
          fmt(data.chats) +
          ' chats across ' +
          data.days +
          ' active days. ' +
          fmt(data.tokens) +
          ' tokens. Longest streak of ' +
          data.streak +
          ' days.'
        }
      />
      <p>
        {data.highlight && (
          <>
            Most used model · <b>{data.highlight}</b>
            <br />
          </>
        )}
        Busiest day ·{' '}
        {new Date(data.busiest + 'T12:00:00').toLocaleDateString(undefined, {
          month: 'long',
          day: 'numeric',
        })}{' '}
        · Peak hour · {new Date(2020, 0, 1, hour).toLocaleTimeString(undefined, { hour: 'numeric' })}
        <br />
        {fmt(data.actions)} recorded tool {data.actions === 1 ? 'action' : 'actions'} ·{' '}
        {fmt(data.months.filter(Boolean).length)} active{' '}
        {data.months.filter(Boolean).length === 1 ? 'month' : 'months'}
      </p>
      <small>
        Includes archived and imported chats with dates on this Mac. The PNG contains only the card above.
        {data.skipped ? ' Skipped ' + data.skipped + ' unavailable chats.' : ''}
      </small>
      <div className="row footer">
        <small role="status" className="grow">
          {info}
        </small>
        <button className="button primary" onClick={save}>
          <Download />
          Save Card
        </button>
      </div>
    </>
  )
}
export function Recap({ close }) {
  const current = new Date().getFullYear()
  const [year, setYear] = useState(current)
  const state = useLoad(() => call('recap', year), [year])
  return (
    <Modal close={close} title="Your Year in Studio">
      <select aria-label="Year" value={year} onChange={(e) => setYear(+e.target.value)}>
        {Array.from({ length: current - 1999 }, (_, i) => (
          <option value={current - i} key={i}>
            {current - i}
          </option>
        ))}
      </select>
      <Load state={state}>{(data) => <Card key={data.year} data={data} />}</Load>
    </Modal>
  )
}
