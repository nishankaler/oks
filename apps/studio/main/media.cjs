const path = require('node:path')
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { endpoint } = require('./models.cjs')
const { headers } = require('./protocols.cjs')
const { redact } = require('./stream.cjs')

async function limited(response, max, json = true) {
  if (!response.ok)
    throw Error('Provider returned HTTP ' + response.status + '. Check model access and request settings.')
  const chunks = []
  let size = 0
  for await (const bytes of response.body) {
    if ((size += bytes.length) > max) throw Error('Provider response too large.')
    chunks.push(bytes)
  }
  const buf = Buffer.concat(chunks)
  return json ? JSON.parse(buf.toString()) : buf
}
class Media {
  constructor(home, models, ask) {
    this.dir = path.join(home, 'media')
    this.models = models
    this.ask = ask
    this.jobs = new Map()
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
  }
  list() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => /^[a-f0-9-]{36}\.(mp4|png|jpg|webp)$/.test(f))
      .map((name) => ({ name, time: fs.statSync(path.join(this.dir, name)).mtimeMs }))
      .sort((a, b) => b.time - a.time)
  }
  file(name) {
    if (!this.list().some((row) => row.name === name)) throw Error('Media unavailable.')
    const file = path.join(this.dir, name)
    if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 64000000)
      throw Error('Invalid media file.')
    return file
  }
  read(name) {
    const ext = name.split('.').pop()
    return (
      'data:' +
      (ext === 'mp4' ? 'video/mp4' : ext === 'jpg' ? 'image/jpeg' : 'image/' + ext) +
      ';base64,' +
      fs.readFileSync(this.file(name), 'base64')
    )
  }
  async create({ provider, model, kind, prompt, audio }, parentSignal) {
    if (!['image', 'video', 'dictation'].includes(kind) || !/^[\w./:-]{1,150}$/.test(model || ''))
      throw Error('Choose a media type and model ID.')
    if (kind === 'dictation') {
      if (!(audio instanceof Uint8Array) || !audio.length || audio.length > 16000000)
        throw Error('Record up to 16 MB of speech.')
    } else if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000)
      throw Error('Describe the result in up to 8,000 characters.')
    if (!provider?.startsWith('provider-')) throw Error('Connect a compatible direct provider in Settings.')
    const { base, key, protocol } = this.models.read(provider)
    if (!['chat', 'responses'].includes(protocol || 'chat'))
      throw Error('Choose a compatible Chat or Responses endpoint.')
    const url =
      endpoint(base) +
      { image: '/images/generations', video: '/videos', dictation: '/audio/transcriptions' }[kind]
    const detail = [
      url,
      model,
      'This request may incur charges.',
      kind === 'dictation' ? 'Send your recording for transcription.' : prompt,
    ].join('\n\n')
    if (!(await this.ask('Send ' + kind + ' request?', detail, 'Send'))) throw Error('Cancelled.')
    const id = randomUUID(),
      controller = new AbortController()
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(600000),
      ...(parentSignal ? [parentSignal] : []),
    ])
    this.jobs.set(id, { id, label: kind + ' · ' + model, cancel: () => controller.abort() })
    const request = (suffix = '', body) =>
      fetch(url + suffix, {
        method: body ? 'POST' : 'GET',
        headers: {
          ...headers(protocol, key),
          ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        },
        signal,
        body,
        redirect: 'error',
        cache: 'no-store',
      })
    try {
      let bytes, ext
      if (kind === 'image') {
        const result = await limited(await request('', JSON.stringify({ model, prompt, n: 1 })), 32000000)
        const encoded = result.data?.[0]?.b64_json
        if (typeof encoded !== 'string')
          throw Error('Choose an image provider returning base64 image data.')
        bytes = Buffer.from(encoded, 'base64')
        if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ext = 'png'
        else if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') ext = 'jpg'
        else if (bytes.subarray(8, 12).toString() === 'WEBP') ext = 'webp'
        else throw Error('Expected PNG, JPEG or WebP.')
      } else {
        const form = new FormData()
        form.set('model', model)
        if (kind === 'dictation') {
          form.set('file', new Blob([audio], { type: 'audio/webm' }), 'voice.webm')
          const result = await limited(await request('', form), 256000)
          if (typeof result.text !== 'string') throw Error('No transcription received.')
          return redact(result.text)
        }
        form.set('prompt', prompt)
        let video = await limited(await request('', form), 256000)
        if (!/^[\w-]{1,128}$/.test(video.id || '')) throw Error('Missing provider job ID.')
        const suffix = '/' + video.id
        while (['queued', 'in_progress', 'pending', 'processing'].includes(video.status)) {
          await delay(3000, null, { signal })
          video = await limited(await request(suffix), 256000)
        }
        if (video.status !== 'completed') throw Error('Video was not completed.')
        bytes = await limited(await request(suffix + '/content'), 64000000, false)
        if (bytes.subarray(4, 8).toString() !== 'ftyp') throw Error('Expected an MP4 video.')
        ext = 'mp4'
      }
      const name = id + '.' + ext
      fs.writeFileSync(path.join(this.dir, name), bytes, { flag: 'wx', mode: 0o600 })
      return name
    } finally {
      this.jobs.delete(id)
    }
  }
}
module.exports = { Media, limited }
