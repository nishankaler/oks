const { homedir } = require('node:os')
const path = require('node:path')

// Finder launches have a minimal PATH. Make user tools available to Git,
// approved commands and stdio connections without running a login shell.
const env = {
  ...process.env,
  PATH: [
    path.join(homedir(), '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    process.env.PATH,
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ]
    .filter(Boolean)
    .join(path.delimiter),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.OPENKEY_API_KEY
// The 1Password CLI receives these only when resolving a reviewed vault reference.
delete env.OP_SERVICE_ACCOUNT_TOKEN
delete env.OP_CONNECT_TOKEN

// Status checks and approved prompts must see the same CLI profiles. Keep
// API keys and Studio's environment out of both.
function agentEnvironment() {
  return Object.fromEntries(
    [
      'PATH',
      'HOME',
      'USER',
      'LOGNAME',
      'TMPDIR',
      'LANG',
      'LC_ALL',
      'SHELL',
      'TERM',
      'XDG_CONFIG_HOME',
      'XDG_DATA_HOME',
    ]
      .filter((k) => env[k])
      .map((k) => [k, env[k]])
  )
}
module.exports = { env, agentEnvironment }
