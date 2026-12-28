const checks = {
  test: ['Running tests', 'The test command'],
  build: ['Building the project', 'The build'],
  types: ['Checking types', 'The type check'],
  lint: ['Running the linter', 'The lint check'],
}

// Only complete top-level TAP lines count during a run. Never infer a final
// total from a stream, which may end early or contain just an output preview.
function liveTests(text) {
  if (!text?.includes('TAP version')) return
  let passed = 0
  let failed = 0
  for (const row of text.matchAll(/^(not )?ok \d+\b([^\n]*)\n/gm)) {
    if (/#\s*(skip|todo)\b/i.test(row[2])) continue
    if (row[1]) failed++
    else passed++
  }
  if (passed || failed)
    return [passed && passed + ' passed', failed && failed + ' failed'].filter(Boolean).join(', ')
}

function testResult(counts) {
  const { pass, fail, skipped, cancelled, todo, errors, flaky } = counts
  const parts = []
  if (fail) parts.push(fail + (fail === 1 ? ' test failed' : ' tests failed'))
  if (pass) parts.push(pass + (fail ? ' passed' : pass === 1 ? ' test passed' : ' tests passed'))
  if (errors) parts.push(errors + (errors === 1 ? ' error' : ' errors'))
  if (skipped) parts.push(skipped + ' skipped')
  if (cancelled) parts.push(cancelled + ' cancelled')
  if (todo) parts.push(todo + ' to do')
  if (flaky) parts.push(flaky + ' flaky')
  if (parts.length) return parts.join(', ') + '.'
  if (pass === 0 && fail === 0) return 'No tests ran.'
}

export function checkUpdate(item) {
  if (!Object.hasOwn(checks, item.check) || item.background) return
  const [running, name] = checks[item.check]
  if (item.status === 'inProgress') {
    const tally = item.check === 'test' && liveTests(item.detail)
    return { tone: 'running', text: running + (tally ? '… ' + tally + ' so far.' : '…') }
  }
  if (item.status === 'stopped' || item.status === 'declined') return
  const counts = item.tests
  const report = counts && testResult(counts)
  if (item.status === 'failed' || item.exit || counts?.fail || counts?.errors || counts?.cancelled) {
    if (counts?.fail || counts?.errors || counts?.cancelled) return { tone: 'failed', text: report }
    const code = Number.isInteger(item.exit) && item.exit !== 0 ? ' with exit code ' + item.exit : ''
    return { tone: 'failed', text: name + ' failed' + code + '.' }
  }
  if (item.status !== 'completed' || item.exit !== 0) return
  if (item.check === 'test') {
    if (!report) return { tone: 'neutral', text: 'Test command exited with code 0. No counts reported.' }
    return { tone: counts.pass && !counts.flaky ? 'passed' : 'neutral', text: report }
  }
  return { tone: 'passed', text: name + ' finished successfully.' }
}

// A model can stream ordinary prose before calling tools on the same step.
// Keep it in order, without treating it as a separate final answer.
export function progressMessages(items, first) {
  const updates = new Set()
  for (let i = first; i + 1 < items.length; i++) {
    const row = items[i]
    const next = items[i + 1]
    if (row.type === 'agentMessage' && row.messageID && row.messageID === next.messageID && next.operation)
      updates.add(row.id)
  }
  return updates
}

// A long reply can cross the normal 70-row page boundary. Its disclosure
// must always include the first step, even after paging earlier rows back in.
export function pageStart(items, start) {
  const id = items[start]?.turn?.id
  if (!id) return Math.max(0, start)
  while (start > 0 && items[start - 1].turn?.id === id) start--
  return start
}

export function activityRows(items, interim, preview) {
  const rows = []
  const groups = new Map()
  for (const item of items) {
    const turn = item.turn
    if (
      item.type === 'userMessage' ||
      item.type === 'plan' ||
      (item.type === 'agentMessage' && !interim.has(item.id)) ||
      item.artifact ||
      item.media
    ) {
      rows.push(item)
      continue
    }
    if (!turn?.id || turn.local) rows.push(item)
    else if (groups.has(turn.id)) groups.get(turn.id).steps.push(item)
    else {
      const group = { type: 'activity', id: turn.id, turn, steps: [item] }
      groups.set(turn.id, group)
      rows.push(group)
    }
    // The activity belongs in the log, but the result stays directly usable.
    if (item.view || item.child || item.images?.length || item.id === preview)
      rows.push({ type: 'result', id: item.id, item })
  }
  return rows
}
