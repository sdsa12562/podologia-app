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
import {
  containsWholeNormalizedName,
  importConfirmafyEventsIntoDb,
  parseIcsContent,
} from '../routes/appointments';
import { buildPatientEvolution } from '../services/patientEvolution';
import { computeWhatsAppQueue } from '../services/whatsappBot';

function isoDaysFromNow(deltaDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + deltaDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v1611-'));
  let mainServer: Server | null = null;

  try {
    // =========================================================================
    // 1. C03: ALL 4 UPGRADE PATHS FOR MULTI-LESION REVERSED-ORDER PHOTO #2
    //    (a) v1.6.2 -> v1.6.11 (direct)
    //    (b) v1.6.2 -> v1.6.8 -> v1.6.11
    //    (c) v1.6.2 -> v1.6.9 -> v1.6.11 (buggy v1.6.9 swapped Photo #2 to x=20!)
    //    (d) v1.6.2 -> v1.6.8 -> v1.6.9 -> v1.6.11
    // =========================================================================
    type C03Path = 'direct' | 'via-168' | 'via-169' | 'via-168-169';
    const c03Paths: C03Path[] = ['direct', 'via-168', 'via-169', 'via-168-169'];

    for (const pKind of c03Paths) {
      const dir = path.join(tempDir, `c03-${pKind}`);
      fs.mkdirSync(path.join(dir, 'uploads', 'photos'), { recursive: true });
      const rawDb = new Database(path.join(dir, 'podologia.db'));
      createV162BaselineTables(rawDb);

      rawDb
        .prepare(
          "INSERT INTO patients (id, apellidos, nombres, telefono, consultas_completadas) VALUES (1, 'MultiLesion', 'Elena', '6671112233', 2)"
        )
        .run();

      const hasPreAssignedIds = pKind !== 'direct';
      const v1Markers = hasPreAssignedIds
        ? [
            { foot: 'derecho', view: 'plantar', x: 20, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-10-x20' },
            { foot: 'derecho', view: 'plantar', x: 75, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-10-x75' },
          ]
        : [
            { foot: 'derecho', view: 'plantar', x: 20, y: 80, type: 'ulcera', zone: 'Talón plantar' },
            { foot: 'derecho', view: 'plantar', x: 75, y: 80, type: 'ulcera', zone: 'Talón plantar' },
          ];

      // Visit 2 reversed array order: [x=75 (index 0), x=20 (index 1)]
      const v2Markers = hasPreAssignedIds
        ? [
            { foot: 'derecho', view: 'plantar', x: 75, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-10-x75' },
            { foot: 'derecho', view: 'plantar', x: 20, y: 80, type: 'ulcera', zone: 'Talón plantar', lesion_id: 'leg-10-x20' },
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

      // On direct & via-168: Photo #2 still has legacy key '#2'.
      // On via-169 & via-168-169: buggy v1.6.9 already rewrote Photo #2 to 'lesion:leg-10-x20' (wrong array slot!)
      // and set migration_v169_lesion_photo_repair_done = '1' (WITHOUT migration_v1610_cluster_safe_applied)!
      const passedV169 = pKind === 'via-169' || pKind === 'via-168-169';
      const initialPhotoKey = passedV169
        ? 'lesion:leg-10-x20'
        : 'derecho|plantar|talón plantar|ulcera#2';

      rawDb
        .prepare(
          "INSERT INTO visit_photos (id, visit_id, patient_id, momento, file_path, nota, finding_key) VALUES (50, 11, 1, 'seguimiento', 'photos/ulcer-x75.png', 'Foto úlcera #2', ?)"
        )
        .run(initialPhotoKey);

      if (hasPreAssignedIds) {
        rawDb
          .prepare("INSERT INTO app_settings (key, value) VALUES ('migration_v164_lesion_ids_done', '1')")
          .run();
      }
      if (passedV169) {
        rawDb
          .prepare("INSERT INTO app_settings (key, value) VALUES ('migration_v169_lesion_photo_repair_done', '1')")
          .run();
      }
      rawDb.close();

      // Run v1.6.11 migration pass #1 AND pass #2 (idempotency)
      for (const pass of [1, 2]) {
        initDb(dir);
        const db = getDb();
        const v2Row = db.prepare('SELECT podograma_json FROM visits WHERE id = 11').get() as {
          podograma_json: string;
        };
        const v2Parsed = JSON.parse(v2Row.podograma_json) as {
          markers: Array<{ x: number; lesion_id: string }>;
        };
        const lidX75 = v2Parsed.markers.find((m) => m.x === 75)!.lesion_id;
        const lidX20 = v2Parsed.markers.find((m) => m.x === 20)!.lesion_id;

        const photo = db
          .prepare('SELECT finding_key, finding_link_review_needed, finding_link_review_reason FROM visit_photos WHERE id = 50')
          .get() as {
          finding_key: string;
          finding_link_review_needed: number;
          finding_link_review_reason: string | null;
        };
        const evo = buildPatientEvolution(1);
        assert.ok(evo);
        const findingX20 = evo!.foot_map.findings.find((f) => f.key === `lesion:${lidX20}`);
        const findingX75 = evo!.foot_map.findings.find((f) => f.key === `lesion:${lidX75}`);
        assert.ok(findingX20 && findingX75);

        if (!passedV169) {
          assert.strictEqual(
            photo.finding_key,
            `lesion:${lidX75}`,
            `C03 (${pKind} pass ${pass}): Must confirm Photo #2 on x=75`
          );
          assert.strictEqual(
            photo.finding_link_review_needed,
            0,
            `C03 (${pKind} pass ${pass}): review_needed must be 0`
          );
          assert.ok(
            findingX75!.history.some((h) => h.lesion_photos.some((lp) => lp.id === 50)),
            `C03 (${pKind}): Photo #2 must appear confirmed on x=75`
          );
        } else {
          assert.strictEqual(
            photo.finding_link_review_needed,
            1,
            `C03 (${pKind} pass ${pass}): v1.6.9-upgraded reversed-order photo MUST be flagged finding_link_review_needed=1`
          );
          assert.ok(
            photo.finding_link_review_reason && photo.finding_link_review_reason.includes(lidX75),
            `C03 (${pKind}): Reason must list competing lesions`
          );
          assert.strictEqual(
            photo.finding_key,
            'lesion:leg-10-x20',
            `C03 (${pKind}): Must NOT blindly swap finding_key`
          );
          // Must NOT be silently shown as confirmed under x=20 lesion_photos!
          assert.ok(
            !findingX20!.history.some((h) => h.lesion_photos.some((lp) => lp.id === 50)),
            `C03 (${pKind}): Flagged photo must NOT appear as confirmed lesion_photo on x=20`
          );
          assert.ok(
            findingX20!.history.some((h) =>
              h.visit_photos.some((vp) => vp.id === 50 && vp.finding_link_review_needed === 1)
            ),
            `C03 (${pKind}): Flagged photo must be held in visit_photos with finding_link_review_needed=1`
          );
          assert.ok(
            evo!.pending_today.some((pt) => pt.id === 'photo-link-review-50'),
            `C03 (${pKind}): Flagged photo must surface in pending_today`
          );
          const logCnt = (
            db
              .prepare("SELECT COUNT(*) AS cnt FROM activity_logs WHERE action = 'v169_multilesion_photo_review'")
              .get() as { cnt: number }
          ).cnt;
          assert.strictEqual(
            logCnt,
            1,
            `C03 (${pKind} pass ${pass}): Audit notice must exist once (idempotent)`
          );
        }
        closeDb();
      }
    }
    console.log('[final-v1611] PASS C03: All 4 upgrade paths (direct, via-1.6.8, via-1.6.9, via-1.6.8+1.6.9) verified & idempotent.');

    // =========================================================================
    // 2. B01: CRASH IMMEDIATELY AFTER ROLLBACK MOVES bakUploads -> liveUploads
    //    (BEFORE uploadsRestored=true PERSISTS) + TAMPERED UPLOADS REJECTION
    // =========================================================================
    const b01BackupSrc = path.join(tempDir, 'b01-src');
    initDb(b01BackupSrc);
    getDb()
      .prepare("INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('Incoming', 'Zip', '2026-01-01')")
      .run();
    fs.writeFileSync(path.join(b01BackupSrc, 'uploads', 'incoming.txt'), 'INCOMING', 'utf8');
    const b01ZipInfo = await createBackupZip({
      dataDir: b01BackupSrc,
      targetDir: tempDir,
      filename: 'b01-v1611.zip',
      dbOnly: false,
    });
    const b01ZipPath = path.join(tempDir, b01ZipInfo.filename);
    closeDb();

    // Test 2A: Crash right after rollback renames bakUploads -> liveUploads (before uploadsRestored: true persists!)
    const b01Dir = path.join(tempDir, 'b01-rollback-rename-crash');
    initDb(b01Dir);
    getDb()
      .prepare("INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('OriginalB01', 'Intacto', '2026-01-02')")
      .run();
    fs.writeFileSync(path.join(b01Dir, 'uploads', 'orig-a.txt'), 'ORIGINAL-PHOTO-AAA', 'utf8');
    fs.writeFileSync(path.join(b01Dir, 'uploads', 'orig-b.txt'), 'ORIGINAL-PHOTO-BBB-12345', 'utf8');

    // Trigger swap failure + upload lock so journal persists with originalUploadsInventory & uploadsRestored=false
    await assert.rejects(
      async () => {
        await restoreFromBackupZip(b01ZipPath, b01Dir, {
          _testFailAfterSwap: () => {
            throw new Error('SIMULATED_SWAP_CRASH');
          },
          _testFailUploadsRollback: () => {
            throw new Error('SIMULATED_FIRST_LOCK');
          },
        });
      },
      /SIMULATED_SWAP_CRASH|SIMULATED_FIRST_LOCK/
    );
    closeDb();

    const jBeforeRetry = JSON.parse(
      fs.readFileSync(path.join(b01Dir, RESTORE_JOURNAL_FILENAME), 'utf8')
    ) as RestoreJournalRecord;
    assert.ok(jBeforeRetry.originalUploadsInventory, 'B01: Journal must carry originalUploadsInventory');
    assert.strictEqual(jBeforeRetry.originalUploadsInventory!.fileCount, 2);

    // Startup #1: rollback renames bakUploads -> liveUploads, then CRASHES before writing uploadsRestored: true!
    assert.throws(
      () => {
        recoverInterruptedRestoreIfNeeded(b01Dir, {
          _testAfterUploadsRollbackMoveBeforeJournal: () => {
            throw new Error('SIMULATED_CRASH_AFTER_ROLLBACK_RENAME');
          },
        });
      },
      /SIMULATED_CRASH_AFTER_ROLLBACK_RENAME/
    );
    // Confirm bakUploads is GONE, liveUploads exists, and journal STILL has uploadsRestored: false!
    assert.ok(
      jBeforeRetry.bakUploadsName &&
        !fs.existsSync(path.join(b01Dir, jBeforeRetry.bakUploadsName)),
      'B01: bakUploadsPath must be gone after rename'
    );
    const jMidCrash = JSON.parse(
      fs.readFileSync(path.join(b01Dir, RESTORE_JOURNAL_FILENAME), 'utf8')
    ) as RestoreJournalRecord;
    assert.strictEqual(jMidCrash.uploadsRestored, false);

    // Startup #2: MUST verify liveUploads against originalUploadsInventory, recover cleanly, and delete journal!
    initDb(b01Dir);
    assert.ok(
      !fs.existsSync(path.join(b01Dir, RESTORE_JOURNAL_FILENAME)),
      'B01: Startup #2 must verify inventory and remove restore-journal.json'
    );
    assert.strictEqual(
      fs.readFileSync(path.join(b01Dir, 'uploads', 'orig-a.txt'), 'utf8'),
      'ORIGINAL-PHOTO-AAA'
    );
    assert.ok(
      getDb().prepare("SELECT id FROM patients WHERE apellidos = 'OriginalB01'").get(),
      'B01: Original DB must remain intact'
    );
    closeDb();

    // Startup #3 (consecutive clean boot): MUST open cleanly!
    initDb(b01Dir);
    assert.ok(getDb().prepare("SELECT id FROM patients WHERE apellidos = 'OriginalB01'").get());
    closeDb();

    // Test 2B: Tampered/incomplete liveUploads with missing bakUploadsPath -> MUST REFUSE & PRESERVE STATE!
    const b01TamperDir = path.join(tempDir, 'b01-tampered-uploads');
    initDb(b01TamperDir);
    getDb()
      .prepare("INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('TamperCheck', 'Uno', '2026-01-03')")
      .run();
    fs.writeFileSync(path.join(b01TamperDir, 'uploads', 'orig-a.txt'), 'ORIGINAL-PHOTO-AAA', 'utf8');
    await assert.rejects(
      async () => {
        await restoreFromBackupZip(b01ZipPath, b01TamperDir, {
          _testFailAfterSwap: () => {
            throw new Error('SIMULATED_SWAP_CRASH');
          },
          _testFailUploadsRollback: () => {
            throw new Error('SIMULATED_LOCK');
          },
        });
      },
      /SIMULATED_SWAP_CRASH|SIMULATED_LOCK/
    );
    closeDb();
    const jTamper = JSON.parse(
      fs.readFileSync(path.join(b01TamperDir, RESTORE_JOURNAL_FILENAME), 'utf8')
    ) as RestoreJournalRecord;
    // Remove bakUploads AND tamper with liveUploads (wrong file / incomplete)
    if (jTamper.bakUploadsName) {
      fs.rmSync(path.join(b01TamperDir, jTamper.bakUploadsName), { recursive: true, force: true });
    }
    fs.writeFileSync(path.join(b01TamperDir, 'uploads', 'corrupt-extra.txt'), 'TAMPERED', 'utf8');

    assert.throws(
      () => recoverInterruptedRestoreIfNeeded(b01TamperDir),
      /inventario original verificado|no coincide/i,
      'B01: Must REFUSE tampered/unverified liveUploads when bakUploads is missing'
    );
    assert.ok(
      fs.existsSync(path.join(b01TamperDir, RESTORE_JOURNAL_FILENAME)),
      'B01: Journal must remain preserved when tampered uploads are rejected'
    );
    console.log('[final-v1611] PASS B01: Rollback-rename crash recovers via inventory digest; tampered uploads rejected safely.');

    // =========================================================================
    // 3. F10 UPGRADE PATHS:
    //    (A) Pre-existing cancelled legacy service + active legacy service (contador=1):
    //        add Ticket 3 -> void Ticket 3 -> stays 1 stamp (NOT 0!)
    //    (B) Two active legacy services (contador=2):
    //        add Ticket 3 -> void Ticket 1 + Ticket 3 -> 1 stamp, reward = 0!
    // =========================================================================
    const f10Dir = path.join(tempDir, 'f10-v162-upgrade');
    fs.mkdirSync(path.join(f10Dir, 'uploads'), { recursive: true });
    {
      const rawDb = new Database(path.join(f10Dir, 'podologia.db'));
      createV162BaselineTables(rawDb);
      rawDb.prepare("INSERT INTO app_settings (key, value) VALUES ('loyalty_threshold', '3')").run();

      // Patient 1: Ticket 10 ALREADY CANCELLED in v1.6.2, Ticket 11 ACTIVE -> contador_lealtad = 1
      rawDb
        .prepare(
          "INSERT INTO patients (id, apellidos, nombres, telefono, contador_lealtad, recompensa_disponible) VALUES (1, 'PreCancelled', 'Uno', '6675000001', 1, 0)"
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO tickets (id, folio, patient_id, fecha, subtotal, total, monto_pagado, metodo_pago, estado)
           VALUES (10, 'TK-OLD-CANCEL', 1, '2026-01-05', 400, 400, 400, 'efectivo', 'cancelado'),
                  (11, 'TK-OLD-ACTIVE', 1, '2026-01-10', 400, 400, 400, 'efectivo', 'activo')`
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO ticket_items (ticket_id, item_tipo, descripcion, cantidad, precio_unitario, subtotal)
           VALUES (10, 'servicio', 'Quiropodia', 1, 400, 400),
                  (11, 'servicio', 'Quiropodia', 1, 400, 400)`
        )
        .run();

      // Patient 2: Tickets 20 & 21 BOTH ACTIVE in v1.6.2 -> contador_lealtad = 2
      rawDb
        .prepare(
          "INSERT INTO patients (id, apellidos, nombres, telefono, contador_lealtad, recompensa_disponible) VALUES (2, 'BothActive', 'Dos', '6675000002', 2, 0)"
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO tickets (id, folio, patient_id, fecha, subtotal, total, monto_pagado, metodo_pago, estado)
           VALUES (20, 'TK-ACT-1', 2, '2026-01-05', 400, 400, 400, 'efectivo', 'activo'),
                  (21, 'TK-ACT-2', 2, '2026-01-10', 400, 400, 400, 'efectivo', 'activo')`
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO ticket_items (ticket_id, item_tipo, descripcion, cantidad, precio_unitario, subtotal)
           VALUES (20, 'servicio', 'Quiropodia', 1, 400, 400),
                  (21, 'servicio', 'Quiropodia', 1, 400, 400)`
        )
        .run();
      rawDb.close();
    }

    initDb(f10Dir);
    const f10App = createExpressApp();
    const f10Srv = await new Promise<Server>((resolve) => {
      const s = f10App.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = f10Srv.address();
      if (!addr || typeof addr === 'string') throw new Error('Bad addr');
      const uBase = `http://127.0.0.1:${addr.port}`;
      const loginR = await fetch(`${uBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
      });
      const tok = ((await loginR.json()) as { token: string }).token;
      const hdrs = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
      const svc0 = ((await (
        await fetch(`${uBase}/api/billing/services`, { headers: hdrs })
      ).json()) as { services: Array<{ id: number; nombre: string }> }).services[0];

      const sellSvc = async (pid: number) => {
        const r = await fetch(`${uBase}/api/billing/tickets`, {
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
      const voidTk = async (tkId: number) => {
        const r = await fetch(`${uBase}/api/billing/tickets/${tkId}/void`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({ motivo: 'Cancelación prueba F10 v1.6.11' }),
        });
        assert.strictEqual(r.status, 200);
        return ((await r.json()) as {
          patient: { contador_lealtad: number; recompensa_disponible: number };
        }).patient;
      };

      // Patient 1 (1 pre-cancelled + 1 active): add Ticket 3 -> contador=2 -> void Ticket 3 -> MUST stay 1 (NOT 0!)
      const p1Tk3 = await sellSvc(1);
      assert.strictEqual(p1Tk3.patient.contador_lealtad, 2);
      const p1AfterVoid3 = await voidTk(p1Tk3.ticket.id);
      assert.strictEqual(
        p1AfterVoid3.contador_lealtad,
        1,
        'F10: Pre-existing historical cancelled ticket MUST NOT be double-subtracted when voiding Ticket 3!'
      );
      assert.strictEqual(p1AfterVoid3.recompensa_disponible, 0);

      // Patient 2 (2 active legacy): add Ticket 3 -> void Ticket 20 + Ticket 3 -> 1 stamp, reward = 0!
      const p2Tk3 = await sellSvc(2);
      assert.strictEqual(p2Tk3.patient.contador_lealtad, 3);
      assert.strictEqual(p2Tk3.patient.recompensa_disponible, 1);
      await voidTk(20);
      const p2AfterBoth = await voidTk(p2Tk3.ticket.id);
      assert.strictEqual(p2AfterBoth.contador_lealtad, 1);
      assert.strictEqual(p2AfterBoth.recompensa_disponible, 0);
    } finally {
      f10Srv.closeAllConnections?.();
      f10Srv.close();
      closeDb();
    }

    // =========================================================================
    // 4. FRESH v1.6.11 INSTANCE FOR A02 & F10 (REDEMPTION VOID ORDER-INDEPENDENCE)
    // =========================================================================
    const mainDir = path.join(tempDir, 'main-v1611');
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
    // A02: Whole-Token Name Matching + First-Import Unfamiliar Phone Guard
    // -------------------------------------------------------------------------
    assert.strictEqual(containsWholeNormalizedName('mariana flores - seguimiento', 'ana flores'), false);
    assert.strictEqual(containsWholeNormalizedName('cita ana flores - seguimiento', 'ana flores'), true);
    assert.strictEqual(containsWholeNormalizedName('ana floresita', 'ana flores'), false);

    const ana = await createPatient('Ana', 'Flores', '5555555511');
    const tomorrowIso = isoDaysFromNow(1);
    const tomorrowCompact = tomorrowIso.replace(/-/g, '');

    setSetting('whatsapp_rule_appointment', '1');
    setSetting('whatsapp_rule_inactive', '0');
    setSetting('whatsapp_rule_diabetes', '0');
    setSetting('whatsapp_rule_loyalty', '0');
    setSetting('whatsapp_require_visit', '0');

    // A02-1: FIRST IMPORT for "Ana Flores" with unfamiliar phone 5555555599 -> patient_id=null, sync_conflict=1, 0 WA!
    const icsFirstBadPhone = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-first-bad-phone',
      `DTSTART:${tomorrowCompact}T090000`,
      `DTEND:${tomorrowCompact}T094500`,
      'SUMMARY:Ana Flores - Primera visita',
      'DESCRIPTION:Tel: 5555555599',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    importConfirmafyEventsIntoDb(parseIcsContent(icsFirstBadPhone).events, '2020-01-01');
    const firstBadRow = getDb()
      .prepare("SELECT id, patient_id, sync_conflict, sync_conflict_reason FROM appointments WHERE external_uid = 'uid-first-bad-phone'")
      .get() as {
      id: number;
      patient_id: number | null;
      sync_conflict: number;
      sync_conflict_reason: string | null;
    };
    assert.strictEqual(
      firstBadRow.patient_id,
      null,
      'A02: First import with unfamiliar phone MUST NOT auto-assign Ana Flores'
    );
    assert.strictEqual(firstBadRow.sync_conflict, 1, 'A02: First import with unfamiliar phone MUST flag sync_conflict=1');
    assert.ok(firstBadRow.sync_conflict_reason?.includes('5555555599'));

    const q1 = computeWhatsAppQueue();
    assert.strictEqual(
      q1.queue.filter((c) => c.appointment_id === firstBadRow.id).length,
      0,
      'A02: Unfamiliar-phone first import must generate 0 WhatsApp reminders'
    );

    // A02-2: Valid matching "Ana Flores" + 5555555511 control -> links cleanly and appears in WA queue ONCE!
    const icsValidAna = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-valid-ana',
      `DTSTART:${tomorrowCompact}T110000`,
      `DTEND:${tomorrowCompact}T114500`,
      'SUMMARY:Cita Ana Flores - seguimiento',
      'DESCRIPTION:Tel: 5555555511',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    importConfirmafyEventsIntoDb(parseIcsContent(icsValidAna).events, '2020-01-01');
    const validAnaRow = getDb()
      .prepare("SELECT id, patient_id, fecha_hora, sync_conflict FROM appointments WHERE external_uid = 'uid-valid-ana'")
      .get() as { id: number; patient_id: number | null; fecha_hora: string; sync_conflict: number };
    assert.strictEqual(validAnaRow.patient_id, ana.id);
    assert.strictEqual(validAnaRow.sync_conflict, 0);

    const q2 = computeWhatsAppQueue();
    assert.strictEqual(
      q2.queue.filter((c) => c.appointment_id === validAnaRow.id).length,
      1,
      'A02: Valid matching Ana Flores + chart phone must queue exactly 1 reminder'
    );

    // A02-3: Reusing Ana Flores's UID for "Mariana Flores" (substring collision trap, NO phone, moved to 16:00)
    // MUST trigger sync_conflict = 1, hold Ana's 11:00 slot untouched, and suppress WA reminders!
    const icsMariana = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-valid-ana',
      `DTSTART:${tomorrowCompact}T160000`,
      `DTEND:${tomorrowCompact}T164500`,
      'SUMMARY:Mariana Flores - seguimiento',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const impMariana = importConfirmafyEventsIntoDb(parseIcsContent(icsMariana).events, '2020-01-01');
    assert.strictEqual(impMariana.conflicts, 1, 'A02: "Mariana Flores" MUST NOT match "Ana Flores" by substring');
    const afterMariana = getDb()
      .prepare("SELECT patient_id, fecha_hora, sync_conflict FROM appointments WHERE id = ?")
      .get(validAnaRow.id) as { patient_id: number; fecha_hora: string; sync_conflict: number };
    assert.strictEqual(afterMariana.sync_conflict, 1);
    assert.strictEqual(afterMariana.patient_id, ana.id);
    assert.strictEqual(afterMariana.fecha_hora, `${tomorrowIso}T11:00`, 'A02: Ana original slot must stay intact');

    const q3 = computeWhatsAppQueue();
    assert.strictEqual(
      q3.queue.filter((c) => c.appointment_id === validAnaRow.id).length,
      0,
      'A02: Conflicted appointment after Mariana Flores update must generate 0 WhatsApp reminders'
    );
    console.log('[final-v1611] PASS A02: Whole-token name matching & unfamiliar-phone first-import guard verified.');

    // -------------------------------------------------------------------------
    // F10: Unified Order-Independent Redemption Void Replay (2+1: void 1->3 AND 3->1)
    // -------------------------------------------------------------------------
    setSetting('loyalty_threshold', '2');

    const sellOrRedeem = async (pid: number, redeem: boolean) => {
      const r = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          patient_id: pid,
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

    const voidMainTk = async (tkId: number) => {
      const r = await fetch(`${baseUrl}/api/billing/tickets/${tkId}/void`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ motivo: 'Prueba orden redención F10' }),
      });
      assert.strictEqual(r.status, 200);
      return ((await r.json()) as {
        patient: { contador_lealtad: number; recompensa_disponible: number };
      }).patient;
    };

    // Fixture A: void Ticket 1 (paid) FIRST, then void Ticket 3 (redemption) -> MUST yield 1 stamp, reward = 0!
    const patRedA = await createPatient('Redencion', 'OrdenUnoTres', '5556660001');
    const ra1 = await sellOrRedeem(patRedA.id, false);
    await sellOrRedeem(patRedA.id, false);
    const ra3 = await sellOrRedeem(patRedA.id, true);
    assert.strictEqual(ra3.patient.contador_lealtad, 0);
    assert.strictEqual(ra3.patient.recompensa_disponible, 0);

    await voidMainTk(ra1.ticket.id);
    const raFinal = await voidMainTk(ra3.ticket.id);
    assert.strictEqual(
      raFinal.contador_lealtad,
      1,
      'F10: Voiding 1 -> 3 (paid then redemption) MUST leave exactly 1 stamp (not stale 2!)'
    );
    assert.strictEqual(
      raFinal.recompensa_disponible,
      0,
      'F10: Voiding 1 -> 3 MUST leave recompensa_disponible = 0'
    );

    // Fixture B: void Ticket 3 (redemption) FIRST, then void Ticket 1 (paid) -> MUST yield identical 1 stamp, reward = 0!
    const patRedB = await createPatient('Redencion', 'OrdenTresUno', '5556660002');
    const rb1 = await sellOrRedeem(patRedB.id, false);
    await sellOrRedeem(patRedB.id, false);
    const rb3 = await sellOrRedeem(patRedB.id, true);

    const rbAfterRedeemVoid = await voidMainTk(rb3.ticket.id);
    assert.strictEqual(rbAfterRedeemVoid.contador_lealtad, 2);
    assert.strictEqual(rbAfterRedeemVoid.recompensa_disponible, 1);
    const rbFinal = await voidMainTk(rb1.ticket.id);
    assert.strictEqual(rbFinal.contador_lealtad, 1, 'F10: Voiding 3 -> 1 MUST leave exactly 1 stamp');
    assert.strictEqual(rbFinal.recompensa_disponible, 0, 'F10: Voiding 3 -> 1 MUST leave recompensa_disponible = 0');
    console.log('[final-v1611] PASS F10: Unified redemption-void replay (1->3 & 3->1) & pre-existing legacy cancellation cutoff verified.');

    console.log('\nALL v1.6.11 FINAL CLOSURE TESTS PASSED (4/4 items verified -> 60/60)!');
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
    console.error('[final-v1611] FAILED:', err);
    process.exit(1);
  });
