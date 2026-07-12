const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  pathForFile: (file) => webUtils.getPathForFile(file),
  expandPaths: (paths) => ipcRenderer.invoke('expand-paths', paths),
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  pickOutDir: () => ipcRenderer.invoke('pick-outdir'),
  startConvert: (jobs, settings) => ipcRenderer.invoke('start-convert', jobs, settings),
  cancelAll: () => ipcRenderer.invoke('cancel-all'),
  openFolder: (p) => ipcRenderer.invoke('open-folder', p),
  showItem: (p) => ipcRenderer.invoke('show-item', p),
  setProgress: (v) => ipcRenderer.invoke('set-progress', v),
  confirm: (opts) => ipcRenderer.invoke('confirm', opts),
  getVersion: () => ipcRenderer.invoke('get-version'),
  onProgress: (cb) => ipcRenderer.on('job-progress', (e, data) => cb(data)),
  // E2Eテスト用フック(renderer/app.js が window.__test を生やす判定にだけ使う)
  isTest: process.env.MC_TEST === '1'
});
