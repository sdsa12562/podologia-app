import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startEmbeddedServer, type StartedServer } from '../app';
import { closeDb, getDb, initDb, setSetting } from '../db';
import {
  computeWhatsAppQueue,
  runWhatsAppQueueNow,
  sendTestWhatsAppMessage,
} from '../services/whatsappBot';

function isoDaysAgo(days: number, ref = new Date()): string {
  const dt = new Date(ref);
  dt.setDate(dt.getDate() - days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

async function runWhatsAppV167Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v167-'));
  let serverHandle: StartedServer | null = null;

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
    });
    assert.strictEqual(loginRes.status, 200);
    const { token: podToken } = (await loginRes.json()) as { token: string };
    const podHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${podToken}`,
    };

    const db = getDb();

    // Configure credentials & wide caps for tests
    setSetting('whatsapp_phone_number_id', '109876543210');
    setSetting('whatsapp_api_token', 'EAAG_V167_TEST_TOKEN');
    setSetting('whatsapp_daily_cap', '50');
    setSetting('whatsapp_monthly_cap', '500');
    setSetting('whatsapp_rule_appointment', '1');
    setSetting('whatsapp_rule_diabetes', '1');
    setSetting('whatsapp_rule_loyalty', '1');
    setSetting('whatsapp_rule_inactive', '1');
    setSetting('whatsapp_inactive_scope', 'all_1y');
    setSetting('whatsapp_require_visit', '1');

    const insertPatient = (
      apellidos: string,
      nombres: string,
      telefono: string,
      opts: { tiene_diabetes?: number; vip_manual?: number; recompensa?: number } = {}
    ): number => {
      return Number(
        db
          .prepare(
            `INSERT INTO patients (
               apellidos, nombres, telefono, fecha_registro,
               tiene_diabetes, es_vip, vip_manual, recompensa_disponible,
               archivado, fuera_de_competencia, whatsapp_opt_out
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0)`
          )
          .run(
            apellidos,
            nombres,
            telefono,
            isoDaysAgo(200),
            opts.tiene_diabetes ?? 0,
            opts.vip_manual ?? 0,
            opts.vip_manual ?? 0,
            opts.recompensa ?? 0
          ).lastInsertRowid
      );
    };

    const insertVisit = (patientId: number, fecha: string): void => {
      db.prepare(
        `INSERT INTO visits (patient_id, fecha, motivo_consulta, estado_clinico, signed_by, signed_at)
         VALUES (?, ?, 'Control podológico', 'firmada', 1, '2026-01-01 10:00:00')`
      ).run(patientId, fecha);
    };

    const insertAppt = (patientId: number, fechaHora: string): number => {
      return Number(
        db
          .prepare(
            `INSERT INTO appointments (patient_id, fecha_hora, motivo, estado, origen)
             VALUES (?, ?, 'Consulta', 'programada', 'manual')`
          )
          .run(patientId, fechaHora).lastInsertRowid
      );
    };

    // =========================================================================
    // W04: Global bot pause enforced on bulk runs (409), while test send still works
    // =========================================================================
    setSetting('whatsapp_bot_enabled', '0');
    const pPause = insertPatient('Pausa', 'Alicia', '6272000001', { tiene_diabetes: 1 });
    insertVisit(pPause, isoDaysAgo(60));

    let pauseMockCalls = 0;
    const pauseMockFetch = (async () => {
      pauseMockCalls++;
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: 'wamid.test_while_paused', message_status: 'accepted' }] }),
      } as unknown as Response;
    }) as typeof fetch;

    const pausedRun = await runWhatsAppQueueNow({ manual: true, fetchImpl: pauseMockFetch });
    assert.strictEqual(pausedRun.paused, true, 'W04: runWhatsAppQueueNow must flag paused when enabled=false');
    assert.strictEqual(pausedRun.sent, 0);
    assert.strictEqual(pauseMockCalls, 0, 'W04: Zero Meta API calls allowed when bot is paused');

    const runNowHttp = await fetch(`${baseUrl}/api/whatsapp-bot/run-now`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({}),
    });
    assert.strictEqual(runNowHttp.status, 409, 'W04: POST /api/whatsapp-bot/run-now must return 409 when paused');

    const sendNowHttp = await fetch(`${baseUrl}/api/whatsapp-bot/send-now`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({}),
    });
    assert.strictEqual(sendNowHttp.status, 409, 'W04: POST /api/whatsapp-bot/send-now must also return 409 when paused');

    // Single-number test message MUST still work while bot is paused
    const testWhilePaused = await sendTestWhatsAppMessage(
      { toPhone: '6272797509', templateName: 'recordatorio_regreso' },
      undefined,
      pauseMockFetch
    );
    assert.strictEqual(testWhilePaused.ok, true, 'W04: sendTestWhatsAppMessage must remain allowed while paused');
    assert.strictEqual(pauseMockCalls, 1);
    console.log('[verify-v167] PASS W04: Global bot pause enforced (409) while test send stays allowed.');

    // Archive pPause so it doesn't interfere with subsequent queue assertions
    db.prepare('UPDATE patients SET archivado = 1 WHERE id = ?').run(pPause);

    // =========================================================================
    // W05: Require explicit typed boolean on POST /api/patients/:id/whatsapp-opt-out
    // =========================================================================
    const pOpt = insertPatient('Consentimiento', 'Bruno', '6272000002');

    const optOmitted = await fetch(`${baseUrl}/api/patients/${pOpt}/whatsapp-opt-out`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({}),
    });
    assert.strictEqual(optOmitted.status, 400, 'W05: Omitted whatsapp_opt_out must return 400 (never toggle)');

    const optStringTrue = await fetch(`${baseUrl}/api/patients/${pOpt}/whatsapp-opt-out`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ whatsapp_opt_out: 'true' }),
    });
    assert.strictEqual(optStringTrue.status, 400, 'W05: String "true" must return 400');

    const optNumber = await fetch(`${baseUrl}/api/patients/${pOpt}/whatsapp-opt-out`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ whatsapp_opt_out: 1 }),
    });
    assert.strictEqual(optNumber.status, 400, 'W05: Numeric 1 must return 400');

    // Calling { whatsapp_opt_out: true } twice must idempotently leave whatsapp_opt_out === 1
    const optTrue1 = await fetch(`${baseUrl}/api/patients/${pOpt}/whatsapp-opt-out`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ whatsapp_opt_out: true }),
    });
    assert.strictEqual(optTrue1.status, 200);
    const optTrue2 = await fetch(`${baseUrl}/api/patients/${pOpt}/whatsapp-opt-out`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ whatsapp_opt_out: true }),
    });
    assert.strictEqual(optTrue2.status, 200);
    const optTrue2Json = (await optTrue2.json()) as { patient: { whatsapp_opt_out: number } };
    assert.strictEqual(optTrue2Json.patient.whatsapp_opt_out, 1, 'W05: Calling true twice must idempotently keep opt-out = 1');

    const optFalse = await fetch(`${baseUrl}/api/patients/${pOpt}/whatsapp-opt-out`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ whatsapp_opt_out: false }),
    });
    assert.strictEqual(optFalse.status, 200);
    assert.strictEqual(((await optFalse.json()) as { patient: { whatsapp_opt_out: number } }).patient.whatsapp_opt_out, 0);
    db.prepare('UPDATE patients SET archivado = 1 WHERE id = ?').run(pOpt);
    console.log('[verify-v167] PASS W05: Strict typed boolean & idempotency on whatsapp-opt-out verified.');

    // Enable bot for W01, W02, W03, W06 queue dispatch tests
    setSetting('whatsapp_bot_enabled', '1');

    // =========================================================================
    // W01: Live pre-send recheck of phone number & appointment cancellation mid-flight
    // =========================================================================
    const nowW01 = new Date('2026-11-10T11:00:00');
    // Scenario A: Phone number changed mid-flight while 1st send is in-flight
    const pPhone1 = insertPatient('AaaPrimero', 'Carlos', '6273000001', { tiene_diabetes: 1 });
    const pPhone2 = insertPatient('BbbSegundo', 'Diana', '6273000002', { tiene_diabetes: 1 });
    insertVisit(pPhone1, isoDaysAgo(60, nowW01));
    insertVisit(pPhone2, isoDaysAgo(60, nowW01));

    const sentPhonesA: string[] = [];
    const midFlightPhoneFetch = (async (_url: unknown, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body || '{}')) as { to: string };
      sentPhonesA.push(parsed.to);
      if (sentPhonesA.length === 1) {
        // While 1st send is in-flight, update patient #2's phone number in SQLite!
        db.prepare('UPDATE patients SET telefono = ? WHERE id = ?').run('6279999999', pPhone2);
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: `wamid.w01a_${sentPhonesA.length}`, message_status: 'accepted' }] }),
      } as unknown as Response;
    }) as typeof fetch;

    const runW01A = await runWhatsAppQueueNow({ manual: true, now: nowW01, fetchImpl: midFlightPhoneFetch });
    assert.strictEqual(runW01A.sent, 1, 'W01A: Only patient #1 should be sent when patient #2 phone changed mid-flight');
    assert.strictEqual(runW01A.skippedByLock, 1, 'W01A: Patient #2 must be skipped by live pre-send phone recheck');
    assert.deepStrictEqual(sentPhonesA, ['526273000001'], 'W01A: Obsolete phone number 526273000002 must NEVER be called');

    db.prepare('UPDATE patients SET archivado = 1 WHERE id IN (?, ?)').run(pPhone1, pPhone2);

    // Scenario B: Appointment #2 cancelled mid-flight while Appointment #1 send is in-flight
    const pAppt1 = insertPatient('CitaUno', 'Eva', '6273000011');
    const pAppt2 = insertPatient('CitaDos', 'Fabián', '6273000012');
    insertVisit(pAppt1, isoDaysAgo(10, nowW01));
    insertVisit(pAppt2, isoDaysAgo(10, nowW01));
    const appt1Id = insertAppt(pAppt1, '2026-11-11T09:00');
    const appt2Id = insertAppt(pAppt2, '2026-11-11T10:00');
    assert.ok(appt1Id > 0 && appt2Id > 0);

    const sentPhonesB: string[] = [];
    const midFlightCancelFetch = (async (_url: unknown, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body || '{}')) as { to: string };
      sentPhonesB.push(parsed.to);
      if (sentPhonesB.length === 1) {
        // Cancel patient #2's appointment while #1 is in-flight!
        db.prepare("UPDATE appointments SET estado = 'cancelo' WHERE id = ?").run(appt2Id);
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: `wamid.w01b_${sentPhonesB.length}`, message_status: 'accepted' }] }),
      } as unknown as Response;
    }) as typeof fetch;

    const runW01B = await runWhatsAppQueueNow({ manual: true, now: nowW01, fetchImpl: midFlightCancelFetch });
    assert.strictEqual(runW01B.sent, 1, 'W01B: Only appt #1 should be sent when appt #2 is cancelled mid-flight');
    assert.strictEqual(runW01B.skippedByLock, 1, 'W01B: Cancelled appt #2 must be skipped by live recheck');
    assert.deepStrictEqual(sentPhonesB, ['526273000011']);

    db.prepare('UPDATE patients SET archivado = 1 WHERE id IN (?, ?)').run(pAppt1, pAppt2);
    console.log('[verify-v167] PASS W01: Live pre-send recheck skips mid-flight phone changes & cancelled appointments.');

    // =========================================================================
    // W02: Slot-aware cycle_key (`appt:<id>:<fecha_hora>`) allows rescheduled appointment reminder
    // =========================================================================
    const pResched = insertPatient('Reagendada', 'Gloria', '6274000001');
    insertVisit(pResched, '2026-12-01');
    const reschedApptId = insertAppt(pResched, '2026-12-25T10:00');

    const dec24 = new Date('2026-12-24T11:00:00');
    const qDec24 = computeWhatsAppQueue(dec24).queue.filter((q) => q.patient_id === pResched);
    assert.strictEqual(qDec24.length, 1);
    assert.strictEqual(qDec24[0].cycle_key, `appt:${reschedApptId}:2026-12-25T10:00`);

    const okMockFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: `wamid.ok_${Date.now()}`, message_status: 'accepted' }] }),
    })) as unknown as typeof fetch;

    const sentDec24 = await runWhatsAppQueueNow({ manual: true, now: dec24, fetchImpl: okMockFetch });
    assert.strictEqual(sentDec24.sent, 1);

    // Replaying unchanged Dec 25 slot stays blocked!
    const replayDec24 = computeWhatsAppQueue(dec24).queue.filter((q) => q.patient_id === pResched);
    assert.strictEqual(replayDec24.length, 0, 'W02: Unchanged appointment slot must stay blocked after send');

    // Reschedule SAME appointment row (#reschedApptId) from Dec 25 -> Jan 6, 2027
    db.prepare('UPDATE appointments SET fecha_hora = ? WHERE id = ?').run('2027-01-06T11:30', reschedApptId);

    const jan5 = new Date('2027-01-05T11:00:00');
    const qJan5 = computeWhatsAppQueue(jan5).queue.filter((q) => q.patient_id === pResched);
    assert.strictEqual(qJan5.length, 1, 'W02: Rescheduled appointment must re-queue for new date');
    assert.strictEqual(qJan5[0].cycle_key, `appt:${reschedApptId}:2027-01-06T11:30`);
    db.prepare('UPDATE patients SET archivado = 1 WHERE id = ?').run(pResched);
    console.log('[verify-v167] PASS W02: Slot-aware appointment cycle_key verified across rescheduling.');

    // =========================================================================
    // W03: Saturday lookahead for Monday appointments when allow_sundays = false
    // =========================================================================
    setSetting('whatsapp_allow_sundays', '0');
    const pMonday = insertPatient('Lunes', 'Héctor', '6275000001');
    insertVisit(pMonday, '2026-12-10');
    // 2026-12-26 is Saturday; 2026-12-28 is Monday
    const mondayApptId = insertAppt(pMonday, '2026-12-28T09:30');
    const satNow = new Date('2026-12-26T11:00:00');
    assert.strictEqual(satNow.getDay(), 6, 'Test sanity check: 2026-12-26 must be Saturday');

    const qSat = computeWhatsAppQueue(satNow).queue.filter((q) => q.patient_id === pMonday);
    assert.strictEqual(qSat.length, 1, 'W03: Saturday queue with allow_sundays=false must include Monday appointment');
    assert.ok(!/mañana/i.test(qSat[0].reason), `W03: Monday reminder must NOT say "mañana", got: ${qSat[0].reason}`);
    assert.ok(/lunes/i.test(qSat[0].reason), `W03: Monday reminder reason must mention lunes, got: ${qSat[0].reason}`);
    assert.ok(/lunes/i.test(qSat[0].body_params[1]), `W03: Template date param must mention lunes, got: ${qSat[0].body_params[1]}`);
    assert.strictEqual(qSat[0].cycle_key, `appt:${mondayApptId}:2026-12-28T09:30`);

    // Dispatch on Saturday -> then even if allow_sundays is toggled ON and checked on Sunday, never double-sent!
    const satSend = await runWhatsAppQueueNow({ manual: true, now: satNow, fetchImpl: okMockFetch });
    assert.strictEqual(satSend.sent, 1);

    setSetting('whatsapp_allow_sundays', '1');
    const sunNow = new Date('2026-12-27T11:00:00');
    const qSun = computeWhatsAppQueue(sunNow).queue.filter((q) => q.patient_id === pMonday);
    assert.strictEqual(qSun.length, 0, 'W03: Monday appointment already reminded on Saturday must NOT double-send on Sunday');
    setSetting('whatsapp_allow_sundays', '0');
    db.prepare('UPDATE patients SET archivado = 1 WHERE id = ?').run(pMonday);
    console.log('[verify-v167] PASS W03: Saturday lookahead for Monday appointments & accurate wording verified.');

    // =========================================================================
    // W06: Meta held_for_quality_assessment logged as 'held' & blocks duplicate retries
    // =========================================================================
    const pHeld = insertPatient('Retenido', 'Isabel', '6276000001', { tiene_diabetes: 1 });
    const nowW06 = new Date('2026-11-20T11:00:00');
    insertVisit(pHeld, isoDaysAgo(60, nowW06));

    const heldMockFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        messages: [{ id: 'wamid.held1', message_status: 'held_for_quality_assessment' }],
      }),
    })) as unknown as typeof fetch;

    const runHeld = await runWhatsAppQueueNow({ manual: true, now: nowW06, fetchImpl: heldMockFetch });
    assert.strictEqual(runHeld.sent, 0, 'W06: Held message must NOT increment sent counter');
    assert.strictEqual(runHeld.held, 1, 'W06: Held message must increment held counter');
    assert.strictEqual(runHeld.failed, 0);

    const heldLog = db
      .prepare('SELECT status, provider_status, meta_message_id FROM whatsapp_logs WHERE patient_id = ? ORDER BY id DESC LIMIT 1')
      .get(pHeld) as { status: string; provider_status: string | null; meta_message_id: string | null } | undefined;
    assert.ok(heldLog, 'W06: Held log row must exist');
    assert.strictEqual(heldLog!.status, 'held');
    assert.strictEqual(heldLog!.provider_status, 'held_for_quality_assessment');
    assert.strictEqual(heldLog!.meta_message_id, 'wamid.held1');

    // Held message MUST block duplicate retry on same cycle AND count toward 1-per-day lock & caps
    const qAfterHeld = computeWhatsAppQueue(nowW06);
    assert.ok(
      !qAfterHeld.queue.some((q) => q.patient_id === pHeld),
      'W06: Held message must block duplicate retry on the same cycle'
    );
    assert.ok(
      qAfterHeld.stats.sent_today >= 1,
      'W06: Held message must count toward daily cap accounting'
    );

    // Even if another rule (loyalty) becomes eligible on the SAME day, 1-per-patient-per-day lock blocks it
    db.prepare('UPDATE patients SET recompensa_disponible = 1 WHERE id = ?').run(pHeld);
    const qSameDayOtherRule = computeWhatsAppQueue(nowW06);
    assert.ok(
      !qSameDayOtherRule.queue.some((q) => q.patient_id === pHeld),
      'W06: Held message must also enforce 1-message-per-patient-per-day lock'
    );
    console.log('[verify-v167] PASS W06: Provider status tracking (held_for_quality_assessment) & retry lock verified.');

    console.log('[verify-v167] ALL 6 WHATSAPP & CONSENT RELIABILITY CHECKS (W01-W06) PASSED.');
  } finally {
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

runWhatsAppV167Verification().catch((err) => {
  console.error('[verify-v167] FAILED:', err);
  process.exit(1);
});
