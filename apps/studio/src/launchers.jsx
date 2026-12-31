import { useEffect, useState } from 'react'
import { devices } from './preview-pane'
import { httpAddress, localAddress } from './preview-url.mjs'
import {
  Play,
  RefreshCw,
  Globe,
  Hammer,
  X,
  FolderOpen,
  Repeat2,
  PanelRightOpen,
  ArrowUpRight,
} from 'lucide-react'
import { call, Icon, Filter, Modal, Load, useLoad } from './ui'
import './launchers.css'

function useProjectData(method, id) {
  const state = useLoad(() => call(method, id), [id])
  useEffect(
    () =>
      window.studio.listen(({ method, params }) => {
        if (method === 'project/changed' && params.project === id) state.refresh()
      }),
    [id]
  )
  return state
}

export function Launchers({ project, close, launch, preview }) {
  const state = useProjectData('launchers', project.id)
  const [q, search] = useState('')
  return (
    <Modal title="Project actions" close={close}>
      <div className="row">
        <div className="grow">
          <Filter focus value={q} set={search} placeholder="Filter commands" />
        </div>
        <Icon title="Reload actions" onClick={state.refresh}>
          <RefreshCw />
        </Icon>
      </div>
      <Load state={state}>
        {({ rows, errors }) => {
          const matches = rows.filter((row) =>
            (row.name + ' ' + row.command + ' ' + row.source).toLowerCase().includes(q.trim().toLowerCase())
          )
          const run = (row, watch = false) => {
            launch({ ...row, watch })
            close()
          }
          return (
            <>
              {errors.map((e) => (
                <small key={e}>{e}</small>
              ))}
              <div className="actionRows scroll">
                {matches.map((row) => (
                  <div className="row" key={row.id}>
                    <button className="row entry left grow" onClick={() => run(row)} title={row.command}>
                      {row.build ? <Hammer /> : <Play />}
                      <span className="grow">
                        <strong>
                          {row.name}
                          {row.setup ? ' · Setup' : row.cleanup ? ' · Cleanup' : ''}
                        </strong>
                        <small>
                          {row.command} · {row.source}
                        </small>
                        {row.body && <small title={row.body}>{row.body}</small>}
                      </span>
                    </button>
                    {row.build && (
                      <button
                        className="button"
                        title="Build now and rebuild after chat edits until this tab closes"
                        onClick={() => run(row, true)}
                      >
                        <Repeat2 />
                        Auto-build
                      </button>
                    )}
                    {row.previewUrl && (
                      <Icon title={'Preview ' + row.previewUrl} onClick={() => preview(row.previewUrl)}>
                        <Globe />
                      </Icon>
                    )}
                  </div>
                ))}
                {!matches.length && (
                  <div className="empty">
                    {rows.length ? 'No matching actions.' : 'No build or run commands found.'}
                  </div>
                )}
              </div>
              {rows.some((r) => r.build) && (
                <p>
                  Auto-build repeats the reviewed build after project edits. Close its terminal tab to stop.
                </p>
              )}
              <small>
                Studio checks package scripts, Swift packages, Xcode projects, .openkey/actions.json and
                t3.json.
              </small>
            </>
          )
        }}
      </Load>
      <div className="row footer">
        <button className="button" onClick={() => preview()}>
          <Globe />
          Preview website
        </button>
      </div>
    </Modal>
  )
}

