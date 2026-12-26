import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  checkWindowsAuthenticodeSignature,
  evaluateAuthenticodePolicy,
} from '../../updaterVerify';
import { startEmbeddedServer, type StartedServer } from '../app';
import { resetAuthCache } from '../auth';
import { createBackupZip, restoreFromBackupZip } from '../backup';
import { closeDb, getDb, initDb, setSetting } from '../db';
import { closeMobileBridgeServer, ensureLanBridgeServer } from '../routes/mobileBridge';
import { computeWhatsAppQueue } from '../services/whatsappBot';

function isoDaysAgo(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function runAuditV154Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-audit-v154-'));
  console.log(`[audit-v154] Starting 10-point v1.5.4 regression verification in ${tempDir}`);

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
        body: JSON.stringify({ nombres, apellidos, telefono, edad: 48, ...extra }),
      });
      assert.strictEqual(res.status, 201);
      return ((await res.json()) as { patient: { id: number } }).patient;
    };

    const patA = await createPatient('Carla', 'Vega Uno', '6671010101', { tiene_diabetes: 1 });
    const patB = await createPatient('Diego', 'Mora Dos', '6672020202');

    // =========================================================================
    // #1 CRITICAL: Backup restore cleanup failure OUTSIDE rollback catch
    // =========================================================================
    const backupWithPatA = await createBackupZip({ dataDir: tempDir, filename: 'clean-v154.zip' });
    const patOnlyBeforeRestore = await createPatient('Temp', 'Antes Restaurar', '6673030303');
    assert.ok(patOnlyBeforeRestore.id > 0);

    // Simulate a Windows EBUSY lock during .restore-bak cleanup AFTER initDb has already succeeded:
    // MUST NOT throw, MUST NOT roll back, and restored DB MUST stay live!
    await restoreFromBackupZip(backupWithPatA.fullPath, tempDir, {
      _testFailDuringCleanup: () => {
        throw new Error('EBUSY: simulated Windows lock deleting .restore-bak');
      },
    });

    const patRemovedByRestore = getDb()
      .prepare('SELECT id FROM patients WHERE id = ?')
      .get(patOnlyBeforeRestore.id);
    assert.strictEqual(
      patRemovedByRestore,
      undefined,
      'Cleanup failure on .restore-bak must NEVER roll back the already-committed restored database'
    );
    const patAStillHere = getDb().prepare('SELECT id FROM patients WHERE id = ?').get(patA.id);
    assert.ok(patAStillHere, 'Restored DB must remain open and intact');
    console.log('[audit-v154] PASS #1: Backup restore .restore-bak cleanup is isolated outside rollback catch.');

    // =========================================================================
    // #2 CRITICAL: Phone Bridge /mobile JS parses cleanly with new Function()
    // =========================================================================
    const bridgePort = await ensureLanBridgeServer();
    const mobileHtmlRes = await fetch(`http://127.0.0.1:${bridgePort}/mobile`);
    assert.strictEqual(mobileHtmlRes.status, 200);
    const mobileHtml = await mobileHtmlRes.text();
    const scriptMatch = mobileHtml.match(/<script>([\s\S]*?)<\/script>/i);
    assert.ok(scriptMatch && scriptMatch[1], '/mobile HTML must contain inline <script> block');
    // Throws SyntaxError immediately if any unescaped newline/template break exists!
    new Function(scriptMatch[1]);
    console.log('[audit-v154] PASS #2: Phone Bridge /mobile inline JS parsed cleanly with zero SyntaxErrors.');

    // =========================================================================
    // #3 Remaining cross-patient ownership gaps (appointment reassign & comparisons)
    // =========================================================================
    const apptARes = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patA.id,
        fecha_hora: `${isoDaysAgo(0)}T09:00`,
        origen: 'presencial',
        motivo: 'Control Carla',
      }),
    });
    assert.strictEqual(apptARes.status, 201);
    const { appointment: apptA } = (await apptARes.json()) as { appointment: { id: number } };

    const visitARes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        appointment_id: apptA.id,
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Consulta Carla',
        procedimientos: ['Quiropodia completa'],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(visitARes.status, 201);
    const { visit: visitA } = (await visitARes.json()) as { visit: { id: number; signed_at: string } };

    // Attempting to reassign apptA to patB when visitA is linked -> 409 Conflict!
    const badApptReassign = await fetch(`${baseUrl}/api/appointments/${apptA.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patB.id,
        fecha_hora: `${isoDaysAgo(0)}T09:00`,
        origen: 'presencial',
        estado: 'asistio',
      }),
    });
    assert.strictEqual(
      badApptReassign.status,
      409,
      'Reassigning an appointment already linked to another patient visit must return 409'
    );

    // Cross-patient photo comparison ownership
    const visitBRes = await fetch(`${baseUrl}/api/patients/${patB.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Consulta Diego',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    const { visit: visitB } = (await visitBRes.json()) as { visit: { id: number } };

    const photoARes = await fetch(`${baseUrl}/api/visits/${visitA.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ momento: 'antes', dataUrl: TINY_PNG_DATA_URL }),
    });
    const { photo: photoA } = (await photoARes.json()) as { photo: { id: number } };

    const photoBRes = await fetch(`${baseUrl}/api/visits/${visitB.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ momento: 'despues', dataUrl: TINY_PNG_DATA_URL }),
    });
    const { photo: photoB } = (await photoBRes.json()) as { photo: { id: number } };

    const badCompRes = await fetch(`${baseUrl}/api/visits/${visitA.id}/comparisons`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        before_photo_id: photoA.id,
        after_photo_id: photoB.id, // belongs to patB!
        titulo: 'Intento cruce',
        dataUrl: TINY_PNG_DATA_URL,
      }),
    });
    assert.strictEqual(
      badCompRes.status,
      400,
      'Comparison referencing another patient photo_id must return 400'
    );
    console.log('[audit-v154] PASS #3: Cross-patient appointment reassignment (409) & comparison photo ownership (400) verified.');

    // =========================================================================
    // #4 Checkout idempotency SHA-256 fingerprint validation (200 match vs 409 mismatch)
    // =========================================================================
    const svcsRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    const { services } = (await svcsRes.json()) as {
      services: Array<{ id: number; nombre: string; precio_base: number }>;
    };

    const sharedKey = `fp-${crypto.randomUUID()}`;
    const ticketPayloadA = {
      patient_id: patA.id,
      fecha: isoDaysAgo(0),
      items: [
        {
          item_tipo: 'servicio',
          reference_id: services[0].id,
          descripcion: services[0].nombre,
          cantidad: 1,
          precio_unitario: services[0].precio_base,
        },
      ],
      descuento: 0,
      uso_recompensa_lealtad: false,
      monto_pagado: services[0].precio_base,
      metodo_pago: 'efectivo',
      idempotency_key: sharedKey,
    };

    const tkFirst = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify(ticketPayloadA),
    });
    assert.strictEqual(tkFirst.status, 201);
    const tkFirstJson = (await tkFirst.json()) as { ticket: { id: number } };

    // Identical retry -> 200 replay
    const tkReplay = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify(ticketPayloadA),
    });
    assert.strictEqual(tkReplay.status, 200);
    const tkReplayJson = (await tkReplay.json()) as { ticket: { id: number }; idempotent_replay: boolean };
    assert.strictEqual(tkReplayJson.idempotent_replay, true);
    assert.strictEqual(tkReplayJson.ticket.id, tkFirstJson.ticket.id);

    // Same key with DIFFERENT patient -> 409 Conflict & must NOT leak patA's ticket!
    const tkMismatchPat = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ ...ticketPayloadA, patient_id: patB.id }),
    });
    assert.strictEqual(tkMismatchPat.status, 409);
    const mismatchBody = (await tkMismatchPat.json()) as { ticket?: unknown; error?: string };
    assert.strictEqual(mismatchBody.ticket, undefined, '409 mismatch must NOT leak the original patient ticket');

    // Same key with same patient but DIFFERENT quantity/items -> 409 Conflict!
    const tkMismatchItems = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        ...ticketPayloadA,
        items: [{ ...ticketPayloadA.items[0], cantidad: 2 }],
        monto_pagado: services[0].precio_base * 2,
      }),
    });
    assert.strictEqual(tkMismatchItems.status, 409);
    console.log('[audit-v154] PASS #4: Checkout idempotency SHA-256 fingerprint replay (200) & mismatch (409) verified.');

    // =========================================================================
    // #5 Unsigned assistant drafts MUST NOT trigger completed-visit benefits until signed
    // =========================================================================
    const patDraft = await createPatient('Sofía', 'Borrador Test', '6674040404', { tiene_diabetes: 1 });
    const draftApptRes = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patDraft.id,
        fecha_hora: `${isoDaysAgo(0)}T12:00`,
        origen: 'presencial',
        motivo: 'Cita Sofía',
      }),
    });
    const { appointment: draftAppt } = (await draftApptRes.json()) as { appointment: { id: number } };

    // Asistente creates 3 drafts (one linked to draftAppt) -> MUST NOT increment consultas_completadas,
    // MUST NOT trigger Auto-VIP, MUST NOT mark appointment 'asistio', and MUST NOT satisfy WhatsApp require_visit!
    let lastDraftId = 0;
    const draftIds: number[] = [];
    const currentYear = new Date().getFullYear();
    for (let i = 0; i < 3; i++) {
      const r = await fetch(`${baseUrl}/api/patients/${patDraft.id}/visits`, {
        method: 'POST',
        headers: asisHeaders,
        body: JSON.stringify({
          appointment_id: i === 0 ? draftAppt.id : null,
          fecha: i === 0 ? isoDaysAgo(0) : `${currentYear}-01-0${i}`,
          motivo_consulta: `Borrador #${i + 1}`,
          procedimientos: ['Quiropodia completa'],
          podograma: { markers: [], observaciones: '' },
        }),
      });
      assert.strictEqual(r.status, 201);
      const j = (await r.json()) as { visit: { id: number; estado_clinico: string }; consultas_completadas: number };
      assert.strictEqual(j.visit.estado_clinico, 'borrador');
      assert.strictEqual(j.consultas_completadas, 0, 'Draft visits must NOT increment consultas_completadas');
      lastDraftId = j.visit.id;
      draftIds.push(j.visit.id);
    }

    const patDraftBeforeSign = (await (
      await fetch(`${baseUrl}/api/patients/${patDraft.id}`, { headers: podHeaders })
    ).json()) as { patient: { consultas_completadas: number; es_vip: number; estado_expediente: string } };
    assert.strictEqual(patDraftBeforeSign.patient.consultas_completadas, 0);
    assert.strictEqual(patDraftBeforeSign.patient.es_vip, 0, '3 unsigned drafts must NOT trigger Auto-VIP');
    assert.strictEqual(patDraftBeforeSign.patient.estado_expediente, 'inactivo', 'Unsigned drafts must NOT mark expediente active');

    const apptStillScheduled = getDb()
      .prepare('SELECT estado FROM appointments WHERE id = ?')
      .get(draftAppt.id) as { estado: string };
    assert.strictEqual(apptStillScheduled.estado, 'programada', 'Unsigned draft must NOT mark appointment asistio');

    // WhatsApp Bot with require_visit=1 must ignore patient who only has unsigned drafts
    setSetting('whatsapp_rule_diabetes', '1');
    setSetting('whatsapp_require_visit', '1');
    const waBeforeSign = computeWhatsAppQueue();
    assert.ok(
      !waBeforeSign.queue.some((q) => q.patient_id === patDraft.id),
      'Unsigned drafts must NOT satisfy WhatsApp require_visit'
    );

    // Now podologa signs all 3 drafts -> consultas_completadas becomes 3, Auto-VIP activates, appointment becomes 'asistio'!
    for (const did of draftIds) {
      const signRes = await fetch(`${baseUrl}/api/visits/${did}/sign`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ expected_revision: 1 }),
      });
      assert.strictEqual(signRes.status, 200);
    }
    const patDraftAfterSign = (await (
      await fetch(`${baseUrl}/api/patients/${patDraft.id}`, { headers: podHeaders })
    ).json()) as { patient: { consultas_completadas: number; es_vip: number; estado_expediente: string } };
    assert.strictEqual(patDraftAfterSign.patient.consultas_completadas, 3);
    assert.strictEqual(patDraftAfterSign.patient.es_vip, 1, 'Signing 3rd visit this year must trigger Auto-VIP');
    assert.strictEqual(patDraftAfterSign.patient.estado_expediente, 'activo');
    const apptAfterSign = getDb()
      .prepare('SELECT estado FROM appointments WHERE id = ?')
      .get(draftAppt.id) as { estado: string };
    assert.strictEqual(apptAfterSign.estado, 'asistio', 'Signing draft linked to appointment must mark it asistio');
    assert.ok(lastDraftId > 0);
    console.log('[audit-v154] PASS #5: Unsigned drafts withhold consultas_completadas/VIP/asistio until signed by podologa.');

    // =========================================================================
    // #6 Confirmafy iCal cancel + new UID in same slot MUST NOT resurrect canceled event
    // =========================================================================
    const slotCompact = isoDaysAgo(-3).replace(/-/g, '');
    const icsCancelAndNew = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-cancelled-old@google.com',
      `DTSTART:${slotCompact}T100000`,
      'SUMMARY:Carla Vega Uno - 6671010101',
      'STATUS:CANCELLED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsCancelAndNew, format: 'ics' }),
    });

    const icsNewSameSlot = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:uid-brand-new@google.com',
      `DTSTART:${slotCompact}T100000`,
      'SUMMARY:Carla Vega Uno - 6671010101',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    await fetch(`${baseUrl}/api/appointments/confirmafy/sync`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ content: icsNewSameSlot, format: 'ics' }),
    });

    const oldCanceledRow = getDb()
      .prepare("SELECT estado FROM appointments WHERE external_uid = 'uid-cancelled-old@google.com'")
      .get() as { estado: string };
    const newActiveRow = getDb()
      .prepare("SELECT estado FROM appointments WHERE external_uid = 'uid-brand-new@google.com'")
      .get() as { estado: string } | undefined;
    assert.strictEqual(oldCanceledRow.estado, 'cancelo', 'Old canceled UID must stay canceled (not resurrected)');
    assert.ok(newActiveRow && newActiveRow.estado === 'programada', 'New UID in same slot must create its own appointment');
    console.log('[audit-v154] PASS #6: Confirmafy legacy fallback (external_uid IS NULL) never resurrects canceled UIDs.');

    // =========================================================================
    // #7 Historical visit migration: no fabricated 12:00:00 & estado_clinico = 'historica'
    // =========================================================================
    const legacyId = Number(
      getDb()
        .prepare(
          `INSERT INTO visits (patient_id, fecha, motivo_consulta, created_at, estado_clinico, signed_by, signed_at)
           VALUES (?, '2024-06-15', 'Visita legada pre-1.5.3', '2024-06-15 12:00:00', 'firmada', NULL, NULL)`
        )
        .run(patB.id).lastInsertRowid
    );
    // Re-run initDb migration pass
    closeDb();
    initDb(tempDir);
    const migratedLegacy = getDb()
      .prepare('SELECT estado_clinico, created_at FROM visits WHERE id = ?')
      .get(legacyId) as { estado_clinico: string; created_at: string | null };
    assert.strictEqual(migratedLegacy.estado_clinico, 'historica', 'Legacy unsigned row must migrate to historica');
    assert.strictEqual(migratedLegacy.created_at, null, 'Fabricated 12:00:00 timestamp must be cleared to NULL');
    console.log('[audit-v154] PASS #7: Historical visit migration sets estado_clinico=historica without fabricating timestamps.');

    // =========================================================================
    // #8 NOM-004 immutability (visit_amendments trail) & photo/comparison deletion protection
    // =========================================================================
    // Editing signed visitA without enmienda_motivo -> 400
    const editNoMotivo = await fetch(`${baseUrl}/api/visits/${visitA.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Intento sin motivo',
        procedimientos: ['Quiropodia completa'],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(editNoMotivo.status, 400, 'Editing signed visit without enmienda_motivo must return 400');

    // Editing WITH enmienda_motivo -> 200, stores snapshot in visit_amendments & preserves original signed_at!
    const editWithMotivo = await fetch(`${baseUrl}/api/visits/${visitA.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Consulta Carla (enmendada)',
        procedimientos: ['Quiropodia completa'],
        podograma: { markers: [], observaciones: '' },
        enmienda_motivo: 'Aclaración clínica de hallazgo ungueal',
      }),
    });
    assert.strictEqual(editWithMotivo.status, 200);
    const amendedJson = (await editWithMotivo.json()) as {
      visit: {
        signed_at: string;
        amended_at: string | null;
        amendments: Array<{ motivo: string; previous_snapshot_json: string }>;
      };
    };
    assert.strictEqual(amendedJson.visit.signed_at, visitA.signed_at, 'Original signed_at must stay untouched');
    assert.ok(amendedJson.visit.amended_at, 'amended_at must be stamped');
    assert.strictEqual(amendedJson.visit.amendments.length, 1);
    assert.strictEqual(amendedJson.visit.amendments[0].motivo, 'Aclaración clínica de hallazgo ungueal');
    assert.ok(amendedJson.visit.amendments[0].previous_snapshot_json.includes('Consulta Carla'));

    // Signed visit photo & comparison deletion -> 409 Conflict
    const compARes = await fetch(`${baseUrl}/api/visits/${visitA.id}/comparisons`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ before_photo_id: photoA.id, titulo: 'Comp Carla', dataUrl: TINY_PNG_DATA_URL }),
    });
    assert.strictEqual(compARes.status, 201);
    const { comparison: compA } = (await compARes.json()) as { comparison: { id: number } };

    const delSignedPhoto = await fetch(`${baseUrl}/api/visits/photos/${photoA.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(delSignedPhoto.status, 409, 'Deleting photo from signed visit must return 409');

    const delSignedComp = await fetch(`${baseUrl}/api/visits/comparisons/${compA.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(delSignedComp.status, 409, 'Deleting comparison from signed visit must return 409');

    // Unsigned draft photo deletion -> 200 allowed!
    const tmpDraftRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Borrador con foto',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    const { visit: tmpDraft } = (await tmpDraftRes.json()) as { visit: { id: number } };
    const draftPhotoRes = await fetch(`${baseUrl}/api/visits/${tmpDraft.id}/photos`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ momento: 'antes', dataUrl: TINY_PNG_DATA_URL }),
    });
    const { photo: draftPhoto } = (await draftPhotoRes.json()) as { photo: { id: number } };
    const delDraftPhoto = await fetch(`${baseUrl}/api/visits/photos/${draftPhoto.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(delDraftPhoto.status, 200, 'Deleting photo from unsigned borrador must be allowed');
    console.log('[audit-v154] PASS #8: NOM-004 visit_amendments trail & signed-visit photo/comparison protection verified.');

    // =========================================================================
    // #9 Urgent ischemic diabetic-foot clinical disposition enforcement
    // =========================================================================
    // Podologa cannot create+sign ulcer + ausentes/disminuidos without referencia_medica OR disposicion_clinica
    const blockedIschemiaCreate = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Úlcera plantar con pulsos disminuidos',
        pie_diabetico: {
          integridad_piel: 'lesion_ulcera',
          pulsos_pedio_tibial: 'disminuidos',
          riesgo_nivel: 'alto',
        },
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(
      blockedIschemiaCreate.status,
      400,
      'Signing ischemic ulcer visit without referencia_medica or disposicion_clinica must return 400'
    );

    // Asistente CAN save draft, then podologa CANNOT sign without disposition -> CAN sign once disposition is provided!
    const ischDraftRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Borrador úlcera isquémica',
        pie_diabetico: {
          integridad_piel: 'lesion_ulcera',
          pulsos_pedio_tibial: 'ausentes',
        },
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(ischDraftRes.status, 201);
    const { visit: ischDraft } = (await ischDraftRes.json()) as { visit: { id: number } };

    const blockedSign = await fetch(`${baseUrl}/api/visits/${ischDraft.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ expected_revision: 1 }),
    });
    assert.strictEqual(blockedSign.status, 400, 'Signing ischemic draft without disposition must return 400');

    const okSignWithDisp = await fetch(`${baseUrl}/api/visits/${ischDraft.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        expected_revision: 1,
        disposicion_clinica: 'Derivación urgente a angiología el mismo día',
      }),
    });
    assert.strictEqual(okSignWithDisp.status, 200);
    const signedIschJson = (await okSignWithDisp.json()) as {
      visit: { estado_clinico: string; pie_diabetico: { disposicion_clinica?: string } };
    };
    assert.strictEqual(signedIschJson.visit.estado_clinico, 'firmada');
    assert.ok(signedIschJson.visit.pie_diabetico.disposicion_clinica?.includes('angiología'));
    console.log('[audit-v154] PASS #9: Urgent ischemic ulcer clinical disposition/referral enforcement verified.');

    // =========================================================================
    // #10 Updater Authenticode policy & Windows PowerShell Get-AuthenticodeSignature
    // =========================================================================
    // Tampered signature -> BLOCK
    assert.strictEqual(
      evaluateAuthenticodePolicy(
        { status: 'HashMismatch', signerSubject: 'CN=Test', isSigned: true, isValid: false },
        { isLocalFile: false }
      ).action,
      'block'
    );
    // Expected publisher mismatch -> BLOCK; exact match -> ALLOW
    assert.strictEqual(
      evaluateAuthenticodePolicy(
        { status: 'Valid', signerSubject: 'CN=Other Org', isSigned: true, isValid: true },
        { expectedPublisher: 'Cuidando Tus Pies', isLocalFile: false }
      ).action,
      'block'
    );
    assert.strictEqual(
      evaluateAuthenticodePolicy(
        { status: 'Valid', signerSubject: 'CN=Cuidando Tus Pies, O=Clinica', isSigned: true, isValid: true },
        { expectedPublisher: 'Cuidando Tus Pies', isLocalFile: false }
      ).action,
      'allow'
    );
    // Unsigned local file without EXPECTED_PUBLISHER -> explicit confirmation warning
    assert.strictEqual(
      evaluateAuthenticodePolicy(
        { status: 'NotSigned', signerSubject: '', isSigned: false, isValid: false },
        { isLocalFile: true }
      ).action,
      'confirm_unsigned'
    );
    // Real Get-AuthenticodeSignature call on Windows:
    // 1. Malformed PE binary must NOT pass Authenticode inspection cleanly
    const dummyExe = path.join(tempDir, 'malformed-pe.exe');
    fs.writeFileSync(dummyExe, Buffer.from('MZ' + '0'.repeat(2048)));
    const malformedSig = checkWindowsAuthenticodeSignature(dummyExe);
    if (process.platform === 'win32') {
      assert.notStrictEqual(
        malformedSig.status,
        'CheckFailed',
        `PowerShell Get-AuthenticodeSignature should not fail execution: ${JSON.stringify(malformedSig)}`
      );
      if (malformedSig.status !== 'NotSigned') {
        assert.strictEqual(
          evaluateAuthenticodePolicy(malformedSig, { isLocalFile: false }).action,
          'block',
          `Malformed PE file failing Authenticode inspection must be blocked (got: ${JSON.stringify(malformedSig)})`
        );
      } else {
        assert.strictEqual(
          evaluateAuthenticodePolicy(malformedSig, { isLocalFile: true }).action,
          'confirm_unsigned',
          `Unsigned local PE must require explicit user confirmation (got: ${JSON.stringify(malformedSig)})`
        );
      }
      // 2. Real PE binary (electron.exe / node.exe) inspects cleanly without CheckFailed
      const realPeSig = checkWindowsAuthenticodeSignature(process.execPath);
      assert.notStrictEqual(
        realPeSig.status,
        'CheckFailed',
        `Real PE Authenticode check failed: ${JSON.stringify(realPeSig)}`
      );
      assert.ok(
        realPeSig.status === 'Valid' || realPeSig.status === 'NotSigned',
        `Expected real PE binary status Valid or NotSigned, got: ${JSON.stringify(realPeSig)}`
      );
    }
    console.log('[audit-v154] PASS #10: Updater Authenticode verification & policy checks verified.');

    console.log('[audit-v154] ALL 10 V1.5.4 REGRESSION CHECKS PASSED!');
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

runAuditV154Verification().catch((err) => {
  console.error('[audit-v154] FAILED:', err);
  process.exit(1);
});
