import { useState, useEffect, useMemo } from 'react'
import { ArrowUpLeft, ChefHat, CloudSun, ArrowUpRight, Minus, Plus } from 'lucide-react'
import { decodeCard } from './answer-data.mjs'
import './answer-card.css'

function Weather({ rows }) {
  const [unit, setUnit] = useState(rows[0][1].at(-1))
  function display(temp) {
    if (temp.endsWith(unit)) return temp
    const value = parseFloat(temp)
    const degrees = unit === 'F' ? value * 1.8 + 32 : (value - 32) / 1.8
    return Number(degrees.toFixed(1)) + '°' + unit
  }
  return (
    <>
      <div className="forecastNow">
        <strong>{display(rows[0][1])}</strong>
        <div>
          {rows[0][2]}
          <small>{rows[0][0]}</small>
        </div>
        <button type="button" onClick={() => setUnit(unit === 'C' ? 'F' : 'C')}>
          Show °{unit === 'C' ? 'F' : 'C'}
        </button>
      </div>
      {rows.length > 1 && (
        <div className="forecastStrip" tabIndex={0} role="group" aria-label="Forecast">
          {rows.slice(1).map(([day, temp, condition], i) => (
            <div key={i}>
              <small>{day}</small>
              <strong>{display(temp)}</strong>
              <small>{condition}</small>
            </div>
          ))}
        </div>
      )}
    </>
  )
}

function Recipe({ card }) {
  const [count, setCount] = useState(card.servings)
  function amount(qty) {
    if (!qty || count === card.servings) return qty
    return Number(((Number(qty) * count) / card.servings).toPrecision(5))
  }
  return (
    <>
      <div className="answerServings">
        <small aria-live="polite">Serves {count}</small>
        <button
          type="button"
          aria-label="Fewer servings"
          disabled={count <= 1}
          onClick={() => setCount(count - 1)}
        >
          <Minus />
        </button>
        <button
          type="button"
          aria-label="More servings"
          disabled={count >= 100}
          onClick={() => setCount(count + 1)}
        >
          <Plus />
        </button>
        {count !== card.servings && (
          <button type="button" onClick={() => setCount(card.servings)}>
            Reset
          </button>
        )}
      </div>
      <div className="ingredients">
        {card.rows.map(([qty, unit, name], i) => (
          <div key={i}>
            <span>{name}</span>
            <span>{[amount(qty), unit].filter(Boolean).join(' ')}</span>
          </div>
        ))}
      </div>
      <details>
        <summary>{card.items.length === 1 ? '1 step' : card.items.length + ' steps'}</summary>
        <ol>
          {card.items.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      </details>
    </>
  )
}

const replies = {
  recipe: [
    ['Shopping list', 'Turn this recipe into a shopping list.'],
    ['Substitutions', 'Suggest ingredient substitutions for this recipe.'],
  ],
  weather: [
    ['What to wear', 'What should I wear for this forecast?'],
    ['Best time outside', 'When would be a good time to go outside based on this forecast?'],
  ],
}

function Chart({ card }) {
  const values = card.rows.map((row) => row[1])
  const min = Math.min(0, ...values)
  const span = Math.max(0, ...values) - min || 1
  const total = values.reduce((a, b) => a + b, 0)
  const color = (i) => 'hsl(' + ((i * 137 + 215) % 360) + ' 62% 51%)'
  const x = (i) => (values.length === 1 ? 150 : (i * 300) / (values.length - 1))
  const y = (n) => 96 - ((n - min) * 96) / span
  const line = card.type === 'line'
  const donut = card.type === 'donut'
  return (
    <>
      {line && (
        <svg className="answerLine" viewBox="-5 -5 310 106" aria-hidden="true">
          <path d={'M0 ' + y(0) + 'h300'} stroke="var(--line)" />
          <polyline points={values.map((n, i) => x(i) + ',' + y(n)).join(' ')} fill="none" />
          {values.map((n, i) => (
            <circle key={i} cx={x(i)} cy={y(n)} r={values.length > 40 ? 1 : 2.5} />
          ))}
        </svg>
      )}
      {donut && (
        <svg className="answerDonut" viewBox="-20 -20 40 40" aria-hidden="true">
          {values.map((n, i) => (
            <circle
              key={i}
              r="16"
              fill="none"
              stroke={color(i)}
              strokeWidth="6"
              pathLength="100"
              strokeDasharray={100 * (n / total) + ' 100'}
              strokeDashoffset={-100 * (values.slice(0, i).reduce((a, b) => a + b, 0) / total)}
            />
          ))}
        </svg>
      )}
      <div className="answerSeries">
        <small>{card.columns[0]}</small>
        <small>{card.columns[1]}</small>
        {card.rows.map(([label, n], i) => (
          <div key={i}>
            <span>
              {donut && <i style={{ background: color(i) }} />}
              {label}
            </span>
            <strong>
              {n}
              {donut && ' · ' + Number(((n / total) * 100).toFixed(1)) + '%'}
            </strong>
            {card.type === 'bar' && (
              <span className="answerBar" aria-hidden="true">
                <i
                  style={{
                    marginInlineStart: ((Math.min(0, n) - min) / span) * 100 + '%',
                    width: (Math.abs(n) / span) * 100 + '%',
                  }}
                />
              </span>
            )}
          </div>
        ))}
      </div>
    </>
  )
}

function Clock({ rows }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000)
    return () => clearInterval(timer)
  }, [])
  const clocks = useMemo(
    () =>
      rows.map(([city, timeZone]) => [
        city,
        new Intl.DateTimeFormat(undefined, {
          timeZone,
          weekday: 'short',
          hour: 'numeric',
          minute: '2-digit',
        }),
      ]),
    [rows]
  )
  return (
    <div className="answerPairs">
      {clocks.map(([city, clock], i) => (
        <div key={i}>
          <span>{city}</span>
          <strong>{clock.format(now)}</strong>
        </div>
      ))}
    </div>
  )
}

