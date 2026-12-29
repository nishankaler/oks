const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { redact } = require('./stream.cjs')
const { randomUUID } = require('node:crypto')
const valid = (alias) => typeof alias === 'string' && /^[a-zA-Z0-9][\w.-]{0,126}$/.test(alias)
// The saved client and the fixed relay must agree on which Studio profile
// owns the socket. Only packaged code goes into this command. Requests and
// all project data travel separately over stdin.
function relayRequest(resolveSocket) {
  let body = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (text) => (body += text))
  process.stdin.on('end', () => {
    try {
      const socket = require('node:net').connect(resolveSocket())
      socket.on('connect', () => socket.write(body))
      socket.on('error', () => (process.exitCode = 1))
      socket.pipe(process.stdout)
    } catch (error) {
      process.stdout.write(JSON.stringify({ error: error.message }))
    }
  })
}
const { studioSocket } = require('./openkey-cli.cjs')
const script = '(' + relayRequest.toString() + ')(' + studioSocket.toString() + ')'
const relay =
  'PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" node -e ' + "'" + script.replaceAll("'", "'\\''") + "'"
function remote(host, args, signal) {
  if (
    !valid(host) ||
    !args.every((v) => typeof v === 'string') ||
    Buffer.byteLength(JSON.stringify(args)) > (args[0] === 'transfer' ? 5800000 : 63000)
  )
    throw Error('Invalid host or request.')
  return new Promise((resolve, reject) => {
    const proc = spawn(
      '/usr/bin/ssh',
      [
        '-T',
        '-o',
        'BatchMode=yes',
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        'ConnectTimeout=8',
        '-o',
        'ClearAllForwardings=yes',
        '-o',
        'ForwardAgent=no',
        '--',
        host,
        relay,
      ],
      { signal: AbortSignal.any([AbortSignal.timeout(600000), ...(signal ? [signal] : [])]) }
    )
    let data = ''
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk) => {
      data += chunk
      if (data.length > 5800000) proc.kill()
    })
    proc.stderr.resume()
    proc.once('error', reject)
    proc.stdin.on('error', reject)
    proc.once('close', (code) => {
      try {
        if (code !== 0 || data.length > 5800000) throw Error()
        const reply = JSON.parse(data)
        if (reply.error) return reject(Error(redact(String(reply.error)).slice(0, 500)))
        resolve(reply.result)
      } catch {
        reject(
          Error(
            'Cannot reach Studio on ' +
              host +
              '. Check trusted SSH access, Node and Local commands on the other Mac.'
          )
        )
      }
    })
    proc.stdin.end(JSON.stringify(args) + '\n')
  })
}
class Machines {
  constructor(home, ask, transport = remote) {
    this.forwards = new (require('./transfers.cjs').Forwards)()
    this.ask = ask
    this.transport = transport
    this.file = path.join(home, 'machines.json')
    this.rows = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : []
  }
  async operation(library, [action, id, a, b, direction], signal) {
    switch (action) {
      case 'copy':
      case 'move':
        return require('./transfers.cjs').transfer(this, library, action, id, a, signal)
      case 'forward':
        return this.forwards.open(this, id, Number(a), Number(b), direction === 'reverse')
      case 'forwards':
        return this.forwards.list()
      case 'unforward':
        return this.forwards.close(id)
      default:
        return this.change(action, id, a)
    }
  }
  async change(action, id, alias) {
    const row = this.rows.find((r) => r.id === id || r.host === id)
    if (!action || action === 'list') return this.rows
    if (action === 'remove') {
      if (!row) throw Error('Unknown machine.')
      if (!(await this.ask('Remove paired Mac?', row.host, 'Remove'))) return this.rows
      for (const f of this.forwards.list()) if (f.host === row.host) this.forwards.close(f.id)
      this.rows = this.rows.filter((r) => r !== row)
    } else if (['pair', 'add', 'update'].includes(action)) {
      const host = action === 'update' ? alias || row?.host : id
      if (!valid(host) || (action === 'update' && !row))
        throw Error('Use an existing, trusted SSH host alias.')
      if (
        !(await this.ask(
          'Pair with ' + host + '?',
          'Studio will contact this Mac using your existing SSH configuration and check its local Studio service.',
          'Connect'
        ))
      )
        return this.rows
      const status = await this.transport(host, ['status'])
      if (!/^\d+\.\d+\.\d+/.test(status?.version)) throw Error('Invalid Studio service.')
      const entry = { id: row?.id || randomUUID(), host, version: status.version, checked: Date.now() }
      this.rows = [entry, ...this.rows.filter((r) => r !== row && r.host !== host)]
    } else throw Error('Unknown machine operation.')
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.rows), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
    return this.rows
  }
  async run(id, args, signal) {
    const row = this.rows.find((r) => r.id === id || r.host === id)
    if (
      !row ||
      !Array.isArray(args) ||
      !['projects', 'models', 'sessions', 'status', 'run', 'continue', 'stop', 'open', 'export'].includes(
        args[0]
      )
    )
      throw Error('Choose a paired Mac and supported command.')
    if (
      !(await this.ask(
        'Contact ' + row.host + '?',
        args.join('\n') +
          '\n\nStudio will send this request over SSH. Returned information will be available to the caller.',
        'Send'
      ))
    )
      throw Error('Cancelled.')
    return this.transport(row.host, args, signal)
  }
}
module.exports = { Machines, remote, valid }
