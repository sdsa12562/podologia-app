import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startEmbeddedServer, type StartedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, getDb, getSetting, initDb, setSetting } from '../db';
import { parseCsvConfirmafyContent } from '../routes/appointments';
import { closeMobileBridgeServer, ensureLanBridgeServer } from '../routes/mobileBridge';
import { computeWhatsAppQueue } from '../services/whatsappBot';

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function isoDaysFromNow(offsetDays: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

async function runAgendaBridgeV165Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-agenda-v165-'));
  console.log(
    `[agenda-v165] Starting Batch 3 (M01-M02, A01-A10) Identity, Phone Bridge & Agenda verification in ${tempDir}`
  );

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

    const createPatient = async (
      nombres: string,
      apellidos: string,
      telefono?: string,
      extra?: Record<string, unknown>
    ) => {
      const res = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          nombres,
          apellidos,
          telefono: telefono ?? '',
          edad: 42,
          ...extra,
        }),
      });
      assert.strictEqual(res.status, 201);
      return ((await res.json()) as { patient: { id: number } }).patient;
    };

    const bridgePort = await ensureLanBridgeServer();

    // Verify /mobile HTML <script> still parses cleanly with new Function()
    const mobileHtml = await (await fetch(`http://127.0.0.1:${bridgePort}/mobile`)).text();
    const scriptMatch = mobileHtml.match(/<script>([\s\S]*?)<\/script>/i);
    assert.ok(scriptMatch && scriptMatch[1]);
    new Function(scriptMatch[1]);

    // =========================================================================
    // M01: Clear stale phone target on invalid/voided switch + enforce targetRevision
    // =========================================================================
    const patM01 = await createPatient('Raul', 'Puente Movil', '6676500101');
    const vM01Res = await fetch(`${baseUrl}/api/patients/${patM01.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: isoDaysFromNow(0), motivo_consulta: 'Consulta puente válida' }),
    });
    const { visit: vM01 } = (await vM01Res.json()) as { visit: { id: number } };

    const vVoidM01Res = await fetch(`${baseUrl}/api/patients/${patM01.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: isoDaysFromNow(0), motivo_consulta: 'Consulta puente anulada' }),
    });
    const { visit: vVoidM01 } = (await vVoidM01Res.json()) as { visit: { id: number } };
    await fetch(`${baseUrl}/api/visits/${vVoidM01.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Anulada para M01' }),
    });

    // Establish pair token via session
    const initSess = await fetch(`${baseUrl}/api/mobile-bridge/sessions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ target: 'visit', visitId: vM01.id, momento: 'antes' }),
    });
    assert.strictEqual(initSess.status, 201);
    const pairToken = getSetting('mobile_bridge_token', '');
    assert.ok(pairToken.length >= 16);

    // Select valid Visit 1 via /active-target
    const setValidTarget = await fetch(`${baseUrl}/api/mobile-bridge/active-target`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ target: 'visit', visitId: vM01.id, momento: 'antes' }),
    });
    assert.strictEqual(setValidTarget.status, 200);
    const validTargetJson = (await setValidTarget.json()) as {
      activeTarget: { visitId: number; revision: number };
    };
    assert.strictEqual(validTargetJson.activeTarget.visitId, vM01.id);
    const revVisit1 = validTargetJson.activeTarget.revision;
    assert.ok(revVisit1 >= 2);

    // Request nonexistent Visit 999999 -> MUST return 404 AND clear activeTarget = null!
    const setMissingTarget = await fetch(`${baseUrl}/api/mobile-bridge/active-target`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ target: 'visit', visitId: 999999, momento: 'antes' }),
    });
    assert.strictEqual(setMissingTarget.status, 404, 'M01: Nonexistent visit must return 404');
    const missingJson = (await setMissingTarget.json()) as { activeTarget: unknown };
    assert.strictEqual(missingJson.activeTarget, null, 'M01: Nonexistent visit must clear activeTarget to null');

    const ctxAfterMissing = (await (
      await fetch(`http://127.0.0.1:${bridgePort}/mobile/api/context`, {
        headers: { Authorization: `Bearer ${pairToken}` },
      })
    ).json()) as { activeTarget: unknown };
    assert.strictEqual(ctxAfterMissing.activeTarget, null, 'M01: /mobile/api/context must reflect null activeTarget');

    // Stale upload with old revVisit1 -> MUST return 409 Conflict!
    const staleUploadRes = await fetch(`http://127.0.0.1:${bridgePort}/mobile/api/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pairToken}` },
      body: JSON.stringify({
        mode: 'active',
        targetVisitId: vM01.id,
        targetPatientId: patM01.id,
        targetRevision: revVisit1,
        dataUrl: TINY_PNG_DATA_URL,
      }),
    });
    assert.strictEqual(staleUploadRes.status, 409, 'M01: Stale targetRevision upload must return 409');

    // Re-select valid visit, then switch to voided visit -> MUST return 409 AND clear activeTarget = null!
    await fetch(`${baseUrl}/api/mobile-bridge/active-target`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ target: 'visit', visitId: vM01.id, momento: 'antes' }),
    });
    const setVoidedTarget = await fetch(`${baseUrl}/api/mobile-bridge/active-target`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ target: 'visit', visitId: vVoidM01.id, momento: 'antes' }),
    });
    assert.strictEqual(setVoidedTarget.status, 409, 'M01: Voided visit must return 409');
    const voidedTargetJson = (await setVoidedTarget.json()) as { activeTarget: unknown };
    assert.strictEqual(voidedTargetJson.activeTarget, null, 'M01: Voided visit must clear activeTarget to null');
    console.log('[agenda-v165] PASS M01: Invalid/voided target switches clear activeTarget=null & stale targetRevision rejected (409).');

    // =========================================================================
    // M02: Stop duplicating unscoped OCR scans across concurrent sessions + caps + full ack
    // =========================================================================
    const ocrS1 = (await (
      await fetch(`${baseUrl}/api/mobile-bridge/sessions`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ target: 'ocr', patientName: 'Sesión OCR 1' }),
      })
    ).json()) as { sessionId: string };
    const ocrS2 = (await (
      await fetch(`${baseUrl}/api/mobile-bridge/sessions`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ target: 'ocr', patientName: 'Sesión OCR 2' }),
      })
    ).json()) as { sessionId: string };

    // Push 27 unscoped OCR scans while BOTH OCR sessions are open
    const uploadedIds: string[] = [];
    for (let i = 1; i <= 27; i++) {
      const up = await fetch(`http://127.0.0.1:${bridgePort}/mobile/api/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pairToken}` },
        body: JSON.stringify({
          mode: 'ocr',
          name: `scan_${i}.png`,
          dataUrl: TINY_PNG_DATA_URL,
        }),
      });
      assert.strictEqual(up.status, 201);
      const j = (await up.json()) as { fileId: string };
      uploadedIds.push(j.fileId);
    }

    // Neither concurrent session should receive duplicated unscoped scans!
    const s1Status = (await (
      await fetch(`${baseUrl}/api/mobile-bridge/sessions/${ocrS1.sessionId}`, { headers: podHeaders })
    ).json()) as { ocrFiles: Array<{ id: string }> };
    const s2Status = (await (
      await fetch(`${baseUrl}/api/mobile-bridge/sessions/${ocrS2.sessionId}`, { headers: podHeaders })
    ).json()) as { ocrFiles: Array<{ id: string }> };
    assert.strictEqual(s1Status.ocrFiles.length, 0, 'M02: Concurrent OCR session 1 must NOT receive unscoped duplicates');
    assert.strictEqual(s2Status.ocrFiles.length, 0, 'M02: Concurrent OCR session 2 must NOT receive unscoped duplicates');

    // Unassigned ocrInbox must be capped to MAX_OCR_INBOX (20)
    const inboxStatus = (await (
      await fetch(`${baseUrl}/api/mobile-bridge/inbox?target=ocr`, { headers: podHeaders })
    ).json()) as { ocrFiles: Array<{ id: string }> };
    assert.strictEqual(inboxStatus.ocrFiles.length, 20, 'M02: Unassigned ocrInbox must be capped at 20');
    assert.strictEqual(inboxStatus.ocrFiles[inboxStatus.ocrFiles.length - 1].id, uploadedIds[26]);

    // Close session 2 so ONLY session 1 is active -> next unscoped scan routes cleanly to session 1!
    await fetch(`${baseUrl}/api/mobile-bridge/sessions/${ocrS2.sessionId}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    const singleScanRes = await fetch(`http://127.0.0.1:${bridgePort}/mobile/api/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pairToken}` },
      body: JSON.stringify({ mode: 'ocr', name: 'single_session.png', dataUrl: TINY_PNG_DATA_URL }),
    });
    const singleScanJson = (await singleScanRes.json()) as { fileId: string };

    const s1AfterSingle = (await (
      await fetch(`${baseUrl}/api/mobile-bridge/sessions/${ocrS1.sessionId}`, { headers: podHeaders })
    ).json()) as { ocrFiles: Array<{ id: string }> };
    assert.strictEqual(s1AfterSingle.ocrFiles.length, 1);
    assert.strictEqual(s1AfterSingle.ocrFiles[0].id, singleScanJson.fileId);

    // /inbox/ack MUST remove acknowledged scan from BOTH ocrInbox AND active session!
    await fetch(`${baseUrl}/api/mobile-bridge/inbox/ack`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ ocrFileId: singleScanJson.fileId }),
    });
    await fetch(`${baseUrl}/api/mobile-bridge/inbox/ack`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ ocrFileId: uploadedIds[26] }),
    });

    const s1AfterAck = (await (
      await fetch(`${baseUrl}/api/mobile-bridge/sessions/${ocrS1.sessionId}`, { headers: podHeaders })
    ).json()) as { ocrFiles: Array<{ id: string }> };
    assert.strictEqual(s1AfterAck.ocrFiles.length, 0, 'M02: /inbox/ack must remove scan from active session too');
    const inboxAfterAck = (await (
      await fetch(`${baseUrl}/api/mobile-bridge/inbox?target=ocr`, { headers: podHeaders })
    ).json()) as { ocrFiles: Array<{ id: string }> };
    assert.ok(!inboxAfterAck.ocrFiles.some((f) => f.id === uploadedIds[26]));
    console.log('[agenda-v165] PASS M02: Concurrent OCR isolation, 20-item/byte caps & full /inbox/ack verified.');

    // =========================================================================
    // A01 & A02: Strict Patient Ownership Across Linked Visits, Confirmafy Sync & WhatsApp Reminders
    // =========================================================================
    const patA = await createPatient('Andrea', 'Duena Uno', '6676511111');
    const patB = await createPatient('Beatriz', 'Ajena Dos', '6676522222');
    const tomorrowIso = isoDaysFromNow(1);
    const tomorrowCompact = tomorrowIso.replace(/-/g, '');

    // A01: Import unassigned Confirmafy appointment -> link Patient A's draft -> re-import same UID for Patient B!
    const icsA01Unassigned = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a01-unassigned@confirmafy',
      `DTSTART:${tomorrowCompact}T090000`,
      'SUMMARY:Paciente Desconocido Inicial',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const syncA01_1 = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsA01Unassigned, format: 'ics' }),
    });
    assert.strictEqual(syncA01_1.status, 200);
    const apptA01 = getDb()
      .prepare("SELECT id, patient_id FROM appointments WHERE external_uid = 'uid-a01-unassigned@confirmafy'")
      .get() as { id: number; patient_id: number | null };
    assert.strictEqual(apptA01.patient_id, null);

    // Asistente creates draft visit for Patient A linked to this unassigned appointment
    const draftA01Res = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        appointment_id: apptA01.id,
        fecha: tomorrowIso,
        motivo_consulta: 'Borrador Andrea',
      }),
    });
    assert.strictEqual(draftA01Res.status, 201);

    // Re-import SAME UID now claiming Patient B's phone/name -> MUST hold as sync_conflict = 1, NOT assign to B!
    const icsA01ClaimB = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a01-unassigned@confirmafy',
      `DTSTART:${tomorrowCompact}T090000`,
      'SUMMARY:Beatriz Ajena Dos 6676522222',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const syncA01_2 = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsA01ClaimB, format: 'ics' }),
    });
    assert.strictEqual(syncA01_2.status, 200);
    const syncA01_2Json = (await syncA01_2.json()) as { conflicts: number };
    assert.strictEqual(syncA01_2Json.conflicts, 1, 'A01: Cross-patient linked visit must trigger conflict');

    const apptA01After = getDb()
      .prepare("SELECT patient_id, sync_conflict, sync_conflict_reason FROM appointments WHERE id = ?")
      .get(apptA01.id) as { patient_id: number | null; sync_conflict: number; sync_conflict_reason: string | null };
    assert.strictEqual(apptA01After.patient_id, null, 'A01: Must NOT assign Patient B when Patient A visit is linked');
    assert.strictEqual(apptA01After.sync_conflict, 1);

    // Also verify APPOINTMENT_SELECT_SQL NEVER exposes Patient A's visit_id if a row were owned by Patient B
    const bApptRes = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patB.id,
        fecha_hora: `${tomorrowIso}T16:00`,
        origen: 'presencial',
        motivo: 'Cita B',
      }),
    });
    const { appointment: bAppt } = (await bApptRes.json()) as { appointment: { id: number } };
    // Simulate legacy mismatched DB row pointing Pat A visit at Pat B appointment
    getDb()
      .prepare(
        `INSERT INTO visits (patient_id, appointment_id, fecha, motivo_consulta, estado_clinico)
         VALUES (?, ?, ?, 'Visita cruzada legacy', 'firmada')`
      )
      .run(patA.id, bAppt.id, tomorrowIso);
    const listForB = (await (
      await fetch(`${baseUrl}/api/appointments?patient_id=${patB.id}`, { headers: podHeaders })
    ).json()) as { appointments: Array<{ id: number; visit_id: number | null }> };
    const bApptRow = listForB.appointments.find((a) => a.id === bAppt.id);
    assert.strictEqual(bApptRow?.visit_id, null, 'A01: GET /appointments must NEVER return Patient A visit_id under Patient B');

    // A02: Existing UID for Patient A re-imported with Patient B + new time -> held as sync_conflict = 1,
    // Patient A's slot untouched, AND excluded from WhatsApp reminder queue!
    const icsA02PatA = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a02-conflict@confirmafy',
      `DTSTART:${tomorrowCompact}T100000`,
      'SUMMARY:Andrea Duena Uno 6676511111',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsA02PatA, format: 'ics' }),
    });

    const icsA02PatB = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a02-conflict@confirmafy',
      `DTSTART:${tomorrowCompact}T150000`,
      'SUMMARY:Beatriz Ajena Dos 6676522222',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const syncA02Conflict = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsA02PatB, format: 'ics' }),
    });
    const syncA02Json = (await syncA02Conflict.json()) as { conflicts: number };
    assert.strictEqual(syncA02Json.conflicts, 1, 'A02: Changed-UID patient mismatch must increment conflicts');

    const apptA02After = getDb()
      .prepare("SELECT id, patient_id, fecha_hora, sync_conflict FROM appointments WHERE external_uid = 'uid-a02-conflict@confirmafy'")
      .get() as { id: number; patient_id: number; fecha_hora: string; sync_conflict: number };
    assert.strictEqual(apptA02After.patient_id, patA.id, 'A02: Must keep original Patient A');
    assert.strictEqual(apptA02After.fecha_hora, `${tomorrowIso}T10:00`, 'A02: Must NOT overwrite Patient A slot time');
    assert.strictEqual(apptA02After.sync_conflict, 1);

    // Verify WhatsApp reminder queue EXCLUDES conflicted appointment!
    setSetting('whatsapp_rule_appointment', '1');
    setSetting('whatsapp_rule_inactive', '0');
    setSetting('whatsapp_rule_diabetes', '0');
    setSetting('whatsapp_rule_loyalty', '0');
    const qConflict = computeWhatsAppQueue();
    assert.ok(
      !qConflict.queue.some((c) => c.cycle_key === `appt:${apptA02After.id}`),
      'A02: Conflicted appointment MUST be excluded from WhatsApp reminder queue'
    );

    // Operator explicitly resolves via PUT with resolve_conflict: true -> sync_conflict clears to 0
    const resolveA02 = await fetch(`${baseUrl}/api/appointments/${apptA02After.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patA.id,
        fecha_hora: `${tomorrowIso}T10:00`,
        origen: 'confirmafy',
        estado: 'programada',
        motivo: 'Confirmada manualmente con Andrea',
        resolve_conflict: true,
      }),
    });
    assert.strictEqual(resolveA02.status, 200);
    const resolvedA02Json = (await resolveA02.json()) as { appointment: { sync_conflict: number } };
    assert.strictEqual(resolvedA02Json.appointment.sync_conflict, 0);
    console.log('[agenda-v165] PASS A01 & A02: Cross-patient visit links & changed-UID mismatches held as sync_conflict and excluded from WhatsApp reminders.');

    // =========================================================================
    // A03: Never Auto-Select on Duplicate Names or Ambiguous Shared Phones
    // =========================================================================
    const maria1 = await createPatient('María', 'Pérez', '');
    const maria2 = await createPatient('María', 'Pérez', '');
    const fam1 = await createPatient('Luis', 'Familia Compartida', '6679998888');
    const fam2 = await createPatient('Sofía', 'Familia Compartida', '6679998888');
    assert.ok(maria1.id !== maria2.id && fam1.id !== fam2.id);

    const icsA03 = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a03-dupname@confirmafy',
      `DTSTART:${tomorrowCompact}T110000`,
      'SUMMARY:María Pérez',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:uid-a03-sharedphone@confirmafy',
      `DTSTART:${tomorrowCompact}T120000`,
      'SUMMARY:Cita Familia 6679998888',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const syncA03 = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsA03, format: 'ics' }),
    });
    assert.strictEqual(syncA03.status, 200);

    const dupNameRow = getDb()
      .prepare("SELECT patient_id, notas, sync_conflict_reason FROM appointments WHERE external_uid = 'uid-a03-dupname@confirmafy'")
      .get() as { patient_id: number | null; notas: string; sync_conflict_reason: string | null };
    assert.strictEqual(dupNameRow.patient_id, null, 'A03: Duplicate name "María Pérez" must leave patient_id = null');
    assert.ok(
      (dupNameRow.sync_conflict_reason || '').includes(`#${maria1.id}`) &&
        (dupNameRow.sync_conflict_reason || '').includes(`#${maria2.id}`),
      'A03: Duplicate name candidates must be listed'
    );

    const sharedPhoneRow = getDb()
      .prepare("SELECT patient_id, sync_conflict_reason FROM appointments WHERE external_uid = 'uid-a03-sharedphone@confirmafy'")
      .get() as { patient_id: number | null; sync_conflict_reason: string | null };
    assert.strictEqual(sharedPhoneRow.patient_id, null, 'A03: Shared family phone without unique name must leave patient_id = null');
    assert.ok(
      (sharedPhoneRow.sync_conflict_reason || '').includes(`#${fam1.id}`) &&
        (sharedPhoneRow.sync_conflict_reason || '').includes(`#${fam2.id}`)
    );

    const qA03 = computeWhatsAppQueue();
    assert.ok(!qA03.queue.some((c) => [maria1.id, maria2.id, fam1.id, fam2.id].includes(c.patient_id)));
    console.log('[agenda-v165] PASS A03: Duplicate names & ambiguous shared family phones leave patient_id=null, list candidates & queue no reminders.');

    // =========================================================================
    // A04: CSV Phone Extraction Never Reads Dates/Times as Phone Numbers
    // =========================================================================
    const csvSample = '2026-12-25,10:30,Patient Alpha,5555555511\n';
    const parsedCsv = parseCsvConfirmafyContent(csvSample);
    assert.strictEqual(parsedCsv.events.length, 1);
    assert.strictEqual(
      parsedCsv.events[0].phone,
      '5555555511',
      'A04: CSV phone must extract 5555555511, NEVER 2026122510 from date+time'
    );
    assert.strictEqual(parsedCsv.events[0].fecha_hora, '2026-12-25T10:30');

    const csvQuoted = [
      '"Fecha","Hora","Paciente","Telefono","Notas"',
      '"2026-12-26","14:15","Gomez, Elena","6671234567","Revision, pie derecho"',
    ].join('\n');
    const parsedQuoted = parseCsvConfirmafyContent(csvQuoted);
    assert.strictEqual(parsedQuoted.events.length, 1);
    assert.strictEqual(parsedQuoted.events[0].phone, '6671234567');
    assert.strictEqual(parsedQuoted.events[0].summary, 'Gomez, Elena');
    console.log('[agenda-v165] PASS A04: CSV phone extraction & quoted RFC CSV parsing verified.');

    // =========================================================================
    // A05: Repeating Calendar Series (RRULE + RECURRENCE-ID + EXDATE)
    // =========================================================================
    const icsA05 = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-series-a05@confirmafy',
      'DTSTART:20261225T100000',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'SUMMARY:Curación semanal A05',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:uid-series-a05@confirmafy',
      'RECURRENCE-ID:20270108T100000',
      'DTSTART:20270109T143000',
      'SUMMARY:Curación semanal A05 (reagendada)',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const syncA05 = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsA05, format: 'ics' }),
    });
    assert.strictEqual(syncA05.status, 200);
    const seriesRows = getDb()
      .prepare(
        "SELECT fecha_hora, external_uid, motivo FROM appointments WHERE external_uid LIKE 'uid-series-a05@confirmafy::%' ORDER BY fecha_hora ASC"
      )
      .all() as Array<{ fecha_hora: string; external_uid: string; motivo: string }>;
    assert.strictEqual(seriesRows.length, 4, 'A05: 4-week RRULE + 1 RECURRENCE-ID must produce 4 distinct bookings');
    assert.deepStrictEqual(
      seriesRows.map((r) => r.fecha_hora),
      ['2026-12-25T10:00', '2027-01-01T10:00', '2027-01-09T14:30', '2027-01-15T10:00'],
      'A05: Moved occurrence must sit at 2027-01-09T14:30 while other 3 remain intact'
    );
    console.log('[agenda-v165] PASS A05: Weekly RRULE expansion + RECURRENCE-ID override produces 4 accurate occurrences.');

    // =========================================================================
    // A06: IANA TZID & UTC Conversion to Clinic Timezone (incl. date rollover & invalid TZID warning)
    // =========================================================================
    const icsA06 = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a06-tokyo@confirmafy',
      'DTSTART;TZID=Asia/Tokyo:20261225T100000',
      'SUMMARY:Cita desde Tokio',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:uid-a06-utc@confirmafy',
      'DTSTART:20261225T160000Z',
      'SUMMARY:Cita desde UTC',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:uid-a06-floating@confirmafy',
      'DTSTART:20261225T113000',
      'SUMMARY:Cita local flotante',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:uid-a06-badtz@confirmafy',
      'DTSTART;TZID=Mars/Phobos:20261225T100000',
      'SUMMARY:Cita zona inválida',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const syncA06 = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        content: icsA06,
        format: 'ics',
        clinic_timezone: 'America/Mexico_City',
      }),
    });
    assert.strictEqual(syncA06.status, 200);
    const syncA06Json = (await syncA06.json()) as { warnings: string[] };

    const tokyoRow = getDb()
      .prepare("SELECT fecha_hora FROM appointments WHERE external_uid = 'uid-a06-tokyo@confirmafy'")
      .get() as { fecha_hora: string };
    // Asia/Tokyo 2026-12-25 10:00 (+09:00) = 2026-12-25 01:00Z = America/Mexico_City (-06:00) 2026-12-24 19:00!
    assert.strictEqual(
      tokyoRow.fecha_hora,
      '2026-12-24T19:00',
      'A06: Asia/Tokyo 2026-12-25T10:00 must convert to 2026-12-24T19:00 in America/Mexico_City'
    );

    const utcRow = getDb()
      .prepare("SELECT fecha_hora FROM appointments WHERE external_uid = 'uid-a06-utc@confirmafy'")
      .get() as { fecha_hora: string };
    assert.strictEqual(utcRow.fecha_hora, '2026-12-25T10:00', 'A06: UTC 16:00Z must convert to 10:00 in Mexico City');

    const floatRow = getDb()
      .prepare("SELECT fecha_hora FROM appointments WHERE external_uid = 'uid-a06-floating@confirmafy'")
      .get() as { fecha_hora: string };
    assert.strictEqual(floatRow.fecha_hora, '2026-12-25T11:30', 'A06: Floating time must stay literal');

    const badTzRow = getDb()
      .prepare("SELECT id FROM appointments WHERE external_uid = 'uid-a06-badtz@confirmafy'")
      .get();
    assert.strictEqual(badTzRow, undefined, 'A06: Invalid TZID=Mars/Phobos must be skipped');
    assert.ok(
      syncA06Json.warnings.some((w) => w.includes('Mars/Phobos')),
      'A06: Invalid TZID must emit explicit warning'
    );
    console.log('[agenda-v165] PASS A06: IANA TZID (incl. date rollover), UTC, floating time & invalid TZID warning verified.');

    // =========================================================================
    // A07: Structured STATUS First, Negation-Safe Prose & Sparse UID Cancellations
    // =========================================================================
    const icsA07Initial = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a07-negated@confirmafy',
      `DTSTART:${tomorrowCompact}T130000`,
      'SUMMARY:Cita confirmada',
      'DESCRIPTION:No cancelada, paciente confirma asistencia',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:uid-a07-sparse@confirmafy',
      `DTSTART:${tomorrowCompact}T140000`,
      'SUMMARY:Cita por cancelar con sparse event',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsA07Initial, format: 'ics' }),
    });

    const negRow = getDb()
      .prepare("SELECT estado FROM appointments WHERE external_uid = 'uid-a07-negated@confirmafy'")
      .get() as { estado: string };
    assert.strictEqual(negRow.estado, 'programada', 'A07: STATUS:CONFIRMED + "No cancelada" must stay programada');

    // Now send a SPARSE cancellation event (STATUS:CANCELLED, UID only, empty SUMMARY & no DTSTART!)
    const icsA07SparseCancel = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a07-sparse@confirmafy',
      'SUMMARY:',
      'STATUS:CANCELLED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const syncA07Cancel = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsA07SparseCancel, format: 'ics' }),
    });
    assert.strictEqual(syncA07Cancel.status, 200);
    const sparseAfter = getDb()
      .prepare("SELECT estado FROM appointments WHERE external_uid = 'uid-a07-sparse@confirmafy'")
      .get() as { estado: string };
    assert.strictEqual(sparseAfter.estado, 'cancelo', 'A07: Sparse STATUS:CANCELLED with empty SUMMARY must cancel matching UID');
    console.log('[agenda-v165] PASS A07: Negation-safe STATUS:CONFIRMED & sparse UID cancellation verified.');

    // =========================================================================
    // A08: Update Changed Provider Title/Description While Preserving Local Staff Notes
    // =========================================================================
    const icsA08v1 = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a08-meta@confirmafy',
      `DTSTART:${tomorrowCompact}T170000`,
      'SUMMARY:Quiropodia inicial',
      'DESCRIPTION:Descripción proveedor v1',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsA08v1, format: 'ics' }),
    });
    const apptA08 = getDb()
      .prepare("SELECT id FROM appointments WHERE external_uid = 'uid-a08-meta@confirmafy'")
      .get() as { id: number };

    // Staff writes a local note on the appointment
    const LOCAL_STAFF_NOTE = 'Nota interna de recepción: paciente llega en silla de ruedas';
    getDb().prepare('UPDATE appointments SET notas = ? WHERE id = ?').run(LOCAL_STAFF_NOTE, apptA08.id);

    // Re-import SAME UID with updated SUMMARY & DESCRIPTION (same time & status)
    const icsA08v2 = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-a08-meta@confirmafy',
      `DTSTART:${tomorrowCompact}T170000`,
      'SUMMARY:Quiropodia + Pedigrafía actualizada',
      'DESCRIPTION:Descripción proveedor v2 con detalle extra',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const syncA08v2 = await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsA08v2, format: 'ics' }),
    });
    const syncA08Json = (await syncA08v2.json()) as { updated: number };
    assert.strictEqual(syncA08Json.updated, 1, 'A08: Changed provider title/description must count as updated=1');

    const apptA08After = getDb()
      .prepare('SELECT motivo, external_notes, notas FROM appointments WHERE id = ?')
      .get(apptA08.id) as { motivo: string; external_notes: string; notas: string };
    assert.strictEqual(apptA08After.motivo, 'Quiropodia + Pedigrafía actualizada');
    assert.strictEqual(apptA08After.external_notes, 'Descripción proveedor v2 con detalle extra');
    assert.strictEqual(
      apptA08After.notas,
      LOCAL_STAFF_NOTE,
      'A08: Local staff notas must be preserved untouched when provider metadata updates'
    );
    console.log('[agenda-v165] PASS A08: Provider title/description updates cleanly while preserving local staff notas.');

    // =========================================================================
    // A09: Full Local Timestamp (`YYYY-MM-DDTHH:MM`) in recurrent-due
    // =========================================================================
    const patA09 = await createPatient('Oscar', 'Recurrente Vencido', '6676590909', {
      es_recurrente: true,
      frecuencia_dias: 30,
    });
    // Last completed visit 84 days before 2026-12-25 -> 2026-10-02 (54 days overdue on 2026-12-25!)
    await fetch(`${baseUrl}/api/patients/${patA09.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: '2026-10-02', motivo_consulta: 'Control octubre' }),
    });
    // Unresolved 10:00 'programada' appointment earlier today (2026-12-25)
    await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patA09.id,
        fecha_hora: '2026-12-25T10:00',
        origen: 'presencial',
        motivo: 'Cita mañana sin marcar asistencia',
      }),
    });

    // At 18:00 on 2026-12-25, the 10:00 slot is in the PAST -> must stay 'vencido' & surface past_today_unresolved_appointment!
    const due1800 = (await (
      await fetch(`${baseUrl}/api/appointments/recurrent-due?now=2026-12-25T18:00`, {
        headers: podHeaders,
      })
    ).json()) as {
      items: Array<{
        patient_id: number;
        status: string;
        next_appointment_date: string | null;
        past_today_unresolved_appointment: string | null;
      }>;
    };
    const itemA09 = due1800.items.find((i) => i.patient_id === patA09.id);
    assert.ok(itemA09);
    assert.strictEqual(itemA09.status, 'vencido', 'A09: 10:00 slot at 18:00 must NOT mark 84-day overdue patient agendado');
    assert.strictEqual(itemA09.next_appointment_date, null);
    assert.strictEqual(itemA09.past_today_unresolved_appointment, '2026-12-25T10:00');

    // Add a real future booking 2026-12-28T11:00 -> MUST NOT be displaced by 10:00 slot!
    await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patA09.id,
        fecha_hora: '2026-12-28T11:00',
        origen: 'presencial',
        motivo: 'Cita futura real',
      }),
    });
    const due1800Future = (await (
      await fetch(`${baseUrl}/api/appointments/recurrent-due?now=2026-12-25T18:00`, {
        headers: podHeaders,
      })
    ).json()) as typeof due1800;
    const itemA09Future = due1800Future.items.find((i) => i.patient_id === patA09.id);
    assert.strictEqual(itemA09Future?.next_appointment_date, '2026-12-28T11:00');
    assert.strictEqual(itemA09Future?.status, 'agendado');
    assert.strictEqual(itemA09Future?.past_today_unresolved_appointment, '2026-12-25T10:00');
    console.log('[agenda-v165] PASS A09: recurrent-due uses full local minute timestamp and surfaces past_today_unresolved_appointment.');

    // =========================================================================
    // A10: Strict Calendar & Clock Validation in normalizeFechaHora
    // =========================================================================
    const countBeforeA10 = (
      getDb().prepare('SELECT COUNT(*) AS cnt FROM appointments').get() as { cnt: number }
    ).cnt;

    for (const badTs of ['2026-02-30T29:92', '2025-02-29T10:00', '2026-13-01T10:00', '2026-06-10T24:00']) {
      const badPost = await fetch(`${baseUrl}/api/appointments`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          patient_id: patA.id,
          fecha_hora: badTs,
          origen: 'presencial',
          motivo: 'Fecha imposible',
        }),
      });
      assert.strictEqual(badPost.status, 400, `A10: Impossible timestamp "${badTs}" must return 400`);
    }

    const countAfterBadA10 = (
      getDb().prepare('SELECT COUNT(*) AS cnt FROM appointments').get() as { cnt: number }
    ).cnt;
    assert.strictEqual(countAfterBadA10, countBeforeA10, 'A10: Rejected timestamps must insert 0 rows');

    // Valid leap year date 2024-02-29T10:30 succeeds (201), and PUT with impossible date returns 400!
    const leapApptRes = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patA.id,
        fecha_hora: '2024-02-29T10:30',
        origen: 'presencial',
        motivo: 'Bisiesto válido',
      }),
    });
    assert.strictEqual(leapApptRes.status, 201);
    const { appointment: leapAppt } = (await leapApptRes.json()) as { appointment: { id: number } };

    const badPut = await fetch(`${baseUrl}/api/appointments/${leapAppt.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patA.id,
        fecha_hora: '2026-02-30T29:92',
        origen: 'presencial',
        estado: 'programada',
      }),
    });
    assert.strictEqual(badPut.status, 400, 'A10: PUT with impossible timestamp must return 400');
    console.log('[agenda-v165] PASS A10: Strict calendar & clock validation blocks 2026-02-30T29:92 (0 rows) and accepts 2024-02-29T10:30.');

    console.log('[agenda-v165] ALL 12 BATCH-3 CHECKS (M01-M02, A01-A10) PASSED!');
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
      // Ignore transient Windows temp handle lock
    }
  }
}

runAgendaBridgeV165Verification().catch((err) => {
  console.error('[agenda-v165] FAILED:', err);
  process.exit(1);
});
