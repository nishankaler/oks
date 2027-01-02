import { useState } from 'react'
import { ArrowUpLeft, ChefHat, CloudSun } from 'lucide-react'
import './answer-card.css'

const encoder = new TextEncoder()
function visible(text, limit) {
  return (
    typeof text === 'string' &&
    text.trim() &&
    encoder.encode(text).length <= limit &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(text)
  )
}

// Bounded subset of OpenKeyKit.AnswerCard. No arbitrary actions, URLs or
// HTML from a model, including the suggested replies below.
function decode(source) {
  if (typeof source !== 'string' || source.length > 36864 || encoder.encode(source).length > 36864) return
  let card
  try {
    card = JSON.parse(source)
  } catch {
    return
  }
  if (!visible(card?.title, 160) || (card.subtitle != null && !visible(card.subtitle, 400))) return
  if (card.columns != null && (!Array.isArray(card.columns) || card.columns.length)) return
  const rows = card.rows
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 96 ||
    !rows.every((row) => Array.isArray(row) && row.length === 3)
  )
    return
  if (card.type === 'recipe') {
    if (
      !Number.isInteger(card.servings) ||
      card.servings < 1 ||
      card.servings > 100 ||
      !Array.isArray(card.items) ||
      !card.items.length ||
      card.items.length > 64 ||
      !card.items.every((step) => visible(step, 680))
    )
      return
    if (
      !rows.every(
        ([qty, unit, name]) =>
          visible(name, 400) &&
          (unit === '' || visible(unit, 480)) &&
          (qty === '' ||
            ((typeof qty === 'string' || typeof qty === 'number') &&
              /^[0-9.]{1,18}$/.test(qty) &&
              Number(qty) >= 0.0001 &&
              Number(qty) <= 1000000))
      )
    )
      return
  } else if (card.type === 'weather') {
    if (
      !card.subtitle ||
      card.servings != null ||
      (card.items != null && (!Array.isArray(card.items) || card.items.length))
    )
      return
    if (
      !rows.every(
        ([day, temp, label]) =>
          visible(day, 80) &&
          visible(label, 120) &&
          visible(temp, 48) &&
          /^[-+]?\d+(?:\.\d+)? *°[CF]$/.test(temp) &&
          parseFloat(temp) >= -220 &&
          parseFloat(temp) <= 250
      )
    )
      return
  } else return
  return card
}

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
  return (
    <>
      <small>Serves {card.servings}</small>
      <div className="ingredients">
        {card.rows.map(([qty, unit, name], i) => (
          <div key={i}>
            <span>{name}</span>
            <span>{[qty, unit].filter(Boolean).join(' ')}</span>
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

export function AnswerBlock({ code, reply, children, live }) {
  if (code?.props?.className !== 'language-openkey-card') return children
  const card = decode(code.props.children)
  if (!card) return live ? <small role="status">Preparing card…</small> : children
  const weather = card.type === 'weather'
  const Symbol = weather ? CloudSun : ChefHat
  return (
    <section className="answerCard" aria-label={card.title}>
      <div className="answerTitle">
        <Symbol aria-hidden="true" size={17} />
        <strong>{card.title}</strong>
      </div>
      {card.subtitle && <small>{card.subtitle}</small>}
      {weather ? <Weather rows={card.rows} /> : <Recipe card={card} />}
      {reply && !live && (
        <div className="answerReplies">
          {replies[card.type].map(([label, prompt]) => (
            <button type="button" key={label} title="Add to draft" onClick={() => reply(prompt)}>
              <ArrowUpLeft aria-hidden="true" size={13} /> {label}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
