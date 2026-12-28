const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { localPath } = require('./library.cjs')
const hash = (data) => createHash('sha256').update(data).digest('hex')
const limit = 4 * 1024 * 1024
async function fileRequest(library, ask, [op, project, relative, payload]) {
  const { root, noFolder } = library.project(project)
  if (noFolder) throw Error('Open a project folder to transfer files.')
  if (!relative || relative.includes('\0') || /\s$/.test(relative) || /[\r\n]/.test(relative))
    throw Error('Choose a file inside an open project.')
  const file = path.join(root, relative)
  const folder = await localPath(root, path.dirname(relative))
  if (folder !== path.dirname(file) || path.resolve(root, relative) !== file || path.isAbsolute(relative))
    throw Error('Invalid target.')
  // Apply project path exclusions to new names as well as existing files.
  await localPath(root, relative).catch((e) => {
    if (e.code !== 'ENOENT' || op !== 'write') throw e
  })
  if (!['read', 'write', 'remove'].includes(op)) throw Error('Unknown file operation.')
  const data = op === 'write' ? Buffer.from(payload, 'base64') : null
  if (data && data.length > limit) throw Error('Use a file up to 4 MB.')
  if (
    !(await ask(
      {
        read: 'Send this file to a command client?',
        write: 'Create a transferred file?',
        remove: 'Delete the original after transfer?',
      }[op],
      file +
        (data ? '\n' + data.length + ' bytes' : '') +
        '\nOnly approve transfers you initiated. The other device may retain a copy.',
      op === 'remove' ? 'Delete' : op === 'read' ? 'Send' : 'Create'
    ))
  )
    throw Error('Transfer declined.')
  if (fs.realpathSync(folder) !== folder || library.project(project).root !== root)
    throw Error('Project changed.')
  if (data) {
    fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 })
    return hash(fs.readFileSync(file))
  }
  const info = fs.lstatSync(file)
  if (!info.isFile() || info.size > limit || info.nlink !== 1 || fs.realpathSync(file) !== file)
    throw Error('Choose an unlinked file up to 4 MB.')
  const bytes = fs.readFileSync(file)
  if (op === 'read') return bytes.toString('base64')
  if (hash(bytes) !== payload) throw Error('Source changed. Kept both files.')
  fs.unlinkSync(file)
  return true
}
async function transfer(machines, library, action, from, to, signal) {
  const parse = (value) => {
    const [, host, project, file] = /^([\w.-]+):([\w-]+)\/(.+)$/.exec(value || '') || []
    if (!host || !file || (host !== 'local' && !machines.rows.some((r) => r.host === host)))
      throw Error('Use local:projectID/file or pairedHost:projectID/file.')
    return { host, project, file }
  }
  const a = parse(from),
    b = parse(to)
  if (a.host === b.host) throw Error('Choose different machines.')
  if (
    !(await machines.ask(
      action === 'move' ? 'Move file between machines?' : 'Copy file between machines?',
      from + '\n→ ' + to + '\nFiles pass through this Mac. Existing files will not be overwritten.',
      action === 'move' ? 'Move' : 'Copy'
    ))
  )
    throw Error('Cancelled.')
  const request = ({ host, project, file }, op, payload) => {
    signal?.throwIfAborted()
    const args = [op, project, file, ...(payload === undefined ? [] : [payload])]
    return host === 'local'
      ? fileRequest(library, machines.ask, args)
      : machines.transport(host, ['transfer', ...args], signal)
  }
  const content = await request(a, 'read')
  if (typeof content !== 'string' || content.length > 5600000) throw Error('Invalid transfer.')
  const expected = hash(Buffer.from(content, 'base64'))
  if ((await request(b, 'write', content)) !== expected) throw Error('Destination verification failed.')
  if (action === 'move') await request(a, 'remove', expected)
  return { from, to }
}
class Forwards {
  rows = new Map()
  list() {
    return [...this.rows.values()].map(({ id, host, from, to, reverse }) => ({
      id,
      host,
      from,
      to,
      reverse,
    }))
  }
  close(id) {
    this.rows.get(id)?.child.kill()
    return this.rows.delete(id)
  }
  dispose() {
    for (const id of this.rows.keys()) this.close(id)
  }
  async open(machines, id, from, to, reverse = false) {
    const host = machines.rows.find((r) => r.host === id || r.id === id)?.host
    if (
      !host ||
      !/^[a-zA-Z0-9][\w.-]{0,126}$/.test(host) ||
      ![from, to].every((v) => Number.isInteger(v) && v >= 1 && v <= 65535)
    )
      throw Error('Choose a paired host and two valid ports.')
    const label =
      (reverse ? host : 'This Mac') + ':' + from + ' → ' + (reverse ? 'This Mac' : host) + ':' + to
    if (
      !(await machines.ask(
        'Forward a loopback port?',
        label + '\nOther users on the listening machine may reach this service until you stop forwarding.',
        'Forward'
      ))
    )
      throw Error('Cancelled.')
    const child = spawn(
      '/usr/bin/ssh',
      [
        '-N',
        '-T',
        '-o',
        'BatchMode=yes',
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'ForwardAgent=no',
        '-o',
        'ConnectTimeout=8',
        reverse ? '-R' : '-L',
        '127.0.0.1:' + from + ':127.0.0.1:' + to,
        '--',
        host,
      ],
      { stdio: 'ignore' }
    )
    const key = randomUUID()
    this.rows.set(key, { id: key, host, from, to, reverse, child })
    child.once('close', () => this.rows.delete(key))
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 1200)
      function fail() {
        clearTimeout(timer)
        reject(Error('Cannot establish this SSH forward. Check the host and ports.'))
      }
      child.once('error', fail)
      child.once('exit', fail)
    })
    return { id: key, label }
  }
}
module.exports = { transfer, fileRequest, Forwards }
