/**
 * v1.6.17 Final Stabilization Hotfix Verification Suite
 *
 * Exercises REAL Express + SQLite behavior for all 6 v1.6.17 fixes plus frontend contracts:
 * 1. saldo_a_favor double-credit fix on voiding a ticket paid with credit (per-abono credito_convertido/reembolsado FIFO
 *    tracking + partial credit void + unrelated cash ticket void + deterministic pre-v1.6.17 backfill migration)
 * 2. Checkout lost-response protection: GET /api/billing/tickets/by-idempotency/:key (404 / 200 / 401)
 * 3. Visit creation idempotency_hash: identical replay -> 200 idempotent_replay, modified payload -> 409 idempotency_conflict
 *    with existing_visit, followed by NOM-004 amendment PUT leaving 1 visit + 1 amendment
 * 4. Full backup DB-referenced media verification: missing uploads file marks backup complete: false,
 *    auto-backup writes auto-respaldo-incompleto-YYYY-MM-DD.zip without advancing dates or pruning valid full backups,
 *    persists last_backup_warning, and recovers cleanly once the file is restored on the same day
 * 5. Post-save failure preservation in VisitFormModal step === 'done' & discard confirmation (frontend contract)
 * 6. Stable operation_id idempotency on clinical photos, photo comparisons & inventory adjustments
 *    (same parent -> 200 idempotent_replay, cross-parent -> 409, new operation_id -> executes normally)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startEmbeddedServer, type StartedServer } from '../app';
import {
  createBackupZip,
  getBackupsDir,
  inspectBackupZip,
  runAutoDailyBackupIfNeeded,
} from '../backup';
import { closeDb, getDb, getSetting, getUploadsDir, initDb, setSetting } from '../db';
import { closeMobileBridgeServer } from '../routes/mobileBridge';

const REPO_ROOT = path.resolve(__dirname, '../../..');

const TINY_PNG_DATA_URL = `data:image/png;base64,${fs
  .readFileSync(path.join(REPO_ROOT, 'public', 'assets', 'logo.png'))
  .toString('base64')}`;

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function isoToday(): string {
  const dt = new Date();
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

async function runStabilizeV1617Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v1617-'));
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

    const createPatient = async (apellidos: string, nombres: string, telefono: string): Promise<number> => {
      const res = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          apellidos,
          nombres,
          telefono,
          fecha_registro: isoToday(),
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
    // 1. saldo_a_favor double-credit fix on voiding a ticket paid with credit
    // =========================================================================
    const patCredit = await createPatient('Credito', 'Exacto', '6271700001');
    const today = isoToday();

    // Ticket 1: $450, paid $250 cash -> $200 debt
    const t1Res = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patCredit,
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
        monto_pagado: 250,
        metodo_pago: 'efectivo',
      }),
    });
    assert.equal(t1Res.status, 201, '#1A: Ticket 1 creation failed');
    const t1Data = (await t1Res.json()) as { ticket: { id: number }; patient: { saldo_pendiente: number } };
    assert.equal(t1Data.patient.saldo_pendiente, 200);

    // General unallocated abono of $100 -> debt drops from $200 to $100
    const abonoRes = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patCredit,
        fecha: today,
        monto: 100,
        metodo_pago: 'efectivo',
        nota: 'Abono general inicial',
        idempotency_key: 'abono-v1617-001',
      }),
    });
    assert.equal(abonoRes.status, 201, '#1A: General abono failed');
    const abonoData = (await abonoRes.json()) as {
      payment: { id: number };
      saldo_pendiente: number;
    };
    assert.equal(abonoData.saldo_pendiente, 100);

    // Void Ticket 1 without resolution -> 409 requiring resolution for $100 excess
    const voidT1Probe = await fetch(`${baseUrl}/api/billing/tickets/${t1Data.ticket.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Error en ticket 1' }),
    });
    assert.equal(voidT1Probe.status, 409, '#1A: Voiding Ticket 1 must ask how to resolve $100 unallocated abono');
    const voidT1ProbeData = (await voidT1Probe.json()) as {
      hasUnallocatedCreditOverflow: boolean;
      excessAmount: number;
    };
    assert.equal(voidT1ProbeData.hasUnallocatedCreditOverflow, true);
    assert.equal(voidT1ProbeData.excessAmount, 100);

    // Void Ticket 1 converting $100 excess to saldo_a_favor
    const voidT1Ok = await fetch(`${baseUrl}/api/billing/tickets/${t1Data.ticket.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Error en ticket 1',
        unallocated_resolution: 'credit',
      }),
    });
    assert.equal(voidT1Ok.status, 200, '#1A: Voiding Ticket 1 with credit resolution must succeed');
    const voidT1OkData = (await voidT1Ok.json()) as {
      patient: { saldo_pendiente: number; saldo_a_favor: number };
    };
    assert.equal(voidT1OkData.patient.saldo_pendiente, 0);
    assert.equal(voidT1OkData.patient.saldo_a_favor, 100);

    // Verify per-abono tracking recorded credito_convertido = 100
    const abonoRowAfterT1 = getDb()
      .prepare('SELECT credito_convertido, reembolsado FROM debt_payments WHERE id = ?')
      .get(abonoData.payment.id) as { credito_convertido: number; reembolsado: number };
    assert.equal(abonoRowAfterT1.credito_convertido, 100, '#1A: debt_payments.credito_convertido must be 100');
    assert.equal(abonoRowAfterT1.reembolsado, 0);

    // Ticket 2: $450 paid with $100 saldo_a_favor + $350 cash
    const t2Res = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patCredit,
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
        usar_saldo_a_favor: true,
        monto_pagado: 350,
        metodo_pago: 'efectivo',
      }),
    });
    assert.equal(t2Res.status, 201, '#1A: Ticket 2 creation failed');
    const t2Data = (await t2Res.json()) as {
      ticket: { id: number; saldo_a_favor_aplicado: number };
      patient: { saldo_a_favor: number; saldo_pendiente: number };
    };
    assert.equal(t2Data.ticket.saldo_a_favor_aplicado, 100);
    assert.equal(t2Data.patient.saldo_a_favor, 0);
    assert.equal(t2Data.patient.saldo_pendiente, 0);

    // Void Ticket 2 WITHOUT passing unallocated_abono_resolution -> MUST succeed (NO 2nd prompt, NO double $200 credit!)
    const voidT2Res = await fetch(`${baseUrl}/api/billing/tickets/${t2Data.ticket.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Error en ticket 2' }),
    });
    assert.equal(
      voidT2Res.status,
      200,
      '#1A: Voiding Ticket 2 must NOT re-prompt for already-resolved general abono'
    );
    const voidT2Data = (await voidT2Res.json()) as {
      patient: { saldo_a_favor: number; saldo_pendiente: number };
    };
    assert.equal(
      voidT2Data.patient.saldo_a_favor,
      100,
      '#1A: saldo_a_favor MUST be exactly $100 (never duplicated to $200!)'
    );
    assert.equal(voidT2Data.patient.saldo_pendiente, 0);

    // Verify Corte de Caja devoluciones.efectivo = $250 + $350 = $600 (net cash kept = $100 matching credit on file)
    const corteRes = await fetch(
      `${baseUrl}/api/billing/cash-register?from=${today}&to=${today}`,
      { headers: podHeaders }
    );
    assert.equal(corteRes.status, 200);
    const corteData = (await corteRes.json()) as {
      ingresos_totales: { efectivo: number };
      devoluciones: { efectivo: number };
      balance_neto: { total: number; efectivo: number };
    };
    assert.equal(
      corteData.devoluciones.efectivo,
      600,
      '#1A: Corte devoluciones.efectivo must be $600 ($250+$350)'
    );
    assert.equal(
      corteData.ingresos_totales.efectivo,
      700,
      '#1A: Corte ingresos_totales.efectivo must be $700 ($250+$100+$350)'
    );
    assert.equal(
      corteData.balance_neto.total,
      100,
      '#1A: Net cash retained must equal $100 credit on file'
    );

    // #1B: Partial credit usage ($40 of $100) + void -> restores back to exactly $100 (zero extra prompt)
    const t3Res = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patCredit,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: svc.id,
            descripcion: svc.nombre,
            cantidad: 1,
            precio_unitario: 40,
          },
        ],
        descuento: 0,
        usar_saldo_a_favor: true,
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.equal(t3Res.status, 201);
    const t3Data = (await t3Res.json()) as {
      ticket: { id: number; saldo_a_favor_aplicado: number };
      patient: { saldo_a_favor: number };
    };
    assert.equal(t3Data.ticket.saldo_a_favor_aplicado, 40);
    assert.equal(t3Data.patient.saldo_a_favor, 60);

    const voidT3Res = await fetch(`${baseUrl}/api/billing/tickets/${t3Data.ticket.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Anular ticket parcial de crédito' }),
    });
    assert.equal(voidT3Res.status, 200, '#1B: Partial credit ticket void must succeed cleanly');
    const voidT3Data = (await voidT3Res.json()) as { patient: { saldo_a_favor: number } };
    assert.equal(voidT3Data.patient.saldo_a_favor, 100, '#1B: saldo_a_favor must return to $100');

    // #1C: Unrelated cash ticket ($200) void while $100 credit sits on file -> stays $100
    const t4Res = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patCredit,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: svc.id,
            descripcion: svc.nombre,
            cantidad: 1,
            precio_unitario: 200,
          },
        ],
        descuento: 0,
        usar_saldo_a_favor: false,
        monto_pagado: 200,
        metodo_pago: 'efectivo',
      }),
    });
    assert.equal(t4Res.status, 201);
    const t4Data = (await t4Res.json()) as { ticket: { id: number } };
    const voidT4Res = await fetch(`${baseUrl}/api/billing/tickets/${t4Data.ticket.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Anular ticket efectivo independiente' }),
    });
    assert.equal(voidT4Res.status, 200, '#1C: Unrelated cash ticket void must succeed cleanly');
    const voidT4Data = (await voidT4Res.json()) as { patient: { saldo_a_favor: number } };
    assert.equal(voidT4Data.patient.saldo_a_favor, 100, '#1C: saldo_a_favor must remain $100');

    console.log('[v1617] PASS #1A-C: saldo_a_favor double-void, partial credit & unrelated void');

    // =========================================================================
    // 2. GET /api/billing/tickets/by-idempotency/:key
    // =========================================================================
    const unauthLookup = await fetch(`${baseUrl}/api/billing/tickets/by-idempotency/nope`);
    assert.equal(unauthLookup.status, 401, '#2: Lookup must require auth');

    const missingLookup = await fetch(
      `${baseUrl}/api/billing/tickets/by-idempotency/non-existent-key-v1617`,
      { headers: podHeaders }
    );
    assert.equal(missingLookup.status, 404, '#2: Unknown idempotency key must return 404');

    const patLookup = await createPatient('Recuperar', 'Cobro', '6271700002');
    const ticketIdemKey = 'checkout-lost-response-v1617-001';
    const createdTicketRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patLookup,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: svc.id,
            descripcion: svc.nombre,
            cantidad: 1,
            precio_unitario: 300,
          },
        ],
        descuento: 0,
        monto_pagado: 300,
        metodo_pago: 'efectivo',
        idempotency_key: ticketIdemKey,
      }),
    });
    assert.equal(createdTicketRes.status, 201);
    const createdTicketData = (await createdTicketRes.json()) as {
      ticket: { id: number; folio: string; total: number };
    };

    const foundLookup = await fetch(
      `${baseUrl}/api/billing/tickets/by-idempotency/${encodeURIComponent(ticketIdemKey)}`,
      { headers: podHeaders }
    );
    assert.equal(foundLookup.status, 200, '#2: Existing idempotency key must return 200');
    const foundData = (await foundLookup.json()) as {
      ticket: { id: number; folio: string; total: number };
      patient: { id: number };
    };
    assert.equal(foundData.ticket.id, createdTicketData.ticket.id);
    assert.equal(foundData.ticket.folio, createdTicketData.ticket.folio);
    assert.equal(foundData.patient.id, patLookup);

    const ticketCountForPat = (
      getDb()
        .prepare('SELECT COUNT(*) AS cnt FROM tickets WHERE patient_id = ?')
        .get(patLookup) as { cnt: number }
    ).cnt;
    assert.equal(ticketCountForPat, 1, '#2: Recovery lookup must never create a second ticket');
    console.log('[v1617] PASS #2: GET /api/billing/tickets/by-idempotency/:key');

    // =========================================================================
    // 3. Visit creation idempotency_hash (200 replay vs 409 idempotency_conflict + NOM-004 amendment)
    // =========================================================================
    const patVisit = await createPatient('Consulta', 'Conflicto', '6271700003');
    const visitKey = 'visit-hash-key-v1617-001';

    const vCreateRes = await fetch(`${baseUrl}/api/patients/${patVisit}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: today,
        motivo_consulta: 'Control general',
        diagnostico: 'Diagnóstico original A',
        procedimientos: [svc.nombre],
        idempotency_key: visitKey,
      }),
    });
    assert.equal(vCreateRes.status, 201);
    const vCreateData = (await vCreateRes.json()) as {
      visit: { id: number; diagnostico: string; estado_clinico: string };
    };
    assert.equal(vCreateData.visit.estado_clinico, 'firmada');

    // Exact same payload -> 200 idempotent_replay: true
    const vReplayRes = await fetch(`${baseUrl}/api/patients/${patVisit}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: today,
        motivo_consulta: 'Control general',
        diagnostico: 'Diagnóstico original A',
        procedimientos: [svc.nombre],
        idempotency_key: visitKey,
      }),
    });
    assert.equal(vReplayRes.status, 200, '#3: Exact payload replay must return 200');
    const vReplayData = (await vReplayRes.json()) as {
      visit: { id: number };
      idempotent_replay?: boolean;
    };
    assert.equal(vReplayData.idempotent_replay, true);
    assert.equal(vReplayData.visit.id, vCreateData.visit.id);

    // Modified diagnosis with same idempotency_key -> 409 idempotency_conflict + existing_visit
    const vConflictRes = await fetch(`${baseUrl}/api/patients/${patVisit}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: today,
        motivo_consulta: 'Control general',
        diagnostico: 'Diagnóstico corregido B',
        procedimientos: [svc.nombre],
        idempotency_key: visitKey,
      }),
    });
    assert.equal(
      vConflictRes.status,
      409,
      '#3: Modified payload on existing visit idempotency_key MUST return 409 Conflict'
    );
    const vConflictData = (await vConflictRes.json()) as {
      idempotency_conflict?: boolean;
      existing_visit?: { id: number; diagnostico: string };
    };
    assert.equal(vConflictData.idempotency_conflict, true);
    assert.equal(vConflictData.existing_visit?.id, vCreateData.visit.id);
    assert.equal(vConflictData.existing_visit?.diagnostico, 'Diagnóstico original A');

    // Follow up with formal NOM-004 amendment PUT
    const vAmendRes = await fetch(`${baseUrl}/api/visits/${vCreateData.visit.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        diagnostico: 'Diagnóstico corregido B',
        enmienda_motivo: 'Corrección tras corte de respuesta',
      }),
    });
    assert.equal(vAmendRes.status, 200, '#3: Formal amendment PUT must succeed');
    const vAmendData = (await vAmendRes.json()) as {
      visit: { id: number; diagnostico: string; amendments: unknown[] };
    };
    assert.equal(vAmendData.visit.diagnostico, 'Diagnóstico corregido B');
    assert.equal(vAmendData.visit.amendments.length, 1, '#3: Exactly 1 NOM-004 amendment must be logged');

    const totalVisitsForPat = (
      getDb()
        .prepare('SELECT COUNT(*) AS cnt FROM visits WHERE patient_id = ?')
        .get(patVisit) as { cnt: number }
    ).cnt;
    assert.equal(totalVisitsForPat, 1, '#3: Patient must still have strictly 1 visit row');
    console.log('[v1617] PASS #3: Visit idempotency_hash replay vs 409 conflict + NOM-004 amendment');

    // =========================================================================
    // 6. Stable operation_id idempotency (photos, comparisons & inventory adjustments)
    // =========================================================================
    const patOps = await createPatient('Idempotencia', 'Adjuntos', '6271700004');
    // Grant digital photo consent first (enforced since v1.6.16)
    const consentRes = await fetch(`${baseUrl}/api/patients/${patOps}/documents/consent`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha_documento: today,
        procedimiento: 'QUIROPODIA',
        riesgos_explicados: 'Riesgos explicados',
        autoriza_fotos: true,
        autoriza_publicidad: false,
        firmante_tipo: 'paciente',
        firmante_nombre: 'Adjuntos Idempotencia',
        profesional_nombre: 'Dinorah Salas Blancarte',
        signatureDataUrl: TINY_PNG_DATA_URL,
      }),
    });
    assert.equal(consentRes.status, 201);

    const vOp1Res = await fetch(`${baseUrl}/api/patients/${patOps}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: today, motivo_consulta: 'Consulta 1 fotos' }),
    });
    assert.equal(vOp1Res.status, 201);
    const vOp1Id = ((await vOp1Res.json()) as { visit: { id: number } }).visit.id;

    const vOp2Res = await fetch(`${baseUrl}/api/patients/${patOps}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: today, motivo_consulta: 'Consulta 2 fotos' }),
    });
    assert.equal(vOp2Res.status, 201);
    const vOp2Id = ((await vOp2Res.json()) as { visit: { id: number } }).visit.id;

    // 6A. Visit photos operation_id
    const photoOp1 = 'op-photo-before-v1617-001';
    const p1Res = await fetch(`${baseUrl}/api/visits/${vOp1Id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'antes',
        dataUrl: TINY_PNG_DATA_URL,
        nota: 'Antes inicial',
        operation_id: photoOp1,
      }),
    });
    assert.equal(p1Res.status, 201);
    const p1Data = (await p1Res.json()) as { photo: { id: number; file_path: string } };

    // Repeat same operation_id on same visit -> 200 idempotent_replay: true
    const p1ReplayRes = await fetch(`${baseUrl}/api/visits/${vOp1Id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'antes',
        dataUrl: TINY_PNG_DATA_URL,
        nota: 'Antes inicial',
        operation_id: photoOp1,
      }),
    });
    assert.equal(p1ReplayRes.status, 200, '#6A: Photo replay must return 200');
    const p1ReplayData = (await p1ReplayRes.json()) as {
      photo: { id: number };
      idempotent_replay?: boolean;
    };
    assert.equal(p1ReplayData.idempotent_replay, true);
    assert.equal(p1ReplayData.photo.id, p1Data.photo.id);

    // Cross-visit reuse of same operation_id -> 409 Conflict
    const p1CrossRes = await fetch(`${baseUrl}/api/visits/${vOp2Id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'antes',
        dataUrl: TINY_PNG_DATA_URL,
        operation_id: photoOp1,
      }),
    });
    assert.equal(p1CrossRes.status, 409, '#6A: Cross-visit photo operation_id must return 409');

    // Upload a second photo with a NEW operation_id (despues) -> 201
    const p2Res = await fetch(`${baseUrl}/api/visits/${vOp1Id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'despues',
        dataUrl: TINY_PNG_DATA_URL,
        operation_id: 'op-photo-after-v1617-002',
      }),
    });
    assert.equal(p2Res.status, 201);
    const p2Data = (await p2Res.json()) as { photo: { id: number } };

    const photoCountV1 = (
      getDb()
        .prepare('SELECT COUNT(*) AS cnt FROM visit_photos WHERE visit_id = ?')
        .get(vOp1Id) as { cnt: number }
    ).cnt;
    assert.equal(photoCountV1, 2, '#6A: Visit 1 must have strictly 2 photos (no duplicate on replay)');

    // 6B. Photo comparisons operation_id
    const compOp1 = 'op-comp-v1617-001';
    const c1Res = await fetch(`${baseUrl}/api/visits/${vOp1Id}/comparisons`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        before_photo_id: p1Data.photo.id,
        after_photo_id: p2Data.photo.id,
        titulo: 'Comparativa v1.6.17',
        dataUrl: TINY_PNG_DATA_URL,
        operation_id: compOp1,
      }),
    });
    assert.equal(c1Res.status, 201);
    const c1Data = (await c1Res.json()) as { comparison: { id: number } };

    const c1ReplayRes = await fetch(`${baseUrl}/api/visits/${vOp1Id}/comparisons`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        before_photo_id: p1Data.photo.id,
        after_photo_id: p2Data.photo.id,
        titulo: 'Comparativa v1.6.17',
        dataUrl: TINY_PNG_DATA_URL,
        operation_id: compOp1,
      }),
    });
    assert.equal(c1ReplayRes.status, 200, '#6B: Comparison replay must return 200');
    const c1ReplayData = (await c1ReplayRes.json()) as {
      comparison: { id: number };
      idempotent_replay?: boolean;
    };
    assert.equal(c1ReplayData.idempotent_replay, true);
    assert.equal(c1ReplayData.comparison.id, c1Data.comparison.id);

    const c1CrossRes = await fetch(`${baseUrl}/api/visits/${vOp2Id}/comparisons`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        titulo: 'Cross visit comp',
        dataUrl: TINY_PNG_DATA_URL,
        operation_id: compOp1,
      }),
    });
    assert.equal(c1CrossRes.status, 409, '#6B: Cross-visit comparison operation_id must return 409');

    const compCountV1 = (
      getDb()
        .prepare('SELECT COUNT(*) AS cnt FROM photo_comparisons WHERE visit_id = ?')
        .get(vOp1Id) as { cnt: number }
    ).cnt;
    assert.equal(compCountV1, 1, '#6B: Exactly 1 comparison row must exist');

    // 6C. Inventory adjustments operation_id
    const inv1Create = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombre: 'Gasa Estéril v1617',
        tipo: 'insumo_clinico',
        stock_actual: 10,
        stock_minimo: 5,
        precio_venta: 0,
      }),
    });
    assert.equal(inv1Create.status, 201);
    const inv1Id = ((await inv1Create.json()) as { item: { id: number } }).item.id;

    const inv2Create = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombre: 'Bisturí #15 v1617',
        tipo: 'insumo_clinico',
        stock_actual: 10,
        stock_minimo: 5,
        precio_venta: 0,
      }),
    });
    assert.equal(inv2Create.status, 201);
    const inv2Id = ((await inv2Create.json()) as { item: { id: number } }).item.id;

    const invOp1 = 'op-inv-deduct-v1617-001';
    const adj1Res = await fetch(`${baseUrl}/api/inventory/${inv1Id}/adjust`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        tipo_movimiento: 'salida',
        cantidad: 1,
        motivo: 'Insumo consulta',
        operation_id: invOp1,
      }),
    });
    assert.equal(adj1Res.status, 200);
    const adj1Data = (await adj1Res.json()) as {
      item: { stock_actual: number };
      movement: { id: number };
    };
    assert.equal(adj1Data.item.stock_actual, 9);

    // Repeat exact same operation_id -> 200 idempotent_replay: true, stock stays 9!
    const adj1ReplayRes = await fetch(`${baseUrl}/api/inventory/${inv1Id}/adjust`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        tipo_movimiento: 'salida',
        cantidad: 1,
        motivo: 'Insumo consulta',
        operation_id: invOp1,
      }),
    });
    assert.equal(adj1ReplayRes.status, 200, '#6C: Inventory adjustment replay must return 200');
    const adj1ReplayData = (await adj1ReplayRes.json()) as {
      item: { stock_actual: number };
      movement: { id: number };
      idempotent_replay?: boolean;
    };
    assert.equal(adj1ReplayData.idempotent_replay, true);
    assert.equal(adj1ReplayData.item.stock_actual, 9, '#6C: Replay must NOT deduct stock twice');
    assert.equal(adj1ReplayData.movement.id, adj1Data.movement.id);

    // Cross-item reuse of operation_id -> 409 Conflict
    const adjCrossRes = await fetch(`${baseUrl}/api/inventory/${inv2Id}/adjust`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        tipo_movimiento: 'salida',
        cantidad: 1,
        motivo: 'Otro insumo',
        operation_id: invOp1,
      }),
    });
    assert.equal(adjCrossRes.status, 409, '#6C: Cross-item inventory operation_id must return 409');

    // New operation_id deducts normally (9 -> 8)
    const adj2Res = await fetch(`${baseUrl}/api/inventory/${inv1Id}/adjust`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        tipo_movimiento: 'salida',
        cantidad: 1,
        motivo: 'Segunda consulta',
        operation_id: 'op-inv-deduct-v1617-002',
      }),
    });
    assert.equal(adj2Res.status, 200);
    const adj2Data = (await adj2Res.json()) as { item: { stock_actual: number } };
    assert.equal(adj2Data.item.stock_actual, 8, '#6C: Distinct operation_id must deduct stock normally');

    console.log('[v1617] PASS #6: operation_id idempotency on photos, comparisons & inventory');

    // =========================================================================
    // 4. Full backup DB-referenced media verification + auto-backup safety
    // =========================================================================
    // Baseline intact full backup (all referenced files exist on disk)
    const intactBackup = await createBackupZip({
      dataDir: tempDir,
      targetDir: getBackupsDir(tempDir),
      filename: 'manual-intact-v1617.zip',
      dbOnly: false,
    });
    assert.equal(intactBackup.complete, true, '#4: Intact full backup must report complete: true');
    assert.equal(intactBackup.missingReferencedCount, 0);

    // Delete the uploaded photo file on disk while keeping its DB reference in visit_photos
    const missingRelPath = p1Data.photo.file_path;
    const missingAbsPath = path.join(getUploadsDir(), missingRelPath);
    assert.ok(fs.existsSync(missingAbsPath), '#4: Uploaded photo file must exist before test deletion');
    const savedPhotoBytes = fs.readFileSync(missingAbsPath);
    fs.unlinkSync(missingAbsPath);

    // Manual full backup must flag complete: false & list the missing file
    const incompleteManual = await createBackupZip({
      dataDir: tempDir,
      targetDir: getBackupsDir(tempDir),
      filename: 'manual-incomplete-v1617.zip',
      dbOnly: false,
    });
    assert.equal(
      incompleteManual.complete,
      false,
      '#4: Full backup with missing referenced media must report complete: false'
    );
    assert.equal(incompleteManual.missingReferencedCount, 1);
    assert.ok(
      incompleteManual.missingReferencedFiles?.some((f) => f.includes(path.basename(missingRelPath))),
      '#4: missingReferencedFiles must list the missing photo'
    );

    const inspectedIncomplete = inspectBackupZip({ zipPath: incompleteManual.fullPath });
    assert.equal(inspectedIncomplete.complete, false, '#4: inspectBackupZip must report complete: false');
    assert.equal(inspectedIncomplete.missingReferencedCount, 1);
    assert.ok((inspectedIncomplete.missingReferencedFiles?.length ?? 0) === 1);

    // Seed a prior valid full auto-backup so we can prove incomplete auto-backup does NOT prune it
    const backupsDir = getBackupsDir(tempDir);
    const priorGoodBackupPath = path.join(backupsDir, 'auto-respaldo-2026-01-01.zip');
    fs.copyFileSync(intactBackup.fullPath, priorGoodBackupPath);

    setSetting('auto_backup_enabled', '1');
    setSetting('auto_backup_mode', 'full');
    setSetting('auto_backup_retention', '1');
    setSetting('auto_backup_dir', '');
    setSetting('last_auto_backup_date', '');
    setSetting('last_auto_full_backup_date', '');
    setSetting('last_backup_warning', '');

    // Run auto-backup while photo is missing
    await runAutoDailyBackupIfNeeded(tempDir);

    const incompleteAutoPath = path.join(backupsDir, `auto-respaldo-incompleto-${today}.zip`);
    const normalAutoPath = path.join(backupsDir, `auto-respaldo-${today}.zip`);
    assert.ok(
      fs.existsSync(incompleteAutoPath),
      '#4: Incomplete auto-backup must be saved under auto-respaldo-incompleto-YYYY-MM-DD.zip'
    );
    assert.ok(
      !fs.existsSync(normalAutoPath),
      '#4: Incomplete auto-backup must NOT be saved under healthy auto-respaldo-YYYY-MM-DD.zip'
    );
    assert.ok(
      fs.existsSync(priorGoodBackupPath),
      '#4: Incomplete auto-backup must NOT prune prior valid full auto-backups'
    );
    assert.equal(
      getSetting('last_auto_backup_date', ''),
      '',
      '#4: Incomplete auto-backup must NOT advance last_auto_backup_date'
    );
    assert.equal(
      getSetting('last_auto_full_backup_date', ''),
      '',
      '#4: Incomplete auto-backup must NOT advance last_auto_full_backup_date'
    );
    assert.ok(
      getSetting('last_backup_warning', '').length > 0,
      '#4: Incomplete auto-backup must persist a clear last_backup_warning'
    );

    // Restore the missing photo file and re-run auto-backup on the SAME day -> must recover cleanly!
    fs.writeFileSync(missingAbsPath, savedPhotoBytes);
    await runAutoDailyBackupIfNeeded(tempDir);

    assert.ok(
      fs.existsSync(normalAutoPath),
      '#4: Once file is restored, same-day auto-backup must succeed and write auto-respaldo-YYYY-MM-DD.zip'
    );
    assert.equal(getSetting('last_auto_backup_date', ''), today);
    assert.equal(getSetting('last_auto_full_backup_date', ''), today);
    assert.equal(
      getSetting('last_backup_warning', ''),
      '',
      '#4: Intact full auto-backup must clear last_backup_warning'
    );
    const inspectedRecovered = inspectBackupZip({ zipPath: normalAutoPath });
    assert.equal(inspectedRecovered.complete, true);
    assert.equal(inspectedRecovered.missingReferencedCount, 0);

    console.log('[v1617] PASS #4: Full backup DB-referenced media verification & auto-backup guard');

    // =========================================================================
    // 1D. Deterministic pre-v1.6.17 debt_payments backfill migration test
    // =========================================================================
    if (serverHandle) {
      serverHandle.server.closeAllConnections?.();
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
      serverHandle = null;
    }
    closeMobileBridgeServer();
    closeDb();

    const migrateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-v1617-mig-'));
    try {
      initDb(migrateDir);
      const mdb = getDb();

      // Patient 1: legacy general abono of $100 converted to saldo_a_favor = 100 BEFORE v1.6.17
      const p1Id = Number(
        mdb
          .prepare(
            "INSERT INTO patients (apellidos, nombres, fecha_registro, saldo_a_favor) VALUES ('Mig', 'CreditOnFile', ?, 100)"
          )
          .run(today).lastInsertRowid
      );
      const dp1Id = Number(
        mdb
          .prepare(
            "INSERT INTO debt_payments (patient_id, ticket_id, fecha, monto, metodo_pago, estado, credito_convertido, reembolsado) VALUES (?, NULL, ?, 100, 'efectivo', 'activo', 0, 0)"
          )
          .run(p1Id, today).lastInsertRowid
      );

      // Patient 2: legacy general abono of $100 converted & ALREADY SPENT on active Ticket 2 (saldo_a_favor = 0, ticket.saldo_a_favor_aplicado = 100)
      const p2Id = Number(
        mdb
          .prepare(
            "INSERT INTO patients (apellidos, nombres, fecha_registro, saldo_a_favor) VALUES ('Mig', 'CreditSpent', ?, 0)"
          )
          .run(today).lastInsertRowid
      );
      const dp2Id = Number(
        mdb
          .prepare(
            "INSERT INTO debt_payments (patient_id, ticket_id, fecha, monto, metodo_pago, estado, credito_convertido, reembolsado) VALUES (?, NULL, ?, 100, 'efectivo', 'activo', 0, 0)"
          )
          .run(p2Id, today).lastInsertRowid
      );
      mdb
        .prepare(
          "INSERT INTO tickets (folio, patient_id, fecha, subtotal, descuento, total, monto_pagado, saldo_generado, saldo_a_favor_aplicado, metodo_pago, estado) VALUES ('TK-MIG-001', ?, ?, 450, 0, 450, 350, 0, 100, 'efectivo', 'activo')"
        )
        .run(p2Id, today);

      // Reset migration flag so initDb() runs the v1.6.17 backfill on restart
      mdb
        .prepare("DELETE FROM app_settings WHERE key = 'migration_v1617_debt_payments_resolution_backfill'")
        .run();
      closeDb();

      initDb(migrateDir);
      const mdbAfter = getDb();
      const dp1After = mdbAfter
        .prepare('SELECT credito_convertido, reembolsado FROM debt_payments WHERE id = ?')
        .get(dp1Id) as { credito_convertido: number; reembolsado: number };
      const dp2After = mdbAfter
        .prepare('SELECT credito_convertido, reembolsado FROM debt_payments WHERE id = ?')
        .get(dp2Id) as { credito_convertido: number; reembolsado: number };

      assert.equal(dp1After.credito_convertido, 100, '#1D: Backfill must mark $100 credit-on-file abono');
      assert.equal(dp2After.credito_convertido, 100, '#1D: Backfill must mark $100 spent-credit abono');
      assert.equal(
        getSetting('migration_v1617_debt_payments_resolution_backfill', ''),
        '1',
        '#1D: Migration flag must be persisted'
      );
      closeDb();
    } finally {
      fs.rmSync(migrateDir, { recursive: true, force: true });
    }
    console.log('[v1617] PASS #1D: Deterministic pre-v1.6.17 debt_payments backfill migration');

    // =========================================================================
    // 5 & Frontend contract verification (#2, #3, #4, #5, #6)
    // =========================================================================
    const billingSrc = readRepoFile('src/pages/BillingPage.tsx');
    assert.ok(
      billingSrc.includes('normalizedCheckoutSignature') &&
        billingSrc.includes('pendingUncertainCheckoutRef') &&
        billingSrc.includes('getTicketByIdempotencyKey'),
      'Frontend #2: BillingPage must implement normalized centavo signature + pendingUncertainCheckoutRef + getTicketByIdempotencyKey recovery'
    );

    const visitModalSrc = readRepoFile('src/components/VisitFormModal.tsx');
    assert.ok(
      visitModalSrc.includes('normalizedCheckoutSignature') &&
        visitModalSrc.includes('pendingUncertainCheckoutRef') &&
        visitModalSrc.includes('getTicketByIdempotencyKey'),
      'Frontend #2: VisitFormModal must implement normalized centavo signature + pendingUncertainCheckoutRef + getTicketByIdempotencyKey recovery'
    );
    assert.ok(
      visitModalSrc.includes('idempotency_conflict') &&
        visitModalSrc.includes('onExistingVisitRecovered') &&
        visitModalSrc.includes('buildDiagnosisSnapshotFromVisit'),
      'Frontend #3: VisitFormModal must recover existing_visit on 409 idempotency_conflict without losing edited fields'
    );
    assert.ok(
      visitModalSrc.includes('hasUnresolvedPostSave') &&
        visitModalSrc.includes('hasUnresolvedPostSave ? requestClose : onCancel'),
      'Frontend #5: VisitFormModal must keep postSaveFailures active & guarded inside step === done'
    );
    assert.ok(
      visitModalSrc.includes('operation_id: supplyOpId') &&
        visitModalSrc.includes('operation_id: def.entry.operationId') &&
        visitModalSrc.includes('operation_id: clinicalCompOpIdRef.current') &&
        visitModalSrc.includes('operation_id: pediCompOpIdRef.current'),
      'Frontend #6: VisitFormModal must send stable operation_id for supplies, photos and comparisons'
    );

    const patientDetailSrc = readRepoFile('src/pages/PatientDetailPage.tsx');
    assert.ok(
      patientDetailSrc.includes('onExistingVisitRecovered'),
      'Frontend #3: PatientDetailPage must wire onExistingVisitRecovered to VisitFormModal'
    );

    const settingsSrc = readRepoFile('src/components/SettingsModal.tsx');
    assert.ok(
      settingsSrc.includes('last_backup_warning') &&
        settingsSrc.includes('inspectInfo.complete === false'),
      'Frontend #4: SettingsModal must display last_backup_warning and incomplete-backup restore warning'
    );

    console.log('[v1617] PASS Frontend contracts (#2, #3, #4, #5, #6)');
    console.log('ALL v1.6.17 FINAL STABILIZATION CHECKS PASSED (6/6)!');
  } finally {
    if (serverHandle) {
      serverHandle.server.closeAllConnections?.();
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeMobileBridgeServer();
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

runStabilizeV1617Verification().catch((err) => {
  console.error('v1.6.17 verification FAILED:', err);
  process.exit(1);
});
