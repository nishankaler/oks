// Only format display text. Provider requests must use the exact model ID.
function modelLabel(model) {
  return model
    .replace(/[-\s]+/g, ' ')
    .trim()
    .replace(/(^|[ /:])\p{L}/gu, (start) => start.toUpperCase())
    .replace(/gpt/gi, 'GPT')
}

module.exports = { modelLabel }
