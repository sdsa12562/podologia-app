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
import {
  assertVisitAcceptsPhotos,
  resolveEffectivePhotoConsentStatus,
  validateClinicalImageBuffer,
} from '../mediaValidation';
import {
  generateVisitCompletePdfBuffer,
  type VisitCompletePdfInput,
  type VisitCompletePdfTicketInfo,
  type VisitCompleteRiskAssessmentRow,
} from '../pdf/visitCompletePdf';
import { generateVisitSummaryPdfBuffer } from '../pdf/visitSummaryPdf';
import type {
  DiabeticFootAssessment,
  PatientRecord,
  PhotoComparisonRecord,
  PhotoMoment,
  PodogramaData,
  PodogramaFindingType,
  PodogramaFoot,
  PodogramaMarker,
  PodogramaView,
  TicketItemRecord,
  VisitAmendmentRecord,
  VisitPhotoRecord,
  VisitRecord,
  VisitWithDetails,
} from '../types';

const router = Router();
router.use(requireAuth);

const VALID_PHOTO_MOMENTS = new Set<PhotoMoment>(['antes', 'despues', 'seguimiento']);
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

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

const MAX_PHOTO_BYTES = 12 * 1024 * 1024; // 12 MB per clinical photo

function getLocalTodayIso(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getLocalTimestamp(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hh}:${mm}:${ss}`;
}

function toNullableText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * F11: Keeps patients.es_vip strictly synced with (vip_manual === 1 || isAutoVip === 1),
 * where isAutoVip requires >= 3 completed (non-annulled, non-draft) visits in the current
 * calendar year and at least 1 completed visit within the last 12 months.
 * Voiding a 3rd completed visit immediately drops auto-VIP back to 0 when vip_manual === 0,
 * while preserving manually granted VIP (vip_manual === 1).
 */
function syncPatientAutoVip(db: ReturnType<typeof getDb>, patientId: number): number {
  const now = new Date();
  const currentYear = now.getFullYear();
  const oneYearAgo = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
  const oneYearAgoIso = `${oneYearAgo.getFullYear()}-${String(oneYearAgo.getMonth() + 1).padStart(
    2,
    '0'
  )}-${String(oneYearAgo.getDate()).padStart(2, '0')}`;

  const row = db
    .prepare(
      `SELECT COALESCE(vip_manual, 0) AS vip_manual,
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = patients.id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT COUNT(*) FROM visits v WHERE v.patient_id = patients.id AND ${completedVisitSql('v')} AND v.fecha >= ? AND v.fecha <= ?) AS visits_current_year
       FROM patients WHERE id = ?`
    )
    .get(`${currentYear}-01-01`, `${currentYear}-12-31`, patientId) as
    | { vip_manual: number; last_visit_date: string | null; visits_current_year: number }
    | undefined;
  if (!row) return 0;

  const isActiveWithinYear = Boolean(row.last_visit_date && row.last_visit_date >= oneYearAgoIso);
  const isAutoVip = isActiveWithinYear && Number(row.visits_current_year ?? 0) >= 3 ? 1 : 0;
  const nextEsVip = Number(row.vip_manual) === 1 || isAutoVip === 1 ? 1 : 0;
  db.prepare('UPDATE patients SET es_vip = ? WHERE id = ?').run(nextEsVip, patientId);
  return nextEsVip;
}

/**
 * C03: Ensures every marker saved in podograma_json has a persisted `lesion_id`.
 * If a marker lacks `lesion_id`, inherits the `lesion_id` of an unclaimed existing marker
 * from the patient's prior completed visits within <= 10% spatial distance (same foot/view/zone/type),
 * or mints a fresh persistent `les-<hex>` ID so inserting backdated visits can never shift slots.
 */
function assignPersistentLesionIds(
  db: ReturnType<typeof getDb>,
  patientId: number,
  podograma: PodogramaData,
  excludeVisitId?: number
): PodogramaData {
  if (!podograma.markers || podograma.markers.length === 0) {
    return podograma;
  }

  const needsId = podograma.markers.some((m) => !m.lesion_id || !m.lesion_id.trim());
  if (!needsId) {
    return podograma;
  }

  const priorRows = db
    .prepare(
      `SELECT id, podograma_json FROM visits
       WHERE patient_id = ?
         AND ${COMPLETED_VISIT_CONDITION}
         ${excludeVisitId ? 'AND id != ?' : ''}
       ORDER BY fecha DESC, id DESC`
    )
    .all(...(excludeVisitId ? [patientId, excludeVisitId] : [patientId])) as Array<{
    id: number;
    podograma_json: string | null;
  }>;

  const existingAnchors: Array<{
    lesionId: string;
    foot: PodogramaFoot;
    view: PodogramaView;
    zoneNorm: string;
    type: string;
    x: number;
    y: number;
  }> = [];
  const seenAnchors = new Set<string>();

  for (const row of priorRows) {
    const p = parseStoredPodograma(row.podograma_json);
    for (const m of p.markers) {
      const lid = m.lesion_id?.trim();
      if (!lid || seenAnchors.has(lid)) continue;
      seenAnchors.add(lid);
      existingAnchors.push({
        lesionId: lid,
        foot: m.foot,
        view: m.view,
        zoneNorm: (m.zone || 'Zona marcada').trim().replace(/\s+/g, ' ').toLowerCase(),
        type: m.type,
        x: m.x,
        y: m.y,
      });
    }
  }

  const claimedIds = new Set<string>();
  for (const m of podograma.markers) {
    if (m.lesion_id && m.lesion_id.trim()) {
      claimedIds.add(m.lesion_id.trim());
    }
  }

  const nextMarkers = podograma.markers.map((m) => {
    if (m.lesion_id && m.lesion_id.trim()) {
      return m;
    }
    const zoneNorm = (m.zone || 'Zona marcada').trim().replace(/\s+/g, ' ').toLowerCase();
    let matchedId: string | null = null;
    let bestDist = Infinity;
    for (const anchor of existingAnchors) {
      if (
        anchor.foot === m.foot &&
        anchor.view === m.view &&
        anchor.zoneNorm === zoneNorm &&
        anchor.type === m.type &&
        !claimedIds.has(anchor.lesionId)
      ) {
        const dist = Math.hypot(anchor.x - m.x, anchor.y - m.y);
        if (dist <= 10 && dist < bestDist) {
          bestDist = dist;
          matchedId = anchor.lesionId;
        }
      }
    }
    const assigned = matchedId || `les-${crypto.randomBytes(6).toString('hex')}`;
    claimedIds.add(assigned);
    return { ...m, lesion_id: assigned };
  });

  return { ...podograma, markers: nextMarkers };
}

function normalizePodogramaForDiff(p: PodogramaData): string {
  const markers = (p.markers ?? []).map((m) => ({
    foot: m.foot,
    view: m.view,
    x: m.x,
    y: m.y,
    type: m.type,
    zone: (m.zone || '').trim(),
    note: (m.note || '').trim(),
    lesion_id: (m.lesion_id || '').trim(),
    measurement: m.measurement ?? null,
  }));
  return JSON.stringify({
    markers,
    observaciones: (p.observaciones || '').trim(),
  });
}

function hasMeaningfulClinicalContent(fields: {
  motivo_consulta: string | null;
  diagnostico: string | null;
  procedimientos: string[];
  podograma: PodogramaData;
  notas_evolucion: string | null;
  recomendaciones: string | null;
  referencia_medica: string | null;
  pedigrafia: string | null;
  estudio_biomecanico: string | null;
  pie_diabetico: DiabeticFootAssessment | null;
  glucosa_capilar?: number | null;
  presion_arterial?: string | null;
  dolor_eva?: number | null;
}): boolean {
  return Boolean(
    fields.motivo_consulta ||
      fields.diagnostico ||
      fields.procedimientos.length > 0 ||
      fields.podograma.markers.length > 0 ||
      fields.notas_evolucion ||
      fields.recomendaciones ||
      fields.referencia_medica ||
      fields.pedigrafia ||
      fields.estudio_biomecanico ||
      fields.pie_diabetico ||
      fields.glucosa_capilar != null ||
      fields.presion_arterial ||
      fields.dolor_eva != null
  );
}

function sanitizeProcedures(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed && !seen.has(trimmed.toLowerCase())) {
        seen.add(trimmed.toLowerCase());
        cleaned.push(trimmed);
      }
    }
  }
  return cleaned;
}

function sanitizePodograma(value: unknown): PodogramaData {
  if (!value || typeof value !== 'object') {
    return { markers: [], observaciones: '' };
  }
  const raw = value as Record<string, unknown>;
  const rawMarkers = Array.isArray(raw.markers) ? raw.markers : [];
  const markers: PodogramaMarker[] = [];

  for (const entry of rawMarkers) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const m = entry as Record<string, unknown>;
    const foot = m.foot as PodogramaFoot;
    const view = m.view as PodogramaView;
    const type = m.type as PodogramaFindingType;
    const x = Number(m.x);
    const y = Number(m.y);

    if (
      !VALID_FEET.has(foot) ||
      !VALID_VIEWS.has(view) ||
      (!VALID_FINDING_TYPES.has(type) && !/^custom_[a-z0-9_]{1,48}$/.test(String(type))) ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      continue;
    }

    let measurement: PodogramaMarker['measurement'] | undefined;
    if (m.measurement && typeof m.measurement === 'object') {
      const rawMeas = m.measurement as Record<string, unknown>;
      const parseDim = (v: unknown, max: number): number | null => {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 && n <= max ? Number(n.toFixed(2)) : null;
      };
      const l = parseDim(rawMeas.largo_cm, 50);
      const a = parseDim(rawMeas.ancho_cm, 50);
      const p = parseDim(rawMeas.profundidad_cm, 20);
      if (l !== null || a !== null || p !== null) {
        measurement = { largo_cm: l, ancho_cm: a, profundidad_cm: p };
      }
    }

    const lesionId =
      typeof m.lesion_id === 'string' && m.lesion_id.trim()
        ? m.lesion_id.trim().slice(0, 80)
        : undefined;

    markers.push({
      id: typeof m.id === 'string' && m.id.trim() ? m.id.trim() : crypto.randomUUID(),
      ...(lesionId ? { lesion_id: lesionId } : {}),
      foot,
      view,
      x: Math.max(0, Math.min(100, Number(x.toFixed(1)))),
      y: Math.max(0, Math.min(100, Number(y.toFixed(1)))),
      type,
      zone: typeof m.zone === 'string' && m.zone.trim() ? m.zone.trim() : 'Zona marcada',
      note: typeof m.note === 'string' && m.note.trim() ? m.note.trim() : undefined,
      ...(measurement ? { measurement } : {}),
    });
  }

  const observaciones = typeof raw.observaciones === 'string' ? raw.observaciones.trim() : '';
  return { markers, observaciones };
}

function parseStoredProcedures(jsonStr: string | null): string[] {
  if (!jsonStr) {
    return [];
  }
  try {
    return sanitizeProcedures(JSON.parse(jsonStr));
  } catch {
    return [];
  }
}

export function hasPodogramaUlcer(podograma?: PodogramaData | null): boolean {
  if (!podograma || !Array.isArray(podograma.markers)) return false;
  return podograma.markers.some((m) => m && m.type === 'ulcera');
}

export function enforceDiabeticFootRiskFloor(
  assessment: DiabeticFootAssessment,
  podograma?: PodogramaData | null
): DiabeticFootAssessment {
  const pulsos = assessment.pulsos_pedio_tibial ?? '';
  const sens = assessment.sensibilidad_monofilamento ?? '';
  const piel = assessment.integridad_piel ?? '';
  const hasUlcer = piel === 'lesion_ulcera' || hasPodogramaUlcer(podograma);

  let minRisk: '' | 'moderado' | 'alto' = '';
  if (hasUlcer || pulsos === 'ausentes' || sens === 'ausente') {
    minRisk = 'alto';
  } else if (
    pulsos === 'disminuidos' ||
    sens === 'disminuida' ||
    piel === 'hiperqueratosis_fisuras'
  ) {
    minRisk = 'moderado';
  }

  const rank: Record<string, number> = { '': 0, bajo: 1, moderado: 2, alto: 3 };
  const current = assessment.riesgo_nivel ?? '';
  const effectiveRisk =
    minRisk && (rank[current] ?? 0) < rank[minRisk] ? minRisk : current;

  return {
    ...assessment,
    riesgo_nivel: effectiveRisk as DiabeticFootAssessment['riesgo_nivel'],
  };
}

function sanitizeDiabeticAssessment(
  value: unknown,
  podograma?: PodogramaData | null
): DiabeticFootAssessment | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const pulsos = ['presentes', 'disminuidos', 'ausentes'].includes(String(raw.pulsos_pedio_tibial || ''))
    ? (String(raw.pulsos_pedio_tibial) as DiabeticFootAssessment['pulsos_pedio_tibial'])
    : '';
  const sens = ['conservada', 'disminuida', 'ausente'].includes(String(raw.sensibilidad_monofilamento || ''))
    ? (String(raw.sensibilidad_monofilamento) as DiabeticFootAssessment['sensibilidad_monofilamento'])
    : '';
  const piel = ['integra', 'hiperqueratosis_fisuras', 'lesion_ulcera'].includes(
    String(raw.integridad_piel || '')
  )
    ? (String(raw.integridad_piel) as DiabeticFootAssessment['integridad_piel'])
    : '';
  const calzado = ['adecuado', 'inadecuado', 'requiere_plantilla'].includes(
    String(raw.calzado_adecuado || '')
  )
    ? (String(raw.calzado_adecuado) as DiabeticFootAssessment['calzado_adecuado'])
    : '';
  const riesgo = ['bajo', 'moderado', 'alto'].includes(String(raw.riesgo_nivel || ''))
    ? (String(raw.riesgo_nivel) as DiabeticFootAssessment['riesgo_nivel'])
    : '';
  const disposicion =
    typeof raw.disposicion_clinica === 'string' ? raw.disposicion_clinica.trim() : '';
  const notas = typeof raw.notas === 'string' ? raw.notas.trim() : '';

  if (!pulsos && !sens && !piel && !calzado && !riesgo && !disposicion && !notas) {
    return null;
  }
  return enforceDiabeticFootRiskFloor(
    {
      pulsos_pedio_tibial: pulsos,
      sensibilidad_monofilamento: sens,
      integridad_piel: piel,
      calzado_adecuado: calzado,
      riesgo_nivel: riesgo,
      disposicion_clinica: disposicion || undefined,
      notas: notas || undefined,
    },
    podograma
  );
}

function isIschemicUlcerMissingDisposition(
  pie: DiabeticFootAssessment | null | undefined,
  referenciaMedica: string | null | undefined,
  podograma?: PodogramaData | null
): boolean {
  if (!pie) return false;
  const hasUlcer = pie.integridad_piel === 'lesion_ulcera' || hasPodogramaUlcer(podograma);
  const hasImpairedPulses =
    pie.pulsos_pedio_tibial === 'ausentes' || pie.pulsos_pedio_tibial === 'disminuidos';
  if (!hasUlcer || !hasImpairedPulses) return false;
  const hasRef = Boolean(referenciaMedica && referenciaMedica.trim().length >= 3);
  const hasDisp = Boolean(pie.disposicion_clinica && pie.disposicion_clinica.trim().length >= 3);
  return !hasRef && !hasDisp;
}

function parseStoredDiabeticAssessment(
  jsonStr: string | null | undefined,
  podograma?: PodogramaData | null
): DiabeticFootAssessment | null {
  if (!jsonStr) return null;
  try {
    return sanitizeDiabeticAssessment(JSON.parse(jsonStr), podograma);
  } catch {
    return null;
  }
}

function parseStoredPodograma(jsonStr: string | null): PodogramaData {
  if (!jsonStr) {
    return { markers: [], observaciones: '' };
  }
  try {
    return sanitizePodograma(JSON.parse(jsonStr));
  } catch {
    return { markers: [], observaciones: '' };
  }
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
    console.warn('[visits] Could not remove photo file:', fullPath, err);
  }
}

const VISIT_SELECT_SQL = `
  SELECT v.*,
         u.nombre_completo AS created_by_name,
         u.role AS created_by_role,
         su.nombre_completo AS signed_by_name,
         amu.nombre_completo AS amended_by_name,
         au.nombre_completo AS anulada_by_name
  FROM visits v
  LEFT JOIN users u ON u.id = v.created_by
  LEFT JOIN users su ON su.id = v.signed_by
  LEFT JOIN users amu ON amu.id = v.amended_by
  LEFT JOIN users au ON au.id = v.anulada_by
