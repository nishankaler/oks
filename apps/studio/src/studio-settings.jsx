import { useLayoutEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { call, Icon, useLoad } from './ui'
import { SwitchRow } from './studio'

export function Choice({ prefs, set, name, label, hint, choices }) {
  return (
    <label className="row entry">
      <span className="grow">
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
      <select
        aria-label={label}
        value={prefs[name] ?? Object.keys(choices)[0]}
        onChange={(e) => set({ ...prefs, [name]: e.target.value })}
      >
        {Object.entries(choices).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  )
}

export function EngineSettings({ prefs, set }) {
  const engine = useLoad(() => call('engineStatus'))
  const data = engine.data
  return (
    <>
      <h3>Coding engine</h3>
      <div className="row entry">
        <span className="grow">
          <strong>OpenCode {data?.version}</strong>
          <small>
            {engine.error ||
              data?.error ||
              (data
                ? data.source +
                  ' · ' +
                  (data.active
                    ? data.active + ' active'
                    : data.running
                      ? 'Ready'
                      : 'Starts when you type a message')
                : 'Checking…')}
          </small>
        </span>
        <Icon title="Refresh engine status" onClick={engine.refresh}>
          <RefreshCw />
        </Icon>
      </div>
      <Choice
        {...{ prefs, set }}
        label="New chat permissions"
        name="permissions"
        hint="To enable Full Access in a chat, hold the option or press and hold Enter for 1.5 seconds."
        choices={{ edit: 'Default permissions', read: 'Read only' }}
      />
      <h3>Composer</h3>
      <Choice
        {...{ prefs, set }}
        label="Send messages with"
        name="sendKey"
        hint="Shift + Enter always inserts a new line."
        choices={{ enter: 'Enter', multiline: '⌘ Enter for multiple lines', command: '⌘ Enter' }}
      />
      <Choice
        {...{ prefs, set }}
        label="Follow-up messages"
        name="followUp"
        hint="Applies to text sent while a reply is running. Attachments stay queued."
        choices={{ queue: 'Queue for later', steer: 'Steer current reply' }}
      />
    </>
  )
}

export function Personalization({ prefs, set, notice }) {
  const saved = useLoad(() => call('personalInstructions'))
  const [draft, edit] = useState()
  const [saving, save] = useState(false)
  async function submit() {
    save(true)
    try {
      await call('saveInstructions', draft)
      saved.refresh()
      edit(undefined)
      notice('Personal instructions saved.')
    } catch (error) {
      notice(error.message)
    } finally {
      save(false)
    }
  }
  return (
    <>
      <h3>Personal instructions</h3>
      <p className="sub">
        Studio adds these instructions to every new request. Project instructions still apply. Leave out
        secrets.
      </p>
      <textarea
        className="studioInstructions"
        aria-label="Personal instructions"
        placeholder="For example, explain changes briefly and use the repository’s package manager."
        maxLength={12000}
        value={draft ?? saved.data ?? ''}
        disabled={saving || saved.loading || !!saved.error}
        onChange={(e) => edit(e.target.value)}
      />
      <div className="row">
        <small className="grow">{saved.error || 'Saved on this Mac in Personal/AGENTS.md'}</small>
        <button className="button" disabled={draft === undefined || saving} onClick={() => edit(undefined)}>
          Discard
        </button>
        <button
          className="button primary"
          disabled={draft === undefined || draft === saved.data || saving}
          onClick={submit}
        >
          Save
        </button>
      </div>
      <h3>Memory</h3>
      <SwitchRow
        label="Use earlier messages in new chats"
        checked={!prefs.memoryOff}
        description="Include prior messages from the same conversation. You can change this with /memory in a chat."
        change={(enabled) => set({ ...prefs, memoryOff: !enabled })}
      />
    </>
  )
}

export function BrowserSettings({ prefs, set }) {
  const [draft, edit] = useState(prefs.blockedSites || '')
  const hosts = draft
    .trim()
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
  const valid = hosts.every((host) => /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host))
  return (
    <>
      <h3>Built-in browser</h3>
      <Choice
        {...{ prefs, set }}
        label="Browser control"
        name="browsing"
        hint="Applies when you select Web browser or Computer use in a chat."
        choices={{ review: 'Follow chat permissions', local: 'Local sites only', off: 'Off' }}
      />
      <h3>Blocked addresses</h3>
      <p className="sub">
        Block direct browser actions on these domains and their subdomains. This doesn’t filter network
        traffic, redirects, shell commands or separate app connections.
      </p>
      <textarea
        className="studioInstructions"
        aria-label="Blocked browser sites"
        placeholder={'example.com\ninternal.example.org'}
        value={draft}
        onChange={(e) => edit(e.target.value)}
        maxLength={4000}
      />
      <div className="row">
        <small className="grow">
          {valid ? 'One hostname per line' : 'Enter hostnames without a protocol, port or path.'}
        </small>
        <button
          className="button primary"
          disabled={!valid || draft === (prefs.blockedSites || '')}
          onClick={() => {
            const blockedSites = [...new Set(hosts)].join('\n')
            edit(blockedSites)
            set({ ...prefs, blockedSites })
          }}
        >
          Save
        </button>
      </div>
    </>
  )
}

const fonts = {
  system: '-apple-system, BlinkMacSystemFont, sans-serif',
  rounded: 'ui-rounded, sans-serif',
  inter: 'Inter, Helvetica Neue, sans-serif',
  mono: 'ui-monospace, Menlo, monospace',
  menlo: 'Menlo, monospace',
  courier: 'Courier, monospace',
}

export function useWorkspaceStyle(prefs) {
  useLayoutEffect(() => {
    const root = document.documentElement
    const style = root.style
    style.setProperty('--studio-code-font', fonts[prefs.codeFont] || fonts.mono)
    style.setProperty('--studio-code-size', (Number(prefs.codeSize) || 13) + 'px')
    style.setProperty('--studio-accent', prefs.accent || '#3284f7')
    style.fontFamily = fonts[prefs.uiFont] || fonts.system
    style.zoom = (Number(prefs.uiSize) || 14) / 14
    root.dataset.pointer = String(!prefs.noPointer)
  }, [prefs.uiFont, prefs.codeFont, prefs.codeSize, prefs.uiSize, prefs.accent, prefs.noPointer])
}

export function Typography({ prefs, set }) {
  return (
    <>
      <label className="row entry">
        <span className="grow">Accent color</span>
        <input
          type="color"
          aria-label="Accent color"
          value={prefs.accent || '#3284f7'}
          onChange={(e) => set({ ...prefs, accent: e.target.value })}
        />
      </label>
      <h3>Workspace text</h3>
      <Choice
        {...{ prefs, set }}
        label="Interface font"
        name="uiFont"
        choices={{ system: 'System', rounded: 'Rounded', inter: 'Helvetica / Inter', mono: 'Monospace' }}
      />
      <Choice
        {...{ prefs, set }}
        label="Code font"
        name="codeFont"
        choices={{ mono: 'System monospace', menlo: 'Menlo', courier: 'Courier' }}
      />
      {['uiSize', 'codeSize'].map((id, i) => (
        <label className="row entry" key={id}>
          <span className="grow">{i ? 'Code size' : 'Interface size'}</span>
          <input
            type="range"
            min="12"
            max={i ? 17 : 16}
            value={prefs[id] || (i ? 13 : 14)}
            onChange={(e) => set({ ...prefs, [id]: Number(e.target.value) })}
          />
          <span>{prefs[id] || (i ? 13 : 14)} px</span>
        </label>
      ))}
      <SwitchRow
        label="Pointer cursors"
        checked={!prefs.noPointer}
        change={(value) => set({ ...prefs, noPointer: !value })}
      />
    </>
  )
}
