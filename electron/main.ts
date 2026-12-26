import { spawn } from 'child_process';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'fs';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';
import { startEmbeddedServer, type StartedServer } from './server/app';
import { runAutoDailyBackupIfNeeded } from './server/backup';
import { closeDb, getSetting, initDb } from './server/db';
import { closeMobileBridgeServer, ensureLanBridgeServer } from './server/routes/mobileBridge';
import { runScheduledWhatsAppBotIfNeeded } from './server/services/whatsappBot';
import {
  checkWindowsAuthenticodeSignature,
  evaluateAuthenticodePolicy,
  parseLatestYmlSha512,
  verifyFileSha512,
} from './updaterVerify';

const GITHUB_OWNER = 'sdsa12562';
const GITHUB_REPO = 'podologia-app';

function compareSemver(a: string, b: string): number {
  const cleanA = a.replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const cleanB = b.replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const maxLen = Math.max(cleanA.length, cleanB.length, 3);
  for (let i = 0; i < maxLen; i++) {
    const va = cleanA[i] ?? 0;
    const vb = cleanB[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function fetchGitHubJson<T>(
  apiPath: string,
  token: string
): Promise<{ status: number; data: T | null; error?: string }> {
  return new Promise((resolve) => {
    const headers: Record<string, string> = {
      'User-Agent': 'CuidandoTusPies-Updater',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const req = https.request(
      {
        hostname: 'api.github.com',
        path: apiPath,
        method: 'GET',
        headers,
        timeout: 15000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode ?? 0;
          try {
            const parsed = raw ? (JSON.parse(raw) as T) : null;
            resolve({ status, data: parsed });
          } catch {
            resolve({ status, data: null, error: raw.slice(0, 200) });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Tiempo de espera agotado al conectar con GitHub.'));
    });
    req.on('error', (err) => {
      resolve({ status: 0, data: null, error: err.message });
    });
    req.end();
  });
}

function fetchTextWithRedirects(
  urlStr: string,
  headers: Record<string, string>,
  redirectsLeft = 5
): Promise<string> {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(urlStr);
    const client = parsedUrl.protocol === 'http:' ? http : https;
    const isGitHubApi = parsedUrl.hostname === 'api.github.com';
    const reqHeaders: Record<string, string> = {
      'User-Agent': 'CuidandoTusPies-Updater',
      ...(isGitHubApi ? headers : {}),
    };

    const req = client.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || undefined,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: 'GET',
        headers: reqHeaders,
        timeout: 20000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Demasiadas redirecciones al descargar latest.yml.'));
            return;
          }
          const nextUrl = new URL(res.headers.location, urlStr).toString();
          fetchTextWithRedirects(nextUrl, headers, redirectsLeft - 1).then(resolve).catch(reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Error HTTP ${status} al descargar latest.yml para verificación SHA-512.`));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }
    );
    req.on('timeout', () => req.destroy(new Error('Tiempo de espera agotado al descargar latest.yml.')));
    req.on('error', reject);
    req.end();
  });
}

function downloadFileWithRedirects(
  urlStr: string,
  destPath: string,
  headers: Record<string, string>,
  onProgress: (downloadedBytes: number, totalBytes: number) => void,
  redirectsLeft = 5
): Promise<void> {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(urlStr);
    const client = parsedUrl.protocol === 'http:' ? http : https;
    const isGitHubApi = parsedUrl.hostname === 'api.github.com';
    const reqHeaders: Record<string, string> = {
      'User-Agent': 'CuidandoTusPies-Updater',
      ...(isGitHubApi ? headers : {}),
    };

    const req = client.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || undefined,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: 'GET',
        headers: reqHeaders,
        timeout: 60000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Demasiadas redirecciones al descargar la actualización.'));
            return;
          }
          const nextUrl = new URL(res.headers.location, urlStr).toString();
          downloadFileWithRedirects(nextUrl, destPath, headers, onProgress, redirectsLeft - 1)
            .then(resolve)
            .catch(reject);
          return;
        }

        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Error HTTP ${status} al descargar el instalador desde GitHub.`));
          return;
        }

        const totalBytes = Number(res.headers['content-length'] || 0);
        let downloadedBytes = 0;
        const out = fs.createWriteStream(destPath);
        res.on('data', (chunk: Buffer) => {
          downloadedBytes += chunk.length;
          onProgress(downloadedBytes, totalBytes);
        });
        res.pipe(out);
        out.on('finish', () => {
          out.close(() => resolve());
        });
        out.on('error', (err) => {
          fs.rmSync(destPath, { force: true });
          reject(err);
        });
        res.on('error', (err) => {
          out.destroy();
          fs.rmSync(destPath, { force: true });
          reject(err);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Tiempo de espera agotado durante la descarga.'));
    });
    req.on('error', (err) => {
      fs.rmSync(destPath, { force: true });
      reject(err);
    });
    req.end();
  });
}

