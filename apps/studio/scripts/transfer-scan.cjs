#!/usr/bin/env node
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { Migrate } = require('../main/migrate.cjs')
const { PluginPacks } = require('../main/plugin-packs.cjs')

function options(argv) {
  let home
  let json = false
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--home' && argv[index + 1] && !argv[index + 1].startsWith('--')) {
      home = path.resolve(argv[++index])
    } else if (argv[index] === '--json') json = true
    else throw Error('Usage: node transfer-scan.cjs --home <dir> [--json]')
  }
  if (!home) throw Error('Usage: node transfer-scan.cjs --home <dir> [--json]')
  if (!fs.statSync(home).isDirectory()) throw Error('Choose a home directory.')
  return { home, json }
}

async function scan(home) {
  const macSupport = path.join(home, 'Library/Application Support')
  const support = fs.existsSync(macSupport) ? macSupport : path.join(home, '.config')
  const dir = path.join(os.tmpdir(), 'studio-transfer-scan-' + process.pid + '-' + randomUUID())
  const library = { data: { projects: [] } }
  const connections = { list: () => [] }
  const agent = { instructions: '' }
  const packs = new PluginPacks(dir, home)
  const migrate = new Migrate({
    home,
    support,
    dir,
    library,
    connections,
    agent,
    packs,
    claudeStatus: async () => false,
  })
  const result = await migrate.scan()
  return result.sources.map((source) => ({
    source: source.name,
    groups: source.groups.map((group) => ({
      group: group.label,
      items: group.items.map((item) => item.label),
    })),
  }))
}

async function main() {
  const { home, json } = options(process.argv.slice(2))
  const sources = await scan(home)
  if (json) {
    process.stdout.write(JSON.stringify({ sources }, null, 2) + '\n')
    return
  }
  if (!sources.length) {
    process.stdout.write('No supported imports found.\n')
    return
  }
  for (const source of sources) {
    process.stdout.write(source.source + '\n')
    for (const group of source.groups) {
      process.stdout.write('  ' + group.group + '\n')
      for (const item of group.items) process.stdout.write('    ' + item + '\n')
    }
  }
}

main().catch((error) => {
  process.stderr.write(
    error.message.startsWith('Usage:') || error.message === 'Choose a home directory.'
      ? error.message + '\n'
      : 'Transfer scan failed. Check the selected home directory and permissions.\n'
  )
  process.exitCode = 1
})
