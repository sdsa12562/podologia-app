/**
 * v1.6.18 Final Financial Lost-Response Hardening Verification Suite
 *
 * Exercises REAL Express + SQLite behavior for every v1.6.18 financial hardening check:
 * 1. Full Astra financial journey (Ticket $450 / paid $150 -> general abono $100 recovered via
 *    GET /debt-payments/by-idempotency/:key after dropped response -> void ticket to $100 credit ->
 *    credit refund $25 recovered via GET /credit-refunds/by-idempotency/:key after dropped response):
 *    strictly 1 abono ($100), debt $200 after abono, final credit $75, and Corte de Caja net cash $75 (NOT $150).
 * 2. POST /api/billing/patients/:id/credit-refund SHA-256 fingerprint validation:
 *    identical replay -> 200 idempotent_replay: true; differing amount, method, motivo or patient -> 409 Conflict.
 * 3. Deliberate repeated operations with fresh keys:
 *    second deliberate $100 abono & second deliberate $25 credit refund both succeed (2 movements each).
 * 4. RBAC & 404 semantics on read-only recovery endpoints:
 *    GET /credit-refunds/by-idempotency/:key -> 403 for asistente, 200/404 for podologa, 401 unauthenticated.
 * 5. Expense idempotency & recovery:
 *    POST /api/billing/expenses (201 -> 200 idempotent_replay -> 409 on payload mismatch -> 201 on fresh key)
 *    + GET /api/billing/expenses/by-idempotency/:key (404 / 200).
 * 6. Frontend contract checks across BillingPage.tsx, PatientDetailPage.tsx & client.ts.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startEmbeddedServer, type StartedServer } from '../app';
import { closeDb, getDb, initDb } from '../db';
import { closeMobileBridgeServer } from '../routes/mobileBridge';

const REPO_ROOT = path.resolve(__dirname, '../../..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function isoToday(): string {
  const dt = new Date();
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

async function runStabilizeV1618Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v1618-'));
  let serverHandle: StartedServer | null = null;
  process.env.PODOLOGIA_BRIDGE_PORT = '0';

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;
    const today = isoToday();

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
          fecha_registro: today,
        }),
      });
      assert.equal(res.status, 201, `Create patient ${apellidos} failed`);
      const data = (await res.json()) as { patient: { id: number } };
      return data.patient.id;
    };

    const svcsRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    assert.equal(svcsRes.status, 200);
    const { services } = (await svcsRes.json()) as {
      services: Array<{ id: number; nombre: string; precio_base: number }>;
    };
    const svc = services[0];
    assert.ok(svc, 'At least one seeded service must exist');

    // =========================================================================
    // 1. Full Astra financial journey (lost response on abono + lost response on credit refund)
    // =========================================================================
    const patAstra = await createPatient('Astra', 'Jornada', '6271800001');
    const patOther = await createPatient('Otro', 'Paciente', '6271800002');

    // Step 1a: Ticket $450, paid $150 cash -> $300 debt
    const tkRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patAstra,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: svc.id,
            descripcion: svc.nombre,
            cantidad: 1,
            precio_unitario: 450,
          },
        ],
        descuento: 0,
        monto_pagado: 150,
        metodo_pago: 'efectivo',
      }),
    });
    assert.equal(tkRes.status, 201, '#1: Ticket creation failed');
    const tkData = (await tkRes.json()) as {
      ticket: { id: number };
      patient: { saldo_pendiente: number };
    };
    assert.equal(tkData.patient.saldo_pendiente, 300);

    // Step 1b: General abono $100 committed on server, client simulates lost response
    const abonoKey1 = 'abono-lost-v1618-001';
    const missingAbonoLookup = await fetch(
      `${baseUrl}/api/billing/debt-payments/by-idempotency/${encodeURIComponent(abonoKey1)}`,
      { headers: podHeaders }
    );
    assert.equal(missingAbonoLookup.status, 404, '#1: Missing abono key must return 404');

    const abono1Res = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patAstra,
        fecha: today,
        monto: 100,
        metodo_pago: 'efectivo',
        nota: 'Abono inicial',
        idempotency_key: abonoKey1,
      }),
    });
    assert.equal(abono1Res.status, 201, '#1: Abono 1 failed');
    const abono1Data = (await abono1Res.json()) as {
      payment: { id: number; monto: number };
      saldo_pendiente: number;
    };
    assert.equal(abono1Data.saldo_pendiente, 200);

    // Client recovers via GET /debt-payments/by-idempotency/:key (instead of sending a 2nd POST)
    const recoverAbonoRes = await fetch(
      `${baseUrl}/api/billing/debt-payments/by-idempotency/${encodeURIComponent(abonoKey1)}`,
      { headers: podHeaders }
    );
    assert.equal(recoverAbonoRes.status, 200, '#1: Abono recovery lookup must return 200');
    const recoverAbonoData = (await recoverAbonoRes.json()) as {
      payment: { id: number; monto: number; patient_id: number };
      saldo_pendiente: number;
    };
    assert.equal(recoverAbonoData.payment.id, abono1Data.payment.id);
    assert.equal(recoverAbonoData.payment.monto, 100);
    assert.equal(recoverAbonoData.saldo_pendiente, 200);

    const abonoCount = (
      getDb()
        .prepare('SELECT COUNT(*) AS cnt FROM debt_payments WHERE patient_id = ?')
        .get(patAstra) as { cnt: number }
    ).cnt;
    assert.equal(abonoCount, 1, '#1: Strictly 1 abono must exist after lost-response recovery');

    // Step 1c: Void Ticket converting $100 unallocated abono to saldo_a_favor = $100
    const voidRes = await fetch(`${baseUrl}/api/billing/tickets/${tkData.ticket.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Cancelación jornada Astra',
        unallocated_resolution: 'credit',
      }),
    });
    assert.equal(voidRes.status, 200, '#1: Void ticket to credit failed');
    const voidData = (await voidRes.json()) as {
      patient: { saldo_pendiente: number; saldo_a_favor: number };
    };
    assert.equal(voidData.patient.saldo_pendiente, 0);
    assert.equal(voidData.patient.saldo_a_favor, 100);

    // Step 1d: Credit refund $25 committed on server, client simulates lost response
    const refundKey1 = 'refund-lost-v1618-001';
    const missingRefundLookup = await fetch(
      `${baseUrl}/api/billing/credit-refunds/by-idempotency/${encodeURIComponent(refundKey1)}`,
      { headers: podHeaders }
    );
    assert.equal(missingRefundLookup.status, 404, '#1: Missing refund key must return 404');

    const refund1Res = await fetch(`${baseUrl}/api/billing/patients/${patAstra}/credit-refund`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        monto: 25,
        metodo_pago: 'efectivo',
        motivo: 'Devolución parcial solicitada',
        fecha: today,
        idempotency_key: refundKey1,
      }),
    });
    assert.equal(refund1Res.status, 201, '#1: Credit refund 1 failed');
    const refund1Data = (await refund1Res.json()) as {
      adjustment: { id: number; monto: number };
      patient: { saldo_a_favor: number };
    };
    assert.equal(refund1Data.patient.saldo_a_favor, 75);

    // Client recovers via GET /credit-refunds/by-idempotency/:key (instead of sending a 2nd POST)
    const recoverRefundRes = await fetch(
      `${baseUrl}/api/billing/credit-refunds/by-idempotency/${encodeURIComponent(refundKey1)}`,
      { headers: podHeaders }
    );
    assert.equal(recoverRefundRes.status, 200, '#1: Credit refund recovery lookup must return 200');
    const recoverRefundData = (await recoverRefundRes.json()) as {
      adjustment: { id: number; monto: number };
      patient: { saldo_a_favor: number };
    };
    assert.equal(recoverRefundData.adjustment.id, refund1Data.adjustment.id);
    assert.equal(recoverRefundData.adjustment.monto, 25);
    assert.equal(recoverRefundData.patient.saldo_a_favor, 75);

    // Verify Corte de Caja net cash is EXACTLY $75 (NOT $150!)
    const corteRes = await fetch(
      `${baseUrl}/api/billing/cash-register?from=${today}&to=${today}`,
      { headers: podHeaders }
    );
    assert.equal(corteRes.status, 200);
    const corteData = (await corteRes.json()) as {
      ingresos_totales: { efectivo: number };
      devoluciones: { efectivo: number };
      balance_neto: { efectivo: number; total: number };
    };
    assert.equal(corteData.ingresos_totales.efectivo, 250, '#1: Ingresos efectivo = $150 + $100');
    assert.equal(corteData.devoluciones.efectivo, 175, '#1: Devoluciones efectivo = $150 + $25');
    assert.equal(
      corteData.balance_neto.efectivo,
      75,
      '#1: Net cash in Corte de Caja MUST be $75 (never $150)'
    );
    console.log('[v1618] PASS #1: Full Astra journey & Corte de Caja exact net cash ($75)');

    // =========================================================================
    // 2. Credit refund SHA-256 fingerprint validation (200 replay vs 409 mismatch)
    // =========================================================================
    // Exact same payload -> 200 idempotent_replay: true
    const refundReplay = await fetch(`${baseUrl}/api/billing/patients/${patAstra}/credit-refund`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        monto: 25,
        metodo_pago: 'efectivo',
        motivo: 'Devolución parcial solicitada',
        fecha: today,
        idempotency_key: refundKey1,
      }),
    });
    assert.equal(refundReplay.status, 200, '#2: Identical credit refund replay must return 200');
    const refundReplayData = (await refundReplay.json()) as {
      adjustment: { id: number };
      patient: { saldo_a_favor: number };
      idempotent_replay?: boolean;
    };
    assert.equal(refundReplayData.idempotent_replay, true);
    assert.equal(refundReplayData.adjustment.id, refund1Data.adjustment.id);
    assert.equal(refundReplayData.patient.saldo_a_favor, 75);

    // Different amount with same key -> 409
    const refundDiffAmount = await fetch(`${baseUrl}/api/billing/patients/${patAstra}/credit-refund`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        monto: 30,
        metodo_pago: 'efectivo',
        motivo: 'Devolución parcial solicitada',
        fecha: today,
        idempotency_key: refundKey1,
      }),
    });
    assert.equal(refundDiffAmount.status, 409, '#2: Different amount on same refund key must return 409');

    // Different payment method with same key -> 409
    const refundDiffMethod = await fetch(`${baseUrl}/api/billing/patients/${patAstra}/credit-refund`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        monto: 25,
        metodo_pago: 'tarjeta',
        motivo: 'Devolución parcial solicitada',
        fecha: today,
        idempotency_key: refundKey1,
      }),
    });
    assert.equal(refundDiffMethod.status, 409, '#2: Different method on same refund key must return 409');

    // Different motivo with same key -> 409
    const refundDiffMotivo = await fetch(`${baseUrl}/api/billing/patients/${patAstra}/credit-refund`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        monto: 25,
        metodo_pago: 'efectivo',
        motivo: 'Otro motivo distinto',
        fecha: today,
        idempotency_key: refundKey1,
      }),
    });
    assert.equal(refundDiffMotivo.status, 409, '#2: Different motivo on same refund key must return 409');

    // Different patient with same key -> 409
    const refundDiffPatient = await fetch(`${baseUrl}/api/billing/patients/${patOther}/credit-refund`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        monto: 25,
        metodo_pago: 'efectivo',
        motivo: 'Devolución parcial solicitada',
        fecha: today,
        idempotency_key: refundKey1,
      }),
    });
    assert.equal(refundDiffPatient.status, 409, '#2: Different patient on same refund key must return 409');
    console.log('[v1618] PASS #2: Credit refund SHA-256 fingerprint replay (200) vs mismatch (409)');

    // =========================================================================
    // 3. Deliberate repeated abono ($100 x 2) & repeated credit refund ($25 x 2) with fresh keys
    // =========================================================================
    const patRepeat = await createPatient('Deliberado', 'Doble', '6271800003');
    const tkRepRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patRepeat,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: svc.id,
            descripcion: svc.nombre,
            cantidad: 1,
            precio_unitario: 450,
          },
        ],
        descuento: 0,
        monto_pagado: 150,
        metodo_pago: 'efectivo',
      }),
    });
    assert.equal(tkRepRes.status, 201);

    const delibAbono1 = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patRepeat,
        fecha: today,
        monto: 100,
        metodo_pago: 'efectivo',
        nota: 'Abono 1',
        idempotency_key: 'delib-abono-v1618-1',
      }),
    });
    assert.equal(delibAbono1.status, 201);

    const delibAbono2 = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patRepeat,
        fecha: today,
        monto: 100,
        metodo_pago: 'efectivo',
        nota: 'Abono 1',
        idempotency_key: 'delib-abono-v1618-2',
      }),
    });
    assert.equal(delibAbono2.status, 201, '#3: Second deliberate $100 abono with fresh key must succeed');
    const delibAbono2Data = (await delibAbono2.json()) as { saldo_pendiente: number };
    assert.equal(delibAbono2Data.saldo_pendiente, 100);

    const repeatAbonoCount = (
      getDb()
        .prepare('SELECT COUNT(*) AS cnt FROM debt_payments WHERE patient_id = ?')
        .get(patRepeat) as { cnt: number }
    ).cnt;
    assert.equal(repeatAbonoCount, 2, '#3: Two deliberate abonos must both be recorded');

    // Second deliberate $25 credit refund on patAstra (has $75 left -> becomes $50)
    const delibRefund2 = await fetch(`${baseUrl}/api/billing/patients/${patAstra}/credit-refund`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        monto: 25,
        metodo_pago: 'efectivo',
        motivo: 'Devolución parcial solicitada',
        fecha: today,
        idempotency_key: 'refund-delib-v1618-002',
      }),
    });
    assert.equal(delibRefund2.status, 201, '#3: Second deliberate $25 refund with fresh key must succeed');
    const delibRefund2Data = (await delibRefund2.json()) as { patient: { saldo_a_favor: number } };
    assert.equal(delibRefund2Data.patient.saldo_a_favor, 50);

    const refundCountAstra = (
      getDb()
        .prepare(
          "SELECT COUNT(*) AS cnt FROM cash_adjustments WHERE patient_id = ? AND tipo = 'devolucion_saldo'"
        )
        .get(patAstra) as { cnt: number }
    ).cnt;
    assert.equal(refundCountAstra, 2, '#3: Both deliberate $25 credit refunds must be recorded');
    console.log('[v1618] PASS #3: Deliberate repeated abonos & credit refunds with fresh keys');

    // =========================================================================
    // 4. RBAC on GET /api/billing/credit-refunds/by-idempotency/:key (403 asistente, 200/404 podologa)
    // =========================================================================
    const unauthRefundLookup = await fetch(
      `${baseUrl}/api/billing/credit-refunds/by-idempotency/${encodeURIComponent(refundKey1)}`
    );
    assert.equal(unauthRefundLookup.status, 401, '#4: Unauthenticated credit-refund lookup must return 401');

    const asisRefundLookup = await fetch(
      `${baseUrl}/api/billing/credit-refunds/by-idempotency/${encodeURIComponent(refundKey1)}`,
      { headers: asisHeaders }
    );
    assert.equal(
      asisRefundLookup.status,
      403,
      '#4: Asistente must receive 403 on GET /credit-refunds/by-idempotency/:key'
    );

    const podRefundFound = await fetch(
      `${baseUrl}/api/billing/credit-refunds/by-idempotency/${encodeURIComponent(refundKey1)}`,
      { headers: podHeaders }
    );
    assert.equal(podRefundFound.status, 200);

    const podRefundMissing = await fetch(
      `${baseUrl}/api/billing/credit-refunds/by-idempotency/no-existe-v1618`,
      { headers: podHeaders }
    );
    assert.equal(podRefundMissing.status, 404);
    console.log('[v1618] PASS #4: RBAC on GET /credit-refunds/by-idempotency/:key');

    // =========================================================================
    // 5. Expenses idempotency (POST 201 -> 200 replay -> 409 mismatch -> 201 fresh) & recovery GET
    // =========================================================================
    const expKey1 = 'expense-lost-v1618-001';
    const expMissingLookup = await fetch(
      `${baseUrl}/api/billing/expenses/by-idempotency/${encodeURIComponent(expKey1)}`,
      { headers: podHeaders }
    );
    assert.equal(expMissingLookup.status, 404, '#5: Missing expense key must return 404');

    const exp1Res = await fetch(`${baseUrl}/api/billing/expenses`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: today,
        categoria: 'Insumos médicos',
        descripcion: 'Gasas estériles caja',
        monto: 185.5,
        metodo_pago: 'efectivo',
        idempotency_key: expKey1,
      }),
    });
    assert.equal(exp1Res.status, 201, '#5: Expense 1 creation failed');
    const exp1Data = (await exp1Res.json()) as { expense: { id: number; monto: number } };
    assert.equal(exp1Data.expense.monto, 185.5);

    const expRecoverRes = await fetch(
      `${baseUrl}/api/billing/expenses/by-idempotency/${encodeURIComponent(expKey1)}`,
      { headers: podHeaders }
    );
    assert.equal(expRecoverRes.status, 200, '#5: Existing expense lookup must return 200');
    const expRecoverData = (await expRecoverRes.json()) as {
      expense: { id: number; descripcion: string; monto: number };
    };
    assert.equal(expRecoverData.expense.id, exp1Data.expense.id);
    assert.equal(expRecoverData.expense.monto, 185.5);

    // Exact replay -> 200 idempotent_replay: true
    const expReplayRes = await fetch(`${baseUrl}/api/billing/expenses`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: today,
        categoria: 'Insumos médicos',
        descripcion: 'Gasas estériles caja',
        monto: 185.5,
        metodo_pago: 'efectivo',
        idempotency_key: expKey1,
      }),
    });
    assert.equal(expReplayRes.status, 200, '#5: Identical expense replay must return 200');
    const expReplayData = (await expReplayRes.json()) as {
      expense: { id: number };
      idempotent_replay?: boolean;
    };
    assert.equal(expReplayData.idempotent_replay, true);
    assert.equal(expReplayData.expense.id, exp1Data.expense.id);

    // Payload mismatch on same key -> 409
    const expMismatchAmount = await fetch(`${baseUrl}/api/billing/expenses`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: today,
        categoria: 'Insumos médicos',
        descripcion: 'Gasas estériles caja',
        monto: 190,
        metodo_pago: 'efectivo',
        idempotency_key: expKey1,
      }),
    });
    assert.equal(expMismatchAmount.status, 409, '#5: Expense amount mismatch on same key must return 409');

    const expMismatchDesc = await fetch(`${baseUrl}/api/billing/expenses`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: today,
        categoria: 'Insumos médicos',
        descripcion: 'Otro gasto diferente',
        monto: 185.5,
        metodo_pago: 'efectivo',
        idempotency_key: expKey1,
      }),
    });
    assert.equal(expMismatchDesc.status, 409, '#5: Expense description mismatch on same key must return 409');

    // Fresh key for deliberate second identical expense -> 201 (2 rows total)
    const exp2Res = await fetch(`${baseUrl}/api/billing/expenses`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: today,
        categoria: 'Insumos médicos',
        descripcion: 'Gasas estériles caja',
        monto: 185.5,
        metodo_pago: 'efectivo',
        idempotency_key: 'expense-delib-v1618-002',
      }),
    });
    assert.equal(exp2Res.status, 201, '#5: Deliberate second identical expense with fresh key must succeed');

    const expenseCount = (
      getDb().prepare('SELECT COUNT(*) AS cnt FROM expenses').get() as { cnt: number }
    ).cnt;
    assert.equal(expenseCount, 2, '#5: Exactly 2 expenses must exist');
    console.log('[v1618] PASS #5: Expense idempotency (201/200/409) & read-only recovery');

    // =========================================================================
    // 6. Frontend integration contract checks (BillingPage, PatientDetailPage, client.ts)
    // =========================================================================
    const clientSrc = readRepoFile('src/api/client.ts');
    assert.ok(
      clientSrc.includes('getDebtPaymentByIdempotencyKey') &&
        clientSrc.includes('getCreditRefundByIdempotencyKey') &&
        clientSrc.includes('getExpenseByIdempotencyKey') &&
        clientSrc.includes('/api/billing/debt-payments/by-idempotency/') &&
        clientSrc.includes('/api/billing/credit-refunds/by-idempotency/') &&
        clientSrc.includes('/api/billing/expenses/by-idempotency/'),
      '#6: client.ts must expose all 3 read-only by-idempotency recovery methods'
    );

    const billingSrc = readRepoFile('src/pages/BillingPage.tsx');
    assert.ok(
      billingSrc.includes('normalizedAbonoSignature') &&
        billingSrc.includes('pendingUncertainAbonoRef') &&
        billingSrc.includes('apiClient.getDebtPaymentByIdempotencyKey') &&
        billingSrc.includes('normalizedCreditRefundSignature') &&
        billingSrc.includes('pendingUncertainCreditRefundRef') &&
        billingSrc.includes('apiClient.getCreditRefundByIdempotencyKey') &&
        billingSrc.includes('normalizedExpenseSignature') &&
        billingSrc.includes('pendingUncertainExpenseRef') &&
        billingSrc.includes('apiClient.getExpenseByIdempotencyKey'),
      '#6: BillingPage.tsx must guard abonos, credit refunds and expenses with pendingUncertain*Ref + centavo signatures + recovery lookups'
    );

    const patientDetailSrc = readRepoFile('src/pages/PatientDetailPage.tsx');
    assert.ok(
      patientDetailSrc.includes('normalizedAbonoSignature') &&
        patientDetailSrc.includes('pendingUncertainAbonoRef') &&
        patientDetailSrc.includes('apiClient.getDebtPaymentByIdempotencyKey'),
      '#6: PatientDetailPage.tsx must guard expediente abono modal with pendingUncertainAbonoRef + centavo signature + recovery lookup'
    );

    console.log('[v1618] PASS #6: Frontend cash-movement idempotency contracts');
    console.log('ALL v1.6.18 FINANCIAL HARDENING CHECKS PASSED (6/6)!');
  } finally {
    if (serverHandle) {
      serverHandle.server.closeAllConnections?.();
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeMobileBridgeServer();
    closeDb();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore Windows temp cleanup lock
    }
  }
}

runStabilizeV1618Verification().catch((err) => {
  console.error('v1.6.18 verification FAILED:', err);
  process.exit(1);
});
