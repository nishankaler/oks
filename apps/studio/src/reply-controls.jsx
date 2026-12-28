import { useEffect, useState, useRef } from 'react'
import { Quote, Volume2, Square } from 'lucide-react'
import { Icon, call } from './ui'
import { stored } from './studio'

export function ReplyControls({ command, text }) {
  const ref = useRef(null)
  const [playing, play] = useState(false)
  useEffect(
    () => () => {
      if (ref.current) call('stopReading', ref.current).catch(() => {})
    },
    []
  )
  async function read() {
    if (playing) return call('stopReading', ref.current)
    const id = (ref.current = crypto.randomUUID())
    play(true)
    try {
      const copy = refNode.current.closest('.agentMsg').cloneNode(true)
      copy.querySelectorAll('pre,button,svg,table,.replyControls').forEach((node) => node.remove())
      copy.querySelectorAll('p,li,h1,h2,h3,h4,br').forEach((node) => node.append('\n'))
      const prose = copy.textContent.trim()
      if (!prose) throw Error('No prose to read in this reply.')
      await call('narrate', id, prose, stored('prefs', {}).speechRate)
    } catch (e) {
      window.dispatchEvent(new CustomEvent('notice', { detail: e.message }))
    } finally {
      if (ref.current === id) {
        ref.current = null
        play(false)
      }
    }
  }
  const refNode = useRef()
  return (
    <span className="replyControls" ref={refNode}>
      <Icon
        title="Quote reply or selection"
        onClick={() => {
          const selected = window.getSelection()
          const parent = refNode.current.closest('.agentMsg')
          const quote =
            parent.contains(selected.anchorNode) &&
            parent.contains(selected.focusNode) &&
            selected.toString().trim()
          command('quote', quote || text)
        }}
      >
        <Quote />
      </Icon>
      <Icon title={playing ? 'Stop reading' : 'Read aloud'} active={playing} onClick={read}>
        {playing ? <Square /> : <Volume2 />}
      </Icon>
    </span>
  )
}
