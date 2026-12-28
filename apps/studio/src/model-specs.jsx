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
  return Math.floor(n) + '%'
}
export function ContextLabel({ model, session }) {
  const usage = current(model, session.context)
  if (usage?.size) return <>{percentage(usage.used, usage.size)} context</>
  if (usage) return <>{compactNumber(usage.used)} tokens</>
  const { context } = modelSpecs(model)
  if (context) return <>{compactNumber(context)} context</>
  return model ? 'Model details' : 'Status'
}
const count = (n) => n.toLocaleString('en-US')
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
