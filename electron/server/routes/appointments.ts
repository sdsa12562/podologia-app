import { Router } from 'express';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import { getDb, normalizeSpanish } from '../db';
import type { AppointmentStatus, AppointmentWithPatient } from '../types';

const router = Router();
router.use(requireAuth);

const VALID_STATUSES = new Set<AppointmentStatus>([
  'programada',
  'asistio',
  'no_asistio',
  'cancelo',
]);

const VALID_ORIGINS = new Set(['confirmafy', 'whatsapp', 'telefono', 'presencial', 'otro']);

function toNullableText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeFechaHora(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().replace(' ', 'T');
  // Accept YYYY-MM-DDTHH:MM or YYYY-MM-DDTHH:MM:SS
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?$/);
  if (!match) {
    return null;
  }
  return `${match[1]}T${match[2]}`;
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function diffDaysIso(fromIso: string, toIso: string): number {
  const [y1, m1, d1] = fromIso.split('-').map(Number);
  const [y2, m2, d2] = toIso.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / (1000 * 60 * 60 * 24));
}

const APPOINTMENT_SELECT_SQL = `
  SELECT
    a.id,
    a.patient_id,
    a.fecha_hora,
    a.origen,
    a.estado,
    a.motivo,
    a.notas,
    a.created_at,
    p.apellidos AS patient_apellidos,
    p.nombres AS patient_nombres,
    p.telefono AS patient_telefono,
    COALESCE(p.tiene_diabetes, 0) AS tiene_diabetes,
    p.alergias_medicamentos,
    COALESCE(p.fuera_de_competencia, 0) AS fuera_de_competencia,
    COALESCE(p.es_vip, 0) AS es_vip,
    COALESCE(p.saldo_pendiente, 0) AS saldo_pendiente,
    (SELECT v.id FROM visits v WHERE v.appointment_id = a.id ORDER BY v.id DESC LIMIT 1) AS visit_id
  FROM appointments a
  LEFT JOIN patients p ON p.id = a.patient_id
`;

function getAppointmentById(id: number): AppointmentWithPatient | null {
  const db = getDb();
  const row = db
    .prepare(`${APPOINTMENT_SELECT_SQL} WHERE a.id = ?`)
    .get(id) as AppointmentWithPatient | undefined;
  return row ?? null;
}

/**
 * GET /api/appointments
 * Lists appointments filtered by date / from..to range / estado / patient_id / search query.
 */
