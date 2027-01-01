const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { searchWithChatGPT } = require('../main/chatgpt-search.cjs')

test('ChatGPT web search uses an isolated thread, permits webSearch items, and returns redacted final text', async () => {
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
        this.emit('notification', 'item/completed', {
          threadId: 'search-thread',
          turnId: 'search-turn',
          item: { type: 'webSearch', id: 'web-1' },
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
  const server = new Server()
  const result = await searchWithChatGPT(server, 'latest release', new AbortController().signal)
  assert.equal(server.options.webSearch, 'live')
  assert.match(server.options.instructions, /list every source URL/)
  assert.match(result, /Answer/)
  assert.ok(!result.includes('openkey_p1.'))
  assert.equal(server.released, 'search-thread')
})
