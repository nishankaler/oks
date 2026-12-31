const { preview, localPath } = require('./library.cjs')
const { localURL } = require('./control.cjs')
const fs = require('node:fs/promises')
const { redact } = require('./stream.cjs')
const path = require('node:path')
const { createHash } = require('node:crypto')

function action(row, source) {
  const { name, command, previewUrl } = row || {}
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 80 ||
    typeof command !== 'string' ||
    !command.trim() ||
    command.length > 6000 ||
    /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name + command) ||
    name.includes('\n') ||
    redact(command + name) !== command + name
  )
    return
  let url = ''
  if (typeof previewUrl === 'string' && previewUrl.length <= 2048)
    try {
      url = localURL(previewUrl).href
    } catch {}
  return {
    name: name.trim(),
    command,
    source,
    previewUrl: url,
    setup: row.runOnWorktreeCreate === true,
    cleanup: row.runOnSettle === true,
    stopOnSettle: row.stopOnSettle === true,
  }
}
function packageRunner(data, names) {
  const explicit = /^(npm|yarn|pnpm|bun)(?:@|$)/.exec(data.packageManager)?.[1]
  if (explicit) return explicit
  if (names.has('pnpm-lock.yaml')) return 'pnpm'
  if (names.has('yarn.lock')) return 'yarn'
  if (names.has('bun.lock') || names.has('bun.lockb')) return 'bun'
  return 'npm'
}
function fingerprint(text) {
  return createHash('sha256').update(text).digest('hex')
}
// Only recognized web projects should start a preview. A generic "start"
// script might launch Electron, a worker or an unrelated background service.
const webCommand =
  /(?:^|[\s/])(?:vite(?:\s+(?:dev|serve|preview))?|(?:next|astro|nuxt|remix|gatsby|svelte-kit)\s+(?:dev|develop|start|preview)|react-scripts\s+start|(?:ng|vue-cli-service)\s+serve|webpack(?:-dev-server|\s+serve)|parcel|http-server|live-server|serve|python3?\s+-m\s+http\.server)(?:\s|$)/i
