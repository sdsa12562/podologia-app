import { spawn } from 'child_process';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { startEmbeddedServer, type StartedServer } from './server/app';
import { runAutoDailyBackupIfNeeded } from './server/backup';
import { closeDb, initDb } from './server/db';
import { closeMobileBridgeServer, ensureLanBridgeServer } from './server/routes/mobileBridge';

let mainWindow: BrowserWindow | null = null;
let embeddedServer: StartedServer | null = null;
let autoBackupTimer: NodeJS.Timeout | null = null;
let isShuttingDown = false;

function resolveDataDir(): string {
  // Always store podologia.db and uploads/ in %APPDATA%/podologia-app (never Program Files),
  // so both dev mode and the packaged "Cuidando Tus Pies" installer share the exact same database.
  // PODOLOGIA_DATA_DIR is supported exclusively for automated local verification tests.
  if (process.env.PODOLOGIA_DATA_DIR && process.env.PODOLOGIA_DATA_DIR.trim().length > 0) {
    return path.resolve(process.env.PODOLOGIA_DATA_DIR.trim());
  }
  return path.join(app.getPath('appData'), 'podologia-app');
}

function resolveStaticDir(): string {
  return path.join(__dirname, '..', 'dist');
}

function resolveAppIconPath(): string | undefined {
  const candidates = [
    path.join(__dirname, '..', 'assets', 'icon.ico'),
    path.join(__dirname, '..', 'dist', 'assets', 'logo.png'),
    path.join(__dirname, '..', 'public', 'assets', 'logo.png'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

async function createMainWindow(serverUrl: string): Promise<void> {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 680,
    title: 'Cuidando Tus Pies — Podología Clínica',
    icon: resolveAppIconPath(),
    backgroundColor: '#f8fafc',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow = win;

  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    console.log(`[electron] Loading Vite dev server: ${devUrl}`);
    await win.loadURL(devUrl);
  } else {
    console.log(`[electron] Loading bundled UI from embedded server: ${serverUrl}`);
    await win.loadURL(serverUrl);
  }
}

async function bootstrap(): Promise<void> {
  const dataDir = resolveDataDir();
  initDb(dataDir);

  const preferredPort = Number(process.env.PODOLOGIA_PORT || 3456);
  const host = process.env.PODOLOGIA_HOST || '127.0.0.1';
  const staticDir = process.env.VITE_DEV_SERVER_URL ? undefined : resolveStaticDir();

  embeddedServer = await startEmbeddedServer({
    host,
    port: Number.isFinite(preferredPort) ? preferredPort : 3456,
    staticDir,
  });

  // Start persistent local Wi-Fi phone bridge immediately so a linked phone works right away
  ensureLanBridgeServer().catch((err) => {
    console.warn('[mobile-bridge] Could not pre-start local Wi-Fi bridge:', err);
  });

  ipcMain.handle('app:getConfig', () => ({
    apiBaseUrl: embeddedServer?.url ?? '',
    version: app.getVersion(),
    platform: process.platform,
    dataDir,
  }));

  ipcMain.handle('app:openDataDir', async () => {
    const errMsg = await shell.openPath(dataDir);
    return { ok: !errMsg, error: errMsg || undefined };
  });

  ipcMain.handle('app:selectBackupDir', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: 'Elegir carpeta o memoria USB para el respaldo',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('app:selectRestoreFile', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: 'Seleccionar archivo de respaldo (.zip) para restaurar',
      properties: ['openFile'],
      filters: [{ name: 'Respaldo de Podología (.zip)', extensions: ['zip'] }],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('app:triggerNativeDictation', async () => {
    if (process.platform !== 'win32') {
      return { ok: false, reason: 'unsupported_platform' };
    }
    try {
      // Triggers Windows 10/11 native Spanish Voice Typing (Win + H) directly into the focused input
      const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinKeyHelper {
  [DllImport("user32.dll")]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static void TriggerWinH() {
    const byte VK_LWIN = 0x5B;
    const byte VK_H = 0x48;
    const uint KEYEVENTF_KEYUP = 0x0002;
    keybd_event(VK_LWIN, 0, 0, UIntPtr.Zero);
    keybd_event(VK_H, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(60);
    keybd_event(VK_H, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    keybd_event(VK_LWIN, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
  }
}
"@
[WinKeyHelper]::TriggerWinH()
`;
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
        { windowsHide: true, stdio: 'ignore' }
      );
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => resolve(), 3000);
        child.once('close', () => {
          clearTimeout(timeout);
          resolve();
        });
        child.once('error', () => {
          clearTimeout(timeout);
          resolve();
        });
      });
      return { ok: true };
    } catch {
      return { ok: false, reason: 'spawn_failed' };
    }
  });

  // Run automatic daily local backup cleanly in background (and re-check every 6 hours)
  void runAutoDailyBackupIfNeeded(dataDir);
  autoBackupTimer = setInterval(() => {
    void runAutoDailyBackupIfNeeded(dataDir);
  }, 1000 * 60 * 60 * 6);

  await createMainWindow(embeddedServer.url);
}

function shutdownResources(): void {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  if (autoBackupTimer) {
    clearInterval(autoBackupTimer);
    autoBackupTimer = null;
  }

  if (embeddedServer) {
    try {
      embeddedServer.server.close();
      console.log('[electron] Embedded Express server closed');
    } catch (err) {
      console.warn('[electron] Error closing Express server:', err);
    }
    embeddedServer = null;
  }

  closeMobileBridgeServer();
  closeDb();
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app
    .whenReady()
    .then(bootstrap)
    .catch((err) => {
      console.error('[electron] Fatal startup error:', err);
      shutdownResources();
      app.exit(1);
    });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && embeddedServer) {
      void createMainWindow(embeddedServer.url);
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    shutdownResources();
  });
}
