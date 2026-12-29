import { useCallback, useEffect, useState, useRef } from 'react'
import { Quote, Volume2, Square } from 'lucide-react'
import { Icon, call } from './ui'
import { stored } from './studio'

export function useReadAloud(scroll) {
  const current = useRef(null)
  const [playing, play] = useState(null)
  const stop = useCallback(() => {
    if (current.current) call('stopReading', current.current.id).catch(() => {})
  }, [])
  useEffect(() => {
    document.addEventListener('studio:lockchange', stop)
    return () => {
      document.removeEventListener('studio:lockchange', stop)
      stop()
    }
  }, [stop])
  const read = useCallback(
    async (message) => {
      if (current.current?.message === message) return stop()
      const node = scroll.current?.querySelector('.agentMsg[data-message="' + CSS.escape(message) + '"]')
      if (!node) return
      const id = crypto.randomUUID()
      current.current = { id, message }
      play(message)
      try {
        const copy = node.cloneNode(true)
        copy.querySelectorAll('pre,button,svg,table,.replyControls').forEach((node) => node.remove())
        copy.querySelectorAll('p,li,h1,h2,h3,h4,br').forEach((node) => node.append('\n'))
        const prose = copy.textContent.trim()
        if (!prose) throw Error('No prose to read in this reply.')
        await call('narrate', id, prose, stored('prefs', {}).speechRate)
      } catch (e) {
        window.dispatchEvent(new CustomEvent('notice', { detail: e.message }))
      } finally {
        if (current.current?.id === id) {
          current.current = null
          play(null)
        }
      }
    },
    [scroll, stop]
  )
  return { read, playing, stop }
}

export function ReplyControls({ command, text, read, playing }) {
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
