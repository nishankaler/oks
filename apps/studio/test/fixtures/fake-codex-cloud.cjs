process.stdout.write(
  JSON.stringify({
    type: 'thread.started',
    thread_id: '12345678-1234-1234-1234-123456789abc',
  }) +
    '\n' +
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: 'Finished sk-12345678901234567890' },
    }) +
    '\n' +
    JSON.stringify({ type: 'turn.completed', usage: { output_tokens: 1 } }) +
    '\n'
)
