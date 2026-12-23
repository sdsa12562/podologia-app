import { Router } from 'express';
import { requireAuth } from '../auth';
import { getDb, normalizeSpanish } from '../db';
import type { ActivityLogRecord } from '../types';

const router = Router();
router.use(requireAuth);

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

/**
 * GET /api/logs
 * Strictly administrator-only (`podologa`) audit log feed showing every recorded event with date & time.
 */
router.get('/', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Acceso restringido: solo la podóloga (administradora) puede consultar la bitácora de actividad.',
    });
    return;
  }

  const db = getDb();
  const moduleFilter = typeof req.query.module === 'string' ? req.query.module.trim() : 'all';
  const usernameFilter = typeof req.query.username === 'string' ? req.query.username.trim() : 'all';
  const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : '';
  const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : '';
  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 250;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(500, Math.round(limitRaw)) : 250;

  const clauses: string[] = [];
  const params: Record<string, unknown> = { limit };

  if (moduleFilter && moduleFilter !== 'all') {
    params.moduleFilter = moduleFilter;
    clauses.push('module = @moduleFilter');
  }
  if (usernameFilter && usernameFilter !== 'all') {
    params.usernameFilter = usernameFilter;
    clauses.push('username = @usernameFilter');
  }
  if (from) {
    params.fromTs = `${from} 00:00:00`;
    clauses.push('created_at >= @fromTs');
  }
  if (to) {
    params.toTs = `${to} 23:59:59`;
    clauses.push('created_at <= @toTs');
  }
  if (rawQuery) {
    params.qLike = `%${normalizeSpanish(rawQuery)}%`;
    clauses.push(`(
      normalize_es(summary) LIKE @qLike
      OR normalize_es(COALESCE(user_name, '')) LIKE @qLike
      OR normalize_es(module) LIKE @qLike
      OR normalize_es(action) LIKE @qLike
    )`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const logs = db
    .prepare(
      `SELECT *
       FROM activity_logs
       ${whereSql}
       ORDER BY id DESC
       LIMIT @limit`
    )
    .all(params) as ActivityLogRecord[];

  const todayPrefix = `${getLocalTodayIso()}%`;
  const summaryRow = db
    .prepare(
      `SELECT
        COUNT(*) AS total_all,
        SUM(CASE WHEN created_at LIKE @todayPrefix THEN 1 ELSE 0 END) AS today_count,
        SUM(CASE WHEN user_role = 'podologa' THEN 1 ELSE 0 END) AS podologa_count,
        SUM(CASE WHEN user_role = 'asistente' THEN 1 ELSE 0 END) AS asistente_count
       FROM activity_logs`
    )
    .get({ todayPrefix }) as Record<string, number | null>;

  res.json({
    logs,
    summary: {
      total_all: summaryRow.total_all ?? 0,
      today_count: summaryRow.today_count ?? 0,
      podologa_count: summaryRow.podologa_count ?? 0,
      asistente_count: summaryRow.asistente_count ?? 0,
      filtered_count: logs.length,
    },
  });
});

export default router;
