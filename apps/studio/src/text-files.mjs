import safety from '../main/shared/text-safety.cjs'

// Use the browser's user-selected File objects only. Never retain paths or acquire directory access.
export async function readTextFiles(input) {
  const files = Array.from(input)
  if (!files.length || files.length > 6) throw Error('Choose up to six text files.')
  let left = 32000
  const result = []
  for (const file of files) {
    const { name, size } = file
    if (
      !name ||
      name.length > 180 ||
      name.startsWith('.') ||
      /[\\/\r\n\x60]/.test(name) ||
      safety.privateName.test(name) ||
      safety.unsafe(name) ||
      /\.(?:key|pem|p12|pfx|crt|der|p8|jks|kdbx|enc|env)$/i.test(name)
    )
      throw Error('Choose visible text files without keys, passwords or private data.')
    if (size > 128000 || !size || /^(image|video|audio)\//.test(file.type))
      throw Error('Select nonempty text files up to 128 KB each. Attach images separately.')
    let body
    try {
      body = new TextDecoder('utf-8', { fatal: true })
        .decode(await file.arrayBuffer())
        .replace(/\r\n?/g, '\n')
    } catch {
      throw Error('Choose readable UTF-8 text files.')
    }
    if (!body.trim() || safety.unsafe(body))
      throw Error(
        'This selection contains empty, binary or potentially sensitive content. Review the files first.'
      )
    left -= body.length
    if (left < 0) throw Error('Choose up to 32,000 characters of text in total.')
    result.push({ name, body })
  }
  return result
}

export function addTextFiles(draft, files) {
  const chunks = files.map(({ name, body }) => {
    // Use a longer fence than any run inside the selected text.
    const length = (body.match(/~{3,}/g) || []).reduce((n, value) => Math.max(n, value.length + 1), 3)
    const fence = '~'.repeat(length)
    return ['File `' + name + '`', fence, body, fence].join('\n')
  })
  const text = [draft, ...chunks].filter(Boolean).join('\n\n')
  if (text.length > 100000) throw Error('Shorten the draft before adding these files.')
  return text
}
