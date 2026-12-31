#!/usr/bin/env node
const os = require('node:os')
const path = require('node:path')
const { Runtimes } = require('../main/runtimes.cjs')
const { ChatGPTAccount } = require('../main/chatgpt-account.cjs')
const { CodexCloud } = require('../main/codex-cloud.cjs')

function parse(argv) {
  let cwd
  let prompt
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--cwd' && argv[index + 1] && !argv[index + 1].startsWith('--'))
      cwd = path.resolve(argv[++index])
    else if (argv[index] === '--prompt' && argv[index + 1] && !argv[index + 1].startsWith('--'))
      prompt = argv[++index]
    else throw Error('Usage: node codex-cloud-probe.cjs --cwd <dir> --prompt <text>')
  }
  if (!cwd || !prompt) throw Error('Usage: node codex-cloud-probe.cjs --cwd <dir> --prompt <text>')
  return { cwd, prompt }
}

async function main() {
  const { cwd, prompt } = parse(process.argv.slice(2))
  const home = os.homedir()
  const dataDir =
    process.env.STUDIO_DATA_DIR ||
    path.join(home, 'Library/Application Support/OpenKey Studio (OpenCode)')
  const codexHome = path.isAbsolute(process.env.CODEX_HOME || '')
    ? process.env.CODEX_HOME
    : path.join(home, '.codex')
  const runtimes = new Runtimes(dataDir)
  const chatgpt = new ChatGPTAccount({
    dir: dataDir,
    codexHome,
    runtimes,
    openExternal: async () => {
      throw Error('The probe does not open sign-in pages.')
    },
  })
  try {
    await chatgpt.start()
    const cloud = new CodexCloud({
      dir: dataDir,
      runtimes,
      chatgpt,
      notify: (update) => process.stdout.write(JSON.stringify(update) + '\n'),
    })
    const result = await cloud.start({ cwd, prompt })
    if (result.status !== 'completed') process.exitCode = 1
  } finally {
    chatgpt.shutdown()
  }
}

main().catch((error) => {
  process.stderr.write(
    (error.message.startsWith('Usage:') ? error.message : error.message || 'Codex Cloud probe failed.') +
      '\n'
  )
  process.exitCode = 1
})
