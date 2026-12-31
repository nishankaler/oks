import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft,
  PanelLeft,
  PanelRight,
  Maximize2,
  Minimize2,
  Crosshair,
  ArrowUpRight,
  Box,
  Camera,
  ChevronRight,
  CodeXml,
  FileCode,
  Folder,
  Gamepad2,
  History,
  MousePointer2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Square,
  Terminal,
} from 'lucide-react'
import { call, Filter, Icon, Link, Load, Modal, Spinner, useLoad } from './ui'
import { Viewport } from './game-viewport'
import { FileEditor } from './file-editor'
import './game-dev.css'

const request = (...args) => call('gameDev', ...args)
const tabs = ['Studio', 'Explorer', 'Scripts', 'Playtest', 'Assets', 'Tools', 'History']
const classes = [
  'Folder',
  'Model',
  'Part',
  'SpawnLocation',
  'Script',
  'LocalScript',
  'ModuleScript',
  'ScreenGui',
  'Frame',
  'TextLabel',
  'TextButton',
  'RemoteEvent',
  'Sound',
  'PointLight',
]
const guides = [
  [
    'Build a world',
    'Design and build an original playable environment with clear landmarks, safe spawns and a gameplay loop.',
  ],
  [
    'Create a UI',
    'Build a responsive Roblox interface for desktop and touch. Check scaling and safe areas in play mode.',
  ],
  [
    'Debug',
    'Investigate console errors and relevant scripts, make targeted fixes and verify them with a playtest.',
  ],
  [
    'Review for release',
    'Audit the place for server authority, remote validation, performance, asset permissions and player safety. Report issues without changing anything.',
  ],
]
const display = (field) => {
  if (!['Vector2', 'Vector3', 'UDim2'].includes(field.kind)) return String(field.value)
  return field.value.replace(/-?\d+\.\d+/g, (part) => String(Number(Number(part).toFixed(3))))
}
const readable = (name) => name.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())
const history = new Map()
const editable = ['boolean', 'number', 'string', 'Vector2', 'Vector3', 'UDim2', 'Color3', 'EnumItem']

