const valid = value => Number.isFinite(value) && value >= 0;

export function priceEvents(history, field, now = Date.now()) {
  return history.flatMap(item => {
    const time = Date.parse(item?.at);
    const close = item?.price?.[field];
    const before = item?.previous?.[field];
    if (!(time <= now) || item.status !== "effective" || !valid(close)) return [];
    const open = valid(before) ? before : null;
    return [{ time, day: new Date(time).toISOString().slice(0,10), open, close }];
  }).sort((a,b) => a.time - b.time);
}
