const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const { archive } = require('./archive.cjs')
const { markdown } = require('./context.cjs')
const { profiles } = require('./profiles.cjs')
const { totals } = require('./metrics.cjs')

// One request per local socket. Clients never receive encrypted configuration, tool logs or credentials.
class LocalCommands {
  constructor({ agent, ask, connections, navigate, version, tools, panel }) {
    Object.assign(this, { agent, ask, connections, navigate, version, tools, panel })
    this.folder = path.join(agent.home, 'cli')
    this.socket = path.join(this.folder, 'studio.sock')
    this.clients = new Set()
    this.config = path.join(agent.home, 'service.json')
    this.options = fs.existsSync(this.config) ? JSON.parse(fs.readFileSync(this.config, 'utf8')) : {}
  }
  configure(action, key, value) {
    const defaults = { maxClients: 12, timeout: 15 }
    if (action === 'get' && !key) return { ...defaults, ...this.options }
    if (!Object.hasOwn(defaults, key)) throw Error('Use maxClients or timeout (seconds).')
    if (action === 'get') return this.options[key] ?? defaults[key]
    if (action === 'unset') delete this.options[key]
    else {
      const n = Number(value)
      if (!Number.isInteger(n) || n < 1 || n > (key === 'timeout' ? 300 : 64))
        throw Error('Use 1–64 clients or a 1–300 second timeout.')
      this.options[key] = n
    }
    fs.writeFileSync(this.config, JSON.stringify(this.options), { mode: 0o600 })
    if (this.server) this.server.maxConnections = this.configure('get', 'maxClients')
    return this.configure('get')
  }
  async start() {
    if (this.server) return
    if (Buffer.byteLength(this.socket) >= 104) throw Error('The local command socket path is too long.')
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 })
    const stat = fs.lstatSync(this.folder)
    if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
      throw Error('Use a private Studio command directory.')
    if (fs.lstatSync(this.socket, { throwIfNoEntry: false })?.isSocket()) fs.unlinkSync(this.socket)
    const server = net.createServer((connection) => {
      this.clients.add(connection)
      connection.once('close', () => this.clients.delete(connection))
      connection.on('error', () => connection.destroy())
      connection.setTimeout(this.configure('get', 'timeout') * 1000, () => connection.destroy())
      let buffer = ''
      connection.setEncoding('utf8')
      connection.on('data', async (data) => {
        buffer += data
        if (
          buffer.length >
          (buffer.startsWith('["acp-prompt",')
            ? 8500000
            : buffer.startsWith('["transfer","write",')
              ? 5800000
              : 64000)
        )
          return connection.destroy()
        if (!buffer.includes('\n')) return
        connection.pause()
        connection.setTimeout(0)
        try {
          const args = JSON.parse(buffer)
          if (!Array.isArray(args) || args.some((a) => typeof a !== 'string'))
            throw Error('Invalid arguments.')
          const result = await this.command(args, () => !connection.destroyed && this.server === server)
          connection.end(JSON.stringify({ result }) + '\n')
        } catch (e) {
          connection.end(JSON.stringify({ error: e.message }) + '\n')
        }
      })
    })
    server.maxConnections = this.configure('get', 'maxClients')
    this.server = server
    try {
      await new Promise((resolve, reject) => server.once('error', reject).listen(this.socket, resolve))
    } catch (e) {
      this.server = null
      throw e
    }
  }
  close() {
    for (const client of this.clients) client.destroy()
    this.server?.close()
    this.server = null
  }
  async command([name, id, value, ...args], live = () => true) {
    const { agent, ask } = this
    const { library, vault } = agent
    switch (name) {
      case 'project':
        return require('./cli-project.cjs').projectCommand(this, id, value, args, live)
      case 'action':
        if (value !== undefined) throw Error('Choose one desktop command from action list.')
        return require('./cli-project.cjs').desktopAction(this, id, live)
      case 'panel': {
        const { panels } = require('./cli-project.cjs')
        if (value !== undefined) throw Error('Choose a panel from panel list.')
        if (!id || id === 'list') return panels
        if (!panels.includes(id)) throw Error('Choose a panel from panel list.')
        this.panel(id)
        return { requested: id }
      }
      case 'service':
        if (!id || id === 'status') return this.command(['status'])
        return this.manage([name, id, value, ...args])
      case 'debug':
        if (id === 'agents') return this.command(['agents', value], live)
        if (id === 'paths') return { data: agent.home, socket: this.socket }
        if (!id || id === 'config')
          return {
            version: this.version,
            service: this.configure('get'),
            models: vault.list().length,
            connections: this.connections.list().length,
          }
        return this.manage([name, id, value, ...args])
      case 'session':
        if (id === 'new' || id === 'fork') {
          const old = id === 'fork' ? library.chat(value) : null
          const project = library.project(old?.project || value)
          const model = old?.model || args[0]
          if (!vault.list().some((m) => m.id === model)) throw Error('Choose a connected model.')
          if (
            !(await ask(
              old ? 'Fork this chat?' : 'Create a new local chat?',
              (project.noFolder ? 'Chat without a folder' : project.root) +
                '\n' +
                (old?.title || 'An editor or command client requested a Studio session.'),
              'Create'
            )) ||
            !live()
          )
            throw Error('Cancelled.')
          if (old) {
            const result = await require('./commands.cjs').command(
              { library, agent, ask },
              'fork',
              value,
              project.id
            )
            const chat = library.chat(result.selected)
            agent.emit({ method: 'chat/updated', params: { threadId: chat.id, chat } })
            return { id: chat.id }
          }
          const chat = {
            id: 'local-' + require('node:crypto').randomUUID(),
            title: 'Editor chat',
            model,
            profile: 'explore',
            mode: 'read',
            project: project.id,
            updated: Date.now(),
          }
          library.data.chats.unshift(chat)
          library.save()
          agent.emit({ method: 'chat/updated', params: { threadId: chat.id, chat } })
          return { id: chat.id }
        }
        if (!id || id === 'list') return this.command(['sessions', value], live)
        if (id === 'export' || id === 'open') return this.command([id, value, ...args], live)
        return this.manage([name, id, value, ...args])
      case 'transfer':
        return require('./transfers.cjs').fileRequest(library, ask, [id, value, ...args])
      case 'status':
        return { version: this.version, active: [...agent.active.keys()] }
      case 'projects':
        return library.data.projects.map(({ id, name, root, noFolder }) =>
          noFolder ? { id, name, noFolder: true, root: '' } : { id, name, root }
        )
      case 'models':
        return vault.list().map(({ id, model, label }) => ({ id, model, label }))
      case 'mcp':
        if (id && id !== 'list') return this.manage([name, id, value, ...args])
        return this.connections
          .list()
          .map(({ name, tools, connected, disabled }) => ({ name, tools, connected, disabled }))
      case 'agents':
        return (await profiles(agent.home, library.project(id).noFolder ? null : library.project(id).root)).map(({ id, name, readOnly }) => ({
          id,
          name,
          readOnly: !!readOnly,
        }))
      case 'stats':
        return totals(agent, id, Number(value) || 0)
      case 'sessions':
        return library.data.chats
          .filter((c) => !id || c.project === id)
          .map(({ id, project, title, updated, archived, model }) => ({
            model,
            id,
            project,
            title,
            updated,
            archived: !!archived,
          }))
      case 'open':
        this.navigate(library.chat(id))
        return { id }
      case 'export': {
        const chat = library.chat(id)
        if (
          !(await ask(
            'Export to a local command?',
            chat.title + '\nA command-line client requested this transcript.',
            'Export'
          ))
        )
          throw Error('Export cancelled.')
        return value === 'json' ? archive(chat, agent.history(id)) : markdown(chat, agent.history(id))
      }
      case 'stop': {
        const chat = library.chat(id)
        const job = agent.active.get(id)
        if (
          !job ||
          !(await ask('Stop this reply?', chat.title, 'Stop')) ||
          job !== agent.active.get(id) ||
          !live()
        )
          throw Error('No reply stopped.')
        agent.stop(id)
        return { id }
      }
      case 'build':
      case 'continue-build':
      case 'acp-prompt':
      case 'continue':
      case 'run': {
        const acp = name === 'acp-prompt'
        const images = acp ? require('./context.cjs').validateImages(JSON.parse(args[2])) : []
        const edit = name === 'build' || name === 'continue-build' || (acp && args[0] === 'build')
        const existing = acp || name === 'continue' || name === 'continue-build' ? library.chat(id) : null
        const project = library.project(existing?.project || id)
        const model = vault.list().find((k) => k.id === (existing && !acp ? existing.model : value))
        const text = acp ? args[1].trim() : (existing ? [value, ...args] : args).join(' ').trim()
        if (!text || !model || text.length > 20000 || existing?.archived)
          throw Error('Choose a model, an active project or chat, and a short prompt.')
        const detail = [
          project.noFolder ? 'Chat without a folder' : project.root,
          existing?.title,
          model.model + ' · ' + (model.base || 'OpenKey'),
          edit
            ? 'A local client requested edits with Pico. Studio will review commands and edits. Replies go to that client. Model requests may incur charges.'
            : 'A local command requested a read-only chat. The response will go to that process. Model requests may incur charges.',
          images.length ? images.length + ' image attachments' : '',
          text,
        ]
          .filter(Boolean)
          .join('\n\n')
        if (!(await ask('Start this local request?', detail, 'Run')) || !live())
          throw Error('Run cancelled.')
        const chat = await agent.send({
          id: existing?.id,
          project: project.id,
          model: model.id,
          mode: edit ? 'edit' : 'read',
          profile: edit ? 'build' : 'explore',
          images,
          text,
        })
        agent.emit({ method: 'chat/updated', params: { threadId: chat.id, chat } })
        this.navigate(chat)
        const controller = agent.active.get(chat.id)
        if (!live()) agent.stop(chat.id)
        while (controller && agent.active.get(chat.id) === controller && live())
          await new Promise((resolve) => setTimeout(resolve, 120))
        if (!live()) {
          if (controller && agent.active.get(chat.id) === controller) agent.stop(chat.id)
          return
        }
        const turn = agent.history(chat.id).at(-1)
        return {
          id: chat.id,
          status: turn?.status,
          text: turn?.items.findLast((i) => i.type === 'agentMessage')?.text || '',
        }
      }
      default:
        if (this.manage) return this.manage([name, id, value, ...args])
        throw Error('Unknown Studio command.')
    }
  }
}
module.exports = { LocalCommands }
