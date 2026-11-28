const { ipcRenderer, contextBridge } = require('electron');

const checkupBridge = {
  getFileIcon: (filePath) => ipcRenderer.invoke('get-file-icon', filePath),
  relaunchAsAdmin: () => ipcRenderer.invoke('relaunch-as-admin')
};

if (process.contextIsolated && contextBridge) {
  try {
    contextBridge.exposeInMainWorld('checkupBridge', checkupBridge);
  } catch (_) {}
}
if (typeof window !== 'undefined') {
  window.checkupBridge = checkupBridge;
}
