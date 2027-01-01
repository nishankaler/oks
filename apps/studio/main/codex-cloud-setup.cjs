const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { repoFromOrigin } = require('./codex-cloud.cjs')
const { redact } = require('./stream.cjs')

const execute = promisify(execFile)
const maxTree = 500 * 1024 * 1024
function repositoryName(name) {
  return (
    String(name || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .slice(0, 100)
      .replace(/^[-_.]+|[-_.]+$/g, '') || 'openkey-project'
  )
}

async function setupProject(
  root,
  name,
  { ask, progress = () => {}, run = execute, getRepo = repoFromOrigin } = {}
) {
  let repository = ''
  try {
    await run('git', ['rev-parse', '--show-toplevel'], { cwd: root, timeout: 5000 })
  } catch {
    if (!(await ask('Create a private GitHub repository for ' + name + ' and upload it?', '', 'Create')))
      throw Error('Action declined.')
    progress('Creating a local Git repository')
    await run('git', ['init'], { cwd: root, timeout: 15000 })
    const { stdout } = await run(
      'git',
      ['ls-files', '--others', '--exclude-standard', '-z'],
      { cwd: root, timeout: 15000, encoding: 'buffer' }
    )
    const bytes = stdout
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .reduce((sum, file) => {
        const stat = fs.lstatSync(path.join(root, file))
        return sum + (stat.isFile() ? stat.size : 0)
      }, 0)
    if (bytes > maxTree) {
      fs.rmSync(path.join(root, '.git'), { recursive: true, force: true })
      throw Error('This project exceeds 500 MB. Remove large or ignored files before setup.')
    }
    progress('Creating the initial commit')
    await run('git', ['add', '-A'], { cwd: root, timeout: 30000 })
    try {
      await run('git', ['commit', '-m', 'Initial commit'], { cwd: root, timeout: 60000 })
    } catch {
      throw Error('Set your Git name and email, then try again.')
    }
    repository = getRepo(root)
  }
  repository ||= getRepo(root)
  if (!repository) {
    try {
      await run('gh', ['auth', 'status'], { cwd: root, timeout: 10000 })
    } catch {
      return { signIn: true }
    }
    progress('Creating a private GitHub repository')
    try {
      await run(
        'gh',
        ['repo', 'create', repositoryName(name), '--private', '--source', root, '--push'],
        { cwd: root, timeout: 120000 }
      )
    } catch (error) {
      const stderr = Buffer.isBuffer(error.stderr) ? error.stderr.toString('utf8') : String(error.stderr || error.message || '')
      const detail = redact(stderr.split(/\r?\n/, 1)[0]).slice(0, 200).trim()
      throw Error(
        'Could not create or upload the private GitHub repository. Check GitHub access and try again.' +
          (detail ? ' ' + detail : '')
      )
    }
  }
  progress('Opening Codex environments')
  return { signIn: false, repository: getRepo(root) }
}

module.exports = { maxTree, repositoryName, setupProject }
