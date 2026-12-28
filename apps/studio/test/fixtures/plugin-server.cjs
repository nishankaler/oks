// A dependency-free MCP fixture, copied into the disposable test profile.
module.exports = function server() {
  const reader = require('node:readline').createInterface({ input: process.stdin })
  reader.on('line', (line) => {
    const { id, method, params } = JSON.parse(line)
    if (id == null) return
    let result
    if (method === 'initialize')
      result = {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'Fixture', version: '1.0' },
      }
    else if (method === 'tools/list')
      result = { tools: [{ name: 'ping', inputSchema: { type: 'object', properties: {} } }] }
    else if (method === 'tools/call' && params.name === 'ping')
      result = { content: [{ type: 'text', text: 'STUDIO_FIXTURE_PONG' }] }
    else if (method === 'ping') result = {}
    const reply = result ? { result } : { error: { code: -32601, message: 'Unsupported fixture request' } }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...reply }) + '\n')
  })
}
