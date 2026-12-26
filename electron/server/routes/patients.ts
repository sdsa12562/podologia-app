import { Router, type RequestHandler } from 'express';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import {
  COMPLETED_VISIT_CONDITION,
  completedVisitSql,
  getDb,
  normalizePhoneDigits,
  normalizeSpanish,
  validRiskAssessmentConditionSql,
} from '../db';
import { generateFullChartPdfBuffer } from '../pdf/fullChartPdf';
import type { PatientRecord, PodogramaReportRecord, VisitRecord } from '../types';

const router = Router();
router.use(requireAuth);

type PatientFilter =
  | 'all'
  | 'active'
  | 'inactive'
  | 'diabetes'
  | 'allergies'
  | 'recurrent'
  | 'vip'
  | 'debt'
  | 'out_of_scope'
  | 'archived';

function titleCaseName(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((word) => {
      if (!word) return '';
      // Handle hyphenated names like "José-Luis"
      return word
        .split('-')
        .map((part) => {
          if (!part) return '';
          const chars = Array.from(part);
          return chars[0].toLocaleUpperCase('es-MX') + chars.slice(1).join('').toLocaleLowerCase('es-MX');
        })
        .join('-');
    })
    .join(' ');
}

function getDateCutoffs(): {
  threeMonthsAgoIso: string;
  oneYearAgoIso: string;
  yearStartIso: string;
  yearEndIso: string;
} {
  const now = new Date();
  const fmt = (dt: Date) =>
    `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
      dt.getDate()
    ).padStart(2, '0')}`;

  const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 3, now.getDate());
  const oneYearAgo = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
  const year = now.getFullYear();

  return {
    threeMonthsAgoIso: fmt(threeMonthsAgo),
    oneYearAgoIso: fmt(oneYearAgo),
    yearStartIso: `${year}-01-01`,
    yearEndIso: `${year}-12-31`,
  };
}

/**
 * C15: Strictly validates YYYY-MM-DD against the real Gregorian calendar
 * (rejects 2026-02-31, 2025-02-29, etc., while accepting leap 2024-02-29).
 */
function isValidCalendarIsoDate(iso: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() + 1 === m &&
    dt.getUTCDate() === d
  );
}

function computeAgeFromDob(dobIso: string | null | undefined): number | null {
  if (!dobIso || !isValidCalendarIsoDate(dobIso.trim())) return null;
  const [y, m, d] = dobIso.trim().split('-').map(Number);
  const today = new Date();
  let age = today.getFullYear() - y;
  const monthDiff = today.getMonth() + 1 - m;
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < d)) {
    age--;
  }
  return age >= 0 && age <= 125 ? age : null;
}

function enrichPatientStatus(
  patient: PatientRecord & { last_visit_date?: string | null; visits_current_year?: number | null },
  cutoffs: ReturnType<typeof getDateCutoffs>
): PatientRecord {
  const lastVisit = patient.last_visit_date ?? null;
  const visitsThisYear = Number(patient.visits_current_year ?? 0);
  const isActive = Boolean(lastVisit && lastVisit >= cutoffs.threeMonthsAgoIso);
  const isActiveWithinYear = Boolean(lastVisit && lastVisit >= cutoffs.oneYearAgoIso);
  const isAutoVip = isActiveWithinYear && visitsThisYear >= 3 ? 1 : 0;
  const isManualVip = Number(patient.vip_manual ?? 0) === 1 ? 1 : 0;
  const computedAge = computeAgeFromDob(patient.fecha_nacimiento);

  return {
    ...patient,
    edad: computedAge !== null ? computedAge : patient.edad,
    last_visit_date: lastVisit,
    visits_current_year: visitsThisYear,
    estado_expediente: isActive ? 'activo' : 'inactivo',
    is_auto_vip: isAutoVip,
    es_vip: isManualVip === 1 || isAutoVip === 1 ? 1 : 0,
  };
}

function hasRealAlertValue(value: string | null | undefined): boolean {
  if (!value) return false;
  const cleaned = value.trim().toLowerCase().replace(/[.\s]+$/g, '');
  if (!cleaned) return false;
  return !['ninguna', 'ninguno', 'ningun', 'ningún', 'no', 'n/a', 'na', 'sin', 'nada', '-'].includes(
    cleaned
  );
}

function toNullableText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toBooleanInt(value: unknown): number {
  if (value === true || value === 1 || value === '1' || value === 'true') {
    return 1;
  }
  return 0;
}

