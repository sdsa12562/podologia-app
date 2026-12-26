import {
  COMPLETED_VISIT_CONDITION,
  completedVisitSql,
  computeReferralTextHash,
  getDb,
  validRiskAssessmentConditionSql,
} from '../db';
import type {
  DiabeticFootAssessment,
  PatientRecord,
  PodogramaData,
  PodogramaFindingType,
  PodogramaFoot,
  PodogramaMarker,
  PodogramaMarkerMeasurement,
  PodogramaView,
  VisitPhotoRecord,
  VisitRecord,
} from '../types';

export type EvolutionFindingStatus =
  | 'resuelto'
  | 'persistente'
  | 'nuevo'
  | 'pendiente_reevaluacion';

export type EvolutionResolutionStatus =
  | 'resuelto'
  | 'reabierto'
  | 'persistente'
  | 'pendiente_reevaluacion';

export type ReferralFollowupStatus = 'pendiente' | 'atendida' | 'cerrada';

export interface EvolutionMetricPoint<T> {
  value: T;
  recorded_value?: T;
  escalation_source?: 'risk_assessment' | null;
  date: string;
  visit_id: number | null;
  source?: 'visit' | 'risk_assessment';
}

export interface EvolutionMetricTriple<T> {
  first: EvolutionMetricPoint<T> | null;
  previous: EvolutionMetricPoint<T> | null;
  latest: EvolutionMetricPoint<T> | null;
  count: number;
}

export interface EvolutionLesionValue {
  largo_cm: number | null;
  ancho_cm: number | null;
  profundidad_cm: number | null;
  formatted: string;
  scope?: 'lesion' | 'visit';
}

export interface EvolutionPhotoItem {
  id: number;
  visit_id: number;
  fecha: string;
  momento: 'antes' | 'despues' | 'seguimiento';
  nota: string | null;
  url: string;
  file_path: string;
  finding_key: string | null;
  anatomical_zone: string | null;
  finding_link_review_needed?: number;
  finding_link_review_reason?: string | null;
  created_at: string;
}

export interface EvolutionScopedPhotoRef {
  id: number;
  momento: 'antes' | 'despues' | 'seguimiento';
  url: string;
  nota: string | null;
  scope: 'lesion' | 'visit';
  finding_link_review_needed?: number;
  finding_link_review_reason?: string | null;
}

export interface EvolutionResolutionInfo {
  id: number;
  finding_key: string;
  status: EvolutionResolutionStatus;
  resolved_by: number | null;
  resolved_by_name: string | null;
  resolved_at: string;
  source_visit_id: number | null;
  nota: string | null;
}

export interface EvolutionZoneHistoryEntry {
  visit_id: number;
  fecha: string;
  finding_key: string;
  finding_type: PodogramaFindingType;
  note: string | null;
  x: number;
  y: number;
  procedimientos: string[];
  /** Measurement specifically recorded on this marker (never copied from unrelated zones). */
  lesion_measurement: EvolutionLesionValue | null;
  /** Visit-wide lesion measurement explicitly scoped as 'visit' (general visit context). */
  visit_lesion: EvolutionLesionValue | null;
  /** Photos specifically linked to this lesion/zone. */
  lesion_photos: EvolutionScopedPhotoRef[];
  /** Unlinked visit-wide photos (finding_key & anatomical_zone both null), explicitly scoped as 'visit'. */
  visit_photos: EvolutionScopedPhotoRef[];
}

export interface EvolutionFootFinding {
  key: string;
  lesion_id: string | null;
  foot: PodogramaFoot;
  view: PodogramaView;
  zone: string;
  finding_type: PodogramaFindingType;
  status: EvolutionFindingStatus;
  x: number;
  y: number;
  first_date: string;
  last_date: string;
  last_visit_id: number;
  occurrences_count: number;
  in_latest_visit: boolean;
  notes: string[];
  resolution: EvolutionResolutionInfo | null;
  history: EvolutionZoneHistoryEntry[];
}

export interface EvolutionZoneSummary {
  zone_key: string;
  foot: PodogramaFoot;
  view: PodogramaView;
  zone: string;
  x: number;
  y: number;
  primary_status: EvolutionFindingStatus;
  findings: EvolutionFootFinding[];
  history: EvolutionZoneHistoryEntry[];
}

export interface EvolutionReferralOutcomeHistory {
  referral_version: number;
  referral_issuance_id?: string | null;
  referral_snapshot: string | null;
  status: ReferralFollowupStatus;
  outcome_note: string | null;
  updated_by: number | null;
  updated_by_name: string | null;
  updated_at: string | null;
}

export interface EvolutionReferralItem {
  visit_id: number;
  fecha: string;
  referencia_medica: string;
  referral_issuance_id?: string | null;
  status: ReferralFollowupStatus;
  outcome_note: string | null;
  updated_by: number | null;
  updated_by_name: string | null;
  updated_at: string | null;
  previous_outcomes?: EvolutionReferralOutcomeHistory[];
}

export interface EvolutionPendingItem {
  id: string;
  category: 'ulcera' | 'reevaluacion' | 'plantillas' | 'referencia' | 'recomendaciones' | 'factor_riesgo';
  severity: 'high' | 'medium' | 'info';
  title: string;
  detail: string;
  date?: string | null;
  visit_id?: number | null;
}

export interface EvolutionTreatmentSummary {
  name: string;
  count: number;
  last_date: string;
}

