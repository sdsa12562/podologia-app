import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startEmbeddedServer, type StartedServer } from '../app';
import { closeDb, getDb, initDb, setSetting } from '../db';
import {
  setBillingTodayOverrideForTest,
  setTicketPdfGeneratorForTest,
} from '../routes/billing';
import { buildVisitCompletePdfInput } from '../routes/visits';

function isoToday(offsetDays = 0): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

async function runFinancialV166Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v166-'));
  let serverHandle: StartedServer | null = null;

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ port: 0, host: '127.0.0.1' });
    const baseUrl = serverHandle.url;

    const login = async (username: string, password: string): Promise<string> => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      assert.strictEqual(res.status, 200, `Login failed for ${username}`);
      const data = (await res.json()) as { token: string };
      return data.token;
    };

    const podToken = await login('podologa', 'podologia123');
    const asisToken = await login('asistente', 'asistente123');
    const podHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${podToken}`,
    };
    const asisHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${asisToken}`,
    };

    const createPatient = async (
      nombres: string,
      apellidos: string,
      telefono: string,
      extra: Record<string, unknown> = {}
    ): Promise<{ id: number; es_vip: number; saldo_pendiente: number }> => {
      const res = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          nombres,
          apellidos,
          telefono,
          fecha_registro: isoToday(),
          ...extra,
        }),
      });
      assert.strictEqual(res.status, 201, `Create patient ${nombres} failed`);
      const json = (await res.json()) as {
        patient: { id: number; es_vip: number; saldo_pendiente: number };
      };
      return json.patient;
    };

    // Fetch catalog service + create a test retail product with ample stock
    const svcsRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    assert.strictEqual(svcsRes.status, 200);
    const { services } = (await svcsRes.json()) as {
      services: Array<{ id: number; nombre: string; precio_base: number; precio_vip: number | null }>;
    };
    assert.ok(services.length > 0);
    const svc = services[0];

    const prodRes = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombre: 'Crema Podológica F166',
        tipo: 'producto_venta',
        categoria: 'Cremas',
        precio_venta: 50,
        costo_unitario: 20,
        stock_actual: 100,
        stock_minimo: 10,
      }),
    });
    assert.strictEqual(prodRes.status, 201);
    const { item: prod } = (await prodRes.json()) as {
      item: { id: number; nombre: string; precio_venta: number; stock_actual: number };
    };

    // =========================================================================
    // F01: Enforce ticket active status & exact remaining ticket balance inside payTx
    // =========================================================================
    const patF01 = await createPatient('Ana', 'Saldo Estricto', '6671010101');

    // Ticket A: $25 unpaid
    const tkF01ARes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF01.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Curación', cantidad: 1, precio_unitario: 25 }],
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(tkF01ARes.status, 201);
    const { ticket: tkF01A } = (await tkF01ARes.json()) as { ticket: { id: number } };

    // Ticket B: $100 unpaid
    const tkF01BRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF01.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Quiropodia', cantidad: 1, precio_unitario: 100 }],
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(tkF01BRes.status, 201);
    const { ticket: tkF01B } = (await tkF01BRes.json()) as { ticket: { id: number } };
    assert.ok(tkF01B.id > 0);

    // $90 abono against $25 Ticket A MUST be rejected (400) even though total patient debt is $125!
    const overAbonoRes = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF01.id,
        ticket_id: tkF01A.id,
        monto: 90,
        metodo_pago: 'efectivo',
        idempotency_key: 'f01-over-abono',
      }),
    });
    assert.strictEqual(overAbonoRes.status, 400, 'F01: Abono exceeding linked ticket remaining balance must return 400');
    const overAbonoJson = (await overAbonoRes.json()) as { error: string };
    assert.ok(overAbonoJson.error.includes('25.00'), 'F01: Error must state exact remaining ticket balance ($25.00)');

    // Void Ticket A ($25) -> Ticket B's $100 debt MUST remain completely intact!
    const voidF01ARes = await fetch(`${baseUrl}/api/billing/tickets/${tkF01A.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Anulación prueba F01' }),
    });
    assert.strictEqual(voidF01ARes.status, 200);
    const voidF01AJson = (await voidF01ARes.json()) as { patient: { saldo_pendiente: number } };
    assert.strictEqual(voidF01AJson.patient.saldo_pendiente, 100, 'F01: Voiding $25 ticket must leave $100 ticket debt untouched');

    // Abono against cancelled Ticket A MUST be rejected (409)
    const cancelledAbonoRes = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF01.id,
        ticket_id: tkF01A.id,
        monto: 10,
        metodo_pago: 'efectivo',
        idempotency_key: 'f01-cancelled-abono',
      }),
    });
    assert.strictEqual(cancelledAbonoRes.status, 409, 'F01: Abono against cancelled ticket must be rejected with 409');
    console.log('[verify-v166] PASS F01: Ticket balance cap, cancelled-ticket abono block & isolated debt void verified.');

    // =========================================================================
    // F02: Guard unallocated general abonos on ticket void ('credit' vs 'refund')
    // =========================================================================
    const patF02Credit = await createPatient('Bruno', 'Abono General Credito', '6671020201');
    const tkF02CRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF02Credit.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Servicio', cantidad: 1, precio_unitario: 100 }],
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(tkF02CRes.status, 201);
    const { ticket: tkF02C } = (await tkF02CRes.json()) as { ticket: { id: number } };

    // Pay $60 general unallocated abono (ticket_id: null)
    const genAbono1 = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF02Credit.id,
        ticket_id: null,
        monto: 60,
        metodo_pago: 'efectivo',
        nota: 'Abono general sin ticket',
        idempotency_key: 'f02-gen-abono-1',
      }),
    });
    assert.strictEqual(genAbono1.status, 201);

    // Voiding the only $100 ticket without unallocated_resolution MUST return 409!
    const voidOverflowBlocked = await fetch(`${baseUrl}/api/billing/tickets/${tkF02C.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Cancelación con abono general' }),
    });
    assert.strictEqual(voidOverflowBlocked.status, 409, 'F02: Must return 409 when unallocated abonos exceed remaining active debt');
    const overflowBody = (await voidOverflowBlocked.json()) as {
      hasUnallocatedCreditOverflow: boolean;
      excessAmount: number;
    };
    assert.strictEqual(overflowBody.hasUnallocatedCreditOverflow, true);
    assert.strictEqual(overflowBody.excessAmount, 60);

    // Invalid resolution value -> 400
    const badRes = await fetch(`${baseUrl}/api/billing/tickets/${tkF02C.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Cancelación', unallocated_resolution: 'vanish' }),
    });
    assert.strictEqual(badRes.status, 400);

    // Resolve with 'credit' -> records saldo_a_favor = 60
    const voidCreditRes = await fetch(`${baseUrl}/api/billing/tickets/${tkF02C.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Cancelación a saldo a favor', unallocated_resolution: 'credit' }),
    });
    assert.strictEqual(voidCreditRes.status, 200);
    const voidCreditJson = (await voidCreditRes.json()) as {
      saldo_a_favor: number;
      patient: { saldo_pendiente: number; saldo_a_favor: number };
    };
    assert.strictEqual(voidCreditJson.saldo_a_favor, 60);
    assert.strictEqual(voidCreditJson.patient.saldo_a_favor, 60);
    assert.strictEqual(voidCreditJson.patient.saldo_pendiente, 0);

    // Now test 'refund' path on a second patient
    const patF02Refund = await createPatient('Carla', 'Abono General Refund', '6671020202');
    const tkF02RRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF02Refund.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Servicio', cantidad: 1, precio_unitario: 100 }],
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    const { ticket: tkF02R } = (await tkF02RRes.json()) as { ticket: { id: number } };
    await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF02Refund.id,
        ticket_id: null,
        monto: 60,
        metodo_pago: 'tarjeta',
        idempotency_key: 'f02-refund-abono-1',
      }),
    });
    const refundDate = '2026-03-20';
    const voidRefundRes = await fetch(`${baseUrl}/api/billing/tickets/${tkF02R.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Cancelación con devolución',
        unallocated_resolution: 'refund',
        fecha_cancelacion: refundDate,
      }),
    });
    assert.strictEqual(voidRefundRes.status, 200);
    const corteRefund = (await (
      await fetch(`${baseUrl}/api/billing/cash-register?from=${refundDate}&to=${refundDate}`, {
        headers: podHeaders,
      })
    ).json()) as { devoluciones: { tarjeta: number; total: number }; balance_neto: { total: number } };
    assert.strictEqual(corteRefund.devoluciones.tarjeta, 60);
    assert.strictEqual(corteRefund.devoluciones.total, 60);
    assert.strictEqual(corteRefund.balance_neto.total, -60);
    console.log('[verify-v166] PASS F02: Unallocated general abono overflow 409 + credit/refund resolutions verified.');

    // =========================================================================
    // F03: Idempotent debt payments (201 -> 200 replay, 409 mismatch)
    // =========================================================================
    const patF03 = await createPatient('Diego', 'Idem Abono', '6671030303');
    const tkF03Res = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF03.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Servicio', cantidad: 1, precio_unitario: 100 }],
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    const { ticket: tkF03 } = (await tkF03Res.json()) as { ticket: { id: number } };
    const debtIdemKey = `debt-${crypto.randomUUID()}`;
    const debtPayload = {
      patient_id: patF03.id,
      ticket_id: tkF03.id,
      monto: 25,
      metodo_pago: 'efectivo',
      nota: 'Primer abono',
      idempotency_key: debtIdemKey,
    };

    const dp1 = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify(debtPayload),
    });
    assert.strictEqual(dp1.status, 201);
    const dp1Json = (await dp1.json()) as { payment: { id: number }; saldo_pendiente: number };
    assert.strictEqual(dp1Json.saldo_pendiente, 75);

    const dp2 = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify(debtPayload),
    });
    assert.strictEqual(dp2.status, 200, 'F03: Duplicate idempotency_key on debt payment must replay with 200');
    const dp2Json = (await dp2.json()) as {
      payment: { id: number };
      saldo_pendiente: number;
      idempotent_replay: boolean;
    };
    assert.strictEqual(dp2Json.idempotent_replay, true);
    assert.strictEqual(dp2Json.payment.id, dp1Json.payment.id);
    assert.strictEqual(dp2Json.saldo_pendiente, 75, 'F03: Replay must NOT double-deduct debt (balance remains $75)');

    // Mismatched payload on same key -> 409
    const dpMismatch = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ ...debtPayload, monto: 30 }),
    });
    assert.strictEqual(dpMismatch.status, 409, 'F03: Mismatched payload on same debt idempotency_key must return 409');
    console.log('[verify-v166] PASS F03: Debt payment idempotency replay (200) & mismatch rejection (409) verified.');

    // =========================================================================
    // F04: Strict boolean validation on force_reverse_abonos + reconfirmation guard
    // =========================================================================
    const badStrFalse = await fetch(`${baseUrl}/api/billing/tickets/${tkF03.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Prueba string false', force_reverse_abonos: 'false' }),
    });
    assert.strictEqual(badStrFalse.status, 400, 'F04: String "false" for force_reverse_abonos must be rejected with 400');

    const badNumTrue = await fetch(`${baseUrl}/api/billing/tickets/${tkF03.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Prueba number 1', force_reverse_abonos: 1 }),
    });
    assert.strictEqual(badNumTrue.status, 400, 'F04: Numeric 1 for force_reverse_abonos must be rejected with 400');

    const literalFalse = await fetch(`${baseUrl}/api/billing/tickets/${tkF03.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Prueba literal false', force_reverse_abonos: false }),
    });
    assert.strictEqual(literalFalse.status, 409, 'F04: Literal boolean false must return 409 when linked abonos exist');

    // Stale expected_abonos_total -> 409 reconfirmation guard
    const staleReconfirm = await fetch(`${baseUrl}/api/billing/tickets/${tkF03.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Prueba reconfirmación desactualizada',
        force_reverse_abonos: true,
        expected_abono_ids: [dp1Json.payment.id],
        expected_abonos_total: 10,
      }),
    });
    assert.strictEqual(staleReconfirm.status, 409, 'F04: Mismatched expected_abonos_total must require reconfirmation (409)');

    // Exact literal boolean true + matching snapshot -> 200
    const literalTrue = await fetch(`${baseUrl}/api/billing/tickets/${tkF03.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Cancelación confirmada F04',
        force_reverse_abonos: true,
        expected_abono_ids: [dp1Json.payment.id],
        expected_abonos_total: 25,
      }),
    });
    assert.strictEqual(literalTrue.status, 200, 'F04: Literal boolean true with matching snapshot must approve void');
    console.log('[verify-v166] PASS F04: Strict boolean force_reverse_abonos & reconfirmation guard verified.');

    // =========================================================================
    // F05: Immutable cash movements in Corte de Caja across Day 1, Day 2, Day 3
    // =========================================================================
    const patF05 = await createPatient('Elena', 'Corte Inmutable', '6671050505');
    const day1 = '2026-04-01';
    const day2 = '2026-04-02';
    const day3 = '2026-04-03';

    const tkDay1Res = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF05.id,
        fecha: day1,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Quiropodia F05', cantidad: 1, precio_unitario: 100 }],
        monto_pagado: 50,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(tkDay1Res.status, 201);
    const { ticket: tkDay1 } = (await tkDay1Res.json()) as { ticket: { id: number } };

    const abDay2Res = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF05.id,
        ticket_id: tkDay1.id,
        fecha: day2,
        monto: 20,
        metodo_pago: 'efectivo',
        idempotency_key: 'f05-day2-abono',
      }),
    });
    assert.strictEqual(abDay2Res.status, 201);
    const { payment: abDay2 } = (await abDay2Res.json()) as { payment: { id: number } };

    // Void on Day 3
    const voidDay3Res = await fetch(`${baseUrl}/api/billing/tickets/${tkDay1.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Devolución en Día 3',
        force_reverse_abonos: true,
        expected_abono_ids: [abDay2.id],
        expected_abonos_total: 20,
        fecha_cancelacion: day3,
      }),
    });
    assert.strictEqual(voidDay3Res.status, 200);

    // Verify historical debt_payment row was soft-reverted (NOT deleted)
    const abRow = getDb()
      .prepare('SELECT estado, revertido_motivo FROM debt_payments WHERE id = ?')
      .get(abDay2.id) as { estado: string; revertido_motivo: string | null } | undefined;
    assert.ok(abRow, 'F05: Linked debt_payment must NOT be deleted on void');
    assert.strictEqual(abRow!.estado, 'revertido');

    const getCorte = async (from: string, to: string) => {
      const r = await fetch(`${baseUrl}/api/billing/cash-register?from=${from}&to=${to}`, {
        headers: podHeaders,
      });
      assert.strictEqual(r.status, 200);
      return (await r.json()) as {
        voided_tickets_count: number;
        ingresos_tickets: { total: number; efectivo: number };
        ingresos_abonos: { total: number; efectivo: number };
        ingresos_totales: { total: number; efectivo: number };
        devoluciones: { total: number; efectivo: number };
        refundTotals: { total: number; efectivo: number };
        ventas_netas_activas: { count: number; total: number };
        balance_neto: { total: number; efectivo: number };
      };
    };

    const cDay1 = await getCorte(day1, day1);
    assert.strictEqual(cDay1.ingresos_tickets.total, 50, 'F05: Day 1 drawer inflow ($50) must be preserved');
    assert.strictEqual(cDay1.balance_neto.total, 50, 'F05: Day 1 balance_neto must remain $50');
    assert.strictEqual(cDay1.ventas_netas_activas.total, 0, 'F05: Day 1 active sales exclude cancelled ticket');
    assert.strictEqual(cDay1.voided_tickets_count, 1);

    const cDay2 = await getCorte(day2, day2);
    assert.strictEqual(cDay2.ingresos_abonos.total, 20, 'F05: Day 2 abono drawer inflow ($20) must be preserved');
    assert.strictEqual(cDay2.balance_neto.total, 20, 'F05: Day 2 balance_neto must remain $20');

    const cDay3 = await getCorte(day3, day3);
    assert.strictEqual(cDay3.refundTotals.total, 70, 'F05: Day 3 must record $70 reversing refund outflow');
    assert.strictEqual(cDay3.balance_neto.total, -70, 'F05: Day 3 net drawer flow must be -$70');

    const cAll = await getCorte(day1, day3);
    assert.strictEqual(cAll.ingresos_totales.total, 70);
    assert.strictEqual(cAll.refundTotals.total, 70);
    assert.strictEqual(cAll.balance_neto.total, 0, 'F05: Combined 3-day drawer flow must reconcile to $0.00');
    assert.strictEqual(cAll.ventas_netas_activas.total, 0);
    console.log('[verify-v166] PASS F05: Immutable Corte de Caja Day-1/Day-2 inflows & Day-3 -$70 refund verified.');

    // =========================================================================
    // F06: Invalidate cached ticket PDF on void & never serve stale receipt
    // =========================================================================
    const patF06 = await createPatient('Fernanda', 'Pdf Obsoleto', '6671060606');
    const tkF06Res = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF06.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Servicio F06', cantidad: 1, precio_unitario: 120 }],
        monto_pagado: 120,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(tkF06Res.status, 201);
    const { ticket: tkF06 } = (await tkF06Res.json()) as { ticket: { id: number; pdf_path: string } };

    // Simulate PDF restamp failure during void
    setTicketPdfGeneratorForTest(async () => {
      throw new Error('Simulated EBUSY lock on PDF during void');
    });
    try {
      const voidF06Res = await fetch(`${baseUrl}/api/billing/tickets/${tkF06.id}/void`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ motivo: 'Cancelación con bloqueo PDF' }),
      });
      assert.strictEqual(voidF06Res.status, 200);
      const voidF06Json = (await voidF06Res.json()) as { pdf_warning?: boolean };
      assert.strictEqual(voidF06Json.pdf_warning, true);

      const staleRow = getDb()
        .prepare('SELECT pdf_stale, pdf_rendered_estado FROM tickets WHERE id = ?')
        .get(tkF06.id) as { pdf_stale: number; pdf_rendered_estado: string | null };
      assert.strictEqual(staleRow.pdf_stale, 1, 'F06: Failed PDF restamp on void must leave pdf_stale = 1');

      // While PDF generator STILL fails, GET /pdf MUST return 503 (NEVER stale un-watermarked bytes!)
      const lockedPdfRes = await fetch(`${baseUrl}/api/billing/tickets/${tkF06.id}/pdf`, {
        headers: podHeaders,
      });
      assert.strictEqual(
        lockedPdfRes.status,
        503,
        'F06: GET /tickets/:id/pdf must return 503 when cancelled PDF cannot be regenerated'
      );
    } finally {
      setTicketPdfGeneratorForTest(null);
    }

    // Once unblocked, GET /pdf regenerates watermarked CANCELADO PDF & clears pdf_stale = 0
    const regenPdfRes = await fetch(`${baseUrl}/api/billing/tickets/${tkF06.id}/pdf`, {
      headers: podHeaders,
    });
    assert.strictEqual(regenPdfRes.status, 200);
    const regenBuf = Buffer.from(await regenPdfRes.arrayBuffer());
    assert.strictEqual(regenBuf.subarray(0, 5).toString('utf8'), '%PDF-');
    const cleanRow = getDb()
      .prepare('SELECT pdf_stale, pdf_rendered_estado FROM tickets WHERE id = ?')
      .get(tkF06.id) as { pdf_stale: number; pdf_rendered_estado: string | null };
    assert.strictEqual(cleanRow.pdf_stale, 0, 'F06: Successful regeneration must clear pdf_stale = 0');
    assert.strictEqual(cleanRow.pdf_rendered_estado, 'cancelado');
    console.log('[verify-v166] PASS F06: Voided ticket PDF invalidation, 503 lock protection & regeneration verified.');

    // =========================================================================
    // F07: Reject new charges linked to voided consultations (409)
    // =========================================================================
    const patF07 = await createPatient('Gabriel', 'Consulta Anulada', '6671070707');
    const vF07Res = await fetch(`${baseUrl}/api/patients/${patF07.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoToday(),
        motivo_consulta: 'Consulta luego anulada',
        diagnostico: 'Control',
      }),
    });
    assert.strictEqual(vF07Res.status, 201);
    const { visit: vF07 } = (await vF07Res.json()) as { visit: { id: number } };

    const voidVF07 = await fetch(`${baseUrl}/api/visits/${vF07.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Error de expediente' }),
    });
    assert.strictEqual(voidVF07.status, 200);

    const stockBeforeF07 = (
      getDb().prepare('SELECT stock_actual FROM inventory_items WHERE id = ?').get(prod.id) as {
        stock_actual: number;
      }
    ).stock_actual;

    const chargeVoidVisitRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF07.id,
        visit_id: vF07.id,
        items: [
          { item_tipo: 'servicio', reference_id: svc.id, descripcion: svc.nombre, cantidad: 1, precio_unitario: 100 },
          { item_tipo: 'producto', reference_id: prod.id, descripcion: prod.nombre, cantidad: 2, precio_unitario: 50 },
        ],
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(chargeVoidVisitRes.status, 409, 'F07: Charging a voided consultation must return 409 Conflict');

    const stockAfterF07 = (
      getDb().prepare('SELECT stock_actual FROM inventory_items WHERE id = ?').get(prod.id) as {
        stock_actual: number;
      }
    ).stock_actual;
    const patF07Row = getDb()
      .prepare('SELECT saldo_pendiente, contador_lealtad FROM patients WHERE id = ?')
      .get(patF07.id) as { saldo_pendiente: number; contador_lealtad: number };
    assert.strictEqual(stockAfterF07, stockBeforeF07, 'F07: Rejected charge must not deduct stock');
    assert.strictEqual(patF07Row.saldo_pendiente, 0, 'F07: Rejected charge must not add debt');
    assert.strictEqual(patF07Row.contador_lealtad, 0, 'F07: Rejected charge must not add loyalty');

    // Independent product sale (visit_id: null) MUST still succeed
    const standaloneSaleRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF07.id,
        visit_id: null,
        items: [{ item_tipo: 'producto', reference_id: prod.id, descripcion: prod.nombre, cantidad: 1, precio_unitario: 50 }],
        monto_pagado: 50,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(standaloneSaleRes.status, 201);
    console.log('[verify-v166] PASS F07: Voided-consultation billing rejected (409) with zero side effects.');

    // =========================================================================
    // F08: Include ALL active linked tickets in Complete-Visit PDF
    // =========================================================================
    const patF08 = await createPatient('Helena', 'Dos Tickets', '6671080808');
    const vF08Res = await fetch(`${baseUrl}/api/patients/${patF08.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoToday(),
        motivo_consulta: 'Consulta con dos cobros',
        diagnostico: 'Hiperqueratosis',
      }),
    });
    const { visit: vF08 } = (await vF08Res.json()) as { visit: { id: number } };

    // Link Ticket 1 ($100 service)
    const tkF08S = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF08.id,
        visit_id: vF08.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Quiropodia F08', cantidad: 1, precio_unitario: 100 }],
        monto_pagado: 100,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(tkF08S.status, 201);

    // Link Ticket 2 ($50 product)
    const tkF08P = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF08.id,
        visit_id: vF08.id,
        items: [{ item_tipo: 'producto', reference_id: prod.id, descripcion: prod.nombre, cantidad: 1, precio_unitario: 50 }],
        monto_pagado: 50,
        metodo_pago: 'tarjeta',
      }),
    });
    assert.strictEqual(tkF08P.status, 201);

    // Link a 3rd ticket and cancel it -> must be excluded from PDF!
    const tkF08VoidRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF08.id,
        visit_id: vF08.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Duplicado', cantidad: 1, precio_unitario: 75 }],
        monto_pagado: 75,
        metodo_pago: 'efectivo',
      }),
    });
    const { ticket: tkF08Void } = (await tkF08VoidRes.json()) as { ticket: { id: number } };
    await fetch(`${baseUrl}/api/billing/tickets/${tkF08Void.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Ticket duplicado F08' }),
    });

    const builtPdfData = buildVisitCompletePdfInput(vF08.id);
    assert.strictEqual(builtPdfData.status, 200);
    assert.ok(builtPdfData.input);
    assert.strictEqual(builtPdfData.input!.linkedTickets?.length, 2, 'F08: Complete-visit PDF must include ALL active linked tickets');
    assert.strictEqual(builtPdfData.input!.linkedTicketsSummary?.total, 150, 'F08: Combined linked ticket total must equal $150');
    assert.strictEqual(builtPdfData.input!.linkedTicketsSummary?.monto_pagado, 150);

    const completePdfHttp = await fetch(`${baseUrl}/api/visits/${vF08.id}/complete-pdf`, {
      headers: podHeaders,
    });
    assert.strictEqual(completePdfHttp.status, 200);
    const completePdfBuf = Buffer.from(await completePdfHttp.arrayBuffer());
    assert.strictEqual(completePdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');
    console.log('[verify-v166] PASS F08: Complete-visit PDF includes all active linked tickets ($150 combined).');

    // =========================================================================
    // F09: Require eligible clinical service to redeem free-service loyalty reward
    // =========================================================================
    const patF09 = await createPatient('Ivan', 'Lealtad Solo Producto', '6671090909');
    getDb()
      .prepare('UPDATE patients SET contador_lealtad = 6, recompensa_disponible = 1 WHERE id = ?')
      .run(patF09.id);

    const prodOnlyLoyaltyRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF09.id,
        items: [{ item_tipo: 'producto', reference_id: prod.id, descripcion: prod.nombre, cantidad: 1, precio_unitario: 50 }],
        uso_recompensa_lealtad: true,
        monto_pagado: 50,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(
      prodOnlyLoyaltyRes.status,
      400,
      'F09: Redeeming loyalty reward on product-only cart must return 400'
    );
    const patF09After = getDb()
      .prepare('SELECT recompensa_disponible, contador_lealtad FROM patients WHERE id = ?')
      .get(patF09.id) as { recompensa_disponible: number; contador_lealtad: number };
    assert.strictEqual(patF09After.recompensa_disponible, 1, 'F09: Reward must remain intact after rejected product-only redemption');
    assert.strictEqual(patF09After.contador_lealtad, 6);
    console.log('[verify-v166] PASS F09: Product-only loyalty redemption rejected (400) with reward preserved.');

    // =========================================================================
    // F10: Accurate per-ticket loyalty delta & void replay at 2+1
    // =========================================================================
    setSetting('loyalty_threshold', '2');
    const patF10 = await createPatient('Julia', 'Lealtad Delta', '6671101010');

    const buySvc = async (label: string) => {
      const r = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          patient_id: patF10.id,
          items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: label, cantidad: 1, precio_unitario: 200 }],
          monto_pagado: 200,
          metodo_pago: 'efectivo',
        }),
      });
      assert.strictEqual(r.status, 201);
      return (await r.json()) as {
        ticket: { id: number; loyalty_delta: number };
        patient: { contador_lealtad: number; recompensa_disponible: number };
      };
    };

    const lTk1 = await buySvc('Svc 1');
    assert.strictEqual(lTk1.patient.contador_lealtad, 1);
    assert.strictEqual(lTk1.patient.recompensa_disponible, 0);

    const lTk2 = await buySvc('Svc 2');
    assert.strictEqual(lTk2.patient.contador_lealtad, 2);
    assert.strictEqual(lTk2.patient.recompensa_disponible, 1);

    // 3rd paid service while already capped at 2 -> loyalty_delta = 0
    const lTk3 = await buySvc('Svc 3');
    assert.strictEqual(lTk3.patient.contador_lealtad, 2);
    assert.strictEqual(lTk3.patient.recompensa_disponible, 1);
    const lTk3Db = getDb()
      .prepare('SELECT loyalty_delta FROM tickets WHERE id = ?')
      .get(lTk3.ticket.id) as { loyalty_delta: number };
    assert.strictEqual(lTk3Db.loyalty_delta, 0, 'F10: 3rd paid service at 2+1 must store loyalty_delta = 0');

    // Void the 3rd (0-increment) service -> MUST keep contador_lealtad = 2 and recompensa_disponible = 1!
    const voidLTk3 = await fetch(`${baseUrl}/api/billing/tickets/${lTk3.ticket.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Cancelación 3er servicio' }),
    });
    assert.strictEqual(voidLTk3.status, 200);
    const voidLTk3Json = (await voidLTk3.json()) as {
      patient: { contador_lealtad: number; recompensa_disponible: number };
    };
    assert.strictEqual(voidLTk3Json.patient.contador_lealtad, 2, 'F10: Voiding 0-increment 3rd service must keep contador_lealtad = 2');
    assert.strictEqual(voidLTk3Json.patient.recompensa_disponible, 1, 'F10: Voiding 0-increment 3rd service must preserve reward');

    // Now void the 2nd service (leaving only 1 paid service) -> MUST drop to 1 & clear reward = 0!
    const voidLTk2 = await fetch(`${baseUrl}/api/billing/tickets/${lTk2.ticket.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Cancelación 2do servicio' }),
    });
    assert.strictEqual(voidLTk2.status, 200);
    const voidLTk2Json = (await voidLTk2.json()) as {
      patient: { contador_lealtad: number; recompensa_disponible: number };
    };
    assert.strictEqual(voidLTk2Json.patient.contador_lealtad, 1, 'F10: Voiding 2nd of 2 paid services must reduce counter to 1');
    assert.strictEqual(voidLTk2Json.patient.recompensa_disponible, 0, 'F10: Reward must clear when active paid services drop below threshold');
    console.log('[verify-v166] PASS F10: Per-ticket loyalty delta & void replay verified (0-delta preserved, <threshold cleared).');

    // =========================================================================
    // F11: Separate Manual VIP from Calculated Automatic VIP
    // =========================================================================
    // Ensure svc has distinct VIP price so billing confirms VIP status accurately
    await fetch(`${baseUrl}/api/billing/services/${svc.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ nombre: svc.nombre, precio_base: 450, precio_vip: 350, activo: true }),
    });

    const patAutoVip = await createPatient('Karina', 'Auto Vip', '6671111101');
    const patManualVip = await createPatient('Luis', 'Manual Vip', '6671111102', { es_vip: true });

    const createVisitFor = async (pid: number, label: string): Promise<number> => {
      const r = await fetch(`${baseUrl}/api/patients/${pid}/visits`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ fecha: isoToday(), motivo_consulta: label, diagnostico: 'Control' }),
      });
      assert.strictEqual(r.status, 201);
      return ((await r.json()) as { visit: { id: number } }).visit.id;
    };

    const av1 = await createVisitFor(patAutoVip.id, 'V1');
    const av2 = await createVisitFor(patAutoVip.id, 'V2');
    const av3 = await createVisitFor(patAutoVip.id, 'V3');
    assert.ok(av1 && av2 && av3);

    const autoVipBefore = (await (
      await fetch(`${baseUrl}/api/patients/${patAutoVip.id}`, { headers: podHeaders })
    ).json()) as { patient: { es_vip: number; vip_manual: number } };
    assert.strictEqual(autoVipBefore.patient.es_vip, 1, 'F11: 3 signed visits this year grant Auto-VIP');
    assert.strictEqual(autoVipBefore.patient.vip_manual, 0);

    // Void 3rd visit -> Auto-VIP MUST immediately drop to 0 in profile AND billing!
    const voidAv3 = await fetch(`${baseUrl}/api/visits/${av3}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Consulta duplicada F11' }),
    });
    assert.strictEqual(voidAv3.status, 200);

    const autoVipAfter = (await (
      await fetch(`${baseUrl}/api/patients/${patAutoVip.id}`, { headers: podHeaders })
    ).json()) as { patient: { es_vip: number } };
    assert.strictEqual(autoVipAfter.patient.es_vip, 0, 'F11: Voiding 3rd visit must drop Auto-VIP back to 0 in patient profile');

    // In billing, asistente attempting VIP price ($350) MUST now be rejected (403), while base price ($450) succeeds!
    const asisVipTryAfterDrop = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: patAutoVip.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: svc.nombre, cantidad: 1, precio_unitario: 350 }],
        monto_pagado: 350,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(asisVipTryAfterDrop.status, 403, 'F11: Billing must not grant VIP price after Auto-VIP dropped');

    // Manual VIP (vip_manual = 1): create 3 visits & void 1 -> MUST stay VIP!
    await createVisitFor(patManualVip.id, 'MV1');
    await createVisitFor(patManualVip.id, 'MV2');
    const mv3 = await createVisitFor(patManualVip.id, 'MV3');
    await fetch(`${baseUrl}/api/visits/${mv3}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Prueba manual VIP F11' }),
    });
    const manualVipAfter = (await (
      await fetch(`${baseUrl}/api/patients/${patManualVip.id}`, { headers: podHeaders })
    ).json()) as { patient: { es_vip: number; vip_manual: number } };
    assert.strictEqual(manualVipAfter.patient.vip_manual, 1);
    assert.strictEqual(manualVipAfter.patient.es_vip, 1, 'F11: Manually granted VIP must stay VIP after voiding a visit');
    console.log('[verify-v166] PASS F11: Auto-VIP drops on void while manual VIP stays preserved.');

    // =========================================================================
    // F12: Stable checkout idempotency replay across catalog price change,
    //      loyalty threshold change, and midnight rollover when fecha omitted
    // =========================================================================
    const patF12 = await createPatient('Marco', 'Idem Estable', '6671121212');
    const idemF12Key = `f12-${crypto.randomUUID()}`;

    setBillingTodayOverrideForTest('2026-05-10');
    let f12OrigFolio = '';
    let f12OrigId = 0;
    try {
      // Initial checkout as asistente at current base price $450, with fecha OMITTED
      const f12Payload = {
        patient_id: patF12.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: svc.nombre, cantidad: 1, precio_unitario: 450 }],
        monto_pagado: 450,
        metodo_pago: 'efectivo',
        idempotency_key: idemF12Key,
      };
      const f12First = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: asisHeaders,
        body: JSON.stringify(f12Payload),
      });
      assert.strictEqual(f12First.status, 201);
      const f12FirstJson = (await f12First.json()) as { ticket: { id: number; folio: string; total: number } };
      f12OrigFolio = f12FirstJson.ticket.folio;
      f12OrigId = f12FirstJson.ticket.id;

      // Now mutate live state: change catalog price ($450 -> $520), change loyalty_threshold (2 -> 8),
      // AND cross midnight (2026-05-10 -> 2026-05-11)!
      await fetch(`${baseUrl}/api/billing/services/${svc.id}`, {
        method: 'PUT',
        headers: podHeaders,
        body: JSON.stringify({ nombre: svc.nombre, precio_base: 520, precio_vip: 400, activo: true }),
      });
      setSetting('loyalty_threshold', '8');
      setBillingTodayOverrideForTest('2026-05-11');

      // Identical retry as asistente MUST return 200 with original folio & $450 total!
      const f12Retry = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: asisHeaders,
        body: JSON.stringify(f12Payload),
      });
      assert.strictEqual(
        f12Retry.status,
        200,
        'F12: Identical retry after catalog price change, threshold change & midnight rollover must return 200'
      );
      const f12RetryJson = (await f12Retry.json()) as {
        ticket: { id: number; folio: string; total: number };
        idempotent_replay: boolean;
      };
      assert.strictEqual(f12RetryJson.idempotent_replay, true);
      assert.strictEqual(f12RetryJson.ticket.id, f12OrigId);
      assert.strictEqual(f12RetryJson.ticket.folio, f12OrigFolio);
      assert.strictEqual(f12RetryJson.ticket.total, 450);

      // Loyalty redemption retry after loyalty_threshold changes (pre-mutation fingerprint check)
      setSetting('loyalty_threshold', '6');
      const patF12L = await createPatient('Nadia', 'Idem Lealtad', '6671121213');
      getDb()
        .prepare('UPDATE patients SET contador_lealtad = 6, recompensa_disponible = 1 WHERE id = ?')
        .run(patF12L.id);
      const loyalKeyF12 = `f12-loy-${crypto.randomUUID()}`;
      const loyalPayloadF12 = {
        patient_id: patF12L.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: svc.nombre, cantidad: 1, precio_unitario: 520 }],
        uso_recompensa_lealtad: true,
        monto_pagado: 0,
        metodo_pago: 'efectivo',
        idempotency_key: loyalKeyF12,
      };
      const l1 = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify(loyalPayloadF12),
      });
      assert.strictEqual(l1.status, 201);
      const l1Json = (await l1.json()) as { ticket: { id: number; folio: string } };
      // Change threshold from 6 -> 10 AND cross midnight -> retry MUST still replay 200!
      setSetting('loyalty_threshold', '10');
      setBillingTodayOverrideForTest('2026-05-12');
      const l2 = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify(loyalPayloadF12),
      });
      assert.strictEqual(l2.status, 200, 'F12: Loyalty retry after threshold change + midnight rollover must return 200');
      const l2Json = (await l2.json()) as { ticket: { id: number; folio: string }; idempotent_replay: boolean };
      assert.strictEqual(l2Json.idempotent_replay, true);
      assert.strictEqual(l2Json.ticket.id, l1Json.ticket.id);
    } finally {
      setBillingTodayOverrideForTest(null);
      setSetting('loyalty_threshold', '6');
    }
    console.log('[verify-v166] PASS F12: Checkout idempotency replay survives catalog, threshold & midnight changes.');

    // =========================================================================
    // F13: Centavo-exact line pricing (reject >2 decimals, exact subtotal)
    // =========================================================================
    const patF13 = await createPatient('Oscar', 'Centavos Exactos', '6671131313');

    const subCentRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF13.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Prueba 3 decimales', cantidad: 3, precio_unitario: 1.234 }],
        monto_pagado: 3.7,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(subCentRes.status, 400, 'F13: Unit price with >2 decimal places (1.234) must be rejected with 400');

    const subCentDiscRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF13.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Prueba', cantidad: 1, precio_unitario: 100 }],
        descuento: 1.234,
        monto_pagado: 98.76,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(subCentDiscRes.status, 400, 'F13: Discount with >2 decimal places must be rejected with 400');

    const exactCentRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF13.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Tres unidades', cantidad: 3, precio_unitario: 33.33 }],
        monto_pagado: 99.99,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(exactCentRes.status, 201);
    const exactCentJson = (await exactCentRes.json()) as {
      ticket: { subtotal: number; total: number; items: Array<{ cantidad: number; precio_unitario: number; subtotal: number }> };
    };
    const lineItem = exactCentJson.ticket.items[0];
    assert.strictEqual(lineItem.precio_unitario, 33.33);
    assert.strictEqual(lineItem.subtotal, 99.99);
    assert.strictEqual(
      Math.round(lineItem.cantidad * lineItem.precio_unitario * 100),
      Math.round(lineItem.subtotal * 100),
      'F13: cantidad * precio_unitario must equal subtotal to the exact centavo'
    );
    console.log('[verify-v166] PASS F13: Centavo-exact pricing rejects >2 decimals & guarantees exact line totals.');

    // =========================================================================
    // F14: Exact centavo match for mixed payments (zero tolerance)
    // =========================================================================
    const badMixedRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF13.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Mixto impreciso', cantidad: 1, precio_unitario: 100 }],
        monto_pagado: 100,
        metodo_pago: 'mixto',
        desglose_pago: { efectivo: 60, tarjeta: 39.96, transferencia: 0 },
      }),
    });
    assert.strictEqual(
      badMixedRes.status,
      400,
      'F14: Mixed payment $60 + $39.96 ($99.96) for $100.00 must be rejected with 400'
    );

    const exactMixedRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patF13.id,
        items: [{ item_tipo: 'servicio', reference_id: svc.id, descripcion: 'Mixto exacto', cantidad: 1, precio_unitario: 100 }],
        monto_pagado: 100,
        metodo_pago: 'mixto',
        desglose_pago: { efectivo: 60, tarjeta: 40, transferencia: 0 },
      }),
    });
    assert.strictEqual(exactMixedRes.status, 201, 'F14: Exact mixed payment $60 + $40 for $100.00 must succeed');
    console.log('[verify-v166] PASS F14: Exact centavo match for mixed payments verified.');

    console.log('[verify-v166] ALL 14 FINANCIAL INTEGRITY CHECKS (F01-F14) PASSED.');
  } finally {
    setTicketPdfGeneratorForTest(null);
    setBillingTodayOverrideForTest(null);
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

runFinancialV166Verification().catch((err) => {
  console.error('[verify-v166] FAILED:', err);
  process.exit(1);
});
