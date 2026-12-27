import Database from 'better-sqlite3';
import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  buildUploadsInventorySnapshot,
  closeDb,
  getDataDir,
  getDb,
  getSetting,
  initDb,
  RESTORE_JOURNAL_FILENAME,
  setSetting,
  writeRestoreJournalAtomic,
  type RestoreJournalRecord,
} from './db';
import {
  normalizeWhatsAppPhone,
  setWhatsAppSchedulerSuspended,
} from './services/whatsappBot';

const SECRET_SETTING_KEYS = [
  'github_update_token',
  'confirmafy_ical_url',
  'mobile_bridge_token',
  'whatsapp_api_token',
] as const;

/**
 * B06: Strict date-pattern regexes for automatic backups.
 * Retention pruning MUST ONLY touch files matching these exact patterns — never user-named archives.
 */
export const AUTO_DB_ONLY_BACKUP_RE = /^auto-respaldo-db-\d{4}-\d{2}-\d{2}\.zip$/i;
export const AUTO_FULL_BACKUP_RE = /^auto-respaldo-\d{4}-\d{2}-\d{2}\.zip$/i;

export interface BackupMediaFileEntry {
  relativePath: string;
  sizeBytes: number;
  sha256: string;
}

export interface BackupMediaInventory {
  fileCount: number;
  totalBytes: number;
  files: BackupMediaFileEntry[];
}

export interface BackupManifestMeta {
  app?: string;
  appVersion?: string;
  schemaVersion?: number;
  createdAt?: string;
  sourceDataDir?: string;
  mode?: 'full' | 'db_only';
  secretsExcluded?: boolean;
  mediaInventory?: BackupMediaInventory | null;
  complete?: boolean;
  missingReferencedCount?: number;
  missingReferencedFiles?: string[];
}

export interface BackupFileInfo {
  filename: string;
  fullPath: string;
  sizeBytes: number;
  createdAt: string;
  isAuto: boolean;
  complete?: boolean;
  missingReferencedCount?: number;
  missingReferencedFiles?: string[];
}

export interface StorageStats {
  dataDir: string;
  dbSizeBytes: number;
  uploadsSizeBytes: number;
  backupsSizeBytes: number;
  totalSizeBytes: number;
}

export interface RestoreBackupOptions {
  allowDbOnlyFallback?: boolean;
  allowPartialMedia?: boolean;
  _testBeforeDbMoveAfterIntent?: () => void;
  _testAfterDbMoveBeforeJournal?: () => void;
  _testBeforeUploadsMoveAfterIntent?: () => void;
  _testAfterUploadsMoveBeforeJournal?: () => void;
  _testFailAfterSwap?: () => void;
  _testFailUploadsRollback?: () => void;
  _testFailDuringCleanup?: () => void;
  _testFailStageCleanup?: (stageDir: string) => void;
  _testFailStaleLeftoverCleanup?: (name: string) => void;
}

export interface RestoreBackupResult {
  safetyBackupFilename: string;
  cleanupWarnings: string[];
}

/**
 * B07: Fail-closed secret scrubbing + read-only post-scrub verification.
 * Never swallows errors; throws if scrubbing or verification fails so no un-scrubbed
 * ZIP can ever be published labelled as `secretsExcluded: true`.
 */
function scrubSecretsFromStagedDb(stagedDbPath: string, testFailHook?: () => void): void {
  if (testFailHook) {
    testFailHook();
  }

  let tmpDb: Database.Database | null = null;
  try {
    tmpDb = new Database(stagedDbPath);
    const stmt = tmpDb.prepare("UPDATE app_settings SET value = '' WHERE key = ?");
    const tx = tmpDb.transaction(() => {
      for (const k of SECRET_SETTING_KEYS) {
        stmt.run(k);
      }
    });
    tx();
  } finally {
    if (tmpDb) {
      tmpDb.close();
    }
  }

  // Reopen read-only and verify every secret key is absent or blank
  let verifyDb: Database.Database | null = null;
  try {
    verifyDb = new Database(stagedDbPath, { readonly: true, fileMustExist: true });
    const placeholders = SECRET_SETTING_KEYS.map(() => '?').join(', ');
    const rows = verifyDb
      .prepare(`SELECT key, value FROM app_settings WHERE key IN (${placeholders})`)
      .all(...SECRET_SETTING_KEYS) as Array<{ key: string; value: string }>;

    const remaining = rows.filter((r) => typeof r.value === 'string' && r.value.trim().length > 0);
    if (remaining.length > 0) {
      throw new Error(
        `No se pudieron limpiar los tokens confidenciales del respaldo temporal (${remaining
          .map((r) => r.key)
          .join(', ')}). El respaldo fue cancelado para proteger tus credenciales.`
      );
    }
  } finally {
    if (verifyDb) {
      verifyDb.close();
    }
  }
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

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest('hex');
}

/**
 * B03: Walks an uploads directory deterministically and produces a verified media inventory
 * with relative POSIX paths, byte sizes, and SHA-256 digests.
 */
export function buildMediaInventory(uploadsDir: string): BackupMediaInventory {
  const files: BackupMediaFileEntry[] = [];
  if (!fs.existsSync(uploadsDir)) {
    return { fileCount: 0, totalBytes: 0, files: [] };
  }

  const walk = (dir: string, relPrefix: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        const st = fs.statSync(full);
        files.push({
          relativePath: rel,
          sizeBytes: st.size,
          sha256: sha256File(full),
        });
      }
    }
  };

  walk(uploadsDir, '');
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);
  return {
    fileCount: files.length,
    totalBytes,
    files,
  };
}

export interface ZipCentralDirectorySummary {
  entries: string[];
  entryCount: number;
}

/**
 * Pure-Node PKWARE ZIP Central Directory / EOCD parser.
 * Locates the End-of-Central-Directory record (`PK\x05\x06`), handles ZIP64 if present,
 * and enumerates every entry path recorded in the central directory.
 */
export function inspectZipCentralDirectory(zipFilePath: string): ZipCentralDirectorySummary {
  if (!fs.existsSync(zipFilePath)) {
    throw new Error('No se encontró el archivo de respaldo (.zip) para validar.');
  }
  const st = fs.statSync(zipFilePath);
  const fileSize = st.size;
  if (fileSize < 22) {
    throw new Error('El archivo de respaldo (.zip) está vacío o truncado.');
  }

  const fd = fs.openSync(zipFilePath, 'r');
  try {
    const tailLen = Math.min(fileSize, 65557);
    const tailOffset = fileSize - tailLen;
    const tailBuf = Buffer.alloc(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, tailOffset);

    let eocdPos = -1;
    for (let pos = tailLen - 22; pos >= 0; pos--) {
      if (tailBuf.readUInt32LE(pos) === 0x06054b50) {
        const commentLen = tailBuf.readUInt16LE(pos + 20);
        if (pos + 22 + commentLen === tailLen) {
          eocdPos = pos;
          break;
        }
      }
    }
    if (eocdPos < 0) {
      throw new Error(
        'El archivo de respaldo (.zip) no contiene un registro central válido (EOCD PK\\x05\\x06).'
      );
    }

    let totalEntries = tailBuf.readUInt16LE(eocdPos + 10);
    let cdSize = tailBuf.readUInt32LE(eocdPos + 12);
    let cdOffset = tailBuf.readUInt32LE(eocdPos + 16);

    // Support ZIP64 EOCD when archive exceeds 32-bit fields
    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locatorPos = eocdPos - 20;
      if (locatorPos >= 0 && tailBuf.readUInt32LE(locatorPos) === 0x07064b50) {
        const zip64EocdOffset = Number(tailBuf.readBigUInt64LE(locatorPos + 8));
        if (zip64EocdOffset >= 0 && zip64EocdOffset + 56 <= fileSize) {
          const z64 = Buffer.alloc(56);
          fs.readSync(fd, z64, 0, 56, zip64EocdOffset);
          if (z64.readUInt32LE(0) === 0x06064b50) {
            totalEntries = Number(z64.readBigUInt64LE(32));
            cdSize = Number(z64.readBigUInt64LE(40));
            cdOffset = Number(z64.readBigUInt64LE(48));
          }
        }
      }
    }

    if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > fileSize) {
      throw new Error('El directorio central del archivo .zip está dañado o fuera de rango.');
    }

    const cdBuf = Buffer.alloc(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);

    const entries: string[] = [];
    let cursor = 0;
    while (cursor + 46 <= cdBuf.length) {
      const sig = cdBuf.readUInt32LE(cursor);
      if (sig !== 0x02014b50) {
        throw new Error('Entrada corrupta detectada en el directorio central del archivo .zip.');
      }
      const nameLen = cdBuf.readUInt16LE(cursor + 28);
      const extraLen = cdBuf.readUInt16LE(cursor + 30);
      const commentLen = cdBuf.readUInt16LE(cursor + 32);
      const nameStart = cursor + 46;
      const nameEnd = nameStart + nameLen;
      if (nameEnd > cdBuf.length) {
        throw new Error('Nombre de entrada truncado en el directorio central del archivo .zip.');
      }
      entries.push(cdBuf.toString('utf8', nameStart, nameEnd));
      cursor = nameEnd + extraLen + commentLen;
    }

    if (entries.length === 0 || (totalEntries > 0 && entries.length !== totalEntries)) {
      throw new Error(
        `El conteo de entradas del archivo .zip no coincide (esperado ${totalEntries}, leído ${entries.length}).`
      );
    }

    return { entries, entryCount: entries.length };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Verifies that a file exists, is non-empty (>= 22 bytes), and starts with a valid ZIP signature
 * (`PK\x03\x04` local file header or `PK\x05\x06` empty archive EOCD).
 */
