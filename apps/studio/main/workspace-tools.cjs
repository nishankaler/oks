const { preview, files } = require('./library.cjs')
const path = require('node:path')
const fs = require('node:fs')
const {
  normalizeSearchText,
  PATH_QUERY_PREFIX_PATTERN,
  scoreQueryMatch,
  insertRankedSearchResult,
} = require('./shared/searchRanking.mjs')
async function findFiles(root, query) {
  const results = [],
    queue = ['']
  let walked = 0
  const q = normalizeSearchText(query.slice(0, 512).replace(PATH_QUERY_PREFIX_PATTERN, ''))
  const score = (value) =>
    scoreQueryMatch({
      value: normalizeSearchText(value),
      query: q,
      exactBase: 0,
      prefixBase: 100,
      boundaryBase: 200,
      includesBase: 300,
      fuzzyBase: 500,
    })
  while (queue.length && walked++ < 220) {
    const list = await files(root, queue.shift()).catch(() => [])
    for (const f of list) {
      if (
        f.dir &&
        !['dist', 'build', '.cache', '.next', 'out', 'vendor', 'target', '.venv'].includes(f.name)
      )
        queue.push(f.path)
      if (!q) {
        results.push(f)
        if (results.length >= 80) break
      } else {
        const name = score(f.name),
          full = score(f.path)
        if (name !== null || full !== null)
          insertRankedSearchResult(
            results,
            { item: f, score: Math.min(name ?? Infinity, (full ?? Infinity) + 75), tieBreaker: f.path },
            80
          )
      }
    }
    if (!q && results.length >= 30) break
  }
  return q ? results.map((r) => r.item) : results
}

// Only names returned by a fresh directory scan are accepted as identifiers.
// Project files are resolved relative to the project, including symlink checks.
class WorkspaceTools {
  constructor(dir) {
    this.dir = fs.realpathSync(dir)
    for (const folder of ['skills', 'prompts', 'agents'])
      fs.mkdirSync(path.join(this.dir, folder), { recursive: true, mode: 0o700 })
  }
  async skills(root, only) {
    const rows = []
    for (const [source, base, folder] of [
      ['Studio', this.dir, 'skills'],
      ['Project', root, '.openkey/skills'],
      ['Project', root, '.opencode/skills'],
      ['Project', root, '.agents/skills'],
    ]) {
      if (!base) continue
      // A selected skill still needs a fresh directory check. Skip unrelated
      // roots and sibling directories even when the catalog has hundreds.
      if (only && !only.startsWith(source + '/' + folder + '/')) continue
      const entries = await files(base, folder).catch(() => [])
      for (const entry of entries) {
        if (!entry.dir && !entry.name.endsWith('.md')) continue
        const rel = entry.dir ? path.join(entry.path, 'SKILL.md') : entry.path
        if (only && source + '/' + rel !== only) continue
        if (
          entry.dir &&
          !(await files(base, entry.path).catch(() => [])).some((f) => !f.dir && f.name === 'SKILL.md')
        )
          continue
        rows.push({
          id: source + '/' + rel,
          name: entry.dir ? entry.name : entry.name.slice(0, -3),
          kind: 'skill',
          description: source + ' skill',
        })
      }
    }
    return rows
  }
  async skill(root, id) {
    if (typeof id !== 'string' || !id) throw Error('Skill unavailable.')
    const skill = (await this.skills(root, id)).find((s) => s.id === id)
    if (!skill) throw Error('Skill unavailable.')
    const project = id.startsWith('Project/')
    const body = await preview(project ? root : this.dir, id.slice(id.indexOf('/') + 1))
    return 'Selected skill ' + skill.name + '\n' + body.slice(0, 15000)
  }
  async prompts() {
    const entries = await files(this.dir, 'prompts')
    return entries.filter((e) => !e.dir && e.name.endsWith('.md')).map((e) => e.name.slice(0, -3))
  }
  async prompt(name) {
    if (!(await this.prompts()).includes(name)) throw Error('Prompt unavailable.')
    const text = await preview(this.dir, path.join('prompts', name + '.md'))
    return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
  }
}
module.exports = { WorkspaceTools, findFiles }
