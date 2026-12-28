// Imported servers are hints only. Keep launch arguments, paths, environment,
// initialization options and all other executable settings out of the pack.
const record = (value) =>
  !!value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
const sensitive =
  /(?:secret|password|credential|token|api[_-]?key|authorization|bearer|openkey_p1|ok_live_p1|github_pat_|gh[pousr]_|sk-[a-z0-9_-]{12}|AKIA[A-Z0-9]{16})/i
const validLanguageId = (value) =>
  typeof value === 'string' &&
  /^[a-z][a-z0-9_+-]{0,63}$/i.test(value) &&
  !sensitive.test(value) &&
  !['constructor', 'prototype'].includes(value)
const runner =
  /^(?:sh|bash|dash|zsh|fish|cmd|powershell|pwsh|osascript|env|exec|sudo|open|node|nodejs|npm|npx|pnpm|yarn|bunx?|deno|ruby|perl|python\d*|pip\d*|uvx?|java|php|lua|docker|podman|curl|wget|ssh)$/i

function suggestion(name, row) {
  if (!validLanguageId(name) || !record(row) || !record(row.extensionToLanguage)) return null
  const { command, transport } = row
  if (
    !validLanguageId(command) ||
    runner.test(command) ||
    (transport !== undefined && transport !== 'stdio')
  )
    return null
  const extensionToLanguage = {}
  for (const [ext, language] of Object.entries(row.extensionToLanguage).slice(0, 64)) {
    // Case is significant for servers such as clangd (.c versus .C).
    if (
      ext.length <= 32 &&
      /^(?:\.[a-z0-9][a-z0-9_+-]*)+$/i.test(ext) &&
      !sensitive.test(ext) &&
      validLanguageId(language)
    )
      extensionToLanguage[ext] = language
  }
  return Object.keys(extensionToLanguage).length ? { name, command, extensionToLanguage } : null
}

function languageSuggestions(data) {
  if (!record(data)) return []
  const declarations = Object.hasOwn(data, 'lspServers') ? data.lspServers : data
  if (!record(declarations)) return []
  return Object.entries(declarations)
    .slice(0, 100)
    .map(([name, row]) => suggestion(name, row))
    .filter(Boolean)
}

// Shared by the picker and native review. Revalidate saved plugin data and prefer
// the longest matching suffix so a declaration file can have its own language.
function matchingLanguageServers(rows, file) {
  if (!Array.isArray(rows) || typeof file !== 'string' || !file) return []
  const matches = []
  for (const row of rows) {
    const server = suggestion(row?.name, row)
    if (!server) continue
    const extensions = Object.keys(server.extensionToLanguage)
    const key = extensions.sort((a, b) => b.length - a.length).find((ext) => file.endsWith(ext))
    if (!key) continue
    const label = row.packName
    const packName =
      typeof label === 'string' && /^[\p{L}\p{N} ._+-]{1,120}$/u.test(label) && !sensitive.test(label)
        ? label
        : 'Imported plugin'
    matches.push({
      packName,
      name: server.name,
      command: server.command,
      languageId: server.extensionToLanguage[key],
    })
  }
  return matches
}

module.exports = { languageSuggestions, matchingLanguageServers, validLanguageId }
