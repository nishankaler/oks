const setupUrl = 'https://chatgpt.com/codex/settings/environments'

export const setupMessage = 'Add a GitHub origin to this project and set up its repository in Codex.'

const labels = {
  running: 'Running',
  stopping: 'Stopping',
  completed: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  detached: 'Detached',
}

export function statusLabel(status) {
  return labels[status] || status
}

export function elapsed(run, now = Date.now()) {
  const finished = Number.isFinite(run.finished)
    ? run.finished
    : run.status === 'running' || run.status === 'stopping'
      ? now
      : null
  if (!Number.isFinite(run.started) || finished === null) return ''
  const seconds = Math.max(0, Math.floor((finished - run.started) / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export function runError(error) {
  const setup = typeof error === 'string' && error.includes(setupUrl)
  return {
    text: setup ? setupMessage : typeof error === 'string' ? error : '',
    setup,
  }
}

export { setupUrl }
