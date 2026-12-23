import Database from 'better-sqlite3';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { closeDb, getDataDir, getDb, getSetting, initDb, setSetting } from './db';

const SECRET_SETTING_KEYS = [
  'github_update_token',
  'confirmafy_ical_url',
  'mobile_bridge_token',
];

function scrubSecretsFromStagedDb(stagedDbPath: string): void {
  try {
    const tmpDb = new Database(stagedDbPath);
    const stmt = tmpDb.prepare("UPDATE app_settings SET value = '' WHERE key = ?");
    const tx = tmpDb.transaction(() => {
      for (const k of SECRET_SETTING_KEYS) {
        stmt.run(k);
      }
    });
    tx();
    tmpDb.close();
  } catch (err) {
    console.warn('[backup] Could not strip secret tokens from staged backup DB:', err);
  }
}

export interface BackupFileInfo {
  filename: string;
  fullPath: string;
  sizeBytes: number;
  createdAt: string;
  isAuto: boolean;
}

export interface StorageStats {
  dataDir: string;
  dbSizeBytes: number;
  uploadsSizeBytes: number;
  backupsSizeBytes: number;
  totalSizeBytes: number;
}

function getLocalStamp(): { date: string; stamp: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return { date: `${y}-${m}-${d}`, stamp: `${y}${m}${d}-${hh}${mm}${ss}` };
}

function getDirectorySizeBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    try {
      if (entry.isDirectory()) {
        total += getDirectorySizeBytes(full);
      } else if (entry.isFile()) {
        total += fs.statSync(full).size;
      }
    } catch {
      // ignore transient files
    }
  }
  return total;
}

function copyDirRecursive(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcFull = path.join(src, entry.name);
    const destFull = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcFull, destFull);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcFull, destFull);
    }
  }
}

function createZipFromFolder(sourceDir: string, zipPath: string): void {
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  if (fs.existsSync(zipPath)) {
    fs.unlinkSync(zipPath);
  }

  if (process.platform === 'win32') {
    try {
      // Windows 10/11 bsdtar supports -a (auto-format .zip) and is super fast
      execFileSync('tar.exe', ['-a', '-c', '-f', zipPath, '-C', sourceDir, '.'], {
        stdio: 'pipe',
      });
      if (fs.existsSync(zipPath) && fs.statSync(zipPath).size > 0) {
        return;
      }
    } catch {
      // fallback to PowerShell Compress-Archive
    }

    const escapedSrc = path.join(sourceDir, '*').replace(/'/g, "''");
    const escapedZip = zipPath.replace(/'/g, "''");
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -Path '${escapedSrc}' -DestinationPath '${escapedZip}' -Force`,
      ],
      { stdio: 'pipe' }
    );
    return;
  }

  execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: sourceDir, stdio: 'pipe' });
}

function extractZipToFolder(zipPath: string, targetDir: string): void {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  if (process.platform === 'win32') {
    try {
      execFileSync('tar.exe', ['-xf', zipPath, '-C', targetDir], { stdio: 'pipe' });
      return;
    } catch {
      const escapedZip = zipPath.replace(/'/g, "''");
      const escapedDest = targetDir.replace(/'/g, "''");
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedDest}' -Force`,
        ],
        { stdio: 'pipe' }
      );
      return;
    }
  }

  execFileSync('unzip', ['-q', '-o', zipPath, '-d', targetDir], { stdio: 'pipe' });
}