function getLocalTodayIso(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

interface ParsedPatientInput {
  apellidos: string;
  nombres: string;
  fecha_registro: string;
  telefono: string | null;
  domicilio: string | null;
  estado_civil: string | null;
  religion: string | null;
  sexo: string | null;
  edad: number | null;
  fecha_nacimiento: string | null;
  ocupacion: string | null;
  peso_kg: number | null;
  estatura_cm: number | null;
  numero_calzado: string | null;
  responsable_nombre: string | null;
  responsable_telefono: string | null;
  responsable_parentesco: string | null;
  tiene_diabetes: number;
  diabetes_detalle: string | null;
  tiene_hipertension: number;
  hipertension_detalle: string | null;
  tiene_leucemia: number;
  leucemia_detalle: string | null;
  toma_anticoagulantes: number;
  anticoagulantes_detalle: string | null;
  alergias_medicamentos: string | null;
  operaciones: string | null;
  fracturas: string | null;
  otros_padecimientos: string | null;
  antecedentes_familiares: string | null;
  fuera_de_competencia: number;
  alerta_clinica_nota: string | null;
  es_recurrente: number;
  frecuencia_dias: number;
  es_vip: number;
  precio_congelado_vip: number | null;
  saldo_pendiente: number;
  whatsapp_opt_out: number;
}

function parseAndValidatePatient(
  body: Record<string, unknown>
): { data?: ParsedPatientInput; error?: string } {
  const rawApellidos = typeof body.apellidos === 'string' ? body.apellidos.trim() : '';
  const rawNombres = typeof body.nombres === 'string' ? body.nombres.trim() : '';

  if (!rawApellidos) {
    return { error: 'Los apellidos del paciente son obligatorios.' };
  }
  if (!rawNombres) {
    return { error: 'El nombre o nombres del paciente son obligatorios.' };
  }

  const apellidos = titleCaseName(rawApellidos);
  const nombres = titleCaseName(rawNombres);

  const fecha_registro =
    typeof body.fecha_registro === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha_registro.trim())
      ? body.fecha_registro.trim()
      : getLocalTodayIso();

  // C15: Strict calendar & future-date validation for fecha_nacimiento.
  // Never fall back to manual body.edad when an invalid or future DOB was supplied!
  let fecha_nacimiento: string | null = null;
  let edad: number | null = null;
  const rawDob =
    body.fecha_nacimiento !== undefined && body.fecha_nacimiento !== null
      ? String(body.fecha_nacimiento).trim()
      : '';
  if (rawDob.length > 0) {
    if (!isValidCalendarIsoDate(rawDob)) {
      return {
        error:
          'La fecha de nacimiento no es válida en el calendario (usa formato AAAA-MM-DD y una fecha real).',
      };
    }
    const todayIso = getLocalTodayIso();
    if (rawDob > todayIso) {
      return { error: 'La fecha de nacimiento no puede ser una fecha futura.' };
    }
    const dobAge = computeAgeFromDob(rawDob);
    if (dobAge === null || dobAge < 0 || dobAge > 125) {
      return { error: 'La fecha de nacimiento indica una edad fuera de rango (0 a 125 años).' };
    }
    fecha_nacimiento = rawDob;
    edad = dobAge;
  } else {
    edad = toNullableNumber(body.edad);
    if (edad !== null && (!Number.isInteger(edad) || edad < 0 || edad > 125)) {
      return { error: 'La edad debe ser un número entero entre 0 y 125 años.' };
    }
  }

  const peso_kg = toNullableNumber(body.peso_kg);
  if (peso_kg !== null && (peso_kg <= 0 || peso_kg > 400)) {
    return { error: 'El peso debe ser un valor válido en kilogramos.' };
  }

  const estatura_cm = toNullableNumber(body.estatura_cm);
  if (estatura_cm !== null && (estatura_cm <= 0 || estatura_cm > 260)) {
    return { error: 'La estatura debe ser un valor válido en centímetros.' };
  }

  const rawFreq = toNullableNumber(body.frecuencia_dias);
  const frecuencia_dias = rawFreq !== null ? Math.round(rawFreq) : 30;
  if (frecuencia_dias < 1 || frecuencia_dias > 365) {
    return { error: 'La frecuencia de seguimiento debe estar entre 1 y 365 días.' };
  }

  const precio_congelado_vip = toNullableNumber(body.precio_congelado_vip);
  if (precio_congelado_vip !== null && precio_congelado_vip < 0) {
    return { error: 'El precio congelado VIP no puede ser negativo.' };
  }

  const rawSaldo = toNullableNumber(body.saldo_pendiente);
  const saldo_pendiente = rawSaldo !== null ? rawSaldo : 0;
  if (saldo_pendiente < 0) {
    return { error: 'El saldo pendiente no puede ser negativo.' };
  }

  const tiene_diabetes = toBooleanInt(body.tiene_diabetes);
  const tiene_hipertension = toBooleanInt(body.tiene_hipertension);
  const tiene_leucemia = toBooleanInt(body.tiene_leucemia);
  const toma_anticoagulantes = toBooleanInt(body.toma_anticoagulantes);
  const es_vip = toBooleanInt(body.es_vip);

  return {
    data: {
      apellidos,
      nombres,
      fecha_registro,
      telefono: toNullableText(body.telefono),
      domicilio: toNullableText(body.domicilio),
      estado_civil: toNullableText(body.estado_civil),
      religion: toNullableText(body.religion),
      sexo: toNullableText(body.sexo),
      edad,
      fecha_nacimiento,
      ocupacion: toNullableText(body.ocupacion),
      peso_kg,
      estatura_cm,
      numero_calzado: toNullableText(body.numero_calzado),
      responsable_nombre: toNullableText(body.responsable_nombre)
        ? titleCaseName(String(body.responsable_nombre))
        : null,
      responsable_telefono: toNullableText(body.responsable_telefono),
      responsable_parentesco: toNullableText(body.responsable_parentesco),
      tiene_diabetes,
      diabetes_detalle: tiene_diabetes ? toNullableText(body.diabetes_detalle) : null,
      tiene_hipertension,
      hipertension_detalle: tiene_hipertension ? toNullableText(body.hipertension_detalle) : null,
      tiene_leucemia,
      leucemia_detalle: tiene_leucemia ? toNullableText(body.leucemia_detalle) : null,
      toma_anticoagulantes,
      anticoagulantes_detalle: toma_anticoagulantes
        ? toNullableText(body.anticoagulantes_detalle)
        : null,
      alergias_medicamentos: toNullableText(body.alergias_medicamentos),
      operaciones: toNullableText(body.operaciones),
      fracturas: toNullableText(body.fracturas),
      otros_padecimientos: toNullableText(body.otros_padecimientos),
      antecedentes_familiares: toNullableText(body.antecedentes_familiares),
      fuera_de_competencia: toBooleanInt(body.fuera_de_competencia),
      alerta_clinica_nota: toNullableText(body.alerta_clinica_nota),
      es_recurrente: toBooleanInt(body.es_recurrente),
      frecuencia_dias,
      es_vip,
      precio_congelado_vip: es_vip ? precio_congelado_vip : null,
      saldo_pendiente,
      whatsapp_opt_out: toBooleanInt(body.whatsapp_opt_out),
    },
  };
}

