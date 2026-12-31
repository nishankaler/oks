import { useState } from 'react'
import { call, Load, useLoad } from './ui'

function lineClass(line) {
  if (line.startsWith('diff --git ')) return 'fileRow'
  if (line.startsWith('+++') || line.startsWith('---')) return ''
  return line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : ''
}
// request is the call that reads the changes. It also takes an action and the reviewed token.
export function ReviewChanges({ request, intro, action, label, back, open }) {
  const state = useLoad(() => call(...request), request)
  const [busy, set] = useState(false)
  const [error, fail] = useState('')
  async function finish(choice) {
    set(true)
    fail('')
    try {
      if (await call(...request, choice, state.data.token)) back()
    } catch (e) {
      fail(e.message)
    } finally {
      set(false)
    }
  }
  return (
    <>
      <p>{intro}</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <Load state={state}>
        {(data) => (
          <>
            <pre className="patchPreview scroll" style={{ maxHeight: '50vh' }}>
              {data.patch.split('\n').map((line, i) => (
                <div key={i} className={lineClass(line)}>
                  {line || ' '}
                </div>
              ))}
            </pre>
            {data.truncated && (
              <p>This is only the first part. Open the chat to see every file before you continue.</p>
            )}
          </>
        )}
      </Load>
      <div className="row footer">
        <button className="button" onClick={back}>
          Back
        </button>
        <button className="button" onClick={open}>
          Open chat
        </button>
        <button className="button" disabled={busy || !state.data} onClick={() => finish('discard')}>
          Discard
        </button>
        <button className="button primary" disabled={busy || !state.data} onClick={() => finish(action)}>
          {label}
        </button>
      </div>
    </>
  )
}
