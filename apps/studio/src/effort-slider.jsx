import { useId, useRef } from 'react'
import { ChevronDown, Gauge } from 'lucide-react'
import { chatEffortNames } from './studio'
import './effort-slider.css'

// One stop per level the selected model accepts, from the model's default up.
export function EffortSlider({ levels, value, change }) {
  const id = useId()
  const slider = useRef(null)
  const index = Math.max(0, levels.indexOf(value))
  const name = chatEffortNames[levels[index]]
  return (
    <>
      <button
        type="button"
        className="effortButton"
        popoverTarget={id}
        aria-label={'Effort: ' + name}
        title="Reasoning effort"
      >
        <Gauge />
        <span>{name}</span>
        <ChevronDown />
      </button>
      <div
        id={id}
        popover="auto"
        className="effortPanel"
        onToggle={(e) => e.newState === 'open' && slider.current.focus()}
      >
        <div className="row">
          <strong className="grow">Effort</strong>
          <span>{name}</span>
        </div>
        <input
          ref={slider}
          type="range"
          aria-label="Effort"
          aria-valuetext={name}
          min="0"
          max={levels.length - 1}
          step="1"
          value={index}
          disabled={levels.length < 2}
          style={{ '--fill': (index / Math.max(1, levels.length - 1)) * 100 + '%' }}
          onChange={(e) => change(levels[Number(e.target.value)])}
        />
        <div className="effortStops" aria-hidden="true">
          {levels.map((level) => (
            <button
              key={level}
              type="button"
              tabIndex={-1}
              data-active={level === levels[index] || undefined}
              onClick={() => change(level)}
            >
              {chatEffortNames[level]}
            </button>
          ))}
        </div>
        <small>
          {levels.length < 2
            ? 'This model doesn’t offer effort levels.'
            : index
              ? 'Higher effort thinks longer and uses more tokens.'
              : 'Default lets the model decide how long to think.'}
        </small>
      </div>
    </>
  )
}
