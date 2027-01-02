import { pluginLabel } from './plugin-label.mjs'
import { useEffect, useState } from 'react'
import { Blocks, FileText, FolderOpen, Plug, Trash2 } from 'lucide-react'
import { ConnectorIcon } from './connector-icon'
import { call, Modal, useLoad, Load, Spinner } from './ui'
import { PackApp, clearPackBindings } from './pack-app'
import { PluginCatalog } from './plugin-catalog'
import './plugin-packs.css'

const action = (name, value) => call('pluginPacks', name, value)
const saved = 'studio.editorPalette'
function colors(theme) {
  const bg = theme.colors['editor.background']
  const fg = theme.colors['editor.foreground'] || theme.colors.foreground
  const valid = (c) => /^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(c)
  return valid(bg) && valid(fg) ? { bg, fg } : null
}
function applyTheme(choice) {
  const root = document.documentElement
  delete root.dataset.editorPalette
  root.style.removeProperty('--plugin-editor-bg')
  root.style.removeProperty('--plugin-editor-fg')
  if (!choice) return
  const palette = colors(choice)
  if (!palette) return
  root.dataset.editorPalette = 'active'
  root.style.setProperty('--plugin-editor-bg', palette.bg)
  root.style.setProperty('--plugin-editor-fg', palette.fg)
}
function setTheme(pack, theme) {
  if (!theme) localStorage.removeItem(saved)
  else localStorage.setItem(saved, JSON.stringify({ pack: pack.id, name: theme.name }))
  window.dispatchEvent(new Event('studio:palette'))
}
export function useEditorPalette() {
  useEffect(() => {
    let revision = 0
    function sync() {
      const current = ++revision
      const value = localStorage.getItem(saved)
      if (!value) return applyTheme(null)
      try {
        const { pack, name } = JSON.parse(value)
        action('installed', pack)
          .then((row) => {
            if (current === revision) applyTheme(row.themes.find((theme) => theme.name === name))
          })
          .catch(() => {
            if (current === revision) applyTheme(null)
          })
      } catch {
        applyTheme(null)
      }
    }
    function storage(event) {
      if (event.key === saved) sync()
    }
    sync()
    window.addEventListener('storage', storage)
    window.addEventListener('studio:palette', sync)
    return () => {
      revision++
      window.removeEventListener('storage', storage)
      window.removeEventListener('studio:palette', sync)
    }
  }, [])
}

