const fs = require('node:fs')
const path = require('node:path')
const { promisify } = require('node:util')
const run = promisify(require('node:child_process').execFile)
const { app, dialog, shell, safeStorage } = require('electron')

function compareVersions(a, b) {
  if (![a, b].every((x) => /^\d+\.\d+\.\d+$/.test(x))) throw Error('Expected a stable Studio version.')
  const [x, y] = [a, b].map((s) => s.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}
async function latestRelease(version) {
  const url = 'https://api.github.com/repos/nishankaler/oks/releases/latest'
  const res = await fetch(url, {
    redirect: 'error',
    cache: 'no-store',
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'OpenKey-Studio' },
    signal: AbortSignal.timeout(12000),
  })
  if (res.status === 404)
    return {
      current: version,
      message: 'No public release is available. You can choose a local app below.',
    }
  if (!res.ok) throw Error('Could not check releases. GitHub returned HTTP ' + res.status + '.')
  const release = await require('./media.cjs').limited(res, 2000000)
  const next = String(release.tag_name || '').replace(/^v/, '')
  const newer = compareVersions(next, version) > 0
  const asset = release.assets?.find(
    (a) =>
      a.name.endsWith(process.arch + '.zip') &&
      a.browser_download_url?.startsWith('https://github.com/nishankaler/oks/releases/download/')
  )
  return {
    current: version,
    version: next,
    newer,
    download: newer ? asset?.browser_download_url : undefined,
    message: newer ? 'Studio ' + next + ' is available.' : 'Studio ' + version + ' is up to date.',
  }
}
async function verify(file) {
  if (!file.endsWith('.app') || !fs.lstatSync(file).isDirectory())
    throw Error('Select a Studio app bundle.')
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', file])
  const property = async (key) =>
    (
      await run('/usr/bin/plutil', [
        '-extract',
        key,
        'raw',
        '-o',
        '-',
        path.join(file, 'Contents/Info.plist'),
      ])
    ).stdout.trim()
  if ((await property('CFBundleIdentifier')) !== require('../package.json').studioBundleId)
    throw Error('Choose an OpenKey Studio build.')
  return property('CFBundleShortVersionString')
}
async function install(action, parent, ask, busy) {
  if (!app.isPackaged || busy()) throw Error('Use the packaged app and finish active work first.')
  const current = path.resolve(process.execPath, '../../..')
  const before = await verify(current)
  if (action === 'uninstall') {
    if (
      !(await ask(
        'Move Studio to Trash?',
        current + '\nYour projects, settings and history will stay on this Mac.',
        'Move to Trash'
      )) ||
      busy()
    )
      return
    await shell.trashItem(current)
    setTimeout(() => app.quit(), 600)
    return 'Moved to Trash'
  }
  const file = (
    await dialog.showOpenDialog(parent, {
      title: 'Choose a newer Studio app',
      filters: [{ name: 'Application', extensions: ['app'] }],
      properties: ['openFile'],
    })
  ).filePaths[0]
  if (!file) return
  const version = await verify(file)
  if (compareVersions(version, before) <= 0) throw Error('Choose a newer stable build.')
  if (
    !(await ask(
      'Install Studio ' + version + '?',
      file +
        '\n\nOnly install builds from a source you trust. Local signatures check file integrity and do not establish publisher identity. The previous version will go to Trash.',
      'Install'
    ))
  )
    return
  const stage = fs.mkdtempSync(path.join(path.dirname(current), '.studio-'))
  const next = path.join(stage, 'New.app'),
    backup = path.join(stage, 'Previous.app')
  try {
    await run('/usr/bin/ditto', [file, next])
    if ((await verify(next)) !== version || busy())
      throw Error('The build or workspace changed. Try again.')
    fs.renameSync(current, backup)
    try {
      fs.renameSync(next, current)
    } catch (e) {
      fs.renameSync(backup, current)
      throw e
    }
    await shell.trashItem(backup)
    setTimeout(() => {
      app.relaunch()
      app.quit()
    }, 600)
    return 'Installed ' + version
  } finally {
    if (!fs.existsSync(backup)) fs.rmSync(stage, { recursive: true, force: true })
  }
}
function management({
  handlers,
  agent,
  vault,
  models,
  cli,
  ask,
  parent,
  busy,
  scripts,
  machines,
  emit,
  logs,
}) {
  const save = async (defaultPath) => (await dialog.showSaveDialog(parent(), { defaultPath })).filePath
  async function credentials(action) {
    if (!safeStorage.isEncryptionAvailable() || busy())
      throw Error('Finish running work and unlock secure storage.')
    if (action === 'export') {
      if (
        !(await ask(
          'Save encrypted credentials?',
          'This archive contains all saved model credentials for this macOS account. Keep it private.',
          'Choose location'
        ))
      )
        return
      const file = await save('OpenKey Studio.keys')
      if (!file) return
      const bytes = safeStorage.encryptString(
        JSON.stringify({
          type: 'studio-models-v1',
          keys: vault.keys.filter((row) => !row.sessionOnly),
          rows: models.rows,
        })
      )
      fs.writeFileSync(file, bytes, { mode: 0o600 })
      return 'Saved encrypted model credentials.'
    }
    if (action !== 'import') throw Error('Choose auth import or export.')
    const file = (
      await dialog.showOpenDialog(parent(), {
        title: 'Restore encrypted credentials',
        properties: ['openFile'],
      })
    ).filePaths[0]
    if (!file) return
    if (fs.statSync(file).size > 8000000) throw Error('Invalid credential archive.')
    const { type, keys, rows } = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)))
    if (type !== 'studio-models-v1' || !Array.isArray(keys) || !Array.isArray(rows))
      throw Error('Invalid credential archive.')
    const merge = (old, more) => [...new Map([...more, ...old].map((row) => [row.id, row])).values()]
    const restored = merge(vault.keys, keys),
      direct = merge(models.rows, rows)
    for (const key of keys) {
      if (!key || typeof key.secret !== 'string' || !key.secret || key.sessionOnly)
        throw Error('This archive contains temporary access. Sync your OpenKey models instead.')
      if (!/^(openkey_p1|ok_live_p1)\./.test(safeStorage.decryptString(Buffer.from(key.secret, 'base64'))))
        throw Error('Invalid key.')
    }
    for (const row of rows) {
      if (!row?.id?.startsWith('provider-') || typeof row.secret !== 'string' || !row.secret) throw Error('Invalid provider.')
      require('./models.cjs').providerValue(
        row,
        safeStorage.decryptString(Buffer.from(row.secret, 'base64'))
      )
    }
    if (
      (await ask(
        'Restore model access?',
        direct.length +
          restored.length -
          models.rows.length -
          vault.keys.length +
          ' additional records. Existing credentials take precedence.',
        'Restore'
      )) &&
      !busy()
    ) {
      vault.save(merge(vault.keys, keys))
      models.save(merge(models.rows, rows))
      emit({ method: 'keys/updated', params: {} })
      return 'Restored.'
    }
  }
  return async ([name, op, id, value, ...args]) => {
    switch (name) {
      case 'debug':
        if (
          op === 'logs' &&
          (await ask(
            'Export recent Studio logs to this client?',
            'The logs may contain private data.',
            'Export'
          ))
        )
          return logs.slice(-200)
        if (op !== 'heap-dump') break
        if (
          !(await ask(
            'Save a heap snapshot?',
            'This file can include unencrypted credentials, conversations and other private content. Keep it private. Studio may pause during capture.',
            'Choose location'
          ))
        )
          return
        {
          const file = await save('Studio.heapsnapshot')
          if (file) {
            require('node:v8').writeHeapSnapshot(file)
            fs.chmodSync(file, 0o600)
            return 'Saved.'
          }
        }
        return
      case 'upgrade':
      case 'uninstall':
        return install(name, parent(), ask, busy)
      case 'login':
      case 'auth': {
        if ((!op && name === 'auth') || op === 'list')
          return models.list().map(({ id, model, label }) => ({ id, model, label }))
        if (name === 'login' || op === 'login') {
          if (
            !(await ask(
              'Sign in to OpenKey?',
              'A local client requested a model sync. Studio will open your browser if you need to sign in.',
              'Continue'
            ))
          )
            return
          await handlers.signIn()
          emit({ method: 'keys/updated', params: {} })
          return 'Signed in.'
        }
        if (op === 'logout') {
          await handlers.signOut()
          emit({ method: 'keys/updated', params: {} })
          return { saved: vault.keys.length }
        }
        if (op === 'switch') {
          const row = models.list().find((r) => r.id === id)
          if (
            !row ||
            !(await ask(
              'Switch selected model?',
              row.label + ' · ' + row.model + '\n' + (row.base || 'OpenKey'),
              'Switch'
            ))
          )
            return
          emit({ method: 'model/select', params: { id } })
          return { id }
        }
        return credentials(op)
      }
      case 'reload': {
        if (
          !(await ask(
            'Reload Studio configuration?',
            'Reopen saved settings and disconnect active MCP clients.',
            'Reload'
          ))
        )
          return
        await handlers.reload()
        emit({ method: 'library/changed', params: {} })
        return 'Reloaded.'
      }
      case 'session': {
        if (op === 'delete') return { removed: !!(await handlers.deleteChat(id)) }
        if (op === 'import') {
          const added = await handlers.importChat(id)
          if (added) emit({ method: 'library/changed', params: {} })
          return { imported: !!added }
        }
        break
      }
      case 'mcp': {
        if (op === 'add') {
          const input = JSON.parse(id)
          if (!['http', 'stdio'].includes(input.type) || input.token || input.tokenEnv)
            throw Error('Use the desktop for secrets.')
          const saved = await handlers.connectService(input)
          return { connected: !!saved }
        }
        const server = agent.tools.connections.rows.find((r) => r.name === id || r.id === id)
        if (!server) throw Error('Choose an existing connection by name.')
        if (op === 'auth') return handlers.checkService(server.id)
        if (op === 'logout') return handlers.disconnectService(server.id)
        break
      }
      case 'plugin': {
        if (!op) op = 'list'
        if (op === 'add') return handlers.extensions('add')
        if (!['check', 'update', 'list', 'remove'].includes(op)) break
        if (op === 'remove' && (!id || !(await ask('Remove Studio extension?', id, 'Remove')))) return
        const rows = scripts.list().filter((r) => !id || id === r.name || id === r.id)
        if (id && !rows.length) throw Error('Unknown extension.')
        for (const row of rows) if (op !== 'list') await scripts.change(op, row.id, ask)
        return scripts.list()
      }
      case 'machine':
        if (op === 'exec') return machines.run(id, [value, ...args])
        return machines.operation(agent.library, [op, id, value, ...args])
      case 'pair':
        return machines.change('pair', op)
      case 'service':
        if (['stop', 'restart', 'start'].includes(op)) {
          if (op === 'start') return 'Running'
          if (
            !(await ask(
              op === 'stop' ? 'Stop Local commands?' : 'Restart Local commands?',
              'Active clients will disconnect.',
              'Continue'
            ))
          )
            return
          setTimeout(async () => {
            cli.close()
            if (op === 'restart')
              try {
                await cli.start()
              } catch (e) {
                logs.push(e.message)
              }
            emit({ method: 'service/state', params: { enabled: !!cli.server } })
          }, 350)
          return 'Requested ' + op
        }
        if (['get', 'set', 'unset'].includes(op)) return cli.configure(op, id, value)
        break
    }
    throw Error('Unknown Studio command.')
  }
}
module.exports = { management, compareVersions, latestRelease }
