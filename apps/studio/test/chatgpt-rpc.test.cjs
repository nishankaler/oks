const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ChatGPTServer } = require('../main/chatgpt-rpc.cjs')

function localServer(version, instructionSources) {
  const server = Object.create(ChatGPTServer.prototype)
  server.local = true
  server.version = version
  server.cwd = '/fixture/project'
  server.params = []
  server.request = async (_method, params) => {
    server.params.push(params)
    return {
      thread: { id: 'thread-' + server.params.length, ephemeral: true },
      modelProvider: 'openai',
      approvalPolicy: 'never',
      sandbox: { type: 'readOnly', networkAccess: false },
      ...(instructionSources ? { instructionSources } : {}),
    }
  }
  return server
}

test('live ChatGPT search accepts instruction sources while regular local threads stay isolated', async () => {
  const search = localServer('0.179.0', ['user'])
  await search.newThread({ webSearch: 'live' })
  const params = search.params[0]
  assert.equal(params.approvalPolicy, 'never')
  assert.equal(params.sandbox, 'read-only')
  assert.equal(params.cwd, '/fixture/project')
  assert.deepEqual(params.config, { web_search: 'live', mcp_servers: {} })
  for (const key of ['isolatedDynamicTools', 'dynamicTools', 'environments', 'developerInstructions'])
    assert.equal(Object.hasOwn(params, key), false)

  const regular = localServer('0.180.0')
  await regular.newThread()
  assert.equal(regular.params[0].isolatedDynamicTools, true)
  assert.deepEqual(regular.params[0].dynamicTools, [])
  assert.deepEqual(regular.params[0].environments, [])
  assert.equal(regular.params[0].developerInstructions, 'Respond in text only. Studio handles all tools.')

  const unsafe = localServer('0.180.0', ['user'])
  unsafe.release = () => {}
  await assert.rejects(unsafe.newThread(), /Codex could not start an isolated session/)
})
