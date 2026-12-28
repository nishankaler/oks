import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  FilePlus,
  FolderPlus,
  GitCommitHorizontal,
  History,
  ListOrdered,
  Pencil,
} from 'lucide-react'
import { call, Icon, Load, Modal, Spinner, useLoad } from './ui'
import './explorer.css'

// Keep filenames in this window only, even if a panel closes or a project changes.
const recent = new Map()
const titles = {
  create: 'New file',
  mkdir: 'New folder',
  rename: 'Rename file',
  duplicate: 'Duplicate file',
}

function suggested(action, file, folder) {
  if (action === 'rename') return file
  if (action === 'duplicate') {
    const dot = file.lastIndexOf('.')
    const index = dot > file.lastIndexOf('/') + 1 ? dot : file.length
    return file.slice(0, index) + ' copy' + file.slice(index)
  }
  return folder ? folder + '/' : ''
}

function FileAction({ project, action, file, folder, close, done }) {
  const [path, change] = useState(() => suggested(action, file, folder))
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const from = action === 'rename' || action === 'duplicate' ? file : undefined
  async function submit(event) {
    event.preventDefault()
    if (busy) return
    wait(true)
    fail('')
    try {
      const result = await call('explorer', project, action, { path, from })
      if (result) {
        if (action === 'rename')
          recent.set(
            project,
            (recent.get(project) || []).filter((p) => p !== from)
          )
        done(action, result.path, from)
        close()
        window.dispatchEvent(new Event('gitChanged'))
      }
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title={titles[action]} close={() => !busy && close()}>
      <form onSubmit={submit} className="explorerAction">
        {from && <p>{from}</p>}
        <label>
          Project-relative path
          <input
            autoFocus
            readOnly={busy}
            value={path}
            spellCheck={false}
            maxLength={2048}
            onFocus={(e) => {
              const start = from ? path.lastIndexOf('/') + 1 : path.length
              const dot = path.lastIndexOf('.')
              e.target.setSelectionRange(start, from && dot > start ? dot : path.length)
            }}
            onChange={(e) => change(e.target.value)}
            placeholder={action === 'mkdir' ? 'src/components' : 'src/index.js'}
          />
        </label>
        <small>Choose an existing parent folder and an unused name.</small>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="row footer">
          <button type="button" className="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !path.trim() || path === from || path.endsWith('/')}
          >
            {busy && <Spinner />}
            {from ? (action === 'rename' ? 'Rename' : 'Duplicate') : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Revision({ project, file, commit, back }) {
  const state = useLoad(
    () => call('diff', project, file, 'commit:' + commit.id),
    [project, file, commit.id]
  )
  return (
    <>
      <div className="row">
        <Icon title="Back to file history" onClick={back}>
          <ChevronLeft />
        </Icon>
        <b title={commit.title}>{commit.title || commit.id.slice(0, 8)}</b>
        <Icon title="Copy commit ID" onClick={() => navigator.clipboard.writeText(commit.id)}>
          <Copy />
        </Icon>
      </div>
      <small>
        {commit.id.slice(0, 8)} · {commit.author} · {commit.date}
      </small>
      <Load state={state} label="Reading patch…">
        {(diff) => (
          <pre className="explorerPatch scroll">
            {diff
              ? diff.split('\n').map((row, i) => (
                  <div key={i} className={row.startsWith('+') ? 'add' : row.startsWith('-') ? 'del' : ''}>
                    {row || ' '}
                  </div>
                ))
              : 'No patch for this path.'}
          </pre>
        )}
      </Load>
    </>
  )
}

function Blame({ project, file, open, first }) {
  const [start, go] = useState(Math.floor((Math.max(1, first || 1) - 1) / 160) * 160 + 1)
  const state = useLoad(
    () => call('explorer', project, 'blame', { path: file, start }),
    [project, file, start]
  )
  return (
    <Load state={state} label="Reading Git blame…">
      {({ total, rows }) =>
        !total ? (
          <p>Empty file</p>
        ) : (
          <>
            <div className="row explorerPager">
              <small className="grow">
                Open a line · {start}–{start + rows.length - 1} of {total}
              </small>
              <Icon title="Previous lines" disabled={start <= 1} onClick={() => go(start - 160)}>
                <ChevronLeft />
              </Icon>
              <Icon
                title="Next lines"
                disabled={start + rows.length > total}
                onClick={() => go(start + rows.length)}
              >
                <ChevronRight />
              </Icon>
            </div>
            <div className="scroll explorerRows" key={start}>
              {rows.map((row) => (
                <button
                  key={row.line}
                  className="row full left explorerLine"
                  onClick={() => open(file, row.line)}
                  title={'Line ' + row.line + ' · ' + row.author + ' · ' + row.title}
                >
                  <small>{row.line}</small>
                  <span>
                    {/^0+$/.test(row.id) ? 'Working tree' : row.id.slice(0, 7) + ' · ' + row.author}
                  </span>
                  <code className="grow">{row.text || ' '}</code>
                </button>
              ))}
            </div>
          </>
        )
      }
    </Load>
  )
}

function FileHistory({ project, file, close, open }) {
  const state = useLoad(() => call('explorer', project, 'history', { path: file }), [project, file])
  const [commit, choose] = useState(null)
  return (
    <Modal title="File history" close={close}>
      <div className="explorerHistory">
        <small title={file}>{file}</small>
        {commit ? (
          <Revision project={project} file={file} commit={commit} back={() => choose(null)} />
        ) : (
          <Load state={state} label="Reading commits…">
            {(entries) =>
              !entries.length ? (
                <p>No commits for this path.</p>
              ) : (
                <>
                  <small>Latest {entries.length} commits for this path · Open a patch</small>
                  <div className="scroll explorerRows">
                    {entries.map((row) => (
                      <button key={row.id} className="row entry full left" onClick={() => choose(row)}>
                        <GitCommitHorizontal />
                        <span className="grow">
                          <strong>{row.title || 'Untitled commit'}</strong>
                          <small>
                            {row.id.slice(0, 8)} · {row.author} · {row.date}
                          </small>
                        </span>
                        <ChevronRight />
                      </button>
                    ))}
                  </div>
                </>
              )
            }
          </Load>
        )}
        <button className="button" onClick={() => open(file)}>
          Open current file
        </button>
      </div>
    </Modal>
  )
}

export function ExplorerBar({ project, tab, folder, open, done }) {
  const [action, show] = useState('')
  const file = tab?.path
  const parent = file ? file.split('/').slice(0, -1).join('/') : folder
  useEffect(() => {
    if (!file) return
    const others = (recent.get(project) || []).filter((p) => p !== file)
    recent.delete(project)
    recent.set(project, [file, ...others].slice(0, 16))
    if (recent.size > 20) recent.delete(recent.keys().next().value)
  }, [project, file])

  const close = () => show('')
  const jump = (path, line) => {
    close()
    open(path, line)
  }
  let panel
  if (Object.hasOwn(titles, action))
    panel = <FileAction {...{ project, action, file, close, done }} folder={parent} />
  if (action === 'history') panel = <FileHistory {...{ project, file, close }} open={jump} />
  if (action === 'blame')
    panel = (
      <Modal title="Git blame" close={close}>
        <div className="explorerHistory">
          <small title={file}>{file}</small>
          <Blame project={project} file={file} open={jump} first={tab.line} />
        </div>
      </Modal>
    )
  if (action === 'recent')
    panel = (
      <Modal title="Recent files" close={close}>
        {recent.get(project)?.length ? (
          recent.get(project).map((path) => (
            <button key={path} className="row entry full left" onClick={() => jump(path)}>
              <span className="grow" title={path}>
                {path}
              </span>
            </button>
          ))
        ) : (
          <p>Open a file to see it here.</p>
        )}
      </Modal>
    )

  return (
    <div className="row explorerBar">
      <Icon title="New file" onClick={() => show('create')}>
        <FilePlus />
      </Icon>
      <Icon title="New folder" onClick={() => show('mkdir')}>
        <FolderPlus />
      </Icon>
      <small className="grow" title={parent || 'Project root'}>
        {parent || 'Project root'}
      </small>
      {file && (
        <>
          <Icon title="Rename file" onClick={() => show('rename')}>
            <Pencil />
          </Icon>
          <Icon title="Duplicate file" onClick={() => show('duplicate')}>
            <Copy />
          </Icon>
          <Icon title="File history" onClick={() => show('history')}>
            <GitCommitHorizontal />
          </Icon>
          <Icon title="Git blame" onClick={() => show('blame')}>
            <ListOrdered />
          </Icon>
        </>
      )}
      <Icon title="Recent files" onClick={() => show('recent')}>
        <History />
      </Icon>
      {panel && createPortal(panel, document.body)}
    </div>
  )
}