router.get('/', (req, res) => {
  const db = getDb();

  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
    ? req.query.date
    : '';
  const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
    ? req.query.from
    : '';
  const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)
    ? req.query.to
    : '';
  const estado = typeof req.query.estado === 'string' ? req.query.estado : 'all';
  const patientIdRaw = typeof req.query.patient_id === 'string' ? Number(req.query.patient_id) : NaN;
  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';

  const baseClauses: string[] = [];
  const params: Record<string, unknown> = {};

  if (date) {
    params.datePrefix = `${date}%`;
    baseClauses.push('a.fecha_hora LIKE @datePrefix');
  } else {
    if (from) {
      params.fromDate = `${from}T00:00`;
      baseClauses.push('a.fecha_hora >= @fromDate');
    }
    if (to) {
      params.toDate = `${to}T23:59`;
      baseClauses.push('a.fecha_hora <= @toDate');
    }
  }

  if (Number.isInteger(patientIdRaw) && patientIdRaw > 0) {
    params.patientId = patientIdRaw;
    baseClauses.push('a.patient_id = @patientId');
  }

  if (rawQuery) {
    params.qLike = `%${normalizeSpanish(rawQuery)}%`;
    baseClauses.push(`(
      normalize_es(COALESCE(p.apellidos, '')) LIKE @qLike
      OR normalize_es(COALESCE(p.nombres, '')) LIKE @qLike
      OR normalize_es(COALESCE(p.apellidos, '') || ' ' || COALESCE(p.nombres, '')) LIKE @qLike
      OR normalize_es(COALESCE(a.motivo, '')) LIKE @qLike
      OR normalize_es(COALESCE(a.notas, '')) LIKE @qLike
      OR COALESCE(p.telefono, '') LIKE @qLike
    )`);
  }

  const summaryWhereSql = baseClauses.length > 0 ? `WHERE ${baseClauses.join(' AND ')}` : '';

  const summaryRow = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN a.estado = 'programada' THEN 1 ELSE 0 END) AS programada,
        SUM(CASE WHEN a.estado = 'asistio' THEN 1 ELSE 0 END) AS asistio,
        SUM(CASE WHEN a.estado = 'no_asistio' THEN 1 ELSE 0 END) AS no_asistio,
        SUM(CASE WHEN a.estado = 'cancelo' THEN 1 ELSE 0 END) AS cancelo
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       ${summaryWhereSql}`
    )
    .get(params) as Record<string, number | null>;

  const listClauses = [...baseClauses];
  if (estado !== 'all' && VALID_STATUSES.has(estado as AppointmentStatus)) {
    params.estado = estado;
    listClauses.push('a.estado = @estado');
  }

  const listWhereSql = listClauses.length > 0 ? `WHERE ${listClauses.join(' AND ')}` : '';

  const appointments = db
    .prepare(
      `${APPOINTMENT_SELECT_SQL}
       ${listWhereSql}
       ORDER BY a.fecha_hora ASC, a.id ASC`
    )
    .all(params) as AppointmentWithPatient[];

  res.json({
    appointments,
    summary: {
      total: summaryRow.total ?? 0,
      programada: summaryRow.programada ?? 0,
      asistio: summaryRow.asistio ?? 0,
      no_asistio: summaryRow.no_asistio ?? 0,
      cancelo: summaryRow.cancelo ?? 0,
    },
  });
});

/**
 * GET /api/appointments/absences
 * Returns recent no-shows and cancellations plus per-patient repeat absence metrics.
 */
router.get('/absences', (req, res) => {
  const db = getDb();
  const daysRaw = typeof req.query.days === 'string' ? Number(req.query.days) : 90;
  const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(3650, Math.round(daysRaw)) : 90;
  const cutoffIso = `${addDaysIso(getLocalTodayIso(), -days)}T00:00`;

  const recentAbsences = db
    .prepare(
      `${APPOINTMENT_SELECT_SQL}
       WHERE a.estado IN ('no_asistio', 'cancelo')
         AND a.fecha_hora >= ?
       ORDER BY a.fecha_hora DESC, a.id DESC`
    )
    .all(cutoffIso) as AppointmentWithPatient[];

  const repeatPatients = db
    .prepare(
      `SELECT
        p.id AS patient_id,
        p.apellidos,
        p.nombres,
        p.telefono,
        p.responsable_nombre,
        p.responsable_telefono,
        p.tiene_diabetes,
        p.es_vip,
        SUM(CASE WHEN a.estado = 'no_asistio' THEN 1 ELSE 0 END) AS no_asistio_count,
        SUM(CASE WHEN a.estado = 'cancelo' THEN 1 ELSE 0 END) AS cancelo_count,
        SUM(CASE WHEN a.estado = 'asistio' THEN 1 ELSE 0 END) AS asistio_count,
        MAX(CASE WHEN a.estado IN ('no_asistio', 'cancelo') THEN a.fecha_hora ELSE NULL END) AS last_absence_date,
        MIN(CASE WHEN a.estado = 'programada' AND a.fecha_hora >= @nowCutoff THEN a.fecha_hora ELSE NULL END) AS next_appointment_date
       FROM patients p
       INNER JOIN appointments a ON a.patient_id = p.id
       WHERE a.fecha_hora >= @cutoffIso
       GROUP BY p.id
       HAVING (no_asistio_count + cancelo_count) > 0
       ORDER BY no_asistio_count DESC, cancelo_count DESC, last_absence_date DESC`
    )
    .all({
      cutoffIso,
      nowCutoff: `${getLocalTodayIso()}T00:00`,
    }) as {
    patient_id: number;
    apellidos: string;
    nombres: string;
    telefono: string | null;
    responsable_nombre: string | null;
    responsable_telefono: string | null;
    tiene_diabetes: number;
    es_vip: number;
    no_asistio_count: number;
    cancelo_count: number;
    asistio_count: number;
    last_absence_date: string | null;
    next_appointment_date: string | null;
  }[];

  const totalNoShow = recentAbsences.filter((a) => a.estado === 'no_asistio').length;
  const totalCancelled = recentAbsences.filter((a) => a.estado === 'cancelo').length;

  res.json({
    days,
    totals: {
      no_asistio: totalNoShow,
      cancelo: totalCancelled,
      patients_affected: repeatPatients.length,
    },
    recentAbsences,
    repeatPatients,
  });
});

/**
 * GET /api/appointments/recurrent-due
 * Computes follow-up due status for all recurrent patients (es_recurrente = 1).
 */
router.get('/recurrent-due', (_req, res) => {
  const db = getDb();
  const todayIso = getLocalTodayIso();

  const rows = db
    .prepare(
      `SELECT
        p.id AS patient_id,
        p.apellidos,
        p.nombres,
        p.telefono,
        p.frecuencia_dias,
        p.fecha_registro,
        p.tiene_diabetes,
        p.es_vip,
        p.saldo_pendiente,
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id) AS last_visit_date,
        (SELECT MIN(a.fecha_hora) FROM appointments a
         WHERE a.patient_id = p.id AND a.estado = 'programada' AND a.fecha_hora >= @todayStart) AS next_appointment_date
       FROM patients p
       WHERE p.es_recurrente = 1
       ORDER BY normalize_es(p.apellidos) ASC, normalize_es(p.nombres) ASC`
    )
    .all({ todayStart: `${todayIso}T00:00` }) as {
    patient_id: number;
    apellidos: string;
    nombres: string;
    telefono: string | null;
    frecuencia_dias: number;
    fecha_registro: string;
    tiene_diabetes: number;
    es_vip: number;
    saldo_pendiente: number;
    last_visit_date: string | null;
    next_appointment_date: string | null;
  }[];

  const items = rows.map((row) => {
    const freq = Math.max(1, row.frecuencia_dias || 30);
    const referenceDate = row.last_visit_date || row.fecha_registro || todayIso;
    const dueDate = addDaysIso(referenceDate, freq);
    const daysOverdue = diffDaysIso(dueDate, todayIso); // > 0 means overdue

    let status: 'vencido' | 'proximo' | 'agendado' | 'al_dia';
    if (row.next_appointment_date) {
      status = 'agendado';
    } else if (daysOverdue > 0) {
      status = 'vencido';
    } else if (daysOverdue >= -7) {
      status = 'proximo';
    } else {
      status = 'al_dia';
    }

    return {
      ...row,
      reference_date: referenceDate,
      due_date: dueDate,
      days_overdue: daysOverdue,
      status,
    };
  });

  // Sort overdue first, then upcoming soon, then on-track, then already scheduled
  const orderRank: Record<string, number> = {
    vencido: 0,
    proximo: 1,
    al_dia: 2,
    agendado: 3,
  };
  items.sort((a, b) => {
    const rankDiff = orderRank[a.status] - orderRank[b.status];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    return b.days_overdue - a.days_overdue;
  });

  res.json({
    today: todayIso,
    items,
    summary: {
      total: items.length,
      vencido: items.filter((i) => i.status === 'vencido').length,
      proximo: items.filter((i) => i.status === 'proximo').length,
      agendado: items.filter((i) => i.status === 'agendado').length,
    },
  });
});

/**
 * POST /api/appointments
 * Schedules a new appointment.
 */
router.post('/', (req, res) => {
  const db = getDb();
  const body = (req.body ?? {}) as Record<string, unknown>;

  const fecha_hora = normalizeFechaHora(body.fecha_hora);
  if (!fecha_hora) {
    res.status(400).json({
      error: 'La fecha y hora de la cita no es válida (usa formato YYYY-MM-DDTHH:MM).',
    });
    return;
  }

  let patient_id: number | null = null;
  if (body.patient_id !== null && body.patient_id !== undefined && body.patient_id !== '') {
    const parsedId = Number(body.patient_id);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      res.status(400).json({ error: 'El paciente seleccionado no es válido.' });
      return;
    }
    const exists = db.prepare('SELECT id FROM patients WHERE id = ?').get(parsedId);
    if (!exists) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente seleccionado.' });
      return;
    }
    patient_id = parsedId;
  }

  const rawOrigin = typeof body.origen === 'string' ? body.origen.trim().toLowerCase() : 'confirmafy';
  const origen = VALID_ORIGINS.has(rawOrigin) ? rawOrigin : 'confirmafy';

  const rawStatus = typeof body.estado === 'string' ? body.estado.trim() : 'programada';
  const estado: AppointmentStatus = VALID_STATUSES.has(rawStatus as AppointmentStatus)
    ? (rawStatus as AppointmentStatus)
    : 'programada';

  const motivo = toNullableText(body.motivo);
  const notas = toNullableText(body.notas);

  if (patient_id === null && !motivo && !notas) {
    res.status(400).json({
      error: 'Selecciona un paciente o escribe el nombre / motivo en la cita.',
    });
    return;
  }

  const info = db
    .prepare(
      `INSERT INTO appointments (patient_id, fecha_hora, origen, estado, motivo, notas)
       VALUES (@patient_id, @fecha_hora, @origen, @estado, @motivo, @notas)`
    )
    .run({ patient_id, fecha_hora, origen, estado, motivo, notas });

  const appointment = getAppointmentById(Number(info.lastInsertRowid));
  logActivity({
    user: req.user,
    module: 'appointments',
    action: 'create',
    entityType: 'appointment',
    entityId: appointment?.id ?? null,
    summary: `Agendó cita (${fecha_hora}, ${origen}) para ${
      appointment?.patient_apellidos
        ? `${appointment.patient_apellidos}, ${appointment.patient_nombres ?? ''}`
        : motivo || 'Paciente sin expediente'
    }`,
  });
  res.status(201).json({ appointment });
});

/**
 * PUT /api/appointments/:id
 * Updates an appointment (reschedule, change patient, origin, status, motivo, notas).
 */
router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador de la cita no es válido.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM appointments WHERE id = ?').get(id) as
    | { id: number; fecha_hora: string; origen: string; estado: AppointmentStatus }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la cita solicitada.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const fecha_hora = normalizeFechaHora(body.fecha_hora) ?? existing.fecha_hora;

  let patient_id: number | null = null;
  if (body.patient_id !== null && body.patient_id !== undefined && body.patient_id !== '') {
    const parsedId = Number(body.patient_id);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      res.status(400).json({ error: 'El paciente seleccionado no es válido.' });
      return;
    }
    const exists = db.prepare('SELECT id FROM patients WHERE id = ?').get(parsedId);
    if (!exists) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente seleccionado.' });
      return;
    }
    patient_id = parsedId;
  }

  const rawOrigin =
    typeof body.origen === 'string' ? body.origen.trim().toLowerCase() : existing.origen;
  const origen = VALID_ORIGINS.has(rawOrigin) ? rawOrigin : existing.origen;

  const rawStatus = typeof body.estado === 'string' ? body.estado.trim() : existing.estado;
  const estado: AppointmentStatus = VALID_STATUSES.has(rawStatus as AppointmentStatus)
    ? (rawStatus as AppointmentStatus)
    : existing.estado;

  const motivo = toNullableText(body.motivo);
  const notas = toNullableText(body.notas);

  db.prepare(
    `UPDATE appointments SET
      patient_id = @patient_id,
      fecha_hora = @fecha_hora,
      origen = @origen,
      estado = @estado,
      motivo = @motivo,
      notas = @notas
     WHERE id = @id`
  ).run({ id, patient_id, fecha_hora, origen, estado, motivo, notas });

  const updatedAppt = getAppointmentById(id);
  logActivity({
    user: req.user,
    module: 'appointments',
    action: 'update',
    entityType: 'appointment',
    entityId: id,
    summary: `Actualizó cita #${id} (${fecha_hora}, estado: ${estado})`,
  });

  res.json({ appointment: updatedAppt });
});

