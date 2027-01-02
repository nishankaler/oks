import { pluginLabel } from './plugin-label.mjs'
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Check } from 'lucide-react'
import { appDetail, connectionStatus, links, publicApp } from '../main/shared/apps.cjs'
import { ConnectorIcon } from './connector-icon'

function sourceName(row, markets) {
  const origin = row.repo
    ? [row.repo, row.location].filter(Boolean).join('/')
    : row.marketIds
        .map((id) => markets.get(id)?.label)
        .filter(Boolean)
        .join(', ') || 'On this Mac'
  return [origin, row.revision?.slice(0, 8) || row.ref || row.version].filter(Boolean).join(' · ')
}

function ConnectionActions({ item, manage, usePlugin, quick, account = false }) {
  return (
    <>
      <button
        className={
          (account ? 'button accountManage' : 'button connectionManage') +
          quick(account ? 'accountManage' : 'manage')
        }
        onClick={() => manage(item.id)}
      >
        Manage
      </button>
      {!item.disabled && (
        <button
          className={
            (account ? 'button primary accountUse' : 'button primary') +
            quick(account ? 'accountUse' : 'use')
          }
          onClick={() => usePlugin({ ...item, kind: 'connection' })}
        >
          Use in chat
        </button>
      )}
    </>
  )
}

