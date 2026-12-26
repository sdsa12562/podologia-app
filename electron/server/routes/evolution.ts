import crypto from 'crypto';
import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import {
  COMPLETED_VISIT_CONDITION,
  completedVisitSql,
  computeReferralTextHash,
  getDb,
  getUploadsDir,
} from '../db';
import { validateClinicalImageBuffer } from '../mediaValidation';
import {
  generateEvolutionPatientPdfBuffer,
  type EvolutionPdfPhotoInput,
} from '../pdf/evolutionPatientPdf';
import {
  buildPatientEvolution,
  normalizeZoneKey,
  type EvolutionResolutionStatus,
  type ReferralFollowupStatus,
} from '../services/patientEvolution';
import type { PatientRecord, PodogramaFoot, PodogramaView, VisitPhotoRecord } from '../types';

const router = Router();
router.use(requireAuth);

const VALID_FEET = new Set<PodogramaFoot>(['izquierdo', 'derecho']);
const VALID_VIEWS = new Set<PodogramaView>(['dorsal', 'plantar']);
const ALLOWED_RESOLUTION_STATUSES = new Set<EvolutionResolutionStatus>([
  'resuelto',
  'reabierto',
  'persistente',
  'pendiente_reevaluacion',
]);
const ALLOWED_REFERRAL_STATUSES = new Set<ReferralFollowupStatus>([
  'pendiente',
  'atendida',
  'cerrada',
]);

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function getLocalTimestamp(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
}

function resolveUploadPathSafe(relativeFilePath: string): string | null {
  const uploadsRoot = path.resolve(getUploadsDir());
  const fullPath = path.resolve(uploadsRoot, relativeFilePath);
  if (!fullPath.startsWith(uploadsRoot + path.sep) && fullPath !== uploadsRoot) {
    return null;
  }
  return fullPath;
}

/**
 * GET /api/patients/:id/evolution
 * Authenticated (both podologa & asistente may view).
 */
router.get('/:id/evolution', (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'Identificador de paciente inválido.' });
    return;
  }

  const evolution = buildPatientEvolution(patientId);
  if (!evolution) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  res.json({ evolution });
});

/**
 * POST /api/patients/:id/evolution/resolutions
 * Podóloga (Admin) ONLY: requires an EXPLICIT status (never defaults to 'resuelto')
 * and keys resolutions by persistent individual `finding_key`.
 */
