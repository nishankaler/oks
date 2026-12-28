import {isAbliteratedModel} from "./model-access.js";
import {modelSpecs} from "../../main/shared/model-specs.cjs";

// Keep unlike billing units separate. A million mixed tokens represents
// 750k uncached input tokens and 250k output tokens for comparison only.
export function comparisonPrice(quote, type) {
  if (!quote) return null;
  if (quote.unit === "per_request" || quote.unit === "per_second") {
    return Number.isFinite(quote.price) ? quote.price : null;
  }
  if (quote.unit !== "per_1m_tokens" || !Number.isFinite(quote.input)) return null;
  if (type === "Embedding") return quote.input;
  return Number.isFinite(quote.output) ? (3 * quote.input + quote.output) / 4 : null;
}

export const orders = [
  ["value", "Best value"], ["cost", "Cheapest"], ["success", "Highest success"],
  ["response", "Fastest response"], ["sample", "Freshest data"],
  ["first", "Fastest first token"], ["speed", "Fastest generation"],
  ["input", "Lowest input price"], ["output", "Lowest output price"],
  ["cached", "Lowest cached input"], ["request", "Lowest per request"],
  ["second", "Lowest per second"], ["traffic", "Most traffic"], ["name", "Name A–Z"],
];
export const modelOrders = [
  ["featured", "Featured"], ...orders,
  ["context", "Largest context"], ["parameters", "Most parameters"], ["outputLimit", "Largest output limit"],
];
export const descending = new Set(["success", "speed", "sample", "traffic", "context", "parameters", "outputLimit"]);
const units = ["per_1m_tokens","per_request","per_second"];
const collator = new Intl.Collator("en", { numeric:true, sensitivity:"base" });
const finite = n => Number.isFinite(n) && n >= 0 ? n : null;

export function offer({model, quote, metrics = {}, listing, ready = false}, now) {
  const data = listing || metrics || {};
  const type = model.type;
  const specs = modelSpecs(model);
  const time = Date.parse(data.lastSampleAt);
  const sample = Number.isFinite(time) ? time : null;
  const age = sample === null ? null : Math.max(0, now - sample) / 60000;
  const unit = quote?.unit || model.unit;
  const cost = comparisonPrice(quote, type);
  const success = finite(data.success24h);
  const band = age === null ? 4 : age <= 5 ? 0 : age <= 60 ? 1 : age <= 1440 ? 2 : 3;
  return {
    model, quote, data, listing, ready, unit, type, age, sample, success, cost,
    id: listing?.route || model.id, name: listing?.provider || model.name,
    // Compare mixed tokens, embeddings, requests and seconds in distinct groups.
    group: unit === "per_1m_tokens" && type === "Embedding" ? 1 : units.indexOf(unit) * 2,
    tier: (success >= 95 ? 0 : 5) + band,
    input: finite(quote?.input), output: finite(quote?.output), cached: finite(quote?.cached),
    request: unit === "per_request" ? cost : null, second: unit === "per_second" ? cost : null,
    first: finite(data.firstTokenMs), speed: finite(data.tokensPerSecond),
    response: finite(data.latencyMs), traffic: finite(data.calls24h),
    context: finite(specs.context ?? specs.maxInput),
    parameters: finite(specs.parameters), outputLimit: finite(specs.maxOutput),
  };
}

function compare(a,b,desc=false) {
  if (a == null || b == null) return Number(a == null) - Number(b == null);
  return desc ? b - a : a - b;
}

function usageRank(row) {
  const rank = row.data?.rank;
  return Number.isFinite(rank) && rank > 0 ? rank : null;
}

function activeModel(row) {
  return row.ready && !row.listing && row.cost != null &&
    row.model.available !== false && row.model.marketListed !== false && row.model.status !== "Deprecated";
}

function modelBrand({model}) {
  const brand = (model.brand || model.providers?.[0] || "").trim().toLowerCase();
  return brand === "claude" ? "anthropic" : brand;
}

export function trendingModels(rows, limit = 5) {
  return valuePicks(rows.filter(activeModel), limit);
}

// Saved comparisons remain unavailable for purchase. Only use the quotes the
// server has returned for this catalog, never previously visible model IDs.
export function savedTextQuote(row) {
  return !row.ready && !row.listing && row.model.status !== "Deprecated" &&
    row.model.marketListed !== false && row.type === "Text" &&
    row.unit === "per_1m_tokens" && row.input > 0 && row.output > 0;
}

export function savedComparisons(rows, limit = 5) {
  return valuePicks(rows.filter(savedTextQuote), limit);
}

