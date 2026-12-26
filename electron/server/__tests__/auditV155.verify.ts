import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startEmbeddedServer, type StartedServer } from '../app';
import { resetAuthCache } from '../auth';
import { createBackupZip, restoreFromBackupZip } from '../backup';
import { closeDb, getDb, initDb } from '../db';

function isoDaysAgo(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

async function runAuditV155Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-audit-v155-'));
  const recoveryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-audit-v155-rec-'));
  console.log(`[audit-v155] Starting 7-point v1.5.5 regression verification in ${tempDir}`);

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
      telefono: string,
      extra?: Record<string, unknown>
    ) => {
      const res = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ nombres, apellidos, telefono, edad: 52, ...extra }),
      });
      assert.strictEqual(res.status, 201);
      return ((await res.json()) as { patient: { id: number; es_vip: number; vip_manual?: number } })
        .patient;
    };

    const patA = await createPatient('Elena', 'Rios Uno', '6675010101', { tiene_diabetes: 1 });
    const patB = await createPatient('Marco', 'Solis Dos', '6675020202');

    // =========================================================================
    // #1 Revalidate appointment ownership inside POST /api/visits/:visitId/sign
    // =========================================================================
    // Create an unassigned appointment (patient_id = null), then link Patient A's draft to it
    const unassignedApptRes = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: null,
        fecha_hora: `${isoDaysAgo(0)}T10:30`,
        origen: 'confirmafy',
        motivo: 'Cita sin asignar',
      }),
    });
    assert.strictEqual(unassignedApptRes.status, 201);
    const { appointment: sharedAppt } = (await unassignedApptRes.json()) as {
      appointment: { id: number };
    };

    const draftLinkedRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        appointment_id: sharedAppt.id,
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Borrador vinculado a cita inicialmente sin asignar',
        procedimientos: ['Quiropodia completa'],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(draftLinkedRes.status, 201);
    const { visit: draftLinked } = (await draftLinkedRes.json()) as { visit: { id: number } };

    // Simulate Confirmafy or another flow subsequently assigning that appointment to Patient B
    getDb()
      .prepare('UPDATE appointments SET patient_id = ? WHERE id = ?')
      .run(patB.id, sharedAppt.id);

    // Signing Patient A's draft MUST fail with 409 Conflict and NOT mark Patient B's appointment asistio!
    const signConflictRes = await fetch(`${baseUrl}/api/visits/${draftLinked.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ expected_revision: 1 }),
    });
    assert.strictEqual(
      signConflictRes.status,
      409,
      'Signing a draft whose linked appointment was reassigned to another patient must return 409'
    );
    const apptAfterConflict = getDb()
      .prepare('SELECT estado, patient_id FROM appointments WHERE id = ?')
      .get(sharedAppt.id) as { estado: string; patient_id: number };
    assert.strictEqual(
      apptAfterConflict.estado,
      'programada',
      'Patient B appointment must NOT be marked asistio when Patient A draft fails signing'
    );
    assert.strictEqual(apptAfterConflict.patient_id, patB.id);

    const draftStillDraft = getDb()
      .prepare('SELECT estado_clinico FROM visits WHERE id = ?')
      .get(draftLinked.id) as { estado_clinico: string };
    assert.strictEqual(draftStillDraft.estado_clinico, 'borrador', 'Draft must remain borrador after 409 rollback');

    // Unlink the conflicted appointment on the draft, then signing succeeds (200)
    const unlinkRes = await fetch(`${baseUrl}/api/visits/${draftLinked.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        appointment_id: null,
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Borrador desvinculado de cita de otro paciente',
        procedimientos: ['Quiropodia completa'],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(unlinkRes.status, 200);
    const { visit: unlinkedDraft } = (await unlinkRes.json()) as {
      visit: { clinical_revision: number };
    };
    const signAfterUnlink = await fetch(`${baseUrl}/api/visits/${draftLinked.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ expected_revision: unlinkedDraft.clinical_revision }),
    });
    assert.strictEqual(signAfterUnlink.status, 200);
    const { visit: signedDraftVisit } = (await signAfterUnlink.json()) as {
      visit: { id: number; estado_clinico: string; signed_at: string; referencia_medica: string | null };
    };
    assert.strictEqual(signedDraftVisit.estado_clinico, 'firmada');
    console.log('[audit-v155] PASS #1: Cross-patient appointment revalidation inside /sign blocked (409) & unlink-then-sign works.');

    // =========================================================================
    // #2 Restrict POST /api/visits/:visitId/sign strictly to 'borrador'
    // =========================================================================
    const resignSignedRes = await fetch(`${baseUrl}/api/visits/${signedDraftVisit.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ referencia_medica: 'Intento de sobrescritura silenciosa' }),
    });
    assert.strictEqual(
      resignSignedRes.status,
      409,
      'Re-signing an already firmada consultation must return 409 Conflict'
    );
    const afterResignRow = getDb()
      .prepare('SELECT signed_at, referencia_medica FROM visits WHERE id = ?')
      .get(signedDraftVisit.id) as { signed_at: string; referencia_medica: string | null };
    assert.strictEqual(afterResignRow.signed_at, signedDraftVisit.signed_at, 'signed_at must remain unchanged');
    assert.strictEqual(afterResignRow.referencia_medica, null, 'referencia_medica must NOT be overwritten');

    const histId = Number(
      getDb()
        .prepare(
          `INSERT INTO visits (patient_id, fecha, motivo_consulta, estado_clinico)
           VALUES (?, '2024-03-10', 'Consulta histórica', 'historica')`
        )
        .run(patB.id).lastInsertRowid
    );
    const resignHistRes = await fetch(`${baseUrl}/api/visits/${histId}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ referencia_medica: 'Sobrescritura histórica' }),
    });
    assert.strictEqual(
      resignHistRes.status,
      409,
      'Signing an historica consultation must return 409 Conflict'
    );
    console.log('[audit-v155] PASS #2: /sign strictly limited to borrador (409 on firmada and historica).');

    // =========================================================================
    // #3 Centralized completed-visit SQL filter across DELETE, recurrent-due,
    //    full-chart-pdf, patients summary, and risk-assessments
    // =========================================================================
    const patFilter = await createPatient('Laura', 'Filtro Tres', '6675030303', {
      es_recurrente: 1,
      frecuencia_dias: 30,
    });
    const fortyDaysAgo = isoDaysAgo(40);
    const signedOldRes = await fetch(`${baseUrl}/api/patients/${patFilter.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: fortyDaysAgo,
        motivo_consulta: 'Consulta firmada hace 40 días',
        procedimientos: ['Quiropodia completa'],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(signedOldRes.status, 201);

    // Create 2 unsigned drafts today + 1 annulled signed visit today
    const draft1Res = await fetch(`${baseUrl}/api/patients/${patFilter.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Borrador 1 hoy',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    const { visit: draft1 } = (await draft1Res.json()) as { visit: { id: number } };

    const draft2Res = await fetch(`${baseUrl}/api/patients/${patFilter.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Borrador 2 hoy',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(draft2Res.status, 201);

    const annulVisitRes = await fetch(`${baseUrl}/api/patients/${patFilter.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Consulta firmada a anular hoy',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    const { visit: annulVisit } = (await annulVisitRes.json()) as { visit: { id: number } };
    const voidRes = await fetch(`${baseUrl}/api/visits/${annulVisit.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Error de captura en expediente' }),
    });
    assert.strictEqual(voidRes.status, 200);

    // DELETE draft1 -> consultas_completadas MUST stay 1 (must NOT count remaining draft2!)
    const delDraftRes = await fetch(`${baseUrl}/api/visits/${draft1.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(delDraftRes.status, 200);
    const delDraftJson = (await delDraftRes.json()) as { consultas_completadas: number };
    assert.strictEqual(
      delDraftJson.consultas_completadas,
      1,
      'Deleting a draft must recount consultas_completadas excluding remaining drafts & annulled visits'
    );

    // recurrent-due MUST use 40-day-old signed visit (overdue/vencido), NOT today's draft/annulled visit!
    const recRes = await fetch(`${baseUrl}/api/appointments/recurrent-due`, { headers: podHeaders });
    assert.strictEqual(recRes.status, 200);
    const recJson = (await recRes.json()) as {
      items: Array<{ patient_id: number; last_visit_date: string | null; status: string }>;
    };
    const recItem = recJson.items.find((it) => it.patient_id === patFilter.id);
    assert.ok(recItem, 'Recurrent patient must appear in recurrent-due');
    assert.strictEqual(
      recItem.last_visit_date,
      fortyDaysAgo,
      'recurrent-due last_visit_date must ignore drafts and annulled visits'
    );
    assert.strictEqual(recItem.status, 'vencido');

    // risk-assessments visitsCount must equal 1 (ignoring draft2 and annulled visit)
    const riskRes = await fetch(`${baseUrl}/api/risk-assessments/patient/${patFilter.id}`, {
      headers: podHeaders,
    });
    assert.strictEqual(riskRes.status, 200);
    const riskJson = (await riskRes.json()) as { visitsCount: number };
    assert.strictEqual(riskJson.visitsCount, 1);

    // full-chart-pdf must succeed cleanly and exclude drafts/annulled from stats
    const pdfRes = await fetch(`${baseUrl}/api/patients/${patFilter.id}/full-chart-pdf`, {
      headers: podHeaders,
    });
    assert.strictEqual(pdfRes.status, 200);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-', 'full-chart-pdf must return valid PDF');

    // Global patients summary when search filter is active must ignore drafts/annulled
    const patDraftOnly = await createPatient('Nora', 'Solo Borrador', '6675040404');
    await fetch(`${baseUrl}/api/patients/${patDraftOnly.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Solo borrador',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    const listAllRes = await fetch(`${baseUrl}/api/patients`, { headers: podHeaders });
    const listAllJson = (await listAllRes.json()) as { summary: { active: number; inactive: number } };
    const listSearchRes = await fetch(`${baseUrl}/api/patients?search=Laura`, { headers: podHeaders });
    const listSearchJson = (await listSearchRes.json()) as {
      summary: { active: number; inactive: number };
    };
    assert.strictEqual(
      listSearchJson.summary.active,
      listAllJson.summary.active,
      'Filtered patients summary active count must match unfiltered count (excluding drafts)'
    );
    console.log('[audit-v155] PASS #3: Centralized completed-visit SQL filter verified across DELETE, recurrent-due, full-chart-pdf, summary & risk.');

    // =========================================================================
    // #4 Pre-v1.5.4 draft side-effect reconciliation migration (preserving manual VIP)
    // =========================================================================
    const patManualVip = await createPatient('Beatriz', 'Vip Manual', '6675050505', { es_vip: 1 });
    assert.strictEqual(patManualVip.es_vip, 1);
    const manualVipRow = getDb()
      .prepare('SELECT es_vip, vip_manual FROM patients WHERE id = ?')
      .get(patManualVip.id) as { es_vip: number; vip_manual: number };
    assert.strictEqual(manualVipRow.vip_manual, 1, 'Admin-created VIP must set vip_manual = 1');

    const patPre154 = await createPatient('Raul', 'Migracion Draft', '6675060606');
    const preApptId = Number(
      getDb()
        .prepare(
          `INSERT INTO appointments (patient_id, fecha_hora, origen, estado, motivo)
           VALUES (?, ?, 'presencial', 'asistio', 'Cita pre-1.5.4 asistio solo por borrador')`
        )
        .run(patPre154.id, `${isoDaysAgo(0)}T11:00`).lastInsertRowid
    );
    // Simulate pre-v1.5.4 inflated consultas_completadas=3 and es_vip=1 (vip_manual=0) with 1 signed + 2 drafts
    getDb()
      .prepare(
        `INSERT INTO visits (patient_id, fecha, motivo_consulta, estado_clinico, signed_by, signed_at)
         VALUES (?, ?, 'Signed 1', 'firmada', 1, '2026-01-10 10:00:00')`
      )
      .run(patPre154.id, isoDaysAgo(10));
    getDb()
      .prepare(
        `INSERT INTO visits (patient_id, appointment_id, fecha, motivo_consulta, estado_clinico)
         VALUES (?, ?, ?, 'Draft linked to asistio appt', 'borrador')`
      )
      .run(patPre154.id, preApptId, isoDaysAgo(0));
    getDb()
      .prepare(
        `INSERT INTO visits (patient_id, fecha, motivo_consulta, estado_clinico)
         VALUES (?, ?, 'Draft 2', 'borrador')`
      )
      .run(patPre154.id, isoDaysAgo(1));
    getDb()
      .prepare('UPDATE patients SET consultas_completadas = 3, es_vip = 1, vip_manual = 0 WHERE id = ?')
      .run(patPre154.id);

    // Clear migration flag and re-run initDb(tempDir) to simulate upgrade to v1.5.5
    getDb().prepare("DELETE FROM app_settings WHERE key IN ('migration_v155_draft_reconcile_done', 'migration_v155_draft_reconcile_notice')").run();
    closeDb();
    initDb(tempDir);

    const postPre154 = getDb()
      .prepare('SELECT consultas_completadas, es_vip, vip_manual FROM patients WHERE id = ?')
      .get(patPre154.id) as { consultas_completadas: number; es_vip: number; vip_manual: number };
    assert.strictEqual(postPre154.consultas_completadas, 1, 'Migration must recalculate consultas_completadas from completed visits');
    assert.strictEqual(postPre154.es_vip, 1, 'Migration must NOT silently wipe es_vip on upgraded DB');

    const postManualVip = getDb()
      .prepare('SELECT consultas_completadas, es_vip, vip_manual FROM patients WHERE id = ?')
      .get(patManualVip.id) as { consultas_completadas: number; es_vip: number; vip_manual: number };
    assert.strictEqual(postManualVip.es_vip, 1);
    assert.strictEqual(postManualVip.vip_manual, 1);

    const migLogs = getDb()
      .prepare("SELECT summary, details_json FROM activity_logs WHERE action = 'migration_v155_draft_reconcile'")
      .all() as { summary: string; details_json: string }[];
    assert.strictEqual(migLogs.length, 1, 'Migration must log 1 audit entry for affected VIPs & draft-only appointments');
    const migDetails = JSON.parse(migLogs[0].details_json) as {
      affectedVipPatients: Array<{ id: number }>;
      affectedAppointments: Array<{ id: number }>;
    };
    assert.ok(migDetails.affectedVipPatients.some((p) => p.id === patPre154.id));
    assert.ok(!migDetails.affectedVipPatients.some((p) => p.id === patManualVip.id), 'Manual VIP must NOT be flagged');
    assert.ok(migDetails.affectedAppointments.some((a) => a.id === preApptId));

    // Re-running initDb must NOT run migration twice
    closeDb();
    initDb(tempDir);
    const migLogsAfterSecondBoot = getDb()
      .prepare("SELECT COUNT(*) AS cnt FROM activity_logs WHERE action = 'migration_v155_draft_reconcile'")
      .get() as { cnt: number };
    assert.strictEqual(migLogsAfterSecondBoot.cnt, 1, 'Migration must be gated one-time by app_settings flag');
    console.log('[audit-v155] PASS #4: Pre-v1.5.4 draft reconciliation migration preserves manual VIP & logs audit notice once.');

    // =========================================================================
    // #5 Checkout idempotency replay ahead of mutable eligibility checks & fecha in fingerprint
    // =========================================================================
    const patLoyal = await createPatient('Hector', 'Lealtad Cinco', '6675070707');
    getDb()
      .prepare('UPDATE patients SET contador_lealtad = 6, recompensa_disponible = 1 WHERE id = ?')
      .run(patLoyal.id);

    const svcsRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    const { services } = (await svcsRes.json()) as {
      services: Array<{ id: number; nombre: string; precio_base: number }>;
    };

    const loyaltyKey = `loyal-${crypto.randomUUID()}`;
    const todayIso = isoDaysAgo(0);
    const yesterdayIso = isoDaysAgo(1);
    const loyaltyPayload = {
      patient_id: patLoyal.id,
      fecha: todayIso,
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
      uso_recompensa_lealtad: true,
      monto_pagado: 0,
      metodo_pago: 'efectivo',
      idempotency_key: loyaltyKey,
    };

    const firstLoyal = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify(loyaltyPayload),
    });
    assert.strictEqual(firstLoyal.status, 201);
    const firstLoyalJson = (await firstLoyal.json()) as {
      ticket: { id: number; total: number };
      patient: { recompensa_disponible: number; contador_lealtad: number };
    };
    assert.strictEqual(firstLoyalJson.ticket.total, 0);
    assert.strictEqual(firstLoyalJson.patient.recompensa_disponible, 0, 'Reward consumed after first commit');

    // Exact retry AFTER reward was consumed MUST return 200 (not 400!)
    const retryLoyal = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify(loyaltyPayload),
    });
    assert.strictEqual(
      retryLoyal.status,
      200,
      'Idempotent retry of loyalty-redemption checkout must return 200 even after reward was consumed'
    );
    const retryLoyalJson = (await retryLoyal.json()) as {
      ticket: { id: number };
      idempotent_replay: boolean;
    };
    assert.strictEqual(retryLoyalJson.idempotent_replay, true);
    assert.strictEqual(retryLoyalJson.ticket.id, firstLoyalJson.ticket.id);

    // Changing ONLY fecha with the same idempotency_key MUST return 409 Conflict!
    const changedFechaRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ ...loyaltyPayload, fecha: yesterdayIso }),
    });
    assert.strictEqual(
      changedFechaRes.status,
      409,
      'Changing fecha with an already-used idempotency_key must return 409 Conflict'
    );
    console.log('[audit-v155] PASS #5: Loyalty idempotent retry returns 200 after reward consumption & changed fecha returns 409.');

    // =========================================================================
    // #6 Backup restore resilient to locked leftover uploads.restore-bak + startup recovery
    // =========================================================================
    const backupSnap = await createBackupZip({ dataDir: tempDir, filename: 'snap-v155.zip' });
    const tempPatAfterSnap = await createPatient('Temp', 'Post Snap', '6675080808');
    assert.ok(tempPatAfterSnap.id > 0);

    // Plant a stale leftover uploads.restore-bak directory and simulate Windows EBUSY lock deleting it
    const staleUploadsDir = path.join(tempDir, 'uploads.restore-bak');
    fs.mkdirSync(staleUploadsDir, { recursive: true });
    fs.writeFileSync(path.join(staleUploadsDir, 'locked.txt'), 'locked by explorer/antivirus');

    await restoreFromBackupZip(backupSnap.fullPath, tempDir, {
      _testFailStaleLeftoverCleanup: (name) => {
        if (name === 'uploads.restore-bak') {
          throw new Error('EBUSY: simulated Windows lock on stale uploads.restore-bak');
        }
      },
    });

    // SQLite MUST stay open and restored cleanly!
    const restoredProbe = getDb().prepare('SELECT id FROM patients WHERE id = ?').get(patA.id);
    assert.ok(restoredProbe, 'DB must remain open and restored even with a locked stale uploads.restore-bak');
    const removedTempPat = getDb()
      .prepare('SELECT id FROM patients WHERE id = ?')
      .get(tempPatAfterSnap.id);
    assert.strictEqual(removedTempPat, undefined);

    // Startup recovery test: simulate crash mid-restore (0-byte podologia.db + valid podologia.db.restore-bak-<ts>)
    closeDb();
    initDb(recoveryDir);
    getDb()
      .prepare(
        `INSERT INTO patients (apellidos, nombres, fecha_registro) VALUES ('Recuperado', 'Auto', '2026-12-24')`
      )
      .run();
    const recUploadFile = path.join(recoveryDir, 'uploads', 'clinical-proof.txt');
    fs.writeFileSync(recUploadFile, 'foto-respaldada');
    closeDb();

    // Move live DB & uploads into timestamped .restore-bak-* and leave a 0-byte podologia.db
    const crashSuffix = '.restore-bak-9999999999999-abc123';
    fs.renameSync(
      path.join(recoveryDir, 'podologia.db'),
      path.join(recoveryDir, `podologia.db${crashSuffix}`)
    );
    for (const w of ['podologia.db-wal', 'podologia.db-shm']) {
      const wp = path.join(recoveryDir, w);
      if (fs.existsSync(wp)) fs.rmSync(wp, { force: true });
    }
    fs.renameSync(
      path.join(recoveryDir, 'uploads'),
      path.join(recoveryDir, `uploads${crashSuffix}`)
    );
    fs.writeFileSync(path.join(recoveryDir, 'podologia.db'), Buffer.alloc(0)); // 0-byte interrupted file!

    initDb(recoveryDir);
    const recoveredPatient = getDb()
      .prepare("SELECT id FROM patients WHERE apellidos = 'Recuperado' AND nombres = 'Auto'")
      .get();
    assert.ok(recoveredPatient, 'Startup recovery must restore podologia.db from podologia.db.restore-bak*');
    assert.ok(
      fs.existsSync(recUploadFile) && fs.readFileSync(recUploadFile, 'utf8') === 'foto-respaldada',
      'Startup recovery must restore uploads/ from matching uploads.restore-bak*'
    );
    const recLog = getDb()
      .prepare("SELECT id FROM activity_logs WHERE action = 'startup_restore_recovery'")
      .get();
    assert.ok(recLog, 'Startup recovery must record an activity_logs audit entry');

    // Switch DB back to tempDir for check #7
    closeDb();
    initDb(tempDir);
    console.log('[audit-v155] PASS #6: Restore survives locked stale uploads.restore-bak & startup recovery heals interrupted restores.');

    // =========================================================================
    // #7 Combined Mapa Podal 'ulcera' + Diabetic Foot assessment in urgent ischemic-ulcer guard
    // =========================================================================
    const ulceraPodograma = {
      markers: [
        {
          foot: 'derecho',
          view: 'plantar',
          x: 45,
          y: 62,
          type: 'ulcera',
          zone: 'Cabeza 1er metatarsiano',
        },
      ],
      observaciones: 'Úlcera plantar marcada en mapa podal',
    };

    // Podóloga creating visit with Mapa Podal 'ulcera' + pulsos 'ausentes' (even though integridad_piel='integra')
    // WITHOUT referencia_medica or disposicion_clinica -> MUST return 400!
    const blockedPodUlcer = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control pie diabético con úlcera en Mapa Podal',
        pie_diabetico: {
          pulsos_pedio_tibial: 'ausentes',
          integridad_piel: 'integra',
          riesgo_nivel: 'bajo',
        },
        procedimientos: [],
        podograma: ulceraPodograma,
      }),
    });
    assert.strictEqual(
      blockedPodUlcer.status,
      400,
      'Mapa Podal ulcera + absent pulses without disposition/referral must be blocked (400)'
    );

    // Same visit WITH disposicion_clinica -> 201 AND riesgo_nivel auto-escalated to 'alto'!
    const allowedPodUlcer = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control pie diabético con úlcera en Mapa Podal y derivación',
        pie_diabetico: {
          pulsos_pedio_tibial: 'ausentes',
          integridad_piel: 'integra',
          riesgo_nivel: 'bajo',
          disposicion_clinica: 'Derivado urgente a cirugía vascular hoy',
        },
        procedimientos: [],
        podograma: ulceraPodograma,
      }),
    });
    assert.strictEqual(allowedPodUlcer.status, 201);
    const allowedPodUlcerJson = (await allowedPodUlcer.json()) as {
      visit: { id: number; pie_diabetico: { riesgo_nivel: string } };
    };
    assert.strictEqual(
      allowedPodUlcerJson.visit.pie_diabetico.riesgo_nivel,
      'alto',
      'Mapa Podal ulcera must auto-escalate diabetic foot riesgo_nivel to alto'
    );

    // Asistente saves draft with Mapa Podal ulcera + disminuidos pulses -> /sign blocked (400) until referral/disposition given!
    const draftPodUlcerRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Borrador con úlcera en Mapa Podal',
        pie_diabetico: {
          pulsos_pedio_tibial: 'disminuidos',
          integridad_piel: 'integra',
          riesgo_nivel: 'moderado',
        },
        procedimientos: [],
        podograma: ulceraPodograma,
      }),
    });
    assert.strictEqual(draftPodUlcerRes.status, 201);
    const { visit: draftPodUlcer } = (await draftPodUlcerRes.json()) as { visit: { id: number } };

    const blockedSignPodUlcer = await fetch(`${baseUrl}/api/visits/${draftPodUlcer.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ expected_revision: 1 }),
    });
    assert.strictEqual(
      blockedSignPodUlcer.status,
      400,
      'Signing draft with Mapa Podal ulcera + impaired pulses without disposition must return 400'
    );

    const okSignPodUlcer = await fetch(`${baseUrl}/api/visits/${draftPodUlcer.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        expected_revision: 1,
        referencia_medica: 'Referencia urgente a angiología',
      }),
    });
    assert.strictEqual(okSignPodUlcer.status, 200);
    const okSignPodUlcerJson = (await okSignPodUlcer.json()) as {
      visit: { estado_clinico: string; pie_diabetico: { riesgo_nivel: string } };
    };
    assert.strictEqual(okSignPodUlcerJson.visit.estado_clinico, 'firmada');
    assert.strictEqual(okSignPodUlcerJson.visit.pie_diabetico.riesgo_nivel, 'alto');

    // Amending an already-signed visit to add Mapa Podal ulcera when pulses are ausentes without disposition -> 400
    const cleanSignedRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control sin úlcera inicial',
        pie_diabetico: {
          pulsos_pedio_tibial: 'ausentes',
          integridad_piel: 'integra',
        },
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(cleanSignedRes.status, 201);
    const { visit: cleanSigned } = (await cleanSignedRes.json()) as { visit: { id: number } };

    const blockedAmendUlcer = await fetch(`${baseUrl}/api/visits/${cleanSigned.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control con úlcera añadida en enmienda',
        procedimientos: [],
        podograma: ulceraPodograma,
        enmienda_motivo: 'Se detectó úlcera plantar en revisión',
      }),
    });
    assert.strictEqual(
      blockedAmendUlcer.status,
      400,
      'Amending a signed visit to add Mapa Podal ulcera alongside stored absent pulses without disposition must return 400'
    );

    console.log('[audit-v155] PASS #7: Mapa Podal ulcera + impaired pulses triggers urgent ischemic-ulcer guard & alto risk escalation across POST, PUT, and /sign.');
    console.log('[audit-v155] ALL 7 V1.5.5 AUDIT REGRESSION CHECKS PASSED!');
  } finally {
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    resetAuthCache();
    for (const dir of [tempDir, recoveryDir]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Ignore transient Windows temp handle lock
      }
    }
  }
}

runAuditV155Verification().catch((err) => {
  console.error('[audit-v155] FAILED:', err);
  process.exit(1);
});