export interface PatientEvolutionPayload {
  patient_id: number;
  summary: {
    completed_visits_count: number;
    first_visit_date: string | null;
    last_visit_date: string | null;
    followup_span_days: number | null;
    days_since_last_visit: number | null;
    pending_drafts_count: number;
  };
  metrics: {
    dolor_eva: EvolutionMetricTriple<number>;
    lesion: EvolutionMetricTriple<EvolutionLesionValue>;
    glucosa_capilar: EvolutionMetricTriple<number>;
    presion_arterial: EvolutionMetricTriple<string>;
    riesgo_nivel: EvolutionMetricTriple<'bajo' | 'moderado' | 'alto'>;
    sensibilidad_protectora: EvolutionMetricTriple<'conservada' | 'alterada'>;
  };
  photos: {
    items: EvolutionPhotoItem[];
    highlights: {
      first: EvolutionPhotoItem | null;
      milestone: EvolutionPhotoItem | null;
      latest: EvolutionPhotoItem | null;
    };
  };
  foot_map: {
    findings: EvolutionFootFinding[];
    zones: EvolutionZoneSummary[];
    counts: {
      resuelto: number;
      persistente: number;
      nuevo: number;
      pendiente_reevaluacion: number;
      total: number;
    };
  };
  open_referrals: EvolutionReferralItem[];
  referrals: EvolutionReferralItem[];
  pending_today: EvolutionPendingItem[];
  treatments: EvolutionTreatmentSummary[];
  latest_recommendations: {
    text: string;
    date: string;
    visit_id: number;
    is_from_latest_visit: boolean;
  } | null;
}

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso.slice(0, 10)}T00:00:00`);
  const b = new Date(`${toIso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24)));
}

function parsePodograma(jsonStr: string | null): PodogramaData {
  if (!jsonStr) return { markers: [], observaciones: '' };
  try {
    const parsed = JSON.parse(jsonStr) as PodogramaData;
    return {
      markers: Array.isArray(parsed.markers) ? parsed.markers : [],
      observaciones: typeof parsed.observaciones === 'string' ? parsed.observaciones : '',
    };
  } catch {
    return { markers: [], observaciones: '' };
  }
}