`;

type JoinedVisitRow = VisitRecord & {
  created_by_name?: string | null;
  created_by_role?: 'podologa' | 'asistente' | null;
  signed_by_name?: string | null;
  amended_by_name?: string | null;
  anulada_by_name?: string | null;
};

function normalizeVisitClinicalState(raw: string | null | undefined): 'firmada' | 'borrador' | 'historica' {
  if (raw === 'borrador') return 'borrador';
  if (raw === 'historica') return 'historica';
  return 'firmada';
}

const HYDRATE_CHUNK_SIZE = 400;

/**
 * P01: Batch-hydrates visit child rows (visit_photos, photo_comparisons, visit_amendments)
 * in constant O(1) SQL queries per chunk instead of 3 queries per visit.
 */
function hydrateVisitsBatch(visitRows: JoinedVisitRow[]): VisitWithDetails[] {
  if (visitRows.length === 0) {
    return [];
  }

  const db = getDb();
  const visitPatientById = new Map<number, number>();
  const visitIds: number[] = [];
  for (const row of visitRows) {
    if (!visitPatientById.has(row.id)) {
      visitPatientById.set(row.id, row.patient_id);
      visitIds.push(row.id);
    }
  }

  const photosByVisitId = new Map<number, VisitPhotoRecord[]>();
  const comparisonsByVisitId = new Map<number, PhotoComparisonRecord[]>();
  const amendmentsByVisitId = new Map<number, VisitAmendmentRecord[]>();

  for (let start = 0; start < visitIds.length; start += HYDRATE_CHUNK_SIZE) {
    const chunk = visitIds.slice(start, start + HYDRATE_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');

    const photoRows = db
      .prepare(
        `SELECT *
         FROM visit_photos
         WHERE visit_id IN (${placeholders})
         ORDER BY
           CASE momento WHEN 'antes' THEN 1 WHEN 'despues' THEN 2 ELSE 3 END ASC,
           id ASC`
      )
      .all(...chunk) as VisitPhotoRecord[];
    for (const p of photoRows) {
      if (visitPatientById.get(p.visit_id) !== p.patient_id) continue;
      const list = photosByVisitId.get(p.visit_id);
      if (list) list.push(p);
      else photosByVisitId.set(p.visit_id, [p]);
    }

    const compRows = db
      .prepare(
        `SELECT *
         FROM photo_comparisons
         WHERE visit_id IN (${placeholders})
         ORDER BY id DESC`
      )
      .all(...chunk) as PhotoComparisonRecord[];
    for (const c of compRows) {
      if (visitPatientById.get(c.visit_id) !== c.patient_id) continue;
      const list = comparisonsByVisitId.get(c.visit_id);
      if (list) list.push(c);
      else comparisonsByVisitId.set(c.visit_id, [c]);
    }

    const amendRows = db
      .prepare(
        `SELECT va.*, u.nombre_completo AS amended_by_name
         FROM visit_amendments va
         LEFT JOIN users u ON u.id = va.amended_by
         WHERE va.visit_id IN (${placeholders})
         ORDER BY va.id DESC`
      )
      .all(...chunk) as VisitAmendmentRecord[];
    for (const a of amendRows) {
      const list = amendmentsByVisitId.get(a.visit_id);
      if (list) list.push(a);
      else amendmentsByVisitId.set(a.visit_id, [a]);
    }
  }

  return visitRows.map((visitRow) => ({
    ...visitRow,
    created_by_name: visitRow.created_by_name ?? null,
    created_by_role: visitRow.created_by_role ?? null,
    signed_by_name: visitRow.signed_by_name ?? null,
    amended_by_name: visitRow.amended_by_name ?? null,
    anulada_by_name: visitRow.anulada_by_name ?? null,
    amendments: amendmentsByVisitId.get(visitRow.id) ?? [],
    estado_clinico: normalizeVisitClinicalState(visitRow.estado_clinico),
    anulada: visitRow.anulada ? 1 : 0,
    procedimientos: parseStoredProcedures(visitRow.procedimientos_json),
    podograma: parseStoredPodograma(visitRow.podograma_json),
    pie_diabetico: parseStoredDiabeticAssessment(visitRow.pie_diabetico_json),
    photos: photosByVisitId.get(visitRow.id) ?? [],
    comparisons: comparisonsByVisitId.get(visitRow.id) ?? [],
  }));
}

function hydrateVisit(visitRow: JoinedVisitRow): VisitWithDetails {
  return hydrateVisitsBatch([visitRow])[0];
}

function getVisitById(visitId: number): VisitWithDetails | null {
  const db = getDb();
  const row = db
    .prepare(`${VISIT_SELECT_SQL} WHERE v.id = ?`)
    .get(visitId) as JoinedVisitRow | undefined;

  if (!row) {
    return null;
  }
  return hydrateVisit(row);
}

/**
 * GET /api/patients/:patientId/visits
 * Lists clinical consultations for a patient, newest first.
 * Excludes NOM-004 soft-voided consultations unless `?include_voided=1` is passed.
 */
router.get('/patients/:patientId/visits', (req, res) => {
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

  const includeVoided = req.query.include_voided === '1' || req.query.include_voided === 'true';
  const rows = db
    .prepare(
      `${VISIT_SELECT_SQL}
       WHERE v.patient_id = ?
         ${includeVoided ? '' : 'AND COALESCE(v.anulada, 0) = 0'}
       ORDER BY v.fecha DESC, v.id DESC`
    )
    .all(patientId) as JoinedVisitRow[];

  const visits = hydrateVisitsBatch(rows);
  res.json({ visits });
});

/**
 * POST /api/patients/:patientId/visits
 * Creates a new clinical consultation and increments patient.consultas_completadas.
 */
router.post('/patients/:patientId/visits', (req, res) => {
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
  const fecha =
    typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
      ? body.fecha.trim()
      : getLocalTodayIso();

  const motivo_consulta = toNullableText(body.motivo_consulta);
  const diagnostico = toNullableText(body.diagnostico);
  const procedimientos = sanitizeProcedures(body.procedimientos);
  const sanitizedPodograma = sanitizePodograma(body.podograma);
  const podograma = assignPersistentLesionIds(db, patientId, sanitizedPodograma);
  const notas_evolucion = toNullableText(body.notas_evolucion);
  const resena_paciente = toNullableText(body.resena_paciente);
  const recomendaciones = toNullableText(body.recomendaciones);
  const referencia_medica = toNullableText(body.referencia_medica);
  const pedigrafia = toNullableText(body.pedigrafia);
  const estudio_biomecanico = toNullableText(body.estudio_biomecanico);
  const pie_diabetico = sanitizeDiabeticAssessment(body.pie_diabetico, podograma);
  const pie_diabetico_json = pie_diabetico ? JSON.stringify(pie_diabetico) : null;
  const parseOptPosNum = (v: unknown, max: number): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
  };
  const glucosa_capilar = parseOptPosNum(body.glucosa_capilar, 999);
  const presion_arterial = toNullableText(body.presion_arterial);
  const dolorRaw = parseOptPosNum(body.dolor_eva, 10);
  const dolor_eva = dolorRaw !== null ? Math.round(dolorRaw) : null;
  const lesion_largo_cm = parseOptPosNum(body.lesion_largo_cm, 50);
  const lesion_ancho_cm = parseOptPosNum(body.lesion_ancho_cm, 50);
  const lesion_profundidad_cm = parseOptPosNum(body.lesion_profundidad_cm, 20);

  let appointment_id: number | null = null;
  if (body.appointment_id !== null && body.appointment_id !== undefined && body.appointment_id !== '') {
    const parsedApptId = Number(body.appointment_id);
    if (!Number.isInteger(parsedApptId) || parsedApptId <= 0) {
      res.status(400).json({ error: 'El identificador de la cita no es válido.' });
      return;
    }
    const apptRow = db
      .prepare('SELECT id, patient_id FROM appointments WHERE id = ?')
      .get(parsedApptId) as { id: number; patient_id: number | null } | undefined;
    if (!apptRow || (apptRow.patient_id !== null && apptRow.patient_id !== patientId)) {
      res.status(400).json({
        error: 'La cita seleccionada pertenece a otro paciente o no existe.',
      });
      return;
    }
    appointment_id = parsedApptId;
  }

  if (
    !motivo_consulta &&
    !diagnostico &&
    procedimientos.length === 0 &&
    podograma.markers.length === 0 &&
    !notas_evolucion &&
    !pedigrafia &&
    !estudio_biomecanico &&
    !pie_diabetico
  ) {
    res.status(400).json({
      error:
        'Registra al menos un motivo de consulta, diagnóstico, procedimiento, pedigrafía, estudio biomecánico, evaluación de pie diabético, marca en el podograma o nota de evolución.',
    });
    return;
  }

  const createdBy = req.user?.id ?? null;
  const createdAt = getLocalTimestamp();
  const isPodologa = req.user?.role === 'podologa';

  // Urgent clinical safety check: when signing immediately as podóloga with suspected ischemic ulcer
  // (from either Pie Diabético assessment OR Mapa Podal 'ulcera' marker + impaired pulses),
  // require either referencia_medica OR explicit pie_diabetico.disposicion_clinica.
  if (isPodologa && isIschemicUlcerMissingDisposition(pie_diabetico, referencia_medica, podograma)) {
    res.status(400).json({
      error:
        'Alerta clínica urgente (posible isquemia + úlcera): antes de firmar la consulta debes documentar la Referencia Médica o la Disposición Clínica en la sección de Pie Diabético.',
    });
    return;
  }

  let consentDocumentId: number | null = null;
  if (
    body.consent_document_id !== null &&
    body.consent_document_id !== undefined &&
    body.consent_document_id !== ''
  ) {
    const parsedConsentId = Number(body.consent_document_id);
    if (!Number.isInteger(parsedConsentId) || parsedConsentId <= 0) {
      res.status(400).json({ error: 'El identificador de la carta de consentimiento no es válido.' });
      return;
    }
    const consentDoc = db
      .prepare(
        "SELECT id FROM documents WHERE id = ? AND patient_id = ? AND tipo = 'consentimiento' LIMIT 1"
      )
      .get(parsedConsentId, patientId) as { id: number } | undefined;
    if (!consentDoc) {
      res.status(400).json({
        error: 'La carta de consentimiento seleccionada no pertenece a este paciente o no existe.',
      });
      return;
    }
    consentDocumentId = parsedConsentId;
  }

  // v1.6.17 #3: Deterministic SHA-256 hash over the normalized clinical payload so a retry with
  // identical data replays cleanly (200), while a retry carrying edits after a dropped response
  // returns 409 idempotency_conflict + existing_visit instead of silently discarding edits!
  const canonicalPodogramaForHash = {
    observaciones: sanitizedPodograma.observaciones ?? '',
    markers: sanitizedPodograma.markers
      .map((m) => ({
        foot: m.foot,
        view: m.view,
        type: m.type,
        zone: m.zone,
        x: m.x,
        y: m.y,
        note: m.note ?? '',
        measurement: m.measurement ?? null,
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  };
  const idempotencyHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        patient_id: patientId,
        appointment_id,
        fecha,
        motivo_consulta,
        diagnostico,
        pedigrafia,
        estudio_biomecanico,
        pie_diabetico,
        procedimientos,
        podograma: canonicalPodogramaForHash,
        notas_evolucion,
        resena_paciente,
        recomendaciones,
        referencia_medica,
        glucosa_capilar,
        presion_arterial,
        dolor_eva,
        lesion_largo_cm,
        lesion_ancho_cm,
        lesion_profundidad_cm,
        consent_document_id: consentDocumentId,
        actor_role: req.user?.role ?? null,
      })
    )
    .digest('hex');

  let idempotencyKey: string | null = null;
  if (typeof body.idempotency_key === 'string' && body.idempotency_key.trim()) {
    idempotencyKey = body.idempotency_key.trim().slice(0, 128);
    const existingByKey = db
      .prepare('SELECT id, patient_id, idempotency_hash FROM visits WHERE idempotency_key = ? LIMIT 1')
      .get(idempotencyKey) as
      | { id: number; patient_id: number; idempotency_hash: string | null }
      | undefined;
    if (existingByKey) {
      if (existingByKey.patient_id !== patientId) {
        res.status(409).json({
          error: 'La clave de idempotencia de esta consulta ya fue utilizada en otro expediente.',
        });
        return;
      }
      const replayVisit = getVisitById(existingByKey.id);
      if (existingByKey.idempotency_hash && existingByKey.idempotency_hash !== idempotencyHash) {
        res.status(409).json({
          error:
            'Esta consulta ya se había guardado antes de la interrupción, pero detectamos correcciones nuevas en tu borrador. Agrega el motivo de enmienda y guarda para registrar la corrección sin perder tus cambios.',
          idempotency_conflict: true,
          existing_visit: replayVisit,
        });
        return;
      }
      const replayCounts = db
        .prepare('SELECT consultas_completadas FROM patients WHERE id = ?')
        .get(patientId) as { consultas_completadas: number };
      res.status(200).json({
        visit: replayVisit,
        consultas_completadas: replayCounts.consultas_completadas,
        idempotent_replay: true,
      });
      return;
    }
  }

  const fotoConsentStatus = resolveEffectivePhotoConsentStatus(db, patientId, consentDocumentId);

  const estadoClinico: 'firmada' | 'borrador' = isPodologa ? 'firmada' : 'borrador';
  const signedBy = isPodologa ? createdBy : null;
  const signedAt = isPodologa ? createdAt : null;
  const referralIssuanceId = referencia_medica ? crypto.randomUUID() : null;

  const createTx = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO visits (
          patient_id, appointment_id, fecha, motivo_consulta, diagnostico,
          procedimientos_json, podograma_json,
          notas_evolucion, resena_paciente, recomendaciones, referencia_medica,
          referral_issuance_id, idempotency_key, idempotency_hash, consent_document_id, foto_consent_status,
          pedigrafia, estudio_biomecanico, pie_diabetico_json,
          glucosa_capilar, presion_arterial, dolor_eva,
          lesion_largo_cm, lesion_ancho_cm, lesion_profundidad_cm,
          created_by, created_at, estado_clinico, signed_by, signed_at
        ) VALUES (
          @patient_id, @appointment_id, @fecha, @motivo_consulta, @diagnostico,
          @procedimientos_json, @podograma_json,
          @notas_evolucion, @resena_paciente, @recomendaciones, @referencia_medica,
          @referral_issuance_id, @idempotency_key, @idempotency_hash, @consent_document_id, @foto_consent_status,
          @pedigrafia, @estudio_biomecanico, @pie_diabetico_json,
          @glucosa_capilar, @presion_arterial, @dolor_eva,
          @lesion_largo_cm, @lesion_ancho_cm, @lesion_profundidad_cm,
          @created_by, @created_at, @estado_clinico, @signed_by, @signed_at
        )`
      )
      .run({
        patient_id: patientId,
        appointment_id,
        fecha,
        motivo_consulta,
        diagnostico,
        procedimientos_json: JSON.stringify(procedimientos),
        podograma_json: JSON.stringify(podograma),
        notas_evolucion,
        resena_paciente,
        recomendaciones,
        referencia_medica,
        referral_issuance_id: referralIssuanceId,
        idempotency_key: idempotencyKey,
        idempotency_hash: idempotencyHash,
        consent_document_id: consentDocumentId,
        foto_consent_status: fotoConsentStatus,
        pedigrafia,
        estudio_biomecanico,
        pie_diabetico_json,
        glucosa_capilar,
        presion_arterial,
        dolor_eva,
        lesion_largo_cm,
        lesion_ancho_cm,
        lesion_profundidad_cm,
        created_by: createdBy,
        created_at: createdAt,
        estado_clinico: estadoClinico,
        signed_by: signedBy,
        signed_at: signedAt,
      });

    // Only signed/completed consultations trigger consultas_completadas++, Auto-VIP, and appointment 'asistio'.
    // Unsigned assistant drafts ('borrador') wait until podologa signs them via POST /visits/:visitId/sign.
    if (estadoClinico === 'firmada') {
      db.prepare(
        'UPDATE patients SET consultas_completadas = COALESCE(consultas_completadas, 0) + 1 WHERE id = ?'
      ).run(patientId);

      // F11: Sync Auto-VIP cleanly (preserves vip_manual = 1, updates calculated auto-VIP)
      syncPatientAutoVip(db, patientId);

      if (appointment_id !== null) {
        db.prepare(
          "UPDATE appointments SET estado = 'asistio', patient_id = COALESCE(patient_id, ?) WHERE id = ? AND (patient_id IS NULL OR patient_id = ?)"
        ).run(patientId, appointment_id, patientId);
      }
    }

    return Number(info.lastInsertRowid);
  });

  let newVisitId: number;
  try {
    newVisitId = createTx();
  } catch (txErr) {
    if (idempotencyKey) {
      const raceRow = db
        .prepare('SELECT id, patient_id, idempotency_hash FROM visits WHERE idempotency_key = ? LIMIT 1')
        .get(idempotencyKey) as
        | { id: number; patient_id: number; idempotency_hash: string | null }
        | undefined;
      if (raceRow) {
        if (raceRow.patient_id !== patientId) {
          res.status(409).json({
            error: 'La clave de idempotencia de esta consulta ya fue utilizada en otro expediente.',
          });
          return;
        }
        const replayVisit = getVisitById(raceRow.id);
        if (raceRow.idempotency_hash && raceRow.idempotency_hash !== idempotencyHash) {
          res.status(409).json({
            error:
              'Esta consulta ya se había guardado antes de la interrupción, pero detectamos correcciones nuevas en tu borrador. Agrega el motivo de enmienda y guarda para registrar la corrección sin perder tus cambios.',
            idempotency_conflict: true,
            existing_visit: replayVisit,
          });
          return;
        }
        const replayCounts = db
          .prepare('SELECT consultas_completadas FROM patients WHERE id = ?')
          .get(patientId) as { consultas_completadas: number };
        res.status(200).json({
          visit: replayVisit,
          consultas_completadas: replayCounts.consultas_completadas,
          idempotent_replay: true,
        });
        return;
      }
    }
    throw txErr;
  }
  const visit = getVisitById(newVisitId);
  const updatedCounts = db
    .prepare('SELECT consultas_completadas, apellidos, nombres FROM patients WHERE id = ?')
    .get(patientId) as { consultas_completadas: number; apellidos: string; nombres: string };

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'create',
    entityType: 'visit',
    entityId: newVisitId,
    summary: `Registró consulta #${newVisitId} para ${updatedCounts.apellidos}, ${updatedCounts.nombres} (${fecha})`,
    details: { patient_id: patientId, procedimientos_count: procedimientos.length, markers_count: podograma.markers.length },
  });

  res.status(201).json({
    visit,
    consultas_completadas: updatedCounts.consultas_completadas,
  });
});

