import { useEffect, useState } from 'react'
import { cacheSavings, estimate, pricedDay } from './usage.mjs'
const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 5,
})
const fmt = (n) => n.toLocaleString()
export function UsageBreakdown({ data, prices, setPrices }) {
  const [focus, view] = useState(''),
    [metric, show] = useState('tokens')
  const [filter, choose] = useState('')
  const rows = data.rows.filter((r) => !filter || r.rateKey === filter)
  const all = data.days.map((d) => pricedDay(d, prices, filter)).filter((d) => d.turns)
  const days = all.slice(-90)
  const priceText = (d) =>
    d.cost === null ? 'Price unavailable' : usd.format(d.cost) + (d.partial ? ' partial' : '')
  useEffect(() => {
    function change(e) {
      if (
        e.metaKey ||
        e.altKey ||
        e.ctrlKey ||
        e.target.closest?.('input,textarea,select,[contenteditable]')
      )
        return
      if (e.key === 't' || e.key === 'c') show(e.key === 't' ? 'tokens' : 'cost')
    }
    window.addEventListener('keydown', change)
    return () => window.removeEventListener('keydown', change)
  }, [])
  const selected = days.find((d) => d.date === focus) || days.at(-1)
  const peak = Math.max(Number.EPSILON, ...days.map((d) => d[metric] || 0))
  const costs = rows.map((r) => (r.planUsage ? null : estimate(r, prices[r.rateKey])))
  const total = costs.reduce((sum, n) => sum + (n ?? 0), 0)
  const partial = rows.some((r, i) => (r.tokens && costs[i] === null) || r.input + r.output < r.tokens)
  return (
    <>
      {data.rows.filter((r) => r.rateKey).length > 1 && (
        <label>
          Model Breakdown
          <select aria-label="Model Breakdown" value={filter} onChange={(e) => choose(e.target.value)}>
            <option value="">All Models</option>
            {data.rows
              .filter((r) => r.rateKey)
              .map((r) => (
                <option value={r.rateKey} key={r.rateKey}>
                  {r.label} · {r.provider}
                </option>
              ))}
          </select>
        </label>
      )}
      {selected && (
        <section className="dailyUsage">
          <div className="row">
            <small className="grow">
              {all.length > 90 ? 'Last 90 of ' : ''}
              {all.length} active {all.length === 1 ? 'day' : 'days'}
            </small>
            {['tokens', 'turns', 'cost'].map((k) => (
              <button
                key={k}
                className={'button ' + (k === metric ? 'chosen' : '')}
                aria-pressed={k === metric}
                onClick={() => show(k)}
              >
                {k === 'turns' ? 'Turns' : k === 'cost' ? 'Cost' : 'Tokens'}
              </button>
            ))}
          </div>
          <div className="usageBars">
            {days.map((d) => {
              const label =
                d.date + ' · ' + (metric === 'cost' ? priceText(d) : fmt(d[metric]) + ' ' + metric)
              return (
                <button
                  key={d.date}
                  aria-label={label}
                  title={label}
                  aria-pressed={selected === d}
                  onFocus={() => view(d.date)}
                  onMouseEnter={() => view(d.date)}
                  onClick={() => view(d.date)}
                >
                  <span
                    style={{
                      opacity: d[metric] === null ? 0.22 : 1,
                      height: Math.max(3, (100 * d[metric]) / peak) + '%',
                    }}
                  />
                </button>
              )
            })}
          </div>
          <small>
            {selected.date} · {fmt(selected.tokens)} tokens · {selected.turns}{' '}
            {selected.turns === 1 ? 'turn' : 'turns'}
            {metric === 'cost' && ' · ' + priceText(selected)}
          </small>
        </section>
      )}
      {costs.some((n) => n !== null) && (
        <p>
          <b>{usd.format(total)}</b> {partial ? 'partial ' : ''}estimate at your rates. Actual charges may
          differ.
        </p>
      )}
      {rows.map((row, i) => (
        <section className="usageModel" key={row.rateKey || i}>
          <div className="row">
            <span className="grow">
              <strong>
                {row.label} {row.provider}
              </strong>
              <small>
                {fmt(row.input)} in · {fmt(row.output)} out · {Math.round(row.ms / 1000)}s
              </small>
              {!!row.cached && (
                <small>
                  {fmt(row.cached)} cached · {Math.round((100 * row.cached) / row.input)}% of input
                  {row.planUsage
                    ? ''
                    : cacheSavings(row, prices[row.rateKey]) == null
                      ? ' · Savings unavailable'
                      : ' · Cache savings ' + usd.format(cacheSavings(row, prices[row.rateKey]))}
                </small>
              )}
            </span>
            <span>
              {row.turns} turns<small>{row.failed} failed</small>
            </span>
          </div>
          {row.planUsage && <small>Uses your ChatGPT plan’s Codex allowance.</small>}
          {row.rateKey && !row.planUsage && (
            <details>
              <summary>
                {costs[i] === null ? 'Set model prices' : usd.format(costs[i]) + ' estimated · Edit prices'}
              </summary>
              <small>
                USD per million tokens. Saved on this Mac. Blank cache prices use the input rate.
              </small>
              <div className="row">
                {['input', 'output', 'cached'].map((field) => (
                  <label key={field}>
                    {field === 'cached' ? 'Cached input' : field === 'output' ? 'Output' : 'Input'}
                    <input
                      type="number"
                      min="0"
                      max="1000000"
                      step="any"
                      aria-label={field + ' rate'}
                      value={prices[row.rateKey]?.[field] ?? ''}
                      onChange={(e) => {
                        const value = e.target.value
                        setPrices((old) => ({
                          ...old,
                          [row.rateKey]: { ...old[row.rateKey], [field]: value },
                        }))
                      }}
                    />
                  </label>
                ))}
              </div>
            </details>
          )}
        </section>
      ))}
    </>
  )
}
