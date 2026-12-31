// OpenAI Standard USD per million tokens, 2026-12-30. Input, cached input, output.
// https://developers.openai.com/api/docs/pricing#text-tokens
const prices = new Map([
  ['GPT 6.3 Astra', [8, 0.4, 40]],
  ['GPT 6.2 Astra', [8, 0.4, 40]],
  ['GPT 6 Astra', [10, 1, 50]],
  ['GPT 6.2 Sol', [2, 0.1, 10]],
  ['GPT 6.1 Sol', [2, 0.1, 10]],
  ['GPT 6.1 Terra', [1, 0.05, 5]],
  ['GPT 6 Sol', [2, 0.2, 10]],
  ['GPT 6 Luna', [0.1, 0.01, 0.5]],
  ['GPT 5.6 Sol', [5, 0.5, 30]],
  ['GPT 5.6 Terra', [2, 0.2, 12]],
  ['GPT 5.6 Luna', [0.2, 0.02, 1.2]],
])

export function requestUsage(turn) {
  const { input, cached, output, performance } = turn
  if (!(input > 0) || !Number.isFinite(cached) || cached < 0 || cached > input) return {}
  const rate = cached / input
  // Older builds recorded performance only for the ChatGPT provider.
  const price = prices.get(performance?.model)
  if (
    !price ||
    (performance.provider && performance.provider !== 'chatgpt') ||
    !Number.isFinite(output) ||
    output < 0
  )
    return { rate }
  const long = performance.long ?? { input: 0, cached: 0, output: 0 }
  const usd =
    (((input - cached + long.input - long.cached) * price[0] +
      (cached + long.cached) * price[1] +
      (output + long.output / 2) * price[2]) *
      (performance.fast ? 2 : 1)) /
    1_000_000
  return { rate, usd }
}
