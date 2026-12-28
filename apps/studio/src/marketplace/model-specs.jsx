import { modelSpecs, specFields, specLine } from '../../main/shared/model-specs.cjs'
import { formatTokens } from './data'

export function ModelSummary({ model, id }) {
  return (
    <span id={id} className="mk-spec-line">
      {specLine(modelSpecs(model))}
    </span>
  )
}

export function ModelSpecifications({ model }) {
  const fields = specFields(modelSpecs(model))
  const extended =
    model.type === 'Text' && Number.isSafeInteger(model.extendedOutput) && model.extendedOutput > 0
  if (!fields.length && !extended) return null
  return (
    <dl className="mk-specs" aria-label="Model specifications">
      {fields.map(([label, value]) => (
        <div key={label} className={value.length > 32 ? 'mk-wide-spec' : undefined}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
      {extended && (
        <div className="mk-wide-spec">
          <dt>Extended output</dt>
          <dd>Up to {formatTokens(model.extendedOutput)} tokens within the shared context window</dd>
        </div>
      )}
    </dl>
  )
}