/**
 * PUT /api/visits/:visitId
 * Updates an existing clinical consultation.
 */
router.put('/visits/:visitId', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede editar consultas clínicas.',
    });
    return;
  }

  const visitId = Number(req.params.visitId);
  if (!Number.isInteger(visitId) || visitId <= 0) {
    res.status(400).json({ error: 'El identificador de la consulta no es válido.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM visits WHERE id = ?')
    .get(visitId) as VisitRecord | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la consulta clínica solicitada.' });
    return;
  }
  if (existing.anulada === 1) {
    res.status(400).json({ error: 'No se puede editar una consulta que ya fue anulada.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const existingState = normalizeVisitClinicalState(existing.estado_clinico);
  const requiresAmendment = existingState !== 'borrador';
  const rawMotivo =
    typeof body.enmienda_motivo === 'string'
      ? body.enmienda_motivo
      : typeof body.motivo_enmienda === 'string'
        ? body.motivo_enmienda
        : '';
  const enmiendaMotivo = rawMotivo.trim();

  if (requiresAmendment && enmiendaMotivo.length < 3) {
    res.status(400).json({
      error:
        'Por cumplimiento NOM-004, modificar una consulta firmada o histórica requiere indicar el motivo de enmienda (mínimo 3 caracteres).',
    });
    return;
  }

  // C01: Preserve omitted clinical fields on partial PUT updates — only overwrite properties explicitly present in body!
  const fecha =
    hasOwn(body, 'fecha') && typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
      ? body.fecha.trim()
      : existing.fecha;

  const motivo_consulta = hasOwn(body, 'motivo_consulta')
    ? toNullableText(body.motivo_consulta)
    : existing.motivo_consulta;
  const diagnostico = hasOwn(body, 'diagnostico')
    ? toNullableText(body.diagnostico)
    : existing.diagnostico;
  const procedimientos = hasOwn(body, 'procedimientos')
    ? sanitizeProcedures(body.procedimientos)
    : parseStoredProcedures(existing.procedimientos_json);
  const podograma = hasOwn(body, 'podograma')
    ? assignPersistentLesionIds(db, existing.patient_id, sanitizePodograma(body.podograma), visitId)
    : parseStoredPodograma(existing.podograma_json);
  const notas_evolucion = hasOwn(body, 'notas_evolucion')
    ? toNullableText(body.notas_evolucion)
    : existing.notas_evolucion;
  const resena_paciente = hasOwn(body, 'resena_paciente')
    ? toNullableText(body.resena_paciente)
    : existing.resena_paciente;
  const recomendaciones = hasOwn(body, 'recomendaciones')
    ? toNullableText(body.recomendaciones)
    : existing.recomendaciones;
  const referencia_medica = hasOwn(body, 'referencia_medica')
    ? toNullableText(body.referencia_medica)
    : existing.referencia_medica;
  const pedigrafia = hasOwn(body, 'pedigrafia')
    ? toNullableText(body.pedigrafia)
    : existing.pedigrafia ?? null;
  const estudio_biomecanico = hasOwn(body, 'estudio_biomecanico')
    ? toNullableText(body.estudio_biomecanico)
    : existing.estudio_biomecanico ?? null;
  const pie_diabetico = hasOwn(body, 'pie_diabetico')
    ? sanitizeDiabeticAssessment(body.pie_diabetico, podograma)
    : parseStoredDiabeticAssessment(existing.pie_diabetico_json, podograma);
  const pie_diabetico_json = pie_diabetico ? JSON.stringify(pie_diabetico) : null;

  if (requiresAmendment && isIschemicUlcerMissingDisposition(pie_diabetico, referencia_medica, podograma)) {
    res.status(400).json({
      error:
        'Alerta clínica urgente (posible isquemia + úlcera): debes documentar la Referencia Médica o la Disposición Clínica en la sección de Pie Diabético.',
    });
    return;
  }

  const parseOptPosNum = (v: unknown, max: number): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
  };
  const glucosa_capilar = hasOwn(body, 'glucosa_capilar')
    ? parseOptPosNum(body.glucosa_capilar, 999)
    : existing.glucosa_capilar ?? null;
  const presion_arterial = hasOwn(body, 'presion_arterial')
    ? toNullableText(body.presion_arterial)
    : existing.presion_arterial ?? null;
  const dolor_eva = hasOwn(body, 'dolor_eva')
    ? (() => {
        const d = parseOptPosNum(body.dolor_eva, 10);
        return d !== null ? Math.round(d) : null;
      })()
    : existing.dolor_eva ?? null;
  const lesion_largo_cm = hasOwn(body, 'lesion_largo_cm')
    ? parseOptPosNum(body.lesion_largo_cm, 50)
    : existing.lesion_largo_cm ?? null;
  const lesion_ancho_cm = hasOwn(body, 'lesion_ancho_cm')
    ? parseOptPosNum(body.lesion_ancho_cm, 50)
    : existing.lesion_ancho_cm ?? null;
  const lesion_profundidad_cm = hasOwn(body, 'lesion_profundidad_cm')
    ? parseOptPosNum(body.lesion_profundidad_cm, 20)
    : existing.lesion_profundidad_cm ?? null;

  let nextAppointmentId: number | null = existing.appointment_id ?? null;
  if (hasOwn(body, 'appointment_id')) {
    if (body.appointment_id === null || body.appointment_id === undefined || body.appointment_id === '') {
      nextAppointmentId = null;
    } else {
      const parsedApptId = Number(body.appointment_id);
      if (!Number.isInteger(parsedApptId) || parsedApptId <= 0) {
        res.status(400).json({ error: 'El identificador de la cita no es válido.' });
        return;
      }
      const apptRow = db
        .prepare('SELECT id, patient_id FROM appointments WHERE id = ?')
        .get(parsedApptId) as { id: number; patient_id: number | null } | undefined;
      if (!apptRow || (apptRow.patient_id !== null && apptRow.patient_id !== existing.patient_id)) {
        res.status(400).json({ error: 'La cita seleccionada pertenece a otro paciente o no existe.' });
        return;
      }
      nextAppointmentId = parsedApptId;
    }
  }

  const amendedAt = requiresAmendment ? getLocalTimestamp() : existing.amended_at ?? null;
  const amendedBy = requiresAmendment ? req.user.id : existing.amended_by ?? null;
  const appointmentReconciledDetails: { reverted_appointment_id?: number; marked_asistio_id?: number } = {};

  // C06: Track unique referral issuance identity so amending A -> B -> A or explicitly re-issuing
  // starts a fresh 'pendiente' referral cycle without colliding with closed historical outcomes.
  const prevRefHash = computeReferralTextHash(existing.referencia_medica);
  const nextRefHash = computeReferralTextHash(referencia_medica);
  const nextReferralIssuanceId = !referencia_medica
    ? null
    : body.reissue_referral === true || nextRefHash !== prevRefHash
      ? crypto.randomUUID()
      : existing.referral_issuance_id || crypto.randomUUID();

  const updateTx = db.transaction(() => {
    if (requiresAmendment) {
      db.prepare(
        `INSERT INTO visit_amendments (visit_id, amended_by, amended_at, motivo, previous_snapshot_json)
         VALUES (?, ?, ?, ?, ?)`
      ).run(visitId, req.user?.id ?? null, amendedAt, enmiendaMotivo, JSON.stringify(existing));
    }

    db.prepare(
      `UPDATE visits SET
        appointment_id = @appointment_id,
        fecha = @fecha,
        motivo_consulta = @motivo_consulta,
        diagnostico = @diagnostico,
        procedimientos_json = @procedimientos_json,
        podograma_json = @podograma_json,
        notas_evolucion = @notas_evolucion,
        resena_paciente = @resena_paciente,
        recomendaciones = @recomendaciones,
        referencia_medica = @referencia_medica,
        referral_issuance_id = @referral_issuance_id,
        pedigrafia = @pedigrafia,
        estudio_biomecanico = @estudio_biomecanico,
        pie_diabetico_json = @pie_diabetico_json,
        glucosa_capilar = @glucosa_capilar,
        presion_arterial = @presion_arterial,
        dolor_eva = @dolor_eva,
        lesion_largo_cm = @lesion_largo_cm,
        lesion_ancho_cm = @lesion_ancho_cm,
        lesion_profundidad_cm = @lesion_profundidad_cm,
        amended_at = @amended_at,
        amended_by = @amended_by,
        clinical_revision = COALESCE(clinical_revision, 1) + 1
       WHERE id = @id`
    ).run({
      id: visitId,
      appointment_id: nextAppointmentId,
      fecha,
      motivo_consulta,
      diagnostico,
      procedimientos_json: JSON.stringify(procedimientos),
      podograma_json: JSON.stringify(podograma),
      notas_evolucion,
      resena_paciente,
      recomendaciones,
      referencia_medica,
      referral_issuance_id: nextReferralIssuanceId,
      pedigrafia,
      estudio_biomecanico,
      pie_diabetico_json,
      glucosa_capilar,
      presion_arterial,
      dolor_eva,
      lesion_largo_cm,
      lesion_ancho_cm,
      lesion_profundidad_cm,
      amended_at: amendedAt,
      amended_by: amendedBy,
    });

    // C14: Reconcile appointment attendance when appointment_id changes on a completed (non-voided) visit
    if (requiresAmendment && nextAppointmentId !== (existing.appointment_id ?? null)) {
      if (existing.appointment_id !== null && existing.appointment_id !== undefined) {
        const otherRef = db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM visits
             WHERE appointment_id = ? AND id != ? AND ${COMPLETED_VISIT_CONDITION}`
          )
          .get(existing.appointment_id, visitId) as { cnt: number };
        if (otherRef.cnt === 0) {
          const info = db
            .prepare("UPDATE appointments SET estado = 'programada' WHERE id = ? AND estado = 'asistio'")
            .run(existing.appointment_id);
          if (info.changes > 0) {
            appointmentReconciledDetails.reverted_appointment_id = existing.appointment_id;
          }
        }
      }
      if (nextAppointmentId !== null) {
        db.prepare(
          "UPDATE appointments SET estado = 'asistio', patient_id = COALESCE(patient_id, ?) WHERE id = ? AND (patient_id IS NULL OR patient_id = ?)"
        ).run(existing.patient_id, nextAppointmentId, existing.patient_id);
        appointmentReconciledDetails.marked_asistio_id = nextAppointmentId;
      }
    }

    // F11: Recompute auto-VIP if consultation date changed on a completed visit
    if (normalizeVisitClinicalState(existing.estado_clinico) !== 'borrador' && fecha !== existing.fecha) {
      syncPatientAutoVip(db, existing.patient_id);
    }
  });

  updateTx();

  logActivity({
    user: req.user,
    module: 'visits',
    action: requiresAmendment ? 'amend' : 'update',
    entityType: 'visit',
    entityId: visitId,
    summary: requiresAmendment
      ? `Enmendó consulta firmada #${visitId} (${fecha}) — Motivo: ${enmiendaMotivo}`
      : `Editó borrador de consulta #${visitId} (${fecha})`,
    details:
      requiresAmendment || Object.keys(appointmentReconciledDetails).length > 0
        ? {
            ...(requiresAmendment ? { motivo: enmiendaMotivo } : {}),
            ...appointmentReconciledDetails,
          }
        : undefined,
  });

  res.json({ visit: getVisitById(visitId) });
});

/**
 * C01 + C14: Dedicated endpoint to unlink or relink `appointment_id` on a consultation
 * without modifying any clinical fields.
 */
router.patch('/visits/:visitId/appointment', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede vincular o desvincular citas en una consulta.',
    });
    return;
  }

  const visitId = Number(req.params.visitId);
  if (!Number.isInteger(visitId) || visitId <= 0) {
    res.status(400).json({ error: 'El identificador de la consulta no es válido.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM visits WHERE id = ?').get(visitId) as
    | VisitRecord
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la consulta clínica solicitada.' });
    return;
  }
  if (existing.anulada === 1) {
    res.status(400).json({ error: 'No se puede modificar la cita de una consulta anulada.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!hasOwn(body, 'appointment_id')) {
    res.status(400).json({ error: 'Debes indicar appointment_id (número o null).' });
    return;
  }

  let nextAppointmentId: number | null = null;
  if (body.appointment_id !== null && body.appointment_id !== undefined && body.appointment_id !== '') {
    const parsedApptId = Number(body.appointment_id);
    if (!Number.isInteger(parsedApptId) || parsedApptId <= 0) {
      res.status(400).json({ error: 'El identificador de la cita no es válido.' });
      return;
    }
    const apptRow = db
      .prepare('SELECT id, patient_id FROM appointments WHERE id = ?')
      .get(parsedApptId) as { id: number; patient_id: number | null } | undefined;
    if (!apptRow || (apptRow.patient_id !== null && apptRow.patient_id !== existing.patient_id)) {
      res.status(400).json({ error: 'La cita seleccionada pertenece a otro paciente o no existe.' });
      return;
    }
    nextAppointmentId = parsedApptId;
  }

  const isCompleted = normalizeVisitClinicalState(existing.estado_clinico) !== 'borrador';
  const reconciled: { reverted_appointment_id?: number; marked_asistio_id?: number } = {};

  const tx = db.transaction(() => {
    db.prepare(
      'UPDATE visits SET appointment_id = ?, clinical_revision = COALESCE(clinical_revision, 1) + 1 WHERE id = ?'
    ).run(nextAppointmentId, visitId);

    if (isCompleted && nextAppointmentId !== (existing.appointment_id ?? null)) {
      if (existing.appointment_id !== null && existing.appointment_id !== undefined) {
        const otherRef = db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM visits
             WHERE appointment_id = ? AND id != ? AND ${COMPLETED_VISIT_CONDITION}`
          )
          .get(existing.appointment_id, visitId) as { cnt: number };
        if (otherRef.cnt === 0) {
          const info = db
            .prepare("UPDATE appointments SET estado = 'programada' WHERE id = ? AND estado = 'asistio'")
            .run(existing.appointment_id);
          if (info.changes > 0) reconciled.reverted_appointment_id = existing.appointment_id;
        }
      }
      if (nextAppointmentId !== null) {
        db.prepare(
          "UPDATE appointments SET estado = 'asistio', patient_id = COALESCE(patient_id, ?) WHERE id = ? AND (patient_id IS NULL OR patient_id = ?)"
        ).run(existing.patient_id, nextAppointmentId, existing.patient_id);
        reconciled.marked_asistio_id = nextAppointmentId;
      }
    }
  });
  tx();

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'update_appointment_link',
    entityType: 'visit',
    entityId: visitId,
    summary: nextAppointmentId
      ? `Vinculó consulta #${visitId} a cita #${nextAppointmentId}`
      : `Desvinculó la cita de la consulta #${visitId}`,
    details: {
      previous_appointment_id: existing.appointment_id ?? null,
      next_appointment_id: nextAppointmentId,
      ...reconciled,
    },
  });

  res.json({ visit: getVisitById(visitId) });
});

/**
 * POST /api/visits/:visitId/sign
 * Podóloga-only: validates & signs the EXACT saved draft ('borrador') revision.
 * - Enforces `expected_revision` when provided (C02)
 * - Never lets `/sign` silently overwrite or erase stored podograma markers (C02)
 * - Rejects completely empty drafts without meaningful clinical content (C01)
 * - Still allows additive `referencia_medica` or `disposicion_clinica` to satisfy urgent ischemic-ulcer guard.
 */
router.post('/visits/:visitId/sign', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga titular puede firmar y validar consultas clínicas.',
    });
    return;
  }

  const visitId = Number(req.params.visitId);
  if (!Number.isInteger(visitId) || visitId <= 0) {
    res.status(400).json({ error: 'El identificador de la consulta no es válido.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM visits WHERE id = ?').get(visitId) as
    | VisitRecord
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la consulta clínica solicitada.' });
    return;
  }
  if (existing.anulada === 1) {
    res.status(400).json({ error: 'No se puede firmar una consulta anulada.' });
    return;
  }
  if (normalizeVisitClinicalState(existing.estado_clinico) !== 'borrador') {
    res.status(409).json({
      error:
        'Esta consulta ya fue firmada o es histórica y no puede volver a firmarse. Para modificarla, usa la edición formal con motivo de enmienda (PUT /api/visits/:visitId con enmienda_motivo).',
    });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const currentRevision = Number(existing.clinical_revision ?? 1);

  // C02: Mandatory optimistic concurrency check on clinical_revision
  if (
    body.expected_revision === undefined ||
    body.expected_revision === null ||
    body.expected_revision === ''
  ) {
    res.status(400).json({
      error:
        'Debes indicar expected_revision (número entero) para firmar la revisión exacta revisada del borrador.',
      current_revision: currentRevision,
    });
    return;
  }
  const expectedRev = Number(body.expected_revision);
  if (!Number.isInteger(expectedRev) || expectedRev < 1) {
    res.status(400).json({
      error: 'El parámetro expected_revision debe ser un número entero positivo.',
      current_revision: currentRevision,
    });
    return;
  }
  if (expectedRev !== currentRevision) {
    res.status(409).json({
      error:
        'Este borrador fue modificado en otra ventana o pestaña antes de firmar. Recarga la consulta para revisar los datos guardados.',
      current_revision: currentRevision,
    });
    return;
  }

  const storedPodograma = parseStoredPodograma(existing.podograma_json);

  // C02: Never let /sign overwrite or erase stored podograma findings!
  if (hasOwn(body, 'podograma') && body.podograma !== undefined) {
    const incomingPodograma = sanitizePodograma(body.podograma);
    if (normalizePodogramaForDiff(incomingPodograma) !== normalizePodogramaForDiff(storedPodograma)) {
      res.status(409).json({
        error:
          'No se permite sobrescribir ni borrar hallazgos del Mapa Podal al firmar. Guarda y revisa primero los cambios en el borrador (PUT /api/visits/:visitId).',
      });
      return;
    }
  }

  const storedPieRaw = parseStoredDiabeticAssessment(existing.pie_diabetico_json);
  let pieObj = parseStoredDiabeticAssessment(existing.pie_diabetico_json, storedPodograma);
  let nextRef = existing.referencia_medica;
  let updatedClinicalFields = Boolean(
    pieObj && storedPieRaw && pieObj.riesgo_nivel !== storedPieRaw.riesgo_nivel
  );

  if (typeof body.referencia_medica === 'string' && body.referencia_medica.trim()) {
    nextRef = body.referencia_medica.trim();
    updatedClinicalFields = true;
  }
  if (typeof body.disposicion_clinica === 'string' && body.disposicion_clinica.trim() && pieObj) {
    pieObj = enforceDiabeticFootRiskFloor(
      { ...pieObj, disposicion_clinica: body.disposicion_clinica.trim() },
      storedPodograma
    );
    updatedClinicalFields = true;
  }

  // C01: Reject completely empty drafts lacking minimal clinical content
  if (
    !hasMeaningfulClinicalContent({
      motivo_consulta: existing.motivo_consulta,
      diagnostico: existing.diagnostico,
      procedimientos: parseStoredProcedures(existing.procedimientos_json),
      podograma: storedPodograma,
      notas_evolucion: existing.notas_evolucion,
      recomendaciones: existing.recomendaciones,
      referencia_medica: nextRef,
      pedigrafia: existing.pedigrafia ?? null,
      estudio_biomecanico: existing.estudio_biomecanico ?? null,
      pie_diabetico: pieObj,
      glucosa_capilar: existing.glucosa_capilar ?? null,
      presion_arterial: existing.presion_arterial ?? null,
      dolor_eva: existing.dolor_eva ?? null,
    })
  ) {
    res.status(400).json({
      error:
        'No se puede firmar un borrador vacío. Registra al menos motivo de consulta, diagnóstico, procedimientos, hallazgos en Mapa Podal, notas o recomendaciones antes de firmar.',
    });
    return;
  }

  if (isIschemicUlcerMissingDisposition(pieObj, nextRef, storedPodograma)) {
    res.status(400).json({
      error:
        'Alerta clínica urgente (posible isquemia + úlcera): antes de firmar esta consulta debes documentar la Referencia Médica o la Disposición Clínica en la sección de Pie Diabético.',
    });
    return;
  }

  const signedAt = getLocalTimestamp();
  const nextSignReferralIssuanceId = !nextRef
    ? null
    : computeReferralTextHash(nextRef) !== computeReferralTextHash(existing.referencia_medica)
      ? crypto.randomUUID()
      : existing.referral_issuance_id || crypto.randomUUID();

  const signTx = db.transaction(() => {
    // Revalidate linked appointment ownership atomically inside the transaction
    // so signing Patient A's draft can NEVER mark Patient B's appointment as 'asistio'.
    let validApptId: number | null = null;
    if (existing.appointment_id !== null) {
      const apptRow = db
        .prepare('SELECT id, patient_id FROM appointments WHERE id = ?')
        .get(existing.appointment_id) as { id: number; patient_id: number | null } | undefined;
      if (apptRow && apptRow.patient_id !== null && apptRow.patient_id !== existing.patient_id) {
        const conflictErr = new Error(
          'La cita vinculada a este borrador ahora pertenece a otro paciente. Desvincula o reasigna la cita antes de firmar la consulta.'
        ) as Error & { statusCode?: number };
        conflictErr.statusCode = 409;
        throw conflictErr;
      }
      if (apptRow) {
        validApptId = apptRow.id;
      }
    }

    const updateInfo = updatedClinicalFields
      ? db
          .prepare(
            `UPDATE visits
             SET estado_clinico = 'firmada',
                 signed_by = ?,
                 signed_at = ?,
                 referencia_medica = ?,
                 referral_issuance_id = ?,
                 pie_diabetico_json = ?,
                 clinical_revision = COALESCE(clinical_revision, 1) + 1
             WHERE id = ?
               AND COALESCE(estado_clinico, 'historica') = 'borrador'
               AND COALESCE(anulada, 0) = 0
               AND COALESCE(clinical_revision, 1) = ?`
          )
          .run(
            req.user?.id ?? null,
            signedAt,
            nextRef,
            nextSignReferralIssuanceId,
            pieObj ? JSON.stringify(pieObj) : existing.pie_diabetico_json,
            visitId,
            expectedRev
          )
      : db
          .prepare(
            `UPDATE visits
             SET estado_clinico = 'firmada',
                 signed_by = ?,
                 signed_at = ?,
                 referral_issuance_id = ?,
                 clinical_revision = COALESCE(clinical_revision, 1) + 1
             WHERE id = ?
               AND COALESCE(estado_clinico, 'historica') = 'borrador'
               AND COALESCE(anulada, 0) = 0
               AND COALESCE(clinical_revision, 1) = ?`
          )
          .run(req.user?.id ?? null, signedAt, nextSignReferralIssuanceId, visitId, expectedRev);

    if (updateInfo.changes === 0) {
      const fresh = db
        .prepare('SELECT clinical_revision, estado_clinico FROM visits WHERE id = ?')
        .get(visitId) as { clinical_revision?: number; estado_clinico?: string } | undefined;
      const revConflictErr = new Error(
        'Este borrador fue modificado o firmado simultáneamente en otra ventana. Recarga la consulta para verificar los cambios.'
      ) as Error & { statusCode?: number; currentRevision?: number };
      revConflictErr.statusCode = 409;
      revConflictErr.currentRevision = Number(fresh?.clinical_revision ?? currentRevision);
      throw revConflictErr;
    }

    const activeCnt = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM visits
         WHERE patient_id = ?
           AND ${COMPLETED_VISIT_CONDITION}`
      )
      .get(existing.patient_id) as { cnt: number };
    db.prepare('UPDATE patients SET consultas_completadas = ? WHERE id = ?').run(
      activeCnt.cnt,
      existing.patient_id
    );

    syncPatientAutoVip(db, existing.patient_id);

    if (validApptId !== null) {
      db.prepare(
        "UPDATE appointments SET estado = 'asistio', patient_id = COALESCE(patient_id, ?) WHERE id = ? AND (patient_id IS NULL OR patient_id = ?)"
      ).run(existing.patient_id, validApptId, existing.patient_id);
    }
  });

  try {
    signTx();
  } catch (err) {
    const typedErr = err as { statusCode?: number; currentRevision?: number } | null;
    if (typedErr?.statusCode === 409) {
      res.status(409).json({
        error:
          err instanceof Error
            ? err.message
            : 'La cita vinculada ahora pertenece a otro paciente. Desvincula o reasigna la cita antes de firmar.',
        ...(typedErr.currentRevision !== undefined
          ? { current_revision: typedErr.currentRevision }
          : {}),
      });
      return;
    }
    throw err;
  }

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'sign',
    entityType: 'visit',
    entityId: visitId,
    summary: `Firmó y validó consulta clínica #${visitId} (Expediente #${existing.patient_id}, ${existing.fecha})`,
  });

  res.json({ visit: getVisitById(visitId) });
});

/**
 * POST /api/visits/:visitId/void
 * Podóloga-only: NOM-004 soft-void of a clinical consultation with mandatory reason.
 * Preserves the medical record & clinical photos for 5-year compliance while excluding
 * it from active counts, VIP calculations, reports, and active patient PDFs.
 */
router.post('/visits/:visitId/void', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga titular puede anular consultas clínicas.',
    });
    return;
  }

  const visitId = Number(req.params.visitId);
  if (!Number.isInteger(visitId) || visitId <= 0) {
    res.status(400).json({ error: 'El identificador de la consulta no es válido.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const motivo = typeof body.motivo === 'string' ? body.motivo.trim() : '';
  if (motivo.length < 3) {
    res.status(400).json({
      error: 'Indica el motivo de anulación de la consulta (mínimo 3 caracteres).',
    });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT id, patient_id, fecha, anulada FROM visits WHERE id = ?')
    .get(visitId) as { id: number; patient_id: number; fecha: string; anulada: number } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la consulta clínica solicitada.' });
    return;
  }
  if (existing.anulada === 1) {
    res.status(409).json({ error: 'Esta consulta clínica ya fue anulada previamente.' });
    return;
  }

  const anuladaAt = getLocalTimestamp();
  const voidTx = db.transaction(() => {
    db.prepare(
      `UPDATE visits
       SET anulada = 1, anulada_motivo = ?, anulada_at = ?, anulada_by = ?
       WHERE id = ?`
    ).run(motivo, anuladaAt, req.user?.id ?? null, visitId);

    const activeCnt = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM visits
         WHERE patient_id = ?
           AND ${COMPLETED_VISIT_CONDITION}`
      )
      .get(existing.patient_id) as { cnt: number };
    db.prepare('UPDATE patients SET consultas_completadas = ? WHERE id = ?').run(
      activeCnt.cnt,
      existing.patient_id
    );
    // F11: Immediately recompute Auto-VIP on visit void (drops auto-VIP if < 3 completed visits & vip_manual = 0)
    syncPatientAutoVip(db, existing.patient_id);
    return activeCnt.cnt;
  });

  const activeConsultas = voidTx();

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'void',
    entityType: 'visit',
    entityId: visitId,
    summary: `Anuló consulta clínica #${visitId} (Expediente #${existing.patient_id}, ${existing.fecha}) — Motivo: ${motivo}`,
    details: { patient_id: existing.patient_id, motivo },
  });

  res.json({
    ok: true,
    visit: getVisitById(visitId),
    consultas_completadas: activeConsultas,
  });
});

/**
 * DELETE /api/visits/:visitId
 * Podóloga-only: hard-deletes ONLY unsigned draft ('borrador') consultations.
 * Signed consultations are protected under NOM-004 and must be soft-voided via POST /visits/:visitId/void.
 */
router.delete('/visits/:visitId', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga titular puede eliminar consultas clínicas del historial.',
    });
    return;
  }

  const visitId = Number(req.params.visitId);
  if (!Number.isInteger(visitId) || visitId <= 0) {
    res.status(400).json({ error: 'El identificador de la consulta no es válido.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT id, patient_id, estado_clinico, anulada FROM visits WHERE id = ?')
    .get(visitId) as
    | { id: number; patient_id: number; estado_clinico: string; anulada: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la consulta clínica solicitada.' });
    return;
  }

  if (existing.estado_clinico !== 'borrador') {
    res.status(409).json({
      error:
        'Por cumplimiento NOM-004, las consultas firmadas o históricas no se pueden eliminar permanentemente. Usa "Anular consulta (con motivo)" para conservar el historial médico-legal.',
    });
    return;
  }

  const photos = db
    .prepare('SELECT file_path FROM visit_photos WHERE visit_id = ?')
    .all(visitId) as { file_path: string }[];
  const comparisons = db
    .prepare('SELECT file_path FROM photo_comparisons WHERE visit_id = ?')
    .all(visitId) as { file_path: string }[];

  try {
    const deleteTx = db.transaction(() => {
      db.prepare('UPDATE tickets SET visit_id = NULL WHERE visit_id = ?').run(visitId);
      // C08: Deleting an unsigned draft MUST discard its draft-linked risk assessments
      // instead of promoting them into standalone valid records!
      db.prepare('DELETE FROM risk_assessments WHERE visit_id = ? AND patient_id = ?').run(
        visitId,
        existing.patient_id
      );
      db.prepare('UPDATE orthotic_orders SET visit_id = NULL WHERE visit_id = ?').run(visitId);
      db.prepare('DELETE FROM photo_comparisons WHERE visit_id = ?').run(visitId);
      db.prepare('DELETE FROM visit_photos WHERE visit_id = ?').run(visitId);
      db.prepare('DELETE FROM visits WHERE id = ?').run(visitId);
      const activeCnt = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM visits WHERE patient_id = ? AND ${COMPLETED_VISIT_CONDITION}`
        )
        .get(existing.patient_id) as { cnt: number };
      db.prepare('UPDATE patients SET consultas_completadas = ? WHERE id = ?').run(
        activeCnt.cnt,
        existing.patient_id
      );
      syncPatientAutoVip(db, existing.patient_id);
    });
    deleteTx();

    for (const p of photos) {
      safeUnlinkUpload(p.file_path);
    }
    for (const c of comparisons) {
      safeUnlinkUpload(c.file_path);
    }

    const updatedCounts = db
      .prepare('SELECT consultas_completadas FROM patients WHERE id = ?')
      .get(existing.patient_id) as { consultas_completadas: number };

    logActivity({
      user: req.user,
      module: 'visits',
      action: 'delete',
      entityType: 'visit',
      entityId: visitId,
      summary: `Eliminó borrador de consulta #${visitId} (Expediente #${existing.patient_id})`,
    });

    res.json({
      ok: true,
      consultas_completadas: updatedCounts.consultas_completadas,
    });
  } catch (err) {
    console.error('[visits] Failed to delete visit:', err);
    res.status(409).json({
      error: 'No se puede eliminar esta consulta porque está vinculada a un cobro o ticket.',
    });
  }
});