router.post('/:id/evolution/resolutions', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede confirmar o cambiar el estado clínico de hallazgos.',
    });
    return;
  }

  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'Identificador de paciente inválido.' });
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

  const body = (req.body ?? {}) as Record<string, unknown>;

  // Fix #2: Require explicit non-empty valid status — NEVER default to 'resuelto'!
  if (typeof body.status !== 'string' || !ALLOWED_RESOLUTION_STATUSES.has(body.status.trim() as EvolutionResolutionStatus)) {
    res.status(400).json({
      error:
        'Debes confirmar explícitamente el estado clínico (resuelto, persistente, pendiente_reevaluacion o reabierto).',
    });
    return;
  }
  const status = body.status.trim() as EvolutionResolutionStatus;

  const foot = body.foot as PodogramaFoot;
  const view = body.view as PodogramaView;
  const rawZone = typeof body.zone === 'string' ? body.zone.trim() : '';
  const findingType = typeof body.finding_type === 'string' ? body.finding_type.trim() : '';
  const rawFindingKey =
    typeof body.finding_key === 'string' && body.finding_key.trim()
      ? body.finding_key.trim().slice(0, 200)
      : null;
  const nota = typeof body.nota === 'string' && body.nota.trim() ? body.nota.trim().slice(0, 500) : null;

  if (!VALID_FEET.has(foot) || !VALID_VIEWS.has(view) || !rawZone || !findingType) {
    res.status(400).json({
      error: 'Debes indicar pie (izquierdo/derecho), vista (dorsal/plantar), zona y tipo de hallazgo.',
    });
    return;
  }

  const currentEv = buildPatientEvolution(patientId);
  const allFindings = currentEv?.foot_map.findings ?? [];

  // C04: Reject ambiguous, unknown, or conflicting resolution targets!
  let matching = undefined as (typeof allFindings)[number] | undefined;
  if (rawFindingKey) {
    const foundByKey = allFindings.find((f) => f.key === rawFindingKey);
    if (!foundByKey) {
      res.status(404).json({
        error: 'No se encontró ningún hallazgo registrado con el identificador (finding_key) indicado.',
      });
      return;
    }
    if (
      foundByKey.foot !== foot ||
      foundByKey.view !== view ||
      foundByKey.finding_type !== findingType
    ) {
      res.status(400).json({
        error:
          'Los datos anatómicos enviados (pie, vista o tipo de hallazgo) no coinciden con el finding_key indicado.',
      });
      return;
    }
    matching = foundByKey;
  } else {
    const normalizedReqZone = normalizeZoneKey(rawZone).toLowerCase();
    const matches = allFindings.filter(
      (f) =>
        f.foot === foot &&
        f.view === view &&
        normalizeZoneKey(f.zone).toLowerCase() === normalizedReqZone &&
        f.finding_type === findingType
    );
    if (matches.length === 0) {
      res.status(404).json({
        error: 'No se encontró el hallazgo indicado en el historial completado de este paciente.',
      });
      return;
    }
    if (matches.length > 1) {
      res.status(409).json({
        error: `Existen ${matches.length} lesiones del mismo tipo en "${rawZone}". Selecciona la lesión específica (finding_key) para no modificar la incorrecta.`,
        candidates: matches.map((m) => ({
          finding_key: m.key,
          lesion_id: m.lesion_id,
          x: m.x,
          y: m.y,
          status: m.status,
        })),
      });
      return;
    }
    matching = matches[0];
  }

  const zone = matching.zone;
  const findingKey = matching.key;

  // C05: Strictly validate source_visit_id — must belong to patient, be completed (non-draft, non-voided),
  // AND contain an actual occurrence of this exact finding!
  let sourceVisitId: number | null = null;
  if (body.source_visit_id !== null && body.source_visit_id !== undefined && body.source_visit_id !== '') {
    const parsedVisitId = Number(body.source_visit_id);
    if (!Number.isInteger(parsedVisitId) || parsedVisitId <= 0) {
      res.status(400).json({ error: 'El identificador de la consulta de origen no es válido.' });
      return;
    }
    const ownedVisit = db
      .prepare(
        `SELECT id, estado_clinico, COALESCE(anulada, 0) AS anulada
         FROM visits
         WHERE id = ? AND patient_id = ?`
      )
      .get(parsedVisitId, patientId) as
      | { id: number; estado_clinico: string; anulada: number }
      | undefined;
    if (!ownedVisit) {
      res.status(400).json({
        error: 'La consulta de origen no pertenece a este paciente o no existe.',
      });
      return;
    }
    if (ownedVisit.anulada === 1 || ownedVisit.estado_clinico === 'borrador') {
      res.status(400).json({
        error:
          'La consulta de origen debe ser una consulta completada (no se permite vincular un borrador o consulta anulada).',
      });
      return;
    }
    const hasFindingInVisit = matching.history.some((h) => h.visit_id === parsedVisitId);
    if (!hasFindingInVisit) {
      res.status(400).json({
        error: 'La consulta de origen indicada no contiene un registro de este hallazgo.',
      });
      return;
    }
    sourceVisitId = parsedVisitId;
  } else {
    sourceVisitId = matching.last_visit_id;
  }

  const resolvedAt = getLocalTimestamp();

  db.prepare(
    `INSERT INTO podograma_finding_resolutions (
       patient_id, finding_key, foot, view, zone, finding_type, status, resolved_by, resolved_at, source_visit_id, nota
     ) VALUES (
       @patient_id, @finding_key, @foot, @view, @zone, @finding_type, @status, @resolved_by, @resolved_at, @source_visit_id, @nota
     )
     ON CONFLICT(patient_id, finding_key) DO UPDATE SET
       foot = excluded.foot,
       view = excluded.view,
       zone = excluded.zone,
       finding_type = excluded.finding_type,
       status = excluded.status,
       resolved_by = excluded.resolved_by,
       resolved_at = excluded.resolved_at,
       source_visit_id = excluded.source_visit_id,
       nota = excluded.nota`
  ).run({
    patient_id: patientId,
    finding_key: findingKey,
    foot,
    view,
    zone,
    finding_type: findingType,
    status,
    resolved_by: req.user.id,
    resolved_at: resolvedAt,
    source_visit_id: sourceVisitId,
    nota,
  });

  const saved = db
    .prepare(
      `SELECT r.*, u.nombre_completo AS resolved_by_name
       FROM podograma_finding_resolutions r
       LEFT JOIN users u ON u.id = r.resolved_by
       WHERE r.patient_id = ? AND r.finding_key = ?`
    )
    .get(patientId, findingKey) as { id: number };

  const statusSummaryVerb: Record<EvolutionResolutionStatus, string> = {
    resuelto: 'Confirmó resuelto',
    persistente: 'Marcó como persistente',
    pendiente_reevaluacion: 'Marcó para reevaluación',
    reabierto: 'Reabrió',
  };
  logActivity({
    user: req.user,
    module: 'podograma',
    action: status === 'resuelto' ? 'confirm_finding_resolved' : `mark_finding_${status}`,
    entityType: 'podograma_finding_resolution',
    entityId: saved.id,
    summary: `${statusSummaryVerb[status]} hallazgo "${findingType}" en ${zone} (${foot}/${view}) de ${patient.apellidos}, ${patient.nombres}`,
    details: {
      patient_id: patientId,
      finding_key: findingKey,
      foot,
      view,
      zone,
      finding_type: findingType,
      status,
      nota,
    },
  });

  res.status(200).json({
    resolution: saved,
    evolution: buildPatientEvolution(patientId),
  });
});