/**
 * PATCH /api/appointments/:id/status
 * Fast 1-tap attendance / cancellation status update.
 */
router.patch('/:id/status', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador de la cita no es válido.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const estado = body.estado as AppointmentStatus;
  if (!VALID_STATUSES.has(estado)) {
    res.status(400).json({
      error: 'El estado debe ser programada, asistio, no_asistio o cancelo.',
    });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT id, notas FROM appointments WHERE id = ?').get(id) as
    | { id: number; notas: string | null }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la cita solicitada.' });
    return;
  }

  const hasNotaUpdate = typeof body.notas === 'string';
  const nextNotas = hasNotaUpdate ? toNullableText(body.notas) : existing.notas;

  db.prepare('UPDATE appointments SET estado = ?, notas = ? WHERE id = ?').run(
    estado,
    nextNotas,
    id
  );

  const updatedAppt = getAppointmentById(id);
  logActivity({
    user: req.user,
    module: 'appointments',
    action: 'status_change',
    entityType: 'appointment',
    entityId: id,
    summary: `Marcó cita #${id} como "${estado}" (${
      updatedAppt?.patient_apellidos
        ? `${updatedAppt.patient_apellidos}, ${updatedAppt.patient_nombres ?? ''}`
        : 'Sin expediente'
    })`,
  });

  res.json({ appointment: updatedAppt });
});

/**
 * DELETE /api/appointments/:id
 * Podóloga-only: deletes an appointment while preserving any linked clinical visits.
 */
router.delete('/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga titular puede eliminar citas de la agenda.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador de la cita no es válido.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM appointments WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la cita solicitada.' });
    return;
  }

  const deleteTx = db.transaction(() => {
    db.prepare('UPDATE visits SET appointment_id = NULL WHERE appointment_id = ?').run(id);
    db.prepare('DELETE FROM appointments WHERE id = ?').run(id);
  });
  deleteTx();

  logActivity({
    user: req.user,
    module: 'appointments',
    action: 'delete',
    entityType: 'appointment',
    entityId: id,
    summary: `Eliminó cita #${id} de la agenda`,
  });

  res.json({ ok: true });
});

export default router;