/**
 * Lists patients in strict alphabetical order by last name (apellidos) then first name (nombres),
 * supporting instant accent-insensitive partial search by apellidos, nombres, or telefono.
 */
router.get('/', (req, res) => {
  const start = performance.now();
  const db = getDb();
  const cutoffs = getDateCutoffs();

  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const filter = (typeof req.query.filter === 'string' ? req.query.filter : 'all') as PatientFilter;
  const letter = typeof req.query.letter === 'string' ? normalizeSpanish(req.query.letter).slice(0, 1) : '';
  const rawSort = typeof req.query.sort === 'string' ? req.query.sort.trim() : 'az';
  const orderBySql =
    rawSort === 'za'
      ? 'normalize_es(p.apellidos) DESC, normalize_es(p.nombres) DESC, p.id DESC'
      : rawSort === 'newest'
        ? 'p.fecha_registro DESC, p.id DESC'
        : rawSort === 'oldest'
          ? 'p.fecha_registro ASC, p.id ASC'
          : 'normalize_es(p.apellidos) ASC, normalize_es(p.nombres) ASC, p.id ASC';

  const whereClauses: string[] = [];
  const params: Record<string, unknown> = {
    threeMonthsAgoIso: cutoffs.threeMonthsAgoIso,
    oneYearAgoIso: cutoffs.oneYearAgoIso,
    yearStartIso: cutoffs.yearStartIso,
    yearEndIso: cutoffs.yearEndIso,
  };

  if (rawQuery.length > 0) {
    const normalized = normalizeSpanish(rawQuery);
    const digitsOnly = normalizePhoneDigits(rawQuery);
    params.qLike = `%${normalized}%`;

    if (digitsOnly.length >= 2) {
      params.phoneLike = `%${digitsOnly}%`;
      const phoneExpr = "COALESCE(p.telefono_digits, normalize_phone(p.telefono))";
      let phonePredicate = `${phoneExpr} LIKE @phoneLike`;
      if (digitsOnly.length >= 10) {
        params.phoneTailLike = `%${digitsOnly.slice(-10)}%`;
        phonePredicate = `(${phoneExpr} LIKE @phoneLike OR ${phoneExpr} LIKE @phoneTailLike)`;
      }
      whereClauses.push(`(
        normalize_es(p.apellidos) LIKE @qLike
        OR normalize_es(p.nombres) LIKE @qLike
        OR normalize_es(p.apellidos || ' ' || p.nombres) LIKE @qLike
        OR normalize_es(p.nombres || ' ' || p.apellidos) LIKE @qLike
        OR ${phonePredicate}
      )`);
    } else {
      whereClauses.push(`(
        normalize_es(p.apellidos) LIKE @qLike
        OR normalize_es(p.nombres) LIKE @qLike
        OR normalize_es(p.apellidos || ' ' || p.nombres) LIKE @qLike
        OR normalize_es(p.nombres || ' ' || p.apellidos) LIKE @qLike
        OR COALESCE(p.telefono, '') LIKE @qLike
      )`);
    }
  }

  if (letter && /^[a-z]$/.test(letter)) {
    params.letterLike = `${letter}%`;
    whereClauses.push('normalize_es(p.apellidos) LIKE @letterLike');
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const allMatchingRows = db
    .prepare(
      `SELECT p.*,
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year
       FROM patients p
       ${whereSql}
       ORDER BY ${orderBySql}`
    )
    .all(params) as (PatientRecord & { last_visit_date: string | null; visits_current_year: number })[];

  const enrichedMatching = allMatchingRows.map((row) => enrichPatientStatus(row, cutoffs));

  const patients = enrichedMatching.filter((p) => {
    const isArchived = (p.archivado ?? 0) === 1;
    if (filter === 'archived') return isArchived;
    if (isArchived) return false;

    switch (filter) {
      case 'active':
        return p.estado_expediente === 'activo';
      case 'inactive':
        return p.estado_expediente === 'inactivo';
      case 'diabetes':
        return p.tiene_diabetes === 1;
      case 'allergies':
        return hasRealAlertValue(p.alergias_medicamentos);
      case 'recurrent':
        return p.es_recurrente === 1;
      case 'vip':
        return p.es_vip === 1;
      case 'debt':
        return p.saldo_pendiente > 0;
      case 'out_of_scope':
        return p.fuera_de_competencia === 1;
      case 'all':
      default:
        return true;
    }
  });

  // Compute global clinic summary counts (reusing enrichedMatching when no search/letter filter is active!)
  const enrichedAll =
    whereClauses.length === 0
      ? enrichedMatching
      : (
          db
            .prepare(
              `SELECT p.*,
                (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
                (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year
               FROM patients p`
            )
            .all({
              yearStartIso: cutoffs.yearStartIso,
              yearEndIso: cutoffs.yearEndIso,
            }) as (PatientRecord & { last_visit_date: string | null; visits_current_year: number })[]
        ).map((r) => enrichPatientStatus(r, cutoffs));

  const nonArchivedAll = enrichedAll.filter((p) => (p.archivado ?? 0) === 0);
  const summary = {
    total: nonArchivedAll.length,
    active: nonArchivedAll.filter((p) => p.estado_expediente === 'activo').length,
    inactive: nonArchivedAll.filter((p) => p.estado_expediente === 'inactivo').length,
    diabetes: nonArchivedAll.filter((p) => p.tiene_diabetes === 1).length,
    allergies: nonArchivedAll.filter((p) => hasRealAlertValue(p.alergias_medicamentos)).length,
    recurrent: nonArchivedAll.filter((p) => p.es_recurrente === 1).length,
    vip: nonArchivedAll.filter((p) => p.es_vip === 1).length,
    debt: nonArchivedAll.filter((p) => p.saldo_pendiente > 0).length,
    out_of_scope: nonArchivedAll.filter((p) => p.fuera_de_competencia === 1).length,
    archived: enrichedAll.length - nonArchivedAll.length,
  };

  const elapsedMs = Number((performance.now() - start).toFixed(2));

  res.json({
    patients,
    total: patients.length,
    elapsedMs,
    summary,
  });
});

/**
 * Duplicate detection for Nuevo Paciente & OCR quick-create (~700 paper folders migration).
 * P03: Uses unified normalized phone digits (including Mexican +52/521 & punctuation handling)
 * alongside normalized Spanish full name. Exposed at both /check-duplicate and /duplicates.
 */
const handleDuplicateCheck: RequestHandler = (req, res) => {
  const apellidos = typeof req.query.apellidos === 'string' ? req.query.apellidos.trim() : '';
  const nombres = typeof req.query.nombres === 'string' ? req.query.nombres.trim() : '';
  const telefono = typeof req.query.telefono === 'string' ? req.query.telefono.trim() : '';
  const excludeId = Number(req.query.exclude_id || 0);

  const normAp = normalizeSpanish(apellidos);
  const normNom = normalizeSpanish(nombres);
  const normFull = `${normAp} ${normNom}`.trim();
  const phoneDigits = normalizePhoneDigits(telefono);

  if (normFull.length < 3 && phoneDigits.length < 7) {
    res.json({ duplicates: [] });
    return;
  }

  const db = getDb();
  const allRows = db
    .prepare('SELECT id, apellidos, nombres, telefono, telefono_digits, fecha_registro FROM patients')
    .all() as {
    id: number;
    apellidos: string;
    nombres: string;
    telefono: string | null;
    telefono_digits: string | null;
    fecha_registro: string;
  }[];

  const duplicates: {
    id: number;
    apellidos: string;
    nombres: string;
    telefono: string | null;
    fecha_registro: string;
    matchReason: 'nombre' | 'telefono' | 'ambos';
  }[] = [];

  for (const row of allRows) {
    if (excludeId > 0 && row.id === excludeId) continue;

    const rAp = normalizeSpanish(row.apellidos);
    const rNom = normalizeSpanish(row.nombres);
    const rFull = `${rAp} ${rNom}`.trim();
    const rReverse = `${rNom} ${rAp}`.trim();
    const rDigits =
      row.telefono_digits && row.telefono_digits.length > 0
        ? row.telefono_digits
        : normalizePhoneDigits(row.telefono);

    let nameMatch = false;
    if (normAp.length >= 2 && normNom.length >= 2) {
      nameMatch =
        rFull === normFull ||
        rReverse === normFull ||
        (rAp === normAp && (rNom.startsWith(normNom) || normNom.startsWith(rNom)));
    }

    let phoneMatch = false;
    if (phoneDigits.length >= 7 && rDigits.length >= 7) {
      const tailA = phoneDigits.slice(-10);
      const tailB = rDigits.slice(-10);
      phoneMatch = tailA === tailB || rDigits.endsWith(phoneDigits) || phoneDigits.endsWith(rDigits);
    }

    if (nameMatch || phoneMatch) {
      duplicates.push({
        id: row.id,
        apellidos: row.apellidos,
        nombres: row.nombres,
        telefono: row.telefono,
        fecha_registro: row.fecha_registro,
        matchReason: nameMatch && phoneMatch ? 'ambos' : nameMatch ? 'nombre' : 'telefono',
      });
    }
  }

  res.json({ duplicates: duplicates.slice(0, 12) });
};

router.get('/check-duplicate', handleDuplicateCheck);
router.get('/duplicates', handleDuplicateCheck);

router.get('/:id/full-chart-pdf', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Identificador de paciente inválido.' });
      return;
    }

    const db = getDb();
    const cutoffs = getDateCutoffs();
    const row = db
      .prepare(
        `SELECT p.*,
          (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
          (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year
         FROM patients p
         WHERE p.id = @id`
      )
      .get({
        id,
        yearStartIso: cutoffs.yearStartIso,
        yearEndIso: cutoffs.yearEndIso,
      }) as (PatientRecord & { last_visit_date: string | null; visits_current_year: number }) | undefined;

    if (!row) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
      return;
    }

    const patient = enrichPatientStatus(row, cutoffs);
    const visits = db
      .prepare(
        `SELECT * FROM visits WHERE patient_id = ? AND ${COMPLETED_VISIT_CONDITION} ORDER BY fecha DESC, id DESC`
      )
      .all(id) as VisitRecord[];
    const podogramaReports = db
      .prepare('SELECT * FROM podograma_reports WHERE patient_id = ? ORDER BY fecha DESC, id DESC')
      .all(id) as PodogramaReportRecord[];
    const riskAssessments = db
      .prepare(
        `SELECT ra.fecha, ra.sensibilidad_conservada, ra.observaciones, ra.assessment_json
         FROM risk_assessments ra
         LEFT JOIN visits v ON v.id = ra.visit_id
         WHERE ra.patient_id = ?
           AND ${validRiskAssessmentConditionSql('ra', 'v')}
         ORDER BY ra.fecha DESC, ra.id DESC`
      )
      .all(id) as {
      fecha: string;
      sensibilidad_conservada: number | null;
      observaciones: string | null;
      assessment_json: string;
    }[];
    const orthoticOrders = db
      .prepare(
        'SELECT id, tipo, talla, material_notas, fecha_orden, fecha_entrega_estimada, estado, costo, notas FROM orthotic_orders WHERE patient_id = ? ORDER BY fecha_orden DESC, id DESC'
      )
      .all(id) as {
      id: number;
      tipo: string;
      talla: string | null;
      material_notas: string | null;
      fecha_orden: string;
      fecha_entrega_estimada: string | null;
      estado: string;
      costo: number | null;
      notas: string | null;
    }[];

    const today = getLocalTodayIso();
    const pdfBuf = await generateFullChartPdfBuffer({
      patient,
      visits,
      podogramaReports,
      riskAssessments,
      orthoticOrders,
      generatedDate: today,
      generatedBy: req.user?.nombre_completo ?? 'Dinorah Salas Blancarte',
    });

    logActivity({
      user: req.user,
      module: 'patients',
      action: 'full_chart_pdf',
      entityType: 'patient',
      entityId: id,
      summary: `Exportó Expediente Completo PDF de ${patient.apellidos}, ${patient.nombres} (#${id})`,
    });

    const safeName = `${patient.apellidos}-${patient.nombres}`
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 40);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Expediente-${id}-${safeName}.pdf"`
    );
    res.send(pdfBuf);
  } catch (err) {
    next(err);
  }
});

