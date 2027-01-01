const fs = require('node:fs')
const path = require('node:path')
const { dialog, shell } = require('electron')
const { Scripts } = require('./extensions.cjs')
const { Machines } = require('./machines.cjs')
const { Media } = require('./media.cjs')
const { management } = require('./management.cjs')
const { redact } = require('./stream.cjs')
const { localPath, Library } = require('./library.cjs')
const { showApp } = require('./mcp-view.cjs')
const logs = []
function log(event, text = '') {
  logs.push([new Date().toISOString(), event, redact(String(text)).slice(0, 1600)].join(' ').trim())
  if (logs.length > 1500) logs.shift()
}
function desktop(context) {
  const { parent, agent, models, vault, cli, ask, connections, busy, emit, schedules } = context
  const { home, library } = agent
  const scripts = new Scripts(home),
    media = new Media(home, models, ask),
    machines = new Machines(home, ask)
  const manage = (cli.manage = management({ ...context, logs, scripts, machines }))
  const shellJobs = new (require('./jobs.cjs').Jobs)(ask)
  connections.notify = (message) => emit({ method: 'connection/event', params: { message } })
  Object.assign(agent, { scripts, media, machines, shellJobs, localClient: cli })
  agent.tools.searchWeb = (id, query, signal) =>
    require('./search.cjs').searchWeb(models, ask, id, query, signal)
  agent.tools.searchWebAvailable = () =>
    models.list().find((row) => row.protocol === 'responses' && row.base)?.id
  const drafts = new Map()
  const draftDir = path.join(home, 'drafts')
  const draftFile = (id) => {
    if (
      !/^(?:local-)?[a-f0-9-]{1,60}$/.test(id) ||
      (!library.data.projects.some((p) => p.id === id) && !library.data.chats.some((c) => c.id === id))
    )
      throw Error('Unknown draft.')
    return path.join(draftDir, id + '.enc')
  }
  const jobs = () => [...scripts.jobs.values(), ...media.jobs.values()]
  return {
    shutdown() {
      for (const file of drafts.values()) fs.rmSync(file, { force: true })
      shellJobs.close()
      machines.forwards.dispose()
      scripts.close()
      for (const job of media.jobs.values()) job.cancel()
    },
    busy: () => jobs().length > 0 || shellJobs.list().some((j) => j.status === 'running'),
    handlers: {
      shellJobs: () => shellJobs.list(),
      stopJob: (id) => shellJobs.rows.get(id)?.cancel(),
      watchService(id) {
        const row = connections.rows.find((r) => r.id === id)
        if (!row) throw Error('Choose a saved server.')
        row.watch = !row.watch
        connections.save()
        return row.watch
      },
      async reload() {
        if (
          agent.active.size ||
          agent.consults.size ||
          connections.pending.size ||
          jobs().length ||
          context.signingIn()
        )
          throw Error('Finish active requests before reloading configuration.')
        const next = new Library(home)
        const configs = [vault, models, connections, schedules, scripts, machines]
        const all = configs.map((store) =>
          fs.existsSync(store.file) ? JSON.parse(fs.readFileSync(store.file, 'utf8')) : []
        )
        if (!all.every(Array.isArray)) throw Error('Invalid Studio configuration.')
        for (const id of agent.grants.keys()) agent.disableFullAccess(id)
        scripts.close()
        vault.credentials.clear()
        models.credentials.clear()
        connections.close()
        configs.forEach((store, i) => (store[store === vault ? 'keys' : 'rows'] = all[i]))
        library.data = next.ensureSelection()
        emit({ method: 'keys/updated', params: {} })
        log('Configuration reloaded')
        return library.data
      },
      logs(action) {
        if (action === 'clear') logs.length = 0
        return logs
      },
      async saveLogs() {
        if (
          !(await ask(
            'Export Studio logs?',
            'Process, renderer and request errors may contain private text or file paths. Review the file before sharing.',
            'Choose location'
          ))
        )
          return
        const { filePath } = await dialog.showSaveDialog(parent(), { defaultPath: 'OpenKey Studio.log' })
        if (filePath) fs.writeFileSync(filePath, logs.join('\n') + '\n', { mode: 0o600 })
        return !!filePath
      },
      clearDraft(id) {
        fs.rmSync(draftFile(id), { force: true })
      },
      saveDraft(id, text) {
        const file = draftFile(id)
        if (!text) {
          fs.rmSync(file, { force: true })
          return
        }
        const storage = require('electron').safeStorage
        if (typeof text !== 'string' || text.length > 100000)
          throw Error('Unable to securely store this draft.')
        fs.mkdirSync(draftDir, { recursive: true, mode: 0o700 })
        const encrypted = require('./credentials.cjs').withoutPrompt(() => {
          if (!storage.isEncryptionAvailable()) throw Error('Draft storage locked.')
          return storage.encryptString(text)
        })
        fs.writeFileSync(file + '.tmp', encrypted, { mode: 0o600 })
        fs.renameSync(file + '.tmp', file)
      },
      loadDraft(id) {
        const file = draftFile(id)
        if (!fs.existsSync(file)) return ''
        if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 500000) throw Error('Invalid draft.')
        const data = fs.readFileSync(file)
        return require('./credentials.cjs').withoutPrompt(() =>
          require('electron').safeStorage.decryptString(data)
        )
      },
      async draftEditor(action, id) {
        if (action === 'start') {
          if (typeof id !== 'string' || id.length > 100000) throw Error('Choose a shorter draft.')
          const key = require('node:crypto').randomUUID(),
            file = path.join(home, 'Draft-' + key + '.txt')
          fs.writeFileSync(file, id, { flag: 'wx', mode: 0o600 })
          drafts.set(key, file)
          await require('node:util').promisify(require('node:child_process').execFile)('/usr/bin/open', [
            '-t',
            file,
          ])
          return key
        }
        const file = drafts.get(id)
        if (!file) throw Error('Draft unavailable.')
        let result
        if (action === 'load') {
          const stat = fs.lstatSync(file)
          if (!stat.isFile() || stat.nlink !== 1 || stat.size > 400000)
            throw Error('Choose a shorter text draft.')
          result = fs.readFileSync(file, 'utf8')
        }
        fs.rmSync(file, { force: true })
        drafts.delete(id)
        return result
      },
      guide: () => fs.readFileSync(path.join(__dirname, '../build/guide.md'), 'utf8'),
      async office(id, rel) {
        const file = await localPath(library.project(id).root, rel)
        if (
          !/\.(docx?|xlsx?|pptx?|rtf|pages|numbers|key|pdf|png|jpe?g|gif|webp|heic|mp4|mov|m4v|mp3|wav|m4a|epub)$/i.test(
            file
          ) ||
          !fs.statSync(file).isFile()
        )
          throw Error('Choose a supported document or media file.')
        parent().previewFile(file)
      },
      checkUpdates: () => require('./management.cjs').latestRelease(require('../package.json').version),
      upgrade: () => manage(['upgrade']),
      restartService: () => manage(['service', 'restart']),
      machines: (...args) => machines.operation(library, args),
      remote: (...args) => machines.run(...args),
      mediaList: () => media.list(),
      mediaRead: (name) => media.read(name),
      mediaReveal: (name) => shell.showItemInFolder(media.file(name)),
      generate: (options) => media.create(options),
      jobs: () => jobs().map(({ label, id }) => ({ label, id })),
      cancelJob: (id) =>
        jobs()
          .find((row) => row.id === id)
          ?.cancel(),
      execute: (source, input) => scripts.execute(source, input),
      invoke: (...args) => scripts.invoke(...args),
      async extensions(action, id) {
        if (!action) return scripts.list()
        let file
        if (action === 'add') {
          file = (
            await dialog.showOpenDialog(parent(), {
              title: 'Install a Studio extension',
              properties: ['openFile'],
              filters: [{ name: 'Studio extension', extensions: ['json'] }],
            })
          ).filePaths[0]
          if (!file) return scripts.list()
        }
        return scripts.change(action, id, ask, file)
      },
      apps: () =>
        connections
          .list()
          .flatMap(({ id, name, provider, apps, connected }) =>
            apps.map((tool) => ({ server: id, tool, name, provider, connected }))
          ),
      async openApp(server, tool, thread, id) {
        const item =
          thread &&
          agent
            .history(thread)
            .flatMap((t) => t.items)
            .find((i) => i.id === id)
        const data = item?.view
        if (data && (data.server !== server || data.tool !== tool)) throw Error('Choose the original tool.')
        return showApp({ ask, connections, server, tool, input: data?.input, result: data?.result })
      },
    },
  }
}
module.exports = { desktop, log }
