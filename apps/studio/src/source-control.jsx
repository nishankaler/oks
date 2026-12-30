import { stackOf } from './stacks.mjs'
import { useWatches } from './pr-watch'
import { DraftCommit } from './predict-commit'
import { useState } from 'react'
import {
  GitBranch,
  Folders,
  GitCommitHorizontal,
  GitPullRequest,
  CircleDot,
  ArrowUp,
  ArrowDown,
  RefreshCw,
  Plus,
  Minus,
  Clipboard,
  ChevronRight,
  MessageSquarePlus,
} from 'lucide-react'
import { call, Icon, Link, Load, Modal, Spinner, useLoad } from './ui'
import './source-control.css'

function Patch({ project, file, source }) {
  const state = useLoad(() => call('diff', project, file, source), [project, file, source])
  return (
    <Load state={state}>
      {(text) => (
        <pre className="gitPatch">
          {text.split('\n').map((line, i) => (
            <div key={i} className={line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : ''}>
              {line || ' '}
            </div>
          ))}
        </pre>
      )}
    </Load>
  )
}
function ReviewFiles({ project, files, staged, busy, run }) {
  const [focus, show] = useState('')
  const action = staged ? 'unstage' : 'stage'
  const label = staged ? 'Unstage' : 'Stage'
  const paths = files.filter((f) => !f.conflict).map((f) => f.path)
  if (!files.length) return null
  return (
    <section className="scSection">
      <div className="row scSectionHead">
        <b className="grow">
          {staged ? 'Staged' : 'Working Tree'} · {files.length}
        </b>
        <button
          disabled={busy || !paths.length || paths.length > 500}
          onClick={() => run(action, { paths })}
        >
          {label} All
        </button>
      </div>
      {files.slice(0, 500).map((file) => (
        <div key={file.path}>
          <div className="row scFile">
            <button
              className="grow"
              title={file.path}
              onClick={() => show(focus === file.path ? '' : file.path)}
              aria-expanded={focus === file.path}
            >
              <ChevronRight className={focus === file.path ? 'down' : ''} />
              <code title={file.code === '??' ? 'Untracked' : undefined}>
                {file.code === '??' ? 'U' : file.code}
              </code>
              <span className="grow">{file.path}</span>
            </button>
            {file.conflict ? (
              <small>Conflict</small>
            ) : (
              <Icon
                title={label + ' ' + file.path}
                disabled={busy}
                onClick={() => run(action, { paths: [file.path] })}
              >
                {staged ? <Minus /> : <Plus />}
              </Icon>
            )}
          </div>
          {focus === file.path && (
            <Patch file={file.path} project={project} source={staged ? 'staged' : 'working'} />
          )}
        </div>
      ))}
      {files.length > 500 && <p>Showing 500 paths. Check the full list in Terminal before committing.</p>}
    </section>
  )
}