export function GameDev({
  project,
  notice,
  chat,
  renderChat,
  tags,
  setTags,
  suspended,
  current,
  messages,
}) {
  const [state, set] = useState()
  const [selected, select] = useState('')
  const [error, fail] = useState('')
  const [pending, busy] = useState('')
  const [tab, choose] = useState('Studio')
  const [revision, refresh] = useState(0)
  const [confirm, review] = useState()
  const [result, show] = useState()
  const [editing, edit] = useState(false)
  const [property, pick] = useState()
  const [creating, create] = useState()
  const modalOpen = !!(editing || property || creating || confirm || result)
  const [trail, move] = useState([])
  const [left, sidebar] = useState(true)
  const [right, agent] = useState(true)
  const [expanded, expand] = useState(false)
  const [detached, detach] = useState(false)
  const [camera, aim] = useState(null)
  const lock = useRef(false)
  const playFocus = useRef(false)
  const studio = state?.studios.find((s) => s.id === selected)
  useEffect(() => {
    move([])
    edit(false)
    pick(null)
    create(null)
    review(null)
    show(null)
    aim(null)
  }, [selected])
  useEffect(() => {
    detach(false)
  }, [current, selected])
  const target = { connection: state?.id, studio: selected }
  const records = history.get(selected) || []
  const record = (item, replace) => {
    if (!history.has(selected) && history.size >= 8) history.delete(history.keys().next().value)
    const recent = [
      { ...item, time: new Date().toLocaleTimeString() },
      ...records.filter((row) => row !== replace),
    ].slice(0, 30)
    let size = 0
    history.set(
      selected,
      recent.filter((row) => {
        size += String(row.change?.value ?? '').length + String(row.change?.before ?? '').length
        return size <= 2000000
      })
    )
    refresh((n) => n + 1)
  }
  function update(next) {
    set(next)
    select((prev) =>
      next.studios.some((s) => s.id === prev) ? prev : next.studios.length === 1 ? next.studios[0].id : ''
    )
  }
  async function run(label, work) {
    if (lock.current) return
    lock.current = true
    busy(label)
    fail('')
    try {
      await work()
    } catch (e) {
      fail(e.message)
    } finally {
      busy('')
      lock.current = false
    }
  }
  function sync(action = 'status') {
    return run(action === 'connect' ? 'Connecting…' : 'Refreshing…', async () => {
      const next = await request(action)
      if (action === 'disconnect') setTags(others)
      update(next)
      if (action === 'connect' && !next.studios.length)
        fail('No Studio windows responded. Check the MCP indicator in Roblox Studio and retry.')
      refresh((n) => n + 1)
    })
  }
  useEffect(() => {
    run('Checking Studio…', async () => {
      const initial = await request('status')
      set(initial)
      update(initial.id ? initial : await request('resume'))
    })
  }, [])
  useEffect(() => {
    if (!state?.id || modalOpen || suspended) return
    let live = true
    let loading = false
    const timer = setInterval(async () => {
      if (document.hidden || lock.current || loading) return
      loading = true
      try {
        const next = await request('status')
        if (live && !lock.current && JSON.stringify(next.studios) !== JSON.stringify(state.studios))
          update(next)
      } catch (e) {
        if (live) fail(e.message)
      } finally {
        loading = false
      }
    }, 4000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [state, modalOpen, suspended])
  const tool = (name, args = {}) => request('tool', { ...target, name, args })
  const explore = (data) => request('explore', { ...target, request: data })
  const viewing = studio && tab === 'Studio'
  const full = viewing && expanded
  const connection = {
    kind: 'connection',
    id: state?.id,
    name: state?.name + (studio?.name ? ' · ' + studio.name : ''),
    robloxStudio: selected,
  }
  const others = tags.filter((t) => t.kind !== 'connection' || t.id !== state?.id)
  const linked = [...others, connection]
  function ask(text, stay = false) {
    detach(false)
    agent(true)
    expand(false)
    if (!stay) choose('Studio')
    setTags(linked)
    chat(text, stay)
  }
  function selectTags(next) {
    detach(!next.some((t) => t.robloxStudio === selected))
    setTags(next)
  }
  function execute(name, args = {}, label = readable(name)) {
    return run(label, async () => {
      const output = await tool(name, args)
      record({ label })
      show({ label, ...output })
      update(await request('status'))
    })
  }
  const launch = () => run('Opening…', () => request('launch'))
  const connected = !!state?.id
  const play = studio?.mode === 'Play'
  function save() {
    review({
      title: 'Save place',
      detail:
        'Save ' +
        (studio.name || 'this place') +
        ' to its current file or Roblox version history. This does not publish.',
      apply: () => execute('save_place'),
    })
  }
  function togglePlay(event) {
    event.currentTarget.focus({ preventScroll: true })
    run(play ? 'Stopping…' : 'Starting…', async () => {
      const output = await tool('start_stop_play', { is_start: !play })
      playFocus.current = !play
      record({ label: play ? 'Stop playtest' : 'Start playtest' })
      choose('Studio')
      aim(null)
      notice(output.text)
      update(await request('status'))
    })
  }
  const apply = async (change, label) => {
    const keys = property?.keys || creating.keys
    const result = await explore({ keys, compact: true, ...change })
    const saved = result.properties.find((field) => field.key === change.property)
    if (saved) change.value = saved.value
    record({ label, path: result.path, keys, change: saved ? change : undefined })
    notice(label)
  }
  const shared = {
    trail,
    move,
    aim,
    sidebar,
    studio,
    notice,
    ask,
    tool,
    execute,
    explore,
    run,
    record,
    revision,
    review,
    pending,
    edit,
    modalOpen,
    create,
    pick,
    choose,
    tools: state?.tools,
  }
  return (
    <div className={viewing ? 'page gameDev gdStudio' : 'scroll page gameDev'}>
      <div className="content">
        {viewing ? (
          <div className="row gdHeader">
            <Icon
              title="Toggle Explorer"
              active={left && !full}
              onClick={() => {
                sidebar(full || !left)
                expand(false)
              }}
            >
              <PanelLeft />
            </Icon>
            <Gamepad2 />
            <strong className="grow" title={studio.state}>
              {studio.name || 'Roblox Studio'}
            </strong>
            {state.studios.length > 1 && (
              <select
                aria-label="Studio window"
                value={selected}
                disabled={!!pending}
                onChange={(e) => select(e.target.value)}
              >
                {state.studios.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name || 'Studio'} · {s.id.slice(0, 6)}
                  </option>
                ))}
              </select>
            )}
            {pending ? <Spinner /> : <small>{studio.mode || 'Connected'}</small>}
            <button className="button" disabled={!!pending} onClick={togglePlay}>
              {play ? <Square /> : <Play />}
              {play ? 'Stop' : 'Play'}
            </button>
            <Icon title="Save place" disabled={!!pending || play} onClick={save}>
              <Save />
            </Icon>
            <Icon title="Open Roblox Studio" onClick={launch}>
              <ArrowUpRight />
            </Icon>
            <Icon
              title="Toggle chat"
              active={right && !full}
              onClick={() => {
                agent(full || !right)
                expand(false)
              }}
            >
              <PanelRight />
            </Icon>
            <Icon title={full ? 'Restore panels' : 'Expand viewport'} onClick={() => expand(!expanded)}>
              {full ? <Minimize2 /> : <Maximize2 />}
            </Icon>
          </div>
        ) : (
          <>
            <div className="row pageHead">
              <h1 className="grow">GameDev</h1>
              {pending && (
                <small className="row">
                  <Spinner />
                  {pending}
                </small>
              )}
              <Icon title="Refresh GameDev" disabled={!!pending} onClick={() => sync()}>
                <RefreshCw />
              </Icon>
              {studio && (
                <button className="button primary" onClick={() => ask('')}>
                  Use in chat
                </button>
              )}
            </div>
            <p className="sub">Roblox Studio</p>
            <div className="listing">
              <div className="row entry">
                <span className="tile">
                  <Gamepad2 />
                </span>
                <div className="grow">
                  <strong>{studio?.name || (studio ? 'Studio window' : 'Roblox Studio')}</strong>
                  <small>
                    {!state
                      ? 'Checking Studio…'
                      : studio
                        ? (studio.mode || 'Connected') +
                          ' · ' +
                          state.tools.length +
                          ' tools' +
                          (studio.persistedToCloud ? ' · Cloud' : '')
                        : connected
                          ? 'Waiting for a place'
                          : state.installed
                            ? 'Installed on this Mac'
                            : 'StudioMCP not found'}
                  </small>
                </div>
                {state?.studios.length > 1 && (
                  <select
                    aria-label="Studio window"
                    value={selected}
                    onChange={(e) => select(e.target.value)}
                    disabled={!!pending}
                  >
                    <option value="">Choose window</option>
                    {state.studios.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name || 'Studio'} · {s.id.slice(0, 6)}
                      </option>
                    ))}
                  </select>
                )}
                {state?.installed && (
                  <Icon title="Open Roblox Studio" onClick={launch}>
                    <ArrowUpRight />
                  </Icon>
                )}
                {state?.installed && (
                  <button
                    disabled={!!pending}
                    className={'button' + (connected ? '' : ' primary')}
                    onClick={() => sync(connected ? 'disconnect' : 'connect')}
                  >
                    {connected ? 'Disconnect' : 'Connect'}
                  </button>
                )}
              </div>
              {studio && (
                <div className="row entry gdWrap">
                  <button className="button" disabled={!!pending} onClick={togglePlay}>
                    {play ? <Square /> : <Play />}
                    {play ? 'Stop' : 'Play'}
                  </button>
                  <button
                    className="button"
                    disabled={!!pending}
                    onClick={() =>
                      execute(
                        'screen_capture',
                        { capture_id: 'oks-' + Date.now(), datamodel_type: play ? 'Client' : 'Edit' },
                        'Viewport'
                      )
                    }
                  >
                    <Camera />
                    Capture
                  </button>
                  <button className="button" disabled={!!pending || play} onClick={save}>
                    <Save />
                    Save place
                  </button>
                  <span className="grow" />
                  <button
                    className="button"
                    onClick={() =>
                      show({
                        label: 'Publish from Roblox Studio',
                        text: 'Stop the playtest and review Output. Save a backup, then open Roblox Studio and choose File → Publish As for a new destination or File → Publish to update the current place. Check the experience, permissions and audience before confirming.',
                      })
                    }
                  >
                    Publishing guide
                  </button>
                </div>
              )}
            </div>
          </>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
            <button onClick={() => fail('')}>Dismiss</button>
          </div>
        )}
        {state && !studio && !state.studios.length && (
          <>
            <h3>Connect Roblox Studio</h3>
            <div className="listing">
              <div className="row entry">
                <span className="grow">Open a place or start with a Baseplate.</span>
                {state.installed ? (
                  <button className="button" onClick={launch}>
                    Open Studio
                  </button>
                ) : (
                  <Link url="https://create.roblox.com/docs/studio/setup">Install Studio</Link>
                )}
              </div>
              <div className="entry">
                <strong>Enable Studio as MCP server</strong>
                <small>Click MCP off in the bottom right of Studio and turn on the server.</small>
              </div>
              <div className="entry">
                Connect to build and play here. Live video uses only the selected Studio window and stays on
                this Mac. Chat can share approved tool results with the selected model.
              </div>
            </div>
            <p className="sub">
              <Link url="https://create.roblox.com/docs/studio/mcp">Roblox connection guide</Link>
            </p>
          </>
        )}
        {studio && (
          <div key={selected} className={viewing ? 'gdBody' : ''}>
            <div className="row controls gdWrap">
              <div className="tabs" role="group" aria-label="GameDev views">
                {tabs.map((t) => (
                  <button
                    key={t}
                    className={tab === t ? 'chosen' : ''}
                    aria-pressed={tab === t}
                    onClick={() => {
                      choose(t)
                      fail('')
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
              {viewing && (
                <>
                  <span className="grow" />
                  <button className="link" disabled={!!pending} onClick={() => sync('disconnect')}>
                    Disconnect
                  </button>
                </>
              )}
            </div>
            {viewing && (
              <div className="gdWorkspace" data-chat={right && !full} data-tree={left && !full}>
                {left && !full && <Tree {...shared} />}
                <Viewport
                  {...shared}
                  playFocus={playFocus}
                  play={play}
                  camera={camera}
                  stream={(action, model) => request(action, { ...target, model })}
                  pointer={(point) => request('pointer', { ...target, point })}
                  setCamera={(eye, center) => request('camera', { ...target, eye, center })}
                  suspended={suspended}
                  paused={modalOpen || pending}
                  full={full}
                  expand={expand}
                />
                {right && !full && (
                  <div className="gdChat">
                    <div className="row gdPaneTitle">
                      <strong className="grow">Chat</strong>
                      {detached && (
                        <button className="link" onClick={() => ask('')}>
                          Use Roblox Studio
                        </button>
                      )}
                      <Icon title="Hide chat" onClick={() => agent(false)}>
                        <PanelRight />
                      </Icon>
                    </div>
                    {!messages && (
                      <div className="gdIdeas">
                        {guides.map(([label, text]) => (
                          <button className="row left full" key={label} onClick={() => ask(text)}>
                            {label}
                            <ChevronRight />
                          </button>
                        ))}
                      </div>
                    )}
                    {renderChat(detached ? others : linked, selectTags, modalOpen)}
                  </div>
                )}
              </div>
            )}
            {tab === 'Explorer' && <Explorer {...shared} />}
            {tab === 'Scripts' && <Scripts {...shared} />}
            {tab === 'Playtest' && <Playtest {...shared} play={play} />}
            {tab === 'Assets' && <Assets {...shared} />}
            {tab === 'Tools' && <Tools {...shared} />}
            {tab === 'History' && <Changes {...shared} records={records} />}
            {!viewing && (
              <>
                <h3>Start in chat</h3>
                <div className="row gdWrap">
                  {guides.map(([title, prompt]) => (
                    <button key={title} className="button" onClick={() => ask(prompt)}>
                      {title}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {property && (
          <Modal title={'Edit ' + property.key} close={() => pick(null)}>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const raw = new FormData(e.currentTarget).get('value')
                const value = property.kind === 'boolean' ? raw === 'true' : raw
                pick(null)
                run('Applying…', () =>
                  apply(
                    { action: 'property', property: property.key, before: property.value, value },
                    'Changed ' + property.key
                  )
                )
              }}
            >
              <label>
                {property.parentName} · {property.kind}
                {property.kind === 'boolean' || property.options ? (
                  <select name="value" defaultValue={String(property.value).split('.').at(-1)}>
                    {(property.options || ['true', 'false']).map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    name="value"
                    type={property.kind === 'Color3' ? 'color' : 'text'}
                    defaultValue={String(property.value)}
                    autoFocus
                  />
                )}
              </label>
              <div className="row footer">
                <button type="submit" className="button primary">
                  Apply
                </button>
              </div>
            </form>
          </Modal>
        )}
        {creating && (
          <Modal title={'Add to ' + creating.name} close={() => create(false)}>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const data = new FormData(e.currentTarget)
                const name = data.get('name').trim()
                create(false)
                run('Creating…', () =>
                  apply({ action: 'create', class: data.get('class'), name }, 'Added ' + name)
                )
              }}
            >
              <label>
                Class
                <select name="class">
                  {classes.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label>
                Name
                <input autoFocus required name="name" maxLength={100} />
              </label>
              <div className="row footer">
                <button className="button primary" type="submit">
                  Create
                </button>
              </div>
            </form>
          </Modal>
        )}
        {editing && (
          <FileEditor
            project={project}
            path={editing.path + '.luau'}
            text={editing.source}
            close={() => edit(false)}
            onSelection={(text) => ask(text, true)}
            saveSource={async (value) => {
              const change = { action: 'source', before: editing.source, value }
              await explore({ keys: editing.keys, ...change })
              record({ label: 'Saved script', path: editing.path, keys: editing.keys, change })
              edit(false)
              notice('Saved in Roblox Studio')
            }}
          />
        )}
        {confirm && (
          <Modal title={confirm.title} close={() => review(null)}>
            <pre className="gdOutput">{confirm.detail}</pre>
            <div className="row footer">
              <button className="button" onClick={() => review(null)}>
                Cancel
              </button>
              <button
                className="button primary"
                onClick={() => {
                  review(null)
                  confirm.apply()
                }}
              >
                {confirm.button || 'Continue'}
              </button>
            </div>
          </Modal>
        )}
        {result && (
          <Modal title={result.label} close={() => show(null)}>
            <div className="gdResult">
              {result.images?.map((url, i) => (
                <img key={i} src={url} alt={result.label} />
              ))}
              <pre className="gdOutput">{pretty(result.text)}</pre>
            </div>
            <div className="row footer">
              <button
                className="button"
                onClick={() =>
                  navigator.clipboard.writeText(result.text || '').then(
                    () => notice('Copied'),
                    (e) => notice(e.message)
                  )
                }
              >
                Copy text
              </button>
              <button className="button primary" onClick={() => show(null)}>
                Done
              </button>
            </div>
          </Modal>
        )}
      </div>
    </div>
  )
}

function pretty(text) {
  if (!text) return 'No output.'
  if (!/^[\[{]/.test(text)) return text
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

function useInstance({ trail, move, explore, revision }, tick, compact, filter = '', offset = 0) {
  const keys = useMemo(() => trail.map((row) => row.key), [trail])
  const request = { keys, filter, offset, compact }
  const view = useLoad(() => explore(request), [keys, filter, offset, compact, revision, tick])
  const last = useRef()
  const key = JSON.stringify(request)
  useEffect(() => {
    if (!view.data) return
    if (view.data.missing) return move(trail.slice(0, view.data.depth))
    last.current = { key, data: view.data }
  }, [view.data, trail, move, key])
  const row = view.loading && last.current?.key === key ? last.current.data : view.data
  return { keys, view, row: row?.missing ? null : row }
}

function Explorer(props) {
  const { trail, move, explore, run, ask, notice, edit, modalOpen, pending, execute, create, pick } = props
  const [filter, search] = useState('')
  const [query, setQuery] = useState('')
  const [offset, page] = useState(0)
  const [watch, follow] = useState(false)
  const [tick, poll] = useState(0)
  const [collapsed, collapse] = useState(false)
  const { keys, view, row } = useInstance(props, tick, false, query, offset)
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(filter)
      page(0)
    }, 220)
    return () => clearTimeout(timer)
  }, [filter])
  useEffect(() => {
    if (!watch || pending || view.loading || view.error || modalOpen) return
    const timer = setInterval(() => {
      if (!document.hidden) poll((i) => i + 1)
    }, 3000)
    return () => clearInterval(timer)
  }, [watch, pending, view.loading, view.error, modalOpen])
  const go = (path) => {
    move(path)
    page(0)
    search('')
    setQuery('')
    collapse(false)
  }
  const open = (child) => go([...trail, child])
  return (
    <>
      <div className="row gdWrap">
        <button className="link" onClick={() => go([])}>
          Game
        </button>
        {trail.map((item, index) => (
          <span key={item.key} className="row">
            <ChevronRight />
            <button className="link" onClick={() => go(trail.slice(0, index + 1))}>
              {index === trail.length - 1 && row ? row.name : item.name}
            </button>
          </span>
        ))}
        <span className="grow" />
        <button className="button" aria-pressed={watch} onClick={() => follow(!watch)}>
          {watch ? 'Live updates on' : 'Live updates off'}
        </button>
        <Icon title="Refresh Explorer" onClick={view.refresh}>
          <RefreshCw />
        </Icon>
      </div>
      {!row ? (
        <Load state={view}>{() => null}</Load>
      ) : (
        <>
          <div className="row controls gdWrap">
            <Filter value={filter} set={search} placeholder={'Filter ' + row.name + ' by name or class'} />
            {trail.length > 0 && (
              <>
                <Icon
                  title="Select in Studio"
                  onClick={() =>
                    run('Selecting…', async () => {
                      await explore({ keys, action: 'select' })
                      notice('Selected in Studio')
                    })
                  }
                >
                  <MousePointer2 />
                </Icon>
                <button
                  className="button"
                  onClick={() => ask('Work on ' + row.path + ' (' + row.class + '). ')}
                >
                  Ask in chat
                </button>
                <button className="button" onClick={() => create({ name: row.name, keys })}>
                  <Plus />
                  Add
                </button>
              </>
            )}
          </div>
          {row.source !== undefined && (
            <div className="listing">
              <div className="row entry">
                <FileCode />
                <div className="grow">
                  <strong>{row.name}.luau</strong>
                  <small>
                    {row.source.split('\n').length} lines · {row.class}
                  </small>
                </div>
                <button
                  className="button primary"
                  onClick={() => edit({ source: row.source, path: row.path, keys })}
                >
                  Edit script
                </button>
              </div>
            </div>
          )}
          {trail.length > 0 && (
            <div className="row gdWrap">
              <h3 className="grow">{row.class} properties</h3>
              <button
                className="link"
                onClick={() =>
                  execute(
                    'inspect_instance',
                    { datamodel_type: 'Edit', path: 'game.' + row.path },
                    'Instance details'
                  )
                }
              >
                Inspect all
              </button>
              <button className="link" onClick={() => collapse(!collapsed)}>
                {collapsed ? 'Show' : 'Hide'}
              </button>
            </div>
          )}
          {!collapsed && !!row.properties.length && (
            <div className="listing gdFields scroll">
              {row.properties.map((field) => (
                <button
                  className="row entry full left"
                  key={field.key}
                  disabled={!editable.includes(field.kind)}
                  onClick={() => pick({ ...field, parentName: row.name, keys })}
                >
                  <span className="grow">{field.key}</span>
                  {field.kind === 'Color3' && (
                    <span className="gdColor" style={{ backgroundColor: field.value }} />
                  )}
                  <small className="grow" title={String(field.value)}>
                    {display(field)}
                  </small>
                  <ChevronRight />
                </button>
              ))}
            </div>
          )}
          <h3>Children · {row.total}</h3>
          <div className="listing gdChildren scroll" key={keys.join('/') + offset + query}>
            {row.children.map((item) => (
              <button className="row entry full left" key={item.key} onClick={() => open(item)}>
                {/Script$/.test(item.class) ? <FileCode /> : item.class === 'Folder' ? <Folder /> : <Box />}
                <span className="grow" title={item.name}>
                  {item.name}
                </span>
                <small>
                  {item.class}
                  {item.count ? ' · ' + item.count : ''}
                </small>
                <ChevronRight />
              </button>
            ))}
            {!row.children.length && <div className="empty">{query ? 'No matches.' : 'No children.'}</div>}
          </div>
          {(offset > 0 || row.total > 100) && (
            <div className="row footer">
              <button className="button" disabled={!offset} onClick={() => page(offset - 100)}>
                Previous
              </button>
              <button
                className="button"
                disabled={offset + 100 >= row.total}
                onClick={() => page(offset + 100)}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </>
  )
}

function Changes({ records, run, review, explore, record }) {
  return (
    <>
      <p className="sub">
        Recent GameDev actions in this window. Restore a script or property if it still matches the saved
        edit. For other changes, use Undo in Studio.
      </p>
      <div className="listing">
        {!records.length && <div className="empty">No actions yet.</div>}
        {records.map((entry, index) => {
          const { label, time, path, keys, change } = entry
          return (
            <div className="row entry" key={index}>
              <History />
              <div className="grow">
                <strong>{label}</strong>
                <small>{path}</small>
              </div>
              <small>{time}</small>
              {entry.placed && (
                <button
                  className="button"
                  onClick={() =>
                    review({
                      title: 'Remove placed part',
                      detail: 'Remove ' + path + ' and its current edits from Workspace?',
                      button: 'Remove',
                      apply: () =>
                        run('Removing…', async () => {
                          await explore({ keys, action: 'remove' })
                          record({ label: 'Removed part', path }, entry)
                        }),
                    })
                  }
                >
                  Remove
                </button>
              )}
              {change && (
                <button
                  className="button"
                  onClick={() =>
                    review({
                      title: 'Restore previous value',
                      detail: path + '\n\n' + String(change.before),
                      button: 'Restore',
                      apply: () =>
                        run('Restoring…', async () => {
                          const undo = { ...change, before: change.value, value: change.before }
                          await explore({ keys, ...undo })
                          record({
                            label: 'Restored ' + (change.property || 'script'),
                            path,
                            keys,
                            change: undo,
                          })
                        }),
                    })
                  }
                >
                  Restore
                </button>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}

function Playtest({ tool, play, ask, execute, pending, revision }) {
  const [logs, set] = useState('')
  const [error, fail] = useState('')
  const [live, follow] = useState(true)
  const [query, filter] = useState('')
  const [tick, refresh] = useState(0)
  const [model, select] = useState(play ? 'Client' : 'Edit')
  const [code, type] = useState('')
  useEffect(() => select(play ? 'Client' : 'Edit'), [play])
  useEffect(() => {
    let active = true
    let timer
    async function read() {
      try {
        const result = await tool('get_console_output')
        if (active) {
          set(result.text)
          fail('')
        }
      } catch (e) {
        if (active) fail(e.message)
      } finally {
        if (active && live) timer = setTimeout(read, 3000)
      }
    }
    read()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [live, play, tick, revision])
  return (
    <>
      <div className="row gdWrap">
        <Terminal />
        <strong className="grow">Output</strong>
        <button className="button" aria-pressed={live} onClick={() => follow(!live)}>
          {live ? 'Pause updates' : 'Resume updates'}
        </button>
        <Icon title="Refresh output" onClick={() => refresh((i) => i + 1)}>
          <RefreshCw />
        </Icon>
        <button
          className="button"
          onClick={() =>
            ask(
              'Read the current Studio console and diagnose errors. Check the relevant scripts before proposing changes.'
            )
          }
        >
          Debug in chat
        </button>
      </div>
      <div className="row controls">
        <Filter value={query} set={filter} placeholder="Filter output" />
      </div>
      {error && <div className="error">{error}</div>}
      <pre className="listing scroll gdOutput">
        {logs
          .split('\n')
          .filter((l) => l.toLowerCase().includes(query.toLowerCase()))
          .join('\n') || (query ? 'No matches.' : 'No output yet.')}
      </pre>
      <h3>Run Luau</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          execute('execute_luau', { datamodel_type: model, code }, 'Luau · ' + model)
        }}
      >
        <textarea
          className="listing gdCode"
          aria-label="Luau code"
          spellCheck={false}
          placeholder="return workspace:GetChildren()"
          value={code}
          onChange={(e) => type(e.target.value)}
        />
        <div className="row footer">
          <small className="grow">
            {model === 'Edit' ? 'Edits affect the place.' : 'Changes end with this playtest.'}
          </small>
          <select aria-label="Data model" value={model} onChange={(e) => select(e.target.value)}>
            {(play ? ['Client', 'Server', 'Edit'] : ['Edit']).map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <button className="button primary" disabled={!code.trim() || !!pending} type="submit">
            <Play />
            Run
          </button>
        </div>
      </form>
    </>
  )
}

function Assets({ tool, run, execute, review, pending, ask, tools }) {
  const [query, search] = useState('')
  const [type, select] = useState('Model')
  const [rows, set] = useState()
  const types = tools.find((t) => t.name === 'search_asset')?.inputSchema.properties?.assetType?.enum || []
  return (
    <>
      <form
        className="row gdWrap"
        onSubmit={(e) => {
          e.preventDefault()
          run('Searching…', async () => {
            const output = await tool('search_asset', { query, assetType: type, maxResults: 20 })
            const result = JSON.parse(output.text)
            if (!Array.isArray(result.results)) throw Error(result.message || 'No assets returned.')
            set(result.results)
          })
        }}
      >
        <Filter value={query} set={search} placeholder="Search Creator Store and inventory" />
        <select
          aria-label="Asset type"
          value={type}
          onChange={(e) => {
            select(e.target.value)
            set(null)
          }}
        >
          {types.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <button className="button primary" disabled={!query.trim() || !!pending} type="submit">
          <Search />
          Search
        </button>
      </form>
      {rows && (
        <div className="listing gdResults">
          {!rows.length && <div className="empty">No results.</div>}
          {rows.map((item) => (
            <div className="row entry" key={item.assetId}>
              <Box />
              <div className="grow">
                <strong title={item.name}>{item.name}</strong>
                <small>
                  {item.creatorName} · {item.assetType} · {item.assetId}
                </small>
              </div>
              {item.creatorStoreUrl?.startsWith('https://create.roblox.com/') && (
                <Link url={item.creatorStoreUrl}>Preview</Link>
              )}
              {item.isFree || item.source === 'inventory' ? (
                <button
                  className="button"
                  disabled={!!pending}
                  onClick={() =>
                    review({
                      title: 'Insert asset',
                      button: 'Insert',
                      detail:
                        item.name +
                        ' by ' +
                        item.creatorName +
                        ' · ' +
                        item.assetId +
                        '\n\nModels can contain scripts. Inspect them before running the game.',
                      apply: () =>
                        execute('insert_asset', {
                          assetId: String(item.assetId),
                          assetType: item.assetType,
                          assetName: item.name,
                          datamodel_type: 'Edit',
                        }),
                    })
                  }
                >
                  Insert
                </button>
              ) : (
                <small>{item.priceLabel || 'View in store'}</small>
              )}
            </div>
          ))}
        </div>
      )}
      <h3>Generate in chat</h3>
      <div className="row gdWrap">
        {['mesh', 'material', 'avatar', 'procedural model', 'scene', 'texture'].map((kind) => (
          <button
            className="button"
            key={kind}
            onClick={() =>
              ask(
                'Use the Roblox ' +
                  kind +
                  ' generation tool. Confirm any credit cost before starting. My idea is ' +
                  query
              )
            }
          >
            {readable(kind)}
          </button>
        ))}
      </div>
    </>
  )
}

function Tools({ tools, execute, review, ask, studio, pending }) {
  const [query, filter] = useState('')
  const [selected, select] = useState('')
  const item = tools.find((t) => t.name === selected)
  const rows = tools
    .filter((t) =>
      (readable(t.name) + ' ' + t.name + ' ' + t.description).toLowerCase().includes(query.toLowerCase())
    )
    .sort((a, b) => a.name.localeCompare(b.name))
  return (
    <>
      <div className="row">
        <Filter value={query} set={filter} placeholder={'Search ' + tools.length + ' Studio tools'} />
      </div>
      <div className="listing gdResults">
        {!rows.length && <div className="empty">No matching tools.</div>}
        {rows.map((t) => (
          <button className="row entry full left" key={t.name} onClick={() => select(t.name)}>
            <CodeXml />
            <div className="grow">
              <strong>{readable(t.name)}</strong>
              <small>{t.description?.split('\n')[0]}</small>
            </div>
            <ChevronRight />
          </button>
        ))}
      </div>
      {item && (
        <ToolForm
          item={item}
          ask={ask}
          close={() => select('')}
          pending={pending}
          submit={(args) => {
            select('')
            review({
              title: readable(item.name),
              detail:
                (studio.name || studio.id) + '\n' + item.name + '\n\n' + JSON.stringify(args, null, 2),
              button: 'Run tool',
              apply: () => execute(item.name, args),
            })
          }}
        />
      )}
    </>
  )
}

function ToolForm({ item, ask, close, submit, pending }) {
  const [error, fail] = useState('')
  const fields = Object.entries(item.inputSchema.properties || {}).filter(([key]) => key !== 'studio_id')
  const required = (key) => item.inputSchema.required?.includes(key)
  return (
    <Modal title={readable(item.name)} close={close}>
      <details>
        <summary>Tool instructions</summary>
        <pre className="gdOutput">{item.description}</pre>
      </details>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          const args = {}
          for (const [key, field] of fields) {
            const value = data.get(key)
            if (value === '') continue
            if (field.type === 'string') args[key] = value
            else {
              try {
                args[key] = JSON.parse(value)
              } catch {
                return fail('Enter valid JSON for ' + key + '.')
              }
            }
          }
          submit(args)
        }}
      >
        {fields.map(([key, field]) => {
          const props = {
            name: key,
            required: required(key),
            defaultValue:
              field.default ?? (key === 'datamodel_type' && field.enum?.includes('Edit') ? 'Edit' : ''),
          }
          const options = field.enum || (field.type === 'boolean' ? ['true', 'false'] : null)
          return (
            <label key={key}>
              {key}
              {required(key) ? ' *' : ''}
              {options ? (
                <select {...props}>
                  <option value="">Choose…</option>
                  {options.map((v) => (
                    <option key={v} value={v}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              ) : field.type === 'number' || field.type === 'integer' ? (
                <input {...props} type="number" step={field.type === 'integer' ? 1 : 'any'} />
              ) : (
                <textarea
                  {...props}
                  className="listing gdCode"
                  placeholder={field.type === 'string' ? 'Text' : 'JSON · ' + field.type}
                />
              )}
              {field.description && <small>{field.description}</small>}
              {['array', 'object'].includes(field.type) && (
                <details>
                  <summary>JSON format</summary>
                  <pre className="gdOutput">{JSON.stringify(field, null, 2)}</pre>
                </details>
              )}
            </label>
          )
        })}
        {error && <div className="error">{error}</div>}
        <div className="row footer">
          <button type="button" className="button" onClick={() => ask('Help me use ' + item.name + ' to ')}>
            Use in chat
          </button>
          <button type="submit" className="button primary" disabled={!!pending}>
            Review
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Scripts({ explore, move, choose, ask, revision, execute }) {
  const [query, filter] = useState('')
  const [term, search] = useState('')
  const [offset, page] = useState(0)
  useEffect(() => {
    const timer = setTimeout(() => {
      search(query)
      page(0)
    }, 250)
    return () => clearTimeout(timer)
  }, [query])
  const view = useLoad(() => explore({ action: 'scripts', filter: term, offset }), [term, offset, revision])
  return (
    <>
      <div className="row gdWrap">
        <Filter value={query} set={filter} placeholder="Find Luau scripts by name or path" />
        <button
          className="button"
          disabled={!query.trim()}
          onClick={() => execute('script_grep', { datamodel_type: 'Edit', query }, 'Search source')}
        >
          Search source
        </button>
        <Icon title="Refresh scripts" onClick={view.refresh}>
          <RefreshCw />
        </Icon>
      </div>
      <Load state={view}>
        {(data) => (
          <>
            <h3>Place scripts · {data.total}</h3>
            <div className="listing">
              {data.rows.map((row) => (
                <button
                  key={row.key}
                  className="row entry full left"
                  onClick={() => {
                    move(row.trail)
                    choose('Explorer')
                  }}
                >
                  <FileCode />
                  <div className="grow">
                    <strong>{row.name}</strong>
                    <small title={row.path}>{row.path}</small>
                  </div>
                  <small>{row.class}</small>
                  <ChevronRight />
                </button>
              ))}
              {!data.total && (
                <div className="empty">
                  {term
                    ? 'No matching scripts.'
                    : 'Choose a parent in Explorer and click Add to create a script.'}
                </div>
              )}
            </div>
            {(offset > 0 || data.total > 60) && (
              <div className="row footer">
                <button className="button" disabled={!offset} onClick={() => page(offset - 60)}>
                  Previous
                </button>
                <button
                  className="button"
                  disabled={offset + 60 >= data.total}
                  onClick={() => page(offset + 60)}
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}
      </Load>
      <h3>Luau</h3>
      <div className="row gdWrap">
        <button
          className="button"
          onClick={() =>
            ask(
              'Review the scripts in this place for replication and remote event security. Report findings without editing.'
            )
          }
        >
          Review scripts
        </button>
        <button
          className="button"
          onClick={() => ask('Help me implement this Luau feature and test it in Studio. ')}
        >
          Write a script
        </button>
      </div>
    </>
  )
}

function Tree(props) {
  const { trail, move, explore, choose, aim, ask, notice, run, create, pick, modalOpen, pending, edit } =
    props
  const [query, filter] = useState('')
  const [tick, refresh] = useState(0)
  const { keys, view, row } = useInstance(props, tick, true)
  useEffect(() => {
    if (!view.data || modalOpen || pending) return
    const timer = setInterval(() => {
      if (!document.hidden) refresh((n) => n + 1)
    }, 6000)
    return () => clearInterval(timer)
  }, [view.data, modalOpen, pending])
  const children = (row?.children || []).filter((r) =>
    (r.name + ' ' + r.class).toLowerCase().includes(query.toLowerCase())
  )
  function go(path) {
    move(path)
    filter('')
  }
  return (
    <section className="gdTree" aria-label="Live Explorer">
      <div className="row gdPaneTitle">
        <strong className="grow">Explorer</strong>
        <Icon title="Refresh tree" onClick={view.refresh}>
          <RefreshCw />
        </Icon>
      </div>
      <div className="gdFind">
        <Filter value={query} set={filter} placeholder="Filter children" />
      </div>
      {!!keys.length && (
        <div className="row gdCrumb">
          <Icon title="Parent" onClick={() => go(trail.slice(0, -1))}>
            <ChevronLeft />
          </Icon>
          <button className="grow" title={row?.path} onClick={() => choose('Explorer')}>
            {row?.name || trail.at(-1).name}
          </button>
          {row && (
            <Icon title="Add child" disabled={!!pending} onClick={() => create({ name: row.name, keys })}>
              <Plus />
            </Icon>
          )}
          {row?.focus && (
            <Icon
              title="Frame object"
              onClick={() => aim({ center: row.focus, distance: row.distance, yaw: 35, pitch: 25 })}
            >
              <Crosshair />
            </Icon>
          )}
        </div>
      )}
      {view.error && (
        <div className="error">
          {view.error}
          <button onClick={() => go([])}>Root</button>
        </div>
      )}
      <div className="scroll gdNodes" key={keys.join('/')}>
        {!row && !view.error && <Spinner />}
        {children.map((child) => (
          <button
            className="row left full"
            key={child.key}
            title={child.path + ' · ' + child.class}
            onClick={() => go([...trail, child])}
          >
            {/Script$/.test(child.class) ? <FileCode /> : child.class === 'Folder' ? <Folder /> : <Box />}
            <span className="grow">{child.name}</span>
            {!!child.count && <ChevronRight />}
          </button>
        ))}
        {row && !children.length && <div className="empty">{query ? 'No matches' : 'No children'}</div>}
        {row && row.total > row.children.length && (
          <button className="link" onClick={() => choose('Explorer')}>
            Browse all {row.total}
          </button>
        )}
      </div>
      {row && keys.length > 0 && (
        <div className="scroll gdDetails">
          <div className="row gdPaneTitle">
            <strong className="grow">{row.class}</strong>
            <Icon
              title="Select in Roblox Studio"
              onClick={() =>
                run('Selecting…', async () => {
                  await explore({ keys, action: 'select', compact: true })
                  notice('Selected in Studio')
                })
              }
            >
              <MousePointer2 />
            </Icon>
          </div>
          {row.properties.map((field) => (
            <button
              key={field.key}
              className="row full gdValue"
              disabled={!!pending || !editable.includes(field.kind)}
              title={'Edit ' + field.key}
              onClick={() => pick({ ...field, parentName: row.name, keys })}
            >
              <small>{field.key}</small>
              {field.kind === 'Color3' && (
                <span className="gdColor" style={{ backgroundColor: field.value }} />
              )}
              <span className="grow" title={String(field.value)}>
                {display(field)}
              </span>
            </button>
          ))}
          <div className="row gdWrap">
            {/Script$/.test(row.class) ? (
              <button
                className="button"
                disabled={!!pending}
                onClick={() =>
                  run('Opening script…', async () => {
                    const script = await explore({ keys })
                    if (!script.missing) edit({ source: script.source, path: script.path, keys })
                  })
                }
              >
                Edit script
              </button>
            ) : (
              <button className="button" onClick={() => choose('Explorer')}>
                Properties
              </button>
            )}
            <button className="link" onClick={() => ask('Work on ' + row.path + ' (' + row.class + '). ')}>
              Ask
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
