// Only list and read are safe to replay. A failed detail read should keep
// the last transcript visible without blocking changes to the other chats.
export function watchRecords(view, { selected, known, pending, live, load, publish, setOffline }) {
  const { document } = view
  let generation = 0
  let timer
  let retry = 2000
  function pause() {
    generation++
    clearTimeout(timer)
  }
  function offline() {
    pause()
    setOffline(true)
    // Treat navigator events as a hint. Connectivity can recover silently.
    timer = setTimeout(sync, 8000)
  }
  async function sync() {
    pause()
    if (document.hidden || !document.hasFocus()) return
    const run = generation
    let summaries
    try {
      const data = await load({ op: 'list' })
      if (run !== generation) return
      const row = data.records.find((item) => item.id === selected)
      if (row && row.version < known?.version) throw Error('Waiting for the latest conversation.')
      // During a local stream, the preview supplies the partial text. Still
      // refresh the sidebar, and reconcile remote stops and completed replies.
      const streaming =
        live && row?.busy && known?.id === selected && (!row.running || row.running === live)
      if (!row) known = null
      else if (!streaming && (row.version !== known?.version || row.busy !== known?.busy)) {
        summaries = data
        const detail = await load({ op: 'read', id: row.id })
        if (run !== generation) return
        if (detail.id !== row.id || detail.version < row.version || !Array.isArray(detail.items))
          throw Error('Conversation changed. Refreshing…')
        known = detail
      }
      publish(data, known)
      setOffline(false)
      retry = 2000
      const busy = (pending && !live) || data.records.some((item) => item.busy && item !== row)
      timer = setTimeout(sync, busy || (row?.busy && !streaming) ? 1200 : 8000)
    } catch {
      if (run !== generation) return
      setOffline(true)
      if (summaries) publish(summaries, known)
      timer = setTimeout(sync, retry)
      retry = Math.min(8000, retry * 2)
    }
  }

  sync()
  document.addEventListener('visibilitychange', sync)
  view.addEventListener('focus', sync)
  view.addEventListener('blur', pause)
  view.addEventListener('online', sync)
  view.addEventListener('offline', offline)
  return () => {
    pause()
    document.removeEventListener('visibilitychange', sync)
    view.removeEventListener('focus', sync)
    view.removeEventListener('blur', pause)
    view.removeEventListener('online', sync)
    view.removeEventListener('offline', offline)
  }
}
