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
const presets = require('./agent-apps.json')
// Discovery hints only. Verify the live tool list and schemas on first use.
// Public installation is explicit. A missing auth declaration alone never
// authorizes a new provider or a local process to start.
const publicTools = {
  Exa: ['web_search_exa', 'web_fetch_exa'],
  Firecrawl: ['firecrawl_scrape', 'firecrawl_search', 'firecrawl_parse'],
  Parallel: ['web_search', 'web_fetch'],
  '1inch': ['search', 'list_examples', 'get_example'],
  Aave: ['get_chains', 'get_markets', 'get_emode_categories'],
  'AWS Knowledge': ['aws___read_documentation', 'aws___search_documentation', 'aws___list_regions'],
  CoinGecko: ['search_docs', 'execute'],
  Context7: ['resolve-library-id', 'query-docs'],
  Convex: ['get_convex_scaling_guidance', 'get_runbook', 'get_convex_guide'],
  DeepWiki: ['ask_wiki_question', 'read_wiki_contents', 'read_wiki_structure'],
  GoDaddy: ['check_domain_availability', 'suggest_domains', 'search_catalog'],
  'Hugging Face': ['hub_repo_details', 'hf_fs'],
  'Parallel MCP': [
    'web_search',
    'web_fetch',
    'web_decisions',
    'find_verticals',
    'search_vertical',
    'image_search',
  ],
  Svelte: ['get-documentation', 'list-sections', 'playground-link', 'svelte-autofixer'],
  'Twilio Docs': ['twilio__retrieve', 'twilio__search'],
}
// Direct linking accepts a name only. Local executables and key-only apps
// always go through the explicit setup form, even when requested in chat.
const links = { ...providers }
for (const [name, preset] of Object.entries(presets)) {
  if (preset.url?.startsWith('https://') && (preset.link || Object.hasOwn(publicTools, name)))
    links[name] = preset.url
}
const appNames = [...Object.keys(providers), ...Object.keys(presets)]
const names = new Map(appNames.map((name) => [name.toLowerCase(), name]))
function publicApp(row) {
  return Object.hasOwn(publicTools, row.app) && row.url === new URL(links[row.app]).href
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
  const name = names.get(value.trim().toLowerCase())
  if (name && Object.hasOwn(links, name)) return name
}

// Only standalone user requests are handled locally. Leave larger tasks to the agent.
function connectionTerm(text) {
  if (text.length > 160 || /[\r\n]/.test(text)) return
  const request = text
    .trim()
    .replace(/\s+/g, ' ')
    .match(
      /^(?:(?:can|could|would) you )?(?:please )?(?:connect|link|add|reconnect|(?:sign|log)(?: me )? ?in(?:to)?)(?: me)? (?:to |into )?@?(.+)$/i
    )
  if (!request) return
  return request[1]
    .toLowerCase()
    .replace(/[.!?]*$/, '')
    .replace(/ please$/, '')
    .replace(/ (?:in|to|on|with) (?:oks|openkey studio|studio|this chat)$/, '')
}
function requestedApp(text, options = []) {
  const term = connectionTerm(text)
  if (!term) return
  const plain = term.replace(/^(?:my |the )@?/, '')
  const matches = [term, plain, plain.replace(/ (?:app|account|plugin)$/, '')]
  for (const value of matches) {
    if (names.has(value)) return names.get(value)
  }
  for (const value of matches) {
    const found = options.filter((name) => name.toLowerCase() === value)
    if (found.length) return found.length === 1 ? found[0] : undefined
  }
}
function appDetail(name) {
  const preset = presets[name]
  if (preset && !links[name])
    return (
      preset.detail +
      (preset.command ? ' · Review local command' : preset.fields ? ' · API key' : ' · Local app')
    )
  if (Object.hasOwn(publicTools, name))
    return 'No sign-in required. Free usage at ' + new URL(links[name]).hostname + ' may be limited.'
  if (browserApps[name])
    return (
      'Sign in to ' +
      name +
      ' in a separate Chrome window. Studio can read and search the signed-in page when you use this app.'
    )
  if (name === 'Supabase')
    return 'Sign in to Supabase in your browser and choose the organization to authorize. Studio will connect automatically.'
  return name === 'Vercel'
    ? 'Sign in with Vercel CLI in your browser. Studio can read your teams, projects and deployments.'
    : 'Sign in through ' +
        new URL(links[name]).hostname +
        ' in your browser. Studio will connect automatically.'
}
// A manual server never takes the place of an approved browser connection.
function linkedApp(row, name) {
  return row.app === name
}
module.exports = {
  linkedApp,
  providers,
  presets,
  appNames,
  links,
  publicTools,
  publicApp,
  connectionStatus,
  browserApps,
  appName,
  connectionTerm,
  requestedApp,
  appDetail,
}
