import { Router } from 'express';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import {
  COMPLETED_VISIT_CONDITION,
  getDb,
  validRiskAssessmentConditionSql,
} from '../db';

const router = Router();
router.use(requireAuth);

const SEMIANNUAL_DAYS = 180; // 6 months (2 times a year)

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso.slice(0, 10)}T12:00:00`).getTime();
  const b = new Date(`${toIso.slice(0, 10)}T12:00:00`).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.floor((b - a) / (1000 * 60 * 60 * 24)));
}

interface RiskAssessmentRow {
  id: number;
  patient_id: number;
  visit_id: number | null;
  fecha: string;
  assessment_json: string;
  sensibilidad_conservada: number | null;
  observaciones: string | null;
  created_by: number | null;
  created_by_name?: string | null;
  created_at: string;
}

function hydrateRow(row: RiskAssessmentRow) {
  let assessment: Record<string, unknown> = {};
  try {
    assessment = JSON.parse(row.assessment_json) as Record<string, unknown>;
  } catch {
    assessment = {};
  }
  return {
    id: row.id,
    patient_id: row.patient_id,
    visit_id: row.visit_id,
    fecha: row.fecha,
    assessment,
    sensibilidad_conservada:
      row.sensibilidad_conservada === 1
        ? true
        : row.sensibilidad_conservada === 0
          ? false
          : null,
    observaciones: row.observaciones ?? '',
    created_by: row.created_by,
    created_by_name: row.created_by_name ?? null,
    created_at: row.created_at,
  };
}

/**
 * GET /api/risk-assessments/patient/:patientId
 * Returns the patient's Factor de Riesgo evaluation history plus semiannual (6-month / 180-day)
 * scheduling status (first_time | semiannual_due | up_to_date).
 */
router.get('/patient/:patientId', (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'Identificador de paciente inválido.' });
    return;
  }

  const db = getDb();
  const patient = db.prepare('SELECT id FROM patients WHERE id = ?').get(patientId);
  if (!patient) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  const rows = db
    .prepare(
      `SELECT r.*, u.nombre_completo AS created_by_name
       FROM risk_assessments r
       LEFT JOIN users u ON u.id = r.created_by
       LEFT JOIN visits v ON v.id = r.visit_id
       WHERE r.patient_id = ?
         AND ${validRiskAssessmentConditionSql('r', 'v')}
       ORDER BY r.fecha DESC, r.id DESC`
    )
    .all(patientId) as RiskAssessmentRow[];

  const visitsRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM visits WHERE patient_id = ? AND ${COMPLETED_VISIT_CONDITION}`)
    .get(patientId) as { cnt: number };

  const todayIso = getLocalTodayIso();
  const latest = rows[0] ?? null;
  const lastAssessmentDate = latest?.fecha ?? null;
  const daysSinceLast = lastAssessmentDate ? daysBetweenIso(lastAssessmentDate, todayIso) : null;
  const nextDueDate = lastAssessmentDate ? addDaysIso(lastAssessmentDate, SEMIANNUAL_DAYS) : todayIso;

  let dueReason: 'first_time' | 'semiannual_due' | 'up_to_date' = 'up_to_date';
  let dueForAssessment = false;

  if (!latest) {
    dueReason = 'first_time';
    dueForAssessment = true;
  } else if (daysSinceLast !== null && daysSinceLast >= SEMIANNUAL_DAYS) {
    dueReason = 'semiannual_due';
    dueForAssessment = true;
  }

  res.json({
    assessments: rows.map(hydrateRow),
    visitsCount: visitsRow.cnt ?? 0,
    lastAssessmentDate,
    daysSinceLast,
    nextDueDate,
    daysUntilNextDue:
      daysSinceLast !== null && daysSinceLast < SEMIANNUAL_DAYS
        ? SEMIANNUAL_DAYS - daysSinceLast
        : 0,
    dueForAssessment,
    dueReason,
  });
});

/**
 * POST /api/risk-assessments
 * Creates a new Factor de Riesgo evaluation (from consultation Step 1 or standalone from Expediente).
 */
