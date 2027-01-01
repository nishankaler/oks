const { repoFromOrigin, setupMessage } = require('./codex-cloud.cjs')

function cloudRunOptions(project, prompt, chatId = '') {
  if (typeof project.root !== 'string' || !project.root)
    throw Object.assign(Error(setupMessage), { status: 409 })
  const repo = repoFromOrigin(project.root)
  if (!repo) throw Object.assign(Error(setupMessage), { status: 409 })
  return {
    cwd: project.root,
    env: project.codexCloudEnvironment,
    prompt,
    project: project.name,
    projectId: project.id,
    repo,
    chatId,
  }
}

function startCloudRun(codexCloud, project, prompt, chatId = '', background = false) {
  const options = cloudRunOptions(project, prompt, chatId)
  return background ? codexCloud.startInBackground(options) : codexCloud.start(options)
}

function followUpCloudRun(codexCloud, id, prompt, background = false) {
  const run = codexCloud.status(id)
  if (!run?.threadId) throw Error('This cloud computer run cannot be continued.')
  const options = { threadId: run.threadId, prompt, projectId: run.projectId, chatId: run.chatId }
  return background ? codexCloud.followUpInBackground(options) : codexCloud.followUp(options)
}

module.exports = { cloudRunOptions, startCloudRun, followUpCloudRun }
