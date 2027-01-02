const { preconnect } = require('../openkey.cjs')
const { localCandidate, supportsTurn } = require('../shared/auto-route.cjs')
const { modelSpecs } = require('../shared/model-specs.cjs')

// No draft, model choice, provider credentials or account checks. Auto is
// resolved only after Send. Reuse OpenKey's existing 30-second socket budget.
function prepareTransport(model, models, composing) {
  if (/^(key|cli)-/.test(model)) return preconnect(composing)
  if (model !== 'studio:auto') return
  const rows = models()
  if (!rows.some((row) => /^(key|cli)-/.test(row.id) && supportsTurn(row, modelSpecs(row)))) return
  // Keep the OpenKey fallback socket, but skip its upstream HEAD hint
  // when Auto could answer locally. Only Send knows the actual task.
  preconnect(composing && !rows.some(localCandidate))
}

// An authenticated iPhone starts in No folder. Have the normal shared
// engine ready while the user composes, even if the desktop has gone idle.
function phoneReady(phone) {
  const root = phone.library.data.projects.find((row) => row.noFolder)?.root
  if (!root || !phone.agent.engine?.warm) return
  const now = performance.now()
  if (now - (phone.lastPreparation ?? -Infinity) < 30000) return
  phone.lastPreparation = now
  // Preparation failure must never tear down a live event subscription.
  try {
    phone.agent.engine.warm(root).catch(() => {})
    prepareTransport('studio:auto', () => phone.models(), false)
  } catch {}
}

module.exports = { prepareTransport, phoneReady }
