import { useEffect, useState } from 'react'
import { Bot, ChevronLeft, ChevronRight, Ellipsis, Hash, PanelRight, Plus, Puzzle, Search } from 'lucide-react'
import { ThemeSwitch } from './appearance'
import { agentIcon, agentPaths } from './agent-art'
import { call, Icon } from './ui'

function SidebarFace({ item }) {
  if (!item.portrait) return <span className="agentInitial">{Array.from(item.name)[0]}</span>
  const paths = agentPaths(item.portrait)
  return (
    <svg
      className="agentOutline"
      viewBox="-1 -1 50 50"
      fill="none"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={paths.shell} />
      <path d={paths.eyes} strokeWidth="4.3" />
    </svg>
  )
}

function menu(event, kind, id) {
  const bounds = event.currentTarget.getBoundingClientRect()
  call('openBot', 'menu', bounds.left, bounds.bottom + 3, kind, id)
}

export function AgentSection({ active, go, open }) {
  const [expanded, expand] = useState(false)
  const [list, setList] = useState()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!expanded) return
    const stop = window.studio.listen((event) => {
      if (event.method === 'openbot/agents') setList(event.params)
    })
    call('openBot', 'list').then(setList, (error) => setError(error.message))
    return stop
  }, [expanded])
  const nav = active || list
  return (
    <section className="agentSection">
      <div className="row sideTitle">
        <button
          className="row grow agentsToggle"
          aria-expanded={expanded}
          aria-controls={expanded ? 'agent-items' : undefined}
          onClick={() => expand(!expanded)}
        >
          Classic agents
          <ChevronRight />
        </button>
        {expanded && nav?.agents?.length > 0 && (
          <Icon title="New agent" onClick={() => go('new')}>
            <Plus />
          </Icon>
        )}
      </div>
      {expanded && (
        <div id="agent-items" className="agentList scroll">
          {error ? (
            <small role="alert">{error}</small>
          ) : nav?.agents ? (
            <AgentList nav={nav} active={!!active} go={go} />
          ) : !nav || active ? (
            <small role="status">Loading agents…</small>
          ) : (
            <button className="addProject" onClick={open}>
              <Bot /> Open Agents
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function AgentList({ nav, active, go }) {
  return (
    <>
      {!nav.agents.length && (
        <button className="addProject" onClick={() => go('new')}>
          <Plus /> New agent
        </button>
      )}
      {['agent', 'channel'].map((kind) => {
        const agent = kind === 'agent'
        const items = agent ? nav.agents : nav.channels
        if (!items.length) return null
        return (
          <section key={kind}>
            {!agent && (
              <div className="row sideTitle">
                <span className="grow">Channels</span>
                {nav.canChannel && (
                  <Icon title="New channel" onClick={() => go('create-channel')}>
                    <Plus />
                  </Icon>
                )}
              </div>
            )}
            <div className="projects">
              {items.map((item) => {
                const selected = active && !nav.page && nav.selected === item.id
                const waiting = item.state === 'waiting' || item.state === 'limited'
                const working = item.state === 'working'
                return (
                  <div
                    className={'row folder' + (selected ? ' chosen' : '')}
                    key={item.id}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      menu(event, kind, item.id)
                    }}
                  >
                    <button
                      className="grow row agentRow"
                      title={item.name}
                      aria-current={selected ? 'page' : undefined}
                      onClick={() => go(kind, item.id)}
                    >
                      <span className="agentSymbol" aria-hidden="true">
                        {agent ? <SidebarFace item={item} /> : <Hash />}
                      </span>
                      <span className="grow">{item.name}</span>
                      {(waiting || working || item.unread) && (
                        <span
                          className={'agentDot' + (waiting ? ' waiting' : working ? ' working' : '')}
                          aria-label={waiting ? 'Needs attention' : working ? 'Working' : 'Unread'}
                        />
                      )}
                    </button>
                    <Icon
                      title={'Options for ' + item.name}
                      onClick={(event) => menu(event, kind, item.id)}
                    >
                      <Ellipsis />
                    </Icon>
                  </div>
                )
              })}
            </div>
          </section>
        )
      })}
    </>
  )
}

export function AgentBar({ workspace, go, back, sidebar, small, appearance, connect, plugins }) {
  const nav = workspace.nav
  const ready = workspace.state === 'open' && !!nav.tools
  const current =
    !nav.page &&
    !nav.setup &&
    (nav.agents?.find((item) => item.id === nav.selected) ||
      nav.channels?.find((item) => item.id === nav.selected))
  const panel = current && typeof nav.panel === 'boolean'
  const previous = nav.page ? 'home' : nav.cancel ? 'cancel' : null
  return (
    <header className={'row openBotBar' + (sidebar || nav.ownSidebar ? ' noSide' : '')}>
      {sidebar}
      <Icon
        title={previous ? 'Back to agents' : 'Back to chat (⌥⌘O)'}
        onClick={() => (previous ? go(previous) : back())}
      >
        <ChevronLeft />
      </Icon>
      {current?.portrait && (
        <img className="agentPortrait" alt="" src={agentIcon(current.portrait)} draggable={false} />
      )}
      {panel ? (
        <button className="agentTitle" title="Conversation settings" onClick={() => go('details')}>
          <b>{current.name}</b>
        </button>
      ) : (
        <b>{nav.page || current?.name || 'Agents'}</b>
      )}
      <span className="grow" />
      {ready && !workspace.count && (
        <button className="openFinder" onClick={connect}>
          Connect OpenKey
        </button>
      )}
      {!small && <ThemeSwitch compact appearance={appearance} />}
      {(sidebar || nav.ownSidebar) && (
        <Icon title="Search agents" disabled={!ready} onClick={() => go('search')}>
          <Search />
        </Icon>
      )}
      {panel && (
        <Icon
          title={nav.panel ? 'Close side panel' : 'Open side panel'}
          active={nav.panel}
          onClick={() => go('panel')}
        >
          <PanelRight />
        </Icon>
      )}
      <Icon title="Studio plugins and connections" onClick={plugins}>
        <Puzzle />
      </Icon>
      <Icon title="Agent tools" disabled={!ready} onClick={(event) => menu(event)}>
        <Ellipsis />
      </Icon>
    </header>
  )
}