function Checks({ project, number, prs, repo, lab, insert, run, busy }) {
  const state = useLoad(
    () => call('sourceControl', project, prs ? 'checks' : 'issueView', { number, lab }),
    [project, number, prs]
  )
  return (
    <Load state={state}>
      {(pr) => (
        <div className="scChecks">
          {pr.body && <p>{pr.body}</p>}
          {!!pr.comments?.length && (
            <details>
              <summary>{pr.comments.length} comments</summary>
              {pr.comments.map((c, i) => (
                <p key={i}>
                  <b>{c.author?.login}</b> · {c.body}
                </p>
              ))}
            </details>
          )}
          <button
            className="link"
            onClick={() => insert([pr.url, pr.title, pr.body?.slice(0, 12000)].join('\n'))}
          >
            Add description to draft
          </button>
          <details>
            <summary>Add comment</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                run('comment', {
                  repo,
                  issue: !prs,
                  number,
                  body: new FormData(e.currentTarget).get('body'),
                })
              }}
            >
              <textarea name="body" placeholder="Write a comment" required maxLength={20000} />
              <button type="submit" className="button" disabled={busy}>
                Review Comment…
              </button>
            </form>
          </details>
          {prs && (
            <>
              <small>
                {pr.changedFiles !== 'Unknown' && pr.changedFiles + ' files · '}
                {!lab && '+' + pr.additions + ' −' + pr.deletions + ' · '}{' '}
                {pr.mergeable === 'unknown' ? 'Merge status pending' : pr.mergeable.toLowerCase()}
              </small>
              {pr.statusCheckRollup.map((check, i) => (
                <div className="row" key={i}>
                  <span className="grow">{check.name}</span>
                  <small>{check.status}</small>
                </div>
              ))}
              {!pr.statusCheckRollup.length && <small>No checks reported.</small>}
              {!!pr.files?.length && (
                <details>
                  <summary>Changed files</summary>
                  {pr.files.map((f) => (
                    <div className="row" key={f.path}>
                      <span className="grow">{f.path}</span>
                      <small>
                        +{f.additions} −{f.deletions}
                      </small>
                    </div>
                  ))}
                </details>
              )}
              {!pr.isDraft && pr.state === 'OPEN' && (
                <button
                  className="button"
                  disabled={busy || pr.mergeable === 'CONFLICTING'}
                  onClick={() => run('merge', { repo, number, sha: pr.headRefOid, base: pr.baseRefName })}
                >
                  Squash and merge…
                </button>
              )}
            </>
          )}
        </div>
      )}
    </Load>
  )
}

function ReviewList({ project, fixing, tab, branch, insert, repo, lab, run, busy }) {
  const prs = tab === 'Pull Requests'
  const noun = prs && lab ? 'merge requests' : tab.toLowerCase()
  const watches = useWatches(project, fixing)
  const state = useLoad(
    () => call('sourceControl', project, prs ? 'pulls' : 'issues', { lab }),
    [project, tab, lab]
  )
  const [query, filter] = useState('')
  const [selected, select] = useState()
  if (prs && watches.review) return watches.review
  return (
    <>
      {prs && !lab && watches.section}
      <Load state={state}>
        {(rows) => {
          const matches = rows
            .filter((r) =>
              (r.number + ' ' + r.title + ' ' + r.author).toLowerCase().includes(query.toLowerCase())
            )
            .sort((a, b) => Number(b.headRefName === branch) - Number(a.headRefName === branch))
          return (
            <>
              <input
                type="search"
                placeholder={'Filter ' + noun}
                value={query}
                onChange={(e) => filter(e.target.value)}
              />
              {!matches.length && <div className="empty">No matching open {noun}.</div>}
              {matches.map((row) => (
                <div key={row.number} id={'pr-' + row.number} className="scDetail">
                  <div className="row">
                    <span className="grow">
                      <Link url={row.url}>
                        {prs ? <GitPullRequest /> : <CircleDot />} {lab && prs ? '!' : '#'}
                        {row.number}
                      </Link>{' '}
                      {row.title}
                    </span>
                    {prs && !lab && watches.button(row.number, repo)}
                    <Icon title="Add to draft" onClick={() => insert(row.title + '\n' + row.url)}>
                      <MessageSquarePlus />
                    </Icon>
                  </div>
                  <div className="row">
                    <small className="grow">
                      {row.author}
                      {prs && ' · ' + row.headRefName + ' → ' + row.baseRefName}
                      {row.isDraft ? ' · Draft' : ''}
                      {row.reviewDecision && ' · ' + row.reviewDecision.toLowerCase().replaceAll('_', ' ')}
                    </small>
                    <button onClick={() => select(row.number === selected ? null : row.number)}>
                      {row.number === selected ? 'Hide details' : prs ? 'Checks' : 'Details'}
                    </button>
                  </div>
                  {prs && stackOf(rows, row).length > 1 && (
                    <div className="prLayers">
                      <small>Stack</small>
                      {stackOf(rows, row).map((layer, i) => (
                        <button
                          key={layer.number}
                          className={layer === row ? 'active' : ''}
                          title={layer.title}
                          onClick={() => {
                            filter('')
                            select(layer.number)
                            requestAnimationFrame(() =>
                              document
                                .getElementById('pr-' + layer.number)
                                ?.scrollIntoView({ block: 'nearest' })
                            )
                          }}
                        >
                          {i + 1} · {lab ? '!' : '#'}
                          {layer.number}
                        </button>
                      ))}
                    </div>
                  )}
                  {selected === row.number && (
                    <Checks {...{ project, repo, lab, run, busy, prs, insert }} number={row.number} />
                  )}
                </div>
              ))}
            </>
          )
        }}
      </Load>
    </>
  )
}