function verifyZipMagicHeader(zipFilePath: string): void {
  if (!fs.existsSync(zipFilePath)) {
    throw new Error('No se generó el archivo temporal de respaldo (.zip).');
  }
  const st = fs.statSync(zipFilePath);
  if (st.size < 22) {
    throw new Error('El archivo temporal de respaldo (.zip) está vacío o truncado.');
  }
  const magic = Buffer.alloc(4);
  const fd = fs.openSync(zipFilePath, 'r');
  try {
    fs.readSync(fd, magic, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  const isLocalHeader = magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x03 && magic[3] === 0x04;
  const isEmptyEocd = magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x05 && magic[3] === 0x06;
  if (!isLocalHeader && !isEmptyEocd) {
    throw new Error('El archivo temporal de respaldo no tiene una cabecera ZIP válida.');
  }
}

/**
 * Validates that a freshly generated backup .zip has a valid magic header, EOCD central directory,
 * Windows Explorer-compatible entry paths (no leading `./`, `.\`, `/`, `\`, or `.` root entry),
 * and contains all required top-level files (e.g. `podologia.db` and `backup-meta.json`).
 */
function verifyGeneratedZipIntegrity(
  zipFilePath: string,
  requiredTopLevelFiles: string[]
): ZipCentralDirectorySummary {
  verifyZipMagicHeader(zipFilePath);
  const summary = inspectZipCentralDirectory(zipFilePath);

  const normalizedSet = new Set<string>();
  for (const rawName of summary.entries) {
    if (
      !rawName ||
      rawName === '.' ||
      rawName === './' ||
      rawName === '.\\' ||
      rawName.startsWith('./') ||
      rawName.startsWith('.\\') ||
      rawName.startsWith('/') ||
      rawName.startsWith('\\') ||
      /(^|[\\/])\.\.([\\/]|$)/.test(rawName)
    ) {
      throw new Error(
        `El respaldo .zip contiene una ruta incompatible con el Explorador de Windows: "${rawName}".`
      );
    }
    normalizedSet.add(rawName.replace(/\\/g, '/').replace(/\/+$/, ''));
  }

  for (const reqFile of requiredTopLevelFiles) {
    const normReq = reqFile.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!normalizedSet.has(normReq)) {
      throw new Error(
        `El archivo de respaldo .zip no contiene la entrada requerida "${normReq}".`
      );
    }
  }

  return summary;
}

/**
 * Atomically publishes `tmpPath` onto `destPath` on the same directory/volume without ever
 * destroying an existing valid `destPath` if the swap fails.
 */
function atomicReplaceFile(tmpPath: string, destPath: string): void {
  try {
    fs.renameSync(tmpPath, destPath);
    return;
  } catch (renameErr) {
    // On some Windows filesystems, renameSync over an existing target may fail with EEXIST/EPERM.
    // Perform a safe 2-step same-volume swap with rollback so destPath is never lost.
    if (!fs.existsSync(destPath)) {
      throw renameErr;
    }
    const prevPath = `${destPath}.prev-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    fs.renameSync(destPath, prevPath);
    try {
      fs.renameSync(tmpPath, destPath);
    } catch (swapErr) {
      // Roll back original destPath immediately
      try {
        if (!fs.existsSync(destPath) && fs.existsSync(prevPath)) {
          fs.renameSync(prevPath, destPath);
        }
      } catch {
        // ignore
      }
      throw swapErr;
    }
    try {
      fs.unlinkSync(prevPath);
    } catch {
      // non-fatal cleanup
    }
  }
}

/**
 * B08 + v1.6.14: Atomic temp-file ZIP creation with Windows Explorer compatibility.
 * Writes the new archive to a unique temporary file in the destination directory, passes explicit
 * top-level entry names (NEVER `.` so entries never receive `./` prefixes that break Windows
 * Explorer `zipfldr.dll`), validates both the ZIP magic header and EOCD central directory, and
 * atomically swaps it into `zipPath`. Never deletes or corrupts an existing valid archive at
 * `zipPath` if compression or disk I/O fails.
 */
function createZipFromFolder(
  sourceDir: string,
  zipPath: string,
  testFailHook?: () => void
): void {
  const destDir = path.dirname(zipPath);
  fs.mkdirSync(destDir, { recursive: true });

  const topLevelEntries = fs.readdirSync(sourceDir);
  if (topLevelEntries.length === 0) {
    throw new Error('La carpeta temporal de respaldo está vacía; no se puede crear el .zip.');
  }
  const requiredTopLevelFiles = topLevelEntries.filter((name) => {
    try {
      return fs.statSync(path.join(sourceDir, name)).isFile();
    } catch {
      return false;
    }
  });
  if (fs.existsSync(path.join(sourceDir, 'podologia.db')) && !requiredTopLevelFiles.includes('podologia.db')) {
    requiredTopLevelFiles.push('podologia.db');
  }
  if (
    fs.existsSync(path.join(sourceDir, 'backup-meta.json')) &&
    !requiredTopLevelFiles.includes('backup-meta.json')
  ) {
    requiredTopLevelFiles.push('backup-meta.json');
  }

  const tmpZipPath = path.join(
    destDir,
    `${path.basename(zipPath)}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.zip`
  );

  try {
    if (process.platform === 'win32') {
      const canonicalSourceDir = fs.realpathSync.native(sourceDir);
      let compressed = false;
      try {
        // Primary on Windows: native .NET ZipArchive writing standard PKZIP entries with POSIX '/'
        // separators and ZERO './' prefixes — 100% compatible with Windows 10/11/Server Explorer
        // (zipfldr.dll), PowerShell Expand-Archive, .NET ZipFile, tar.exe, and Unix unzip
        // (avoids older Windows bsdtar 3.5.2 archive compatibility quirks).
        const escapedSrc = canonicalSourceDir.replace(/'/g, "''");
        const escapedZip = tmpZipPath.replace(/'/g, "''");
        const psScript = [
          "$ErrorActionPreference = 'Stop'",
          'Add-Type -AssemblyName System.IO.Compression',
          'Add-Type -AssemblyName System.IO.Compression.FileSystem',
          `$src = [System.IO.Path]::GetFullPath('${escapedSrc}').TrimEnd([char]92, [char]47)`,
          '$base = $src + [System.IO.Path]::DirectorySeparatorChar',
          `$za = [System.IO.Compression.ZipFile]::Open('${escapedZip}', [System.IO.Compression.ZipArchiveMode]::Create)`,
          'try {',
          '  Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object {',
          '    $rel = $_.FullName.Substring($base.Length).Replace([char]92, [char]47)',
          '    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($za, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null',
          '  }',
          '  Get-ChildItem -LiteralPath $src -Recurse -Directory | ForEach-Object {',
          '    if ((Get-ChildItem -LiteralPath $_.FullName -Force | Measure-Object).Count -eq 0) {',
          '      $relDir = $_.FullName.Substring($base.Length).Replace([char]92, [char]47).TrimEnd([char]47) + [char]47',
          '      $za.CreateEntry($relDir) | Out-Null',
          '    }',
          '  }',
          '} finally { $za.Dispose() }',
        ].join('; ');
        execFileSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', psScript],
          { stdio: 'pipe' }
        );
        verifyGeneratedZipIntegrity(tmpZipPath, requiredTopLevelFiles);
        compressed = true;
      } catch {
        // Clean any partial tmp before tar.exe explicit-entry fallback
        try {
          if (fs.existsSync(tmpZipPath)) fs.unlinkSync(tmpZipPath);
        } catch {
          // ignore
        }
      }

      if (!compressed) {
        // Fallback: pass explicit top-level entries (NEVER `.`) to bsdtar
        execFileSync(
          'tar.exe',
          ['-a', '-c', '-f', tmpZipPath, '-C', canonicalSourceDir, ...topLevelEntries],
          { stdio: 'pipe' }
        );
      }
    } else {
      execFileSync('zip', ['-r', '-q', tmpZipPath, ...topLevelEntries], {
        cwd: sourceDir,
        stdio: 'pipe',
      });
    }

    if (testFailHook) {
      testFailHook();
    }

    verifyGeneratedZipIntegrity(tmpZipPath, requiredTopLevelFiles);
    atomicReplaceFile(tmpZipPath, zipPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpZipPath)) {
        fs.unlinkSync(tmpZipPath);
      }
    } catch {
      // ignore cleanup errors on temp file
    }
    throw err;
  }
}

function extractZipToFolder(zipPath: string, targetDir: string): void {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  if (process.platform === 'win32') {
    const canonicalTarget = fs.realpathSync.native(targetDir);
    try {
      execFileSync('tar.exe', ['-xf', zipPath, '-C', canonicalTarget], { stdio: 'pipe' });
      return;
    } catch {
      const escapedZip = zipPath.replace(/'/g, "''");
      const escapedDest = canonicalTarget.replace(/'/g, "''");
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${escapedZip}', '${escapedDest}')`,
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
        isAuto: AUTO_DB_ONLY_BACKUP_RE.test(filename) || AUTO_FULL_BACKUP_RE.test(filename),
      });
    } catch {
      // ignore
    }
  }

  result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return result;
}

