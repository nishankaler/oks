function isAbliteratedModel(model) {
  const names =
    typeof model === 'string'
      ? [model]
      : [model?.id, model?.name, model?.model, model?.model_id, model?.model_name, model?.upstreamModel]
  return names.some(
    (name) => typeof name === 'string' && /abliterat|un[\s_.–—-]*censor/i.test(name)
  )
}

module.exports = { isAbliteratedModel }
