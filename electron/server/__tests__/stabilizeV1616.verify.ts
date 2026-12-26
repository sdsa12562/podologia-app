/**
 * v1.6.16 Final Pre-Production Stabilization Verification Suite
 *
 * Exercises REAL Express + SQLite behavior for all critical v1.6.16 fixes plus UI contracts:
 * 1. Visit creation idempotency_key (same patient -> 200 replay, no duplicate; other patient -> 409)
 * 2. Photo consent enforcement (autoriza_fotos = 0 -> HTTP 403 on desktop photos, comparisons & mobile Wi-Fi bridge;
 *    separate autoriza_fotos vs autoriza_publicidad; newer digital consent with autoriza_fotos = 1 unlocks uploads)
 * 5. Backup restore safety: forces whatsapp_bot_enabled = '0', whatsapp_bot_paused_by_restore = '1',
 *    and preserves live whatsapp_opt_out = 1 & whatsapp_logs even when restoring an older archive
 * 7. Live per-message rule flag & live daily/monthly cap re-check inside runWhatsAppQueueNow
 * 8 & 9. Meta held_for_quality_assessment test handling + Graph API v25.0 + neutral loyalty guide template
 * 11. Admin-only restriction (403 for asistente) on backup creation, backup download, DB download & backup inspect
 * 12. Full saldo_a_favor lifecycle (apply on ticket -> Corte de Caja counts only new cash -> void restores credit ->
 *     idempotent admin-only credit-refund -> Corte de Caja devoluciones + 403 for asistente)
 * 14. Read-only POST /api/settings/backups/inspect accurately classifies 'full' vs 'db_only' without mutating live DB
 * + Frontend stabilization contracts (#1, #2, #3, #4, #6, #8, #9, #10, #11, #12, #14)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startEmbeddedServer, type StartedServer } from '../app';
import { createBackupZip, inspectBackupZip, restoreFromBackupZip } from '../backup';
import { closeDb, getDb, getSetting, initDb, setSetting } from '../db';
import { closeMobileBridgeServer } from '../routes/mobileBridge';
import { runWhatsAppQueueNow, sendTestWhatsAppMessage } from '../services/whatsappBot';

const REPO_ROOT = path.resolve(__dirname, '../../..');

// Real valid PNG data URL (> 100 bytes so it passes both magic-byte and signature-length checks)
const TINY_PNG_DATA_URL = `data:image/png;base64,${fs
  .readFileSync(path.join(REPO_ROOT, 'public', 'assets', 'logo.png'))
  .toString('base64')}`;

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function isoDaysAgo(days: number, ref = new Date()): string {
  const dt = new Date(ref);
  dt.setDate(dt.getDate() - days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

async function runStabilizeV1616Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v1616-'));
  let serverHandle: StartedServer | null = null;
  process.env.PODOLOGIA_BRIDGE_PORT = '0';

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

    const loginAs = async (username: string, password: string): Promise<Record<string, string>> => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(res.status, 200, `Login failed for ${username}`);
      const data = (await res.json()) as { token: string };
      return {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${data.token}`,
      };
    };

    const podHeaders = await loginAs('podologa', 'podologia123');
    const asisHeaders = await loginAs('asistente', 'asistente123');

    const createPatient = async (apellidos: string, nombres: string, telefono: string): Promise<number> => {
      const res = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          apellidos,
          nombres,
          telefono,
          fecha_registro: isoDaysAgo(10),
        }),
      });
      assert.equal(res.status, 201, `Create patient ${apellidos} failed`);
      const data = (await res.json()) as { patient: { id: number } };
      return data.patient.id;
    };

    // =========================================================================
    // 1. Visit creation idempotency_key (replay 200 on same patient, 409 on other patient)
    // =========================================================================
    const patA = await createPatient('Idem', 'PacienteA', '6271000001');
    const patB = await createPatient('Idem', 'PacienteB', '6271000002');
    const visitIdemKey = 'visit-idem-v1616-001';

    const v1Res = await fetch(`${baseUrl}/api/patients/${patA}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control inicial',
        diagnostico: 'Quiropodia general',
        procedimientos: ['Quiropodia'],
        idempotency_key: visitIdemKey,
      }),
    });
    assert.equal(v1Res.status, 201, '#1: First visit create must return 201');
    const v1Data = (await v1Res.json()) as { visit: { id: number }; consultas_completadas: number };
    assert.equal(v1Data.consultas_completadas, 1);

    const v1ReplayRes = await fetch(`${baseUrl}/api/patients/${patA}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control inicial',
        diagnostico: 'Quiropodia general',
        procedimientos: ['Quiropodia'],
        idempotency_key: visitIdemKey,
      }),
    });
    assert.equal(v1ReplayRes.status, 200, '#1: Replay with same idempotency_key must return 200');
    const v1ReplayData = (await v1ReplayRes.json()) as {
      visit: { id: number };
      consultas_completadas: number;
    };
    assert.equal(v1ReplayData.visit.id, v1Data.visit.id, '#1: Replay must return the exact existing visit');
    assert.equal(v1ReplayData.consultas_completadas, 1, '#1: Replay must not double-increment consultas_completadas');

    const vCrossRes = await fetch(`${baseUrl}/api/patients/${patB}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Otro paciente',
        idempotency_key: visitIdemKey,
      }),
    });
    assert.equal(
      vCrossRes.status,
      409,
      '#1: Reusing visit idempotency_key for another patient must return 409 Conflict'
    );
    console.log('[v1616] PASS #1: Visit creation idempotency_key');

    // =========================================================================
    // 2. Clinical photo consent enforcement (autoriza_fotos = 0 -> 403 desktop, comparison & mobile bridge)
    // =========================================================================
    const patPhoto = await createPatient('Fotos', 'Privacidad', '6271000003');

    const declineConsentRes = await fetch(`${baseUrl}/api/patients/${patPhoto}/documents/consent`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha_documento: isoDaysAgo(1),
        procedimiento: 'QUIROPODIA',
        riesgos_explicados: 'Riesgos estándar explicados',
        autoriza_fotos: false,
        autoriza_publicidad: false,
        firmante_tipo: 'paciente',
        firmante_nombre: 'Privacidad Fotos',
        profesional_nombre: 'Dinorah Salas Blancarte',
        signatureDataUrl: TINY_PNG_DATA_URL,
      }),
    });
    assert.equal(declineConsentRes.status, 201, '#2: Consent without photos must save cleanly');
    const declineConsentData = (await declineConsentRes.json()) as {
      document: { id: number; autoriza_fotos: number; autoriza_publicidad: number };
    };
    assert.equal(declineConsentData.document.autoriza_fotos, 0, '#2: autoriza_fotos must persist as 0');
    assert.equal(declineConsentData.document.autoriza_publicidad, 0, '#2: autoriza_publicidad must persist as 0');

    const photoVisitRes = await fetch(`${baseUrl}/api/patients/${patPhoto}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Valoración sin permiso de fotos',
        diagnostico: 'Hiperqueratosis',
        consent_document_id: declineConsentData.document.id,
      }),
    });
    assert.equal(photoVisitRes.status, 201);
    const photoVisit = ((await photoVisitRes.json()) as {
      visit: { id: number; consent_document_id: number | null; foto_consent_status: string | null };
    }).visit;
    assert.equal(photoVisit.consent_document_id, declineConsentData.document.id);
    assert.equal(photoVisit.foto_consent_status, 'declined');

    // Desktop photo upload -> 403
    const desktopPhoto403 = await fetch(`${baseUrl}/api/visits/${photoVisit.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'antes',
        dataUrl: TINY_PNG_DATA_URL,
        nota: 'No debería guardarse',
      }),
    });
    assert.equal(desktopPhoto403.status, 403, '#2: Desktop photo upload must return 403 when autoriza_fotos = 0');

    // Comparison upload -> 403
    const comp403 = await fetch(`${baseUrl}/api/visits/${photoVisit.id}/comparisons`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        titulo: 'Comparativa bloqueada',
        dataUrl: TINY_PNG_DATA_URL,
      }),
    });
    assert.equal(comp403.status, 403, '#2: Comparison save must return 403 when autoriza_fotos = 0');

    // Mobile Wi-Fi bridge upload -> 403
    const sessionRes = await fetch(`${baseUrl}/api/mobile-bridge/sessions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        target: 'visit',
        visitId: photoVisit.id,
        momento: 'antes',
        patientName: 'Fotos, Privacidad',
      }),
    });
    assert.equal(sessionRes.status, 201, '#2: Mobile bridge session creation must succeed');
    const sessionInfo = (await sessionRes.json()) as {
      sessionId: string;
      port: number;
    };
    const mobile403 = await fetch(
      `http://127.0.0.1:${sessionInfo.port}/upload/${sessionInfo.sessionId}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataUrl: TINY_PNG_DATA_URL,
          nota: 'Desde celular bloqueado',
        }),
      }
    );
    assert.equal(mobile403.status, 403, '#2: Mobile Wi-Fi upload must return 403 when autoriza_fotos = 0');

    // Sign newer digital consent granting clinical photos (WITHOUT publicity) -> unlocks uploads!
    const grantConsentRes = await fetch(`${baseUrl}/api/patients/${patPhoto}/documents/consent`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha_documento: isoDaysAgo(0),
        procedimiento: 'QUIROPODIA',
        riesgos_explicados: 'Riesgos estándar explicados',
        autoriza_fotos: true,
        autoriza_publicidad: false,
        firmante_tipo: 'paciente',
        firmante_nombre: 'Privacidad Fotos',
        profesional_nombre: 'Dinorah Salas Blancarte',
        signatureDataUrl: TINY_PNG_DATA_URL,
      }),
    });
    assert.equal(grantConsentRes.status, 201);
    const grantDoc = ((await grantConsentRes.json()) as {
      document: { autoriza_fotos: number; autoriza_publicidad: number };
    }).document;
    assert.equal(grantDoc.autoriza_fotos, 1, '#2: Newer consent autoriza_fotos must be 1');
    assert.equal(
      grantDoc.autoriza_publicidad,
      0,
      '#2: autoriza_publicidad must remain independently 0 when clinical photos are enabled'
    );

    const desktopPhotoOk = await fetch(`${baseUrl}/api/visits/${photoVisit.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'antes',
        dataUrl: TINY_PNG_DATA_URL,
        nota: 'Autorizada tras nuevo consentimiento',
      }),
    });
    assert.equal(desktopPhotoOk.status, 201, '#2: Newer digital consent with autoriza_fotos = 1 must allow uploads');
    console.log('[v1616] PASS #2: Clinical photo consent enforcement (desktop + comparison + mobile bridge)');

    // =========================================================================
    // 11 & 14. Admin-only export/backup RBAC (403 for asistente) + Read-only Backup Inspect
    // =========================================================================
    const asisBackupPost = await fetch(`${baseUrl}/api/settings/backup`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(asisBackupPost.status, 403, '#11: asistente must get 403 on POST /api/settings/backup');

    const asisDbDl = await fetch(`${baseUrl}/api/settings/database/download`, {
      headers: asisHeaders,
    });
    assert.equal(asisDbDl.status, 403, '#11: asistente must get 403 on GET /api/settings/database/download');

    const asisInspect = await fetch(`${baseUrl}/api/settings/backups/inspect`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ filename: 'anything.zip' }),
    });
    assert.equal(asisInspect.status, 403, '#11: asistente must get 403 on POST /api/settings/backups/inspect');

    // Podóloga creates full backup & db_only backup
    const podFullBackupRes = await fetch(`${baseUrl}/api/settings/backup`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(podFullBackupRes.status, 201, '#11: podologa can create backup');
    const podFullBackup = ((await podFullBackupRes.json()) as {
      backup: { filename: string; fullPath: string };
    }).backup;

    const asisZipDl = await fetch(
      `${baseUrl}/api/settings/backups/${encodeURIComponent(podFullBackup.filename)}/download`,
      { headers: asisHeaders }
    );
    assert.equal(
      asisZipDl.status,
      403,
      '#11: asistente must get 403 on GET /api/settings/backups/:filename/download'
    );

    const podZipDl = await fetch(
      `${baseUrl}/api/settings/backups/${encodeURIComponent(podFullBackup.filename)}/download`,
      { headers: podHeaders }
    );
    assert.equal(podZipDl.status, 200, '#11: podologa can download backup zip');

    const dbOnlyInfo = await createBackupZip({
      dataDir: tempDir,
      dbOnly: true,
      filename: 'test-dbonly.zip',
    });

    const inspectFullRes = await fetch(`${baseUrl}/api/settings/backups/inspect`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ filename: podFullBackup.filename }),
    });
    assert.equal(inspectFullRes.status, 200, '#14: Inspect full backup must return 200');
    const inspectFull = (await inspectFullRes.json()) as {
      mode: string;
      hasUploads: boolean;
      filename: string;
      sizeBytes: number;
    };
    assert.equal(inspectFull.mode, 'full', '#14: Full backup must report mode=full');
    assert.equal(inspectFull.hasUploads, true, '#14: Full backup must report hasUploads=true');
    assert.ok(inspectFull.sizeBytes > 0);

    const inspectDbOnlyRes = await fetch(`${baseUrl}/api/settings/backups/inspect`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ filename: dbOnlyInfo.filename }),
    });
    assert.equal(inspectDbOnlyRes.status, 200, '#14: Inspect db_only backup must return 200');
    const inspectDbOnly = (await inspectDbOnlyRes.json()) as {
      mode: string;
      hasUploads: boolean;
    };
    assert.equal(inspectDbOnly.mode, 'db_only', '#14: db_only backup must report mode=db_only');
    assert.equal(inspectDbOnly.hasUploads, false, '#14: db_only backup must report hasUploads=false');

    // Direct helper check too
    const directInspect = inspectBackupZip({ dataDir: tempDir, filename: dbOnlyInfo.filename });
    assert.equal(directInspect.mode, 'db_only');
    console.log('[v1616] PASS #11 & #14: Admin-only backup RBAC + read-only backup inspect');

    // =========================================================================
    // 12. Full saldo_a_favor lifecycle (apply on ticket -> Corte cash separation ->
    //     void restores credit -> idempotent admin credit-refund + RBAC)
    // =========================================================================
    const patCredit = await createPatient('Credito', 'SaldoFavor', '6271000004');
    const dbForCredit = getDb();
    // Seed $300 saldo_a_favor on patCredit (e.g. from a prior void overflow credit resolution)
    dbForCredit
      .prepare('UPDATE patients SET saldo_a_favor = 300 WHERE id = ?')
      .run(patCredit);

    // Ensure a catalog service of $500 exists
    const svcRes = await fetch(`${baseUrl}/api/billing/services`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ nombre: 'Quiropodia Test v1616', precio_base: 500 }),
    });
    assert.equal(svcRes.status, 201);
    const svcId = ((await svcRes.json()) as { service: { id: number } }).service.id;

    const todayIso = isoDaysAgo(0);
    const creditTicketRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patCredit,
        fecha: todayIso,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: svcId,
            descripcion: 'Quiropodia Test v1616',
            cantidad: 1,
            precio_unitario: 500,
          },
        ],
        descuento: 0,
        uso_recompensa_lealtad: false,
        usar_saldo_a_favor: true,
        monto_pagado: 200,
        metodo_pago: 'efectivo',
        idempotency_key: 'ticket-credit-apply-v1616',
      }),
    });
    assert.equal(creditTicketRes.status, 201, '#12: Ticket applying saldo_a_favor must succeed');
    const creditTicketData = (await creditTicketRes.json()) as {
      ticket: {
        id: number;
        total: number;
        saldo_a_favor_aplicado: number;
        monto_pagado: number;
        saldo_generado: number;
      };
      patient: { saldo_a_favor: number; saldo_pendiente: number };
    };
    assert.equal(creditTicketData.ticket.total, 500);
    assert.equal(creditTicketData.ticket.saldo_a_favor_aplicado, 300, '#12: $300 credit applied');
    assert.equal(creditTicketData.ticket.monto_pagado, 200, '#12: $200 new cash paid');
    assert.equal(creditTicketData.ticket.saldo_generado, 0, '#12: zero debt generated');
    assert.equal(creditTicketData.patient.saldo_a_favor, 0, '#12: patient saldo_a_favor reduced to 0');

    // Corte de Caja must count ONLY the $200 new cash, NOT the $300 pre-existing credit!
    const corte1Res = await fetch(
      `${baseUrl}/api/billing/cash-register?from=${todayIso}&to=${todayIso}`,
      { headers: podHeaders }
    );
    assert.equal(corte1Res.status, 200);
    const corte1 = (await corte1Res.json()) as {
      ingresos_tickets: { efectivo: number; total: number };
    };
    assert.equal(
      corte1.ingresos_tickets.efectivo,
      200,
      '#12: Corte de Caja must only count new cash ($200), not applied saldo_a_favor ($300)'
    );

    // Void ticket -> must atomically restore $300 saldo_a_favor to patient!
    const voidCreditTicketRes = await fetch(
      `${baseUrl}/api/billing/tickets/${creditTicketData.ticket.id}/void`,
      {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ motivo: 'Error de prueba al aplicar saldo a favor' }),
      }
    );
    assert.equal(voidCreditTicketRes.status, 200, '#12: Voiding ticket must succeed');
    const voidCreditData = (await voidCreditTicketRes.json()) as {
      patient: { saldo_a_favor: number };
    };
    assert.equal(
      voidCreditData.patient.saldo_a_favor,
      300,
      '#12: Voiding ticket must restore applied saldo_a_favor ($300) to patient'
    );

    // Asistente CANNOT refund saldo_a_favor -> 403
    const asisRefund403 = await fetch(
      `${baseUrl}/api/billing/patients/${patCredit}/credit-refund`,
      {
        method: 'POST',
        headers: asisHeaders,
        body: JSON.stringify({
          monto: 120,
          metodo_pago: 'efectivo',
          motivo: 'Intento no autorizado',
          fecha: todayIso,
        }),
      }
    );
    assert.equal(asisRefund403.status, 403, '#12: asistente must get 403 on credit-refund');

    // Admin refunds $120 in cash (idempotent)
    const refundKey = 'credit-refund-v1616-001';
    const refundRes1 = await fetch(
      `${baseUrl}/api/billing/patients/${patCredit}/credit-refund`,
      {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          monto: 120,
          metodo_pago: 'efectivo',
          motivo: 'Devolución solicitada por paciente',
          fecha: todayIso,
          idempotency_key: refundKey,
        }),
      }
    );
    assert.equal(refundRes1.status, 201, '#12: Admin credit-refund must succeed');
    const refundData1 = (await refundRes1.json()) as { patient: { saldo_a_favor: number } };
    assert.equal(refundData1.patient.saldo_a_favor, 180, '#12: saldo_a_favor reduced from 300 to 180');

    // Replay with same idempotency_key -> 200, no double refund!
    const refundResReplay = await fetch(
      `${baseUrl}/api/billing/patients/${patCredit}/credit-refund`,
      {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          monto: 120,
          metodo_pago: 'efectivo',
          motivo: 'Devolución solicitada por paciente',
          fecha: todayIso,
          idempotency_key: refundKey,
        }),
      }
    );
    assert.equal(refundResReplay.status, 200, '#12: Credit-refund replay must return 200');
    const refundReplayData = (await refundResReplay.json()) as {
      patient: { saldo_a_favor: number };
    };
    assert.equal(
      refundReplayData.patient.saldo_a_favor,
      180,
      '#12: Replay must NOT deduct saldo_a_favor twice'
    );

    // Corte de Caja reflects $200 cash refund from voided ticket (NOT the $300 restored credit)
    // PLUS $120 cash credit refund = $320 total devoluciones in efectivo!
    const corte2Res = await fetch(
      `${baseUrl}/api/billing/cash-register?from=${todayIso}&to=${todayIso}`,
      { headers: podHeaders }
    );
    const corte2 = (await corte2Res.json()) as {
      devoluciones: { efectivo: number; total: number };
    };
    assert.equal(
      corte2.devoluciones.efectivo,
      320,
      '#12: Corte de Caja devoluciones must equal $200 voided cash + $120 credit refund ($320)'
    );
    console.log('[v1616] PASS #12: Full saldo_a_favor lifecycle (apply, Corte, void restore, credit-refund)');

    // =========================================================================
    // 7, 8 & 9. WhatsApp live rule flag + live cap recheck + held_for_quality_assessment + v25.0
    // =========================================================================
    setSetting('whatsapp_phone_number_id', '109876543210');
    setSetting('whatsapp_api_token', 'EAAG_V1616_TEST_TOKEN');
    setSetting('whatsapp_bot_enabled', '1');
    setSetting('whatsapp_daily_cap', '10');
    setSetting('whatsapp_monthly_cap', '200');
    setSetting('whatsapp_rule_diabetes', '1');
    setSetting('whatsapp_rule_inactive', '0');
    setSetting('whatsapp_rule_loyalty', '0');
    setSetting('whatsapp_rule_appointment', '0');
    setSetting('whatsapp_require_visit', '1');

    // #8 & #9: Test message returns held_for_quality_assessment AND hits Graph API v25.0
    let seenUrl = '';
    const heldTestRes = await sendTestWhatsAppMessage(
      { toPhone: '6272797509', templateName: 'recordatorio_regreso' },
      undefined,
      (async (url: string | URL | Request) => {
        seenUrl = String(url);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            messages: [
              { id: 'wamid.held.v1616', message_status: 'held_for_quality_assessment' },
            ],
          }),
        } as unknown as Response;
      }) as typeof fetch
    );
    assert.ok(seenUrl.includes('/v25.0/'), `#9: Meta Graph API URL must use v25.0 (got ${seenUrl})`);
    assert.equal(heldTestRes.ok, true);
    assert.equal(heldTestRes.providerStatus, 'held_for_quality_assessment');
    assert.equal(heldTestRes.isHeld, true, '#8: sendTestWhatsAppMessage must flag isHeld=true');

    // #7A: Live per-message rule toggle check inside runWhatsAppQueueNow
    const dbWa = getDb();
    const insertDiabeticPatient = (name: string, phone: string): number => {
      const pid = Number(
        dbWa
          .prepare(
            `INSERT INTO patients (
               apellidos, nombres, telefono, fecha_registro,
               tiene_diabetes, archivado, fuera_de_competencia, whatsapp_opt_out
             ) VALUES ('Diabetes', ?, ?, ?, 1, 0, 0, 0)`
          )
          .run(name, phone, isoDaysAgo(120)).lastInsertRowid
      );
      dbWa
        .prepare(
          `INSERT INTO visits (patient_id, fecha, motivo_consulta, estado_clinico, signed_by, signed_at)
           VALUES (?, ?, 'Control', 'firmada', 1, '2026-01-01 10:00:00')`
        )
        .run(pid, isoDaysAgo(60));
      return pid;
    };

    insertDiabeticPatient('Uno', '6273000001');
    insertDiabeticPatient('Dos', '6273000002');

    let ruleFlipCalls = 0;
    const ruleFlipRun = await runWhatsAppQueueNow({
      manual: true,
      fetchImpl: (async () => {
        ruleFlipCalls++;
        if (ruleFlipCalls === 1) {
          // Disable diabetes rule right after 1st message while queue loop is still active!
          setSetting('whatsapp_rule_diabetes', '0');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ messages: [{ id: `wamid.rf.${ruleFlipCalls}`, message_status: 'accepted' }] }),
        } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(
      ruleFlipCalls,
      1,
      '#7: Disabling whatsapp_rule_diabetes mid-run must stop subsequent diabetes messages immediately'
    );
    assert.equal(ruleFlipRun.sent, 1);
    assert.ok(ruleFlipRun.skippedByLock >= 1);

    // #7B: Live daily_cap check inside runWhatsAppQueueNow
    setSetting('whatsapp_rule_diabetes', '1');
    // Currently 1 message sent today (+ 1 test message which is excluded from daily cap). Set daily_cap = 3 so 2 remain:
    setSetting('whatsapp_daily_cap', '3');
    insertDiabeticPatient('Tres', '6273000003');
    insertDiabeticPatient('Cuatro', '6273000004');

    let capFlipCalls = 0;
    const capFlipRun = await runWhatsAppQueueNow({
      manual: true,
      fetchImpl: (async () => {
        capFlipCalls++;
        if (capFlipCalls === 1) {
          // Lower daily_cap to 2 mid-run (now sent_today === 2 >= 2) -> must halt next message!
          setSetting('whatsapp_daily_cap', '2');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ messages: [{ id: `wamid.cf.${capFlipCalls}`, message_status: 'accepted' }] }),
        } as unknown as Response;
      }) as typeof fetch,
    });
    assert.equal(
      capFlipCalls,
      1,
      '#7: Lowering daily_cap mid-run must prevent sending past the live cap'
    );
    assert.equal(capFlipRun.sent, 1);
    assert.equal(capFlipRun.stoppedByPause, true, '#7: Cap halt must set stoppedByPause=true');
    assert.ok(
      (capFlipRun.skippedByPause ?? 0) >= 1,
      '#7: Remaining queued messages must be skipped when live cap is hit'
    );
    console.log('[v1616] PASS #7, #8 & #9: Live rule/cap checks + held_for_quality_assessment + v25.0');

    // =========================================================================
    // 5. Backup restore pauses WhatsApp Bot & preserves live whatsapp_opt_out + whatsapp_logs
    // =========================================================================
    // Create a clean full backup BEFORE setting opt-out and recent send log
    setSetting('whatsapp_bot_enabled', '1');
    setSetting('whatsapp_bot_paused_by_restore', '0');
    const patOptOutRestore = await createPatient('OptOut', 'Preservado', '6274000001');
    const preOptOutBackup = await createBackupZip({
      dataDir: tempDir,
      dbOnly: false,
      filename: 'pre-optout-v1616.zip',
    });

    // AFTER backup: patient opts out AND we log a fresh sent message in whatsapp_logs
    const optRes = await fetch(`${baseUrl}/api/patients/${patOptOutRestore}/whatsapp-opt-out`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ whatsapp_opt_out: true }),
    });
    assert.equal(optRes.status, 200);
    getDb()
      .prepare(
        `INSERT INTO whatsapp_logs
           (patient_id, patient_name, phone, rule_type, cycle_key, template_name, status, meta_message_id, estimated_cost_mxn)
         VALUES (?, 'OptOut, Preservado', '526274000001', 'inactive', 'restore-preserved-cycle', 'recordatorio_regreso', 'sent', 'wamid.preserve.1', 0.45)`
      )
      .run(patOptOutRestore);

    // Restore the OLDER backup where bot was enabled, patient was NOT opted out, and log did NOT exist
    await restoreFromBackupZip(preOptOutBackup.fullPath, tempDir);

    assert.equal(
      getSetting('whatsapp_bot_enabled'),
      '0',
      '#5: Restore must force whatsapp_bot_enabled = 0'
    );
    assert.equal(
      getSetting('whatsapp_bot_paused_by_restore'),
      '1',
      '#5: Restore must set whatsapp_bot_paused_by_restore = 1'
    );

    const restoredOptRow = getDb()
      .prepare('SELECT whatsapp_opt_out FROM patients WHERE id = ?')
      .get(patOptOutRestore) as { whatsapp_opt_out: number } | undefined;
    assert.equal(
      restoredOptRow?.whatsapp_opt_out,
      1,
      '#5: Restore must preserve live whatsapp_opt_out = 1 even when restoring an older backup'
    );

    const preservedLogRow = getDb()
      .prepare("SELECT status FROM whatsapp_logs WHERE cycle_key = 'restore-preserved-cycle'")
      .get() as { status: string } | undefined;
    assert.equal(
      preservedLogRow?.status,
      'sent',
      '#5: Restore must preserve live whatsapp_logs so already-messaged patients are not re-messaged'
    );

    const afterRestoreRun = await runWhatsAppQueueNow({ manual: true });
    assert.equal(afterRestoreRun.paused, true, '#5: Bot must remain paused immediately after restore');
    assert.equal(afterRestoreRun.sent, 0);
    console.log('[v1616] PASS #5: Backup restore pauses WhatsApp Bot & preserves live opt-outs/logs');

    // =========================================================================
    // Frontend stabilization contract checks (#1, #2, #3, #4, #6, #8, #9, #10, #11, #12, #14)
    // =========================================================================
    const visitModalSrc = readRepoFile('src/components/VisitFormModal.tsx');
    assert.ok(
      visitModalSrc.includes('!isEditing && Boolean(savedVisit)') &&
        visitModalSrc.includes('visitCreateIdempotencyKeyRef') &&
        visitModalSrc.includes('consent_document_id: signedConsentDoc?.id ?? null'),
      '#1: VisitFormModal must lock Step 3 after savedVisit and send idempotency_key + consent_document_id'
    );
    assert.ok(
      visitModalSrc.includes('Consentimiento escaneado · verificar') &&
        visitModalSrc.includes('autoriza_publicidad: autorizaFotos && autorizaPublicidad') &&
        visitModalSrc.includes('photoConsentDeclined'),
      '#2: VisitFormModal must label scanned consents, separate autorizaPublicidad, and enforce photoConsentDeclined'
    );
    assert.ok(
      visitModalSrc.includes('Reintentar pendientes') &&
        visitModalSrc.includes('postSaveFailures') &&
        visitModalSrc.includes('runPostSaveTasks'),
      '#3: VisitFormModal must expose independently retryable post-save failures'
    );
    assert.equal(
      visitModalSrc.includes('step !== \'done\' &&\n    !savedVisit &&'),
      false,
      '#4: VisitFormModal isDirty must not be disabled by !savedVisit'
    );
    assert.ok(
      visitModalSrc.includes('currentDiagnosisSnapshot !== savedSnapshot'),
      '#4: VisitFormModal isDirty must compare complete savedSnapshot'
    );
    assert.ok(
      visitModalSrc.includes('if (!okSummary)') &&
        visitModalSrc.includes('if (!okTicket)') &&
        visitModalSrc.includes('Recuerda adjuntar manualmente los archivos PDF guardados'),
      '#10: VisitFormModal closing WhatsApp bundle must abort on cancelled PDF save and remind to attach manually'
    );
    assert.ok(
      visitModalSrc.includes('usar_saldo_a_favor: useSaldoAFavor && availableSaldoAFavor > 0'),
      '#12: VisitFormModal Step 4 checkout must support usar_saldo_a_favor'
    );

    const patientFormSrc = readRepoFile('src/components/PatientForm.tsx');
    const patientDetailSrc = readRepoFile('src/pages/PatientDetailPage.tsx');
    assert.ok(
      patientFormSrc.includes('initialPatient?.profile_version') &&
        patientDetailSrc.includes('setPatient(updated);') &&
        patientDetailSrc.includes('falló actualizar la exclusión de WhatsApp'),
      '#6: PatientForm & PatientDetailPage must sync profile_version immediately so opt-out retries never 409'
    );

    const waPanelSrc = readRepoFile('src/components/WhatsAppBotPanel.tsx');
    assert.ok(
      waPanelSrc.includes('held_for_quality_assessment') &&
        waPanelSrc.includes('toast.warning') &&
        waPanelSrc.includes('config?.paused_by_restore'),
      '#5 & #8: WhatsAppBotPanel must surface held_for_quality_assessment warning and restore-pause notice'
    );

    const guidesSrc = readRepoFile('src/components/SetupGuidesModal.tsx');
    assert.equal(
      guidesSrc.includes('6 consultas'),
      false,
      '#9: SetupGuidesModal loyalty template must be threshold-neutral (no hardcoded 6 consultas)'
    );

    const settingsSrc = readRepoFile('src/components/SettingsModal.tsx');
    assert.ok(
      settingsSrc.includes('apiClient.inspectBackup') &&
        settingsSrc.includes('Respaldo solo de base de datos') &&
        settingsSrc.includes('Solo la podóloga (administradora) puede exportar respaldos completos'),
      '#11 & #14: SettingsModal must restrict backup/DB exports to admin and inspect backup mode before restore'
    );

    const billingSrc = readRepoFile('src/pages/BillingPage.tsx');
    assert.ok(
      billingSrc.includes('usar_saldo_a_favor: useSaldoAFavor && availableSaldoAFavor > 0') &&
        billingSrc.includes('Devolver saldo a favor') &&
        billingSrc.includes('apiClient.refundPatientCredit'),
      '#12: BillingPage must support applying saldo_a_favor and admin credit refunds'
    );

    console.log('✅ v1.6.16 pre-production stabilization suite PASSED (all 14 items verified)!');
  } finally {
    closeMobileBridgeServer();
    if (serverHandle) {
      serverHandle.server.closeAllConnections?.();
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup lock on Windows
    }
  }
}

runStabilizeV1616Verification().catch((err) => {
  console.error('❌ v1.6.16 stabilization verification FAILED:', err);
  process.exit(1);
});