function parseProcedures(jsonStr: string | null): string[] {
  if (!jsonStr) return [];
  try {
    const parsed = JSON.parse(jsonStr);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function parseDiabetic(jsonStr: string | null | undefined): DiabeticFootAssessment | null {
  if (!jsonStr) return null;
  try {
    const parsed = JSON.parse(jsonStr) as DiabeticFootAssessment;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * C12: Formats up to 2 significant decimals without trailing zeroes
 * (e.g., 0.04 -> "0.04", 1.50 -> "1.5", 2 -> "2") and always prints explicit dimension labels
 * (Largo / Ancho / Profundidad) so partial/depth-only measurements are unambiguous.
 */
function formatDecimalPrecision(n: number): string {
  const rounded = Number(n.toFixed(2));
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(2).replace(/\.?0+$/, '');
}

function formatDimensions(
  largo: number | null | undefined,
  ancho: number | null | undefined,
  profundidad: number | null | undefined,
  scope: 'lesion' | 'visit'
): EvolutionLesionValue | null {
  const l = largo !== null && largo !== undefined && Number.isFinite(largo) ? Number(largo) : null;
  const a = ancho !== null && ancho !== undefined && Number.isFinite(ancho) ? Number(ancho) : null;
  const p =
    profundidad !== null && profundidad !== undefined && Number.isFinite(profundidad)
      ? Number(profundidad)
      : null;

  if (l === null && a === null && p === null) return null;
  const dims: string[] = [];
  if (l !== null) dims.push(`Largo ${formatDecimalPrecision(l)}`);
  if (a !== null) dims.push(`Ancho ${formatDecimalPrecision(a)}`);
  if (p !== null) dims.push(`Profundidad ${formatDecimalPrecision(p)}`);
  return {
    largo_cm: l,
    ancho_cm: a,
    profundidad_cm: p,
    formatted: `${dims.join(' × ')} cm`,
    scope,
  };
}

function formatLesionMeasurement(v: VisitRecord): EvolutionLesionValue | null {
  return formatDimensions(v.lesion_largo_cm, v.lesion_ancho_cm, v.lesion_profundidad_cm, 'visit');
}

function formatMarkerMeasurement(m: PodogramaMarkerMeasurement | undefined): EvolutionLesionValue | null {
  if (!m) return null;
  return formatDimensions(m.largo_cm, m.ancho_cm, m.profundidad_cm, 'lesion');
}

function buildMetricTriple<T>(points: EvolutionMetricPoint<T>[]): EvolutionMetricTriple<T> {
  if (points.length === 0) {
    return { first: null, previous: null, latest: null, count: 0 };
  }
  if (points.length === 1) {
    return { first: points[0], previous: null, latest: points[0], count: 1 };
  }
  return {
    first: points[0],
    previous: points[points.length - 2],
    latest: points[points.length - 1],
    count: points.length,
  };
}

export function normalizeZoneKey(zone: string | null | undefined): string {
  const trimmed = (zone ?? '').trim();
  return (trimmed || 'Zona marcada').replace(/\s+/g, ' ');
}

const STATUS_SEVERITY_ORDER: Record<EvolutionFindingStatus, number> = {
  persistente: 4,
  nuevo: 3,
  pendiente_reevaluacion: 2,
  resuelto: 1,
};

const RISK_SEVERITY_ORDER: Record<'bajo' | 'moderado' | 'alto', number> = {
  bajo: 1,
  moderado: 2,
  alto: 3,
};

const LEGACY_CLUSTER_RADIUS = 10; // <= 10% Euclidean coordinate distance on 0..100 foot canvas

interface ResolutionDbRow {
  id: number;
  patient_id: number;
  finding_key: string;
  foot: PodogramaFoot;
  view: PodogramaView;
  zone: string;
  finding_type: string;
  status: EvolutionResolutionStatus;
  resolved_by: number | null;
  resolved_by_name: string | null;
  resolved_at: string;
  source_visit_id: number | null;
  source_visit_fecha: string | null;
  nota: string | null;
}

interface ReferralFollowupDbRow {
  id: number;
  patient_id: number;
  visit_id: number;
  referral_version: number;
  referral_issuance_id: string | null;
  referral_text_hash: string | null;
  referral_snapshot: string | null;
  status: ReferralFollowupStatus;
  outcome_note: string | null;
  updated_by: number | null;
  updated_by_name: string | null;
  updated_at: string;
}

/**
 * Synthesizes a patient's complete Historia Clínica Evolutiva from completed clinical visits,
 * podograma markers (preserving individual lesion identity), clinical photos (anatomically scoped),
 * valid risk assessments, orthotic orders, persistent open referrals, and clinician-confirmed
 * finding resolutions. Strictly excludes voided visits and unsigned 'borrador' drafts.
 */
export function buildPatientEvolution(patientId: number): PatientEvolutionPayload | null {
  const db = getDb();
  const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId) as
    | PatientRecord
    | undefined;
  if (!patient) return null;

  const todayIso = getLocalTodayIso();

  // Chronological order strictly by clinical date (`fecha`), using `id` only as same-day tie-breaker
  const completedVisits = db
    .prepare(
      `SELECT * FROM visits
       WHERE patient_id = ? AND ${COMPLETED_VISIT_CONDITION}
       ORDER BY fecha ASC, id ASC`
    )
    .all(patientId) as VisitRecord[];

  const pendingDraftsRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM visits
       WHERE patient_id = ?
         AND COALESCE(anulada, 0) = 0
         AND estado_clinico = 'borrador'`
    )
    .get(patientId) as { cnt: number };

  const firstVisit = completedVisits[0] ?? null;
  const latestVisit = completedVisits[completedVisits.length - 1] ?? null;

  // Chronological photos from completed visits ONLY — url matches registered /api/visits/photos/:id/file
  const photoRows = db
    .prepare(
      `SELECT vp.*, v.fecha AS visit_fecha
       FROM visit_photos vp
       INNER JOIN visits v ON v.id = vp.visit_id
       WHERE vp.patient_id = ?
         AND v.patient_id = ?
         AND ${completedVisitSql('v')}
       ORDER BY v.fecha ASC, vp.id ASC`
    )
    .all(patientId, patientId) as (VisitPhotoRecord & { visit_fecha: string })[];

  const photosByVisit = new Map<number, EvolutionPhotoItem[]>();
  const allPhotos: EvolutionPhotoItem[] = photoRows.map((p) => {
    const item: EvolutionPhotoItem = {
      id: p.id,
      visit_id: p.visit_id,
      fecha: p.visit_fecha,
      momento: p.momento,
      nota: p.nota,
      url: `/api/visits/photos/${p.id}/file`,
      file_path: p.file_path,
      finding_key: p.finding_key ?? null,
      anatomical_zone: p.anatomical_zone ?? null,
      finding_link_review_needed: Number(p.finding_link_review_needed ?? 0),
      finding_link_review_reason: p.finding_link_review_reason ?? null,
      created_at: p.created_at,
    };
    const bucket = photosByVisit.get(p.visit_id) ?? [];
    bucket.push(item);
    photosByVisit.set(p.visit_id, bucket);
    return item;
  });

  const photoHighlights = {
    first: allPhotos[0] ?? null,
    milestone:
      allPhotos.length >= 3
        ? allPhotos[Math.floor((allPhotos.length - 1) / 2)]
        : null,
    latest: allPhotos.length >= 2 ? allPhotos[allPhotos.length - 1] : null,
  };

  // Clinical metrics evolution (strictly non-null recorded values — never coerced to 0)
  const evaPoints: EvolutionMetricPoint<number>[] = [];
  const lesionPoints: EvolutionMetricPoint<EvolutionLesionValue>[] = [];
  const glucosaPoints: EvolutionMetricPoint<number>[] = [];
  const paPoints: EvolutionMetricPoint<string>[] = [];
  const riesgoByVisitId = new Map<number, EvolutionMetricPoint<'bajo' | 'moderado' | 'alto'>>();
  const riesgoTimeline: EvolutionMetricPoint<'bajo' | 'moderado' | 'alto'>[] = [];
  const sensibilidadPoints: EvolutionMetricPoint<'conservada' | 'alterada'>[] = [];

  const treatmentMap = new Map<string, { name: string; count: number; last_date: string }>();

  for (const v of completedVisits) {
    if (v.dolor_eva !== null && v.dolor_eva !== undefined && Number.isFinite(v.dolor_eva)) {
      evaPoints.push({ value: Number(v.dolor_eva), date: v.fecha, visit_id: v.id, source: 'visit' });
    }
    const lesion = formatLesionMeasurement(v);
    if (lesion) {
      lesionPoints.push({ value: lesion, date: v.fecha, visit_id: v.id, source: 'visit' });
    }
    if (
      v.glucosa_capilar !== null &&
      v.glucosa_capilar !== undefined &&
      Number.isFinite(v.glucosa_capilar)
    ) {
      glucosaPoints.push({
        value: Number(v.glucosa_capilar),
        date: v.fecha,
        visit_id: v.id,
        source: 'visit',
      });
    }
    if (typeof v.presion_arterial === 'string' && v.presion_arterial.trim()) {
      paPoints.push({
        value: v.presion_arterial.trim(),
        date: v.fecha,
        visit_id: v.id,
        source: 'visit',
      });
    }

    const pie = parseDiabetic(v.pie_diabetico_json ?? null);
    if (pie?.riesgo_nivel && ['bajo', 'moderado', 'alto'].includes(pie.riesgo_nivel)) {
      const level = pie.riesgo_nivel as 'bajo' | 'moderado' | 'alto';
      const pt: EvolutionMetricPoint<'bajo' | 'moderado' | 'alto'> = {
        value: level,
        recorded_value: level,
        escalation_source: null,
        date: v.fecha,
        visit_id: v.id,
        source: 'visit',
      };
      riesgoTimeline.push(pt);
      riesgoByVisitId.set(v.id, pt);
    }

    for (const proc of parseProcedures(v.procedimientos_json)) {
      const key = proc.toLowerCase();
      const existing = treatmentMap.get(key);
      if (existing) {
        existing.count += 1;
        if (v.fecha >= existing.last_date) existing.last_date = v.fecha;
      } else {
        treatmentMap.set(key, { name: proc, count: 1, last_date: v.fecha });
      }
    }
  }

  // C09: Filter linked risk_assessments using shared validRiskAssessmentConditionSql:
  // exclude assessments linked to voided (anulada=1) or unsigned draft ('borrador') visits!
  const riskRows = db
    .prepare(
      `SELECT ra.id, ra.visit_id, ra.fecha, ra.sensibilidad_conservada
       FROM risk_assessments ra
       LEFT JOIN visits v ON v.id = ra.visit_id
       WHERE ra.patient_id = ?
         AND ${validRiskAssessmentConditionSql('ra', 'v')}
       ORDER BY ra.fecha ASC, ra.id ASC`
    )
    .all(patientId) as Array<{
    id: number;
    visit_id: number | null;
    fecha: string;
    sensibilidad_conservada: number | null;
  }>;

  // Separate protective sensitivity metric (v1.6.2 Fix #7) + visit_id-scoped escalation (C10):
  // NEVER coerce sensibilidad_conservada = 1 into riesgo_nivel = 'bajo'!
  // Only sensibilidad_conservada = 0 may ESCALATE risk to 'alto', matched strictly by visit_id when linked
  // so Visit 2's risk assessment NEVER mutates Visit 1 on the same day.
  for (const r of riskRows) {
    if (r.sensibilidad_conservada === 0 || r.sensibilidad_conservada === 1) {
      sensibilidadPoints.push({
        value: r.sensibilidad_conservada === 1 ? 'conservada' : 'alterada',
        date: r.fecha,
        visit_id: r.visit_id ?? null,
        source: 'risk_assessment',
      });
    }
    if (r.sensibilidad_conservada === 0) {
      if (r.visit_id !== null) {
        const linkedVisitPt = riesgoByVisitId.get(r.visit_id);
        if (linkedVisitPt) {
          if (RISK_SEVERITY_ORDER[linkedVisitPt.value] < RISK_SEVERITY_ORDER.alto) {
            linkedVisitPt.value = 'alto';
            linkedVisitPt.escalation_source = 'risk_assessment';
          }
        } else {
          const escalatedPt: EvolutionMetricPoint<'bajo' | 'moderado' | 'alto'> = {
            value: 'alto',
            recorded_value: 'alto',
            escalation_source: 'risk_assessment',
            date: r.fecha,
            visit_id: r.visit_id,
            source: 'risk_assessment',
          };
          riesgoTimeline.push(escalatedPt);
          riesgoByVisitId.set(r.visit_id, escalatedPt);
        }
      } else {
        // Standalone risk assessment (visit_id IS NULL): add standalone high-risk entry without mutating unrelated visits
        riesgoTimeline.push({
          value: 'alto',
          recorded_value: 'alto',
          escalation_source: 'risk_assessment',
          date: r.fecha,
          visit_id: null,
          source: 'risk_assessment',
        });
      }
    }
  }
  riesgoTimeline.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.visit_id ?? Number.MAX_SAFE_INTEGER) - (b.visit_id ?? Number.MAX_SAFE_INTEGER)
  );

  // Load explicit clinician resolutions (including source_visit_fecha for chronology-only recurrence!)
  const resolutionRows = db
    .prepare(
      `SELECT r.*, u.nombre_completo AS resolved_by_name, sv.fecha AS source_visit_fecha
       FROM podograma_finding_resolutions r
       LEFT JOIN users u ON u.id = r.resolved_by
       LEFT JOIN visits sv ON sv.id = r.source_visit_id
       WHERE r.patient_id = ?`
    )
    .all(patientId) as ResolutionDbRow[];

  const resolutionByKey = new Map<string, ResolutionDbRow>();
  for (const row of resolutionRows) {
    resolutionByKey.set(row.finding_key, row);
  }

  // Aggregate podograma markers chronologically across completed visits with persistent individual lesion identity
  interface FindingOccurrence {
    visit_id: number;
    fecha: string;
    visit_timestamp: string | null;
  }

  interface FindingAccumulator {
    key: string;
    lesion_id: string | null;
    foot: PodogramaFoot;
    view: PodogramaView;
    zone: string;
    zoneNorm: string;
    finding_type: PodogramaFindingType;
    x: number;
    y: number;
    first_date: string;
    last_date: string;
    last_visit_id: number;
    occurrences_count: number;
    in_latest_visit: boolean;
    in_prior_visit: boolean;
    notes: string[];
    occurrences: FindingOccurrence[];
    history: EvolutionZoneHistoryEntry[];
  }

  const findingAccum = new Map<string, FindingAccumulator>();
  const zoneHistoryMap = new Map<
    string,
    {
      zone_key: string;
      foot: PodogramaFoot;
      view: PodogramaView;
      zone: string;
      x: number;
      y: number;
      history: EvolutionZoneHistoryEntry[];
    }
  >();

  for (const v of completedVisits) {
    const podo = parsePodograma(v.podograma_json);
    const procs = parseProcedures(v.procedimientos_json);
    const visitLesion = formatLesionMeasurement(v);
    const rawVisitPhotos = photosByVisit.get(v.id) ?? [];
    const visitTimestamp = v.signed_at || v.created_at || null;

    const isLatest = latestVisit !== null && v.id === latestVisit.id;
    const claimedKeysInThisVisit = new Set<string>();

    const markersList = podo.markers as PodogramaMarker[];
    for (let mIdx = 0; mIdx < markersList.length; mIdx++) {
      const rawMarker = markersList[mIdx];
      if (!rawMarker || !rawMarker.foot || !rawMarker.view || !rawMarker.type) continue;
      const zoneDisplay = normalizeZoneKey(rawMarker.zone);
      const zoneNorm = zoneDisplay.toLowerCase();
      const baseLegacyKey = `${rawMarker.foot}|${rawMarker.view}|${zoneNorm}|${rawMarker.type}`;
      const zKey = `${rawMarker.foot}|${rawMarker.view}|${zoneNorm}`;

      // C03: Stable individual lesion identity without chronological slot shifting:
      // 1) Explicit marker.lesion_id -> stable key `lesion:<id>`
      // 2) Legacy marker without lesion_id -> spatial cluster within <= 10% of existing unclaimed legacy marker,
      //    otherwise derive an IMMUTABLE coordinate-anchored key (`legacy:<base>@<x>,<y>`) instead of a mutable
      //    slot counter so inserting a backdated earlier visit at x=75 can NEVER shift or steal x=20's key!
      let resolvedKey: string;
      const explicitLesionId =
        typeof rawMarker.lesion_id === 'string' && rawMarker.lesion_id.trim()
          ? rawMarker.lesion_id.trim()
          : null;

      if (explicitLesionId) {
        let candidate = `lesion:${explicitLesionId}`;
        if (claimedKeysInThisVisit.has(candidate)) {
          let dupIdx = 2;
          while (claimedKeysInThisVisit.has(`${candidate}#${dupIdx}`)) dupIdx++;
          candidate = `${candidate}#${dupIdx}`;
        }
        resolvedKey = candidate;
      } else {
        // Look for an unclaimed existing lesion in same (foot, view, zone, type) within spatial radius
        let bestMatchKey: string | null = null;
        let bestDist = Infinity;
        for (const acc of findingAccum.values()) {
          if (
            acc.lesion_id === null &&
            acc.foot === rawMarker.foot &&
            acc.view === rawMarker.view &&
            acc.zoneNorm === zoneNorm &&
            acc.finding_type === rawMarker.type &&
            !claimedKeysInThisVisit.has(acc.key)
          ) {
            const dist = Math.hypot(acc.x - rawMarker.x, acc.y - rawMarker.y);
            if (dist <= LEGACY_CLUSTER_RADIUS && dist < bestDist) {
              bestDist = dist;
              bestMatchKey = acc.key;
            }
          }
        }

        if (bestMatchKey) {
          resolvedKey = bestMatchKey;
        } else {
          const qX = Math.round(rawMarker.x);
          const qY = Math.round(rawMarker.y);
          let candidate = `legacy:${baseLegacyKey}@${qX},${qY}`;
          if (claimedKeysInThisVisit.has(candidate) || findingAccum.has(candidate)) {
            candidate = `${candidate}#v${v.id}-${mIdx}`;
          }
          resolvedKey = candidate;
        }
      }

      claimedKeysInThisVisit.add(resolvedKey);

      // Anatomically scoped photos & measurements (v1.6.2 Fix #3 + C11):
      // NEVER attach a photo tagged for Zone A onto Zone B, AND never let a bare unqualified zone
      // string (like "Talón" without foot|view|) match both feet — treat bare strings as visit-wide!
      const lesionMeasurement = formatMarkerMeasurement(rawMarker.measurement);
      const lesionPhotos: EvolutionScopedPhotoRef[] = [];
      const unlinkedVisitPhotos: EvolutionScopedPhotoRef[] = [];

      for (const ph of rawVisitPhotos) {
        const phKey = ph.finding_key?.trim() || null;
        const phZoneRaw = ph.anatomical_zone ? ph.anatomical_zone.trim() : null;

        // C03 (v1.6.11): Hold photos flagged for lesion-link review (e.g., v1.6.9 multi-lesion reversed order)
        // out of confirmed lesion_photos so they are NEVER silently displayed under the wrong lesion!
        if (ph.finding_link_review_needed === 1) {
          unlinkedVisitPhotos.push({
            id: ph.id,
            momento: ph.momento,
            url: ph.url,
            nota: ph.nota,
            scope: 'visit',
            finding_link_review_needed: 1,
            finding_link_review_reason: ph.finding_link_review_reason ?? null,
          });
          continue;
        }

        if (phKey) {
          // Explicitly linked to a finding_key -> ONLY attach to that exact finding!
          if (phKey === resolvedKey) {
            lesionPhotos.push({
              id: ph.id,
              momento: ph.momento,
              url: ph.url,
              nota: ph.nota,
              scope: 'lesion',
            });
          }
        } else if (phZoneRaw && /^(izquierdo|derecho)\|(dorsal|plantar)\|.+$/i.test(phZoneRaw)) {
          // C11: Fully qualified foot|view|zone composite -> ONLY attach to exact matching foot+view+zone!
          const parts = phZoneRaw.split('|');
          const normComposite = `${parts[0].trim().toLowerCase()}|${parts[1].trim().toLowerCase()}|${normalizeZoneKey(
            parts.slice(2).join('|')
          ).toLowerCase()}`;
          if (normComposite === zKey) {
            lesionPhotos.push({
              id: ph.id,
              momento: ph.momento,
              url: ph.url,
              nota: ph.nota,
              scope: 'lesion',
            });
          }
        } else {
          // Unlinked OR bare unqualified zone string (lacking foot & view) -> strictly visit-wide!
          unlinkedVisitPhotos.push({
            id: ph.id,
            momento: ph.momento,
            url: ph.url,
            nota: ph.nota,
            scope: 'visit',
          });
        }
      }

      const historyEntry: EvolutionZoneHistoryEntry = {
        visit_id: v.id,
        fecha: v.fecha,
        finding_key: resolvedKey,
        finding_type: rawMarker.type,
        note: rawMarker.note ?? null,
        x: rawMarker.x,
        y: rawMarker.y,
        procedimientos: procs,
        lesion_measurement: lesionMeasurement,
        visit_lesion: visitLesion,
        lesion_photos: lesionPhotos,
        visit_photos: unlinkedVisitPhotos,
      };

      let acc = findingAccum.get(resolvedKey);
      if (!acc) {
        acc = {
          key: resolvedKey,
          lesion_id: explicitLesionId,
          foot: rawMarker.foot,
          view: rawMarker.view,
          zone: zoneDisplay,
          zoneNorm,
          finding_type: rawMarker.type,
          x: rawMarker.x,
          y: rawMarker.y,
          first_date: v.fecha,
          last_date: v.fecha,
          last_visit_id: v.id,
          occurrences_count: 1,
          in_latest_visit: isLatest,
          in_prior_visit: !isLatest,
          notes: rawMarker.note ? [rawMarker.note] : [],
          occurrences: [{ visit_id: v.id, fecha: v.fecha, visit_timestamp: visitTimestamp }],
          history: [historyEntry],
        };
        findingAccum.set(resolvedKey, acc);
      } else {
        acc.occurrences_count += 1;
        acc.occurrences.push({ visit_id: v.id, fecha: v.fecha, visit_timestamp: visitTimestamp });
        acc.history.push(historyEntry);

        // Update latest occurrence strictly by clinical date `fecha` (id only breaks same-date ties)
        if (v.fecha > acc.last_date || (v.fecha === acc.last_date && v.id > acc.last_visit_id)) {
          acc.last_date = v.fecha;
          acc.last_visit_id = v.id;
          acc.x = rawMarker.x;
          acc.y = rawMarker.y;
          acc.zone = zoneDisplay;
        }
        if (v.fecha < acc.first_date) {
          acc.first_date = v.fecha;
        }
        if (isLatest) acc.in_latest_visit = true;
        else acc.in_prior_visit = true;
        if (rawMarker.note && !acc.notes.includes(rawMarker.note)) {
          acc.notes.push(rawMarker.note);
        }
      }

      let zEntry = zoneHistoryMap.get(zKey);
      if (!zEntry) {
        zEntry = {
          zone_key: zKey,
          foot: rawMarker.foot,
          view: rawMarker.view,
          zone: zoneDisplay,
          x: rawMarker.x,
          y: rawMarker.y,
          history: [],
        };
        zoneHistoryMap.set(zKey, zEntry);
      } else {
        zEntry.x = rawMarker.x;
        zEntry.y = rawMarker.y;
      }

      zEntry.history.push(historyEntry);
    }
  }

  // Classify each individual lesion finding into one of 4 clinical evolution statuses
  const findings: EvolutionFootFinding[] = [];
  const counts = {
    resuelto: 0,
    persistente: 0,
    nuevo: 0,
    pendiente_reevaluacion: 0,
    total: 0,
  };

  for (const acc of findingAccum.values()) {
    const resRow = resolutionByKey.get(acc.key) ?? null;
    const resolutionInfo: EvolutionResolutionInfo | null = resRow
      ? {
          id: resRow.id,
          finding_key: resRow.finding_key,
          status: resRow.status,
          resolved_by: resRow.resolved_by,
          resolved_by_name: resRow.resolved_by_name ?? null,
          resolved_at: resRow.resolved_at,
          source_visit_id: resRow.source_visit_id,
          nota: resRow.nota,
        }
      : null;

    // Chronology-only recurrence detection (v1.6.2 Fix #4):
    // A resolved finding recurs ONLY if a completed visit containing this finding occurred
    // strictly AFTER the resolution anchor date (max(source_visit.fecha, resolved_at_date)),
    // OR on the exact same date after the resolution timestamp/source visit.
    // Backdated historical visits (e.g., entering January after resolving August) NEVER reopen it!
    let hasRecurred = false;
    if (resRow && (resRow.status === 'resuelto' || resRow.status === 'pendiente_reevaluacion')) {
      const resolvedDateIso = (resRow.resolved_at || '').slice(0, 10);
      const sourceFecha = (resRow.source_visit_fecha || '').slice(0, 10);
      const anchorDate =
        sourceFecha && resolvedDateIso
          ? sourceFecha > resolvedDateIso
            ? sourceFecha
            : resolvedDateIso
          : sourceFecha || resolvedDateIso;

      for (const occ of acc.occurrences) {
        if (anchorDate && occ.fecha > anchorDate) {
          hasRecurred = true;
          break;
        }
        if (anchorDate && occ.fecha === anchorDate) {
          const tsNewer = Boolean(
            occ.visit_timestamp && resRow.resolved_at && occ.visit_timestamp > resRow.resolved_at
          );
          const sameSecNewerVisit = Boolean(
            resRow.source_visit_id !== null &&
              occ.visit_id > resRow.source_visit_id &&
              (!occ.visit_timestamp ||
                !resRow.resolved_at ||
                occ.visit_timestamp >= resRow.resolved_at)
          );
          if (tsNewer || sameSecNewerVisit) {
            hasRecurred = true;
            break;
          }
        }
      }
    }

    let status: EvolutionFindingStatus;
    if (resRow?.status === 'resuelto' && !hasRecurred) {
      status = 'resuelto';
    } else if (resRow?.status === 'persistente') {
      status = 'persistente';
    } else if (resRow?.status === 'pendiente_reevaluacion' && !hasRecurred) {
      status = 'pendiente_reevaluacion';
    } else if (acc.in_latest_visit && acc.in_prior_visit) {
      status = 'persistente';
    } else if (acc.in_latest_visit) {
      status = 'nuevo';
    } else {
      status = 'pendiente_reevaluacion';
    }

    counts[status] += 1;
    counts.total += 1;

    const sortedHistory = [...acc.history].sort(
      (a, b) => b.fecha.localeCompare(a.fecha) || b.visit_id - a.visit_id
    );

    findings.push({
      key: acc.key,
      lesion_id: acc.lesion_id,
      foot: acc.foot,
      view: acc.view,
      zone: acc.zone,
      finding_type: acc.finding_type,
      status,
      x: acc.x,
      y: acc.y,
      first_date: acc.first_date,
      last_date: acc.last_date,
      last_visit_id: acc.last_visit_id,
      occurrences_count: acc.occurrences_count,
      in_latest_visit: acc.in_latest_visit,
      notes: acc.notes,
      resolution: resolutionInfo,
      history: sortedHistory,
    });
  }

  findings.sort(
    (a, b) =>
      STATUS_SEVERITY_ORDER[b.status] - STATUS_SEVERITY_ORDER[a.status] ||
      b.last_date.localeCompare(a.last_date)
  );

  // Build grouped zone summaries for interactive foot map side panel
  const zones: EvolutionZoneSummary[] = [];
  for (const z of zoneHistoryMap.values()) {
    const zoneFindings = findings.filter(
      (f) =>
        f.foot === z.foot &&
        f.view === z.view &&
        normalizeZoneKey(f.zone).toLowerCase() === normalizeZoneKey(z.zone).toLowerCase()
    );
    let primaryStatus: EvolutionFindingStatus = 'resuelto';
    for (const f of zoneFindings) {
      if (STATUS_SEVERITY_ORDER[f.status] > STATUS_SEVERITY_ORDER[primaryStatus]) {
        primaryStatus = f.status;
      }
    }
    zones.push({
      zone_key: z.zone_key,
      foot: z.foot,
      view: z.view,
      zone: z.zone,
      x: z.x,
      y: z.y,
      primary_status: primaryStatus,
      findings: zoneFindings,
      history: [...z.history].sort((a, b) => b.fecha.localeCompare(a.fecha) || b.visit_id - a.visit_id),
    });
  }

  // C06: Versioned clinical follow-up for ALL completed-visit medical referrals.
  // Only a follow-up row whose referral_text_hash matches the visit's CURRENT referencia_medica
  // satisfies the current referral; superseded prior referral outcomes stay preserved in previous_outcomes[].
  const referralFollowupRows = db
    .prepare(
      `SELECT f.*, u.nombre_completo AS updated_by_name
       FROM clinical_referral_followups f
       LEFT JOIN users u ON u.id = f.updated_by
       WHERE f.patient_id = ?
       ORDER BY f.referral_version DESC, f.id DESC`
    )
    .all(patientId) as ReferralFollowupDbRow[];

  const followupsByVisit = new Map<number, ReferralFollowupDbRow[]>();
  for (const row of referralFollowupRows) {
    const list = followupsByVisit.get(row.visit_id) ?? [];
    list.push(row);
    followupsByVisit.set(row.visit_id, list);
  }

  const allReferrals: EvolutionReferralItem[] = [];
  for (let i = completedVisits.length - 1; i >= 0; i--) {
    const v = completedVisits[i];
    const refText = v.referencia_medica?.trim();
    if (!refText) continue;
    const currentHash = computeReferralTextHash(refText);
    const currentIssuanceId = v.referral_issuance_id ?? null;
    const visitFollowups = followupsByVisit.get(v.id) ?? [];
    // C06: Match strictly by explicit referral_issuance_id when set (so re-issuing identical text
    // starts a fresh 'pendiente' cycle while keeping ALL prior closed outcomes in previous_outcomes[]).
    const matchingRow = currentIssuanceId
      ? visitFollowups.find((f) => f.referral_issuance_id === currentIssuanceId)
      : visitFollowups.find((f) => f.referral_text_hash && f.referral_text_hash === currentHash);
    const priorOutcomes: EvolutionReferralOutcomeHistory[] = visitFollowups
      .filter((f) => f !== matchingRow)
      .map((f) => ({
        referral_version: f.referral_version,
        referral_issuance_id: f.referral_issuance_id ?? null,
        referral_snapshot: f.referral_snapshot ?? null,
        status: f.status,
        outcome_note: f.outcome_note ?? null,
        updated_by: f.updated_by ?? null,
        updated_by_name: f.updated_by_name ?? null,
        updated_at: f.updated_at ?? null,
      }));

    allReferrals.push({
      visit_id: v.id,
      fecha: v.fecha,
      referencia_medica: refText,
      referral_issuance_id: currentIssuanceId,
      status: matchingRow?.status ?? 'pendiente',
      outcome_note: matchingRow?.outcome_note ?? null,
      updated_by: matchingRow?.updated_by ?? null,
      updated_by_name: matchingRow?.updated_by_name ?? null,
      updated_at: matchingRow?.updated_at ?? null,
      ...(priorOutcomes.length > 0 ? { previous_outcomes: priorOutcomes } : {}),
    });
  }
  const openReferrals = allReferrals.filter((r) => r.status === 'pendiente');

  // "Pendiente para hoy" actionable clinical reminders
  const pendingToday: EvolutionPendingItem[] = [];

  const activeUlcers = findings.filter((f) => f.finding_type === 'ulcera' && f.status !== 'resuelto');
  if (activeUlcers.length > 0) {
    const zonesList = activeUlcers
      .map((u, i) => `${u.zone} (${u.foot === 'derecho' ? 'PD' : 'PI'}${activeUlcers.length > 1 ? ` #${i + 1}` : ''})`)
      .join(', ');
    pendingToday.push({
      id: 'active-ulcers',
      category: 'ulcera',
      severity: 'high',
      title: `Úlcera / herida activa sin confirmación de cierre (${activeUlcers.length})`,
      detail: `Revalorar tamaño, bordes y perfusión en: ${zonesList}.`,
      date: activeUlcers[0].last_date,
    });
  }

  // Every unresolved referral across ALL completed visits remains visible until closed/attended!
  for (const ref of openReferrals) {
    pendingToday.push({
      id: `referral-${ref.visit_id}`,
      category: 'referencia',
      severity: 'high',
      title: `Referencia médica pendiente de seguimiento (${ref.fecha})`,
      detail: ref.referencia_medica,
      date: ref.fecha,
      visit_id: ref.visit_id,
    });
  }

  const pendingReeval = findings.filter((f) => f.status === 'pendiente_reevaluacion');
  if (pendingReeval.length > 0) {
    const preview = pendingReeval
      .slice(0, 4)
      .map((f) => `${f.zone} (${f.foot === 'derecho' ? 'PD' : 'PI'})`)
      .join(', ');
    pendingToday.push({
      id: 'pending-reevaluation',
      category: 'reevaluacion',
      severity: 'medium',
      title: `${pendingReeval.length} hallazgo(s) pendiente(s) de reevaluación`,
      detail: `Registrados en consultas previas sin confirmación de resolución: ${preview}${
        pendingReeval.length > 4 ? '…' : ''
      }.`,
      date: pendingReeval[0].last_date,
    });
  }

  // C03 (v1.6.11): Surface any clinical photo held for lesion-link review in pending_today
  const photosNeedingReview = allPhotos.filter((ph) => ph.finding_link_review_needed === 1);
  for (const ph of photosNeedingReview) {
    pendingToday.push({
      id: `photo-link-review-${ph.id}`,
      category: 'reevaluacion',
      severity: 'high',
      title: `Confirmar vínculo fotográfico de lesión (Foto #${ph.id})`,
      detail:
        ph.finding_link_review_reason ||
        'Foto retenida para verificación clínica de lesión antes de asociarla a un punto específico.',
      date: ph.fecha,
      visit_id: ph.visit_id,
    });
  }

  // Pending orthotic orders
  const pendingOrthotics = db
    .prepare(
      `SELECT id, tipo, fecha_orden, fecha_entrega_estimada, estado FROM orthotic_orders
       WHERE patient_id = ? AND estado != 'entregada'
       ORDER BY fecha_orden DESC, id DESC`
    )
    .all(patientId) as Array<{
    id: number;
    tipo: string;
    fecha_orden: string;
    fecha_entrega_estimada: string | null;
    estado: string;
  }>;

  for (const ord of pendingOrthotics) {
    const stageLabels: Record<string, string> = {
      molde: 'Molde tomado (pendiente enviar a laboratorio)',
      laboratorio: 'En fabricación en laboratorio',
      lista: 'Lista en clínica para entrega y prueba',
    };
    pendingToday.push({
      id: `orthotic-${ord.id}`,
      category: 'plantillas',
      severity: ord.estado === 'lista' ? 'high' : 'medium',
      title: `Órtesis / Plantilla: ${ord.tipo}`,
      detail: `${stageLabels[ord.estado] ?? ord.estado}${
        ord.fecha_entrega_estimada ? ` · Entrega est.: ${ord.fecha_entrega_estimada}` : ''
      }`,
      date: ord.fecha_orden,
    });
  }

  if (latestVisit?.recomendaciones && latestVisit.recomendaciones.trim()) {
    pendingToday.push({
      id: `recommendations-${latestVisit.id}`,
      category: 'recomendaciones',
      severity: 'info',
      title: 'Revisar apego a indicaciones de última consulta',
      detail: latestVisit.recomendaciones.trim(),
      date: latestVisit.fecha,
      visit_id: latestVisit.id,
    });
  }

  // Semiannual Factor de Riesgo due reminder (180 days) — computed strictly from VALID risk_assessments!
  const latestRisk = riskRows[riskRows.length - 1] ?? null;
  if (!latestRisk) {
    pendingToday.push({
      id: 'risk-assessment-due',
      category: 'factor_riesgo',
      severity: patient.tiene_diabetes === 1 ? 'high' : 'medium',
      title: 'Evaluación inicial de Factor de Riesgo pendiente',
      detail:
        'Aún no se registra evaluación de sensibilidad protectora (monofilamento, diapasón y pulsos).',
      date: null,
    });
  } else {
    const daysSinceRisk = daysBetweenIso(latestRisk.fecha, todayIso);
    if (daysSinceRisk >= 180) {
      pendingToday.push({
        id: 'risk-assessment-due',
        category: 'factor_riesgo',
        severity: patient.tiene_diabetes === 1 ? 'high' : 'medium',
        title: `Reevaluación semestral de Factor de Riesgo vencida (${daysSinceRisk} días)`,
        detail: `Última evaluación realizada el ${latestRisk.fecha}. Corresponde repetir cada 6 meses.`,
        date: latestRisk.fecha,
      });
    }
  }

  const treatments: EvolutionTreatmentSummary[] = Array.from(treatmentMap.values()).sort(
    (a, b) => b.count - a.count || b.last_date.localeCompare(a.last_date)
  );

  let latestRecommendations: {
    text: string;
    date: string;
    visit_id: number;
    is_from_latest_visit: boolean;
  } | null = null;
  for (let i = completedVisits.length - 1; i >= 0; i--) {
    const rec = completedVisits[i].recomendaciones?.trim();
    if (rec) {
      latestRecommendations = {
        text: rec,
        date: completedVisits[i].fecha,
        visit_id: completedVisits[i].id,
        is_from_latest_visit: Boolean(latestVisit && completedVisits[i].id === latestVisit.id),
      };
      break;
    }
  }

  return {
    patient_id: patientId,
    summary: {
      completed_visits_count: completedVisits.length,
      first_visit_date: firstVisit?.fecha ?? null,
      last_visit_date: latestVisit?.fecha ?? null,
      followup_span_days:
        firstVisit && latestVisit && completedVisits.length >= 2
          ? daysBetweenIso(firstVisit.fecha, latestVisit.fecha)
          : null,
      days_since_last_visit: latestVisit ? daysBetweenIso(latestVisit.fecha, todayIso) : null,
      pending_drafts_count: pendingDraftsRow.cnt ?? 0,
    },
    metrics: {
      dolor_eva: buildMetricTriple(evaPoints),
      lesion: buildMetricTriple(lesionPoints),
      glucosa_capilar: buildMetricTriple(glucosaPoints),
      presion_arterial: buildMetricTriple(paPoints),
      riesgo_nivel: buildMetricTriple(riesgoTimeline),
      sensibilidad_protectora: buildMetricTriple(sensibilidadPoints),
    },
    photos: {
      items: allPhotos,
      highlights: photoHighlights,
    },
    foot_map: {
      findings,
      zones,
      counts,
    },
    open_referrals: openReferrals,
    referrals: allReferrals,
    pending_today: pendingToday,
    treatments,
    latest_recommendations: latestRecommendations,
  };
}