function Quiz({ row, index }) {
  const [choice, choose] = useState()
  const options = row.slice(1)
  // Rotate by question so the first option is not always the answer.
  const offset = 1 + (index % options.length)
  return (
    <div className="answerQuestion">
      <strong>{row[0]}</strong>
      {options
        .slice(offset)
        .concat(options.slice(0, offset))
        .map((option) => (
          <button type="button" key={option} aria-pressed={option === choice} onClick={() => choose(option)}>
            {option}
          </button>
        ))}
      {choice && <small role="status">{choice === row[1] ? 'Correct' : 'Try again'}</small>}
    </div>
  )
}

function CardBody({ card, reply, Link }) {
  const [index, select] = useState(0)
  const { rows, type, columns, items } = card
  if (card.links)
    return rows.map(([label, address, description], i) => (
      <div key={i} className="answerSource">
        {Link ? (
          <Link url={address}>
            {label} <ArrowUpRight />
          </Link>
        ) : (
          <strong>{label}</strong>
        )}
        <small dir="ltr">{Link ? URL.parse(address).host : address}</small>
        {description && <div>{description}</div>}
      </div>
    ))
  if (['bar', 'line', 'donut'].includes(type)) return <Chart card={card} />
  if (columns?.length)
    return (
      <table aria-label={card.title}>
        <thead>
          <tr>
            {columns.map((label, i) => (
              <th scope="col" key={i}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((value, j) => (
                <td key={j}>{value}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    )
  switch (type) {
    case 'weather':
      return <Weather rows={rows} />
    case 'recipe':
      return <Recipe card={card} />
    case 'clock':
      return <Clock rows={rows} />
    case 'calc':
      return (
        <div className="answerEquation">
          {items[0]} = <strong>{card.result}</strong>
        </div>
      )
    case 'output':
      return <pre>{items.join('\n')}</pre>
    case 'steps':
      return (
        <ol>
          {items.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      )
    case 'quiz':
      return rows.map((row, i) => <Quiz key={i} row={row} index={i} />)
    case 'flashcards':
      return rows.map(([question, answer], i) => (
        <details key={i}>
          <summary>{question}</summary>
          <div dir="auto">{answer}</div>
        </details>
      ))
    case 'tabs':
      return (
        <>
          <div className="answerTabs">
            {rows.map(([name], i) => (
              <button key={i} type="button" aria-pressed={i === index} onClick={() => select(i)}>
                {name}
              </button>
            ))}
          </div>
          <div dir="auto">{rows[index][1]}</div>
        </>
      )
    case 'stats':
      return (
        <div className="answerStats">
          {rows.map(([name, value], i) => (
            <div key={i}>
              <small>{name}</small>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
      )
    case 'diagram':
      return rows.map(([from, action, to], i) => (
        <div key={i} className="answerFlow">
          <strong>{from}</strong>
          <small>{action} →</small>
          <strong>{to}</strong>
        </div>
      ))
  }
  if (items?.length)
    return items.map((text, i) => (
      <p key={i} dir="auto">
        {text}
      </p>
    ))
  return (
    <div className="answerPairs">
      {rows.map(([name, value, lat, lon], i) => (
        <div key={i}>
          <strong dir="auto">{name}</strong>
          <span dir="auto">
            {value}
            {lat != null && (
              <small dir="ltr">
                {lat}, {lon}
              </small>
            )}
            {type === 'choices' && reply && (
              <button type="button" onClick={() => reply(value)}>
                Add to draft
              </button>
            )}
          </span>
        </div>
      ))}
    </div>
  )
}

export function AnswerBlock({ code, reply, children, live, Link }) {
  const source = code?.props?.children
  const labeled = /^language-openkey-card$/i.test(code?.props?.className)
  const card = useMemo(() => labeled && decodeCard(source), [source, labeled])
  if (!labeled) return children
  if (!card) return live ? <small role="status">Preparing card…</small> : children
  const Symbol = card.type === 'weather' ? CloudSun : card.type === 'recipe' ? ChefHat : null
  const draft = !live && reply
  return (
    <section className="answerCard" data-kind={card.type} aria-label={card.title}>
      <div className="answerTitle">
        {Symbol && <Symbol aria-hidden="true" size={17} />}
        <strong dir="auto">{card.title}</strong>
      </div>
      {['schedule', 'reminder', 'memory'].includes(card.type) && <small>Draft · Nothing saved</small>}
      {card.subtitle && <small dir="auto">{card.subtitle}</small>}
      <CardBody key={source} card={card} reply={draft} Link={!live && Link} />
      {draft && replies[card.type] && (
        <div className="answerReplies">
          {replies[card.type].map(([label, prompt]) => (
            <button type="button" key={label} title="Add to draft" onClick={() => draft(prompt)}>
              <ArrowUpLeft aria-hidden="true" size={13} /> {label}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
