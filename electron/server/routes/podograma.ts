import crypto from 'crypto';
import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import { getDb, getUploadsDir } from '../db';
import { generatePodogramaReportPdf } from '../pdf/podogramaReportPdf';
import type {
  PatientRecord,
  PodogramaData,
  PodogramaFindingType,
  PodogramaFoot,
  PodogramaMarker,
  PodogramaReportRecord,
  PodogramaReportWithDetails,
  PodogramaView,
} from '../types';

const router = Router();
router.use(requireAuth);

const VALID_FEET = new Set<PodogramaFoot>(['izquierdo', 'derecho']);
const VALID_VIEWS = new Set<PodogramaView>(['dorsal', 'plantar']);
const VALID_FINDING_TYPES = new Set<PodogramaFindingType>([
  'onicocriptosis',
  'onicomicosis',
  'onicogrifosis',
  'onicolisis',
  'hematoma_subungueal',
  'hiperqueratosis',
  'heloma',
  'heloma_clavo',
  'xerosis',
  'creatoderma',
  'pie_de_atleta',
  'ampolla',
  'verruga',
  'ulcera',
  'fisura',
  'inflamacion',
  'dolor',
  'hallux_valgus',
  'dedos_garra',
  'dedos_martillo',
  'melanoma',
  'melanoniquia',
  'lunar_plantar',
  'espolon',
  'otro',
]);

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function toNullableText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizePodograma(value: unknown): PodogramaData {
  if (!value || typeof value !== 'object') {
    return { markers: [], observaciones: '' };
  }
  const raw = value as Record<string, unknown>;
  const rawMarkers = Array.isArray(raw.markers) ? raw.markers : [];
  const markers: PodogramaMarker[] = [];

  for (const entry of rawMarkers) {
    if (!entry || typeof entry !== 'object') continue;
    const m = entry as Record<string, unknown>;
    const foot = m.foot as PodogramaFoot;
    const view = m.view as PodogramaView;
    const type = m.type as PodogramaFindingType;
    const x = Number(m.x);
    const y = Number(m.y);
    if (
      !VALID_FEET.has(foot) ||
      !VALID_VIEWS.has(view) ||
      !VALID_FINDING_TYPES.has(type) ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      continue;
    }
    markers.push({
      id: typeof m.id === 'string' && m.id.trim() ? m.id.trim() : crypto.randomUUID(),
      foot,
      view,
      x: Math.max(2, Math.min(98, Number(x.toFixed(1)))),
      y: Math.max(2, Math.min(98, Number(y.toFixed(1)))),
      type,
      zone: typeof m.zone === 'string' && m.zone.trim() ? m.zone.trim() : 'Zona marcada',
      note: typeof m.note === 'string' && m.note.trim() ? m.note.trim() : undefined,
    });
  }

  return {
    markers,
    observaciones: typeof raw.observaciones === 'string' ? raw.observaciones.trim() : '',
  };
}

function resolveUploadPathSafe(relativeFilePath: string): string | null {
  const uploadsRoot = path.resolve(getUploadsDir());
  const fullPath = path.resolve(uploadsRoot, relativeFilePath);
  if (!fullPath.startsWith(uploadsRoot + path.sep) && fullPath !== uploadsRoot) {
    return null;
  }
  return fullPath;
}

function hydrateReport(
  row: PodogramaReportRecord & {
    patient_apellidos: string;
    patient_nombres: string;
    patient_telefono: string | null;
    created_by_name?: string | null;
  }
): PodogramaReportWithDetails {
  let podograma: PodogramaData = { markers: [], observaciones: '' };
  try {
    podograma = sanitizePodograma(JSON.parse(row.podograma_json));
  } catch {
    // keep default
  }
  return {
    ...row,
    created_by_name: row.created_by_name ?? null,
    podograma,
  };
}

/**
 * GET /api/podograma/draft/:patientId
 * Retrieves the auto-saved live Mapa Podal profile for a specific patient.
 */
