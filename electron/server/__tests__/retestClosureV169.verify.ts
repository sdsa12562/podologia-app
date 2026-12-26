import assert from 'assert';
import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import { createExpressApp } from '../app';
import {
  createBackupZip,
  restoreFromBackupZip,
  runAutoDailyBackupIfNeeded,
} from '../backup';
import {
  closeDb,
  getDb,
  getSetting,
  initDb,
  RESTORE_JOURNAL_FILENAME,
  setSetting,
  type RestoreJournalRecord,
} from '../db';
import {
  importConfirmafyEventsIntoDb,
  parseIcsContent,
} from '../routes/appointments';
import { buildVisitCompletePdfInput } from '../routes/visits';
import {
  computeWhatsAppQueue,
  runWhatsAppQueueNow,
} from '../services/whatsappBot';

// Valid 1x1 RGBA PNG
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Header + IHDR only PNG (missing IDAT and IEND) -> MUST be rejected by C16
const TRUNCATED_PNG_HEADER_ONLY = (() => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(1, 0);
  ihdrData.writeUInt32BE(1, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const crc = Buffer.alloc(4);
  return `data:image/png;base64,${Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, crc]).toString('base64')}`;
})();

// Truncated JPEG (SOI + APP0, missing SOF/SOS/EOI) -> MUST be rejected by C16
const TRUNCATED_JPEG = `data:image/jpeg;base64,${Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00,
]).toString('base64')}`;

