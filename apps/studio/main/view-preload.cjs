const { ipcRenderer } = require('electron')
ipcRenderer.once('view:init', (_e, { html, input, result, version }) => {
  const frame = document.querySelector('iframe')
  const send = (data) => frame.contentWindow.postMessage({ jsonrpc: '2.0', ...data }, '*')
  window.addEventListener('message', async (e) => {
    if (e.source !== frame.contentWindow || e.data?.jsonrpc !== '2.0') return
    const { id, method, params } = e.data
    try {
      if (method === 'ui/initialize')
        send({
          id,
          result: {
            protocolVersion: params.protocolVersion,
            hostInfo: { name: 'OpenKey Studio', version },
            hostCapabilities: { serverTools: {}, serverResources: {}, openLinks: {} },
            hostContext: {
              displayMode: 'inline',
              platform: 'desktop',
              theme: matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light',
            },
          },
        })
      else if (method === 'ui/notifications/initialized') {
        send({ method: 'ui/notifications/tool-input', params: { arguments: input } })
        if (result) send({ method: 'ui/notifications/tool-result', params: result })
      } else if (method === 'tools/call')
        send({ id, result: await ipcRenderer.invoke('studio:mcp', params.name, params.arguments) })
      else if (method === 'resources/read')
        send({ id, result: await ipcRenderer.invoke('studio:mcp', params.uri, {}, method) })
      else if (method === 'ui/open-link')
        send({ id, result: await ipcRenderer.invoke('studio:mcp', params.url, {}, method) })
      else if (method === 'ui/request-display-mode')
        send({ id, result: await ipcRenderer.invoke('studio:mcp', params.mode, {}, 'display') })
      else if (method === 'ui/notifications/size-changed')
        await ipcRenderer.invoke('studio:mcp', 'size', { height: params.height }, 'resize')
      else if (id != null) send({ id, error: { code: -32601, message: 'Unsupported method' } })
    } catch (e) {
      send({ id, error: { code: -32000, message: e.message } })
    }
  })
  frame.srcdoc = html
})
