import { useState } from 'react'
import { GitBranch, FolderPlus, FolderOpen, Link2Off, RefreshCw } from 'lucide-react'
import { Modal, Icon, call, useLoad, Load, Spinner } from './ui'
export function Repositories({ project, close, open }) {
  const state = useLoad(() => call('repoGroup', project.id, 'list'), [project.id])
  const [roots, select] = useState([]),
    [branch, type] = useState('')
  const [busy, set] = useState(false),
    [error, fail] = useState('')
  async function run(action, data) {
    if (busy) return
    fail('')
    set(true)
    try {
      const value = await call('repoGroup', project.id, action, data)
      if (value) open(value)
      else if (action !== 'create') {
        select([])
        state.refresh()
      }
    } catch (e) {
      fail(e.message)
    } finally {
      set(false)
    }
  }
  return (
    <Modal title="Project Repositories" close={() => !busy && close()}>
      <p>Track folders in {project.name} or check out the same new branch across multiple repositories.</p>
      <div className="row">
        <button className="button" disabled={busy} onClick={() => run('add')}>
          <FolderPlus />
          Add Folder
        </button>
        <button className="button" disabled={busy} onClick={() => run('workspace')}>
          Import Workspace
        </button>
        <Icon
          title="Refresh repositories"
          disabled={busy}
          onClick={() => {
            select([])
            state.refresh()
          }}
        >
          <RefreshCw />
        </Icon>
      </div>
      <Load state={state}>
        {(rows) => (
          <>
            <div className="scroll" style={{ maxHeight: '36vh', marginBlock: 14 }}>
              {!rows.length && (
                <p>No repositories found. Choose a Git folder or import a .code-workspace file.</p>
              )}
              {rows.map((row) => (
                <div className="row entry" key={row.root} title={row.root}>
                  <input
                    aria-label={'Include ' + row.label}
                    type="checkbox"
                    checked={roots.includes(row.root)}
                    disabled={busy || !row.rev}
                    onChange={(e) =>
                      select(e.target.checked ? [...roots, row.root] : roots.filter((k) => k !== row.root))
                    }
                  />
                  <span className="grow">
                    {row.label}
                    <small>
                      {row.missing
                        ? 'Unavailable'
                        : (row.branch || 'Detached') + ' · ' + (row.rev?.slice(0, 9) || 'No commits')}
                      {row.external ? ' · Linked' : ''}
                    </small>
                  </span>
                  <Icon
                    title={'Open ' + row.label}
                    disabled={busy || row.missing}
                    onClick={() => run('open', row.root)}
                  >
                    <FolderOpen />
                  </Icon>
                  {row.external && (
                    <Icon title="Unlink folder" disabled={busy} onClick={() => run('unlink', row.root)}>
                      <Link2Off />
                    </Icon>
                  )}
                </div>
              ))}
            </div>
            {rows.length > 0 && (
              <>
                <label>
                  New Branch
                  <input
                    value={branch}
                    onChange={(e) => type(e.target.value)}
                    placeholder="feature/new-work"
                    maxLength={180}
                  />
                </label>
                <small>
                  Each selected repository starts at its own committed HEAD. Studio opens the checkouts
                  together in a separate project.
                </small>
                <div className="row footer">
                  <button
                    className="button primary"
                    disabled={busy || !branch.trim() || roots.length === 0 || roots.length > 16}
                    onClick={() => run('create', { roots, branch: branch.trim() })}
                  >
                    <GitBranch />
                    Create Worktrees · {roots.length}
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </Load>
      {busy && <Spinner />}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