/**
 * B04: Best-effort sweep of old temporary `podologia-restore-stage-*` directories in os.tmpdir()
 * left behind by prior Windows file-locked cleanups (only sweeps folders older than 1 hour).
 */
export function cleanupStaleTempRestoreStages(maxAgeMs = 60 * 60 * 1000): void {
  try {
    const tmpDir = os.tmpdir();
    const now = Date.now();
    const entries = fs.readdirSync(tmpDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('podologia-restore-stage-')) {
        continue;
      }
      const fullPath = path.join(tmpDir, entry.name);
      try {
        const st = fs.statSync(fullPath);
        if (now - st.mtimeMs >= maxAgeMs) {
          fs.rmSync(fullPath, { recursive: true, force: true });
        }
      } catch {
        // non-fatal
      }
    }
  } catch {
    // non-fatal
  }
}

/**
 * Creates a hot, crash-consistent SQLite backup (+ optional uploads/ copy with B03 mediaInventory)
 * packaged atomically (B08) into a .zip archive with fail-closed secret scrubbing (B07).
 */
export async function createBackupZip(options?: {
  targetDir?: string;
  filename?: string;
  incompleteFilename?: string;
  dataDir?: string;
  dbOnly?: boolean;
  excludeSecrets?: boolean;
  _testFailSecretScrub?: () => void;
  _testFailZipCreation?: () => void;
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
  const baseFilename =
    options?.filename ||
    (dbOnly ? `podologia-db-${stamp}.zip` : `podologia-respaldo-${stamp}.zip`);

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

    // B07: Fail closed — scrub AND verify read-only before marking secretsExcluded: true
    let secretsVerifiedExcluded = false;
    if (excludeSecrets) {
      scrubSecretsFromStagedDb(stagedDbPath, options?._testFailSecretScrub);
      secretsVerifiedExcluded = true;
    }

    let mediaInventory: BackupMediaInventory | null = null;
    let missingDbRefs: string[] = [];
    if (!dbOnly) {
      const uploadsSrc = path.join(dataDir, 'uploads');
      const uploadsDest = path.join(stageDir, 'uploads');
      if (fs.existsSync(uploadsSrc)) {
        copyDirRecursive(uploadsSrc, uploadsDest);
      } else {
        fs.mkdirSync(uploadsDest, { recursive: true });
      }
      mediaInventory = buildMediaInventory(uploadsDest);
      // v1.6.17 #4: Verify all DB-referenced media files exist in staged uploads/
      missingDbRefs = findMissingDbReferencedMedia(stagedDbPath, uploadsDest);
    }

    const isComplete = dbOnly ? true : missingDbRefs.length === 0;
    const missingPreview = missingDbRefs.slice(0, 50);
    const filename =
      !isComplete && options?.incompleteFilename ? options.incompleteFilename : baseFilename;
    const zipPath = path.join(targetDir, filename);

    const meta: BackupManifestMeta = {
      app: 'Podologia Clinica - Cuidando Tus Pies',
      schemaVersion: 2,
      createdAt: new Date().toISOString(),
      sourceDataDir: dataDir,
      mode: dbOnly ? 'db_only' : 'full',
      secretsExcluded: secretsVerifiedExcluded,
      ...(dbOnly
        ? {}
        : {
            mediaInventory,
            complete: isComplete,
            missingReferencedCount: missingDbRefs.length,
            missingReferencedFiles: missingPreview,
          }),
    };

    fs.writeFileSync(path.join(stageDir, 'backup-meta.json'), JSON.stringify(meta, null, 2), 'utf-8');

    // B08: Atomic temp-file ZIP creation
    createZipFromFolder(stageDir, zipPath, options?._testFailZipCreation);
    const stat = fs.statSync(zipPath);
    return {
      filename,
      fullPath: zipPath,
      sizeBytes: stat.size,
      createdAt: stat.mtime.toISOString(),
      isAuto: AUTO_DB_ONLY_BACKUP_RE.test(filename) || AUTO_FULL_BACKUP_RE.test(filename),
      complete: isComplete,
      missingReferencedCount: missingDbRefs.length,
      missingReferencedFiles: missingPreview,
    };
  } finally {
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch {
      // non-fatal staging cleanup
    }
  }
}

/**
 * B06: Prunes older automatic backups strictly matching the exact app-generated date patterns:
 *  - Daily DB-only pool: `/^auto-respaldo-db-\d{4}-\d{2}-\d{2}\.zip$/i`
 *  - Full auto pool:     `/^auto-respaldo-\d{4}-\d{2}-\d{2}\.zip$/i`
 * Never deletes user-named files (e.g. `auto-respaldo-personal.zip`, `pre-restauracion-*.zip`, etc.).
 */
