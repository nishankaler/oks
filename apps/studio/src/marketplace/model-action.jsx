import { Wallet, LockKeyhole, MessageSquare } from 'lucide-react'
import { isAbliteratedModel } from './model-access'
import { modelLabel } from './pricing'

export function ModelAction({ model, actions, compact = false }) {
  const name = modelLabel(model)
  const className = compact ? 'mk-action' : 'button primary'
  if (!actions.hasMaxAccess && isAbliteratedModel(model)) {
    if (actions.hasMaxAccess === null)
      return (
        <button className={className} disabled aria-label={name + ' access unverified'}>
          Unverified
        </button>
      )
    return (
      <button
        className={className + ' mk-max-access'}
        disabled
        aria-label={name + ' requires Pro or higher'}
      >
        <LockKeyhole size={13} /> Locked
      </button>
    )
  }
  const keys = actions.connected.get(model.id)
  // Let the user choose which prepaid balance to use when a model has several keys.
  if (keys?.length > 1) {
    return (
      <select
        aria-label={'Choose a key for ' + name}
        value=""
        className={className}
        onChange={(e) => actions.useModel(e.target.value)}
      >
        <option value="" disabled>
          {compact ? 'Use' : 'Use in chat'}
        </option>
        {keys.map((key) => (
          <option value={key.id} key={key.id}>
            {key.label}
          </option>
        ))}
      </select>
    )
  }
  return keys ? (
    <button
      className={className}
      aria-label={'Use ' + name + ' in chat'}
      onClick={() => actions.useModel(keys[0].id)}
    >
      {compact ? 'Use' : 'Use in chat'} <MessageSquare size={14} />
    </button>
  ) : (
    <button
      className={className}
      title="Buy with OpenKey wallet"
      aria-label={'Buy ' + name}
      onClick={() => actions.buyModel(model)}
    >
      {compact ? 'Buy' : 'Buy with wallet'} <Wallet size={14} />
    </button>
  )
}
