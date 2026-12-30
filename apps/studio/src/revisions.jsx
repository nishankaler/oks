import { useState, useEffect } from 'react'
import { GitBranch, GitCommitHorizontal, Plus, Minus } from 'lucide-react'
import { call, useLoad, Icon, Spinner } from './ui'
import { DraftCommit } from './predict-commit'

export function GitBar({ project, thread, repo, setRepo, source, setSource, children, changed }) {
  const repos = useLoad(() => call('repositories', project), [project])
  const state = useLoad(() => call('gitOverview', project, repo), [project, repo])
  const saved = useLoad(
    () => (thread && !repo ? call('turnReviews', project, thread) : []),
    [project, thread, repo]
  )
  useEffect(() => {
    const update = () => {
      state.refresh()
      saved.refresh()
    }
    window.addEventListener('gitChanged', update)
    return () => window.removeEventListener('gitChanged', update)
  }, [])
  const [busy, setBusy] = useState(false),
    [panel, show] = useState(false),
    [message, type] = useState(''),
    [notice, set] = useState('')
  const info = state.data
  async function run(action, params = {}) {
    setBusy(true)
    set('')
    try {
      const result = await call('reviewAction', project, repo, action, params)
      if (result) {
        if (action === 'commit') {
          type('')
          show(false)
          set('Committed staged changes.')
        }
        changed()
      }
    } catch (e) {
      set(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="gitBar">
        {!!repos.data?.length && (
          <select
            aria-label="Repository"
            value={repo}
            disabled={busy}
            onChange={(e) => setRepo(e.target.value)}
          >
            <option value="">Project root</option>
            {repos.data.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        )}
        {info && (
          <>
            <div className="row">
              <GitBranch />
              <span className="grow">{info.branch || 'Detached'}</span>
              <button className="button" aria-expanded={panel} onClick={() => show(!panel)}>
                <GitCommitHorizontal />
                Commit{info.staged.length ? ' · ' + info.staged.length : ''}
              </button>
            </div>
            {panel && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault()
                  await run('commit', { message })
                }}
              >
                <textarea
                  rows={3}
                  placeholder="Describe the staged changes"
                  value={message}
                  onChange={(e) => type(e.target.value)}
                  maxLength={4000}
                />
                <div className="row">
                  <button type="button" className="link grow" onClick={() => setSource('staged')}>
                    Review staged files
                  </button>
                  <DraftCommit
                    compact
                    project={project}
                    repo={repo}
                    files={info.staged}
                    disabled={busy || !!message}
                    edit={type}
                    fail={set}
                  />
                  <button
                    className="button primary"
                    disabled={busy || !info.staged.length || !message.trim()}
                  >
                    Commit staged
                  </button>
                </div>
              </form>
            )}
          </>
        )}
        {busy && <Spinner />}
        {notice && <small role="status">{notice}</small>}
      </div>
      {children({
        options: (
          <>
            {!!saved.data?.length && (
              <optgroup label="This chat">
                {saved.data.map((r) => (
                  <option key={r.id} value={'turn:' + r.id}>
                    {r.label}
                  </option>
                ))}
              </optgroup>
            )}
            {info?.bases?.length > 0 && (
              <optgroup label="Compare branch with">
                {info.bases.map((r) => (
                  <option key={r.name} value={'base:' + r.id}>
                    {r.name} → HEAD
                  </option>
                ))}
              </optgroup>
            )}
            {info?.commits?.length > 0 && (
              <optgroup label="Recent commits">
                {info.commits.map((r) => (
                  <option key={r.id} value={'commit:' + r.id} title={r.author + ' · ' + r.date}>
                    {r.id.slice(0, 8)} · {r.title}
                  </option>
                ))}
              </optgroup>
            )}
          </>
        ),
        tools: (file) => {
          if (!info || source.includes(':')) return null
          const staged = source === 'staged' || (source === 'all' && info.staged.includes(file.path))
          return (
            <Icon
              disabled={busy}
              title={staged ? 'Unstage file' : 'Stage file'}
              onClick={() => run(staged ? 'unstage' : 'stage', { paths: [file.path] })}
            >
              {staged ? <Minus /> : <Plus />}
            </Icon>
          )
        },
      })}
    </>
  )
}
