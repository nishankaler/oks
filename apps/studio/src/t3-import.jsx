import { useState } from 'react'
import { Database } from 'lucide-react'
import { Modal, Spinner, call, Filter } from './ui'
export function T3Import({ close, project, done }) {
  const [db, load] = useState(null),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [ids, pick] = useState([]),
    [query, search] = useState('')
  async function act(action) {
    if (busy) return
    wait(true)
    fail('')
    try {
      const result = await call('t3Import', project.id, action, db?.token, ids)
      if (!result) return
      if (action === 'open') {
        load(result)
        pick([])
        search('')
      } else done(result)
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  const matches =
    db?.rows.filter((row) => row.title.toLowerCase().includes(query.trim().toLowerCase())) || []
  return (
    <Modal title="Import T3 Conversations" close={() => !busy && close()}>
      <p>
        Choose a local state.sqlite or statev2.sqlite file. Studio copies selected messages to{' '}
        <b>{project.name}</b> in Read Only mode. The original database stays unchanged.
      </p>
      <button className="button" disabled={busy} onClick={() => act('open')}>
        <Database />
        {db ? 'Change Database' : 'Choose Database'}
      </button>
      {db && (
        <>
          <p>
            T3 v{db.version} · {db.more ? 'Latest 5,000' : db.rows.length} conversations
          </p>
          <Filter value={query} set={search} placeholder="Find a conversation" />
          <div className="scroll" style={{ maxHeight: '35vh' }}>
            {matches.slice(0, 160).map((row) => (
              <label className="row entry" key={row.id} style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  disabled={busy || row.existing || (!ids.includes(row.id) && ids.length >= 40)}
                  checked={ids.includes(row.id)}
                  onChange={(e) =>
                    pick(e.target.checked ? [...ids, row.id] : ids.filter((id) => row.id !== id))
                  }
                />
                <span className="grow">
                  {row.title}
                  <small>
                    {row.existing
                      ? 'Already imported'
                      : (row.archived ? 'Archived · ' : '') + new Date(row.updated).toLocaleDateString()}
                  </small>
                </span>
              </label>
            ))}
            {!matches.length && <p>No matching conversations.</p>}
            {matches.length > 160 && <small>Showing 160 matches. Narrow your search to find more.</small>}
          </div>
          <p>
            Only completed message text transfers. Archived chats stay archived. Tools, permissions,
            attachments and credentials stay out of the import.
          </p>
          <div className="row footer">
            <button
              className="button"
              disabled={busy}
              onClick={() =>
                pick(
                  matches
                    .filter((r) => !r.existing)
                    .slice(0, 40)
                    .map((r) => r.id)
                )
              }
            >
              Select First {Math.min(40, matches.filter((r) => !r.existing).length)}
            </button>
            <button disabled={busy || !ids.length} className="button primary" onClick={() => act('apply')}>
              Import Selected · {ids.length}
            </button>
          </div>
        </>
      )}
      {busy && <Spinner />}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
