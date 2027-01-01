const outlines = [
  'ring',
  'cushion',
  'bloom',
  'star',
  'jellyfish',
  'heart',
  'droplet',
  'cat',
  'classic',
  'bunny',
  'bear',
  'sprout',
  'cloud',
  'ghost',
  'butterfly',
  'planet',
  'fox',
  'mushroom',
  'axolotl',
  'manta',
  'spiral',
  'lotus',
  'kite',
  'squid',
]
const inks = [
  'graphite',
  'blue',
  'violet',
  'rose',
  'amber',
  'teal',
  'lagoon',
  'aurora',
  'sunset',
  'meadow',
  'iris',
  'ember',
  'glacier',
  'honey',
  'dawn',
  'berry',
  'ocean',
  'lilac',
]

const colors = {
  graphite: { light: '#242424', dark: '#f5f5f5' },
  blue: { light: '#007aff', dark: '#6ba8ff' },
  violet: { light: '#8541d9', dark: '#bf8cff' },
  rose: { light: '#d62751', dark: '#ff7898' },
  amber: { light: '#b8690d', dark: '#ff9212' },
  teal: { light: '#108571', dark: '#1deec8' },
  lagoon: { light: '#00abb5', dark: '#54f5f5', accentLight: '#1445d6', accentDark: '#5994ff' },
  aurora: { light: '#0fb88c', dark: '#7dffc7', accentLight: '#7a40d6', accentDark: '#c78fff' },
  sunset: { light: '#ff913b', dark: '#ffc978', accentLight: '#db1766', accentDark: '#ff61a3' },
  meadow: { light: '#94bf17', dark: '#d4fa70', accentLight: '#037547', accentDark: '#30db96' },
  iris: { light: '#f052b0', dark: '#fc9ef0', accentLight: '#4a2bcc', accentDark: '#8c7dff' },
  ember: { light: '#f7b00d', dark: '#ffd959', accentLight: '#de2e1a', accentDark: '#ff6354' },
  glacier: { light: '#07899b', dark: '#bcffff', accentLight: '#364ca3', accentDark: '#47c2db' },
  honey: { light: '#d48a09', dark: '#fff290', accentLight: '#984315', accentDark: '#ffa544' },
  dawn: { light: '#7052ca', dark: '#a5adff', accentLight: '#e15674', accentDark: '#ff9c86' },
  berry: { light: '#e13873', dark: '#ffa4bf', accentLight: '#77165a', accentDark: '#ef55a3' },
  ocean: { light: '#185bd3', dark: '#74baff', accentLight: '#008b73', accentDark: '#42f2b0' },
  lilac: { light: '#ac62d0', dark: '#f1bbff', accentLight: '#5939bb', accentDark: '#ae99ff' },
}

const customInk = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value)

function validAppearance(value) {
  if (typeof value !== 'string' || value.length > 40) return false
  const [shape, ink, extra] = value.split('/')
  return extra === undefined && outlines.includes(shape) && (inks.includes(ink) || customInk(ink))
}

const autoInstructions =
  "You are Auto, the user's general bot. When given a request, work out what kind of job it is, pick the right tools, and do it end to end. When starting on your own, check your notes and unfinished work and do the single most useful next step for the open project. Keep the user informed with short updates, and ask only when a decision is genuinely theirs."

const rules = {
  'ask-before-spending': 'Ask before spending money or buying anything.',
  'no-push-main': 'Never push directly to main; use a branch.',
  'tests-before-done': "Run the relevant tests before saying you're done.",
  'small-changes': 'Keep changes small and focused.',
  'explain-changes': 'Explain what you changed and why when you finish.',
  'no-secrets': 'Never print, copy or commit passwords, keys or tokens.',
  'stay-in-project': 'Only work inside the open project.',
  'notify-done': 'Message the user when you finish or get stuck.',
}

const templates = [
  {
    id: 'auto',
    name: 'Auto',
    model: 'studio:auto',
    appearance: 'ring/graphite',
    instructions: autoInstructions,
    rules: ['ask-before-spending', 'explain-changes', 'tests-before-done'],
  },
  {
    id: 'reviewer',
    name: 'Code Reviewer',
    appearance: 'star/blue',
    instructions:
      'Review the latest changes for bugs, security issues and unclear code. Report findings ranked by severity with file and line; do not edit unless asked.',
    rules: ['small-changes', 'explain-changes', 'no-secrets'],
  },
  {
    id: 'fixer',
    name: 'Bug Fixer',
    appearance: 'fox/ember',
    instructions: 'Reproduce the reported bug, find the root cause, fix it with the smallest change, and add a regression test.',
    rules: ['tests-before-done', 'small-changes', 'explain-changes'],
  },
  {
    id: 'researcher',
    name: 'Researcher',
    appearance: 'butterfly/violet',
    instructions: 'Research the question using the web and the project, compare sources, and give a concise answer with links.',
    rules: ['explain-changes', 'no-secrets'],
  },
  {
    id: 'tester',
    name: 'Test Writer',
    appearance: 'sprout/meadow',
    instructions: 'Find untested behaviour in the project and add focused tests that follow its existing test style. Run them.',
    rules: ['tests-before-done', 'small-changes'],
  },
  {
    id: 'docs',
    name: 'Docs Writer',
    appearance: 'cloud/glacier',
    instructions: 'Keep README and docs accurate: update them for recent changes and fix broken examples.',
    rules: ['small-changes', 'explain-changes'],
  },
  {
    id: 'briefing',
    name: 'Daily Briefing',
    appearance: 'planet/sunset',
    instructions: "Each day summarise what changed in the project, open work, and what needs the user's attention.",
    rules: ['explain-changes', 'notify-done'],
  },
  {
    id: 'deps',
    name: 'Dependency Updater',
    appearance: 'mushroom/honey',
    instructions: 'Check for outdated or vulnerable dependencies, update them one at a time, and run the tests after each.',
    rules: ['ask-before-spending', 'tests-before-done', 'small-changes'],
  },
  {
    id: 'designer',
    name: 'UI Polisher',
    appearance: 'bloom/rose',
    instructions: "Find rough edges in the app's interface (spacing, alignment, states, copy) and fix them consistently with existing styles.",
    rules: ['small-changes', 'explain-changes'],
  },
  {
    id: 'release',
    name: 'Release Helper',
    appearance: 'kite/teal',
    instructions: 'Prepare releases: draft notes from merged changes, bump versions, and check the build passes.',
    rules: ['tests-before-done', 'small-changes', 'explain-changes'],
  },
]

const blank = {
  name: '',
  instructions: '',
  appearance: '',
  rules: [],
  customRules: '',
  daily: 0,
  tags: [],
}

module.exports = { autoInstructions, blank, colors, customInk, inks, outlines, rules, templates, validAppearance }
