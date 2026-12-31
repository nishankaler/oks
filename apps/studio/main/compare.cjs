const { randomUUID } = require('node:crypto')
const { git } = require('./library.cjs')
const { createTree } = require('./workspaces.cjs')
const { modelLabel } = require('./model-label.cjs')
const { chatEffortNames, supportsEffort } = require('./shared/effort.cjs')

// Every lane is a new chat. No previous chat history, pending tool access, attachments or grants transfer.
async function compare({ library, models, queue, ask, dir }, { project, text, ids, effort, isolated }) {
  const { root, noFolder } = library.project(project)
  if (noFolder && isolated) throw Error('Open a project folder to compare in worktrees.')
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 100000 ||
    !Object.hasOwn(chatEffortNames, effort)
  )
    throw Error('Check the prompt and effort.')
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 4 || new Set(ids).size !== ids.length)
    throw Error('Choose two to four distinct models.')
  function destinations() {
    const available = models.list()
    return ids.map((id) => {
      const m = available.find((m) => m.id === id)
      if (!m) throw Error('A selected model is no longer available.')
      if (!supportsEffort(m, effort)) throw Error('Choose an effort supported by every selected model.')
      return { id, label: modelLabel(m.model), provider: m.base || 'OpenKey', model: m.model, key: m.label }
    })
  }
  const selected = destinations()
  const start = isolated ? (await git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => '')).trim() : ''
  if (isolated && (!start || (await git(root, ['rev-parse', '--show-prefix'])).trim()))
    throw Error('Open a Git repository at its root with at least one commit, or choose Read Only.')
  const warning = noFolder
    ? 'Each model receives this prompt in a separate chat without a project.'
    : isolated
      ? 'Create a new branch and worktree per model at ' +
        start.slice(0, 10) +
        '. Uncommitted changes stay here. Edits and commands require approval.'
      : 'Each model can inspect this project in Read Only mode.'
  if (
    !(await ask(
      'Send the prompt to ' + ids.length + ' models?',
      (noFolder ? 'No folder' : root) +
        '\n' +
        warning +
        '\n\n' +
        selected.map((m) => m.label + ' · ' + m.provider + ' · ' + m.key).join('\n') +
        '\n\nEach run can incur usage charges.',
      'Run Comparison'
    ))
  )
    return
  const current = library.project(project)
  if (
    JSON.stringify(destinations()) !== JSON.stringify(selected) ||
    root !== current.root ||
    noFolder !== current.noFolder
  )
    throw Error('The project or models changed. Check the comparison again.')
  if (start && start !== (await git(root, ['rev-parse', '--verify', 'HEAD'])).trim())
    throw Error('Review the updated checkout first.')
  for (const id of ids) models.read(id)
  const batch = randomUUID(),
    results = []
  for (const [i, choice] of selected.entries()) {
    let folder
    try {
      let target = project
      if (isolated) {
        folder = await createTree(
          root,
          dir,
          'studio/compare-' + batch.slice(0, 8) + '-' + (i + 1),
          async () => true,
          start
        )
        const previous = library.data.current
        try {
          target = library.open(folder).id
        } finally {
          library.data.current = previous
          library.save()
        }
      }
      const chat = await queue.send({
        project: target,
        text: text.trim(),
        model: choice.id,
        mode: isolated ? 'edit' : 'read',
        effort,
      })
      chat.comparison = {
        batch,
        origin: project,
        sha: start,
        branch: noFolder
          ? 'No folder'
          : isolated
            ? 'studio/compare-' + batch.slice(0, 8) + '-' + (i + 1)
            : 'Current checkout',
        model: choice.label,
      }
      chat.title = choice.label + ' · ' + chat.title
      library.save()
      results.push({ id: chat.id, label: choice.label })
    } catch (e) {
      results.push({ label: choice.label, error: e.message, folder })
    }
  }
  return { library: library.data, results }
}
module.exports = { compare }
