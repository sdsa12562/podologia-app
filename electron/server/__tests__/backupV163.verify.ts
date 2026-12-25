import assert from 'assert';
import Database from 'better-sqlite3';
import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startEmbeddedServer, type StartedServer } from '../app';
import { resetAuthCache } from '../auth';
import {
  createBackupZip,
  pruneAutoBackups,
  restoreFromBackupZip,
  runAutoDailyBackupIfNeeded,
} from '../backup';
import {
  closeDb,
  getDb,
  getSetting,
  initDb,
  RESTORE_JOURNAL_FILENAME,
  RestoreGenerationMismatchError,
  setSetting,
  writeRestoreJournalAtomic,
} from '../db';

function zipDirForTest(sourceDir: string, zipPath: string): void {
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  if (process.platform === 'win32') {
    execFileSync('tar.exe', ['-a', '-c', '-f', zipPath, '-C', sourceDir, '.'], { stdio: 'pipe' });
  } else {
    execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: sourceDir, stdio: 'pipe' });
  }
}

function unzipForTest(zipPath: string, targetDir: string): void {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
  if (process.platform === 'win32') {
    execFileSync('tar.exe', ['-xf', zipPath, '-C', targetDir], { stdio: 'pipe' });
  } else {
    execFileSync('unzip', ['-q', '-o', zipPath, '-d', targetDir], { stdio: 'pipe' });
  }
}

