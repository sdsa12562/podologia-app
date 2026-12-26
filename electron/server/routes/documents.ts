import crypto from 'crypto';
import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import { getDb, getSetting, getUploadsDir, normalizeSpanish } from '../db';
import { generateConsentPdf } from '../pdf/consentPdf';
import type {
  DocumentRecord,
  DocumentSearchResult,
  DocumentType,
  PatientRecord,
} from '../types';

const router = Router();
router.use(requireAuth);

const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024; // 2 MB PNG signature
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB scanned document or PDF

const VALID_DOC_TYPES = new Set<DocumentType>([
  'consentimiento',
  'expediente_antiguo',
  'estudio',
  'receta',
  'otro',
]);

const UPLOAD_MIME_TO_EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

function getLocalTodayIso(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function toNullableText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveUploadPathSafe(relativeFilePath: string): string | null {
  const uploadsRoot = path.resolve(getUploadsDir());
  const fullPath = path.resolve(uploadsRoot, relativeFilePath);
  if (!fullPath.startsWith(uploadsRoot + path.sep) && fullPath !== uploadsRoot) {
    return null;
  }
  return fullPath;
}

function safeUnlinkUpload(relativeFilePath: string): void {
  const fullPath = resolveUploadPathSafe(relativeFilePath);
  if (!fullPath) {
    return;
  }
  try {
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch (err) {
    console.warn('[documents] Could not remove document file:', fullPath, err);
  }
}

/**
 * Converts user search input into a safe SQLite FTS5 prefix query
 * (e.g., "penicilina diab" -> "\"penicilina\"* AND \"diab\"*").
 */
function buildFtsQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .replace(/["'*^(){}[\]:;]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) {
    return null;
  }
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

/**
 * GET /api/documents/search
 * Phase 6 Global FTS5 Search across all scanned documents, OCR text, and signed consents.
 */
router.get('/documents/search', (req, res) => {
  const start = performance.now();
  const db = getDb();

  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const tipo = typeof req.query.tipo === 'string' ? req.query.tipo : 'all';
  const patientIdRaw = typeof req.query.patient_id === 'string' ? Number(req.query.patient_id) : NaN;

  const extraClauses: string[] = [];
  const params: Record<string, unknown> = {};

  if (tipo !== 'all' && VALID_DOC_TYPES.has(tipo as DocumentType)) {
    params.tipo = tipo;
    extraClauses.push('d.tipo = @tipo');
  }
  if (Number.isInteger(patientIdRaw) && patientIdRaw > 0) {
    params.patientId = patientIdRaw;
    extraClauses.push('d.patient_id = @patientId');
  }

  let results: DocumentSearchResult[] = [];

  if (rawQuery.length > 0) {
    const ftsExpr = buildFtsQuery(rawQuery);
    const seenIds = new Set<number>();

    // 1. Primary ultra-fast FTS5 full-text match with highlighted snippets
    if (ftsExpr) {
      try {
        const extraSql = extraClauses.length > 0 ? `AND ${extraClauses.join(' AND ')}` : '';
        const ftsRows = db
          .prepare(
            `SELECT
              d.*,
              p.apellidos AS patient_apellidos,
              p.nombres AS patient_nombres,
              p.telefono AS patient_telefono,
              snippet(documents_fts, 1, '«', '»', '...', 24) AS snippet
             FROM documents_fts
             INNER JOIN documents d ON d.id = documents_fts.rowid
             INNER JOIN patients p ON p.id = d.patient_id
             WHERE documents_fts MATCH @ftsExpr
             ${extraSql}
             ORDER BY bm25(documents_fts) ASC, d.id DESC
             LIMIT 100`
          )
          .all({ ...params, ftsExpr }) as DocumentSearchResult[];

        for (const row of ftsRows) {
          seenIds.add(row.id);
          results.push(row);
        }
      } catch (err) {
        console.warn('[documents] FTS5 query fallback:', err);
      }
    }

    // 2. Accent-insensitive fallback (catches unaccented queries vs accented Spanish OCR text & patient names)
    const normalized = normalizeSpanish(rawQuery);
    const likeClauses = [
      ...extraClauses,
      `(
        normalize_es(d.titulo) LIKE @qLike
        OR normalize_es(COALESCE(d.ocr_text, '')) LIKE @qLike
        OR normalize_es(p.apellidos || ' ' || p.nombres) LIKE @qLike
      )`,
    ];
    const fallbackRows = db
      .prepare(
        `SELECT
          d.*,
          p.apellidos AS patient_apellidos,
          p.nombres AS patient_nombres,
          p.telefono AS patient_telefono,
          NULL AS snippet
         FROM documents d
         INNER JOIN patients p ON p.id = d.patient_id
         WHERE ${likeClauses.join(' AND ')}
         ORDER BY COALESCE(d.fecha_documento, d.created_at) DESC, d.id DESC
         LIMIT 100`
      )
      .all({ ...params, qLike: `%${normalized}%` }) as DocumentSearchResult[];

    for (const row of fallbackRows) {
      if (!seenIds.has(row.id)) {
        seenIds.add(row.id);
        if (row.ocr_text) {
          const idx = normalizeSpanish(row.ocr_text).indexOf(normalized);
          if (idx >= 0) {
            const snippetStart = Math.max(0, idx - 45);
            const snippetEnd = Math.min(row.ocr_text.length, idx + rawQuery.length + 75);
            row.snippet =
              (snippetStart > 0 ? '...' : '') +
              row.ocr_text.slice(snippetStart, snippetEnd).replace(/\s+/g, ' ').trim() +
              (snippetEnd < row.ocr_text.length ? '...' : '');
          }
        }
        results.push(row);
      }
    }
  } else {
    const whereSql = extraClauses.length > 0 ? `WHERE ${extraClauses.join(' AND ')}` : '';
    results = db
      .prepare(
        `SELECT
          d.*,
          p.apellidos AS patient_apellidos,
          p.nombres AS patient_nombres,
          p.telefono AS patient_telefono,
          NULL AS snippet
         FROM documents d
         INNER JOIN patients p ON p.id = d.patient_id
         ${whereSql}
         ORDER BY COALESCE(d.fecha_documento, d.created_at) DESC, d.id DESC
         LIMIT 100`
      )
      .all(params) as DocumentSearchResult[];
  }

  const elapsedMs = Number((performance.now() - start).toFixed(2));
  res.json({ results, total: results.length, elapsedMs });
});

/**
 * GET /api/patients/:patientId/documents
 * Lists all documents (signed informed consents, scanned legacy records, studies, etc.) for a patient.
 */
router.get('/patients/:patientId/documents', (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'El identificador del paciente no es válido.' });
    return;
  }

  const db = getDb();
  const patient = db.prepare('SELECT id FROM patients WHERE id = ?').get(patientId);
  if (!patient) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  const documents = db
    .prepare(
      `SELECT *
       FROM documents
       WHERE patient_id = ?
       ORDER BY COALESCE(fecha_documento, created_at) DESC, id DESC`
    )
    .all(patientId) as DocumentRecord[];

  res.json({ documents });
});

