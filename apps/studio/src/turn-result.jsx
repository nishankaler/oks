import { FilePenLine, Globe, Undo2 } from 'lucide-react'
import { localAddress } from './preview-url.mjs'
import './turn-result.css'

export function PreviewResult({ preview }) {
  const url = localAddress(preview.url)
  if (!url) return null
  return (
    <button
      type="button"
      className="turnPreview"
      title={'Open ' + url}
      onClick={() => window.dispatchEvent(new CustomEvent('studio:preview', { detail: url }))}
    >
      {preview.image ? <img src={preview.image} alt="" /> : <Globe />}
      <span>
        <strong>Opened preview{preview.title && ' · ' + preview.title}</strong>
        <small>
          <Globe /> In-app browser
        </small>
      </span>
    </button>
  )
}

function Counts({ added, removed }) {
  return (
    <span className="turnCounts">
      <span>+{added}</span> <span>−{removed}</span>
    </span>
  )
}

export function EditResult({ edits, command, canUndo }) {
  const { files, prompt, added, removed } = edits
  return (
    <section className="turnEdits" aria-label="Edited files" dir="ltr">
      <div className="turnEditBar">
        <FilePenLine aria-hidden="true" />
        <div>
          <strong>
            Edited {files.length} {files.length === 1 ? 'file' : 'files'}
          </strong>
          <Counts added={added} removed={removed} />
        </div>
        {canUndo && prompt && (
          <button type="button" onClick={() => command('undo', prompt)}>
            Undo <Undo2 />
          </button>
        )}
        <button type="button" onClick={() => command('diff')}>
          View changes
        </button>
      </div>
      <ul>
        {files.map((file) => {
          const split = file.path.lastIndexOf('/') + 1
          return (
            <li key={file.path}>
              <span title={file.path}>
                <span>{file.path.slice(0, split)}</span>
                {file.path.slice(split)}
              </span>
              <Counts {...file} />
            </li>
          )
        })}
      </ul>
    </section>
  )
}
