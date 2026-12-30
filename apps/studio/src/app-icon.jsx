import airtable from '../assets/apps/airtable.svg'
import asana from '../assets/apps/asana.svg'
import atlassian from '../assets/apps/atlassian.svg'
import figma from '../assets/apps/figma.svg'
import github from '../assets/apps/github.svg'
import gmail from '../assets/apps/gmail.svg'
import calendar from '../assets/apps/google-calendar.svg'
import drive from '../assets/apps/google-drive.svg'
import hubspot from '../assets/apps/hubspot.svg'
import linear from '../assets/apps/linear.svg'
import notion from '../assets/apps/notion.svg'
import slack from '../assets/apps/slack.svg'
import supabase from '../assets/apps/supabase.svg'
import vercel from '../assets/apps/vercel.svg'
import zoom from '../assets/apps/zoom.svg'
import exa from '../assets/apps/exa.svg'
import firecrawl from '../assets/apps/firecrawl.svg'
import parallel from '../assets/apps/parallel.svg'
import tavily from '../assets/apps/tavily.svg'
import tinyfish from '../assets/apps/tinyfish.svg'
import artwork from '../assets/connector-art.json'
import apps from '../assets/app-art.json'
import { presets } from '../main/shared/apps.cjs'

export const logos = {
  Airtable: airtable,
  Asana: asana,
  Atlassian: atlassian,
  Exa: exa,
  Figma: figma,
  Firecrawl: firecrawl,
  GitHub: github,
  Gmail: gmail,
  'Google Calendar': calendar,
  'Google Drive': drive,
  HubSpot: hubspot,
  Linear: linear,
  Notion: notion,
  Parallel: parallel,
  Slack: slack,
  Supabase: supabase,
  Tavily: tavily,
  TinyFish: tinyfish,
  Vercel: vercel,
  Zoom: zoom,
}

// Matched on the exact catalog name, so an unrelated plugin called "Craft" never borrows a logo.
export const appArt = (provider) =>
  Object.hasOwn(apps, provider) ? './connectors/' + apps[provider] : undefined

// Only bundled artwork is eligible. A custom connection can have any display name.
export function AppIcon({ app, tile = false }) {
  const entry =
    Object.hasOwn(presets, app.provider) && artwork[app.provider.toLowerCase().replace(/[._ &]+/g, '-')]
  const logo = Object.hasOwn(logos, app.provider)
    ? logos[app.provider]
    : entry
      ? './connectors/' + entry.file
      : appArt(app.provider)
  return <BrandIcon logo={logo} name={app.name} tile={tile} />
}

// Use a decorative initial so a fallback never changes a select option's text.
export function BrandIcon({ logo, name, tile = false }) {
  const initial = logo ? undefined : Array.from(name?.trim() || '?')[0].toUpperCase()
  return (
    <span className={'appIcon' + (tile ? ' tile' : '')} aria-hidden="true" data-initial={initial}>
      {logo && <img src={logo} alt="" draggable={false} />}
    </span>
  )
}
