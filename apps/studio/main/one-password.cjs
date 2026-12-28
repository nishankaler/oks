// A reference is sealed with its exact destination. The resolved value only goes to the HTTPS transport.
const fs = require('node:fs')
const { promisify } = require('node:util')
const execute = promisify(require('node:child_process').execFile)
function reference(input, destination) {
  const op = input.opRef?.trim()
  if (!op) return
  const account = input.opAccount?.trim() || ''
  if (
    !destination?.startsWith('https://') ||
    input.tokenEnv?.trim() ||
    input.token?.trim() ||
    !/^op:\/\/[^/?#]+\/[^/?#]+\/(?:[^/?#]+\/)?[^/?#]+$/.test(op) ||
    /[\x00-\x1f\x7f]/.test(op + account) ||
    op.length > 600 ||
    account.length > 180 ||
    account.startsWith('-') ||
    /(?:openkey_p1|ok_live_p1)\./.test(op + account)
  )
    throw Error('Use one 1Password field reference with an HTTPS endpoint and no other token.')
  return { reference: op, account, destination }
}
function program() {
  for (const path of [
    '/opt/homebrew/bin/op',
    '/usr/local/bin/op',
    '/Applications/1Password.app/Contents/MacOS/op',
  ]) {
    try {
      fs.accessSync(path, fs.constants.X_OK)
      if (fs.statSync(path).isFile()) return path
    } catch {}
  }
  throw Error('Install the 1Password CLI and sign in before using a vault reference.')
}
async function resolve(ref, url, signal, run = execute, command, environment = process.env) {
  if (ref.destination !== url)
    throw Error('The saved 1Password destination changed. Reconnect this server.')
  const checked = reference({ opRef: ref.reference, opAccount: ref.account }, url)
  if (!checked) throw Error('Choose a 1Password field.')
  const secure = Object.fromEntries(
    [
      'HOME',
      'USER',
      'LANG',
      'TMPDIR',
      'OP_CONNECT_HOST',
      'OP_CONNECT_TOKEN',
      'OP_SERVICE_ACCOUNT_TOKEN',
    ].flatMap((k) => (environment[k] ? [[k, environment[k]]] : []))
  )
  if (secure.OP_CONNECT_HOST || secure.OP_CONNECT_TOKEN) {
    if (
      !secure.OP_CONNECT_HOST?.startsWith('https://') ||
      !secure.OP_CONNECT_TOKEN ||
      secure.OP_SERVICE_ACCOUNT_TOKEN
    )
      throw Error('1Password Connect needs an HTTPS host and token. Choose one authentication method.')
  }
  signal?.throwIfAborted()
  const path = command || program()
  let token
  try {
    const result = await run(
      path,
      [
        'read',
        ...(checked.account ? ['--account=' + checked.account] : []),
        '--no-newline',
        checked.reference,
      ],
      { env: secure, timeout: 45000, maxBuffer: 16384, signal }
    )
    token = result.stdout
  } catch {
    throw Error('Could not read the 1Password field. Check your account, vault and access.')
  }
  if (
    !token ||
    typeof token !== 'string' ||
    /[\x00-\x20\x7f]/.test(token) ||
    /(?:openkey_p1|ok_live_p1)\./.test(token)
  )
    throw Error('Choose a single provider access token from 1Password.')
  return token
}
module.exports = { reference, resolve }