/**
 * DELETE /api/patients/:id/evolution/resolutions/:resolutionId
 * Podóloga (Admin) ONLY: removes/undoes a resolution strictly scoped by patient_id.
 */
router.delete('/:id/evolution/resolutions/:resolutionId', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede deshacer confirmaciones de resolución.',
    });
    return;
  }

  const patientId = Number(req.params.id);
  const resolutionId = Number(req.params.resolutionId);
  if (
    !Number.isInteger(patientId) ||
    patientId <= 0 ||
    !Number.isInteger(resolutionId) ||
    resolutionId <= 0
  ) {
    res.status(400).json({ error: 'Identificadores inválidos.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM podograma_finding_resolutions WHERE id = ? AND patient_id = ?')
    .get(resolutionId, patientId) as
    | { id: number; finding_key: string; foot: string; view: string; zone: string; finding_type: string }
    | undefined;

  if (!existing) {
    res.status(404).json({ error: 'No se encontró la confirmación de resolución para este paciente.' });
    return;
  }

  db.prepare('DELETE FROM podograma_finding_resolutions WHERE id = ? AND patient_id = ?').run(
    resolutionId,
    patientId
  );

  logActivity({
    user: req.user,
    module: 'podograma',
    action: 'delete_finding_resolution',
    entityType: 'podograma_finding_resolution',
    entityId: resolutionId,
    summary: `Deshizo confirmación de resolución de "${existing.finding_type}" en ${existing.zone} (Expediente #${patientId})`,
    details: { patient_id: patientId, resolution_id: resolutionId, finding_key: existing.finding_key },
  });

  res.json({
    ok: true,
    evolution: buildPatientEvolution(patientId),
  });
});

/**
 * POST /api/patients/:id/evolution/referrals/:visitId
 * Podóloga (Admin) ONLY: records follow-up status ('atendida' | 'cerrada' | 'pendiente')
 * and optional outcome note for a medical referral from a completed consultation.
 */
