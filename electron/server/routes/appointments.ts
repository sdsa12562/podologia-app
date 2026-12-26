import { Router } from 'express';
import http from 'http';
import https from 'https';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import { completedVisitSql, getDb, getSetting, normalizeSpanish } from '../db';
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

/**
 * A10: Strictly validates calendar dates (real Gregorian days, leap years) and 24-hour clock
 * (00..23, 00..59). Rejects impossible timestamps like `2026-02-30T29:92` or `2025-02-29T10:00`.
 */
export function normalizeFechaHora(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().replace(' ', 'T');
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) {
    return null;
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const hh = Number(match[4]);
  const mm = Number(match[5]);
  const ss = match[6] !== undefined ? Number(match[6]) : 0;

  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;

  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() + 1 !== m ||
    check.getUTCDate() !== d
  ) {
    return null;
  }

  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}`;
}

function getLocalTodayIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * A09: Returns current local wall-clock timestamp down to the minute (`YYYY-MM-DDTHH:MM`).
 */
export function getLocalNowIsoMinute(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function diffDaysIso(fromIso: string, toIso: string): number {
  const [y1, m1, d1] = fromIso.split('-').map(Number);
  const [y2, m2, d2] = toIso.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / (1000 * 60 * 60 * 24));
}

// A01 + A02 + A08: Enforce patient ownership on linked visit_id and expose sync_conflict & external_notes
const APPOINTMENT_SELECT_SQL = `
  SELECT
    a.id,
    a.patient_id,
    a.fecha_hora,
    a.origen,
    a.estado,
    a.motivo,
    a.notas,
    a.external_uid,
    a.external_notes,
    COALESCE(a.sync_conflict, 0) AS sync_conflict,
    a.sync_conflict_reason,
    a.created_at,
    p.apellidos AS patient_apellidos,
    p.nombres AS patient_nombres,
    p.telefono AS patient_telefono,
    COALESCE(p.tiene_diabetes, 0) AS tiene_diabetes,
    p.alergias_medicamentos,
    COALESCE(p.fuera_de_competencia, 0) AS fuera_de_competencia,
    COALESCE(p.es_vip, 0) AS es_vip,
    COALESCE(p.saldo_pendiente, 0) AS saldo_pendiente,
    CASE
      WHEN COALESCE(a.sync_conflict, 0) = 1 THEN NULL
      ELSE (
        SELECT v.id FROM visits v
        WHERE v.appointment_id = a.id
          AND (a.patient_id IS NULL OR v.patient_id = a.patient_id)
        ORDER BY v.id DESC LIMIT 1
      )
    END AS visit_id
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

  const date =
    typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : '';
  const from =
    typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
      ? req.query.from
      : '';
  const to =
    typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)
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
    const digitsOnly = rawQuery.replace(/\D/g, '');
    let phoneClause = "COALESCE(p.telefono, '') LIKE @qLike";
    if (digitsOnly.length >= 2) {
      params.phoneLike = `%${digitsOnly}%`;
      if (digitsOnly.length >= 10) {
        params.phoneTailLike = `%${digitsOnly.slice(-10)}%`;
        phoneClause =
          "(normalize_phone(COALESCE(p.telefono, '')) LIKE @phoneLike OR normalize_phone(COALESCE(p.telefono, '')) LIKE @phoneTailLike)";
      } else {
        phoneClause = "normalize_phone(COALESCE(p.telefono, '')) LIKE @phoneLike";
      }
    }
    baseClauses.push(`(
      normalize_es(COALESCE(p.apellidos, '')) LIKE @qLike
      OR normalize_es(COALESCE(p.nombres, '')) LIKE @qLike
      OR normalize_es(COALESCE(p.apellidos, '') || ' ' || COALESCE(p.nombres, '')) LIKE @qLike
      OR normalize_es(COALESCE(a.motivo, '')) LIKE @qLike
      OR normalize_es(COALESCE(a.notas, '')) LIKE @qLike
      OR normalize_es(COALESCE(a.external_notes, '')) LIKE @qLike
      OR ${phoneClause}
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
  const nowMinute =
    (typeof req.query.now === 'string' && normalizeFechaHora(req.query.now)) ||
    getLocalNowIsoMinute();
  const todayIso = nowMinute.slice(0, 10);
  const cutoffIso = `${addDaysIso(todayIso, -days)}T00:00`;

  const recentAbsences = db
    .prepare(
      `${APPOINTMENT_SELECT_SQL}
       WHERE a.estado IN ('no_asistio', 'cancelo')
         AND a.fecha_hora >= ?
         AND (p.id IS NULL OR COALESCE(p.archivado, 0) = 0)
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
        MIN(CASE WHEN a.estado = 'programada' AND COALESCE(a.sync_conflict, 0) = 0 AND a.fecha_hora >= @nowCutoff THEN a.fecha_hora ELSE NULL END) AS next_appointment_date
       FROM patients p
       INNER JOIN appointments a ON a.patient_id = p.id
       WHERE a.fecha_hora >= @cutoffIso
         AND COALESCE(p.archivado, 0) = 0
       GROUP BY p.id
       HAVING (no_asistio_count + cancelo_count) > 0
       ORDER BY no_asistio_count DESC, cancelo_count DESC, last_absence_date DESC`
    )
    .all({
      cutoffIso,
      nowCutoff: nowMinute,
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
 * A09: Computes follow-up due status using full local timestamp (`YYYY-MM-DDTHH:MM`),
 * so an unresolved slot earlier today NEVER hides an overdue patient or displaces a future booking,
 * while surfacing `past_today_unresolved_appointment` separately for staff review.
 */
router.get('/recurrent-due', (req, res) => {
  const db = getDb();
  const nowMinute =
    (typeof req.query.now === 'string' && normalizeFechaHora(req.query.now)) ||
    getLocalNowIsoMinute();
  const todayIso = nowMinute.slice(0, 10);
  const todayStart = `${todayIso}T00:00`;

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
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT MIN(a.fecha_hora) FROM appointments a
         WHERE a.patient_id = p.id
           AND a.estado = 'programada'
           AND COALESCE(a.sync_conflict, 0) = 0
           AND a.fecha_hora >= @nowMinute) AS next_appointment_date,
        (SELECT MIN(a.fecha_hora) FROM appointments a
         WHERE a.patient_id = p.id
           AND a.estado = 'programada'
           AND COALESCE(a.sync_conflict, 0) = 0
           AND a.fecha_hora >= @todayStart
           AND a.fecha_hora < @nowMinute) AS past_today_unresolved_appointment
       FROM patients p
       WHERE p.es_recurrente = 1
         AND COALESCE(p.archivado, 0) = 0
       ORDER BY normalize_es(p.apellidos) ASC, normalize_es(p.nombres) ASC`
    )
    .all({ nowMinute, todayStart }) as {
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
    past_today_unresolved_appointment: string | null;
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
    now: nowMinute,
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
 * Schedules a new appointment with strict calendar & clock validation (A10).
 */
router.post('/', (req, res) => {
  const db = getDb();
  const body = (req.body ?? {}) as Record<string, unknown>;

  const fecha_hora = normalizeFechaHora(body.fecha_hora);
  if (!fecha_hora) {
    res.status(400).json({
      error: 'La fecha y hora de la cita no es válida (usa una fecha real y hora 00:00–23:59 en formato YYYY-MM-DDTHH:MM).',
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
 * A02: Preserves omitted fields (partial PUT never clears patient_id/motivo/notas) and
 * only clears `sync_conflict` when `resolve_conflict: true` is explicitly passed.
 */
router.put('/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede editar citas existentes.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador de la cita no es válido.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM appointments WHERE id = ?').get(id) as
    | {
        id: number;
        patient_id: number | null;
        fecha_hora: string;
        origen: string;
        estado: AppointmentStatus;
        motivo: string | null;
        notas: string | null;
        sync_conflict?: number;
        sync_conflict_reason?: string | null;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la cita solicitada.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const hasOwn = (k: string) => Object.prototype.hasOwnProperty.call(body, k);

  if (hasOwn('resolve_conflict') && typeof body.resolve_conflict !== 'boolean') {
    res.status(400).json({
      error: 'El parámetro resolve_conflict debe ser booleano (true o false).',
    });
    return;
  }
  const resolveConflict = body.resolve_conflict === true;

  let fecha_hora = existing.fecha_hora;
  if (hasOwn('fecha_hora') && body.fecha_hora !== undefined && body.fecha_hora !== null && body.fecha_hora !== '') {
    const parsedFecha = normalizeFechaHora(body.fecha_hora);
    if (!parsedFecha) {
      res.status(400).json({
        error: 'La fecha y hora de la cita no es válida (usa una fecha real y hora 00:00–23:59).',
      });
      return;
    }
    fecha_hora = parsedFecha;
  }

  let patient_id: number | null = existing.patient_id;
  if (hasOwn('patient_id')) {
    if (body.patient_id === null || body.patient_id === undefined || body.patient_id === '') {
      patient_id = null;
    } else {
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
  }

  // Prevent cross-patient reassignment if a clinical consultation is already linked to this appointment
  if (patient_id !== existing.patient_id) {
    const linkedVisit = db
      .prepare('SELECT id, patient_id FROM visits WHERE appointment_id = ? LIMIT 1')
      .get(id) as { id: number; patient_id: number } | undefined;
    if (linkedVisit && linkedVisit.patient_id !== patient_id) {
      res.status(409).json({
        error:
          'No se puede reasignar esta cita a otro paciente porque ya está vinculada a una consulta clínica registrada.',
      });
      return;
    }
  }

  const rawOrigin =
    hasOwn('origen') && typeof body.origen === 'string'
      ? body.origen.trim().toLowerCase()
      : existing.origen;
  const origen = VALID_ORIGINS.has(rawOrigin) ? rawOrigin : existing.origen;

  const rawStatus =
    hasOwn('estado') && typeof body.estado === 'string' ? body.estado.trim() : existing.estado;
  const estado: AppointmentStatus = VALID_STATUSES.has(rawStatus as AppointmentStatus)
    ? (rawStatus as AppointmentStatus)
    : existing.estado;

  const motivo = hasOwn('motivo') ? toNullableText(body.motivo) : existing.motivo;
  const notas = hasOwn('notas') ? toNullableText(body.notas) : existing.notas;

  const hadConflict = Number(existing.sync_conflict ?? 0) === 1;
  const nextSyncConflict = resolveConflict ? 0 : hadConflict ? 1 : 0;
  const nextSyncConflictReason = resolveConflict ? null : existing.sync_conflict_reason ?? null;

  db.prepare(
    `UPDATE appointments SET
      patient_id = @patient_id,
      fecha_hora = @fecha_hora,
      origen = @origen,
      estado = @estado,
      motivo = @motivo,
      notas = @notas,
      sync_conflict = @sync_conflict,
      sync_conflict_reason = @sync_conflict_reason
     WHERE id = @id`
  ).run({
    id,
    patient_id,
    fecha_hora,
    origen,
    estado,
    motivo,
    notas,
    sync_conflict: nextSyncConflict,
    sync_conflict_reason: nextSyncConflictReason,
  });

  const updatedAppt = getAppointmentById(id);
  logActivity({
    user: req.user,
    module: 'appointments',
    action: resolveConflict && hadConflict ? 'resolve_conflict' : 'update',
    entityType: 'appointment',
    entityId: id,
    summary:
      resolveConflict && hadConflict
        ? `Resolvió conflicto de sincronización en cita #${id} (paciente: #${patient_id ?? 'sin asignar'}, ${fecha_hora})`
        : `Actualizó cita #${id} (${fecha_hora}, estado: ${estado})`,
    details:
      resolveConflict && hadConflict
        ? {
            previous_conflict_reason: existing.sync_conflict_reason ?? null,
            resolved_patient_id: patient_id,
            fecha_hora,
          }
        : undefined,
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

// =============================================================================
// Confirmafy / iCalendar (.ics) & CSV Sync Engine (A01–A08, A10)
// =============================================================================

export interface ParsedConfirmafyEvent {
  uid: string | null;
  fecha_hora: string;
  summary: string;
  description: string;
  phone: string | null;
  estado: AppointmentStatus;
  isSparseCancellation?: boolean;
  isExplicitExclusion?: boolean;
}

function fetchTextFromUrl(urlStr: string, redirectsLeft = 4): Promise<string> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: { 'User-Agent': 'CuidandoTusPies-ConfirmafySync/1.0' },
        timeout: 15000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Demasiadas redirecciones al leer el calendario.'));
            return;
          }
          const next = new URL(res.headers.location, urlStr).toString();
          fetchTextFromUrl(next, redirectsLeft - 1).then(resolve).catch(reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`El enlace del calendario devolvió error HTTP ${status}.`));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }
    );
    req.on('timeout', () => req.destroy(new Error('Tiempo de espera agotado al conectar con el calendario.')));
    req.on('error', reject);
    req.end();
  });
}

function unescapeIcsText(raw: string): string {
  return raw
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

/**
 * A06: Resolves the clinic IANA timezone from `app_settings` (`clinic_timezone`),
 * defaulting to the host system IANA timezone (or `America/Mexico_City`).
 */
export function getClinicTimeZone(): string {
  const configured = getSetting('clinic_timezone', '').trim();
  if (configured && isValidIanaTimeZone(configured)) {
    return configured;
  }
  try {
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (localTz && isValidIanaTimeZone(localTz)) {
      return localTz;
    }
  } catch {
    // ignore
  }
  return 'America/Mexico_City';
}

function isValidIanaTimeZone(tz: string): boolean {
  if (!tz || tz.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function getDatePartsInTimeZone(
  utcDate: Date,
  timeZone: string
): { y: number; m: number; d: number; hh: number; mm: number; ss: number } {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(utcDate);
  const getNum = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  let hh = getNum('hour');
  if (hh === 24) hh = 0;
  return {
    y: getNum('year'),
    m: getNum('month'),
    d: getNum('day'),
    hh,
    mm: getNum('minute'),
    ss: getNum('second'),
  };
}

function formatUtcDateInTimeZone(utcDate: Date, timeZone: string): string {
  const p = getDatePartsInTimeZone(utcDate, timeZone);
  return `${String(p.y).padStart(4, '0')}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(
    2,
    '0'
  )}T${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}`;
}

/**
 * Converts a wall-clock datetime in a known IANA timezone to the exact UTC Date instant
 * using two-pass offset convergence (accurately handling DST transitions).
 */
function wallClockInTimeZoneToUtcDate(
  y: number,
  m: number,
  d: number,
  hh: number,
  mm: number,
  ss: number,
  sourceTz: string
): Date {
  const desiredUtcMs = Date.UTC(y, m - 1, d, hh, mm, ss);
  let guessMs = desiredUtcMs;
  for (let pass = 0; pass < 2; pass++) {
    const p = getDatePartsInTimeZone(new Date(guessMs), sourceTz);
    const actualAsUtcMs = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
    const diffMs = desiredUtcMs - actualAsUtcMs;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }
  return new Date(guessMs);
}

interface ParsedIcsPropertyDate {
  fechaHora: string | null;
  invalidTzid?: string;
}

/**
 * A06 + A10: Parses a full ICS date-time property line (or value + optional tzid),
 * converting UTC (`Z`) and valid IANA `TZID=` values into `clinicTz`, keeping floating times
 * literal, and reporting unrecognized `TZID`s via `invalidTzid` without corrupting data.
 */
function parseIcsDateTimeValue(
  rawVal: string,
  tzid: string | null,
  clinicTz: string
): ParsedIcsPropertyDate {
  const clean = rawVal.trim();
  if (!clean) return { fechaHora: null };

  // Format: YYYYMMDDTHHMMSSZ (UTC)
  const utcMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i);
  if (utcMatch) {
    const y = Number(utcMatch[1]);
    const m = Number(utcMatch[2]);
    const d = Number(utcMatch[3]);
    const hh = Number(utcMatch[4]);
    const mm = Number(utcMatch[5]);
    const ss = Number(utcMatch[6]);
    if (!normalizeFechaHora(`${utcMatch[1]}-${utcMatch[2]}-${utcMatch[3]}T${utcMatch[4]}:${utcMatch[5]}:${utcMatch[6]}`)) {
      return { fechaHora: null };
    }
    const utcDt = new Date(Date.UTC(y, m - 1, d, hh, mm, ss));
    return { fechaHora: formatUtcDateInTimeZone(utcDt, clinicTz) };
  }

  // Format: YYYYMMDDTHHMMSS (named TZID or floating local time)
  const localMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?$/);
  if (localMatch) {
    const isoCandidate = `${localMatch[1]}-${localMatch[2]}-${localMatch[3]}T${localMatch[4]}:${localMatch[5]}${
      localMatch[6] ? `:${localMatch[6]}` : ''
    }`;
    const validLiteral = normalizeFechaHora(isoCandidate);
    if (!validLiteral) return { fechaHora: null };

    if (tzid) {
      if (!isValidIanaTimeZone(tzid)) {
        return { fechaHora: null, invalidTzid: tzid };
      }
      const utcDt = wallClockInTimeZoneToUtcDate(
        Number(localMatch[1]),
        Number(localMatch[2]),
        Number(localMatch[3]),
        Number(localMatch[4]),
        Number(localMatch[5]),
        Number(localMatch[6] ?? '0'),
        tzid
      );
      return { fechaHora: formatUtcDateInTimeZone(utcDt, clinicTz) };
    }

    return { fechaHora: validLiteral };
  }

  // Format: YYYYMMDD (all-day)
  const dayMatch = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dayMatch) {
    const validDay = normalizeFechaHora(`${dayMatch[1]}-${dayMatch[2]}-${dayMatch[3]}T09:00`);
    return { fechaHora: validDay };
  }

  return { fechaHora: null };
}

function extractTzidFromParams(paramSection: string): string | null {
  const m = paramSection.match(/(?:^|;)TZID=([^;]+)/i);
  if (!m) return null;
  return m[1].trim().replace(/^"|"$/g, '') || null;
}

/**
 * A04: Strips ISO dates, slash/dash dates, compact timestamps, and clock times BEFORE
 * extracting a 10-digit Mexican phone number so dates like `2026-12-25 10:30` are NEVER
 * misread as phone numbers.
 */
export function extractPhoneDigits(text: string): string | null {
  if (!text) return null;
  const sanitized = text
    .replace(/\b\d{8}T\d{4,6}Z?\b/gi, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');

  const m = sanitized.match(/(?:\+?52[\s.-]?)?(?:\(?\d{2,3}\)?[\s.-]?)?\d(?:[\s.-]?\d){9}/);
  if (!m) return null;
  const digits = m[0].replace(/\D/g, '');
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return null;
}

/**
 * A07: Structured ICS STATUS first + negation-safe prose status inference.
 * - `STATUS:CANCELLED` -> `'cancelo'` immediately.
 * - Negated phrases (`no cancelada`, `sin cancelar`, `no fue cancelada`, `no se cancelo`) are stripped
 *   before checking cancellation keywords.
 * - `STATUS:CONFIRMED` -> `'programada'` unless unmistakable non-negated no-show/attendance.
 */
export function inferStatusFromConfirmafyText(
  summary: string,
  description: string,
  icsStatus: string
): AppointmentStatus {
  const statusUpper = (icsStatus || '').trim().toUpperCase();
  if (statusUpper === 'CANCELLED') {
    return 'cancelo';
  }

  const rawProse = normalizeSpanish(`${summary} ${description}`);
  // Strip negated cancellation phrases so "No cancelada" stays 'programada'
  const proseClean = rawProse.replace(
    /\b(?:no\s+(?:esta\s+|fue\s+|se\s+)?cancelad\w*|sin\s+cancelar|no\s+se\s+cancel\w*|no\s+cancelar)\b/g,
    ' '
  );

  if (/\b(?:no\s+asisti\w*|no-show|falto)\b/.test(proseClean)) {
    return 'no_asistio';
  }
  if (/(?<!\bno\s)\b(?:asistio|atendid\w*)\b/.test(proseClean)) {
    return 'asistio';
  }
  if (statusUpper === 'CONFIRMED') {
    return 'programada';
  }
  if (/\b(?:cancelad\w*|cancelled|rechazad\w*)\b/.test(proseClean)) {
    return 'cancelo';
  }
  return 'programada';
}

const ICS_WEEKDAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

const SUPPORTED_RRULE_KEYS = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'WKST']);
const SUPPORTED_RRULE_FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY']);
const MAX_RRULE_INSTANCES = 52;

/**
 * A05: Bounded expansion of RFC 5545 RRULE (`DAILY` | `WEEKLY` | `MONTHLY` with `INTERVAL`,
 * `COUNT`, `UNTIL`, `BYDAY`) excluding `EXDATE` timestamps.
 */
function expandRruleOccurrences(params: {
  startFechaHora: string;
  rruleRaw: string;
  exdates: Set<string>;
  clinicTz: string;
  warnings: string[];
  uidLabel: string;
}): string[] {
  const { startFechaHora, rruleRaw, exdates, clinicTz, warnings, uidLabel } = params;
  const kv = new Map<string, string>();
  for (const part of rruleRaw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    kv.set(part.slice(0, eq).trim().toUpperCase(), part.slice(eq + 1).trim().toUpperCase());
  }

  const freq = kv.get('FREQ') ?? '';
  const unsupportedKeys = Array.from(kv.keys()).filter((k) => !SUPPORTED_RRULE_KEYS.has(k));
  if (!SUPPORTED_RRULE_FREQS.has(freq) || unsupportedKeys.length > 0) {
    warnings.push(
      `Regla recurrente no soportada completamente en evento "${uidLabel}" (${rruleRaw}); se importó únicamente la cita base.`
    );
    return exdates.has(startFechaHora) ? [] : [startFechaHora];
  }

  const intervalRaw = Number(kv.get('INTERVAL') || '1');
  const interval = Number.isInteger(intervalRaw) && intervalRaw >= 1 ? Math.min(365, intervalRaw) : 1;
  const countRaw = kv.has('COUNT') ? Number(kv.get('COUNT')) : null;
  const maxCount =
    countRaw !== null && Number.isInteger(countRaw) && countRaw >= 1
      ? Math.min(MAX_RRULE_INSTANCES, countRaw)
      : MAX_RRULE_INSTANCES;

  let untilFechaHora: string | null = null;
  if (kv.has('UNTIL')) {
    const parsedUntil = parseIcsDateTimeValue(kv.get('UNTIL')!, null, clinicTz);
    if (parsedUntil.fechaHora) {
      untilFechaHora = parsedUntil.fechaHora;
    }
  }

  const startDateIso = startFechaHora.slice(0, 10);
  const startTime = startFechaHora.slice(11, 16);
  const todayHorizon = addDaysIso(getLocalTodayIso(), 180);
  const startHorizon = addDaysIso(startDateIso, 180);
  const horizonDate = startHorizon > todayHorizon ? startHorizon : todayHorizon;
  const horizonLimit = `${horizonDate}T23:59`;
  const effectiveEnd = untilFechaHora && untilFechaHora < horizonLimit ? untilFechaHora : horizonLimit;

  const byDayTokens = kv.has('BYDAY')
    ? kv
        .get('BYDAY')!
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t in ICS_WEEKDAY_MAP)
        .map((t) => ICS_WEEKDAY_MAP[t])
    : [];

  const isExcluded = (fh: string): boolean =>
    exdates.has(fh) || exdates.has(`${fh.slice(0, 10)}T09:00`);

  const results: string[] = [];
  let generatedCount = 0;

  if (freq === 'DAILY') {
    let curDate = startDateIso;
    for (let step = 0; step < 400 && generatedCount < maxCount; step++) {
      const candidate = `${curDate}T${startTime}`;
      if (candidate > effectiveEnd) break;
      generatedCount++;
      if (!isExcluded(candidate)) results.push(candidate);
      curDate = addDaysIso(curDate, interval);
    }
  } else if (freq === 'WEEKLY') {
    if (byDayTokens.length === 0) {
      let curDate = startDateIso;
      for (let step = 0; step < 200 && generatedCount < maxCount; step++) {
        const candidate = `${curDate}T${startTime}`;
        if (candidate > effectiveEnd) break;
        generatedCount++;
        if (!isExcluded(candidate)) results.push(candidate);
        curDate = addDaysIso(curDate, 7 * interval);
      }
    } else {
      const targetDays = new Set(byDayTokens);
      const [sy, sm, sd] = startDateIso.split('-').map(Number);
      const startDow = new Date(Date.UTC(sy, sm - 1, sd)).getUTCDay();
      const weekStartIso = addDaysIso(startDateIso, -startDow);
      for (let weekIdx = 0; weekIdx < 104 && generatedCount < maxCount; weekIdx++) {
        const baseWeek = addDaysIso(weekStartIso, weekIdx * 7 * interval);
        for (let dow = 0; dow < 7 && generatedCount < maxCount; dow++) {
          if (!targetDays.has(dow)) continue;
          const curDate = addDaysIso(baseWeek, dow);
          if (curDate < startDateIso) continue;
          const candidate = `${curDate}T${startTime}`;
          if (candidate > effectiveEnd) return results;
          generatedCount++;
          if (!isExcluded(candidate)) results.push(candidate);
        }
      }
    }
  } else if (freq === 'MONTHLY') {
    const [sy, sm, sd] = startDateIso.split('-').map(Number);
    for (let step = 0; step < 120 && generatedCount < maxCount; step++) {
      const totalMonths = (sm - 1) + step * interval;
      const ny = sy + Math.floor(totalMonths / 12);
      const nm = (totalMonths % 12) + 1;
      const lastDayOfMonth = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
      const nd = Math.min(sd, lastDayOfMonth);
      const curDate = `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(
        nd
      ).padStart(2, '0')}`;
      const candidate = `${curDate}T${startTime}`;
      if (candidate > effectiveEnd) break;
      generatedCount++;
      if (!isExcluded(candidate)) results.push(candidate);
    }
  }

  return results;
}

export function parseIcsContent(
  icsText: string,
  clinicTzOverride?: string
): { events: ParsedConfirmafyEvent[]; warnings: string[] } {
  const clinicTz = clinicTzOverride && isValidIanaTimeZone(clinicTzOverride)
    ? clinicTzOverride
    : getClinicTimeZone();
  const warnings: string[] = [];

  // Unfold RFC 5545 folded lines (CRLF + space/tab)
  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const blocks = unfolded.split(/BEGIN:VEVENT/i).slice(1);

  interface RawVEvent {
    uid: string;
    dtStartVal: string;
    dtStartTzid: string | null;
    recurrenceIdVal: string;
    recurrenceIdTzid: string | null;
    rrule: string;
    exdates: Array<{ val: string; tzid: string | null }>;
    summary: string;
    description: string;
    icsStatus: string;
  }

  const parsedBlocks: RawVEvent[] = [];

  for (const rawBlock of blocks) {
    const block = rawBlock.split(/END:VEVENT/i)[0] || '';
    const lines = block.split(/\r?\n/);
    const ev: RawVEvent = {
      uid: '',
      dtStartVal: '',
      dtStartTzid: null,
      recurrenceIdVal: '',
      recurrenceIdTzid: null,
      rrule: '',
      exdates: [],
      summary: '',
      description: '',
      icsStatus: '',
    };

    for (const line of lines) {
      const colonIdx = line.indexOf(':');
      if (colonIdx < 0) continue;
      const propPart = line.slice(0, colonIdx);
      const valPart = line.slice(colonIdx + 1);
      const semiIdx = propPart.indexOf(';');
      const propName = (semiIdx >= 0 ? propPart.slice(0, semiIdx) : propPart).trim().toUpperCase();
      const paramStr = semiIdx >= 0 ? propPart.slice(semiIdx + 1) : '';

      if (propName === 'UID') {
        ev.uid = unescapeIcsText(valPart).slice(0, 220);
      } else if (propName === 'DTSTART') {
        ev.dtStartVal = valPart.trim();
        ev.dtStartTzid = extractTzidFromParams(paramStr);
      } else if (propName === 'RECURRENCE-ID') {
        ev.recurrenceIdVal = valPart.trim();
        ev.recurrenceIdTzid = extractTzidFromParams(paramStr);
      } else if (propName === 'RRULE') {
        ev.rrule = valPart.trim();
      } else if (propName === 'EXDATE') {
        const tzid = extractTzidFromParams(paramStr);
        for (const item of valPart.split(',')) {
          const t = item.trim();
          if (t) ev.exdates.push({ val: t, tzid });
        }
      } else if (propName === 'SUMMARY') {
        ev.summary = unescapeIcsText(valPart);
      } else if (propName === 'DESCRIPTION') {
        ev.description = unescapeIcsText(valPart);
      } else if (propName === 'STATUS') {
        ev.icsStatus = valPart.trim();
      }
    }

    parsedBlocks.push(ev);
  }

  const masterEvents: RawVEvent[] = [];
  const overrideEvents: RawVEvent[] = [];
  const standaloneEvents: RawVEvent[] = [];

  for (const ev of parsedBlocks) {
    if (ev.recurrenceIdVal && ev.uid) {
      overrideEvents.push(ev);
    } else if (ev.rrule && ev.uid) {
      masterEvents.push(ev);
    } else {
      standaloneEvents.push(ev);
    }
  }

  const emittedByKey = new Map<string, ParsedConfirmafyEvent>();
  const orderedKeys: string[] = [];
  const pushOrReplace = (key: string, item: ParsedConfirmafyEvent) => {
    if (!emittedByKey.has(key)) {
      orderedKeys.push(key);
    }
    emittedByKey.set(key, item);
  };

  let anonIdx = 0;

  // 1. Standalone (non-recurring) events + A07 sparse UID cancellations
  for (const ev of standaloneEvents) {
    const statusUpper = ev.icsStatus.trim().toUpperCase();
    const dtParsed = parseIcsDateTimeValue(ev.dtStartVal, ev.dtStartTzid, clinicTz);
    if (dtParsed.invalidTzid) {
      warnings.push(
        `Zona horaria no reconocida (TZID=${dtParsed.invalidTzid}) en evento "${
          ev.summary || ev.uid || 'sin título'
        }"; evento omitido para evitar hora incorrecta.`
      );
      continue;
    }

    // A07: Sparse UID cancellation (STATUS:CANCELLED + UID even if SUMMARY or DTSTART is empty!)
    if (statusUpper === 'CANCELLED' && ev.uid && (!dtParsed.fechaHora || !ev.summary)) {
      pushOrReplace(`uid:${ev.uid}`, {
        uid: ev.uid,
        fecha_hora: dtParsed.fechaHora ?? '',
        summary: ev.summary || 'Cita cancelada',
        description: ev.description,
        phone: extractPhoneDigits(`${ev.summary} ${ev.description}`),
        estado: 'cancelo',
        isSparseCancellation: true,
      });
      continue;
    }

    if (!dtParsed.fechaHora || !ev.summary) continue;
    const phone = extractPhoneDigits(`${ev.summary} ${ev.description}`);
    const estado = inferStatusFromConfirmafyText(ev.summary, ev.description, ev.icsStatus);
    const mapKey = ev.uid ? `uid:${ev.uid}` : `anon:${anonIdx++}`;
    pushOrReplace(mapKey, {
      uid: ev.uid || null,
      fecha_hora: dtParsed.fechaHora,
      summary: ev.summary,
      description: ev.description,
      phone,
      estado,
    });
  }

  // 2. Master recurring series (`RRULE` + `EXDATE`) keyed by `${uid}::${originalOccurrenceIso}`
  for (const ev of masterEvents) {
    const dtParsed = parseIcsDateTimeValue(ev.dtStartVal, ev.dtStartTzid, clinicTz);
    if (dtParsed.invalidTzid) {
      warnings.push(
        `Zona horaria no reconocida (TZID=${dtParsed.invalidTzid}) en serie recurrente "${
          ev.summary || ev.uid
        }"; serie omitida.`
      );
      continue;
    }
    if (!dtParsed.fechaHora || !ev.summary) continue;

    const exdateSet = new Set<string>();
    for (const ex of ev.exdates) {
      const pEx = parseIcsDateTimeValue(ex.val, ex.tzid, clinicTz);
      if (pEx.fechaHora) exdateSet.add(pEx.fechaHora);
    }

    const occurrences = expandRruleOccurrences({
      startFechaHora: dtParsed.fechaHora,
      rruleRaw: ev.rrule,
      exdates: exdateSet,
      clinicTz,
      warnings,
      uidLabel: ev.summary || ev.uid,
    });

    const phone = extractPhoneDigits(`${ev.summary} ${ev.description}`);
    const estado = inferStatusFromConfirmafyText(ev.summary, ev.description, ev.icsStatus);

    for (const occFechaHora of occurrences) {
      const compositeUid = `${ev.uid}::${occFechaHora}`;
      pushOrReplace(`uid:${compositeUid}`, {
        uid: compositeUid,
        fecha_hora: occFechaHora,
        summary: ev.summary,
        description: ev.description,
        phone,
        estado,
      });
    }

    // A05: Emit explicit EXDATE exclusion entries so previously imported occurrences on excluded dates
    // are reconciled to 'cancelo' (overridden cleanly by Step 3 if a RECURRENCE-ID exists).
    if (ev.uid && exdateSet.size > 0) {
      const activeOccSet = new Set(occurrences);
      for (const exFechaHora of exdateSet) {
        if (activeOccSet.has(exFechaHora)) continue;
        const compositeUid = `${ev.uid}::${exFechaHora}`;
        if (!emittedByKey.has(`uid:${compositeUid}`)) {
          pushOrReplace(`uid:${compositeUid}`, {
            uid: compositeUid,
            fecha_hora: exFechaHora,
            summary: ev.summary,
            description: ev.description,
            phone,
            estado: 'cancelo',
            isExplicitExclusion: true,
          });
        }
      }
    }
  }

  // 3. `RECURRENCE-ID` overrides: replace ONLY the targeted occurrence `${uid}::${recurrenceIdIso}`
  for (const ev of overrideEvents) {
    const recParsed = parseIcsDateTimeValue(ev.recurrenceIdVal, ev.recurrenceIdTzid, clinicTz);
    if (recParsed.invalidTzid) {
      warnings.push(
        `Zona horaria no reconocida (TZID=${recParsed.invalidTzid}) en RECURRENCE-ID de "${ev.uid}"; omitido.`
      );
      continue;
    }
    const dtParsed = parseIcsDateTimeValue(ev.dtStartVal, ev.dtStartTzid, clinicTz);
    if (dtParsed.invalidTzid) {
      warnings.push(
        `Zona horaria no reconocida (TZID=${dtParsed.invalidTzid}) en excepción de serie "${ev.uid}"; omitido.`
      );
      continue;
    }
    if (!recParsed.fechaHora) continue;

    const compositeUid = `${ev.uid}::${recParsed.fechaHora}`;
    const existingOcc = emittedByKey.get(`uid:${compositeUid}`);
    const statusUpper = ev.icsStatus.trim().toUpperCase();

    if (statusUpper === 'CANCELLED' && (!dtParsed.fechaHora || !ev.summary)) {
      pushOrReplace(`uid:${compositeUid}`, {
        uid: compositeUid,
        fecha_hora: dtParsed.fechaHora || existingOcc?.fecha_hora || recParsed.fechaHora,
        summary: ev.summary || existingOcc?.summary || 'Cita cancelada',
        description: ev.description || existingOcc?.description || '',
        phone:
          extractPhoneDigits(`${ev.summary} ${ev.description}`) ?? existingOcc?.phone ?? null,
        estado: 'cancelo',
        isSparseCancellation: !existingOcc && !dtParsed.fechaHora,
      });
      continue;
    }

    const finalFechaHora = dtParsed.fechaHora || existingOcc?.fecha_hora;
    const finalSummary = ev.summary || existingOcc?.summary || '';
    if (!finalFechaHora || !finalSummary) continue;

    const finalDesc = ev.description || existingOcc?.description || '';
    const phone = extractPhoneDigits(`${finalSummary} ${finalDesc}`) ?? existingOcc?.phone ?? null;
    const estado = inferStatusFromConfirmafyText(finalSummary, finalDesc, ev.icsStatus);

    pushOrReplace(`uid:${compositeUid}`, {
      uid: compositeUid,
      fecha_hora: finalFechaHora,
      summary: finalSummary,
      description: finalDesc,
      phone,
      estado,
    });
  }

  return {
    events: orderedKeys.map((k) => emittedByKey.get(k)!),
    warnings,
  };
}

/**
 * A04: RFC-style CSV row parser supporting quoted fields containing commas/semicolons and escaped quotes.
 */
function parseCsvRow(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

function detectCsvDelimiter(firstLine: string): string {
  const counts: Array<[string, number]> = [
    [',', (firstLine.match(/,/g) || []).length],
    [';', (firstLine.match(/;/g) || []).length],
    ['\t', (firstLine.match(/\t/g) || []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

function looksLikeDateOrTimeOnly(col: string): boolean {
  const t = col.trim();
  return (
    /^\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/.test(t) ||
    /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/.test(t) ||
    /^\d{1,2}:\d{2}(?::\d{2})?$/.test(t)
  );
}

/**
 * A04 + A10: Parses Confirmafy CSV exports accurately using RFC-style quoting, header column mapping,
 * dedicated phone extraction (never reading dates/times as phone numbers), and strict date/time validation.
 */
export function parseCsvConfirmafyContent(csvText: string): {
  events: ParsedConfirmafyEvent[];
  warnings: string[];
} {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return { events: [], warnings: [] };

  const delimiter = detectCsvDelimiter(lines[0]);
  const firstCols = parseCsvRow(lines[0], delimiter);
  const firstNorm = firstCols.map((c) => normalizeSpanish(c));

  const hasHeader = firstNorm.some((c) =>
    /^(fecha|date|hora|time|paciente|nombre|cliente|telefono|tel|phone|celular|whatsapp|estado|status|motivo|notas)$/.test(
      c
    )
  );

  let dateCol = -1;
  let timeCol = -1;
  let patientCol = -1;
  let phoneCol = -1;
  let statusCol = -1;
  let notesCol = -1;

  if (hasHeader) {
    firstNorm.forEach((h, idx) => {
      if (dateCol < 0 && /^(fecha|date|fecha.?hora|datetime)$/.test(h)) dateCol = idx;
      else if (timeCol < 0 && /^(hora|time)$/.test(h)) timeCol = idx;
      else if (patientCol < 0 && /^(paciente|nombre|cliente|patient|name)$/.test(h)) patientCol = idx;
      else if (phoneCol < 0 && /^(telefono|tel|phone|celular|whatsapp|movil)$/.test(h)) phoneCol = idx;
      else if (statusCol < 0 && /^(estado|status)$/.test(h)) statusCol = idx;
      else if (notesCol < 0 && /^(notas|motivo|descripcion|description|notes)$/.test(h)) notesCol = idx;
    });
  }

  const events: ParsedConfirmafyEvent[] = [];
  const warnings: string[] = [];

  for (let i = hasHeader ? 1 : 0; i < lines.length; i++) {
    const cols = parseCsvRow(lines[i], delimiter);
    if (cols.length === 0) continue;

    // Extract date
    const dateSearchPool = dateCol >= 0 ? [cols[dateCol] || ''] : cols;
    let dateIso = '';
    for (const c of dateSearchPool) {
      const isoM = c.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
      const dmyM = c.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
      if (isoM) {
        dateIso = `${isoM[1]}-${isoM[2]}-${isoM[3]}`;
        break;
      }
      if (dmyM) {
        dateIso = `${dmyM[3]}-${dmyM[2]}-${dmyM[1]}`;
        break;
      }
    }
    if (!dateIso) continue;

    // Extract time
    const timeSearchPool =
      timeCol >= 0
        ? [cols[timeCol] || '']
        : dateCol >= 0 && /\d{1,2}:\d{2}/.test(cols[dateCol] || '')
          ? [cols[dateCol] || '']
          : cols;
    let hh = '10';
    let mm = '00';
    let foundExplicitTime = false;
    for (const c of timeSearchPool) {
      const tm = c.match(/\b(\d{1,2}):(\d{2})\b/);
      if (tm) {
        hh = String(Number(tm[1])).padStart(2, '0');
        mm = tm[2];
        foundExplicitTime = true;
        break;
      }
    }

    const fecha_hora = normalizeFechaHora(`${dateIso}T${hh}:${mm}`);
    if (!fecha_hora) {
      warnings.push(
        `Fila CSV #${i + 1} omitida por fecha u hora inválida (${dateIso}${foundExplicitTime ? ` ${hh}:${mm}` : ''}).`
      );
      continue;
    }

    // A04: Extract phone ONLY from dedicated phone column (if mapped) OR non-date/time columns!
    let phone: string | null = null;
    if (phoneCol >= 0) {
      phone = extractPhoneDigits(cols[phoneCol] || '');
    } else {
      for (const c of cols) {
        if (looksLikeDateOrTimeOnly(c)) continue;
        const p = extractPhoneDigits(c);
        if (p) {
          phone = p;
          break;
        }
      }
    }

    const summary =
      (patientCol >= 0 && cols[patientCol]?.trim()) ||
      cols.find((c) => !looksLikeDateOrTimeOnly(c) && /[a-zA-ZÁÉÍÓÚÑáéíóúñ]{3,}/.test(c)) ||
      'Cita Confirmafy';

    const statusText = statusCol >= 0 ? cols[statusCol] || '' : '';
    const notesText = notesCol >= 0 ? cols[notesCol] || '' : cols.join(' ');
    const estado = inferStatusFromConfirmafyText(summary, notesText, statusText);

    events.push({
      uid: null,
      fecha_hora,
      summary,
      description: notesText,
      phone,
      estado,
    });
  }

  return { events, warnings };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A02: Strict whole-token / word-boundary normalized full-name match so
 * "ana flores" NEVER matches inside "mariana flores" or "ana floresita".
 */
export function containsWholeNormalizedName(normHay: string, normFullName: string): boolean {
  const needle = normFullName.trim();
  if (!needle || !normHay) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(needle)}(?:$|[^a-z0-9])`);
  return re.test(normHay);
}

export function importConfirmafyEventsIntoDb(
  events: ParsedConfirmafyEvent[],
  minDateIso: string,
  parseWarnings: string[] = []
): {
  imported: number;
  updated: number;
  matchedPatients: number;
  skippedDuplicates: number;
  conflicts: number;
  warnings: string[];
  totalParsed: number;
} {
  const db = getDb();
  const patients = db
    .prepare('SELECT id, apellidos, nombres, telefono FROM patients WHERE COALESCE(archivado, 0) = 0')
    .all() as { id: number; apellidos: string; nombres: string; telefono: string | null }[];

  // A03: Collect ALL candidates — never return early on the first match!
  const phoneToPatients = new Map<string, typeof normalizedPatients>();
  const normalizedPatients = patients.map((p) => {
    const digits = (p.telefono || '').replace(/\D/g, '');
    const phone10 = digits.length >= 10 ? digits.slice(-10) : null;
    return {
      id: p.id,
      displayName: `${p.apellidos}, ${p.nombres}`,
      phone10,
      apellidosNorm: normalizeSpanish(p.apellidos),
      nombresNorm: normalizeSpanish(p.nombres),
      full1: normalizeSpanish(`${p.nombres} ${p.apellidos}`),
      full2: normalizeSpanish(`${p.apellidos} ${p.nombres}`),
    };
  });

  for (const np of normalizedPatients) {
    if (np.phone10) {
      const bucket = phoneToPatients.get(np.phone10) ?? [];
      bucket.push(np);
      phoneToPatients.set(np.phone10, bucket);
    }
  }

  function findPatientMatch(ev: ParsedConfirmafyEvent): {
    patientId: number | null;
    ambiguous: boolean;
    ambiguousReason: string | null;
  } {
    const normHay = normalizeSpanish(`${ev.summary} ${ev.description}`);
    const phoneMatches = ev.phone ? phoneToPatients.get(ev.phone) ?? [] : [];
    const nameMatches = normalizedPatients.filter(
      (np) =>
        np.full1.length >= 5 &&
        (containsWholeNormalizedName(normHay, np.full1) ||
          containsWholeNormalizedName(normHay, np.full2))
    );

    if (ev.phone && phoneMatches.length === 1) {
      const phonePatient = phoneMatches[0];
      // A03: Detect contradictory phone vs. full-name evidence (phone -> Patient A, name -> Patient B)
      const conflictingNames = nameMatches.filter((nm) => nm.id !== phonePatient.id);
      if (conflictingNames.length > 0) {
        const namesList = conflictingNames.map((c) => `#${c.id} ${c.displayName}`).join(', ');
        return {
          patientId: null,
          ambiguous: true,
          ambiguousReason: `Teléfono y nombre corresponden a expedientes distintos: teléfono (${ev.phone}) coincide con #${phonePatient.id} ${phonePatient.displayName}, pero el nombre coincide con ${namesList} — vincular manualmente`,
        };
      }
      return { patientId: phonePatient.id, ambiguous: false, ambiguousReason: null };
    }

    if (ev.phone && phoneMatches.length > 1) {
      const phoneIds = new Set(phoneMatches.map((p) => p.id));
      const externalNameMatches = nameMatches.filter((nm) => !phoneIds.has(nm.id));
      if (externalNameMatches.length > 0) {
        const extList = externalNameMatches.map((c) => `#${c.id} ${c.displayName}`).join(', ');
        return {
          patientId: null,
          ambiguous: true,
          ambiguousReason: `Teléfono compartido (${ev.phone}) contradice nombre de otro expediente (${extList}) — vincular manualmente`,
        };
      }
      // Shared family phone: auto-match ONLY if exactly 1 family member matches by whole full name
      const familyNameMatches = phoneMatches.filter(
        (np) =>
          np.full1.length >= 5 &&
          (containsWholeNormalizedName(normHay, np.full1) ||
            containsWholeNormalizedName(normHay, np.full2))
      );
      if (familyNameMatches.length === 1) {
        return { patientId: familyNameMatches[0].id, ambiguous: false, ambiguousReason: null };
      }
      const list = (familyNameMatches.length > 1 ? familyNameMatches : phoneMatches)
        .map((c) => `#${c.id} ${c.displayName}`)
        .join(', ');
      return {
        patientId: null,
        ambiguous: true,
        ambiguousReason: `Teléfono compartido (${ev.phone}) entre varios expedientes (${list}) — vincular manualmente`,
      };
    }

    // No phone or phone had 0 matches: match by whole full name ONLY when strictly unique (length === 1)
    // AND no unfamiliar conflicting phone was provided!
    if (nameMatches.length === 1) {
      const matchedPat = nameMatches[0];
      if (ev.phone && (!matchedPat.phone10 || ev.phone !== matchedPat.phone10)) {
        return {
          patientId: null,
          ambiguous: true,
          ambiguousReason: `El nombre coincide con #${matchedPat.id} (${matchedPat.displayName}), pero el teléfono (${ev.phone}) no coincide con el registrado en el expediente (${matchedPat.phone10 ?? 'sin teléfono'}) — confirmar manualmente`,
        };
      }
      return { patientId: matchedPat.id, ambiguous: false, ambiguousReason: null };
    }
    if (nameMatches.length > 1) {
      const list = nameMatches.map((c) => `#${c.id} ${c.displayName}`).join(', ');
      return {
        patientId: null,
        ambiguous: true,
        ambiguousReason: `Nombre duplicado entre varios expedientes (${list}) — vincular manualmente`,
      };
    }

    return { patientId: null, ambiguous: false, ambiguousReason: null };
  }

  let imported = 0;
  let updated = 0;
  let matchedPatients = 0;
  let skippedDuplicates = 0;
  let conflicts = 0;
  const warnings = [...parseWarnings];

  const insertStmt = db.prepare(`
    INSERT INTO appointments (
      patient_id, fecha_hora, origen, estado, motivo, notas, external_uid, external_notes,
      sync_conflict, sync_conflict_reason
    ) VALUES (
      @patient_id, @fecha_hora, 'confirmafy', @estado, @motivo, @notas, @external_uid, @external_notes,
      @sync_conflict, @sync_conflict_reason
    )
  `);
  const updateReconciledStmt = db.prepare(`
    UPDATE appointments
    SET fecha_hora = @fecha_hora,
        estado = @estado,
        patient_id = COALESCE(patient_id, @patient_id),
        motivo = @motivo,
        external_notes = @external_notes,
        external_uid = COALESCE(external_uid, @external_uid)
    WHERE id = @id
  `);
  const flagConflictStmt = db.prepare(`
    UPDATE appointments
    SET sync_conflict = 1,
        sync_conflict_reason = @reason
    WHERE id = @id
  `);

  const tx = db.transaction(() => {
    for (const ev of events) {
      // A05: Reconcile explicit EXDATE exclusions against existing recurring bookings
      // (cancels ONLY matching 'programada' occurrences on that exact excluded slot; preserves 'asistio'/'no_asistio' & moved overrides).
      if (ev.isExplicitExclusion && ev.uid) {
        const existingEx = db
          .prepare(
            `SELECT id, fecha_hora, estado
             FROM appointments
             WHERE external_uid = ?
             LIMIT 1`
          )
          .get(ev.uid) as { id: number; fecha_hora: string; estado: AppointmentStatus } | undefined;

        if (!existingEx) {
          continue;
        }
        const validExFecha = normalizeFechaHora(ev.fecha_hora);
        if (existingEx.estado === 'programada' && (!validExFecha || existingEx.fecha_hora === validExFecha)) {
          db.prepare("UPDATE appointments SET estado = 'cancelo' WHERE id = ?").run(existingEx.id);
          updated++;
        } else {
          skippedDuplicates++;
        }
        continue;
      }

      // A07: Handle sparse UID cancellations (STATUS:CANCELLED without full DTSTART/SUMMARY)
      if (ev.isSparseCancellation && ev.uid) {
        const existingSparse = db
          .prepare(
            `SELECT id, fecha_hora, estado, patient_id, external_uid
             FROM appointments
             WHERE external_uid = ?
             LIMIT 1`
          )
          .get(ev.uid) as
          | {
              id: number;
              fecha_hora: string;
              estado: AppointmentStatus;
              patient_id: number | null;
              external_uid: string | null;
            }
          | undefined;

        if (!existingSparse) {
          continue;
        }
        const preserveLocal =
          existingSparse.estado === 'asistio' || existingSparse.estado === 'no_asistio';
        if (!preserveLocal && existingSparse.estado !== 'cancelo') {
          db.prepare("UPDATE appointments SET estado = 'cancelo' WHERE id = ?").run(existingSparse.id);
          updated++;
        } else {
          skippedDuplicates++;
        }
        continue;
      }

      const validFecha = normalizeFechaHora(ev.fecha_hora);
      if (!validFecha) {
        warnings.push(`Evento "${ev.summary || ev.uid || 'sin título'}" omitido por fecha/hora inválida.`);
        continue;
      }

      const { patientId, ambiguous, ambiguousReason } = findPatientMatch(ev);
      const motivo = ev.summary.slice(0, 160);
      const nextExternalNotes = ev.description ? ev.description.slice(0, 600) : null;

      // Local staff `notas` on initial import (A08: provider description lives in `external_notes`)
      const initialNotas = [
        ambiguous && ambiguousReason ? ambiguousReason : '',
        ev.phone && !patientId && !ambiguous ? `Tel. Confirmafy: ${ev.phone}` : '',
        '[Sincronizado con Confirmafy]',
      ]
        .filter(Boolean)
        .join('\n');

      // 1. Primary reconciliation by RFC 5545 UID (or `${uid}::${occurrenceIso}` for RRULE series)
      let existing:
        | {
            id: number;
            fecha_hora: string;
            estado: AppointmentStatus;
            patient_id: number | null;
            motivo: string | null;
            external_notes: string | null;
            external_uid: string | null;
          }
        | undefined;

      if (ev.uid) {
        existing = db
          .prepare(
            `SELECT id, fecha_hora, estado, patient_id, motivo, external_notes, external_uid
             FROM appointments
             WHERE external_uid = ?
             LIMIT 1`
          )
          .get(ev.uid) as typeof existing;
      }

      if (!existing && validFecha.slice(0, 10) < minDateIso) {
        continue;
      }

      if (!existing) {
        // Legacy fallback match ONLY against rows without an external_uid
        existing = db
          .prepare(
            `SELECT id, fecha_hora, estado, patient_id, motivo, external_notes, external_uid
             FROM appointments
             WHERE external_uid IS NULL
               AND fecha_hora = ?
               AND (
                 (? IS NOT NULL AND patient_id = ?)
                 OR LOWER(COALESCE(motivo, '')) = LOWER(?)
               )
             LIMIT 1`
          )
          .get(validFecha, patientId, patientId, motivo) as typeof existing;
      }

      if (existing) {
        // A02: Hold changed-UID patient mismatches (different patient, ambiguous/contradictory, OR unknown name/phone!)
        // instead of overwriting fecha_hora under the old patient!
        if (existing.patient_id !== null && patientId !== null && patientId !== existing.patient_id) {
          const incomingPat = normalizedPatients.find((p) => p.id === patientId);
          const existingPat = normalizedPatients.find((p) => p.id === existing!.patient_id);
          const reason = `Conflicto de paciente en sincronización (UID ${ev.uid ?? 'sin UID'}): la cita pertenecía a #${
            existing.patient_id
          } (${existingPat?.displayName ?? 'Expediente'}) pero Confirmafy reporta a #${patientId} (${
            incomingPat?.displayName ?? 'Otro paciente'
          }) para ${validFecha} ("${motivo}"). Revisión manual requerida.`;
          flagConflictStmt.run({ id: existing.id, reason });
          conflicts++;
          warnings.push(reason);
          continue;
        }

        if (existing.patient_id !== null && patientId === null) {
          const existingPat = normalizedPatients.find((p) => p.id === existing!.patient_id);
          const incomingNormHay = normalizeSpanish(`${ev.summary} ${ev.description}`);
          const hasConflictingPhone = Boolean(
            ev.phone && (!existingPat?.phone10 || ev.phone !== existingPat.phone10)
          );
          // A02: Require a WHOLE-TOKEN FULL-NAME match (never substring like "ana flores" inside "mariana flores",
          // and never bare first/last name alone) or exact chart phone!
          const existingFullTokens = existingPat
            ? [existingPat.full1, existingPat.full2].filter((t) => t.length >= 3)
            : [];
          const mentionsExistingPatient =
            existingFullTokens.some((t) => containsWholeNormalizedName(incomingNormHay, t)) ||
            Boolean(ev.phone && existingPat?.phone10 && ev.phone === existingPat.phone10);
          const summaryChanged =
            Boolean(ev.summary.trim()) &&
            normalizeSpanish(ev.summary) !== normalizeSpanish(existing.motivo ?? '');

          if (ambiguous || hasConflictingPhone || (summaryChanged && !mentionsExistingPatient)) {
            const reason = `Conflicto de identidad en sincronización (UID ${
              ev.uid ?? 'sin UID'
            }): la cita pertenecía a #${existing.patient_id} (${
              existingPat?.displayName ?? 'Expediente'
            }), pero Confirmafy reporta datos ${
              ambiguous ? `ambiguos (${ambiguousReason})` : 'desconocidos o no coincidentes'
            } para ${validFecha} ("${motivo}"). Se mantuvo el horario anterior en espera de revisión manual.`;
            flagConflictStmt.run({ id: existing.id, reason });
            conflicts++;
            warnings.push(reason);
            continue;
          }
        }

        // A02: Even when the full name matches existing.patient_id, if Confirmafy brings a DIFFERENT
        // unfamiliar phone number than the patient's chart phone, hold as sync_conflict = 1,
        // keep the verified booking untouched, do NOT mutate chart phone, and suppress reminders!
        if (existing.patient_id !== null && patientId === existing.patient_id && ev.phone) {
          const existingPat = normalizedPatients.find((p) => p.id === existing!.patient_id);
          if (!existingPat?.phone10 || ev.phone !== existingPat.phone10) {
            const reason = `Conflicto de teléfono en sincronización (UID ${
              ev.uid ?? 'sin UID'
            }): la cita de #${existing.patient_id} (${
              existingPat?.displayName ?? 'Expediente'
            }) reporta el teléfono ${ev.phone}, distinto al registrado en el expediente (${
              existingPat?.phone10 ?? 'sin teléfono'
            }). Se conservó la cita original y se pausaron recordatorios hasta revisión manual.`;
            flagConflictStmt.run({ id: existing.id, reason });
            conflicts++;
            warnings.push(reason);
            continue;
          }
        }

        // A01: Before assigning patientId to an unassigned appointment, verify no linked visit belongs to another patient!
        if (existing.patient_id === null && patientId !== null) {
          const linkedVisit = db
            .prepare('SELECT id, patient_id FROM visits WHERE appointment_id = ? LIMIT 1')
            .get(existing.id) as { id: number; patient_id: number } | undefined;
          if (linkedVisit && linkedVisit.patient_id !== patientId) {
            const reason = `Conflicto de consulta vinculada: esta cita ya está ligada a la consulta #${linkedVisit.id} del expediente #${linkedVisit.patient_id}, por lo que no se asignó automáticamente al expediente #${patientId}. Revisión manual requerida.`;
            flagConflictStmt.run({ id: existing.id, reason });
            conflicts++;
            warnings.push(reason);
            continue;
          }
        }

        if (patientId) matchedPatients++;

        // NEVER overwrite locally recorded clinical attendance ('asistio' or 'no_asistio')
        const preserveLocalAttendance =
          existing.estado === 'asistio' || existing.estado === 'no_asistio';
        const nextEstado: AppointmentStatus = preserveLocalAttendance ? existing.estado : ev.estado;

        // A08: Detect changed provider title (motivo) OR provider description (external_notes)
        // while keeping local staff-written `notas` completely untouched!
        const changed =
          existing.fecha_hora !== validFecha ||
          existing.estado !== nextEstado ||
          (existing.motivo ?? '') !== motivo ||
          (existing.external_notes ?? '') !== (nextExternalNotes ?? '') ||
          (patientId !== null && existing.patient_id === null) ||
          (ev.uid !== null && existing.external_uid === null);

        if (changed) {
          updateReconciledStmt.run({
            id: existing.id,
            fecha_hora: validFecha,
            estado: nextEstado,
            patient_id: patientId,
            motivo,
            external_notes: nextExternalNotes,
            external_uid: ev.uid,
          });
          updated++;
        } else {
          skippedDuplicates++;
        }
        continue;
      }

      if (patientId) matchedPatients++;

      insertStmt.run({
        patient_id: patientId,
        fecha_hora: validFecha,
        estado: ev.estado,
        motivo,
        notas: initialNotas,
        external_uid: ev.uid,
        external_notes: nextExternalNotes,
        sync_conflict: ambiguous ? 1 : 0,
        sync_conflict_reason: ambiguous ? ambiguousReason : null,
      });
      imported++;
      if (ambiguous) {
        conflicts++;
        warnings.push(
          `Conflicto en cita nueva (UID ${ev.uid ?? 'sin UID'}, ${validFecha}, "${motivo}"): ${
            ambiguousReason ?? 'Identidad ambigua — revisión manual requerida'
          }`
        );
      }
    }
  });

  tx();
  return {
    imported,
    updated,
    matchedPatients,
    skippedDuplicates,
    conflicts,
    warnings,
    totalParsed: events.length,
  };
}

/**
 * POST /api/appointments/confirmafy/sync
 * Syncs appointments from a Confirmafy / Google Calendar .ics URL or uploaded .ics / .csv content.
 */
router.post('/confirmafy/sync', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawUrl =
      typeof body.ical_url === 'string' && body.ical_url.trim()
        ? body.ical_url.trim()
        : getSetting('confirmafy_ical_url', '').trim();
    const rawContent = typeof body.content === 'string' ? body.content : '';
    const format = typeof body.format === 'string' ? body.format.toLowerCase() : 'ics';
    const daysBack = Math.max(1, Math.min(365, Number(body.days_back) || 30));
    const minDateIso = addDaysIso(getLocalTodayIso(), -daysBack);
    const clinicTzOverride =
      typeof body.clinic_timezone === 'string' && body.clinic_timezone.trim()
        ? body.clinic_timezone.trim()
        : undefined;

    let textPayload = rawContent;
    if (!textPayload.trim()) {
      if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
        res.status(400).json({
          error:
            'Ingresa el enlace iCal (.ics) de tu Google Calendar conectado a Confirmafy, o sube un archivo .ics / .csv.',
        });
        return;
      }
      textPayload = await fetchTextFromUrl(rawUrl);
    }

    const parsed =
      format === 'csv' ||
      (!textPayload.includes('BEGIN:VCALENDAR') && !textPayload.includes('BEGIN:VEVENT'))
        ? parseCsvConfirmafyContent(textPayload)
        : parseIcsContent(textPayload, clinicTzOverride);

    const stats = importConfirmafyEventsIntoDb(parsed.events, minDateIso, parsed.warnings);

    logActivity({
      user: req.user,
      module: 'appointments',
      action: 'confirmafy_sync',
      summary: `Sincronizó Confirmafy: ${stats.imported} nuevas, ${stats.updated} actualizadas${
        stats.conflicts > 0 ? `, ${stats.conflicts} conflicto(s)` : ''
      } (${stats.matchedPatients} vinculadas a expedientes)`,
      details: stats,
    });

    res.json({ ok: true, ...stats });
  } catch (err) {
    if (err instanceof Error) {
      res.status(400).json({ error: err.message });
      return;
    }
    next(err);
  }
});