/**
 * POST /api/visits/:visitId/photos
 * Saves a clinical photo (antes / despues / seguimiento) from a base64 data URL.
 */
router.post('/visits/:visitId/photos', (req, res) => {
  const visitId = Number(req.params.visitId);
  if (!Number.isInteger(visitId) || visitId <= 0) {
    res.status(400).json({ error: 'El identificador de la consulta no es válido.' });
    return;
  }

  const db = getDb();
  // C13: Enforce shared visit photo-attachment policy (reject voided consultations with 409)
  const policy = assertVisitAcceptsPhotos(db, visitId);
  if (!policy.ok) {
    res.status(policy.status).json({ error: policy.error });
    return;
  }
  const visit = policy.visit;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const operationId =
    typeof body.operation_id === 'string' && body.operation_id.trim()
      ? body.operation_id.trim().slice(0, 128)
      : null;

  // v1.6.17 #6: Check operation_id BEFORE writing any file to disk so retries never duplicate files or rows
  if (operationId) {
    const existingOp = db
      .prepare('SELECT * FROM visit_photos WHERE operation_id = ? LIMIT 1')
      .get(operationId) as VisitPhotoRecord | undefined;
    if (existingOp) {
      if (existingOp.visit_id !== visit.id) {
        res.status(409).json({
          error: 'El operation_id de esta fotografía ya fue utilizado en otra consulta.',
        });
        return;
      }
      res.status(200).json({ photo: existingOp, idempotent_replay: true });
      return;
    }
  }

  const momento = body.momento as PhotoMoment;
  if (!VALID_PHOTO_MOMENTS.has(momento)) {
    res.status(400).json({
      error: 'El momento de la foto debe ser "antes", "despues" o "seguimiento".',
    });
    return;
  }

  const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl.trim() : '';
  const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match) {
    res.status(400).json({
      error: 'Formato de imagen no válido. Usa imágenes JPG, PNG o WebP.',
    });
    return;
  }

  const mimeType = match[1].toLowerCase();
  const ext = MIME_TO_EXT[mimeType] ?? '.jpg';
  const buffer = Buffer.from(match[2], 'base64');

  if (buffer.length === 0) {
    res.status(400).json({ error: 'La imagen seleccionada está vacía.' });
    return;
  }
  if (buffer.length > MAX_PHOTO_BYTES) {
    res.status(413).json({
      error: 'La imagen excede el límite máximo de 12 MB.',
    });
    return;
  }

  // C16: Validate real binary image signature & structural header before writing to disk or DB
  const imgCheck = validateClinicalImageBuffer(buffer, mimeType);
  if (!imgCheck.valid) {
    res.status(400).json({ error: imgCheck.error });
    return;
  }

  const filename = `${momento}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  const relativePath = path.posix.join(
    'patients',
    String(visit.patient_id),
    'visits',
    String(visit.id),
    filename
  );
  const fullPath = resolveUploadPathSafe(relativePath);
  if (!fullPath) {
    res.status(400).json({ error: 'Ruta de almacenamiento inválida.' });
    return;
  }

  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, buffer);

  const nota = toNullableText(body.nota);
  const findingKey =
    typeof body.finding_key === 'string' && body.finding_key.trim()
      ? body.finding_key.trim().slice(0, 200)
      : null;
  let anatomicalZone =
    typeof body.anatomical_zone === 'string' && body.anatomical_zone.trim()
      ? body.anatomical_zone.trim().slice(0, 120)
      : null;
  // C11: When foot & view are provided alongside a bare anatomical_zone, qualify it as foot|view|zone
  const reqFoot = typeof body.foot === 'string' ? (body.foot.trim().toLowerCase() as PodogramaFoot) : null;
  const reqView = typeof body.view === 'string' ? (body.view.trim().toLowerCase() as PodogramaView) : null;
  if (
    anatomicalZone &&
    reqFoot &&
    reqView &&
    VALID_FEET.has(reqFoot) &&
    VALID_VIEWS.has(reqView) &&
    !/^(izquierdo|derecho)\|(dorsal|plantar)\|/i.test(anatomicalZone)
  ) {
    anatomicalZone = `${reqFoot}|${reqView}|${anatomicalZone}`.slice(0, 160);
  }
  let photo: VisitPhotoRecord;
  try {
    const info = db
      .prepare(
        `INSERT INTO visit_photos (visit_id, patient_id, momento, file_path, nota, finding_key, anatomical_zone, operation_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        visit.id,
        visit.patient_id,
        momento,
        relativePath,
        nota,
        findingKey,
        anatomicalZone,
        operationId
      );

    photo = db
      .prepare('SELECT * FROM visit_photos WHERE id = ?')
      .get(info.lastInsertRowid) as VisitPhotoRecord;
  } catch (insertErr) {
    safeUnlinkUpload(relativePath);
    if (operationId) {
      const raceOp = db
        .prepare('SELECT * FROM visit_photos WHERE operation_id = ? LIMIT 1')
        .get(operationId) as VisitPhotoRecord | undefined;
      if (raceOp) {
        if (raceOp.visit_id !== visit.id) {
          res.status(409).json({
            error: 'El operation_id de esta fotografía ya fue utilizado en otra consulta.',
          });
          return;
        }
        res.status(200).json({ photo: raceOp, idempotent_replay: true });
        return;
      }
    }
    throw insertErr;
  }

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'photo_upload',
    entityType: 'visit_photo',
    entityId: photo.id,
    summary: `Subió foto clínica (${momento}) en consulta #${visit.id}`,
  });

  res.status(201).json({ photo });
});

