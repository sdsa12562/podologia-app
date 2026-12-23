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

    // 1. Create a first-time patient
    const patRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        apellidos: 'Mendoza López',
        nombres: 'Roberto',
        telefono: '6271234567',
        tiene_diabetes: true,
        diabetes_detalle: 'Tipo 2 controlada',
      }),
    });
    assert.strictEqual(patRes.status, 201);
    const { patient } = (await patRes.json()) as { patient: { id: number } };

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
          observaciones: 'Evolución estable, sensibilidad protectora conservada en control semestral.',
        },
      }),
    });
    assert.strictEqual(todayEvalRes.status, 201);
    const createdToday = (await todayEvalRes.json()) as { assessment: { id: number } };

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
    console.log('[risk-verify] ALL FACTOR DE RIESGO V1.2.0 CHECKS PASSED!');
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

runRiskAssessmentVerification().catch((err) => {
  console.error('[risk-verify] FAILED:', err);
  process.exit(1);
});
