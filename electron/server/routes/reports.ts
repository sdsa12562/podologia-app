import { Router } from 'express';
import { requireAuth } from '../auth';
import { COMPLETED_VISIT_CONDITION, completedVisitSql, getDb } from '../db';
import { generateClinicReportPdfBuffer } from '../pdf/clinicReportPdf';
import type { PatientRecord } from '../types';

const router = Router();
router.use(requireAuth);

const MONTH_SHORT_ES = [
  'Ene',
  'Feb',
  'Mar',
  'Abr',
  'May',
  'Jun',
  'Jul',
  'Ago',
  'Sep',
  'Oct',
  'Nov',
  'Dic',
];

function formatLocalIso(dt: Date): string {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function getCutoffIsoMonthsAgo(monthsAgo: number): string {
  const dt = new Date();
  dt.setMonth(dt.getMonth() - monthsAgo);
  return formatLocalIso(dt);
}

function daysBetweenIso(fromIso: string | null, toIso: string): number | null {
  if (!fromIso || !/^\d{4}-\d{2}-\d{2}$/.test(fromIso)) return null;
  const [fy, fm, fd] = fromIso.split('-').map(Number);
  const [ty, tm, td] = toIso.split('-').map(Number);
  const a = Date.UTC(fy, fm - 1, fd);
  const b = Date.UTC(ty, tm - 1, td);
  return Math.max(0, Math.round((b - a) / (1000 * 60 * 60 * 24)));
}

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function normalizeSpanishKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function cleanTreatmentLabel(rawName: string): string {
  return rawName
    .replace(/\s*\(Tarifa VIP\)\s*/gi, ' ')
    .replace(/\s*\(Lealtad\s+\d+\+1\s+gratis\)\s*/gi, ' ')
    .replace(/\s*\(Cortes[ií]a\s+lealtad[^)]*\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreTreatmentDisplayLabel(label: string): number {
  const accentCount = (label.match(/[áéíóúüñÁÉÍÓÚÜÑ]/g) ?? []).length;
  const letters = label.match(/[a-zA-ZáéíóúüñÁÉÍÓÚÜÑ]/g) ?? [];
  const upperCount = (label.match(/[A-ZÁÉÍÓÚÜÑ]/g) ?? []).length;
  const isAllCaps = letters.length > 3 && upperCount === letters.length;
  const titleStarts = (label.match(/(?:^|[\s(])[A-ZÁÉÍÓÚÜÑ]/g) ?? []).length;
  return accentCount * 20 + (isAllCaps ? -15 : titleStarts * 3);
}

function parseMonthsQuery(raw: unknown): number | 'all' {
  const rawMonthsParam = String(raw ?? '6').trim().toLowerCase();
  if (rawMonthsParam === 'all') return 'all';
  const parsed = Number(rawMonthsParam);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(36, Math.round(parsed))) : 6;
}

function buildReportsOverview(months: number | 'all') {
  const db = getDb();
  const now = new Date();
  const todayIso = formatLocalIso(now);
  const currentYear = now.getFullYear();
  const currentMonthPrefix = `${currentYear}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const activeCutoffIso = getCutoffIsoMonthsAgo(3);
  const yearCutoffIso = getCutoffIsoMonthsAgo(12);
  const yearStartIso = `${currentYear}-01-01`;
  const yearEndIso = `${currentYear}-12-31`;

  // Period start ISO for filtering period treatments & visits
  let periodStartIso: string | null = null;
  if (months !== 'all') {
    const startDt = new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);
    periodStartIso = formatLocalIso(startDt);
  }

  // 1. Non-archived patients + active/inactive/VIP calculation
  const patientRows = db
    .prepare(
      `SELECT p.*,
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year
       FROM patients p
       WHERE COALESCE(p.archivado, 0) = 0`
    )
    .all({ yearStartIso, yearEndIso }) as (PatientRecord & {
    last_visit_date: string | null;
    visits_current_year: number;
  })[];

  let activeCount = 0;
  let inactiveCount = 0;
  let noVisitsCount = 0;
  let vipCount = 0;
  let newThisMonth = 0;

  interface ReportPatientEntry {
    id: number;
    apellidos: string;
    nombres: string;
    telefono: string | null;
    fecha_registro: string;
    last_visit_date: string | null;
    days_since_last_visit: number | null;
    consultas_completadas: number;
    tiene_diabetes: number;
    es_vip: number;
  }

  const inactivePatients: ReportPatientEntry[] = [];
  const patientsWithoutVisits: ReportPatientEntry[] = [];

  for (const p of patientRows) {
    const hasVisit = Boolean(p.last_visit_date);
    const isActive = Boolean(p.last_visit_date && p.last_visit_date >= activeCutoffIso);
    const activeWithinYear = Boolean(p.last_visit_date && p.last_visit_date >= yearCutoffIso);
    const isAutoVip = activeWithinYear && (p.visits_current_year ?? 0) >= 3;
    const isVip = Number(p.vip_manual ?? 0) === 1 || isAutoVip;

    if (!hasVisit) {
      // Newly registered / never-consulted patients belong to "Sin consulta aún",
      // NOT "Inactivos (> 3 meses)"!
      noVisitsCount++;
      patientsWithoutVisits.push({
        id: p.id,
        apellidos: p.apellidos,
        nombres: p.nombres,
        telefono: p.telefono,
        fecha_registro: p.fecha_registro,
        last_visit_date: null,
        days_since_last_visit: null,
        consultas_completadas: p.consultas_completadas,
        tiene_diabetes: p.tiene_diabetes,
        es_vip: isVip ? 1 : 0,
      });
    } else if (isActive) {
      activeCount++;
    } else {
      inactiveCount++;
      inactivePatients.push({
        id: p.id,
        apellidos: p.apellidos,
        nombres: p.nombres,
        telefono: p.telefono,
        fecha_registro: p.fecha_registro,
        last_visit_date: p.last_visit_date,
        days_since_last_visit: daysBetweenIso(p.last_visit_date, todayIso),
        consultas_completadas: p.consultas_completadas,
        tiene_diabetes: p.tiene_diabetes,
        es_vip: isVip ? 1 : 0,
      });
    }
    if (isVip) vipCount++;
    if (p.fecha_registro && p.fecha_registro.startsWith(currentMonthPrefix)) {
      newThisMonth++;
    }
  }

  inactivePatients.sort((a, b) => {
    if (a.last_visit_date && b.last_visit_date) {
      return b.last_visit_date.localeCompare(a.last_visit_date);
    }
    return b.fecha_registro.localeCompare(a.fecha_registro);
  });

  patientsWithoutVisits.sort((a, b) => b.fecha_registro.localeCompare(a.fecha_registro));

  // 2. Monthly new patients buckets
  const monthBuckets: { month: string; label: string; count: number }[] = [];
  const monthMap = new Map<string, number>();

  const formatMonthLabel = (yyyyMm: string): string => {
    const [yStr, mStr] = yyyyMm.split('-');
    const y = Number(yStr);
    const m = Number(mStr);
    if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return yyyyMm;
    return `${MONTH_SHORT_ES[m - 1]} ${y}`;
  };

  if (months === 'all') {
    const countsByMonth = new Map<string, number>();
    let earliestMonth = currentMonthPrefix;
    for (const p of patientRows) {
      const m = p.fecha_registro?.slice(0, 7);
      if (m && /^\d{4}-\d{2}$/.test(m)) {
        countsByMonth.set(m, (countsByMonth.get(m) ?? 0) + 1);
        if (m < earliestMonth) earliestMonth = m;
      }
    }

    const [ey, em] = earliestMonth.split('-').map(Number);
    const diffMonths = (now.getFullYear() - ey) * 12 + (now.getMonth() + 1 - em) + 1;

    if (diffMonths <= 12) {
      const span = Math.max(1, diffMonths);
      for (let i = span - 1; i >= 0; i--) {
        const dt = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
        monthBuckets.push({
          month: key,
          label: formatMonthLabel(key),
          count: countsByMonth.get(key) ?? 0,
        });
      }
    } else {
      // Multi-year history: include every month that has registrations + the last 6 consecutive months
      const keySet = new Set<string>(countsByMonth.keys());
      for (let i = 5; i >= 0; i--) {
        const dt = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
        keySet.add(key);
      }
      const sortedKeys = Array.from(keySet).sort((a, b) => a.localeCompare(b));
      for (const key of sortedKeys) {
        monthBuckets.push({
          month: key,
          label: formatMonthLabel(key),
          count: countsByMonth.get(key) ?? 0,
        });
      }
    }
  } else {
    const bucketCount = months;
    for (let i = bucketCount - 1; i >= 0; i--) {
      const dt = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      monthMap.set(key, 0);
      monthBuckets.push({ month: key, label: formatMonthLabel(key), count: 0 });
    }

    for (const p of patientRows) {
      const key = p.fecha_registro?.slice(0, 7);
      if (key && monthMap.has(key)) {
        monthMap.set(key, (monthMap.get(key) ?? 0) + 1);
      }
    }
    for (const bucket of monthBuckets) {
      bucket.count = monthMap.get(bucket.month) ?? 0;
    }
  }

  // 3. Visits counts & most requested treatments (filtered by selected period or all-time, excluding annulled & unsigned drafts)
  const visitsTotalRow = db
    .prepare(`SELECT COUNT(*) AS count FROM visits WHERE ${COMPLETED_VISIT_CONDITION}`)
    .get() as { count: number };
  const visitsMonthRow = db
    .prepare(
      `SELECT COUNT(*) AS count FROM visits WHERE ${COMPLETED_VISIT_CONDITION} AND fecha LIKE ?`
    )
    .get(`${currentMonthPrefix}%`) as { count: number };

  // Group treatment names case- and accent-insensitively while preserving the best Spanish display label
  const treatmentBuckets = new Map<string, { count: number; variants: Map<string, number> }>();
  const addTreatment = (rawName: string, qty = 1) => {
    const cleaned = cleanTreatmentLabel(rawName);
    if (!cleaned) return;
    const key = normalizeSpanishKey(cleaned);
    if (!key) return;
    let bucket = treatmentBuckets.get(key);
    if (!bucket) {
      bucket = { count: 0, variants: new Map<string, number>() };
      treatmentBuckets.set(key, bucket);
    }
    bucket.count += qty;
    bucket.variants.set(cleaned, (bucket.variants.get(cleaned) ?? 0) + qty);
  };

  const visitProcRows = periodStartIso
    ? (db
        .prepare(
          `SELECT procedimientos_json FROM visits WHERE ${COMPLETED_VISIT_CONDITION} AND procedimientos_json IS NOT NULL AND fecha >= ?`
        )
        .all(periodStartIso) as { procedimientos_json: string }[])
    : (db
        .prepare(
          `SELECT procedimientos_json FROM visits WHERE ${COMPLETED_VISIT_CONDITION} AND procedimientos_json IS NOT NULL`
        )
        .all() as { procedimientos_json: string }[]);

  for (const row of visitProcRows) {
    try {
      const parsed = JSON.parse(row.procedimientos_json);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') addTreatment(item, 1);
        }
      }
    } catch {
      // ignore malformed json
    }
  }

  // Only include standalone POS service tickets (visit_id IS NULL) to avoid double-counting
  // consultations whose procedures are already counted from visits.procedimientos_json
  const billedServiceRows = periodStartIso
    ? (db
        .prepare(
          `SELECT ti.descripcion, SUM(ti.cantidad) AS total_qty
           FROM ticket_items ti
           INNER JOIN tickets t ON t.id = ti.ticket_id
           WHERE ti.item_tipo = 'servicio'
             AND t.visit_id IS NULL
             AND (t.estado IS NULL OR t.estado != 'cancelado')
             AND t.fecha >= ?
           GROUP BY ti.descripcion`
        )
        .all(periodStartIso) as { descripcion: string; total_qty: number }[])
    : (db
        .prepare(
          `SELECT ti.descripcion, SUM(ti.cantidad) AS total_qty
           FROM ticket_items ti
           INNER JOIN tickets t ON t.id = ti.ticket_id
           WHERE ti.item_tipo = 'servicio'
             AND t.visit_id IS NULL
             AND (t.estado IS NULL OR t.estado != 'cancelado')
           GROUP BY ti.descripcion`
        )
        .all() as { descripcion: string; total_qty: number }[]);

  for (const row of billedServiceRows) {
    addTreatment(row.descripcion, Number(row.total_qty) || 1);
  }

  const pickBestTreatmentLabel = (variants: Map<string, number>): string => {
    let bestLabel = '';
    let bestScore = -Infinity;
    let bestFreq = -1;
    for (const [label, freq] of variants.entries()) {
      const score = scoreTreatmentDisplayLabel(label);
      if (
        score > bestScore ||
        (score === bestScore && freq > bestFreq) ||
        (score === bestScore && freq === bestFreq && label.localeCompare(bestLabel, 'es') < 0)
      ) {
        bestLabel = label;
        bestScore = score;
        bestFreq = freq;
      }
    }
    return bestLabel;
  };

  const totalTreatmentEntries = Array.from(treatmentBuckets.values()).reduce(
    (s, b) => s + b.count,
    0
  );
  const topTreatments = Array.from(treatmentBuckets.values())
    .map((bucket) => ({
      name: pickBestTreatmentLabel(bucket.variants),
      count: bucket.count,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'es'))
    .slice(0, 10)
    .map(({ name, count }) => ({
      name,
      count,
      sharePct:
        totalTreatmentEntries > 0 ? Math.round((count / totalTreatmentEntries) * 100) : 0,
    }));

  return {
    todayIso,
    overview: {
      months,
      kpis: {
        total_patients: patientRows.length,
        active_patients: activeCount,
        inactive_patients: inactiveCount,
        no_visits_patients: noVisitsCount,
        vip_patients: vipCount,
        new_patients_this_month: newThisMonth,
        visits_this_month: visitsMonthRow.count,
        visits_total: visitsTotalRow.count,
      },
      monthly_new_patients: monthBuckets,
      top_treatments: topTreatments,
      inactive_patients: inactivePatients.slice(0, 100),
      patients_without_visits: patientsWithoutVisits.slice(0, 100),
    },
  };
}

/**
 * GET /api/reports/overview?months=1|2|3|4|5|6|9|12|all
 */
router.get('/overview', (req, res) => {
  const months = parseMonthsQuery(req.query.months);
  const { overview } = buildReportsOverview(months);
  res.json(overview);
});

router.get('/overview/pdf', async (req, res, next) => {
  try {
    const months = parseMonthsQuery(req.query.months);
    const { todayIso, overview } = buildReportsOverview(months);
    const periodLabel =
      months === 'all'
        ? 'Todo el historial'
        : months === 1
          ? 'Ultimo mes'
          : `Ultimos ${months} meses`;
    const pdfBuf = await generateClinicReportPdfBuffer({
      periodLabel,
      generatedDate: todayIso,
      generatedBy: req.user?.nombre_completo ?? 'Dinorah Salas Blancarte',
      kpis: overview.kpis,
      monthly_new_patients: overview.monthly_new_patients,
      top_treatments: overview.top_treatments,
      inactive_patients: overview.inactive_patients,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Reporte-Clinica-${todayIso}.pdf"`
    );
    res.send(pdfBuf);
  } catch (err) {
    next(err);
  }
});