/**
 * POST /api/patients/:patientId/documents/upload
 * Phase 6: Uploads a scanned legacy record, study, prescription, or PDF + OCR text into documents (+ FTS5).
 */
router.post('/patients/:patientId/documents/upload', (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'El identificador del paciente no es válido.' });
    return;
  }

  const db = getDb();
  const patient = db.prepare('SELECT id FROM patients WHERE id = ?').get(patientId);
  if (!patient) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const tipo = (body.tipo as DocumentType) || 'expediente_antiguo';
  if (!VALID_DOC_TYPES.has(tipo)) {
    res.status(400).json({ error: 'El tipo de documento no es válido.' });
    return;
  }

  const titulo = toNullableText(body.titulo);
  if (!titulo) {
    res.status(400).json({ error: 'Escribe un título para identificar el documento.' });
    return;
  }

  const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl.trim() : '';
  const match = dataUrl.match(
    /^data:(application\/pdf|image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/
  );
  if (!match) {
    res.status(400).json({
      error: 'Formato de archivo no soportado. Usa imágenes JPG, PNG, WebP o documentos PDF.',
    });
    return;
  }

  const mimeType = match[1].toLowerCase();
  const ext = UPLOAD_MIME_TO_EXT[mimeType] ?? '.bin';
  const buffer = Buffer.from(match[2], 'base64');

  if (buffer.length === 0) {
    res.status(400).json({ error: 'El archivo seleccionado está vacío.' });
    return;
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    res.status(413).json({ error: 'El archivo excede el tamaño máximo permitido de 20 MB.' });
    return;
  }

  const fechaDocumento =
    typeof body.fecha_documento === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha_documento.trim())
      ? body.fecha_documento.trim()
      : getLocalTodayIso();

  const ocrText = toNullableText(body.ocr_text);
  const shortCode = crypto.randomBytes(4).toString('hex');
  const storedName = `${tipo}-${fechaDocumento}-${shortCode}${ext}`;
  const relativePath = path.posix.join('patients', String(patientId), 'documents', storedName);
  const fullPath = resolveUploadPathSafe(relativePath);
  if (!fullPath) {
    res.status(400).json({ error: 'Ruta de almacenamiento inválida.' });
    return;
  }

  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, buffer);

  const info = db
    .prepare(
      `INSERT INTO documents (
        patient_id, tipo, titulo, file_path, ocr_text, firmado_digitalmente, fecha_documento
      ) VALUES (?, ?, ?, ?, ?, 0, ?)`
    )
    .run(patientId, tipo, titulo, relativePath, ocrText, fechaDocumento);

  const document = db
    .prepare('SELECT * FROM documents WHERE id = ?')
    .get(info.lastInsertRowid) as DocumentRecord;

  logActivity({
    user: req.user,
    module: 'documents',
    action: 'upload_ocr',
    entityType: 'document',
    entityId: document.id,
    summary: `Digitalizó documento (${tipo}): "${document.titulo}" en expediente #${patientId}`,
  });

  res.status(201).json({ document });
});

