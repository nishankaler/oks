const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')

const locations = ['/Applications', path.join(os.homedir(), 'Applications')].map((dir) =>
  path.join(dir, 'RobloxStudio.app/Contents/MacOS/StudioMCP')
)

function gameDev(connections, video) {
  const code = fs.readFileSync(path.join(__dirname, 'roblox.luau'), 'utf8')
  const pointer = fs.readFileSync(path.join(__dirname, 'roblox-pointer.luau'), 'utf8')
  const saved = () =>
    connections.rows.find(
      (row) => locations.includes(row.command) && !row.args?.length && !row.url && !row.app && !row.secret
    )
  let pending
  async function connect(command) {
    const previous = saved()
    if (previous?.disabled) await connections.toggle(previous.id)
    const signal = AbortSignal.timeout(30000)
    const row =
      previous || (await connections.add({ name: 'Roblox Studio', type: 'stdio', command }, signal))
    const entry = await connections.get(row.id, false, signal)
    connections.changed?.()
    if (!entry.tools.some((t) => t.name === 'list_roblox_studios')) {
      await entry.client.close()
      throw Error('No Studio tools available. Enable MCP in Roblox Studio and reconnect.')
    }
    // The proxy can return its cached catalog before Studio registers a window.
    for (let attempt = 0; attempt < 12; attempt++) {
      const result = await status()
      if (result.studios.length || attempt === 11) return result
      await wait(500, undefined, { signal })
    }
  }

  async function status() {
    const row = saved()
    const entry = row && !row.disabled && connections.active.get(row.id)
    const installed = locations.some((file) => fs.existsSync(file))
    if (!entry) return { installed, studios: [], tools: [] }
    const tools = entry.tools
    if (!tools.some((t) => t.name === 'list_roblox_studios')) return { installed, studios: [], tools: [] }
    const result = await invoke(entry, 'list_roblox_studios', {})
    const windows = JSON.parse(result.text).studios
    if (!Array.isArray(windows)) throw Error('Unable to list Studio windows.')
    // A Studio start page can register before the actual place on reconnect.
    const studios = windows.filter((window) => window.name || window.mode !== 'Unavailable')
    return { installed, studios, tools, id: row.id, name: row.name }
  }

  return async (action, input = {}, frame) => {
    const row = saved()
    const command = [row?.command, ...locations].find((file) => file && fs.existsSync(file))
    if (action === 'launch') {
      if (!command) throw Error('Install Roblox Studio in Applications first.')
      const error = await require('electron').shell.openPath(path.resolve(command, '../../..'))
      if (error) throw Error(error)
      return
    }
    if (action === 'status') return status()
    if (action === 'resume' && (!row || row.disabled || connections.active.has(row.id) || !command))
      return status()
    if (action === 'connect' || action === 'resume') {
      if (!command) throw Error('Roblox Studio with StudioMCP is required.')
      pending ??= connect(command).finally(() => {
        pending = undefined
      })
      return pending
    }
    if (action === 'disconnect') {
      if (row && !row.disabled) await connections.toggle(row.id)
      connections.changed?.()
      return status()
    }
    const entry = row && !row.disabled && connections.active.get(row.id)
    if (!entry || input.connection !== row.id || !input.studio) throw Error('Reconnect Roblox Studio.')
    const run = (tool, args) => invoke(entry, tool, { ...args, studio_id: input.studio })
    if (action === 'pointer') {
      const data = JSON.stringify(JSON.stringify(input.point))
      const result = await run('execute_luau', {
        datamodel_type: 'Client',
        code: 'local point = game:GetService("HttpService"):JSONDecode(' + data + ')\n' + pointer,
      })
      if (result.text !== 'ok') throw Error(result.text || 'Playtest input unavailable.')
      return
    }
    if (action === 'camera') {
      const vector = (value) => {
        if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite))
          throw Error('Invalid camera coordinates.')
        return 'Vector3.new(' + value.join(',') + ')'
      }
      // Keep high-frequency edits short. Both vectors contain only finite numbers.
      await run('execute_luau', {
        datamodel_type: 'Edit',
        code:
          'local c=workspace.CurrentCamera local p=' +
          vector(input.center) +
          ' game:GetService("TweenService"):Create(c,TweenInfo.new(0.042,Enum.EasingStyle.Linear),{CFrame=CFrame.lookAt(' +
          vector(input.eye) +
          ',p),Focus=CFrame.new(p)}):Play()',
      })
      return
    }
    if (action === 'video' || action === 'region') {
      const { studios } = await status()
      const studio = studios.find((item) => item.id === input.studio)
      if (!studio?.name || studios.some((item) => item.id !== studio.id && item.name === studio.name))
        throw Error('Choose a uniquely named Roblox place for video.')
      const model = studio.mode === 'Play' ? 'Client' : 'Edit'
      if (input.model !== model) return { changing: true }
      const result = await run('execute_luau', {
        datamodel_type: model,
        code: 'local v = workspace.CurrentCamera.ViewportSize return game:GetService("HttpService"):JSONEncode({width=v.X,height=v.Y})',
      })
      const size = JSON.parse(result.text)
      if (!(size.width > 0 && size.height > 0)) throw Error('Show the Roblox 3D viewport first.')
      return video.prepare(frame, studio.name, size, action === 'video')
    }
    if (action === 'tool') {
      if (input.name === 'list_roblox_studios') return invoke(entry, input.name, {})
      return run(input.name, input.args)
    }
    if (action === 'explore') {
      // User text stays inside a quoted JSON string, never a Luau expression.
      const data = JSON.stringify(JSON.stringify(input.request))
      const result = await run('execute_luau', {
        datamodel_type: 'Edit',
        code: 'local request = game:GetService("HttpService"):JSONDecode(' + data + ')\n' + code,
      })
      if (!result.text.startsWith('{')) throw Error(result.text || 'No data returned from Studio.')
      const dataModel = JSON.parse(result.text)
      if (dataModel.missing && input.request.action)
        throw Error('Instance moved or removed. Refresh Explorer.')
      return dataModel
    }
    throw Error('Unknown GameDev action.')
  }
}

async function invoke(entry, name, args) {
  if (!entry.tools.some((t) => t.name === name)) throw Error('Tool unavailable. Reconnect Roblox Studio.')
  const result = await entry.client.callTool({ name, arguments: args }, undefined, {
    timeout: name === 'list_roblox_studios' ? 6000 : 120000,
  })
  const text = result.content
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n')
  if (result.isError) throw Error(text || 'Studio could not complete this action.')
  const images = result.content
    .filter((item) => item.type === 'image' && /^image\/(jpeg|png|webp)$/.test(item.mimeType))
    .map((item) => 'data:' + item.mimeType + ';base64,' + item.data)
  return { text: text || JSON.stringify(result.structuredContent) || '', images }
}

module.exports = { gameDev }
