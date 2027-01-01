import { useRef } from 'react'
import { Quote } from 'lucide-react'
import { Icon } from './ui'

export function ReplyControls({ command, text }) {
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
    </span>
  )
}
