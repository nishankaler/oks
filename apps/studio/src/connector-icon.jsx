import { CalendarDays } from 'lucide-react'
import { useState } from 'react'
import { appArt, logos } from './app-icon'
import artwork from '../assets/connector-art.json'
import './connector-icon.css'

// A display association never authorizes a server or marks a publisher as verified.
// Only bundled artwork is eligible for public entries. Local images arrive from the
// main process for the requested, already scanned entries.
const normalize = (s) =>
  String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[._ &]+/g, '-')
    .replace(/-+/g, '-')
const bundled = new Map(Object.entries(logos).map(([name, url]) => [normalize(name), { url, title: name }]))
for (const [key, entry] of Object.entries(artwork)) {
  const item = { title: entry.title, url: './connectors/' + entry.file }
  bundled.set(key, item)
  if (!bundled.has(normalize(entry.title))) bundled.set(normalize(entry.title), item)
}
const aliases = {
  'aws-core': 'aws',
  'amazon-web-services': 'aws',
  'openai-codex': 'codex',
  'anthropic-claude': 'claude',
  'claude-code-setup': 'claude-code',
  'claude-md-management': 'claude-code',
  'agent-sdk-dev': 'anthropic',
  outlook: 'outlook-email',
  'microsoft-outlook': 'outlook-email',
  'outlook-mail': 'outlook-email',
  'microsoft-sharepoint': 'sharepoint',
  'microsoft-outlook-email': 'outlook-email',
  'microsoft-outlook-calendar': 'outlook-calendar',
  'microsoft-onedrive': 'microsoft-onedrive',
  'atlassian-rovo': 'atlassian',
  jira: 'atlassian',
  confluence: 'atlassian',
  'google-gmail': 'gmail',
  'google-drive-search': 'google-drive',
  'google-calendar-search': 'google-calendar',
  'adobe-for-creativity': 'adobe',
  huggingface: 'hugging-face',
  'huggingface-skills': 'hugging-face',
  'spotify-ads-api': 'spotify',
  'save-to-spotify': 'spotify',
  'twilio-developer-kit': 'twilio',
  'nvidia-skills': 'nvidia',
  'chrome-devtools-mcp': 'chrome',
  'mongodb-atlas': 'mongodb',
  postgres: 'postgresql',
  newrelic: 'new-relic',
  azure: 'microsoft-azure',
  'google-cloud-storage': 'google-cloud',
  nuxtjs: 'vue',
  'gopls-lsp': 'go',
  'typescript-lsp': 'typescript',
  'pyright-lsp': 'python',
  'swift-lsp': 'swift',
  'kotlin-lsp': 'kotlin',
  'php-lsp': 'php',
  'lua-lsp': 'lua',
  'ruby-lsp': 'ruby',
  'rust-analyzer-lsp': 'rust',
  'csharp-lsp': 'c-sharp',
  'jdtls-lsp': 'java',
  'codex-security': 'codex',
  'monday-com': 'monday',
  'monday-crm': 'monday',
  mondaycom: 'monday',
  'mixpanel-headless': 'mixpanel',
  'mcp-server-dev': 'mcp',
  'mcp-apps': 'mcp',
  'firebase-mcp': 'firebase',
  'netlify-skills': 'netlify',
  'sentry-cli': 'sentry',
  'build-on-aws': 'aws',
  'deploy-on-aws': 'aws',
  'databases-on-aws': 'aws',
  'auth0-skills': 'auth0',
  'discord-threads': 'discord',
  'github-cli-health-check': 'github',
  'github-reuse-assistant': 'github',
  'github-talent-mcp': 'github',
  'google-analytics-4': 'google-analytics',
  'google-multi-account': 'google',
  'google-workspace': 'google',
  'google-workspace-mcp': 'google',
  'gitlab-mcp': 'gitlab',
  'linear-claude-skill': 'linear',
  'microsoft-docs': 'microsoft',
  'notion-markdown-sync': 'notion',
  'notion-memory': 'notion',
  'openai-ads-conversions': 'openai',
  'openai-developers': 'openai',
}
function lookup(value) {
  const normalized = normalize(String(value || '').split(' · ')[0])
  const id = Object.hasOwn(aliases, normalized) ? aliases[normalized] : normalized
  const plain = id.replace(
    /-(?:mcp(-server)?|skills?|plugin|cli|connector|integration|lsp|for-claude|for-codex)$/,
    ''
  )
  const family =
    /^(aws|azure|cloudflare|grafana|shopify|stripe|figma|firebase|atlassian|huggingface|microsoft|google-cloud|google-ads|google|postgresql|datadog|slack|salesforce|oracle|twilio|sentry|terraform|playwright|supabase|cloudinary|resend|databricks|clickhouse|redis|qdrant|newrelic|github|linear|notion|discord|openai)-/.exec(
      id
    )?.[1]
  return (
    bundled.get(id) ||
    bundled.get(plain) ||
    bundled.get(aliases[plain]) ||
    bundled.get(aliases[family] || family)
  )
}
export function connectorName(row) {
  const match = lookup(row.name)
  if (row.title && row.title !== row.name) return row.title
  const slug = String(row.name || '')
  if (match && (!slug.includes('-') || bundled.has(slug))) return match.title
  return /^[a-z0-9-]+$/.test(slug)
    ? slug
        .split('-')
        .map((s) =>
          /^(api|aws|ai|sdk|mcp|lsp|cli|ngs|sql|ui|ux|css|ios|crm)$/.test(s)
            ? s.toUpperCase()
            : s.slice(0, 1).toUpperCase() + s.slice(1)
        )
        .join(' ')
    : slug
}
export function ConnectorIcon({ item, small = false, localIcon }) {
  const provider = typeof item.provider === 'object' ? item.provider?.name : item.provider
  const candidates = [
    /^data:image\/(?:png|svg\+xml);base64,/.test(localIcon || '') ? localIcon : '',
    lookup(provider)?.url,
    appArt(provider),
    lookup(item.catalog?.name)?.url,
    lookup(item.name)?.url,
    lookup(item.title)?.url,
    typeof item.source === 'string' ? lookup(item.source)?.url : '',
  ].filter(Boolean)
  const signature = candidates.join('\u0000')
  const [failure, setFailure] = useState({ signature: '', urls: [] })
  const failed = failure.signature === signature ? failure.urls : []
  const url = candidates.find((candidate) => !failed.includes(candidate))
  const seed = String(item.id || item.name || item.title || provider || 'plugin')
  const hue = Array.from(seed).reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 7)
  const label = String(item.name || item.title || provider || 'Plugin').trim()
  if (item.tool?.id === 'calendar' || item.id === 'builtin-calendar' || label === 'Apple Calendar') {
    return (
      <span aria-hidden="true" className={'connectorIcon branded' + (small ? ' compact' : '')}>
        <CalendarDays color="#d93231" />
      </span>
    )
  }
  const initial = (Array.from(label)[0] || 'P').toUpperCase()
  return (
    <span
      aria-hidden="true"
      className={'connectorIcon' + (small ? ' compact' : '') + (url ? ' branded' : ' fallback')}
      data-initial={url ? undefined : initial}
      style={url ? undefined : { '--hue': hue }}
    >
      {url && (
        <img
          draggable={false}
          src={url}
          alt=""
          onError={() =>
            setFailure((previous) => {
              const urls = previous.signature === signature ? previous.urls : []
              return { signature, urls: urls.includes(url) ? urls : [...urls, url] }
            })
          }
        />
      )}
    </span>
  )
}
