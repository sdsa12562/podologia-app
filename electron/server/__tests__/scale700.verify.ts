import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { performance } from 'perf_hooks';
import { startEmbeddedServer } from '../app';
import { resetAuthCache } from '../auth';
import { getBackupsDir, runAutoDailyBackupIfNeeded } from '../backup';
import { closeDb, getDb, initDb, setSetting } from '../db';
import { closeMobileBridgeServer } from '../routes/mobileBridge';

function isoDateDaysAgo(daysAgo: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - daysAgo);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

async function runScale700AndV108Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-scale700-'));
  console.log(`[scale700] Starting 700-patient scale & v1.0.8 verification in ${tempDir}`);

  let serverHandle: Awaited<ReturnType<typeof startEmbeddedServer>> | null = null;

  try {
    initDb(tempDir);
    const db = getDb();

    // ------------------------------------------------------------------------
    // 1. Seed 700 patients + 2,100 visits + 700 visit-linked tickets + 100 standalone tickets + 300 appointments
    // ------------------------------------------------------------------------
    const tSeed0 = performance.now();
    const firstNames = ['María', 'José', 'Guadalupe', 'Carlos', 'Ana', 'Luis', 'Patricia', 'Jorge', 'Rosa', 'Miguel'];
    const lastNames = ['García', 'Hernández', 'López', 'Martínez', 'González', 'Pérez', 'Rodríguez', 'Sánchez', 'Ramírez', 'Cruz'];

    const insertPatient = db.prepare(`
      INSERT INTO patients (
        apellidos, nombres, telefono, fecha_registro, es_vip, saldo_pendiente, contador_lealtad, archivado
      ) VALUES (?, ?, ?, ?, 0, 0, 1, 0)
    `);
    const insertVisit = db.prepare(`
      INSERT INTO visits (
        patient_id, fecha, motivo_consulta, diagnostico, procedimientos_json, created_by
      ) VALUES (?, ?, ?, ?, ?, 1)
    `);
    const insertTicket = db.prepare(`
      INSERT INTO tickets (
        folio, patient_id, visit_id, fecha, subtotal, descuento, total, monto_pagado, saldo_generado, metodo_pago, estado, created_by
      ) VALUES (?, ?, ?, ?, 450, 0, 450, 450, 0, 'efectivo', 'activo', 1)
    `);
    const insertTicketItem = db.prepare(`
      INSERT INTO ticket_items (
        ticket_id, item_tipo, descripcion, cantidad, precio_unitario, subtotal
      ) VALUES (?, 'servicio', ?, 1, 450, 450)
    `);
    const insertAppt = db.prepare(`
      INSERT INTO appointments (
        patient_id, fecha_hora, motivo, estado, origen
      ) VALUES (?, ?, 'Quiropodia completa', 'programada', 'manual')
    `);

    const patientIds: number[] = [];
    const firstVisitPerPatient: number[] = [];

    db.transaction(() => {
      for (let i = 0; i < 700; i++) {
        const ln = `${lastNames[i % lastNames.length]} ${lastNames[(i * 3) % lastNames.length]}`;
        const fn = `${firstNames[i % firstNames.length]} ${i + 1}`;
        const phone = `668${String(1000000 + i).slice(-7)}`;
        const regDate = isoDateDaysAgo(30 + (i % 360));
        const res = insertPatient.run(ln, fn, phone, regDate);
        const pid = Number(res.lastInsertRowid);
        patientIds.push(pid);

        // 3 visits per patient = 2,100 visits total
        for (let v = 0; v < 3; v++) {
          const visitDate = isoDateDaysAgo((i % 200) + v * 45);
          // Only visit #0 uses "Quiropodia completa" so we know exact expected count = 700
          const procs =
            v === 0
              ? JSON.stringify(['Quiropodia completa'])
              : JSON.stringify(['Curación y seguimiento']);
          const vRes = insertVisit.run(
            pid,
            visitDate,
            'Control podológico',
            'Evolución favorable',
            procs
          );
          const vid = Number(vRes.lastInsertRowid);
          if (v === 0) {
            firstVisitPerPatient.push(vid);
            // Visit-linked ticket ALSO billing "Quiropodia completa" — MUST NOT double-count in Reportes!
            const tRes = insertTicket.run(`TK-SEED-${String(i + 1).padStart(4, '0')}`, pid, vid, visitDate);
            insertTicketItem.run(Number(tRes.lastInsertRowid), 'Quiropodia completa');
          }
        }
      }

      // 100 standalone tickets (visit_id IS NULL) billing "Quiropodia completa" -> expected total = 700 + 100 = 800
      for (let s = 0; s < 100; s++) {
        const pid = patientIds[s];
        const tRes = insertTicket.run(
          `TK-STAND-${String(s + 1).padStart(4, '0')}`,
          pid,
          null,
          isoDateDaysAgo(s % 90)
        );
        insertTicketItem.run(Number(tRes.lastInsertRowid), 'Quiropodia completa');
      }

      // 300 appointments across next/past 60 days
      for (let a = 0; a < 300; a++) {
        const pid = patientIds[a % 700];
        const dateStr = isoDateDaysAgo((a % 60) - 30);
        const hour = String(9 + (a % 9)).padStart(2, '0');
        insertAppt.run(pid, `${dateStr}T${hour}:00:00`);
      }
    })();

    const seedMs = performance.now() - tSeed0;
    console.log(`[scale700] Seeded 700 patients, 2,100 visits, 800 tickets, 300 appts in ${seedMs.toFixed(1)} ms`);

    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

    // ------------------------------------------------------------------------
    // 2. Login + Default-password warning + Benchmarks
    // ------------------------------------------------------------------------
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'podologia123', remember_me: true }),
    });
    assert.strictEqual(loginRes.status, 200);
    const loginData = (await loginRes.json()) as {
      token: string;
      user: { using_default_passwords?: boolean };
    };
    assert.strictEqual(loginData.user.using_default_passwords, true, 'Default password nudge should be true initially');
    let podToken = loginData.token;
    const authHeaders = () => ({ Authorization: `Bearer ${podToken}`, 'Content-Type': 'application/json' });

    // Benchmark 1: Full 700-patient directory
    const tDir0 = performance.now();
    const dirRes = await fetch(`${baseUrl}/api/patients`, { headers: authHeaders() });
    assert.strictEqual(dirRes.status, 200);
    const dirData = (await dirRes.json()) as { total: number; patients: unknown[]; summary: { total: number } };
    const dirMs = performance.now() - tDir0;
    assert.strictEqual(dirData.total, 700);
    console.log(`[scale700] GET /api/patients (700 rows + VIP/active): ${dirMs.toFixed(1)} ms`);
    assert.ok(dirMs < 1500, `Expected directory query < 1500ms, got ${dirMs.toFixed(1)}ms`);

    // Benchmark 2: Indexed search
    const tSearch0 = performance.now();
    const searchRes = await fetch(`${baseUrl}/api/patients?q=Garc`, { headers: authHeaders() });
    assert.strictEqual(searchRes.status, 200);
    const searchData = (await searchRes.json()) as { total: number };
    const searchMs = performance.now() - tSearch0;
    assert.ok(searchData.total > 0);
    console.log(`[scale700] GET /api/patients?q=Garc (${searchData.total} matches): ${searchMs.toFixed(1)} ms`);
    assert.ok(searchMs < 500, `Expected search < 500ms, got ${searchMs.toFixed(1)}ms`);

    // Benchmark 3: Agenda range query
    const tAgenda0 = performance.now();
    const agendaRes = await fetch(
      `${baseUrl}/api/appointments?from=${isoDateDaysAgo(30)}&to=${isoDateDaysAgo(-30)}`,
      { headers: authHeaders() }
    );
    assert.strictEqual(agendaRes.status, 200);
    const agendaData = (await agendaRes.json()) as { appointments: unknown[] };
    const agendaMs = performance.now() - tAgenda0;
    assert.ok(agendaData.appointments.length >= 250);
    console.log(`[scale700] GET /api/appointments (${agendaData.appointments.length} appts): ${agendaMs.toFixed(1)} ms`);
    assert.ok(agendaMs < 500, `Expected agenda < 500ms, got ${agendaMs.toFixed(1)}ms`);

    // Benchmark 4: Reportes (months=all) + ZERO DOUBLE-COUNTING assertion!
    const tRep0 = performance.now();
    const repRes = await fetch(`${baseUrl}/api/reports/overview?months=all`, { headers: authHeaders() });
    assert.strictEqual(repRes.status, 200);
    const repData = (await repRes.json()) as {
      kpis: { total_patients: number };
      top_treatments: { name: string; count: number }[];
    };
    const repMs = performance.now() - tRep0;
    console.log(`[scale700] GET /api/reports/overview?months=all: ${repMs.toFixed(1)} ms`);
    assert.strictEqual(repData.kpis.total_patients, 700);
    const quiro = repData.top_treatments.find((t) => t.name === 'Quiropodia completa');
    assert.ok(quiro, 'Quiropodia completa should appear in top_treatments');
    assert.strictEqual(
      quiro.count,
      800,
      `Double-counting regression! Expected 800 (700 visits + 100 standalone tickets), got ${quiro.count}`
    );
    console.log(`[scale700] Verified zero double-counting in Reportes: Quiropodia completa = ${quiro.count}`);

    // ------------------------------------------------------------------------
    // 3. Void Ticket PDF Watermark + Linked Abonos 409 Guard & Force-Reverse
    // ------------------------------------------------------------------------
    const targetPid = patientIds[0];
    const createTkRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        patient_id: targetPid,
        fecha: isoDateDaysAgo(0),
        items: [{ item_tipo: 'servicio', descripcion: 'Quiropodia completa', cantidad: 1, precio_unitario: 450 }],
        metodo_pago: 'efectivo',
        monto_pagado: 200,
      }),
    });
    assert.strictEqual(createTkRes.status, 201);
    const createdTk = (await createTkRes.json()) as {
      ticket: { id: number; folio: string; saldo_generado: number };
      patient: { saldo_pendiente: number };
    };
    assert.strictEqual(createdTk.ticket.saldo_generado, 250);
    assert.strictEqual(createdTk.patient.saldo_pendiente, 250);

    // Record linked abono of $100
    const abonoRes = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        patient_id: targetPid,
        ticket_id: createdTk.ticket.id,
        fecha: isoDateDaysAgo(0),
        monto: 100,
        metodo_pago: 'efectivo',
        nota: 'Abono de prueba',
        idempotency_key: 'scale700-abono-1',
      }),
    });
    assert.strictEqual(abonoRes.status, 201);

    // Attempt void WITHOUT force_reverse_abonos -> must 409 with hasLinkedAbonos: true
    const voidBlockedRes = await fetch(`${baseUrl}/api/billing/tickets/${createdTk.ticket.id}/void`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ motivo: 'Error de prueba con abono' }),
    });
    assert.strictEqual(voidBlockedRes.status, 409);
    const voidBlockedBody = (await voidBlockedRes.json()) as {
      hasLinkedAbonos?: boolean;
      linkedAbonosCount?: number;
      linkedAbonosTotal?: number;
      linkedAbonoIds?: number[];
    };
    assert.strictEqual(voidBlockedBody.hasLinkedAbonos, true);
    assert.strictEqual(voidBlockedBody.linkedAbonosCount, 1);
    assert.strictEqual(voidBlockedBody.linkedAbonosTotal, 100);

    // Now void WITH force_reverse_abonos: true + expected abonos snapshot -> must 200, zero saldo_pendiente, and restamp PDF
    const voidOkRes = await fetch(`${baseUrl}/api/billing/tickets/${createdTk.ticket.id}/void`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        motivo: 'Error de prueba confirmado',
        force_reverse_abonos: true,
        expected_abono_ids: voidBlockedBody.linkedAbonoIds ?? [],
        expected_abonos_total: voidBlockedBody.linkedAbonosTotal ?? 0,
      }),
    });
    assert.strictEqual(voidOkRes.status, 200);
    const voidOkBody = (await voidOkRes.json()) as {
      ticket: { estado: string; pdf_path?: string };
      patient: { saldo_pendiente: number };
    };
    assert.strictEqual(voidOkBody.ticket.estado, 'cancelado');
    assert.strictEqual(voidOkBody.patient.saldo_pendiente, 0);
    const remainingAbonos = db
      .prepare("SELECT COUNT(*) AS c FROM debt_payments WHERE ticket_id = ? AND COALESCE(estado, 'activo') = 'activo'")
      .get(createdTk.ticket.id) as { c: number };
    assert.strictEqual(remainingAbonos.c, 0, 'Linked abono should have been reversed');

    // Verify PDF exists and loads cleanly via endpoint
    const pdfRes = await fetch(`${baseUrl}/api/billing/tickets/${createdTk.ticket.id}/pdf`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(pdfRes.status, 200);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBuf.subarray(0, 4).toString('ascii') === '%PDF', 'Restamped ticket must be valid PDF');
    console.log(`[scale700] Verified Void Ticket 409 abono guard, force-reverse & CANCELADO PDF (${pdfBuf.length} bytes)`);

    // ------------------------------------------------------------------------
    // 4. Patient Archiving (preserves medical history, hides from default list)
    // ------------------------------------------------------------------------
    // 4. Patient Archiving (preserves medical history, hides from directory, Agenda & total debt)
    // ------------------------------------------------------------------------
    // Mark targetPid as recurrent + owing $500 + 1 no-show appointment before archiving
    db.prepare('UPDATE patients SET es_recurrente = 1, frecuencia_dias = 30, saldo_pendiente = 500 WHERE id = ?').run(
      targetPid
    );
    db.prepare(
      `INSERT INTO appointments (patient_id, fecha_hora, motivo, estado, origen)
       VALUES (?, ?, 'Seguimiento', 'no_asistio', 'manual')`
    ).run(targetPid, `${isoDateDaysAgo(2)}T10:00:00`);

    const archRes = await fetch(`${baseUrl}/api/patients/${targetPid}/archive`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ archivado: true }),
    });
    assert.strictEqual(archRes.status, 200);

    const afterArchList = (await (await fetch(`${baseUrl}/api/patients`, { headers: authHeaders() })).json()) as {
      total: number;
      summary: { archived?: number };
    };
    assert.strictEqual(afterArchList.total, 699);
    assert.strictEqual(afterArchList.summary.archived, 1);

    const archivedFilter = (
      await (await fetch(`${baseUrl}/api/patients?filter=archived`, { headers: authHeaders() })).json()
    ) as { total: number };
    assert.strictEqual(archivedFilter.total, 1);

    // Verify archived patient is excluded from recurrent-due, absences, and adeudos_pendientes_totales
    const recDueData = (
      await (await fetch(`${baseUrl}/api/appointments/recurrent-due`, { headers: authHeaders() })).json()
    ) as { items: { patient_id: number }[] };
    assert.ok(
      !recDueData.items.some((p) => p.patient_id === targetPid),
      'Archived patient must not appear in recurrent-due'
    );

    const absData = (
      await (await fetch(`${baseUrl}/api/appointments/absences?days=90`, { headers: authHeaders() })).json()
    ) as { recentAbsences: { patient_id: number }[]; repeatPatients: { patient_id: number }[] };
    assert.ok(
      !absData.recentAbsences.some((a) => a.patient_id === targetPid) &&
        !absData.repeatPatients.some((p) => p.patient_id === targetPid),
      'Archived patient must not appear in absences report'
    );

    const cashArchData = (
      await (
        await fetch(
          `${baseUrl}/api/billing/cash-register?from=${isoDateDaysAgo(0)}&to=${isoDateDaysAgo(0)}`,
          { headers: authHeaders() }
        )
      ).json()
    ) as { adeudos_pendientes_totales: number };
    assert.strictEqual(
      cashArchData.adeudos_pendientes_totales,
      0,
      'Archived patient debt must not be summed into adeudos_pendientes_totales'
    );

    // Restore archived patient and reset test debt
    const unarchRes = await fetch(`${baseUrl}/api/patients/${targetPid}/archive`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ archivado: false }),
    });
    assert.strictEqual(unarchRes.status, 200);
    db.prepare('UPDATE patients SET saldo_pendiente = 0 WHERE id = ?').run(targetPid);
    console.log('[scale700] Verified patient archive exclusion (directory, Agenda recurrent/absences, total debt) & restore');

    // ------------------------------------------------------------------------
    // 5. Smart Backup Pruning + Secret Scrubbing + Local Device Token Preservation on Restore
    // ------------------------------------------------------------------------
    await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({
        github_update_token: 'ghp_secret_test_token_12345',
        confirmafy_ical_url: 'https://calendar.google.com/calendar/ical/secret/basic.ics',
        backup_exclude_secrets: true,
        auto_backup_mode: 'smart',
        auto_backup_retention: 2,
      }),
    });
    setSetting('mobile_bridge_token', 'local-device-phone-token-99999');

    // Test Smart Auto-Backup Pruning: 1 full Sunday backup + 3 daily .db-only backups with retention=2
    // The full backup MUST NOT be deleted by newer .db-only backups!
    const backupsDir = getBackupsDir(tempDir);
    const fakeFull = path.join(backupsDir, 'auto-respaldo-2020-01-05.zip');
    const fakeDb1 = path.join(backupsDir, 'auto-respaldo-db-2020-01-06.zip');
    const fakeDb2 = path.join(backupsDir, 'auto-respaldo-db-2020-01-07.zip');
    const fakeDb3 = path.join(backupsDir, 'auto-respaldo-db-2020-01-08.zip');
    fs.writeFileSync(fakeFull, 'full');
    fs.utimesSync(fakeFull, new Date('2020-01-05T08:00:00Z'), new Date('2020-01-05T08:00:00Z'));
    fs.writeFileSync(fakeDb1, 'db1');
    fs.utimesSync(fakeDb1, new Date('2020-01-06T08:00:00Z'), new Date('2020-01-06T08:00:00Z'));
    fs.writeFileSync(fakeDb2, 'db2');
    fs.utimesSync(fakeDb2, new Date('2020-01-07T08:00:00Z'), new Date('2020-01-07T08:00:00Z'));
    fs.writeFileSync(fakeDb3, 'db3');
    fs.utimesSync(fakeDb3, new Date('2020-01-08T08:00:00Z'), new Date('2020-01-08T08:00:00Z'));
    setSetting('last_auto_backup_date', '2020-01-08');
    setSetting('last_auto_full_backup_date', isoDateDaysAgo(1));
    await runAutoDailyBackupIfNeeded(tempDir);

    assert.ok(
      fs.existsSync(fakeFull),
      'Smart backup pruning MUST preserve the full photo backup even when retention=2 and multiple .db-only backups exist'
    );
    const remainingDbOnly = fs
      .readdirSync(backupsDir)
      .filter((f) => f.startsWith('auto-respaldo-db-') && f.endsWith('.zip'));
    assert.strictEqual(remainingDbOnly.length, 2, `Expected 2 .db-only backups retained, got ${remainingDbOnly.length}`);
    console.log('[scale700] Verified smart auto-backup separate-pool pruning keeps weekly full photo backup');

    const tZip0 = performance.now();
    const bkpRes = await fetch(`${baseUrl}/api/settings/backup`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({}),
    });
    assert.strictEqual(bkpRes.status, 201);
    const bkpData = (await bkpRes.json()) as { backup: { filename: string; sizeBytes: number } };
    const zipMs = performance.now() - tZip0;
    console.log(
      `[scale700] Created 700-patient ZIP backup (${(bkpData.backup.sizeBytes / 1024).toFixed(1)} KB) in ${zipMs.toFixed(1)} ms`
    );

    // Restore onto SAME PC: local device secrets must be preserved automatically!
    const tRest0 = performance.now();
    const restRes = await fetch(`${baseUrl}/api/settings/restore`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ filename: bkpData.backup.filename }),
    });
    assert.strictEqual(restRes.status, 200);
    const restMs = performance.now() - tRest0;
    console.log(`[scale700] Restored 700-patient ZIP backup in ${restMs.toFixed(1)} ms`);

    const preservedGh = getDb()
      .prepare("SELECT value FROM app_settings WHERE key = 'github_update_token'")
      .get() as { value: string } | undefined;
    const preservedPhone = getDb()
      .prepare("SELECT value FROM app_settings WHERE key = 'mobile_bridge_token'")
      .get() as { value: string } | undefined;
    assert.strictEqual(
      preservedGh?.value,
      'ghp_secret_test_token_12345',
      'Restoring a scrubbed backup onto the same PC must preserve live github_update_token'
    );
    assert.strictEqual(
      preservedPhone?.value,
      'local-device-phone-token-99999',
      'Restoring a scrubbed backup onto the same PC must preserve live mobile_bridge_token'
    );

    // Clear live device tokens (simulating restore on a brand-new PC) and restore same ZIP:
    // proves the exported ZIP itself genuinely scrubbed the secrets!
    setSetting('github_update_token', '');
    setSetting('mobile_bridge_token', '');
    const restCleanRes = await fetch(`${baseUrl}/api/settings/restore`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ filename: bkpData.backup.filename }),
    });
    assert.strictEqual(restCleanRes.status, 200);
    const scrubbedGh = getDb()
      .prepare("SELECT value FROM app_settings WHERE key = 'github_update_token'")
      .get() as { value: string } | undefined;
    assert.strictEqual(scrubbedGh?.value ?? '', '', 'Exported backup ZIP must have github_update_token scrubbed');
    console.log('[scale700] Verified ZIP secret scrubbing AND same-PC device token preservation on restore');

    // ------------------------------------------------------------------------
    // 5B. Security: Loopback-only CORS blocks external browser origins
    // ------------------------------------------------------------------------
    const evilCors = await fetch(`${baseUrl}/api/auth/users`, {
      headers: { Origin: 'https://evil-website.example' },
    });
    assert.strictEqual(
      evilCors.headers.get('access-control-allow-origin'),
      null,
      'External Origin must NOT receive Access-Control-Allow-Origin'
    );
    const localCors = await fetch(`${baseUrl}/api/auth/users`, {
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    assert.strictEqual(
      localCors.headers.get('access-control-allow-origin'),
      'http://127.0.0.1:5173',
      'Loopback Origin must be allowed'
    );
    console.log('[scale700] Verified strict loopback-only CORS protection');

    // ------------------------------------------------------------------------
    // 6. Security: token_version invalidation on password change + 5-attempt 429 rate limit
    // ------------------------------------------------------------------------
    const oldToken = podToken;
    const chPwdRes = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ current_password: 'podologia123', new_password: 'NuevaClaveSegura2026' }),
    });
    assert.strictEqual(chPwdRes.status, 200);
    const chPwdBody = (await chPwdRes.json()) as { token?: string };
    assert.ok(chPwdBody.token, 'change-password should return a fresh session token');

    // Old token must immediately be rejected with 401
    const oldCheck = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${oldToken}` },
    });
    assert.strictEqual(oldCheck.status, 401, 'Old token must be invalidated after password change');

    // Fresh token must succeed
    podToken = chPwdBody.token!;
    const newCheck = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(newCheck.status, 200);

    // Rate limiting: 4 failed attempts return 401 -> 5th failed attempt locks with 429
    for (let attempt = 1; attempt <= 4; attempt++) {
      const bad = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'asistente', password: 'wrong-password' }),
      });
      assert.strictEqual(bad.status, 401, `Attempt ${attempt} should return 401`);
    }
    const locked = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'asistente', password: 'wrong-password' }),
    });
    assert.strictEqual(locked.status, 429, '5th failed login attempt must return 429 Too Many Requests');
    console.log('[scale700] Verified token_version invalidation & 5-attempt 429 rate-limit cooldown');

    console.log('[scale700] ALL 700-PATIENT SCALE & V1.0.8 CHECKS PASSED!');
  } finally {
    closeMobileBridgeServer();
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    resetAuthCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

runScale700AndV108Verification().catch((err) => {
  console.error('[scale700] FAILED:', err);
  process.exit(1);
});