/**
 * GET /api/visits/photos/:photoId/file
 * Streams a clinical photo safely from userData/uploads.
 */
router.get('/visits/photos/:photoId/file', (req, res) => {
  const photoId = Number(req.params.photoId);
  if (!Number.isInteger(photoId) || photoId <= 0) {
    res.status(400).json({ error: 'El identificador de la fotografía no es válido.' });
    return;
  }

  const db = getDb();
  const photo = db.prepare('SELECT * FROM visit_photos WHERE id = ?').get(photoId) as
    | VisitPhotoRecord
    | undefined;
  if (!photo) {
    res.status(404).json({ error: 'No se encontró la fotografía solicitada.' });
    return;
  }

  const fullPath = resolveUploadPathSafe(photo.file_path);
  if (!fullPath || !fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'El archivo de la fotografía no se encuentra en el disco.' });
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  res.setHeader('Content-Type', EXT_TO_MIME[ext] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  fs.createReadStream(fullPath).pipe(res);
});

/**
 * DELETE /api/visits/photos/:photoId
 * Deletes a clinical photo record and its file on disk.
 */
router.delete('/visits/photos/:photoId', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede eliminar fotografías clínicas.',
    });
    return;
  }

  const photoId = Number(req.params.photoId);
  if (!Number.isInteger(photoId) || photoId <= 0) {
    res.status(400).json({ error: 'El identificador de la fotografía no es válido.' });
    return;
  }

  const db = getDb();
  const photo = db.prepare('SELECT * FROM visit_photos WHERE id = ?').get(photoId) as
    | VisitPhotoRecord
    | undefined;
  if (!photo) {
    res.status(404).json({ error: 'No se encontró la fotografía solicitada.' });
    return;
  }

  const parentVisit = db
    .prepare('SELECT estado_clinico, anulada FROM visits WHERE id = ?')
    .get(photo.visit_id) as { estado_clinico: string; anulada: number } | undefined;
  if (parentVisit && (parentVisit.estado_clinico !== 'borrador' || parentVisit.anulada === 1)) {
    res.status(409).json({
      error:
        'Por cumplimiento NOM-004, no se pueden eliminar fotografías de una consulta firmada, histórica o anulada.',
    });
    return;
  }

  db.prepare('DELETE FROM visit_photos WHERE id = ?').run(photoId);
  safeUnlinkUpload(photo.file_path);
  res.json({ ok: true });
});