router.get('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador del paciente no es válido.' });
    return;
  }

  const db = getDb();
  const cutoffs = getDateCutoffs();
  const row = db
    .prepare(
      `SELECT p.*,
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year
       FROM patients p
       WHERE p.id = @id`
    )
    .get({
      id,
      yearStartIso: cutoffs.yearStartIso,
      yearEndIso: cutoffs.yearEndIso,
    }) as (PatientRecord & { last_visit_date: string | null; visits_current_year: number }) | undefined;

  if (!row) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  res.json({ patient: enrichPatientStatus(row, cutoffs) });
});

router.post('/', (req, res) => {
  const { data, error } = parseAndValidatePatient(req.body ?? {});
  if (error || !data) {
    res.status(400).json({ error: error ?? 'Datos del paciente inválidos.' });
    return;
  }

  // Only administrator (podologa) can set VIP frozen prices or manual starting balance
  const isPodologa = req.user?.role === 'podologa';
  if (!isPodologa) {
    data.es_vip = 0;
    data.precio_congelado_vip = null;
    data.saldo_pendiente = 0;
  }
  const vipManual = isPodologa && data.es_vip === 1 ? 1 : 0;

  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO patients (
        apellidos, nombres, fecha_registro, telefono, telefono_digits, domicilio,
        estado_civil, religion, sexo, edad, fecha_nacimiento, ocupacion,
        peso_kg, estatura_cm, numero_calzado,
        responsable_nombre, responsable_telefono, responsable_parentesco,
        tiene_diabetes, diabetes_detalle, tiene_hipertension, hipertension_detalle,
        tiene_leucemia, leucemia_detalle, toma_anticoagulantes, anticoagulantes_detalle,
        alergias_medicamentos, operaciones, fracturas, otros_padecimientos, antecedentes_familiares,
        fuera_de_competencia, alerta_clinica_nota,
        es_recurrente, frecuencia_dias, es_vip, vip_manual, precio_congelado_vip,
        saldo_pendiente, whatsapp_opt_out
      ) VALUES (
        @apellidos, @nombres, @fecha_registro, @telefono, @telefono_digits, @domicilio,
        @estado_civil, @religion, @sexo, @edad, @fecha_nacimiento, @ocupacion,
        @peso_kg, @estatura_cm, @numero_calzado,
        @responsable_nombre, @responsable_telefono, @responsable_parentesco,
        @tiene_diabetes, @diabetes_detalle, @tiene_hipertension, @hipertension_detalle,
        @tiene_leucemia, @leucemia_detalle, @toma_anticoagulantes, @anticoagulantes_detalle,
        @alergias_medicamentos, @operaciones, @fracturas, @otros_padecimientos, @antecedentes_familiares,
        @fuera_de_competencia, @alerta_clinica_nota,
        @es_recurrente, @frecuencia_dias, @es_vip, @vip_manual, @precio_congelado_vip,
        @saldo_pendiente, @whatsapp_opt_out
      )`
    )
    .run({ ...data, telefono_digits: normalizePhoneDigits(data.telefono), vip_manual: vipManual });

  const createdRow = db
    .prepare('SELECT * FROM patients WHERE id = ?')
    .get(result.lastInsertRowid) as PatientRecord;
  const created = enrichPatientStatus(
    { ...createdRow, last_visit_date: null, visits_current_year: 0 },
    getDateCutoffs()
  );

  logActivity({
    user: req.user,
    module: 'patients',
    action: 'create',
    entityType: 'patient',
    entityId: created.id,
    summary: `Creó expediente #${created.id}: ${created.apellidos}, ${created.nombres}`,
    details: {
      tiene_diabetes: created.tiene_diabetes,
      tiene_hipertension: created.tiene_hipertension,
      tiene_leucemia: created.tiene_leucemia,
    },
  });

  res.status(201).json({ patient: created });
});

