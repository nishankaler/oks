import { modelSummary } from './model-specs'
import { useState, useEffect, useRef } from 'react'
import {
  AlarmClock,
  Check,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderCog,
  FolderHeart,
  Layers,
  Plus,
  SquarePen,
  X,
  LoaderCircle,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { Icon, Modal } from './ui'
import { stored, effortNames } from './studio'
import { projectName } from './palette.mjs'
import { arrange, reorder, sleeping, snoozeUntil } from './organize.mjs'
import './organizer.css'

export function useOrganizer(library, sessions, unread, settled) {
  const [data, set] = useState(() => stored('organizer', {}))
  const [view, show] = useState(() => stored('currentView', {}))
  const [now, tick] = useState(Date.now)
  const [undo, remember] = useState(null)
  const [dialog, open] = useState(null)
  const [checked, check] = useState([])
  const [width, resize] = useState(() => stored('sidebarWidth', 240))
  const last = useRef()
  function store(next, description) {
    if (description) remember({ description, previous: data })
    else remember(null)
    localStorage.setItem('studio.organizer', JSON.stringify(next))
    set(next)
  }
  function reset() {
    if (undo) store(undo.previous)
  }
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 15000)
    function changed(e) {
      if (e.key === 'studio.organizer') {
        set(stored('organizer', {}))
        remember(null)
      }
    }
    window.addEventListener('storage', changed)
    return () => {
      clearInterval(timer)
      window.removeEventListener('storage', changed)
    }
  }, [])
  useEffect(() => {
    if (!undo) return
    function key(e) {
      if (
        e.metaKey &&
        e.key === 'z' &&
        !e.shiftKey &&
        !e.target.closest('input,textarea,[contenteditable],.modal')
      ) {
        e.preventDefault()
        reset()
      }
    }
    const timer = setTimeout(() => remember(null), 5000)
    window.addEventListener('keydown', key)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', key)
    }
  }, [undo])
  useEffect(() => {
    localStorage.setItem('studio.currentView', JSON.stringify(view))
    check([])
  }, [view])
  useEffect(() => {
    localStorage.setItem('studio.sidebarWidth', JSON.stringify(width))
  }, [width])
  useEffect(() => {
    if (!data.rows) return
    let rows
    for (const c of library.chats) {
      const row = data.rows[c.id]
      if (row?.until && !sleeping(row, c, sessions[c.id], Date.now())) {
        rows ??= { ...data.rows }
        rows[c.id] = { ...row, until: null }
      }
    }
    if (rows) store({ ...data, rows })
  }, [library.chats, sessions, now, data.rows])
  const sections = arrange(library, sessions, unread, data, view, now)
  const names = [...new Set(library.chats.map((c) => data.rows?.[c.id]?.group).filter(Boolean))]
  function organize(ids, patch, message) {
    const rows = { ...data.rows }
    for (const id of ids) rows[id] = { ...rows[id], ...patch }
    store({ ...data, rows }, message)
    if (
      patch.until === 'settled' &&
      ids.some((id) => library.chats.some((c) => c.id === id && c.project === library.current))
    )
      settled?.(library.current)
    check([])
    open(null)
  }
  function choose(id, event) {
    if (!event.shiftKey && !event.metaKey && !checked.length) {
      last.current = id
      return false
    }
    const ids = sections.flatMap((s) => s.chats.map((c) => c.id))
    const from = ids.indexOf(last.current),
      to = ids.indexOf(id)
    if (event.shiftKey && from >= 0) check(ids.slice(Math.min(from, to), Math.max(from, to) + 1))
    else {
      check(checked.includes(id) ? checked.filter((k) => k !== id) : [...checked, id])
      last.current = id
    }
    return true
  }
  return {
    data,
    store,
    view,
    show,
    dialog,
    open,
    checked,
    check,
    width,
    resize,
    undo,
    reset,
    sections,
    names,
    organize,
    choose,
  }
}

export function ResizeSide({ org, hide }) {
  return (
    <div
      className="sideResize"
      title="Drag to resize · Double-click to reset"
      role="separator"
      aria-label="Sidebar width"
      aria-orientation="vertical"
      aria-valuenow={org.width}
      tabIndex={0}
      onDoubleClick={() => org.resize(240)}
      onKeyDown={(e) => {
        if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault()
          org.resize(Math.max(195, Math.min(440, org.width + (e.key === 'ArrowLeft' ? -12 : 12))))
        }
      }}
      onPointerDown={(e) => {
        if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          org.resize(Math.max(195, Math.min(e.clientX, 440, innerWidth * 0.48)))
      }}
      onPointerUp={(e) => {
        if (e.clientX < 145) hide()
      }}
    />
  )
}

