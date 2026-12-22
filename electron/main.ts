import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import { startEmbeddedServer, type StartedServer } from './server/app';
import { closeDb, initDb } from './server/db';

let mainWindow: BrowserWindow | null = null;
let embeddedServer: StartedServer | null = null;
let isShuttingDown = false;

function resolveDataDir(): string {
  // Always store podologia.db and uploads/ in Electron userData (never Program Files).
  // PODOLOGIA_DATA_DIR is supported exclusively for automated local verification tests.
  if (process.env.PODOLOGIA_DATA_DIR && process.env.PODOLOGIA_DATA_DIR.trim().length > 0) {
    return path.resolve(process.env.PODOLOGIA_DATA_DIR.trim());
  }
  return app.getPath('userData');
}

function resolveStaticDir(): string {
  return path.join(__dirname, '..', 'dist');
}

async function createMainWindow(serverUrl: string): Promise<void> {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 680,
    title: 'Podología Clínica',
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

  ipcMain.handle('app:getConfig', () => ({
    apiBaseUrl: embeddedServer?.url ?? '',
    version: app.getVersion(),
    platform: process.platform,
    dataDir,
  }));

  await createMainWindow(embeddedServer.url);
}

function shutdownResources(): void {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  if (embeddedServer) {
    try {
      embeddedServer.server.close();
      console.log('[electron] Embedded Express server closed');
    } catch (err) {
      console.warn('[electron] Error closing Express server:', err);
    }
    embeddedServer = null;
  }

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