let mainWindow: BrowserWindow | null = null;
let embeddedServer: StartedServer | null = null;
let autoBackupTimer: NodeJS.Timeout | null = null;
let whatsappBotTimer: NodeJS.Timeout | null = null;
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

function cleanupStaleUpdateInstallers(excludeFileName?: string): void {
  try {
    const tmpDir = os.tmpdir();
    const entries = fs.readdirSync(tmpDir);
    let freedBytes = 0;
    let removedCount = 0;
    for (const name of entries) {
      if (excludeFileName && name.toLowerCase() === excludeFileName.toLowerCase()) continue;
      if (/^(CuidandoTusPies-(Setup|Update)-.+\.exe|cuidando-update-.+\.ps1)$/i.test(name)) {
        const fullPath = path.join(tmpDir, name);
        try {
          const st = fs.statSync(fullPath);
          fs.rmSync(fullPath, { force: true });
          freedBytes += st.size;
          removedCount++;
        } catch {
          // File may still be in use; will be cleaned on next launch
        }
      }
    }
    if (removedCount > 0) {
      console.log(
        `[updater] Cleaned ${removedCount} old temporary update file(s), freed ${(freedBytes / (1024 * 1024)).toFixed(1)} MB`
      );
    }
  } catch {
    // Ignore tmpdir enumeration errors
  }
}