function valuePicks(rows, limit) {
  if (limit <= 0) return [];
  const picks = [], remaining = [];
  const ids = new Set(), brands = new Set();
  // Lead with each brand's best value, then fill a short carousel in value order.
  for (const row of rankOffers(rows, "value")) {
    if (ids.has(row.id)) continue;
    ids.add(row.id);
    const brand = modelBrand(row);
    if (brands.has(brand)) remaining.push(row);
    else {
      brands.add(brand);
      picks.push(row);
      if (picks.length === limit) return picks;
    }
  }
  return picks.concat(remaining.slice(0, limit - picks.length));
}

function shuffle(brands) {
  for (let i = brands.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [brands[i],brands[j]] = [brands[j],brands[i]];
  }
  return brands;
}

// Keep the same provider order across price refreshes, favorites and pagination.
const featuredMix = [
  ...shuffle(["anthropic","openai","google"]),
  ...shuffle(["openai","google","anthropic","deepseek","xai","anthropic","openai"]),
];

function featuredTier({model}) {
  if (!model.featured) return 2;
  // Prefer the flagship over a popular lightweight model in the same family.
  return /\b(haiku|luna|flash|mini|lite|nano)\b/i.test(model.id) ? 1 : 0;
}

function featuredModels(byValue) {
  const live = byValue.filter(activeModel);
  const eligible = live.length ? live : byValue.filter(savedTextQuote);
  const pins = [[0, "gpt-6.3-astra"], [2, "gpt-6.2-sol"]]
    .map(([index,id]) => [index, eligible.find(row => row.id === id)])
    .filter(([,row]) => row);
  const pinned = new Set(pins.map(([,row]) => row));
  const candidates = live.filter(row => {
    if (pinned.has(row) || isAbliteratedModel(row.model)) return false;
    const brand = modelBrand(row);
    return brand && brand !== "other";
  });
  // Ties keep their Best value order.
  candidates.sort((a,b) => featuredTier(a) - featuredTier(b) || compare(usageRank(a),usageRank(b)));
  const featured = new Set();
  // Each fixed position takes the place of one shuffled OpenAI pick.
  let reserved = pins.length;
  for (const brand of featuredMix) {
    if (brand === "openai" && reserved > 0) {
      reserved--;
      continue;
    }
    const pick = candidates.find(row => !featured.has(row) && modelBrand(row) === brand);
    if (pick) featured.add(pick);
  }
  // Missing providers or a narrow search can leave openings in the first ten.
  for (const row of candidates) {
    if (featured.size + pins.length === 20) break;
    featured.add(row);
  }
  const ranked = [...featured, ...byValue.filter(row => !featured.has(row) && !pinned.has(row))];
  for (const [index,row] of pins) {
    // A narrow search can have fewer than three available matches.
    ranked.splice(Math.min(index, eligible.length - 1), 0, row);
  }
  return ranked;
}

export function rankOffers(rows, order = "value") {
  if (order === "featured") return featuredModels(rankOffers(rows, "value"));
  return [...rows].sort((a,b) => {
    const byName = () => collator.compare(a.name,b.name) || collator.compare(a.id,b.id);
    if (order === "name") return byName();
    const price = Number(a.cost == null) - Number(b.cost == null) || a.group - b.group || compare(a.cost,b.cost);
    if (order === "value") {
      return Number(b.ready) - Number(a.ready) || Number(a.cost == null) - Number(b.cost == null) ||
        a.tier - b.tier || price || compare(a.success,b.success,true) || compare(a.sample,b.sample,true) || byName();
    }
    if (order === "cost") return price || compare(a.success,b.success,true) || byName();
    return compare(a[order],b[order],descending.has(order)) ||
      (order === "success" ? compare(a.traffic,b.traffic,true) : 0) || price || byName();
  });
}

const limits = [
  ["minParameters","parameters",1e9], ["minOutputLimit","outputLimit",1],
  ["minSuccess","success",1], ["minTraffic","traffic",1], ["minContext","context",1],
  ["minSpeed","speed",1], ["maxResponse","response",-1000], ["maxAge","age",-1],
  ["maxInput","input",-1], ["maxOutput","output",-1], ["maxPrice","cost",-1],
];

export function withinLimits(row, filters) {
  if (filters.quoted && !row.listing?.quoted) return false;
  if (filters.unit && row.unit !== filters.unit) return false;
  if (filters.guarantee && !row.data.authenticityGuaranteed) return false;
  if (filters.cache && row.cached == null) return false;
  if (filters.priced && row.cost == null) return false;
  return limits.every(([key,field,scale]) => {
    if (filters[key] == null || filters[key] === "") return true;
    const limit = Number(filters[key]) * Math.abs(scale);
    return row[field] != null && (scale > 0 ? row[field] >= limit : row[field] <= limit);
  });
}

export function sampleLabel(minutes) {
  if (minutes == null) return "—";
  if (minutes < 1) return "Just now";
  if (minutes < 60) return Math.floor(minutes) + "m ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
  return Math.floor(minutes / 1440) + "d ago";
}