function counts(pack) {
  const count = (key) => (Array.isArray(pack[key]) ? pack[key].length : pack[key])
  return [
    ['instructions', 'instruction'],
    ['snippets', 'snippet'],
    ['themes', 'theme'],
    ['servers', 'server'],
    ['apps', 'app reference'],
    ['starters', 'prompt'],
    ['languages', 'language'],
    ['languageServers', 'language server'],
  ]
    .filter(([key]) => count(key))
    .map(([key, name]) => count(key) + ' ' + name + (count(key) === 1 ? '' : 's'))
    .join(' · ')
}
function BatchContents({ token, id }) {
  const preview = useLoad(() => action('batch-preview', { token, id }), [id, token])
  return (
    <Load state={preview}>
      {(pack) => (
        <div className="batchPreview">
          {pack.instructions.map((item) => (
            <details key={item.id}>
              <summary>{pluginLabel(item.name)}</summary>
              <pre className="pluginText">{item.instructions}</pre>
            </details>
          ))}
          {pack.starters?.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
          {pack.servers.map((server) => (
            <p key={server.name}>
              {server.name} · {server.url || server.command}
            </p>
          ))}
          {pack.apps?.map((app) => (
            <p key={app.name}>App · {app.name}</p>
          ))}
          {pack.languageServers?.map((s) => (
            <p key={s.name}>
              {s.command} · {Object.keys(s.extensionToLanguage).join(', ')}
            </p>
          ))}
        </div>
      )}
    </Load>
  )
}
export function PluginPacks({
  list,
  services,
  adding,
  closeAdd,
  extensions,
  usePlugin,
  insert,
  connect,
  notice,
  ...browser
}) {
  const installed = useLoad(() => action('list'))
  const connections = services.data?.rows || []
  const refreshConnections = services.refresh
  const [revision, reset] = useState(0)
  const [pack, select] = useState(null)
  const [batch, review] = useState(null)
  const [checked, check] = useState([])
  const [reviewing, expand] = useState(null)
  function cancelBatch() {
    if (busy) return
    action('cancel-batch', batch.token).catch(() => {})
    review(null)
    fail('')
  }
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  async function importMarkdown() {
    if (busy) return
    working(true)
    fail('')
    try {
      if (await call('importPlugin')) {
        closeAdd()
        list.refresh()
        browser.setQuery('')
        reset((r) => r + 1)
      }
    } catch (e) {
      fail(e.message)
    } finally {
      working(false)
    }
  }
  const updating = installed.data?.some((p) => p.id === pack?.id)
  async function run(name, value, options) {
    if (busy) return
    working(true)
    fail('')
    try {
      const result = await action(name, value)
      if (!result) return
      if (name === 'pick') closeAdd()
      if (name === 'catalog-batch') {
        expand(null)
        review(result)
        check(result.rows.map((p) => p.id))
      } else if (name === 'import-batch') {
        review(null)
        installed.refresh()
        list.refresh()
        window.dispatchEvent(new Event('studio:palette'))
        notice(checked.length + (checked.length === 1 ? ' plugin imported.' : ' plugins imported.'))
      } else if (name === 'install' || name === 'remove') {
        if (name === 'remove') clearPackBindings(pack)
        if (name === 'remove' && localStorage.getItem(saved)?.includes(pack.id)) setTheme(null, null)
        else window.dispatchEvent(new Event('studio:palette'))
        installed.refresh()
        list.refresh()
        if (name === 'install')
          select({ ...(await action('installed', pack.id)), localIcon: pack.localIcon })
        else select(null)
        notice(name === 'remove' ? 'Plugin removed from Studio.' : 'Plugin saved in Studio.')
      } else select({ ...result, ...options })
    } catch (e) {
      fail(e.message)
    } finally {
      working(false)
    }
  }
  function dismissAdd() {
    if (busy) return
    fail('')
    closeAdd()
  }
  return (
    <div className="packLibrary">
      <PluginCatalog
        {...browser}
        {...{ list, services, installed, run, busy, notice, connect, usePlugin, revision }}
        requestError={!pack && !batch && !adding ? error : ''}
      />
      {localStorage.getItem(saved) && (
        <button
          className="button resetPalette"
          onClick={() => {
            setTheme(null, null)
            installed.refresh()
            notice('Default editor colors restored.')
          }}
        >
          Reset editor colors
        </button>
      )}
      {adding && (
        <Modal title="Add plugin" close={dismissAdd}>
          <p className="sub">
            Review a plugin folder, ZIP, editor extension, rules file, theme or MCP configuration. Studio
            imports supported features without running extension code.
          </p>
          <div className="listing packAdd">
            <button className="row entry full" disabled={busy} onClick={() => run('pick')}>
              <FolderOpen /> Choose file or folder
            </button>
            <button className="row entry full" disabled={busy} onClick={importMarkdown}>
              <FileText /> Import Markdown
            </button>
            <button
              className="row entry full"
              disabled={busy}
              onClick={() => {
                dismissAdd()
                connect({})
              }}
            >
              <Plug /> Add MCP server
            </button>
            {extensions && (
              <button
                className="row entry full"
                disabled={busy}
                onClick={() => {
                  dismissAdd()
                  extensions()
                }}
              >
                <Blocks /> Extensions
              </button>
            )}
          </div>
          {busy && <Spinner />}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </Modal>
      )}
      {batch && (
        <Modal title="Review plugins" close={cancelBatch}>
          <p>
            Import only sources you trust. This copies supported content and replaces any matching packs in
            Studio. No code runs and no servers connect.
          </p>
          <div className="row">
            <strong className="grow">
              {checked.length} selected · {batch.skipped.length} skipped
            </strong>
            <button
              className="button"
              disabled={busy}
              onClick={() => check(checked.length ? [] : batch.rows.map((r) => r.id))}
            >
              {checked.length ? 'Clear' : 'Select all'}
            </button>
          </div>
          <div className="packContents">
            {batch.rows.map((p) => (
              <div className="packReviewRow" key={p.id}>
                <div className="row">
                  <label className="row entry grow">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={checked.includes(p.id)}
                      onChange={(e) =>
                        check(e.target.checked ? [...checked, p.id] : checked.filter((id) => id !== p.id))
                      }
                    />
                    <ConnectorIcon item={p} small />
                    <span className="grow">
                      {pluginLabel(p.name)} · {p.source}
                      {p.description && <small>{p.description}</small>}
                      <small>{counts(p)}</small>
                      {p.catalog?.repo && (
                        <small>
                          {[p.catalog.repo, p.catalog.location].filter(Boolean).join('/')} ·{' '}
                          {p.catalog.revision.slice(0, 8)}
                        </small>
                      )}
                      {p.unsupported.length > 0 && <small>Skipped · {p.unsupported.join(', ')}</small>}
                    </span>
                  </label>
                  <button
                    className="button"
                    disabled={busy}
                    aria-expanded={reviewing === p.id}
                    onClick={() => expand(reviewing === p.id ? null : p.id)}
                  >
                    {reviewing === p.id ? 'Hide' : 'Preview'}
                  </button>
                </div>
                {reviewing === p.id && <BatchContents token={batch.token} id={p.id} />}
              </div>
            ))}
            {batch.skipped.map((p, i) => (
              <small key={i}>
                {pluginLabel(p.name)} · {p.reason}
              </small>
            ))}
          </div>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="row footer">
            <button className="button" disabled={busy} onClick={cancelBatch}>
              Cancel
            </button>
            <button
              className="button primary"
              disabled={busy || !checked.length}
              onClick={() => run('import-batch', { token: batch.token, ids: checked })}
            >
              Import selected
            </button>
          </div>
        </Modal>
      )}
      {pack && (
        <Modal
          title={pluginLabel(pack.name)}
          close={() => {
            if (!busy) {
              select(null)
              fail('')
            }
          }}
        >
          <div className="connectorHeading">
            <ConnectorIcon item={pack} localIcon={pack.localIcon} />
            <span className="grow">
              <small>
                {pack.source} · {counts(pack) || 'No compatible contributions'}
              </small>
            </span>
          </div>
          {pack.catalog?.repo && (
            <small className="marketRevision">
              {[pack.catalog.repo, pack.catalog.location].filter(Boolean).join('/')} ·{' '}
              {pack.catalog.revision}
            </small>
          )}
          {!counts(pack) && <p>Studio found no supported features to import from this source.</p>}
          {pack.token && pack.alternatives?.length > 1 && (
            <details className="packAlternatives" open={!counts(pack)}>
              <summary>Other sources</summary>
              {pack.alternatives
                .filter((r) => r.id !== pack.id)
                .map((r) => (
                  <div key={r.id} className="row entry">
                    <small className="grow">{r.label}</small>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() => run('catalog-inspect', r.id, { alternatives: pack.alternatives })}
                    >
                      Inspect
                    </button>
                  </div>
                ))}
            </details>
          )}
          <p className="sub">
            {pack.description && (
              <>
                {pack.description}
                <br />
              </>
            )}
            Only attach instructions you trust. They go to your chosen model with your next message. Scripts
            and hooks stay inactive. Connections always require a separate review.
          </p>
          {pack.unsupported.length > 0 && (
            <p className="packWarning">Skipped · {pack.unsupported.join(', ')}</p>
          )}
          <div className="packContents">
            {pack.starters?.length > 0 && (
              <section className="packPrompts">
                <strong>Suggested prompts</strong>
                <small>Review the draft and select any tools you need before sending it.</small>
                {pack.starters.map((prompt) => (
                  <div className="row entry" key={prompt}>
                    <span className="grow">{prompt}</span>
                    {!pack.token && (
                      <button className="button" onClick={() => insert(prompt)}>
                        Add to draft
                      </button>
                    )}
                  </div>
                ))}
              </section>
            )}
            {pack.instructions.map((item) => (
              <details key={item.id}>
                <summary>{pluginLabel(item.name)}</summary>
                <pre className="pluginText">{item.instructions}</pre>
                {item.instructions.length > 35000 && (
                  <small>Only the first 35,000 characters fit in one chat attachment.</small>
                )}
                {!pack.token && (
                  <button className="button" onClick={() => usePlugin({ id: item.id, name: item.name })}>
                    Use in chat
                  </button>
                )}
              </details>
            ))}
            {pack.languageServers?.length > 0 && (
              <section>
                <strong>Language server suggestions</strong>
                <small>
                  Use /language in a project to review an installed executable. Select trusted arguments
                  separately.
                </small>
                {pack.languageServers.map((server) => (
                  <div className="entry" key={server.name}>
                    <strong>{server.command}</strong>
                    <small>{Object.keys(server.extensionToLanguage).join(', ')}</small>
                  </div>
                ))}
              </section>
            )}
            {pack.languages?.length > 0 && (
              <details>
                <summary>Editor languages · {pack.languages.length}</summary>
                <p className="sub">
                  Studio uses these names and extensions for scoped snippets and line comments. Built-in
                  languages take priority.
                </p>
                {pack.languages.map((language, i) => (
                  <div className="entry" key={i}>
                    <strong>{language.name}</strong>
                    <small>{[...language.extensions, ...language.filenames].join(', ')}</small>
                    {!!language.lineComment && (
                      <small>
                        Line comment · <code>{language.lineComment}</code>
                      </small>
                    )}
                  </div>
                ))}
              </details>
            )}
            {pack.snippets.length > 0 && (
              <details>
                <summary>Editor snippets · {pack.snippets.length}</summary>
                <p className="sub">Press Control-Space in the file editor to insert a snippet.</p>
                {pack.snippets.map((s, i) => (
                  <details key={i}>
                    <summary>
                      {s.prefix} · {s.name}
                    </summary>
                    <pre>{s.body}</pre>
                  </details>
                ))}
              </details>
            )}
            {pack.themes.map((theme, i) => {
              const palette = colors(theme)
              return (
                <div className="row entry" key={i}>
                  <span className="grow">{theme.name}</span>
                  {palette && (
                    <code style={{ background: palette.bg, color: palette.fg, padding: 6 }}>Aa</code>
                  )}
                  {!palette ? (
                    <small>Missing editor colors</small>
                  ) : (
                    !pack.token && (
                      <button
                        className="button"
                        onClick={() => {
                          setTheme(pack, theme)
                          installed.refresh()
                          notice('Editor palette applied. Reset it in Plugins.')
                        }}
                      >
                        Use editor colors
                      </button>
                    )
                  )}
                </div>
              )
            })}
            {pack.apps?.map((target) => (
              <PackApp
                key={pack.id + target.name}
                {...{ target, pack, connections, usePlugin, notice }}
                accounts={services.data?.accountApps}
                refresh={refreshConnections}
                connect={(server) => {
                  select(null)
                  connect(server)
                }}
              />
            ))}
            {pack.servers.map((server, i) => (
              <div className="row entry" key={i}>
                <span className="grow">
                  {server.name}
                  <small>{server.url || server.command}</small>
                </span>
                <button
                  className="button"
                  onClick={() => {
                    select(null)
                    connect(server)
                  }}
                >
                  Review connection
                </button>
              </div>
            ))}
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="row footer">
            <button
              disabled={busy}
              className="button"
              onClick={() => {
                select(null)
                fail('')
              }}
            >
              Close
            </button>
            {pack.token ? (
              <button
                disabled={busy || !counts(pack)}
                className="button primary"
                onClick={() => run('install', pack.token)}
              >
                {updating ? 'Update plugin' : 'Import plugin'}
              </button>
            ) : (
              <button disabled={busy} className="button danger" onClick={() => run('remove', pack.id)}>
                <Trash2 />
                Remove from Studio
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
