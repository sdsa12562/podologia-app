import { contextBridge, ipcRenderer } from 'electron';

export interface AppConfig {
  apiBaseUrl: string;
  version: string;
  platform: string;
  dataDir: string;
}

contextBridge.exposeInMainWorld('podologiaAPI', {
  getAppConfig: (): Promise<AppConfig> => ipcRenderer.invoke('app:getConfig'),
  openDataDir: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('app:openDataDir'),
  selectBackupDir: (): Promise<string | null> => ipcRenderer.invoke('app:selectBackupDir'),
  selectRestoreFile: (): Promise<string | null> => ipcRenderer.invoke('app:selectRestoreFile'),
  triggerNativeDictation: (): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke('app:triggerNativeDictation'),
});