export function pruneAutoBackups(
  targetDir: string,
  retention: number,
  mode: string
): { deletedFiles: string[] } {
  const deletedFiles: string[] = [];
  if (!fs.existsSync(targetDir)) return { deletedFiles };

  const safeRetention = Math.max(1, Math.min(90, Math.round(retention || 7)));

  try {
    const entries = fs.readdirSync(targetDir, { withFileTypes: true });

    const dbOnlyFiles = entries
      .filter((e) => e.isFile() && AUTO_DB_ONLY_BACKUP_RE.test(e.name))
      .map((e) => {
        const full = path.join(targetDir, e.name);
        return { name: e.name, fullPath: full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.name.localeCompare(a.name) || b.mtimeMs - a.mtimeMs);

    const fullAutoFiles = entries
      .filter((e) => e.isFile() && AUTO_FULL_BACKUP_RE.test(e.name))
      .map((e) => {
        const full = path.join(targetDir, e.name);
        return { name: e.name, fullPath: full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.name.localeCompare(a.name) || b.mtimeMs - a.mtimeMs);

    if (dbOnlyFiles.length > safeRetention) {
      for (const old of dbOnlyFiles.slice(safeRetention)) {
        try {
          fs.unlinkSync(old.fullPath);
          deletedFiles.push(old.name);
        } catch {
          // ignore
        }
      }
    }

    // Always keep at least the latest 2 full backups (with uploads/ photos) even when retention is 1-3 days
    const fullKeepCount = mode === 'full' ? Math.max(2, safeRetention) : 2;
    if (fullAutoFiles.length > fullKeepCount) {
      for (const old of fullAutoFiles.slice(fullKeepCount)) {
        try {
          fs.unlinkSync(old.fullPath);
          deletedFiles.push(old.name);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore prune issues
  }

  return { deletedFiles };
}

function computeShouldBeDbOnly(mode: string, lastFullDate: string): boolean {
  if (mode === 'db_only') return true;
  if (mode === 'full') return false;
  // 'smart' mode: full on Sunday or when >= 7 days since last full backup
  const isSunday = new Date().getDay() === 0;
  let daysSinceFull = 999;
  if (lastFullDate && /^\d{4}-\d{2}-\d{2}$/.test(lastFullDate)) {
    const [y, m, d] = lastFullDate.split('-').map(Number);
    daysSinceFull = Math.floor(
      (Date.now() - new Date(y, m - 1, d).getTime()) / (1000 * 60 * 60 * 24)
    );
  }
  return !isSunday && daysSinceFull < 7;
}

/**
 * B05: Normalizes a custom backup destination path for reliable equality checks across runs
 * (case-insensitive on Windows).
 */
export function normalizeBackupDirPath(rawDir: string): string {
  const trimmed = rawDir.trim();
  if (!trimmed) return '';
  const resolved = path.resolve(trimmed);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * B05: Runs automatic daily backup with independent tracking for local vs custom/USB destinations,
 * keyed by normalized custom destination path so switching USB drives/folders same day immediately
 * creates a verified full backup at the new path.
 */
export async function runAutoDailyBackupIfNeeded(
  dataDir = getDataDir()
): Promise<BackupFileInfo | null> {
  try {
    // Best-effort sweep of stale leftovers on periodic auto-backup runs
    cleanupStaleTempRestoreStages();
    if (!fs.existsSync(path.join(dataDir, RESTORE_JOURNAL_FILENAME))) {
      cleanupStaleRestoreBackups(dataDir);
    }

    const enabled = getSetting('auto_backup_enabled', '1') === '1';
    if (!enabled) return null;

    const { date } = getLocalStamp();
    const retentionRaw = Number(getSetting('auto_backup_retention', '7'));
    const retention =
      Number.isFinite(retentionRaw) && retentionRaw >= 1 ? Math.min(90, Math.round(retentionRaw)) : 7;
    const mode = getSetting('auto_backup_mode', 'smart');
    const customDir = getSetting('auto_backup_dir', '').trim();

    if (customDir) {
      const normalizedCustomDir = normalizeBackupDirPath(customDir);
      const lastCustomDir = getSetting('last_auto_backup_custom_dir', '');
      const destinationChanged = normalizedCustomDir !== lastCustomDir;

      const lastCustomDate = destinationChanged ? '' : getSetting('last_auto_backup_custom_date', '');
      const lastCustomFullDate = destinationChanged
        ? ''
        : getSetting('last_auto_full_backup_custom_date', '');
      const pendingMode = destinationChanged ? '' : getSetting('pending_custom_backup_mode', '');
      const customNeedsBackup = destinationChanged || lastCustomDate !== date || pendingMode !== '';

      if (!customNeedsBackup) {
        return null;
      }

      // Probe custom/USB destination availability
      let customAvailable = false;
      try {
        // Ensure parent drive/root exists on Windows before attempting mkdirSync on a missing drive letter
        fs.mkdirSync(customDir, { recursive: true });
        fs.accessSync(customDir, fs.constants.W_OK);
        customAvailable = true;
      } catch (dirErr) {
        console.warn(
          `[backup] Custom auto_backup_dir "${customDir}" unavailable; marking USB backup pending and falling back to local backups/:`,
          dirErr
        );
      }

      const dueCustomDbOnly =
        pendingMode === 'full'
          ? false
          : computeShouldBeDbOnly(mode, lastCustomFullDate);

      if (customAvailable) {
        const filename = dueCustomDbOnly
          ? `auto-respaldo-db-${date}.zip`
          : `auto-respaldo-${date}.zip`;
        const created = await createBackupZip({
          dataDir,
          targetDir: customDir,
          filename,
          incompleteFilename: !dueCustomDbOnly ? `auto-respaldo-incompleto-${date}.zip` : undefined,
          dbOnly: dueCustomDbOnly,
        });

        if (!dueCustomDbOnly && created.complete === false) {
          const missingCount = created.missingReferencedCount ?? 0;
          const preview = (created.missingReferencedFiles ?? []).slice(0, 5).join(', ');
          setSetting(
            'last_backup_warning',
            `Respaldo automático del ${date} incompleto (${created.filename}): faltan ${missingCount} archivo(s) referenciado(s) en uploads/${preview ? ` (${preview})` : ''}. Se conservaron los respaldos completos anteriores válidos.`
          );
          console.warn(
            `[backup] Incomplete auto external backup (${created.filename}): ${missingCount} missing DB-referenced file(s); dates NOT advanced and prior full backups preserved.`
          );
          return created;
        }

        if (!dueCustomDbOnly) {
          setSetting('last_backup_warning', '');
        }
        setSetting('last_auto_backup_custom_dir', normalizedCustomDir);
        setSetting('last_auto_backup_custom_date', date);
        setSetting('last_auto_backup_date', date);
        if (!dueCustomDbOnly) {
          setSetting('last_auto_full_backup_custom_date', date);
          setSetting('last_auto_full_backup_date', date);
        }
        setSetting('usb_backup_pending', '0');
        setSetting('pending_custom_backup_mode', '');

        pruneAutoBackups(customDir, retention, mode);
        console.log(`[backup] Automatic daily external/USB backup created: ${created.fullPath}`);
        return created;
      }

      // Custom/USB destination unavailable -> mark pending, NEVER advance custom dates!
      setSetting('usb_backup_pending', '1');
      const nextPendingMode = !dueCustomDbOnly || pendingMode === 'full' ? 'full' : 'db_only';
      setSetting('pending_custom_backup_mode', nextPendingMode);

      const lastLocalDate = getSetting('last_auto_backup_local_date', '');
      if (lastLocalDate === date) {
        // Local fallback already succeeded today; external copy remains pending until USB reconnects
        return null;
      }

      const localDir = getBackupsDir(dataDir);
      const lastLocalFullDate =
        getSetting('last_auto_full_backup_local_date', '') ||
        getSetting('last_auto_full_backup_date', '');
      const localDbOnly = computeShouldBeDbOnly(mode, lastLocalFullDate);
      const localFilename = localDbOnly
        ? `auto-respaldo-db-${date}.zip`
        : `auto-respaldo-${date}.zip`;

      const localCreated = await createBackupZip({
        dataDir,
        targetDir: localDir,
        filename: localFilename,
        incompleteFilename: !localDbOnly ? `auto-respaldo-incompleto-${date}.zip` : undefined,
        dbOnly: localDbOnly,
      });

      if (!localDbOnly && localCreated.complete === false) {
        const missingCount = localCreated.missingReferencedCount ?? 0;
        const preview = (localCreated.missingReferencedFiles ?? []).slice(0, 5).join(', ');
        setSetting(
          'last_backup_warning',
          `Respaldo automático local del ${date} incompleto (${localCreated.filename}): faltan ${missingCount} archivo(s) referenciado(s) en uploads/${preview ? ` (${preview})` : ''}. Se conservaron los respaldos completos anteriores válidos.`
        );
        console.warn(
          `[backup] Incomplete local fallback auto backup (${localCreated.filename}): ${missingCount} missing DB-referenced file(s); dates NOT advanced and prior full backups preserved.`
        );
        return localCreated;
      }

      if (!localDbOnly) {
        setSetting('last_backup_warning', '');
      }
      setSetting('last_auto_backup_local_date', date);
      setSetting('last_auto_backup_date', date);
      if (!localDbOnly) {
        setSetting('last_auto_full_backup_local_date', date);
        setSetting('last_auto_full_backup_date', date);
      }

      pruneAutoBackups(localDir, retention, mode);
      console.log(
        `[backup] Automatic local fallback backup created (USB/external copy pending): ${localCreated.fullPath}`
      );
      return localCreated;
    }

    // Standard local-only mode (no customDir configured)
    if (getSetting('usb_backup_pending', '0') === '1') {
      setSetting('usb_backup_pending', '0');
      setSetting('pending_custom_backup_mode', '');
    }

    const lastLocalDate =
      getSetting('last_auto_backup_local_date', '') || getSetting('last_auto_backup_date', '');
    if (lastLocalDate === date) return null;

    const targetDir = getBackupsDir(dataDir);
    const lastFullDate =
      getSetting('last_auto_full_backup_local_date', '') ||
      getSetting('last_auto_full_backup_date', '');
    const dbOnly = computeShouldBeDbOnly(mode, lastFullDate);

    const filename = dbOnly ? `auto-respaldo-db-${date}.zip` : `auto-respaldo-${date}.zip`;
    const created = await createBackupZip({
      dataDir,
      targetDir,
      filename,
      incompleteFilename: !dbOnly ? `auto-respaldo-incompleto-${date}.zip` : undefined,
      dbOnly,
    });

    if (!dbOnly && created.complete === false) {
      const missingCount = created.missingReferencedCount ?? 0;
      const preview = (created.missingReferencedFiles ?? []).slice(0, 5).join(', ');
      setSetting(
        'last_backup_warning',
        `Respaldo automático del ${date} incompleto (${created.filename}): faltan ${missingCount} archivo(s) referenciado(s) en uploads/${preview ? ` (${preview})` : ''}. Se conservaron los respaldos completos anteriores válidos.`
      );
      console.warn(
        `[backup] Incomplete auto backup (${created.filename}): ${missingCount} missing DB-referenced file(s); dates NOT advanced and prior full backups preserved.`
      );
      return created;
    }

    if (!dbOnly) {
      setSetting('last_backup_warning', '');
    }
    setSetting('last_auto_backup_local_date', date);
    setSetting('last_auto_backup_date', date);
    if (!dbOnly) {
      setSetting('last_auto_full_backup_local_date', date);
      setSetting('last_auto_full_backup_date', date);
    }

    pruneAutoBackups(targetDir, retention, mode);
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
 * Resolves a stored upload relative path strictly inside `uploadsRoot`, guarding against traversal.
 */
function resolveRelativeUploadSafely(uploadsRoot: string, rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^uploads\//i, '');
  if (!normalized || normalized.includes('..')) {
    return null;
  }
  const absRoot = path.resolve(uploadsRoot);
  const absTarget = path.resolve(absRoot, normalized);
  if (!absTarget.startsWith(absRoot + path.sep)) {
    return null;
  }
  return absTarget;
}

/**
 * v1.6.17 #4: Shared helper cross-checking every media file path referenced in a SQLite backup
 * against its staged `uploads/` folder. Used on BOTH backup creation and restore validation.
 */
export function findMissingDbReferencedMedia(
  stagedDbPath: string,
  stagedUploadsDir: string
): string[] {
  const absUploadsRoot = path.resolve(stagedUploadsDir);
  let probe: Database.Database | null = null;
  const missingDbRefs: string[] = [];
  try {
    probe = new Database(stagedDbPath, { readonly: true, fileMustExist: true });
    const existingTables = new Set(
      (
        probe
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as { name: string }[]
      ).map((r) => r.name)
    );

    const tableColumnsToCheck: Array<{ table: string; column: string }> = [
      { table: 'visit_photos', column: 'file_path' },
      { table: 'photo_comparisons', column: 'file_path' },
      { table: 'documents', column: 'file_path' },
      { table: 'consent_forms', column: 'pdf_path' },
      { table: 'tickets', column: 'pdf_path' },
      { table: 'podograma_reports', column: 'pdf_path' },
    ];

    for (const spec of tableColumnsToCheck) {
      if (!existingTables.has(spec.table)) continue;
      const cols = probe.pragma(`table_info(${spec.table})`) as Array<{ name: string }>;
      if (!cols.some((c) => c.name === spec.column)) continue;

      const rows = probe
        .prepare(
          `SELECT ${spec.column} AS ref_path FROM ${spec.table} WHERE ${spec.column} IS NOT NULL AND TRIM(${spec.column}) != ''`
        )
        .all() as Array<{ ref_path: string }>;

      for (const row of rows) {
        const refPath = String(row.ref_path || '').trim();
        if (!refPath) continue;
        const targetPath = resolveRelativeUploadSafely(absUploadsRoot, refPath);
        if (!targetPath || !fs.existsSync(targetPath)) {
          missingDbRefs.push(`${spec.table}:${refPath}`);
        }
      }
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
  return missingDbRefs;
}

/**
 * B03: Verifies `backup-meta.json` mediaInventory (if present) and cross-checks all media paths
 * referenced in the staged SQLite DB against `extractedUploadsDir` BEFORE any live file is touched.
 */
function verifyStagedMediaManifestAndReferences(params: {
  extractedDbPath: string;
  extractedUploadsDir: string;
  meta: BackupManifestMeta | null;
  allowPartialMedia: boolean;
}): void {
  const { extractedDbPath, extractedUploadsDir, meta, allowPartialMedia } = params;
  const absUploadsRoot = path.resolve(extractedUploadsDir);

  // 1. Validate mediaInventory from backup-meta.json if present
  if (meta?.mediaInventory && typeof meta.mediaInventory === 'object') {
    const inv = meta.mediaInventory;
    const filesList = Array.isArray(inv.files) ? inv.files : [];
    if (typeof inv.fileCount === 'number' && inv.fileCount !== filesList.length) {
      throw new Error(
        `El manifiesto del respaldo (backup-meta.json) indica ${inv.fileCount} archivo(s) multimedia, pero solo lista ${filesList.length}. Restauración cancelada.`
      );
    }

    const missingInvFiles: string[] = [];
    const corruptedInvFiles: string[] = [];

    for (const entry of filesList) {
      if (!entry || typeof entry.relativePath !== 'string') continue;
      const targetPath = resolveRelativeUploadSafely(absUploadsRoot, entry.relativePath);
      if (!targetPath || !fs.existsSync(targetPath)) {
        missingInvFiles.push(entry.relativePath);
        continue;
      }
      const st = fs.statSync(targetPath);
      if (typeof entry.sizeBytes === 'number' && st.size !== entry.sizeBytes) {
        corruptedInvFiles.push(`${entry.relativePath} (tamaño esperado ${entry.sizeBytes}, encontrado ${st.size})`);
        continue;
      }
      if (typeof entry.sha256 === 'string' && entry.sha256.length === 64) {
        const actualHash = sha256File(targetPath);
        if (actualHash !== entry.sha256) {
          corruptedInvFiles.push(`${entry.relativePath} (SHA-256 no coincide)`);
        }
      }
    }

    if (corruptedInvFiles.length > 0) {
      throw new Error(
        `El respaldo contiene ${corruptedInvFiles.length} archivo(s) multimedia dañado(s) en uploads/: ${corruptedInvFiles
          .slice(0, 5)
          .join(', ')}. No se modificó ningún dato actual.`
      );
    }
    if (missingInvFiles.length > 0 && !allowPartialMedia) {
      throw new Error(
        `Faltan ${missingInvFiles.length} archivo(s) multimedia listados en el manifiesto del respaldo: ${missingInvFiles
          .slice(0, 5)
          .join(', ')}. No se modificó ningún dato actual.`
      );
    }
  }

  // 2. Cross-check media paths referenced in the staged SQLite DB (shared helper)
  const missingDbRefs = findMissingDbReferencedMedia(extractedDbPath, absUploadsRoot);

  if (missingDbRefs.length > 0 && !allowPartialMedia) {
    throw new Error(
      `El respaldo completo tiene ${missingDbRefs.length} archivo(s) referenciado(s) en la base de datos que faltan en uploads/ (${missingDbRefs
        .slice(0, 5)
        .join(', ')}). La restauración fue cancelada antes de modificar tus datos actuales.`
    );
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
 * Safely restores podologia.db + uploads/ from a .zip backup with:
 * - Full SQLite integrity verification + B03 backup-meta.json & media inventory cross-check BEFORE closeDb()
 * - B01 durable atomic `restore-journal.json` written BEFORE moving any live file
 * - Atomic recoverable rename-swap with exact generation pairing & automatic rollback
 * - B04 non-fatal post-commit cleanup returning `cleanupWarnings[]` so locked temp files never mask a committed restore
 */
export interface BackupInspectResult {
  mode: 'full' | 'db_only' | 'legacy';
  hasUploads: boolean;
  createdAt: string | null;
  appVersion: string | null;
  filename: string;
  sizeBytes: number;
  complete: boolean;
  missingReferencedCount: number;
  missingReferencedFiles: string[];
}

/**
 * v1.6.16 #14: Read-only inspection of a backup .zip before confirmation so the UI can
 * accurately describe whether live uploads/ will be preserved (db_only) or replaced (full).
 */
export function inspectBackupZip(options: {
  dataDir?: string;
  filename?: string;
  zipPath?: string;
}): BackupInspectResult {
  const dataDir = options.dataDir ?? getDataDir();
  let targetZipPath = '';
  if (options.filename && options.filename.trim()) {
    const safeName = path.basename(options.filename.trim());
    if (!safeName.toLowerCase().endsWith('.zip')) {
      throw new Error('Archivo de respaldo inválido.');
    }
    targetZipPath = path.join(getBackupsDir(dataDir), safeName);
  } else if (options.zipPath && options.zipPath.trim()) {
    targetZipPath = path.resolve(options.zipPath.trim());
  } else {
    throw new Error('Debes indicar un archivo de respaldo (.zip) para inspeccionar.');
  }

  if (!fs.existsSync(targetZipPath)) {
    throw new Error('El archivo de respaldo (.zip) seleccionado no existe.');
  }
  const st = fs.statSync(targetZipPath);
  verifyZipMagicHeader(targetZipPath);

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-inspect-stage-'));
  try {
    extractZipToFolder(targetZipPath, stageDir);

    let backupRootDir = stageDir;
    let extractedDbPath = path.join(stageDir, 'podologia.db');
    if (!fs.existsSync(extractedDbPath)) {
      const subDirs = fs
        .readdirSync(stageDir, { withFileTypes: true })
        .filter((e) => e.isDirectory());
      for (const sub of subDirs) {
        const candidate = path.join(stageDir, sub.name, 'podologia.db');
        if (fs.existsSync(candidate)) {
          backupRootDir = path.join(stageDir, sub.name);
          extractedDbPath = candidate;
          break;
        }
      }
    }
    if (!fs.existsSync(extractedDbPath)) {
      throw new Error(
        'El archivo .zip seleccionado no contiene un respaldo válido (falta podologia.db).'
      );
    }

    const metaPath = path.join(backupRootDir, 'backup-meta.json');
    let parsedMeta: BackupManifestMeta | null = null;
    if (fs.existsSync(metaPath)) {
      try {
        parsedMeta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as BackupManifestMeta;
      } catch {
        throw new Error(
          'El archivo backup-meta.json dentro del respaldo está dañado y no se puede leer.'
        );
      }
    }

    const mode: 'full' | 'db_only' | 'legacy' =
      parsedMeta?.mode === 'full'
        ? 'full'
        : parsedMeta?.mode === 'db_only'
          ? 'db_only'
          : 'legacy';
    const uploadsDir = path.join(backupRootDir, 'uploads');
    const hasUploads = fs.existsSync(uploadsDir);

    let missingRefs: string[] = [];
    let missingCount = 0;
    let complete = true;
    if (mode !== 'db_only' && hasUploads) {
      if (typeof parsedMeta?.complete === 'boolean') {
        complete = parsedMeta.complete;
        missingCount =
          typeof parsedMeta.missingReferencedCount === 'number'
            ? parsedMeta.missingReferencedCount
            : Array.isArray(parsedMeta.missingReferencedFiles)
              ? parsedMeta.missingReferencedFiles.length
              : complete
                ? 0
                : 1;
        missingRefs = Array.isArray(parsedMeta.missingReferencedFiles)
          ? parsedMeta.missingReferencedFiles.slice(0, 50)
          : [];
      } else {
        missingRefs = findMissingDbReferencedMedia(extractedDbPath, uploadsDir);
        missingCount = missingRefs.length;
        complete = missingCount === 0;
      }
    }

    return {
      mode,
      hasUploads,
      createdAt: typeof parsedMeta?.createdAt === 'string' ? parsedMeta.createdAt : null,
      appVersion: typeof parsedMeta?.appVersion === 'string' ? parsedMeta.appVersion : null,
      filename: path.basename(targetZipPath),
      sizeBytes: st.size,
      complete,
      missingReferencedCount: missingCount,
      missingReferencedFiles: missingRefs.slice(0, 50),
    };
  } finally {
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
}

export async function restoreFromBackupZip(
  zipPath: string,
  dataDir = getDataDir(),
  options?: RestoreBackupOptions
): Promise<RestoreBackupResult> {
  const resolvedZip = path.resolve(zipPath);
  if (!fs.existsSync(resolvedZip)) {
    throw new Error('El archivo de respaldo (.zip) seleccionado no existe.');
  }

  const cleanupWarnings: string[] = [];
  let committed = false;

  // v1.6.16 #5: Suspend automated WhatsApp Bot scheduling during the entire restore window
  setWhatsAppSchedulerSuspended(true);
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-restore-stage-'));
  try {
    extractZipToFolder(resolvedZip, stageDir);

    // Locate podologia.db either at root or 1 level nested
    let backupRootDir = stageDir;
    let extractedDbPath = path.join(stageDir, 'podologia.db');
    let extractedUploadsDir = path.join(stageDir, 'uploads');

    if (!fs.existsSync(extractedDbPath)) {
      const subDirs = fs
        .readdirSync(stageDir, { withFileTypes: true })
        .filter((e) => e.isDirectory());
      for (const sub of subDirs) {
        const candidate = path.join(stageDir, sub.name, 'podologia.db');
        if (fs.existsSync(candidate)) {
          backupRootDir = path.join(stageDir, sub.name);
          extractedDbPath = candidate;
          extractedUploadsDir = path.join(backupRootDir, 'uploads');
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

    // 2. B03: Parse and validate backup-meta.json & media inventory BEFORE touching any live file
    const metaPath = path.join(backupRootDir, 'backup-meta.json');
    let parsedMeta: BackupManifestMeta | null = null;
    if (fs.existsSync(metaPath)) {
      try {
        parsedMeta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as BackupManifestMeta;
      } catch {
        throw new Error(
          'El archivo backup-meta.json dentro del respaldo está dañado y no se puede leer.'
        );
      }
    }

    const archiveMode: 'full' | 'db_only' | 'legacy' =
      parsedMeta?.mode === 'full'
        ? 'full'
        : parsedMeta?.mode === 'db_only'
          ? 'db_only'
          : 'legacy';

    const hasExtractedUploads = fs.existsSync(extractedUploadsDir);

    if (archiveMode === 'full') {
      if (!hasExtractedUploads) {
        if (!options?.allowDbOnlyFallback) {
          throw new Error(
            'El respaldo está marcado como completo ("full"), pero no contiene la carpeta uploads/. Para evitar mezclar expedientes con fotos antiguas, la restauración fue cancelada.'
          );
        }
      } else {
        verifyStagedMediaManifestAndReferences({
          extractedDbPath,
          extractedUploadsDir,
          meta: parsedMeta,
          allowPartialMedia: Boolean(options?.allowPartialMedia),
        });
      }
    }

    // Determine explicitly whether live uploads/ should be replaced:
    // - full with uploads/ (even empty fileCount === 0!) -> replace live uploads/ cleanly
    // - db_only -> explicitly preserve live uploads/
    // - full with allowDbOnlyFallback && !hasExtractedUploads -> preserve live uploads/
    // - legacy -> replace only if archive contains uploads/
    const shouldReplaceUploads =
      archiveMode === 'db_only'
        ? false
        : archiveMode === 'full'
          ? hasExtractedUploads
          : hasExtractedUploads;

    // Snapshot local device tokens before closeDb() so restoring a secret-scrubbed backup
    // onto the same clinic PC doesn't silently unlink the phone, GitHub updater, Confirmafy, or WhatsApp Bot.
    const preservedDeviceSecrets = new Map<string, string>();
    for (const key of SECRET_SETTING_KEYS) {
      const existing = getSetting(key, '').trim();
      if (existing) {
        preservedDeviceSecrets.set(key, existing);
      }
    }

    // v1.6.16 #5: Snapshot live WhatsApp opt-outs & sent/held/skipped send logs BEFORE closeDb()
    // so restoring an older ZIP never resurrects an active bot, erases newer opt-outs, or repeats sent reminders.
    const preservedOptOutIds = new Set<number>();
    const preservedOptOutPhones = new Set<string>();
    interface PreservedWhatsAppLog {
      patient_id: number | null;
      patient_name: string | null;
      phone: string;
      rule_type: string;
      cycle_key: string;
      template_name: string;
      status: string;
      provider_status: string | null;
      meta_message_id: string | null;
      estimated_cost_mxn: number;
      sent_at: string;
    }
    let preservedWhatsAppLogs: PreservedWhatsAppLog[] = [];
    try {
      const liveDb = getDb();
      const optOutRows = liveDb
        .prepare('SELECT id, telefono FROM patients WHERE COALESCE(whatsapp_opt_out, 0) = 1')
        .all() as { id: number; telefono: string | null }[];
      for (const r of optOutRows) {
        preservedOptOutIds.add(r.id);
        const norm = normalizeWhatsAppPhone(r.telefono);
        if (norm) preservedOptOutPhones.add(norm);
      }

      preservedWhatsAppLogs = liveDb
        .prepare(
          `SELECT patient_id, patient_name, phone, rule_type, cycle_key, template_name,
                  status, provider_status, meta_message_id,
                  COALESCE(estimated_cost_mxn, 0) AS estimated_cost_mxn, sent_at
           FROM whatsapp_logs
           WHERE status IN ('sent', 'held', 'pending', 'delivered', 'skipped')`
        )
        .all() as PreservedWhatsAppLog[];
    } catch {
      // Defensive: live DB might not have WhatsApp tables yet on very old installs
    }

    // Create automatic safety snapshot before touching live data
    const { stamp } = getLocalStamp();
    const safety = await createBackupZip({
      dataDir,
      targetDir: getBackupsDir(dataDir),
      filename: `pre-restauracion-${stamp}.zip`,
    });

    // Best-effort cleanup of stale *.restore-bak* leftovers BEFORE closing SQLite.
    // Never throws — and each restore uses its own unique restoreId so a locked stale leftover
    // can NEVER collide with or abort this restore.
    cleanupStaleRestoreBackups(dataDir, options?._testFailStaleLeftoverCleanup);

    const restoreId = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const uniqueSuffix = `.restore-bak-${restoreId}`;
    const liveDbPath = path.join(dataDir, 'podologia.db');
    const bakDbName = `podologia.db${uniqueSuffix}`;
    const bakDbPath = path.join(dataDir, bakDbName);
    const liveUploads = path.join(dataDir, 'uploads');
    const hasLiveUploadsToBackup = shouldReplaceUploads && fs.existsSync(liveUploads);
    const bakUploadsName = hasLiveUploadsToBackup ? `uploads${uniqueSuffix}` : null;
    const bakUploads = bakUploadsName ? path.join(dataDir, bakUploadsName) : null;
    const journalPath = path.join(dataDir, RESTORE_JOURNAL_FILENAME);
    const originalUploadsInventory = hasLiveUploadsToBackup
      ? buildUploadsInventorySnapshot(liveUploads)
      : null;

    const journalRecord: RestoreJournalRecord = {
      restoreId,
      startedAt: new Date().toISOString(),
      mode: archiveMode,
      hasUploads: shouldReplaceUploads,
      bakDbName,
      bakUploadsName,
      originalUploadsInventory,
      dbMoveStarted: false,
      dbMovedToBak: false,
      uploadsMoveStarted: false,
      uploadsMovedToBak: false,
      dbRestored: false,
      uploadsRestored: false,
      stage: 'swapping',
    };

    let movedDb = false;
    let movedUploads = false;

    try {
      // B01: Write durable atomic restore journal BEFORE moving any live file
      writeRestoreJournalAtomic(dataDir, journalRecord);

      // Close DB cleanly inside the protected swap/rollback/finally block so SQLite is NEVER left closed.
      closeDb();

      for (const walFile of ['podologia.db-wal', 'podologia.db-shm']) {
        const p = path.join(dataDir, walFile);
        if (fs.existsSync(p)) {
          fs.unlinkSync(p);
        }
      }

      // 3. B01: Persist intent BEFORE each rename and completion AFTER each rename so any crash
      // before OR after renameSync is reconciled against actual files on disk.
      if (fs.existsSync(liveDbPath)) {
        journalRecord.dbMoveStarted = true;
        writeRestoreJournalAtomic(dataDir, journalRecord);
        if (options?._testBeforeDbMoveAfterIntent) {
          options._testBeforeDbMoveAfterIntent();
        }
        fs.renameSync(liveDbPath, bakDbPath);
        movedDb = true;
        if (options?._testAfterDbMoveBeforeJournal) {
          options._testAfterDbMoveBeforeJournal();
        }
        journalRecord.dbMovedToBak = true;
        writeRestoreJournalAtomic(dataDir, journalRecord);
      }
      if (hasLiveUploadsToBackup && bakUploads) {
        journalRecord.uploadsMoveStarted = true;
        writeRestoreJournalAtomic(dataDir, journalRecord);
        if (options?._testBeforeUploadsMoveAfterIntent) {
          options._testBeforeUploadsMoveAfterIntent();
        }
        fs.renameSync(liveUploads, bakUploads);
        movedUploads = true;
        if (options?._testAfterUploadsMoveBeforeJournal) {
          options._testAfterUploadsMoveBeforeJournal();
        }
        journalRecord.uploadsMovedToBak = true;
        writeRestoreJournalAtomic(dataDir, journalRecord);
      }

      // 4. Copy staged files into place
      fs.copyFileSync(extractedDbPath, liveDbPath);
      if (shouldReplaceUploads) {
        if (fs.existsSync(liveUploads)) {
          fs.rmSync(liveUploads, { recursive: true, force: true });
        }
        fs.mkdirSync(liveUploads, { recursive: true });
        copyDirRecursive(extractedUploadsDir, liveUploads);
      }

      if (options?._testFailAfterSwap) {
        options._testFailAfterSwap();
      }

      // 5. Open & validate restored DB in-process (skipStartupRecovery because journal is still 'swapping' until verified)
      initDb(dataDir, { skipStartupRecovery: true });

      // Re-apply preserved local device tokens if the restored backup had them scrubbed/blank
      for (const [key, val] of preservedDeviceSecrets.entries()) {
        if (getSetting(key, '').trim() === '') {
          setSetting(key, val);
        }
      }

      // v1.6.16 #5: Persist WhatsApp Bot safety pause & reconcile newer opt-outs and send history
      // BEFORE marking restore journal 'committed' so neither scheduled ticks nor relaunch can replay messages.
      setSetting('whatsapp_bot_enabled', '0');
      setSetting('whatsapp_bot_paused_by_restore', '1');

      try {
        const restoredDb = getDb();
        const reconcileTx = restoredDb.transaction(() => {
          // 1) Reconcile patient opt-outs by exact ID and normalized E.164 phone
          const markOptOut = restoredDb.prepare(
            'UPDATE patients SET whatsapp_opt_out = 1 WHERE id = ?'
          );
          for (const pid of preservedOptOutIds) {
            markOptOut.run(pid);
          }
          const restoredPatients = restoredDb
            .prepare('SELECT id, telefono, COALESCE(whatsapp_opt_out, 0) AS whatsapp_opt_out FROM patients')
            .all() as { id: number; telefono: string | null; whatsapp_opt_out: number }[];
          const restoredIdSet = new Set<number>();
          const restoredPhoneToId = new Map<string, number>();
          for (const rp of restoredPatients) {
            restoredIdSet.add(rp.id);
            const norm = normalizeWhatsAppPhone(rp.telefono);
            if (norm) {
              if (!restoredPhoneToId.has(norm)) restoredPhoneToId.set(norm, rp.id);
              if (preservedOptOutPhones.has(norm) && rp.whatsapp_opt_out !== 1) {
                markOptOut.run(rp.id);
              }
            }
          }

          // 2) Reconcile newer whatsapp_logs so previously sent/held/skipped reminders are never repeated
          const existsStmt = restoredDb.prepare(
            `SELECT id FROM whatsapp_logs
             WHERE rule_type = ?
               AND cycle_key = ?
               AND status IN ('sent', 'held', 'pending', 'delivered', 'skipped')
               AND (
                 (? IS NOT NULL AND patient_id = ?)
                 OR phone = ?
               )
             LIMIT 1`
          );
          const insertLogStmt = restoredDb.prepare(
            `INSERT INTO whatsapp_logs (
               patient_id, patient_name, phone, rule_type, cycle_key, template_name,
               status, provider_status, meta_message_id, estimated_cost_mxn, sent_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );

          for (const log of preservedWhatsAppLogs) {
            let resolvedPatientId: number | null = null;
            if (log.patient_id !== null && restoredIdSet.has(log.patient_id)) {
              resolvedPatientId = log.patient_id;
            } else {
              const normPhone = normalizeWhatsAppPhone(log.phone) ?? log.phone;
              const matchedByPhone = restoredPhoneToId.get(normPhone);
              if (matchedByPhone !== undefined) {
                resolvedPatientId = matchedByPhone;
              }
            }

            const already = existsStmt.get(
              log.rule_type,
              log.cycle_key,
              resolvedPatientId,
              resolvedPatientId,
              log.phone
            );
            if (!already) {
              insertLogStmt.run(
                resolvedPatientId,
                log.patient_name,
                log.phone,
                log.rule_type,
                log.cycle_key,
                log.template_name,
                log.status,
                log.provider_status,
                log.meta_message_id,
                log.estimated_cost_mxn,
                log.sent_at
              );
            }
          }
        });
        reconcileTx();
      } catch (reconcileErr) {
        console.warn('[backup] Non-fatal warning reconciling WhatsApp opt-outs/logs after restore:', reconcileErr);
      }

      // 6. B01: Mark journal 'committed' ONLY after DB + uploads copied, initDb verified & WhatsApp safety persisted!
      writeRestoreJournalAtomic(dataDir, { ...journalRecord, stage: 'committed' });
      committed = true;
    } catch (swapErr) {
      // Automatic phase-tracked rollback to original live data on ANY swap/init failure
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
      journalRecord.stage = 'rolling_back';
      journalRecord.dbMovedToBak = Boolean(journalRecord.dbMovedToBak) || movedDb || fs.existsSync(bakDbPath);
      journalRecord.uploadsMovedToBak =
        Boolean(journalRecord.uploadsMovedToBak) ||
        movedUploads ||
        Boolean(bakUploads && fs.existsSync(bakUploads));
      try {
        writeRestoreJournalAtomic(dataDir, journalRecord);
      } catch {
        // ignore
      }
      let rollbackOk = true;
      const shouldRollbackDb = journalRecord.dbMovedToBak;
      if (shouldRollbackDb) {
        try {
          if (fs.existsSync(liveDbPath)) fs.rmSync(liveDbPath, { force: true });
          if (fs.existsSync(bakDbPath)) {
            fs.copyFileSync(bakDbPath, liveDbPath);
            journalRecord.dbRestored = true;
            writeRestoreJournalAtomic(dataDir, journalRecord);
          } else {
            rollbackOk = false;
          }
        } catch (rbErr) {
          rollbackOk = false;
          console.error('[backup] Failed rolling back podologia.db:', rbErr);
        }
      } else {
        journalRecord.dbRestored = fs.existsSync(liveDbPath) && fs.statSync(liveDbPath).size > 0;
        if (!journalRecord.dbRestored) rollbackOk = false;
      }
      const shouldRollbackUploads = Boolean(journalRecord.uploadsMovedToBak && bakUploads);
      if (shouldRollbackUploads && bakUploads) {
        try {
          if (options?._testFailUploadsRollback) {
            options._testFailUploadsRollback();
          }
          if (fs.existsSync(liveUploads)) fs.rmSync(liveUploads, { recursive: true, force: true });
          if (fs.existsSync(bakUploads)) fs.renameSync(bakUploads, liveUploads);
          journalRecord.uploadsRestored = true;
          writeRestoreJournalAtomic(dataDir, journalRecord);
        } catch (rbErr) {
          rollbackOk = false;
          console.error('[backup] Failed rolling back uploads/:', rbErr);
        }
      } else {
        journalRecord.uploadsRestored = true;
      }
      // Phase 3: Remove journal & bakDbPath ONLY after BOTH DB and uploads rollback succeeded!
      if (rollbackOk) {
        if (fs.existsSync(journalPath)) {
          try {
            fs.rmSync(journalPath, { force: true });
          } catch {
            // ignore
          }
        }
        for (const cleanupPath of [bakDbPath, `${bakDbPath}-wal`, `${bakDbPath}-shm`]) {
          if (fs.existsSync(cleanupPath)) {
            try {
              fs.rmSync(cleanupPath, { force: true });
            } catch {
              // non-fatal
            }
          }
        }
      }
      try {
        initDb(dataDir, { skipStartupRecovery: true });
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
          initDb(dataDir, { skipStartupRecovery: true });
        } catch (finalReopenErr) {
          console.error('[backup] Final safeguard failed to reopen DB:', finalReopenErr);
        }
      }
    }

    // 7. B04: Commit already succeeded — delete journal & .restore-bak artifacts OUTSIDE rollback catch
    // in non-fatal try/catch blocks, collecting cleanupWarnings[] so locked files NEVER fail or roll back a committed restore.
    if (fs.existsSync(journalPath)) {
      try {
        fs.rmSync(journalPath, { force: true });
      } catch (cleanupErr) {
        console.warn('[backup] Non-fatal warning removing restore-journal.json:', cleanupErr);
        cleanupWarnings.push(
          `No se pudo borrar el diario temporal (${RESTORE_JOURNAL_FILENAME}); se limpiará automáticamente en el próximo inicio.`
        );
      }
    }

    if (options?._testFailDuringCleanup) {
      try {
        options._testFailDuringCleanup();
      } catch (cleanupErr) {
        console.warn('[backup] Non-fatal warning cleaning .restore-bak after successful restore:', cleanupErr);
        cleanupWarnings.push(
          `No se pudieron eliminar algunos archivos temporales previos (${
            cleanupErr instanceof Error ? cleanupErr.message : 'archivo en uso'
          }). La restauración ya se aplicó correctamente.`
        );
      }
    }
    if (movedDb && fs.existsSync(bakDbPath)) {
      try {
        fs.rmSync(bakDbPath, { force: true });
      } catch (cleanupErr) {
        console.warn('[backup] Non-fatal warning removing podologia.db.restore-bak:', cleanupErr);
        cleanupWarnings.push(
          `No se pudo eliminar el respaldo temporal "${bakDbName}" (archivo en uso). Se limpiará automáticamente después.`
        );
      }
    }
    if (movedUploads && bakUploads && fs.existsSync(bakUploads)) {
      try {
        fs.rmSync(bakUploads, { recursive: true, force: true });
      } catch (cleanupErr) {
        console.warn('[backup] Non-fatal warning removing uploads.restore-bak:', cleanupErr);
        cleanupWarnings.push(
          `No se pudo eliminar la carpeta temporal "${bakUploadsName}" (archivo en uso). Se limpiará automáticamente después.`
        );
      }
    }

    return {
      safetyBackupFilename: safety.filename,
      cleanupWarnings,
    };
  } finally {
    setWhatsAppSchedulerSuspended(false);
    // B04: Non-fatal stageDir cleanup — a Windows lock here MUST NEVER throw after commit or mask a prior error!
    try {
      if (options?._testFailStageCleanup) {
        options._testFailStageCleanup(stageDir);
      }
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch (stageErr) {
      console.warn('[backup] Non-fatal warning removing restore staging folder:', stageErr);
      if (committed) {
        cleanupWarnings.push(
          `No se pudo eliminar la carpeta temporal de extracción (${path.basename(
            stageDir
          )}). La restauración ya quedó aplicada correctamente y la carpeta se limpiará más adelante.`
        );
      }
    }
  }
}
