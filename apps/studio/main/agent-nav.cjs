const { contextBridge, ipcRenderer } = require('electron')

// The local workspace only needs list metadata and a way to receive navigation.
if (
  process.isMainFrame &&
  location.protocol === 'openbot-app:' &&
  location.hostname === 'app' &&
  new URLSearchParams(location.search).get('studio') === '1'
) {
  // A native view sits above the React drawer. Clip its left edge and dim the
  // rest without passing conversation content to the parent renderer.
  const shade = document.createElement('button')
  shade.className = 'studio-drawer-shade'
  shade.setAttribute('aria-label', 'Close sidebar')
  const dismiss = () => ipcRenderer.send('studio:agents-dismiss')
  shade.onclick = dismiss
  window.addEventListener('keydown', (event) => {
    if (shade.isConnected && event.key === 'Escape') dismiss()
  })
  ipcRenderer.on('studio:agents-drawer', (_, width) => {
    document.documentElement.style.setProperty('--studio-drawer', width + 'px')
    document.getElementById('root').inert = !!width
    if (width) document.body.append(shade)
    else shade.remove()
  })

  contextBridge.exposeInMainWorld('studioNavigation', {
    update: (data) => ipcRenderer.send('studio:agents-nav', data),
    listen(handler) {
      const receive = (_, action, id) => handler(action, id)
      ipcRenderer.on('studio:agents-go', receive)
      return () => ipcRenderer.removeListener('studio:agents-go', receive)
    },
  })
}