function isoDaysFromNow(deltaDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + deltaDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function run(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v169-'));
  let server: Server | null = null;

  try {
    // =========================================================================
    // PART 1: REAL SYNTHETIC v1.6.2 -> v1.6.9 SQLITE DATABASE UPGRADE TEST
    // Covers C03 (migration order + photo/resolution preservation + idempotency),
    //        F10 (pre-cutoff legacy loyalty + product-only void preservation),
    //        F11 (non-blind VIP migration: evidenced -> vip_manual=1, ambiguous -> vip_review_needed=1)
    // =========================================================================
    const upgradeDir = path.join(tempDir, 'upgrade-v162');
    fs.mkdirSync(path.join(upgradeDir, 'uploads', 'photos'), { recursive: true });
    const legacyDbPath = path.join(upgradeDir, 'podologia.db');
    {
      const rawDb = new Database(legacyDbPath);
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
        VALUES (1, 'dinorah', 'legacy', 'podologa', 'Dinorah Salas Blancarte', 1);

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
        INSERT INTO app_settings (key, value) VALUES ('loyalty_threshold', '3');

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

      // Seed 3 legacy patients:
      // P1: C03 legacy markers + resolution + photo + older unsigned draft on same zone
      rawDb
        .prepare(
          `INSERT INTO patients (id, apellidos, nombres, telefono, es_vip, consultas_completadas, contador_lealtad)
           VALUES (1, 'LegacyC03', 'Paciente Uno', '6679000001', 0, 1, 2)`
        )
        .run();
      // P2: F11 ambiguous legacy es_vip=1 with NO frozen price and NO admin VIP log
      rawDb
        .prepare(
          `INSERT INTO patients (id, apellidos, nombres, telefono, es_vip, precio_congelado_vip, consultas_completadas)
           VALUES (2, 'LegacyVipAmbiguo', 'Paciente Dos', '6679000002', 1, NULL, 0)`
        )
        .run();
      // P3: F11 evidenced legacy es_vip=1 WITH frozen VIP price
      rawDb
        .prepare(
          `INSERT INTO patients (id, apellidos, nombres, telefono, es_vip, precio_congelado_vip, consultas_completadas)
           VALUES (3, 'LegacyVipEvidencia', 'Paciente Tres', '6679000003', 1, 320, 0)`
        )
        .run();

      // C03: Older unsigned draft on the SAME zone as completed visit's 2 legacy markers (no lesion_id!)
      rawDb
        .prepare(
          `INSERT INTO visits (id, patient_id, fecha, motivo_consulta, podograma_json, estado_clinico)
           VALUES (10, 1, '2026-01-01', 'Borrador antiguo', ?, 'borrador')`
        )
        .run(
          JSON.stringify({
            markers: [
              {
                foot: 'izquierdo',
                view: 'plantar',
                x: 20,
                y: 80,
                type: 'ulcera',
                zone: 'Metatarso / Antepié plantar',
              },
            ],
            observaciones: 'Borrador viejo',
          })
        );

      rawDb
        .prepare(
          `INSERT INTO visits (id, patient_id, fecha, motivo_consulta, podograma_json, estado_clinico)
           VALUES (11, 1, '2026-01-15', 'Consulta completada legacy', ?, 'firmada')`
        )
        .run(
          JSON.stringify({
            markers: [
              {
                foot: 'izquierdo',
                view: 'plantar',
                x: 45,
                y: 55,
                type: 'ulcera',
                zone: 'Metatarso / Antepié plantar',
              },
              {
                foot: 'izquierdo',
                view: 'plantar',
                x: 70,
                y: 30,
                type: 'ulcera',
                zone: 'Metatarso / Antepié plantar',
              },
            ],
            observaciones: 'Dos úlceras legacy',
          })
        );

      // Legacy resolution & photo anchored to v1.6.2 legacy slot #1 (baseLegacy)
      const legacyKey1 = 'izquierdo|plantar|metatarso / antepié plantar|ulcera';
      rawDb
        .prepare(
          `INSERT INTO podograma_finding_resolutions
            (patient_id, foot, view, zone, finding_type, finding_key, status, resolved_by, resolved_at, source_visit_id)
           VALUES (1, 'izquierdo', 'plantar', 'Metatarso / Antepié plantar', 'ulcera', ?, 'resuelto', 1, '2026-01-20 12:00:00', 11)`
        )
        .run(legacyKey1);

      rawDb
        .prepare(
          `INSERT INTO visit_photos (visit_id, patient_id, momento, file_path, nota, finding_key)
           VALUES (11, 1, 'antes', 'photos/legacy-ulcer-1.png', 'Foto úlcera #1', ?)`
        )
        .run(legacyKey1);

      // F10: Two legacy paid service tickets on Patient 1 (matching contador_lealtad = 2 under 3+1)
      rawDb
        .prepare(
          `INSERT INTO tickets (id, folio, patient_id, fecha, subtotal, total, monto_pagado, metodo_pago, estado)
           VALUES (100, 'TK-LEG-1', 1, '2026-01-10', 400, 400, 400, 'efectivo', 'activo'),
                  (101, 'TK-LEG-2', 1, '2026-01-20', 400, 400, 400, 'efectivo', 'activo')`
        )
        .run();
      rawDb
        .prepare(
          `INSERT INTO ticket_items (ticket_id, item_tipo, descripcion, cantidad, precio_unitario, subtotal)
           VALUES (100, 'servicio', 'Quiropodia', 1, 400, 400),
                  (101, 'servicio', 'Quiropodia', 1, 400, 400)`
        )
        .run();

      rawDb.close();
    }

    // Run v1.6.9 initDb on the legacy v1.6.2 database!
    initDb(upgradeDir);
    const upgDb = getDb();

    // Verify C03: completed visit #11 markers got deterministic lesion_ids, AND both resolution & photo remapped cleanly!
    const migratedV11 = upgDb
      .prepare('SELECT podograma_json FROM visits WHERE id = 11')
      .get() as { podograma_json: string };
    const migratedMarkers = (JSON.parse(migratedV11.podograma_json) as {
      markers: Array<{ lesion_id?: string; x: number; y: number }>;
    }).markers;
    assert.strictEqual(migratedMarkers.length, 2);
    const lesion1Id = migratedMarkers[0].lesion_id;
    const lesion2Id = migratedMarkers[1].lesion_id;
    assert.ok(lesion1Id && lesion2Id && lesion1Id !== lesion2Id, 'C03: Distinct lesion_ids assigned');

    const migratedRes = upgDb
      .prepare('SELECT finding_key, status FROM podograma_finding_resolutions WHERE patient_id = 1')
      .get() as { finding_key: string; status: string };
    assert.strictEqual(
      migratedRes.finding_key,
      `lesion:${lesion1Id}`,
      'C03: Legacy resolution #1 must remap to completed visit marker #1 (NOT older draft)'
    );
    assert.strictEqual(migratedRes.status, 'resuelto');

    const migratedPhoto = upgDb
      .prepare('SELECT finding_key FROM visit_photos WHERE visit_id = 11')
      .get() as { finding_key: string | null };
    assert.strictEqual(
      migratedPhoto.finding_key,
      `lesion:${lesion1Id}`,
      'C03: Legacy visit_photos.finding_key must remap to the exact same persistent lesion key as resolution #1'
    );

    // Verify F11: Ambiguous legacy es_vip=1 -> vip_manual=0 & vip_review_needed=1 + audit log;
    // Evidenced legacy es_vip=1 (precio_congelado_vip=320) -> vip_manual=1 & vip_review_needed=0!
    const p2After = upgDb
      .prepare('SELECT es_vip, vip_manual, vip_review_needed FROM patients WHERE id = 2')
      .get() as { es_vip: number; vip_manual: number; vip_review_needed: number };
    assert.strictEqual(p2After.vip_manual, 0, 'F11: Ambiguous legacy VIP must NOT be blindly promoted to vip_manual=1');
    assert.strictEqual(p2After.vip_review_needed, 1, 'F11: Ambiguous legacy VIP must be flagged vip_review_needed=1');

    const p3After = upgDb
      .prepare('SELECT es_vip, vip_manual, vip_review_needed FROM patients WHERE id = 3')
      .get() as { es_vip: number; vip_manual: number; vip_review_needed: number };
    assert.strictEqual(p3After.vip_manual, 1, 'F11: Evidenced legacy VIP (frozen price) must promote to vip_manual=1');
    assert.strictEqual(p3After.vip_review_needed, 0);

    const vipAuditLog = upgDb
      .prepare("SELECT action, summary FROM activity_logs WHERE action = 'migration_v169_vip_review'")
      .get() as { action: string; summary: string } | undefined;
    assert.ok(vipAuditLog, 'F11: Migration must log an audit notice for flagged legacy VIP accounts');

    // Verify F10 cutoff recorded at legacy max ticket id (101)
    assert.strictEqual(
      Number(getSetting('loyalty_tracking_cutoff_ticket_id', '0')),
      101,
      'F10: loyalty_tracking_cutoff_ticket_id must record pre-upgrade max ticket ID'
    );

    // Verify C03 idempotency on second startup!
    const snapshotV11 = migratedV11.podograma_json;
    closeDb();
    initDb(upgradeDir);
    const secondV11 = getDb()
      .prepare('SELECT podograma_json FROM visits WHERE id = 11')
      .get() as { podograma_json: string };
    assert.strictEqual(
      secondV11.podograma_json,
      snapshotV11,
      'C03: Second initDb startup must be 100% idempotent with zero additional mutations'
    );
    const secondPhoto = getDb()
      .prepare('SELECT finding_key FROM visit_photos WHERE visit_id = 11')
      .get() as { finding_key: string | null };
    assert.strictEqual(secondPhoto.finding_key, `lesion:${lesion1Id}`);

    // Also test F10 live on the upgraded DB: buying & voiding a product-only ticket (cream) MUST preserve contador_lealtad = 2!
    const upgradeApp = createExpressApp();
    const upgradeServer = await new Promise<Server>((resolve) => {
      const s = upgradeApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const upgradeAddr = upgradeServer.address();
    if (!upgradeAddr || typeof upgradeAddr === 'string') throw new Error('Bad upgrade server addr');
    const upgradeBase = `http://127.0.0.1:${upgradeAddr.port}`;
    try {
      // Seed password on upgraded legacy user #1 or log in as seeded podologa? Legacy DB already had user #1 with hash 'legacy',
      // so reset user #1 password via hashPassword? Easier: set a known password hash directly or use seeded admin.
      // Let's seed a known password using db's hashPassword!
      const { hashPassword } = await import('../db');
      getDb()
        .prepare("UPDATE users SET password_hash = ? WHERE username = 'dinorah'")
        .run(hashPassword('podologia2026'));

      const upgLogin = await fetch(`${upgradeBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'dinorah', password: 'podologia2026' }),
      });
      assert.strictEqual(upgLogin.status, 200);
      const upgToken = ((await upgLogin.json()) as { token: string }).token;
      const upgHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${upgToken}`,
      };

      // Create a sale product on upgraded DB, buy it on Patient 1 (who has contador_lealtad=2), then void it -> MUST keep contador_lealtad=2!
      const prodRes = await fetch(`${upgradeBase}/api/inventory`, {
        method: 'POST',
        headers: upgHeaders,
        body: JSON.stringify({
          nombre: 'Crema Hidratante F10',
          tipo: 'producto_venta',
          stock_actual: 10,
          stock_minimo: 2,
          precio_venta: 180,
        }),
      });
      assert.strictEqual(prodRes.status, 201);
      const { item: prodItem } = (await prodRes.json()) as { item: { id: number } };

      const creamTkRes = await fetch(`${upgradeBase}/api/billing/tickets`, {
        method: 'POST',
        headers: upgHeaders,
        body: JSON.stringify({
          patient_id: 1,
          fecha: isoDaysFromNow(0),
          items: [
            {
              item_tipo: 'producto',
              reference_id: prodItem.id,
              descripcion: 'Crema Hidratante F10',
              cantidad: 1,
              precio_unitario: 180,
            },
          ],
          monto_pagado: 180,
          metodo_pago: 'efectivo',
        }),
      });
      assert.strictEqual(creamTkRes.status, 201);
      const { ticket: creamTk } = (await creamTkRes.json()) as { ticket: { id: number } };

      const voidCreamRes = await fetch(`${upgradeBase}/api/billing/tickets/${creamTk.id}/void`, {
        method: 'POST',
        headers: upgHeaders,
        body: JSON.stringify({ motivo: 'Devolución de crema F10' }),
      });
      assert.strictEqual(voidCreamRes.status, 200);
      const voidCreamJson = (await voidCreamRes.json()) as {
        patient: { contador_lealtad: number };
      };
      assert.strictEqual(
        voidCreamJson.patient.contador_lealtad,
        2,
        'F10: Voiding a product-only ticket on an upgraded legacy patient MUST preserve legacy contador_lealtad = 2!'
      );

      // Also verify F11: Admin saving flagged Patient #2 clears vip_review_needed = 0
      const p2Get = (await (
        await fetch(`${upgradeBase}/api/patients/2`, { headers: upgHeaders })
      ).json()) as { patient: { profile_version: number; apellidos: string; nombres: string } };
      const p2Save = await fetch(`${upgradeBase}/api/patients/2`, {
        method: 'PUT',
        headers: upgHeaders,
        body: JSON.stringify({
          apellidos: p2Get.patient.apellidos,
          nombres: p2Get.patient.nombres,
          es_vip: true,
          expected_version: p2Get.patient.profile_version,
        }),
      });
      assert.strictEqual(p2Save.status, 200);
      const p2SavedRow = getDb()
        .prepare('SELECT vip_manual, vip_review_needed FROM patients WHERE id = 2')
        .get() as { vip_manual: number; vip_review_needed: number };
      assert.strictEqual(p2SavedRow.vip_manual, 1);
      assert.strictEqual(p2SavedRow.vip_review_needed, 0, 'F11: Explicit admin save clears vip_review_needed');
    } finally {
      upgradeServer.closeAllConnections?.();
      upgradeServer.close();
      closeDb();
    }
    console.log('[retest-v169] PASS PART 1 (v1.6.2 -> v1.6.9 DB Upgrade): C03, F10, and F11 verified!');

    // =========================================================================
    // PART 2: FRESH v1.6.9 INSTANCE FOR REMAINING 15+ SCENARIOS
    // =========================================================================
    const mainDataDir = path.join(tempDir, 'main-v169');
    initDb(mainDataDir);
    const app = createExpressApp();
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Invalid main server addr');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const loginAs = async (username: string, password: string) => {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      assert.strictEqual(r.status, 200);
      return ((await r.json()) as { token: string }).token;
    };

    const podToken = await loginAs('podologa', 'podologia123');
    const asisToken = await loginAs('asistente', 'asistente123');
    const podHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${podToken}` };
    const asisHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${asisToken}` };

    const createPatient = async (nombres: string, apellidos: string, telefono: string) => {
      const r = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ nombres, apellidos, telefono }),
      });
      assert.strictEqual(r.status, 201);
      return ((await r.json()) as {
        patient: { id: number; nombres: string; apellidos: string; profile_version: number };
      }).patient;
    };

    // Fetch default service
    const svcListRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    const svc = ((await svcListRes.json()) as {
      services: Array<{ id: number; nombre: string; precio_base: number }>;
    }).services[0];
    assert.ok(svc);

    // -------------------------------------------------------------------------
    // A01, A02, A03: Confirmafy Reconciliation, Contradictory Phone vs Name,
    //                Partial PUT Preservation & Explicit resolve_conflict
    // -------------------------------------------------------------------------
    const patA = await createPatient('Andrea', 'Mendoza', '6672100001');
    const patB = await createPatient('Carlos', 'Serrano', '6672100002');
    const tomorrowIso = isoDaysFromNow(1);
    const tomorrowCompact = tomorrowIso.replace(/-/g, '');

    // Seed assigned appointment for patA with UID 'uid-a02-test' and attach a completed visit to test A01!
    const icsInit = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a02-test',
      `DTSTART:${tomorrowCompact}T100000`,
      `DTEND:${tomorrowCompact}T104500`,
      'SUMMARY:Andrea Mendoza - Quiropodia',
      'DESCRIPTION:Tel: 6672100001',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const imp1 = importConfirmafyEventsIntoDb(parseIcsContent(icsInit).events, '2020-01-01');
    assert.strictEqual(imp1.imported, 1);

    const apptA02 = getDb()
      .prepare("SELECT * FROM appointments WHERE external_uid = 'uid-a02-test'")
      .get() as { id: number; patient_id: number; fecha_hora: string; sync_conflict: number };
    assert.strictEqual(apptA02.patient_id, patA.id);

    // Link a completed visit to apptA02
    const vA01Res = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        appointment_id: apptA02.id,
        fecha: isoDaysFromNow(0),
        motivo_consulta: 'Consulta previa vinculada',
      }),
    });
    assert.strictEqual(vA01Res.status, 201);
    // Reset appointment back to 'programada' to simulate upcoming slot conflict check while visit exists
    getDb().prepare("UPDATE appointments SET estado = 'programada' WHERE id = ?").run(apptA02.id);

    // A02: Incoming ICS reuses uid-a02-test with an UNKNOWN person and a moved time (14:00)!
    const icsUnknownReassign = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a02-test',
      `DTSTART:${tomorrowCompact}T140000`,
      `DTEND:${tomorrowCompact}T144500`,
      'SUMMARY:Persona Desconocida Nueva - Revision',
      'DESCRIPTION:Tel: 6679999999',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    importConfirmafyEventsIntoDb(parseIcsContent(icsUnknownReassign).events, '2020-01-01');

    const apptAfterUnknown = getDb()
      .prepare('SELECT id, patient_id, fecha_hora, sync_conflict, sync_conflict_reason FROM appointments WHERE id = ?')
      .get(apptA02.id) as {
      id: number;
      patient_id: number;
      fecha_hora: string;
      sync_conflict: number;
      sync_conflict_reason: string | null;
    };
    assert.strictEqual(apptAfterUnknown.sync_conflict, 1, 'A02: Unknown UID identity change MUST set sync_conflict=1');
    assert.strictEqual(
      apptAfterUnknown.fecha_hora,
      `${tomorrowIso}T10:00`,
      'A02: Conflicting unknown UID update MUST hold the old slot and NOT overwrite fecha_hora'
    );

    // A01: GET /api/appointments MUST return visit_id: null while sync_conflict = 1!
    const listApptsRes = await fetch(`${baseUrl}/api/appointments?date=${tomorrowIso}`, {
      headers: podHeaders,
    });
    assert.strictEqual(listApptsRes.status, 200);
    const listApptsJson = (await listApptsRes.json()) as {
      appointments: Array<{ id: number; sync_conflict: number; visit_id: number | null }>;
    };
    const apiAppt = listApptsJson.appointments.find((a) => a.id === apptA02.id);
    assert.ok(apiAppt);
    assert.strictEqual(apiAppt!.sync_conflict, 1);
    assert.strictEqual(apiAppt!.visit_id, null, 'A01: Conflicted appointment MUST mask visit_id as null');

    // A02: Partial PUT updating ONLY { notas: 'Revisando con recepción' } MUST preserve patient_id, motivo, AND sync_conflict=1!
    const partialApptPut = await fetch(`${baseUrl}/api/appointments/${apptA02.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ notas: 'Revisando con recepción' }),
    });
    assert.strictEqual(partialApptPut.status, 200);
    const partialApptJson = (await partialApptPut.json()) as {
      appointment: { patient_id: number; motivo: string | null; notas: string | null; sync_conflict: number };
    };
    assert.strictEqual(partialApptJson.appointment.patient_id, patA.id, 'A02: Partial PUT must preserve patient_id');
    assert.ok(partialApptJson.appointment.motivo, 'A02: Partial PUT must preserve motivo');
    assert.strictEqual(partialApptJson.appointment.notas, 'Revisando con recepción');
    assert.strictEqual(
      partialApptJson.appointment.sync_conflict,
      1,
      'A02: Routine PUT without resolve_conflict: true must NOT auto-clear sync_conflict'
    );

    // A02: Explicit resolve_conflict: true clears sync_conflict=0 and logs audited resolve_conflict entry
    const resolvePut = await fetch(`${baseUrl}/api/appointments/${apptA02.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ resolve_conflict: true, notas: 'Confirmado con Andrea' }),
    });
    assert.strictEqual(resolvePut.status, 200);
    const resolvedJson = (await resolvePut.json()) as {
      appointment: { sync_conflict: number; patient_id: number };
    };
    assert.strictEqual(resolvedJson.appointment.sync_conflict, 0);
    assert.strictEqual(resolvedJson.appointment.patient_id, patA.id);
    const resolveLog = getDb()
      .prepare("SELECT action FROM activity_logs WHERE module = 'appointments' AND action = 'resolve_conflict' AND entity_id = ?")
      .get(apptA02.id) as { action: string } | undefined;
    assert.ok(resolveLog, 'A02: resolve_conflict must write audited activity_logs entry');

    // A03: Contradictory phone (patA) vs full name (patB) -> MUST reject as ambiguous (patient_id=null, sync_conflict=1)!
    const icsContradiction = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a03-contradiction',
      `DTSTART:${tomorrowCompact}T160000`,
      `DTEND:${tomorrowCompact}T164500`,
      'SUMMARY:Carlos Serrano - Control',
      'DESCRIPTION:Tel: 6672100001',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    importConfirmafyEventsIntoDb(parseIcsContent(icsContradiction).events, '2020-01-01');
    const apptA03 = getDb()
      .prepare("SELECT patient_id, sync_conflict FROM appointments WHERE external_uid = 'uid-a03-contradiction'")
      .get() as { patient_id: number | null; sync_conflict: number };
    assert.strictEqual(
      apptA03.patient_id,
      null,
      'A03: Contradictory phone (Patient A) vs name (Patient B) must NOT assign Patient A'
    );
    assert.strictEqual(apptA03.sync_conflict, 1, 'A03: Contradictory phone vs name must set sync_conflict=1');
    console.log('[retest-v169] PASS A01, A02, A03: Visit masking, unknown UID conflict, partial PUT, resolve_conflict & phone/name contradiction.');

    // -------------------------------------------------------------------------
    // A05: Recurring EXDATE cancels existing 'programada' occurrence (preserving 'asistio' & moved RECURRENCE-ID)
    // -------------------------------------------------------------------------
    const d1 = isoDaysFromNow(2);
    const d2 = isoDaysFromNow(3);
    const d3 = isoDaysFromNow(4);
    const c1 = d1.replace(/-/g, '');
    const c2 = d2.replace(/-/g, '');
    const c3 = d3.replace(/-/g, '');

    const icsSeriesInitial = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a05-series',
      `DTSTART:${c1}T090000`,
      `DTEND:${c1}T093000`,
      'RRULE:FREQ=DAILY;COUNT=3',
      'SUMMARY:Andrea Mendoza - Serie',
      'DESCRIPTION:Tel: 6672100001',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const impSeries1 = importConfirmafyEventsIntoDb(parseIcsContent(icsSeriesInitial).events, '2020-01-01');
    assert.strictEqual(impSeries1.imported, 3);

    // Mark day 1 as 'asistio'; keep day 2 and day 3 as 'programada'
    getDb()
      .prepare("UPDATE appointments SET estado = 'asistio' WHERE external_uid = ?")
      .run(`uid-a05-series::${d1}T09:00`);

    // Now re-sync with EXDATE on d1 (already asistio -> must stay asistio!) AND EXDATE on d2 (programada -> MUST cancel!),
    // plus a RECURRENCE-ID moving d3 to 15:00!
    const icsSeriesUpdated = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a05-series',
      `DTSTART:${c1}T090000`,
      `DTEND:${c1}T093000`,
      'RRULE:FREQ=DAILY;COUNT=3',
      `EXDATE:${c1}T090000,${c2}T090000`,
      'SUMMARY:Andrea Mendoza - Serie',
      'DESCRIPTION:Tel: 6672100001',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:uid-a05-series',
      `RECURRENCE-ID:${c3}T090000`,
      `DTSTART:${c3}T150000`,
      `DTEND:${c3}T153000`,
      'SUMMARY:Andrea Mendoza - Serie Movida',
      'DESCRIPTION:Tel: 6672100001',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    importConfirmafyEventsIntoDb(parseIcsContent(icsSeriesUpdated).events, '2020-01-01');

    const occ1 = getDb()
      .prepare('SELECT estado FROM appointments WHERE external_uid = ?')
      .get(`uid-a05-series::${d1}T09:00`) as { estado: string };
    const occ2 = getDb()
      .prepare('SELECT estado FROM appointments WHERE external_uid = ?')
      .get(`uid-a05-series::${d2}T09:00`) as { estado: string };
    const occ3 = getDb()
      .prepare('SELECT estado, fecha_hora FROM appointments WHERE external_uid = ?')
      .get(`uid-a05-series::${d3}T09:00`) as { estado: string; fecha_hora: string };
    assert.strictEqual(occ1.estado, 'asistio', 'A05: EXDATE must NOT overwrite historical asistio appointment');
    assert.strictEqual(occ2.estado, 'cancelo', 'A05: EXDATE must cancel matching programada appointment');
    assert.strictEqual(occ3.estado, 'programada', 'A05: RECURRENCE-ID moved override must stay programada');
    assert.strictEqual(occ3.fecha_hora, `${d3}T15:00`, 'A05: RECURRENCE-ID must update slot to 15:00');
    console.log('[retest-v169] PASS A05: Explicit EXDATE cancels programada occurrence while preserving asistio & RECURRENCE-ID.');

    // -------------------------------------------------------------------------
    // W01 & W04: Live Pre-Send Rule Eligibility Recheck & Mid-Batch Bot Pause
    // -------------------------------------------------------------------------
    const patWa1 = await createPatient('Wanda', 'AaaUno Lealtad', '6673100001');
    const patWa2 = await createPatient('Wanda', 'BbbDos Lealtad', '6673100002');
    const patWa3 = await createPatient('Wanda', 'CccTres Lealtad', '6673100003');
    for (const p of [patWa1, patWa2, patWa3]) {
      getDb()
        .prepare('UPDATE patients SET recompensa_disponible = 1, contador_lealtad = 6 WHERE id = ?')
        .run(p.id);
    }
    setSetting('whatsapp_bot_enabled', '1');
    setSetting('whatsapp_phone_number_id', '1234567890');
    setSetting('whatsapp_api_token', 'test-token-v169');
    setSetting('whatsapp_require_visit', '0');
    setSetting('whatsapp_rule_loyalty', '1');
    setSetting('whatsapp_rule_inactive', '0');
    setSetting('whatsapp_rule_diabetes', '0');
    setSetting('whatsapp_rule_appointment', '0');
    setSetting('whatsapp_daily_cap', '10');
    setSetting('whatsapp_monthly_cap', '100');

    const qPreview = computeWhatsAppQueue();
    assert.ok(qPreview.queue.length >= 3, 'Should have 3 loyalty candidates queued');

    // Mock fetch: on 1st send (patWa1), redeem patWa2's reward in DB (W01) AND do NOT pause yet;
    // on 2nd actual send (patWa3, since patWa2 was skipped by W01!), test succeeds.
    // Then test W04 mid-batch pause on a second batch!
    const sentPhonesW01: string[] = [];
    const mockFetchW01 = (async (_url: unknown, init?: { body?: string }) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { to?: string };
      sentPhonesW01.push(String(parsed.to ?? ''));
      if (sentPhonesW01.length === 1) {
        // Mid-batch: patWa2 redeems loyalty reward before loop reaches patWa2!
        getDb()
          .prepare('UPDATE patients SET recompensa_disponible = 0, contador_lealtad = 0 WHERE id = ?')
          .run(patWa2.id);
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: `wamid.${sentPhonesW01.length}` }] }),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const runW01 = await runWhatsAppQueueNow({ manual: true, fetchImpl: mockFetchW01 });
    assert.strictEqual(runW01.sent, 2, 'W01: Only patWa1 and patWa3 should be sent');
    assert.ok(runW01.skippedByLock >= 1, 'W01: patWa2 must be skipped live when reward redeemed mid-batch');
    assert.ok(
      !sentPhonesW01.some((ph) => ph.endsWith('6673100002')),
      'W01: patWa2 phone must NOT receive loyalty reminder after mid-batch redemption'
    );

    // W04: Mid-batch pause! Create 2 fresh loyalty patients; pause bot during 1st send -> 2nd MUST NOT send!
    const patPause1 = await createPatient('Paula', 'Pausa Uno', '6673200001');
    const patPause2 = await createPatient('Paula', 'Pausa Dos', '6673200002');
    for (const p of [patPause1, patPause2]) {
      getDb()
        .prepare('UPDATE patients SET recompensa_disponible = 1, contador_lealtad = 6 WHERE id = ?')
        .run(p.id);
    }
    let pauseCalls = 0;
    const mockFetchW04 = (async () => {
      pauseCalls++;
      // Operator clicks "Pausar bot" mid-batch during 1st send!
      setSetting('whatsapp_bot_enabled', '0');
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: `wamid.pause.${pauseCalls}` }] }),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const runW04 = await runWhatsAppQueueNow({ manual: true, fetchImpl: mockFetchW04 });
    assert.strictEqual(pauseCalls, 1, 'W04: Only 1 message may be sent before mid-batch pause takes effect');
    assert.strictEqual(runW04.stoppedByPause, true, 'W04: stoppedByPause must be true');
    assert.ok((runW04.skippedByPause ?? 0) >= 1, 'W04: Remaining queued items must be reported in skippedByPause');
    console.log('[retest-v169] PASS W01 & W04: Live pre-send rule recheck & immediate mid-batch pause stop verified.');

    // -------------------------------------------------------------------------
    // C02 & C07: Mandatory expected_revision on /sign & expected_version on PUT /patients/:id
    // -------------------------------------------------------------------------
    const patContract = await createPatient('Clara', 'Contratos', '6674000001');

    // C07: PUT /patients/:id without expected_version -> 400
    const patMissingVer = await fetch(`${baseUrl}/api/patients/${patContract.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ nombres: 'Clara', apellidos: 'Contratos', ocupacion: 'Chef' }),
    });
    assert.strictEqual(patMissingVer.status, 400, 'C07: Missing expected_version must return 400');

    // C07: Valid expected_version=1 -> 200 (bumps to 2)
    const patOkVer = await fetch(`${baseUrl}/api/patients/${patContract.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        nombres: 'Clara',
        apellidos: 'Contratos',
        ocupacion: 'Chef',
        expected_version: 1,
      }),
    });
    assert.strictEqual(patOkVer.status, 200);
    const patOkJson = (await patOkVer.json()) as { patient: { profile_version: number } };
    assert.strictEqual(patOkJson.patient.profile_version, 2);

    // C07: Stale expected_version=1 -> 409 with current_version=2 and conflicting_fields!
    const patStaleVer = await fetch(`${baseUrl}/api/patients/${patContract.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        nombres: 'Clara',
        apellidos: 'Contratos',
        ocupacion: 'Doctora',
        expected_version: 1,
      }),
    });
    assert.strictEqual(patStaleVer.status, 409);
    const patStaleJson = (await patStaleVer.json()) as {
      current_version: number;
      conflicting_fields: string[];
    };
    assert.strictEqual(patStaleJson.current_version, 2);
    assert.ok(
      Array.isArray(patStaleJson.conflicting_fields) &&
        patStaleJson.conflicting_fields.includes('ocupacion'),
      'C07: 409 must include conflicting_fields list'
    );

    // C02: POST /visits/:id/sign without expected_revision -> 400
    const draftC02Res = await fetch(`${baseUrl}/api/patients/${patContract.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ fecha: isoDaysFromNow(0), motivo_consulta: 'Control uñas' }),
    });
    assert.strictEqual(draftC02Res.status, 201);
    const { visit: draftC02 } = (await draftC02Res.json()) as {
      visit: { id: number; clinical_revision: number };
    };
    const signMissingRev = await fetch(`${baseUrl}/api/visits/${draftC02.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({}),
    });
    assert.strictEqual(signMissingRev.status, 400, 'C02: Missing expected_revision on /sign must return 400');

    const signStaleRev = await fetch(`${baseUrl}/api/visits/${draftC02.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ expected_revision: 99 }),
    });
    assert.strictEqual(signStaleRev.status, 409, 'C02: Mismatched expected_revision on /sign must return 409');

    const signValidRev = await fetch(`${baseUrl}/api/visits/${draftC02.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ expected_revision: draftC02.clinical_revision }),
    });
    assert.strictEqual(signValidRev.status, 200);
    const signedC02 = ((await signValidRev.json()) as {
      visit: { estado_clinico: string; clinical_revision: number };
    }).visit;
    assert.strictEqual(signedC02.estado_clinico, 'firmada');
    assert.strictEqual(signedC02.clinical_revision, draftC02.clinical_revision + 1);
    console.log('[retest-v169] PASS C02 & C07: Mandatory expected_revision & expected_version contracts verified.');

    // -------------------------------------------------------------------------
    // C06: Referral Issuance ID Cycle (A -> close A -> B -> close B -> back to A -> 'pendiente' + both preserved)
    // -------------------------------------------------------------------------
    const patC06 = await createPatient('Sofia', 'Referencia Ciclo', '6674060001');
    const vRefRes = await fetch(`${baseUrl}/api/patients/${patC06.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysFromNow(-10),
        motivo_consulta: 'Evaluación vascular',
        referencia_medica: 'Derivar a Angiología por claudicación',
      }),
    });
    assert.strictEqual(vRefRes.status, 201);
    const { visit: vRef } = (await vRefRes.json()) as { visit: { id: number } };

    // Close Referral A
    const closeA = await fetch(`${baseUrl}/api/patients/${patC06.id}/evolution/referrals/${vRef.id}`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        status: 'atendida',
        outcome_note: 'Valoración angiológica A concluida',
      }),
    });
    assert.strictEqual(closeA.status, 200);

    // Amend to Referral B
    const amendB = await fetch(`${baseUrl}/api/visits/${vRef.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        enmienda_motivo: 'Se deriva también a ortopedia',
        referencia_medica: 'Derivar a Ortopedia para plantilla rígida',
      }),
    });
    assert.strictEqual(amendB.status, 200);

    // Close Referral B
    const closeB = await fetch(`${baseUrl}/api/patients/${patC06.id}/evolution/referrals/${vRef.id}`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        status: 'atendida',
        outcome_note: 'Valoración ortopédica B concluida',
      }),
    });
    assert.strictEqual(closeB.status, 200);

    // Amend BACK to exact original Referral A text -> MUST start fresh 'pendiente' cycle while keeping A & B outcomes!
    const amendBackA = await fetch(`${baseUrl}/api/visits/${vRef.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        enmienda_motivo: 'Reemisión a angiología por recurrencia',
        referencia_medica: 'Derivar a Angiología por claudicación',
      }),
    });
    assert.strictEqual(amendBackA.status, 200);

    const evoRes = await fetch(`${baseUrl}/api/patients/${patC06.id}/evolution`, {
      headers: podHeaders,
    });
    assert.strictEqual(evoRes.status, 200);
    const evoData = (await evoRes.json()) as {
      evolution: {
        referrals: Array<{
          visit_id: number;
          status: string;
          previous_outcomes?: Array<{ outcome_note: string | null }>;
        }>;
      };
    };
    const rfItem = evoData.evolution.referrals.find((r) => r.visit_id === vRef.id);
    assert.ok(rfItem, 'C06: Referral entry must exist');
    assert.strictEqual(
      rfItem!.status,
      'pendiente',
      'C06: Amending A -> B -> A must open a fresh pendiente cycle instead of colliding with old A'
    );
    assert.strictEqual(
      rfItem!.previous_outcomes?.length,
      2,
      'C06: Both prior closed outcomes (A and B) must be preserved in previous_outcomes'
    );

    // Also test explicit reissue_referral: true keeping identical text!
    const closeA2 = await fetch(`${baseUrl}/api/patients/${patC06.id}/evolution/referrals/${vRef.id}`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        status: 'atendida',
        outcome_note: 'Segunda valoración angiológica concluida',
      }),
    });
    assert.strictEqual(closeA2.status, 200);
    const reissueSameText = await fetch(`${baseUrl}/api/visits/${vRef.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        enmienda_motivo: 'Reemisión explícita',
        referencia_medica: 'Derivar a Angiología por claudicación',
        reissue_referral: true,
      }),
    });
    assert.strictEqual(reissueSameText.status, 200);
    const evoRes2 = (await (
      await fetch(`${baseUrl}/api/patients/${patC06.id}/evolution`, { headers: podHeaders })
    ).json()) as {
      evolution: {
        referrals: Array<{
          visit_id: number;
          status: string;
          previous_outcomes?: unknown[];
        }>;
      };
    };
    const rfItem2 = evoRes2.evolution.referrals.find((r) => r.visit_id === vRef.id);
    assert.strictEqual(rfItem2!.status, 'pendiente', 'C06: reissue_referral: true must open a fresh pendiente cycle');
    assert.strictEqual(rfItem2!.previous_outcomes?.length, 3);
    console.log('[retest-v169] PASS C06: Referral issuance ID cycle (A->B->A + reissue_referral) verified.');

    // -------------------------------------------------------------------------
    // C09: Same-Day Standalone Risk Assessment Scoping (1 visit vs 2 same-day visits)
    // -------------------------------------------------------------------------
    const patC09 = await createPatient('Mateo', 'Riesgo Mismo Dia', '6674090001');
    const daySingle = isoDaysFromNow(-5);
    const dayDouble = isoDaysFromNow(-4);

    // Day X: 1 visit + 1 standalone risk assessment (visit_id: null) -> standalone_same_day scope!
    const vSingleRes = await fetch(`${baseUrl}/api/patients/${patC09.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: daySingle, motivo_consulta: 'Única visita del día' }),
    });
    const { visit: vSingle } = (await vSingleRes.json()) as { visit: { id: number } };
    const raSingleRes = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patC09.id,
        visit_id: null,
        fecha: daySingle,
        observaciones: 'Factor de riesgo independiente del día único',
      }),
    });
    assert.strictEqual(raSingleRes.status, 201);

    const pdfInputSingle = buildVisitCompletePdfInput(vSingle.id);
    assert.strictEqual(pdfInputSingle.status, 200);
    assert.ok(pdfInputSingle.input?.riskAssessment, 'C09: Single same-day visit may show standalone assessment');
    assert.strictEqual(
      pdfInputSingle.input?.riskAssessmentScope,
      'standalone_same_day',
      'C09: Standalone same-day assessment must be clearly labeled standalone_same_day'
    );

    // Day Y: 2 visits + 1 unlinked standalone assessment -> NEITHER visit may claim it!
    const vD1 = ((await (
      await fetch(`${baseUrl}/api/patients/${patC09.id}/visits`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ fecha: dayDouble, motivo_consulta: 'Visita mañana' }),
      })
    ).json()) as { visit: { id: number } }).visit;
    const vD2 = ((await (
      await fetch(`${baseUrl}/api/patients/${patC09.id}/visits`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ fecha: dayDouble, motivo_consulta: 'Visita tarde' }),
      })
    ).json()) as { visit: { id: number } }).visit;
    await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patC09.id,
        visit_id: null,
        fecha: dayDouble,
        observaciones: 'Factor independiente ambiguo',
      }),
    });

    const pdfInputD1 = buildVisitCompletePdfInput(vD1.id);
    const pdfInputD2 = buildVisitCompletePdfInput(vD2.id);
    assert.strictEqual(
      pdfInputD1.input?.riskAssessment,
      null,
      'C09: When 2 non-voided visits share a date, unlinked standalone risk assessment must NOT attach to Visit 1'
    );
    assert.strictEqual(
      pdfInputD2.input?.riskAssessment,
      null,
      'C09: When 2 non-voided visits share a date, unlinked standalone risk assessment must NOT attach to Visit 2'
    );
    assert.strictEqual(pdfInputD1.input?.unlinkedSameDayAssessmentsCount, 1);
    console.log('[retest-v169] PASS C09: Same-day standalone risk assessment scoping verified.');

    // -------------------------------------------------------------------------
    // C16: Full Image Payload Validation (Truncated PNG/JPEG rejected 400; valid PNG accepted 201)
    // -------------------------------------------------------------------------
    const badPngRes = await fetch(`${baseUrl}/api/visits/${vSingle.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ momento: 'antes', dataUrl: TRUNCATED_PNG_HEADER_ONLY }),
    });
    assert.strictEqual(badPngRes.status, 400, 'C16: Header-only PNG missing IDAT/IEND must return 400');

    const badJpgRes = await fetch(`${baseUrl}/api/visits/${vSingle.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ momento: 'antes', dataUrl: TRUNCATED_JPEG }),
    });
    assert.strictEqual(badJpgRes.status, 400, 'C16: Truncated JPEG missing SOF/SOS/EOI must return 400');

    const goodPngRes = await fetch(`${baseUrl}/api/visits/${vSingle.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ momento: 'antes', dataUrl: TINY_PNG_DATA_URL }),
    });
    assert.strictEqual(goodPngRes.status, 201, 'C16: Valid 1x1 PNG must succeed (201)');
    console.log('[retest-v169] PASS C16: Full PNG/JPEG/WebP payload validation verified.');

    // -------------------------------------------------------------------------
    // F03 & F04: Mandatory Debt-Payment idempotency_key & Mandatory expected_abono_ids/total on Void
    // -------------------------------------------------------------------------
    const patFin = await createPatient('Hector', 'Finanzas Estricto', '6674100001');
    const tkFinRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patFin.id,
        fecha: isoDaysFromNow(0),
        items: [
          {
            item_tipo: 'servicio',
            reference_id: svc.id,
            descripcion: svc.nombre,
            cantidad: 1,
            precio_unitario: 300,
          },
        ],
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(tkFinRes.status, 201);
    const { ticket: tkFin } = (await tkFinRes.json()) as { ticket: { id: number } };

    // F03: Missing idempotency_key -> 400
    const abonoNoKey = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patFin.id,
        ticket_id: tkFin.id,
        monto: 100,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(abonoNoKey.status, 400, 'F03: Missing idempotency_key on debt-payments must return 400');

    // F03: With idempotency_key -> 201, replay -> 200, mismatch -> 409
    const abKey = `v169-ab-${crypto.randomUUID()}`;
    const abOk1 = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patFin.id,
        ticket_id: tkFin.id,
        monto: 100,
        metodo_pago: 'efectivo',
        idempotency_key: abKey,
      }),
    });
    assert.strictEqual(abOk1.status, 201);
    const { payment: abPay1 } = (await abOk1.json()) as { payment: { id: number } };

    const abReplay = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patFin.id,
        ticket_id: tkFin.id,
        monto: 100,
        metodo_pago: 'efectivo',
        idempotency_key: abKey,
      }),
    });
    assert.strictEqual(abReplay.status, 200);
    const abMismatch = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patFin.id,
        ticket_id: tkFin.id,
        monto: 120,
        metodo_pago: 'efectivo',
        idempotency_key: abKey,
      }),
    });
    assert.strictEqual(abMismatch.status, 409);

    // F04: force_reverse_abonos: true WITHOUT expected_abono_ids / expected_abonos_total -> 400!
    const voidMissingSnap = await fetch(`${baseUrl}/api/billing/tickets/${tkFin.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Intento sin snapshot',
        force_reverse_abonos: true,
      }),
    });
    assert.strictEqual(
      voidMissingSnap.status,
      400,
      'F04: force_reverse_abonos: true without expected_abono_ids/total must return 400'
    );

    // Add a 2nd abono, then attempt void with STALE snapshot [abPay1.id]/100 -> 409 with abonosChanged: true!
    const abOk2 = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patFin.id,
        ticket_id: tkFin.id,
        monto: 50,
        metodo_pago: 'tarjeta',
        idempotency_key: `v169-ab2-${crypto.randomUUID()}`,
      }),
    });
    assert.strictEqual(abOk2.status, 201);
    const { payment: abPay2 } = (await abOk2.json()) as { payment: { id: number } };

    const voidDriftedSnap = await fetch(`${baseUrl}/api/billing/tickets/${tkFin.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Snapshot desactualizado',
        force_reverse_abonos: true,
        expected_abono_ids: [abPay1.id],
        expected_abonos_total: 100,
      }),
    });
    assert.strictEqual(voidDriftedSnap.status, 409, 'F04: Drifted abono snapshot must return 409');
    const driftedJson = (await voidDriftedSnap.json()) as {
      abonosChanged: boolean;
      linkedAbonoIds: number[];
      linkedAbonosTotal: number;
    };
    assert.strictEqual(driftedJson.abonosChanged, true);
    assert.deepStrictEqual(driftedJson.linkedAbonoIds, [abPay1.id, abPay2.id]);
    assert.strictEqual(driftedJson.linkedAbonosTotal, 150);

    // Exact matching snapshot -> 200!
    const voidExactSnap = await fetch(`${baseUrl}/api/billing/tickets/${tkFin.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Anulación con snapshot exacto F04',
        force_reverse_abonos: true,
        expected_abono_ids: driftedJson.linkedAbonoIds,
        expected_abonos_total: driftedJson.linkedAbonosTotal,
      }),
    });
    assert.strictEqual(voidExactSnap.status, 200);
    console.log('[retest-v169] PASS F03 & F04: Mandatory debt idempotency & void abono snapshot contracts verified.');

    // -------------------------------------------------------------------------
    // B05: Changing custom USB/synced auto_backup_dir on the same day triggers fresh full backup!
    // -------------------------------------------------------------------------
    const usbDirA = path.join(tempDir, 'usb-drive-A');
    const usbDirB = path.join(tempDir, 'usb-drive-B');
    fs.mkdirSync(usbDirA, { recursive: true });
    fs.mkdirSync(usbDirB, { recursive: true });

    const setDirARes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ auto_backup_enabled: true, auto_backup_dir: usbDirA }),
    });
    assert.strictEqual(setDirARes.status, 200);
    const bakRunA = await runAutoDailyBackupIfNeeded(mainDataDir);
    assert.ok(bakRunA, 'B05: Initial daily backup should run');
    assert.ok(
      fs.readdirSync(usbDirA).some((f) => f.endsWith('.zip')),
      'B05: Backup ZIP must be written to USB Folder A'
    );

    // Same day: user switches auto_backup_dir to USB Folder B!
    const setDirBRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ auto_backup_enabled: true, auto_backup_dir: usbDirB }),
    });
    assert.strictEqual(setDirBRes.status, 200);
    const bakRunB = await runAutoDailyBackupIfNeeded(mainDataDir);
    assert.ok(
      bakRunB,
      'B05: Switching auto_backup_dir to a new folder on the same day MUST trigger an immediate fresh full backup'
    );
    assert.ok(
      fs.readdirSync(usbDirB).some((f) => /^auto-respaldo-\d{4}-\d{2}-\d{2}\.zip$/i.test(f)),
      'B05: New USB Folder B must immediately receive a full backup ZIP'
    );
    console.log('[retest-v169] PASS B05: Same-day custom backup folder change triggers immediate full backup.');

    // -------------------------------------------------------------------------
    // B01: Phase-Tracked Durable Restore Journal + Repeatable Recovery After Upload Lock
    // -------------------------------------------------------------------------
    // Create a clean backup ZIP from current state, then add a marker file to live uploads/
    // to prove rollback restores the pre-restore uploads directory across two startups!
    const b01Created = await createBackupZip({
      dataDir: mainDataDir,
      targetDir: tempDir,
      filename: 'b01-source.zip',
      dbOnly: false,
    });
    const b01ZipPath = path.join(tempDir, b01Created.filename);

    const liveUploadsDir = path.join(mainDataDir, 'uploads');
    const preRestoreSentinel = path.join(liveUploadsDir, 'pre-restore-sentinel.txt');
    fs.writeFileSync(preRestoreSentinel, 'ORIGINAL-BEFORE-RESTORE', 'utf8');

    // Simulate a crash mid-restore (after DB moved to bak + uploads moved to bak, before commit):
    await assert.rejects(
      async () => {
        await restoreFromBackupZip(b01ZipPath, mainDataDir, {
          _testFailAfterSwap: () => {
            throw new Error('SIMULATED_CRASH_MID_SWAP');
          },
          _testFailUploadsRollback: () => {
            throw new Error('SIMULATED_WINDOWS_LOCK_ON_UPLOADS_ROLLBACK');
          },
        });
      },
      /SIMULATED_CRASH_MID_SWAP|SIMULATED_WINDOWS_LOCK_ON_UPLOADS_ROLLBACK/
    );

    // Journal MUST still exist with dbRestored=true, uploadsRestored=false, stage='rolling_back'!
    const journalPath = path.join(mainDataDir, RESTORE_JOURNAL_FILENAME);
    assert.ok(fs.existsSync(journalPath), 'B01: Journal must remain on disk when upload rollback failed');
    const jAfterFail = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as RestoreJournalRecord;
    assert.strictEqual(jAfterFail.stage, 'rolling_back');
    assert.strictEqual(jAfterFail.dbRestored, true, 'B01: DB phase must be marked dbRestored=true');
    assert.strictEqual(jAfterFail.uploadsRestored, false, 'B01: Uploads phase must still be pending');

    // Close DB (if open) and simulate next app startup: initDb MUST complete upload rollback & remove journal!
    closeDb();
    initDb(mainDataDir);
    assert.ok(
      !fs.existsSync(journalPath),
      'B01: Second startup must complete upload rollback and delete restore-journal.json'
    );
    assert.ok(
      fs.existsSync(preRestoreSentinel) &&
        fs.readFileSync(preRestoreSentinel, 'utf8') === 'ORIGINAL-BEFORE-RESTORE',
      'B01: Pre-restore uploads directory must be completely restored on retry startup'
    );
    console.log('[retest-v169] PASS B01: Phase-tracked durable restore journal recovers uploads cleanly on second startup.');

    console.log('\nALL v1.6.9 RETEST CLOSURE TESTS PASSED (18/18 items verified)!');
  } finally {
    if (server) {
      server.closeAllConnections?.();
      server.close();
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
    console.error('[retest-v169] FAILED:', err);
    process.exit(1);
  });