export function Folders({ org, library, active, project, collapsed, fold, switchTo, renderChat, open }) {
  const { sections, view, show, checked, check, store, data } = org
  const drag = useRef(null)
  function drop(e, to, group, chat) {
    e.preventDefault()
    const item = drag.current
    if (!item) return
    drag.current = null
    if (item.project && to.project) {
      const keys = arrange(library, {}, [], data, {}, Date.now())
        .filter((s) => s.project)
        .map((s) => s.key)
      store({ ...data, positions: reorder(keys, item.project, to.key) }, 'Project moved')
    } else if (item.chat) {
      const ids = checked.includes(item.chat) ? checked : [item.chat]
      if (to.key === 'settled') return org.open({ ids })
      if (to.key === 'snoozed') return org.open({ ids })
      if (to.project && library.chats.some((c) => ids.includes(c.id) && c.project !== to.project.id)) return
      const rows = { ...data.rows }
      for (const id of ids) rows[id] = { ...rows[id], group: group || '', until: null }
      const keys = arrange(library, {}, [], data, {}, Date.now()).flatMap((s) => s.chats.map((c) => c.id))
      store({ ...data, rows, order: chat ? reorder(keys, item.chat, chat) : data.order }, 'Chats organized')
      check([])
    }
  }
  const filtered = Object.values(view).some(Boolean)
  return (
    <>
      {filtered && (
        <div className="viewChip row">
          <button className="grow" onClick={() => org.open({ filters: true })}>
            {view.name || view.query || view.group || view.status || 'Custom view'}
          </button>
          <Icon title="Clear view" onClick={() => show({})}>
            <X />
          </Icon>
        </div>
      )}
      {!!checked.length && (
        <div className="viewChip row">
          <button className="grow" onClick={() => org.open({ ids: checked })}>
            Organize {checked.length} selected
          </button>
          <Icon title="Clear selection" onClick={() => check([])}>
            <X />
          </Icon>
        </div>
      )}
      <div className="scroll projects">
        {!library.projects.length ? (
          <button className="row addProject" onClick={open}>
            <Plus />
            Open project
          </button>
        ) : (
          !sections.length && (
            <button className="row addProject" onClick={() => show({})}>
              No matches · Clear view
            </button>
          )
        )}
        {sections.map((section) => {
          const { project: p, key, group, chats } = section
          const hidden = collapsed.includes(key),
            name = p ? projectName(p.name) : section.name
          const details = data.projects?.[key] || {}
          const Glyph = p
            ? details.pin
              ? FolderHeart
              : Folder
            : group
              ? Layers
              : key === 'snoozed'
                ? AlarmClock
                : key === 'settled'
                  ? Check
                  : LoaderCircle
          const toggle = () => fold(hidden ? collapsed.filter((k) => k !== key) : [...collapsed, key])
          return (
            <div className="project" key={key}>
              <div
                className={'row folder ' + (p && active === null && key === project?.id ? 'chosen' : '')}
                draggable={!!p}
                onDragStart={(e) => {
                  drag.current = { project: key }
                  e.dataTransfer.setData('text/plain', name)
                }}
                onDragEnd={() => (drag.current = null)}
                onDragOver={(e) => {
                  if (drag.current) e.preventDefault()
                }}
                onDrop={(e) => drop(e, section, group)}
              >
                <button
                  className="folderToggle"
                  aria-label={(hidden ? 'Expand ' : 'Collapse ') + name}
                  onClick={toggle}
                >
                  <Glyph />
                  <ChevronRight className={hidden ? '' : 'down'} />
                </button>
                <button className="grow" title={p?.noFolder ? 'Chat without a project' : p?.root || name} onClick={p ? () => switchTo(key) : toggle}>
                  {name}
                </button>
                {p ? (
                  <>
                    {!p.noFolder && (
                      <Icon title={'Project settings · ' + name} onClick={() => org.open({ project: p })}>
                        <FolderCog />
                      </Icon>
                    )}
                    <Icon
                      title={'New chat in ' + name}
                      onClick={() => {
                        fold(collapsed.filter((k) => k !== key))
                        switchTo(key)
                      }}
                    >
                      <SquarePen />
                    </Icon>
                  </>
                ) : (
                  <>
                    <small>{chats.length}</small>
                    <Icon
                      title={'Organize ' + name}
                      onClick={() => org.open({ ids: chats.map((c) => c.id) })}
                    >
                      <Ellipsis />
                    </Icon>
                  </>
                )}
              </div>
              {!hidden &&
                chats.map((c) => (
                  <div
                    key={c.id}
                    className={checked.includes(c.id) ? 'bulkSelected' : ''}
                    draggable
                    onDragStart={(e) => {
                      drag.current = { chat: c.id }
                      e.dataTransfer.setData('text/plain', c.title)
                    }}
                    onDragOver={(e) => {
                      if (drag.current?.chat) e.preventDefault()
                    }}
                    onDragEnd={() => (drag.current = null)}
                    onDrop={(e) => drop(e, section, group, c.id)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      org.open({ ids: checked.includes(c.id) ? checked : [c.id] })
                    }}
                    onClickCapture={(e) => {
                      if (e.target.closest('button.grow') && org.choose(c.id, e)) {
                        e.preventDefault()
                        e.stopPropagation()
                      }
                    }}
                  >
                    {renderChat(c)}
                  </div>
                ))}
            </div>
          )
        })}
      </div>
    </>
  )
}
export function OrganizeDialog({ org, library, sessions, models }) {
  const { data, store, organize, show, view, names, dialog, open } = org
  const { project, ids, filters } = dialog
  const [criteria, change] = useState(view),
    [name, type] = useState('')
  const [when, time] = useState('hour'),
    [custom, pick] = useState('')
  const [group, assign] = useState(ids?.length ? data.rows?.[ids[0]]?.group || '' : '')
  const close = () => open(null)
  const [prefs, update] = useState(data.projects?.[project?.id] || {})
  if (project)
    return (
      <Modal title={projectName(project.name)} close={close}>
        <p>Project defaults apply to new chats. Existing conversations keep their settings.</p>
        <label className="row">
          <input
            type="checkbox"
            checked={!!prefs.pin}
            onChange={(e) => update({ ...prefs, pin: e.target.checked })}
          />
          Pin Project
        </label>
        <label>
          Default Model
          <select value={prefs.model || ''} onChange={(e) => update({ ...prefs, model: e.target.value })}>
            <option value="">Last Used</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} · {m.keyLabel} · {modelSummary(m)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Effort
          <select
            value={prefs.effort || 'default'}
            onChange={(e) => update({ ...prefs, effort: e.target.value })}
          >
            {Object.entries(effortNames).map(([k, v]) => (
              <option key={k} value={k}>
                {v} Effort
              </option>
            ))}
          </select>
        </label>
        <label>
          Agent
          <select
            value={prefs.agent || 'build'}
            onChange={(e) => update({ ...prefs, agent: e.target.value })}
          >
            <option value="build">Build</option>
            <option value="plan">Plan</option>
            <option value="explore">Explore</option>
            <option value="review">Review</option>
          </select>
        </label>
        <div className="row footer">
          <button
            className="button primary"
            onClick={() => {
              store(
                { ...data, projects: { ...data.projects, [project.id]: prefs } },
                'Project defaults saved'
              )
              close()
            }}
          >
            Save
          </button>
        </div>
      </Modal>
    )
  if (filters) {
    const saved = data.views || []
    const apply = (values) => {
      show(values)
      close()
    }
    const field = (key, label, items) => (
      <label>
        {label}
        <select
          value={criteria[key] || ''}
          onChange={(e) => change({ ...criteria, name: '', [key]: e.target.value })}
        >
          {items.map(([id, title]) => (
            <option value={id} key={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
    )
    return (
      <Modal title="Sidebar Views" close={close}>
        {saved.map((v) => (
          <div key={v.name} className="row entry">
            <button className="grow left" onClick={() => apply(v)}>
              <Layers />
              {v.name}
            </button>
            <Icon
              title={'Delete view ' + v.name}
              onClick={() =>
                store({ ...data, views: saved.filter((r) => r.name !== v.name) }, 'View deleted')
              }
            >
              <Trash2 />
            </Icon>
          </div>
        ))}
        <input
          autoFocus
          type="search"
          aria-label="Filter sidebar"
          placeholder="Search chats or projects"
          value={criteria.query || ''}
          onChange={(e) => change({ ...criteria, name: '', query: e.target.value })}
        />
        <div className="organizeGrid">
          {field('project', 'Project', [
            ['', 'All Projects'],
            ...library.projects.map((p) => [p.id, projectName(p.name)]),
          ])}
          {field('status', 'Status', [
            ['', 'All Chats'],
            ['active', 'Active'],
            ['pinned', 'Pinned'],
            ['working', 'Working'],
            ['waiting', 'Needs Input'],
            ['unread', 'Unread'],
            ['snoozed', 'Snoozed'],
            ['settled', 'Settled'],
          ])}
          {field('group', 'Group', [['', 'All Groups'], ...names.map((g) => [g, g])])}
          {field('sort', 'Sort', [
            ['', 'Manual'],
            ['recent', 'Recent'],
            ['title', 'Title'],
          ])}
        </div>
        <label className="row">
          <input
            type="checkbox"
            checked={!!data.working}
            onChange={(e) => store({ ...data, working: e.target.checked })}
          />
          Show working chats separately
        </label>
        <input
          placeholder="Name this view to save it"
          aria-label="View name"
          maxLength={48}
          value={name}
          onChange={(e) => type(e.target.value)}
        />
        <div className="row footer">
          <button className="button" onClick={() => apply({})}>
            Clear
          </button>
          <button
            className="button primary"
            onClick={() => {
              const next = name.trim() ? { ...criteria, name: name.trim() } : criteria
              if (name.trim())
                store(
                  { ...data, views: [next, ...saved.filter((v) => v.name !== next.name)] },
                  'View saved'
                )
              apply(next)
            }}
          >
            {name.trim() ? 'Save and Apply' : 'Apply'}
          </button>
        </div>
      </Modal>
    )
  }
  const blocked = ids.some((id) => sessions[id]?.requests?.length)
  const running = ids.some((id) => sessions[id]?.busy || sessions[id]?.queue?.length)
  const until = snoozeUntil(when === 'custom' ? custom : when)
  const current = ids.length === 1 && data.rows?.[ids[0]]
  return (
    <Modal title={ids.length === 1 ? 'Organize Chat' : 'Organize ' + ids.length + ' Chats'} close={close}>
      {current?.until && (
        <p>
          {current.until === 'settled'
            ? 'Settled'
            : current.until === -1
              ? 'Snoozed indefinitely'
              : 'Snoozed until ' + new Date(current.until).toLocaleString()}
        </p>
      )}
      <div className="row">
        <button
          className="button"
          onClick={() => organize(ids, { until: null }, 'Chats returned to Active')}
        >
          <RotateCcw />
          Wake
        </button>
        <button
          className="button"
          disabled={blocked || running}
          onClick={() => organize(ids, { until: 'settled', since: Date.now() }, 'Moved to Settled')}
        >
          <Check />
          Settle
        </button>
      </div>
      <p>Settled chats return when a new message arrives. Requests for approval wake snoozed chats.</p>
      <div className="row">
        <select
          className="grow"
          aria-label="Snooze until"
          value={when}
          onChange={(e) => time(e.target.value)}
        >
          <option value="hour">In One Hour</option>
          <option value="tomorrow">Tomorrow at 9 AM</option>
          <option value="monday">Next Monday at 9 AM</option>
          <option value="forever">Indefinitely</option>
          <option value="custom">Custom Date and Time</option>
        </select>
        <button
          disabled={blocked || !(until === -1 || until > Date.now())}
          className="button"
          onClick={() => organize(ids, { until, since: Date.now() }, 'Chats snoozed')}
        >
          <AlarmClock />
          Snooze
        </button>
      </div>
      {when === 'custom' && (
        <input
          type="datetime-local"
          aria-label="Wake date"
          value={custom}
          onChange={(e) => pick(e.target.value)}
        />
      )}
      <label>
        Group
        <input
          value={group}
          onChange={(e) => assign(e.target.value)}
          maxLength={48}
          placeholder="New group name"
        />
      </label>
      {!!names.length && (
        <div className="row groupPills">
          {names.map((n) => (
            <button key={n} className={'button ' + (group === n ? 'chosen' : '')} onClick={() => assign(n)}>
              {n}
            </button>
          ))}
        </div>
      )}
      <div className="row footer">
        <button className="button" onClick={() => organize(ids, { group: '' }, 'Removed from group')}>
          Ungroup
        </button>
        <button
          className="button primary"
          disabled={!group.trim()}
          onClick={() => organize(ids, { group: group.trim() }, 'Added to ' + group.trim())}
        >
          <Layers />
          Save Group
        </button>
      </div>
    </Modal>
  )
}
