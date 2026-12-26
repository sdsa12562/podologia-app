import { contextBridge, ipcRenderer } from 'electron';

export interface AppConfig {
  apiBaseUrl: string;
  version: string;
  platform: string;
  dataDir: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  source?: 'release' | 'branch';
  releaseName?: string;
  releaseNotes?: string;
  publishedAt?: string;
  htmlUrl?: string;
  assetId?: number;
  assetName?: string;
  assetSizeBytes?: number;
  downloadUrl?: string;
  latestYmlAssetId?: number;
  latestYmlDownloadUrl?: string;
  needsToken?: boolean;
  error?: string;
}

export interface UpdateProgressEvent {
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
}

contextBridge.exposeInMainWorld('podologiaAPI', {
  getAppConfig: (): Promise<AppConfig> => ipcRenderer.invoke('app:getConfig'),
  setTitleBarTheme: (theme: 'light' | 'dark'): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('app:setTitleBarTheme', theme),
  openDataDir: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('app:openDataDir'),
  openExternalUrl: (url: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('app:openExternalUrl', url),
  selectBackupDir: (): Promise<string | null> => ipcRenderer.invoke('app:selectBackupDir'),
  selectRestoreFile: (): Promise<string | null> => ipcRenderer.invoke('app:selectRestoreFile'),
  saveFile: (payload: {
    defaultFilename: string;
    dataBase64: string;
    filterName?: string;
    extensions?: string[];
  }): Promise<{ ok: boolean; canceled?: boolean; filePath?: string; error?: string }> =>
    ipcRenderer.invoke('app:saveFile', payload),
  triggerNativeDictation: (): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke('app:triggerNativeDictation'),
  checkForUpdates: (): Promise<UpdateCheckResult> => ipcRenderer.invoke('app:checkForUpdates'),
  downloadAndInstallUpdate: (payload: {
    downloadUrl?: string;
    assetId?: number;
    assetName?: string;
    version?: string;
    latestYmlAssetId?: number;
    latestYmlDownloadUrl?: string;
  }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('app:downloadAndInstallUpdate', payload),
  installLocalUpdateExe: (): Promise<{ ok: boolean; canceled?: boolean; error?: string }> =>
    ipcRenderer.invoke('app:installLocalUpdateExe'),
  onUpdateProgress: (cb: (progress: UpdateProgressEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: UpdateProgressEvent) =>
      cb(progress);
    ipcRenderer.on('app:updateProgress', handler);
    return () => ipcRenderer.removeListener('app:updateProgress', handler);
  },
});
