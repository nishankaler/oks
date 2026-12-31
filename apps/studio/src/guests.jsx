import { useState } from 'react'
import { Users, Copy } from 'lucide-react'
import { Modal, Load, useLoad, call, Spinner } from './ui'
export function GuestsDialog({ active, rooms, library, close, insert, select, notice }) {
  const state = useLoad(
    () => (active ? call('guest', active.id, 'get') : null),
    [active?.id, JSON.stringify(rooms)]
  )
  const [busy, set] = useState(false)
  async function run(action, key, id = active?.id) {
    if (busy) return
    set(true)
    try {
      const value = await call('guest', id, action, key)
      if (action === 'accept') {
        insert(value)
        close()
      } else state.refresh()
    } catch (e) {
      notice(e.message, true)
    } finally {
      set(false)
    }
  }
  return (
    <Modal title="Guest Links" close={close}>
      <p>
        One browser can follow recent message text and suggest replies for an hour. Only you can send
        messages or approve actions. Tools and attachments stay private.
      </p>
      {active ? (
        <Load state={state}>
          {(room) => (
            <>
              <div className="row">
                <Users />
                <b className="grow">{active.title}</b>
                {busy && <Spinner />}
              </div>
              {!room ? (
                <div className="row footer">
                  <button disabled={busy} className="button primary" onClick={() => run('start')}>
                    Create Local Guest Link
                  </button>
                </div>
              ) : (
                <>
                  <p>
                    {room.joined ? 'Guest connected' : 'Waiting for one browser'} · Ends{' '}
                    {new Date(room.expires).toLocaleTimeString()}
                  </p>
                  {room.link && (
                    <div className="row">
                      <input
                        aria-label="Guest link"
                        className="grow"
                        readOnly
                        value={room.link}
                        onFocus={(e) => e.target.select()}
                      />
                      <button
                        className="button"
                        onClick={() =>
                          navigator.clipboard.writeText(room.link).then(() => notice('Guest link copied.'))
                        }
                      >
                        <Copy />
                        Copy
                      </button>
                    </div>
                  )}
                  <small>
                    Open on this Mac or use a trusted SSH tunnel forwarding the same loopback port. Keep
                    this link private.
                  </small>
                  {room.pending.map((row) => (
                    <section className="entry" key={row.id}>
                      <p style={{ whiteSpace: 'pre-wrap', userSelect: 'text' }}>{row.text}</p>
                      <div className="row footer">
                        <button disabled={busy} className="button" onClick={() => run('dismiss', row.id)}>
                          Dismiss
                        </button>
                        <button
                          disabled={busy}
                          className="button primary"
                          onClick={() => run('accept', row.id)}
                        >
                          Add to Draft
                        </button>
                      </div>
                    </section>
                  ))}
                  <div className="row footer">
                    <button disabled={busy} className="button danger" onClick={() => run('stop')}>
                      Stop Sharing
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </Load>
      ) : (
        <p>Open a saved chat to start sharing.</p>
      )}
      {rooms
        .filter((r) => r.id !== active?.id)
        .map((r) => {
          const c = library.chats.find((chat) => chat.id === r.id)
          return (
            <div key={r.id} className="row entry">
              <button className="grow left" disabled={!c} onClick={() => select(c)}>
                {c?.title || 'Shared chat'} · {r.pending} pending
              </button>
              <button className="button" onClick={() => run('stop', null, r.id)}>
                Revoke
              </button>
            </div>
          )
        })}
    </Modal>
  )
}