router.post('/:id/evolution/referrals/:visitId', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede registrar el seguimiento de referencias médicas.',
    });
    return;
  }

  const patientId = Number(req.params.id);
  const visitId = Number(req.params.visitId);
  if (!Number.isInteger(patientId) || patientId <= 0 || !Number.isInteger(visitId) || visitId <= 0) {
    res.status(400).json({ error: 'Identificadores inválidos.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  if (
    typeof body.status !== 'string' ||
    !ALLOWED_REFERRAL_STATUSES.has(body.status.trim() as ReferralFollowupStatus)
  ) {
    res.status(400).json({
      error: 'Debes indicar explícitamente el estado de la referencia (pendiente, atendida o cerrada).',
    });
    return;
  }
  const status = body.status.trim() as ReferralFollowupStatus;
  const outcomeNote =
    typeof body.outcome_note === 'string' && body.outcome_note.trim()
      ? body.outcome_note.trim().slice(0, 800)
      : null;

  const db = getDb();
  const visit = db
    .prepare(
      `SELECT id, patient_id, fecha, referencia_medica, referral_issuance_id
       FROM visits
       WHERE id = ? AND patient_id = ? AND ${COMPLETED_VISIT_CONDITION}`
    )
    .get(visitId, patientId) as
    | {
        id: number;
        patient_id: number;
        fecha: string;
        referencia_medica: string | null;
        referral_issuance_id: string | null;
      }
    | undefined;

  if (!visit) {
    res.status(404).json({
      error: 'No se encontró una consulta completada con referencia médica para este paciente.',
    });
    return;
  }
  if (!visit.referencia_medica || !visit.referencia_medica.trim()) {
    res.status(400).json({ error: 'La consulta seleccionada no tiene una referencia médica registrada.' });
    return;
  }

  // C06: Scope referral follow-up strictly by explicit referral_issuance_id so re-issuing identical
  // referral text creates a separate follow-up lifecycle while preserving all prior closed outcomes.
  const currentHash = computeReferralTextHash(visit.referencia_medica);
  const referralSnapshot = visit.referencia_medica.trim();
  let currentIssuanceId = visit.referral_issuance_id;
  if (!currentIssuanceId) {
    currentIssuanceId = crypto.randomUUID();
    db.prepare('UPDATE visits SET referral_issuance_id = ? WHERE id = ?').run(
      currentIssuanceId,
      visitId
    );
  }
  const updatedAt = getLocalTimestamp();

  const existingForIssuance = db
    .prepare(
      `SELECT id, referral_version FROM clinical_referral_followups
       WHERE patient_id = ? AND visit_id = ? AND referral_issuance_id = ?
       ORDER BY referral_version DESC LIMIT 1`
    )
    .get(patientId, visitId, currentIssuanceId) as { id: number; referral_version: number } | undefined;

  let savedId: number;
  if (existingForIssuance) {
    db.prepare(
      `UPDATE clinical_referral_followups
       SET status = @status,
           outcome_note = @outcome_note,
           referral_text_hash = @referral_text_hash,
           referral_snapshot = @referral_snapshot,
           updated_by = @updated_by,
           updated_at = @updated_at
       WHERE id = @id`
    ).run({
      id: existingForIssuance.id,
      status,
      outcome_note: outcomeNote,
      referral_text_hash: currentHash,
      referral_snapshot: referralSnapshot,
      updated_by: req.user.id,
      updated_at: updatedAt,
    });
    savedId = existingForIssuance.id;
  } else {
    const maxVerRow = db
      .prepare(
        'SELECT COALESCE(MAX(referral_version), 0) AS max_ver FROM clinical_referral_followups WHERE patient_id = ? AND visit_id = ?'
      )
      .get(patientId, visitId) as { max_ver: number };
    const nextVersion = (maxVerRow.max_ver ?? 0) + 1;
    const info = db
      .prepare(
        `INSERT INTO clinical_referral_followups (
           patient_id, visit_id, referral_version, referral_issuance_id, referral_text_hash, referral_snapshot,
           status, outcome_note, updated_by, updated_at
         ) VALUES (
           @patient_id, @visit_id, @referral_version, @referral_issuance_id, @referral_text_hash, @referral_snapshot,
           @status, @outcome_note, @updated_by, @updated_at
         )`
      )
      .run({
        patient_id: patientId,
        visit_id: visitId,
        referral_version: nextVersion,
        referral_issuance_id: currentIssuanceId,
        referral_text_hash: currentHash,
        referral_snapshot: referralSnapshot,
        status,
        outcome_note: outcomeNote,
        updated_by: req.user.id,
        updated_at: updatedAt,
      });
    savedId = Number(info.lastInsertRowid);
  }

  const saved = db
    .prepare(
      `SELECT f.*, u.nombre_completo AS updated_by_name
       FROM clinical_referral_followups f
       LEFT JOIN users u ON u.id = f.updated_by
       WHERE f.id = ?`
    )
    .get(savedId) as { id: number };

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'update_referral_followup',
    entityType: 'clinical_referral_followup',
    entityId: saved.id,
    summary: `Actualizó seguimiento de referencia médica (Consulta #${visitId}, ${visit.fecha}) a "${status}"`,
    details: { patient_id: patientId, visit_id: visitId, status, outcome_note: outcomeNote },
  });

  res.status(200).json({
    followup: saved,
    evolution: buildPatientEvolution(patientId),
  });
});