async function launchers(project) {
  let desktop = false,
    framework = false
  const rows = [],
    errors = []
  const entries = await fs.readdir(project.root, { withFileTypes: true })
  const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name))
  const html = names.has('index.html') || entries.some((e) => e.isDirectory() && e.name === 'public')
  for (const source of ['.openkey/actions.json', 't3.json', 'package.json']) {
    try {
      if ((await localPath(project.root, source)) !== path.join(project.root, source)) throw Error()
      const content = await preview(project.root, source)
      const version = fingerprint(content)
      const data = JSON.parse(content)
      let scripts = data?.scripts || []
      if (source === 'package.json') {
        const deps = { ...data.dependencies, ...data.devDependencies }
        desktop = !!deps.electron
        framework = [
          'vite',
          'next',
          'astro',
          'nuxt',
          '@sveltejs/kit',
          'react-scripts',
          '@angular/cli',
          '@vue/cli-service',
          'parcel',
        ].some((name) => deps[name])
        scripts = Object.entries(scripts)
          .filter(([key, value]) => /^[a-zA-Z0-9][\w.:-]*$/.test(key) && typeof value === 'string')
          .map(([name, body]) => ({ name, command: packageRunner(data, names) + ' run ' + name, body }))
      }
      if (!Array.isArray(scripts)) throw Error()
      for (const [i, s] of scripts.slice(0, 50).entries()) {
        const row = action(s, source)
        if (!row) continue
        if (source === 'package.json') {
          if (
            s.body.length > 6000 ||
            redact(s.body) !== s.body ||
            /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(s.body)
          )
            continue
          row.body = s.body
        }
        const build = !row.setup && !row.cleanup && /^build(?:$|[ :.-])/i.test(row.name)
        const body = row.body || row.command
        const web =
          s.autoOpenPreview !== false &&
          !row.setup &&
          !row.cleanup &&
          !build &&
          !!(
            row.previewUrl ||
            (!/\b(?:build|test|check|lint|electron)\b/.test(body) &&
              (webCommand.test(body) ||
                (!desktop &&
                  /^(dev|start|serve)(:web)?$/.test(row.name) &&
                  (framework || html || /^node (?:\.\/)?(?:server|dev)\.[cm]?js$/.test(body)))))
          )
        rows.push({ ...row, id: source + '/' + i, version, build, web })
      }
    } catch (e) {
      if (e.code !== 'ENOENT')
        errors.push('Unable to read ' + source + '. Check the file and scripts list.')
    }
  }
  // Only offer the default Xcode target when xcodebuild can select a single project.
  const xcode = entries.filter((e) => e.isDirectory() && e.name.endsWith('.xcodeproj'))
  const native = []
  if (names.has('Package.swift')) native.push(['Package.swift', 'swift build'])
  if (xcode.length === 1)
    native.push([xcode[0].name + '/project.pbxproj', 'xcodebuild -configuration Debug build'])
  for (const [source, command] of native) {
    try {
      if ((await localPath(project.root, source)) !== path.join(project.root, source)) continue
      const row = action({ name: 'Build', command }, source)
      if (!row || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(source)) continue
      const manifest = await preview(project.root, source)
      const version = fingerprint(manifest)
      rows.push({ ...row, id: source, version, build: true })
      if (source === 'Package.swift' && /\.executable(?:Target)?\s*\(/.test(manifest)) {
        rows.push({ ...row, name: 'Run', command: 'swift run', id: source + '/run', version, build: false })
      }
    } catch {
      errors.push('Unable to read the native build manifest.')
    }
  }
  const candidates = rows.filter((r) => r.web)
  const dev =
    candidates.find((r) => r.previewUrl) ||
    candidates.find((r) => /^dev(:web)?$/.test(r.name)) ||
    candidates.find((r) => r.name === 'start') ||
    candidates[0]
  const build = rows.find(
    (r) =>
      r.build &&
      r.name === 'build' &&
      (framework || /\b(?:vite|astro|react-scripts|parcel|ng) build\b/.test(r.body || ''))
  )
  return { rows, errors, desktop, dev, build }
}
async function currentAction(project, request) {
  const row = (await launchers(project)).rows.find((row) => row.id === request.id)
  if (
    !row ||
    row.version !== request.version ||
    row.command !== request.command ||
    row.body !== request.body ||
    (request.watch && !row.build)
  )
    throw Error('Action changed. Reload the action list.')
  return row
}
// For stock framework scripts, bind to loopback explicitly. Keep any
// custom flags and compound shell commands exactly as the project supplied.
async function webLaunch(row) {
  if (!row.web || row.previewUrl) return { command: row.command, url: row.previewUrl }
  const body = (row.body || row.command).trim()
  if (
    !/^(vite( (dev|serve|preview))?|next (dev|start)|astro (dev|preview)|nuxt dev|react-scripts start|ng serve|vue-cli-service serve|python3? -m http\.server)$/.test(
      body
    )
  )
    return { command: row.command }
  const reserve = require('node:net').createServer()
  await new Promise((ok, fail) => reserve.once('error', fail).listen(0, '127.0.0.1', ok))
  const port = reserve.address().port
  await new Promise((resolve) => reserve.close(resolve))
  const separator = row.command.startsWith('npm run ') ? ' -- ' : ' '
  const host = body.startsWith('next ') ? '--hostname' : '--host'
  const flags = body.startsWith('python')
    ? port + ' --bind 127.0.0.1'
    : host + ' 127.0.0.1 --port ' + port + (body.startsWith('vite') ? ' --strictPort' : '')
  const command =
    body === 'react-scripts start'
      ? 'HOST=127.0.0.1 BROWSER=none PORT=' + port + ' ' + row.command
      : row.command + separator + flags
  return { command, url: 'http://127.0.0.1:' + port }
}
async function approvedCommand(project, request, ask, ready) {
  const row = await currentAction(project, request)
  const repeat = request.watch === true
  const { command, url } = await webLaunch(row)
  const webNotice = row.web
    ? '\n\nStudio will open ' +
      (url || 'the local address reported by this command') +
      ' beside chat. Close the terminal to stop the server.'
    : ''
  const warning = repeat
    ? '\n\nRebuild automatically after chat edits, saves, undo and redo in this project until you close this terminal. Future builds can run changed code without another prompt. Only enable this for trusted projects.'
    : ''
  if (
    !(await ask(
      (repeat ? 'Run and watch ' : 'Run ') + row.name + '?',
      project.root +
        '\n' +
        row.source +
        '\n\n' +
        command +
        (row.body ? '\n' + row.body : '') +
        '\n\nThis command runs with your Mac permissions and can execute other project scripts. Studio cannot undo it.' +
        warning +
        webNotice,
      repeat ? 'Run and rebuild' : 'Run in Terminal'
    ))
  )
    return
  await currentAction(project, request)
  ready?.(url)
  return command
}
// Suggest a fresh loopback address only for a recognized package script.
// This never runs a command. The normal shell and browser approvals still apply.
async function previewPlan(root, styles) {
  const { dev, rows } = await launchers({ root })
  if (dev?.source !== 'package.json' || dev.previewUrl || !/^(dev|serve|start)(:web)?$/.test(dev.name))
    return
  const launch = await webLaunch(dev)
  if (!launch.url) return
  const checks = rows
    .filter(
      (r) =>
        r.source === 'package.json' &&
        /^(?:lint|typecheck|type-check)$/.test(r.name) &&
        /^(?:eslint(?: \.)?|tsc --noEmit)$/.test(r.body)
    )
    .map((r) => r.command)
  const match = styles
    .flatMap((r) => r.lines)
    .map((line) => /@media\b.*?\b(max|min)-width:\s*(\d+)px/.exec(line))
    .find((m) => m && Number(m[2]) > 320 && Number(m[2]) < 2560)
  const at = match && Number(match[2])
  const around = match ? [at, at + (match[1] === 'max' ? 1 : -1)] : [768]
  return { ...launch, checks, widths: [...new Set([390, ...around, 1024, 1440])].sort((a, b) => a - b) }
}
module.exports = { launchers, approvedCommand, currentAction, previewPlan }