/**
 * GET /api/appointments/export-ics
 * Exports upcoming appointments in standard iCalendar (.ics) format with patient phone numbers
 * formatted so Confirmafy / Google Calendar can send automated WhatsApp reminders.
 */
router.get('/export-ics', (_req, res) => {
  const db = getDb();
  const fromIso = `${addDaysIso(getLocalTodayIso(), -7)}T00:00`;
  const rows = db
    .prepare(
      `${APPOINTMENT_SELECT_SQL}
       WHERE a.fecha_hora >= ? AND a.estado != 'cancelo'
       ORDER BY a.fecha_hora ASC`
    )
    .all(fromIso) as AppointmentWithPatient[];

  const escapeIcs = (val: string) =>
    val.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Cuidando Tus Pies//Podologia Clinica//ES',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Cuidando Tus Pies - Citas',
  ];

  for (const r of rows) {
    const startClean = r.fecha_hora.replace(/[-:]/g, '').replace(' ', 'T');
    if (startClean.length < 13) continue;
    const dtStart = `${startClean.slice(0, 13)}00`;
    // Default 45-minute clinical slot
    const [y, m, d] = r.fecha_hora.slice(0, 10).split('-').map(Number);
    const [hh, mm] = r.fecha_hora.slice(11, 16).split(':').map(Number);
    const endDt = new Date(y, m - 1, d, hh, mm + 45);
    const dtEnd = `${endDt.getFullYear()}${String(endDt.getMonth() + 1).padStart(2, '0')}${String(
      endDt.getDate()
    ).padStart(2, '0')}T${String(endDt.getHours()).padStart(2, '0')}${String(
      endDt.getMinutes()
    ).padStart(2, '0')}00`;

    const patientName = r.patient_apellidos
      ? `${r.patient_nombres ?? ''} ${r.patient_apellidos}`.trim()
      : 'Paciente';
    const phonePart = r.patient_telefono ? ` - ${r.patient_telefono}` : '';
    const summary = `${patientName}${phonePart}${r.motivo ? ` (${r.motivo})` : ''}`;
    const desc = [
      `Paciente: ${patientName}`,
      r.patient_telefono ? `WhatsApp: ${r.patient_telefono}` : '',
      r.motivo ? `Motivo: ${r.motivo}` : '',
      r.notas ? `Notas: ${r.notas}` : '',
      'Clinica: Cuidando Tus Pies (Podologia Clinica)',
    ]
      .filter(Boolean)
      .join('\n');

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:cuidandotuspies-appt-${r.id}@podologia.local`);
    lines.push(`DTSTART:${dtStart}`);
    lines.push(`DTEND:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcs(summary)}`);
    lines.push(`DESCRIPTION:${escapeIcs(desc)}`);
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  const icsBody = lines.join('\r\n');
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="citas-cuidando-tus-pies.ics"');
  res.send(icsBody);
});

export default router;
