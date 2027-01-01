const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { searchWithChatGPT } = require('../main/chatgpt-search.cjs')

function serverWithSearchItems(items) {
  class Server extends EventEmitter {
    async newThread(options) {
      this.options = options
      return 'search-thread'
    }
    async request(method, params) {
      assert.equal(method, 'turn/start')
      assert.equal(params.threadId, 'search-thread')
      assert.match(params.input[0].text, /^Search the web for: latest release/)
      queueMicrotask(() => {
        this.emit('notification', 'turn/started', {
          threadId: 'search-thread',
          turn: { id: 'search-turn' },
        })
        for (const item of items)
          this.emit('notification', 'item/completed', {
            threadId: 'search-thread',
            turnId: 'search-turn',
            item,
          })
        this.emit('notification', 'item/completed', {
          threadId: 'search-thread',
          turnId: 'search-turn',
          item: {
            type: 'agentMessage',
            id: 'final-1',
            phase: 'final_answer',
            text: 'Answer: openkey_p1.' + 'a'.repeat(80),
          },
        })
        this.emit('notification', 'turn/completed', {
          threadId: 'search-thread',
          turn: { id: 'search-turn', status: 'completed' },
        })
      })
      return { turn: { id: 'search-turn', status: 'inProgress' } }
    }
    release(id) {
      this.released = id
    }
  }
  return new Server()
}

test('ChatGPT web search requires a webSearch item and returns redacted search evidence', async () => {
  const server = serverWithSearchItems([
    {
      type: 'webSearch',
      id: 'web-1',
      query: 'latest release',
      action: { url: 'https://example.test/release' },
    },
  ])
  const result = await searchWithChatGPT(server, 'latest release', new AbortController().signal)
  assert.equal(server.options.webSearch, 'live')
  assert.match(server.options.instructions, /list every source URL/)
  assert.match(result, /Answer/)
  assert.match(result, /Searched:[\s\S]*latest release[\s\S]*https:\/\/example\.test\/release/)
  assert.ok(!result.includes('openkey_p1.'))
  assert.equal(server.released, 'search-thread')
})

test('ChatGPT web search rejects a completed turn without a webSearch item', async () => {
  const server = serverWithSearchItems([])
  await assert.rejects(
    searchWithChatGPT(server, 'latest release', new AbortController().signal),
    /ChatGPT answered without searching the web\./
  )
  assert.equal(server.released, 'search-thread')
})
