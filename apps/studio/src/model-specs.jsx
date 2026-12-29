import { Info, Minimize2, SquarePen } from 'lucide-react'
import { modelSpecs, specFields, specLine, compactNumber } from '../main/shared/model-specs.cjs'
import './model-specs.css'

export const modelSummary = (model) => specLine(modelSpecs(model))
export function SpecLine({ model }) {
  const label = modelSummary(model)
  return (
    <small className="modelSpecLine" title={label}>
      {label}
    </small>
  )
}
function Fields({ specs }) {
  return (
    <dl className="modelFacts" aria-label="Model specifications">
      {specFields(specs).map(([name, value]) => (
        <div key={name} className={value.length > 29 || name === 'Source' ? 'wide' : undefined}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
export function ModelInfo({ model, caption }) {
  const specs = modelSpecs(model)
  return (
    <details className="modelInfo">
      <summary title="Show model specifications">{caption || specLine(specs)}</summary>
      <Fields specs={specs} />
    </details>
  )
}
function current(model, context) {
  return context?.model && context.model === model?.id && Number.isSafeInteger(context.used)
    ? context
    : null
}
function percentage(used, size) {
  const n = (used * 100) / size
  if (n > 0 && n < 1) return '<1%'
  return Math.min(100, Math.round(n)) + '%'
}
const count = (n) => n.toLocaleString('en-US')
export function ContextMeter({ model, session, active, running, autoCompact, status, compact, fresh }) {
  const usage = current(model, session.context)
  const size = usage?.size || modelSpecs(model).context
  const share = usage && size ? Math.min(1, usage.used / size) : 0
  const level = share >= 0.9 ? 'danger' : share >= 0.8 ? 'warning' : share >= 0.5 ? 'normal' : 'quiet'
  const label =
    usage && size
      ? percentage(usage.used, size) + ' context used'
      : usage
        ? compactNumber(usage.used) + ' tokens used'
        : size
          ? compactNumber(size) + ' context window'
          : 'Context window'
  return (
    <>
      <button
        type="button"
        className="icon usageButton"
        aria-label={label}
        title={label}
        popoverTarget="context-window"
        data-level={level}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true">
          <circle cx="12" cy="12" r="9" opacity=".24" />
          {share > 0 && (
            <circle
              cx="12"
              cy="12"
              r="9"
              strokeLinecap="round"
              pathLength="100"
              strokeDasharray={share * 100 + ' 100'}
              transform="rotate(-90 12 12)"
            />
          )}
        </svg>
      </button>
      <div id="context-window" className="menu" popover="auto" aria-label="Context window">
        <div className="contextSummary" data-level={level}>
          <div className="row">
            <strong className="grow">Context window</strong>
            {usage && size ? <strong>{percentage(usage.used, size)} used</strong> : null}
          </div>
          {usage && size ? (
            <>
              <progress max={size} value={Math.min(size, usage.used)} aria-label="Context used" />
              <span>
                {count(usage.used)} of {count(size)} tokens
              </span>
              <span>
                {count(Math.max(0, size - usage.used))} remaining{usage.reported ? '' : ' · Estimated'}
              </span>
            </>
          ) : (
            <span>
              {usage
                ? count(usage.used) + ' tokens used · Window unknown'
                : size
                  ? count(size) + ' tokens · No usage reported yet'
                  : 'Window size not reported'}
            </span>
          )}
          {active && !active.memoryOff && autoCompact && <small>Auto-compact is on</small>}
        </div>
        <button popoverTarget="context-window" popoverTargetAction="hide" onClick={status}>
          <Info />
          Chat status
        </button>
        {active && model && !active.memoryOff && (
          <button
            disabled={running}
            popoverTarget="context-window"
            popoverTargetAction="hide"
            onClick={compact}
          >
            <Minimize2 />
            Compact conversation
          </button>
        )}
        {active && (
          <button popoverTarget="context-window" popoverTargetAction="hide" onClick={fresh}>
            <SquarePen />
            New chat
          </button>
        )}
      </div>
    </>
  )
}
export function ChatModelDetails({ model, context }) {
  if (!model) return null
  const usage = current(model, context)
  const specs = modelSpecs(model)
  const size = usage?.size || specs.context
  if (usage?.reported && usage.size !== specs.context) {
    specs.context = usage.size
    if (specs.maxInput > size) specs.maxInput = undefined
    if (specs.maxOutput > size) specs.maxOutput = undefined
  }
  return (
    <section className="chatModelFacts" aria-label="Selected model">
      <strong>{model.model}</strong>
      {usage && (
        <div className="contextReport">
          {size ? (
            <>
              <div className="row">
                <span className="grow">Context used</span>
                <strong>{percentage(usage.used, size)}</strong>
              </div>
              <progress aria-label="Context used" value={Math.min(size, usage.used)} max={size} />
              <div>
                {count(usage.used)} of {count(size)} tokens · {count(Math.max(0, size - usage.used))}{' '}
                remaining
              </div>
              <small>
                {usage.reported
                  ? 'Window reported by the provider'
                  : 'Estimated against the model’s listed window'}{' '}
                · Last model request
              </small>
            </>
          ) : (
            <div>{count(usage.used)} tokens in the last model request · Window unknown</div>
          )}
          {usage.cost && (
            <small>
              {usage.cost.amount.toFixed(4)} {usage.cost.currency}
            </small>
          )}
        </div>
      )}
      <Fields specs={specs} />
    </section>
  )
}