router.get('/draft/:patientId', (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'Identificador de paciente inválido.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM podograma_drafts WHERE patient_id = ?')
    .get(patientId) as
    | {
        patient_id: number;
        fecha: string;
        motivo_consulta: string | null;
        dolor_nivel: number;
        podograma_json: string;
        observaciones: string | null;
        recomendaciones: string | null;
        updated_by: number | null;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    res.json({ draft: null });
    return;
  }

  let podograma: PodogramaData = { markers: [], observaciones: '' };
  try {
    podograma = sanitizePodograma(JSON.parse(row.podograma_json));
  } catch {
    // keep default
  }

  res.json({
    draft: {
      patient_id: row.patient_id,
      fecha: row.fecha,
      motivo_consulta: row.motivo_consulta ?? '',
      dolor_nivel: row.dolor_nivel ?? 0,
      podograma,
      observaciones: row.observaciones ?? '',
      recomendaciones: row.recomendaciones ?? '',
      updated_at: row.updated_at,
    },
  });
});

/**
 * PUT /api/podograma/draft/:patientId
 * Auto-saves the live Mapa Podal profile for a patient without needing to click Save.
 */
router.put('/draft/:patientId', (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'Identificador de paciente inválido.' });
    return;
  }

  const db = getDb();
  const exists = db.prepare('SELECT id FROM patients WHERE id = ?').get(patientId);
  if (!exists) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const podograma = sanitizePodograma(body.podograma);
  const motivo_consulta = toNullableText(body.motivo_consulta);
  const observaciones = toNullableText(body.observaciones);
  const recomendaciones = toNullableText(body.recomendaciones);
  const rawPain = Number(body.dolor_nivel ?? 0);
  const dolor_nivel = Number.isFinite(rawPain) ? Math.max(0, Math.min(10, Math.round(rawPain))) : 0;
  const fecha =
    typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
      ? body.fecha.trim()
      : getLocalTodayIso();

  db.prepare(
    `INSERT INTO podograma_drafts (
      patient_id, fecha, motivo_consulta, dolor_nivel,
      podograma_json, observaciones, recomendaciones, updated_by, updated_at
    ) VALUES (
      @patient_id, @fecha, @motivo_consulta, @dolor_nivel,
      @podograma_json, @observaciones, @recomendaciones, @updated_by, datetime('now', 'localtime')
    )
    ON CONFLICT(patient_id) DO UPDATE SET
      fecha = excluded.fecha,
      motivo_consulta = excluded.motivo_consulta,
      dolor_nivel = excluded.dolor_nivel,
      podograma_json = excluded.podograma_json,
      observaciones = excluded.observaciones,
      recomendaciones = excluded.recomendaciones,
      updated_by = excluded.updated_by,
      updated_at = datetime('now', 'localtime')`
  ).run({
    patient_id: patientId,
    fecha,
    motivo_consulta,
    dolor_nivel,
    podograma_json: JSON.stringify(podograma),
    observaciones,
    recomendaciones,
    updated_by: req.user?.id ?? null,
  });

  const saved = db
    .prepare('SELECT updated_at FROM podograma_drafts WHERE patient_id = ?')
    .get(patientId) as { updated_at: string };

  res.json({
    draft: {
      patient_id: patientId,
      fecha,
      motivo_consulta: motivo_consulta ?? '',
      dolor_nivel,
      podograma,
      observaciones: observaciones ?? '',
      recomendaciones: recomendaciones ?? '',
      updated_at: saved.updated_at,
    },
  });
});

/**
 * GET /api/podograma/reports
 * Lists saved Mapa Podal assessments (optionally filtered by patient_id).
 */
router.get('/reports', (req, res) => {
  const db = getDb();
  const patientIdRaw = typeof req.query.patient_id === 'string' ? Number(req.query.patient_id) : NaN;
  const hasPatientFilter = Number.isInteger(patientIdRaw) && patientIdRaw > 0;

  const rows = db
    .prepare(
      `SELECT r.*,
              p.apellidos AS patient_apellidos,
              p.nombres AS patient_nombres,
              p.telefono AS patient_telefono,
              u.nombre_completo AS created_by_name
       FROM podograma_reports r
       INNER JOIN patients p ON p.id = r.patient_id
       LEFT JOIN users u ON u.id = r.created_by
       ${hasPatientFilter ? 'WHERE r.patient_id = ?' : ''}
       ORDER BY r.fecha DESC, r.id DESC
       LIMIT 100`
    )
    .all(...(hasPatientFilter ? [patientIdRaw] : [])) as (PodogramaReportRecord & {
    patient_apellidos: string;
    patient_nombres: string;
    patient_telefono: string | null;
    created_by_name?: string | null;
  })[];

  res.json({ reports: rows.map(hydrateReport) });
});

