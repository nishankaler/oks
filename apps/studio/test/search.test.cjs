const { test } = require('node:test')
const assert = require('node:assert/strict')
const { searchWeb } = require('../main/search.cjs')

test('Responses web search requires confirmation before a fake provider request', async (t) => {
  const pair = {
    protocol: 'responses',
    base: 'https://provider.example/v1',
    key: 'fixture-key',
    model: 'fixture-model',
  }
  const models = { read: (id) => (id === 'provider-fixture' ? pair : undefined) }
  const asked = []
  const requests = []
  const fetch = t.mock.method(global, 'fetch', async (url, options) => {
    requests.push({ url, options })
    return Response.json({
      output: [
        { type: 'web_search_call', status: 'completed' },
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: 'A fixture result.',
              annotations: [{ type: 'url_citation', url: 'https://result.example/page' }],
            },
          ],
        },
      ],
    })
  })
  const signal = new AbortController().signal
  await assert.rejects(
    searchWeb(
      models,
      async (...args) => {
        asked.push(args)
        return false
      },
      'provider-fixture',
      'fixture query',
      signal
    ),
    /Action declined/
  )
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(asked.length, 1)
  assert.match(asked[0][1], /fixture query/)
  assert.equal(asked[0][2], 'Search')
  const result = await searchWeb(
    models,
    async (...args) => {
      asked.push(args)
      return true
    },
    'provider-fixture',
    'fixture query',
    signal
  )
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(requests[0].url, 'https://provider.example/v1/responses')
  assert.match(requests[0].options.body, /fixture query/)
  assert.match(result, /https:\/\/result\.example\/page/)
  assert.match(result, /A fixture result\./)
})