router.get('/overview/csv', (req, res) => {
  const months = parseMonthsQuery(req.query.months);
  const { todayIso, overview } = buildReportsOverview(months);
  const lines: string[] = [];
  lines.push(['REPORTE CLINICO - CUIDANDO TUS PIES', `Fecha: ${todayIso}`].map(csvCell).join(','));
  lines.push('');
  lines.push(['INDICADOR', 'VALOR'].join(','));
  lines.push(['Total pacientes', overview.kpis.total_patients].join(','));
  lines.push(['Activos (<= 3 meses)', overview.kpis.active_patients].join(','));
  lines.push(['Inactivos (> 3 meses)', overview.kpis.inactive_patients].join(','));
  lines.push(['Sin consulta aun', overview.kpis.no_visits_patients].join(','));
  lines.push(['Pacientes VIP', overview.kpis.vip_patients].join(','));
  lines.push(['Nuevos este mes', overview.kpis.new_patients_this_month].join(','));
  lines.push(['Consultas este mes', overview.kpis.visits_this_month].join(','));
  lines.push(['Consultas totales', overview.kpis.visits_total].join(','));
  lines.push('');
  lines.push(['PACIENTES NUEVOS POR MES', 'Mes', 'Registros'].join(','));
  for (const b of overview.monthly_new_patients) {
    lines.push(['Mes', b.label, b.count].map(csvCell).join(','));
  }
  lines.push('');
  lines.push(['TRATAMIENTOS MAS SOLICITADOS', 'Tratamiento', 'Cantidad', 'Porcentaje'].join(','));
  for (const t of overview.top_treatments) {
    lines.push(['Tratamiento', t.name, t.count, `${t.sharePct}%`].map(csvCell).join(','));
  }
  lines.push('');
  lines.push(
    ['PACIENTES INACTIVOS (>3 MESES)', 'Paciente', 'Telefono', 'Ultima consulta', 'Dias inactivo']
      .map(csvCell)
      .join(',')
  );
  for (const p of overview.inactive_patients) {
    lines.push(
      [
        'Inactivo',
        `${p.apellidos}, ${p.nombres}`,
        p.telefono || '',
        p.last_visit_date || 'Sin consultas',
        p.days_since_last_visit ?? '',
      ]
        .map(csvCell)
        .join(',')
    );
  }
  const csv = `\uFEFF${lines.join('\r\n')}`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="Reporte-Clinica-${todayIso}.csv"`
  );
  res.send(csv);
});

export default router;
