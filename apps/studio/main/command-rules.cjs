function commandPrefixes(value) {
  if (typeof value !== 'string') return []
  return value
    .split(/\r?\n/)
    .slice(0, 100)
    .map((prefix) => prefix.trim())
    .filter((prefix) => prefix && prefix.length <= 1000 && !prefix.includes('\0'))
}
function matchesCommandPrefix(prefixes, command) {
  if (typeof command !== 'string') return false
  const text = command.trimStart()
  return prefixes.some(
    (prefix) => text === prefix || text.startsWith(prefix + ' ') || text.startsWith(prefix + '\t')
  )
}
function commandDecision(command, allow, deny) {
  const text = typeof command === 'string' ? command.trimStart() : ''
  if (matchesCommandPrefix(commandPrefixes(deny), text)) return 'deny'
  if (matchesCommandPrefix(commandPrefixes(allow), text)) return 'allow'
  return 'ask'
}
module.exports = { commandPrefixes, commandDecision }
