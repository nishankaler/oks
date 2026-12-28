import { useId, useMemo, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { resolveConflict, scanConflicts } from './merge-conflicts.mjs'
import './merge-conflicts.css'

export function MergeConflicts({ draft, start, apply, reveal, pending }) {
  const { blocks, warning } = useMemo(() => scanConflicts(draft), [draft])
  const [expanded, show] = useState(true)
  const statusId = useId()
  if (!blocks.length) return warning ? <small role="status">{warning}</small> : null

  const next = blocks.findIndex((row) => start < row.to)
  const index = next < 0 ? blocks.length - 1 : next
  const block = blocks[index]
  function go(delta) {
    const target = blocks[(index + delta + blocks.length) % blocks.length]
    reveal(target.from, target.to)
  }
  function choose(side) {
    if (!pending) apply(resolveConflict(draft, block, side))
  }
  return (
    <section className="mergeConflicts" aria-label="Merge conflicts" aria-describedby={statusId}>
      <span className="mergeStatus" id={statusId} role="status">
        Conflict {index + 1} of {blocks.length}, line {block.line}
      </span>
      <div className="row">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label="Toggle conflict previews"
          onClick={() => show(!expanded)}
        >
          <ChevronDown />
          Conflict {index + 1} of {blocks.length}
        </button>
        <button type="button" aria-label="Go to conflict" onClick={() => go(0)}>
          Line {block.line}
        </button>
        <span className="grow" />
        <button
          type="button"
          aria-label="Previous conflict"
          disabled={blocks.length < 2}
          onClick={() => go(-1)}
        >
          <ChevronLeft />
        </button>
        <button type="button" aria-label="Next conflict" disabled={blocks.length < 2} onClick={() => go(1)}>
          <ChevronRight />
        </button>
        {expanded && (
          <button
            type="button"
            data-resolution="both"
            title="Use current followed by incoming"
            disabled={pending}
            onClick={() => choose('both')}
          >
            Use both
          </button>
        )}
      </div>
      {warning && <small role="status">{warning}</small>}
      {expanded && (
        <div className="mergeSides scroll" key={block.from + '/' + blocks.length}>
          {['current', 'base', 'incoming'].map((side) => {
            if (!block[side]) return null
            const { label, text } = block[side]
            return (
              <div key={side}>
                <div className="row">
                  <button
                    type="button"
                    disabled={pending}
                    data-resolution={side}
                    onClick={() => choose(side)}
                  >
                    Use {side}
                  </button>
                  <small className="grow" title={label}>
                    {label}
                  </small>
                </div>
                <pre className="scroll" tabIndex={0} aria-label={side + ' preview'}>
                  {text ? text.slice(0, 8192) : <em>Empty</em>}
                  {text.length > 8192 && <em>{'\n… Preview shortened'}</em>}
                </pre>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