/**
 * POST /api/visits/:visitId/comparisons
 * Saves a side-by-side Before & After composite comparison image permanently to disk and DB.
 */
router.post('/visits/:visitId/comparisons', (req, res) => {
  const visitId = Number(req.params.visitId);
  if (!Number.isInteger(visitId) || visitId <= 0) {
    res.status(400).json({ error: 'Identificador de consulta inválido.' });
    return;
  }

  const db = getDb();
  const policy = assertVisitAcceptsPhotos(db, visitId);
  if (!policy.ok) {
    res.status(policy.status).json({ error: policy.error });
    return;
  }
  const visit = policy.visit;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const operationId =
    typeof body.operation_id === 'string' && body.operation_id.trim()
      ? body.operation_id.trim().slice(0, 128)
      : null;

  // v1.6.17 #6: Check operation_id BEFORE writing any file to disk
  if (operationId) {
    const existingOp = db
      .prepare('SELECT * FROM photo_comparisons WHERE operation_id = ? LIMIT 1')
      .get(operationId) as PhotoComparisonRecord | undefined;
    if (existingOp) {
      if (existingOp.visit_id !== visit.id) {
        res.status(409).json({
          error: 'El operation_id de esta comparativa ya fue utilizado en otra consulta.',
        });
        return;
      }
      res.status(200).json({ comparison: existingOp, idempotent_replay: true });
      return;
    }
  }

  const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl.trim() : '';
  const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match) {
    res.status(400).json({ error: 'Formato de imagen de comparativa no válido.' });
    return;
  }

  const mimeType = match[1].toLowerCase();
  const ext = MIME_TO_EXT[mimeType] ?? '.png';
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > MAX_PHOTO_BYTES) {
    res.status(400).json({ error: 'El archivo de comparativa está vacío o excede 12 MB.' });
    return;
  }
  const imgCheck = validateClinicalImageBuffer(buffer, mimeType);
  if (!imgCheck.valid) {
    res.status(400).json({ error: imgCheck.error });
    return;
  }

  const titulo =
    toNullableText(body.titulo) ?? `Comparativa Antes y Después (${getLocalTodayIso()})`;
  const nota = toNullableText(body.nota);
  let beforePhotoId: number | null = null;
  if (body.before_photo_id !== undefined && body.before_photo_id !== null && body.before_photo_id !== '') {
    const parsedBefore = Number(body.before_photo_id);
    if (!Number.isInteger(parsedBefore) || parsedBefore <= 0) {
      res.status(400).json({ error: 'Identificador de foto "Antes" inválido.' });
      return;
    }
    const ownedBefore = db
      .prepare('SELECT id FROM visit_photos WHERE id = ? AND patient_id = ?')
      .get(parsedBefore, visit.patient_id);
    if (!ownedBefore) {
      res.status(400).json({
        error: 'La fotografía "Antes" seleccionada no pertenece a este paciente o no existe.',
      });
      return;
    }
    beforePhotoId = parsedBefore;
  }

  let afterPhotoId: number | null = null;
  if (body.after_photo_id !== undefined && body.after_photo_id !== null && body.after_photo_id !== '') {
    const parsedAfter = Number(body.after_photo_id);
    if (!Number.isInteger(parsedAfter) || parsedAfter <= 0) {
      res.status(400).json({ error: 'Identificador de foto "Después" inválido.' });
      return;
    }
    const ownedAfter = db
      .prepare('SELECT id FROM visit_photos WHERE id = ? AND patient_id = ?')
      .get(parsedAfter, visit.patient_id);
    if (!ownedAfter) {
      res.status(400).json({
        error: 'La fotografía "Después" seleccionada no pertenece a este paciente o no existe.',
      });
      return;
    }
    afterPhotoId = parsedAfter;
  }

  const filename = `comparativa-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  const relativePath = path.posix.join(
    'patients',
    String(visit.patient_id),
    'comparisons',
    filename
  );
  const fullPath = resolveUploadPathSafe(relativePath);
  if (!fullPath) {
    res.status(400).json({ error: 'Ruta de almacenamiento inválida.' });
    return;
  }

  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, buffer);

  let comparison: PhotoComparisonRecord;
  try {
    const info = db
      .prepare(
        `INSERT INTO photo_comparisons (
          patient_id, visit_id, before_photo_id, after_photo_id, titulo, nota, file_path, created_by, operation_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        visit.patient_id,
        visit.id,
        beforePhotoId,
        afterPhotoId,
        titulo,
        nota,
        relativePath,
        req.user?.id ?? null,
        operationId
      );

    comparison = db
      .prepare('SELECT * FROM photo_comparisons WHERE id = ?')
      .get(info.lastInsertRowid) as PhotoComparisonRecord;
  } catch (insertErr) {
    safeUnlinkUpload(relativePath);
    if (operationId) {
      const raceOp = db
        .prepare('SELECT * FROM photo_comparisons WHERE operation_id = ? LIMIT 1')
        .get(operationId) as PhotoComparisonRecord | undefined;
      if (raceOp) {
        if (raceOp.visit_id !== visit.id) {
          res.status(409).json({
            error: 'El operation_id de esta comparativa ya fue utilizado en otra consulta.',
          });
          return;
        }
        res.status(200).json({ comparison: raceOp, idempotent_replay: true });
        return;
      }
    }
    throw insertErr;
  }

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'comparison_save',
    entityType: 'photo_comparison',
    entityId: comparison.id,
    summary: `Guardó comparativa Antes/Después "${titulo}" en consulta #${visit.id}`,
  });

  res.status(201).json({ comparison });
});

