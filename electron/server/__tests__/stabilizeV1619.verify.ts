/**
 * v1.6.19 Reopen Cash Reconciliation Hotfix Verification Suite
 *
 * Exercises:
 * 1. Real unit tests of src/utils/pendingFinanceOps.ts (scoped isolation by (kind, patientId),
 *    sessionStorage hydration across simulated modal/view remounts, quota-error resilience,
 *    clearPendingFinanceOp & clearAllPendingFinanceOps).
 * 2. Frontend integration contracts across BillingPage.tsx, PatientDetailPage.tsx & App.tsx
 *    (logout/session-expired cleanup, zero inline pending-key wiping on modal open, full
 *    checking/recovered/not_saved/uncertain reconciliation states, explicit close vs additional-op buttons).
 * 3. End-to-end simulation of Astra's reopen.cjs flow against real Express + SQLite + real
 *    pendingFinanceOps store:
 *    - $450 consultation / $150 paid -> $100 abono with lost response -> close & reopen reconciliation
 *      (GET lookup returns $100 & real balance $200, no duplicate) -> void ticket to $100 credit ->
 *      $25 credit refund with lost response -> close & reopen reconciliation (GET lookup returns $25 &
 *      real credit $75) => strictly 1 abono ($100), 1 refund ($25), $75 credit & $75 net cash in Corte de Caja.
 *    - Case B (lost before server write -> 404 -> retry with same key succeeds 201).
 *    - Deliberate 2nd identical abono ($100) and 2nd identical refund ($25) after reconciliation succeed (201).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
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

interface PendingFinanceOpModule {
  PENDING_FINANCE_OPS_STORAGE_KEY: string;
  getPendingFinanceOp: (
    kind: 'abono' | 'credit_refund',
    patientId: number
  ) => {
    key: string;
    patientId: number;
    normalizedSignature: string;
    monto: number;
    metodo: 'efectivo' | 'tarjeta' | 'transferencia';
    notaOrMotivo: string;
    createdAt: number;
  } | null;
  setPendingFinanceOp: (
    kind: 'abono' | 'credit_refund',
    op: {
      key: string;
      patientId: number;
      normalizedSignature: string;
      monto: number;
      metodo: 'efectivo' | 'tarjeta' | 'transferencia';
      notaOrMotivo: string;
      createdAt: number;
    }
  ) => void;
  clearPendingFinanceOp: (kind: 'abono' | 'credit_refund', patientId: number) => void;
  clearAllPendingFinanceOps: () => void;
  _resetPendingFinanceOpsMemoryForTest: () => void;
}

function createMockStorage(options?: { throwOnSet?: boolean }): Storage {
  const backing = new Map<string, string>();
  return {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.has(key) ? backing.get(key)! : null;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      if (options?.throwOnSet) {
        throw new Error('QuotaExceededError: mock storage full');
      }
      backing.set(key, String(value));
    },
  };
}

function loadRealPendingFinanceOpsModule(mockStorage?: Storage): PendingFinanceOpModule {
  const tsSource = readRepoFile('src/utils/pendingFinanceOps.ts');
  const transpiled = ts.transpileModule(tsSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exportsObj: Record<string, unknown> = {};
  const moduleObj = { exports: exportsObj };
  const sandbox: Record<string, unknown> = {
    module: moduleObj,
    exports: exportsObj,
    require: () => ({}),
    console,
    Date,
    Object,
    Array,
    Map,
    JSON,
    Number,
    String,
  };
  sandbox.globalThis = mockStorage ? { sessionStorage: mockStorage } : {};
  vm.runInNewContext(transpiled.outputText, sandbox, { filename: 'pendingFinanceOps.ts' });
  return moduleObj.exports as unknown as PendingFinanceOpModule;
}

async function runStabilizeV1619Verification(): Promise<void> {
  // =========================================================================
  // 1. Real unit tests of src/utils/pendingFinanceOps.ts
  // =========================================================================
  const sharedStorage = createMockStorage();
  const storeA = loadRealPendingFinanceOpsModule(sharedStorage);

  // Scoped isolation across (kind, patientId)
  storeA.setPendingFinanceOp('abono', {
    key: 'abono-p1-k1',
    patientId: 1,
    normalizedSignature: 'sig-a-1',
    monto: 100,
    metodo: 'efectivo',
    notaOrMotivo: 'Abono P1',
    createdAt: 1000,
  });
  storeA.setPendingFinanceOp('abono', {
    key: 'abono-p2-k1',
    patientId: 2,
    normalizedSignature: 'sig-a-2',
    monto: 150,
    metodo: 'tarjeta',
    notaOrMotivo: 'Abono P2',
    createdAt: 1001,
  });
  storeA.setPendingFinanceOp('credit_refund', {
    key: 'refund-p1-k1',
    patientId: 1,
    normalizedSignature: 'sig-r-1',
    monto: 25,
    metodo: 'efectivo',
    notaOrMotivo: 'Devolución P1',
    createdAt: 1002,
  });

  assert.equal(storeA.getPendingFinanceOp('abono', 1)?.key, 'abono-p1-k1');
  assert.equal(storeA.getPendingFinanceOp('abono', 2)?.key, 'abono-p2-k1');
  assert.equal(storeA.getPendingFinanceOp('credit_refund', 1)?.key, 'refund-p1-k1');
  assert.equal(storeA.getPendingFinanceOp('credit_refund', 2), null);

  // Selective clear only removes the exact (kind, patientId)
  storeA.clearPendingFinanceOp('abono', 1);
  assert.equal(storeA.getPendingFinanceOp('abono', 1), null);
  assert.equal(storeA.getPendingFinanceOp('abono', 2)?.key, 'abono-p2-k1');
  assert.equal(storeA.getPendingFinanceOp('credit_refund', 1)?.key, 'refund-p1-k1');

  // Fresh module instance hydrates from sessionStorage (simulating modal reopen / Cobros <-> Expediente switch)
  const storeB = loadRealPendingFinanceOpsModule(sharedStorage);
  assert.equal(storeB.getPendingFinanceOp('abono', 1), null);
  assert.equal(storeB.getPendingFinanceOp('abono', 2)?.key, 'abono-p2-k1');
  assert.equal(storeB.getPendingFinanceOp('abono', 2)?.monto, 150);
  assert.equal(storeB.getPendingFinanceOp('credit_refund', 1)?.key, 'refund-p1-k1');
  assert.equal(storeB.getPendingFinanceOp('credit_refund', 1)?.monto, 25);

  // clearAllPendingFinanceOps wipes both memory and sessionStorage
  storeB.clearAllPendingFinanceOps();
  assert.equal(storeB.getPendingFinanceOp('abono', 2), null);
  assert.equal(storeB.getPendingFinanceOp('credit_refund', 1), null);
  assert.equal(sharedStorage.getItem(storeB.PENDING_FINANCE_OPS_STORAGE_KEY), null);

  // Storage failure resilience (QuotaExceededError falls back cleanly to memory)
  const throwingStorage = createMockStorage({ throwOnSet: true });
  const storeResilient = loadRealPendingFinanceOpsModule(throwingStorage);
  storeResilient.setPendingFinanceOp('abono', {
    key: 'mem-only-k1',
    patientId: 9,
    normalizedSignature: 'sig-mem',
    monto: 50,
    metodo: 'efectivo',
    notaOrMotivo: 'Fallback memoria',
    createdAt: 2000,
  });
  assert.equal(storeResilient.getPendingFinanceOp('abono', 9)?.key, 'mem-only-k1');
  storeResilient.clearAllPendingFinanceOps();
  assert.equal(storeResilient.getPendingFinanceOp('abono', 9), null);
  console.log('[v1619] PASS #1: pendingFinanceOps unit tests (isolation, persistence, cleanup, error resilience)');

  // =========================================================================
  // 2. Frontend integration contracts (App.tsx, BillingPage.tsx, PatientDetailPage.tsx)
  // =========================================================================
  const appSrc = readRepoFile('src/App.tsx');
  assert.ok(
    appSrc.includes('clearAllPendingFinanceOps') &&
      /function handleSessionExpired\(\)\s*\{\s*clearAllPendingFinanceOps\(\);/.test(appSrc) &&
      /async function handleLogout\(\)\s*\{\s*clearAllPendingFinanceOps\(\);/.test(appSrc),
    '#2: App.tsx must call clearAllPendingFinanceOps() on handleSessionExpired and handleLogout'
  );

  const billingSrc = readRepoFile('src/pages/BillingPage.tsx');
  assert.ok(
    billingSrc.includes("from '../utils/pendingFinanceOps'") &&
      billingSrc.includes('function openAbonoModal(') &&
      billingSrc.includes('function closeAbonoModal()') &&
      billingSrc.includes('function reconcilePendingAbono(') &&
      billingSrc.includes('function openCreditRefundModal()') &&
      billingSrc.includes('function closeCreditRefundModal()') &&
      billingSrc.includes('function reconcilePendingCreditRefund(') &&
      billingSrc.includes('onClick={() => openAbonoModal(p)}') &&
      billingSrc.includes('onClick={openCreditRefundModal}') &&
      billingSrc.includes('Verificando movimiento anterior...') &&
      billingSrc.includes('Registrar otro abono adicional') &&
      billingSrc.includes('Registrar otra devolución adicional') &&
      billingSrc.includes('Reintentar verificación') &&
      billingSrc.includes('Listo, cerrar'),
    '#2: BillingPage.tsx must reconcile pending abonos and credit refunds on modal reopen with all 3 states'
  );

  // Verify closeAbonoModal and closeCreditRefundModal NEVER wipe pendingFinanceOps
  const closeAbonoMatch = billingSrc.match(/function closeAbonoModal\(\)\s*\{[\s\S]*?\n  \}/);
  const closeRefundMatch = billingSrc.match(/function closeCreditRefundModal\(\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(closeAbonoMatch && !closeAbonoMatch[0].includes('clearPendingFinanceOp'), '#2: closeAbonoModal must NOT clear pendingFinanceOps');
  assert.ok(closeRefundMatch && !closeRefundMatch[0].includes('clearPendingFinanceOp'), '#2: closeCreditRefundModal must NOT clear pendingFinanceOps');

  const patientDetailSrc = readRepoFile('src/pages/PatientDetailPage.tsx');
  assert.ok(
    patientDetailSrc.includes("from '../utils/pendingFinanceOps'") &&
      patientDetailSrc.includes('function openAbonoModal()') &&
      patientDetailSrc.includes('function closeAbonoModal()') &&
      patientDetailSrc.includes('function reconcilePendingAbono(') &&
      patientDetailSrc.includes("getPendingFinanceOp('abono', patient.id)") &&
      patientDetailSrc.includes('Verificando movimiento anterior...') &&
      patientDetailSrc.includes('Registrar otro abono adicional') &&
      patientDetailSrc.includes('Reintentar verificación') &&
      patientDetailSrc.includes('Listo, cerrar'),
    '#2: PatientDetailPage.tsx must reconcile pending abonos on modal reopen with all 3 states'
  );
  const pdCloseMatch = patientDetailSrc.match(/function closeAbonoModal\(\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(pdCloseMatch && !pdCloseMatch[0].includes('clearPendingFinanceOp'), '#2: PatientDetailPage closeAbonoModal must NOT clear pendingFinanceOps');
  console.log('[v1619] PASS #2: Frontend reopen-reconciliation contracts (App, BillingPage, PatientDetailPage)');

  // =========================================================================
  // 3. End-to-end simulation of Astra's reopen.cjs scenario (Express + SQLite + pendingFinanceOps)
  // =========================================================================
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v1619-'));
  let serverHandle: StartedServer | null = null;
  process.env.PODOLOGIA_BRIDGE_PORT = '0';

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;
    const today = isoToday();

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = (await loginRes.json()) as { token: string };
    const podHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };

    const createPatient = async (apellidos: string, nombres: string, tel: string): Promise<number> => {
      const r = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ apellidos, nombres, telefono: tel, fecha_registro: today }),
      });
      assert.equal(r.status, 201);
      return ((await r.json()) as { patient: { id: number } }).patient.id;
    };

    const svcsRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    assert.equal(svcsRes.status, 200);
    const { services } = (await svcsRes.json()) as {
      services: Array<{ id: number; nombre: string }>;
    };
    const svc = services[0];
    assert.ok(svc);

    const patId = await createPatient('Reopen', 'Astra', '6271900001');
    const uiSessionStorage = createMockStorage();
    const uiStoreCobros = loadRealPendingFinanceOpsModule(uiSessionStorage);

    // 3A. Consultation ticket $450, collected $150 cash -> $300 debt
    const tkRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patId,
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
    assert.equal(tkRes.status, 201);
    const tkData = (await tkRes.json()) as {
      ticket: { id: number };
      patient: { saldo_pendiente: number };
    };
    assert.equal(tkData.patient.saldo_pendiente, 300);

    // 3B. Abono $100 persisted to pendingFinanceOps before POST -> server commits, response drops -> user clicks Cancelar
    const abonoKey1 = 'reopen-abono-v1619-001';
    uiStoreCobros.setPendingFinanceOp('abono', {
      key: abonoKey1,
      patientId: patId,
      normalizedSignature: JSON.stringify({ pid: patId, montoCents: 10000, metodo: 'efectivo', nota: '' }),
      monto: 100,
      metodo: 'efectivo',
      notaOrMotivo: '',
      createdAt: Date.now(),
    });
    const abonoPost = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patId,
        fecha: today,
        monto: 100,
        metodo_pago: 'efectivo',
        idempotency_key: abonoKey1,
      }),
    });
    assert.equal(abonoPost.status, 201);
    // Response is "dropped" by network; operator dismisses modal (does NOT clear pendingFinanceOps)

    // Operator reopens modal (or navigates to Expediente -> Pagar / Abonar saldo in a fresh view instance!)
    const uiStoreExpediente = loadRealPendingFinanceOpsModule(uiSessionStorage);
    const pendingAbonoOnReopen = uiStoreExpediente.getPendingFinanceOp('abono', patId);
    assert.ok(pendingAbonoOnReopen, '#3B: Pending abono key MUST survive modal dismissal and view switch');
    assert.equal(pendingAbonoOnReopen.key, abonoKey1);

    // Reopen executes read-only recovery lookup -> Case A (200) -> reconciles real balance $200 & clears pending
    const abonoLookup = await fetch(
      `${baseUrl}/api/billing/debt-payments/by-idempotency/${encodeURIComponent(pendingAbonoOnReopen.key)}`,
      { headers: podHeaders }
    );
    assert.equal(abonoLookup.status, 200);
    const abonoRecovered = (await abonoLookup.json()) as {
      payment: { id: number; monto: number; metodo_pago: string };
      saldo_pendiente: number;
    };
    assert.equal(abonoRecovered.payment.monto, 100);
    assert.equal(abonoRecovered.saldo_pendiente, 200, '#3B: Reopen MUST reveal real $200 due (never stale $300)');
    uiStoreExpediente.clearPendingFinanceOp('abono', patId);
    assert.equal(uiStoreCobros.getPendingFinanceOp('abono', patId), null);

    // 3C. Void ticket converting $100 abono to credit ($100)
    const voidRes = await fetch(`${baseUrl}/api/billing/tickets/${tkData.ticket.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Anulación prueba reopen.cjs',
        unallocated_resolution: 'credit',
      }),
    });
    assert.equal(voidRes.status, 200);
    const voidData = (await voidRes.json()) as { patient: { saldo_a_favor: number; saldo_pendiente: number } };
    assert.equal(voidData.patient.saldo_a_favor, 100);
    assert.equal(voidData.patient.saldo_pendiente, 0);

    // 3D. Credit refund $25 persisted before POST -> server commits ($75 credit left), response drops -> user clicks Cancelar
    const refundKey1 = 'reopen-refund-v1619-001';
    uiStoreCobros.setPendingFinanceOp('credit_refund', {
      key: refundKey1,
      patientId: patId,
      normalizedSignature: JSON.stringify({
        pid: patId,
        montoCents: 2500,
        metodo: 'efectivo',
        motivo: 'Devolución parcial',
      }),
      monto: 25,
      metodo: 'efectivo',
      notaOrMotivo: 'Devolución parcial',
      createdAt: Date.now(),
    });
    const refundPost = await fetch(`${baseUrl}/api/billing/patients/${patId}/credit-refund`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        monto: 25,
        metodo_pago: 'efectivo',
        motivo: 'Devolución parcial',
        fecha: today,
        idempotency_key: refundKey1,
      }),
    });
    assert.equal(refundPost.status, 201);
    // Response drops; operator clicks Cancelar and reopens "Devolver saldo a favor"

    const pendingRefundOnReopen = uiStoreCobros.getPendingFinanceOp('credit_refund', patId);
    assert.ok(pendingRefundOnReopen, '#3D: Pending credit refund key MUST survive modal dismissal');
    const refundLookup = await fetch(
      `${baseUrl}/api/billing/credit-refunds/by-idempotency/${encodeURIComponent(pendingRefundOnReopen.key)}`,
      { headers: podHeaders }
    );
    assert.equal(refundLookup.status, 200);
    const refundRecovered = (await refundLookup.json()) as {
      adjustment: { id: number; monto: number; metodo_pago: string };
      patient: { saldo_a_favor: number };
    };
    assert.equal(refundRecovered.adjustment.monto, 25);
    assert.equal(
      refundRecovered.patient.saldo_a_favor,
      75,
      '#3D: Reopen MUST reveal real $75 credit (never stale $100)'
    );
    uiStoreCobros.clearPendingFinanceOp('credit_refund', patId);

    // 3E. Verify exact ledger & Corte de Caja totals ($75 credit, $75 net cash — NEVER $150!)
    const db = getDb();
    const abonoRowsCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM debt_payments WHERE patient_id = ?').get(patId) as {
        cnt: number;
      }
    ).cnt;
    const refundRowsCount = (
      db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM cash_adjustments WHERE patient_id = ? AND tipo = 'devolucion_saldo'"
        )
        .get(patId) as { cnt: number }
    ).cnt;
    assert.equal(abonoRowsCount, 1, '#3E: Strictly 1 abono ($100) must exist');
    assert.equal(refundRowsCount, 1, '#3E: Strictly 1 credit refund ($25) must exist');

    const corteRes = await fetch(`${baseUrl}/api/billing/cash-register?from=${today}&to=${today}`, {
      headers: podHeaders,
    });
    assert.equal(corteRes.status, 200);
    const corte = (await corteRes.json()) as {
      ingresos_totales: { efectivo: number };
      devoluciones: { efectivo: number };
      balance_neto: { efectivo: number; total: number };
    };
    assert.equal(corte.ingresos_totales.efectivo, 250);
    assert.equal(corte.devoluciones.efectivo, 175);
    assert.equal(
      corte.balance_neto.efectivo,
      75,
      '#3E: Final net cash in Corte de Caja MUST be $75 after reopen reconciliation'
    );

    // 3F. Case B (request lost BEFORE server write -> 404 -> retry with same key succeeds 201)
    const unsavedRefundKey = 'reopen-refund-unsaved-v1619';
    uiStoreCobros.setPendingFinanceOp('credit_refund', {
      key: unsavedRefundKey,
      patientId: patId,
      normalizedSignature: 'sig-unsaved-25',
      monto: 25,
      metodo: 'efectivo',
      notaOrMotivo: 'Segunda devolución deliberada',
      createdAt: Date.now(),
    });
    const unsavedProbe = await fetch(
      `${baseUrl}/api/billing/credit-refunds/by-idempotency/${encodeURIComponent(unsavedRefundKey)}`,
      { headers: podHeaders }
    );
    assert.equal(unsavedProbe.status, 404, '#3F: Unsaved attempt lookup must return 404');
    uiStoreCobros.clearPendingFinanceOp('credit_refund', patId);

    // Retry with preserved key (also proves deliberate 2nd $25 refund after reconciliation works!)
    const refund2Res = await fetch(`${baseUrl}/api/billing/patients/${patId}/credit-refund`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        monto: 25,
        metodo_pago: 'efectivo',
        motivo: 'Segunda devolución deliberada',
        fecha: today,
        idempotency_key: unsavedRefundKey,
      }),
    });
    assert.equal(refund2Res.status, 201, '#3F: Deliberate 2nd $25 refund after reconciliation must succeed');
    const refund2Data = (await refund2Res.json()) as { patient: { saldo_a_favor: number } };
    assert.equal(refund2Data.patient.saldo_a_favor, 50);

    // 3G. Deliberate 2nd $100 abono on another patient after reconciling 1st $100 abono succeeds (2 abonos)
    const pat2Id = await createPatient('Deliberado', 'Reopen', '6271900002');
    const tk2Res = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: pat2Id,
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
    assert.equal(tk2Res.status, 201);

    const a1 = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: pat2Id,
        fecha: today,
        monto: 100,
        metodo_pago: 'efectivo',
        idempotency_key: 'reopen-delib-abono-1',
      }),
    });
    assert.equal(a1.status, 201);
    // Operator chooses "Registrar otro abono adicional" -> fresh key -> 2nd $100 abono succeeds
    const a2 = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: pat2Id,
        fecha: today,
        monto: 100,
        metodo_pago: 'efectivo',
        idempotency_key: 'reopen-delib-abono-2',
      }),
    });
    assert.equal(a2.status, 201, '#3G: Deliberate 2nd $100 abono after reconciliation must succeed');
    assert.equal(((await a2.json()) as { saldo_pendiente: number }).saldo_pendiente, 100);

    console.log('[v1619] PASS #3: End-to-end reopen.cjs reconciliation + Case B retry + deliberate 2nd payments');
    console.log('ALL v1.6.19 REOPEN RECONCILIATION CHECKS PASSED (3/3)!');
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

runStabilizeV1619Verification().catch((err) => {
  console.error('v1.6.19 verification FAILED:', err);
  process.exit(1);
});
