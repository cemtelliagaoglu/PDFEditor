const { contextBridge, ipcRenderer, webUtils } = require('electron')
ipcRenderer.on('engine', e => window.postMessage('engine', '*', e.ports)) // hand the engine's port to the page
contextBridge.exposeInMainWorld('native', {
  call: (m, a) => ipcRenderer.invoke('call', m, a),
  on: (ch, fn) => { if (['open-file', 'command', 'close-request', 'engine-crashed'].includes(ch)) ipcRenderer.on(ch, (e, ...a) => fn(...a)) },
  pathOf: f => webUtils.getPathForFile(f)
})