function sha256Buf(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function runBackupV163Verification(): Promise<void> {
  const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-backup-v163-'));
  console.log(`[backup-v163] Starting Batch 1 (B01-B08) Backup & Recovery verification in ${rootTmp}`);

  let serverHandle: StartedServer | null = null;

  try {
    // =========================================================================
    // B01: Durable Restore Journal — recovers interrupted restore EVEN WHEN
    //      podologia.db is non-empty (e.g., crash mid-copy of uploads/)
    // =========================================================================
    {
      const b01Dir = path.join(rootTmp, 'b01');
      initDb(b01Dir);
      getDb()
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('Original', 'Clinica', '2026-12-01')`
        )
        .run();
      const origPhotoDir = path.join(b01Dir, 'uploads', 'visits');
      fs.mkdirSync(origPhotoDir, { recursive: true });
      fs.writeFileSync(path.join(origPhotoDir, 'orig-foot.png'), 'ORIGINAL_PHOTO_BYTES_V1');
      closeDb();

      // Build a separate non-empty replacement DB (simulating the DB copy already finished before crash)
      const partialDir = path.join(rootTmp, 'b01-partial-src');
      initDb(partialDir);
      getDb()
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('Parcial', 'Crash', '2026-12-25')`
        )
        .run();
      closeDb();

      // Simulate mid-swap crash:
      // 1. Live files moved to paired .restore-bak-<id>
      // 2. Replacement podologia.db ALREADY copied & NON-EMPTY
      // 3. Replacement uploads/ ONLY partially copied (missing orig-foot.png)
      // 4. restore-journal.json still in stage: 'swapping'
      const restoreId = '1799000000001-a1b2c3d4';
      const bakDbName = `podologia.db.restore-bak-${restoreId}`;
      const bakUploadsName = `uploads.restore-bak-${restoreId}`;

      fs.renameSync(path.join(b01Dir, 'podologia.db'), path.join(b01Dir, bakDbName));
      for (const w of ['podologia.db-wal', 'podologia.db-shm']) {
        if (fs.existsSync(path.join(b01Dir, w))) fs.rmSync(path.join(b01Dir, w), { force: true });
      }
      fs.renameSync(path.join(b01Dir, 'uploads'), path.join(b01Dir, bakUploadsName));

      // Non-empty replacement DB & partial uploads
      fs.copyFileSync(path.join(partialDir, 'podologia.db'), path.join(b01Dir, 'podologia.db'));
      assert.ok(fs.statSync(path.join(b01Dir, 'podologia.db')).size > 4096, 'Replacement DB must be non-empty');
      fs.mkdirSync(path.join(b01Dir, 'uploads'), { recursive: true });
      fs.writeFileSync(path.join(b01Dir, 'uploads', 'partial-crash.tmp'), 'INCOMPLETE');

      writeRestoreJournalAtomic(b01Dir, {
        restoreId,
        startedAt: new Date().toISOString(),
        mode: 'full',
        hasUploads: true,
        bakDbName,
        bakUploadsName,
        stage: 'swapping',
      });

      // Startup initDb MUST roll back BOTH DB and full original uploads!
      initDb(b01Dir);
      const origPat = getDb()
        .prepare("SELECT id FROM patients WHERE apellidos = 'Original' AND nombres = 'Clinica'")
        .get();
      const partialPat = getDb()
        .prepare("SELECT id FROM patients WHERE apellidos = 'Parcial' AND nombres = 'Crash'")
        .get();
      assert.ok(origPat, 'B01: Journal recovery must restore original DB even when podologia.db was non-empty');
      assert.strictEqual(partialPat, undefined, 'B01: Partial replacement DB must be discarded');
      assert.strictEqual(
        fs.readFileSync(path.join(b01Dir, 'uploads', 'visits', 'orig-foot.png'), 'utf-8'),
        'ORIGINAL_PHOTO_BYTES_V1',
        'B01: Journal recovery must restore full original uploads/'
      );
      assert.strictEqual(
        fs.existsSync(path.join(b01Dir, 'uploads', 'partial-crash.tmp')),
        false,
        'B01: Partial replacement uploads must be removed during rollback'
      );
      assert.strictEqual(
        fs.existsSync(path.join(b01Dir, RESTORE_JOURNAL_FILENAME)),
        false,
        'B01: Journal must be removed after successful rollback'
      );
      const recAudit = getDb()
        .prepare("SELECT id FROM activity_logs WHERE action = 'startup_restore_recovery'")
        .get();
      assert.ok(recAudit, 'B01: Journal recovery must log startup_restore_recovery');
      closeDb();
      console.log('[backup-v163] PASS B01: Durable restore journal rolls back non-empty DB + partial uploads cleanly.');
    }

    // =========================================================================
    // B02: Strict Generation Pairing — Refuse to combine mismatched
    //      podologia.db.restore-bak-GEN1 with uploads.restore-bak-GEN0
    // =========================================================================
    {
      const b02Dir = path.join(rootTmp, 'b02');
      initDb(b02Dir);
      getDb()
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('GenUno', 'Paciente', '2026-12-10')`
        )
        .run();
      closeDb();

      const dbGen1 = path.join(b02Dir, 'podologia.db.restore-bak-GEN1');
      const uploadsGen0 = path.join(b02Dir, 'uploads.restore-bak-GEN0');
      fs.renameSync(path.join(b02Dir, 'podologia.db'), dbGen1);
      for (const w of ['podologia.db-wal', 'podologia.db-shm']) {
        if (fs.existsSync(path.join(b02Dir, w))) fs.rmSync(path.join(b02Dir, w), { force: true });
      }
      fs.rmSync(path.join(b02Dir, 'uploads'), { recursive: true, force: true });
      fs.mkdirSync(uploadsGen0, { recursive: true });
      fs.writeFileSync(path.join(uploadsGen0, 'old-gen0.txt'), 'OLD_GENERATION_0');

      let caughtErr: unknown = null;
      try {
        initDb(b02Dir);
      } catch (err) {
        caughtErr = err;
      }

      assert.ok(
        caughtErr instanceof RestoreGenerationMismatchError,
        `B02: Expected RestoreGenerationMismatchError, got ${String(caughtErr)}`
      );
      // Both candidates MUST be preserved untouched on disk!
      assert.ok(fs.existsSync(dbGen1), 'B02: podologia.db.restore-bak-GEN1 must remain untouched');
      assert.ok(
        fs.existsSync(path.join(uploadsGen0, 'old-gen0.txt')),
        'B02: uploads.restore-bak-GEN0 must remain untouched'
      );
      assert.strictEqual(
        fs.existsSync(path.join(b02Dir, 'podologia.db')),
        false,
        'B02: Must not promote podologia.db when uploads generation mismatches'
      );
      assert.strictEqual(
        fs.existsSync(path.join(b02Dir, 'uploads')),
        false,
        'B02: Must not promote mismatched GEN0 uploads'
      );
      console.log('[backup-v163] PASS B02: Mismatched DB/uploads generations rejected with both candidates preserved.');
    }

    // =========================================================================
    // B03: Strict Backup Manifest & Media Inventory Verification Before Restore
    // =========================================================================
    {
      const b03Dir = path.join(rootTmp, 'b03');
      initDb(b03Dir);
      const livePatId = Number(
        getDb()
          .prepare(
            `INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('Vivo', 'Actual', '2026-12-20')`
          )
          .run().lastInsertRowid
      );
      const visitId = Number(
        getDb()
          .prepare(
            `INSERT INTO visits (patient_id, fecha, motivo_consulta) VALUES (?, '2026-12-20', 'Control')`
          )
          .run(livePatId).lastInsertRowid
      );
      const photoRel = 'visits/photo-ref-1.png';
      fs.mkdirSync(path.join(b03Dir, 'uploads', 'visits'), { recursive: true });
      fs.writeFileSync(path.join(b03Dir, 'uploads', photoRel), 'VALID_CLINICAL_PHOTO');
      getDb()
        .prepare(
          `INSERT INTO visit_photos (visit_id, patient_id, momento, file_path) VALUES (?, ?, 'antes', ?)`
        )
        .run(visitId, livePatId, photoRel);

      // Create a full backup with the photo & DB reference
      const fullWithPhoto = await createBackupZip({
        dataDir: b03Dir,
        filename: 'full-with-photo.zip',
        dbOnly: false,
      });

      // Extract & verify backup-meta.json contains schemaVersion=2 and mediaInventory
      const inspectDir = path.join(rootTmp, 'b03-inspect');
      unzipForTest(fullWithPhoto.fullPath, inspectDir);
      const meta = JSON.parse(
        fs.readFileSync(path.join(inspectDir, 'backup-meta.json'), 'utf-8')
      ) as {
        mode: string;
        mediaInventory: { fileCount: number; files: Array<{ relativePath: string; sha256: string }> };
      };
      assert.strictEqual(meta.mode, 'full');
      assert.strictEqual(meta.mediaInventory.fileCount, 1);
      assert.strictEqual(meta.mediaInventory.files[0].relativePath, photoRel);

      // Add a distinct live-only marker patient + live photo so we can prove failed restores touch NOTHING
      getDb()
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('Intacto', 'Despues', '2026-12-25')`
        )
        .run();
      fs.writeFileSync(path.join(b03Dir, 'uploads', 'live-sentinel.txt'), 'LIVE_SENTINEL');

      // B03a: mode: 'full' archive MISSING uploads/ directory -> MUST reject before touching live files!
      const missingUploadsStage = path.join(rootTmp, 'b03-missing-uploads');
      unzipForTest(fullWithPhoto.fullPath, missingUploadsStage);
      fs.rmSync(path.join(missingUploadsStage, 'uploads'), { recursive: true, force: true });
      const missingUploadsZip = path.join(rootTmp, 'b03-missing-uploads.zip');
      zipDirForTest(missingUploadsStage, missingUploadsZip);

      let errMissingUploads: unknown = null;
      try {
        await restoreFromBackupZip(missingUploadsZip, b03Dir);
      } catch (e) {
        errMissingUploads = e;
      }
      assert.ok(
        errMissingUploads instanceof Error && /uploads/i.test(errMissingUploads.message),
        'B03a: Full archive missing uploads/ must be rejected'
      );
      assert.ok(
        getDb().prepare("SELECT id FROM patients WHERE apellidos = 'Intacto'").get(),
        'B03a: Live DB must remain untouched on rejected full restore'
      );
      assert.ok(
        fs.existsSync(path.join(b03Dir, 'uploads', 'live-sentinel.txt')),
        'B03a: Live uploads/ must remain untouched on rejected full restore'
      );

      // B03b: mode: 'full' archive where uploads/ exists (even without mediaInventory) but DB-referenced photo is missing!
      const missingRefStage = path.join(rootTmp, 'b03-missing-ref');
      unzipForTest(fullWithPhoto.fullPath, missingRefStage);
      fs.rmSync(path.join(missingRefStage, 'uploads', photoRel), { force: true });
      // Also strip mediaInventory so we specifically prove the DB-reference cross-check catches it!
      const metaNoInv = JSON.parse(
        fs.readFileSync(path.join(missingRefStage, 'backup-meta.json'), 'utf-8')
      );
      delete metaNoInv.mediaInventory;
      fs.writeFileSync(
        path.join(missingRefStage, 'backup-meta.json'),
        JSON.stringify(metaNoInv, null, 2)
      );
      const missingRefZip = path.join(rootTmp, 'b03-missing-ref.zip');
      zipDirForTest(missingRefStage, missingRefZip);

      let errMissingRef: unknown = null;
      try {
        await restoreFromBackupZip(missingRefZip, b03Dir);
      } catch (e) {
        errMissingRef = e;
      }
      assert.ok(
        errMissingRef instanceof Error && /referenciado/i.test(errMissingRef.message),
        'B03b: Full archive missing DB-referenced photo must be rejected'
      );
      assert.ok(
        getDb().prepare("SELECT id FROM patients WHERE apellidos = 'Intacto'").get(),
        'B03b: Live DB must remain untouched when DB media reference is missing'
      );

      // B03c: mode: 'full' archive where mediaInventory SHA-256 doesn't match modified file -> rejected!
      const corruptMediaStage = path.join(rootTmp, 'b03-corrupt-media');
      unzipForTest(fullWithPhoto.fullPath, corruptMediaStage);
      fs.writeFileSync(path.join(corruptMediaStage, 'uploads', photoRel), 'TAMPERED_PHOTO_BYTES');
      const corruptMediaZip = path.join(rootTmp, 'b03-corrupt-media.zip');
      zipDirForTest(corruptMediaStage, corruptMediaZip);

      let errCorruptMedia: unknown = null;
      try {
        await restoreFromBackupZip(corruptMediaZip, b03Dir);
      } catch (e) {
        errCorruptMedia = e;
      }
      assert.ok(
        errCorruptMedia instanceof Error && /dañado|SHA-256|tamaño/i.test(errCorruptMedia.message),
        'B03c: Tampered/corrupted media file failing mediaInventory verification must be rejected'
      );

      // B03d: mode: 'db_only' archive explicitly preserves live uploads/!
      const dbOnlyZip = await createBackupZip({
        dataDir: b03Dir,
        filename: 'db-only-snap.zip',
        dbOnly: true,
      });
      getDb()
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('SoloDespuesDbOnly', 'Test', '2026-12-25')`
        )
        .run();
      fs.writeFileSync(path.join(b03Dir, 'uploads', 'keep-on-db-only.txt'), 'KEEP_ME');

      await restoreFromBackupZip(dbOnlyZip.fullPath, b03Dir);
      assert.strictEqual(
        getDb().prepare("SELECT id FROM patients WHERE apellidos = 'SoloDespuesDbOnly'").get(),
        undefined,
        'B03d: db_only restore must roll DB back to snapshot'
      );
      assert.strictEqual(
        fs.readFileSync(path.join(b03Dir, 'uploads', 'keep-on-db-only.txt'), 'utf-8'),
        'KEEP_ME',
        'B03d: db_only restore must intentionally preserve live uploads/'
      );

      // B03e: Valid mode: 'full' archive with intentionally EMPTY uploads/ (fileCount: 0)
      // MUST clear stale live uploads instead of leaving unrelated old photos behind!
      closeDb();
      const emptyLibDir = path.join(rootTmp, 'b03-empty-lib');
      initDb(emptyLibDir);
      getDb()
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('BibliotecaVacia', 'Limpia', '2026-12-22')`
        )
        .run();
      const emptyFullZip = await createBackupZip({
        dataDir: emptyLibDir,
        filename: 'full-empty-uploads.zip',
        dbOnly: false,
      });
      closeDb();

      // Reopen b03Dir (which currently has live-sentinel.txt & keep-on-db-only.txt) and restore emptyFullZip
      initDb(b03Dir);
      await restoreFromBackupZip(emptyFullZip.fullPath, b03Dir);
      assert.ok(
        getDb().prepare("SELECT id FROM patients WHERE apellidos = 'BibliotecaVacia'").get(),
        'B03e: Empty-library full backup must restore DB'
      );
      assert.strictEqual(
        fs.existsSync(path.join(b03Dir, 'uploads', 'live-sentinel.txt')),
        false,
        'B03e: Intentional empty full archive (fileCount: 0) must replace live uploads/ instead of leaving stale photos'
      );
      assert.strictEqual(
        fs.readdirSync(path.join(b03Dir, 'uploads')).length,
        0,
        'B03e: Live uploads/ must be cleanly empty after restoring fileCount: 0 full archive'
      );
      closeDb();
      console.log(
        '[backup-v163] PASS B03: Manifest, mediaInventory, DB ref checks, empty full clear & db_only preservation verified.'
      );
    }

    // =========================================================================
    // B04: Non-Fatal Post-Commit Staging Cleanup Returning cleanupWarnings[]
    // =========================================================================
    {
      const b04Dir = path.join(rootTmp, 'b04');
      initDb(b04Dir);
      getDb()
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('AntesLock', 'Uno', '2026-12-20')`
        )
        .run();
      const snap = await createBackupZip({ dataDir: b04Dir, filename: 'b04-snap.zip' });
      getDb()
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('DespuesLock', 'Dos', '2026-12-25')`
        )
        .run();

      let lockedStagePath = '';
      const restoreRes = await restoreFromBackupZip(snap.fullPath, b04Dir, {
        _testFailDuringCleanup: () => {
          throw new Error('EBUSY: archivo .restore-bak en uso');
        },
        _testFailStageCleanup: (stageDir) => {
          lockedStagePath = stageDir;
          throw new Error('EBUSY: carpeta stageDir bloqueada por antivirus');
        },
      });

      assert.ok(restoreRes.safetyBackupFilename.startsWith('pre-restauracion-'));
      assert.ok(
        restoreRes.cleanupWarnings.length >= 2,
        `B04: Expected >= 2 non-fatal cleanup warnings, got ${JSON.stringify(restoreRes.cleanupWarnings)}`
      );
      assert.strictEqual(
        getDb().prepare("SELECT id FROM patients WHERE apellidos = 'DespuesLock'").get(),
        undefined,
        'B04: Restored DB must remain committed and active despite post-commit cleanup locks'
      );
      assert.ok(
        getDb().prepare("SELECT id FROM patients WHERE apellidos = 'AntesLock'").get(),
        'B04: Restored DB must stay open with restored data'
      );
      // Clean up the test-locked stageDir manually now that we verified non-fatal behavior
      if (lockedStagePath && fs.existsSync(lockedStagePath)) {
        fs.rmSync(lockedStagePath, { recursive: true, force: true });
      }

      // Also verify HTTP POST /api/settings/restore returns cleanupWarnings[] cleanly
      serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
      const loginRes = await fetch(`${serverHandle.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
      });
      const { token } = (await loginRes.json()) as { token: string };
      const httpRestore = await fetch(`${serverHandle.url}/api/settings/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: snap.filename }),
      });
      assert.strictEqual(httpRestore.status, 200);
      const httpJson = (await httpRestore.json()) as {
        ok: boolean;
        cleanupWarnings: string[];
      };
      assert.strictEqual(httpJson.ok, true);
      assert.ok(Array.isArray(httpJson.cleanupWarnings));

      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
      serverHandle = null;
      closeDb();
      resetAuthCache();
      console.log('[backup-v163] PASS B04: Post-commit staging & .restore-bak cleanup locks return non-fatal cleanupWarnings.');
    }

    // =========================================================================
    // B05: Independent Local vs Custom/USB Auto-Backup Tracking & Same-Day Retry
    // =========================================================================
    {
      const b05Dir = path.join(rootTmp, 'b05');
      initDb(b05Dir);
      setSetting('auto_backup_enabled', '1');
      setSetting('auto_backup_mode', 'smart');
      setSetting('last_auto_backup_date', '');
      setSetting('last_auto_backup_local_date', '');
      setSetting('last_auto_full_backup_local_date', '');
      setSetting('last_auto_backup_custom_date', '');
      setSetting('last_auto_full_backup_custom_date', '');

      // Simulate disconnected USB by placing a regular file at the parent path so mkdirSync fails
      const usbMountPoint = path.join(rootTmp, 'b05-usb-mount');
      fs.writeFileSync(usbMountPoint, 'NOT_A_DIRECTORY_SIMULATING_DISCONNECTED_USB');
      const usbBackupDir = path.join(usbMountPoint, 'RespaldosPodologia');
      setSetting('auto_backup_dir', usbBackupDir);

      // Attempt 1 (USB disconnected): falls back to local backups/, sets usb_backup_pending = '1',
      // does NOT advance last_auto_backup_custom_date or last_auto_full_backup_custom_date!
      const attempt1 = await runAutoDailyBackupIfNeeded(b05Dir);
      assert.ok(attempt1, 'B05: Attempt 1 must create local fallback backup');
      assert.ok(
        attempt1.fullPath.startsWith(path.join(b05Dir, 'backups')),
        'B05: Fallback backup must be created in local backups/'
      );
      assert.strictEqual(getSetting('usb_backup_pending', '0'), '1', 'B05: usb_backup_pending must be 1');
      assert.strictEqual(
        getSetting('pending_custom_backup_mode', ''),
        'full',
        'B05: Pending custom mode must preserve due full backup'
      );
      assert.strictEqual(
        getSetting('last_auto_backup_custom_date', ''),
        '',
        'B05: last_auto_backup_custom_date MUST NOT advance when USB was unavailable'
      );
      assert.strictEqual(
        getSetting('last_auto_full_backup_custom_date', ''),
        '',
        'B05: last_auto_full_backup_custom_date MUST NOT advance when USB was unavailable'
      );
      assert.ok(
        getSetting('last_auto_backup_local_date', '').length === 10,
        'B05: last_auto_backup_local_date must record today'
      );

      // Reconnect USB later the SAME DAY: replace blocker file with real directory!
      fs.unlinkSync(usbMountPoint);
      fs.mkdirSync(usbMountPoint, { recursive: true });

      // Attempt 2 (same day, USB reconnected): MUST execute the pending full backup to USB!
      const attempt2 = await runAutoDailyBackupIfNeeded(b05Dir);
      assert.ok(attempt2, 'B05: Attempt 2 on same day must execute pending USB backup once reconnected');
      assert.ok(
        attempt2.fullPath.startsWith(usbBackupDir),
        'B05: Attempt 2 must write directly to reconnected USB folder'
      );
      assert.ok(
        /^auto-respaldo-\d{4}-\d{2}-\d{2}\.zip$/i.test(attempt2.filename),
        `B05: Pending full USB backup must be full (not db-only), got ${attempt2.filename}`
      );
      assert.strictEqual(getSetting('usb_backup_pending', '0'), '0', 'B05: usb_backup_pending must clear');
      assert.strictEqual(getSetting('pending_custom_backup_mode', ''), '');
      assert.ok(
        getSetting('last_auto_backup_custom_date', '').length === 10,
        'B05: last_auto_backup_custom_date must advance after USB succeeds'
      );
      assert.ok(
        getSetting('last_auto_full_backup_custom_date', '').length === 10,
        'B05: last_auto_full_backup_custom_date must advance after full USB succeeds'
      );

      // Attempt 3 (same day, already succeeded on USB): no-op!
      const attempt3 = await runAutoDailyBackupIfNeeded(b05Dir);
      assert.strictEqual(attempt3, null, 'B05: Third attempt same day after USB succeeded must be a no-op');
      closeDb();
      console.log('[backup-v163] PASS B05: Independent local/USB tracking & same-day USB reconnection retry verified.');
    }

    // =========================================================================
    // B06: Strict Date-Pattern Retention Pruning (Never Delete User-Named Files)
    // =========================================================================
    {
      const b06Dir = path.join(rootTmp, 'b06-prune');
      fs.mkdirSync(b06Dir, { recursive: true });

      const userFiles = [
        'auto-respaldo-personal.zip',
        'auto-respaldo-db-personal.zip',
        'auto-respaldo-2026-backup-mom.zip',
        'podologia-respaldo-20261201-090000.zip',
        'pre-restauracion-20261201-090000.zip',
      ];
      const datedFull = [
        'auto-respaldo-2026-12-01.zip',
        'auto-respaldo-2026-12-02.zip',
        'auto-respaldo-2026-12-03.zip',
        'auto-respaldo-2026-12-04.zip',
      ];
      const datedDbOnly = [
        'auto-respaldo-db-2026-12-01.zip',
        'auto-respaldo-db-2026-12-02.zip',
        'auto-respaldo-db-2026-12-03.zip',
        'auto-respaldo-db-2026-12-04.zip',
      ];

      for (const f of [...userFiles, ...datedFull, ...datedDbOnly]) {
        fs.writeFileSync(path.join(b06Dir, f), `dummy-${f}`);
      }

      const { deletedFiles } = pruneAutoBackups(b06Dir, 2, 'smart');
      // Only oldest dated files (01 and 02) in both pools should be deleted
      assert.deepStrictEqual(
        deletedFiles.sort(),
        [
          'auto-respaldo-2026-12-01.zip',
          'auto-respaldo-2026-12-02.zip',
          'auto-respaldo-db-2026-12-01.zip',
          'auto-respaldo-db-2026-12-02.zip',
        ].sort(),
        'B06: Pruning must delete ONLY oldest strictly date-patterned auto backups'
      );

      // Every user-named file MUST remain untouched!
      for (const uf of userFiles) {
        assert.ok(
          fs.existsSync(path.join(b06Dir, uf)),
          `B06: User-named archive "${uf}" MUST NEVER be deleted by retention pruning`
        );
      }
      // Latest 2 in each pool preserved
      for (const kept of [
        'auto-respaldo-2026-12-03.zip',
        'auto-respaldo-2026-12-04.zip',
        'auto-respaldo-db-2026-12-03.zip',
        'auto-respaldo-db-2026-12-04.zip',
      ]) {
        assert.ok(fs.existsSync(path.join(b06Dir, kept)), `B06: Recent dated backup "${kept}" must be kept`);
      }
      console.log('[backup-v163] PASS B06: Strict date-pattern pruning protects user-named archives like auto-respaldo-personal.zip.');
    }

    // =========================================================================
    // B07: Fail Closed on Secret Scrubbing & Verify Staged DB Before Publishing
    // =========================================================================
    {
      const b07Dir = path.join(rootTmp, 'b07');
      initDb(b07Dir);
      setSetting('github_update_token', 'ghp_SUPER_SECRET_TOKEN_123');
      setSetting('whatsapp_api_token', 'EAAB_SUPER_SECRET_META_456');
      setSetting('confirmafy_ical_url', 'https://secret.confirmafy.com/private.ics');
      setSetting('mobile_bridge_token', 'bridge-secret-789');

      const abortedFilename = 'must-not-exist-on-scrub-fail.zip';
      const abortedPath = path.join(b07Dir, 'backups', abortedFilename);

      let scrubErr: unknown = null;
      try {
        await createBackupZip({
          dataDir: b07Dir,
          filename: abortedFilename,
          excludeSecrets: true,
          _testFailSecretScrub: () => {
            throw new Error('Simulated SQLite lock during secret scrubbing');
          },
        });
      } catch (e) {
        scrubErr = e;
      }

      assert.ok(scrubErr instanceof Error, 'B07: Secret scrub failure must throw (fail closed)');
      assert.strictEqual(
        fs.existsSync(abortedPath),
        false,
        'B07: No ZIP file may be published at destination when secret scrubbing fails'
      );

      // Normal createBackupZip with excludeSecrets: true MUST scrub & verify all 4 keys
      const cleanSnap = await createBackupZip({
        dataDir: b07Dir,
        filename: 'scrubbed-verified.zip',
        excludeSecrets: true,
      });
      const extractB07 = path.join(rootTmp, 'b07-extracted');
      unzipForTest(cleanSnap.fullPath, extractB07);
      const meta = JSON.parse(fs.readFileSync(path.join(extractB07, 'backup-meta.json'), 'utf-8'));
      assert.strictEqual(meta.secretsExcluded, true);
      const probeDb = new Database(path.join(extractB07, 'podologia.db'), { readonly: true });
      try {
        const rows = probeDb
          .prepare(
            "SELECT key, value FROM app_settings WHERE key IN ('github_update_token', 'whatsapp_api_token', 'confirmafy_ical_url', 'mobile_bridge_token')"
          )
          .all() as Array<{ key: string; value: string }>;
        for (const r of rows) {
          assert.strictEqual(r.value, '', `B07: Secret key ${r.key} must be empty in published backup`);
        }
      } finally {
        probeDb.close();
      }
      closeDb();
      console.log('[backup-v163] PASS B07: Fail-closed secret scrubbing & read-only verification before publishing verified.');
    }

    // =========================================================================
    // B08: Atomic Temp-File ZIP Creation (Never Destroy Previous Good Archive)
    // =========================================================================
    {
      const b08Dir = path.join(rootTmp, 'b08');
      initDb(b08Dir);
      const targetName = 'shared-destination.zip';
      const firstGood = await createBackupZip({ dataDir: b08Dir, filename: targetName });
      const origBytes = fs.readFileSync(firstGood.fullPath);
      const origHash = sha256Buf(origBytes);
      assert.ok(origBytes.length >= 22);
      assert.strictEqual(origBytes[0], 0x50);
      assert.strictEqual(origBytes[1], 0x4b);

      // Attempt overwrite with simulated compression/IO failure
      let zipFailErr: unknown = null;
      try {
        await createBackupZip({
          dataDir: b08Dir,
          filename: targetName,
          _testFailZipCreation: () => {
            throw new Error('ENOSPC: simulated disk full during compression');
          },
        });
      } catch (e) {
        zipFailErr = e;
      }

      assert.ok(zipFailErr instanceof Error, 'B08: Simulated compression failure must throw');
      assert.ok(
        fs.existsSync(firstGood.fullPath),
        'B08: Previous valid archive must still exist after failed overwrite'
      );
      const afterBytes = fs.readFileSync(firstGood.fullPath);
      assert.strictEqual(
        sha256Buf(afterBytes),
        origHash,
        'B08: Previous valid archive must remain byte-for-byte intact after failed overwrite'
      );
      const lingeringTmps = fs
        .readdirSync(path.dirname(firstGood.fullPath))
        .filter((n) => n.includes('.tmp-'));
      assert.strictEqual(
        lingeringTmps.length,
        0,
        `B08: No lingering .tmp-* files may remain on failure, found: ${lingeringTmps.join(', ')}`
      );
      closeDb();
      console.log('[backup-v163] PASS B08: Atomic temp-file ZIP creation preserves prior archive byte-for-byte on failure.');
    }

    console.log('[backup-v163] ALL 8 BATCH-1 BACKUP & DISASTER RECOVERY CHECKS (B01-B08) PASSED!');
  } finally {
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    resetAuthCache();
    try {
      fs.rmSync(rootTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Ignore transient Windows temp handle lock
    }
  }
}

runBackupV163Verification().catch((err) => {
  console.error('[backup-v163] FAILED:', err);
  process.exit(1);
});
