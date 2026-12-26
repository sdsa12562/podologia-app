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
  type RestoreJournalRecord,
} from '../db';
import { buildPatientEvolution } from '../services/patientEvolution';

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

function createV1610BaselineTables(rawDb: Database.Database): void {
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
    VALUES
      (1, 'podologa', '${hashPassword('podologia123')}', 'podologa', 'Dinorah Salas Blancarte', 1),
      (2, 'asistente', '${hashPassword('asistente123')}', 'asistente', 'Asistente de Clínica', 1);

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
      loyalty_earned_threshold INTEGER,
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
      cancelado_motivo TEXT,
      cancelado_at TEXT,
      cancelado_by INTEGER,
      loyalty_delta INTEGER NOT NULL DEFAULT 0,
      loyalty_prev_counter INTEGER,
      loyalty_prev_reward INTEGER,
      created_by INTEGER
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
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v1612-'));
  let mainServer: Server | null = null;

  try {
    // =========================================================================
    // 1. B01: CONTENT-BASED SHA-256 VERIFICATION FOR INTERRUPTED ROLLBACK
    //    Unchanged bytes -> recovers twice;
    //    Missing file, shortened file, AND SAME-SIZE MODIFIED BYTES -> blocked, journal & backups preserved!
    // =========================================================================
    const b01BackupSrc = path.join(tempDir, 'b01-src');
    initDb(b01BackupSrc);
    getDb()
      .prepare("INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('BackupIn', 'Zip', '2026-01-01')")
      .run();
    fs.writeFileSync(path.join(b01BackupSrc, 'uploads', 'incoming.bin'), Buffer.alloc(100, 0x99));
    const b01Zip = await createBackupZip({
      dataDir: b01BackupSrc,
      targetDir: tempDir,
      filename: 'b01-v1612.zip',
      dbOnly: false,
    });
    const b01ZipPath = path.join(tempDir, b01Zip.filename);
    closeDb();

    const b01SeedDir = path.join(tempDir, 'b01-seed');
    initDb(b01SeedDir);
    getDb()
      .prepare("INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('OriginalB01', 'V1612', '2026-01-02')")
      .run();
    const original2000Bytes = Buffer.alloc(2000, 0x41); // 2,000 'A' bytes
    fs.writeFileSync(path.join(b01SeedDir, 'uploads', 'clinical-2000b.bin'), original2000Bytes);

    // Trigger interrupted rollback (DB restored, uploads locked so journal persists with v2 content inventory)
    await assert.rejects(
      async () => {
        await restoreFromBackupZip(b01ZipPath, b01SeedDir, {
          _testFailAfterSwap: () => {
            throw new Error('SIMULATED_SWAP_CRASH');
          },
          _testFailUploadsRollback: () => {
            throw new Error('SIMULATED_UPLOAD_LOCK');
          },
        });
      },
      /SIMULATED_SWAP_CRASH|SIMULATED_UPLOAD_LOCK/
    );
    closeDb();

    // Simulate rollback renameSync(bakUploadsPath -> liveUploads) completing RIGHT BEFORE crash (uploadsRestored still false)
    assert.throws(
      () => {
        recoverInterruptedRestoreIfNeeded(b01SeedDir, {
          _testAfterUploadsRollbackMoveBeforeJournal: () => {
            throw new Error('SIMULATED_CRASH_AFTER_ROLLBACK_MOVE');
          },
        });
      },
      /SIMULATED_CRASH_AFTER_ROLLBACK_MOVE/
    );

    const seedJournal = JSON.parse(
      fs.readFileSync(path.join(b01SeedDir, RESTORE_JOURNAL_FILENAME), 'utf8')
    ) as RestoreJournalRecord;
    assert.strictEqual(seedJournal.originalUploadsInventory?.version, 2, 'B01: Must record v2 content inventory');
    assert.strictEqual(seedJournal.originalUploadsInventory?.files.length, 1);
    assert.strictEqual(seedJournal.uploadsRestored, false);
    assert.ok(fs.existsSync(path.join(b01SeedDir, seedJournal.bakDbName)), 'B01: bakDbName must remain preserved');

    // Subtest 1A: Unchanged bytes -> recovers cleanly across 2 consecutive startups!
    const dirUnchanged = path.join(tempDir, 'b01-unchanged');
    copyDirSync(b01SeedDir, dirUnchanged);
    initDb(dirUnchanged);
    assert.ok(!fs.existsSync(path.join(dirUnchanged, RESTORE_JOURNAL_FILENAME)), 'B01 (unchanged): journal cleared');
    assert.ok(
      Buffer.compare(
        fs.readFileSync(path.join(dirUnchanged, 'uploads', 'clinical-2000b.bin')),
        original2000Bytes
      ) === 0
    );
    closeDb();
    initDb(dirUnchanged);
    assert.ok(getDb().prepare("SELECT id FROM patients WHERE apellidos = 'OriginalB01'").get());
    closeDb();

    // Subtest 1B: Missing file -> blocked, journal & bakDb preserved!
    const dirMissing = path.join(tempDir, 'b01-missing');
    copyDirSync(b01SeedDir, dirMissing);
    fs.unlinkSync(path.join(dirMissing, 'uploads', 'clinical-2000b.bin'));
    assert.throws(
      () => recoverInterruptedRestoreIfNeeded(dirMissing),
      /inventario original verificado|no coincide/i,
      'B01 (missing file): must block recovery'
    );
    assert.ok(fs.existsSync(path.join(dirMissing, RESTORE_JOURNAL_FILENAME)), 'B01 (missing): journal preserved');
    assert.ok(fs.existsSync(path.join(dirMissing, seedJournal.bakDbName)), 'B01 (missing): bakDb preserved');

    // Subtest 1C: Shortened file -> blocked, journal & bakDb preserved!
    const dirShortened = path.join(tempDir, 'b01-shortened');
    copyDirSync(b01SeedDir, dirShortened);
    fs.writeFileSync(path.join(dirShortened, 'uploads', 'clinical-2000b.bin'), Buffer.alloc(1500, 0x41));
    assert.throws(
      () => recoverInterruptedRestoreIfNeeded(dirShortened),
      /inventario original verificado|no coincide/i,
      'B01 (shortened file): must block recovery'
    );
    assert.ok(fs.existsSync(path.join(dirShortened, RESTORE_JOURNAL_FILENAME)), 'B01 (shortened): journal preserved');
    assert.ok(fs.existsSync(path.join(dirShortened, seedJournal.bakDbName)), 'B01 (shortened): bakDb preserved');

    // Subtest 1D: SAME-SIZE MODIFIED BYTES (2,000 'B' bytes at exact same path!) -> MUST BLOCK!
    const dirSameSizeModified = path.join(tempDir, 'b01-same-size-modified');
    copyDirSync(b01SeedDir, dirSameSizeModified);
    fs.writeFileSync(
      path.join(dirSameSizeModified, 'uploads', 'clinical-2000b.bin'),
      Buffer.alloc(2000, 0x42) // EXACT same 2,000-byte size, different content!
    );
    assert.throws(
      () => recoverInterruptedRestoreIfNeeded(dirSameSizeModified),
      /inventario original verificado|no coincide/i,
      'B01 (same-size modified bytes): SHA-256 content check MUST reject same-size byte modification!'
    );
    assert.ok(
      fs.existsSync(path.join(dirSameSizeModified, RESTORE_JOURNAL_FILENAME)),
      'B01 (same-size modified): restore-journal.json must remain preserved'
    );
    assert.ok(
      fs.existsSync(path.join(dirSameSizeModified, seedJournal.bakDbName)),
      'B01 (same-size modified): bakDb must remain preserved'
    );
    console.log('[victory-v1612] PASS B01: Content SHA-256 verification accepts unchanged bytes & blocks missing, shortened, and same-size modified bytes.');

    // =========================================================================
    // 2. F10 (v1.6.10 -> v1.6.12 UPGRADE): NULL loyalty_prev_voided_legacy_count
    //    AND C03 (v1.6.9 -> v1.6.12 HELD PHOTO CONFIRMATION & NEUTRAL WORDING)
    // =========================================================================
    const upgDir = path.join(tempDir, 'upgrade-v1610-to-v1612');
    fs.mkdirSync(path.join(upgDir, 'uploads', 'photos'), { recursive: true });
    {
      const rawDb = new Database(path.join(upgDir, 'podologia.db'));
      createV1610BaselineTables(rawDb);
      rawDb.prepare("INSERT INTO app_settings (key, value) VALUES ('loyalty_threshold', '3')").run();
      rawDb.prepare("INSERT INTO app_settings (key, value) VALUES ('migration_v164_lesion_ids_done', '1')").run();
      rawDb.prepare("INSERT INTO app_settings (key, value) VALUES ('migration_v169_lesion_photo_repair_done', '1')").run();

      // Patient 1 (F10 predating UNDATED legacy cancellation + v1.6.10 tracked ticket with NULL voided count):
      // Ticket 10 cancelled (cancelado_at NULL), Ticket 11 active -> openingRaw=1;
      // Ticket 12 added on v1.6.10 (loyalty_prev_counter=1, created_at='2026-02-01 10:00:00') -> contador=2.
      rawDb
        .prepare(
          "INSERT INTO patients (id, apellidos, nombres, telefono, contador_lealtad, recompensa_disponible) VALUES (1, 'PredatingUndated', 'Uno', '6679100001', 2, 0)"
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO tickets (id, folio, patient_id, fecha, subtotal, total, monto_pagado, metodo_pago, estado, cancelado_at, loyalty_delta, loyalty_prev_counter, loyalty_prev_reward)
           VALUES (10, 'TK-P1-1', 1, '2026-01-05', 400, 400, 400, 'efectivo', 'cancelado', NULL, 0, NULL, NULL),
                  (11, 'TK-P1-2', 1, '2026-01-10', 400, 400, 400, 'efectivo', 'activo', NULL, 0, NULL, NULL),
                  (12, 'TK-P1-3', 1, '2026-02-01', 400, 400, 400, 'efectivo', 'activo', NULL, 1, 1, 0)`
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO ticket_items (ticket_id, item_tipo, descripcion, cantidad, precio_unitario, subtotal)
           VALUES (10, 'servicio', 'Quiropodia', 1, 400, 400),
                  (11, 'servicio', 'Quiropodia', 1, 400, 400),
                  (12, 'servicio', 'Quiropodia', 1, 400, 400)`
        )
        .run();

      // Patient 2 (F10 predating DATED legacy cancellation + v1.6.10 tracked ticket):
      rawDb
        .prepare(
          "INSERT INTO patients (id, apellidos, nombres, telefono, contador_lealtad, recompensa_disponible) VALUES (2, 'PredatingDated', 'Dos', '6679100002', 2, 0)"
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO tickets (id, folio, patient_id, fecha, subtotal, total, monto_pagado, metodo_pago, estado, cancelado_at, loyalty_delta, loyalty_prev_counter, loyalty_prev_reward)
           VALUES (20, 'TK-P2-1', 2, '2026-01-05', 400, 400, 400, 'efectivo', 'cancelado', '2026-01-06 09:00:00', 0, NULL, NULL),
                  (21, 'TK-P2-2', 2, '2026-01-10', 400, 400, 400, 'efectivo', 'activo', NULL, 0, NULL, NULL),
                  (22, 'TK-P2-3', 2, '2026-02-01', 400, 400, 400, 'efectivo', 'activo', NULL, 1, 1, 0)`
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO ticket_items (ticket_id, item_tipo, descripcion, cantidad, precio_unitario, subtotal)
           VALUES (20, 'servicio', 'Quiropodia', 1, 400, 400),
                  (21, 'servicio', 'Quiropodia', 1, 400, 400),
                  (22, 'servicio', 'Quiropodia', 1, 400, 400)`
        )
        .run();

      // Patient 3 (F10 subsequent legacy void after v1.6.10 tracked ticket):
      // Tickets 30 & 31 active at upgrade (openingRaw=2), Ticket 32 added on v1.6.10 -> contador=3, reward=1.
      rawDb
        .prepare(
          "INSERT INTO patients (id, apellidos, nombres, telefono, contador_lealtad, recompensa_disponible, loyalty_earned_threshold) VALUES (3, 'SubsequentVoid', 'Tres', '6679100003', 3, 1, 3)"
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO tickets (id, folio, patient_id, fecha, subtotal, total, monto_pagado, metodo_pago, estado, cancelado_at, loyalty_delta, loyalty_prev_counter, loyalty_prev_reward)
           VALUES (30, 'TK-P3-1', 3, '2026-01-05', 400, 400, 400, 'efectivo', 'activo', NULL, 0, NULL, NULL),
                  (31, 'TK-P3-2', 3, '2026-01-10', 400, 400, 400, 'efectivo', 'activo', NULL, 0, NULL, NULL),
                  (32, 'TK-P3-3', 3, '2026-02-01', 400, 400, 400, 'efectivo', 'activo', NULL, 1, 2, 0)`
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO ticket_items (ticket_id, item_tipo, descripcion, cantidad, precio_unitario, subtotal)
           VALUES (30, 'servicio', 'Quiropodia', 1, 400, 400),
                  (31, 'servicio', 'Quiropodia', 1, 400, 400),
                  (32, 'servicio', 'Quiropodia', 1, 400, 400)`
        )
        .run();

      // C03: Reversed multi-lesion Visit 2 on Patient 1 with 2 photos so we test BOTH lesion confirm AND visit-scope confirm!
      rawDb
        .prepare(
          "INSERT INTO visits (id, patient_id, fecha, motivo_consulta, podograma_json, estado_clinico) VALUES (10, 1, '2026-01-10', 'Visita 1', ?, 'firmada')"
        )
        .run(
          JSON.stringify({
            markers: [
              { foot: 'derecho', view: 'plantar', x: 20, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-10-x20' },
              { foot: 'derecho', view: 'plantar', x: 75, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-10-x75' },
            ],
            observaciones: '',
          })
        );
      rawDb
        .prepare(
          "INSERT INTO visits (id, patient_id, fecha, motivo_consulta, podograma_json, estado_clinico) VALUES (11, 1, '2026-01-25', 'Visita 2 invertida', ?, 'firmada')"
        )
        .run(
          JSON.stringify({
            markers: [
              { foot: 'derecho', view: 'plantar', x: 75, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-10-x75' },
              { foot: 'derecho', view: 'plantar', x: 20, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-10-x20' },
            ],
            observaciones: '',
          })
        );
      rawDb
        .prepare(
          `INSERT INTO visit_photos (id, visit_id, patient_id, momento, file_path, nota, finding_key)
           VALUES (50, 11, 1, 'seguimiento', 'photos/ulcer-x75.png', 'Foto úlcera #2', 'lesion:leg-10-x20'),
                  (51, 11, 1, 'antes', 'photos/general-visit.png', 'Foto vista general', 'lesion:leg-10-x75')`
        )
        .run();

      rawDb.close();
    }

    initDb(upgDir);
    const upgApp = createExpressApp();
    const upgSrv = await new Promise<Server>((resolve) => {
      const s = upgApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = upgSrv.address();
      if (!addr || typeof addr === 'string') throw new Error('Bad addr');
      const uBase = `http://127.0.0.1:${addr.port}`;
      const login = async (username: string, password: string) => {
        const r = await fetch(`${uBase}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        assert.strictEqual(r.status, 200);
        return ((await r.json()) as { token: string }).token;
      };
      const podHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${await login('podologa', 'podologia123')}` };
      const asisHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${await login('asistente', 'asistente123')}` };

      // Verify F10 backfill set loyalty_prev_voided_legacy_count accurately (1 for P1 & P2, 0 for P3)
      const ftRows = getDb()
        .prepare('SELECT id, loyalty_prev_voided_legacy_count FROM tickets WHERE id IN (12, 22, 32) ORDER BY id ASC')
        .all() as Array<{ id: number; loyalty_prev_voided_legacy_count: number | null }>;
      assert.strictEqual(ftRows[0].loyalty_prev_voided_legacy_count, 1, 'F10 backfill: P1 undated predating void -> baseline 1');
      assert.strictEqual(ftRows[1].loyalty_prev_voided_legacy_count, 1, 'F10 backfill: P2 dated predating void -> baseline 1');
      assert.strictEqual(ftRows[2].loyalty_prev_voided_legacy_count, 0, 'F10 backfill: P3 no predating voids -> baseline 0');

      const voidUpgTk = async (id: number) => {
        const r = await fetch(`${uBase}/api/billing/tickets/${id}/void`, {
          method: 'POST',
          headers: podHdr,
          body: JSON.stringify({ motivo: 'Cancelación v1.6.12 upgrade F10' }),
        });
        assert.strictEqual(r.status, 200);
        return ((await r.json()) as {
          patient: { contador_lealtad: number; recompensa_disponible: number };
        }).patient;
      };

      // Patient 1: void ONLY Ticket 12 -> MUST stay at 1 stamp (NOT 0!)
      const p1After = await voidUpgTk(12);
      assert.strictEqual(p1After.contador_lealtad, 1, 'F10 (v1.6.10 upgrade, undated predating void): must stay at 1 stamp!');

      // Patient 2: ALSO verify runtime NULL fallback by nulling Ticket 22's column before voiding!
      getDb().prepare('UPDATE tickets SET loyalty_prev_voided_legacy_count = NULL WHERE id = 22').run();
      const p2After = await voidUpgTk(22);
      assert.strictEqual(p2After.contador_lealtad, 1, 'F10 (runtime NULL fallback, dated predating void): must stay at 1 stamp!');

      // Patient 3: void legacy Ticket 30 (newer cancelado_at) AND void tracked Ticket 32 -> MUST yield 1 stamp, reward = 0!
      await voidUpgTk(30);
      const p3After = await voidUpgTk(32);
      assert.strictEqual(p3After.contador_lealtad, 1, 'F10 (v1.6.10 upgrade, subsequent legacy void + tracked void): must leave 1 stamp');
      assert.strictEqual(p3After.recompensa_disponible, 0);

      // Verify C03 neutral wording + clinician confirm-link endpoint + RBAC
      const evoBefore = buildPatientEvolution(1);
      assert.ok(evoBefore);
      const photo50Row = getDb()
        .prepare('SELECT finding_link_review_needed, finding_link_review_reason FROM visit_photos WHERE id = 50')
        .get() as { finding_link_review_needed: number; finding_link_review_reason: string | null };
      assert.strictEqual(photo50Row.finding_link_review_needed, 1);
      assert.ok(
        photo50Row.finding_link_review_reason &&
          !photo50Row.finding_link_review_reason.includes('v1.6.9'),
        'C03: Review reason must use neutral wording without blaming v1.6.9 specifically'
      );
      assert.ok(evoBefore!.pending_today.some((p) => p.id === 'photo-link-review-50'));

      // Staff (asistente) -> 403 Forbidden
      const asisConfirm = await fetch(`${uBase}/api/patients/1/evolution/photos/50/confirm-link`, {
        method: 'POST',
        headers: asisHdr,
        body: JSON.stringify({ finding_key: 'lesion:leg-10-x75' }),
      });
      assert.strictEqual(asisConfirm.status, 403, 'C03: Asistente must get 403 on confirm-link');

      // Invalid finding_key -> 400 Bad Request
      const badKeyConfirm = await fetch(`${uBase}/api/patients/1/evolution/photos/50/confirm-link`, {
        method: 'POST',
        headers: podHdr,
        body: JSON.stringify({ finding_key: 'lesion:nonexistent-999' }),
      });
      assert.strictEqual(badKeyConfirm.status, 400, 'C03: Fabricated finding_key must return 400');

      // Admin confirms Photo #50 on x=75 -> 200 OK, review_needed=0, pending item cleared, photo appears on x=75, audit logged!
      const okConfirm50 = await fetch(`${uBase}/api/patients/1/evolution/photos/50/confirm-link`, {
        method: 'POST',
        headers: podHdr,
        body: JSON.stringify({ finding_key: 'lesion:leg-10-x75' }),
      });
      assert.strictEqual(okConfirm50.status, 200);
      const confirm50Json = (await okConfirm50.json()) as {
        ok: boolean;
        evolution: NonNullable<ReturnType<typeof buildPatientEvolution>>;
      };
      assert.strictEqual(confirm50Json.ok, true);
      assert.ok(
        !confirm50Json.evolution.pending_today.some((p) => p.id === 'photo-link-review-50'),
        'C03: Pending review item for Photo #50 must clear after clinician confirmation'
      );
      const findingX75After = confirm50Json.evolution.foot_map.findings.find(
        (f) => f.key === 'lesion:leg-10-x75'
      );
      assert.ok(
        findingX75After?.history.some((h) => h.lesion_photos.some((lp) => lp.id === 50)),
        'C03: Confirmed Photo #50 must now appear in lesion_photos of x=75'
      );
      const auditConfirm = getDb()
        .prepare("SELECT action, entity_id FROM activity_logs WHERE action = 'confirm_photo_link' AND entity_id = 50")
        .get() as { action: string; entity_id: number } | undefined;
      assert.ok(auditConfirm, 'C03: Confirmation must write audited activity_logs entry');

      // Admin confirms Photo #51 as general visit photo ({ scope: 'visit' })
      const okConfirm51 = await fetch(`${uBase}/api/patients/1/evolution/photos/51/confirm-link`, {
        method: 'POST',
        headers: podHdr,
        body: JSON.stringify({ scope: 'visit' }),
      });
      assert.strictEqual(okConfirm51.status, 200);
      const photo51After = getDb()
        .prepare('SELECT finding_key, finding_link_review_needed FROM visit_photos WHERE id = 51')
        .get() as { finding_key: string | null; finding_link_review_needed: number };
      assert.strictEqual(photo51After.finding_key, null);
      assert.strictEqual(photo51After.finding_link_review_needed, 0);
      console.log('[victory-v1612] PASS C03: Neutral review wording, Admin-only confirm-link (lesion & visit scope), RBAC 403 & audit log verified.');
    } finally {
      upgSrv.closeAllConnections?.();
      upgSrv.close();
      closeDb();
    }

    // =========================================================================
    // 3. FRESH v1.6.12 SERVER FOR:
    //    - F10: Raised-Threshold Redemption Reversal (2+1 -> redeem -> raise 6+1 -> void redeem -> void paid)
    //    - A02: Sync Conflict Count, Warnings & Bitácora Consistency + Replay Idempotency
    // =========================================================================
    const mainDir = path.join(tempDir, 'main-v1612');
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
    const podToken = ((await loginRes.json()) as { token: string }).token;
    const podHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${podToken}` };

    const createPatient = async (nombres: string, apellidos: string, telefono: string) => {
      const r = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ nombres, apellidos, telefono }),
      });
      assert.strictEqual(r.status, 201);
      return ((await r.json()) as { patient: { id: number } }).patient;
    };

    const svc = ((await (
      await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders })
    ).json()) as { services: Array<{ id: number; nombre: string }> }).services[0];

    // -------------------------------------------------------------------------
    // F10: Raised-Threshold Redemption Reversal
    // -------------------------------------------------------------------------
    setSetting('loyalty_threshold', '2');
    const patPol = await createPatient('Politica', 'Lealtad', '5558880001');

    const postTk = async (redeem: boolean) => {
      const r = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          patient_id: patPol.id,
          fecha: isoDaysFromNow(0),
          items: [
            {
              item_tipo: 'servicio',
              reference_id: svc.id,
              descripcion: svc.nombre,
              cantidad: 1,
              precio_unitario: redeem ? 0 : 400,
            },
          ],
          uso_recompensa_lealtad: redeem,
          monto_pagado: redeem ? 0 : 400,
          metodo_pago: 'efectivo',
        }),
      });
      assert.strictEqual(r.status, 201);
      return (await r.json()) as {
        ticket: { id: number };
        patient: { contador_lealtad: number; recompensa_disponible: number };
      };
    };

    const voidMain = async (id: number) => {
      const r = await fetch(`${baseUrl}/api/billing/tickets/${id}/void`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ motivo: 'Prueba cambio política F10' }),
      });
      assert.strictEqual(r.status, 200);
      return ((await r.json()) as {
        patient: { contador_lealtad: number; recompensa_disponible: number };
      }).patient;
    };

    const t1 = await postTk(false);
    const t2 = await postTk(false);
    assert.strictEqual(t2.patient.contador_lealtad, 2);
    assert.strictEqual(t2.patient.recompensa_disponible, 1);

    const t3 = await postTk(true);
    assert.strictEqual(t3.patient.contador_lealtad, 0);
    assert.strictEqual(t3.patient.recompensa_disponible, 0);
    const t3Db = getDb()
      .prepare('SELECT loyalty_prev_earned_threshold FROM tickets WHERE id = ?')
      .get(t3.ticket.id) as { loyalty_prev_earned_threshold: number | null };
    assert.strictEqual(t3Db.loyalty_prev_earned_threshold, 2, 'F10: Redemption must snapshot loyalty_prev_earned_threshold = 2');

    // Raise threshold 2+1 -> 6+1
    setSetting('loyalty_threshold', '6');

    // Void ONLY Ticket 3 (redemption) -> MUST restore recompensa_disponible = 1 & loyalty_earned_threshold = 2!
    const afterVoidT3 = await voidMain(t3.ticket.id);
    assert.strictEqual(afterVoidT3.contador_lealtad, 2);
    assert.strictEqual(
      afterVoidT3.recompensa_disponible,
      1,
      'F10: Voiding redemption after raising threshold to 6+1 must restore earned 2+1 reward while both paid visits stay active!'
    );
    const patThresholdAfter = getDb()
      .prepare('SELECT loyalty_earned_threshold FROM patients WHERE id = ?')
      .get(patPol.id) as { loyalty_earned_threshold: number | null };
    assert.strictEqual(patThresholdAfter.loyalty_earned_threshold, 2);

    // Now void Ticket 1 -> only 1 qualifying visit remains (< 2) -> 1 stamp, reward = 0!
    const afterVoidT1 = await voidMain(t1.ticket.id);
    assert.strictEqual(afterVoidT1.contador_lealtad, 1);
    assert.strictEqual(afterVoidT1.recompensa_disponible, 0);

    // Now void Ticket 2 -> 0 stamps, reward = 0!
    const afterVoidT2 = await voidMain(t2.ticket.id);
    assert.strictEqual(afterVoidT2.contador_lealtad, 0);
    assert.strictEqual(afterVoidT2.recompensa_disponible, 0);
    console.log('[victory-v1612] PASS F10: v1.6.10 NULL baseline reconciliation & raised-threshold redemption reversal verified.');

    // -------------------------------------------------------------------------
    // A02: Sync Conflict Count, Warnings & Bitácora Agreement + Clean Replay
    // -------------------------------------------------------------------------
    await createPatient('Ana', 'Flores', '5555555511');
    const tomorrowIso = isoDaysFromNow(1);
    const tomorrowCompact = tomorrowIso.replace(/-/g, '');

    const icsFirstConflict = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a02-sync-report-1',
      `DTSTART:${tomorrowCompact}T103000`,
      `DTEND:${tomorrowCompact}T111500`,
      'SUMMARY:Ana Flores - Revisión',
      'DESCRIPTION:Tel: 5555555599',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const syncRes1 = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsFirstConflict, format: 'ics' }),
    });
    assert.strictEqual(syncRes1.status, 200);
    const sync1 = (await syncRes1.json()) as {
      imported: number;
      conflicts: number;
      warnings: string[];
    };
    assert.strictEqual(sync1.imported, 1);
    assert.strictEqual(sync1.conflicts, 1, 'A02: First conflicting insert MUST report conflicts = 1');
    assert.ok(sync1.warnings.length >= 1, 'A02: First conflicting insert MUST include non-empty warning');

    const dbAppt = getDb()
      .prepare("SELECT patient_id, sync_conflict FROM appointments WHERE external_uid = 'uid-a02-sync-report-1'")
      .get() as { patient_id: number | null; sync_conflict: number };
    assert.strictEqual(dbAppt.patient_id, null);
    assert.strictEqual(dbAppt.sync_conflict, 1);

    const syncLog1 = getDb()
      .prepare("SELECT summary FROM activity_logs WHERE action = 'confirmafy_sync' ORDER BY id DESC LIMIT 1")
      .get() as { summary: string };
    assert.ok(
      syncLog1.summary.includes('1 conflicto(s)'),
      `A02: Bitácora summary must report "1 conflicto(s)", got: ${syncLog1.summary}`
    );

    // Replay EXACT same feed -> must NOT duplicate warnings or increment conflicts!
    const syncRes2 = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsFirstConflict, format: 'ics' }),
    });
    assert.strictEqual(syncRes2.status, 200);
    const sync2 = (await syncRes2.json()) as {
      imported: number;
      updated: number;
      skippedDuplicates: number;
      conflicts: number;
      warnings: string[];
    };
    assert.strictEqual(sync2.imported, 0);
    assert.strictEqual(sync2.updated, 0);
    assert.strictEqual(sync2.skippedDuplicates, 1);
    assert.strictEqual(sync2.conflicts, 0, 'A02: Unchanged replay must not report duplicate conflicts');
    assert.strictEqual(sync2.warnings.length, 0, 'A02: Unchanged replay must not emit duplicate warnings');
    console.log('[victory-v1612] PASS A02: Sync response, DB sync_conflict, warnings, Bitácora & replay idempotency all agree 100%.');

    console.log('\nALL v1.6.12 VICTORY CLOSURE TESTS PASSED (60/60 READY)!');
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
    console.error('[victory-v1612] FAILED:', err);
    process.exit(1);
  });