router.put('/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede editar expedientes de pacientes.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador del paciente no es válido.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare(
      `SELECT * FROM patients WHERE id = ?`
    )
    .get(id) as PatientRecord | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  const rawBody = (req.body ?? {}) as Record<string, unknown>;
  const currentVersion = Number(existing.profile_version ?? 1);

  // C07: Mandatory integer expected_version on PUT /api/patients/:id (prevents stale overwrites of allergies/alerts)
  if (
    rawBody.expected_version === undefined ||
    rawBody.expected_version === null ||
    rawBody.expected_version === '' ||
    typeof rawBody.expected_version === 'boolean'
  ) {
    res.status(400).json({
      error:
        'Debes incluir expected_version (versión actual del expediente) para guardar cambios de forma segura.',
      current_version: currentVersion,
    });
    return;
  }
  const expectedVersion = Number(rawBody.expected_version);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    res.status(400).json({
      error: 'El parámetro expected_version debe ser un número entero positivo.',
      current_version: currentVersion,
    });
    return;
  }

  const { data, error } = parseAndValidatePatient(rawBody);
  if (error || !data) {
    res.status(400).json({ error: error ?? 'Datos del paciente inválidos.' });
    return;
  }

  const computeConflictingFields = (latest: PatientRecord): string[] => {
    const watched: Array<keyof PatientRecord> = [
      'apellidos',
      'nombres',
      'telefono',
      'domicilio',
      'estado_civil',
      'religion',
      'sexo',
      'fecha_nacimiento',
      'edad',
      'ocupacion',
      'peso_kg',
      'estatura_cm',
      'numero_calzado',
      'responsable_nombre',
      'responsable_telefono',
      'responsable_parentesco',
      'tiene_diabetes',
      'diabetes_detalle',
      'tiene_hipertension',
      'hipertension_detalle',
      'tiene_leucemia',
      'leucemia_detalle',
      'toma_anticoagulantes',
      'anticoagulantes_detalle',
      'alergias_medicamentos',
      'operaciones',
      'fracturas',
      'otros_padecimientos',
      'antecedentes_familiares',
      'fuera_de_competencia',
      'alerta_clinica_nota',
      'es_recurrente',
      'frecuencia_dias',
      'es_vip',
      'precio_congelado_vip',
    ];
    const diff: string[] = [];
    for (const k of watched) {
      const latestVal = latest[k] ?? null;
      const incomingVal = (data as unknown as Record<string, unknown>)[k as string] ?? null;
      if (String(latestVal ?? '') !== String(incomingVal ?? '')) {
        diff.push(String(k));
      }
    }
    return diff;
  };

  if (expectedVersion !== currentVersion) {
    res.status(409).json({
      error:
        'Este expediente fue modificado recientemente en otra vista o ventana. Recarga el perfil antes de guardar cambios.',
      current_version: currentVersion,
      conflicting_fields: computeConflictingFields(existing),
    });
    return;
  }

  // C07: Protect billing-owned saldo_pendiente and consent-owned whatsapp_opt_out
  // from stale routine demographic profile saves!
  data.saldo_pendiente = existing.saldo_pendiente;
  data.whatsapp_opt_out = existing.whatsapp_opt_out ?? 0;

  let nextVipManual = Number(existing.vip_manual ?? 0);
  if (rawBody.vip_manual !== undefined) {
    nextVipManual = toBooleanInt(rawBody.vip_manual);
  } else if (
    data.es_vip === 1 &&
    (existing.es_vip !== 1 || Number(existing.vip_review_needed ?? 0) === 1)
  ) {
    nextVipManual = 1;
  } else if (data.es_vip === 0) {
    nextVipManual = 0;
  }

  const cutoffsForSave = getDateCutoffs();
  const visitVipStats = db
    .prepare(
      `SELECT
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = @id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT COUNT(*) FROM visits v WHERE v.patient_id = @id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year`
    )
    .get({
      id,
      yearStartIso: cutoffsForSave.yearStartIso,
      yearEndIso: cutoffsForSave.yearEndIso,
    }) as { last_visit_date: string | null; visits_current_year: number };
  const isAutoVipNow =
    Boolean(visitVipStats.last_visit_date && visitVipStats.last_visit_date >= cutoffsForSave.oneYearAgoIso) &&
    Number(visitVipStats.visits_current_year ?? 0) >= 3
      ? 1
      : 0;
  data.es_vip = nextVipManual === 1 || isAutoVipNow === 1 ? 1 : 0;

  const updateInfo = db.prepare(
    `UPDATE patients SET
      apellidos = @apellidos,
      nombres = @nombres,
      fecha_registro = @fecha_registro,
      telefono = @telefono,
      telefono_digits = @telefono_digits,
      domicilio = @domicilio,
      estado_civil = @estado_civil,
      religion = @religion,
      sexo = @sexo,
      edad = @edad,
      fecha_nacimiento = @fecha_nacimiento,
      ocupacion = @ocupacion,
      peso_kg = @peso_kg,
      estatura_cm = @estatura_cm,
      numero_calzado = @numero_calzado,
      responsable_nombre = @responsable_nombre,
      responsable_telefono = @responsable_telefono,
      responsable_parentesco = @responsable_parentesco,
      tiene_diabetes = @tiene_diabetes,
      diabetes_detalle = @diabetes_detalle,
      tiene_hipertension = @tiene_hipertension,
      hipertension_detalle = @hipertension_detalle,
      tiene_leucemia = @tiene_leucemia,
      leucemia_detalle = @leucemia_detalle,
      toma_anticoagulantes = @toma_anticoagulantes,
      anticoagulantes_detalle = @anticoagulantes_detalle,
      alergias_medicamentos = @alergias_medicamentos,
      operaciones = @operaciones,
      fracturas = @fracturas,
      otros_padecimientos = @otros_padecimientos,
      antecedentes_familiares = @antecedentes_familiares,
      fuera_de_competencia = @fuera_de_competencia,
      alerta_clinica_nota = @alerta_clinica_nota,
      es_recurrente = @es_recurrente,
      frecuencia_dias = @frecuencia_dias,
      es_vip = @es_vip,
      vip_manual = @vip_manual,
      vip_review_needed = 0,
      precio_congelado_vip = @precio_congelado_vip,
      profile_version = COALESCE(profile_version, 1) + 1
    WHERE id = @id AND COALESCE(profile_version, 1) = @expected_version`
  ).run({
    ...data,
    telefono_digits: normalizePhoneDigits(data.telefono),
    vip_manual: nextVipManual,
    expected_version: expectedVersion,
    id,
  });

  if (updateInfo.changes === 0) {
    const latest = db.prepare('SELECT * FROM patients WHERE id = ?').get(id) as
      | PatientRecord
      | undefined;
    res.status(409).json({
      error:
        'Este expediente fue modificado recientemente en otra vista o ventana. Recarga el perfil antes de guardar cambios.',
      current_version: Number(latest?.profile_version ?? currentVersion),
      conflicting_fields: latest ? computeConflictingFields(latest) : [],
    });
    return;
  }

  const cutoffs = getDateCutoffs();
  const updatedRow = db
    .prepare(
      `SELECT p.*,
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year
       FROM patients p
       WHERE p.id = @id`
    )
    .get({
      id,
      yearStartIso: cutoffs.yearStartIso,
      yearEndIso: cutoffs.yearEndIso,
    }) as PatientRecord & { last_visit_date: string | null; visits_current_year: number };
  const updated = enrichPatientStatus(updatedRow, cutoffs);

  logActivity({
    user: req.user,
    module: 'patients',
    action: 'update',
    entityType: 'patient',
    entityId: updated.id,
    summary: `Actualizó expediente #${updated.id}: ${updated.apellidos}, ${updated.nombres}`,
  });

  res.json({ patient: updated });
});