/**
 * POST /api/patients/:id/evolution/photos/:photoId/confirm-link
 * Podóloga (Admin) ONLY: confirms or reassigns the anatomical lesion link for a clinical photo
 * (or confirms it as a general visit-wide photo with `{ scope: 'visit' }`), clearing
 * `finding_link_review_needed = 0` and logging an explicit audited entry.
 */
router.post('/:id/evolution/photos/:photoId/confirm-link', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede confirmar o reasignar vínculos fotográficos.',
    });
    return;
  }

  const patientId = Number(req.params.id);
  const photoId = Number(req.params.photoId);
  if (!Number.isInteger(patientId) || patientId <= 0 || !Number.isInteger(photoId) || photoId <= 0) {
    res.status(400).json({ error: 'Identificadores de expediente o fotografía inválidos.' });
    return;
  }

  const db = getDb();
  const photoRow = db
    .prepare(
      `SELECT vp.id, vp.patient_id, vp.visit_id, vp.finding_key, vp.finding_link_review_needed,
              v.fecha AS visit_fecha, v.podograma_json, COALESCE(v.anulada, 0) AS visit_anulada
       FROM visit_photos vp
       INNER JOIN visits v ON v.id = vp.visit_id
       WHERE vp.id = ? AND vp.patient_id = ? AND v.patient_id = ?`
    )
    .get(photoId, patientId, patientId) as
    | {
        id: number;
        patient_id: number;
        visit_id: number;
        finding_key: string | null;
        finding_link_review_needed: number;
        visit_fecha: string;
        podograma_json: string | null;
        visit_anulada: number;
      }
    | undefined;

  if (!photoRow) {
    res.status(404).json({ error: 'No se encontró la fotografía clínica en este expediente.' });
    return;
  }
  if (photoRow.visit_anulada === 1) {
    res.status(409).json({ error: 'No se puede modificar una fotografía perteneciente a una consulta anulada.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const reqScope = typeof body.scope === 'string' ? body.scope.trim().toLowerCase() : '';
  const reqFindingKey = typeof body.finding_key === 'string' ? body.finding_key.trim() : '';

  if (reqScope === 'visit') {
    db.prepare(
      `UPDATE visit_photos
       SET finding_key = NULL,
           finding_link_review_needed = 0,
           finding_link_review_reason = NULL
       WHERE id = ? AND patient_id = ?`
    ).run(photoId, patientId);

    logActivity({
      user: req.user,
      module: 'visits',
      action: 'confirm_photo_link',
      entityType: 'visit_photo',
      entityId: photoId,
      summary: `Confirmó fotografía #${photoId} (Consulta #${photoRow.visit_id}) como fotografía general de consulta`,
      details: {
        patient_id: patientId,
        visit_id: photoRow.visit_id,
        scope: 'visit',
        previous_finding_key: photoRow.finding_key,
        confirmed_finding_key: null,
      },
    });

    res.status(200).json({
      ok: true,
      evolution: buildPatientEvolution(patientId),
    });
    return;
  }

  if (!reqFindingKey) {
    res.status(400).json({
      error: 'Debes indicar un finding_key válido o scope: "visit" para confirmar el vínculo de la fotografía.',
    });
    return;
  }

  const evolutionBefore = buildPatientEvolution(patientId);
  if (!evolutionBefore) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  // Verify reqFindingKey matches an actual finding on this patient AND this photo's visit!
  const matchedFinding = evolutionBefore.foot_map.findings.find((f) => f.key === reqFindingKey);
  const existsInPhotoVisitEvolution = Boolean(
    matchedFinding && matchedFinding.history.some((h) => h.visit_id === photoRow.visit_id)
  );
  let existsInRawVisitPodograma = false;
  if (!existsInPhotoVisitEvolution && reqFindingKey.startsWith('lesion:') && photoRow.podograma_json) {
    const targetLid = reqFindingKey.slice('lesion:'.length);
    try {
      const parsed = JSON.parse(photoRow.podograma_json) as { markers?: Array<{ lesion_id?: string }> };
      existsInRawVisitPodograma = Boolean(
        Array.isArray(parsed.markers) && parsed.markers.some((m) => m?.lesion_id === targetLid)
      );
    } catch {
      existsInRawVisitPodograma = false;
    }
  }

  if (!matchedFinding || (!existsInPhotoVisitEvolution && !existsInRawVisitPodograma)) {
    res.status(400).json({
      error:
        'El hallazgo seleccionado (finding_key) no corresponde a una lesión registrada en esta consulta.',
    });
    return;
  }

  db.prepare(
    `UPDATE visit_photos
     SET finding_key = ?,
         finding_link_review_needed = 0,
         finding_link_review_reason = NULL
     WHERE id = ? AND patient_id = ?`
  ).run(reqFindingKey, photoId, patientId);

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'confirm_photo_link',
    entityType: 'visit_photo',
    entityId: photoId,
    summary: `Confirmó vínculo de fotografía #${photoId} (Consulta #${photoRow.visit_id}) a lesión "${matchedFinding.zone}" (${reqFindingKey})`,
    details: {
      patient_id: patientId,
      visit_id: photoRow.visit_id,
      scope: 'lesion',
      previous_finding_key: photoRow.finding_key,
      confirmed_finding_key: reqFindingKey,
    },
  });

  res.status(200).json({
    ok: true,
    evolution: buildPatientEvolution(patientId),
  });
});

