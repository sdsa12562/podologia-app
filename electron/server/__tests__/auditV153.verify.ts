import assert from 'assert';
import Database from 'better-sqlite3';
import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseLatestYmlSha512, verifyFileSha512 } from '../../updaterVerify';
import { startEmbeddedServer, type StartedServer } from '../app';
import { resetAuthCache } from '../auth';
import { createBackupZip, restoreFromBackupZip, verifyBackupDbIntegrity } from '../backup';
import { closeDb, getDb, initDb, setSetting } from '../db';
import { closeMobileBridgeServer, ensureLanBridgeServer, getOrCreateMobilePairToken } from '../routes/mobileBridge';
import { computeWhatsAppQueue, runWhatsAppQueueNow } from '../services/whatsappBot';

function isoDaysAgo(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function zipFolderForTest(sourceDir: string, zipPath: string): void {
  if (process.platform === 'win32') {
    const safeSrc = sourceDir.replace(/'/g, "''");
    const safeDest = zipPath.replace(/'/g, "''");
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -Path '${safeSrc}\\*' -DestinationPath '${safeDest}' -Force`,
      ],
      { timeout: 30000 }
    );
    return;
  }
  execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: sourceDir, timeout: 30000 });
}

async function runAuditV153Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-audit-v153-'));
  console.log(`[audit-v153] Starting 10-point clinical & security audit verification in ${tempDir}`);

  let serverHandle: StartedServer | null = null;

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

    const login = async (username: string, password: string) => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      assert.strictEqual(res.status, 200);
      const data = (await res.json()) as { token: string };
      return {
        Authorization: `Bearer ${data.token}`,
        'Content-Type': 'application/json',
      };
    };

    const podHeaders = await login('podologa', 'podologia123');
    const asisHeaders = await login('asistente', 'asistente123');

    const createPatient = async (nombres: string, apellidos: string, telefono: string, extra?: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ nombres, apellidos, telefono, edad: 50, ...extra }),
      });
      assert.strictEqual(res.status, 201);
      return ((await res.json()) as { patient: { id: number; nombres: string; apellidos: string } }).patient;
    };

    const patA = await createPatient('Ana', 'Paciente Uno', '6671110001', { tiene_diabetes: 1 });
    const patB = await createPatient('Beto', 'Paciente Dos', '6672220002');

    // Create visit & appointment for patA and patB
    const visitARes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control Ana',
        procedimientos: ['Quiropodia completa'],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(visitARes.status, 201);
    const { visit: visitA } = (await visitARes.json()) as { visit: { id: number; estado_clinico: string; created_at: string } };
    assert.strictEqual(visitA.estado_clinico, 'firmada');
    assert.ok(visitA.created_at && visitA.created_at.length >= 16, 'Visit must record created_at timestamp');

    const apptBRes = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patB.id,
        fecha_hora: `${isoDaysAgo(0)}T10:00`,
        origen: 'presencial',
        motivo: 'Cita de Beto',
      }),
    });
    assert.strictEqual(apptBRes.status, 201);
    const { appointment: apptB } = (await apptBRes.json()) as { appointment: { id: number } };

    const svcsRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    const { services } = (await svcsRes.json()) as { services: Array<{ id: number; nombre: string; precio_base: number }> };

    // =========================================================================
    // 1. Cross-patient ownership enforcement
    // =========================================================================
    // 1A. POST /billing/tickets with patA's visit_id under patB -> 400
    const badTicketVisit = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patB.id,
        visit_id: visitA.id,
        fecha: isoDaysAgo(0),
        items: [{ item_tipo: 'servicio', reference_id: services[0].id, descripcion: services[0].nombre, cantidad: 1, precio_unitario: services[0].precio_base }],
        descuento: 0,
        uso_recompensa_lealtad: false,
        monto_pagado: services[0].precio_base,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(badTicketVisit.status, 400, 'Ticket linking another patient visit_id must return 400');

    // 1B. POST /patients/:patA/visits with patB's appointment_id -> 400
    const badVisitAppt = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        appointment_id: apptB.id,
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Intento cruce cita',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(badVisitAppt.status, 400, 'Visit linking another patient appointment_id must return 400');

    // 1C. POST /billing/debt-payments with mismatched ticket_id -> 400
    const debtTicketA = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patA.id,
        visit_id: visitA.id,
        fecha: isoDaysAgo(0),
        items: [{ item_tipo: 'servicio', reference_id: services[0].id, descripcion: services[0].nombre, cantidad: 1, precio_unitario: 400 }],
        descuento: 0,
        uso_recompensa_lealtad: false,
        monto_pagado: 100,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(debtTicketA.status, 201);
    const { ticket: tkA } = (await debtTicketA.json()) as { ticket: { id: number } };

    // Give patB some debt so monto validation passes and ticket ownership is what rejects
    const debtTicketB = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patB.id,
        fecha: isoDaysAgo(0),
        items: [{ item_tipo: 'servicio', reference_id: services[0].id, descripcion: services[0].nombre, cantidad: 1, precio_unitario: 400 }],
        descuento: 0,
        uso_recompensa_lealtad: false,
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(debtTicketB.status, 201);

    const badDebtPay = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patB.id,
        ticket_id: tkA.id,
        fecha: isoDaysAgo(0),
        monto: 100,
        metodo_pago: 'efectivo',
        idempotency_key: 'audit153-bad-debt-1',
      }),
    });
    assert.strictEqual(badDebtPay.status, 400, 'Debt payment referencing another patient ticket_id must return 400');

    // 1D. POST/PUT risk-assessments & orthotics with mismatched visit_id -> 400
    const badRiskPost = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ patient_id: patB.id, visit_id: visitA.id, fecha: isoDaysAgo(0), assessment: {} }),
    });
    assert.strictEqual(badRiskPost.status, 400, 'POST risk-assessment with cross-patient visit_id must return 400');

    const badOrthPost = await fetch(`${baseUrl}/api/orthotics`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ patient_id: patB.id, visit_id: visitA.id, tipo: 'Plantilla', fecha_orden: isoDaysAgo(0) }),
    });
    assert.strictEqual(badOrthPost.status, 400, 'POST orthotics with cross-patient visit_id must return 400');
    console.log('[audit-v153] PASS #1: Cross-patient ownership enforced across billing, visits, debt-payments, risk & orthotics.');

    // =========================================================================
    // 2. Checkout idempotency & resilient PDF generation
    // =========================================================================
    const prodRes = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombre: 'Crema Idempotente',
        tipo: 'producto_venta',
        stock_actual: 10,
        stock_minimo: 2,
        precio_venta: 150,
      }),
    });
    assert.strictEqual(prodRes.status, 201);
    const { item: prodItem } = (await prodRes.json()) as { item: { id: number } };

    const idemKey = `idem-${crypto.randomUUID()}`;
    const idemBody = {
      patient_id: patA.id,
      fecha: isoDaysAgo(0),
      items: [{ item_tipo: 'producto', reference_id: prodItem.id, descripcion: 'Crema Idempotente', cantidad: 2, precio_unitario: 150 }],
      descuento: 0,
      uso_recompensa_lealtad: false,
      monto_pagado: 100,
      metodo_pago: 'efectivo',
      idempotency_key: idemKey,
    };

    const firstSale = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify(idemBody),
    });
    assert.strictEqual(firstSale.status, 201);
    const firstSaleJson = (await firstSale.json()) as { ticket: { id: number; folio: string } };

    const replaySale = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify(idemBody),
    });
    assert.strictEqual(replaySale.status, 200, 'Duplicate idempotency_key must replay cleanly with 200');
    const replayJson = (await replaySale.json()) as { ticket: { id: number; folio: string }; idempotent_replay: boolean };
    assert.strictEqual(replayJson.idempotent_replay, true);
    assert.strictEqual(replayJson.ticket.id, firstSaleJson.ticket.id);

    const stockAfter = getDb()
      .prepare('SELECT stock_actual FROM inventory_items WHERE id = ?')
      .get(prodItem.id) as { stock_actual: number };
    assert.strictEqual(stockAfter.stock_actual, 8, 'Stock must be deducted ONLY once (10 - 2 = 8)');
    console.log('[audit-v153] PASS #2: Checkout idempotency prevents duplicate stock deduction & charges.');

    // =========================================================================
    // 3. Close "Otro:" custom-price RBAC bypass for asistente
    // =========================================================================
    const bypassAttempt = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: patA.id,
        fecha: isoDaysAgo(0),
        items: [{ item_tipo: 'servicio', reference_id: null, descripcion: 'Otro: Descuento oculto', cantidad: 1, precio_unitario: 0 }],
        descuento: 0,
        uso_recompensa_lealtad: false,
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(bypassAttempt.status, 403, 'Asistente MUST NOT bypass custom-price RBAC via "Otro:"');
    console.log('[audit-v153] PASS #3: "Otro:" custom-price RBAC bypass closed for asistente.');

    // =========================================================================
    // 4. Atomic, integrity-verified Backup Restore with automatic rollback
    // =========================================================================
    // 4A. Reject a DB missing core tables BEFORE touching live DB
    const badStage = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-bad-bkp-'));
    const badDbFile = path.join(badStage, 'podologia.db');
    const tinyDb = new Database(badDbFile);
    tinyDb.exec('CREATE TABLE dummy (id INTEGER PRIMARY KEY);');
    tinyDb.close();
    const badZipPath = path.join(tempDir, 'bad-missing-tables.zip');
    zipFolderForTest(badStage, badZipPath);
    fs.rmSync(badStage, { recursive: true, force: true });

    let rejectedBadBackup = false;
    try {
      await restoreFromBackupZip(badZipPath, tempDir);
    } catch (e) {
      rejectedBadBackup = e instanceof Error && /faltan tablas/i.test(e.message);
    }
    assert.strictEqual(rejectedBadBackup, true, 'Backup missing core tables must be rejected before touching live DB');

    // 4B. Reject corrupt file bytes
    const corruptFile = path.join(tempDir, 'corrupt.db');
    fs.writeFileSync(corruptFile, 'NOT_A_SQLITE_FILE_AT_ALL');
    assert.throws(() => verifyBackupDbIntegrity(corruptFile), /dañado|SQLite/i);

    // 4C. Forced mid-swap failure automatically rolls back original live DB & uploads intact!
    const validBackup = await createBackupZip({ dataDir: tempDir, filename: 'valid-base.zip' });
    // Add a marker patient AFTER the backup so we can prove rollback restored the LIVE DB (not the older backup!)
    const patLiveOnly = await createPatient('Live', 'Sobreviviente', '6679998877');
    const sentinelUpload = path.join(tempDir, 'uploads', 'sentinel.txt');
    fs.writeFileSync(sentinelUpload, 'LIVE_SENTINEL_DATA');

    let swapThrew = false;
    try {
      await restoreFromBackupZip(validBackup.fullPath, tempDir, {
        _testFailAfterSwap: () => {
          throw new Error('Simulated disk full during restore swap');
        },
      });
    } catch {
      swapThrew = true;
    }
    assert.strictEqual(swapThrew, true);
    const survivedRow = getDb()
      .prepare('SELECT id FROM patients WHERE id = ?')
      .get(patLiveOnly.id) as { id: number } | undefined;
    assert.ok(survivedRow, 'Original live DB must be automatically rolled back & reopened on mid-swap failure');
    assert.strictEqual(
      fs.readFileSync(sentinelUpload, 'utf8'),
      'LIVE_SENTINEL_DATA',
      'Original uploads/ must be automatically rolled back on mid-swap failure'
    );
    console.log('[audit-v153] PASS #4: Integrity-verified backup restore & automatic rollback verified.');

    // =========================================================================
    // 5. SHA-512 integrity verification in Silent Updater
    // =========================================================================
    const fakeExe = path.join(tempDir, 'Cuidando-Tus-Pies-Setup-1.5.3.exe');
    const exeBytes = Buffer.from('MZ' + 'A'.repeat(2048));
    fs.writeFileSync(fakeExe, exeBytes);
    const validSha512 = crypto.createHash('sha512').update(exeBytes).digest('base64');
    const sampleYml = [
      'version: 1.5.3',
      'files:',
      '  - url: Cuidando-Tus-Pies-Setup-1.5.3.exe',
      `    sha512: ${validSha512}`,
      '    size: 2050',
      'path: Cuidando-Tus-Pies-Setup-1.5.3.exe',
      `sha512: ${validSha512}`,
    ].join('\n');

    const parsedHash = parseLatestYmlSha512(sampleYml, 'Cuidando-Tus-Pies-Setup-1.5.3.exe');
    assert.strictEqual(parsedHash, validSha512);
    const goodCheck = await verifyFileSha512(fakeExe, parsedHash!);
    assert.strictEqual(goodCheck.ok, true);

    // Tamper 1 byte -> must fail verification
    fs.writeFileSync(fakeExe, Buffer.from('MZ' + 'B' + 'A'.repeat(2047)));
    const badCheck = await verifyFileSha512(fakeExe, parsedHash!);
    assert.strictEqual(badCheck.ok, false, '1-byte tampered installer must fail SHA-512 verification');
    console.log('[audit-v153] PASS #5: Updater latest.yml SHA-512 parser & tamper rejection verified.');

    // =========================================================================
    // 6. Pin Phone Bridge photo uploads to an immutable destination
    // =========================================================================
    const bridgePort = await ensureLanBridgeServer();
    const pairToken = getOrCreateMobilePairToken();
    const bridgeBase = `http://127.0.0.1:${bridgePort}`;

    // Create visit for patB too
    const visitBRes = await fetch(`${baseUrl}/api/patients/${patB.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control Beto',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    const { visit: visitB } = (await visitBRes.json()) as { visit: { id: number } };

    // PC activates visitA
    await fetch(`${baseUrl}/api/mobile-bridge/active-target`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ target: 'visit', visitId: visitA.id, momento: 'antes' }),
    });
    const ctx1 = (await (
      await fetch(`${bridgeBase}/mobile/api/context`, { headers: { Authorization: `Bearer ${pairToken}` } })
    ).json()) as { activeTarget: { target: string; visitId: number; updatedAt: string } };
    assert.strictEqual(ctx1.activeTarget.visitId, visitA.id);

    // PC switches to visitB mid-batch!
    await fetch(`${baseUrl}/api/mobile-bridge/active-target`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ target: 'visit', visitId: visitB.id, momento: 'antes' }),
    });

    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

    // Phone uploads with pinned visitA -> MUST get 409 Conflict instead of silently attaching to visitB!
    const conflictUpload = await fetch(`${bridgeBase}/mobile/api/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pairToken}` },
      body: JSON.stringify({
        mode: 'active',
        pinnedTarget: 'visit',
        pinnedVisitId: visitA.id,
        pinnedMomento: 'antes',
        pinnedTargetUpdatedAt: ctx1.activeTarget.updatedAt,
        name: 'foto-lote-2.png',
        dataUrl: tinyPng,
      }),
    });
    assert.strictEqual(conflictUpload.status, 409, 'Upload after PC switched patient mid-batch must return 409 Conflict');

    // When user explicitly confirms forcePinned: true, it saves to original visitA (NEVER visitB!)
    const forcedUpload = await fetch(`${bridgeBase}/mobile/api/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pairToken}` },
      body: JSON.stringify({
        mode: 'active',
        pinnedTarget: 'visit',
        pinnedVisitId: visitA.id,
        pinnedMomento: 'antes',
        pinnedTargetUpdatedAt: ctx1.activeTarget.updatedAt,
        forcePinned: true,
        name: 'foto-lote-2.png',
        dataUrl: tinyPng,
      }),
    });
    assert.strictEqual(forcedUpload.status, 201);
    const visitBPhotos = getDb()
      .prepare('SELECT COUNT(*) AS cnt FROM visit_photos WHERE visit_id = ?')
      .get(visitB.id) as { cnt: number };
    assert.strictEqual(visitBPhotos.cnt, 0, 'visitB must have 0 misfiled photos from patA batch');
    console.log('[audit-v153] PASS #6: Phone Bridge pinned-destination 409 guard verified.');

    // =========================================================================
    // 7. Confirmafy iCal UID reconciliation & safe family-phone matching
    // =========================================================================
    const fam1 = await createPatient('María', 'Familia Compartida', '6675551234');
    const fam2 = await createPatient('José', 'Familia Compartida', '6675551234');
    assert.ok(fam1.id && fam2.id);

    const tomorrowCompact = isoDaysAgo(-1).replace(/-/g, '');
    const dayAfterCompact = isoDaysAgo(-2).replace(/-/g, '');

    // Initial sync: 2 events (one unique phone patA, one shared family phone without full name)
    const ics1 = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:confirmafy-evt-001@google.com',
      `DTSTART:${tomorrowCompact}T100000`,
      'SUMMARY:Ana Paciente Uno - 6671110001',
      'DESCRIPTION:Quiropodia',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:confirmafy-evt-fam@google.com',
      `DTSTART:${tomorrowCompact}T110000`,
      'SUMMARY:Cita familiar - 6675551234',
      'DESCRIPTION:Sin nombre completo',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const sync1 = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: ics1, format: 'ics' }),
    });
    assert.strictEqual(sync1.status, 200);

    const famAppt = getDb()
      .prepare("SELECT patient_id FROM appointments WHERE external_uid = 'confirmafy-evt-fam@google.com'")
      .get() as { patient_id: number | null };
    assert.strictEqual(famAppt.patient_id, null, 'Shared family phone without matching full name must stay unassigned (null)');

    // Reschedule evt-001 to next day AND cancel evt-fam -> must update SAME rows (zero duplicates!)
    const ics2 = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:confirmafy-evt-001@google.com',
      `DTSTART:${dayAfterCompact}T153000`,
      'SUMMARY:Ana Paciente Uno - 6671110001',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:confirmafy-evt-fam@google.com',
      `DTSTART:${tomorrowCompact}T110000`,
      'SUMMARY:Cita familiar - 6675551234',
      'STATUS:CANCELLED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const sync2 = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: ics2, format: 'ics' }),
    });
    assert.strictEqual(sync2.status, 200);

    const evt001Rows = getDb()
      .prepare("SELECT id, fecha_hora, estado FROM appointments WHERE external_uid = 'confirmafy-evt-001@google.com'")
      .all() as Array<{ id: number; fecha_hora: string; estado: string }>;
    assert.strictEqual(evt001Rows.length, 1, 'Rescheduling by UID must update existing row, not duplicate');
    assert.strictEqual(evt001Rows[0].fecha_hora, `${isoDaysAgo(-2)}T15:30`);

    const famCancelled = getDb()
      .prepare("SELECT estado FROM appointments WHERE external_uid = 'confirmafy-evt-fam@google.com'")
      .get() as { estado: string };
    assert.strictEqual(famCancelled.estado, 'cancelo');

    // Mark evt-001 locally as 'asistio', then re-sync STATUS:CONFIRMED -> MUST preserve 'asistio'!
    await fetch(`${baseUrl}/api/appointments/${evt001Rows[0].id}/status`, {
      method: 'PATCH',
      headers: podHeaders,
      body: JSON.stringify({ estado: 'asistio' }),
    });
    await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: ics2, format: 'ics' }),
    });
    const preservedAttendance = getDb()
      .prepare('SELECT estado FROM appointments WHERE id = ?')
      .get(evt001Rows[0].id) as { estado: string };
    assert.strictEqual(preservedAttendance.estado, 'asistio', 'Re-sync must NEVER overwrite locally recorded asistio');
    console.log('[audit-v153] PASS #7: Confirmafy UID reconciliation, attendance preservation & shared-phone safety verified.');

    // =========================================================================
    // 8. WhatsApp Bot 1-message-per-patient-per-day lock & pre-send opt-out recheck
    // =========================================================================
    setSetting('whatsapp_phone_number_id', '123456789012345');
    setSetting('whatsapp_api_token', 'EAAG_TEST_AUDIT_TOKEN');
    setSetting('whatsapp_bot_enabled', '1');
    setSetting('whatsapp_rule_diabetes', '1');
    setSetting('whatsapp_rule_loyalty', '1');
    setSetting('whatsapp_rule_inactive', '1');
    setSetting('whatsapp_daily_cap', '20');
    setSetting('whatsapp_monthly_cap', '100');

    // Patient qualifying for BOTH Diabetes (+60d) AND Loyalty reward
    const waMultiId = Number(
      getDb()
        .prepare(
          `INSERT INTO patients (fecha_registro, nombres, apellidos, telefono, tiene_diabetes, contador_lealtad, recompensa_disponible)
           VALUES (?, 'Elena', 'Multi Regla', '6678889900', 1, 6, 1)`
        )
        .run(isoDaysAgo(120)).lastInsertRowid
    );
    getDb()
      .prepare(`INSERT INTO visits (patient_id, fecha, motivo_consulta) VALUES (?, ?, 'Control')`)
      .run(waMultiId, isoDaysAgo(100));

    const mockOkFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ messages: [{ id: 'wamid.audit.1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const firstWaRun = await runWhatsAppQueueNow({ manual: true, fetchImpl: mockOkFetch });
    assert.ok(firstWaRun.sent >= 1);

    // Consecutive scheduler run SAME DAY -> Elena MUST NOT be queued for her 2nd eligible rule (loyalty/inactive)!
    const secondQueue = computeWhatsAppQueue();
    assert.ok(
      !secondQueue.queue.some((q) => q.patient_id === waMultiId),
      'Patient who already received an automated message today must be blocked from a 2nd rule on the same day'
    );

    // Pre-send opt-out recheck inside runWhatsAppQueueNow: opt-out patient 2 right before network dispatch
    const waOptId = Number(
      getDb()
        .prepare(
          `INSERT INTO patients (fecha_registro, nombres, apellidos, telefono, tiene_diabetes)
           VALUES (?, 'Oscar', 'OptOut Race', '6678889911', 1)`
        )
        .run(isoDaysAgo(120)).lastInsertRowid
    );
    getDb()
      .prepare(`INSERT INTO visits (patient_id, fecha, motivo_consulta) VALUES (?, ?, 'Control')`)
      .run(waOptId, isoDaysAgo(90));
    const waTriggerId = Number(
      getDb()
        .prepare(
          `INSERT INTO patients (fecha_registro, nombres, apellidos, telefono, tiene_diabetes)
           VALUES (?, 'Aaron', 'AAA Primero Cola', '6678889922', 1)`
        )
        .run(isoDaysAgo(120)).lastInsertRowid
    );
    getDb()
      .prepare(`INSERT INTO visits (patient_id, fecha, motivo_consulta) VALUES (?, ?, 'Control')`)
      .run(waTriggerId, isoDaysAgo(90));

    let optOutReachedMeta = false;
    const raceFetch: typeof fetch = async (_url, init) => {
      const bodyStr = String(init?.body ?? '');
      if (bodyStr.includes('6678889911')) {
        optOutReachedMeta = true;
      }
      // While the first message is in-flight, flip Oscar's whatsapp_opt_out = 1 in SQLite!
      getDb().prepare('UPDATE patients SET whatsapp_opt_out = 1 WHERE id = ?').run(waOptId);
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.race.1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const raceRun = await runWhatsAppQueueNow({ manual: true, fetchImpl: raceFetch });
    assert.strictEqual(optOutReachedMeta, false, 'Pre-send opt-out recheck must block sending to newly opted-out patient');
    assert.ok(raceRun.skippedByLock >= 1);
    console.log('[audit-v153] PASS #8: WhatsApp 1-per-patient-per-day lock & pre-send opt-out recheck verified.');

    // =========================================================================
    // 9. Clinical authorship, timestamps & NOM-004 record preservation
    // =========================================================================
    const asisDraftRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Borrador de asistente',
        procedimientos: ['Quiropodia completa'],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(asisDraftRes.status, 201);
    const { visit: draftV } = (await asisDraftRes.json()) as {
      visit: { id: number; estado_clinico: string; signed_by: number | null; created_at: string };
    };
    assert.strictEqual(draftV.estado_clinico, 'borrador');
    assert.strictEqual(draftV.signed_by, null);

    // Asistente cannot sign (403); podologa can sign (200)
    const asisSignAttempt = await fetch(`${baseUrl}/api/visits/${draftV.id}/sign`, {
      method: 'POST',
      headers: asisHeaders,
    });
    assert.strictEqual(asisSignAttempt.status, 403);

    const podSignRes = await fetch(`${baseUrl}/api/visits/${draftV.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ expected_revision: 1 }),
    });
    assert.strictEqual(podSignRes.status, 200);
    const { visit: signedV } = (await podSignRes.json()) as {
      visit: { estado_clinico: string; signed_by: number | null; signed_at: string | null };
    };
    assert.strictEqual(signedV.estado_clinico, 'firmada');
    assert.ok(signedV.signed_by && signedV.signed_at);

    // Signed consultation cannot be hard-deleted (409)
    const delSigned = await fetch(`${baseUrl}/api/visits/${draftV.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(delSigned.status, 409);

    // Void requires reason (400 if empty), succeeds with motivo (200), hides from default GET & PDFs, shows in ?include_voided=1
    const voidNoReason = await fetch(`${baseUrl}/api/visits/${draftV.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: '' }),
    });
    assert.strictEqual(voidNoReason.status, 400);

    const voidOk = await fetch(`${baseUrl}/api/visits/${draftV.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Registro duplicado por error de captura' }),
    });
    assert.strictEqual(voidOk.status, 200);

    const activeVisitsRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, { headers: podHeaders });
    const activeVisitsJson = (await activeVisitsRes.json()) as { visits: Array<{ id: number }> };
    assert.ok(!activeVisitsJson.visits.some((v) => v.id === draftV.id), 'Annulled visit must be excluded from active list');

    const allVisitsRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits?include_voided=1`, { headers: podHeaders });
    const allVisitsJson = (await allVisitsRes.json()) as { visits: Array<{ id: number; anulada: number; anulada_motivo: string }> };
    const foundVoided = allVisitsJson.visits.find((v) => v.id === draftV.id);
    assert.ok(foundVoided && foundVoided.anulada === 1 && foundVoided.anulada_motivo.includes('duplicado'));

    const voidPdfBlocked = await fetch(`${baseUrl}/api/visits/${draftV.id}/complete-pdf`, { headers: podHeaders });
    assert.strictEqual(voidPdfBlocked.status, 409, 'Annulled consultation must not emit active clinical PDF');
    console.log('[audit-v153] PASS #9: Clinical authorship (borrador -> firmada), timestamps & NOM-004 soft-void verified.');

    // =========================================================================
    // 10. IWGDF Diabetic Foot risk-floor clinical consistency guard
    // =========================================================================
    const ulcerLowRiskRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control pie diabético con úlcera',
        referencia_medica: 'Derivado urgente a angiología por sospecha isquémica',
        pie_diabetico: {
          pulsos_pedio_tibial: 'ausentes',
          sensibilidad_monofilamento: 'ausente',
          integridad_piel: 'lesion_ulcera',
          riesgo_nivel: 'bajo', // Attempted dangerous downgrade!
        },
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(ulcerLowRiskRes.status, 201);
    const { visit: ulcerVisit } = (await ulcerLowRiskRes.json()) as {
      visit: { pie_diabetico: { riesgo_nivel: string } };
    };
    assert.strictEqual(
      ulcerVisit.pie_diabetico.riesgo_nivel,
      'alto',
      'lesion_ulcera / ausentes MUST auto-elevate riesgo_nivel to alto'
    );

    const modTriggerLowRiskRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control pie diabético pulsos disminuidos',
        pie_diabetico: {
          pulsos_pedio_tibial: 'disminuidos',
          sensibilidad_monofilamento: 'conservada',
          integridad_piel: 'hiperqueratosis_fisuras',
          riesgo_nivel: 'bajo', // Attempted downgrade below moderate floor!
        },
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(modTriggerLowRiskRes.status, 201);
    const { visit: modVisit } = (await modTriggerLowRiskRes.json()) as {
      visit: { pie_diabetico: { riesgo_nivel: string } };
    };
    assert.strictEqual(
      modVisit.pie_diabetico.riesgo_nivel,
      'moderado',
      'disminuidos / hiperqueratosis_fisuras MUST auto-elevate riesgo_nivel to moderado'
    );
    console.log('[audit-v153] PASS #10: IWGDF diabetic foot risk-floor guard verified.');

    console.log('[audit-v153] ALL 10 V1.5.3 CLINICAL & SECURITY AUDIT REGRESSION CHECKS PASSED!');
  } finally {
    closeMobileBridgeServer();
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    resetAuthCache();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Ignore transient Windows handle lock
    }
  }
}

runAuditV153Verification().catch((err) => {
  console.error('[audit-v153] FAILED:', err);
  process.exit(1);
});
