import { useState, useEffect, useRef } from 'react'
import {
  ChevronUp,
  ChevronDown,
  Check,
  Maximize2,
  Minimize2,
  ChevronLeft,
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  Plus,
  RefreshCw,
  X,
  MessageSquarePlus,
  Columns2,
  Rows2,
  Clipboard,
  CodeXml,
} from 'lucide-react'
import { call, useLoad, Load, Icon, Filter } from './ui'
import { FileEditor, previewMarkup } from './file-editor'
import { Pencil } from 'lucide-react'
import { GitBar } from './revisions'
import { ExplorerBar } from './explorer'
import { excerptFor } from './review.mjs'
import { parseDelimitedPreview } from '../main/shared/delimitedPreview.mjs'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import './review.css'
function Tree({ project, path = '', open, folder, selectFolder }) {
  const files = useLoad(() => call('files', project, path), [project, path])
  const [expanded, set] = useState(() => {
    const part = folder.slice(path ? path.length + 1 : 0).split('/')[0]
    return part ? [path ? path + '/' + part : part] : []
  })
  return (
    <Load state={files}>
      {(list) =>
        list.length ? (
          list.map((f) => {
            const shown = expanded.includes(f.path)
            return (
              <div key={f.path}>
                <button
                  className="file"
                  aria-expanded={f.dir ? shown : undefined}
                  onClick={() => {
                    if (!f.dir) return open(f.path)
                    selectFolder(shown ? path : f.path)
                    set(shown ? expanded.filter((p) => p !== f.path) : [...expanded, f.path])
                  }}
                >
                  {f.dir ? (
                    <>
                      <ChevronRight className={shown ? 'down' : ''} />
                      {shown ? <FolderOpen /> : <Folder />}
                    </>
                  ) : (
                    <File />
                  )}
                  {f.name}
                </button>
                {shown && (
                  <div className="nested">
                    <Tree path={f.path} {...{ project, open, folder, selectFolder }} />
                  </div>
                )}
              </div>
            )
          })
        ) : (
          <small>Empty folder</small>
        )
      }
    </Load>
  )
}
function Changes({
  thread,
  project,
  open,
  reviewed,
  source,
  setSource,
  insert,
  review,
  attach,
  repo,
  setRepo,
  changed,
}) {
  const state = useLoad(
    () => call('changes', project, source, repo, thread),
    [project, source, repo, thread]
  )
  useEffect(() => {
    const update = () => {
      state.refresh()
      expand(new Set())
    }
    window.addEventListener('gitChanged', update)
    return () => window.removeEventListener('gitChanged', update)
  }, [])
  const [expanded, expand] = useState(new Set())
  return (
    <GitBar {...{ project, thread, repo, setRepo, source, setSource, changed }}>
      {({ options, tools }) => (
        <>
          <div className="row reviewSource">
            <select
              aria-label="Change source"
              value={source}
              onChange={(e) => {
                setSource(e.target.value)
                expand(new Set())
              }}
            >
              <option value="all">All changes</option>
              <option value="staged">Staged</option>
              <option value="working">Unstaged</option>
              {options}
            </select>
            {!!state.data?.length && state.data.length <= 24 && (
              <button
                className="button"
                onClick={() => expand(expanded.size ? new Set() : new Set(state.data.map((f) => f.path)))}
              >
                {expanded.size ? 'Collapse all' : 'Expand all'}
              </button>
            )}
          </div>
          <Load state={state}>
            {(rows) =>
              rows.length ? (
                rows.map((f) => {
                  const shown = expanded.has(f.path)
                  const collapse = () => {
                    const next = new Set(expanded)
                    if (shown) next.delete(f.path)
                    else next.add(f.path)
                    expand(next)
                  }
                  return (
                    <div key={f.path}>
                      <div className="row changeFile">
                        <Icon title={shown ? 'Collapse patch' : 'Expand patch'} onClick={collapse}>
                          {shown ? <ChevronDown /> : <ChevronRight />}
                        </Icon>
                        <button className="file grow" onClick={() => open(f.path)}>
                          {reviewed.has(f.path) ? <Check aria-label="Reviewed" /> : <code>{f.status}</code>}
                          {f.path}
                        </button>
                        {tools(f)}
                      </div>
                      {shown && (
                        <div className="inlineReview">
                          <Preview
                            project={project}
                            mode="Changes"
                            path={f.path}
                            source={source}
                            repo={repo}
                            thread={thread}
                            back={collapse}
                            {...{ reviewed, review, insert, attach }}
                          />
                        </div>
                      )}
                    </div>
                  )
                })
              ) : (
                <div className="empty">
                  {source === 'all' ? 'Working tree clean' : 'No matching changes'}
                </div>
              )
            }
          </Load>
        </>
      )}
    </GitBar>
  )
}
function Search({ project, query, filter, open }) {
  const [term, setTerm] = useState(query)
  const [regex, pattern] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setTerm(query), 200)
    return () => clearTimeout(timer)
  }, [query])
  const state = useLoad(
    () => (term.trim() ? call('grep', project, term, regex) : { results: [] }),
    [project, term, regex]
  )
  return (
    <>
      <Filter
        value={query}
        set={filter}
        placeholder={regex ? 'Regular expression' : 'Find in project'}
        focus
      />
      <button aria-pressed={regex} className="link" onClick={() => pattern(!regex)}>
        .* Regular expression · {regex ? 'On' : 'Off'}
      </button>
      <Load state={state} label="Searching…">
        {({ results, truncated }) => (
          <>
            <small className="searchCount">
              {!term.trim()
                ? 'Search text in project files'
                : results.length + ' matches' + (truncated ? ' · Search limited' : '')}
            </small>
            {results.map((r) => (
              <button className="match" key={r.path + ':' + r.line} onClick={() => open(r.path, r.line)}>
                <small>
                  {r.path} · {r.line}
                </small>
                <code>{r.text}</code>
              </button>
            ))}
          </>
        )}
      </Load>
    </>
  )
}
function Split({ lines }) {
  const rows = []
  for (let i = 0; i < lines.length;) {
    if (
      (lines[i].startsWith('-') && !lines[i].startsWith('--- ')) ||
      (lines[i].startsWith('+') && !lines[i].startsWith('+++ '))
    ) {
      const removed = [],
        added = []
      while (lines[i]?.startsWith('-')) removed.push(lines[i++])
      while (lines[i]?.startsWith('+')) added.push(lines[i++])
      for (let n = 0; n < Math.max(removed.length, added.length); n++) rows.push([removed[n], added[n]])
    } else {
      rows.push([lines[i], lines[i]])
      i++
    }
  }
  return (
    <div className="splitDiff">
      {rows.map(([a, b], i) => (
        <div key={i} data-hunk={a?.startsWith('@@ ') ? 'true' : undefined} className="diffRow">
          <code className={a && a !== b ? 'del' : ''}>{a}</code>
          <code className={b && a !== b ? 'add' : ''}>{b}</code>
        </div>
      ))}
    </div>
  )
}
function Source({
  saved,
  project,
  text,
  path,
  mode,
  line,
  column,
  language,
  insert,
  attach,
  back,
  reviewed,
  review,
  stepFile,
}) {
  const [editing, edit] = useState(false)
  const changes = mode === 'Changes'
  const format = !changes && /\.(md|markdown|csv|tsv|json|ipynb)$/i.exec(path)?.[1].toLowerCase()
  const [rendered, render] = useState(!!format && !line)
  const [selection, select] = useState(line ? [line, line] : []),
    [split, toggle] = useState(false)
  const marker = useRef()
  const [hunk, setHunk] = useState(-1)
  const [comment, annotate] = useState(null)
  const [wrap, toggleWrap] = useState(() => localStorage.getItem('wrapDiff') === 'true')
  const container = useRef()
  useEffect(() => {
    localStorage.setItem('wrapDiff', String(wrap))
  }, [wrap])
  const count = changes ? text.match(/^@@ /gm)?.length || 0 : 0
  function step(n) {
    if (!count) return
    const next = hunk < 0 ? (n > 0 ? 0 : count - 1) : (hunk + n + count) % count
    const node = container.current.parentElement.querySelectorAll('[data-hunk]')[next]
    node?.scrollIntoView({ block: 'center' })
    node?.animate([{ backgroundColor: 'rgba(128,148,200,.38)' }, { backgroundColor: 'transparent' }], {
      duration: 800,
    })
    setHunk(next)
  }
  const [first, last] = selection.toSorted((a, b) => a - b)
  const lines = text.split('\n')
  useEffect(() => {
    marker.current?.scrollIntoView({ block: 'center' })
  }, [line])
  const excerpt =
    changes && first && count
      ? excerptFor(lines, first, last)
      : first
        ? lines.slice(first - 1, last).join('\n')
        : text
  const label = first
    ? (changes ? 'Diff ' : '') +
      (first === last ? 'Line ' : 'Lines ') +
      first +
      (first !== last ? '–' + last : '')
    : changes
      ? 'Diff'
      : 'File'
  return (
    <>
      <div className="row previewHead" ref={container}>
        <Icon title="Back" onClick={back}>
          <ChevronLeft />
        </Icon>
        <b className="grow" title={path}>
          {path}
        </b>
        {!changes && (
          <Icon title="Edit in Studio" onClick={() => edit(true)}>
            <Pencil />
          </Icon>
        )}
        {!changes && language && (
          <Icon
            title="Language tools for this file"
            onClick={() => language({ path, line: first || 1, column: first === line ? column || 1 : 1 })}
          >
            <CodeXml />
          </Icon>
        )}
        {editing && (
          <FileEditor
            {...{ project, path, text, saved, language }}
            initialLine={first || 1}
            initialColumn={first === line ? column || 1 : 1}
            close={() => edit(false)}
          />
        )}
        {!changes && (
          <button
            className="button"
            title="Open in text editor"
            onClick={() =>
              call('editor', project, path).catch((e) =>
                window.dispatchEvent(new CustomEvent('notice', { detail: e.message }))
              )
            }
          >
            Open
          </button>
        )}
        {changes && stepFile && (
          <>
            <Icon title="Previous file" onClick={() => stepFile(-1)}>
              <ChevronLeft />
            </Icon>
            <Icon title="Next file" onClick={() => stepFile(1)}>
              <ChevronRight />
            </Icon>
          </>
        )}
        {changes && (
          <Icon
            title={split ? 'Unified diff' : 'Split diff'}
            onClick={() => {
              select([])
              toggle(!split)
            }}
          >
            {split ? <Rows2 /> : <Columns2 />}
          </Icon>
        )}
        <Icon title="Copy selection or file" onClick={() => navigator.clipboard.writeText(excerpt)}>
          <Clipboard />
        </Icon>
        {!changes && (
          <Icon title="Reference in chat" onClick={() => attach(path)}>
            <Plus />
          </Icon>
        )}
      </div>
      {!changes && /\.(html?|svg)$/i.test(path) && (
        <button className="button" onClick={() => previewMarkup(text)}>
          Static preview
        </button>
      )}
      {format && (
        <button
          className="button"
          onClick={() => {
            select([])
            render(!rendered)
          }}
        >
          {rendered ? 'Show source' : 'Preview'}
        </button>
      )}
      {rendered ? (
        <DocumentView {...{ text, format }} />
      ) : (
        <>
          <div className="row selectionBar">
            <small className="grow">
              {first ? label : split ? 'Side by side' : 'Shift-click line numbers for a range'}
            </small>
            {first && (
              <button title="Comment on selection" onClick={() => annotate('')}>
                Comment
              </button>
            )}
            {first && (
              <Icon title="Clear selection" onClick={() => select([])}>
                <X />
              </Icon>
            )}
            <button
              title="Insert text in chat"
              disabled={excerpt.length > 32000}
              onClick={() => insert(path + ' · ' + label + '\n```\n' + excerpt + '\n```\n')}
            >
              <MessageSquarePlus />
              {first ? 'Add lines' : 'Add to chat'}
            </button>
          </div>
          {changes && (
            <div className="row diffTools">
              <button
                title={reviewed.get(path) === text ? 'Reviewed' : 'Mark reviewed'}
                onClick={() => review(path, text)}
                className={reviewed.get(path) === text ? 'chosen' : ''}
              >
                <Check />
                {reviewed.get(path) === text ? 'Reviewed' : 'Mark reviewed'}
              </button>
              <span className="grow" />
              {!split && <button onClick={() => toggleWrap(!wrap)}>{wrap ? 'Unwrap' : 'Wrap'}</button>}
              {!!count && (
                <>
                  <small>{hunk < 0 ? count + ' hunks' : hunk + 1 + ' / ' + count}</small>
                  <Icon title="Previous change" onClick={() => step(-1)}>
                    <ChevronUp />
                  </Icon>
                  <Icon title="Next change" onClick={() => step(1)}>
                    <ChevronDown />
                  </Icon>
                </>
              )}
            </div>
          )}
          {first && comment !== null && (
            <form
              className="reviewNote"
              onSubmit={(e) => {
                e.preventDefault()
                insert(path + ' · ' + label + '\n' + comment.trim() + '\n\n```\n' + excerpt + '\n```\n')
                annotate(null)
              }}
            >
              <textarea
                value={comment}
                onChange={(e) => annotate(e.target.value)}
                required
                autoFocus
                placeholder="Comment on this selection…"
              />
              <div className="row">
                <button type="button" onClick={() => annotate(null)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="button primary"
                  disabled={!comment.trim() || excerpt.length > 32000}
                >
                  Add comment to chat
                </button>
              </div>
            </form>
          )}
          {split ? (
            <Split lines={lines} />
          ) : (
            <pre className={'source ' + (wrap ? 'wrap' : '')}>
              {lines.map((value, i) => {
                const n = i + 1
                const highlight = n >= first && n <= last
                return (
                  <div
                    key={i}
                    ref={n === line ? marker : null}
                    data-hunk={changes && value.startsWith('@@ ') ? 'true' : undefined}
                    className={
                      highlight
                        ? 'highlight'
                        : !changes
                          ? ''
                          : value.startsWith('+')
                            ? 'add'
                            : value.startsWith('-')
                              ? 'del'
                              : ''
                    }
                  >
                    <button
                      className="lineNumber"
                      title={'Select line ' + n}
                      onClick={(e) => select([e.shiftKey && selection.length ? selection[0] : n, n])}
                    >
                      {n}
                    </button>
                    {value}
                  </div>
                )
              })}
            </pre>
          )}
        </>
      )}
    </>
  )
}

function DocumentView({ text, format }) {
  if (format === 'csv' || format === 'tsv') {
    const { rows, truncated } = parseDelimitedPreview(text, format === 'tsv' ? '\t' : ',')
    return (
      <div className="tablePreview scroll">
        <table>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {r.map((v, j) => (
                  <td key={j}>{v}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {truncated && <small>Partial table · Show source for all rows</small>}
      </div>
    )
  }
  const prose = (body) => (
    <Markdown
      remarkPlugins={[gfm]}
      components={{ img: ({ alt }) => <span>{alt}</span>, a: ({ children }) => <span>{children}</span> }}
    >
      {body}
    </Markdown>
  )
  if (format === 'md' || format === 'markdown')
    return <div className="agentMsg documentView">{prose(text)}</div>
  try {
    const json = JSON.parse(text)
    if (format === 'ipynb' && Array.isArray(json.cells)) {
      const str = (x) => (Array.isArray(x) ? x.join('') : String(x ?? ''))
      return (
        <div className="documentView agentMsg">
          {json.cells.slice(0, 200).map((cell, i) => (
            <section key={i}>
              <small>
                {cell.cell_type} · {i + 1}
              </small>
              {cell.cell_type === 'markdown' ? prose(str(cell.source)) : <pre>{str(cell.source)}</pre>}
              {cell.outputs?.map((o, k) => (
                <pre key={k}>{str(o.text ?? o.data?.['text/plain'] ?? o.ename)}</pre>
              ))}
            </section>
          ))}
          {json.cells.length > 200 && <small>First 200 cells</small>}
        </div>
      )
    }
    return <pre className="documentView">{JSON.stringify(json, null, 2)}</pre>
  } catch {
    return <small>Unable to render this document. Choose Show source.</small>
  }
}
function Preview({ thread, project, path, mode, source, repo = '', ...props }) {
  const office =
    mode !== 'Changes' &&
    /\.(docx?|pptx?|xlsx?|rtf|pages|numbers|key|pdf|png|jpe?g|gif|webp|heic|mp4|mov|m4v|mp3|wav|m4a|epub)$/i.test(
      path
    )
  const state = useLoad(
    () =>
      office ? null : call(mode === 'Changes' ? 'diff' : 'preview', project, path, source, repo, thread),
    [project, path, mode, source, repo, thread]
  )
  return (
    <>
      {!state.data && state.data !== '' && (
        <Icon title="Back" onClick={props.back}>
          <ChevronLeft />
        </Icon>
      )}
      {office ? (
        <div className="empty">
          <p>{path}</p>
          <button
            className="button primary"
            onClick={() =>
              call('office', project, path).catch((e) =>
                window.dispatchEvent(new CustomEvent('notice', { detail: e.message }))
              )
            }
          >
            Preview in Quick Look
          </button>
        </div>
      ) : (
        <Load state={state}>
          {(text) => (
            <Source
              saved={state.refresh}
              {...{
                project,
                text,
                path: mode === 'Changes' && repo ? repo + '/' + path : path,
                mode,
                ...props,
              }}
            />
          )}
        </Load>
      )}
    </>
  )
}

export function Inspector({ thread, project, close, attach, inspect, insert, initialMode, targetFile, language }) {
  const [mode, set] = useState(initialMode),
    [tabs, list] = useState([]),
    [current, activate] = useState(null),
    [query, filter] = useState(''),
    [rev, refresh] = useState(0)
  const [source, setSource] = useState('all')
  const [repo, pickRepo] = useState('')
  const [folder, selectFolder] = useState('')
  const fileTabs = useRef()
  useEffect(() => {
    fileTabs.current?.querySelector('.chosen')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current])
  const changed = () => {
    mark(new Map())
    window.dispatchEvent(new Event('gitChanged'))
  }
  function setRepo(rel) {
    pickRepo(rel)
    setSource('all')
    list((old) => old.filter((t) => t.mode !== 'Changes'))
    activate(null)
    mark(new Map())
  }
  useEffect(() => mark(new Map()), [source])
  useEffect(() => {
    if (source.startsWith('turn:')) {
      setSource('all')
      activate(null)
    }
    if (thread)
      return window.studio.listen((event) => {
        if (event.method === 'turn/completed' && event.params.threadId === thread) changed()
      })
  }, [thread])
  const [wide, expand] = useState(false)
  const [showFiles, tree] = useState(false),
    [help, hint] = useState(false)
  const [reviewed, mark] = useState(new Map())
  function review(path, text) {
    const next = new Map(reviewed)
    if (next.get(path) === text) next.delete(path)
    else next.set(path, text)
    mark(next)
  }
  const tab = tabs.find((t) => t.id === current)
  async function stepFile(n) {
    try {
      const rows = await call('changes', project, source, repo, thread)
      if (!rows.length) return activate(null)
      const i = rows.findIndex((f) => f.path === tab.path)
      open(rows[(i + n + rows.length) % rows.length].path)
    } catch (e) {
      window.dispatchEvent(new CustomEvent('notice', { detail: e.message }))
    }
  }
  const open = (path, line, targetMode = mode, column) => {
    const id = (targetMode === 'Changes' ? 'diff:' : 'file:') + path
    list((old) => [...old.filter((t) => t.id !== id), { id, path, line, column, mode: targetMode }])
    activate(id)
  }
  function afterAction(action, path, from) {
    refresh((n) => n + 1)
    if (action === 'mkdir') {
      set('Files')
      activate(null)
      selectFolder(path)
    } else {
      if (action === 'rename') list((old) => old.filter((t) => t.path !== from || t.mode === 'Changes'))
      selectFolder(path.split('/').slice(0, -1).join('/'))
      open(path)
    }
  }
  useEffect(() => {
    if (targetFile && initialMode === 'Files') {
      set('Files')
      open(targetFile.path, targetFile.line, 'Files', targetFile.column)
    }
  }, [targetFile])
  useEffect(() => {
    inspect(tab && tab.mode !== 'Changes' ? tab.path : '')
    return () => inspect('')
  }, [tab, inspect])
  const changeList = (
    <Changes
      key={repo}
      {...{
        thread,
        project,
        open,
        reviewed,
        review,
        insert,
        attach,
        source,
        setSource,
        repo,
        setRepo,
        changed,
      }}
    />
  )
  return (
    <aside className={'inspector ' + (tab ? 'wide' : '') + (wide ? ' fullPanel' : '')}>
      <div className="row inspectorHead">
        {['Files', 'Changes', 'Search'].map((m) => (
          <button
            key={m}
            className={m === mode && !tab ? 'chosen' : ''}
            onClick={() => {
              set(m)
              activate(null)
            }}
          >
            {m}
          </button>
        ))}
        {mode === 'Changes' && (
          <>
            {tab && (
              <button onClick={() => tree(!showFiles)}>{showFiles ? 'Hide files' : 'File list'}</button>
            )}
            <button title="Diff shortcuts" onClick={() => hint(!help)}>
              ?
            </button>
          </>
        )}
        <span className="grow" />
        <Icon title={wide ? 'Restore panel' : 'Expand panel'} onClick={() => expand(!wide)}>
          {wide ? <Minimize2 /> : <Maximize2 />}
        </Icon>
        <Icon
          title="Refresh"
          onClick={() => {
            mark(new Map())
            refresh(rev + 1)
          }}
        >
          <RefreshCw />
        </Icon>
        <Icon title="Close panel" onClick={close}>
          <X />
        </Icon>
      </div>
      {mode === 'Changes' && help && (
        <p className="reviewKeys">
          [ ] Files · J K Changes · V Split · F Expand · R Review · T File list · ? Help · ⌥⌘← → Focus
        </p>
      )}
      {!!tabs.length && (
        <div className="row fileTabs scroll" ref={fileTabs}>
          {tabs.map((t) => (
            <div key={t.id} className={'row terminalTab ' + (t === tab ? 'chosen' : '')}>
              <button
                title={t.path}
                onClick={() => {
                  activate(t.id)
                  set(t.mode)
                }}
              >
                {t.mode === 'Changes' ? 'Δ ' : ''}
                {t.path.split('/').at(-1)}
              </button>
              <Icon
                title={'Close ' + t.path}
                onClick={() => {
                  list(tabs.filter((r) => r !== t))
                  if (t === tab) activate(null)
                }}
              >
                <X />
              </Icon>
            </div>
          ))}
        </div>
      )}
      {(mode === 'Files' || (tab && mode === 'Search')) && (
        <ExplorerBar
          key={tab?.id || 'tree'}
          {...{ project, tab, folder, open }}
          done={afterAction}
        />
      )}
      <div
        tabIndex={0}
        aria-label="Project inspector"
        onKeyDown={(e) => {
          if (e.target.closest('input,textarea,select') || e.altKey || e.metaKey || e.ctrlKey) return
          if (e.key === 'Escape') {
            tab ? activate(null) : close()
            return
          }
          const el = e.currentTarget
          if (['d', 'u'].includes(e.key)) {
            el.scrollBy(0, el.clientHeight * (e.key === 'd' ? 0.5 : -0.5))
            e.preventDefault()
          }
          if (mode === 'Changes' && e.key === '?') {
            hint(!help)
            e.preventDefault()
          }
          if (tab?.mode === 'Changes') {
            if (e.key === 't') {
              tree(!showFiles)
              e.preventDefault()
            }
            if (e.key === '[' || e.key === ']') {
              e.preventDefault()
              stepFile(e.key === '[' ? -1 : 1)
            }
            const title = {
              j: 'Next change',
              k: 'Previous change',
              v: 'Split diff',
              f: 'Expand panel',
              r: 'Mark reviewed',
            }[e.key]
            if (title) {
              e.preventDefault()
              const choices = [
                title,
                { v: 'Unified diff', f: 'Restore panel', r: 'Reviewed' }[e.key],
              ].filter(Boolean)
              for (const pick of choices) {
                const item = el.closest('.inspector').querySelector('[title="' + pick + '"]')
                if (item) {
                  item.click()
                  break
                }
              }
            }
          }
        }}
        className="scroll tree"
        key={rev + (current || mode) + (tab?.line || 0)}
      >
        {tab && mode === 'Changes' && showFiles && <div className="diffFileList scroll">{changeList}</div>}
        {tab ? (
          <Preview
            {...tab}
            {...{
              thread,
              project,
              source,
              repo,
              stepFile,
              language,
              reviewed,
              review,
              back: () => activate(null),
              attach,
              insert,
            }}
          />
        ) : mode === 'Files' ? (
          <Tree {...{ project, open, folder, selectFolder }} />
        ) : mode === 'Search' ? (
          <Search {...{ project, query, filter, open }} />
        ) : (
          changeList
        )}
      </div>
    </aside>
  )
}