export function getBackupsDir(dataDir = getDataDir()): string {
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getStorageStats(dataDir = getDataDir()): StorageStats {
  let dbSizeBytes = 0;
  for (const name of ['podologia.db', 'podologia.db-wal', 'podologia.db-shm']) {
    const p = path.join(dataDir, name);
    try {
      if (fs.existsSync(p)) dbSizeBytes += fs.statSync(p).size;
    } catch {
      // ignore
    }
  }
  const uploadsSizeBytes = getDirectorySizeBytes(path.join(dataDir, 'uploads'));
  const backupsSizeBytes = getDirectorySizeBytes(path.join(dataDir, 'backups'));
  return {
    dataDir,
    dbSizeBytes,
    uploadsSizeBytes,
    backupsSizeBytes,
    totalSizeBytes: dbSizeBytes + uploadsSizeBytes + backupsSizeBytes,
  };
}

export function listLocalBackups(dataDir = getDataDir()): BackupFileInfo[] {
  const backupsDir = getBackupsDir(dataDir);
  const files = fs.readdirSync(backupsDir).filter((f) => f.toLowerCase().endsWith('.zip'));
  const result: BackupFileInfo[] = [];

  for (const filename of files) {
    const fullPath = path.join(backupsDir, filename);
    try {
      const stat = fs.statSync(fullPath);
      result.push({
        filename,
        fullPath,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
        isAuto: filename.startsWith('auto-respaldo-'),
      });
    } catch {
      // ignore
    }
  }

  result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return result;
}

/**
 * Creates a hot, crash-consistent SQLite backup (+ optional uploads/ copy) packaged into a .zip archive.
 * Supports lightweight dbOnly backups and optional stripping of secret tokens from exported snapshots.
 */
export async function createBackupZip(options?: {
  targetDir?: string;
  filename?: string;
  dataDir?: string;
  dbOnly?: boolean;
  excludeSecrets?: boolean;
}): Promise<BackupFileInfo> {
  const dataDir = options?.dataDir ?? getDataDir();
  const targetDir = options?.targetDir ? path.resolve(options.targetDir) : getBackupsDir(dataDir);
  fs.mkdirSync(targetDir, { recursive: true });

  const dbOnly = Boolean(options?.dbOnly);
  const excludeSecrets =
    options?.excludeSecrets !== undefined
      ? options.excludeSecrets
      : getSetting('backup_exclude_secrets', '1') === '1';

  const { stamp } = getLocalStamp();
  const filename =
    options?.filename ||
    (dbOnly ? `podologia-db-${stamp}.zip` : `podologia-respaldo-${stamp}.zip`);
  const zipPath = path.join(targetDir, filename);

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-backup-stage-'));
  try {
    const db = getDb();
    try {
      db.pragma('wal_checkpoint(PASSIVE)');
    } catch {
      // non-fatal
    }

    // Use better-sqlite3 native online backup API for 100% consistent snapshot
    const stagedDbPath = path.join(stageDir, 'podologia.db');
    await db.backup(stagedDbPath);
    if (excludeSecrets) {
      scrubSecretsFromStagedDb(stagedDbPath);
    }

    if (!dbOnly) {
      const uploadsSrc = path.join(dataDir, 'uploads');
      const uploadsDest = path.join(stageDir, 'uploads');
      if (fs.existsSync(uploadsSrc)) {
        copyDirRecursive(uploadsSrc, uploadsDest);
      } else {
        fs.mkdirSync(uploadsDest, { recursive: true });
      }
    }

    fs.writeFileSync(
      path.join(stageDir, 'backup-meta.json'),
      JSON.stringify(
        {
          app: 'Podologia Clinica - Cuidando Tus Pies',
          createdAt: new Date().toISOString(),
          sourceDataDir: dataDir,
          mode: dbOnly ? 'db_only' : 'full',
          secretsExcluded: excludeSecrets,
        },
        null,
        2
      ),
      'utf-8'
    );

    createZipFromFolder(stageDir, zipPath);
    const stat = fs.statSync(zipPath);
    return {
      filename,
      fullPath: zipPath,
      sizeBytes: stat.size,
      createdAt: stat.mtime.toISOString(),
      isAuto: filename.startsWith('auto-respaldo-'),
    };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

/**
 * Runs once per calendar day when automatic local backups are enabled.
 * In 'smart' mode (default): runs lightweight .db-only backups daily and a full .zip (with photos)
 * once a week (Sunday or if 7+ days since last full backup) so SSD space stays low even with 1+ GB of photos.
 */
export async function runAutoDailyBackupIfNeeded(dataDir = getDataDir()): Promise<BackupFileInfo | null> {
  try {
    const enabled = getSetting('auto_backup_enabled', '1') === '1';
    if (!enabled) return null;

    const { date } = getLocalStamp();
    const lastDate = getSetting('last_auto_backup_date', '');
    if (lastDate === date) return null;

    const retentionRaw = Number(getSetting('auto_backup_retention', '7'));
    const retention = Number.isFinite(retentionRaw) && retentionRaw >= 1 ? Math.min(90, Math.round(retentionRaw)) : 7;
    const mode = getSetting('auto_backup_mode', 'smart');

    const customDir = getSetting('auto_backup_dir', '').trim();
    let targetDir = getBackupsDir(dataDir);
    if (customDir) {
      try {
        fs.mkdirSync(customDir, { recursive: true });
        targetDir = customDir;
      } catch (dirErr) {
        console.warn(
          `[backup] Custom auto_backup_dir "${customDir}" unavailable; falling back to local backups/:`,
          dirErr
        );
      }
    }

    let dbOnly = false;
    if (mode === 'db_only') {
      dbOnly = true;
    } else if (mode === 'smart') {
      const isSunday = new Date().getDay() === 0;
      const lastFullDate = getSetting('last_auto_full_backup_date', '');
      let daysSinceFull = 999;
      if (lastFullDate && /^\d{4}-\d{2}-\d{2}$/.test(lastFullDate)) {
        const [y, m, d] = lastFullDate.split('-').map(Number);
        daysSinceFull = Math.floor((Date.now() - new Date(y, m - 1, d).getTime()) / (1000 * 60 * 60 * 24));
      }
      dbOnly = !isSunday && daysSinceFull < 7;
    }

    const filename = dbOnly ? `auto-respaldo-db-${date}.zip` : `auto-respaldo-${date}.zip`;
    const created = await createBackupZip({ dataDir, targetDir, filename, dbOnly });
    setSetting('last_auto_backup_date', date);
    if (!dbOnly) {
      setSetting('last_auto_full_backup_date', date);
    }

    // Prune older auto backups cleanly in SEPARATE pools so daily .db-only backups
    // NEVER push out and delete the latest full photo backups (auto-respaldo-YYYY-MM-DD.zip).
    try {
      const entries = fs.readdirSync(targetDir, { withFileTypes: true });
      const dbOnlyFiles = entries
        .filter((e) => e.isFile() && e.name.startsWith('auto-respaldo-db-') && e.name.toLowerCase().endsWith('.zip'))
        .map((e) => {
          const full = path.join(targetDir, e.name);
          return { fullPath: full, mtimeMs: fs.statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      const fullAutoFiles = entries
        .filter(
          (e) =>
            e.isFile() &&
            e.name.startsWith('auto-respaldo-') &&
            !e.name.startsWith('auto-respaldo-db-') &&
            e.name.toLowerCase().endsWith('.zip')
        )
        .map((e) => {
          const full = path.join(targetDir, e.name);
          return { fullPath: full, mtimeMs: fs.statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      if (dbOnlyFiles.length > retention) {
        for (const old of dbOnlyFiles.slice(retention)) {
          try {
            fs.unlinkSync(old.fullPath);
          } catch {
            // ignore
          }
        }
      }

      // Always keep at least the latest 2 full backups (with uploads/ photos) even when retention is 1-3 days
      const fullKeepCount = mode === 'full' ? Math.max(2, retention) : 2;
      if (fullAutoFiles.length > fullKeepCount) {
        for (const old of fullAutoFiles.slice(fullKeepCount)) {
          try {
            fs.unlinkSync(old.fullPath);
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore prune issues
    }

    console.log(`[backup] Automatic daily backup created: ${created.fullPath}`);
    return created;
  } catch (err) {
    console.warn('[backup] Automatic daily backup warning:', err);
    return null;
  }
}

/**
 * Safely restores podologia.db + uploads/ from a .zip backup.
 * Always creates a safety pre-restore snapshot before replacing live files.
 */
export async function restoreFromBackupZip(zipPath: string, dataDir = getDataDir()): Promise<{
  safetyBackupFilename: string;
}> {
  const resolvedZip = path.resolve(zipPath);
  if (!fs.existsSync(resolvedZip)) {
    throw new Error('El archivo de respaldo (.zip) seleccionado no existe.');
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-restore-stage-'));
  try {
    extractZipToFolder(resolvedZip, stageDir);

    // Locate podologia.db either at root or 1 level nested
    let extractedDbPath = path.join(stageDir, 'podologia.db');
    let extractedUploadsDir = path.join(stageDir, 'uploads');

    if (!fs.existsSync(extractedDbPath)) {
      const subDirs = fs
        .readdirSync(stageDir, { withFileTypes: true })
        .filter((e) => e.isDirectory());
      for (const sub of subDirs) {
        const candidate = path.join(stageDir, sub.name, 'podologia.db');
        if (fs.existsSync(candidate)) {
          extractedDbPath = candidate;
          extractedUploadsDir = path.join(stageDir, sub.name, 'uploads');
          break;
        }
      }
    }

    if (!fs.existsSync(extractedDbPath)) {
      throw new Error(
        'El archivo .zip seleccionado no contiene un respaldo válido (falta podologia.db).'
      );
    }

    // Validate SQLite header signature ("SQLite format 3\0")
    const headerBuf = Buffer.alloc(16);
    const fd = fs.openSync(extractedDbPath, 'r');
    try {
      fs.readSync(fd, headerBuf, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (!headerBuf.toString('utf8').startsWith('SQLite format 3')) {
      throw new Error('El archivo podologia.db dentro del respaldo está dañado o no es una base SQLite.');
    }

    // Snapshot local device tokens before closeDb() so restoring a secret-scrubbed backup
    // onto the same clinic PC doesn't silently unlink the phone, GitHub updater, or Confirmafy.
    const DEVICE_SECRET_KEYS = [
      'github_update_token',
      'confirmafy_ical_url',
      'mobile_bridge_token',
    ] as const;
    const preservedDeviceSecrets = new Map<string, string>();
    for (const key of DEVICE_SECRET_KEYS) {
      const existing = getSetting(key, '').trim();
      if (existing) {
        preservedDeviceSecrets.set(key, existing);
      }
    }

    // Create automatic safety snapshot before touching live data
    const { stamp } = getLocalStamp();
    const safety = await createBackupZip({
      dataDir,
      targetDir: getBackupsDir(dataDir),
      filename: `pre-restauracion-${stamp}.zip`,
    });

    // Close DB cleanly, swap files, and reopen DB in-process
    closeDb();

    for (const walFile of ['podologia.db-wal', 'podologia.db-shm']) {
      const p = path.join(dataDir, walFile);
      if (fs.existsSync(p)) {
        fs.unlinkSync(p);
      }
    }

    fs.copyFileSync(extractedDbPath, path.join(dataDir, 'podologia.db'));

    const liveUploads = path.join(dataDir, 'uploads');
    if (fs.existsSync(extractedUploadsDir)) {
      fs.rmSync(liveUploads, { recursive: true, force: true });
      copyDirRecursive(extractedUploadsDir, liveUploads);
    }

    initDb(dataDir);

    // Re-apply preserved local device tokens if the restored backup had them scrubbed/blank
    for (const [key, val] of preservedDeviceSecrets.entries()) {
      if (getSetting(key, '').trim() === '') {
        setSetting(key, val);
      }
    }

    return { safetyBackupFilename: safety.filename };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}
