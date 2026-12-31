// The test writes this function to a private executable. No CLI, browser,
// account, network, keychain or paid model is involved.
module.exports = function runFixture() {
  const fs = require('node:fs'),
    path = require('node:path'),
    assert = require('node:assert/strict')
  const home = process.env.CODEX_HOME
  const temporary = path.basename(home) === 'chatgpt-session'
  assert.equal(process.env.HOME, temporary ? home : path.dirname(home))
  assert.ok(temporary || path.basename(home) === 'chatgpt-profile')
  assert.equal(process.env.OPENKEY_API_KEY, undefined)
  assert.equal(process.env.OPENAI_API_KEY, undefined)
  const args = process.argv.slice(2)
  const apps = args.includes('features.apps=true')
  assert.deepEqual(args.slice(0, 3), ['app-server', '--listen', 'stdio://'])
  assert.ok(args.includes('cli_auth_credentials_store="' + (temporary ? 'ephemeral' : 'keyring') + '"'))
  assert.ok(args.includes('features.shell_tool=false'))
  const out = (frame) => console.log(JSON.stringify(frame))
  const send = (method, params) => out({ method, params })
  const loggedIn = path.join(home, 'fixture-login')
  const trace = path.join(home, 'trace.log')
  const connector = 'fixture-studio-notes'
  const transcripts = new Map()
  function controls(text, tool) {
    const last = text.startsWith('[') ? JSON.parse(text).at(-1) : null
    if (last?.role !== 'tool') return { studio: 'tools', query: tool }
    const result = JSON.parse(last.content)
    if (result[0]?.builtin) {
      assert.equal(result[0].tool, tool)
      if (tool === 'browser') {
        const url = text.match(/http:\/\/127\.0\.0\.1:\d+/)[0]
        return { studio: tool, action: 'open', url }
      }
      return { studio: tool, action: 'inspect', app: 'site.openkey.fixture' }
    }
    if (tool === 'browser') {
      if (result.text.includes('The page changed')) return 'Browser click verified.'
      const { ref } = result.controls.find((row) => row.name === 'Confirm')
      return { studio: tool, action: 'click', ref }
    }
    if (result.completed) return 'Mac control verified.'
    return { studio: tool, action: 'press', app: 'site.openkey.fixture', ref: result[0].ref }
  }
  let transientReads = 0,
    inMemory = false,
    threads = 0,
    started = false
  require('node:readline')
    .createInterface({ input: process.stdin })
    .on('line', (line) => {
      const { method, id, params: p } = JSON.parse(line)
      const reply = (result) => out({ id, result })
      fs.appendFileSync(trace, method + '\n')
      switch (method) {
        case 'initialize':
          assert.equal(p.clientInfo.name, 'openkey_studio')
          return reply({ userAgent: 'openkey_studio/0.180.0 (fixture-private)' })
        case 'initialized':
          started = true
          return
        case 'account/read':
          assert.ok(started)
          assert.equal(p.refreshToken, false)
          if (transientReads > 0) {
            transientReads--
            return reply({ account: null })
          }
          return reply(
            inMemory || fs.existsSync(loggedIn)
              ? {
                  account: {
                    type: 'chatgpt',
                    planType: 'plus',
                    email: 'demo@example.com',
                    workspaceName: 'Studio demo',
                  },
                  userId: 'demo-user-id',
                  privateData: 'demo-private',
                }
              : { account: null }
          )
        case 'account/login/start':
          assert.deepEqual(p, { type: 'chatgpt' })
          reply({
            type: 'chatgpt',
            loginId: 'demo-login',
            authUrl: 'https://auth.openai.com/oauth/authorize?state=fixture',
          })
          setTimeout(() => {
            if (!temporary && fs.existsSync(path.join(home, 'deny-save'))) {
              send('account/login/completed', {
                success: false,
                loginId: 'demo-login',
                error:
                  'Login server error: Sign-in completed but credentials could not be saved locally. fixture-private',
              })
              return
            }
            if (temporary) inMemory = true
            else fs.writeFileSync(loggedIn, '1')
            transientReads = 2
            send('account/login/completed', { success: true, loginId: 'demo-login' })
            send('account/updated', { authMode: 'chatgpt', planType: 'plus' })
          }, 400)
          return
        case 'account/login/cancel':
          return reply({ status: 'notFound' })
        case 'account/logout':
          inMemory = false
          fs.rmSync(loggedIn, { force: true })
          reply({})
          return send('account/updated', { authMode: null, planType: null })
        case 'account/rateLimits/read': {
          const now = Math.floor(Date.now() / 1000)
          return reply({
            rateLimits: {
              limitId: 'codex',
              primary: { usedPercent: 24, windowDurationMins: 300, resetsAt: now + 10800 },
              secondary: { usedPercent: 39, windowDurationMins: 10080, resetsAt: now + 4 * 86400 },
            },
          })
        }
        case 'account/usage/read':
          return reply({ summary: { lifetimeTokens: 1084200, peakDailyTokens: 17600 } })
        case 'model/list':
          return reply({
            data: [
              {
                model: 'gpt-5.4',
                inputModalities: ['text', 'image'],
                isDefault: true,
                supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
              },
              {
                model: 'gpt-5.3-codex',
                inputModalities: ['text'],
                supportedReasoningEfforts: [{ reasoningEffort: 'medium' }],
              },
              { model: 'hidden', hidden: true },
            ],
          })
        case 'thread/start': {
          assert.equal(fs.realpathSync(p.cwd), process.cwd())
          assert.ok(!process.cwd().includes('chatgpt-profile'))
          assert.equal(p.ephemeral, true)
          assert.equal(p.sandbox, 'read-only')
          assert.equal(p.approvalPolicy, 'never')
          if (!apps) assert.match(p.baseInstructions, /OpenKey Studio/)
          return reply({
            model: p.model || 'gpt-5.4',
            modelProvider: 'openai',
            approvalPolicy: 'never',
            sandbox: { type: 'readOnly', networkAccess: false },
            instructionSources: [],
            thread: { id: 'fixture-' + ++threads, ephemeral: true },
          })
        }
        case 'thread/unsubscribe':
          transcripts.delete(p.threadId)
          return reply({ status: 'unsubscribed' })
        case 'app/list':
          assert.ok(apps)
          return reply({
            data: [
              {
                id: connector,
                name: 'Studio Notes',
                description: 'Search your saved notes.',
                installUrl: 'https://chatgpt.com/apps/notes/fixture-studio-notes',
                isAccessible: fs.existsSync(path.join(home, 'notes-connected')),
                isEnabled: true,
              },
            ],
          })
        case 'app/installed':
          if (!fs.existsSync(path.join(home, 'notes-connected'))) return reply({ apps: [] })
          return reply({ apps: [{ id: connector, enabled: true, callable: true }] })
        case 'mcpServerStatus/list':
          assert.equal(p.connectorId, connector)
          assert.equal(p.serverName, 'codex_apps')
          return reply({
            data: [
              {
                name: 'codex_apps',
                runtimeStatus: 'connected',
                httpOrigin: 'https://chatgpt.com',
                tools: {
                  find_notes: {
                    name: 'find_notes',
                    _meta: { connector_id: connector },
                    description: 'Search notes',
                    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
                  },
                },
              },
            ],
          })
        case 'mcpServer/tool/call':
          assert.ok(apps)
          assert.equal(p.server, 'codex_apps')
          assert.equal(p.tool, 'find_notes')
          assert.deepEqual(p.arguments, { query: 'Launch' })
          return reply({ content: [{ type: 'text', text: 'Approved note hit' }] })
        case 'turn/start': {
          assert.equal(apps, false)
          // On the same thread Studio sends just the latest tool results.
          // Keep each fixture conversation isolated, as the app server does.
          const input = p.input[0].text
          const previous = transcripts.get(p.threadId)
          const messages = p.outputSchema ? JSON.parse(input) : []
          if (previous) assert.equal(messages[0].role, 'tool')
          const history = previous ? previous.concat(messages) : messages
          if (p.outputSchema) transcripts.set(p.threadId, history)
          const text = previous ? JSON.stringify(history) : input
          assert.ok(!text.includes('UNINTENDED_FILE'))
          let answer
          if (text.includes('Approved note hit')) answer = 'The launch note was found.'
          else if (text.includes('Find my launch note')) {
            const target = text.match(/then studio_mcp with server (chatgpt-[a-f0-9-]+)/)
            assert.ok(target)
            assert.ok(p.outputSchema.properties.name.enum.includes('studio_mcp'))
            assert.ok(p.outputSchema.required.includes('update'))
            answer = {
              name: 'studio_mcp',
              update: 'I’ll look for the launch note in Studio Notes.',
              payload: JSON.stringify({
                server: target[1],
                tool: 'find_notes',
                arguments: { query: 'Launch' },
              }),
            }
          } else if (text.includes('Supabase connected.')) answer = 'Supabase access verified.'
          else if (text.includes('Check my Supabase access'))
            answer = {
              name: 'studio_connect',
              update: 'I’ll check the connection.',
              payload: JSON.stringify({ app: 'Supabase' }),
            }
          else if (text.includes('Check the fixture app') || text.includes('Check the fixture site')) {
            const result = controls(text, text.includes('Check the fixture app') ? 'computer' : 'browser')
            if (typeof result === 'string') answer = result
            else {
              const { studio, ...args } = result
              answer = { name: 'studio_' + studio, update: '', payload: JSON.stringify(args) }
            }
          } else if (text.includes('One more example')) {
            assert.ok(text.includes('A loop repeats an action.'))
            answer = 'Each iteration processes one item.'
          } else {
            assert.match(text, /What is a loop/)
            answer = 'A loop repeats an action.'
          }
          if (p.outputSchema)
            answer = JSON.stringify(
              typeof answer === 'string'
                ? {
                    name: 'answer',
                    payload: answer,
                    ...(p.outputSchema.properties.update && { update: '' }),
                  }
                : answer
            )
          const turn = { id: 'turn-' + threads, status: 'inProgress', items: [] }
          const ids = { threadId: p.threadId, turnId: turn.id }
          const item = { id: 'i' + threads, type: 'agentMessage', phase: 'final_answer', text: '' }
          reply({ turn })
          send('turn/started', { ...ids, turn })
          send('item/started', { ...ids, item })
          send('item/agentMessage/delta', { ...ids, itemId: item.id, delta: answer.slice(0, 6) })
          setTimeout(() => {
            send('item/agentMessage/delta', { ...ids, itemId: item.id, delta: answer.slice(6) })
            send('item/completed', { ...ids, item: { ...item, text: answer } })
            send('thread/tokenUsage/updated', {
              ...ids,
              tokenUsage: {
                modelContextWindow: 128000,
                last: { totalTokens: 31 },
                total: { inputTokens: 22, outputTokens: 12, totalTokens: 34 },
              },
            })
            send('turn/completed', { ...ids, turn: { ...turn, status: 'completed' } })
          }, 120)
          return
        }
        default:
          out({ id, error: { code: -32601, message: 'Unexpected request' } })
      }
    })
}