router.post('/:id/archive', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede archivar o restaurar expedientes.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador del paciente no es válido.' });
    return;
  }

  const db = getDb();
  const target = db
    .prepare('SELECT id, apellidos, nombres, COALESCE(archivado, 0) AS archivado FROM patients WHERE id = ?')
    .get(id) as { id: number; apellidos: string; nombres: string; archivado: number } | undefined;
  if (!target) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  const nextArchived =
    req.body?.archivado === undefined
      ? target.archivado === 1
        ? 0
        : 1
      : req.body.archivado === true || req.body.archivado === 1
        ? 1
        : 0;

  db.prepare('UPDATE patients SET archivado = ? WHERE id = ?').run(nextArchived, id);

  const cutoffs = getDateCutoffs();
  const updatedRow = db
    .prepare(
      `SELECT p.*,
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year
       FROM patients p
       WHERE p.id = @id`
    )
    .get({
      id,
      yearStartIso: cutoffs.yearStartIso,
      yearEndIso: cutoffs.yearEndIso,
    }) as PatientRecord & { last_visit_date: string | null; visits_current_year: number };

  logActivity({
    user: req.user,
    module: 'patients',
    action: nextArchived === 1 ? 'archive' : 'unarchive',
    entityType: 'patient',
    entityId: id,
    summary:
      nextArchived === 1
        ? `Archivó expediente #${id}: ${target.apellidos}, ${target.nombres} (historial clínico conservado)`
        : `Restauró expediente archivado #${id}: ${target.apellidos}, ${target.nombres}`,
  });

  res.json({ patient: enrichPatientStatus(updatedRow, cutoffs) });
});

