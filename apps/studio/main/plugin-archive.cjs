// Bounded, in-memory reads for data-only VSIX and portable plugin imports.
const fs = require('node:fs')
const { promisify, TextDecoder } = require('node:util')
const { inflateRaw, crc32 } = require('node:zlib')
const inflate = promisify(inflateRaw)
const utf8 = new TextDecoder('utf-8', { fatal: true })
const textLimit = 1024 * 1024
const archiveLimit = 32 * textLimit
function check(ok, message) {
  if (!ok) throw Error(message)
}

// Bound the read itself, including when a file grows while open.
async function readBytes(file, limit) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  const handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const stat = await handle.stat()
    check(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Invalid or oversized extension file.')
    const bytes = Buffer.alloc(stat.size + 1)
    let used = 0
    while (used < bytes.length) {
      const { bytesRead } = await handle.read(bytes, used, bytes.length - used, used)
      if (!bytesRead) break
      used += bytesRead
    }
    check(used === stat.size, 'Extension file changed during import.')
    return bytes.subarray(0, used)
  } finally {
    await handle.close()
  }
}

// Only classic, single-disk ZIPs. Index names without extracting anything.
// Only requested text entries are decompressed, with an independent output cap.
async function openArchive(
  file,
  kind = 'ZIP',
  { archiveBytes = archiveLimit, entryBytes = textLimit } = {}
) {
  const zip = await readBytes(file, archiveBytes)
  const invalid = 'Invalid or unsupported ' + kind + ' archive.'
  let end = zip.length - 22
  const lower = Math.max(0, end - 65535)
  while (end >= lower) {
    if (zip.readUInt32LE(end) === 0x06054b50 && end + 22 + zip.readUInt16LE(end + 20) === zip.length) break
    end--
  }
  check(end >= lower && zip.readUInt32LE(end + 4) === 0, invalid)
  const count = zip.readUInt16LE(end + 10)
  const start = zip.readUInt32LE(end + 16)
  check(
    count > 0 &&
      count <= 8192 &&
      count === zip.readUInt16LE(end + 8) &&
      start + zip.readUInt32LE(end + 12) === end,
    invalid
  )
  const entries = new Map()
  let at = start
  for (let i = 0; i < count; i++) {
    check(at + 46 <= end && zip.readUInt32LE(at) === 0x02014b50, invalid)
    const size = zip.readUInt16LE(at + 28)
    const next = at + 46 + size + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
    const mode = zip.readUInt16LE(at + 40) & 0xf000
    check(
      size > 0 &&
        size <= 1024 &&
        next <= end &&
        zip.readUInt16LE(at + 34) === 0 &&
        !(zip.readUInt16LE(at + 8) & 1) &&
        [0, 0x4000, 0x8000].includes(mode),
      invalid
    )
    const name = utf8.decode(zip.subarray(at + 46, at + 46 + size))
    check(
      !/[\\:\x00-\x1f\x7f]/.test(name) &&
        !name.startsWith('/') &&
        !name.split('/').some((s) => s === '..' || s === '.') &&
        !entries.has(name),
      invalid
    )
    entries.set(name, at)
    at = next
  }
  check(at === end, invalid)
  async function read(name, maxSize = entryBytes) {
    const entry = entries.get(name)
    check(entry !== undefined, 'Missing ' + kind + ' contribution file.')
    const method = zip.readUInt16LE(entry + 10)
    const compressed = zip.readUInt32LE(entry + 20)
    const length = zip.readUInt32LE(entry + 24)
    const offset = zip.readUInt32LE(entry + 42)
    check(
      (method === 0 || method === 8) &&
        length > 0 &&
        length <= Math.min(entryBytes, maxSize) &&
        compressed <= 2 * entryBytes &&
        offset + 30 <= start &&
        zip.readUInt32LE(offset) === 0x04034b50 &&
        zip.readUInt16LE(offset + 6) === zip.readUInt16LE(entry + 8) &&
        zip.readUInt16LE(offset + 8) === method,
      invalid
    )
    const nameEnd = offset + 30 + zip.readUInt16LE(offset + 26)
    const data = nameEnd + zip.readUInt16LE(offset + 28)
    check(data + compressed <= start && utf8.decode(zip.subarray(offset + 30, nameEnd)) === name, invalid)
    const bytes = zip.subarray(data, data + compressed)
    const decoded = method === 0 ? bytes : await inflate(bytes, { maxOutputLength: length })
    check(decoded.length === length && crc32(decoded) === zip.readUInt32LE(entry + 16), invalid)
    return decoded
  }
  return { names: [...entries.keys()], read }
}

// Resolve either a package at the archive root or one enclosing directory.
// Names are virtual paths only. Nothing is inflated to the filesystem.
async function packageReader(file) {
  const { names, read } = await openArchive(file)
  const files = names.filter(
    (name) =>
      !name.endsWith('/') &&
      !name.startsWith('__MACOSX/') &&
      !name.endsWith('/.DS_Store') &&
      name !== '.DS_Store'
  )
  const [first] = files[0]?.split('/') || []
  const wrapper =
    first &&
    !['skills', 'commands', 'prompts', 'agents', 'rules', 'instructions', 'output-styles'].includes(
      first
    ) &&
    !first.startsWith('.') &&
    files.every((key) => key.startsWith(first + '/'))
      ? first + '/'
      : ''
  const present = new Set()
  const dirs = new Map()
  for (const key of files) {
    const relative = key.slice(wrapper.length)
    const parts = relative.split('/')
    check(parts.length <= 64 && parts.every(Boolean), 'Invalid plugin ZIP layout.')
    present.add(relative)
    let parent = ''
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i]
      const folder = i < parts.length - 1
      if (!dirs.has(parent)) {
        check(dirs.size < 16384, 'Too many folders in plugin ZIP.')
        dirs.set(parent, new Map())
      }
      const siblings = dirs.get(parent)
      if (siblings.has(name))
        check(siblings.get(name).isDirectory() === folder, 'Conflicting plugin ZIP paths.')
      else siblings.set(name, { name, isDirectory: () => folder, isFile: () => !folder })
      parent += (parent ? '/' : '') + name
    }
  }
  return {
    entries: (dir) => [...(dirs.get(dir)?.values() || [])],
    read: async (name, limit) => {
      if (!present.has(name)) throw Object.assign(Error('Missing plugin file.'), { code: 'ENOENT' })
      return read(wrapper + name, limit)
    },
  }
}
module.exports = { openArchive, packageReader, readBytes }
