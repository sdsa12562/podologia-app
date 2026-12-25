import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { startEmbeddedServer, type StartedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, initDb } from '../db';
import type { PatientEvolutionPayload } from '../services/patientEvolution';

function isoDaysAgo(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/**
 * Extracts raw + FlateDecode-inflated text streams from a PDF buffer so tests can assert
 * whether specific text strings appear or are excluded from generated PDFs.
 */
function extractAllPdfText(pdfBuf: Buffer): string {
  const parts: string[] = [pdfBuf.toString('latin1')];
  const raw = pdfBuf;
  let offset = 0;
  const streamToken = Buffer.from('stream');
  const endStreamToken = Buffer.from('endstream');

  while (offset < raw.length) {
    const startIdx = raw.indexOf(streamToken, offset);
    if (startIdx < 0) break;
    let dataStart = startIdx + streamToken.length;
    if (raw[dataStart] === 0x0d && raw[dataStart + 1] === 0x0a) dataStart += 2;
    else if (raw[dataStart] === 0x0a) dataStart += 1;
    const endIdx = raw.indexOf(endStreamToken, dataStart);
    if (endIdx < 0) break;
    const slice = raw.subarray(dataStart, endIdx);
    try {
      const inflated = zlib.inflateSync(slice);
      parts.push(inflated.toString('latin1'));
    } catch {
      // Not a FlateDecode stream (e.g. image stream)
    }
    offset = endIdx + endStreamToken.length;
  }

  return parts.join('\n');
}

async function runEvolutionV160Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-evolution-v160-'));
  console.log(`[evolution-v160] Starting Historia Clínica Evolutiva v1.6.0 verification in ${tempDir}`);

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
        body: JSON.stringify({ nombres, apellidos, telefono, edad: 58, ...extra }),
      });
      assert.strictEqual(res.status, 201);
      return ((await res.json()) as { patient: { id: number } }).patient;
    };

    const patA = await createPatient('Claudia', 'Evolucion Uno', '6676010101', { tiene_diabetes: 1 });
    const patB = await createPatient('Jorge', 'Aislado Dos', '6676020202');

    // =========================================================================
    // 1. Seed Visit 1 (60 days ago, signed), Visit 2 (10 days ago, signed),
    //    plus an unsigned draft (asistente) and a voided visit (podologa)
    // =========================================================================
    const d60 = isoDaysAgo(60);
    const d10 = isoDaysAgo(10);
    const dToday = isoDaysAgo(0);

    const INTERNAL_SECRET_NOTE = 'CONFIDENCIAL_NOTA_INTERNA_998877';

    // Visit 1: dolor_eva = 8, lesion = 2.4x1.8, glucosa = 210, presion = null (missing!),
    // podograma: heloma (Planta PD - will disappear -> pendiente_reevaluacion),
    //            onicomicosis (1er dedo PD - will persist -> persistente)
    const v1Res = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: d60,
        motivo_consulta: 'Valoración inicial',
        procedimientos: ['Quiropodia completa', 'Tratamiento de onicomicosis'],
        notas_evolucion: INTERNAL_SECRET_NOTE,
        recomendaciones: 'Aplicar crema con urea por las noches.',
        dolor_eva: 8,
        lesion_largo_cm: 2.4,
        lesion_ancho_cm: 1.8,
        glucosa_capilar: 210,
        pie_diabetico: {
          pulsos_pedio_tibial: 'presentes',
          sensibilidad_monofilamento: 'disminuida',
          integridad_piel: 'hiperqueratosis_fisuras',
          riesgo_nivel: 'moderado',
        },
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 45,
              y: 42,
              type: 'heloma',
              zone: 'Metatarso / Antepié plantar',
              note: 'Heloma doloroso',
            },
            {
              foot: 'derecho',
              view: 'dorsal',
              x: 28,
              y: 16,
              type: 'onicomicosis',
              zone: '1er dedo / Uña (Hallux)',
              note: 'Engrosamiento distal',
            },
          ],
          observaciones: 'Inicio de plan',
        },
      }),
    });
    assert.strictEqual(v1Res.status, 201);
    const { visit: v1 } = (await v1Res.json()) as { visit: { id: number } };

    // Visit 2: dolor_eva = 3, lesion = null (missing! must NOT coerce to 0!), glucosa = 135,
    // podograma: onicomicosis persists (persistente) + xerosis added (nuevo); heloma absent (pendiente_reevaluacion)
    const v2Res = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: d10,
        motivo_consulta: 'Control mensual',
        procedimientos: ['Quiropodia completa'],
        notas_evolucion: `${INTERNAL_SECRET_NOTE}_V2`,
        recomendaciones: 'Continuar hidratación diaria y calzado amplio.',
        referencia_medica: 'Revisión semestral con medicina interna',
        dolor_eva: 3,
        glucosa_capilar: 135,
        pie_diabetico: {
          pulsos_pedio_tibial: 'presentes',
          sensibilidad_monofilamento: 'conservada',
          integridad_piel: 'integra',
          riesgo_nivel: 'bajo',
        },
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'dorsal',
              x: 28,
              y: 16,
              type: 'onicomicosis',
              zone: '1er dedo / Uña (Hallux)',
              note: 'Mejoría en borde proximal',
            },
            {
              foot: 'izquierdo',
              view: 'plantar',
              x: 52,
              y: 84,
              type: 'xerosis',
              zone: 'Talón / Calcáneo',
              note: 'Resequedad leve',
            },
          ],
          observaciones: 'Buena evolución',
        },
      }),
    });
    assert.strictEqual(v2Res.status, 201);
    const { visit: v2 } = (await v2Res.json()) as { visit: { id: number } };

    // Unsigned draft by asistente with extreme values + photo -> MUST NOT leak into evolution!
    const draftRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: dToday,
        motivo_consulta: 'Borrador sin firma',
        dolor_eva: 10,
        glucosa_capilar: 450,
        presion_arterial: '190/110',
        procedimientos: ['Procedimiento Borrador Secreto'],
        podograma: {
          markers: [
            {
              foot: 'izquierdo',
              view: 'dorsal',
              x: 50,
              y: 50,
              type: 'ampolla',
              zone: 'Empeine medial',
            },
          ],
          observaciones: '',
        },
      }),
    });
    assert.strictEqual(draftRes.status, 201);
    const { visit: draftVisit } = (await draftRes.json()) as { visit: { id: number } };

    // Voided visit by podóloga -> MUST NOT leak into evolution!
    const voidTargetRes = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: dToday,
        motivo_consulta: 'Consulta anulada errónea',
        dolor_eva: 9,
        glucosa_capilar: 390,
        procedimientos: ['Procedimiento Anulado'],
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 30,
              y: 30,
              type: 'verruga',
              zone: 'Pulpejo 1er dedo',
            },
          ],
          observaciones: '',
        },
      }),
    });
    assert.strictEqual(voidTargetRes.status, 201);
    const { visit: voidVisit } = (await voidTargetRes.json()) as { visit: { id: number } };
    const voidRes = await fetch(`${baseUrl}/api/visits/${voidVisit.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Registro duplicado' }),
    });
    assert.strictEqual(voidRes.status, 200);

    // Upload photos: 1 on v1 (completed), 1 on v2 (completed), 1 on draftVisit, 1 on patB
    const uploadPhoto = async (visitId: number, momento: 'antes' | 'despues' | 'seguimiento', headers = podHeaders) => {
      const r = await fetch(`${baseUrl}/api/visits/${visitId}/photos`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ momento, dataUrl: TINY_PNG_DATA_URL, nota: `Foto ${momento}` }),
      });
      assert.strictEqual(r.status, 201);
      return ((await r.json()) as { photo: { id: number } }).photo;
    };
    const photoV1 = await uploadPhoto(v1.id, 'antes');
    const photoV2 = await uploadPhoto(v2.id, 'despues');
    const photoDraft = await uploadPhoto(draftVisit.id, 'seguimiento', asisHeaders);

    const patBVisitRes = await fetch(`${baseUrl}/api/patients/${patB.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: dToday,
        motivo_consulta: 'Consulta paciente B',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    const { visit: patBVisit } = (await patBVisitRes.json()) as { visit: { id: number } };
    const photoPatB = await uploadPhoto(patBVisit.id, 'antes');

    // Add a pending orthotic order for patA so "Pendiente para hoy" surfaces it
    const ordRes = await fetch(`${baseUrl}/api/orthotics`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patA.id,
        tipo: 'Plantilla personalizada de descarga',
        fecha_orden: d10,
        estado: 'lista',
      }),
    });
    assert.strictEqual(ordRes.status, 201);

    // =========================================================================
    // 2. Verify GET /api/patients/:id/evolution (both podologa & asistente can view)
    // =========================================================================
    const evAsisRes = await fetch(`${baseUrl}/api/patients/${patA.id}/evolution`, {
      headers: asisHeaders,
    });
    assert.strictEqual(evAsisRes.status, 200, 'Asistente must be allowed to view evolution');

    const evRes = await fetch(`${baseUrl}/api/patients/${patA.id}/evolution`, {
      headers: podHeaders,
    });
    assert.strictEqual(evRes.status, 200);
    const { evolution: ev } = (await evRes.json()) as { evolution: PatientEvolutionPayload };

    // Completed-visit filtering: strictly 2 completed visits, 1 pending draft shown separately
    assert.strictEqual(ev.summary.completed_visits_count, 2);
    assert.strictEqual(ev.summary.pending_drafts_count, 1);
    assert.strictEqual(ev.summary.first_visit_date, d60);
    assert.strictEqual(ev.summary.last_visit_date, d10);
    assert.strictEqual(ev.summary.followup_span_days, 50);

    // Metrics: drafts (EVA 10, glucosa 450, PA 190/110) & voided (EVA 9, glucosa 390) MUST NOT leak!
    assert.strictEqual(ev.metrics.dolor_eva.first?.value, 8);
    assert.strictEqual(ev.metrics.dolor_eva.previous?.value, 8);
    assert.strictEqual(ev.metrics.dolor_eva.latest?.value, 3);
    assert.strictEqual(ev.metrics.glucosa_capilar.first?.value, 210);
    assert.strictEqual(ev.metrics.glucosa_capilar.latest?.value, 135);

    // Missing measurements remain null (NEVER coerced to 0!)
    assert.strictEqual(ev.metrics.presion_arterial.first, null, 'Missing BP must remain null');
    assert.strictEqual(ev.metrics.presion_arterial.latest, null);
    assert.strictEqual(ev.metrics.lesion.count, 1, 'Only Visit 1 recorded lesion measurement');
    assert.strictEqual(ev.metrics.lesion.first?.value.largo_cm, 2.4);
    assert.strictEqual(ev.metrics.lesion.previous, null);
    assert.strictEqual(ev.metrics.lesion.latest?.value.largo_cm, 2.4);

    // Photos: strictly the 2 completed-visit photos (draft photo excluded!)
    assert.strictEqual(ev.photos.items.length, 2);
    assert.ok(!ev.photos.items.some((p) => p.id === photoDraft.id), 'Draft photo must not appear in evolution');

    // Foot map statuses: heloma=pendiente_reevaluacion, onicomicosis=persistente, xerosis=nuevo;
    // draft ampolla & voided verruga MUST NOT appear!
    assert.strictEqual(ev.foot_map.counts.total, 3);
    assert.strictEqual(ev.foot_map.counts.pendiente_reevaluacion, 1);
    assert.strictEqual(ev.foot_map.counts.persistente, 1);
    assert.strictEqual(ev.foot_map.counts.nuevo, 1);
    assert.strictEqual(ev.foot_map.counts.resuelto, 0);

    const helomaFinding = ev.foot_map.findings.find((f) => f.finding_type === 'heloma');
    const onicoFinding = ev.foot_map.findings.find((f) => f.finding_type === 'onicomicosis');
    const xerosisFinding = ev.foot_map.findings.find((f) => f.finding_type === 'xerosis');
    assert.strictEqual(helomaFinding?.status, 'pendiente_reevaluacion');
    assert.strictEqual(onicoFinding?.status, 'persistente');
    assert.strictEqual(xerosisFinding?.status, 'nuevo');
    assert.ok(!ev.foot_map.findings.some((f) => f.finding_type === 'ampolla' || f.finding_type === 'verruga'));

    // "Pendiente para hoy" surfaces pending reevaluation, orthotic order, referral & initial risk due
    assert.ok(ev.pending_today.some((p) => p.category === 'reevaluacion'));
    assert.ok(ev.pending_today.some((p) => p.category === 'plantillas'));
    assert.ok(ev.pending_today.some((p) => p.category === 'referencia'));
    assert.ok(ev.pending_today.some((p) => p.category === 'factor_riesgo'));
    console.log('[evolution-v160] PASS #1: Completed-visit filtering, missing-metric nulls, foot-map statuses & Pendiente para hoy verified.');

    // =========================================================================
    // 3. RBAC + Clinician-confirmed resolution + Automatic Recurrence Reactivation
    // =========================================================================
    // Asistente CANNOT confirm resolution -> 403
    const asisResolveRes = await fetch(`${baseUrl}/api/patients/${patA.id}/evolution/resolutions`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        foot: 'derecho',
        view: 'plantar',
        zone: 'Metatarso / Antepié plantar',
        finding_type: 'heloma',
        status: 'resuelto',
      }),
    });
    assert.strictEqual(asisResolveRes.status, 403, 'Asistente must be blocked from confirming resolutions');

    // Cross-patient source_visit_id rejected -> 400
    const crossVisitResolveRes = await fetch(
      `${baseUrl}/api/patients/${patA.id}/evolution/resolutions`,
      {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          foot: 'derecho',
          view: 'plantar',
          zone: 'Metatarso / Antepié plantar',
          finding_type: 'heloma',
          status: 'resuelto',
          source_visit_id: patBVisit.id,
        }),
      }
    );
    assert.strictEqual(crossVisitResolveRes.status, 400, 'Cross-patient source_visit_id must be rejected');

    // Podóloga confirms heloma resolved -> status transitions to 'resuelto'
    const resolveOkRes = await fetch(`${baseUrl}/api/patients/${patA.id}/evolution/resolutions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        foot: 'derecho',
        view: 'plantar',
        zone: 'Metatarso / Antepié plantar',
        finding_type: 'heloma',
        status: 'resuelto',
        nota: 'Piel regenerada sin hiperqueratosis residual',
      }),
    });
    assert.strictEqual(resolveOkRes.status, 200);
    const resolveOkJson = (await resolveOkRes.json()) as {
      resolution: { id: number };
      evolution: PatientEvolutionPayload;
    };
    const helomaAfterResolve = resolveOkJson.evolution.foot_map.findings.find(
      (f) => f.finding_type === 'heloma'
    );
    assert.strictEqual(helomaAfterResolve?.status, 'resuelto');
    assert.strictEqual(resolveOkJson.evolution.foot_map.counts.resuelto, 1);

    // Cross-patient DELETE resolution -> 404 (cannot delete patA's resolution via patB URL!)
    const crossDelRes = await fetch(
      `${baseUrl}/api/patients/${patB.id}/evolution/resolutions/${resolveOkJson.resolution.id}`,
      { method: 'DELETE', headers: podHeaders }
    );
    assert.strictEqual(crossDelRes.status, 404, 'Cross-patient resolution delete must return 404');

    // Asistente CANNOT delete resolution -> 403
    const asisDelRes = await fetch(
      `${baseUrl}/api/patients/${patA.id}/evolution/resolutions/${resolveOkJson.resolution.id}`,
      { method: 'DELETE', headers: asisHeaders }
    );
    assert.strictEqual(asisDelRes.status, 403);

    // Automatic reactivation: if heloma recurs in a newer completed visit (Visit 3 today),
    // it MUST reactivate as 'persistente' (no longer 'resuelto')!
    const v3Res = await fetch(`${baseUrl}/api/patients/${patA.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: dToday,
        motivo_consulta: 'Recurrencia de heloma por calzado estrecho',
        procedimientos: ['Quiropodia completa'],
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 45,
              y: 42,
              type: 'heloma',
              zone: 'Metatarso / Antepié plantar',
              note: 'Recidiva leve',
            },
          ],
          observaciones: '',
        },
      }),
    });
    assert.strictEqual(v3Res.status, 201);

    const evAfterRecur = (
      (await (
        await fetch(`${baseUrl}/api/patients/${patA.id}/evolution`, { headers: podHeaders })
      ).json()) as { evolution: PatientEvolutionPayload }
    ).evolution;
    const helomaReactivated = evAfterRecur.foot_map.findings.find((f) => f.finding_type === 'heloma');
    assert.strictEqual(
      helomaReactivated?.status,
      'persistente',
      'Resolved finding that reappears in a newer completed visit must automatically reactivate'
    );

    // Deleting the resolution cleanly succeeds for patA (podóloga)
    const delOwnRes = await fetch(
      `${baseUrl}/api/patients/${patA.id}/evolution/resolutions/${resolveOkJson.resolution.id}`,
      { method: 'DELETE', headers: podHeaders }
    );
    assert.strictEqual(delOwnRes.status, 200);

    // Manual Persistente and Pendiente de reevaluación toggles by podóloga (v1.6.1)
    const markPersistRes = await fetch(`${baseUrl}/api/patients/${patA.id}/evolution/resolutions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        foot: 'izquierdo',
        view: 'plantar',
        zone: 'Talón / Calcáneo',
        finding_type: 'xerosis',
        status: 'persistente',
      }),
    });
    assert.strictEqual(markPersistRes.status, 200);
    const markPersistJson = (await markPersistRes.json()) as { evolution: PatientEvolutionPayload };
    assert.strictEqual(
      markPersistJson.evolution.foot_map.findings.find((f) => f.finding_type === 'xerosis')?.status,
      'persistente',
      'Podóloga manual persistente status must apply immediately'
    );

    const markReevalRes = await fetch(`${baseUrl}/api/patients/${patA.id}/evolution/resolutions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        foot: 'izquierdo',
        view: 'plantar',
        zone: 'Talón / Calcáneo',
        finding_type: 'xerosis',
        status: 'pendiente_reevaluacion',
      }),
    });
    assert.strictEqual(markReevalRes.status, 200);
    const markReevalJson = (await markReevalRes.json()) as { evolution: PatientEvolutionPayload };
    assert.strictEqual(
      markReevalJson.evolution.foot_map.findings.find((f) => f.finding_type === 'xerosis')?.status,
      'pendiente_reevaluacion',
      'Podóloga manual pendiente_reevaluacion status must apply immediately'
    );
    console.log('[evolution-v160] PASS #2: Resolution RBAC, manual Persistente/Reevaluar toggles, cross-patient scoping & recurrence reactivation verified.');

    // =========================================================================
    // 4. Patient-facing PDF endpoint POST /api/patients/:id/evolution-pdf
    // =========================================================================
    // Asistente CANNOT generate curated patient PDF -> 403
    const asisPdfRes = await fetch(`${baseUrl}/api/patients/${patA.id}/evolution-pdf`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ photo_ids: [photoV1.id] }),
    });
    assert.strictEqual(asisPdfRes.status, 403, 'Asistente must be blocked from generating evolution PDF');

    // Cross-patient photo_id rejected -> 400
    const crossPhotoPdfRes = await fetch(`${baseUrl}/api/patients/${patA.id}/evolution-pdf`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ photo_ids: [photoPatB.id] }),
    });
    assert.strictEqual(crossPhotoPdfRes.status, 400, 'Cross-patient photo_id in evolution-pdf must return 400');

    // Draft photo_id rejected -> 400
    const draftPhotoPdfRes = await fetch(`${baseUrl}/api/patients/${patA.id}/evolution-pdf`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ photo_ids: [photoDraft.id] }),
    });
    assert.strictEqual(draftPhotoPdfRes.status, 400, 'Draft visit photo_id in evolution-pdf must return 400');

    // Valid curated PDF request by podóloga -> 200, valid %PDF-, excludes internal notas_evolucion!
    const pdfRes = await fetch(`${baseUrl}/api/patients/${patA.id}/evolution-pdf`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        photo_ids: [photoV1.id, photoV2.id],
        include_metrics: true,
        include_foot_map: true,
        include_treatments: true,
        include_recommendations: true,
        confirm_historical_recommendations: true,
        custom_note: 'Excelente progreso en tus pies, sigue asi.',
      }),
    });
    assert.strictEqual(pdfRes.status, 200);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBuf.length > 5000, `Expected non-empty PDF buffer, got ${pdfBuf.length} bytes`);
    assert.strictEqual(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    const extractedText = extractAllPdfText(pdfBuf);
    assert.ok(
      !extractedText.includes(INTERNAL_SECRET_NOTE),
      'Patient-facing evolution PDF must NEVER leak internal notas_evolucion'
    );
    assert.ok(
      extractedText.includes('MI EVOLUCION PODOLOGICA') || extractedText.includes('Mi evolucion podologica'),
      'PDF must include "Mi evolucion podologica" title'
    );
    console.log(
      `[evolution-v160] PASS #3: Curated "Mi evolución podológica" PDF verified (${pdfBuf.length} bytes, internal notes excluded, RBAC & photo isolation enforced).`
    );

    console.log('[evolution-v160] ALL V1.6.0 HISTORIA CLÍNICA EVOLUTIVA CHECKS PASSED!');
  } finally {
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    resetAuthCache();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Ignore transient Windows temp handle lock
    }
  }
}

runEvolutionV160Verification().catch((err) => {
  console.error('[evolution-v160] FAILED:', err);
  process.exit(1);
});
