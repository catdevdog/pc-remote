import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ControlBridge } from './bridge';

const bridge: ControlBridge = {
  onState: (cb) => void ipcRenderer.on('control:state', (_e, s) => cb(s)),
  setSettings: (partial) => ipcRenderer.invoke('control:set-settings', partial),
  setPin: (pin) => ipcRenderer.invoke('control:set-pin', pin),
  pickDownloadDir: () => ipcRenderer.invoke('control:pick-download-dir'),
  openDownloadDir: () => ipcRenderer.send('control:open-download-dir'),
  // 샌드박스 렌더러에서는 File.path가 없어서 webUtils로 실제 경로를 얻는다
  sendDroppedFiles: (files) => ipcRenderer.send('control:send-files', files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
  pickAndSendFiles: () => ipcRenderer.send('control:pick-send-files'),
  cancelTransfer: (id) => ipcRenderer.send('control:cancel-transfer', id),
  clearTransfers: () => ipcRenderer.send('control:clear-transfers'),
  disconnect: () => ipcRenderer.send('control:disconnect'),
  removeDevice: (id) => ipcRenderer.send('control:remove-device', id),
  renameDevice: (id, name) => ipcRenderer.send('control:rename-device', id, name),
  openClock: () => ipcRenderer.send('control:open-clock'),
  openWebrtcInternals: () => ipcRenderer.send('control:open-internals'),
  openLogs: () => ipcRenderer.send('control:open-logs'),
  openExternal: (url) => ipcRenderer.send('control:open-external', url),
};

contextBridge.exposeInMainWorld('control', bridge);
ipcRenderer.send('control:ready');
