export function ratesFor(model, inputTokens = 0, peak = false, mode = "Standard") {
  const base = model.change && new Date().toISOString().slice(0,10) >= model.change.date ? {...model, ...model.change} : model;
  const long = model.long && inputTokens > model.long.threshold;
  const rate = peak && model.peak ? {...base,...model.peak}
    : long ? {...base,...model.long,cacheWrites:model.long.writes} : base;
  const multiplier = model.processingModes?.[mode] ?? 1;
  if (multiplier === 1) return rate;
  const scale = value => value == null ? value : value * multiplier;
  return {...rate,input:scale(rate.input),output:scale(rate.output),cached:scale(rate.cached),cacheWrites:rate.cacheWrites?.map(scale)};
}
const priceFormat = new Intl.NumberFormat("en-US", {minimumFractionDigits:2, maximumFractionDigits:6});
export function money(value) {
  if(value === null || value === undefined) return "—";
  return "$" + priceFormat.format(Number(value));
}
export function formatTokens(value) {
  return value ? value.toLocaleString("en-US") : "—";
}