export function LocalPreview({ project, initial, close, actions, live }) {
  const state = useProjectData('previewOptions', project?.id)
  const [url, edit] = useState(initial || ''),
    [size, pick] = useState(live.preferences?.size || live.page?.size || 'desktop')
  const [source, choose] = useState()
  const folder =
    source === undefined
      ? !initial
        ? state.data?.folders[0]
        : undefined
      : source === null
        ? undefined
        : source
  const [automatic, toggle] = useState(live.preferences?.automatic !== false)
  const [error, set] = useState(''),
    [busy, wait] = useState(false)
  async function control(id, action) {
    try {
      await call('previewControl', project?.id, id, action)
      if (action === 'show') close()
    } catch (e) {
      set(e.message)
    }
    state.refresh()
  }
  async function open(separate) {
    if (busy) return
    const address = folder === undefined ? httpAddress(url) : undefined
    if (folder === undefined && !address) return set('Enter an HTTP or HTTPS address without credentials.')
    wait(true)
    set('')
    try {
      if (separate) await call('previewSite', address, size, project?.id, automatic, folder)
      else live.open({ folder, size, automatic, url: address })
      close()
    } catch (e) {
      set(e.message)
    } finally {
      wait(false)
    }
  }
  const openWindow = folder !== undefined || !!localAddress(url)
  const disabled = busy || (folder === undefined && !url.trim())
  return (
    <Modal title="Preview website" close={close}>
      <form
        className="previewSource"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          open(false)
        }}
      >
        <fieldset className="siteSource" disabled={busy}>
          {state.data?.auto && !initial && (
            <button
              type="button"
              className="button startPreview"
              onClick={() => {
                live.start(state.data.auto, size, automatic)
                close()
              }}
            >
              <Play />
              {state.data.auto.watch ? 'Build and preview' : 'Start and preview'} ·{' '}
              {state.data.auto.command}
            </button>
          )}
          {!!state.data?.folders.length && (
            <div className="row siteFolders">
              <button type="button" aria-pressed={folder === undefined} onClick={() => choose(null)}>
                <Globe />
                Server
              </button>
              {state.data.folders.map((path) => (
                <button
                  key={path}
                  type="button"
                  aria-pressed={folder === path}
                  onClick={() => choose(path)}
                >
                  <FolderOpen />
                  {path ? path + '/' : ''}index.html
                </button>
              ))}
            </div>
          )}
          {folder === undefined ? (
            <label>
              Website address
              <input
                type="url"
                required
                autoFocus
                placeholder="https://example.com or http://localhost:5173"
                value={url}
                onChange={(e) => {
                  edit(e.target.value)
                  set('')
                }}
              />
            </label>
          ) : (
            <p>Studio will serve this folder on localhost.</p>
          )}
          <div className="row deviceChoices">
            {devices.map(([key, label, dimensions, Glyph]) => (
              <button
                type="button"
                key={key}
                aria-label={label}
                aria-pressed={size === key}
                onClick={() => pick(key)}
              >
                <Glyph />
                {label}
                <small>{key === 'desktop' ? 'Fit to pane' : dimensions}</small>
              </button>
            ))}
          </div>
          {project && (
            <label className="agentOption">
              <input type="checkbox" checked={automatic} onChange={(e) => toggle(e.target.checked)} />
              Refresh after project edits and successful builds
            </label>
          )}
        </fieldset>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="row footer">
          {project && (
            <button type="button" className="sourceActions" disabled={busy} onClick={actions}>
              <Play />
              Project actions
            </button>
          )}
          {openWindow && (
            <button
              type="button"
              className="button"
              title="Open in separate window"
              disabled={disabled}
              onClick={() => open(true)}
            >
              Open window <ArrowUpRight />
            </button>
          )}
          <button type="submit" className="button primary" disabled={disabled}>
            <PanelRightOpen />
            {busy ? 'Connecting…' : 'Open in side browser'}
          </button>
        </div>
      </form>
      {state.data?.open.length > 0 && (
        <div className="previewWindows">
          <small>Open previews</small>
          {state.data.open.map((tab) => (
            <div key={tab.id} className="row">
              <button className="grow" title="Show preview" onClick={() => control(tab.id, 'show')}>
                {tab.label} · {tab.size}
              </button>
              {project && (
                <button
                  aria-pressed={tab.automatic}
                  title="Toggle automatic refresh"
                  onClick={() => control(tab.id, 'toggle')}
                >
                  {tab.automatic ? 'Auto' : 'Manual'}
                </button>
              )}
              <Icon title="Reload preview" onClick={() => control(tab.id, 'reload')}>
                <RefreshCw />
              </Icon>
              <Icon title="Close preview" onClick={() => control(tab.id, 'close')}>
                <X />
              </Icon>
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}
