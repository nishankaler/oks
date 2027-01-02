import { tagLabel } from './plugin-label.mjs'
import { previewMarkup } from './file-editor'
import { Paperclip, Link2, Eye } from 'lucide-react'
import { markdownProseDirection } from '../main/shared/textDirection.mjs'
import { useState, useRef } from 'react'
import {
  ArrowUp,
  ArrowDown,
  CornerUpRight,
  Check,
  Circle,
  CircleDot,
  ListChecks,
  Pencil,
  X,
  Clipboard,
  GitFork,
  Undo2,
  RotateCcw,
} from 'lucide-react'
import { call, Icon, Modal } from './ui'

const messageTagKey = (tag) => tag.kind + '\0' + tag.id

function messageText(text, tags, mentions, renderTagIcon) {
  const mentioned = new Set(mentions.map(messageTagKey))
  const word = /[\p{L}\p{N}_]/u
  const matches = []
  for (const tag of tags) {
    if (!mentioned.has(messageTagKey(tag))) continue
    const token = '@' + (tag.name || tag.id)
    for (
      let start = text.indexOf(token);
      start !== -1;
      start = text.indexOf(token, start + token.length)
    ) {
      const before = text[start - 1]
      const after = text[start + token.length]
      if ((before && word.test(before)) || (after && word.test(after))) continue
      matches.push({ start, end: start + token.length, tag })
    }
  }
  matches.sort((a, b) => a.start - b.start || b.end - a.end)
  const parts = []
  const inlineTags = new Set()
  let end = 0
  for (const match of matches) {
    if (match.start < end) continue
    if (match.start > end) parts.push(text.slice(end, match.start))
    parts.push(
      <span className="messageMention" key={messageTagKey(match.tag) + ':' + match.start}>
        {renderTagIcon?.(match.tag)}
        {tagLabel(match.tag) || match.tag.id}
      </span>
    )
    end = match.end
    inlineTags.add(messageTagKey(match.tag))
  }
  if (end < text.length) parts.push(text.slice(end))
  return { parts: parts.length ? parts : text, inlineTags }
}

