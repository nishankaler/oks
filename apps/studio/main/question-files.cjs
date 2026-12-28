const { validateImages } = require('./context.cjs')
const { redact } = require('./stream.cjs')
function questionReply(reply, form) {
  if (!reply || typeof reply !== 'object') return { text: 'Question skipped.' }
  const { attachments = [], ...answers } = reply
  if (!Array.isArray(attachments) || attachments.length > 4)
    throw Error('Choose up to four answer attachments.')
  const images = []
  const files = attachments.map((f) => {
    const field = form.properties[f.key]
    if (
      !Object.hasOwn(form.properties, f.key) ||
      field.type !== 'string' ||
      field.oneOf?.length ||
      typeof f.name !== 'string' ||
      f.name.length > 240
    )
      throw Error('Attach files to custom answers only.')
    const row = { answer: f.key, name: f.name }
    if (f.image) {
      images.push(f.image)
      row.image = images.length
    } else {
      if (typeof f.text !== 'string' || f.text.includes('\0'))
        throw Error('Choose a text document or supported image.')
      row.text = f.text
    }
    return row
  })
  const text = redact(JSON.stringify(files.length ? { ...answers, files } : answers))
  if (files.length && text.length > 16000) throw Error('The answer and attachments are too long.')
  return { text, images: validateImages(images) }
}
module.exports = { questionReply }
