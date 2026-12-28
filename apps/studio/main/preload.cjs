const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('studio', {
  async call(name, ...args) {
    const { value, error } = await ipcRenderer.invoke('studio:invoke', name, args)
    if (error) throw Error(error)
    return value
  },
  terminal(fn) {
    const onEvent = (_, data) => fn(data)
    ipcRenderer.on('studio:terminal', onEvent)
    return () => ipcRenderer.removeListener('studio:terminal', onEvent)
  },
  listen(fn) {
    const onEvent = (_, data) => fn(data)
    ipcRenderer.on('studio:event', onEvent)
    return () => ipcRenderer.removeListener('studio:event', onEvent)
  },
})