router.post('/', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patientId = Number(body.patient_id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'Paciente inválido para registrar Factor de Riesgo.' });
    return;
  }

  const db = getDb();
  const patient = db
    .prepare('SELECT id, apellidos, nombres FROM patients WHERE id = ?')
    .get(patientId) as { id: number; apellidos: string; nombres: string } | undefined;
  if (!patient) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  const fecha =
    typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
      ? body.fecha.trim()
      : getLocalTodayIso();
  const visitIdRaw =
    body.visit_id !== undefined && body.visit_id !== null && body.visit_id !== ''
      ? Number(body.visit_id)
      : null;
  let visitId: number | null = null;
  if (visitIdRaw !== null) {
    if (!Number.isInteger(visitIdRaw) || visitIdRaw <= 0) {
      res.status(400).json({ error: 'Identificador de consulta inválido.' });
      return;
    }
    const vOwned = db
      .prepare('SELECT id FROM visits WHERE id = ? AND patient_id = ?')
      .get(visitIdRaw, patientId);
    if (!vOwned) {
      res.status(400).json({ error: 'La consulta seleccionada no pertenece a este paciente.' });
      return;
    }
    visitId = visitIdRaw;
  }

  const assessmentObj =
    body.assessment && typeof body.assessment === 'object' ? body.assessment : {};
  const observaciones =
    typeof body.observaciones === 'string'
      ? body.observaciones.trim()
      : typeof (assessmentObj as { observaciones?: unknown }).observaciones === 'string'
        ? String((assessmentObj as { observaciones?: string }).observaciones).trim()
        : '';

  const sensVal =
    body.sensibilidad_conservada === true
      ? 1
      : body.sensibilidad_conservada === false
        ? 0
        : null;

  const info = db
    .prepare(
      `INSERT INTO risk_assessments (
         patient_id, visit_id, fecha, assessment_json, sensibilidad_conservada, observaciones, created_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      patientId,
      visitId,
      fecha,
      JSON.stringify(assessmentObj),
      sensVal,
      observaciones || null,
      req.user?.id ?? null
    );

  const created = db
    .prepare(
      `SELECT r.*, u.nombre_completo AS created_by_name
       FROM risk_assessments r
       LEFT JOIN users u ON u.id = r.created_by
       WHERE r.id = ?`
    )
    .get(info.lastInsertRowid) as RiskAssessmentRow;

  const estadoTexto =
    sensVal === 1
      ? 'Sensibilidad protectora conservada'
      : sensVal === 0
        ? 'Pérdida de sensibilidad protectora'
        : 'Evaluación registrada';

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'risk_assessment_create',
    entityType: 'risk_assessment',
    entityId: created.id,
    summary: `Registró Factor de Riesgo (${fecha}) para ${patient.apellidos}, ${patient.nombres} — ${estadoTexto}`,
  });

  res.status(201).json({ assessment: hydrateRow(created) });
});

/**
 * PUT /api/risk-assessments/:id
 * Updates a Factor de Riesgo evaluation (or links visit_id once the consultation is saved).
 */
router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de evaluación inválido.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM risk_assessments WHERE id = ?')
    .get(id) as RiskAssessmentRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la evaluación de Factor de Riesgo.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const isClinicalEdit =
    body.fecha !== undefined ||
    body.assessment !== undefined ||
    body.sensibilidad_conservada !== undefined ||
    body.observaciones !== undefined;

  if (req.user?.role !== 'podologa' && isClinicalEdit) {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede editar evaluaciones de Factor de Riesgo existentes.',
    });
    return;
  }

  let nextVisitId: number | null = existing.visit_id;
  if (body.visit_id !== undefined) {
    if (body.visit_id === null || body.visit_id === '') {
      nextVisitId = null;
    } else {
      const parsedVid = Number(body.visit_id);
      if (!Number.isInteger(parsedVid) || parsedVid <= 0) {
        res.status(400).json({ error: 'Identificador de consulta inválido.' });
        return;
      }
      const vOwned = db
        .prepare('SELECT id FROM visits WHERE id = ? AND patient_id = ?')
        .get(parsedVid, existing.patient_id);
      if (!vOwned) {
        res.status(400).json({ error: 'La consulta seleccionada no pertenece a este paciente.' });
        return;
      }
      nextVisitId = parsedVid;
    }
  }
  const nextFecha =
    typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
      ? body.fecha.trim()
      : existing.fecha;
  const nextJson =
    body.assessment && typeof body.assessment === 'object'
      ? JSON.stringify(body.assessment)
      : existing.assessment_json;
  const nextSens =
    body.sensibilidad_conservada !== undefined
      ? body.sensibilidad_conservada === true
        ? 1
        : body.sensibilidad_conservada === false
          ? 0
          : null
      : existing.sensibilidad_conservada;
  const nextObs =
    typeof body.observaciones === 'string'
      ? body.observaciones.trim() || null
      : existing.observaciones;

  db.prepare(
    `UPDATE risk_assessments
     SET visit_id = ?, fecha = ?, assessment_json = ?, sensibilidad_conservada = ?, observaciones = ?
     WHERE id = ?`
  ).run(nextVisitId, nextFecha, nextJson, nextSens, nextObs, id);

  const updated = db
    .prepare(
      `SELECT r.*, u.nombre_completo AS created_by_name
       FROM risk_assessments r
       LEFT JOIN users u ON u.id = r.created_by
       WHERE r.id = ?`
    )
    .get(id) as RiskAssessmentRow;

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'risk_assessment_update',
    entityType: 'risk_assessment',
    entityId: id,
    summary: isClinicalEdit
      ? `Editó evaluación de Factor de Riesgo #${id} (${nextFecha})`
      : `Vinculó Factor de Riesgo #${id} con consulta #${nextVisitId ?? 'sin asignar'}`,
  });

  res.json({ assessment: hydrateRow(updated) });
});

/**
 * DELETE /api/risk-assessments/:id
 * Admin-only delete.
 */
router.delete('/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede eliminar evaluaciones de Factor de Riesgo.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador inválido.' });
    return;
  }

  const db = getDb();
  const result = db.prepare('DELETE FROM risk_assessments WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Evaluación no encontrada.' });
    return;
  }

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'risk_assessment_delete',
    entityType: 'risk_assessment',
    entityId: id,
    summary: `Eliminó evaluación de Factor de Riesgo #${id}`,
  });

  res.json({ ok: true });
});

export default router;