router.post('/:id/whatsapp-opt-out', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador del paciente no es válido.' });
    return;
  }

  const db = getDb();
  const target = db
    .prepare(
      'SELECT id, apellidos, nombres, COALESCE(whatsapp_opt_out, 0) AS whatsapp_opt_out FROM patients WHERE id = ?'
    )
    .get(id) as
    | { id: number; apellidos: string; nombres: string; whatsapp_opt_out: number }
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  // W05: Require explicit typed boolean whatsapp_opt_out (never toggle on omission or coerce strings/numbers)
  if (typeof req.body?.whatsapp_opt_out !== 'boolean') {
    res.status(400).json({
      error: 'Debes indicar whatsapp_opt_out como booleano explícito (true o false).',
    });
    return;
  }
  const nextOptOut = req.body.whatsapp_opt_out ? 1 : 0;

  db.prepare('UPDATE patients SET whatsapp_opt_out = ? WHERE id = ?').run(nextOptOut, id);

  const cutoffs = getDateCutoffs();
  const updatedRow = db
    .prepare(
      `SELECT p.*,
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year
       FROM patients p
       WHERE p.id = @id`
    )
    .get({
      id,
      yearStartIso: cutoffs.yearStartIso,
      yearEndIso: cutoffs.yearEndIso,
    }) as PatientRecord & { last_visit_date: string | null; visits_current_year: number };

  logActivity({
    user: req.user,
    module: 'patients',
    action: 'whatsapp_opt_out',
    entityType: 'patient',
    entityId: id,
    summary:
      nextOptOut === 1
        ? `Excluyó a ${target.apellidos}, ${target.nombres} de recordatorios automáticos de WhatsApp`
        : `Reactivó recordatorios automáticos de WhatsApp para ${target.apellidos}, ${target.nombres}`,
  });

  res.json({ patient: enrichPatientStatus(updatedRow, cutoffs) });
});

