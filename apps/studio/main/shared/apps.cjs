// Catalog entries are fixed by Studio. A chat, plugin or model can only supply a name.
const providers = {
  Airtable: 'https://mcp.airtable.com/mcp',
  Asana: 'https://mcp.asana.com/v2/mcp',
  Atlassian: 'https://mcp.atlassian.com/v1/mcp',
  Exa: 'https://mcp.exa.ai/mcp',
  Figma: 'https://mcp.figma.com/mcp',
  Firecrawl: 'https://mcp.firecrawl.dev/v2/mcp',
  GitHub: 'https://api.githubcopilot.com/mcp/',
  Gmail: 'https://gmailmcp.googleapis.com/mcp/v1',
  'Google Calendar': 'https://calendarmcp.googleapis.com/mcp/v1',
  'Google Drive': 'https://drivemcp.googleapis.com/mcp/v1',
  HubSpot: 'https://mcp.hubspot.com',
  Linear: 'https://mcp.linear.app/mcp',
  Notion: 'https://mcp.notion.com/mcp',
  Parallel: 'https://search.parallel.ai/mcp',
  Slack: 'https://mcp.slack.com/mcp',
  Supabase: 'https://mcp.supabase.com/mcp',
  Tavily: 'https://mcp.tavily.com/mcp/',
  TinyFish: 'https://agent.tinyfish.ai/mcp',
  Vercel: 'https://mcp.vercel.com',
  Zoom: 'https://mcp.zoom.us/mcp/productivity/streamable',
}
// Discovery hints only. Verify the live tool list and schemas on first use.
const publicTools = {
  Exa: ['web_search_exa', 'web_fetch_exa'],
  Firecrawl: ['firecrawl_scrape', 'firecrawl_search', 'firecrawl_parse'],
  Parallel: ['web_search', 'web_fetch'],
}
function publicApp(row) {
  return Object.hasOwn(publicTools, row.app) && row.url === providers[row.app]
}
function connectionStatus(row) {
  if (row.disabled) return 'Disabled'
  if (row.connected) return 'Connected'
  return publicApp(row) ? 'Installed' : 'Saved'
}
// Providers without automatic public OAuth registration use a dedicated
// Chrome profile. The explicit MCP option always uses the original endpoint.
const browserApps = {
  Asana: 'https://app.asana.com/0/home',
  GitHub: 'https://github.com/dashboard',
  Gmail: 'https://mail.google.com/mail/u/0/#inbox',
  'Google Calendar': 'https://calendar.google.com/calendar/u/0/r',
  'Google Drive': 'https://drive.google.com/drive/u/0/my-drive',
  HubSpot: 'https://app.hubspot.com/home',
  Slack: 'https://app.slack.com/client',
  Zoom: 'https://zoom.us/meeting',
}
function appName(value) {
  if (typeof value !== 'string') return
  const key = value.trim().toLowerCase()
  return Object.keys(providers).find((name) => name.toLowerCase() === key)
}

// Only standalone user requests are handled locally. Leave larger tasks to the agent.
function requestedApp(text) {
  if (text.length > 160 || /[\r\n]/.test(text)) return
  const request = text
    .trim()
    .replace(/\s+/g, ' ')
    .match(
      /^(?:(?:can|could|would) you )?(?:please )?(?:connect|link|add|reconnect|(?:sign|log)(?: me )? ?in(?:to)?)(?: me)? (?:to |into )?(?:my |the )?@?(.+)$/i
    )
  if (!request) return
  return appName(
    request[1]
      .replace(/[.!?]*$/, '')
      .replace(/ please$/i, '')
      .replace(/ (?:in|to|on|with) (?:oks|openkey studio|studio|this chat)$/i, '')
      .replace(/ (?:app|account|plugin)$/i, '')
  )
}
function appDetail(name) {
  if (Object.hasOwn(publicTools, name))
    return 'No sign-in required. Free usage at ' + new URL(providers[name]).hostname + ' may be limited.'
  if (browserApps[name])
    return (
      'Sign in to ' +
      name +
      ' in a separate Chrome window. Studio can read and search the signed-in page when you use this app.'
    )
  return name === 'Vercel'
    ? 'Sign in with Vercel CLI in Safari. Studio can read your teams, projects and deployments.'
    : 'Sign in through ' + new URL(providers[name]).hostname + ' in Safari to use its tools.'
}
// A manual server never takes the place of an approved browser connection.
function linkedApp(row, name) {
  return row.app === name
}
module.exports = {
  linkedApp,
  providers,
  publicTools,
  publicApp,
  connectionStatus,
  browserApps,
  appName,
  requestedApp,
  appDetail,
}
