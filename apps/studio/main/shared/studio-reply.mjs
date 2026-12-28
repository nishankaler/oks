// Recognition is deliberately separate from parsing. Never extract and run
// operations out of a transcript, a list of actions or an incomplete object.
export function hasStudioAction(text) {
  return typeof text === 'string' && text.includes('{') && /[{,]\s*["']studio["']\s*(?::|$)/i.test(text)
}

// The local tool bridge can beat the corresponding text on the event stream.
// Place prose before its own calls, leaving other model steps in arrival order.
export function messagePosition(items, item) {
  let i = items.length
  if (item.type === 'agentMessage' && item.messageID) {
    while (i && items[i - 1].messageID === item.messageID && items[i - 1].operation) i--
  }
  return i
}