router.get('/visits/comparisons/:id/file', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador inválido.' });
    return;
  }
  const db = getDb();
  const comp = db
    .prepare('SELECT * FROM photo_comparisons WHERE id = ?')
    .get(id) as PhotoComparisonRecord | undefined;
  if (!comp) {
    res.status(404).json({ error: 'Comparativa no encontrada.' });
    return;
  }
  const fullPath = resolveUploadPathSafe(comp.file_path);
  if (!fullPath || !fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'El archivo de comparativa no existe en disco.' });
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.setHeader('Content-Type', EXT_TO_MIME[ext] ?? 'image/png');
  fs.createReadStream(fullPath).pipe(res);
});

router.delete('/visits/comparisons/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede eliminar comparativas guardadas.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador inválido.' });
    return;
  }
  const db = getDb();
  const comp = db
    .prepare('SELECT * FROM photo_comparisons WHERE id = ?')
    .get(id) as PhotoComparisonRecord | undefined;
  if (!comp) {
    res.status(404).json({ error: 'Comparativa no encontrada.' });
    return;
  }
  const parentVisit = db
    .prepare('SELECT estado_clinico, anulada FROM visits WHERE id = ?')
    .get(comp.visit_id) as { estado_clinico: string; anulada: number } | undefined;
  if (parentVisit && (parentVisit.estado_clinico !== 'borrador' || parentVisit.anulada === 1)) {
    res.status(409).json({
      error:
        'Por cumplimiento NOM-004, no se pueden eliminar comparativas de una consulta firmada, histórica o anulada.',
    });
    return;
  }
  db.prepare('DELETE FROM photo_comparisons WHERE id = ?').run(id);
  safeUnlinkUpload(comp.file_path);
  res.json({ ok: true });
});

