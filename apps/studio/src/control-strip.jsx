import { PluginMenu } from './plugin-menu'
import './control-strip.css'

export function ControlStrip({ tags, setTags, manage, children }) {
  return (
    <div className="controlStrip" role="group" aria-label="Chat tools">
      <PluginMenu {...{ tags, setTags, manage }} />
      <span className="grow" />
      {children}
    </div>
  )
}
