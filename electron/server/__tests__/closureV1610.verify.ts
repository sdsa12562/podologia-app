import assert from 'assert';
import Database from 'better-sqlite3';
import fs from 'fs';
import type { Server } from 'http';
import os from 'os';
import path from 'path';
import { createExpressApp } from '../app';
import { createBackupZip, restoreFromBackupZip } from '../backup';
import {
  closeDb,
  getDb,
  hashPassword,
  initDb,
  recoverInterruptedRestoreIfNeeded,
  RESTORE_JOURNAL_FILENAME,
  setSetting,
  writeRestoreJournalAtomic,
  type RestoreJournalRecord,
} from '../db';
import { importConfirmafyEventsIntoDb, parseIcsContent } from '../routes/appointments';
import { buildVisitCompletePdfInput } from '../routes/visits';
import { computeWhatsAppQueue } from '../services/whatsappBot';

function isoDaysFromNow(deltaDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + deltaDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function copyDirSync(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function createV162BaselineTables(rawDb: Database.Database): void {
  rawDb.pragma('journal_mode = WAL');
  rawDb.pragma('foreign_keys = ON');
  rawDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT CHECK(role IN ('podologa', 'asistente')) NOT NULL,
      nombre_completo TEXT NOT NULL,
      activo INTEGER DEFAULT 1
    );
    INSERT INTO users (id, username, password_hash, role, nombre_completo, activo)
    VALUES (1, 'podologa', '${hashPassword('podologia123')}', 'podologa', 'Dinorah Salas Blancarte', 1);

    CREATE TABLE patients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      apellidos TEXT NOT NULL,
      nombres TEXT NOT NULL,
      fecha_registro TEXT NOT NULL DEFAULT '2025-01-10',
      telefono TEXT,
      domicilio TEXT,
      estado_civil TEXT,
      religion TEXT,
      sexo TEXT,
      edad INTEGER,
      ocupacion TEXT,
      peso_kg REAL,
      estatura_cm REAL,
      numero_calzado TEXT,
      responsable_nombre TEXT,
      responsable_telefono TEXT,
      responsable_parentesco TEXT,
      tiene_diabetes INTEGER DEFAULT 0,
      diabetes_detalle TEXT,
      tiene_hipertension INTEGER DEFAULT 0,
      hipertension_detalle TEXT,
      tiene_leucemia INTEGER DEFAULT 0,
      leucemia_detalle TEXT,
      alergias_medicamentos TEXT,
      operaciones TEXT,
      fracturas TEXT,
      otros_padecimientos TEXT,
      antecedentes_familiares TEXT,
      fuera_de_competencia INTEGER DEFAULT 0,
      alerta_clinica_nota TEXT,
      es_recurrente INTEGER DEFAULT 0,
      frecuencia_dias INTEGER DEFAULT 30,
      es_vip INTEGER DEFAULT 0,
      precio_congelado_vip REAL,
      consultas_completadas INTEGER DEFAULT 0,
      contador_lealtad INTEGER DEFAULT 0,
      recompensa_disponible INTEGER DEFAULT 0,
      saldo_pendiente REAL DEFAULT 0,
      created_at TEXT DEFAULT '2025-01-10 10:00:00'
    );

    CREATE TABLE visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL REFERENCES patients(id),
      appointment_id INTEGER,
      fecha TEXT NOT NULL,
      motivo_consulta TEXT,
      diagnostico TEXT,
      procedimientos_json TEXT DEFAULT '[]',
      podograma_json TEXT,
      referencia_medica TEXT,
      created_by INTEGER,
      created_at TEXT,
      estado_clinico TEXT DEFAULT 'firmada',
      anulada INTEGER DEFAULT 0
    );

    CREATE TABLE visit_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      momento TEXT NOT NULL,
      file_path TEXT NOT NULL,
      nota TEXT,
      finding_key TEXT,
      created_at TEXT DEFAULT '2026-01-10 10:00:00'
    );

    CREATE TABLE podograma_finding_resolutions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      foot TEXT NOT NULL,
      view TEXT NOT NULL,
      zone TEXT NOT NULL,
      finding_type TEXT NOT NULL,
      finding_key TEXT NOT NULL,
      status TEXT CHECK(status IN ('resuelto', 'persistente', 'reevaluar', 'reabierto')) NOT NULL,
      resolved_by INTEGER,
      resolved_at TEXT NOT NULL,
      source_visit_id INTEGER,
      nota TEXT,
      UNIQUE(patient_id, finding_key)
    );

    CREATE TABLE tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folio TEXT UNIQUE NOT NULL,
      patient_id INTEGER NOT NULL REFERENCES patients(id),
      visit_id INTEGER,
      fecha TEXT NOT NULL,
      subtotal REAL NOT NULL,
      descuento REAL DEFAULT 0,
      total REAL NOT NULL,
      monto_pagado REAL NOT NULL,
      saldo_generado REAL DEFAULT 0,
      metodo_pago TEXT NOT NULL,
      desglose_pago_json TEXT,
      uso_recompensa_lealtad INTEGER DEFAULT 0,
      pdf_path TEXT,
      estado TEXT DEFAULT 'activo',
      created_by INTEGER,
      created_at TEXT DEFAULT '2026-01-10 10:00:00'
    );

    CREATE TABLE ticket_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      item_tipo TEXT NOT NULL,
      reference_id INTEGER,
      descripcion TEXT NOT NULL,
      cantidad REAL NOT NULL DEFAULT 1,
      precio_unitario REAL NOT NULL,
      subtotal REAL NOT NULL
    );

    CREATE TABLE app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT '2026-01-10 10:00:00'
    );

    CREATE TABLE activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT,
      user_name TEXT,
      user_role TEXT,
      module TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT,
      entity_id INTEGER,
      summary TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT DEFAULT '2026-01-10 10:00:00'
    );
  `);
}

async function run(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v1610-'));
  let mainServer: Server | null = null;

  try {
    // =========================================================================
    // 1. B01: RENAME-BOUNDARY CRASH SNAPSHOTS + LOCK RECOVERY
    // =========================================================================
    const b01BackupSrcDir = path.join(tempDir, 'b01-backup-source');
    initDb(b01BackupSrcDir);
    getDb()
      .prepare(
        "INSERT INTO patients (apellidos, nombres, fecha_registro, telefono) VALUES ('BackupTarget', 'Reemplazo', '2026-01-01', '6670001111')"
      )
      .run();
    fs.writeFileSync(
      path.join(b01BackupSrcDir, 'uploads', 'backup-only.txt'),
      'BACKUP-CONTENT',
      'utf8'
    );
    const createdZip = await createBackupZip({
      dataDir: b01BackupSrcDir,
      targetDir: tempDir,
      filename: 'b01-incoming.zip',
      dbOnly: false,
    });
    const incomingZipPath = path.join(tempDir, createdZip.filename);
    closeDb();

    // Helper: create a fresh "live" clinic dataDir with original patient + original photo
    const makeLiveB01Dir = (name: string) => {
      const dir = path.join(tempDir, name);
      initDb(dir);
      getDb()
        .prepare(
          "INSERT INTO patients (apellidos, nombres, fecha_registro, telefono) VALUES ('OriginalLive', 'Sobrevive', '2026-01-02', '6670002222')"
        )
        .run();
      fs.writeFileSync(
        path.join(dir, 'uploads', 'original-photo.txt'),
        'ORIGINAL-LIVE-UPLOAD',
        'utf8'
      );
      return dir;
    };

    const assertRecoveredOriginal = (crashDir: string, label: string) => {
      closeDb();
      initDb(crashDir);
      const journalPath = path.join(crashDir, RESTORE_JOURNAL_FILENAME);
      assert.ok(!fs.existsSync(journalPath), `${label}: restore-journal.json must be cleaned up`);
      const leftovers = fs
        .readdirSync(crashDir)
        .filter((f) => f.includes('.restore-bak-'));
      assert.strictEqual(leftovers.length, 0, `${label}: no .restore-bak leftovers after clean recovery`);
      const origPat = getDb()
        .prepare("SELECT apellidos FROM patients WHERE apellidos = 'OriginalLive'")
        .get() as { apellidos: string } | undefined;
      assert.ok(origPat, `${label}: OriginalLive patient must survive 100% intact`);
      const backupPat = getDb()
        .prepare("SELECT apellidos FROM patients WHERE apellidos = 'BackupTarget'")
        .get();
      assert.ok(!backupPat, `${label}: Partial incoming backup patient must NOT remain`);
      const origUpload = path.join(crashDir, 'uploads', 'original-photo.txt');
      assert.ok(
        fs.existsSync(origUpload) &&
          fs.readFileSync(origUpload, 'utf8') === 'ORIGINAL-LIVE-UPLOAD',
        `${label}: original-photo.txt in uploads/ must survive 100% intact`
      );
      closeDb();
    };

    // Capture exact crash snapshots at ALL 4 rename boundaries (before/after DB rename, before/after uploads rename)
    type CrashBoundary =
      | 'before-db-rename'
      | 'after-db-rename-before-journal'
      | 'before-uploads-rename'
      | 'after-uploads-rename-before-journal';

    const boundaries: CrashBoundary[] = [
      'before-db-rename',
      'after-db-rename-before-journal',
      'before-uploads-rename',
      'after-uploads-rename-before-journal',
    ];

    for (const boundary of boundaries) {
      const liveDir = makeLiveB01Dir(`b01-live-${boundary}`);
      const crashSnapDir = path.join(tempDir, `b01-snap-${boundary}`);
      const captureCrash = () => {
        copyDirSync(liveDir, crashSnapDir);
        throw new Error(`SIMULATED_CRASH_${boundary}`);
      };

      await assert.rejects(
        async () => {
          await restoreFromBackupZip(incomingZipPath, liveDir, {
            _testBeforeDbMoveAfterIntent: boundary === 'before-db-rename' ? captureCrash : undefined,
            _testAfterDbMoveBeforeJournal:
              boundary === 'after-db-rename-before-journal' ? captureCrash : undefined,
            _testBeforeUploadsMoveAfterIntent:
              boundary === 'before-uploads-rename' ? captureCrash : undefined,
            _testAfterUploadsMoveBeforeJournal:
              boundary === 'after-uploads-rename-before-journal' ? captureCrash : undefined,
          });
        },
        new RegExp(`SIMULATED_CRASH_${boundary}`)
      );
      closeDb();

      // Verify exact pre-recovery journal state for the two critical post-rename-before-journal crashes!
      const snapJournal = JSON.parse(
        fs.readFileSync(path.join(crashSnapDir, RESTORE_JOURNAL_FILENAME), 'utf8')
      ) as RestoreJournalRecord;
      if (boundary === 'after-db-rename-before-journal') {
        assert.strictEqual(
          snapJournal.dbMovedToBak,
          false,
          'Snapshot must prove dbMovedToBak was still false before journal flush'
        );
        assert.ok(
          fs.existsSync(path.join(crashSnapDir, snapJournal.bakDbName)),
          'Snapshot must contain bakDbName on disk'
        );
        assert.ok(
          !fs.existsSync(path.join(crashSnapDir, 'podologia.db')),
          'Snapshot must have live podologia.db already moved'
        );
      }
      if (boundary === 'after-uploads-rename-before-journal') {
        assert.strictEqual(
          snapJournal.uploadsMovedToBak,
          false,
          'Snapshot must prove uploadsMovedToBak was still false before journal flush'
        );
        assert.ok(
          snapJournal.bakUploadsName &&
            fs.existsSync(path.join(crashSnapDir, snapJournal.bakUploadsName)),
          'Snapshot must contain bakUploadsName on disk'
        );
      }

      // Now run startup recovery on the crashed snapshot directory!
      assertRecoveredOriginal(crashSnapDir, `B01(${boundary})`);
    }

    // Crash 5: Mid-rollback upload lock -> bakDbPath MUST stay intact until Phase 3, then 2nd restart finishes cleanly!
    const lockLiveDir = makeLiveB01Dir('b01-live-lock');
    await assert.rejects(
      async () => {
        await restoreFromBackupZip(incomingZipPath, lockLiveDir, {
          _testFailAfterSwap: () => {
            throw new Error('SIMULATED_SWAP_FAILURE');
          },
          _testFailUploadsRollback: () => {
            throw new Error('SIMULATED_UPLOAD_LOCK');
          },
        });
      },
      /SIMULATED_SWAP_FAILURE|SIMULATED_UPLOAD_LOCK/
    );
    closeDb();
    const lockJournal = JSON.parse(
      fs.readFileSync(path.join(lockLiveDir, RESTORE_JOURNAL_FILENAME), 'utf8')
    ) as RestoreJournalRecord;
    assert.strictEqual(lockJournal.dbRestored, true);
    assert.strictEqual(lockJournal.uploadsRestored, false);
    assert.ok(
      fs.existsSync(path.join(lockLiveDir, lockJournal.bakDbName)),
      'B01: bakDbPath MUST NOT be deleted inside Phase 1 before Phase 2 uploads rollback succeeds!'
    );
    // Second restart after lock release completes Phase 2 + Phase 3 cleanly!
    assertRecoveredOriginal(lockLiveDir, 'B01(second-restart-after-lock)');

    // Safety negative test: journal says dbMovedToBak=false, bakDb missing, AND liveDb missing -> MUST THROW!
    const corruptJournalDir = path.join(tempDir, 'b01-missing-both');
    fs.mkdirSync(corruptJournalDir, { recursive: true });
    writeRestoreJournalAtomic(corruptJournalDir, {
      restoreId: 'neg-1',
      startedAt: new Date().toISOString(),
      mode: 'full',
      hasUploads: false,
      bakDbName: 'podologia.db.restore-bak-neg-1',
      bakUploadsName: null,
      dbMovedToBak: false,
      uploadsMovedToBak: false,
      dbRestored: false,
      uploadsRestored: false,
      stage: 'swapping',
    });
    assert.throws(
      () => recoverInterruptedRestoreIfNeeded(corruptJournalDir),
      /quick_check|no existe/i,
      'B01: Must THROW instead of marking dbRestored=true when neither bakDb nor valid liveDb exists'
    );
    const negJournalAfter = JSON.parse(
      fs.readFileSync(path.join(corruptJournalDir, RESTORE_JOURNAL_FILENAME), 'utf8')
    ) as RestoreJournalRecord;
    assert.strictEqual(negJournalAfter.dbRestored, false, 'B01: Must NOT flip dbRestored=true when DB is missing');
    console.log('[closure-v1610] PASS B01: All 4 rename-boundary crash snapshots, lock-retry preservation & missing-DB guard verified.');

    // =========================================================================
    // 2. C03: HISTORICAL CLUSTER MAPPING ON REVERSED VISIT-2 MARKER ORDER
    //    Tested on BOTH: (A) v1.6.2 -> v1.6.10 AND (B) v1.6.2 -> v1.6.8 -> v1.6.10
    // =========================================================================
    const buildReversedUlcerLegacyDb = (dir: string, simulateV168AlreadyRan: boolean) => {
      fs.mkdirSync(path.join(dir, 'uploads', 'photos'), { recursive: true });
      const rawDb = new Database(path.join(dir, 'podologia.db'));
      createV162BaselineTables(rawDb);

      rawDb
        .prepare(
          "INSERT INTO patients (id, apellidos, nombres, telefono, consultas_completadas) VALUES (1, 'ClusterTest', 'Rosa', '6677000001', 2)"
        )
        .run();

      const v1Markers = simulateV168AlreadyRan
        ? [
            { foot: 'derecho', view: 'plantar', x: 20, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-v168-x20' },
            { foot: 'derecho', view: 'plantar', x: 75, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-v168-x75' },
          ]
        : [
            { foot: 'derecho', view: 'plantar', x: 20, y: 80, type: 'ulcera', zone: 'Talón plantar' },
            { foot: 'derecho', view: 'plantar', x: 75, y: 80, type: 'ulcera', zone: 'Talón plantar' },
          ];

      // Visit 2 has REVERSED array order: [x=75 first (index 0), x=20 second (index 1)]!
      const v2Markers = simulateV168AlreadyRan
        ? [
            { foot: 'derecho', view: 'plantar', x: 75, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-v168-x75' },
            { foot: 'derecho', view: 'plantar', x: 20, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-v168-x20' },
          ]
        : [
            { foot: 'derecho', view: 'plantar', x: 75, y: 80, type: 'ulcera', zone: 'Talón plantar' },
            { foot: 'derecho', view: 'plantar', x: 20, y: 80, type: 'ulcera', zone: 'Talón plantar' },
          ];

      rawDb
        .prepare(
          "INSERT INTO visits (id, patient_id, fecha, motivo_consulta, podograma_json, estado_clinico) VALUES (10, 1, '2026-01-10', 'Visita 1', ?, 'firmada')"
        )
        .run(JSON.stringify({ markers: v1Markers, observaciones: '' }));

      rawDb
        .prepare(
          "INSERT INTO visits (id, patient_id, fecha, motivo_consulta, podograma_json, estado_clinico) VALUES (11, 1, '2026-01-25', 'Visita 2 invertida', ?, 'firmada')"
        )
        .run(JSON.stringify({ markers: v2Markers, observaciones: '' }));

      // Photo #2 on Visit 2 carries legacy finding_key '#2' -> historical cluster #2 (x=75), NOT Visit 2 array index 1 (x=20)!
      rawDb
        .prepare(
          "INSERT INTO visit_photos (id, visit_id, patient_id, momento, file_path, nota, finding_key) VALUES (50, 11, 1, 'seguimiento', 'photos/ulcer-x75.png', 'Foto úlcera x=75', 'derecho|plantar|talón plantar|ulcera#2')"
        )
        .run();

      if (simulateV168AlreadyRan) {
        // v1.6.8 already ran migration_v164_lesion_ids_done without touching visit_photos.finding_key
        rawDb
          .prepare("INSERT INTO app_settings (key, value) VALUES ('migration_v164_lesion_ids_done', '1')")
          .run();
      }
      rawDb.close();
    };

    for (const pathKind of ['direct-v162-to-v1610', 'staged-v162-v168-v1610'] as const) {
      const c03Dir = path.join(tempDir, `c03-${pathKind}`);
      buildReversedUlcerLegacyDb(c03Dir, pathKind === 'staged-v162-v168-v1610');

      // Run migration pass #1
      initDb(c03Dir);
      const db1 = getDb();
      const v2Row = db1.prepare('SELECT podograma_json FROM visits WHERE id = 11').get() as {
        podograma_json: string;
      };
      const v2Parsed = JSON.parse(v2Row.podograma_json) as {
        markers: Array<{ x: number; lesion_id: string }>;
      };
      const lesionX75 = v2Parsed.markers.find((m) => m.x === 75)?.lesion_id;
      const lesionX20 = v2Parsed.markers.find((m) => m.x === 20)?.lesion_id;
      assert.ok(lesionX75 && lesionX20 && lesionX75 !== lesionX20);

      const photoAfter1 = db1.prepare('SELECT finding_key FROM visit_photos WHERE id = 50').get() as {
        finding_key: string;
      };
      assert.strictEqual(
        photoAfter1.finding_key,
        `lesion:${lesionX75}`,
        `C03 (${pathKind}): Photo #2 MUST stay attached to x=75 (${lesionX75}), NOT swapped to x=20 (${lesionX20})`
      );

      // Run migration pass #2 (idempotency check)
      closeDb();
      initDb(c03Dir);
      const photoAfter2 = getDb()
        .prepare('SELECT finding_key FROM visit_photos WHERE id = 50')
        .get() as { finding_key: string };
      assert.strictEqual(
        photoAfter2.finding_key,
        `lesion:${lesionX75}`,
        `C03 (${pathKind}): 2nd startup must remain 100% idempotent on x=75`
      );
      closeDb();
    }
    console.log('[closure-v1610] PASS C03: Both v1.6.2->v1.6.10 and v1.6.2->v1.6.8->v1.6.10 preserve Photo #2 on x=75.');

    // =========================================================================
    // 3. F11: BOTH v1.6.2 -> v1.6.10 AND v1.6.2 -> v1.6.8 -> v1.6.10 VIP RECONCILIATION
    // =========================================================================
    const f11V168Dir = path.join(tempDir, 'f11-v168-to-v1610');
    fs.mkdirSync(path.join(f11V168Dir, 'uploads'), { recursive: true });
    {
      const rawDb = new Database(path.join(f11V168Dir, 'podologia.db'));
      createV162BaselineTables(rawDb);
      // Simulate v1.6.8 schema & already-run migration_v166_vip_manual_backfill_done
      rawDb.exec('ALTER TABLE patients ADD COLUMN vip_manual INTEGER NOT NULL DEFAULT 0');
      rawDb.exec('ALTER TABLE patients ADD COLUMN vip_review_needed INTEGER NOT NULL DEFAULT 0');
      rawDb
        .prepare("INSERT INTO app_settings (key, value) VALUES ('migration_v166_vip_manual_backfill_done', '1')")
        .run();

      const thisYearDate1 = `${new Date().getFullYear()}-01-10`;
      const thisYearDate2 = `${new Date().getFullYear()}-02-10`;

      // P1: Ambiguous 2-visit VIP silently promoted to vip_manual=1 by v1.6.8 (no frozen price, no admin log)
      rawDb
        .prepare(
          "INSERT INTO patients (id, apellidos, nombres, es_vip, vip_manual, precio_congelado_vip, consultas_completadas) VALUES (1, 'AmbiguoV168', 'Uno', 1, 1, NULL, 2)"
        )
        .run();
      rawDb
        .prepare(
          "INSERT INTO visits (patient_id, fecha, motivo_consulta, estado_clinico) VALUES (1, ?, 'V1', 'firmada'), (1, ?, 'V2', 'firmada')"
        )
        .run(thisYearDate1, thisYearDate2);

      // P2: Genuine manual VIP with frozen price -> MUST NOT be flagged!
      rawDb
        .prepare(
          "INSERT INTO patients (id, apellidos, nombres, es_vip, vip_manual, precio_congelado_vip, consultas_completadas) VALUES (2, 'FrozenPriceVip', 'Dos', 1, 1, 350, 1)"
        )
        .run();

      // P3: Genuine manual VIP with explicit admin audit log -> MUST NOT be flagged!
      rawDb
        .prepare(
          "INSERT INTO patients (id, apellidos, nombres, es_vip, vip_manual, precio_congelado_vip, consultas_completadas) VALUES (3, 'AdminLogVip', 'Tres', 1, 1, NULL, 1)"
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO activity_logs (user_id, username, user_name, user_role, module, action, entity_type, entity_id, summary, details_json)
           VALUES (1, 'podologa', 'Dinorah Salas Blancarte', 'podologa', 'patients', 'update', 'patient', 3, 'Asignó VIP manual', '{"es_vip":true}')`
        )
        .run();

      rawDb.close();
    }

    initDb(f11V168Dir);
    {
      const db = getDb();
      const p1 = db.prepare('SELECT es_vip, vip_manual, vip_review_needed FROM patients WHERE id = 1').get() as {
        es_vip: number;
        vip_manual: number;
        vip_review_needed: number;
      };
      assert.strictEqual(p1.vip_review_needed, 1, 'F11 (v1.6.8->v1.6.10): Ambiguous 2-visit VIP must be flagged vip_review_needed=1');
      assert.strictEqual(p1.vip_manual, 1, 'F11: Must NOT silently revoke vip_manual');

      const p2 = db.prepare('SELECT vip_manual, vip_review_needed, precio_congelado_vip FROM patients WHERE id = 2').get() as {
        vip_manual: number;
        vip_review_needed: number;
        precio_congelado_vip: number;
      };
      assert.strictEqual(p2.vip_review_needed, 0, 'F11: Frozen-price VIP must remain untouched');
      assert.strictEqual(p2.precio_congelado_vip, 350);

      const p3 = db.prepare('SELECT vip_manual, vip_review_needed FROM patients WHERE id = 3').get() as {
        vip_manual: number;
        vip_review_needed: number;
      };
      assert.strictEqual(p3.vip_review_needed, 0, 'F11: Explicit admin-log VIP must remain untouched');

      const logCnt1 = (
        db
          .prepare("SELECT COUNT(*) AS cnt FROM activity_logs WHERE action = 'migration_v1610_vip_v168_review'")
          .get() as { cnt: number }
      ).cnt;
      assert.strictEqual(logCnt1, 1, 'F11: Must write reconciliation audit notice');
    }
    // 2nd startup idempotency
    closeDb();
    initDb(f11V168Dir);
    const logCnt2 = (
      getDb()
        .prepare("SELECT COUNT(*) AS cnt FROM activity_logs WHERE action = 'migration_v1610_vip_v168_review'")
        .get() as { cnt: number }
    ).cnt;
    assert.strictEqual(logCnt2, 1, 'F11: 2nd startup must not duplicate reconciliation audit notice');
    closeDb();
    console.log('[closure-v1610] PASS F11: v1.6.2->v1.6.8->v1.6.10 flags ambiguous VIP without revoking genuine manual VIPs.');

    // =========================================================================
    // 4. F10 UPGRADE PATH: 3+1 WITH 2 LEGACY SERVICES + 1 NEW TRACKED SERVICE
    //    Void 1 legacy + 1 new in BOTH orders -> MUST result in 1 stamp, reward = 0!
    // =========================================================================
    const f10UpgDir = path.join(tempDir, 'f10-upgraded');
    fs.mkdirSync(path.join(f10UpgDir, 'uploads'), { recursive: true });
    {
      const rawDb = new Database(path.join(f10UpgDir, 'podologia.db'));
      createV162BaselineTables(rawDb);
      rawDb.prepare("INSERT INTO app_settings (key, value) VALUES ('loyalty_threshold', '3')").run();

      // Patient 1 (void legacy first, then new) & Patient 2 (void new first, then legacy)
      for (const pid of [1, 2]) {
        rawDb
          .prepare(
            "INSERT INTO patients (id, apellidos, nombres, telefono, contador_lealtad, recompensa_disponible) VALUES (?, ?, 'Legacy', ?, 2, 0)"
          )
          .run(pid, `LegVoid${pid}`, `667600000${pid}`);
        const baseTkId = pid * 100;
        rawDb
          .prepare(
            `INSERT INTO tickets (id, folio, patient_id, fecha, subtotal, total, monto_pagado, metodo_pago, estado)
             VALUES (?, ?, ?, '2026-01-10', 400, 400, 400, 'efectivo', 'activo'),
                    (?, ?, ?, '2026-01-20', 400, 400, 400, 'efectivo', 'activo')`
          )
          .run(baseTkId, `TK-L-${pid}-A`, pid, baseTkId + 1, `TK-L-${pid}-B`, pid);
        rawDb
          .prepare(
            `INSERT INTO ticket_items (ticket_id, item_tipo, descripcion, cantidad, precio_unitario, subtotal)
             VALUES (?, 'servicio', 'Quiropodia', 1, 400, 400),
                    (?, 'servicio', 'Quiropodia', 1, 400, 400)`
          )
          .run(baseTkId, baseTkId + 1);
      }
      rawDb.close();
    }

    initDb(f10UpgDir);
    const f10App = createExpressApp();
    const f10Srv = await new Promise<Server>((resolve) => {
      const s = f10App.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const f10Addr = f10Srv.address();
      if (!f10Addr || typeof f10Addr === 'string') throw new Error('bad addr');
      const f10Base = `http://127.0.0.1:${f10Addr.port}`;
      const loginR = await fetch(`${f10Base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
      });
      assert.strictEqual(loginR.status, 200);
      const tok = ((await loginR.json()) as { token: string }).token;
      const hdrs = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };

      const svcs = ((await (
        await fetch(`${f10Base}/api/billing/services`, { headers: hdrs })
      ).json()) as { services: Array<{ id: number; nombre: string }> }).services;
      const svc0 = svcs[0];

      // Add 1 new tracked service ticket to BOTH patients -> reaches 3/3 (reward = 1)
      const createSvcTk = async (pid: number) => {
        const r = await fetch(`${f10Base}/api/billing/tickets`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({
            patient_id: pid,
            fecha: isoDaysFromNow(0),
            items: [{ item_tipo: 'servicio', reference_id: svc0.id, descripcion: svc0.nombre, cantidad: 1, precio_unitario: 400 }],
            monto_pagado: 400,
            metodo_pago: 'efectivo',
          }),
        });
        assert.strictEqual(r.status, 201);
        return (await r.json()) as {
          ticket: { id: number };
          patient: { contador_lealtad: number; recompensa_disponible: number };
        };
      };

      const newTk1 = await createSvcTk(1);
      assert.strictEqual(newTk1.patient.contador_lealtad, 3);
      assert.strictEqual(newTk1.patient.recompensa_disponible, 1);

      const newTk2 = await createSvcTk(2);
      assert.strictEqual(newTk2.patient.contador_lealtad, 3);
      assert.strictEqual(newTk2.patient.recompensa_disponible, 1);

      const voidTk = async (tkId: number) => {
        const r = await fetch(`${f10Base}/api/billing/tickets/${tkId}/void`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({ motivo: 'Cancelación prueba F10 upgrade' }),
        });
        assert.strictEqual(r.status, 200);
        return ((await r.json()) as {
          patient: { contador_lealtad: number; recompensa_disponible: number };
        }).patient;
      };

      // Patient 1: void LEGACY #100 FIRST, then void NEW tracked ticket
      const p1AfterLegacy = await voidTk(100);
      assert.strictEqual(p1AfterLegacy.contador_lealtad, 2);
      assert.strictEqual(p1AfterLegacy.recompensa_disponible, 0);
      const p1AfterBoth = await voidTk(newTk1.ticket.id);
      assert.strictEqual(
        p1AfterBoth.contador_lealtad,
        1,
        'F10 upgrade (legacy then new): 1 remaining legacy service must leave exactly 1 stamp'
      );
      assert.strictEqual(p1AfterBoth.recompensa_disponible, 0);

      // Patient 2: void NEW tracked ticket FIRST, then void LEGACY #200
      const p2AfterNew = await voidTk(newTk2.ticket.id);
      assert.strictEqual(p2AfterNew.contador_lealtad, 2);
      assert.strictEqual(p2AfterNew.recompensa_disponible, 0);
      const p2AfterBoth = await voidTk(200);
      assert.strictEqual(
        p2AfterBoth.contador_lealtad,
        1,
        'F10 upgrade (new then legacy): 1 remaining legacy service must leave exactly 1 stamp'
      );
      assert.strictEqual(p2AfterBoth.recompensa_disponible, 0);
    } finally {
      f10Srv.closeAllConnections?.();
      f10Srv.close();
      closeDb();
    }

    // =========================================================================
    // 5. FRESH v1.6.10 SERVER FOR A02, F10 (ORDER-INDEPENDENT + RAISED THRESHOLD) & C09
    // =========================================================================
    const mainDir = path.join(tempDir, 'main-v1610');
    initDb(mainDir);
    const app = createExpressApp();
    mainServer = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const mAddr = mainServer.address();
    if (!mAddr || typeof mAddr === 'string') throw new Error('Bad main addr');
    const baseUrl = `http://127.0.0.1:${mAddr.port}`;

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
    });
    assert.strictEqual(loginRes.status, 200);
    const podToken = ((await loginRes.json()) as { token: string }).token;
    const podHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${podToken}` };

    const createPatient = async (nombres: string, apellidos: string, telefono: string) => {
      const r = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ nombres, apellidos, telefono }),
      });
      assert.strictEqual(r.status, 201);
      return ((await r.json()) as { patient: { id: number; telefono: string } }).patient;
    };

    const svcsRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    const svc = ((await svcsRes.json()) as {
      services: Array<{ id: number; nombre: string; precio_base: number }>;
    }).services[0];

    // -------------------------------------------------------------------------
    // A02: Partial-Name Change ("Ana Flores" -> "Ana Perez") & Unfamiliar Phone Change on Existing UID
    // -------------------------------------------------------------------------
    const ana = await createPatient('Ana', 'Flores', '6678100001');
    const tomorrowIso = isoDaysFromNow(1);
    const tomorrowCompact = tomorrowIso.replace(/-/g, '');

    setSetting('whatsapp_rule_appointment', '1');
    setSetting('whatsapp_rule_inactive', '0');
    setSetting('whatsapp_rule_diabetes', '0');
    setSetting('whatsapp_rule_loyalty', '0');
    setSetting('whatsapp_require_visit', '0');

    const icsAnaInit = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-ana-a02',
      `DTSTART:${tomorrowCompact}T100000`,
      `DTEND:${tomorrowCompact}T104500`,
      'SUMMARY:Ana Flores - Quiropodia',
      'DESCRIPTION:Tel: 6678100001',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const impAna = importConfirmafyEventsIntoDb(parseIcsContent(icsAnaInit).events, '2020-01-01');
    assert.strictEqual(impAna.imported, 1);

    const anaAppt = getDb()
      .prepare("SELECT id, patient_id, fecha_hora, sync_conflict FROM appointments WHERE external_uid = 'uid-ana-a02'")
      .get() as { id: number; patient_id: number; fecha_hora: string; sync_conflict: number };
    assert.strictEqual(anaAppt.patient_id, ana.id);
    assert.strictEqual(anaAppt.sync_conflict, 0);

    // Case 1: Partial-name change ("Ana Flores" -> "Ana Perez", NO phone, moved to 14:00)
    const icsAnaPerez = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-ana-a02',
      `DTSTART:${tomorrowCompact}T140000`,
      `DTEND:${tomorrowCompact}T144500`,
      'SUMMARY:Ana Perez - Control',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const impPartial = importConfirmafyEventsIntoDb(parseIcsContent(icsAnaPerez).events, '2020-01-01');
    assert.strictEqual(impPartial.conflicts, 1, 'A02: "Ana Flores" -> "Ana Perez" MUST flag conflict');

    const afterPartial = getDb()
      .prepare('SELECT patient_id, fecha_hora, sync_conflict FROM appointments WHERE id = ?')
      .get(anaAppt.id) as { patient_id: number; fecha_hora: string; sync_conflict: number };
    assert.strictEqual(afterPartial.sync_conflict, 1);
    assert.strictEqual(afterPartial.patient_id, ana.id);
    assert.strictEqual(
      afterPartial.fecha_hora,
      `${tomorrowIso}T10:00`,
      'A02: Original verified Ana Flores slot must remain untouched'
    );
    const qAfterPartial = computeWhatsAppQueue();
    assert.ok(
      !qAfterPartial.queue.some((c) => c.appointment_id === anaAppt.id),
      'A02: WhatsApp reminder queue must suppress conflicted appointment after partial-name change'
    );

    // Explicitly resolve conflict to test Case 2 cleanly
    const resConflict = await fetch(`${baseUrl}/api/appointments/${anaAppt.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ resolve_conflict: true }),
    });
    assert.strictEqual(resConflict.status, 200);

    // Case 2: Same full name "Ana Flores" + DIFFERENT unfamiliar phone 6679998877 -> MUST flag sync_conflict = 1!
    const icsNewPhone = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-ana-a02',
      `DTSTART:${tomorrowCompact}T150000`,
      `DTEND:${tomorrowCompact}T154500`,
      'SUMMARY:Ana Flores - Quiropodia',
      'DESCRIPTION:Tel: 6679998877',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const impNewPhone = importConfirmafyEventsIntoDb(parseIcsContent(icsNewPhone).events, '2020-01-01');
    assert.strictEqual(
      impNewPhone.conflicts,
      1,
      'A02: Same full name with unfamiliar different phone MUST trigger sync_conflict = 1'
    );
    const afterNewPhone = getDb()
      .prepare('SELECT patient_id, fecha_hora, sync_conflict, sync_conflict_reason FROM appointments WHERE id = ?')
      .get(anaAppt.id) as {
      patient_id: number;
      fecha_hora: string;
      sync_conflict: number;
      sync_conflict_reason: string | null;
    };
    assert.strictEqual(afterNewPhone.sync_conflict, 1);
    assert.strictEqual(afterNewPhone.fecha_hora, `${tomorrowIso}T10:00`);
    assert.ok(afterNewPhone.sync_conflict_reason?.includes('6679998877'));

    const anaChartPhone = (
      getDb().prepare('SELECT telefono FROM patients WHERE id = ?').get(ana.id) as { telefono: string }
    ).telefono;
    assert.strictEqual(anaChartPhone, '6678100001', 'A02: Chart phone must NOT be overwritten automatically');

    const qAfterPhone = computeWhatsAppQueue();
    assert.ok(
      !qAfterPhone.queue.some((c) => c.appointment_id === anaAppt.id),
      'A02: WhatsApp reminder queue must suppress appointment after unfamiliar phone conflict'
    );
    console.log('[closure-v1610] PASS A02: Partial-name change & unfamiliar phone change on existing UID both hold sync_conflict=1 and suppress reminders.');

    // -------------------------------------------------------------------------
    // F10: Order-Independent 2+1 Service Voids & Raised Threshold Preservation
    // -------------------------------------------------------------------------
    setSetting('loyalty_threshold', '2');

    const sellService = async (pid: number) => {
      const r = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          patient_id: pid,
          fecha: isoDaysFromNow(0),
          items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: svc.nombre, cantidad: 1, precio_unitario: 400 }],
          monto_pagado: 400,
          metodo_pago: 'efectivo',
        }),
      });
      assert.strictEqual(r.status, 201);
      return (await r.json()) as {
        ticket: { id: number };
        patient: { contador_lealtad: number; recompensa_disponible: number };
      };
    };

    const voidTicket = async (tkId: number) => {
      const r = await fetch(`${baseUrl}/api/billing/tickets/${tkId}/void`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ motivo: 'Prueba orden F10' }),
      });
      assert.strictEqual(r.status, 200);
      return ((await r.json()) as {
        patient: { contador_lealtad: number; recompensa_disponible: number };
      }).patient;
    };

    // Order A: sell 3 services at 2+1, void #1 then #3 -> 1 stamp, reward = 0!
    const patF10A = await createPatient('Orden', 'UnoTres', '6678200001');
    const a1 = await sellService(patF10A.id);
    const a2 = await sellService(patF10A.id);
    const a3 = await sellService(patF10A.id);
    assert.strictEqual(a3.patient.contador_lealtad, 2);
    assert.strictEqual(a3.patient.recompensa_disponible, 1);

    const aAfterVoid1 = await voidTicket(a1.ticket.id);
    assert.strictEqual(aAfterVoid1.contador_lealtad, 2);
    assert.strictEqual(aAfterVoid1.recompensa_disponible, 1);
    const aAfterVoid3 = await voidTicket(a3.ticket.id);
    assert.strictEqual(aAfterVoid3.contador_lealtad, 1, 'F10: Void #1 then #3 must leave 1 stamp');
    assert.strictEqual(aAfterVoid3.recompensa_disponible, 0, 'F10: Void #1 then #3 must clear reward');
    assert.ok(a2.ticket.id > 0);

    // Order B: sell 3 services at 2+1, void ONLY #3 -> 2 stamps, reward = 1; then void #1 -> 1 stamp, reward = 0!
    const patF10B = await createPatient('Orden', 'TresUno', '6678200002');
    const b1 = await sellService(patF10B.id);
    await sellService(patF10B.id);
    const b3 = await sellService(patF10B.id);
    const bAfterVoid3 = await voidTicket(b3.ticket.id);
    assert.strictEqual(bAfterVoid3.contador_lealtad, 2, 'F10: Voiding only #3 leaves 2 active services -> 2 stamps');
    assert.strictEqual(bAfterVoid3.recompensa_disponible, 1, 'F10: Voiding only #3 preserves reward');
    const bAfterVoid1 = await voidTicket(b1.ticket.id);
    assert.strictEqual(bAfterVoid1.contador_lealtad, 1, 'F10: Void #3 then #1 must leave 1 stamp');
    assert.strictEqual(bAfterVoid1.recompensa_disponible, 0, 'F10: Void #3 then #1 must clear reward');

    // Raised threshold 2 -> 6 after earning reward + product-only cream void + service voids
    const patF10C = await createPatient('Umbral', 'Subido', '6678200003');
    await sellService(patF10C.id);
    const c2 = await sellService(patF10C.id);
    const c3 = await sellService(patF10C.id);
    assert.strictEqual(c3.patient.recompensa_disponible, 1);

    // Raise threshold 2 -> 6!
    setSetting('loyalty_threshold', '6');

    const creamInvRes = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombre: 'Crema F10',
        tipo: 'producto_venta',
        stock_actual: 20,
        stock_minimo: 5,
        precio_venta: 150,
      }),
    });
    const { item: cream } = (await creamInvRes.json()) as { item: { id: number } };
    const creamTkRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF10C.id,
        fecha: isoDaysFromNow(0),
        items: [{ item_tipo: 'producto', reference_id: cream.id, descripcion: 'Crema F10', cantidad: 1, precio_unitario: 150 }],
        monto_pagado: 150,
        metodo_pago: 'efectivo',
      }),
    });
    const { ticket: creamTk } = (await creamTkRes.json()) as { ticket: { id: number } };

    // Product-only void preserves reward!
    const cAfterCream = await voidTicket(creamTk.id);
    assert.strictEqual(cAfterCream.recompensa_disponible, 1, 'F10: Product-only void must preserve earned reward');
    // Void 3rd service (2 active remain >= earnedThreshold=2) -> reward STILL preserved!
    const cAfterVoid3 = await voidTicket(c3.ticket.id);
    assert.strictEqual(cAfterVoid3.recompensa_disponible, 1, 'F10: 2 active services >= earned threshold 2 must preserve reward');
    // Void 2nd service too (1 active remains < earnedThreshold=2) -> 1 stamp, reward = 0!
    const cAfterVoid2 = await voidTicket(c2.ticket.id);
    assert.strictEqual(cAfterVoid2.contador_lealtad, 1);
    assert.strictEqual(cAfterVoid2.recompensa_disponible, 0, 'F10: Dropping below earned threshold must revoke reward');
    console.log('[closure-v1610] PASS F10: Order-independent service voids, upgrade pre-cutoff adjustment & raised-threshold preservation verified.');

    // -------------------------------------------------------------------------
    // C09: Exact Single Standalone Risk Assessment (No Silent Highest-ID Pick on Competing Assessments)
    // -------------------------------------------------------------------------
    const patC09 = await createPatient('Esteban', 'Riesgo Exacto', '6678300001');
    const dayOneAssessment = isoDaysFromNow(-6);
    const dayTwoAssessments = isoDaysFromNow(-5);

    // Day 1: 1 visit + 1 standalone assessment -> attached as standalone_same_day, unlinked = 0
    const vOne = ((await (
      await fetch(`${baseUrl}/api/patients/${patC09.id}/visits`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ fecha: dayOneAssessment, motivo_consulta: 'Consulta única' }),
      })
    ).json()) as { visit: { id: number } }).visit;
    await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patC09.id,
        visit_id: null,
        fecha: dayOneAssessment,
        observaciones: 'Evaluación única del día',
      }),
    });
    const pdfOne = buildVisitCompletePdfInput(vOne.id);
    assert.strictEqual(pdfOne.status, 200);
    assert.ok(pdfOne.input?.riskAssessment, 'C09: 1 visit + 1 standalone assessment must attach');
    assert.strictEqual(pdfOne.input?.riskAssessmentScope, 'standalone_same_day');
    assert.strictEqual(pdfOne.input?.unlinkedSameDayAssessmentsCount, 0);

    // Day 2: 1 visit + 2 conflicting standalone assessments -> riskAssessment = null, unlinked = 2!
    const vCompeting = ((await (
      await fetch(`${baseUrl}/api/patients/${patC09.id}/visits`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ fecha: dayTwoAssessments, motivo_consulta: 'Consulta con evaluaciones en conflicto' }),
      })
    ).json()) as { visit: { id: number } }).visit;
    await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patC09.id,
        visit_id: null,
        fecha: dayTwoAssessments,
        observaciones: 'Evaluación 1: sensibilidad conservada',
      }),
    });
    await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patC09.id,
        visit_id: null,
        fecha: dayTwoAssessments,
        observaciones: 'Evaluación 2: sensibilidad ausente',
      }),
    });

    const pdfCompeting = buildVisitCompletePdfInput(vCompeting.id);
    assert.strictEqual(pdfCompeting.status, 200);
    assert.strictEqual(
      pdfCompeting.input?.riskAssessment,
      null,
      'C09: 1 visit + 2 competing standalone assessments must NOT silently pick highest-ID row'
    );
    assert.strictEqual(pdfCompeting.input?.riskAssessmentScope, null);
    assert.strictEqual(
      pdfCompeting.input?.unlinkedSameDayAssessmentsCount,
      2,
      'C09: Must disclose unlinkedSameDayAssessmentsCount = 2 for explicit clinician linking'
    );
    console.log('[closure-v1610] PASS C09: Single standalone attaches; competing standalone assessments are disclosed instead of silently picked.');

    console.log('\nALL v1.6.10 CLOSURE TESTS PASSED (6/6 items verified)!');
  } finally {
    if (mainServer) {
      mainServer.closeAllConnections?.();
      mainServer.close();
    }
    closeDb();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup on Windows
    }
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[closure-v1610] FAILED:', err);
    process.exit(1);
  });