/**
 * PUT /api/documents/:documentId
 * Updates document title, type, date, or edited OCR text (automatically re-indexed in FTS5).
 */
router.put('/documents/:documentId', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede editar documentos digitalizados.',
    });
    return;
  }

  const documentId = Number(req.params.documentId);
  if (!Number.isInteger(documentId) || documentId <= 0) {
    res.status(400).json({ error: 'El identificador del documento no es válido.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM documents WHERE id = ?').get(documentId) as
    | DocumentRecord
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró el documento solicitado.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const titulo = toNullableText(body.titulo) ?? existing.titulo;
  const rawTipo = body.tipo as DocumentType | undefined;
  const tipo = rawTipo && VALID_DOC_TYPES.has(rawTipo) ? rawTipo : existing.tipo;
  const fecha_documento =
    typeof body.fecha_documento === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha_documento.trim())
      ? body.fecha_documento.trim()
      : existing.fecha_documento;
  const ocr_text =
    body.ocr_text !== undefined ? toNullableText(body.ocr_text) : existing.ocr_text;

  db.prepare(
    `UPDATE documents
     SET titulo = ?, tipo = ?, fecha_documento = ?, ocr_text = ?
     WHERE id = ?`
  ).run(titulo, tipo, fecha_documento, ocr_text, documentId);

  const updated = db
    .prepare('SELECT * FROM documents WHERE id = ?')
    .get(documentId) as DocumentRecord;
  res.json({ document: updated });
});

/**
 * POST /api/patients/:patientId/documents/consent
 * Generates a digitally signed Informed Consent PDF, stores it in uploads/, and registers it in documents (+ FTS5).
 */