/**
 * POST /api/podograma/reports
 * Creates a Mapa Podal evaluation tied to an expediente, generates its visual PDF report, and logs activity.
 */
router.post('/reports', async (req, res, next) => {
  try {
    const db = getDb();
    const body = (req.body ?? {}) as Record<string, unknown>;

    const patientId = Number(body.patient_id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      res.status(400).json({ error: 'Debes seleccionar un expediente de paciente para guardar el Mapa Podal.' });
      return;
    }

    const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId) as
      | PatientRecord
      | undefined;
    if (!patient) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
      return;
    }

    const podograma = sanitizePodograma(body.podograma);
    const motivo_consulta = toNullableText(body.motivo_consulta);
    const observaciones = toNullableText(body.observaciones);
    const recomendaciones = toNullableText(body.recomendaciones);
    const rawPain = Number(body.dolor_nivel ?? 0);
    const dolor_nivel = Number.isFinite(rawPain)
      ? Math.max(0, Math.min(10, Math.round(rawPain)))
      : 0;

    if (podograma.markers.length === 0 && !motivo_consulta && !observaciones) {
      res.status(400).json({
        error: 'Marca al menos un hallazgo en el Mapa Podal o escribe el motivo/observaciones.',
      });
      return;
    }

    const fecha =
      typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
        ? body.fecha.trim()
        : getLocalTodayIso();

    const shouldGeneratePdf = body.generate_pdf !== false;
    const shortCode = crypto.randomBytes(3).toString('hex').toUpperCase();
    const folio = `MP-${fecha.replace(/-/g, '')}-${shortCode}`;
    let relativePdfPath: string | null = null;

    if (shouldGeneratePdf) {
      relativePdfPath = path.posix.join('podograma', `${folio}.pdf`);
      const fullPdfPath = resolveUploadPathSafe(relativePdfPath);
      if (!fullPdfPath) {
        res.status(400).json({ error: 'Ruta de almacenamiento inválida.' });
        return;
      }

      await generatePodogramaReportPdf({
        outputPath: fullPdfPath,
        folio,
        fecha,
        patient,
        motivoConsulta: motivo_consulta,
        dolorNivel: dolor_nivel,
        podograma,
        observaciones,
        recomendaciones,
        profesionalNombre: req.user?.nombre_completo ?? 'Dinorah Salas Blancarte',
      });
    }

    const info = db
      .prepare(
        `INSERT INTO podograma_reports (
          folio, patient_id, fecha, motivo_consulta, dolor_nivel,
          podograma_json, observaciones, recomendaciones, pdf_path, created_by
        ) VALUES (
          @folio, @patient_id, @fecha, @motivo_consulta, @dolor_nivel,
          @podograma_json, @observaciones, @recomendaciones, @pdf_path, @created_by
        )`
      )
      .run({
        folio,
        patient_id: patientId,
        fecha,
        motivo_consulta,
        dolor_nivel,
        podograma_json: JSON.stringify(podograma),
        observaciones,
        recomendaciones,
        pdf_path: relativePdfPath,
        created_by: req.user?.id ?? null,
      });

    const reportId = Number(info.lastInsertRowid);
    const row = db
      .prepare(
        `SELECT r.*,
                p.apellidos AS patient_apellidos,
                p.nombres AS patient_nombres,
                p.telefono AS patient_telefono,
                u.nombre_completo AS created_by_name
         FROM podograma_reports r
         INNER JOIN patients p ON p.id = r.patient_id
         LEFT JOIN users u ON u.id = r.created_by
         WHERE r.id = ?`
      )
      .get(reportId) as PodogramaReportRecord & {
      patient_apellidos: string;
      patient_nombres: string;
      patient_telefono: string | null;
      created_by_name?: string | null;
    };

    logActivity({
      user: req.user,
      module: 'podograma',
      action: 'report_create',
      entityType: 'podograma_report',
      entityId: reportId,
      summary: `Creó Mapa Podal ${folio} para ${patient.apellidos}, ${patient.nombres} (${podograma.markers.length} hallazgo(s), dolor ${dolor_nivel}/10)`,
      details: { folio, patient_id: patientId, markers_count: podograma.markers.length, dolor_nivel },
    });

    res.status(201).json({ report: hydrateReport(row) });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/podograma/reports/:id/pdf
 * Streams the visual Mapa Podal PDF report, generating it on-demand if it was saved without PDF first.
 */
router.get('/reports/:id/pdf', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Identificador de informe inválido.' });
      return;
    }

    const db = getDb();
    const report = db
      .prepare(
        `SELECT r.*, u.nombre_completo AS created_by_name
         FROM podograma_reports r
         LEFT JOIN users u ON u.id = r.created_by
         WHERE r.id = ?`
      )
      .get(id) as (PodogramaReportRecord & { created_by_name?: string | null }) | undefined;

    if (!report) {
      res.status(404).json({ error: 'No se encontró el registro de Mapa Podal.' });
      return;
    }

    let relativePdfPath = report.pdf_path;
    let fullPath = relativePdfPath ? resolveUploadPathSafe(relativePdfPath) : null;

    if (!fullPath || !fs.existsSync(fullPath)) {
      const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(report.patient_id) as
        | PatientRecord
        | undefined;
      if (!patient) {
        res.status(404).json({ error: 'No se encontró el expediente asociado.' });
        return;
      }

      relativePdfPath = path.posix.join('podograma', `${report.folio}.pdf`);
      fullPath = resolveUploadPathSafe(relativePdfPath);
      if (!fullPath) {
        res.status(400).json({ error: 'Ruta de almacenamiento inválida.' });
        return;
      }

      let podograma: PodogramaData = { markers: [], observaciones: '' };
      try {
        podograma = sanitizePodograma(JSON.parse(report.podograma_json));
      } catch {
        // keep default
      }

      await generatePodogramaReportPdf({
        outputPath: fullPath,
        folio: report.folio,
        fecha: report.fecha,
        patient,
        motivoConsulta: report.motivo_consulta,
        dolorNivel: report.dolor_nivel ?? 0,
        podograma,
        observaciones: report.observaciones,
        recomendaciones: report.recomendaciones,
        profesionalNombre: report.created_by_name ?? req.user?.nombre_completo ?? 'Dinorah Salas Blancarte',
      });

      db.prepare('UPDATE podograma_reports SET pdf_path = ? WHERE id = ?').run(relativePdfPath, id);
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${report.folio}.pdf"`);
    fs.createReadStream(fullPath).pipe(res);
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/podograma/reports/:id
 * Podóloga-only: deletes a Mapa Podal report and removes its PDF file.
 */
router.delete('/reports/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede eliminar informes de Mapa Podal.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de informe inválido.' });
    return;
  }

  const db = getDb();
  const report = db
    .prepare('SELECT folio, pdf_path FROM podograma_reports WHERE id = ?')
    .get(id) as { folio: string; pdf_path: string | null } | undefined;

  if (!report) {
    res.status(404).json({ error: 'Informe no encontrado.' });
    return;
  }

  db.prepare('DELETE FROM podograma_reports WHERE id = ?').run(id);
  if (report.pdf_path) {
    const fullPath = resolveUploadPathSafe(report.pdf_path);
    if (fullPath && fs.existsSync(fullPath)) {
      try {
        fs.unlinkSync(fullPath);
      } catch (err) {
        console.warn('[podograma] Failed removing PDF file:', fullPath, err);
      }
    }
  }

  logActivity({
    user: req.user,
    module: 'podograma',
    action: 'report_delete',
    entityType: 'podograma_report',
    entityId: id,
    summary: `Eliminó Mapa Podal ${report.folio}`,
  });

  res.json({ ok: true });
});

export default router;
