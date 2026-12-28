// Runs inside this checkout's OpenCode server. Only the desktop process holds
// the selected model credentials, app connections and native permission UI.
export default {
  id: 'openkey.studio',
  async setup(ctx) {
    const { origin, token, tools } = ctx.options
    const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
    async function call(path, sessionID, args, signal) {
      const res = await fetch(origin + path, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sessionID, ...args }),
        redirect: 'error',
        signal,
      })
      if (!res.ok) throw Error('This Studio session is no longer active.')
      const result = await res.json()
      if (result.error) throw Error(result.error)
      return result
    }

    // Studio already names chats locally. A second billable title request is unnecessary.
    await ctx.session.hook('title', (event) => {
      event.result = 'OpenKey Studio'
    })
    await ctx.session.hook('model.request', (event) => {
      if (!event.model.providerID.startsWith('studio-')) throw Error('Select a Studio model.')
      event.headers['x-studio-session'] = event.sessionID
      event.headers['x-studio-token'] = token
    })
    await ctx.session.hook('context', async (event) => {
      const { allowed, instructions, history, folderless } = await call('/context', event.sessionID)
      for (const name of Object.keys(event.tools)) if (!allowed.includes(name)) delete event.tools[name]
      if (folderless) event.system.length = 0
      event.system.push({ type: 'text', text: instructions })
      if (history) event.messages.unshift(...history)
    })
    await ctx.tool.transform((editor) => {
      for (const tool of tools) {
        editor.add({
          name: 'studio_' + tool.name,
          description: tool.description,
          input: tool.inputSchema,
          options: { codemode: false },
          execute(input, context) {
            return call(
              '/tool',
              context.sessionID,
              { name: tool.name, input, messageID: context.messageID },
              context.signal
            )
          },
        })
      }
    })
  },
}
