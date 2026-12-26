import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startEmbeddedServer, type StartedServer } from '../app';
import { closeDb, getDb, initDb } from '../db';

async function runPerfSearchV168Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v168-'));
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

    // Helper: count db.prepare() calls around an async request
    const countPrepares = async <T>(fn: () => Promise<T>): Promise<{ count: number; result: T }> => {
      const origPrepare = db.prepare.bind(db);
      let count = 0;
      (db as unknown as { prepare: typeof db.prepare }).prepare = ((sql: string) => {
        count++;
        return origPrepare(sql);
      }) as typeof db.prepare;
      try {
        const result = await fn();
        return { count, result };
      } finally {
        (db as unknown as { prepare: typeof db.prepare }).prepare = origPrepare;
      }
    };

    // =========================================================================
    // P01: Eliminate N+1 queries in Visit & Ticket History Lists
    // =========================================================================
    const patP01Res = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombres: 'Lucía',
        apellidos: 'Rendimiento',
        telefono: '6278001122',
        fecha_registro: '2026-01-01',
      }),
    });
    assert.strictEqual(patP01Res.status, 201);
    const { patient: patP01 } = (await patP01Res.json()) as { patient: { id: number } };

    const seedVisits = (startIdx: number, count: number) => {
      const insVisit = db.prepare(
        `INSERT INTO visits (patient_id, fecha, motivo_consulta, diagnostico, estado_clinico, signed_by, signed_at)
         VALUES (?, ?, ?, 'Control', 'firmada', 1, '2026-02-01 10:00:00')`
      );
      const insPhoto = db.prepare(
        `INSERT INTO visit_photos (visit_id, patient_id, momento, file_path, nota)
         VALUES (?, ?, ?, ?, ?)`
      );
      const insComp = db.prepare(
        `INSERT INTO photo_comparisons (patient_id, visit_id, titulo, nota, file_path, created_by)
         VALUES (?, ?, ?, 'Comp', 'comparisons/mock.png', 1)`
      );
      const insAmend = db.prepare(
        `INSERT INTO visit_amendments (visit_id, amended_by, motivo, previous_snapshot_json)
         VALUES (?, 1, ?, '{}')`
      );
      const tx = db.transaction(() => {
        for (let i = startIdx; i < startIdx + count; i++) {
          const day = String((i % 28) + 1).padStart(2, '0');
          const month = String((Math.floor(i / 28) % 12) + 1).padStart(2, '0');
          const visitId = Number(
            insVisit.run(patP01.id, `2026-${month}-${day}`, `Consulta #${i}`).lastInsertRowid
          );
          // Insert despues first, then antes, to verify exact sort order (antes before despues)
          insPhoto.run(visitId, patP01.id, 'despues', `photos/v${visitId}_d.jpg`, `Despues ${i}`);
          insPhoto.run(visitId, patP01.id, 'antes', `photos/v${visitId}_a.jpg`, `Antes ${i}`);
          insComp.run(patP01.id, visitId, `Comparativa ${i}`);
          insAmend.run(visitId, `Enmienda ${i}`);
        }
      });
      tx();
    };

    seedVisits(0, 10);
    const visits10 = await countPrepares(async () => {
      const r = await fetch(`${baseUrl}/api/patients/${patP01.id}/visits`, { headers: podHeaders });
      assert.strictEqual(r.status, 200);
      return (await r.json()) as {
        visits: Array<{
          id: number;
          photos: Array<{ momento: string }>;
          comparisons: Array<{ titulo: string }>;
          amendments: Array<{ motivo: string }>;
        }>;
      };
    });
    assert.strictEqual(visits10.result.visits.length, 10);

    // Seed 90 more visits -> total 100 visits
    seedVisits(10, 90);
    const visits100 = await countPrepares(async () => {
      const r = await fetch(`${baseUrl}/api/patients/${patP01.id}/visits`, { headers: podHeaders });
      assert.strictEqual(r.status, 200);
      return (await r.json()) as {
        visits: Array<{
          id: number;
          photos: Array<{ momento: string }>;
          comparisons: Array<{ titulo: string }>;
          amendments: Array<{ motivo: string }>;
        }>;
      };
    });
    assert.strictEqual(visits100.result.visits.length, 100);
    assert.strictEqual(
      visits100.count,
      visits10.count,
      `P01: Visit hydration SQL prepares must be O(1) constant (10 visits=${visits10.count}, 100 visits=${visits100.count})`
    );
    for (const v of visits100.result.visits) {
      assert.strictEqual(v.photos.length, 2);
      assert.strictEqual(v.photos[0].momento, 'antes', 'P01: Batch photo sort must keep antes before despues');
      assert.strictEqual(v.photos[1].momento, 'despues');
      assert.strictEqual(v.comparisons.length, 1);
      assert.strictEqual(v.amendments.length, 1);
    }

    // Ticket batch hydration: 10 tickets vs 150 tickets
    const seedTickets = (patientId: number, fecha: string, startIdx: number, count: number) => {
      const insTk = db.prepare(
        `INSERT INTO tickets (
           folio, patient_id, fecha, subtotal, descuento, uso_recompensa_lealtad,
           total, monto_pagado, saldo_generado, metodo_pago, desglose_pago_json,
           created_by, estado
         ) VALUES (?, ?, ?, 10, 0, 0, 10, 10, 0, 'efectivo', '{"efectivo":10,"tarjeta":0,"transferencia":0}', 1, 'activo')`
      );
      const insItem = db.prepare(
        `INSERT INTO ticket_items (ticket_id, item_tipo, reference_id, descripcion, cantidad, precio_unitario, subtotal)
         VALUES (?, 'servicio', 1, ?, 1, 5, 5)`
      );
      const tx = db.transaction(() => {
        for (let i = startIdx; i < startIdx + count; i++) {
          const folio = `TK-${fecha.replace(/-/g, '')}-P${patientId}-${String(i).padStart(4, '0')}`;
          const tkId = Number(insTk.run(folio, patientId, fecha).lastInsertRowid);
          insItem.run(tkId, `Servicio A #${i}`);
          insItem.run(tkId, `Servicio B #${i}`);
        }
      });
      tx();
    };

    seedTickets(patP01.id, '2026-06-01', 0, 10);
    const tickets10 = await countPrepares(async () => {
      const r = await fetch(`${baseUrl}/api/billing/tickets?patient_id=${patP01.id}&limit=150`, {
        headers: podHeaders,
      });
      assert.strictEqual(r.status, 200);
      return (await r.json()) as {
        tickets: Array<{ id: number; items: Array<{ descripcion: string }> }>;
        total: number;
      };
    });
    assert.strictEqual(tickets10.result.tickets.length, 10);

    seedTickets(patP01.id, '2026-06-01', 10, 140);
    const tickets150 = await countPrepares(async () => {
      const r = await fetch(`${baseUrl}/api/billing/tickets?patient_id=${patP01.id}&limit=150`, {
        headers: podHeaders,
      });
      assert.strictEqual(r.status, 200);
      return (await r.json()) as {
        tickets: Array<{ id: number; items: Array<{ descripcion: string }> }>;
        total: number;
      };
    });
    assert.strictEqual(tickets150.result.tickets.length, 150);
    assert.strictEqual(
      tickets150.count,
      tickets10.count,
      `P01: Ticket hydration SQL prepares must be O(1) constant (10 tickets=${tickets10.count}, 150 tickets=${tickets150.count})`
    );
    for (const tk of tickets150.result.tickets) {
      assert.strictEqual(tk.items.length, 2);
    }
    console.log(
      `[verify-v168] PASS P01: O(1) batch hydration verified (visits prepares=${visits100.count}, tickets prepares=${tickets150.count}).`
    );

    // =========================================================================
    // P02: Stable pagination & total counts across Tickets, Debt Payments & Expenses
    // =========================================================================
    const pageDate = '2026-06-15';
    const patP02Res = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombres: 'Mario',
        apellidos: 'Paginado',
        telefono: '6278002233',
        fecha_registro: '2026-01-01',
      }),
    });
    const { patient: patP02 } = (await patP02Res.json()) as { patient: { id: number } };

    // 151 same-day tickets ($10 each = $1,510)
    seedTickets(patP02.id, pageDate, 0, 151);

    // 151 same-day debt payments ($5 each = $755)
    const insDp = db.prepare(
      `INSERT INTO debt_payments (patient_id, ticket_id, fecha, monto, metodo_pago, nota, estado)
       VALUES (?, NULL, ?, 5, 'efectivo', ?, 'activo')`
    );
    // 201 same-day expenses ($3 each = $603)
    const insExp = db.prepare(
      `INSERT INTO expenses (fecha, categoria, descripcion, monto, metodo_pago)
       VALUES (?, 'Insumos', ?, 3, 'efectivo')`
    );
    db.transaction(() => {
      for (let i = 0; i < 151; i++) {
        insDp.run(patP02.id, pageDate, `Abono #${i}`);
      }
      for (let i = 0; i < 201; i++) {
        insExp.run(pageDate, `Gasto #${i}`);
      }
    })();

    // Page tickets (150 + 1 = 151)
    const tkPage1 = (await (
      await fetch(`${baseUrl}/api/billing/tickets?from=${pageDate}&to=${pageDate}&limit=150&offset=0`, {
        headers: podHeaders,
      })
    ).json()) as {
      tickets: Array<{ id: number; monto_pagado: number }>;
      total: number;
      limit: number;
      offset: number;
      has_more: boolean;
    };
    assert.strictEqual(tkPage1.total, 151);
    assert.strictEqual(tkPage1.tickets.length, 150);
    assert.strictEqual(tkPage1.has_more, true);

    const tkPage2 = (await (
      await fetch(`${baseUrl}/api/billing/tickets?from=${pageDate}&to=${pageDate}&limit=150&offset=150`, {
        headers: podHeaders,
      })
    ).json()) as {
      tickets: Array<{ id: number; monto_pagado: number }>;
      total: number;
      limit: number;
      offset: number;
      has_more: boolean;
    };
    assert.strictEqual(tkPage2.total, 151);
    assert.strictEqual(tkPage2.tickets.length, 1);
    assert.strictEqual(tkPage2.has_more, false);

    const allPagedTickets = [...tkPage1.tickets, ...tkPage2.tickets];
    const uniqueTkIds = new Set(allPagedTickets.map((t) => t.id));
    assert.strictEqual(uniqueTkIds.size, 151, 'P02: Paginating tickets must yield all 151 unique IDs with zero duplicates/gaps');
    const pagedTkSum = allPagedTickets.reduce((s, t) => s + t.monto_pagado, 0);

    // Page debt payments (150 + 1 = 151)
    const dpPage1 = (await (
      await fetch(`${baseUrl}/api/billing/debt-payments?from=${pageDate}&to=${pageDate}&limit=150&offset=0`, {
        headers: podHeaders,
      })
    ).json()) as { payments: Array<{ id: number; monto: number }>; total: number; has_more: boolean };
    const dpPage2 = (await (
      await fetch(`${baseUrl}/api/billing/debt-payments?from=${pageDate}&to=${pageDate}&limit=150&offset=150`, {
        headers: podHeaders,
      })
    ).json()) as { payments: Array<{ id: number; monto: number }>; total: number; has_more: boolean };
    assert.strictEqual(dpPage1.total, 151);
    assert.strictEqual(dpPage1.payments.length, 150);
    assert.strictEqual(dpPage1.has_more, true);
    assert.strictEqual(dpPage2.payments.length, 1);
    assert.strictEqual(dpPage2.has_more, false);
    const allPagedDp = [...dpPage1.payments, ...dpPage2.payments];
    assert.strictEqual(new Set(allPagedDp.map((p) => p.id)).size, 151);
    const pagedDpSum = allPagedDp.reduce((s, p) => s + p.monto, 0);

    // Page expenses (200 + 1 = 201)
    const expPage1 = (await (
      await fetch(`${baseUrl}/api/billing/expenses?from=${pageDate}&to=${pageDate}&limit=200&offset=0`, {
        headers: podHeaders,
      })
    ).json()) as { expenses: Array<{ id: number; monto: number }>; total: number; has_more: boolean };
    const expPage2 = (await (
      await fetch(`${baseUrl}/api/billing/expenses?from=${pageDate}&to=${pageDate}&limit=200&offset=200`, {
        headers: podHeaders,
      })
    ).json()) as { expenses: Array<{ id: number; monto: number }>; total: number; has_more: boolean };
    assert.strictEqual(expPage1.total, 201);
    assert.strictEqual(expPage1.expenses.length, 200);
    assert.strictEqual(expPage1.has_more, true);
    assert.strictEqual(expPage2.expenses.length, 1);
    assert.strictEqual(expPage2.has_more, false);
    const allPagedExp = [...expPage1.expenses, ...expPage2.expenses];
    assert.strictEqual(new Set(allPagedExp.map((e) => e.id)).size, 201);
    const pagedExpSum = allPagedExp.reduce((s, e) => s + e.monto, 0);

    // Reconcile 100% with Corte de Caja on pageDate
    const corte = (await (
      await fetch(`${baseUrl}/api/billing/cash-register?from=${pageDate}&to=${pageDate}`, {
        headers: podHeaders,
      })
    ).json()) as {
      ingresos_tickets: { total: number };
      ingresos_abonos: { total: number };
      gastos: { total: number };
      balance_neto: { total: number };
    };
    assert.strictEqual(pagedTkSum, corte.ingresos_tickets.total, 'P02: Paged tickets total must match Corte de Caja ($1,510)');
    assert.strictEqual(pagedDpSum, corte.ingresos_abonos.total, 'P02: Paged debt payments total must match Corte de Caja ($755)');
    assert.strictEqual(pagedExpSum, corte.gastos.total, 'P02: Paged expenses total must match Corte de Caja ($603)');
    assert.strictEqual(corte.balance_neto.total, 1510 + 755 - 603);
    console.log('[verify-v168] PASS P02: Stable pagination & Corte reconciliation verified across 151 tickets, 151 abonos & 201 expenses.');

    // =========================================================================
    // P03: Unified normalized phone storage, indexing & search
    // =========================================================================
    const createTelPatient = async (nombres: string, apellidos: string, telefono: string) => {
      const r = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ nombres, apellidos, telefono, fecha_registro: '2026-06-01' }),
      });
      assert.strictEqual(r.status, 201);
      return ((await r.json()) as { patient: { id: number; telefono: string } }).patient;
    };

    const pDot = await createTelPatient('Nora', 'Puntos', '555.555.5511');
    const pPrefix = await createTelPatient('Pablo', 'Prefijo', '+52 (555) 555-5511');
    const pFamily = await createTelPatient('Queta', 'Familia', '(555) 555-5511');

    // Original formatted telefono display string must be preserved untouched
    assert.strictEqual(pDot.telefono, '555.555.5511');
    assert.strictEqual(pPrefix.telefono, '+52 (555) 555-5511');
    assert.strictEqual(pFamily.telefono, '(555) 555-5511');

    // telefono_digits column must store stripped digits
    const digitRows = db
      .prepare('SELECT id, telefono_digits FROM patients WHERE id IN (?, ?, ?)')
      .all(pDot.id, pPrefix.id, pFamily.id) as Array<{ id: number; telefono_digits: string }>;
    const digitMap = new Map(digitRows.map((r) => [r.id, r.telefono_digits]));
    assert.strictEqual(digitMap.get(pDot.id), '5555555511');
    assert.strictEqual(digitMap.get(pPrefix.id), '525555555511');
    assert.strictEqual(digitMap.get(pFamily.id), '5555555511');

    // Search GET /api/patients with 5555555511, 555.555, and +525555555511
    for (const q of ['5555555511', '555.555', '+525555555511']) {
      const res = await fetch(`${baseUrl}/api/patients?q=${encodeURIComponent(q)}`, {
        headers: podHeaders,
      });
      assert.strictEqual(res.status, 200);
      const { patients } = (await res.json()) as { patients: Array<{ id: number }> };
      const ids = new Set(patients.map((p) => p.id));
      assert.ok(ids.has(pDot.id), `P03: Patients search "${q}" must find 555.555.5511`);
      assert.ok(ids.has(pPrefix.id), `P03: Patients search "${q}" must find +52 (555) 555-5511`);
      assert.ok(ids.has(pFamily.id), `P03: Patients search "${q}" must find shared family (555) 555-5511`);
    }

    // Duplicate detection via BOTH /api/patients/duplicates and /api/patients/check-duplicate
    for (const endpoint of ['/api/patients/duplicates', '/api/patients/check-duplicate']) {
      const dupRes = await fetch(
        `${baseUrl}${endpoint}?telefono=${encodeURIComponent('+52 555.555.5511')}`,
        { headers: podHeaders }
      );
      assert.strictEqual(dupRes.status, 200);
      const { duplicates } = (await dupRes.json()) as { duplicates: Array<{ id: number }> };
      const dupIds = new Set(duplicates.map((d) => d.id));
      assert.ok(dupIds.has(pDot.id) && dupIds.has(pPrefix.id) && dupIds.has(pFamily.id), `P03: ${endpoint} must match all 3 formatted variants`);
    }

    // Appointments phone search via GET /api/appointments?q=...
    for (const pid of [pDot.id, pPrefix.id, pFamily.id]) {
      const ar = await fetch(`${baseUrl}/api/appointments`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          patient_id: pid,
          fecha_hora: '2026-07-10T10:00',
          motivo: 'Control teléfono',
          origen: 'telefono',
        }),
      });
      assert.strictEqual(ar.status, 201);
    }

    for (const q of ['5555555511', '555.555', '+525555555511']) {
      const apRes = await fetch(
        `${baseUrl}/api/appointments?date=2026-07-10&q=${encodeURIComponent(q)}`,
        { headers: podHeaders }
      );
      assert.strictEqual(apRes.status, 200);
      const { appointments } = (await apRes.json()) as {
        appointments: Array<{ patient_id: number }>;
      };
      const pids = new Set(appointments.map((a) => a.patient_id));
      assert.ok(pids.has(pDot.id) && pids.has(pPrefix.id) && pids.has(pFamily.id), `P03: Appointments search "${q}" must find all 3 patients`);
    }

    // Simulate pre-v1.6.8 legacy row with NULL telefono_digits -> verify migration backfill on initDb()
    const legacyId = Number(
      db
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro, telefono, telefono_digits)
           VALUES ('Legado', 'Rosa', '2025-01-01', '627.123.4567', NULL)`
        )
        .run().lastInsertRowid
    );
    await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    serverHandle = null;
    closeDb();

    initDb(tempDir);
    const backfilled = getDb()
      .prepare('SELECT telefono, telefono_digits FROM patients WHERE id = ?')
      .get(legacyId) as { telefono: string; telefono_digits: string | null };
    assert.strictEqual(backfilled.telefono, '627.123.4567', 'P03: Migration must preserve formatted display telefono');
    assert.strictEqual(backfilled.telefono_digits, '6271234567', 'P03: Migration must backfill telefono_digits');
    console.log('[verify-v168] PASS P03: Unified normalized phone storage, indexing, search & migration backfill verified.');

    console.log('[verify-v168] ALL 3 SEARCH, PAGINATION & PERFORMANCE CHECKS (P01-P03) PASSED.');
  } finally {
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

runPerfSearchV168Verification().catch((err) => {
  console.error('[verify-v168] FAILED:', err);
  process.exit(1);
});