/**
 * GET /api/visits/:visitId/summary-pdf
 * Generates a patient-friendly Hoja de Recomendaciones / Referencia Médica PDF.
 */
router.get('/visits/:visitId/summary-pdf', async (req, res, next) => {
  try {
    const visitId = Number(req.params.visitId);
    if (!Number.isInteger(visitId) || visitId <= 0) {
      res.status(400).json({ error: 'Identificador de consulta inválido.' });
      return;
    }

    const db = getDb();
    const visitRow = db
      .prepare(`${VISIT_SELECT_SQL} WHERE v.id = ?`)
      .get(visitId) as JoinedVisitRow | undefined;

    if (!visitRow) {
      res.status(404).json({ error: 'No se encontró la consulta clínica.' });
      return;
    }
    if (visitRow.anulada === 1) {
      res.status(409).json({ error: 'Esta consulta fue anulada y no puede emitirse en PDF.' });
      return;
    }

    const patient = db
      .prepare('SELECT * FROM patients WHERE id = ?')
      .get(visitRow.patient_id) as PatientRecord | undefined;
    if (!patient) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
      return;
    }

    const hydrated = getVisitById(visitId);
    const signingPodologa =
      visitRow.signed_by_name ||
      (visitRow.created_by_role === 'podologa' ? visitRow.created_by_name : null) ||
      'Dinorah Salas Blancarte';
    const draftedBy =
      visitRow.created_by_role === 'asistente' ? visitRow.created_by_name ?? 'Asistente de Clínica' : null;

    const pdfBuf = await generateVisitSummaryPdfBuffer({
      patient,
      visit: visitRow,
      procedimientos: hydrated?.procedimientos ?? [],
      podograma: hydrated?.podograma ?? { markers: [], observaciones: '' },
      profesionalNombre: signingPodologa,
      draftedByName: draftedBy,
      estadoClinico: normalizeVisitClinicalState(visitRow.estado_clinico),
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="Recomendaciones-${visitRow.fecha}-Exp${patient.id}.pdf"`
    );
    res.send(pdfBuf);
  } catch (err) {
    next(err);
  }
});

/**
 * F08: Builds the full VisitCompletePdfInput payload including ALL active linked tickets
 * and reconciled combined totals for a consultation. Exported for both the PDF route and tests.
 */
export function buildVisitCompletePdfInput(visitId: number): {
  status: number;
  error?: string;
  input?: VisitCompletePdfInput;
  visitFecha?: string;
  patientId?: number;
} {
  const db = getDb();
  const visitRow = db
    .prepare(`${VISIT_SELECT_SQL} WHERE v.id = ?`)
    .get(visitId) as JoinedVisitRow | undefined;

  if (!visitRow) {
    return { status: 404, error: 'No se encontró la consulta clínica.' };
  }
  if (visitRow.anulada === 1) {
    return { status: 409, error: 'Esta consulta fue anulada y no puede emitirse en PDF.' };
  }

  const patient = db
    .prepare('SELECT * FROM patients WHERE id = ?')
    .get(visitRow.patient_id) as PatientRecord | undefined;
  if (!patient) {
    return { status: 404, error: 'No se encontró el expediente del paciente.' };
  }

  const hydrated = getVisitById(visitId);

  const photos = (hydrated?.photos ?? [])
    .map((record) => {
      const absPath = resolveUploadPathSafe(record.file_path);
      return absPath ? { record, absPath } : null;
    })
    .filter((x): x is { record: VisitPhotoRecord; absPath: string } => x !== null);

  const comparisons = (hydrated?.comparisons ?? [])
    .map((record) => {
      const absPath = resolveUploadPathSafe(record.file_path);
      return absPath ? { record, absPath } : null;
    })
    .filter((x): x is { record: PhotoComparisonRecord; absPath: string } => x !== null);

  // C09: Match ONLY this visit's own risk assessment first; fall back to a standalone
  // (visit_id IS NULL) same-day assessment ONLY when this is the sole non-voided visit on that date
  // (so 2 same-day visits never claim the same ambiguous unlinked assessment), and label its scope clearly.
  const directRiskAssessment =
    (db
      .prepare(
        `SELECT * FROM risk_assessments
         WHERE visit_id = ? AND patient_id = ?
         ORDER BY id DESC
         LIMIT 1`
      )
      .get(visitId, patient.id) as VisitCompleteRiskAssessmentRow | undefined) ?? null;

  let riskAssessment: VisitCompleteRiskAssessmentRow | null = directRiskAssessment;
  let riskAssessmentScope: 'visit' | 'standalone_same_day' | null = directRiskAssessment
    ? 'visit'
    : null;
  let unlinkedSameDayAssessmentsCount = 0;

  if (!directRiskAssessment) {
    const standaloneRows = db
      .prepare(
        `SELECT * FROM risk_assessments
         WHERE patient_id = ? AND fecha = ? AND visit_id IS NULL
         ORDER BY id DESC`
      )
      .all(patient.id, visitRow.fecha) as VisitCompleteRiskAssessmentRow[];

    if (standaloneRows.length > 0) {
      const sameDayVisitsCount = (
        db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM visits
             WHERE patient_id = ? AND fecha = ? AND COALESCE(anulada, 0) = 0`
          )
          .get(patient.id, visitRow.fecha) as { cnt: number }
      ).cnt;

      if (sameDayVisitsCount === 1 && standaloneRows.length === 1) {
        riskAssessment = standaloneRows[0];
        riskAssessmentScope = 'standalone_same_day';
      } else {
        riskAssessment = null;
        riskAssessmentScope = null;
        unlinkedSameDayAssessmentsCount = standaloneRows.length;
      }
    }
  }

  // F08: Fetch ALL active linked tickets ordered chronologically (not just LIMIT 1)
  const tkRows = db
    .prepare(
      `SELECT id, folio, fecha, total, monto_pagado, saldo_generado, metodo_pago, estado
       FROM tickets
       WHERE visit_id = ? AND patient_id = ? AND COALESCE(estado, 'activo') != 'cancelado'
       ORDER BY id ASC`
    )
    .all(visitId, patient.id) as Array<{
    id: number;
    folio: string;
    fecha: string;
    total: number;
    monto_pagado: number;
    saldo_generado: number;
    metodo_pago: string;
    estado: string;
  }>;

  const itemStmt = db.prepare('SELECT * FROM ticket_items WHERE ticket_id = ? ORDER BY id ASC');
  const linkedTickets: VisitCompletePdfTicketInfo[] = tkRows.map((tk) => ({
    ...tk,
    items: itemStmt.all(tk.id) as TicketItemRecord[],
  }));

  const toCents = (n: number) => Math.round((Number(n) || 0) * 100);
  const linkedTicketsSummary = {
    count: linkedTickets.length,
    total: linkedTickets.reduce((s, t) => s + toCents(t.total), 0) / 100,
    monto_pagado: linkedTickets.reduce((s, t) => s + toCents(t.monto_pagado), 0) / 100,
    saldo_generado: linkedTickets.reduce((s, t) => s + toCents(t.saldo_generado), 0) / 100,
  };

  const signingPodologa =
    visitRow.signed_by_name ||
    (visitRow.created_by_role === 'podologa' ? visitRow.created_by_name : null) ||
    'Dinorah Salas Blancarte';
  const draftedBy =
    visitRow.created_by_role === 'asistente' ? visitRow.created_by_name ?? 'Asistente de Clínica' : null;

  return {
    status: 200,
    visitFecha: visitRow.fecha,
    patientId: patient.id,
    input: {
      patient,
      visit: visitRow,
      procedimientos: hydrated?.procedimientos ?? [],
      podograma: hydrated?.podograma ?? { markers: [], observaciones: '' },
      photos,
      comparisons,
      riskAssessment,
      riskAssessmentScope,
      unlinkedSameDayAssessmentsCount,
      linkedTicket: linkedTickets[0] ?? null,
      linkedTickets,
      linkedTicketsSummary,
      profesionalNombre: signingPodologa,
      draftedByName: draftedBy,
      estadoClinico: normalizeVisitClinicalState(visitRow.estado_clinico),
    },
  };
}

/**
 * GET /api/visits/:visitId/complete-pdf
 * Generates the complete clinical consultation PDF including Podograma foot graphics,
 * embedded consultation photos, before/after comparisons, vitals, Factor de Riesgo, and ALL active linked billing tickets.
 */
router.get('/visits/:visitId/complete-pdf', async (req, res, next) => {
  try {
    const visitId = Number(req.params.visitId);
    if (!Number.isInteger(visitId) || visitId <= 0) {
      res.status(400).json({ error: 'Identificador de consulta inválido.' });
      return;
    }

    const built = buildVisitCompletePdfInput(visitId);
    if (built.status !== 200 || !built.input) {
      res.status(built.status).json({ error: built.error ?? 'Error al preparar resumen PDF.' });
      return;
    }

    const pdfBuf = await generateVisitCompletePdfBuffer(built.input);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="Resumen-Consulta-${built.visitFecha}-Exp${built.patientId}.pdf"`
    );
    res.send(pdfBuf);
  } catch (err) {
    next(err);
  }
});

export default router;
