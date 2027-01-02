// Only list and read are safe to replay. A failed detail read should keep
// the last transcript visible without blocking changes to the other chats.
export function watchRecords(view, { selected, known, pending, live, load, publish, setOffline }) {
  const { document } = view
  let generation = 0
  let timer
  let retry = 2000
  const paused = () => document.hidden || document.documentElement?.hasAttribute('data-screen-locked')
  function pause() {
    generation++
    clearTimeout(timer)
  }
  function background() {
    pause()
    if (!paused()) timer = setTimeout(sync, 8000)
  }
  function offline() {
    // Treat navigator events as a hint. Connectivity can recover silently.
    background()
    setOffline(true)
  }
  async function sync() {
    pause()
    if (paused()) return
    const run = generation
    let summaries
    try {
      const data = await load({ op: 'list' })
      if (run !== generation || paused()) return
      const row = data.records.find((item) => item.id === selected)
      if (row && row.version < known?.version) throw Error('Waiting for the latest conversation.')
      if (!document.hasFocus()) {
        // useRecords hides a transcript older than its summary. Show the new
        // title but keep the displayed version at the last successful read.
        // Focus fetches the real version again and reconciles the messages.
        const records =
          row && known?.id === selected && row.version > known.version
            ? data.records.map((item) => (item === row ? { ...item, version: known.version } : item))
            : data.records
        publish({ ...data, records }, known)
        setOffline(false)
        retry = 2000
        timer = setTimeout(sync, 8000)
        return
      }
      // During a local stream, the preview supplies the partial text. Still
      // refresh the sidebar, and reconcile remote stops and completed replies.
      const streaming =
        live && row?.busy && known?.id === selected && (!row.running || row.running === live)
      if (!row) known = null
      else if (!streaming && (row.version !== known?.version || row.busy !== known?.busy)) {
        summaries = data
        const detail = await load({ op: 'read', id: row.id })
        if (run !== generation || paused()) return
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
      if (run !== generation || paused()) return
      setOffline(true)
      if (summaries) publish(summaries, known)
      timer = setTimeout(sync, document.hasFocus() ? retry : 8000)
      retry = Math.min(8000, retry * 2)
    }
  }

  sync()
  document.addEventListener('visibilitychange', sync)
  document.addEventListener('studio:lockchange', sync)
  view.addEventListener('focus', sync)
  view.addEventListener('blur', background)
  view.addEventListener('online', sync)
  view.addEventListener('offline', offline)
  return () => {
    pause()
    document.removeEventListener('visibilitychange', sync)
    document.removeEventListener('studio:lockchange', sync)
    view.removeEventListener('focus', sync)
    view.removeEventListener('blur', background)
    view.removeEventListener('online', sync)
    view.removeEventListener('offline', offline)
  }
}
