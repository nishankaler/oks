import { useMemo, useState } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Icon, call } from './ui'
import './studio-guide.css'

export function StudioGuide({ source }) {
  const topics = useMemo(
    () =>
      source
        .trim()
        .split(/\n(?=##? )/)
        .map((text, index) => {
          const [header, ...lines] = text.split('\n')
          return {
            title: header.replace(/^#+ /, ''),
            index,
            body: lines.join('\n'),
            search: text.toLowerCase(),
          }
        }),
    [source]
  )
  const [query, search] = useState('')
  const [id, choose] = useState(0)
  const matches = topics.filter((t) => t.search.includes(query.trim().toLowerCase()))
  const topic = matches.find((t) => t.index === id) || matches[0]
  const position = matches.indexOf(topic)
  function link({ href, children }) {
    const target =
      href === 'README.md'
        ? topics[0]
        : href === 'IDE-FEATURES.md'
          ? topics.find((t) => t.title.startsWith('Working with chat,'))
          : null
    if (target)
      return (
        <button
          className="link"
          onClick={() => {
            search('')
            choose(target.index)
          }}
        >
          {children}
        </button>
      )
    if (!href?.startsWith('https://')) return <span>{children}</span>
    return (
      <button
        className="link"
        title={href}
        onClick={() =>
          call('external', href).catch((e) =>
            window.dispatchEvent(new CustomEvent('notice', { detail: e.message }))
          )
        }
      >
        {children}
      </button>
    )
  }
  return (
    <section className="studioGuide">
      <input
        autoFocus
        aria-label="Search the guide"
        type="search"
        placeholder="Search topics, commands and shortcuts"
        value={query}
        onChange={(e) => {
          search(e.target.value)
          choose(0)
        }}
      />
      {topic ? (
        <>
          <div className="row">
            <Icon
              title="Previous topic"
              disabled={!position}
              onClick={() => choose(matches[position - 1].index)}
            >
              <ChevronLeft />
            </Icon>
            <select
              aria-label="Guide topic"
              className="grow"
              value={topic.index}
              onChange={(e) => choose(Number(e.target.value))}
            >
              {matches.map((t) => (
                <option key={t.index} value={t.index}>
                  {t.title}
                </option>
              ))}
            </select>
            <small role="status">
              {position + 1} / {matches.length}
            </small>
            <Icon
              title="Next topic"
              disabled={position === matches.length - 1}
              onClick={() => choose(matches[position + 1].index)}
            >
              <ChevronRight />
            </Icon>
          </div>
          <article className="scroll" tabIndex={0} key={topic.index} aria-label={topic.title}>
            <Markdown remarkPlugins={[gfm]} components={{ a: link, img: () => null }}>
              {topic.body}
            </Markdown>
          </article>
        </>
      ) : (
        <p role="status">No topics match this search. Try a command such as /tasks.</p>
      )}
    </section>
  )
}
