import Database from 'better-sqlite3';
import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { closeDb, getDataDir, getDb, getSetting, initDb, setSetting } from './db';

const SECRET_SETTING_KEYS = [
  'github_update_token',
  'confirmafy_ical_url',
  'mobile_bridge_token',
  'whatsapp_api_token',
] as const;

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

const REQUIRED_CORE_TABLES = ['users', 'patients', 'visits', 'tickets', 'app_settings'] as const;

/**
 * Opens a staged SQLite backup read-only and verifies structural integrity
 * (`PRAGMA quick_check = 'ok'`, empty `PRAGMA foreign_key_check`, and presence of core tables)
 * before any live file is touched.
 */
export function verifyBackupDbIntegrity(dbPath: string): void {
  const headerBuf = Buffer.alloc(16);
  const fd = fs.openSync(dbPath, 'r');
  try {
    fs.readSync(fd, headerBuf, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (!headerBuf.toString('utf8').startsWith('SQLite format 3')) {
    throw new Error('El archivo podologia.db dentro del respaldo está dañado o no es una base SQLite.');
  }

  let probe: Database.Database | null = null;
  try {
    probe = new Database(dbPath, { readonly: true, fileMustExist: true });

    const quickRows = probe.pragma('quick_check') as Array<Record<string, unknown>>;
    const firstQuick = quickRows[0] ? String(Object.values(quickRows[0])[0] ?? '').toLowerCase() : '';
    if (quickRows.length !== 1 || firstQuick !== 'ok') {
      throw new Error(
        `El archivo de respaldo falló la verificación de integridad SQLite (quick_check: ${firstQuick || 'error'}).`
      );
    }

    const fkRows = probe.pragma('foreign_key_check') as unknown[];
    if (Array.isArray(fkRows) && fkRows.length > 0) {
      throw new Error(
        `El respaldo contiene ${fkRows.length} inconsistencia(s) de claves foráneas y fue rechazado para proteger tus datos.`
      );
    }

    const existingTables = new Set(
      (
        probe
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as { name: string }[]
      ).map((r) => r.name)
    );
    const missing = REQUIRED_CORE_TABLES.filter((t) => !existingTables.has(t));
    if (missing.length > 0) {
      throw new Error(
        `El respaldo no es una base de datos válida de Cuidando Tus Pies (faltan tablas: ${missing.join(', ')}).`
      );
    }
  } finally {
    if (probe) {
      try {
        probe.close();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Best-effort non-fatal cleanup of stale `*.restore-bak*` artifacts left behind by
 * earlier interrupted or file-locked restores. Runs BEFORE `closeDb()` and never throws.
 */
function cleanupStaleRestoreBackups(
  dataDir: string,
  testHook?: (name: string) => void
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dataDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!/^(podologia\.db|uploads)\.restore-bak/i.test(entry.name)) {
      continue;
    }
    const targetPath = path.join(dataDir, entry.name);
    try {
      if (testHook) {
        testHook(entry.name);
      }
      fs.rmSync(targetPath, { recursive: entry.isDirectory(), force: true });
    } catch (err) {
      console.warn(
        `[backup] Non-fatal warning removing stale restore artifact "${entry.name}":`,
        err
      );
    }
  }
}

/**
 * Safely restores podologia.db + uploads/ from a .zip backup with full integrity verification
 * and an atomic recoverable rename-swap (.restore-bak-<timestamp>) that automatically rolls back
 * on any failure and guarantees SQLite is never left closed.
 */
export async function restoreFromBackupZip(
  zipPath: string,
  dataDir = getDataDir(),
  options?: {
    _testFailAfterSwap?: () => void;
    _testFailDuringCleanup?: () => void;
    _testFailStaleLeftoverCleanup?: (name: string) => void;
  }
): Promise<{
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

    // 1. Strictly verify staged DB integrity BEFORE touching any live file
    verifyBackupDbIntegrity(extractedDbPath);

    // Snapshot local device tokens before closeDb() so restoring a secret-scrubbed backup
    // onto the same clinic PC doesn't silently unlink the phone, GitHub updater, Confirmafy, or WhatsApp Bot.
    const preservedDeviceSecrets = new Map<string, string>();
    for (const key of SECRET_SETTING_KEYS) {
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

    // Best-effort cleanup of stale *.restore-bak* leftovers BEFORE closing SQLite.
    // Never throws — and each restore uses its own unique suffix so a locked stale leftover
    // can NEVER collide with or abort this restore.
    cleanupStaleRestoreBackups(dataDir, options?._testFailStaleLeftoverCleanup);

    const uniqueSuffix = `.restore-bak-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const liveDbPath = path.join(dataDir, 'podologia.db');
    const bakDbPath = path.join(dataDir, `podologia.db${uniqueSuffix}`);
    const liveUploads = path.join(dataDir, 'uploads');
    const bakUploads = path.join(dataDir, `uploads${uniqueSuffix}`);
    const hasExtractedUploads = fs.existsSync(extractedUploadsDir);

    let movedDb = false;
    let movedUploads = false;

    try {
      // Close DB cleanly inside the protected swap/rollback/finally block so SQLite is NEVER left closed.
      closeDb();

      for (const walFile of ['podologia.db-wal', 'podologia.db-shm']) {
        const p = path.join(dataDir, walFile);
        if (fs.existsSync(p)) {
          fs.unlinkSync(p);
        }
      }

      // 2. Move live files to unique .restore-bak-<timestamp> (atomic rename on same volume)
      if (fs.existsSync(liveDbPath)) {
        fs.renameSync(liveDbPath, bakDbPath);
        movedDb = true;
      }
      if (hasExtractedUploads && fs.existsSync(liveUploads)) {
        fs.renameSync(liveUploads, bakUploads);
        movedUploads = true;
      }

      // 3. Copy staged files into place
      fs.copyFileSync(extractedDbPath, liveDbPath);
      if (hasExtractedUploads) {
        copyDirRecursive(extractedUploadsDir, liveUploads);
      }

      if (options?._testFailAfterSwap) {
        options._testFailAfterSwap();
      }

      // 4. Open & validate restored DB in-process
      initDb(dataDir);

      // Re-apply preserved local device tokens if the restored backup had them scrubbed/blank
      for (const [key, val] of preservedDeviceSecrets.entries()) {
        if (getSetting(key, '').trim() === '') {
          setSetting(key, val);
        }
      }
    } catch (swapErr) {
      // Automatic rollback to original live data on ANY swap/init failure
      console.error('[backup] Restore swap failed; rolling back to original live data:', swapErr);
      try {
        closeDb();
      } catch {
        // ignore
      }
      for (const walFile of ['podologia.db-wal', 'podologia.db-shm']) {
        const p = path.join(dataDir, walFile);
        if (fs.existsSync(p)) {
          try {
            fs.unlinkSync(p);
          } catch {
            // ignore
          }
        }
      }
      if (movedDb) {
        try {
          if (fs.existsSync(liveDbPath)) fs.rmSync(liveDbPath, { force: true });
          if (fs.existsSync(bakDbPath)) fs.renameSync(bakDbPath, liveDbPath);
        } catch (rbErr) {
          console.error('[backup] Failed rolling back podologia.db:', rbErr);
        }
      }
      if (movedUploads) {
        try {
          if (fs.existsSync(liveUploads)) fs.rmSync(liveUploads, { recursive: true, force: true });
          if (fs.existsSync(bakUploads)) fs.renameSync(bakUploads, liveUploads);
        } catch (rbErr) {
          console.error('[backup] Failed rolling back uploads/:', rbErr);
        }
      }
      try {
        initDb(dataDir);
      } catch (reopenErr) {
        console.error('[backup] Failed reopening original DB after rollback:', reopenErr);
      }
      throw swapErr;
    } finally {
      // Guarantee SQLite is reopened before returning regardless of which path ran
      try {
        getDb();
      } catch {
        try {
          initDb(dataDir);
        } catch (finalReopenErr) {
          console.error('[backup] Final safeguard failed to reopen DB:', finalReopenErr);
        }
      }
    }

    // 5. Commit already succeeded — delete this attempt's .restore-bak artifacts OUTSIDE the rollback catch
    // in non-fatal try/catch blocks so a Windows file lock can NEVER roll back or erase the live DB.
    if (options?._testFailDuringCleanup) {
      try {
        options._testFailDuringCleanup();
      } catch (cleanupErr) {
        console.warn('[backup] Non-fatal warning cleaning .restore-bak after successful restore:', cleanupErr);
      }
    }
    if (movedDb && fs.existsSync(bakDbPath)) {
      try {
        fs.rmSync(bakDbPath, { force: true });
      } catch (cleanupErr) {
        console.warn('[backup] Non-fatal warning removing podologia.db.restore-bak:', cleanupErr);
      }
    }
    if (movedUploads && fs.existsSync(bakUploads)) {
      try {
        fs.rmSync(bakUploads, { recursive: true, force: true });
      } catch (cleanupErr) {
        console.warn('[backup] Non-fatal warning removing uploads.restore-bak:', cleanupErr);
      }
    }

    return { safetyBackupFilename: safety.filename };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}