export function PluginCard({
  card,
  markets,
  localIcon,
  loadArtwork,
  selecting,
  checked,
  toggle,
  choose,
  select,
  connect,
  link,
  manage,
  usePlugin,
  projectTools,
  run,
  busy,
  services,
}) {
  const {
    listing,
    variants,
    plugin,
    provider,
    tool,
    pack,
    account,
    accountConnection,
    connection,
    changed,
  } = card
  const row = useRef(null)
  const [expanded, expand] = useState(false)
  useEffect(() => {
    if (!listing?.local || localIcon || !loadArtwork) return
    if (typeof IntersectionObserver === 'undefined') {
      loadArtwork(listing.id)
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          loadArtwork(listing.id)
          observer.disconnect()
        }
      },
      { rootMargin: '120px' }
    )
    if (row.current) observer.observe(row.current)
    return () => observer.disconnect()
  }, [listing?.id, listing?.local, localIcon, loadArtwork])
  const original = pack?.name || card.name
  const name = pack ? pluginLabel(pack.name) : card.label
  const origin =
    name !== original && (pack?.source || (listing && sourceName(listing, markets)) || plugin?.source)
  const identity = origin ? name + ' · ' + origin : name
  const reconnect = connection && !connection.disabled && !connection.connected && !publicApp(connection)
  const primary = pack
    ? 'pack'
    : accountConnection && !accountConnection.disabled
      ? 'accountUse'
      : connection && !connection.disabled
        ? reconnect
          ? 'reconnect'
          : 'use'
        : account?.available && !accountConnection
          ? 'accountLink'
          : tool
            ? 'tool'
            : plugin
              ? plugin.installed
                ? 'pluginUse'
                : 'instruction'
              : connection
                ? 'manage'
                : provider
                  ? 'connect'
                  : accountConnection
                    ? 'accountManage'
                    : listing && !listing.reason
                      ? 'inspect'
                      : card.projectTools && projectTools
                        ? 'project'
                        : account?.canInstall
                          ? 'accountLink'
                          : 'details'
  const quick = (action) => (primary === action ? ' quickAction' : '')
  const details =
    pack?.description ||
    tool?.description ||
    plugin?.summary ||
    provider?.preset?.detail ||
    (provider && (!connection || publicApp(connection)) && appDetail(provider.name)) ||
    account?.description ||
    listing?.description
  const alternatives = variants
    .filter((v) => !v.reason)
    .map((v) => ({
      id: v.id,
      label: sourceName(v, markets),
    }))
  const metadata = [
    tool && 'Built in',
    plugin && (plugin.category || 'Instructions'),
    plugin?.category && plugin.source,
    !tool && !plugin && (listing?.category || (provider && 'App')),
    (pack || plugin?.installed) && 'Installed',
    changed && 'Update available',
    listing?.legacy && 'Legacy',
  ].filter(Boolean)
  const item = listing || pack || plugin || account || connection || card
  const status = (row) => connectionStatus(row) + ' · ' + row.tools.length + ' tools'
  return (
    <article
      ref={row}
      className={'marketRow' + (expanded ? ' isOpen' : '')}
      data-plugin={listing?.name || original}
      data-account-id={account?.id}
      data-provider={provider?.name}
      data-connection={connection?.id}
      data-instruction={plugin?.id}
      data-pack={pack?.id}
    >
      <div className="connectorHeading">
        <button
          className="pluginIdentity"
          aria-expanded={expanded}
          aria-label={'Details for ' + identity}
          onClick={() => expand(!expanded)}
          title={identity + (details ? ' · ' + details : '')}
        >
          <ConnectorIcon item={item} localIcon={localIcon} />
          <span className="grow">
            <strong>{name}</strong>
            {origin && <small className="connectorMeta">{origin}</small>}
            <small className="connectorMeta">
              {accountConnection || connection
                ? status(accountConnection || connection)
                : (!card.installed && details) || metadata.join(' · ') || (account ? 'App' : listing?.reason ? 'Setup required' : 'Plugin')}
            </small>
          </span>
          <ChevronDown className="pluginChevron" aria-hidden="true" />
        </button>
        {selecting && listing && !listing.reason && (
          <input
            type="checkbox"
            aria-label={'Select ' + identity}
            checked={checked}
            disabled={busy}
            onChange={(e) => toggle(e.target.checked)}
          />
        )}
      </div>
      <div className="pluginExtra" hidden={!expanded}>
        {details && <p>{details}</p>}
        {plugin?.requires && <p>{plugin.requires}</p>}
        {variants.length > 1 && (
          <label className="variantChoice row">
            Source
            <select
              aria-label={'Source for ' + identity}
              value={listing.id}
              disabled={busy}
              onChange={(e) => choose(e.target.value)}
            >
              {variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {sourceName(v, markets)}
                  {card.saved.has(v.id) ? ' · Installed' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        {listing?.reason && <small className="marketUnavailable">{listing.reason}</small>}
      </div>
      <div className="pluginActions">
        {primary === 'details' && !expanded && (
          <button className="button quickAction" onClick={() => expand(true)}>
            Details
          </button>
        )}
        {account && (
          <div className="row marketRowButtons">
            <small className="grow">
              ChatGPT{accountConnection ? ' · ' + status(accountConnection) : ''}
            </small>
            {accountConnection ? (
              <ConnectionActions item={accountConnection} {...{ manage, usePlugin, quick }} account />
            ) : account.available || account.canInstall ? (
              <button
                className={'button accountLink' + quick('accountLink')}
                disabled={busy}
                onClick={() => link({ name: account.name, account })}
              >
                {account.available ? 'Use account' : 'Connect'}
              </button>
            ) : (
              <small>Unavailable</small>
            )}
          </div>
        )}
        {connection && (
          <div className="row marketRowButtons">
            <small className="grow">{status(connection)}</small>
            {reconnect && (
              <button
                className={'button primary appConnect' + quick('reconnect')}
                disabled={busy}
                onClick={() => link({ name: connection.name, saved: connection })}
              >
                Reconnect
              </button>
            )}
            <ConnectionActions item={connection} {...{ manage, usePlugin, quick }} />
          </div>
        )}
        {(tool || plugin || (provider && !connection) || pack || listing) && (
          <div className="row marketRowButtons">
            {tool && (
              <button className={'button primary' + quick('tool')} onClick={() => usePlugin(tool)}>
                Use in chat
              </button>
            )}
            {plugin && (
              <button
                className={'button instructionDetail' + quick('instruction')}
                onClick={() => select(plugin)}
              >
                {plugin.installed ? 'Manage' : expanded ? 'View instructions' : 'View'}
              </button>
            )}
            {plugin?.installed && (
              <button className={'button primary' + quick('pluginUse')} onClick={() => usePlugin(plugin)}>
                Use in chat
              </button>
            )}
            {pack && (
              <button
                className={'button packManage' + quick('pack')}
                disabled={busy}
                onClick={() => run('installed', pack.id, { localIcon })}
              >
                <Check /> Manage
              </button>
            )}
            {listing && !listing.reason && (
              <button
                className={'button marketInspect' + quick('inspect')}
                title={'Inspect ' + sourceName(listing, markets)}
                disabled={busy}
                onClick={() => run('catalog-inspect', listing.id, { localIcon, alternatives })}
              >
                {changed ? 'Review update' : pack ? 'Compare' : 'Inspect'}
              </button>
            )}
            {card.projectTools && projectTools && (
              <button className={'button' + quick('project')} onClick={projectTools}>
                Project actions
              </button>
            )}
            {provider && !connection && (
              <>
                {links[provider.name] && (
                  <button
                    className="button"
                    onClick={() =>
                      connect({
                        name: services.rows.some((r) => r.name === provider.name)
                          ? provider.name + ' (MCP)'
                          : provider.name,
                        url: provider.url,
                        provider: provider.name,
                        ...(provider.preset?.fields && { preset: provider.name }),
                      })
                    }
                  >
                    {provider.preset?.fields ? 'API key' : 'MCP'}
                  </button>
                )}
                <button
                  className={'button primary appConnect' + quick('connect')}
                  onClick={() =>
                    links[provider.name]
                      ? link({ name: provider.name })
                      : connect({ name: provider.name, preset: provider.name })
                  }
                >
                  {links[provider.name] ? 'Connect' : 'Set up'}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </article>
  )
}
