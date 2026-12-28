import { useState } from 'react'
import { FileText, RotateCcw } from 'lucide-react'
import { call, Icon, Modal, Spinner, useLoad } from './ui'
import './project-replace.css'

const defaults = { find: '', replace: '', filter: '', caseSensitive: false, wholeWord: false }

function FileMatches({ row, replacement, checked, toggle, openFile, busy }) {
  function sample({ line, left, removed, right }, index) {
    return (
      <button
        key={index}
        type="button"
        className="replaceSample"
        title={'Open ' + row.path + ' at line ' + line}
        onClick={() => openFile(row.path, line)}
        disabled={busy}
      >
        <small>{line}</small>
        <code>
          {left}
          <del>{removed}</del>
          {replacement && <ins>{replacement}</ins>}
          {right}
        </code>
      </button>
    )
  }
  return (
    <li>
      <div className="row">
        <label className="grow">
          <input type="checkbox" checked={checked} onChange={toggle} disabled={busy} />
          <strong title={row.path}>{row.path}</strong>
        </label>
        <small>{row.samples.length}</small>
        <Icon
          title={'Open ' + row.path}
          onClick={() => openFile(row.path, row.samples[0].line)}
          disabled={busy}
        >
          <FileText />
        </Icon>
      </div>
      {sample(row.samples[0], 0)}
      {row.samples.length > 1 && (
        <details>
          <summary>Show {row.samples.length - 1} more</summary>
          {row.samples.slice(1).map(sample)}
        </details>
      )}
    </li>
  )
}

export function ProjectReplace({ project, openFile, close }) {
  const [input, edit] = useState(defaults)
  const [plan, preview] = useState(null)
  const [selected, select] = useState([])
  const [busy, wait] = useState('')
  const [error, fail] = useState('')
  const [result, report] = useState('')
  const request = (action, value) => call('projectReplace', project.id, action, value)
  const undo = useLoad(() => request('status'), [project.id])
  function change(key, value) {
    edit({ ...input, [key]: value })
    preview(null)
    select([])
    report('')
    fail('')
  }
  async function act(action) {
    if (busy) return
    wait(action)
    fail('')
    report('')
    try {
      if (action === 'preview') {
        preview(null)
        select([])
        preview(await request(action, input))
      } else {
        const value = action === 'undo' ? { id: undo.data.id } : { id: plan.id, paths: selected }
        const response = await request(action, value)
        if (!response.changed) return
        window.dispatchEvent(new Event('gitChanged'))
        preview(null)
        select([])
        if (response.error) fail(response.error)
        else
          report(
            (action === 'undo' ? 'Restored ' : 'Updated ') +
              response.files +
              (response.files === 1 ? ' file.' : ' files.')
          )
      }
    } catch (e) {
      fail(e.message)
      preview(null)
      select([])
    } finally {
      wait('')
      if (action !== 'preview') undo.refresh()
    }
  }
  const count = plan?.rows.reduce(
    (total, row) => (selected.includes(row.path) ? total + row.samples.length : total),
    0
  )
  return (
    <Modal
      title="Replace in project"
      close={() => {
        if (!busy || busy === 'preview') close()
      }}
    >
      <div className="projectReplace">
        <div className="row">
          <small className="grow" title={project.root}>
            {project.name}
          </small>
          {undo.data && (
            <button
              className="button"
              onClick={() => act('undo')}
              title="Review and undo the last replacement or rename in this project"
              disabled={!!busy}
            >
              <RotateCcw /> Undo batch · {undo.data.files} {undo.data.files === 1 ? 'file' : 'files'}
            </button>
          )}
        </div>
        {undo.error && (
          <button className="link" onClick={undo.refresh}>
            Reload undo status
          </button>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            act('preview')
          }}
        >
          <fieldset disabled={!!busy}>
            <input
              autoFocus
              required
              maxLength={240}
              aria-label="Find text"
              placeholder="Find literal text"
              value={input.find}
              onChange={(e) => change('find', e.target.value)}
            />
            <input
              maxLength={240}
              aria-label="Replace with"
              placeholder="Replace with · leave empty to remove matches"
              value={input.replace}
              onChange={(e) => change('replace', e.target.value)}
            />
            <input
              maxLength={240}
              aria-label="Path contains"
              placeholder="Path contains · optional, e.g. src/ or .tsx"
              value={input.filter}
              onChange={(e) => change('filter', e.target.value)}
            />
            <div className="row">
              <label>
                <input
                  type="checkbox"
                  checked={input.caseSensitive}
                  onChange={(e) => change('caseSensitive', e.target.checked)}
                />
                Match case
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={input.wholeWord}
                  onChange={(e) => change('wholeWord', e.target.checked)}
                />
                Whole word
              </label>
              <span className="grow" />
              <button className="button" type="submit" disabled={!input.find || !!busy}>
                {busy === 'preview' && <Spinner />} Preview
              </button>
            </div>
          </fieldset>
        </form>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {result && <p role="status">{result}</p>}
        {plan && (
          <>
            <small role="status">
              {plan.rows.length
                ? 'Scanned ' + plan.scanned + (plan.scanned === 1 ? ' file.' : ' files.')
                : 'No changes in the scanned files.'}
              {plan.skipped > 0 && ' Skipped ' + plan.skipped + ' unsupported or oversized entries.'}
              {plan.limited && ' Preview limit reached. Narrow your search to include other files.'}
            </small>
            {plan.rows.length > 0 && (
              <>
                <div className="row replaceSelection">
                  <label className="grow">
                    <input
                      type="checkbox"
                      checked={selected.length === plan.rows.length}
                      ref={(el) => {
                        if (el) el.indeterminate = !!selected.length && selected.length < plan.rows.length
                      }}
                      onChange={(e) => select(e.target.checked ? plan.rows.map((row) => row.path) : [])}
                      disabled={!!busy}
                    />
                    All {plan.rows.length} {plan.rows.length === 1 ? 'file' : 'files'}
                  </label>
                  <small>
                    {count} selected {count === 1 ? 'match' : 'matches'}
                  </small>
                  <button
                    className="button primary"
                    onClick={() => act('apply')}
                    disabled={!count || !!busy}
                  >
                    Review changes
                  </button>
                </div>
                <ul className="scroll">
                  {plan.rows.map((row) => (
                    <FileMatches
                      key={row.path}
                      row={row}
                      replacement={input.replace}
                      busy={!!busy}
                      checked={selected.includes(row.path)}
                      toggle={() =>
                        select(
                          selected.includes(row.path)
                            ? selected.filter((p) => p !== row.path)
                            : [...selected, row.path]
                        )
                      }
                      openFile={openFile}
                    />
                  ))}
                </ul>
              </>
            )}
          </>
        )}
        <small>
          Single-line text in UTF-8 files up to 512 KB. Hidden, linked and generated files are skipped.
          Preview up to 250 changes in 24 files. Undo keeps the last batch in each of 12 recent projects
          until you quit.
        </small>
      </div>
    </Modal>
  )
}
