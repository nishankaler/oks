// Import only visible conversation text from user-selected exports. Never follow
// links in manifests, unpack attachments or execute anything from an archive.
const path = require('node:path')
const { setImmediate } = require('node:timers/promises')
const { openArchive, readBytes } = require('./plugin-archive.cjs')
const { unsafe } = require('./shared/text-safety.cjs')
const { sensitive } = require('./plugin-declarations.cjs')

const mb = 1024 * 1024
const entryBytes = 64 * mb
const supported = /^(?:conversations?(?:[-_]\d+)?|memories|custom_instructions|projects)\.json$/i
const single = /(?:^|\/)(conversations|projects)\/[a-f0-9-]{20,50}\.json$/i

// Treat suspected credentials as a reason to withhold the entire message.
// The exporter can put credentials on several lines (e.g. private keys).
function portable(text) {
  if (typeof text !== 'string' || !text.trim()) return ''
  return unsafe(text) || sensitive(text) ? '[Sensitive text omitted]' : text
}

function dated(role, text, date) {
  const time =
    typeof date === 'number' ? new Date(date * 1000) : new Date(typeof date === 'string' ? date : '')
  return { role, text, ...(Number.isFinite(time.getTime()) && { created: time.toISOString() }) }
}

function conversation(row) {
  const turns = []
  function add(role, body, date) {
    const text = portable(body)
    if (!text) return
    if (role === 'user' || !turns.length || turns.at(-1).length >= 100) turns.push([])
    turns.at(-1).push(dated(role, text, date))
  }

  // ChatGPT exports are trees. Follow the selected branch to avoid merging
  // edits, discarded responses or alternate histories into one conversation.
  const mapping = row?.mapping
  if (mapping && typeof mapping === 'object' && !Array.isArray(mapping)) {
    const branch = []
    const seen = new Set()
    let id = row.current_node ?? Object.keys(mapping).at(-1)
    while (typeof id === 'string') {
      if (seen.has(id) || !Object.hasOwn(mapping, id)) throw Error('Invalid chat branch.')
      seen.add(id)
      const node = mapping[id]
      if (node?.message) branch.push(node.message)
      id = node?.parent
    }
    for (const message of branch.reverse()) {
      const role = message.author?.role
      if (
        !['user', 'assistant'].includes(role) ||
        message.metadata?.is_visually_hidden_from_conversation ||
        (message.recipient && message.recipient !== 'all') ||
        (message.channel && message.channel !== 'final') ||
        !['text', 'multimodal_text'].includes(message.content?.content_type) ||
        !Array.isArray(message.content.parts)
      )
        continue
      add(
        role,
        message.content.parts.filter((part) => typeof part === 'string').join('\n'),
        message.create_time
      )
    }
  } else if (Array.isArray(row?.chat_messages)) {
    for (const message of row.chat_messages) {
      if (!['human', 'assistant'].includes(message?.sender)) continue
      const body =
        Array.isArray(message.content) && message.content.length
          ? message.content
              .filter((p) => p?.type === 'text' && typeof p.text === 'string')
              .map((p) => p.text)
              .join('\n')
          : message.text
      add(message.sender === 'human' ? 'user' : 'assistant', body, message.created_at)
    }
  }
  if (!turns.length) throw Error('No visible messages.')
  const source = mapping ? 'ChatGPT' : 'Claude'
  const title = (portable(row.title) || portable(row.name) || turns[0][0].text)
    .replace(/\s+/g, ' ')
    .slice(0, 78)
  return { format: 'openkey/1', title: source + ' · ' + title, turns }
}

function context(file, value) {
  const blocks = []
  // Plain personal notes stay in a read-only chat. An export cannot install
  // itself as global instructions or change model or permission settings.
  const rows = Array.isArray(value) ? value : Array.isArray(value?.memories) ? value.memories : [value]
  for (const row of rows) {
    const text = []
    if (file === 'memories.json') {
      text.push(
        typeof row === 'string' ? row : (row?.memory ?? row?.text ?? row?.content),
        row?.conversations_memory
      )
      if (row?.project_memories && typeof row.project_memories === 'object')
        for (const note of Object.values(row.project_memories)) text.push(note)
      if (Array.isArray(row?.memory_files)) for (const note of row.memory_files) text.push(note?.content)
    } else if (file === 'projects.json') {
      text.push(row?.name, row?.description, row?.prompt_template, row?.instructions)
      if (Array.isArray(row?.docs)) for (const note of row.docs) text.push(note?.content)
    } else {
      text.push(
        row?.about_user_message,
        row?.about_model_message,
        row?.user_profile,
        row?.user_instructions
      )
    }
    for (const entry of text) {
      const body = portable(entry)
      if (body) blocks.push([{ role: 'user', text: body }])
    }
  }
  if (!blocks.length) throw Error('No supported context.')
  const name =
    file === 'projects.json'
      ? 'Project notes'
      : file === 'memories.json'
        ? 'Memories'
        : 'Custom instructions'
  return { format: 'openkey/1', title: 'Imported · ' + name, turns: blocks }
}

async function* entries(file) {
  if (/\.json$/i.test(file)) {
    yield [path.basename(file), await readBytes(file, entryBytes)]
    return
  }
  if (!/\.zip$/i.test(file)) throw Error('Choose a chat export.')
  const zip = await openArchive(file, 'chat export', { archiveBytes: 256 * mb, entryBytes })
  const names = zip.names.filter((name) => supported.test(path.posix.basename(name)) || single.test(name))
  if (!names.length) throw Error('No supported chat export.')
  let remaining = 256 * mb
  for (const name of names) {
    const bytes = await zip.read(name, remaining)
    remaining -= bytes.length
    const category = single.exec(name)?.[1]
    yield [category ? category + '.json' : path.posix.basename(name), bytes]
  }
}

// A bad entry must never cause another provider's chats to be lost. Results
// contain counts only. Parse errors can contain excerpts of private text.
async function importExports(files, accept) {
  let skipped = 0
  for (const file of files) {
    try {
      for await (const [filename, bytes] of entries(file)) {
        try {
          const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
          const name = filename.toLowerCase()
          if (['memories.json', 'projects.json', 'custom_instructions.json'].includes(name)) {
            accept(context(name, value), true)
            continue
          }
          const rows = Array.isArray(value)
            ? value
            : Array.isArray(value?.conversations)
              ? value.conversations
              : [value]
          if (!rows.length) skipped++
          for (const row of rows) {
            await setImmediate()
            try {
              accept(conversation(row), false)
            } catch (error) {
              if (error.code) throw error
              skipped++
            }
          }
        } catch (error) {
          if (error.code && error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error
          skipped++
        }
      }
    } catch (error) {
      if (['ENOSPC', 'EROFS', 'EDQUOT'].includes(error.code))
        throw Error('Studio could not save the import. Check available storage.')
      skipped++
    }
  }
  return skipped
}

module.exports = { importExports, portable }
