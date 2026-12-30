import { useEffect, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { Icon, call, useLoad } from './ui'
import { ReviewChanges } from './review-changes'

function fixText({ status, runs, limit, error }) {
  if (error) return error
  if (status === 'fixing') return 'Preparing a fix…'
  if (status === 'ready') return 'Fix ready to review'
  if (runs >= limit) return 'All ' + limit + ' fixes used'
  return 'Fixing automatically · ' + runs + ' of ' + limit + ' used'
}
export function useWatches(project, { models, preferred, open }) {
  const state = useLoad(() => call('watchPR', project, 'list'), [project])
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [reviewing, review] = useState(0)
  const [model, pick] = useState(preferred || models[0]?.id || '')
  useEffect(
    () =>
      window.studio.listen(({ method, params }) => {
        if (method === 'pr/changed' && params.project === project) state.refresh()
      }),
    [project]
  )
  async function change(action, number, data, method = 'watchPR') {
    if (busy) return
    wait(true)
    fail('')
    try {
      await call(method, project, action, { ...data, number })
      state.refresh()
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  const rows = state.data || []
  const ready = rows.find((row) => row.number === reviewing && row.fix?.status === 'ready')
  return {
    review: ready && (
      <ReviewChanges
        request={['reviewPRFix', project, ready.number]}
        intro={'Proposed fix for #' + ready.number + '. Pushing commits these changes to the pull request.'}
        action="push"
        label="Push to pull request"
        open={() => open(ready.fix.chat)}
        back={() => {
          review(0)
          state.refresh()
        }}
      />
    ),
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
                  {row.fix && <small> · {fixText(row.fix)}</small>}
                </span>
                {row.fix?.status === 'ready' && (
                  <button className="button primary" onClick={() => review(row.number)}>
                    Review fix
                  </button>
                )}
                {row.fix?.status === 'fixing' && (
                  <button className="button" onClick={() => open(row.fix.chat)}>
                    Open chat
                  </button>
                )}
                {row.fix?.status === 'waiting' && (
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() => change('stop', row.number, {}, 'fixPR')}
                  >
                    Turn off fixes
                  </button>
                )}
                {!row.fix && models.length > 0 && (
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() => change('start', row.number, { model }, 'fixPR')}
                  >
                    Fix automatically
                  </button>
                )}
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
            {models.length > 0 && rows.some((row) => !row.fix) && (
              <label>
                Model for automatic fixes
                <select value={model} onChange={(e) => pick(e.target.value)}>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} · {m.keyLabel}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        <small>
          Watch checks, reviews, comments and new commits every two minutes while Studio is open. Automatic
          fixes wait for your review before anything is pushed.
        </small>
      </>
    ),
    button: (number, repo) =>
      rows.some((row) => row.number === number) ? null : (
        <Icon
          disabled={busy || state.loading}
          title={'Watch #' + number}
          onClick={() => change('start', number, { repo })}
        >
          <Eye />
        </Icon>
      ),
  }
}
