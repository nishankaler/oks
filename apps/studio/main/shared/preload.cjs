// Keep the search budget independent of the composer limit. This projection
// is only for local ranking, after checking the entire draft for sensitive text.
function searchText(text) {
  if (text.length <= 12000) return text
  const topic = withoutLogs(text)
  return topic.length <= 12000 ? topic : topic.slice(0, 4000) + '\n' + topic.slice(-7999)
}

function withoutLogs(text) {
  const lines = text.split('\n')
  const out = []
  let log
  for (const line of lines) {
    const fence = /^(~~~|\x60{3})(log|console|output|csv)?\s*$/i.exec(line)
    if (log) {
      if (fence && !fence[2] && fence[1] === log) log = undefined
    } else if (fence?.[2]) log = fence[1]
    else out.push(line)
  }
  return log ? text : out.join('\n')
}

function referenceBlocks(content, index, seen, metrics) {
  if (content.length < 4096 || content.includes('\n\nUser request:\n')) return content
  let start,
    part = 0,
    offset = 0,
    text = ''
  // Pair complete Markdown fences in a single pass. Unclosed blocks and
  // source outside the marked log or data block are always sent verbatim.
  for (const fence of content.matchAll(/^(~~~|\x60{3})([\w-]*)[ \t]*\r?$/gm)) {
    if (!start) {
      start = fence
      part++
      continue
    }
    if (start[1] !== fence[1] || fence[2]) continue
    const open = start
    start = undefined
    const end = fence.index + fence[0].length
    if (end - open.index < 4096 || !/^(?:log|console|output|text|json|diff|patch|csv)$/i.test(open[2]))
      continue
    const block = content.slice(open.index, end)
    const prior = seen.get(block)
    if (!prior) {
      seen.set(block, { index, part })
      continue
    }
    if (prior.index === index) continue
    const reference =
      '[Studio: identical ' +
      open[2] +
      ' block repeated from message ' +
      (prior.index + 1) +
      ', block ' +
      prior.part +
      ']'
    text += content.slice(offset, open.index) + reference
    offset = end
    if (metrics) metrics.reusedChars = (metrics.reusedChars || 0) + block.length - reference.length
  }
  return offset ? text + content.slice(offset) : content
}

// Cloud speculation is a separate permission.
function preemptiveMode(saved, installed) {
  if (!installed) return 'off'
  if (saved == null) return 'balanced'
  return ['balanced', 'aggressive'].includes(saved) ? saved : 'off'
}

function warmRequest({ project, model }) {
  return ['prepareOpenKey', project, model, true]
}

module.exports = {
  preemptiveMode,
  warmRequest,
  draftLimit: 100000,
  shortEditLimit: 96,
  excerptLimit: 6,
  searchText,
  withoutLogs,
  referenceBlocks,
}
