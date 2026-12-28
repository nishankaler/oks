const { spawn } = require('node:child_process')
const { splitReadAloudSpans } = require('./shared/readAloud.mjs')
let current
function stopReading(id) {
  if (current && (!id || id === current.id)) {
    current.cancelled = true
    current.proc?.kill()
  }
}
async function narrate(id, text, rate) {
  if (typeof id !== 'string' || !id || typeof text !== 'string' || !text.trim() || text.length > 500000)
    throw Error('Choose a shorter reply to read.')
  const args = [130, 175, 225, 275].includes(rate) ? ['-r', String(rate)] : []
  stopReading()
  const job = { id }
  current = job
  try {
    for (const span of splitReadAloudSpans(text.replaceAll('[[', '[ ['))) {
      if (job.cancelled) return
      await new Promise((resolve, reject) => {
        const proc = (job.proc = spawn('/usr/bin/say', args, {
          stdio: ['pipe', 'ignore', 'ignore'],
          env: { PATH: '/usr/bin:/bin' },
        }))
        proc.on('error', reject)
        proc.stdin.on('error', () => {})
        proc.on('close', (code) =>
          code === 0 || job.cancelled
            ? resolve()
            : reject(Error('Check your macOS spoken content settings.'))
        )
        proc.stdin.end(span.text)
      })
    }
  } finally {
    if (current === job) current = null
  }
}
module.exports = { narrate, stopReading }
