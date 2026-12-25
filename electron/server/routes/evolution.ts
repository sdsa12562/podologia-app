import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import { completedVisitSql, getDb, getUploadsDir } from '../db';
import {
  generateEvolutionPatientPdfBuffer,
  type EvolutionPdfPhotoInput,
} from '../pdf/evolutionPatientPdf';
import { buildPatientEvolution, normalizeZoneKey } from '../services/patientEvolution';
import type { PatientRecord, PodogramaFoot, PodogramaView, VisitPhotoRecord } from '../types';

const router = Router();
router.use(requireAuth);

const VALID_FEET = new Set<PodogramaFoot>(['izquierdo', 'derecho']);
const VALID_VIEWS = new Set<PodogramaView>(['dorsal', 'plantar']);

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
 * Synthesizes completed clinical visits, metrics, photos, interactive foot map,
 * and actionable "Pendiente para hoy" reminders.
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
 * Podóloga (Admin) ONLY: confirms a finding/zone as 'resuelto' or reopens ('reabierto').
 */
router.post('/:id/evolution/resolutions', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede confirmar o reabrir resoluciones clínicas.',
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
  const foot = body.foot as PodogramaFoot;
  const view = body.view as PodogramaView;
  const rawZone = typeof body.zone === 'string' ? body.zone.trim() : '';
  const findingType = typeof body.finding_type === 'string' ? body.finding_type.trim() : '';
  const rawStatus = typeof body.status === 'string' ? body.status.trim() : 'resuelto';
  const ALLOWED_STATUSES = new Set(['resuelto', 'reabierto', 'persistente', 'pendiente_reevaluacion']);
  if (!ALLOWED_STATUSES.has(rawStatus)) {
    res.status(400).json({
      error: 'Estado clínico inválido. Usa: resuelto, persistente, pendiente_reevaluacion o reabierto.',
    });
    return;
  }
  const status = rawStatus as 'resuelto' | 'reabierto' | 'persistente' | 'pendiente_reevaluacion';
  const nota = typeof body.nota === 'string' && body.nota.trim() ? body.nota.trim().slice(0, 500) : null;

  if (!VALID_FEET.has(foot) || !VALID_VIEWS.has(view) || !rawZone || !findingType) {
    res.status(400).json({
      error: 'Debes indicar pie (izquierdo/derecho), vista (dorsal/plantar), zona y tipo de hallazgo.',
    });
    return;
  }

  const currentEv = buildPatientEvolution(patientId);
  const matching = currentEv?.foot_map.findings.find(
    (f) =>
      f.foot === foot &&
      f.view === view &&
      normalizeZoneKey(f.zone).toLowerCase() === normalizeZoneKey(rawZone).toLowerCase() &&
      f.finding_type === findingType
  );
  const zone = matching ? matching.zone : normalizeZoneKey(rawZone);

  let sourceVisitId: number | null = null;
  if (body.source_visit_id !== null && body.source_visit_id !== undefined && body.source_visit_id !== '') {
    const parsedVisitId = Number(body.source_visit_id);
    if (!Number.isInteger(parsedVisitId) || parsedVisitId <= 0) {
      res.status(400).json({ error: 'El identificador de la consulta de origen no es válido.' });
      return;
    }
    const ownedVisit = db
      .prepare('SELECT id FROM visits WHERE id = ? AND patient_id = ?')
      .get(parsedVisitId, patientId);
    if (!ownedVisit) {
      res.status(400).json({
        error: 'La consulta de origen no pertenece a este paciente o no existe.',
      });
      return;
    }
    sourceVisitId = parsedVisitId;
  } else if (matching) {
    // Default source_visit_id to the latest completed visit where this finding occurred
    // so any newer completed visit with the same finding automatically reactivates it.
    sourceVisitId = matching.last_visit_id;
  }

  const resolvedAt = getLocalTimestamp();

  db.prepare(
    `INSERT INTO podograma_finding_resolutions (
       patient_id, foot, view, zone, finding_type, status, resolved_by, resolved_at, source_visit_id, nota
     ) VALUES (
       @patient_id, @foot, @view, @zone, @finding_type, @status, @resolved_by, @resolved_at, @source_visit_id, @nota
     )
     ON CONFLICT(patient_id, foot, view, zone, finding_type) DO UPDATE SET
       status = excluded.status,
       resolved_by = excluded.resolved_by,
       resolved_at = excluded.resolved_at,
       source_visit_id = excluded.source_visit_id,
       nota = excluded.nota`
  ).run({
    patient_id: patientId,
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
       WHERE r.patient_id = ? AND r.foot = ? AND r.view = ? AND r.zone = ? AND r.finding_type = ?`
    )
    .get(patientId, foot, view, zone, findingType) as { id: number };

  const statusSummaryVerb: Record<typeof status, string> = {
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
    details: { patient_id: patientId, foot, view, zone, finding_type: findingType, status, nota },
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
    | { id: number; foot: string; view: string; zone: string; finding_type: string }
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
    details: { patient_id: patientId, resolution_id: resolutionId },
  });

  res.json({
    ok: true,
    evolution: buildPatientEvolution(patientId),
  });
});

/**
 * POST /api/patients/:id/evolution-pdf
 * Podóloga (Admin) ONLY: generates the curated patient-facing "Mi evolución podológica" PDF.
 * Validates every photo_id belongs to this patient AND to a completed (non-voided, non-draft) visit.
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
    const customNote =
      typeof body.custom_note === 'string' && body.custom_note.trim()
        ? body.custom_note.trim().slice(0, 1200)
        : null;

    const rawPhotoIds = Array.isArray(body.photo_ids) ? body.photo_ids : [];
    const selectedPhotos: EvolutionPdfPhotoInput[] = [];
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

      const absPath = resolveUploadPathSafe(photoRow.file_path);
      if (!absPath || !fs.existsSync(absPath)) {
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