export function SourceControl({
  project,
  models,
  preferred,
  open,
  close,
  insert,
  branches,
  changed,
  repositories,
}) {
  const [tab, choose] = useState('Changes')
  const [busy, loading] = useState(false),
    [error, fail] = useState(''),
    [message, edit] = useState(''),
    [done, report] = useState('')
  const state = useLoad(() => call('sourceControl', project.id, 'status'), [project.id])
  async function run(action, data) {
    if (busy) return
    loading(true)
    fail('')
    report('')
    try {
      const result = await call('sourceControl', project.id, action, { ...data, lab: state.data?.lab })
      if (!result) return
      if (action === 'commit') edit('')
      if (action === 'issue') choose('Issues')
      if (action === 'pr') choose('Pull Requests')
      report(
        result.url ||
          {
            merge: 'Pull request merged.',
            init: 'Repository initialized.',
            push: 'Branch pushed.',
            commit: 'Committed staged changes.',
          }[action] ||
          ''
      )
      state.refresh()
      changed()
    } catch (e) {
      fail(e.message)
    } finally {
      loading(false)
    }
  }
  return (
    <Modal title="Source Control" close={close}>
      <div className="sc">
        <Load state={state}>
          {(s) => {
            if (s.missing)
              return (
                <>
                  <p>This folder has no Git repository.</p>
                  <button className="button" onClick={repositories}>
                    <Folders />
                    Project Repositories
                  </button>
                  <button className="button primary" disabled={busy} onClick={() => run('init')}>
                    Initialize Git
                  </button>
                </>
              )
            const staged = s.files.filter((f) => f.staged)
            return (
              <>
                <div className="row scTop">
                  <button className="grow" onClick={branches} title="Switch or create branch">
                    <GitBranch />
                    <span className="grow">{s.branch || s.head.slice(0, 9) || 'No branch'}</span>
                  </button>
                  <Icon title="Project Repositories" onClick={repositories}>
                    <Folders />
                  </Icon>
                  {s.tracking && (
                    <small className="row">
                      <ArrowUp />
                      {s.ahead}
                      <ArrowDown />
                      {s.behind}
                    </small>
                  )}
                  <Icon
                    title="Refresh Git status"
                    disabled={busy}
                    onClick={() => {
                      state.refresh()
                      changed()
                      fail('')
                    }}
                  >
                    <RefreshCw />
                  </Icon>
                  {(s.repo || s.lab) && s.branch && s.head && (
                    <button className="button" disabled={busy} onClick={() => run('push')}>
                      <ArrowUp />
                      Push
                    </button>
                  )}
                </div>
                <div className="tabs">
                  {['Changes', 'History', ...(s.repo || s.lab ? ['Pull Requests', 'Issues'] : [])].map(
                    (t) => (
                      <button key={t} className={tab === t ? 'chosen' : ''} onClick={() => choose(t)}>
                        {s.lab && t === 'Pull Requests' ? 'Merge Requests' : t}
                      </button>
                    )
                  )}
                </div>
                {tab === 'Changes' && (
                  <>
                    <ReviewFiles {...{ busy, run }} files={staged} project={project.id} staged />
                    <ReviewFiles
                      {...{ busy, run }}
                      files={s.files.filter((f) => f.working)}
                      project={project.id}
                    />
                    {!s.files.length ? (
                      <div className="empty">Working tree clean</div>
                    ) : (
                      <>
                        <textarea
                          rows={2}
                          placeholder="Commit message"
                          aria-label="Commit message"
                          maxLength={4000}
                          value={message}
                          onChange={(e) => edit(e.target.value)}
                        />
                        <div className="row">
                          <small className="grow">{staged.length} staged</small>
                          <DraftCommit
                            project={project.id}
                            files={staged.map((file) => file.path)}
                            disabled={busy || !!message || staged.some((file) => file.conflict)}
                            edit={edit}
                            fail={fail}
                          />
                          <button
                            className="button primary"
                            disabled={busy || !staged.length || !message.trim()}
                            onClick={() => run('commit', { message })}
                          >
                            <GitCommitHorizontal />
                            Commit Staged
                          </button>
                        </div>
                      </>
                    )}
                  </>
                )}
                {tab === 'History' && (
                  <>
                    {!s.log.length && <div className="empty">No commits yet.</div>}
                    {s.log.map(([hash, title]) => (
                      <div key={hash} className="row entry">
                        <code title={hash}>{hash.slice(0, 9)}</code>
                        <span className="grow" title={title}>
                          {title}
                        </span>
                        <Icon title="Copy commit ID" onClick={() => navigator.clipboard.writeText(hash)}>
                          <Clipboard />
                        </Icon>
                      </div>
                    ))}
                  </>
                )}
                {tab === 'Pull Requests' && s.branch && (
                  <button className="button" onClick={() => choose('Create')}>
                    <Plus />
                    {s.lab ? 'New Merge Request' : 'New Pull Request'}
                  </button>
                )}
                {['Pull Requests', 'Issues'].includes(tab) && (
                  <ReviewList
                    {...{ insert, tab, branch: s.branch, run, busy, repo: s.repo, lab: s.lab }}
                    project={project.id}
                    fixing={{
                      models,
                      preferred,
                      open: (id) => {
                        close()
                        open(id)
                      },
                    }}
                    key={tab}
                  />
                )}
                {tab === 'Issues' && (
                  <button className="button" onClick={() => choose('New issue')}>
                    <Plus />
                    New issue
                  </button>
                )}
                {tab === 'New issue' && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      run('issue', Object.fromEntries(new FormData(e.currentTarget)))
                    }}
                  >
                    <label>
                      Title
                      <input name="title" required maxLength={240} />
                    </label>
                    <label>
                      Description
                      <textarea name="body" rows={4} required maxLength={20000} />
                    </label>
                    <button className="button primary" disabled={busy}>
                      Create issue
                    </button>
                  </form>
                )}
                {tab === 'Create' && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      run('pr', Object.fromEntries(new FormData(e.currentTarget)))
                    }}
                  >
                    <p>
                      Use the published version of {s.branch} on {s.repo || s.lab}. Push your branch first.
                    </p>
                    <label>
                      Base branch
                      <input required name="base" defaultValue="main" />
                    </label>
                    <label>
                      Title
                      <input required name="title" maxLength={240} defaultValue={s.log[0]?.[1]} />
                    </label>
                    <label>
                      Description
                      <textarea name="body" rows={4} required maxLength={20000} />
                    </label>
                    <div className="row footer">
                      <label className="row">
                        <input type="checkbox" name="draft" />
                        Draft
                      </label>
                      <button className="button primary" disabled={busy}>
                        {s.lab ? 'Create Merge Request' : 'Create Pull Request'}
                      </button>
                    </div>
                  </form>
                )}
                {s.lab && <small>gitlab.com/{s.lab} · Uses the signed-in GitLab CLI.</small>}
                {!s.repo && !s.lab && (
                  <small>
                    Connect a GitHub or GitLab.com origin and sign in with its CLI for remote actions.
                  </small>
                )}
              </>
            )
          }}
        </Load>
        {busy && <Spinner />}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {done &&
          (done.startsWith('https:') ? (
            <Link url={done}>Open on GitHub</Link>
          ) : (
            <small role="status">{done}</small>
          ))}
      </div>
    </Modal>
  )
}
