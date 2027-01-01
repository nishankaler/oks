import { hasStudioAction, messagePosition } from '../main/shared/studio-reply.mjs'

function clean(item) {
  switch (item.type) {
    case 'userMessage':
      return {
        id: item.id,
        type: 'userMessage',
        images: item.images,
        steer: item.steer,
        refs: item.refs,
        tags: item.tags,
        mentions: item.mentions,
        text: item.content
          .filter((i) => i.type === 'text')
          .map((i) => i.text)
          .join('\n'),
      }
    case 'tasks':
      return {
        id: item.id,
        type: 'tasks',
        entries: item.entries,
        messageID: item.messageID,
        operation: 'tasks',
      }
    case 'summary':
    case 'agentMessage':
      if (hasStudioAction(item.text)) return null
      return {
        id: item.id,
        type: item.type,
        text: item.text,
        messageID: item.messageID,
        reactions: item.reactions || [],
      }
    case 'commandExecution':
      return {
        id: item.id,
        type: item.toolType || 'command',
        operation: item.operation,
        messageID: item.messageID,
        check: item.check,
        tests: item.tests,
        duration: item.duration,
        exit: item.exit,
        background: item.background,
        workdir: item.workdir,
        provider: item.provider,
        step: item.step,
        title: item.command,
        child: item.child,
        artifact: item.artifact,
        view: item.view,
        media: item.media,
        images: item.images,
        skipped: item.snapshotSkipped,
        progress: item.progress,
        detail: item.aggregatedOutput || '',
        status: item.status,
      }
    case 'fileChange':
      return {
        id: item.id,
        type: 'file',
        messageID: item.messageID,
        operation: item.operation,
        duration: item.duration,
        progress: item.progress,
        title: item.changes.map((c) => c.path.split('/').at(-1)).join(', '),
        detail: item.changes.map((c) => c.diff).join('\n'),
        status: item.status,
      }
    default:
      return null
  }
}
function upsert(items, item) {
  if (!item) return items
  const i = items.findLastIndex((row) => row.id === item.id)
  if (i === -1) return items.toSpliced(messagePosition(items, item), 0, item)
  return items.with(i, item)
}
function turnResult(turn) {
  if (turn.status !== 'completed' || turn.local) return
  const answer = turn.items?.findLast((item) => item.type === 'agentMessage' && item.text && !hasStudioAction(item.text))
  if (!answer) return
  const files = new Map()
  const browser = turn.items.findLast((item) => item.operation === 'browser' && item.status === 'completed' &&
    item.command !== 'browser tabs')
  let preview
  if (browser && browser.command !== 'browser close') {
    // Older sessions have only a bounded, sometimes truncated, browser report.
    try {
      const page = JSON.parse(browser.aggregatedOutput)
      if (typeof page?.url === 'string')
        preview = { url: page.url, title: typeof page.title === 'string' ? page.title : '', image: turn.previewThumb }
    } catch {}
  }
  for (const item of turn.items) {
    if (item.type !== 'fileChange' || item.status !== 'completed') continue
    for (const change of item.changes) {
      const file = files.get(change.path) || { path: change.path, added: 0, removed: 0 }
      file.added += change.diff?.match(/^\+(?!\+\+ )/gm)?.length || 0
      file.removed += change.diff?.match(/^-(?!-- )/gm)?.length || 0
      files.set(change.path, file)
    }
  }
  if (!files.size && !preview) return
  const rows = [...files.values()]
  return {
    answer: answer.id,
    preview,
    edits: files.size ? {
      prompt: turn.items.find((item) => item.type === 'userMessage' && !item.steer)?.id,
      files: rows,
      added: rows.reduce((total, file) => total + file.added, 0),
      removed: rows.reduce((total, file) => total + file.removed, 0),
    } : undefined,
  }
}

