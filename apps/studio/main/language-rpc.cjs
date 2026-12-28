const { spawn } = require('node:child_process')
const { env } = require('./environment.cjs')

const maxFrame = 1024 * 1024
const maxHeader = 1024

// One outstanding query. Neither stderr nor remote error bodies reach logs or the renderer.
function connect(bin, args, root, publish, ended) {
  let child
  try {
    child = spawn(bin, args, {
      cwd: root,
      shell: false,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        HOME: env.HOME,
        USER: env.USER,
        TMPDIR: env.TMPDIR,
        LANG: env.LANG,
        PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
      },
    })
  } catch {
    throw Error('Could not start the selected language server.')
  }
  let pending,
    stopped = false,
    sequence = 0,
    budget = 16 * maxFrame,
    frames = 4096
  const lifetime = setTimeout(() => close('Language server reached its 15-minute limit.'), 900000)
  lifetime.unref()
  function close(reason = 'Language server stopped.') {
    if (stopped) return
    stopped = true
    clearTimeout(lifetime)
    clearTimeout(pending?.timer)
    pending?.reject(Error(reason))
    pending = null
    // Include workers even when a server exits without waiting for them.
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {}
    }
    child.stdin.destroy()
    child.stdout.destroy()
    ended()
  }
  const failed = () => close('Language server disconnected. Check the executable and arguments.')
  child.on('error', failed)
  child.on('exit', failed)
  child.stdin.on('error', failed)
  child.stdout.on('error', failed)
  child.stdout.on('end', failed)

  function send(packet) {
    if (stopped) throw Error('Language server stopped.')
    const body = JSON.stringify({ jsonrpc: '2.0', ...packet })
    const length = Buffer.byteLength(body)
    if (length > 2 * maxFrame || child.stdin.writableLength > 2 * maxFrame) {
      close()
      throw Error('Language server input limit reached.')
    }
    child.stdin.write('Content-Length: ' + length + '\r\n\r\n' + body)
  }
  function request(method, params, ms = 10000) {
    if (pending || stopped) throw Error('Language server is busy or unavailable.')
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => close('Language server timed out.'), ms)
      pending = { id, timer, resolve, reject }
      try {
        send({ id, method, params })
      } catch {
        failed()
      }
    })
  }
  function receive(msg) {
    if (--frames < 0 || msg?.jsonrpc !== '2.0') return failed()
    if ('method' in msg) {
      // Never dispatch actions, apply edits, open files, register capabilities or return configuration.
      if ('id' in msg) {
        if (!Number.isSafeInteger(msg.id) && !(typeof msg.id === 'string' && msg.id.length <= 128))
          return failed()
        send({ id: msg.id, error: { code: -32601, message: 'Method not supported' } })
      } else if (msg.method === 'textDocument/publishDiagnostics') publish(msg.params)
      return
    }
    if (!pending || msg.id !== pending.id) return
    const current = pending
    pending = null
    clearTimeout(current.timer)
    if ('error' in msg || !('result' in msg))
      current.reject(
        Error(
          msg.error?.code === -32601
            ? 'This server does not support the request.'
            : 'The language server could not complete the request.'
        )
      )
    else current.resolve(msg.result)
  }

  // Frame by byte count so split multibyte text and coalesced messages both work.
  const buffer = Buffer.alloc(maxFrame + maxHeader)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let used = 0,
    offset = 0,
    end = 0
  child.stdout.on('data', (chunk) => {
    try {
      budget -= chunk.length
      if (budget < 0) return close('Language server output limit reached.')
      for (let i = 0; i < chunk.length && !stopped;) {
        if (!offset) {
          buffer[used++] = chunk[i++]
          if (used > maxHeader) return failed()
          if (used < 4 || buffer.readUInt32BE(used - 4) !== 0x0d0a0d0a) continue
          const lines = buffer.toString('latin1', 0, used - 4).split('\r\n')
          const lengths = lines.filter((line) => /^Content-Length:/i.test(line))
          if (lengths.length !== 1 || !/^Content-Length: *\d{1,7}$/i.test(lengths[0])) return failed()
          const length = Number(lengths[0].split(':')[1])
          if (!length || length > maxFrame) return close('Invalid language server frame size.')
          offset = used
          end = offset + length
        }
        const n = chunk.copy(buffer, used, i, Math.min(chunk.length, i + end - used))
        used += n
        i += n
        if (used === end) {
          receive(JSON.parse(decoder.decode(buffer.subarray(offset, end))))
          used = offset = 0
        }
      }
    } catch {
      close('Invalid language server message.')
    }
  })
  async function shutdown(uri) {
    try {
      send({ method: 'textDocument/didClose', params: { textDocument: { uri } } })
      await request('shutdown', null, 500)
      send({ method: 'exit' })
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 150)),
      ])
    } catch {
    } finally {
      close()
    }
  }
  return { close, request, shutdown, notify: (method, params) => send({ method, params }) }
}
module.exports = { connect }
