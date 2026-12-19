import { contextBridge, ipcRenderer } from 'electron';
import type { CaptureBridge } from './bridge';

const bridge: CaptureBridge = {
  onStart: (cb) => void ipcRenderer.on('session:start', (_e, p) => cb(p)),
  onStop: (cb) => void ipcRenderer.on('session:stop', (_e, id) => cb(id)),
  onSignal: (cb) => void ipcRenderer.on('session:signal', (_e, id, msg) => cb(id, msg)),
  onAgentMsg: (cb) => void ipcRenderer.on('session:agent-msg', (_e, id, msg) => cb(id, msg)),
  sendSignal: (id, msg) => ipcRenderer.send('capture:signal', id, msg),
  sendInput: (id, msg) => ipcRenderer.send('capture:input', id, msg),
  sendStats: (stats) => ipcRenderer.send('capture:stats', stats),
  log: (level, msg) => ipcRenderer.send('capture:log', level, msg),
};

contextBridge.exposeInMainWorld('agent', bridge);
