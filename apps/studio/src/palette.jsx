import { tagLabel } from './plugin-label.mjs'
import { modelSummary } from './model-specs'
import { PluginIcon } from './plugin-icon'
import { useEffect, useState, useRef } from 'react'
import {
  Command,
  Blocks,
  FileText,
  Folder,
  Globe,
  Monitor,
  Terminal,
  BookOpen,
  AtSign,
  MessageSquare,
  Cpu,
  GitPullRequest,
} from 'lucide-react'
import { call, useLoad, Spinner } from './ui'
import { rank, builtins } from './palette.mjs'
import { AppIcon } from './app-icon'
import { appNames, linkedApp, links, browserApps, publicApp, publicTools } from '../main/shared/apps.cjs'
import { useConnections } from './services'
const icons = {
  chat: MessageSquare,
  model: Cpu,
  github: GitPullRequest,
  fetch: GitPullRequest,
  template: Command,
  plugin: Blocks,
  skill: BookOpen,
  command: Command,
  file: FileText,
  folder: Folder,
  prompt: MessageSquare,
}
export function Palette({
  match,
  project,
  noFolder,
  choose,
  onClose,
  commands,
  textarea,
  chats = [],
  models = [],
}) {
  const [index, set] = useState(0)
  const container = useRef()
  const { char, query } = match
  const [fetchGitHub, request] = useState(false)
  const github = useLoad(async () => {
    if (noFolder || char !== '#' || !fetchGitHub) return []
    const [prs, issues] = await Promise.all(
      ['pulls', 'issues'].map((kind) => call('sourceControl', project, kind))
    )
    return [...prs, ...issues].map((row) => ({
      kind: 'github',
      id: row.number,
      name: '#' + row.number + ' ' + row.title,
      url: row.url,
      description: row.headRefName ? 'Pull request' : 'Issue',
    }))
  }, [char, project, fetchGitHub])
  function select(row) {
    if (row.kind === 'fetch') request(true)
    else choose(row)
  }
  const plugins = useLoad(() => call('plugins', false), [project])
  const services = useConnections(project)
  const skills = useLoad(() => call('skills', project), [project])
  const templates = useLoad(() => (noFolder ? [] : call('templates', project)), [project])
  const prompts = useLoad(() => call('prompts'))
  const files = useLoad(
    () => (!noFolder && char === '@' ? call('findFiles', project, query) : []),
    [project, query, char]
  )
  const group = [
    ...(services.data?.rows || [])
      .filter((r) => !r.disabled)
      .map((r) => ({
        kind: 'connection',
        id: r.id,
        name: r.name,
        provider: r.provider,
        description: r.tools.length + ' tools',
      })),
    ...(char === '@'
      ? (services.data && query ? appNames : Object.keys(services.data?.providers || {}))
          .filter((name) => !query || name.toLowerCase().includes(query.toLowerCase()))
          .filter((name) => !services.data.rows.some((r) => linkedApp(r, name)))
          .map((name) => ({
            kind: 'app',
            id: name,
            provider: name,
            name,
            description: !links[name]
              ? 'Review setup'
              : Object.hasOwn(publicTools, name)
                ? 'Connect without sign-in'
                : browserApps[name]
                  ? 'Connect in Chrome'
                  : 'Connect in your browser',
          }))
      : []),
    ...(char === '@' && query && services.data
      ? services.data.rows
          .filter((row) => !row.disabled && !row.connected && !publicApp(row))
          .map((saved) => ({
            kind: 'app',
            id: 'saved:' + saved.id,
            name: saved.name,
            provider: saved.provider,
            saved,
            description: 'Reconnect saved service',
          }))
      : []),
    ...(char === '@' && query && services.data
      ? services.data.accountApps
          .filter((row) => !row.connected && (row.available || row.canInstall))
          .map((account) => ({
            kind: 'app',
            id: 'chatgpt:' + account.id,
            name: account.name,
            account,
            description: 'Connect through ChatGPT',
          }))
      : []),
    ...(plugins.data || []).map((p) => ({
      kind: 'plugin',
      id: p.id,
      name: p.category === 'Command' && char === '/' ? '/' + p.id.slice(3) + ' · ' + p.name : p.name,
      provider: p.provider,
      category: p.category,
      description: p.provider
        ? 'Also select @' + p.provider + ' · ' + p.summary
        : p.pack
          ? p.source + ' · ' + p.summary
          : p.summary,
    })),
  ]
  const refs = (files.data || []).map((f) => ({
    kind: f.dir ? 'folder' : 'file',
    id: f.path,
    name: f.name,
    description: f.path,
  }))
  const extras = [
    ...(skills.data || []),
    ...(prompts.data || []).map((name) => ({
      kind: 'prompt',
      id: name,
      name: 'prompts:' + name,
      description: 'Insert a saved prompt',
    })),
  ]
  const rows =
    char === '#' && !noFolder && !fetchGitHub
      ? [{ kind: 'fetch', name: 'Find on GitHub', description: 'Tab to load pull requests and issues' }]
      : rank(
          char === '#'
            ? github.data || []
            : char === '$'
              ? [
                  ...(skills.data || []),
                  ...group.filter((p) => p.kind === 'plugin' && p.category !== 'Command'),
                ]
              : char === '@'
                ? [
                    ...builtins,
                    ...refs.slice(0, 6),
                    ...group,
                    ...extras,
                    ...models.map((m) => ({
                      kind: 'model',
                      id: m.id,
                      name: m.label,
                      description: 'Switch model · ' + m.keyLabel + ' · ' + modelSummary(m),
                    })),
                    ...chats.map((c) => ({
                      kind: 'chat',
                      id: c.id,
                      name: c.title,
                      description: 'Quote the latest exchange',
                    })),
                    ...refs.slice(6),
                  ]
                : [...commands, ...(templates.data || []), ...extras, ...group],
          query
        )
  const loading =
    char === '#' ? github.loading : [plugins, skills, files, services, prompts].some((s) => s.loading)
  const selected = Math.min(index, rows.length - 1)
  useEffect(() => {
    if (char !== '#') request(false)
  }, [char])
  useEffect(() => {
    set(0)
  }, [char, query])
  useEffect(() => {
    container.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  useEffect(() => {
    const input = textarea.current
    function keyboard(e) {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
        return
      }
      if (!rows.length) return
      if (['PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) {
        e.preventDefault()
        set(
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? rows.length - 1
              : Math.min(rows.length - 1, Math.max(0, selected + (e.key === 'PageUp' ? -6 : 6)))
        )
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        set((selected + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
      } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
        if (rows[selected]?.kind === 'fetch' && e.key === 'Enter') return
        e.preventDefault()
        select(rows[selected])
      }
    }
    input.addEventListener('keydown', keyboard)
    return () => input.removeEventListener('keydown', keyboard)
  })
  return (
    <div className="palette" onMouseDown={(e) => e.preventDefault()}>
      <div className="row paletteHead">
        {char === '@' ? <AtSign /> : <Terminal />}
        <strong className="grow">
          {match.global
            ? query || 'Type to filter commands…'
            : char === '#'
              ? 'GitHub references'
              : char === '@'
                ? 'Add context'
                : char === '$'
                  ? 'Skills'
                  : 'Commands and skills'}
        </strong>
        {loading && <Spinner />}
        <small>↑ ↓ &nbsp; Select &nbsp; ↵ &nbsp; Esc</small>
      </div>
      <div ref={container} className="paletteRows scroll" role="listbox" id="choices">
        {rows.map((r, i) => {
          const Glyph = r.kind === 'builtin' ? (r.id === 'browser' ? Globe : Monitor) : icons[r.kind]
          return (
            <button
              type="button"
              role="option"
              aria-selected={selected === i}
              className="row"
              key={r.kind + r.id}
              onMouseMove={() => set(i)}
              onClick={() => select(r)}
            >
              {r.kind === 'plugin' || r.kind === 'skill' ? (
                <PluginIcon plugin={r} />
              ) : r.kind === 'connection' || r.kind === 'app' || r.provider ? (
                <AppIcon app={r} />
              ) : (
                <Glyph />
              )}
              <strong>
                {['command', 'prompt', 'template'].includes(r.kind) ? '/' : ''}
                {tagLabel(r)}
              </strong>
              <small className="grow">{r.description}</small>
              <small>{r.kind}</small>
            </button>
          )
        })}
        {!rows.length && (
          <small className="empty">
            {loading ? 'Searching…' : github.error || 'No matches. Press Esc to keep typing.'}
          </small>
        )}
      </div>
    </div>
  )
}
