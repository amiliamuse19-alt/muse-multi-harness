'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('harness', {
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  addAccount: (input) => ipcRenderer.invoke('accounts:add', input),
  removeAccount: (id) => ipcRenderer.invoke('accounts:remove', id),
  updateQuota: (id, quota) => ipcRenderer.invoke('accounts:update-quota', id, quota),
  replaceAccounts: (accounts) => ipcRenderer.invoke('accounts:replace-all', accounts),
  openWorkspace: () => ipcRenderer.invoke('workspace:open'),
  listWorkspace: () => ipcRenderer.invoke('workspace:list'),
  readFile: (filePath) => ipcRenderer.invoke('file:read', filePath),
  writeFile: (filePath, content) => ipcRenderer.invoke('file:write', filePath, content),
  runCommand: (command) => ipcRenderer.invoke('terminal:run', command),
  gitStatus: () => ipcRenderer.invoke('git:status'),
  gitDiffStat: () => ipcRenderer.invoke('git:diff'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (state) => ipcRenderer.invoke('state:save', state),
});