export function Tasks({ entries }) {
  const done = entries.filter((t) => t.status === 'completed').length
  return (
    <details className="action tasks" open={done !== entries.length}>
      <summary>
        <ListChecks />
        Tasks · {done} of {entries.length}
      </summary>
      {entries.map(({ content, status }, i) => (
        <div className={'row task ' + status} key={i}>
          {status === 'completed' ? <Check /> : status === 'in_progress' ? <CircleDot /> : <Circle />}
          {content}
        </div>
      ))}
    </details>
  )
}
export function Question({ request, resolve }) {
  const { form, reason } = request.p
  const fields = Object.entries(form.properties)
  const [attachments, attach] = useState([])
  const [reading, busy] = useState(false),
    [error, fail] = useState('')
  async function addFiles(key, list) {
    if (reading) return
    busy(true)
    fail('')
    try {
      const next = [...attachments]
      if (list.length + next.length > 4) throw Error('Choose up to four files.')
      const images = next.map((f) => f.image).filter(Boolean)
      for (const file of list) {
        const name = file.name.slice(-240)
        if (file.type.startsWith('image/')) {
          const image = (await readImages([file], images)).at(-1)
          images.push(image)
          next.push({ key, name, image })
        } else {
          if (file.size > 12000) throw Error('Use text files up to 12 KB.')
          const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
          if (text.includes('\0')) throw Error('Choose a text file or image.')
          next.push({ key, name, text })
        }
      }
      if (next.reduce((n, f) => n + (f.text?.length || 0), 0) > 12000)
        throw Error('Limit text attachments to 12,000 characters total.')
      attach(next)
    } catch (e) {
      fail(e.message)
    } finally {
      busy(false)
    }
  }
  return (
    <form
      className="approval"
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.target)
        const content = Object.fromEntries(
          fields
            .filter(([key]) => data.get(key))
            .map(([key, f]) => [
              key,
              f.type === 'array'
                ? data.getAll(key)
                : f.type === 'boolean'
                  ? data.get(key) === 'true'
                  : data.get(key),
            ])
        )
        if (reading) return
        if (attachments.length) {
          if (
            JSON.stringify({
              ...content,
              attachments: attachments.map(({ key, name, text }) => ({ key, name, text })),
            }).length > 15500
          )
            return fail('Shorten the answer or remove some text attachments.')
          content.attachments = attachments
        }
        resolve(content)
      }}
    >
      <strong>{reason}</strong>
      {fields.map(([key, f]) => {
        const choices = f.oneOf || f.items?.anyOf || f.items?.oneOf || []
        const required = form.required?.includes(key) && !form.properties[key + '_custom']
        return (
          <label key={key}>
            {f.title || key.replaceAll('_', ' ')}
            {f.description && <small>{f.description}</small>}
            {choices.length || f.type === 'boolean' ? (
              <select
                name={key}
                required={required}
                multiple={f.type === 'array'}
                defaultValue={f.type === 'array' ? [] : ''}
              >
                {f.type !== 'array' && <option value="">Choose…</option>}
                {f.type === 'boolean' ? (
                  <>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </>
                ) : (
                  choices.map((c, i) => (
                    <option key={i} value={c.const}>
                      {c.title || c.const}
                    </option>
                  ))
                )}
              </select>
            ) : (
              <span className="answerField">
                <span className="row">
                  <input
                    className="grow"
                    name={key}
                    required={required && !attachments.some((f) => f.key === key)}
                    maxLength={4000}
                    autoComplete="off"
                    onPaste={(e) => {
                      if (e.clipboardData.files.length) {
                        e.preventDefault()
                        addFiles(key, Array.from(e.clipboardData.files))
                      }
                    }}
                  />
                  <input
                    type="file"
                    hidden
                    multiple
                    accept="text/*,.json,.md,.csv,.ts,.js,.py,image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      addFiles(key, Array.from(e.target.files))
                      e.target.value = ''
                    }}
                  />
                  <button
                    className="icon"
                    type="button"
                    title="Attach answer files"
                    disabled={reading}
                    onClick={(e) => {
                      e.preventDefault()
                      e.currentTarget.previousElementSibling.click()
                    }}
                  >
                    <Paperclip />
                  </button>
                </span>
                {attachments
                  .filter((f) => f.key === key)
                  .map((f, i) => (
                    <button
                      key={i}
                      className="row"
                      type="button"
                      disabled={reading}
                      onClick={() => attach(attachments.filter((other) => other !== f))}
                    >
                      {f.name}
                      <X />
                    </button>
                  ))}
              </span>
            )}
          </label>
        )
      })}
      {error && <small className="error">{error}</small>}
      <small>Your reply and attached files go to the model. Keep passwords and keys private.</small>
      <div className="row">
        <button type="button" className="button" onClick={() => resolve(false)}>
          Skip
        </button>
        <button className="button primary" disabled={reading}>
          {reading ? 'Reading…' : 'Reply'}
        </button>
      </div>
    </form>
  )
}
export function UserMessage({
  item,
  renderTagIcon,
  command,
  reuse,
  allowFork,
  allowUndo = allowFork,
  bot = false,
  botActions,
  group = { first: true, last: true },
}) {
  const tags = item.tags || []
  const mentions = item.mentions || []
  const text = item.text || ''
  const rendered = messageText(text, tags, mentions, renderTagIcon)
  const trailingTags = tags.filter((tag) => !rendered.inlineTags.has(messageTagKey(tag)))
  return (
    <div
      className={
        bot
          ? 'userBlock botUserMessage ' +
            (group.first ? 'messageGroupStart' : 'messageGroupContinue') +
            (group.last ? ' messageGroupEnd' : '')
          : 'userBlock'
      }
      data-message={item.id}
      data-group-last={bot ? group.last : undefined}
    >
      <div
        className={bot ? 'userMsg botUserBubble' : 'userMsg'}
        dir={markdownProseDirection(item.text)}
        tabIndex={bot ? 0 : undefined}
      >
        {!!item.images?.length && (
          <div className="row imageStrip">
            {item.images.map((img, i) => (
              <img key={i} alt={'Attachment ' + (i + 1)} src={imageUrl(img)} />
            ))}
          </div>
        )}
        {item.steer && <small>Steering</small>}
        {rendered.parts}
        {!!trailingTags.length && (
          <span className="messageMentions">
            {trailingTags.map((tag) => (
              <span className="messageMention" key={tag.kind + tag.id}>
                {renderTagIcon?.(tag)}
                {tagLabel(tag) || tag.id}
              </span>
            ))}
          </span>
        )}
        {!!item.refs?.length && <small>{item.refs.join(' · ')}</small>}
      </div>
      {bot ? (
        botActions
      ) : (
        <div className="row messageControls">
          <Icon title="Copy prompt" onClick={() => navigator.clipboard.writeText(item.text)}>
            <Clipboard />
          </Icon>
          <Icon title="Copy prompt link" onClick={() => command('copy-prompt-link', item.text)}>
            <Link2 />
          </Icon>
          <Icon title="Reuse prompt" onClick={() => reuse(item)}>
            <RotateCcw />
          </Icon>
          {allowUndo && !item.steer && (
            <Icon title="Undo from this prompt" onClick={() => command('undo', item.id)}>
              <Undo2 />
            </Icon>
          )}
          {allowFork && (
            <Icon title="Fork after this turn" onClick={() => command('fork', item.id)}>
              <GitFork />
            </Icon>
          )}
        </div>
      )}
    </div>
  )
}
export function Pending({ id, session, restore, notice, hasDraft }) {
  const change = async (key, action) => {
    if (action === 'edit' && hasDraft)
      return notice('Clear your current draft before editing a queued message.')
    try {
      const item = await call('queued', id, key, action)
      if (item) restore(item)
    } catch (e) {
      notice(e.message, true)
    }
  }
  if (!session.queue?.length) return null
  return (
    <div className="queue">
      <div className="row">
        <small className="grow">
          {session.paused ? 'Queue paused' : 'Queued'} · {session.queue.length}
        </small>
        <button className="link" onClick={() => change(null, session.paused ? 'resume' : 'pause')}>
          {session.paused ? 'Resume' : 'Pause'}
        </button>
      </div>
      {session.queue.map((row, i) => (
        <div key={row.key} className="row">
          <span className="grow">{row.text}</span>
          {session.busy && row.canSteer && (
            <button
              type="button"
              className="queueSteer"
              title="Steer current reply with this message"
              onClick={() => change(row.key, 'steer')}
            >
              <CornerUpRight /> Steer
            </button>
          )}
          {session.queue.length > 1 && (
            <>
              <Icon title="Move message up" disabled={i === 0} onClick={() => change(row.key, 'up')}>
                <ArrowUp />
              </Icon>
              <Icon
                title="Move message down"
                disabled={i === session.queue.length - 1}
                onClick={() => change(row.key, 'down')}
              >
                <ArrowDown />
              </Icon>
            </>
          )}
          <Icon title="Edit queued message" onClick={() => change(row.key, 'edit')}>
            <Pencil />
          </Icon>
          <Icon title="Remove queued message" onClick={() => change(row.key, 'remove')}>
            <X />
          </Icon>
        </div>
      ))}
    </div>
  )
}
export function TemplateDialog({ row, project, insert, close }) {
  const [error, setError] = useState('')
  return (
    <Modal title={'/' + row.name} close={close}>
      <small>{row.id}</small>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            insert(await call('template', project, row.id, e.target.elements.args.value))
            close()
          } catch (e) {
            setError(e.message)
          }
        }}
      >
        <label>
          Arguments
          <input autoFocus name="args" placeholder="Optional · quote multiword arguments" />
        </label>
        <p>Check the expanded prompt in the composer before sending it.</p>
        {error && <p className="error">{error}</p>}
        <div className="row footer">
          <button className="button primary">Insert prompt</button>
        </div>
      </form>
    </Modal>
  )
}
export function imageUrl({ data, mimeType }) {
  return 'data:' + mimeType + ';base64,' + data
}
export async function readImages(files, current) {
  const input = Array.from(files)
  if (
    current.length + input.length > 4 ||
    current.reduce((sum, f) => sum + f.data.length * 0.75, 0) + input.reduce((sum, f) => sum + f.size, 0) >
      6 * 1024 * 1024
  )
    throw Error('Choose up to four images, 6 MB combined.')
  const next = await Promise.all(
    input.map(
      (file) =>
        new Promise((resolve, reject) => {
          if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
            return reject(Error('Use PNG, JPEG or WebP images.'))
          const reader = new FileReader()
          reader.onerror = () => reject(Error('Could not read the image.'))
          reader.onload = () => resolve({ data: reader.result.split(',')[1], mimeType: file.type })
          reader.readAsDataURL(file)
        })
    )
  )
  return [...current, ...next]
}
export function CodeBlock({ children }) {
  const ref = useRef()
  const [copied, set] = useState(false)
  return (
    <div className="codeBlock">
      <pre ref={ref}>{children}</pre>
      {/\blanguage-(html|svg|htm)\b/i.test(children?.props?.className) && (
        <button
          className="button staticPreview"
          title="Static preview · Scripts and network disabled"
          onClick={() => previewMarkup(ref.current.textContent)}
        >
          <Eye />
        </button>
      )}
      <Icon
        title="Copy code"
        onClick={async () => {
          await navigator.clipboard.writeText(ref.current.innerText)
          set(true)
          setTimeout(() => set(false), 1600)
        }}
      >
        {copied ? <Check /> : <Clipboard />}
      </Icon>
    </div>
  )
}
