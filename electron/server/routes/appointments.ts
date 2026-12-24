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
        MIN(CASE WHEN a.estado = 'programada' AND a.fecha_hora >= @nowCutoff THEN a.fecha_hora ELSE NULL END) AS next_appointment_date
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
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT MIN(a.fecha_hora) FROM appointments a
         WHERE a.patient_id = p.id AND a.estado = 'programada' AND a.fecha_hora >= @todayStart) AS next_appointment_date
       FROM patients p
       WHERE p.es_recurrente = 1
         AND COALESCE(p.archivado, 0) = 0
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
    | { id: number; patient_id: number | null; fecha_hora: string; origen: string; estado: AppointmentStatus }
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

interface ParsedConfirmafyEvent {
  uid: string | null;
  fecha_hora: string;
  summary: string;
  description: string;
  phone: string | null;
  estado: AppointmentStatus;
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

function parseIcsDateTimeToLocal(rawVal: string): string | null {
  const clean = rawVal.trim();
  // Format: YYYYMMDDTHHMMSSZ (UTC)
  const utcMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i);
  if (utcMatch) {
    const dt = new Date(
      Date.UTC(
        Number(utcMatch[1]),
        Number(utcMatch[2]) - 1,
        Number(utcMatch[3]),
        Number(utcMatch[4]),
        Number(utcMatch[5])
      )
    );
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
      dt.getDate()
    ).padStart(2, '0')}T${String(dt.getHours()).padStart(2, '0')}:${String(
      dt.getMinutes()
    ).padStart(2, '0')}`;
  }
  // Format: YYYYMMDDTHHMMSS (floating/local timezone)
  const localMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
  if (localMatch) {
    return `${localMatch[1]}-${localMatch[2]}-${localMatch[3]}T${localMatch[4]}:${localMatch[5]}`;
  }
  // Format: YYYYMMDD (all-day)
  const dayMatch = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dayMatch) {
    return `${dayMatch[1]}-${dayMatch[2]}-${dayMatch[3]}T09:00`;
  }
  return null;
}

function extractPhoneDigits(text: string): string | null {
  const m = text.match(/(?:\+?52[\s.-]?)?(\d[\s.-]?){10}/);
  if (!m) return null;
  const digits = m[0].replace(/\D/g, '');
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return null;
}

function inferStatusFromConfirmafyText(summary: string, description: string, icsStatus: string): AppointmentStatus {
  const combined = normalizeSpanish(`${summary} ${description} ${icsStatus}`);
  if (combined.includes('cancelad') || combined.includes('cancelled') || combined.includes('rechazad')) {
    return 'cancelo';
  }
  if (combined.includes('no asisti') || combined.includes('no-show') || combined.includes('falto')) {
    return 'no_asistio';
  }
  if (combined.includes('asistio') || combined.includes('atendid')) {
    return 'asistio';
  }
  return 'programada';
}

function parseIcsContent(icsText: string): ParsedConfirmafyEvent[] {
  // Unfold RFC 5545 folded lines (CRLF + space/tab)
  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const blocks = unfolded.split(/BEGIN:VEVENT/i).slice(1);
  const events: ParsedConfirmafyEvent[] = [];

  for (const rawBlock of blocks) {
    const block = rawBlock.split(/END:VEVENT/i)[0] || '';
    const lines = block.split(/\r?\n/);
    let uid = '';
    let dtStart = '';
    let summary = '';
    let description = '';
    let icsStatus = '';

    for (const line of lines) {
      if (/^UID[;:]/i.test(line)) {
        const idx = line.indexOf(':');
        if (idx >= 0) uid = unescapeIcsText(line.slice(idx + 1)).slice(0, 255);
      } else if (/^DTSTART[;:]/i.test(line)) {
        const idx = line.indexOf(':');
        if (idx >= 0) dtStart = line.slice(idx + 1).trim();
      } else if (/^SUMMARY[;:]/i.test(line)) {
        const idx = line.indexOf(':');
        if (idx >= 0) summary = unescapeIcsText(line.slice(idx + 1));
      } else if (/^DESCRIPTION[;:]/i.test(line)) {
        const idx = line.indexOf(':');
        if (idx >= 0) description = unescapeIcsText(line.slice(idx + 1));
      } else if (/^STATUS[;:]/i.test(line)) {
        const idx = line.indexOf(':');
        if (idx >= 0) icsStatus = line.slice(idx + 1).trim();
      }
    }

    const fecha_hora = parseIcsDateTimeToLocal(dtStart);
    if (!fecha_hora || !summary) continue;

    const phone = extractPhoneDigits(`${summary} ${description}`);
    const estado = inferStatusFromConfirmafyText(summary, description, icsStatus);
    events.push({ uid: uid || null, fecha_hora, summary, description, phone, estado });
  }

  return events;
}

function parseCsvConfirmafyContent(csvText: string): ParsedConfirmafyEvent[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const events: ParsedConfirmafyEvent[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i].split(/[,;\t]/).map((c) => c.replace(/^"|"$/g, '').trim());
    // Skip header row if detected
    if (i === 0 && /fecha|date|paciente|nombre|cliente/i.test(cols.join(' '))) continue;

    // Look for YYYY-MM-DD or DD/MM/YYYY and HH:MM
    const joined = cols.join(' ');
    let dateIso = '';
    const isoM = joined.match(/(\d{4})-(\d{2})-(\d{2})/);
    const dmyM = joined.match(/(\d{2})\/(\d{2})\/(\d{4})/);
    if (isoM) dateIso = `${isoM[1]}-${isoM[2]}-${isoM[3]}`;
    else if (dmyM) dateIso = `${dmyM[3]}-${dmyM[2]}-${dmyM[1]}`;
    if (!dateIso) continue;

    const timeM = joined.match(/\b(\d{1,2}):(\d{2})\b/);
    const hh = timeM ? String(Math.min(23, Number(timeM[1]))).padStart(2, '0') : '10:00';
    const mm = timeM ? timeM[2] : '00';
    const fecha_hora = `${dateIso}T${hh}:${mm}`;
    const phone = extractPhoneDigits(joined);
    const summary = cols.find((c) => /[a-zA-ZÁÉÍÓÚÑáéíóúñ]{3,}/.test(c)) || 'Cita Confirmafy';
    const estado = inferStatusFromConfirmafyText(summary, joined, '');
    events.push({ uid: null, fecha_hora, summary, description: joined, phone, estado });
  }
  return events;
}

function importConfirmafyEventsIntoDb(
  events: ParsedConfirmafyEvent[],
  minDateIso: string
): { imported: number; updated: number; matchedPatients: number; skippedDuplicates: number; totalParsed: number } {
  const db = getDb();
  const patients = db
    .prepare('SELECT id, apellidos, nombres, telefono FROM patients WHERE COALESCE(archivado, 0) = 0')
    .all() as { id: number; apellidos: string; nombres: string; telefono: string | null }[];

  // Safe family-phone matching: only auto-match by phone when the 10-digit number is unique across patients
  const phoneCounts = new Map<string, number>();
  const phoneFirstId = new Map<string, number>();
  const normalizedPatients = patients.map((p) => {
    const digits = (p.telefono || '').replace(/\D/g, '');
    if (digits.length >= 10) {
      const last10 = digits.slice(-10);
      phoneCounts.set(last10, (phoneCounts.get(last10) ?? 0) + 1);
      if (!phoneFirstId.has(last10)) {
        phoneFirstId.set(last10, p.id);
      }
    }
    return {
      id: p.id,
      phone10: digits.length >= 10 ? digits.slice(-10) : null,
      full1: normalizeSpanish(`${p.nombres} ${p.apellidos}`),
      full2: normalizeSpanish(`${p.apellidos} ${p.nombres}`),
    };
  });

  function findPatientId(ev: ParsedConfirmafyEvent): { patientId: number | null; ambiguousPhone: boolean } {
    const phoneCount = ev.phone ? (phoneCounts.get(ev.phone) ?? 0) : 0;
    if (ev.phone && phoneCount === 1) {
      return { patientId: phoneFirstId.get(ev.phone)!, ambiguousPhone: false };
    }
    const normHay = normalizeSpanish(`${ev.summary} ${ev.description}`);
    // If multiple family members share a phone, try matching full name among them first
    if (ev.phone && phoneCount > 1) {
      for (const np of normalizedPatients) {
        if (
          np.phone10 === ev.phone &&
          np.full1.length >= 5 &&
          (normHay.includes(np.full1) || normHay.includes(np.full2))
        ) {
          return { patientId: np.id, ambiguousPhone: false };
        }
      }
      return { patientId: null, ambiguousPhone: true };
    }
    for (const np of normalizedPatients) {
      if (np.full1.length >= 5 && (normHay.includes(np.full1) || normHay.includes(np.full2))) {
        return { patientId: np.id, ambiguousPhone: false };
      }
    }
    return { patientId: null, ambiguousPhone: false };
  }

  let imported = 0;
  let updated = 0;
  let matchedPatients = 0;
  let skippedDuplicates = 0;

  const insertStmt = db.prepare(`
    INSERT INTO appointments (patient_id, fecha_hora, origen, estado, motivo, notas, external_uid)
    VALUES (@patient_id, @fecha_hora, 'confirmafy', @estado, @motivo, @notas, @external_uid)
  `);
  const updateReconciledStmt = db.prepare(`
    UPDATE appointments
    SET fecha_hora = @fecha_hora,
        estado = @estado,
        patient_id = COALESCE(patient_id, @patient_id),
        motivo = @motivo,
        external_uid = COALESCE(external_uid, @external_uid)
    WHERE id = @id
  `);

  const tx = db.transaction(() => {
    for (const ev of events) {
      const { patientId, ambiguousPhone } = findPatientId(ev);
      const motivo = ev.summary.slice(0, 160);
      const notas = [
        ev.description ? ev.description.slice(0, 400) : '',
        ev.phone && !patientId
          ? ambiguousPhone
            ? `Tel. Confirmafy compartido (${ev.phone}) — vincular expediente manualmente`
            : `Tel. Confirmafy: ${ev.phone}`
          : '',
        '[Sincronizado con Confirmafy]',
      ]
        .filter(Boolean)
        .join('\n');

      // 1. Primary reconciliation by RFC 5545 UID (handles rescheduling & cancellation without duplicates!)
      let existing:
        | {
            id: number;
            fecha_hora: string;
            estado: AppointmentStatus;
            patient_id: number | null;
            external_uid: string | null;
          }
        | undefined;

      if (ev.uid) {
        existing = db
          .prepare(
            `SELECT id, fecha_hora, estado, patient_id, external_uid
             FROM appointments
             WHERE external_uid = ?
             LIMIT 1`
          )
          .get(ev.uid) as typeof existing;
      }

      if (!existing && ev.fecha_hora.slice(0, 10) < minDateIso) {
        continue;
      }

      if (!existing) {
        // Legacy fallback match ONLY against rows without an external_uid so a new/rescheduled UID
        // can NEVER match or resurrect a previously canceled event that already owns a different UID.
        existing = db
          .prepare(
            `SELECT id, fecha_hora, estado, patient_id, external_uid
             FROM appointments
             WHERE external_uid IS NULL
               AND fecha_hora = ?
               AND (
                 (? IS NOT NULL AND patient_id = ?)
                 OR LOWER(COALESCE(motivo, '')) = LOWER(?)
               )
             LIMIT 1`
          )
          .get(ev.fecha_hora, patientId, patientId, motivo) as typeof existing;
      }

      if (patientId) matchedPatients++;

      if (existing) {
        // NEVER overwrite locally recorded clinical attendance ('asistio' or 'no_asistio')
        const preserveLocalAttendance =
          existing.estado === 'asistio' || existing.estado === 'no_asistio';
        const nextEstado: AppointmentStatus = preserveLocalAttendance ? existing.estado : ev.estado;

        const changed =
          existing.fecha_hora !== ev.fecha_hora ||
          existing.estado !== nextEstado ||
          (patientId !== null && existing.patient_id === null) ||
          (ev.uid !== null && existing.external_uid === null);

        if (changed) {
          updateReconciledStmt.run({
            id: existing.id,
            fecha_hora: ev.fecha_hora,
            estado: nextEstado,
            patient_id: patientId,
            motivo,
            external_uid: ev.uid,
          });
          updated++;
        } else {
          skippedDuplicates++;
        }
        continue;
      }

      insertStmt.run({
        patient_id: patientId,
        fecha_hora: ev.fecha_hora,
        estado: ev.estado,
        motivo,
        notas,
        external_uid: ev.uid,
      });
      imported++;
    }
  });

  tx();
  return {
    imported,
    updated,
    matchedPatients,
    skippedDuplicates,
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

    const events =
      format === 'csv' || (!textPayload.includes('BEGIN:VCALENDAR') && !textPayload.includes('BEGIN:VEVENT'))
        ? parseCsvConfirmafyContent(textPayload)
        : parseIcsContent(textPayload);

    const stats = importConfirmafyEventsIntoDb(events, minDateIso);

    logActivity({
      user: req.user,
      module: 'appointments',
      action: 'confirmafy_sync',
      summary: `Sincronizó Confirmafy: ${stats.imported} nuevas, ${stats.updated} actualizadas (${stats.matchedPatients} vinculadas a expedientes)`,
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