router.post('/patients/:patientId/documents/consent', async (req, res, next) => {
  try {
    const patientId = Number(req.params.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      res.status(400).json({ error: 'El identificador del paciente no es válido.' });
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

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawProcedures = Array.isArray(body.procedimientos_seleccionados)
      ? body.procedimientos_seleccionados
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .map((p) => p.trim())
      : [];
    const masajeDetalle = toNullableText(body.masaje_detalle);
    const otroProcedimientoDetalle = toNullableText(body.otro_procedimiento_detalle);
    const procedimientoExplicit = toNullableText(body.procedimiento);
    const procedimiento =
      procedimientoExplicit ??
      [
        ...rawProcedures,
        masajeDetalle ? `MASAJE: ${masajeDetalle}` : null,
      ]
        .filter(Boolean)
        .join(', ');

    if (!procedimiento) {
      res.status(400).json({
        error: 'Selecciona al menos un procedimiento o escribe el tratamiento que cubre la carta de consentimiento.',
      });
      return;
    }

    const signatureDataUrl =
      typeof body.signatureDataUrl === 'string' ? body.signatureDataUrl.trim() : '';
    const sigMatch = signatureDataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=\r\n]+)$/);
    if (!sigMatch) {
      res.status(400).json({
        error: 'La firma digital del paciente es obligatoria antes de generar el PDF del consentimiento.',
      });
      return;
    }

    const signaturePngBuffer = Buffer.from(sigMatch[1], 'base64');
    if (signaturePngBuffer.length < 100) {
      res.status(400).json({
        error: 'La firma digital del paciente está vacía. Pide al paciente o responsable que firme en el recuadro.',
      });
      return;
    }
    if (signaturePngBuffer.length > MAX_SIGNATURE_BYTES) {
      res.status(413).json({ error: 'La imagen de firma excede el tamaño permitido.' });
      return;
    }

    let professionalSignaturePngBuffer: Buffer | null = null;
    const rawProfSig =
      typeof body.professionalSignatureDataUrl === 'string' &&
      body.professionalSignatureDataUrl.trim()
        ? body.professionalSignatureDataUrl.trim()
        : getSetting('professional_signature_data_url', '').trim();
    if (rawProfSig) {
      const profMatch = rawProfSig.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/);
      if (profMatch) {
        const buf = Buffer.from(profMatch[2], 'base64');
        if (buf.length >= 100 && buf.length <= MAX_SIGNATURE_BYTES) {
          professionalSignaturePngBuffer = buf;
        }
      }
    }

    const fechaDocumento =
      typeof body.fecha_documento === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha_documento.trim())
        ? body.fecha_documento.trim()
        : getLocalTodayIso();
    const fechaInicio =
      typeof body.fecha_inicio === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha_inicio.trim())
        ? body.fecha_inicio.trim()
        : null;
    const fechaFin =
      typeof body.fecha_fin === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha_fin.trim())
        ? body.fecha_fin.trim()
        : null;

    const firmanteTipo = body.firmante_tipo === 'responsable' ? 'responsable' : 'paciente';
    const defaultSignerName =
      firmanteTipo === 'responsable'
        ? patient.responsable_nombre || `${patient.nombres} ${patient.apellidos}`
        : `${patient.nombres} ${patient.apellidos}`;
    const firmanteNombre = toNullableText(body.firmante_nombre) ?? defaultSignerName;
    const firmanteParentesco =
      firmanteTipo === 'responsable'
        ? toNullableText(body.firmante_parentesco) ?? patient.responsable_parentesco
        : null;

    const enfermedad = toNullableText(body.enfermedad);
    const riesgosExplicados =
      toNullableText(body.riesgos_explicados) ??
      'Posible sensibilidad o enrojecimiento local temporal, sangrado mínimo en procedimientos ungueales y necesidad de mantener higiene y calzado adecuado según indicaciones.';
    const autorizaFotos =
      body.autoriza_fotos === true || body.autoriza_fotos === 1 || body.autoriza_fotos === 'true';
    const autorizaPublicidad =
      body.autoriza_publicidad === true ||
      body.autoriza_publicidad === 1 ||
      body.autoriza_publicidad === 'true';
    const referencias = toNullableText(body.referencias);
    const notasAdicionales = toNullableText(body.notas_adicionales);
    const profesionalNombre =
      toNullableText(body.profesional_nombre) ?? req.user?.nombre_completo ?? 'Podóloga Titular';

    const shortCode = crypto.randomBytes(3).toString('hex').toUpperCase();
    const folio = `CI-${fechaDocumento.replace(/-/g, '')}-${patient.id}-${shortCode}`;
    const filename = `consentimiento-${fechaDocumento}-${shortCode}.pdf`;
    const relativePath = path.posix.join(
      'patients',
      String(patient.id),
      'documents',
      filename
    );
    const fullPath = resolveUploadPathSafe(relativePath);
    if (!fullPath) {
      res.status(400).json({ error: 'Ruta de almacenamiento inválida.' });
      return;
    }

    const { searchableText } = await generateConsentPdf({
      outputPath: fullPath,
      folio,
      fechaDocumento,
      fechaInicio,
      fechaFin,
      patient,
      enfermedad,
      procedimientosSeleccionados: rawProcedures,
      otroProcedimientoDetalle,
      masajeDetalle,
      procedimiento,
      riesgosExplicados,
      autorizaFotos,
      autorizaPublicidad,
      firmanteTipo,
      firmanteNombre,
      firmanteParentesco,
      profesionalNombre,
      referencias,
      notasAdicionales,
      signaturePngBuffer,
      professionalSignaturePngBuffer,
    });

    const titulo =
      toNullableText(body.titulo) ??
      `Consentimiento Informado - ${procedimiento.slice(0, 70)}`;

    const info = db
      .prepare(
        `INSERT INTO documents (
          patient_id, tipo, titulo, file_path, ocr_text, firmado_digitalmente,
          autoriza_fotos, autoriza_publicidad, fecha_documento
        ) VALUES (?, 'consentimiento', ?, ?, ?, 1, ?, ?, ?)`
      )
      .run(
        patient.id,
        titulo,
        relativePath,
        searchableText,
        autorizaFotos ? 1 : 0,
        autorizaPublicidad ? 1 : 0,
        fechaDocumento
      );

    const document = db
      .prepare('SELECT * FROM documents WHERE id = ?')
      .get(info.lastInsertRowid) as DocumentRecord;

    logActivity({
      user: req.user,
      module: 'documents',
      action: 'consent_pdf',
      entityType: 'document',
      entityId: document.id,
      summary: `Generó consentimiento firmado ${folio} para ${patient.apellidos}, ${patient.nombres}`,
    });

    res.status(201).json({ document, folio });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/documents/:documentId/file
 * Serves a stored document (PDF or image) safely from userData/uploads.
 */
