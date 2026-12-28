const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { version } = require('../../../package.json')
execFileSync('bun', ['run', 'script/build.ts', '--single', '--skip-web-ui', '--skip-install'], {
  cwd: path.resolve(__dirname, '../../../packages/cli'),
  stdio: 'inherit',
  env: { ...process.env, OPENCODE_CHANNEL: 'studio', OPENCODE_VERSION: version },
})
