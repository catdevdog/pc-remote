import { contextBridge, ipcRenderer } from 'electron';
import type { CaptureBridge } from './bridge';

const bridge: CaptureBridge = {
  onStart: (cb) => void ipcRenderer.on('session:start', (_e, p) => cb(p)),
  onStop: (cb) => void ipcRenderer.on('session:stop', (_e, id) => cb(id)),
  onSignal: (cb) => void ipcRenderer.on('session:signal', (_e, id, msg) => cb(id, msg)),
  onAgentMsg: (cb) => void ipcRenderer.on('session:agent-msg', (_e, id, msg) => cb(id, msg)),
  onSwitchDisplay: (cb) => void ipcRenderer.on('session:switch-display', (_e, id) => cb(id)),
  onFileCtl: (cb) => void ipcRenderer.on('session:file-ctl', (_e, id, msg) => cb(id, msg)),
  onFileOut: (cb) => void ipcRenderer.on('session:file-out', (_e, id, job) => cb(id, job)),
  sendSignal: (id, msg) => ipcRenderer.send('capture:signal', id, msg),
  sendInput: (id, msg) => ipcRenderer.send('capture:input', id, msg),
  sendStats: (stats) => ipcRenderer.send('capture:stats', stats),
  channelOpen: (id) => ipcRenderer.send('capture:channel-open', id),
  displaySwitched: (id, ok, message) => ipcRenderer.send('capture:display-switched', id, ok, message),
  fileIn: (id, msg) => ipcRenderer.send('capture:file-in', id, msg),
  fileData: (id, data) => ipcRenderer.send('capture:file-data', id, data),
  fileRead: (id, offset, length) => ipcRenderer.invoke('capture:file-read', id, offset, length),
  fileOutProgress: (sid, id, sent, state, message) => ipcRenderer.send('capture:file-out-progress', sid, id, sent, state, message),
  log: (level, msg) => ipcRenderer.send('capture:log', level, msg),
};

contextBridge.exposeInMainWorld('agent', bridge);
