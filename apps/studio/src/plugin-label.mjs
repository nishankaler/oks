// These are host qualifiers on a plugin title, not a claim that OpenKey made
// or supports the plugin. Leave product names and compatibility copy alone.
export function pluginLabel(name) {
  if (!name || /\b(?:only|requires?|needs?|compatible|supports?)\b/i.test(name)) return name
  const title = name
    .replace(/[ _-]+for[ _-]+claude(?:[ _-]+code)?$/i, '')
    .replace(/[ _-]+claude[ _-]+code[ _-]+plugin$/i, '')
    .replace(/ +(?:\((?:for )?claude(?: code)?\)|[·–—|-] +claude code)$/i, '')
  if (!title || title === name) return name
  return slugTitle(title)
}

export function tagLabel(tag) {
  return tag.kind === 'plugin' ? pluginLabel(tag.name) : tag.name
}

export function slugTitle(slug) {
  return /^[a-z0-9-]+$/.test(slug)
    ? slug
        .split('-')
        .map((s) =>
          /^(api|aws|ai|sdk|mcp|lsp|cli|ngs|sql|ui|ux|css|ios|crm)$/.test(s)
            ? s.toUpperCase()
            : s.slice(0, 1).toUpperCase() + s.slice(1)
        )
        .join(' ')
    : slug
}
