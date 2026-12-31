import { ChevronLeft, Ellipsis, PanelRight, Puzzle, Search } from 'lucide-react'
import { ThemeSwitch } from './appearance'
import { agentIcon } from './agent-art'
import { call, Icon } from './ui'

function menu(event, kind, id) {
  const bounds = event.currentTarget.getBoundingClientRect()
  call('openBot', 'menu', bounds.left, bounds.bottom + 3, kind, id)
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
