import { useState, useEffect } from 'react'
import { Modal } from './ui'
const tokens = ['{}', '<>', '//', '=>', '[]', '&&']
function deal() {
  const deck = [...tokens, ...tokens]
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const entry = deck[i]
    deck[i] = deck[j]
    deck[j] = entry
  }
  return deck
}
export function Pairs({ close }) {
  const [deck, setDeck] = useState(deal),
    [turned, show] = useState([]),
    [solved, match] = useState([]),
    [moves, count] = useState(0)
  const [best, record] = useState(() => Number(localStorage.getItem('pairs-best')))
  useEffect(() => {
    if (turned.length < 2) return
    const [a, b] = turned
    const equal = deck[a] === deck[b]
    const timer = setTimeout(
      () => {
        if (equal) {
          match([...solved, a, b])
          if (solved.length === deck.length - 2 && (!best || moves < best)) {
            localStorage.setItem('pairs-best', String(moves))
            record(moves)
          }
        }
        show([])
      },
      equal ? 240 : 900
    )
    return () => clearTimeout(timer)
  }, [turned])
  function turn(i) {
    if (turned.length >= 2 || turned.includes(i) || solved.includes(i)) return
    if (turned.length === 1) count(moves + 1)
    show([...turned, i])
  }
  return (
    <Modal title="Pairs" close={close}>
      <p role="status">
        {solved.length === deck.length
          ? 'All six pairs found in ' + moves + ' moves.'
          : 'Find the matching symbols.'}
      </p>
      <div className="pairs">
        {deck.map((symbol, i) => {
          const done = solved.includes(i),
            visible = turned.includes(i) || done
          return (
            <button
              key={i}
              className={visible ? 'chosen' : ''}
              aria-label={'Card ' + (i + 1) + (visible ? ' ' + symbol : '')}
              disabled={done}
              onClick={() => turn(i)}
            >
              {visible ? symbol : '·'}
            </button>
          )
        })}
      </div>
      <div className="row footer">
        <small className="grow">
          {moves} moves{best ? ' · Best ' + best : ''}
        </small>
        <button
          className="button"
          onClick={() => {
            setDeck(deal())
            show([])
            match([])
            count(0)
          }}
        >
          New round
        </button>
      </div>
    </Modal>
  )
}
