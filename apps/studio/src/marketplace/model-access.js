// A missing profile can mean a failed sync. Only show an upgrade prompt
// when signed out or when OpenKey confirmed an ineligible membership.
export function marketplaceAccess({ profile, state, saved }) {
  if (!profile) return state === 'idle' && !saved ? false : null
  if (profile.hasMaxAccess === true) return true
  if (profile.membership === null || profile.membership?.id === 'lite') return false
  return null
}

// Membership follows the model identity, including new catalog entries.
// Descriptions and provider names can mention other models and don't count.
export function isAbliteratedModel(model) {
  const names = typeof model === "string" ? [model] :
    [model?.id, model?.name, model?.model, model?.model_id, model?.model_name, model?.upstreamModel];
  return names.some(name => typeof name === "string" && /abliterat|un[\s_.–—-]*censor/i.test(name));
}
