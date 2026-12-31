import { isAbliteratedModel } from '../../main/shared/model-access.cjs'

// A missing profile can mean a failed sync. Only show an upgrade prompt
// when signed out or when OpenKey confirmed an ineligible membership.
export function marketplaceAccess({ profile, state, saved }) {
  if (!profile) return state === 'idle' && !saved ? false : null
  if (profile.hasMaxAccess === true) return true
  if (profile.membership === null || profile.membership?.id === 'lite') return false
  return null
}

export { isAbliteratedModel }
