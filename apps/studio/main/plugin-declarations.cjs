// Only project portable data into Studio's reviewed pack. No interpolation,
// executable fields, host app identifiers or implicit companion instructions.
const { providers } = require('./shared/apps.cjs')
const { redact } = require('./stream.cjs')

const plain = (s) => !!s && typeof s === 'object' && !Array.isArray(s)
const asList = (value) => (Array.isArray(value) ? value : [value])
const credential =
  /\b(?:github_pat_|gh[pousr]_|sk-(?:proj-)?|sk_live_|xox[baprs]-)[\w-]{12,}|\bbearer\s+[\w.-]{8,}|(?:token|password|secret|api[_-]?key|authorization)["']?\s*[:=]\s*["']?[\w.-]{6,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|:\/\/[^/:\s@]+:[^/\s@]+@/i
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/
const sensitive = (value) => controls.test(value) || credential.test(value) || redact(value) !== value
const label = (s) =>
  typeof s === 'string' && !sensitive(s)
    ? s
        .replace(/[\x00-\x1f]/g, ' ')
        .trim()
        .slice(0, 120)
    : ''

function portablePrompt(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text.length > 4000 || sensitive(text) || /\$(?:[({\d]|[A-Z_][A-Z_0-9]*\b)|\{\{|!\x60|@\{/.test(text))
    return ''
  return text
}

// A component can be a path, an array or a named declaration. Interpret only
// explicit Markdown sources and literal prompts. Never walk arbitrary objects.
function components(key, value, skipped) {
  const result = []
  function component(spec, title = '') {
    if (typeof spec === 'string') {
      if (key === 'prompts' && /\s/.test(spec) && !/^(?:\.{0,2}\/)|\.(?:mdc?|markdown)$/i.test(spec))
        result.push({ prompt: spec })
      else result.push({ path: spec })
      return
    }
    if (
      plain(spec) &&
      !['command', 'script', 'args', 'argv', 'env', 'exec', 'entrypoint'].some((k) =>
        Object.hasOwn(spec, k)
      ) &&
      (!spec.type || ['markdown', 'prompt', 'skill', 'file'].includes(spec.type))
    ) {
      const file = spec.path ?? spec.file ?? spec.source
      if (typeof file === 'string') {
        result.push({ path: file })
        return
      }
      const text = spec.prompt ?? spec.content ?? spec.instructions
      if (typeof text === 'string') {
        if (key === 'prompts') result.push({ prompt: text })
        else if (label(spec.name || title) && portablePrompt(text))
          result.push({ name: label(spec.name || title), instructions: text.trim() })
        else skipped.add('Unnamed, sensitive or dynamic instructions')
        return
      }
    }
    skipped.add('Unsupported ' + key + ' declaration')
  }

  const fields = [
    'path',
    'file',
    'source',
    'content',
    'prompt',
    'instructions',
    'type',
    'command',
    'script',
  ]
  if (plain(value) && !fields.some((k) => Object.hasOwn(value, k))) {
    const entries = Object.entries(value)
    for (const [title, spec] of entries.slice(0, 256)) {
      if (/^(?:args?|argv|env|env_vars|headers|auth|tokens?|password|secrets?|credentials?)$/i.test(title))
        skipped.add('Private or executable settings')
      else component(spec, title)
    }
    if (entries.length > 256) skipped.add('Additional ' + key)
  } else {
    const items = asList(value)
    for (const spec of items.slice(0, 256)) component(spec)
    if (items.length > 256) skipped.add('Additional ' + key)
  }
  return result
}

// Static prompt hooks are separate, user-selected instructions. No matcher,
// event subscription, command, tool invocation or runtime input is preserved.
function manualPrompts(data, skipped) {
  const result = []
  const events = data?.hooks || data
  if (!plain(events)) return result
  for (const [event, groups] of Object.entries(events).slice(0, 32)) {
    if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(event) || sensitive(event)) continue
    for (const group of asList(groups).slice(0, 32)) {
      for (const hook of asList(group?.hooks ?? group).slice(0, 32)) {
        if (hook?.type !== 'prompt') continue
        const text = portablePrompt(hook.prompt)
        if (
          !text ||
          /[$\x60]|(?:^|\n)\s*!/.test(text) ||
          ['command', 'args', 'env', 'script', 'url'].some((k) => Object.hasOwn(hook, k))
        ) {
          skipped.add('Dynamic or sensitive hook prompts')
          continue
        }
        if (result.length === 20) {
          skipped.add('Additional hook prompts')
          return result
        }
        result.push({ name: event + ' (manual prompt)', instructions: text })
      }
    }
  }
  return result
}

// Keep only explicit local Markdown links and inline code references under
// this skill's own references/ directory. Never fetch URLs or traverse links.
function references(body) {
  const names = new Set()
  const pattern =
    /(?:\]\((?:\.\/)?(references\/[\w./+-]{1,240}\.md)\)|\x60(?:\.\/)?(references\/[\w./+-]{1,240}\.md)\x60)/gi
  for (const match of body.matchAll(pattern)) {
    const name = match[1] || match[2]
    if (name.split('/').some((part) => !part || part.startsWith('.') || /^skill\.md$/i.test(part))) continue
    names.add(name)
    if (names.size === 9) break
  }
  return [...names]
}

const normalized = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
function appTitle(value) {
  const title = label(value)
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._&+()-]{0,79}$/u.test(title)) return ''
  if (/^(?:(?:app|connector|host)[_-][\da-f]{10,}|[a-f\d-]{24,})$/i.test(title)) return ''
  return title
}

function appSuggestions(data, fallback, skipped) {
  const result = []
  const rows = Array.isArray(data)
    ? data.map((item) => ['', item])
    : plain(data)
      ? Object.entries(data)
      : []
  for (const [slot, item] of rows.slice(0, 50)) {
    const spec = typeof item === 'string' && !slot ? { name: item } : item
    if (!plain(spec)) continue
    const title = appTitle(spec.displayName || spec.name)
    const hint = appTitle(spec.provider)
    const registered = typeof spec.id === 'string' && spec.id
    if (!registered && !title && !hint) continue
    const alias = slot === spec.id ? '' : appTitle(slot)
    const packName = rows.length === 1 ? appTitle(fallback) : ''
    const names = [hint, title, alias, packName].filter((s) => s && s !== spec.id)
    const provider = names
      .map((value) => Object.keys(providers).find((p) => normalized(p) === normalized(value)))
      .find(Boolean)
    const display = provider || [title, packName, alias].find((s) => s && s !== spec.id)
    // Bare strings may be host identifiers. Resolve only exact catalog matches.
    if (!display || (typeof item === 'string' && !provider)) continue
    result.push({ name: display, ...(provider && { provider }) })
  }
  if (rows.length > 50) skipped.add('Additional app references')
  return result
}
module.exports = {
  plain,
  asList,
  sensitive,
  label,
  portablePrompt,
  components,
  manualPrompts,
  references,
  appSuggestions,
}
