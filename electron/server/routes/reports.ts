import { Router } from 'express';
import { requireAuth } from '../auth';
import { getDb } from '../db';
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

/**
 * GET /api/reports/overview?months=1|2|3|4|5|6|9|12|all
 * Clinic analytics: monthly new patients, most requested treatments,
 * and inactive patients (>3 months without consultation) to re-contact.
 */
router.get('/overview', (req, res) => {
  const rawMonthsParam = String(req.query.months ?? '6').trim().toLowerCase();
  const isAllTime = rawMonthsParam === 'all';
  const parsedMonths = Number(rawMonthsParam);
  const months: number | 'all' = isAllTime
    ? 'all'
    : Number.isFinite(parsedMonths)
      ? Math.max(1, Math.min(36, Math.round(parsedMonths)))
      : 6;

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

  // 1. Patients + active/inactive/VIP calculation
  const patientRows = db
    .prepare(
      `SELECT p.*,
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id) AS last_visit_date,
        (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year
       FROM patients p`
    )
    .all({ yearStartIso, yearEndIso }) as (PatientRecord & {
    last_visit_date: string | null;
    visits_current_year: number;
  })[];

  let activeCount = 0;
  let inactiveCount = 0;
  let vipCount = 0;
  let newThisMonth = 0;

  const inactivePatients: {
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
  }[] = [];

  for (const p of patientRows) {
    const isActive = Boolean(p.last_visit_date && p.last_visit_date >= activeCutoffIso);
    const activeWithinYear = Boolean(p.last_visit_date && p.last_visit_date >= yearCutoffIso);
    const isAutoVip = activeWithinYear && (p.visits_current_year ?? 0) >= 3;
    const isVip = p.es_vip === 1 || isAutoVip;

    if (isActive) activeCount++;
    else {
      inactiveCount++;
      inactivePatients.push({
        id: p.id,
        apellidos: p.apellidos,
        nombres: p.nombres,
        telefono: p.telefono,
        fecha_registro: p.fecha_registro,
        last_visit_date: p.last_visit_date,
        days_since_last_visit: daysBetweenIso(p.last_visit_date ?? p.fecha_registro, todayIso),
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
    if (a.last_visit_date && !b.last_visit_date) return -1;
    if (!a.last_visit_date && b.last_visit_date) return 1;
    if (a.last_visit_date && b.last_visit_date) {
      return b.last_visit_date.localeCompare(a.last_visit_date);
    }
    return b.fecha_registro.localeCompare(a.fecha_registro);
  });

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

  // 3. Visits counts & most requested treatments (filtered by selected period or all-time)
  const visitsTotalRow = db.prepare('SELECT COUNT(*) AS count FROM visits').get() as { count: number };
  const visitsMonthRow = db
    .prepare('SELECT COUNT(*) AS count FROM visits WHERE fecha LIKE ?')
    .get(`${currentMonthPrefix}%`) as { count: number };

  const treatmentCounts = new Map<string, number>();
  const addTreatment = (rawName: string, qty = 1) => {
    const cleaned = rawName.replace(/\s*\(Tarifa VIP\)\s*/gi, '').trim();
    if (!cleaned) return;
    treatmentCounts.set(cleaned, (treatmentCounts.get(cleaned) ?? 0) + qty);
  };

  const visitProcRows = periodStartIso
    ? (db
        .prepare(
          'SELECT procedimientos_json FROM visits WHERE procedimientos_json IS NOT NULL AND fecha >= ?'
        )
        .all(periodStartIso) as { procedimientos_json: string }[])
    : (db
        .prepare('SELECT procedimientos_json FROM visits WHERE procedimientos_json IS NOT NULL')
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

  const billedServiceRows = periodStartIso
    ? (db
        .prepare(
          `SELECT ti.descripcion, SUM(ti.cantidad) AS total_qty
           FROM ticket_items ti
           INNER JOIN tickets t ON t.id = ti.ticket_id
           WHERE ti.item_tipo = 'servicio' AND t.fecha >= ?
           GROUP BY ti.descripcion`
        )
        .all(periodStartIso) as { descripcion: string; total_qty: number }[])
    : (db
        .prepare(
          "SELECT descripcion, SUM(cantidad) AS total_qty FROM ticket_items WHERE item_tipo = 'servicio' GROUP BY descripcion"
        )
        .all() as { descripcion: string; total_qty: number }[]);

  for (const row of billedServiceRows) {
    addTreatment(row.descripcion, Number(row.total_qty) || 1);
  }

  const totalTreatmentEntries = Array.from(treatmentCounts.values()).reduce((s, n) => s + n, 0);
  const topTreatments = Array.from(treatmentCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([name, count]) => ({
      name,
      count,
      sharePct:
        totalTreatmentEntries > 0 ? Math.round((count / totalTreatmentEntries) * 100) : 0,
    }));

  res.json({
    months,
    kpis: {
      total_patients: patientRows.length,
      active_patients: activeCount,
      inactive_patients: inactiveCount,
      vip_patients: vipCount,
      new_patients_this_month: newThisMonth,
      visits_this_month: visitsMonthRow.count,
      visits_total: visitsTotalRow.count,
    },
    monthly_new_patients: monthBuckets,
    top_treatments: topTreatments,
    inactive_patients: inactivePatients.slice(0, 100),
  });
});

export default router;
