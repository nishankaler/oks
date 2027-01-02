import { tagLabel } from './plugin-label.mjs'
import { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Blocks, Layers, Plug, Trash2 } from 'lucide-react'
import { call, Modal, Spinner } from './ui'
import {
  checkedTags,
  choices,
  editSets,
  keyOf,
  readSets,
  reference,
  resolveSet,
  setLimit,
  storageKey,
} from './tool-sets.mjs'
import './tool-sets.css'

function load() {
  try {
    const raw = localStorage.getItem(storageKey)
    return { raw, sets: readSets(raw) }
  } catch {
    return { sets: [], error: 'Saved sets are unavailable. You can still select items for this chat.' }
  }
}

function keepFocus(event) {
  if (event.key !== 'Tab') return
  const controls = event.currentTarget.querySelectorAll('button:enabled, input:enabled, select:enabled')
  const first = controls[0],
    last = controls[controls.length - 1]
  if (event.target === (event.shiftKey ? first : last)) {
    event.preventDefault()
    const target = event.shiftKey ? last : first
    target.focus()
  }
}

export function ToolSets(props) {
  const [open, show] = useState(false)
  const trigger = useRef(null)
  function close() {
    show(false)
    trigger.current?.focus()
  }
  return (
    <>
      <button
        ref={trigger}
        className="button toolSetsOpen"
        type="button"
        aria-haspopup="dialog"
        onClick={() => show(true)}
      >
        <Layers /> Tool sets
      </button>
      {open &&
        createPortal(
          <div onKeyDown={keepFocus}>
            <Picker {...props} close={close} />
          </div>,
          document.body
        )}
    </>
  )
}

