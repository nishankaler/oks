import { ratesFor } from "./data.js";


export const gatewayInputLimit = 262144;
export const gatewayOutputLimit = 8192;

// Match the billable-text eligibility used by the gateway's model list.
export function isApiReady(model, quote) {
  return model.type === "Text" && model.status !== "Deprecated" && model.available !== false &&
    quote?.unit === "per_1m_tokens" && Number.isFinite(quote.input) && quote.input > 0 &&
    Number.isFinite(quote.output) && quote.output > 0;
}

export function count(value) {
  return Math.max(0, Number(value) || 0);
}

export function defaultTokenUsage(model, quote, apiReady = isApiReady(model, quote)) {
  const context = apiReady ? (model.context ?? model.maxInput ?? gatewayInputLimit) : model.context;
  const output = model.type === "Embedding" ? 0 : Math.min(
    gatewayOutputLimit, model.maxOutput ?? gatewayOutputLimit, context ? Math.floor(context / 4) : gatewayOutputLimit
  );
  const input = Math.max(0, Math.min(100000, model.maxInput ?? 100000, context ? context - output : 100000));
  return { input, output };
}

export function estimateTokenCost(model, quote, { input, output, cache = 0, image = 0, peak = false, mode = "Standard" }) {
  const inputCount = count(input);
  const outputCount = model.type === "Embedding" ? 0 : count(output);
  const imageCount = count(image);
  const rate = ratesFor(model, inputCount, peak, mode);
  const cacheSupported = rate.cached != null || quote?.cached != null;
  const cacheCount = cacheSupported ? Math.min(inputCount, count(cache)) : 0;

  function validRate(rate) {
    return Number.isFinite(rate) && rate >= 0;
  }
  function total(prices, imageRate) {
    if (!validRate(prices?.input) || (cacheCount && !validRate(prices.cached)) ||
        (outputCount && !validRate(prices.output)) || (imageCount && !validRate(imageRate))) return null;
    return ((inputCount - cacheCount) * prices.input + cacheCount * (prices.cached ?? 0) +
      outputCount * (prices.output ?? 0) + imageCount * (imageRate ?? 0)) / 1000000;
  }

  const cost = total(rate, model.imageOutput);
  const comparable = mode === "Standard" && !peak && !(model.long && inputCount > model.long.threshold) && !imageCount;
  const openkeyCost = comparable ? total(quote) : null;
  return { inputCount, outputCount, cacheSupported, cost, openkeyCost };
}
