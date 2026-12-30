import { useState } from 'react'
import { Load, Modal, call, useLoad } from './ui'

export function EditorImport({ close, done }) {
  const scan = useLoad(() => call('editorImport', 'scan'))
  return (
    <Modal title="Import from another editor" close={close}>
      <Load state={scan} label="Looking for editors…">
        {(data) => <Choices key={data.token} {...{ data, close, done }} />}
      </Load>
    </Modal>
  )
}

function Choices({ data, close, done }) {
  const available = data.editors.flatMap((editor) =>
    [...editor.projects, ...editor.servers].filter((row) => !row.existing && !row.manual)
  )
  const [ids, pick] = useState(() =>
    data.editors.flatMap((editor) => editor.projects.filter((row) => !row.existing).map((row) => row.id))
  )
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function apply() {
    wait(true)
    fail('')
    try {
      done(await call('editorImport', 'apply', data.token, ids))
    } catch (e) {
      fail(e.message)
      wait(false)
    }
  }
  if (!data.editors.length)
    return (
      <p>No supported editors found. Studio checks VS Code, Cursor, Windsurf, Antigravity and VSCodium.</p>
    )
  const row = (item, hint) => (
    <label className="row entry" key={item.id} style={{ margin: 0 }}>
      <input
        type="checkbox"
        disabled={busy || item.existing || item.manual}
        checked={ids.includes(item.id)}
        onChange={(e) => pick(e.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id))}
      />
      <span className="grow">
        {item.name}
        <small>{hint}</small>
      </span>
    </label>
  )
  return (
    <>
      <p>Choose projects and connections to add. Your other editor stays unchanged.</p>
      <div className="scroll" style={{ maxHeight: '50vh' }}>
        {data.editors.map((editor) => (
          <section key={editor.id} aria-label={editor.name}>
            <h3>{editor.name}</h3>
            {editor.problems.length > 0 && (
              <p role="alert">Couldn’t read {editor.problems.join(' or ')}.</p>
            )}
            {!editor.projects.length && !editor.servers.length && !editor.problems.length && (
              <p>No recent projects or connections.</p>
            )}
            {editor.projects.map((item) => row(item, item.existing ? 'Already in Studio' : item.root))}
            {editor.servers.map((item) =>
              row(
                item,
                item.existing
                  ? 'Connection already in Studio'
                  : item.manual
                    ? 'Uses private or unsupported settings. Add it in Settings → Connections.'
                    : 'Connection · ' + item.detail
              )
            )}
          </section>
        ))}
      </div>
      <p>Imported connections start turned off. Passwords and tokens aren’t copied.</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="row footer">
        <button
          className="button"
          disabled={busy || !available.length}
          onClick={() => pick(ids.length === available.length ? [] : available.map((item) => item.id))}
        >
          {ids.length === available.length && ids.length ? 'Clear selection' : 'Select all'}
        </button>
        <button className="button" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button className="button primary" disabled={busy || !ids.length} onClick={apply}>
          Import {ids.length || ''}
        </button>
      </div>
    </>
  )
}
