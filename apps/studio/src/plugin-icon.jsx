import { BrandIcon } from './app-icon'
import studio from '../assets/icon.svg'
import t3 from '../assets/plugins/t3.png'
import opencode from '../assets/plugins/opencode.png'
import nitro from '../assets/plugins/nitro-ui.svg'
import bun from '../assets/plugins/bun.svg'
import effect from '../assets/plugins/effect.svg'
import sdk from '../assets/plugins/ai-sdk.svg'
import tui from '../assets/plugins/opentui.svg'
import git from '../assets/plugins/git-scm.svg'
import github from '../assets/apps/github.svg'
import figma from '../assets/apps/figma.svg'
import {
  Accessibility,
  BookOpen,
  Boxes,
  Bug,
  CircleDot,
  Clapperboard,
  CodeXml,
  Component,
  FileCode,
  FilePlus,
  FileText,
  Film,
  FlaskConical,
  GitCommitHorizontal,
  GitPullRequest,
  Languages,
  LayoutTemplate,
  Library,
  ListChecks,
  MonitorCheck,
  Network,
  PanelsTopLeft,
  PenTool,
  Presentation,
  ScanEye,
  Smartphone,
  Sparkles,
  SpellCheck,
  SquareTerminal,
  TestTube,
  Timer,
  Video,
  Waypoints,
  Workflow,
  WrapText,
  WandSparkles,
  FileSearch,
  Palette,
  StickyNote,
  ArrowUpCircle,
} from 'lucide-react'

// Brand and destination are selected by a bundled catalog ID, never a display name or Markdown.
const studioSite = [studio, 'https://openkey.site/']
const t3Site = [t3, 'https://t3.codes/']
const ocSite = [opencode, 'https://opencode.ai/']
const nitroSite = [nitro, 'https://nitro-ui.com/']
const githubSite = [github, 'https://github.com/']
const figmaSite = [figma, 'https://www.figma.com/']
const entries = {
  review: [studioSite, FileSearch],
  'test-design': [studioSite, FlaskConical],
  'interface-check': [studioSite, ScanEye],
  't3-contribution-triage': [githubSite, ListChecks],
  't3-launch-video': [t3Site, Clapperboard],
  't3-record-feature-clip': [t3Site, Video],
  't3-test-t3-app': [t3Site, MonitorCheck],
  't3-test-t3-mobile': [t3Site, Smartphone],
  't3-nitro-ui': [nitroSite, LayoutTemplate],
  't3-nitro-ui-native-code': [nitroSite, FileCode],
  't3-nitro-ui-performance': [nitroSite, Timer],
  't3-nitro-ui-upgrade': [nitroSite, ArrowUpCircle],
  't3-t3-workflows': [t3Site, Workflow],
  'oc-ai-deps': [[sdk, 'https://ai-sdk.dev/'], Boxes],
  'oc-commit': [[git, 'https://git-scm.com/'], GitCommitHorizontal],
  'oc-issues': [githubSite, CircleDot],
  'oc-learn': [ocSite, BookOpen],
  'oc-rmslop': [ocSite, Sparkles],
  'oc-spellcheck': [ocSite, SpellCheck],
  'oc-translate': [ocSite, Languages],
  'oc-effect': [[effect, 'https://effect.website/'], CodeXml],
  'oc-focus-states': [ocSite, Accessibility],
  'oc-opencode-dev': [ocSite, SquareTerminal],
  'oc-pull-request': [githubSite, GitPullRequest],
  'oc-rtl-aware-development': [ocSite, WrapText],
  'oc-tui-tests': [[tui, 'https://opentui.com/'], TestTube],
  'oc-unit-tests': [[bun, 'https://bun.com/'], FlaskConical],
  'oc-rune-ui': [ocSite, PanelsTopLeft],
  'oc-guide': [ocSite, BookOpen],
  'oc-report': [ocSite, Bug],
  'oc-figma-code-connect': [figmaSite, Component],
  'oc-figma-create-new-file': [figmaSite, FilePlus],
  'oc-figma-design-to-code': [figmaSite, CodeXml],
  'oc-figma-generate-design': [figmaSite, LayoutTemplate],
  'oc-figma-generate-diagram': [figmaSite, Network],
  'oc-figma-generate-library': [figmaSite, Library],
  'oc-figma-generative-plugins': [figmaSite, WandSparkles],
  'oc-figma-implement-motion': [figmaSite, Film],
  'oc-figma-shaders': [figmaSite, Palette],
  'oc-figma-swiftui': [figmaSite, Smartphone],
  'oc-figma-use-figjam': [figmaSite, StickyNote],
  'oc-figma-use-motion': [figmaSite, Waypoints],
  'oc-figma-use-slides': [figmaSite, Presentation],
  'oc-figma-use': [figmaSite, PenTool],
}
export function pluginWebsite(id) {
  return Object.hasOwn(entries, id) ? entries[id][0][1] : null
}
export function pluginAccount(id) {
  if (!Object.hasOwn(entries, id)) return
  const [site] = entries[id]
  if (site === githubSite) return 'GitHub'
  if (site === figmaSite) return 'Figma'
}
export function PluginIcon({ plugin, tile = false }) {
  if (!Object.hasOwn(entries, plugin.id)) {
    const Glyph = plugin.kind === 'skill' ? BookOpen : FileText
    return tile ? (
      <span className="tile">
        <Glyph />
      </span>
    ) : (
      <Glyph />
    )
  }
  const [[logo], Glyph] = entries[plugin.id]
  const icon = <BrandIcon logo={logo} name={plugin.name} tile={tile} />
  return tile ? (
    <span className="pluginLogo" aria-hidden="true">
      {icon}
      <Glyph />
    </span>
  ) : (
    icon
  )
}
