const { format } = require('prettier/standalone')
const plugins = [
  require('prettier/plugins/babel'),
  require('prettier/plugins/estree'),
  require('prettier/plugins/typescript'),
  require('prettier/plugins/postcss'),
  require('prettier/plugins/markdown'),
  require('prettier/plugins/html'),
]
const parsers = {
  js: 'babel',
  jsx: 'babel',
  mjs: 'babel',
  cjs: 'babel',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  json: 'json',
  css: 'css',
  scss: 'scss',
  md: 'markdown',
  html: 'html',
}
async function formatted(file, text) {
  const ext = file.split('.').at(-1).toLowerCase()
  if (!Object.hasOwn(parsers, ext)) throw Error('Use a JS, TS, JSON, CSS, HTML or Markdown file.')
  // Use only built-in parsers. Never import executable formatting configurations from the project.
  return format(text, {
    parser: parsers[ext],
    plugins,
    embeddedLanguageFormatting: 'off',
    singleQuote: (text.match(/'/g)?.length || 0) > (text.match(/"/g)?.length || 0),
    semi: /;\s*$/m.test(text),
    endOfLine: 'auto',
    useTabs: /^\t\S/m.test(text),
    printWidth: 100,
  })
}
module.exports = { formatted }
