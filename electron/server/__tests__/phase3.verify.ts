import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startEmbeddedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, initDb } from '../db';

function getLocalDateOffsetIso(offsetDays: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function runPhase3Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-phase3-'));
  console.log(`[verify-p3] Starting Phase 3 verification in ${tempDir}`);

  let serverHandle: Awaited<ReturnType<typeof startEmbeddedServer>> | null = null;

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

    // 1. Verify /api/health reports phase 3
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.strictEqual(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; phase: number };
    assert.strictEqual(health.ok, true);
    assert.ok(health.phase >= 3);

    // 2. Login as podologa & asistente
    const podLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
    });
    assert.strictEqual(podLogin.status, 200);
    const { token: podToken } = (await podLogin.json()) as { token: string };

    const asisLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'asistente', password: 'asistente123' }),
    });
    assert.strictEqual(asisLogin.status, 200);
    const { token: asisToken } = (await asisLogin.json()) as { token: string };

    const podHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${podToken}`,
    };
    const asisHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${asisToken}`,
    };

    // 3. Create 2 patients (one recurrent & overdue, one regular diabetic)
    const p1Res = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        apellidos: 'Hernández Ruiz',
        nombres: 'Lucía',
        fecha_registro: getLocalDateOffsetIso(-45),
        telefono: '55 1111 2222',
        es_recurrente: true,
        frecuencia_dias: 30,
        tiene_diabetes: true,
        diabetes_detalle: 'Tipo 2',
      }),
    });
    assert.strictEqual(p1Res.status, 201);
    const { patient: p1 } = (await p1Res.json()) as { patient: { id: number } };

    const p2Res = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        apellidos: 'Ramírez Vega',
        nombres: 'Arturo',
        telefono: '55 3333 4444',
        responsable_nombre: 'Laura Ramírez',
        responsable_telefono: '55 9999 8888',
      }),
    });
    assert.strictEqual(p2Res.status, 201);
    const { patient: p2 } = (await p2Res.json()) as { patient: { id: number } };

    const today = getLocalDateOffsetIso(0);
    const yesterday = getLocalDateOffsetIso(-1);
    const tomorrow = getLocalDateOffsetIso(1);

    // 4. Schedule appointments (including Confirmafy & WhatsApp origins)
    const appt1Res = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: p1.id,
        fecha_hora: `${today}T10:00`,
        origen: 'confirmafy',
        motivo: 'Control podológico mensual',
        notas: 'Confirmó por Confirmafy',
      }),
    });
    assert.strictEqual(appt1Res.status, 201);
    const { appointment: appt1 } = (await appt1Res.json()) as {
      appointment: { id: number; tiene_diabetes: number; estado: string };
    };
    assert.strictEqual(appt1.tiene_diabetes, 1);
    assert.strictEqual(appt1.estado, 'programada');

    const appt2Res = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: p2.id,
        fecha_hora: `${yesterday}T12:00`,
        origen: 'whatsapp',
        motivo: 'Uña encarnada',
      }),
    });
    assert.strictEqual(appt2Res.status, 201);
    const { appointment: appt2 } = (await appt2Res.json()) as {
      appointment: { id: number };
    };

    const appt3Res = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: p2.id,
        fecha_hora: `${tomorrow}T16:30`,
        origen: 'telefono',
        motivo: 'Seguimiento',
      }),
    });
    assert.strictEqual(appt3Res.status, 201);
    const { appointment: appt3 } = (await appt3Res.json()) as {
      appointment: { id: number };
    };

    // 5. Fast 1-tap attendance updates (no_asistio & cancelo)
    const noShowRes = await fetch(`${baseUrl}/api/appointments/${appt2.id}/status`, {
      method: 'PATCH',
      headers: asisHeaders,
      body: JSON.stringify({ estado: 'no_asistio', notas: 'No contestó llamada' }),
    });
    assert.strictEqual(noShowRes.status, 200);
    const noShowBody = (await noShowRes.json()) as {
      appointment: { estado: string; notas: string };
    };
    assert.strictEqual(noShowBody.appointment.estado, 'no_asistio');
    assert.strictEqual(noShowBody.appointment.notas, 'No contestó llamada');

    const cancelRes = await fetch(`${baseUrl}/api/appointments/${appt3.id}/status`, {
      method: 'PATCH',
      headers: asisHeaders,
      body: JSON.stringify({ estado: 'cancelo', notas: 'Reagendar próxima semana' }),
    });
    assert.strictEqual(cancelRes.status, 200);

    // 6. Verify day & range queries + search + summary counts
    const rangeRes = await fetch(
      `${baseUrl}/api/appointments?from=${yesterday}&to=${tomorrow}`,
      { headers: podHeaders }
    );
    assert.strictEqual(rangeRes.status, 200);
    const rangeData = (await rangeRes.json()) as {
      appointments: unknown[];
      summary: { total: number; programada: number; no_asistio: number; cancelo: number };
    };
    assert.strictEqual(rangeData.summary.total, 3);
    assert.strictEqual(rangeData.summary.programada, 1);
    assert.strictEqual(rangeData.summary.no_asistio, 1);
    assert.strictEqual(rangeData.summary.cancelo, 1);

    const searchRes = await fetch(
      `${baseUrl}/api/appointments?from=${yesterday}&to=${tomorrow}&q=hernandez`,
      { headers: podHeaders }
    );
    assert.strictEqual(searchRes.status, 200);
    const searchData = (await searchRes.json()) as { appointments: { id: number }[] };
    assert.strictEqual(searchData.appointments.length, 1);
    assert.strictEqual(searchData.appointments[0].id, appt1.id);
    console.log('[verify-p3] PASS: Appointment CRUD, range filters, search, and 1-tap attendance verified.');

    // 7. Verify Absences & Cancellations report
    const absRes = await fetch(`${baseUrl}/api/appointments/absences?days=30`, {
      headers: podHeaders,
    });
    assert.strictEqual(absRes.status, 200);
    const absData = (await absRes.json()) as {
      totals: { no_asistio: number; cancelo: number; patients_affected: number };
      repeatPatients: {
        patient_id: number;
        no_asistio_count: number;
        cancelo_count: number;
      }[];
    };
    assert.strictEqual(absData.totals.no_asistio, 1);
    assert.strictEqual(absData.totals.cancelo, 1);
    assert.strictEqual(absData.totals.patients_affected, 1);
    assert.strictEqual(absData.repeatPatients[0].patient_id, p2.id);
    assert.strictEqual(absData.repeatPatients[0].no_asistio_count, 1);
    assert.strictEqual(absData.repeatPatients[0].cancelo_count, 1);
    console.log('[verify-p3] PASS: Absences & repeat no-show report verified.');

    // 8. Verify Recurrent Due status: p1 has an upcoming programada appt today (at 08:00 clock) -> 'agendado'
    const recScheduledRes = await fetch(
      `${baseUrl}/api/appointments/recurrent-due?now=${today}T08:00`,
      {
        headers: podHeaders,
      }
    );
    assert.strictEqual(recScheduledRes.status, 200);
    const recScheduled = (await recScheduledRes.json()) as {
      items: { patient_id: number; status: string }[];
    };
    assert.strictEqual(recScheduled.items.length, 1);
    assert.strictEqual(recScheduled.items[0].status, 'agendado');

    // 9. Link a clinical visit to appt1 -> automatically marks appt1 as 'asistio'
    const linkedVisitRes = await fetch(`${baseUrl}/api/patients/${p1.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        appointment_id: appt1.id,
        fecha: getLocalDateOffsetIso(-40), // old visit date so p1 becomes overdue for recurrent check
        motivo_consulta: 'Control mensual',
        procedimientos: ['Quiropodia completa'],
      }),
    });
    assert.strictEqual(linkedVisitRes.status, 201);

    const appt1Check = await fetch(`${baseUrl}/api/appointments?date=${today}`, {
      headers: podHeaders,
    });
    const appt1List = (await appt1Check.json()) as {
      appointments: { id: number; estado: string; visit_id: number | null }[];
    };
    assert.strictEqual(appt1List.appointments[0].estado, 'asistio');
    assert.ok(appt1List.appointments[0].visit_id !== null, 'Appointment must link to visit_id');

    // Now that appt1 is completed (not programada) and last visit was 40 days ago (freq 30), p1 must be 'vencido'
    const recOverdueRes = await fetch(`${baseUrl}/api/appointments/recurrent-due`, {
      headers: podHeaders,
    });
    const recOverdue = (await recOverdueRes.json()) as {
      items: { patient_id: number; status: string; days_overdue: number }[];
      summary: { vencido: number };
    };
    assert.strictEqual(recOverdue.summary.vencido, 1);
    assert.strictEqual(recOverdue.items[0].status, 'vencido');
    assert.strictEqual(recOverdue.items[0].days_overdue, 10);
    console.log('[verify-p3] PASS: Visit-Appointment linking & recurrent overdue engine verified.');

    // 10. Role check: asistente cannot delete appointment (403); podologa can (200) and visit stays intact
    const asisDel = await fetch(`${baseUrl}/api/appointments/${appt1.id}`, {
      method: 'DELETE',
      headers: asisHeaders,
    });
    assert.strictEqual(asisDel.status, 403);

    const podDel = await fetch(`${baseUrl}/api/appointments/${appt1.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(podDel.status, 200);

    const visitsStillThere = await fetch(`${baseUrl}/api/patients/${p1.id}/visits`, {
      headers: podHeaders,
    });
    const visitsBody = (await visitsStillThere.json()) as { visits: unknown[] };
    assert.strictEqual(visitsBody.visits.length, 1, 'Deleting appointment must preserve clinical visit');

    console.log('[verify-p3] PASS: Role-based appointment deletion & visit preservation verified.');
    console.log('[verify-p3] ALL PHASE 3 CHECKS PASSED SUCCESSFULLY.');
  } finally {
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    resetAuthCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

runPhase3Verification().catch((err) => {
  console.error('[verify-p3] FAILED:', err);
  process.exit(1);
});
