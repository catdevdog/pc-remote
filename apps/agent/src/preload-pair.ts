import { contextBridge, ipcRenderer } from 'electron';
import type { PairBridge } from './bridge';

const bridge: PairBridge = {
  onRequest: (cb) => void ipcRenderer.on('pair:request', (_e, p) => cb(p)),
  answer: (ok) => ipcRenderer.send('pair:answer', ok),
};

contextBridge.exposeInMainWorld('pair', bridge);
ipcRenderer.send('pair:ready');
