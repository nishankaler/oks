import { useEffect, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { Icon, call, useLoad } from './ui'
export function useWatches(project) {
  const state = useLoad(() => call('watchPR', project, 'list'), [project])
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  useEffect(
    () =>
      window.studio.listen(({ method, params }) => {
        if (method === 'pr/changed' && params.project === project) state.refresh()
      }),
    [project]
  )
  async function change(action, number, repo) {
    if (busy) return
    wait(true)
    fail('')
    try {
      await call('watchPR', project, action, { repo, number })
      state.refresh()
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  const rows = state.data || []
  return {
    section: (
      <>
        {error && <p role="alert">{error}</p>}
        {rows.length > 0 && (
          <div className="scDetail">
            <b>Watching</b>
            {rows.map((row) => (
              <div key={row.number} className="row">
                <span className="grow">
                  #{row.number} · {row.summary}
                </span>
                <small>{row.time && new Date(row.time).toLocaleTimeString()}</small>
                <Icon
                  disabled={busy}
                  title={'Stop watching #' + row.number}
                  onClick={() => change('stop', row.number)}
                >
                  <EyeOff />
                </Icon>
              </div>
            ))}
          </div>
        )}
        <small>
          Watch checks, reviews, comments and new commits every two minutes while Studio is open.
        </small>
      </>
    ),
    button: (number, repo) =>
      rows.some((row) => row.number === number) ? null : (
        <Icon
          disabled={busy || state.loading}
          title={'Watch #' + number}
          onClick={() => change('start', number, repo)}
        >
          <Eye />
        </Icon>
      ),
  }
}
