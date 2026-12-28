import { modelSummary } from './model-specs'
import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ClipboardList,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
} from 'lucide-react'
import { call, Filter, Icon, Load, Modal, useLoad } from './ui'
import './task-board.css'

const stages = { todo: 'To do', doing: 'In progress', review: 'In review', done: 'Done' }
const agents = { build: 'Build', explore: 'Explore', plan: 'Plan', review: 'Review', general: 'General' }
const priorities = { high: 'High', normal: 'Normal', low: 'Low' }
const lane = (s) => (s === 'running' ? 'doing' : Object.hasOwn(stages, s) ? s : 'todo')
const reference = ({ id, version }) => ({ id, version })
const draft = (row) =>
  [row.title, row.instructions, row.criteria && 'Acceptance criteria\n' + row.criteria]
    .filter(Boolean)
    .join('\n\n')

function TaskEditor({ task, bulk, change, save, busy }) {
  return (
    <form
      className="taskEdit"
      onChange={change}
      onSubmit={(event) => {
        event.preventDefault()
        save(Object.fromEntries(new FormData(event.currentTarget)))
      }}
    >
      {bulk ? (
        <label>
          One task per line
          <textarea
            name="list"
            autoFocus
            placeholder={
              '- [ ] Trace sign-in failures\n- [ ] Check offline behavior\n- [x] Review the release notes'
            }
            required
            maxLength={6000}
            rows={6}
          />
          <small>Paste up to 25 titles. Checked Markdown items go to Done.</small>
        </label>
      ) : (
        <label>
          Title
          <input name="title" autoFocus defaultValue={task?.title} maxLength={120} required />
        </label>
      )}
      <label>
        {bulk ? 'Instructions for each task' : 'Instructions'}
        <textarea name="instructions" rows={4} defaultValue={task?.instructions} maxLength={6000} />
      </label>
      <label>
        Acceptance criteria
        <textarea
          name="criteria"
          rows={2}
          defaultValue={task?.criteria}
          placeholder="What would make this complete?"
          maxLength={1500}
        />
      </label>
      <div className="taskFields">
        <label>
          Priority
          <select name="priority" defaultValue={task?.priority || 'normal'}>
            {Object.entries(priorities).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Read-only agent
          <select name="profile" defaultValue={task?.profile || 'explore'}>
            {Object.entries(agents)
              .filter(([id]) => id !== 'build')
              .map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
          </select>
        </label>
      </div>
      <div className="row taskBar">
        <small className="grow">Saving keeps tasks on this Mac. No requests are sent.</small>
        <button type="submit" className="button primary" disabled={busy}>
          {task ? 'Save changes' : bulk ? 'Add tasks' : 'Add task'}
        </button>
      </div>
    </form>
  )
}

function Runs({ project, row, open, insert }) {
  const [choice, choose] = useState('')
  const run = row.runs.find((r) => r.chat === choice) || row.runs[0]
  const result = useLoad(
    () => call('taskBoard', project.id, 'result', { ...reference(row), chat: run.chat }),
    [row.id, row.version, run.chat]
  )
  return (
    <section className="taskRuns">
      <h3>Agent sessions</h3>
      <select aria-label="Agent session" value={run.chat} onChange={(e) => choose(e.target.value)}>
        {row.runs.map((r) => (
          <option key={r.chat} value={r.chat}>
            {new Date(r.started).toLocaleString()} · {agents[r.profile]} · {r.model} · {r.status}
          </option>
        ))}
      </select>
      {run.branch && <small>Worktree branch · {run.branch}</small>}
      <Load state={result}>
        {({ chat, answer, tokens, truncated, error }) => (
          <>
            {answer && <pre className="taskAnswer">{answer}</pre>}
            {truncated && <small>Open the chat for the full response.</small>}
            {error && <p className="error">{error}</p>}
            <div className="row taskBar">
              <small className="grow">{tokens ? tokens.toLocaleString() + ' tokens' : ''}</small>
              {answer && (
                <button
                  className="button"
                  onClick={() => insert(draft(row) + '\n\nPrevious agent response for review\n' + answer)}
                >
                  Add result to draft
                </button>
              )}
              <button className="button" onClick={() => open(chat)}>
                {run.status === 'running' ? 'Open chat' : 'Continue in chat'} <ArrowUpRight />
              </button>
            </div>
          </>
        )}
      </Load>
    </section>
  )
}

function Stage({ row, busy, act }) {
  if (row.status === 'running')
    return (
      <button className="button" disabled={busy} onClick={() => act('stop', reference(row))}>
        <Square /> Stop
      </button>
    )
  return (
    <select
      aria-label={'Status for ' + row.title}
      disabled={busy}
      value={row.status}
      onChange={(e) => act('move', { ...reference(row), status: e.target.value })}
    >
      {!Object.hasOwn(stages, row.status) && (
        <option disabled value={row.status}>
          {row.status}
        </option>
      )}
      {Object.entries(stages).map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  )
}

function Review({ tasks, models, preferred, run, busy }) {
  const [worktree, setWorktree] = useState(false)
  const [model, choose] = useState(models.some((m) => m.id === preferred) ? preferred : models[0]?.id || '')
  return (
    <section className="taskReview">
      {tasks.length === 1 && (
        <label className="row">
          <input
            type="checkbox"
            checked={worktree}
            disabled={busy}
            onChange={(e) => setWorktree(e.target.checked)}
          />
          Implement in a new Git worktree
        </label>
      )}
      <p>
        {worktree
          ? 'Build starts from the current commit on a new branch. Uncommitted changes stay here. ' +
            'Approve edits and commands in the new chat, then review its changes. The branch and worktree stay on this Mac.'
          : 'Each task starts a fresh read-only chat. Each task can use six steps and up to two extra requests to correct invalid replies.'}{' '}
        Project text may go to the model. Usage charges may apply.
      </p>
      {tasks.map((row) => (
        <article key={row.id}>
          <small>
            {worktree ? 'Build · Review changes and commands' : agents[row.profile] + ' · Read only'}
          </small>
          <pre>{draft(row)}</pre>
        </article>
      ))}
      {models.length ? (
        <label>
          Model
          <select value={model} onChange={(e) => choose(e.target.value)}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} · {m.keyLabel} · {modelSummary(m)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p>Connect a model in Settings to run a task.</p>
      )}
      <div className="row footer">
        <button
          className="button primary"
          disabled={busy || !models.some((m) => m.id === model)}
          onClick={() => run({ tasks: tasks.map(reference), model, worktree })}
        >
          <Play /> {worktree ? 'Review worktree' : tasks.length === 1 ? 'Run task' : 'Run both tasks'}
        </button>
      </div>
    </section>
  )
}

function TaskDetail({ project, row, busy, act, go, insert, slots, review, open }) {
  if (!row) return <p>This task was removed.</p>
  return (
    <>
      <div className="row taskBar">
        <small className="grow">
          {priorities[row.priority]} priority · {agents[row.profile]}
        </small>
        <Stage {...{ row, busy, act }} />
        <Icon
          title="Edit task"
          disabled={busy || row.status === 'running'}
          onClick={() => go({ name: 'Edit task', edit: row })}
        >
          <Pencil />
        </Icon>
        <Icon
          title="Remove task"
          disabled={busy || row.status === 'running'}
          onClick={() => act('remove', reference(row), true)}
        >
          <Trash2 />
        </Icon>
      </div>
      <pre>{draft(row)}</pre>
      {row.error && <p className="error">{row.error}</p>}
      <div className="row taskBar">
        <button className="button" onClick={() => insert(draft(row))}>
          Add to draft
        </button>
        <span className="grow" />
        {!['done', 'running'].includes(row.status) && (
          <>
            <button
              className="button"
              disabled={busy}
              onClick={() => act('move', { ...reference(row), status: 'done' }, true)}
            >
              <Check /> Mark done
            </button>
            <button className="button primary" disabled={busy || !slots} onClick={() => review([row])}>
              <Play /> {['failed', 'interrupted'].includes(row.status) ? 'Review retry' : 'Review run'}
            </button>
          </>
        )}
      </div>
      {!!row.runs.length && <Runs {...{ project, row, open, insert }} />}
    </>
  )
}

function TaskCard({ task, busy, act, marked, full, toggle, inspect }) {
  return (
    <article className={marked ? 'picked' : ''}>
      <div className="row">
        {!['done', 'running'].includes(task.status) && (
          <input
            type="checkbox"
            checked={marked}
            aria-label={'Select ' + task.title}
            disabled={busy || (!marked && full)}
            onChange={toggle}
          />
        )}
        <small className={'grow taskPriority-' + task.priority}>
          {priorities[task.priority]} · {agents[task.profile]}
        </small>
      </div>
      <button className="taskTitle" onClick={inspect}>
        {task.title}
      </button>
      {task.error && <small className="error">{task.error}</small>}
      <div className="row taskCardBar">
        <Stage row={task} busy={busy} act={act} />
        {!!task.runs.length && (
          <button className="link" onClick={inspect}>
            {task.status === 'running' ? 'Running' : 'Sessions'} <ArrowUpRight />
          </button>
        )}
      </div>
    </article>
  )
}

export function TaskBoard({ project, models, preferred, open, close, insert }) {
  const [view, show] = useState(null)
  const [selected, pick] = useState([])
  const [query, search] = useState('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [dirty, change] = useState(false)
  const [warning, warn] = useState(false)
  const state = useLoad(() => call('taskBoard', project.id, 'list'), [project.id])
  useEffect(
    () =>
      window.studio.listen(({ method }) => {
        if (['tasks/changed', 'turn/completed', 'chat/deleted'].includes(method)) state.refresh()
      }),
    [project.id]
  )

  const rows = state.data?.tasks || []
  const ready = rows.filter((row) => selected.includes(row.id) && !['done', 'running'].includes(row.status))
  const slots = 2 - (state.data?.active || 0)
  const done = rows.filter((row) => row.status === 'done').length
  const visible = rows
    .filter((row) => draft(row).toLowerCase().includes(query.trim().toLowerCase()))
    .sort(
      (a, b) => Object.keys(priorities).indexOf(a.priority) - Object.keys(priorities).indexOf(b.priority)
    )

  function go(next) {
    warn(false)
    change(false)
    fail('')
    show(next)
  }
  function back() {
    if (busy) return
    if (dirty) return warn(true)
    if (view) go(null)
    else close()
  }
  async function act(action, value, exit = false) {
    if (busy) return
    wait(true)
    fail('')
    try {
      const result = await call('taskBoard', project.id, action, value)
      if (result.cancelled) return
      if (result.implementation) return open(result.implementation)
      if (action === 'create') search('')
      if (action === 'run') pick([])
      if (exit) go(null)
      state.refresh()
    } catch (e) {
      fail(e.message)
      state.refresh()
    } finally {
      wait(false)
    }
  }
  const review = (tasks) => go({ name: 'Review tasks', tasks })
  const row = rows.find((r) => r.id === view?.id)
  const editor = view?.edit || view?.create

  function board() {
    if (view) return <TaskDetail {...{ project, row, busy, act, go, insert, slots, review, open }} />
    if (!rows.length)
      return (
        <div className="taskEmpty">
          <ClipboardList />
          <h3>Plan your work</h3>
          <p>
            Add a task or paste a checklist. Track it here or ask two agents to investigate in parallel.
          </p>
        </div>
      )
    return (
      <>
        <div className="row taskBar">
          <Filter value={query} set={search} placeholder="Find tasks" />
          <small role="status">
            {done} of {rows.length} done · {2 - slots} of 2 agents active
          </small>
          {!!ready.length && (
            <button className="button" onClick={() => pick([])}>
              Clear
            </button>
          )}
          <button
            className="button primary"
            disabled={busy || !ready.length || ready.length > slots}
            onClick={() => review(ready)}
          >
            <Play /> Review selected{ready.length ? ' (' + ready.length + ')' : ''}
          </button>
        </div>
        <div className="taskLanes">
          {Object.entries(stages).map(([id, label]) => {
            const items = visible.filter((task) => lane(task.status) === id)
            return (
              <section key={id} aria-label={label}>
                <div className="row">
                  <b className="grow">{label}</b>
                  <small>{items.length}</small>
                </div>
                {items.map((task) => (
                  <TaskCard
                    key={task.id}
                    {...{ task, busy, act }}
                    marked={ready.includes(task)}
                    full={ready.length >= slots}
                    toggle={() =>
                      pick(
                        selected.includes(task.id)
                          ? selected.filter((id) => id !== task.id)
                          : [...selected, task.id]
                      )
                    }
                    inspect={() => go({ id: task.id, name: 'Task details' })}
                  />
                ))}
              </section>
            )
          })}
        </div>
        {!visible.length && <p>No tasks match your search.</p>}
      </>
    )
  }

  return (
    <Modal title="Tasks" close={() => (dirty || busy ? back() : close())}>
      <div className={'taskBoard' + (view ? ' taskDetail' : '')}>
        <div className="row taskBar">
          {view && (
            <Icon title="Back to tasks" onClick={back} disabled={busy}>
              <ArrowLeft />
            </Icon>
          )}
          <b className="grow">{view?.name || project.name}</b>
          {!view && (
            <>
              <button
                className="button"
                onClick={() => go({ name: 'Paste task list', create: true, bulk: true })}
              >
                Paste list
              </button>
              <button className="button primary" onClick={() => go({ name: 'New task', create: true })}>
                <Plus /> New task
              </button>
            </>
          )}
        </div>
        {warning && (
          <div role="alert" className="row taskBar">
            <span className="grow">Discard unsaved changes?</span>
            <button className="button" onClick={() => warn(false)}>
              Keep editing
            </button>
            <button className="button danger" onClick={() => go(null)}>
              Discard
            </button>
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {editor ? (
          <TaskEditor
            task={view.edit}
            bulk={view.bulk}
            change={() => change(true)}
            save={(values) =>
              view.edit
                ? act('edit', { ...reference(view.edit), ...values }, true)
                : act('create', values, true)
            }
            busy={busy}
          />
        ) : view?.tasks ? (
          <Review
            tasks={view.tasks}
            models={models}
            preferred={preferred}
            run={(data) => act('run', data, true)}
            busy={busy}
          />
        ) : (
          <Load state={state}>{board}</Load>
        )}
      </div>
    </Modal>
  )
}