router.delete('/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga titular puede eliminar expedientes de pacientes.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador del paciente no es válido.' });
    return;
  }

  const db = getDb();
  const target = db.prepare('SELECT apellidos, nombres FROM patients WHERE id = ?').get(id) as
    | { apellidos: string; nombres: string }
    | undefined;
  try {
    const result = db.prepare('DELETE FROM patients WHERE id = ?').run(id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
      return;
    }
    logActivity({
      user: req.user,
      module: 'patients',
      action: 'delete',
      entityType: 'patient',
      entityId: id,
      summary: `Eliminó expediente #${id}: ${target ? `${target.apellidos}, ${target.nombres}` : `#${id}`}`,
    });
    res.json({ ok: true, message: 'Expediente eliminado correctamente.' });
  } catch (err) {
    console.error('[patients] Delete failed due to related clinical records:', err);
    res.status(409).json({
      error:
        'No se puede eliminar este expediente porque ya tiene consultas, citas, documentos o cobros registrados.',
    });
  }
});

/**
 * POST /api/patients/import-csv
 * Bulk imports patients from parsed CSV / Excel rows with automatic name capitalization
 * and optional duplicate skipping by phone or normalized full name.
 */
router.post('/import-csv', (req, res) => {
  const body = (req.body ?? {}) as {
    rows?: {
      apellidos?: string;
      nombres?: string;
      telefono?: string;
      edad?: string | number | null;
      sexo?: string;
      domicilio?: string;
      tiene_diabetes?: boolean;
      alergias_medicamentos?: string;
      alerta_clinica_nota?: string;
    }[];
    skipDuplicates?: boolean;
  };

  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length === 0) {
    res.status(400).json({ error: 'No se recibieron filas válidas para importar.' });
    return;
  }
  if (rows.length > 2000) {
    res.status(400).json({ error: 'El límite por importación es de 2,000 pacientes a la vez.' });
    return;
  }

  const skipDuplicates = body.skipDuplicates !== false;
  const db = getDb();
  const existing = db
    .prepare('SELECT id, apellidos, nombres, telefono FROM patients')
    .all() as { id: number; apellidos: string; nombres: string; telefono: string | null }[];

  const seenPhones = new Set<string>();
  const seenNames = new Set<string>();
  for (const p of existing) {
    const digits = (p.telefono || '').replace(/\D/g, '');
    if (digits.length >= 10) seenPhones.add(digits.slice(-10));
    const normFull = normalizeSpanish(`${p.apellidos} ${p.nombres}`);
    if (normFull) seenNames.add(normFull);
  }

  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;

  const insertStmt = db.prepare(`
    INSERT INTO patients (
      apellidos, nombres, fecha_registro, telefono, telefono_digits, domicilio, sexo, edad,
      tiene_diabetes, alergias_medicamentos, alerta_clinica_nota
    ) VALUES (
      @apellidos, @nombres, @fecha_registro, @telefono, @telefono_digits, @domicilio, @sexo, @edad,
      @tiene_diabetes, @alergias_medicamentos, @alerta_clinica_nota
    )
  `);

  let imported = 0;
  let skippedDuplicates = 0;
  let skippedInvalid = 0;

  const tx = db.transaction(() => {
    for (const r of rows) {
      const rawAp = typeof r.apellidos === 'string' ? titleCaseName(r.apellidos) : '';
      const rawNom = typeof r.nombres === 'string' ? titleCaseName(r.nombres) : '';
      if (!rawAp && !rawNom) {
        skippedInvalid++;
        continue;
      }
      const apellidos = rawAp || rawNom;
      const nombres = rawAp ? rawNom || '-' : '-';
      const telClean = typeof r.telefono === 'string' ? r.telefono.trim() : '';
      const telDigits = telClean.replace(/\D/g, '');
      const phoneKey = telDigits.length >= 10 ? telDigits.slice(-10) : '';
      const nameKey = normalizeSpanish(`${apellidos} ${nombres}`);

      if (skipDuplicates && ((phoneKey && seenPhones.has(phoneKey)) || (nameKey && seenNames.has(nameKey)))) {
        skippedDuplicates++;
        continue;
      }

      const parsedEdad =
        r.edad !== null && r.edad !== undefined && String(r.edad).trim() !== ''
          ? Number(String(r.edad).replace(/[^\d]/g, ''))
          : null;
      const edad =
        parsedEdad !== null && Number.isInteger(parsedEdad) && parsedEdad >= 0 && parsedEdad <= 125
          ? parsedEdad
          : null;

      insertStmt.run({
        apellidos,
        nombres,
        fecha_registro: todayIso,
        telefono: telClean || null,
        telefono_digits: normalizePhoneDigits(telClean),
        domicilio: typeof r.domicilio === 'string' && r.domicilio.trim() ? r.domicilio.trim() : null,
        sexo: typeof r.sexo === 'string' && r.sexo.trim() ? r.sexo.trim() : null,
        edad,
        tiene_diabetes: r.tiene_diabetes ? 1 : 0,
        alergias_medicamentos:
          typeof r.alergias_medicamentos === 'string' && r.alergias_medicamentos.trim()
            ? r.alergias_medicamentos.trim()
            : null,
        alerta_clinica_nota:
          typeof r.alerta_clinica_nota === 'string' && r.alerta_clinica_nota.trim()
            ? r.alerta_clinica_nota.trim()
            : null,
      });

      if (phoneKey) seenPhones.add(phoneKey);
      if (nameKey) seenNames.add(nameKey);
      imported++;
    }
  });

  tx();

  logActivity({
    user: req.user,
    module: 'patients',
    action: 'import_csv',
    summary: `Importó ${imported} paciente(s) desde CSV/Excel (${skippedDuplicates} duplicados omitidos)`,
    details: { imported, skippedDuplicates, skippedInvalid },
  });

  res.status(201).json({
    ok: true,
    imported,
    skippedDuplicates,
    skippedInvalid,
  });
});

export default router;
