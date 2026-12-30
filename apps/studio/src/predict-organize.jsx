import { useEffect, useState } from 'react'
import { unsafe } from '../main/shared/text-safety.cjs'
import { cancelLocal, runLocal, usePredictPrefs } from './predict'
import { stored } from './studio'
import './predict-organize.css'

const key = 'predictLabels'
const categories = ['Code', 'Debug', 'Design', 'Research', 'Writing', 'Planning', 'Data', 'Other']

function parseLabel(text) {
  const pair = text.trim().split('|')
  if (pair.length !== 2 || unsafe(text) || /[\n\r<>]/.test(text.trim())) return
  const name = pair[0].replace(/[*"`]/g, '').trim().toLowerCase()
  const category = categories.find((option) => option.toLowerCase() === name)
  const title = pair[1]
    .trim()
    .replace(/^["“*`]+|["”*`]+$/g, '')
    .trim()
  if (!category || !title || title.length > 80 || title === 'NO_SUGGESTION') return
  return { category, title }
}

export function useLocalLabels(id, session) {
  const prefs = usePredictPrefs()
  const enabled = prefs.enabled && (prefs.title || prefs.category)
  const [labels, setLabels] = useState(() => stored(key, {}))
  const pending = enabled && id && !labels[id] && session.loaded && !session.busy

  useEffect(() => {
    function sync(event) {
      if (event.key === 'studio.' + key) setLabels(stored(key, {}))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  // Read the latest cache so another Studio window's labels survive an update.
  function save(chatId, label) {
    const next = stored(key, {})
    if (label) next[chatId] = label
    else delete next[chatId]
    setLabels(next)
    localStorage.setItem('studio.' + key, JSON.stringify(next))
  }

  useEffect(() => {
    if (!pending) return
    const user = session.items.find(
      (item) => item.type === 'userMessage' && item.turn?.status === 'completed' && item.text?.trim()
    )
    if (!user) return
    const reply = session.items.findLast(
      (item) => item.type === 'agentMessage' && item.turn?.id === user.turn.id
    )
    if (!reply) return
    const text = user.text.trim().slice(0, 600)
    // Long histories can have paged out the first reply. Do not unpack them for a label.
    const context = reply.text?.trim().slice(0, 500) || ''
    if (unsafe(text) || unsafe(context)) return
    // Give the composer first use of the model, and skip chats the user only passes through.
    let cancelled = false
    const timer = setTimeout(() => {
      runLocal('organize', { text, context }, 'organize')
        .then((result) => {
          if (cancelled) return
          const label = parseLabel(result.text)
          if (label) save(id, label)
        })
        .catch(() => {})
    }, 1800)
    return () => {
      cancelled = true
      clearTimeout(timer)
      cancelLocal('organize')
    }
  }, [id, pending, session.items])

  return {
    forget: (chatId) => save(chatId, null),
    describe(chat) {
      const label = labels[chat.id]
      if (!enabled || !label) return ''
      return [prefs.category && label.category, prefs.title && label.title !== chat.title && label.title]
        .filter(Boolean)
        .join(' · ')
    },
  }
}
