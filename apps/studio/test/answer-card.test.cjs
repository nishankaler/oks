const test = require('node:test')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

// Render the production component with the same JSX transform as Studio.
const { outputFiles } = buildSync({
  entryPoints: [require.resolve('../src/answer-card.jsx')],
  tsconfig: require.resolve('../tsconfig.json'),
  bundle: true,
  platform: 'node',
  packages: 'external',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  write: false,
})
const component = {}
new Function('require', 'module', outputFiles[0].text)(require, component)
function render(card, live = false, language = 'openkey-card') {
  const code = createElement('code', { className: 'language-' + language }, JSON.stringify(card))
  return renderToStaticMarkup(createElement(component.exports.AnswerBlock, {
    code, live, reply: assert.fail,
  }, 'original'))
}

const forecast = {
  type: 'weather', title: 'Calgary', subtitle: 'Local station · 10am',
  rows: [['Today', '3°C', 'Rain'], ['Tomorrow', '41°F', 'Cloudy']],
}

test('weather shows source, normalizes units and offers draft replies only after streaming', () => {
  const html = render(forecast)
  assert.match(html, /Local station/)
  assert.match(html, /5°C/)
  assert.match(html, /What to wear/)
  assert.doesNotMatch(render(forecast, true), /What to wear/)
})

test('recipe keeps ingredients inert and offers quick replies', () => {
  const html = render({
    type: 'recipe', title: 'Salad', servings: 2,
    rows: [['1', 'cup', '<img src=x>']], items: ['Toss gently.'],
  })
  assert.match(html, /Toss gently/)
  assert.match(html, /Shopping list/)
  assert.match(html, /&lt;img/)
  assert.doesNotMatch(html, /<img/)
})

test('unsafe, malformed, and unrelated blocks fall back to ordinary code', () => {
  assert.equal(render({ ...forecast, subtitle: '' }), 'original')
  assert.equal(render({ ...forecast, title: 'Bad\u202etitle' }), 'original')
  assert.equal(render({ ...forecast, rows: [['Today', '301°C', 'Hot']] }), 'original')
  assert.equal(render(forecast, false, 'js'), 'original')
  assert.match(render(null, true), /Preparing card/)
})