/**
 * POST /api/patients/:id/evolution-pdf
 * Podóloga (Admin) ONLY: generates curated patient-facing "Mi evolución podológica" PDF.
 * Enforces photo ownership + completed-visit status, and requires explicit confirmation
 * when including historical recommendations from an earlier consultation.
 */
router.post('/:id/evolution-pdf', async (req, res, next) => {
  try {
    if (req.user?.role !== 'podologa') {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede generar el informe "Mi evolución podológica".',
      });
      return;
    }

    const patientId = Number(req.params.id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      res.status(400).json({ error: 'Identificador de paciente inválido.' });
      return;
    }

    const db = getDb();
    const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId) as
      | PatientRecord
      | undefined;
    if (!patient) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
      return;
    }

    const evolution = buildPatientEvolution(patientId);
    if (!evolution) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const includeMetrics = body.include_metrics !== false;
    const includeFootMap = body.include_foot_map !== false;
    const includeTreatments = body.include_treatments !== false;
    const includeRecommendations = body.include_recommendations !== false;
    const confirmHistoricalRecs = body.confirm_historical_recommendations === true;
    const customNote =
      typeof body.custom_note === 'string' && body.custom_note.trim()
        ? body.custom_note.trim().slice(0, 1200)
        : null;

    // Fix #6: Require explicit confirmation when including stale historical recommendations
    if (
      includeRecommendations &&
      evolution.latest_recommendations &&
      !evolution.latest_recommendations.is_from_latest_visit &&
      !confirmHistoricalRecs
    ) {
      res.status(400).json({
        error: `Las recomendaciones disponibles provienen de una consulta anterior (${evolution.latest_recommendations.date}). Confirma explícitamente que siguen vigentes (confirm_historical_recommendations: true) o desactiva la inclusión de recomendaciones.`,
      });
      return;
    }

    const allowMissingPhotos = body.allow_missing_photos === true;
    const rawPhotoIds = Array.isArray(body.photo_ids) ? body.photo_ids : [];
    const selectedPhotos: EvolutionPdfPhotoInput[] = [];
    const missingPhotoIds: number[] = [];
    const seenPhotoIds = new Set<number>();

    for (const rawId of rawPhotoIds) {
      const photoId = Number(rawId);
      if (!Number.isInteger(photoId) || photoId <= 0) {
        res.status(400).json({ error: 'Uno de los identificadores de fotografía no es válido.' });
        return;
      }
      if (seenPhotoIds.has(photoId)) continue;
      seenPhotoIds.add(photoId);

      // Strictly enforce photo ownership AND completed (non-voided, non-draft) visit status
      const photoRow = db
        .prepare(
          `SELECT vp.*, v.fecha AS visit_fecha
           FROM visit_photos vp
           INNER JOIN visits v ON v.id = vp.visit_id
           WHERE vp.id = ?
             AND vp.patient_id = ?
             AND v.patient_id = ?
             AND ${completedVisitSql('v')}`
        )
        .get(photoId, patientId, patientId) as
        | (VisitPhotoRecord & { visit_fecha: string })
        | undefined;

      if (!photoRow) {
        res.status(400).json({
          error:
            'Una de las fotografías seleccionadas no pertenece a este paciente o corresponde a un borrador/consulta anulada.',
        });
        return;
      }

      // C17: Preflight file existence AND real binary image integrity before generating PDF
      const absPath = resolveUploadPathSafe(photoRow.file_path);
      let readable = false;
      if (absPath && fs.existsSync(absPath)) {
        try {
          const buf = fs.readFileSync(absPath);
          const validCheck = validateClinicalImageBuffer(buf);
          readable = validCheck.valid;
        } catch {
          readable = false;
        }
      }

      if (!readable || !absPath) {
        missingPhotoIds.push(photoRow.id);
        continue;
      }

      selectedPhotos.push({
        id: photoRow.id,
        fecha: photoRow.visit_fecha,
        momento: photoRow.momento,
        nota: photoRow.nota,
        absPath,
      });
    }

    if (missingPhotoIds.length > 0 && !allowMissingPhotos) {
      res.status(409).json({
        error: `${missingPhotoIds.length} fotografía(s) seleccionada(s) no se encuentra(n) en el disco o está(n) dañada(s). Confirma si deseas generar el informe omitiendo esas fotografías.`,
        missing_photo_ids: missingPhotoIds,
      });
      return;
    }

    const pdfBuf = await generateEvolutionPatientPdfBuffer({
      patient,
      evolution,
      selectedPhotos,
      includeMetrics,
      includeFootMap,
      includeTreatments,
      includeRecommendations,
      customNote,
      generatedDate: getLocalTodayIso(),
      profesionalNombre: req.user.nombre_completo || 'Dinorah Salas Blancarte',
    });

    logActivity({
      user: req.user,
      module: 'documents',
      action: 'export_evolution_pdf',
      entityType: 'patient',
      entityId: patientId,
      summary: `Generó informe "Mi evolución podológica" PDF para ${patient.apellidos}, ${patient.nombres} (#${patientId}, ${selectedPhotos.length} foto(s))`,
      details: {
        patient_id: patientId,
        photo_count: selectedPhotos.length,
        include_metrics: includeMetrics,
        include_foot_map: includeFootMap,
        include_treatments: includeTreatments,
        include_recommendations: includeRecommendations,
        confirm_historical_recommendations: confirmHistoricalRecs,
      },
    });

    const safeName = `${patient.apellidos}-${patient.nombres}`
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 40);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Mi-Evolucion-${patientId}-${safeName}.pdf"`
    );
    res.send(pdfBuf);
  } catch (err) {
    next(err);
  }
});

export default router;
