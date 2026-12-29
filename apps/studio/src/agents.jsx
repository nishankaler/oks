import { Bot, ChevronLeft, Ellipsis, Hash, PanelRight, Plus, Search } from 'lucide-react'
import { ThemeSwitch } from './appearance'
import { call, Icon } from './ui'

function menu(event, kind, id) {
  const bounds = event.currentTarget.getBoundingClientRect()
  call('openBot', 'menu', bounds.left, bounds.bottom + 3, kind, id)
}

export function AgentList({ nav, go }) {
  if (!nav.agents?.length && !nav.channels?.length) return null
  return (
    <div className="agentList scroll">
      {['agent', 'channel'].map((kind) => {
        const agent = kind === 'agent'
        const items = agent ? nav.agents : nav.channels
        if (!agent && !items.length) return null
        return (
          <section key={kind}>
            <div className="row sideTitle">
              <span className="grow">{agent ? 'Your agents' : 'Channels'}</span>
              {(agent || nav.canChannel) && (
                <Icon title={'New ' + kind} onClick={() => go(agent ? 'new' : 'create-channel')}>
                  <Plus />
                </Icon>
              )}
            </div>
            <div className="projects">
              {items.map((item) => {
                const selected = !nav.page && nav.selected === item.id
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
                      {agent ? <Bot /> : <Hash />}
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
    </div>
  )
}

export function AgentBar({ workspace, go, back, sidebar, small, appearance, connect }) {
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
      <Icon title="Agent tools" disabled={!ready} onClick={(event) => menu(event)}>
        <Ellipsis />
      </Icon>
    </header>
  )
}
