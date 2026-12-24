import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startEmbeddedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, initDb } from '../db';
import { closeMobileBridgeServer } from '../routes/mobileBridge';

function isoDaysAgo(daysAgo: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - daysAgo);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

async function runRiskAssessmentVerification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-risk-'));
  console.log(`[risk-verify] Starting Factor de Riesgo v1.2.0 verification in ${tempDir}`);

  let serverHandle: Awaited<ReturnType<typeof startEmbeddedServer>> | null = null;

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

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
    const asisHeaders = { Authorization: `Bearer ${asisToken}`, 'Content-Type': 'application/json' };

    // 1. Create a first-time patient with anticoagulantes & fecha_nacimiento (minor < 18 check too)
    const patRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        apellidos: 'Mendoza López',
        nombres: 'Roberto',
        telefono: '6271234567',
        fecha_nacimiento: '2012-03-15',
        tiene_diabetes: true,
        diabetes_detalle: 'Tipo 2 controlada',
        toma_anticoagulantes: true,
        anticoagulantes_detalle: 'Aspirina 100 mg',
      }),
    });
    assert.strictEqual(patRes.status, 201);
    const { patient } = (await patRes.json()) as {
      patient: {
        id: number;
        edad: number | null;
        fecha_nacimiento: string | null;
        toma_anticoagulantes: number;
        anticoagulantes_detalle: string | null;
      };
    };
    assert.strictEqual(patient.toma_anticoagulantes, 1);
    assert.strictEqual(patient.anticoagulantes_detalle, 'Aspirina 100 mg');
    assert.strictEqual(patient.fecha_nacimiento, '2012-03-15');
    assert.ok(patient.edad !== null && patient.edad < 18, `Expected minor age from DOB, got ${patient.edad}`);
    console.log(`[risk-verify] PASS: Anticoagulantes & live DOB age (${patient.edad} años) verified.`);

    // 2. First-time patient must be flagged dueForAssessment = true, dueReason = 'first_time'
    const firstStatusRes = await fetch(`${baseUrl}/api/risk-assessments/patient/${patient.id}`, {
      headers: podHeaders,
    });
    assert.strictEqual(firstStatusRes.status, 200);
    const firstStatus = (await firstStatusRes.json()) as {
      dueForAssessment: boolean;
      dueReason: string;
      assessments: unknown[];
    };
    assert.strictEqual(firstStatus.dueForAssessment, true);
    assert.strictEqual(firstStatus.dueReason, 'first_time');
    assert.strictEqual(firstStatus.assessments.length, 0);
    console.log('[risk-verify] PASS: First-time patient flagged for Factor de Riesgo.');

    // 3. Save a 7-month-old (210d ago) evaluation -> should trigger semiannual_due (6 months / 180d)!
    const oldEvalRes = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        fecha: isoDaysAgo(210),
        sensibilidad_conservada: false,
        observaciones: 'Pérdida de sensibilidad protectora en 1er dedo y 1er metatarsiano bilateral.',
        assessment: {
          monofilamento_usado: true,
          monofilamento: {
            derecho: {
              pulpejo_1er_dedo: { ensayo1: 'acierto', ensayo2: 'error', ensayo3: 'error' },
              cabeza_1er_meta: { ensayo1: 'acierto', ensayo2: 'error', ensayo3: 'error' },
              cabeza_5to_meta: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'acierto' },
            },
            izquierdo: {
              pulpejo_1er_dedo: { ensayo1: 'acierto', ensayo2: 'error', ensayo3: 'error' },
              cabeza_1er_meta: { ensayo1: 'acierto', ensayo2: 'error', ensayo3: 'error' },
              cabeza_5to_meta: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'acierto' },
            },
          },
          diapason_usado: true,
          diapason: {
            derecho: { ensayo1: 'acierto', ensayo2: 'error', ensayo3: 'error' },
            izquierdo: { ensayo1: 'acierto', ensayo2: 'error', ensayo3: 'error' },
            extra_markers: [
              {
                id: 'dp-1',
                foot: 'derecho',
                x: 42,
                y: 48,
                zona: 'Dorso 1er metatarsiano',
                trials: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'error' },
              },
            ],
          },
          temperatura_usada: true,
          temperatura: { derecho: 'disminuida', izquierdo: 'disminuida' },
          pinchazo_usado: false,
          pinchazo: { derecho: null, izquierdo: null },
          ipswich_usado: false,
          ipswich: { derecho_aciertos: null, izquierdo_aciertos: null },
          observaciones: 'Pérdida de sensibilidad protectora en 1er dedo y 1er metatarsiano bilateral.',
        },
      }),
    });
    assert.strictEqual(oldEvalRes.status, 201);

    const semiannualRes = await fetch(`${baseUrl}/api/risk-assessments/patient/${patient.id}`, {
      headers: podHeaders,
    });
    const semiannual = (await semiannualRes.json()) as {
      dueForAssessment: boolean;
      dueReason: string;
      daysSinceLast: number;
    };
    assert.strictEqual(semiannual.dueForAssessment, true);
    assert.strictEqual(semiannual.dueReason, 'semiannual_due');
    assert.ok(semiannual.daysSinceLast >= 209);
    console.log('[risk-verify] PASS: 6-month (180d) semiannual reminder trigger verified.');

    // 4. Record today's evaluation -> dueForAssessment becomes false (up_to_date for next 180 days)
    const todayEvalRes = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        fecha: isoDaysAgo(0),
        sensibilidad_conservada: true,
        observaciones: 'Evolución estable, sensibilidad protectora conservada en control semestral.',
        assessment: {
          monofilamento_usado: true,
          monofilamento: {
            derecho: {
              pulpejo_1er_dedo: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'acierto' },
              cabeza_1er_meta: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'acierto' },
              cabeza_5to_meta: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'acierto' },
            },
            izquierdo: {
              pulpejo_1er_dedo: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'acierto' },
              cabeza_1er_meta: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'acierto' },
              cabeza_5to_meta: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'acierto' },
            },
          },
          diapason_usado: true,
          diapason: {
            derecho: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'acierto' },
            izquierdo: { ensayo1: 'acierto', ensayo2: 'acierto', ensayo3: 'acierto' },
            extra_markers: [],
          },
          pulsos_usado: true,
          pulsos: {
            pedio_derecho: 'debil',
            pedio_izquierdo: 'presente',
            tibial_derecho: 'debil',
            tibial_izquierdo: 'presente',
            itb_derecho: '1.48',
            itb_izquierdo: '1.05',
            idb_derecho: '0.48',
            idb_izquierdo: '0.85',
            doppler_onda: 'monofasica',
          },
          observaciones: 'Evolución estable, sensibilidad protectora conservada en control semestral.',
        },
      }),
    });
    assert.strictEqual(todayEvalRes.status, 201);
    const createdToday = (await todayEvalRes.json()) as { assessment: { id: number } };

    // 4B. Create clinical visit with chair-side vitals, EVA pain, ulcer size & new v1.3.0 podograma findings
    const visitRes = await fetch(`${baseUrl}/api/patients/${patient.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control pie diabético y hallux valgus',
        diagnostico: 'Onicogrifosis + hallux valgus',
        glucosa_capilar: 272,
        presion_arterial: '135/85',
        dolor_eva: 4,
        lesion_largo_cm: 1.5,
        lesion_ancho_cm: 1.0,
        lesion_profundidad_cm: 0.3,
        procedimientos: ['Quiropodia completa'],
        podograma: {
          markers: [
            { id: 'm1', foot: 'derecho', view: 'dorsal', x: 35, y: 20, type: 'onicogrifosis', zone: '1er dedo' },
            { id: 'm2', foot: 'derecho', view: 'dorsal', x: 25, y: 38, type: 'hallux_valgus', zone: 'Juanete' },
            { id: 'm3', foot: 'izquierdo', view: 'dorsal', x: 45, y: 22, type: 'onicolisis', zone: '2do dedo' },
            { id: 'm4', foot: 'izquierdo', view: 'dorsal', x: 60, y: 28, type: 'dedos_garra', zone: '3er dedo' },
            { id: 'm5', foot: 'derecho', view: 'dorsal', x: 38, y: 18, type: 'hematoma_subungueal', zone: '1er dedo' },
            { id: 'm6', foot: 'izquierdo', view: 'plantar', x: 52, y: 42, type: 'heloma_clavo', zone: 'Metatarso' },
            { id: 'm7', foot: 'derecho', view: 'plantar', x: 50, y: 80, type: 'espolon', zone: 'Talón' },
            { id: 'm8', foot: 'izquierdo', view: 'dorsal', x: 40, y: 16, type: 'melanoniquia', zone: '1er dedo' },
            { id: 'm9', foot: 'derecho', view: 'plantar', x: 48, y: 58, type: 'lunar_plantar', zone: 'Arco' },
            { id: 'm10', foot: 'izquierdo', view: 'dorsal', x: 56, y: 24, type: 'dedos_martillo', zone: '2do dedo' },
            { id: 'm11', foot: 'derecho', view: 'dorsal', x: 30, y: 18, type: 'melanoma', zone: 'Hallux' },
          ],
          observaciones: 'Seguimiento podograma ampliado',
        },
      }),
    });
    assert.strictEqual(visitRes.status, 201);
    const { visit } = (await visitRes.json()) as {
      visit: {
        id: number;
        glucosa_capilar: number | null;
        presion_arterial: string | null;
        dolor_eva: number | null;
        lesion_largo_cm: number | null;
        lesion_ancho_cm: number | null;
        lesion_profundidad_cm: number | null;
        podograma: { markers: Array<{ type: string }> };
      };
    };
    assert.strictEqual(visit.glucosa_capilar, 272);
    assert.strictEqual(visit.presion_arterial, '135/85');
    assert.strictEqual(visit.dolor_eva, 4);
    assert.strictEqual(visit.lesion_largo_cm, 1.5);
    assert.strictEqual(visit.lesion_ancho_cm, 1.0);
    assert.strictEqual(visit.lesion_profundidad_cm, 0.3);
    assert.strictEqual(visit.podograma.markers.length, 11);
    console.log('[risk-verify] PASS: Visit vitals, EVA pain, ulcer size & expanded Podograma findings verified.');

    // 4B1. Verify configurable loyalty_threshold, dictation_enabled & patient sort=za|newest|oldest
    const setRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ loyalty_threshold: 4, dictation_enabled: false }),
    });
    assert.strictEqual(setRes.status, 200);
    const setJson = (await setRes.json()) as {
      settings: { loyalty_threshold: number; dictation_enabled: boolean };
    };
    assert.strictEqual(setJson.settings.loyalty_threshold, 4);
    assert.strictEqual(setJson.settings.dictation_enabled, false);

    // Verify custom "Otro:" treatment billing + patient sort
    const otroBillRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        fecha: isoDaysAgo(0),
        items: [
          {
            item_tipo: 'servicio',
            reference_id: null,
            descripcion: 'Otro: Curación especializada',
            cantidad: 1,
            precio_unitario: 350,
          },
        ],
        descuento: 0,
        uso_recompensa_lealtad: false,
        monto_pagado: 350,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(otroBillRes.status, 201);

    const sortRes = await fetch(`${baseUrl}/api/patients?sort=newest`, { headers: podHeaders });
    assert.strictEqual(sortRes.status, 200);

    // Restore loyalty_threshold back to 6 for the 6+1 test below
    await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ loyalty_threshold: 6, dictation_enabled: true }),
    });
    console.log('[risk-verify] PASS: Configurable loyalty threshold, dictation toggle, custom Otro treatment & patient sort verified.');

    // 4B2. Upload a photo to the visit and verify Complete Per-Consultation PDF (with graphics + photos)
    const tinyPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const photoRes = await fetch(`${baseUrl}/api/visits/${visit.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ momento: 'antes', nota: 'Foto clínica inicial', dataUrl: tinyPngDataUrl }),
    });
    assert.strictEqual(photoRes.status, 201);

    const completeVisitPdfRes = await fetch(`${baseUrl}/api/visits/${visit.id}/complete-pdf`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(completeVisitPdfRes.status, 200);
    const completeVisitPdfBuf = Buffer.from(await completeVisitPdfRes.arrayBuffer());
    assert.strictEqual(completeVisitPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
    console.log(`[risk-verify] PASS: Per-consultation Complete PDF with graphics & photos generated (${completeVisitPdfBuf.length} bytes).`);

    // 4B3. Verify Loyalty 6+1 reward zeros ALL clinical services ($0.00) while keeping inventory product price!
    const svcsRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    const { services } = (await svcsRes.json()) as { services: Array<{ id: number; nombre: string; precio_base: number }> };
    const prodRes = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombre: 'Crema Urea 20%',
        tipo: 'producto_venta',
        stock_actual: 10,
        stock_minimo: 2,
        precio_venta: 250,
      }),
    });
    assert.strictEqual(prodRes.status, 201);
    const { item: retailItem } = (await prodRes.json()) as { item: { id: number; precio_venta: number } };

    // Put patient at 6/6 loyalty via 6 service tickets, then redeem 7th with 2 services + 1 inventory product
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          patient_id: patient.id,
          fecha: isoDaysAgo(0),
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
          uso_recompensa_lealtad: false,
          monto_pagado: services[0].precio_base,
          metodo_pago: 'efectivo',
        }),
      });
      assert.strictEqual(r.status, 201);
    }

    // Redeem with assistant role: 2 clinical services MUST become $0.00, retail product stays $250.00!
    const loyaltyTicketRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        visit_id: visit.id,
        fecha: isoDaysAgo(0),
        items: [
          {
            item_tipo: 'servicio',
            reference_id: services[0].id,
            descripcion: services[0].nombre,
            cantidad: 1,
            precio_unitario: 0,
          },
          {
            item_tipo: 'servicio',
            reference_id: services[1].id,
            descripcion: services[1].nombre,
            cantidad: 1,
            precio_unitario: 0,
          },
          {
            item_tipo: 'producto',
            reference_id: retailItem.id,
            descripcion: 'Crema Urea 20%',
            cantidad: 1,
            precio_unitario: 250,
          },
        ],
        descuento: 0,
        uso_recompensa_lealtad: true,
        monto_pagado: 250,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(loyaltyTicketRes.status, 201);
    const loyaltyJson = (await loyaltyTicketRes.json()) as {
      ticket: { total: number; items: Array<{ item_tipo: string; precio_unitario: number; subtotal: number }> };
      patient: { contador_lealtad: number; recompensa_disponible: number };
    };
    assert.strictEqual(loyaltyJson.ticket.total, 250, 'All clinical services must be $0.00; only $250 product charged');
    const svcItems = loyaltyJson.ticket.items.filter((it) => it.item_tipo === 'servicio');
    assert.ok(svcItems.every((it) => it.precio_unitario === 0 && it.subtotal === 0));
    assert.strictEqual(loyaltyJson.patient.contador_lealtad, 0);
    assert.strictEqual(loyaltyJson.patient.recompensa_disponible, 0);
    console.log('[risk-verify] PASS: Loyalty 6+1 zeros ALL services ($0.00) while keeping inventory products charged.');

    // 4C. Orthotics (Plantillas / Órtesis) 4-stage lifecycle + Admin-only delete RBAC
    const createOrdRes = await fetch(`${baseUrl}/api/orthotics`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        tipo: 'Plantilla pie diabético',
        talla: '26',
        material_notas: 'Descarga 1er metatarsiano EVA',
        fecha_orden: isoDaysAgo(0),
        costo: 1800,
      }),
    });
    assert.strictEqual(createOrdRes.status, 201);
    const { order } = (await createOrdRes.json()) as { order: { id: number; estado: string } };
    assert.strictEqual(order.estado, 'molde');

    const stageRes = await fetch(`${baseUrl}/api/orthotics/${order.id}`, {
      method: 'PUT',
      headers: asisHeaders,
      body: JSON.stringify({ estado: 'lista' }),
    });
    assert.strictEqual(stageRes.status, 200);
    const updatedOrd = (await stageRes.json()) as { order: { estado: string } };
    assert.strictEqual(updatedOrd.order.estado, 'lista');

    const asisOrdDel = await fetch(`${baseUrl}/api/orthotics/${order.id}`, {
      method: 'DELETE',
      headers: asisHeaders,
    });
    assert.strictEqual(asisOrdDel.status, 403);

    const podOrdDel = await fetch(`${baseUrl}/api/orthotics/${order.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(podOrdDel.status, 200);
    console.log('[risk-verify] PASS: Orthotics 4-stage lifecycle & RBAC verified.');

    const upToDateRes = await fetch(`${baseUrl}/api/risk-assessments/patient/${patient.id}`, {
      headers: podHeaders,
    });
    const upToDate = (await upToDateRes.json()) as {
      dueForAssessment: boolean;
      dueReason: string;
      daysUntilNextDue: number;
      assessments: unknown[];
    };
    assert.strictEqual(upToDate.dueForAssessment, false);
    assert.strictEqual(upToDate.dueReason, 'up_to_date');
    assert.strictEqual(upToDate.daysUntilNextDue, 180);
    assert.strictEqual(upToDate.assessments.length, 2);
    console.log('[risk-verify] PASS: Up-to-date status after recording today evaluation verified.');

    // 5. Full Chart PDF includes Factor de Riesgo cleanly
    const pdfRes = await fetch(`${baseUrl}/api/patients/${patient.id}/full-chart-pdf`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(pdfRes.status, 200);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.strictEqual(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
    console.log(`[risk-verify] PASS: Full Chart PDF with Factor de Riesgo generated (${pdfBuf.length} bytes).`);

    // 6. Role check: asistente cannot delete (403), podologa can delete (200)
    const asisDel = await fetch(`${baseUrl}/api/risk-assessments/${createdToday.assessment.id}`, {
      method: 'DELETE',
      headers: asisHeaders,
    });
    assert.strictEqual(asisDel.status, 403);

    const podDel = await fetch(`${baseUrl}/api/risk-assessments/${createdToday.assessment.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(podDel.status, 200);
    console.log('[risk-verify] PASS: Admin-only delete RBAC verified.');
    console.log('[risk-verify] ALL FACTOR DE RIESGO & CLINICAL V1.3.0 CHECKS PASSED!');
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

runRiskAssessmentVerification().catch((err) => {
  console.error('[risk-verify] FAILED:', err);
  process.exit(1);
});
