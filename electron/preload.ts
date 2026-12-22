import { contextBridge, ipcRenderer } from 'electron';

export interface AppConfig {
  apiBaseUrl: string;
  version: string;
  platform: string;
  dataDir: string;
}

contextBridge.exposeInMainWorld('podologiaAPI', {
  getAppConfig: (): Promise<AppConfig> => ipcRenderer.invoke('app:getConfig'),
});
