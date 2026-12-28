// Recognition is deliberately separate from parsing. Never extract and run
// operations out of a transcript, a list of actions or an incomplete object.
export function hasStudioAction(text) {
  return typeof text === 'string' && text.includes('{') && /[{,]\s*["']studio["']\s*(?::|$)/i.test(text)
}
