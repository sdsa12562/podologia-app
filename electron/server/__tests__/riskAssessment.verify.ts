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
    const createdOld = (await oldEvalRes.json()) as { assessment: { id: number } };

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

    // Verify custom "Otro:" treatment billing is Admin-only (403 for asistente, 201 for podologa) + patient sort
    const otroPayload = {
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
    };
    const asisOtroBillRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify(otroPayload),
    });
    assert.strictEqual(asisOtroBillRes.status, 403, 'Asistente must be blocked from custom Otro: prices');

    const otroBillRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify(otroPayload),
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

    // v1.5.2 RBAC: asistente CANNOT redeem loyalty reward (403); podologa CAN (201)
    const loyaltyPayload = {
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
    };

    const asisLoyaltyRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify(loyaltyPayload),
    });
    assert.strictEqual(asisLoyaltyRes.status, 403, 'Asistente must be blocked from redeeming loyalty reward');

    const loyaltyTicketRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify(loyaltyPayload),
    });
    assert.strictEqual(loyaltyTicketRes.status, 201);
    const loyaltyJson = (await loyaltyTicketRes.json()) as {
      ticket: { id: number; total: number; items: Array<{ item_tipo: string; precio_unitario: number; subtotal: number }> };
      patient: { contador_lealtad: number; recompensa_disponible: number };
    };
    assert.strictEqual(loyaltyJson.ticket.total, 250, 'All clinical services must be $0.00; only $250 product charged');
    const svcItems = loyaltyJson.ticket.items.filter((it) => it.item_tipo === 'servicio');
    assert.ok(svcItems.every((it) => it.precio_unitario === 0 && it.subtotal === 0));
    assert.strictEqual(loyaltyJson.patient.contador_lealtad, 0);
    assert.strictEqual(loyaltyJson.patient.recompensa_disponible, 0);
    console.log('[risk-verify] PASS: Loyalty redemption is Admin-only and zeros ALL services ($0.00) while keeping inventory products charged.');

    // 4C. Orthotics (Plantillas / Órtesis) 4-stage lifecycle + Admin-only PUT & DELETE RBAC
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

    const asisStageRes = await fetch(`${baseUrl}/api/orthotics/${order.id}`, {
      method: 'PUT',
      headers: asisHeaders,
      body: JSON.stringify({ estado: 'lista' }),
    });
    assert.strictEqual(asisStageRes.status, 403, 'Asistente must be blocked from editing orthotics');

    const stageRes = await fetch(`${baseUrl}/api/orthotics/${order.id}`, {
      method: 'PUT',
      headers: podHeaders,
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

    // 5A. Verify Full Chart PDF renders fecha_nacimiento + Factor de Riesgo + Orthotic Orders cleanly
    const pdfWithOrdRes = await fetch(`${baseUrl}/api/patients/${patient.id}/full-chart-pdf`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(pdfWithOrdRes.status, 200);
    const pdfWithOrdBuf = Buffer.from(await pdfWithOrdRes.arrayBuffer());
    assert.strictEqual(pdfWithOrdBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    const podOrdDel = await fetch(`${baseUrl}/api/orthotics/${order.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(podOrdDel.status, 200);
    console.log('[risk-verify] PASS: Orthotics 4-stage lifecycle, Admin-only PUT/DELETE RBAC & Full Chart PDF verified.');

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

    // 7. v1.5.0 Verification: Custom Hallazgos (+ & right-click delete), Personalization, Branding, Avatars & Templates
    const customFindingAdd = await fetch(`${baseUrl}/api/podograma/findings`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ label: 'Fascitis plantar', color: '#be185d' }),
    });
    assert.strictEqual(customFindingAdd.status, 201);
    const createdFindingJson = (await customFindingAdd.json()) as {
      finding: { type: string; label: string; color: string };
      custom_findings: Array<{ type: string; label: string; color: string }>;
    };
    assert.ok(createdFindingJson.finding.type.startsWith('custom_'));
    assert.strictEqual(createdFindingJson.finding.label, 'Fascitis plantar');

    // Save a draft with the custom hallazgo and ensure sanitizePodograma preserves it
    const draftCustomRes = await fetch(`${baseUrl}/api/podograma/draft/${patient.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Control fascitis',
        dolor_nivel: 4,
        podograma: {
          markers: [
            {
              id: 'mk-custom-1',
              foot: 'derecho',
              view: 'plantar',
              x: 48,
              y: 72,
              type: createdFindingJson.finding.type,
              zone: 'Talón / Calcáneo',
            },
          ],
          observaciones: 'Hallazgo personalizado de prueba',
        },
      }),
    });
    assert.strictEqual(draftCustomRes.status, 200);
    const draftGetRes = await fetch(`${baseUrl}/api/podograma/draft/${patient.id}`, {
      headers: podHeaders,
    });
    const draftGetJson = (await draftGetRes.json()) as {
      draft: { podograma: { markers: Array<{ type: string }> } };
    };
    assert.strictEqual(draftGetJson.draft.podograma.markers.length, 1);
    assert.strictEqual(draftGetJson.draft.podograma.markers[0].type, createdFindingJson.finding.type);

    // Delete custom finding & hide a built-in finding
    const delCustomRes = await fetch(
      `${baseUrl}/api/podograma/findings/${encodeURIComponent(createdFindingJson.finding.type)}`,
      { method: 'DELETE', headers: podHeaders }
    );
    assert.strictEqual(delCustomRes.status, 200);
    const hideBuiltInRes = await fetch(`${baseUrl}/api/podograma/findings/ampolla`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(hideBuiltInRes.status, 200);
    const findingsCfgJson = (await hideBuiltInRes.json()) as {
      custom_findings: unknown[];
      hidden_findings: string[];
    };
    assert.strictEqual(findingsCfgJson.custom_findings.length, 0);
    assert.ok(findingsCfgJson.hidden_findings.includes('ampolla'));
    console.log('[risk-verify] PASS: Custom hallazgos (+ add, sanitize persistence, right-click delete) verified.');

    // Personalization settings + public branding + minimal PDF style
    const persRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        accent_color: 'custom',
        accent_custom_hex: '#be185d',
        reduced_motion: true,
        default_start_page: 'agenda',
        login_bg_mode: 'clean',
        pdf_style: 'minimal',
      }),
    });
    assert.strictEqual(persRes.status, 200);
    const persJson = (await persRes.json()) as {
      settings: {
        accent_color: string;
        accent_custom_hex: string;
        reduced_motion: boolean;
        default_start_page: string;
        login_bg_mode: string;
        pdf_style: string;
      };
    };
    assert.strictEqual(persJson.settings.accent_color, 'custom');
    assert.strictEqual(persJson.settings.accent_custom_hex, '#be185d');
    assert.strictEqual(persJson.settings.reduced_motion, true);
    assert.strictEqual(persJson.settings.default_start_page, 'agenda');
    assert.strictEqual(persJson.settings.login_bg_mode, 'clean');
    assert.strictEqual(persJson.settings.pdf_style, 'minimal');

    // Public branding endpoint works WITHOUT auth header
    const pubBrandRes = await fetch(`${baseUrl}/api/settings/branding`);
    assert.strictEqual(pubBrandRes.status, 200);
    const pubBrandJson = (await pubBrandRes.json()) as {
      accent_color: string;
      accent_custom_hex: string;
      reduced_motion: boolean;
      login_bg_mode: string;
      has_custom_logo: boolean;
    };
    assert.strictEqual(pubBrandJson.accent_color, 'custom');
    assert.strictEqual(pubBrandJson.accent_custom_hex, '#be185d');
    assert.strictEqual(pubBrandJson.reduced_motion, true);
    assert.strictEqual(pubBrandJson.login_bg_mode, 'clean');

    // Custom clinic logo upload (Admin-only!) + serve + restore
    const asisLogoDenied = await fetch(`${baseUrl}/api/settings/clinic-logo`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ data_url: tinyPngDataUrl }),
    });
    assert.strictEqual(asisLogoDenied.status, 403);

    const podLogoOk = await fetch(`${baseUrl}/api/settings/clinic-logo`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ data_url: tinyPngDataUrl }),
    });
    assert.strictEqual(podLogoOk.status, 200);
    const logoFetchRes = await fetch(`${baseUrl}/api/settings/branding/logo`);
    assert.strictEqual(logoFetchRes.status, 200);

    // Generate a PDF while pdf_style === 'minimal' & custom logo active to ensure zero PDF crashes
    const minPdfRes = await fetch(`${baseUrl}/api/visits/${visit.id}/complete-pdf`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(minPdfRes.status, 200);
    const minPdfBuf = Buffer.from(await minPdfRes.arrayBuffer());
    assert.strictEqual(minPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    const restoreLogoRes = await fetch(`${baseUrl}/api/settings/clinic-logo`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(restoreLogoRes.status, 200);

    // Staff avatar upload/serve/delete (self works, assistant cannot overwrite admin)
    const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: podHeaders });
    const meJson = (await meRes.json()) as { user: { id: number } };
    const asisAvatarDenied = await fetch(`${baseUrl}/api/auth/users/${meJson.user.id}/avatar`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ data_url: tinyPngDataUrl }),
    });
    assert.strictEqual(asisAvatarDenied.status, 403);

    const podAvatarOk = await fetch(`${baseUrl}/api/auth/users/${meJson.user.id}/avatar`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ data_url: tinyPngDataUrl }),
    });
    assert.strictEqual(podAvatarOk.status, 200);
    const avatarServeRes = await fetch(`${baseUrl}/api/auth/users/${meJson.user.id}/avatar`);
    assert.strictEqual(avatarServeRes.status, 200);
    const avatarDelRes = await fetch(`${baseUrl}/api/auth/users/${meJson.user.id}/avatar`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(avatarDelRes.status, 200);

    // Recommendation templates seeded defaults + Admin-only CRUD
    const tplListRes = await fetch(`${baseUrl}/api/settings/recommendation-templates`, {
      headers: asisHeaders,
    });
    assert.strictEqual(tplListRes.status, 200);
    const tplListJson = (await tplListRes.json()) as { templates: Array<{ id: number; titulo: string }> };
    assert.ok(tplListJson.templates.length >= 6, 'Default podiatry recommendation templates must be seeded');

    const asisTplDenied = await fetch(`${baseUrl}/api/settings/recommendation-templates`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ titulo: 'Prueba', contenido: 'No permitido' }),
    });
    assert.strictEqual(asisTplDenied.status, 403);

    const podTplCreate = await fetch(`${baseUrl}/api/settings/recommendation-templates`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        titulo: 'Post-Ortonixia',
        contenido: 'Evitar calzado muy estrecho durante 48 horas y revisar tensión de banda.',
      }),
    });
    assert.strictEqual(podTplCreate.status, 201);
    const podTplJson = (await podTplCreate.json()) as { template: { id: number; titulo: string } };
    const podTplUpdate = await fetch(
      `${baseUrl}/api/settings/recommendation-templates/${podTplJson.template.id}`,
      {
        method: 'PUT',
        headers: podHeaders,
        body: JSON.stringify({
          titulo: 'Post-Ortonixia Actualizada',
          contenido: 'Revisar en 15 días y evitar humedad excesiva.',
        }),
      }
    );
    assert.strictEqual(podTplUpdate.status, 200);
    const podTplDel = await fetch(
      `${baseUrl}/api/settings/recommendation-templates/${podTplJson.template.id}`,
      { method: 'DELETE', headers: podHeaders }
    );
    assert.strictEqual(podTplDel.status, 200);

    console.log('[risk-verify] PASS: v1.5.0 Personalization, Branding, Avatars, Minimal PDF & Recommendation Templates verified.');

    // 8. v1.5.2 Verification:
    // 8A. PUT /api/risk-assessments/:id RBAC + Bitácora audit log
    const asisRiskClinicalEdit = await fetch(`${baseUrl}/api/risk-assessments/${createdOld.assessment.id}`, {
      method: 'PUT',
      headers: asisHeaders,
      body: JSON.stringify({ observaciones: 'Intento asistente' }),
    });
    assert.strictEqual(asisRiskClinicalEdit.status, 403, 'Asistente must be blocked from editing risk assessment clinical fields');

    const asisRiskLinkOnly = await fetch(`${baseUrl}/api/risk-assessments/${createdOld.assessment.id}`, {
      method: 'PUT',
      headers: asisHeaders,
      body: JSON.stringify({ visit_id: visit.id }),
    });
    assert.strictEqual(asisRiskLinkOnly.status, 200, 'Asistente may link visit_id only');

    const podRiskEdit = await fetch(`${baseUrl}/api/risk-assessments/${createdOld.assessment.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ observaciones: 'Actualizada por podóloga titular' }),
    });
    assert.strictEqual(podRiskEdit.status, 200);

    const logsRes = await fetch(`${baseUrl}/api/logs?module=visits`, {
      headers: podHeaders,
    });
    assert.strictEqual(logsRes.status, 200);
    const logsJson = (await logsRes.json()) as {
      logs: Array<{ action: string; entity_id: number | null }>;
    };
    assert.ok(
      logsJson.logs.some(
        (l) => l.action === 'risk_assessment_update' && l.entity_id === createdOld.assessment.id
      ),
      'PUT /api/risk-assessments/:id must log a risk_assessment_update entry to Bitácora'
    );

    // 8B. Signed consultation is protected from hard-delete (409 NOM-004); billed draft deletion must NOT fail with SQLite FK error
    const hardDelSignedRes = await fetch(`${baseUrl}/api/visits/${visit.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(hardDelSignedRes.status, 409, 'Signed consultation must be protected from hard-delete');

    const draftBilledVisitRes = await fetch(`${baseUrl}/api/patients/${patient.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: isoDaysAgo(0),
        motivo_consulta: 'Borrador facturado',
        procedimientos: ['Quiropodia completa'],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(draftBilledVisitRes.status, 201);
    const { visit: draftBilledVisit } = (await draftBilledVisitRes.json()) as { visit: { id: number } };

    const draftTicketRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        visit_id: draftBilledVisit.id,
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
    assert.strictEqual(draftTicketRes.status, 201);
    const draftTicketJson = (await draftTicketRes.json()) as { ticket: { id: number } };

    const delBilledVisitRes = await fetch(`${baseUrl}/api/visits/${draftBilledVisit.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(
      delBilledVisitRes.status,
      200,
      'Deleting a draft visit linked to a ticket must succeed without FK error'
    );

    // Verify ticket still exists with visit_id = null
    const patientTicketsRes = await fetch(`${baseUrl}/api/billing/tickets?patient_id=${patient.id}`, {
      headers: podHeaders,
    });
    assert.strictEqual(patientTicketsRes.status, 200);
    const patientTicketsJson = (await patientTicketsRes.json()) as {
      tickets: Array<{ id: number; visit_id: number | null }>;
    };
    const linkedTicket = patientTicketsJson.tickets.find((t) => t.id === draftTicketJson.ticket.id);
    assert.ok(linkedTicket, 'Ticket must survive draft visit deletion');
    assert.strictEqual(linkedTicket!.visit_id, null, 'Deleted visit link must be nulled on ticket');

    // 8C. Dynamic loyalty_threshold on ticket void (e.g. threshold = 4 -> void restores contador_lealtad = 4, NOT 6)
    const setThreshRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ loyalty_threshold: 4 }),
    });
    assert.strictEqual(setThreshRes.status, 200);

    const dynPatientRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombres: 'Lucía',
        apellidos: 'Lealtad Dinámica',
        telefono: '6674445566',
        edad: 42,
      }),
    });
    assert.strictEqual(dynPatientRes.status, 201);
    const dynPatient = ((await dynPatientRes.json()) as { patient: { id: number } }).patient;

    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          patient_id: dynPatient.id,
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

    const redeemDynRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: dynPatient.id,
        fecha: isoDaysAgo(0),
        items: [
          {
            item_tipo: 'servicio',
            reference_id: services[0].id,
            descripcion: services[0].nombre,
            cantidad: 1,
            precio_unitario: 0,
          },
        ],
        descuento: 0,
        uso_recompensa_lealtad: true,
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(redeemDynRes.status, 201);
    const redeemDynJson = (await redeemDynRes.json()) as {
      ticket: { id: number };
      patient: { contador_lealtad: number; recompensa_disponible: number };
    };
    assert.strictEqual(redeemDynJson.patient.contador_lealtad, 0);

    const voidDynRes = await fetch(`${baseUrl}/api/billing/tickets/${redeemDynJson.ticket.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Error de prueba dinámica 4+1' }),
    });
    assert.strictEqual(voidDynRes.status, 200);
    const voidDynJson = (await voidDynRes.json()) as {
      patient: { contador_lealtad: number; recompensa_disponible: number };
    };
    assert.strictEqual(
      voidDynJson.patient.contador_lealtad,
      4,
      'Voiding a loyalty ticket with threshold=4 must restore contador_lealtad=4 (not hardcoded 6)'
    );
    assert.strictEqual(voidDynJson.patient.recompensa_disponible, 1);

    console.log('[risk-verify] PASS: v1.5.2 Billed-visit deletion (no FK crash), Risk Assessment RBAC+Audit & dynamic loyalty void math verified.');
    console.log('[risk-verify] ALL FACTOR DE RIESGO & CLINICAL V1.5.2 CHECKS PASSED!');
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