async function createMainWindow(serverUrl: string): Promise<void> {
  const initialTheme = getSetting('theme', 'light') === 'dark' ? 'dark' : 'light';
  const titleBarBg = initialTheme === 'dark' ? '#090f1d' : '#f6f8f7';
  const titleBarSymbol = initialTheme === 'dark' ? '#e2e8f0' : '#0f172a';

  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 680,
    title: 'Cuidando Tus Pies — Podología Clínica',
    icon: resolveAppIconPath(),
    backgroundColor: titleBarBg,
    autoHideMenuBar: true,
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: {
            color: titleBarBg,
            symbolColor: titleBarSymbol,
            height: 36,
          },
        }
      : {}),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow = win;

  // Open WhatsApp (wa.me) and all external http(s) links in the user's real browser / WhatsApp Desktop
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    try {
      const targetOrigin = new URL(url).origin;
      const appOrigin = new URL(process.env.VITE_DEV_SERVER_URL || serverUrl).origin;
      if (targetOrigin !== appOrigin && /^https?:\/\//i.test(url)) {
        event.preventDefault();
        void shell.openExternal(url);
      }
    } catch {
      // ignore invalid URLs
    }
  });

  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Seguir editando', 'Salir sin guardar'],
      defaultId: 0,
      cancelId: 0,
      title: 'Cambios clínicos sin guardar',
      message: 'Tienes una consulta o formulario clínico con cambios sin guardar.',
      detail: 'Si cierras la aplicación ahora, se perderán los datos no guardados.',
    });
    if (choice === 1) {
      event.preventDefault();
    } else {
      // Restore renderer keyboard focus after native modal dismissal on Windows
      // to prevent Electron's input-focus freeze bug.
      setImmediate(() => {
        if (!win.isDestroyed()) {
          win.blur();
          win.focus();
          win.webContents.focus();
        }
      });
    }
  });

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

  ipcMain.handle('app:openExternalUrl', async (_event, url: string) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) {
      return { ok: false, error: 'URL externa inválida.' };
    }
    try {
      await shell.openExternal(url.trim());
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'No se pudo abrir el enlace.' };
    }
  });

  ipcMain.handle('app:setTitleBarTheme', (_event, theme: 'light' | 'dark') => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    const isDark = theme === 'dark';
    const bg = isDark ? '#090f1d' : '#f6f8f7';
    const sym = isDark ? '#e2e8f0' : '#0f172a';
    try {
      mainWindow.setBackgroundColor(bg);
      if (process.platform === 'win32' && typeof mainWindow.setTitleBarOverlay === 'function') {
        mainWindow.setTitleBarOverlay({ color: bg, symbolColor: sym, height: 36 });
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle(
    'app:saveFile',
    async (
      _event,
      payload: {
        defaultFilename: string;
        dataBase64: string;
        filterName?: string;
        extensions?: string[];
      }
    ) => {
      const targetWin =
        mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getFocusedWindow();
      const safeName = path.basename(payload?.defaultFilename || 'archivo');
      const ext = path.extname(safeName).replace(/^\./, '').toLowerCase();
      const filters: Electron.FileFilter[] =
        payload?.extensions && payload.extensions.length > 0
          ? [{ name: payload.filterName || 'Archivo', extensions: payload.extensions }]
          : ext
            ? [{ name: payload?.filterName || ext.toUpperCase(), extensions: [ext] }]
            : [];
      const dialogOpts: Electron.SaveDialogOptions = {
        title: 'Guardar archivo',
        defaultPath: path.join(app.getPath('downloads'), safeName),
        ...(filters.length > 0 ? { filters } : {}),
      };
      try {
        const res = targetWin
          ? await dialog.showSaveDialog(targetWin, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts);
        if (targetWin && !targetWin.isDestroyed()) {
          setImmediate(() => {
            if (!targetWin.isDestroyed()) {
              targetWin.focus();
              targetWin.webContents.focus();
            }
          });
        }
        if (res.canceled || !res.filePath) {
          return { ok: false, canceled: true };
        }
        const buf = Buffer.from(payload.dataBase64, 'base64');
        fs.writeFileSync(res.filePath, buf);
        return { ok: true, canceled: false, filePath: res.filePath };
      } catch (err) {
        return {
          ok: false,
          canceled: false,
          error: err instanceof Error ? err.message : 'No se pudo guardar el archivo.',
        };
      }
    }
  );

  ipcMain.handle('app:checkForUpdates', async () => {
    const currentVersion = app.getVersion();
    const token = getSetting('github_update_token', '').trim();

    interface GhAsset {
      id: number;
      name: string;
      size: number;
      browser_download_url: string;
    }
    interface GhRelease {
      tag_name?: string;
      name?: string;
      body?: string;
      published_at?: string;
      html_url?: string;
      assets?: GhAsset[];
    }

    const relRes = await fetchGitHubJson<GhRelease>(
      `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`,
      token
    );

    if (relRes.status === 200 && relRes.data?.tag_name) {
      const latestVersion = relRes.data.tag_name.replace(/^v/i, '');
      const exeAsset = (relRes.data.assets || []).find((a) =>
        a.name.toLowerCase().endsWith('.exe')
      );
      const ymlAsset = (relRes.data.assets || []).find(
        (a) => a.name.toLowerCase() === 'latest.yml'
      );
      const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
      return {
        ok: true,
        currentVersion,
        latestVersion,
        updateAvailable,
        source: 'release' as const,
        releaseName: relRes.data.name || `v${latestVersion}`,
        releaseNotes: relRes.data.body || '',
        publishedAt: relRes.data.published_at || '',
        htmlUrl: relRes.data.html_url || `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
        assetId: exeAsset?.id,
        assetName: exeAsset?.name,
        assetSizeBytes: exeAsset?.size,
        downloadUrl: exeAsset?.browser_download_url,
        latestYmlAssetId: ymlAsset?.id,
        latestYmlDownloadUrl: ymlAsset?.browser_download_url,
      };
    }

    // Fallback: check package.json on main branch in case a commit was pushed before a Release was built
    const pkgRes = await fetchGitHubJson<{ content?: string; html_url?: string }>(
      `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/package.json`,
      token
    );

    if (pkgRes.status === 200 && pkgRes.data?.content) {
      try {
        const decoded = Buffer.from(pkgRes.data.content.replace(/\n/g, ''), 'base64').toString('utf8');
        const pkgJson = JSON.parse(decoded) as { version?: string };
        const branchVersion = (pkgJson.version || currentVersion).trim();
        const updateAvailable = compareSemver(branchVersion, currentVersion) > 0;
        return {
          ok: true,
          currentVersion,
          latestVersion: branchVersion,
          updateAvailable,
          source: 'branch' as const,
          releaseName: `Versión en GitHub (${branchVersion})`,
          releaseNotes: updateAvailable
            ? 'Se detectó una nueva versión en GitHub (main). El instalador .exe se genera automáticamente en GitHub Releases (tarda ~3 min tras hacer push).'
            : 'Ya tienes instalada la última versión publicada en GitHub.',
          htmlUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
        };
      } catch {
        // fall through to error handling
      }
    }

    if (relRes.status === 404 || relRes.status === 401 || relRes.status === 403 || pkgRes.status === 404) {
      return {
        ok: false,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        needsToken: !token,
        htmlUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
        error: token
          ? 'No se pudo acceder a las versiones en GitHub. Verifica que el token tenga permiso de lectura (Contents / Releases) o que exista un Release publicado.'
          : 'El repositorio de GitHub es privado. Agrega un Token de GitHub (solo lectura) abajo para habilitar actualizaciones en 1 clic, o instala un archivo .exe local.',
      };
    }

    return {
      ok: false,
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      error:
        relRes.error ||
        pkgRes.error ||
        'No se pudo conectar con GitHub. Verifica tu conexión a internet.',
    };
  });

  ipcMain.handle(
    'app:downloadAndInstallUpdate',
    async (
      _event,
      payload: {
        downloadUrl?: string;
        assetId?: number;
        assetName?: string;
        version?: string;
        latestYmlAssetId?: number;
        latestYmlDownloadUrl?: string;
      }
    ) => {
      const token = getSetting('github_update_token', '').trim();
      const targetUrl =
        payload.assetId && token
          ? `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/assets/${payload.assetId}`
          : payload.downloadUrl || '';

      if (!targetUrl) {
        return { ok: false, error: 'Este release no contiene un instalador .exe descargable.' };
      }

      // Resolve latest.yml URL for mandatory SHA-512 verification
      let ymlTargetUrl =
        payload.latestYmlAssetId && token
          ? `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/assets/${payload.latestYmlAssetId}`
          : payload.latestYmlDownloadUrl || '';

      if (!ymlTargetUrl) {
        const relLookup = await fetchGitHubJson<{
          assets?: { id: number; name: string; browser_download_url: string }[];
        }>(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`, token);
        const ymlAsset = (relLookup.data?.assets || []).find(
          (a) => a.name.toLowerCase() === 'latest.yml'
        );
        if (ymlAsset) {
          ymlTargetUrl = token
            ? `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/assets/${ymlAsset.id}`
            : ymlAsset.browser_download_url;
        }
      }

      const safeName = (payload.assetName || `CuidandoTusPies-Update-${payload.version || 'latest'}.exe`).replace(
        /[^a-zA-Z0-9._-]/g,
        '_'
      );
      // Remove any older temporary update installers first so updates never accumulate on disk
      cleanupStaleUpdateInstallers(safeName);
      const destPath = path.join(os.tmpdir(), safeName);
      const headers: Record<string, string> = {};
      if (token) {
        headers.Authorization = `Bearer ${token}`;
        headers.Accept = 'application/octet-stream';
      }

      try {
        if (!ymlTargetUrl) {
          return {
            ok: false,
            error:
              'El release de GitHub no contiene el manifiesto latest.yml requerido para verificar la integridad SHA-512 del instalador.',
          };
        }

        const ymlText = await fetchTextWithRedirects(ymlTargetUrl, headers);
        const expectedSha512 = parseLatestYmlSha512(ymlText, payload.assetName);
        if (!expectedSha512) {
          return {
            ok: false,
            error: 'No se encontró una firma SHA-512 válida en latest.yml. Actualización abortada por seguridad.',
          };
        }

        await downloadFileWithRedirects(targetUrl, destPath, headers, (downloadedBytes, totalBytes) => {
          const percent = totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
          mainWindow?.webContents.send('app:updateProgress', {
            percent,
            downloadedBytes,
            totalBytes,
          });
        });

        const stat = fs.statSync(destPath);
        const magic = Buffer.alloc(2);
        const fd = fs.openSync(destPath, 'r');
        try {
          fs.readSync(fd, magic, 0, 2, 0);
        } finally {
          fs.closeSync(fd);
        }
        if (stat.size < 1024 * 1024 || magic.toString('ascii') !== 'MZ') {
          fs.rmSync(destPath, { force: true });
          return {
            ok: false,
            error: 'El archivo descargado no es un instalador de Windows válido.',
          };
        }

        // Mandatory byte-for-byte SHA-512 integrity check before executing the downloaded installer
        const integrity = await verifyFileSha512(destPath, expectedSha512);
        if (!integrity.ok) {
          fs.rmSync(destPath, { force: true });
          return {
            ok: false,
            error:
              'La verificación de integridad SHA-512 del instalador falló (archivo corrupto o alterado). Se eliminó el archivo descargado; intenta nuevamente.',
          };
        }

        // Authenticode check: block tampered/invalid signatures and enforce EXPECTED_PUBLISHER when configured
        const expectedPublisher = (
          process.env.EXPECTED_PUBLISHER || getSetting('updater_expected_publisher', '')
        ).trim();
        const authSig = checkWindowsAuthenticodeSignature(destPath);
        const authDecision = evaluateAuthenticodePolicy(authSig, {
          expectedPublisher,
          isLocalFile: false,
        });
        if (authDecision.action === 'block') {
          fs.rmSync(destPath, { force: true });
          return {
            ok: false,
            error: authDecision.reason || 'La verificación Authenticode bloqueó el instalador.',
          };
        }

        // Use electron-builder's native NSIS silent-update + auto-relaunch flags:
        // --updated (preserve user data & skip wizard), /S (silent install), --force-run (auto-relaunch updated app!)
        const args = app.isPackaged ? ['--updated', '/S', '--force-run'] : [];
        const child = spawn(destPath, args, {
          detached: true,
          stdio: 'ignore',
        });
        child.unref();

        setTimeout(() => {
          app.releaseSingleInstanceLock();
          shutdownResources();
          app.exit(0);
        }, 250);

        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'No se pudo descargar e iniciar el instalador.',
        };
      }
    }
  );

  ipcMain.handle('app:installLocalUpdateExe', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: 'Seleccionar instalador de actualización (.exe)',
      properties: ['openFile'],
      filters: [{ name: 'Instalador de Windows (.exe)', extensions: ['exe'] }],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    const exePath = result.filePaths[0];
    try {
      const stat = fs.statSync(exePath);
      const magic = Buffer.alloc(2);
      const fd = fs.openSync(exePath, 'r');
      try {
        fs.readSync(fd, magic, 0, 2, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (stat.size < 1024 || magic.toString('ascii') !== 'MZ') {
        return {
          ok: false,
          error: 'El archivo seleccionado no es un instalador ejecutable de Windows (.exe) válido.',
        };
      }

      const expectedPublisher = (
        process.env.EXPECTED_PUBLISHER || getSetting('updater_expected_publisher', '')
      ).trim();
      const authSig = checkWindowsAuthenticodeSignature(exePath);
      const authDecision = evaluateAuthenticodePolicy(authSig, {
        expectedPublisher,
        isLocalFile: true,
      });
      if (authDecision.action === 'block') {
        return {
          ok: false,
          error: authDecision.reason || 'La firma digital del instalador local es inválida.',
        };
      }
      if (authDecision.action === 'confirm_unsigned') {
        const confirmRes = await dialog.showMessageBox(mainWindow ?? undefined!, {
          type: 'warning',
          buttons: ['Cancelar', 'Instalar de todos modos'],
          defaultId: 0,
          cancelId: 0,
          title: 'Instalador sin firma digital',
          message: 'Este archivo .exe local no tiene firma digital Authenticode.',
          detail:
            authDecision.reason ||
            'Continúa únicamente si confías en el origen de este instalador.',
        });
        if (confirmRes.response !== 1) {
          return { ok: false, canceled: true };
        }
      }

      const args = app.isPackaged ? ['--updated', '/S', '--force-run'] : [];
      const child = spawn(exePath, args, {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      setTimeout(() => {
        app.releaseSingleInstanceLock();
        shutdownResources();
        app.exit(0);
      }, 250);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo iniciar el instalador seleccionado.',
      };
    }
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

  // Automatic WhatsApp Reminder Bot scheduler (checks every 15 minutes when enabled & in Mon-Sat schedule window)
  setTimeout(() => {
    void runScheduledWhatsAppBotIfNeeded();
  }, 12000);
  whatsappBotTimer = setInterval(() => {
    void runScheduledWhatsAppBotIfNeeded();
  }, 1000 * 60 * 15);

  // Sweep any leftover temporary update installers after startup so disk space is never wasted
  setTimeout(() => {
    cleanupStaleUpdateInstallers();
  }, 6000);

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
  if (whatsappBotTimer) {
    clearInterval(whatsappBotTimer);
    whatsappBotTimer = null;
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