router.get('/documents/:documentId/file', (req, res) => {
  const documentId = Number(req.params.documentId);
  if (!Number.isInteger(documentId) || documentId <= 0) {
    res.status(400).json({ error: 'El identificador del documento no es válido.' });
    return;
  }

  const db = getDb();
  const docRecord = db.prepare('SELECT * FROM documents WHERE id = ?').get(documentId) as
    | DocumentRecord
    | undefined;
  if (!docRecord) {
    res.status(404).json({ error: 'No se encontró el documento solicitado.' });
    return;
  }

  const fullPath = resolveUploadPathSafe(docRecord.file_path);
  if (!fullPath || !fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'El archivo del documento no se encuentra en el disco.' });
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType =
    ext === '.pdf'
      ? 'application/pdf'
      : ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : 'application/octet-stream';

  const safeDownloadName = path.basename(fullPath).replace(/[^a-zA-Z0-9._-]/g, '_');
  const disposition = req.query.download === '1' ? 'attachment' : 'inline';
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `${disposition}; filename="${safeDownloadName}"`);
  fs.createReadStream(fullPath).pipe(res);
});

/**
 * DELETE /api/documents/:documentId
 * Podóloga-only: deletes a patient document record and removes the file from disk.
 */
router.delete('/documents/:documentId', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga titular puede eliminar documentos y consentimientos del expediente.',
    });
    return;
  }

  const documentId = Number(req.params.documentId);
  if (!Number.isInteger(documentId) || documentId <= 0) {
    res.status(400).json({ error: 'El identificador del documento no es válido.' });
    return;
  }

  const db = getDb();
  const docRecord = db.prepare('SELECT * FROM documents WHERE id = ?').get(documentId) as
    | DocumentRecord
    | undefined;
  if (!docRecord) {
    res.status(404).json({ error: 'No se encontró el documento solicitado.' });
    return;
  }

  db.prepare('DELETE FROM documents WHERE id = ?').run(documentId);
  safeUnlinkUpload(docRecord.file_path);
  logActivity({
    user: req.user,
    module: 'documents',
    action: 'delete',
    entityType: 'document',
    entityId: documentId,
    summary: `Eliminó documento #${documentId}: "${docRecord.titulo}"`,
  });
  res.json({ ok: true });
});

export default router;