// Only finished rows carry a turn. Keep the original tool payloads out of
// this reference so older rows can still be released by the history pager.
function finished(turn) {
  return {
    id: turn.id ?? turn.items?.[0]?.id,
    result: turnResult(turn),
    duration: turn.finished >= turn.started ? turn.finished - turn.started : undefined,
    status: turn.status,
    local: turn.local,
    performance: turn.performance,
    routedModel: turn.routedModel,
    tokens: turn.tokens,
    input: turn.input,
    output: turn.output,
    cached: turn.cached,
  }
}
export const blank = { items: [], requests: [], busy: false }
function update(session, { id, method, kind, params: p }) {
  const { items, requests } = session
  switch (method) {
    case 'page':
      if (items === p.source) return { ...session, items: p.items }
      return session
    case 'access':
      return { ...session, grant: p.grant }
    case 'queue':
      return { ...session, queue: p.queue, paused: p.paused }
    case 'history': {
      const rows = p.turns.flatMap((t) => {
        const turn = finished(t)
        return t.items
          .map(clean)
          .filter(Boolean)
          .map((item) => ({ ...item, turn }))
      })
      return {
        ...session,
        items: p.replace ? rows : items.reduce(upsert, rows),
        context: p.turns.findLast((turn) => !turn.local)?.context,
        compacted: !!p.turns.at(-3)?.brief,
        turns: p.turns.length,
        total: p.turns.reduce((sum, t) => sum + (t.tokens || 0), 0),
        loaded: true,
        tokens: p.turns.at(-1)?.tokens,
        input: p.turns.at(-1)?.input,
        output: p.turns.at(-1)?.output,
        error: p.turns.at(-1)?.error?.message,
        interrupted: p.turns.at(-1)?.status === 'interrupted',
      }
    }
    case 'turn/started':
      // Keep the last measured context window until the next request reports usage.
      return {
        ...session,
        busy: true,
        loaded: !!session.loaded,
        started: Date.now(),
        controlStop: false,
        progress: 'Starting OpenCode',
        step: null,
        tokens: null,
        input: null,
        output: null,
        cached: null,
        performance: null,
        error: null,
        interrupted: false,
      }
    case 'studio/control':
      return { ...session, controlStop: true }
    case 'studio/compaction':
      return { ...session, compacting: p.running, compacted: p.saved || session.compacted }
    case 'studio/progress':
      return { ...session, progress: p.message, step: p.step ?? session.step }
    case 'studio/summary': {
      const item = clean(p.item)
      if (!item || item.type !== 'summary' || !session.busy) return session
      return { ...session, items: upsert(items, { ...item, live: true }) }
    }
    case 'studio/preview':
      return { ...session, preview: { itemId: p.itemId, image: p.image } }
    case 'studio/usage':
      return {
        ...session,
        input: p.input,
        output: p.output,
        cached: p.cached,
        performance: p.performance,
        tokens: p.tokens ?? session.tokens,
        context: p.context ?? session.context,
        compacted: p.context ? false : session.compacted,
      }
    case 'studio/handoff':
      return { ...session, handoff: p }
    case 'turn/completed': {
      const turn = finished(p.turn)
      return {
        ...session,
        controlStop: false,
        busy: false,
        tokens: p.turn.tokens ?? session.tokens,
        context: p.turn.context ?? session.context,
        compacted: p.turn.context ? false : session.compacted,
        turns: (session.turns || 0) + 1,
        total: (session.total || 0) + (p.turn.tokens || 0),
        // An aborted or broken stream never commits its partial summary.
        items: items
          .filter((i) => !(i.type === 'summary' && i.live))
          .map((i) =>
            i.turn || i.cold
              ? i
              : { ...i, turn, live: false, status: i.status === 'inProgress' ? 'stopped' : i.status }
          ),
        error: p.turn.error?.message,
        interrupted: p.turn.status === 'interrupted',
        requests: [],
      }
    }
    case 'error':
      return { ...session, error: p.error?.message }
    case 'item/discarded':
      return { ...session, items: items.filter((item) => item.id !== p.itemId) }
    case 'item/started':
    case 'item/completed': {
      const item = clean(p.item)
      if (!item) return session
      const live = method === 'item/started'
      const progress = live
        ? item.title || 'Thinking'
        : item.type === 'userMessage' || item.type === 'summary'
          ? session.progress
          : 'Working'
      return {
        ...session,
        progress,
        items: upsert(items, { ...item, live }),
      }
    }
    case 'item/agentMessage/delta':
    case 'item/commandExecution/outputDelta': {
      const index = items.findLastIndex((i) => i.id === p.itemId)
      const existing = items[index]
      if (!existing?.live) return session
      const key = existing.type === 'agentMessage' ? 'text' : 'detail'
      return {
        ...session,
        progress: existing.type === 'agentMessage' ? 'Writing' : session.progress,
        items: items.with(index, { ...existing, [key]: ((existing[key] || '') + p.delta).slice(-150000) }),
      }
    }
    case 'chat/updated': {
      const index = items.findLastIndex((item) => item.id === p.messageId)
      if (index < 0 || !Array.isArray(p.reactions)) return session
      return {
        ...session,
        items: items.with(index, { ...items[index], reactions: p.reactions }),
      }
    }
    case 'approval':
      return { ...session, requests: [...requests, { id, kind, p }] }
    case 'approval/resolved':
      return { ...session, requests: requests.filter((r) => r.id !== p.requestId) }
    default:
      return session
  }
}
export function timeline(state, event) {
  const id = event.params.threadId
  if (event.method === 'chat/deleted') {
    const next = { ...state }
    delete next[id]
    return next
  }
  if (event.method === 'park') {
    const next = { ...state }
    for (const [key, s] of Object.entries(state)) {
      if (key !== id && !s.busy && !s.grant && !s.requests.length && !s.queue?.length && s.loaded)
        delete next[key]
    }
    return next
  }
  return { ...state, [id]: update(state[id] || blank, event) }
}
