import { contextBridge, ipcRenderer } from 'electron';
import type { ControlBridge } from './bridge';

const bridge: ControlBridge = {
  onState: (cb) => void ipcRenderer.on('control:state', (_e, s) => cb(s)),
  setSettings: (partial) => ipcRenderer.invoke('control:set-settings', partial),
  disconnect: () => ipcRenderer.send('control:disconnect'),
  removeDevice: (id) => ipcRenderer.send('control:remove-device', id),
  renameDevice: (id, name) => ipcRenderer.send('control:rename-device', id, name),
  openClock: () => ipcRenderer.send('control:open-clock'),
  openWebrtcInternals: () => ipcRenderer.send('control:open-internals'),
  openLogs: () => ipcRenderer.send('control:open-logs'),
};

contextBridge.exposeInMainWorld('control', bridge);
ipcRenderer.send('control:ready');
