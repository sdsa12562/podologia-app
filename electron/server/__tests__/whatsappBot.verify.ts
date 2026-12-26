import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startEmbeddedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, getDb, initDb, setSetting } from '../db';
import { closeMobileBridgeServer } from '../routes/mobileBridge';
import {
  computeWhatsAppQueue,
  normalizeWhatsAppPhone,
  runWhatsAppQueueNow,
  sendTestWhatsAppMessage,
} from '../services/whatsappBot';

function isoDaysAgo(daysAgo: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - daysAgo);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

async function runWhatsAppBotVerification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-wa-bot-'));
  console.log(`[wa-verify] Starting WhatsApp Bot v1.1.0 verification in ${tempDir}`);

  let serverHandle: Awaited<ReturnType<typeof startEmbeddedServer>> | null = null;

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

    // 1. Phone normalization sanity checks
    assert.strictEqual(normalizeWhatsAppPhone('627 279 7509'), '526272797509');
    assert.strictEqual(normalizeWhatsAppPhone('+52 627-279-7509'), '526272797509');
    assert.strictEqual(normalizeWhatsAppPhone('12345'), null);
    assert.strictEqual(normalizeWhatsAppPhone('0000000000'), null);
    assert.strictEqual(normalizeWhatsAppPhone(''), null);
    console.log('[wa-verify] PASS: Phone normalization & invalid-phone rejection verified.');

    // 2. Auth: Admin allowed, Asistente strictly blocked (403)
    const podLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
    });
    const { token: podToken } = (await podLogin.json()) as { token: string };
    const podHeaders = { Authorization: `Bearer ${podToken}`, 'Content-Type': 'application/json' };

    const asisLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'asistente', password: 'asistente123' }),
    });
    const { token: asisToken } = (await asisLogin.json()) as { token: string };
    const asisBlocked = await fetch(`${baseUrl}/api/whatsapp-bot/status`, {
      headers: { Authorization: `Bearer ${asisToken}` },
    });
    assert.strictEqual(asisBlocked.status, 403, 'Asistente must be blocked from WhatsApp Bot endpoints');
    console.log('[wa-verify] PASS: Admin-only RBAC guard verified.');

    // 3. Seed comprehensive test cohort to verify ALL rules + ALL safety exclusions
    const db = getDb();
    const insertPatRaw = db.prepare(`
      INSERT INTO patients (
        apellidos, nombres, telefono, fecha_registro,
        tiene_diabetes, es_recurrente, es_vip, vip_manual, recompensa_disponible,
        fuera_de_competencia, archivado, whatsapp_opt_out
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertPat = {
      run: (
        apellidos: string,
        nombres: string,
        telefono: string,
        fecha_registro: string,
        tiene_diabetes: number,
        es_recurrente: number,
        es_vip: number,
        recompensa_disponible: number,
        fuera_de_competencia: number,
        archivado: number,
        whatsapp_opt_out: number
      ) =>
        insertPatRaw.run(
          apellidos,
          nombres,
          telefono,
          fecha_registro,
          tiene_diabetes,
          es_recurrente,
          es_vip,
          es_vip,
          recompensa_disponible,
          fuera_de_competencia,
          archivado,
          whatsapp_opt_out
        ),
    };
    const insertVisit = db.prepare(`
      INSERT INTO visits (patient_id, fecha, motivo_consulta, created_by)
      VALUES (?, ?, 'Control podológico', 1)
    `);
    const insertAppt = db.prepare(`
      INSERT INTO appointments (patient_id, fecha_hora, motivo, estado, origen)
      VALUES (?, ?, 'Consulta', 'programada', 'manual')
    `);

    // A) Eligible VIP inactive (>90 days) -> MUST APPEAR (inactive)
    const pVipInactive = Number(
      insertPat.run('Vargas', 'Elena', '6271110001', isoDaysAgo(200), 0, 0, 1, 0, 0, 0, 0).lastInsertRowid
    );
    insertVisit.run(pVipInactive, isoDaysAgo(105));

    // B) Eligible Diabetes (>45 days) -> MUST APPEAR (diabetes)
    const pDiabetes = Number(
      insertPat.run('Morales', 'Carlos', '6271110002', isoDaysAgo(120), 1, 0, 0, 0, 0, 0, 0).lastInsertRowid
    );
    insertVisit.run(pDiabetes, isoDaysAgo(52));

    // C) Eligible Loyalty 6+1 reward ready -> MUST APPEAR (loyalty)
    const pLoyalty = Number(
      insertPat.run('Reyes', 'Patricia', '6271110003', isoDaysAgo(90), 0, 0, 0, 1, 0, 0, 0).lastInsertRowid
    );
    insertVisit.run(pLoyalty, isoDaysAgo(20));

    // D) Eligible 24h appointment tomorrow -> appears ONLY when rule_appointment = true
    const pTomorrowAppt = Number(
      insertPat.run('Sánchez', 'Lucía', '6271110004', isoDaysAgo(60), 0, 0, 0, 0, 0, 0, 0).lastInsertRowid
    );
    insertVisit.run(pTomorrowAppt, isoDaysAgo(30));
    insertAppt.run(pTomorrowAppt, `${isoDaysAgo(-1)}T11:30:00`);

    // E) EXCLUDED: Archived VIP inactive
    const pArchived = Number(
      insertPat.run('Archivado', 'Pedro', '6271110005', isoDaysAgo(200), 1, 1, 1, 1, 0, 1, 0).lastInsertRowid
    );
    insertVisit.run(pArchived, isoDaysAgo(120));

    // F) EXCLUDED: Out of scope (fuera_de_competencia = 1)
    const pOutScope = Number(
      insertPat.run('Fuera', 'Marta', '6271110006', isoDaysAgo(200), 1, 1, 1, 1, 1, 0, 0).lastInsertRowid
    );
    insertVisit.run(pOutScope, isoDaysAgo(120));

    // G) EXCLUDED: Per-expediente whatsapp_opt_out = 1
    const pOptOut = Number(
      insertPat.run('OptOut', 'Raúl', '6271110007', isoDaysAgo(200), 1, 1, 1, 1, 0, 0, 1).lastInsertRowid
    );
    insertVisit.run(pOptOut, isoDaysAgo(120));

    // H) EXCLUDED: Already has upcoming programada appointment (for inactive/diabetes/loyalty)
    const pHasUpcoming = Number(
      insertPat.run('Agendado', 'Sofía', '6271110008', isoDaysAgo(200), 1, 1, 1, 1, 0, 0, 0).lastInsertRowid
    );
    insertVisit.run(pHasUpcoming, isoDaysAgo(120));
    insertAppt.run(pHasUpcoming, `${isoDaysAgo(-5)}T10:00:00`);

    // I) EXCLUDED: Invalid phone number
    const pBadPhone = Number(
      insertPat.run('SinTel', 'Jorge', '1234', isoDaysAgo(200), 1, 1, 1, 1, 0, 0, 0).lastInsertRowid
    );
    insertVisit.run(pBadPhone, isoDaysAgo(120));

    // J) EXCLUDED when require_visit = true (imported/OCR'd old paper folder with 0 consultations)
    const pZeroVisits = Number(
      insertPat.run('Importado', 'Rosa', '6271110009', isoDaysAgo(200), 1, 1, 1, 1, 0, 0, 0).lastInsertRowid
    );

    // K) Non-VIP non-recurrent inactive patient (120d ago) -> excluded in 'vip_recurrent', included in 'all_1y'
    const pRegularInactive = Number(
      insertPat.run('Normal', 'Luis', '6271110010', isoDaysAgo(200), 0, 0, 0, 0, 0, 0, 0).lastInsertRowid
    );
    insertVisit.run(pRegularInactive, isoDaysAgo(120));

    // 4. Verify default safe filtering (bot paused, require_visit=true, vip_recurrent, rule_appointment=false)
    const statusRes = await fetch(`${baseUrl}/api/whatsapp-bot/status`, { headers: podHeaders });
    assert.strictEqual(statusRes.status, 200);
    const statusData = (await statusRes.json()) as {
      config: { enabled: boolean; require_visit: boolean; rule_appointment: boolean };
      queue: { patient_id: number; rule_type: string; cycle_key: string; will_send_today: boolean }[];
    };
    assert.strictEqual(statusData.config.enabled, false, 'Bot must be PAUSED by default');
    assert.strictEqual(statusData.config.require_visit, true, 'require_visit must be ON by default');
    assert.strictEqual(statusData.config.rule_appointment, false, '24h appt rule must be OFF by default');

    const queuedIds = new Set(statusData.queue.map((q) => q.patient_id));
    assert.ok(queuedIds.has(pVipInactive), 'VIP inactive must be queued');
    assert.ok(queuedIds.has(pDiabetes), 'Diabetes +45d must be queued');
    assert.ok(queuedIds.has(pLoyalty), 'Loyalty 6+1 must be queued');
    assert.ok(!queuedIds.has(pTomorrowAppt), '24h appointment must NOT be queued while rule_appointment=false');
    assert.ok(!queuedIds.has(pArchived), 'Archived patient must be excluded');
    assert.ok(!queuedIds.has(pOutScope), 'Out-of-scope patient must be excluded');
    assert.ok(!queuedIds.has(pOptOut), 'whatsapp_opt_out patient must be excluded');
    assert.ok(!queuedIds.has(pHasUpcoming), 'Patient with upcoming appointment must be excluded');
    assert.ok(!queuedIds.has(pBadPhone), 'Invalid phone must be excluded');
    assert.ok(!queuedIds.has(pZeroVisits), 'Imported 0-visit patient must be excluded by require_visit');
    assert.ok(!queuedIds.has(pRegularInactive), 'Regular inactive excluded when scope=vip_recurrent');
    console.log('[wa-verify] PASS: All candidate rules and safety exclusions verified.');

    // 5. Switch scope to all_1y + enable rule_appointment + set daily_cap = 2 -> verify cap enforcement!
    const cfgRes = await fetch(`${baseUrl}/api/whatsapp-bot/config`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        phone_number_id: '109876543210',
        api_token: 'EAAG_SECRET_META_TOKEN_TEST_98765',
        inactive_scope: 'all_1y',
        rule_appointment: true,
        daily_cap: 2,
        monthly_cap: 50,
      }),
    });
    assert.strictEqual(cfgRes.status, 200);
    const cfgData = (await cfgRes.json()) as {
      config: { has_api_token: boolean; daily_cap: number };
      stats: { queued_eligible_total: number; queued_for_today: number };
      queue: {
        patient_id: number;
        patient_name: string;
        phone_e164: string;
        rule_type: string;
        cycle_key: string;
        template_name: string;
        will_send_today: boolean;
        blocked_by_cap: boolean;
      }[];
    };
    assert.strictEqual(cfgData.config.has_api_token, true);
    assert.strictEqual(cfgData.stats.queued_eligible_total, 5, '5 eligible: appt + diabetes + loyalty + VIP + regular');
    assert.strictEqual(cfgData.stats.queued_for_today, 2, 'Daily cap of 2 must cap today sends to 2');
    assert.strictEqual(cfgData.queue.filter((q) => q.blocked_by_cap).length, 3);
    console.log('[wa-verify] PASS: Daily cap (2/5) & all_1y + 24h appointment toggles verified.');

    // 6. Skip one patient before sending -> verify permanently skipped for this cycle!
    const toSkip = cfgData.queue.find((q) => q.patient_id === pRegularInactive)!;
    const skipRes = await fetch(`${baseUrl}/api/whatsapp-bot/queue/skip`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: toSkip.patient_id,
        patient_name: toSkip.patient_name,
        phone: toSkip.phone_e164,
        rule_type: toSkip.rule_type,
        cycle_key: toSkip.cycle_key,
        template_name: toSkip.template_name,
      }),
    });
    assert.strictEqual(skipRes.status, 200);
    const afterSkip = (await skipRes.json()) as { queue: { patient_id: number }[] };
    assert.ok(!afterSkip.queue.some((q) => q.patient_id === pRegularInactive), 'Skipped patient must disappear from queue');
    console.log('[wa-verify] PASS: Queue skip & cycle lock verified.');

    // 7. Mock Meta Cloud API -> verify Test Message + Queue Dispatch + Duplicate Lock!
    let mockCalls = 0;
    const mockFetch = (async (_url: unknown, init?: RequestInit) => {
      mockCalls++;
      const parsed = JSON.parse(String(init?.body || '{}')) as { to?: string };
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: `wamid.mock_${mockCalls}_${parsed.to}` }] }),
      } as unknown as Response;
    }) as typeof fetch;

    const testResult = await sendTestWhatsAppMessage(
      { toPhone: '6272797509', templateName: 'recordatorio_regreso' },
      undefined,
      mockFetch
    );
    assert.strictEqual(testResult.ok, true);
    assert.strictEqual(testResult.phone, '526272797509');
    assert.ok(testResult.messageId?.startsWith('wamid.mock_'));

    // Enable the bot before running bulk queue dispatch (W04 enforces pause guard)
    setSetting('whatsapp_bot_enabled', '1');

    // Dispatch queue now -> daily_cap is 2, so exactly 2 should be sent!
    const run1 = await runWhatsAppQueueNow({ manual: true, fetchImpl: mockFetch });
    assert.strictEqual(run1.sent, 2, 'Exactly 2 messages should be sent under daily_cap=2');
    assert.strictEqual(run1.failed, 0);

    // Dispatching again immediately -> 0 sent (daily cap reached)
    const run2 = await runWhatsAppQueueNow({ manual: true, fetchImpl: mockFetch });
    assert.strictEqual(run2.sent, 0, 'Second run same day must send 0 when daily cap reached');

    // Raise daily_cap to 10 -> previously sent 2 patients MUST NOT be re-queued (duplicate lock!)
    setSetting('whatsapp_daily_cap', '10');
    const afterCapRaise = computeWhatsAppQueue();
    assert.strictEqual(
      afterCapRaise.queue.length,
      2,
      'Only the 2 unsent remaining patients should remain in queue (duplicate lock)'
    );
    console.log('[wa-verify] PASS: Mocked Meta API test, queue dispatch, daily cap, and duplicate lock verified.');

    // 8. Verify patient opt-out API endpoint works directly
    const optOutToggleRes = await fetch(`${baseUrl}/api/patients/${pVipInactive}/whatsapp-opt-out`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ whatsapp_opt_out: true }),
    });
    assert.strictEqual(optOutToggleRes.status, 200);
    const optOutPatient = (await optOutToggleRes.json()) as { patient: { whatsapp_opt_out: number } };
    assert.strictEqual(optOutPatient.patient.whatsapp_opt_out, 1);
    assert.ok(
      !computeWhatsAppQueue().queue.some((q) => q.patient_id === pVipInactive),
      'Opting out patient must immediately remove them from queue'
    );
    console.log('[wa-verify] PASS: Per-expediente whatsapp_opt_out toggle verified.');

    // 9. Verify whatsapp_api_token is scrubbed in exported ZIP backups AND preserved on same-PC restore!
    const bkpRes = await fetch(`${baseUrl}/api/settings/backup`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({}),
    });
    assert.strictEqual(bkpRes.status, 201);
    const bkpData = (await bkpRes.json()) as { backup: { filename: string } };

    // Restore onto SAME PC -> token must be preserved
    const samePcRestore = await fetch(`${baseUrl}/api/settings/restore`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ filename: bkpData.backup.filename }),
    });
    assert.strictEqual(samePcRestore.status, 200);
    const preservedRow = getDb()
      .prepare("SELECT value FROM app_settings WHERE key = 'whatsapp_api_token'")
      .get() as { value: string } | undefined;
    assert.strictEqual(
      preservedRow?.value,
      'EAAG_SECRET_META_TOKEN_TEST_98765',
      'Same-PC restore must preserve local whatsapp_api_token'
    );

    // Clear live token (simulating restore on another PC) & restore same ZIP -> must be blank (scrubbed!)
    setSetting('whatsapp_api_token', '');
    const cleanPcRestore = await fetch(`${baseUrl}/api/settings/restore`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ filename: bkpData.backup.filename }),
    });
    assert.strictEqual(cleanPcRestore.status, 200);
    const scrubbedRow = getDb()
      .prepare("SELECT value FROM app_settings WHERE key = 'whatsapp_api_token'")
      .get() as { value: string } | undefined;
    assert.strictEqual(
      scrubbedRow?.value ?? '',
      '',
      'Exported ZIP backup must have whatsapp_api_token scrubbed when backup_exclude_secrets=1'
    );
    console.log('[wa-verify] PASS: whatsapp_api_token backup scrubbing & same-PC restore preservation verified.');

    // 10. v1.5.2 Verification: Dynamic loyalty_threshold eligibility + 24h error retry cooldown & max-2-error cap
    setSetting('whatsapp_api_token', 'EAAG_RETRY_TEST_TOKEN');
    setSetting('whatsapp_bot_enabled', '1');
    setSetting('whatsapp_daily_cap', '20');
    setSetting('whatsapp_monthly_cap', '100');
    setSetting('loyalty_threshold', '3');

    const pDynLoyalty = Number(
      getDb()
        .prepare(
          `INSERT INTO patients (fecha_registro, nombres, apellidos, telefono, contador_lealtad, recompensa_disponible)
           VALUES (?, 'Camila', 'Dinámica Tres', '6677778899', 3, 0)`
        )
        .run(isoDaysAgo(30)).lastInsertRowid
    );
    getDb()
      .prepare(`INSERT INTO visits (patient_id, fecha, motivo_consulta) VALUES (?, ?, 'Control')`)
      .run(pDynLoyalty, isoDaysAgo(10));

    const dynQueue = computeWhatsAppQueue();
    const dynHit = dynQueue.queue.find((q) => q.patient_id === pDynLoyalty && q.rule_type === 'loyalty');
    assert.ok(dynHit, 'Patient with contador_lealtad=3 must be queued when loyalty_threshold=3 even if recompensa_disponible=0');
    assert.ok(dynHit!.rule_label.includes('3+1'), `Expected dynamic 3+1 rule_label, got: ${dynHit!.rule_label}`);
    assert.ok(dynHit!.reason.includes('4ª gratis'), `Expected dynamic 4ª gratis reason, got: ${dynHit!.reason}`);

    // Failing Meta fetch: 1st error must trigger 24h cooldown immediately
    const failingFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'Recipient phone not on WhatsApp' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });

    // Ensure only pDynLoyalty is sent by skipping others or running queue
    const failRun1 = await runWhatsAppQueueNow({ manual: true, fetchImpl: failingFetch });
    assert.ok(failRun1.failed >= 1, 'Expected at least 1 failed attempt');

    const afterErr1 = computeWhatsAppQueue();
    assert.ok(
      !afterErr1.queue.some((q) => q.patient_id === pDynLoyalty && q.rule_type === 'loyalty'),
      'Failed patient must be cooled down for 24h and NOT retried immediately'
    );

    // Backdate the 1st error to 25 hours ago -> eligible for 2nd (final) retry
    getDb()
      .prepare(
        `UPDATE whatsapp_logs SET sent_at = datetime('now', 'localtime', '-25 hours')
         WHERE patient_id = ? AND rule_type = 'loyalty' AND status = 'error'`
      )
      .run(pDynLoyalty);

    const afterCooldown = computeWhatsAppQueue();
    assert.ok(
      afterCooldown.queue.some((q) => q.patient_id === pDynLoyalty && q.rule_type === 'loyalty'),
      'After 24h cooldown with only 1 error, patient should be eligible for 1 final retry'
    );

    // 2nd error -> permanently blocked for this cycle even after 24h cooldown!
    await runWhatsAppQueueNow({ manual: true, fetchImpl: failingFetch });
    getDb()
      .prepare(
        `UPDATE whatsapp_logs SET sent_at = datetime('now', 'localtime', '-30 hours')
         WHERE patient_id = ? AND rule_type = 'loyalty' AND status = 'error'`
      )
      .run(pDynLoyalty);

    const afterMaxErrors = computeWhatsAppQueue();
    assert.ok(
      !afterMaxErrors.queue.some((q) => q.patient_id === pDynLoyalty && q.rule_type === 'loyalty'),
      'After 2 errors in the same cycle, patient must NOT be retried again'
    );

    console.log('[wa-verify] PASS: v1.5.2 Dynamic loyalty_threshold + 24h error retry cooldown & max-2-error cap verified.');
    console.log('[wa-verify] ALL WHATSAPP BOT V1.5.2 CHECKS PASSED!');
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
      // Ignore transient Windows temp-dir handle lock
    }
  }
}

runWhatsAppBotVerification().catch((err) => {
  console.error('[wa-verify] FAILED:', err);
  process.exit(1);
});