function Picker({ plugins, connections, usePlugin, notice, close }) {
  const [saved, store] = useState(load)
  const [selected, select] = useState('')
  const [name, rename] = useState('')
  const [refs, pick] = useState([])
  const [query, search] = useState('')
  const [only, filter] = useState(false)
  const [limit, show] = useState(80)
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [deleting, confirm] = useState(false)
  const root = useRef(null)
  const options = useMemo(() => choices(plugins, connections), [plugins, connections])
  const selectedKeys = new Set(refs.map(keyOf))
  const { issues } = resolveSet(refs, options)
  const issue = issues[0]
  const term = query.trim().toLowerCase()
  const results = [...options.values()].filter(
    (item) => (!only || selectedKeys.has(keyOf(item))) && item.search.includes(term)
  )
  const ready = !busy && !deleting && refs.length > 0 && !issue
  const full = !selected && saved.sets.length >= setLimit

  function choose(set) {
    select(set?.name || '')
    rename(set?.name || '')
    pick(set?.refs || [])
    search('')
    filter(false)
    show(80)
    confirm(false)
    fail('')
  }

  function save(remove) {
    try {
      const replacement = remove ? null : { name: name.trim(), refs }
      const sets = editSets(saved.sets, selected, replacement)
      if (localStorage.getItem(storageKey) !== saved.raw)
        throw Error('Saved sets changed in another window. Reopen Tool sets to review them.')
      const raw = JSON.stringify(sets)
      localStorage.setItem(storageKey, raw)
      store({ raw, sets })
      choose(replacement)
      notice(remove ? 'Tool set deleted.' : 'Tool set saved.')
    } catch (e) {
      fail(e.message)
    }
  }

  function change(item, replace) {
    fail('')
    const next = refs.filter((ref) => keyOf(ref) !== keyOf(item))
    pick(replace ? [...next, reference(replace)] : next)
  }

  async function add() {
    if (!ready) return
    wait(true)
    fail('')
    try {
      const tags = await checkedTags(refs, options, (items) => call('selectionSize', items))
      if (root.current && usePlugin(tags)) close()
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }

  return (
    <Modal title="Tool sets" close={close}>
      <div className="toolSets" ref={root}>
        <div className="row">
          <select
            className="grow"
            aria-label="Saved tool set"
            disabled={busy}
            value={selected}
            onChange={(e) => choose(saved.sets.find((s) => s.name === e.target.value))}
          >
            <option value="">New set</option>
            {saved.sets.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
          {selected && !deleting && (
            <button
              type="button"
              className="button danger toolSetDelete"
              disabled={busy}
              onClick={() => confirm(true)}
            >
              <Trash2 /> Delete
            </button>
          )}
        </div>
        {deleting ? (
          <div className="row toolSetConfirm">
            <span className="grow">Delete this saved set?</span>
            <button autoFocus type="button" className="button" onClick={() => confirm(false)}>
              Cancel
            </button>
            <button type="button" className="button danger toolSetRemove" onClick={() => save(true)}>
              Delete set
            </button>
          </div>
        ) : (
          <>
            <div className="row">
              <input
                aria-label="Set name"
                placeholder="Name this set to save it"
                maxLength={60}
                disabled={busy || !!saved.error}
                value={name}
                onChange={(e) => {
                  rename(e.target.value)
                  fail('')
                }}
              />
              <button
                type="button"
                className="button toolSetSave"
                onClick={() => save(false)}
                disabled={!ready || !name.trim() || !!saved.error || full}
              >
                {selected ? 'Update set' : 'Save set'}
              </button>
            </div>
            {full && <small>All 20 sets are in use. Select one above to edit or delete it.</small>}
            <input
              autoFocus
              type="search"
              aria-label="Search plugins and tools"
              placeholder="Search plugins and tools"
              value={query}
              disabled={busy}
              onChange={(e) => {
                search(e.target.value)
                show(80)
              }}
            />
            <div className="row">
              <small className="grow" role="status">
                {refs.length} selected · {results.length} available
              </small>
              <label className="toolSetFilter">
                <input type="checkbox" checked={only} onChange={(e) => filter(e.target.checked)} />
                Selected only
              </label>
            </div>
            {issue && (
              <div className="toolSetIssue" role="alert">
                <span>
                  {issue.ref.name}{' '}
                  {issue.current ? 'was renamed to ' + issue.current.name : 'is unavailable'}.
                </span>
                <div className="row">
                  <button type="button" className="button" onClick={() => change(issue.ref)}>
                    Remove
                  </button>
                  {issue.current && (
                    <button
                      type="button"
                      className="button"
                      onClick={() => change(issue.ref, issue.current)}
                    >
                      Accept new name
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="toolSetList scroll" role="group" aria-label="Plugins and connections">
              {results.slice(0, limit).map((item) => (
                <label className="toolSetOption" key={keyOf(item)} data-kind={item.kind}>
                  <input
                    type="checkbox"
                    checked={selectedKeys.has(keyOf(item))}
                    disabled={busy}
                    onChange={(e) => change(item, e.target.checked && item)}
                  />
                  {item.kind === 'connection' ? <Plug /> : <Blocks />}
                  <span>
                    <strong>{tagLabel(item)}</strong>
                    <small>
                      {item.kind === 'connection' ? 'Connection' : 'Plugin'} · {item.detail}
                    </small>
                  </span>
                </label>
              ))}
              {limit < results.length && (
                <button type="button" className="button full" onClick={() => show(limit + 80)}>
                  Show more
                </button>
              )}
              {!results.length && (
                <small>
                  {options.size ? 'No matching items.' : 'Install a plugin or enable a connection first.'}
                </small>
              )}
            </div>
            <div className="row">
              <small className="grow">Review in chat before sending.</small>
              <button type="button" className="button primary toolSetUse" disabled={!ready} onClick={add}>
                {busy && <Spinner />} Add to chat
              </button>
            </div>
          </>
        )}
        {(error || saved.error) && (
          <div className="error" role="alert">
            {error || saved.error}
          </div>
        )}
      </div>
    </Modal>
  )
}
