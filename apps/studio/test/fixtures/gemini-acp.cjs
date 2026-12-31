const readline = require('node:readline')

const input = readline.createInterface({ input: process.stdin })
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
let promptID
let selectedMode = 'unset'
input.on('line', (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return process.exit(2)
  }
  if (message.id === 7001) {
    const allowed = message.result?.outcome?.optionId === 'allow'
    write({
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'tool_call_update',
          toolCall: {
            toolCallId: 'tool-1',
            title: 'Run shell command',
            kind: 'execute',
            status: allowed ? 'completed' : 'failed',
            content: [{ type: 'text', text: allowed ? 'Command approved.' : 'Command rejected.' }],
          },
        },
      },
    })
    write({
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text:
              (allowed ? ' The tool was approved.' : ' The tool was rejected.') +
              ' Mode: ' +
              selectedMode +
              '.',
          },
        },
      },
    })
    write({ id: promptID, result: { stopReason: 'end_turn' } })
    return
  }
  if (message.method === 'initialize') {
    write({
      id: message.id,
      result: {
        protocolVersion: 1,
        authMethods: [{ id: 'google-method-from-init', name: 'Log in with Google' }],
        agentCapabilities: { sessionCapabilities: { setModel: true } },
      },
    })
  } else if (message.method === 'authenticate') {
    if (process.env.STUDIO_GEMINI_FAKE_PERSONAL_UNSUPPORTED) {
      write({
        id: message.id,
        error: {
          code: -32000,
          message:
            'This client is no longer supported for Gemini Code Assist for individuals. Set GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID for Google Cloud or Enterprise.',
        },
      })
    } else if (
      process.env.STUDIO_GEMINI_FAKE_EXPECTED_PROJECT &&
      (process.env.GOOGLE_CLOUD_PROJECT !== process.env.STUDIO_GEMINI_FAKE_EXPECTED_PROJECT ||
        process.env.GOOGLE_CLOUD_PROJECT_ID !== process.env.STUDIO_GEMINI_FAKE_EXPECTED_PROJECT)
    ) {
      write({
        id: message.id,
        error: { code: -32000, message: 'Google Cloud project environment was not passed.' },
      })
    } else write({ id: message.id, result: {} })
  } else if (message.method === 'session/new') {
    const availableModes = [
      { id: 'mode-default', name: 'Default', description: 'Prompts for approval' },
      { id: 'mode-yolo', name: 'Super', description: 'Auto-approves all tools' },
      ...(process.env.STUDIO_GEMINI_FAKE_NO_PLAN
        ? []
        : [{ id: 'mode-plan', name: 'Plan', description: 'Read-only mode' }]),
    ]
    write({
      id: message.id,
      result: {
        sessionId: 'fake-session',
        modes: { availableModes },
        models: {
          availableModels: [{ modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }],
        },
      },
    })
  } else if (message.method === 'session/set_mode') {
    selectedMode = message.params.modeId
    write({ id: message.id, result: {} })
  } else if (message.method === 'session/set_model') {
    write({ id: message.id, result: {} })
  } else if (message.method === 'session/prompt') {
    promptID = message.id
    const sawTurnOne = JSON.stringify(message.params || {}).includes('Turn one marker.')
    write({
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: 'Gemini streamed.' + (sawTurnOne ? ' Gemini saw Turn one marker.' : ''),
          },
        },
      },
    })
    write({
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'tool_call',
          toolCall: {
            toolCallId: 'tool-1',
            title: 'Run shell command',
            kind: 'execute',
            status: 'in_progress',
          },
        },
      },
    })
    write({
      id: 7001,
      method: 'session/request_permission',
      params: {
        sessionId: 'fake-session',
        toolCall: { toolCallId: 'tool-1', title: 'Run shell command', kind: 'execute' },
        options: [
          { optionId: 'allow', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'reject', kind: 'reject_once', name: 'Reject once' },
        ],
      },
    })
  } else {
    write({ id: message.id, error: { code: -32601, message: 'Unknown fake method.' } })
  }
})
