import { useState } from 'react'
import { Modal } from './ui'
import { addTextFiles } from './text-files.mjs'
import './text-files.css'

export function ReviewTextFiles({ files, draft, setDraft, close }) {
  const [selected, check] = useState(files)
  const [error, fail] = useState('')
  function add() {
    try {
      setDraft(
        addTextFiles(
          draft,
          files.filter((f) => selected.includes(f))
        )
      )
      close()
    } catch (e) {
      fail(e.message)
    }
  }
  return (
    <Modal title="Review text files" close={close}>
      <p className="sub">
        Only the names and text you choose will be added to your draft. Check for private information before
        sending it to your model.
      </p>
      <div className="textFiles scroll">
        {files.map((file, i) => (
          <article key={i}>
            <label className="row">
              <input
                type="checkbox"
                checked={selected.includes(file)}
                onChange={(e) => {
                  check(e.target.checked ? [...selected, file] : selected.filter((f) => f !== file))
                  fail('')
                }}
              />
              <strong className="grow">{file.name}</strong>
              <small>{file.body.length.toLocaleString()} characters</small>
            </label>
            <pre className="scroll" tabIndex={0}>
              {file.body}
            </pre>
          </article>
        ))}
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="row footer">
        <small className="grow">{selected.length} selected</small>
        <button className="button" onClick={close}>
          Cancel
        </button>
        <button className="button primary" disabled={!selected.length} onClick={add}>
          Add to draft
        </button>
      </div>
    </Modal>
  )
}
