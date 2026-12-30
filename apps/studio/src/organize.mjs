export function reorder(ids, from, to) {
  if (from === to || !ids.includes(from) || !ids.includes(to)) return ids
  const next = ids.filter((id) => id !== from)
  next.splice(ids.indexOf(to), 0, from)
  return next
}

export function snoozeUntil(preset, now = Date.now()) {
  if (preset === 'forever') return -1
  if (preset === 'hour') return now + 3600000
  const date = new Date(now)
  if (preset === 'tomorrow') date.setDate(date.getDate() + 1)
  else if (preset === 'monday') date.setDate(date.getDate() + ((8 - date.getDay()) % 7 || 7))
  else return new Date(preset).getTime()
  date.setHours(9, 0, 0, 0)
  return date.getTime()
}

export function sleeping(meta, chat, session, now) {
  if (!meta?.until || chat.updated > meta.since || session?.requests?.length || session?.error) return false
  if (meta.until === 'settled') return !session?.busy && !session?.queue?.length
  return meta.until === -1 || meta.until > now
}

export function arrange(library, sessions, unread, options, view, now) {
  const { rows = {}, projects = {}, order = [], positions = [] } = options
  const rank = new Map(order.map((id, i) => [id, i]))
  const pos = new Map(positions.map((id, i) => [id, i]))
  const byRank = (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity)
  const all = library.projects
    .filter((p) => !p.agent && (!view.project || view.project === p.id))
    .sort(
      (a, b) =>
        Number(!!projects[b.id]?.pin) - Number(!!projects[a.id]?.pin) ||
        (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity)
    )
  const folders = new Map(all.map((p) => [p.id, { key: p.id, project: p, chats: [] }]))
  const groups = new Map(),
    working = [],
    snoozed = [],
    settled = []
  const chats = library.chats
    .filter((c) => !c.archived && folders.has(c.project))
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) ||
        (view.sort === 'title'
          ? a.title.localeCompare(b.title)
          : view.sort === 'recent'
            ? b.updated - a.updated
            : byRank(a, b))
    )
  const read = new Set(unread)
  for (const c of chats) {
    const row = rows[c.id],
      s = sessions[c.id]
    const idle = sleeping(row, c, s, now)
    const state = idle
      ? row.until === 'settled'
        ? 'settled'
        : 'snoozed'
      : s?.requests?.length
        ? 'waiting'
        : s?.busy
          ? 'working'
          : 'active'
    const filter = view.status
    if (
      filter &&
      !(filter === 'pinned' ? c.pinned : filter === 'unread' ? read.has(c.id) : filter === state)
    )
      continue
    if (view.group && row?.group !== view.group) continue
    if (
      view.query &&
      ![c.title, row?.group, folders.get(c.project).project.name]
        .join(' ')
        .toLowerCase()
        .includes(view.query.trim().toLowerCase())
    )
      continue
    if (state === 'settled') settled.push(c)
    else if (state === 'snoozed') snoozed.push(c)
    else if (row?.group) {
      if (!groups.has(row.group)) groups.set(row.group, [])
      groups.get(row.group).push(c)
    } else if (!c.pinned && state === 'working' && options.working) working.push(c)
    else folders.get(c.project).chats.push(c)
  }
  return [
    { key: 'working', name: 'Working', chats: working },
    ...Array.from(groups, ([name, chats]) => ({ key: 'group/' + name, name, chats, group: name })),
    ...folders.values(),
    { key: 'snoozed', name: 'Snoozed', chats: snoozed },
    { key: 'settled', name: 'Settled', chats: settled },
  ].filter(
    (section) => section.chats.length || (section.project && !(view.status || view.query || view.group))
  )
}
