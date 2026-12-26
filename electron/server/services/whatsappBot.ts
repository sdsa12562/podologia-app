import { logActivity } from '../audit';
import { completedVisitSql, getDb, getSetting, setSetting } from '../db';
import type { AuthenticatedRequestUser } from '../types';

export type WhatsAppRuleType = 'inactive' | 'diabetes' | 'loyalty' | 'appointment_24h';
export type WhatsAppInactiveScope = 'vip_recurrent' | 'all_1y';

export interface WhatsAppBotConfig {
  enabled: boolean;
  paused_by_restore?: boolean;
  phone_number_id: string;
  has_api_token: boolean;
  language: string;
  tpl_inactive: string;
  tpl_diabetes: string;
  tpl_loyalty: string;
  tpl_appointment: string;
  rule_inactive: boolean;
  inactive_scope: WhatsAppInactiveScope;
  inactive_max_attempts: 1 | 2;
  rule_diabetes: boolean;
  diabetes_days: 45 | 60;
  rule_loyalty: boolean;
  rule_appointment: boolean;
  require_visit: boolean;
  daily_cap: number;
  monthly_cap: number;
  send_hour: number;
  allow_sundays: boolean;
}

export interface WhatsAppQueueCandidate {
  patient_id: number;
  patient_name: string;
  patient_first_name: string;
  phone_raw: string;
  phone_e164: string;
  rule_type: WhatsAppRuleType;
  rule_label: string;
  reason: string;
  cycle_key: string;
  template_name: string;
  body_params: string[];
  estimated_cost_mxn: number;
  will_send_today: boolean;
  blocked_by_cap: boolean;
  es_vip: boolean;
  tiene_diabetes: boolean;
  appointment_id?: number;
  appointment_fecha_hora?: string;
}

export type WhatsAppLogStatus = 'pending' | 'held' | 'sent' | 'delivered' | 'error' | 'skipped';

export interface WhatsAppLogRecord {
  id: number;
  patient_id: number | null;
  patient_name: string;
  phone: string;
  rule_type: WhatsAppRuleType | 'test';
  cycle_key: string;
  template_name: string;
  status: WhatsAppLogStatus;
  provider_status: string | null;
  meta_message_id: string | null;
  error_message: string | null;
  estimated_cost_mxn: number;
  sent_at: string;
}

export interface WhatsAppQueueStats {
  sent_today: number;
  sent_this_month: number;
  daily_cap: number;
  monthly_cap: number;
  remaining_today: number;
  remaining_this_month: number;
  queued_eligible_total: number;
  queued_for_today: number;
  estimated_today_cost_mxn: number;
  estimated_month_cost_mxn: number;
  in_schedule_window: boolean;
  schedule_note: string;
}

// Conservative Meta Mexico Cloud API template estimate in MXN (~$0.65 utility / ~$0.85 marketing)
const COST_ESTIMATE_MXN: Record<WhatsAppRuleType, number> = {
  appointment_24h: 0.35,
  diabetes: 0.75,
  loyalty: 0.85,
  inactive: 0.85,
};

const GRAPH_API_VERSION = 'v25.0';
let isSendingQueue = false;
let isSchedulerSuspended = false;

export function setWhatsAppSchedulerSuspended(suspended: boolean): void {
  isSchedulerSuspended = suspended;
}

function getLocalTodayIso(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function getLocalTimestamp(now = new Date()): string {
  return `${getLocalTodayIso(now)} ${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
}

function getLocalMonthPrefix(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso.slice(0, 10)}T12:00:00`).getTime();
  const b = new Date(`${toIso.slice(0, 10)}T12:00:00`).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.floor((b - a) / (1000 * 60 * 60 * 24)));
}

function formatDateFriendlyEs(isoDateTime: string): {
  dateText: string;
  timeText: string;
  weekdayEs: string;
} {
  const datePart = isoDateTime.slice(0, 10);
  const timePart = isoDateTime.slice(11, 16) || '10:00';
  const [y, m, d] = datePart.split('-').map(Number);
  const months = [
    'ene',
    'feb',
    'mar',
    'abr',
    'may',
    'jun',
    'jul',
    'ago',
    'sep',
    'oct',
    'nov',
    'dic',
  ];
  const weekdays = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  const validDate = Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d);
  const dateText = validDate ? `${d} de ${months[(m - 1) % 12] ?? m}` : datePart;
  const weekdayEs = validDate ? weekdays[new Date(y, m - 1, d).getDay()] ?? '' : '';
  return { dateText, timeText: timePart, weekdayEs };
}

/**
 * Normalizes a clinic phone number to WhatsApp Cloud API E.164 digits (no leading +).
 * - 10-digit Mexican local number -> "52" + 10 digits (e.g. 6272797509 -> 526272797509)
 * - 12-digit 52XXXXXXXXXX or 13-digit 521XXXXXXXXXX -> accepted cleanly
 * - 11-15 digit international E.164 -> accepted cleanly
 * - Returns null if empty, too short (<10 digits), or clearly invalid (all identical digits).
 */
export function normalizeWhatsAppPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  if (/^(\d)\1+$/.test(digits)) return null; // Reject 0000000000, 1111111111, etc.
  if (digits.length === 10) {
    return `52${digits}`;
  }
  return digits;
}

export function getWhatsAppBotConfig(): WhatsAppBotConfig {
  const rawScope = getSetting('whatsapp_inactive_scope', 'vip_recurrent');
  const inactiveScope: WhatsAppInactiveScope =
    rawScope === 'all_1y' ? 'all_1y' : 'vip_recurrent';
  const rawMaxAttempts = Number(getSetting('whatsapp_inactive_max_attempts', '1'));
  const inactiveMaxAttempts: 1 | 2 = rawMaxAttempts >= 2 ? 2 : 1;
  const rawDiabDays = Number(getSetting('whatsapp_diabetes_days', '45'));
  const diabetesDays: 45 | 60 = rawDiabDays >= 60 ? 60 : 45;
  const dailyCap = Math.min(200, Math.max(1, Number(getSetting('whatsapp_daily_cap', '10')) || 10));
  const monthlyCap = Math.min(
    2000,
    Math.max(1, Number(getSetting('whatsapp_monthly_cap', '80')) || 80)
  );
  const sendHour = Math.min(20, Math.max(7, Number(getSetting('whatsapp_send_hour', '10')) || 10));

  return {
    enabled: getSetting('whatsapp_bot_enabled', '0') === '1',
    paused_by_restore: getSetting('whatsapp_bot_paused_by_restore', '0') === '1',
    phone_number_id: getSetting('whatsapp_phone_number_id', '').trim(),
    has_api_token: getSetting('whatsapp_api_token', '').trim().length > 0,
    language: getSetting('whatsapp_language', 'es_MX').trim() || 'es_MX',
    tpl_inactive: getSetting('whatsapp_tpl_inactive', 'recordatorio_regreso').trim() || 'recordatorio_regreso',
    tpl_diabetes: getSetting('whatsapp_tpl_diabetes', 'control_pie_diabetico').trim() || 'control_pie_diabetico',
    tpl_loyalty: getSetting('whatsapp_tpl_loyalty', 'recompensa_lealtad').trim() || 'recompensa_lealtad',
    tpl_appointment:
      getSetting('whatsapp_tpl_appointment', 'recordatorio_cita_24h').trim() || 'recordatorio_cita_24h',
    rule_inactive: getSetting('whatsapp_rule_inactive', '1') === '1',
    inactive_scope: inactiveScope,
    inactive_max_attempts: inactiveMaxAttempts,
    rule_diabetes: getSetting('whatsapp_rule_diabetes', '1') === '1',
    diabetes_days: diabetesDays,
    rule_loyalty: getSetting('whatsapp_rule_loyalty', '1') === '1',
    rule_appointment: getSetting('whatsapp_rule_appointment', '0') === '1',
    require_visit: getSetting('whatsapp_require_visit', '1') === '1',
    daily_cap: dailyCap,
    monthly_cap: monthlyCap,
    send_hour: sendHour,
    allow_sundays: getSetting('whatsapp_allow_sundays', '0') === '1',
  };
}

export function updateWhatsAppBotConfig(body: Record<string, unknown>): {
  config: WhatsAppBotConfig;
  changed: string[];
} {
  const changed: string[] = [];

  const setBool = (field: string, settingKey: string, label: string) => {
    if (body[field] !== undefined) {
      const val = body[field] === true || body[field] === '1' || body[field] === 1;
      setSetting(settingKey, val ? '1' : '0');
      changed.push(`${label}=${val ? 'si' : 'no'}`);
    }
  };

  const setStr = (field: string, settingKey: string, label: string, maxLen = 120) => {
    if (typeof body[field] === 'string') {
      const val = body[field].trim().slice(0, maxLen);
      setSetting(settingKey, val);
      changed.push(label);
    }
  };

  setBool('enabled', 'whatsapp_bot_enabled', 'bot_activo');
  if (body.enabled === true || body.enabled === '1' || body.enabled === 1) {
    setSetting('whatsapp_bot_paused_by_restore', '0');
  }
  setStr('phone_number_id', 'whatsapp_phone_number_id', 'phone_number_id', 80);
  if (typeof body.api_token === 'string') {
    const trimmed = body.api_token.trim();
    // Allow clearing explicitly with '' or updating when non-empty
    setSetting('whatsapp_api_token', trimmed);
    changed.push(trimmed ? 'api_token=actualizado' : 'api_token=eliminado');
  }
  setStr('language', 'whatsapp_language', 'idioma', 20);
  setStr('tpl_inactive', 'whatsapp_tpl_inactive', 'tpl_inactive', 80);
  setStr('tpl_diabetes', 'whatsapp_tpl_diabetes', 'tpl_diabetes', 80);
  setStr('tpl_loyalty', 'whatsapp_tpl_loyalty', 'tpl_loyalty', 80);
  setStr('tpl_appointment', 'whatsapp_tpl_appointment', 'tpl_appointment', 80);

  setBool('rule_inactive', 'whatsapp_rule_inactive', 'regla_inactivos');
  if (body.inactive_scope === 'vip_recurrent' || body.inactive_scope === 'all_1y') {
    setSetting('whatsapp_inactive_scope', body.inactive_scope);
    changed.push(`alcance_inactivos=${body.inactive_scope}`);
  }
  if (body.inactive_max_attempts !== undefined) {
    const n = Number(body.inactive_max_attempts) >= 2 ? 2 : 1;
    setSetting('whatsapp_inactive_max_attempts', String(n));
    changed.push(`max_intentos=${n}`);
  }

  setBool('rule_diabetes', 'whatsapp_rule_diabetes', 'regla_diabetes');
  if (body.diabetes_days !== undefined) {
    const d = Number(body.diabetes_days) >= 60 ? 60 : 45;
    setSetting('whatsapp_diabetes_days', String(d));
    changed.push(`dias_diabetes=${d}`);
  }

  setBool('rule_loyalty', 'whatsapp_rule_loyalty', 'regla_lealtad');
  setBool('rule_appointment', 'whatsapp_rule_appointment', 'regla_cita_24h');
  setBool('require_visit', 'whatsapp_require_visit', 'requerir_consulta');
  setBool('allow_sundays', 'whatsapp_allow_sundays', 'permitir_domingos');

  if (body.daily_cap !== undefined) {
    const n = Math.min(200, Math.max(1, Math.round(Number(body.daily_cap) || 10)));
    setSetting('whatsapp_daily_cap', String(n));
    changed.push(`limite_diario=${n}`);
  }
  if (body.monthly_cap !== undefined) {
    const n = Math.min(2000, Math.max(1, Math.round(Number(body.monthly_cap) || 80)));
    setSetting('whatsapp_monthly_cap', String(n));
    changed.push(`limite_mensual=${n}`);
  }
  if (body.send_hour !== undefined) {
    const h = Math.min(20, Math.max(7, Math.round(Number(body.send_hour) || 10)));
    setSetting('whatsapp_send_hour', String(h));
    changed.push(`hora_envio=${h}:00`);
  }

  return { config: getWhatsAppBotConfig(), changed };
}

export function getRecentWhatsAppLogs(limit = 60): WhatsAppLogRecord[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT id, patient_id, patient_name, phone, rule_type, cycle_key, template_name,
              status, provider_status, meta_message_id, error_message, estimated_cost_mxn, sent_at
       FROM whatsapp_logs
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(limit) as WhatsAppLogRecord[];
}

/**
 * Evaluates all enabled reminder rules against live patients, appointments, and whatsapp_logs,
 * applying all clinic safety & cost guards (archived, out-of-scope, opt-out, upcoming appointment,
 * invalid phone, require_visit, duplicate lock, and daily/monthly caps).
 */
export function computeWhatsAppQueue(now = new Date()): {
  config: WhatsAppBotConfig;
  stats: WhatsAppQueueStats;
  queue: WhatsAppQueueCandidate[];
} {
  const db = getDb();
  const config = getWhatsAppBotConfig();
  const todayIso = getLocalTodayIso(now);
  const monthPrefix = getLocalMonthPrefix(now);
  const currentYear = String(now.getFullYear());
  const yearStartIso = `${currentYear}-01-01`;
  const yearEndIso = `${currentYear}-12-31`;

  // Count already dispatched/in-flight messages today & this month (W06: includes held/pending/delivered)
  const sentTodayRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM whatsapp_logs
       WHERE status IN ('sent', 'held', 'pending', 'delivered')
         AND rule_type != 'test'
         AND substr(sent_at, 1, 10) = ?`
    )
    .get(todayIso) as { cnt: number };

  const sentMonthRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(estimated_cost_mxn), 0) AS cost
       FROM whatsapp_logs
       WHERE status IN ('sent', 'held', 'pending', 'delivered')
         AND rule_type != 'test'
         AND substr(sent_at, 1, 7) = ?`
    )
    .get(monthPrefix) as { cnt: number; cost: number };

  const sentToday = sentTodayRow.cnt ?? 0;
  const sentThisMonth = sentMonthRow.cnt ?? 0;
  const remainingToday = Math.max(0, config.daily_cap - sentToday);
  const remainingThisMonth = Math.max(0, config.monthly_cap - sentThisMonth);
  const effectiveTodayAllowance = Math.min(remainingToday, remainingThisMonth);

  // Schedule window check
  const dayOfWeek = now.getDay(); // 0 = Sun, 1..6 = Mon..Sat
  const hour = now.getHours();
  let inScheduleWindow = true;
  let scheduleNote = `Programado Lun–${config.allow_sundays ? 'Dom' : 'Sáb'} a partir de las ${String(
    config.send_hour
  ).padStart(2, '0')}:00 h`;
  if (dayOfWeek === 0 && !config.allow_sundays) {
    inScheduleWindow = false;
    scheduleNote = 'Hoy es domingo (pausado automáticamente hasta el lunes).';
  } else if (hour < config.send_hour) {
    inScheduleWindow = false;
    scheduleNote = `Esperando horario de envío (${String(config.send_hour).padStart(2, '0')}:00 h).`;
  } else if (hour >= 21) {
    inScheduleWindow = false;
    scheduleNote = 'Horario nocturno (no se envían mensajes después de las 21:00 h).';
  }

  // Load all existing sent/held/pending/delivered/skipped/error log records for fast in-memory duplicate lock & 24h error cooldown
  const historyRows = db
    .prepare(
      `SELECT patient_id, rule_type, cycle_key, status, sent_at, substr(sent_at, 1, 10) AS sent_date
       FROM whatsapp_logs
       WHERE status IN ('sent', 'held', 'pending', 'delivered', 'skipped', 'error') AND patient_id IS NOT NULL`
    )
    .all() as {
    patient_id: number;
    rule_type: string;
    cycle_key: string;
    status: string;
    sent_at: string;
    sent_date: string;
  }[];

  const cycleLockSet = new Set<string>();
  const historyByPatientRule = new Map<string, { cycle_key: string; sent_date: string }[]>();
  const errorStatsByCycle = new Map<string, { count: number; lastTsMs: number }>();

  const parseSqliteLocalTs = (raw: string): number => {
    const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? ms : 0;
  };

  for (const h of historyRows) {
    const cycleComposite = `${h.patient_id}|${h.rule_type}|${h.cycle_key}`;
    if (h.status === 'error') {
      const ts = parseSqliteLocalTs(h.sent_at);
      const prev = errorStatsByCycle.get(cycleComposite);
      errorStatsByCycle.set(cycleComposite, {
        count: (prev?.count ?? 0) + 1,
        lastTsMs: Math.max(prev?.lastTsMs ?? 0, ts),
      });
      continue;
    }
    cycleLockSet.add(cycleComposite);
    const key = `${h.patient_id}|${h.rule_type}`;
    const arr = historyByPatientRule.get(key) ?? [];
    arr.push({ cycle_key: h.cycle_key, sent_date: h.sent_date });
    historyByPatientRule.set(key, arr);
  }

  // Prevents infinite 15-minute error retry storms: max 2 error attempts per cycle & 24h cooldown after any error
  const isCycleBlocked = (patientId: number, ruleType: string, cycleKey: string): boolean => {
    const composite = `${patientId}|${ruleType}|${cycleKey}`;
    if (cycleLockSet.has(composite)) return true;
    const errStat = errorStatsByCycle.get(composite);
    if (!errStat) return false;
    if (errStat.count >= 2) return true;
    if (errStat.lastTsMs > 0 && now.getTime() - errStat.lastTsMs < 24 * 60 * 60 * 1000) {
      return true;
    }
    return false;
  };

  const loyaltyThreshold = Math.max(
    2,
    Math.min(20, Number(getSetting('loyalty_threshold', '6')) || 6)
  );

  const candidates: WhatsAppQueueCandidate[] = [];
  // 1-message-per-patient-per-day lock (W06: includes sent, held, pending, delivered)
  const sentTodayPatientRows = db
    .prepare(
      `SELECT DISTINCT patient_id
       FROM whatsapp_logs
       WHERE status IN ('sent', 'held', 'pending', 'delivered')
         AND rule_type != 'test'
         AND patient_id IS NOT NULL
         AND substr(sent_at, 1, 10) = ?`
    )
    .all(todayIso) as { patient_id: number }[];
  const chosenPatientIds = new Set<number>(sentTodayPatientRows.map((r) => r.patient_id));

  // -------------------------------------------------------------------------
  // RULE 1 (Highest priority): 24h Appointment Reminder (if enabled)
  // W02: cycle_key includes scheduled slot (`appt:<id>:<fecha_hora>`) so rescheduled appointments re-queue cleanly.
  // W03: On Saturdays when allow_sundays=false, also look ahead to Monday so Monday appointments aren't skipped.
  // -------------------------------------------------------------------------
  if (config.rule_appointment) {
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowIso = getLocalTodayIso(tomorrow);

    const targetDates: string[] = [tomorrowIso];
    if (!config.allow_sundays && now.getDay() === 6) {
      const monday = new Date(now);
      monday.setDate(monday.getDate() + 2);
      targetDates.push(getLocalTodayIso(monday));
    }

    const placeholders = targetDates.map(() => '?').join(', ');
    const upcomingAppts = db
      .prepare(
        `SELECT a.id AS appt_id, a.fecha_hora, a.motivo,
                p.id AS patient_id, p.apellidos, p.nombres, p.telefono,
                p.es_vip, p.tiene_diabetes
         FROM appointments a
         INNER JOIN patients p ON p.id = a.patient_id
         WHERE a.estado = 'programada'
           AND a.patient_id IS NOT NULL
           AND COALESCE(a.sync_conflict, 0) = 0
           AND substr(a.fecha_hora, 1, 10) IN (${placeholders})
           AND COALESCE(p.archivado, 0) = 0
           AND COALESCE(p.fuera_de_competencia, 0) = 0
           AND COALESCE(p.whatsapp_opt_out, 0) = 0
         ORDER BY a.fecha_hora ASC`
      )
      .all(...targetDates) as {
      appt_id: number;
      fecha_hora: string;
      motivo: string | null;
      patient_id: number;
      apellidos: string;
      nombres: string;
      telefono: string | null;
      es_vip: number;
      tiene_diabetes: number;
    }[];

    for (const appt of upcomingAppts) {
      if (chosenPatientIds.has(appt.patient_id)) continue;
      const phoneE164 = normalizeWhatsAppPhone(appt.telefono);
      if (!phoneE164) continue;
      // W02: Slot-aware cycle_key so rescheduling creates a fresh cycle while unchanged slots stay locked
      const cycleKey = `appt:${appt.appt_id}:${appt.fecha_hora}`;
      if (isCycleBlocked(appt.patient_id, 'appointment_24h', cycleKey)) continue;

      const apptDateIso = appt.fecha_hora.slice(0, 10);
      const isTomorrow = apptDateIso === tomorrowIso;
      const { dateText, timeText, weekdayEs } = formatDateFriendlyEs(appt.fecha_hora);
      const firstName = appt.nombres.split(/\s+/)[0] || appt.nombres;
      const dateParam = isTomorrow ? dateText : weekdayEs ? `${weekdayEs} ${dateText}` : dateText;
      const reasonText = isTomorrow
        ? `Cita mañana ${dateText} a las ${timeText}`
        : `Cita el ${dateParam} a las ${timeText}`;

      chosenPatientIds.add(appt.patient_id);
      candidates.push({
        patient_id: appt.patient_id,
        patient_name: `${appt.apellidos}, ${appt.nombres}`,
        patient_first_name: firstName,
        phone_raw: appt.telefono || '',
        phone_e164: phoneE164,
        rule_type: 'appointment_24h',
        rule_label: isTomorrow ? 'Recordatorio de cita (24h)' : 'Recordatorio de cita (próximo día hábil)',
        reason: reasonText,
        cycle_key: cycleKey,
        template_name: config.tpl_appointment,
        body_params: [firstName, dateParam, timeText],
        estimated_cost_mxn: COST_ESTIMATE_MXN.appointment_24h,
        will_send_today: false,
        blocked_by_cap: false,
        es_vip: appt.es_vip === 1,
        tiene_diabetes: appt.tiene_diabetes === 1,
        appointment_id: appt.appt_id,
        appointment_fecha_hora: appt.fecha_hora,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Load eligible patients for non-appointment rules (Diabetes, Loyalty, Inactive)
  // Always excludes: archived, out-of-scope, whatsapp_opt_out, and anyone with an upcoming scheduled appointment
  // -------------------------------------------------------------------------
  if (config.rule_diabetes || config.rule_loyalty || config.rule_inactive) {
    const patientRows = db
      .prepare(
        `SELECT p.id, p.apellidos, p.nombres, p.telefono, p.fecha_registro,
                p.tiene_diabetes, p.es_recurrente, p.es_vip, COALESCE(p.vip_manual, 0) AS vip_manual,
                p.contador_lealtad, p.recompensa_disponible,
                (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS visits_count,
                (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) AS last_visit_date,
                (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year,
                (SELECT COUNT(*) FROM appointments a WHERE a.patient_id = p.id AND a.estado = 'programada' AND COALESCE(a.sync_conflict, 0) = 0 AND substr(a.fecha_hora, 1, 10) >= @todayIso) AS upcoming_appts
         FROM patients p
         WHERE COALESCE(p.archivado, 0) = 0
           AND COALESCE(p.fuera_de_competencia, 0) = 0
           AND COALESCE(p.whatsapp_opt_out, 0) = 0
         ORDER BY normalize_es(p.apellidos) ASC, normalize_es(p.nombres) ASC`
      )
      .all({ yearStartIso, yearEndIso, todayIso }) as {
      id: number;
      apellidos: string;
      nombres: string;
      telefono: string | null;
      fecha_registro: string;
      tiene_diabetes: number;
      es_recurrente: number;
      es_vip: number;
      vip_manual: number;
      contador_lealtad: number;
      recompensa_disponible: number;
      visits_count: number;
      last_visit_date: string | null;
      visits_current_year: number;
      upcoming_appts: number;
    }[];

    // Helper: check if a patient has a recent log for a given rule within `cooldownDays`
    const hasRecentRuleLog = (patientId: number, rule: WhatsAppRuleType, cooldownDays: number): boolean => {
      const list = historyByPatientRule.get(`${patientId}|${rule}`);
      if (!list || list.length === 0) return false;
      return list.some((entry) => daysBetweenIso(entry.sent_date, todayIso) < cooldownDays);
    };

    // Pass A: Diabetes clinical check-in (+45 or +60 days since last visit)
    if (config.rule_diabetes) {
      for (const p of patientRows) {
        if (chosenPatientIds.has(p.id)) continue;
        if (p.tiene_diabetes !== 1) continue;
        if (p.upcoming_appts > 0) continue;
        if (config.require_visit && p.visits_count < 1) continue;
        const phoneE164 = normalizeWhatsAppPhone(p.telefono);
        if (!phoneE164) continue;

        const refDate = p.last_visit_date || p.fecha_registro;
        const daysSince = daysBetweenIso(refDate, todayIso);
        if (daysSince < config.diabetes_days) continue;
        // Don't bother patients who haven't visited in over 18 months under diabetes check-in
        if (daysSince > 540) continue;

        const cycleKey = `diab:${refDate}:${Math.floor(daysSince / config.diabetes_days)}`;
        if (isCycleBlocked(p.id, 'diabetes', cycleKey)) continue;
        if (hasRecentRuleLog(p.id, 'diabetes', config.diabetes_days)) continue;

        const isVip = p.vip_manual === 1 || p.visits_current_year >= 3;
        const firstName = p.nombres.split(/\s+/)[0] || p.nombres;
        chosenPatientIds.add(p.id);
        candidates.push({
          patient_id: p.id,
          patient_name: `${p.apellidos}, ${p.nombres}`,
          patient_first_name: firstName,
          phone_raw: p.telefono || '',
          phone_e164: phoneE164,
          rule_type: 'diabetes',
          rule_label: `Revisión Pie Diabético (+${config.diabetes_days}d)`,
          reason: `Paciente con Diabetes · ${daysSince} días sin revisión (última: ${refDate})`,
          cycle_key: cycleKey,
          template_name: config.tpl_diabetes,
          body_params: [firstName, String(daysSince)],
          estimated_cost_mxn: COST_ESTIMATE_MXN.diabetes,
          will_send_today: false,
          blocked_by_cap: false,
          es_vip: isVip,
          tiene_diabetes: true,
        });
      }
    }

    // Pass B: Dynamic Loyalty X+1 Reward Ready (supports lowered threshold & recompensa_disponible)
    if (config.rule_loyalty) {
      for (const p of patientRows) {
        if (chosenPatientIds.has(p.id)) continue;
        const rewardCount = Math.max(
          p.recompensa_disponible ?? 0,
          (p.contador_lealtad ?? 0) >= loyaltyThreshold ? 1 : 0
        );
        if (rewardCount < 1) continue;
        if (p.upcoming_appts > 0) continue;
        if (config.require_visit && p.visits_count < 1) continue;
        const phoneE164 = normalizeWhatsAppPhone(p.telefono);
        if (!phoneE164) continue;

        const cycleKey = `loyalty:${p.last_visit_date || p.fecha_registro}:r${rewardCount}`;
        if (isCycleBlocked(p.id, 'loyalty', cycleKey)) continue;
        if (hasRecentRuleLog(p.id, 'loyalty', 60)) continue;

        const isVip = p.vip_manual === 1 || p.visits_current_year >= 3;
        const firstName = p.nombres.split(/\s+/)[0] || p.nombres;
        chosenPatientIds.add(p.id);
        candidates.push({
          patient_id: p.id,
          patient_name: `${p.apellidos}, ${p.nombres}`,
          patient_first_name: firstName,
          phone_raw: p.telefono || '',
          phone_e164: phoneE164,
          rule_type: 'loyalty',
          rule_label: `Recompensa Lealtad ${loyaltyThreshold}+1 lista`,
          reason: `Tiene ${rewardCount} consulta(s) de cortesía (${loyaltyThreshold + 1}ª gratis) lista(s) para canjear`,
          cycle_key: cycleKey,
          template_name: config.tpl_loyalty,
          body_params: [firstName],
          estimated_cost_mxn: COST_ESTIMATE_MXN.loyalty,
          will_send_today: false,
          blocked_by_cap: false,
          es_vip: isVip,
          tiene_diabetes: p.tiene_diabetes === 1,
        });
      }
    }

    // Pass C: Inactive patients (> 90 days since last visit)
    if (config.rule_inactive) {
      for (const p of patientRows) {
        if (chosenPatientIds.has(p.id)) continue;
        if (p.upcoming_appts > 0) continue;
        if (config.require_visit && p.visits_count < 1) continue;
        const phoneE164 = normalizeWhatsAppPhone(p.telefono);
        if (!phoneE164) continue;

        const isVip = p.vip_manual === 1 || p.visits_current_year >= 3;
        const refDate = p.last_visit_date || p.fecha_registro;
        const daysSince = daysBetweenIso(refDate, todayIso);

        // Must be inactive (> 90 days)
        if (daysSince < 90) continue;

        // Scope filter
        if (config.inactive_scope === 'vip_recurrent') {
          if (!isVip && p.es_recurrente !== 1) continue;
        } else {
          // 'all_1y': only patients who visited within the last 365 days (prevents blasting 5-year-old paper folders)
          if (daysSince > 365) continue;
        }

        // Max attempts check since last visit (attempt #1 at >=90d, optional attempt #2 at >=180d, then stop forever until next visit)
        const priorInactive = (historyByPatientRule.get(`${p.id}|inactive`) ?? []).filter(
          (entry) => entry.sent_date >= refDate
        );
        if (priorInactive.length >= config.inactive_max_attempts) continue;
        const attemptNum = priorInactive.length + 1;
        if (attemptNum === 2 && daysSince < 180) continue;

        const cycleKey = `inactive:${refDate}:a${attemptNum}`;
        if (isCycleBlocked(p.id, 'inactive', cycleKey)) continue;

        const firstName = p.nombres.split(/\s+/)[0] || p.nombres;
        chosenPatientIds.add(p.id);
        candidates.push({
          patient_id: p.id,
          patient_name: `${p.apellidos}, ${p.nombres}`,
          patient_first_name: firstName,
          phone_raw: p.telefono || '',
          phone_e164: phoneE164,
          rule_type: 'inactive',
          rule_label: attemptNum === 2 ? 'Paciente inactivo (2do aviso)' : 'Paciente inactivo (>3 meses)',
          reason: `${daysSince} días sin consulta (última: ${refDate})${isVip ? ' · VIP' : p.es_recurrente === 1 ? ' · Recurrente' : ''}`,
          cycle_key: cycleKey,
          template_name: config.tpl_inactive,
          body_params: [firstName],
          estimated_cost_mxn: COST_ESTIMATE_MXN.inactive,
          will_send_today: false,
          blocked_by_cap: false,
          es_vip: isVip,
          tiene_diabetes: p.tiene_diabetes === 1,
        });
      }
    }
  }

  // Mark which candidates fit within today's remaining daily & monthly allowance
  let willSendCount = 0;
  let estimatedTodayCost = 0;
  for (const c of candidates) {
    if (willSendCount < effectiveTodayAllowance) {
      c.will_send_today = true;
      c.blocked_by_cap = false;
      willSendCount++;
      estimatedTodayCost += c.estimated_cost_mxn;
    } else {
      c.will_send_today = false;
      c.blocked_by_cap = true;
    }
  }

  return {
    config,
    stats: {
      sent_today: sentToday,
      sent_this_month: sentThisMonth,
      daily_cap: config.daily_cap,
      monthly_cap: config.monthly_cap,
      remaining_today: remainingToday,
      remaining_this_month: remainingThisMonth,
      queued_eligible_total: candidates.length,
      queued_for_today: willSendCount,
      estimated_today_cost_mxn: Math.round(estimatedTodayCost * 100) / 100,
      estimated_month_cost_mxn: Math.round((sentMonthRow.cost ?? 0) * 100) / 100,
      in_schedule_window: inScheduleWindow,
      schedule_note: scheduleNote,
    },
    queue: candidates,
  };
}

export function skipQueueCandidate(
  input: {
    patient_id: number;
    patient_name: string;
    phone: string;
    rule_type: WhatsAppRuleType;
    cycle_key: string;
    template_name: string;
  },
  user?: AuthenticatedRequestUser
): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO whatsapp_logs (
       patient_id, patient_name, phone, rule_type, cycle_key, template_name,
       status, error_message, estimated_cost_mxn
     ) VALUES (?, ?, ?, ?, ?, ?, 'skipped', 'Omitido manualmente antes del envío', 0)`
  ).run(
    input.patient_id,
    input.patient_name,
    input.phone,
    input.rule_type,
    input.cycle_key,
    input.template_name
  );

  logActivity({
    user,
    module: 'appointments',
    action: 'whatsapp_skip',
    entityType: 'patient',
    entityId: input.patient_id,
    summary: `Omitió recordatorio WhatsApp (${input.rule_type}) para ${input.patient_name}`,
  });
}

function translateMetaError(status: number, body: unknown): string {
  const metaErr =
    body && typeof body === 'object' && 'error' in body
      ? (body as { error?: { code?: number; message?: string; error_data?: { details?: string } } }).error
      : undefined;
  const code = metaErr?.code;
  const rawMsg = metaErr?.message || '';
  const details = metaErr?.error_data?.details || '';

  if (status === 401 || code === 190) {
    return 'Token de Meta vencido o inválido. Genera un Token Permanente en Meta Business Settings y pégalo de nuevo.';
  }
  if (code === 132001) {
    return 'La plantilla no existe o aún no está aprobada en Meta WhatsApp Manager (verifica nombre e idioma es_MX).';
  }
  if (code === 132000) {
    return 'La cantidad de variables ({{1}}, {{2}}) de la plantilla no coincide con la aprobada en Meta.';
  }
  if (code === 131030) {
    return 'En modo de prueba de Meta solo puedes enviar a números agregados a la lista de destinatarios de prueba.';
  }
  if (code === 100) {
    return `Parámetro inválido en Meta API (verifica tu Phone Number ID): ${details || rawMsg}`;
  }
  if (rawMsg) {
    return `Meta WhatsApp API (${status}): ${rawMsg}${details ? ` — ${details}` : ''}`;
  }
  return `No se pudo enviar el mensaje (HTTP ${status}). Verifica tu conexión y credenciales de Meta.`;
}

export async function sendMetaTemplateMessage(
  params: {
    phoneNumberId: string;
    accessToken: string;
    toPhone: string;
    templateName: string;
    languageCode: string;
    bodyParams?: string[];
  },
  fetchImpl: typeof fetch = fetch
): Promise<{
  ok: boolean;
  messageId?: string;
  providerStatus?: string | null;
  isHeld?: boolean;
  error?: string;
}> {
  const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(
    params.phoneNumberId
  )}/messages`;

  const components =
    params.bodyParams && params.bodyParams.length > 0
      ? [
          {
            type: 'body',
            parameters: params.bodyParams.map((text) => ({
              type: 'text',
              text: String(text || '').slice(0, 120) || 'paciente',
            })),
          },
        ]
      : undefined;

  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: params.toPhone,
    type: 'template',
    template: {
      name: params.templateName,
      language: { code: params.languageCode || 'es_MX' },
      ...(components ? { components } : {}),
    },
  };

  try {
    const signal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(15000)
        : undefined;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    });

    const data = (await response.json().catch(() => ({}))) as {
      messages?: { id?: string; message_status?: string }[];
      error?: unknown;
    };

    if (!response.ok) {
      return { ok: false, error: translateMetaError(response.status, data) };
    }

    const messageId = data.messages?.[0]?.id;
    const providerStatus =
      typeof data.messages?.[0]?.message_status === 'string'
        ? data.messages[0].message_status
        : null;
    const isHeld = providerStatus === 'held_for_quality_assessment';
    return { ok: true, messageId, providerStatus, isHeld };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Sin conexión con Meta WhatsApp API: ${err.message}`
          : 'Sin conexión a internet para contactar a Meta WhatsApp API.',
    };
  }
}

export async function sendTestWhatsAppMessage(
  input: { toPhone: string; templateName?: string; sampleName?: string },
  user?: AuthenticatedRequestUser,
  fetchImpl: typeof fetch = fetch
): Promise<{
  ok: boolean;
  messageId?: string;
  providerStatus?: string | null;
  isHeld?: boolean;
  phone?: string;
  templateName?: string;
  error?: string;
}> {
  const config = getWhatsAppBotConfig();
  const token = getSetting('whatsapp_api_token', '').trim();
  if (!config.phone_number_id || !token) {
    return {
      ok: false,
      error: 'Primero ingresa y guarda el Phone Number ID y el Token de acceso de Meta.',
    };
  }

  const normalizedPhone = normalizeWhatsAppPhone(input.toPhone);
  if (!normalizedPhone) {
    return {
      ok: false,
      error: 'Ingresa un número de teléfono válido de 10 dígitos (ej. 6272797509).',
    };
  }

  const templateName = (input.templateName || config.tpl_inactive || 'hello_world').trim();
  // Meta's default 'hello_world' sandbox template takes 0 parameters; custom clinic templates take 1+ params
  const bodyParams =
    templateName === 'hello_world'
      ? []
      : templateName === config.tpl_appointment
        ? [input.sampleName || 'Dinorah', 'mañana', '10:00']
        : templateName === config.tpl_diabetes
          ? [input.sampleName || 'Dinorah', '45']
          : [input.sampleName || 'Dinorah'];

  const result = await sendMetaTemplateMessage(
    {
      phoneNumberId: config.phone_number_id,
      accessToken: token,
      toPhone: normalizedPhone,
      templateName,
      languageCode: templateName === 'hello_world' ? 'en_US' : config.language,
      bodyParams,
    },
    fetchImpl
  );

  const db = getDb();
  const logStatus: WhatsAppLogStatus = result.ok ? (result.isHeld ? 'held' : 'sent') : 'error';
  db.prepare(
    `INSERT INTO whatsapp_logs (
       patient_id, patient_name, phone, rule_type, cycle_key, template_name,
       status, provider_status, meta_message_id, error_message, estimated_cost_mxn
     ) VALUES (NULL, 'Mensaje de prueba', ?, 'test', ?, ?, ?, ?, ?, ?, 0)`
  ).run(
    normalizedPhone,
    `test:${Date.now()}`,
    templateName,
    logStatus,
    result.providerStatus ?? null,
    result.messageId ?? null,
    result.error ?? null
  );

  logActivity({
    user,
    module: 'appointments',
    action: 'whatsapp_test',
    summary: result.ok
      ? `Envió mensaje de prueba WhatsApp Bot (${templateName}) a ${normalizedPhone}${result.isHeld ? ' (en revisión de Meta)' : ''}`
      : `Error en prueba WhatsApp Bot (${templateName}) a ${normalizedPhone}: ${result.error}`,
  });

  return {
    ok: result.ok,
    messageId: result.messageId,
    providerStatus: result.providerStatus ?? null,
    isHeld: Boolean(result.isHeld),
    phone: normalizedPhone,
    templateName,
    error: result.error,
  };
}

export async function runWhatsAppQueueNow(
  options?: {
    manual?: boolean;
    now?: Date;
    user?: AuthenticatedRequestUser;
    fetchImpl?: typeof fetch;
  }
): Promise<{
  sent: number;
  held: number;
  failed: number;
  skippedByLock: number;
  skippedByPause?: number;
  stoppedByPause?: boolean;
  paused?: boolean;
  error?: string;
}> {
  if (isSchedulerSuspended) {
    return {
      sent: 0,
      held: 0,
      failed: 0,
      skippedByLock: 0,
      paused: true,
      error: 'El bot de WhatsApp está suspendido temporalmente durante una restauración.',
    };
  }
  if (isSendingQueue) {
    return { sent: 0, held: 0, failed: 0, skippedByLock: 0, error: 'Ya hay un envío en curso.' };
  }

  const config = getWhatsAppBotConfig();

  // W04: Enforce global bot pause on ALL bulk runs (both scheduled and manual)
  if (!config.enabled) {
    return {
      sent: 0,
      held: 0,
      failed: 0,
      skippedByLock: 0,
      paused: true,
      error: 'El Bot de WhatsApp está desactivado/pausado. Actívalo antes de ejecutar un envío.',
    };
  }

  const token = getSetting('whatsapp_api_token', '').trim();
  if (!config.phone_number_id || !token) {
    return {
      sent: 0,
      held: 0,
      failed: 0,
      skippedByLock: 0,
      error: 'Configura y guarda el Phone Number ID y el Token de acceso de Meta antes de enviar.',
    };
  }

  isSendingQueue = true;
  let sent = 0;
  let held = 0;
  let failed = 0;
  let skippedByLock = 0;
  let skippedByPause = 0;
  let stoppedByPause = false;

  try {
    const runNow = options?.now ?? new Date();
    const todayIso = getLocalTodayIso(runNow);
    const nowIsoMinute = `${todayIso}T${String(runNow.getHours()).padStart(2, '0')}:${String(
      runNow.getMinutes()
    ).padStart(2, '0')}`;
    const { queue } = computeWhatsAppQueue(runNow);
    const toSend = queue.filter((c) => c.will_send_today);
    const db = getDb();

    for (let idx = 0; idx < toSend.length; idx++) {
      const item = toSend[idx];

      // W04 + v1.6.16 #7: Re-check global bot pause, specific rule flag, and live daily/monthly caps
      // before EVERY single message in the batch so mid-batch changes take effect immediately.
      if (isSchedulerSuspended) {
        skippedByPause = toSend.length - idx;
        stoppedByPause = true;
        break;
      }
      const liveConfig = getWhatsAppBotConfig();
      if (!liveConfig.enabled) {
        skippedByPause = toSend.length - idx;
        stoppedByPause = true;
        break;
      }

      const ruleStillEnabled =
        item.rule_type === 'inactive'
          ? liveConfig.rule_inactive
          : item.rule_type === 'diabetes'
            ? liveConfig.rule_diabetes
            : item.rule_type === 'loyalty'
              ? liveConfig.rule_loyalty
              : item.rule_type === 'appointment_24h'
                ? liveConfig.rule_appointment
                : false;
      if (!ruleStillEnabled) {
        skippedByLock++;
        continue;
      }

      const liveTodayCountRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM whatsapp_logs
           WHERE status IN ('sent', 'held', 'pending', 'delivered')
             AND rule_type != 'test'
             AND substr(sent_at, 1, 10) = ?`
        )
        .get(todayIso) as { cnt: number };
      const liveMonthCountRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM whatsapp_logs
           WHERE status IN ('sent', 'held', 'pending', 'delivered')
             AND rule_type != 'test'
             AND substr(sent_at, 1, 7) = ?`
        )
        .get(todayIso.slice(0, 7)) as { cnt: number };
      if (
        Number(liveTodayCountRow?.cnt ?? 0) >= liveConfig.daily_cap ||
        Number(liveMonthCountRow?.cnt ?? 0) >= liveConfig.monthly_cap
      ) {
        skippedByPause = toSend.length - idx;
        stoppedByPause = true;
        break;
      }

      // W01 #1: Live pre-send recheck of patient eligibility, consent & exact phone number
      const freshPatient = db
        .prepare(
          `SELECT id, apellidos, nombres, telefono, fecha_registro,
                  COALESCE(tiene_diabetes, 0) AS tiene_diabetes,
                  COALESCE(contador_lealtad, 0) AS contador_lealtad,
                  COALESCE(recompensa_disponible, 0) AS recompensa_disponible,
                  COALESCE(whatsapp_opt_out, 0) AS whatsapp_opt_out,
                  COALESCE(archivado, 0) AS archivado,
                  COALESCE(fuera_de_competencia, 0) AS fuera_de_competencia
           FROM patients
           WHERE id = ?
           LIMIT 1`
        )
        .get(item.patient_id) as
        | {
            id: number;
            apellidos: string;
            nombres: string;
            telefono: string | null;
            fecha_registro: string;
            tiene_diabetes: number;
            contador_lealtad: number;
            recompensa_disponible: number;
            whatsapp_opt_out: number;
            archivado: number;
            fuera_de_competencia: number;
          }
        | undefined;

      if (
        !freshPatient ||
        freshPatient.archivado === 1 ||
        freshPatient.fuera_de_competencia === 1 ||
        freshPatient.whatsapp_opt_out === 1
      ) {
        skippedByLock++;
        continue;
      }

      const freshPhoneE164 = normalizeWhatsAppPhone(freshPatient.telefono);
      if (!freshPhoneE164 || freshPhoneE164 !== item.phone_e164) {
        skippedByLock++;
        continue;
      }

      // W01 #2 & #3: Live pre-send rule-specific eligibility & appointment state recheck
      if (item.rule_type === 'appointment_24h') {
        const apptId = item.appointment_id;
        if (!apptId) {
          skippedByLock++;
          continue;
        }
        const freshAppt = db
          .prepare(
            `SELECT id, patient_id, estado, fecha_hora, COALESCE(sync_conflict, 0) AS sync_conflict
             FROM appointments
             WHERE id = ?
             LIMIT 1`
          )
          .get(apptId) as
          | {
              id: number;
              patient_id: number | null;
              estado: string;
              fecha_hora: string;
              sync_conflict: number;
            }
          | undefined;

        if (
          !freshAppt ||
          freshAppt.estado !== 'programada' ||
          freshAppt.patient_id !== item.patient_id ||
          freshAppt.sync_conflict === 1 ||
          (item.appointment_fecha_hora && freshAppt.fecha_hora !== item.appointment_fecha_hora)
        ) {
          skippedByLock++;
          continue;
        }
      } else {
        // Non-appointment rules: skip if the patient just booked a new upcoming 'programada' appointment
        const newUpcomingAppt = db
          .prepare(
            `SELECT id FROM appointments
             WHERE patient_id = ?
               AND estado = 'programada'
               AND COALESCE(sync_conflict, 0) = 0
               AND substr(fecha_hora, 1, 16) >= ?
             LIMIT 1`
          )
          .get(item.patient_id, nowIsoMinute);
        if (newUpcomingAppt) {
          skippedByLock++;
          continue;
        }

        // Rule-specific live re-evaluation immediately prior to send
        if (item.rule_type === 'loyalty') {
          const liveLoyaltyThreshold = Math.max(
            2,
            Math.min(20, Number(getSetting('loyalty_threshold', '6')) || 6)
          );
          const stillHasReward =
            freshPatient.recompensa_disponible >= 1 ||
            freshPatient.contador_lealtad >= liveLoyaltyThreshold;
          if (!stillHasReward) {
            skippedByLock++;
            continue;
          }
        } else if (item.rule_type === 'diabetes' || item.rule_type === 'inactive') {
          const visitStats = db
            .prepare(
              `SELECT COUNT(*) AS cnt, MAX(v.fecha) AS last_visit_date
               FROM visits v
               WHERE v.patient_id = ? AND ${completedVisitSql('v')}`
            )
            .get(item.patient_id) as { cnt: number; last_visit_date: string | null };
          if (liveConfig.require_visit && Number(visitStats.cnt ?? 0) < 1) {
            skippedByLock++;
            continue;
          }
          const refDate = visitStats.last_visit_date || freshPatient.fecha_registro;
          const liveDaysSince = daysBetweenIso(refDate, todayIso);
          if (item.rule_type === 'diabetes') {
            if (
              freshPatient.tiene_diabetes !== 1 ||
              liveDaysSince < liveConfig.diabetes_days ||
              liveDaysSince > 540
            ) {
              skippedByLock++;
              continue;
            }
          } else {
            if (
              liveDaysSince < 90 ||
              (liveConfig.inactive_scope === 'all_1y' && liveDaysSince > 365)
            ) {
              skippedByLock++;
              continue;
            }
          }
        }
      }

      // Re-check 1-message-per-patient-per-day lock right before network call (W06: includes held/pending/delivered)
      const alreadySentToday = db
        .prepare(
          `SELECT id FROM whatsapp_logs
           WHERE patient_id = ?
             AND status IN ('sent', 'held', 'pending', 'delivered')
             AND rule_type != 'test'
             AND substr(sent_at, 1, 10) = ?
           LIMIT 1`
        )
        .get(item.patient_id, todayIso);
      if (alreadySentToday) {
        skippedByLock++;
        continue;
      }

      // Double-check cycle duplicate lock right before network call (W06: includes held/pending/delivered)
      const alreadyExists = db
        .prepare(
          `SELECT id FROM whatsapp_logs
           WHERE patient_id = ?
             AND rule_type = ?
             AND cycle_key = ?
             AND status IN ('sent', 'held', 'pending', 'delivered', 'skipped')
           LIMIT 1`
        )
        .get(item.patient_id, item.rule_type, item.cycle_key);
      if (alreadyExists) {
        skippedByLock++;
        continue;
      }

      const result = await sendMetaTemplateMessage(
        {
          phoneNumberId: config.phone_number_id,
          accessToken: token,
          toPhone: item.phone_e164,
          templateName: item.template_name,
          languageCode: config.language,
          bodyParams: item.body_params,
        },
        options?.fetchImpl ?? fetch
      );

      // W06: Distinguish Meta held_for_quality_assessment ('held') from accepted ('sent')
      const finalStatus: WhatsAppLogStatus = result.ok
        ? result.isHeld
          ? 'held'
          : 'sent'
        : 'error';

      db.prepare(
        `INSERT INTO whatsapp_logs (
           patient_id, patient_name, phone, rule_type, cycle_key, template_name,
           status, provider_status, meta_message_id, error_message, estimated_cost_mxn, sent_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        item.patient_id,
        item.patient_name,
        item.phone_e164,
        item.rule_type,
        item.cycle_key,
        item.template_name,
        finalStatus,
        result.providerStatus ?? null,
        result.messageId ?? null,
        result.error ?? null,
        result.ok ? item.estimated_cost_mxn : 0,
        getLocalTimestamp(runNow)
      );

      if (result.ok) {
        if (result.isHeld) {
          held++;
        } else {
          sent++;
        }
      } else {
        failed++;
      }
    }

    if (sent > 0 || held > 0 || failed > 0) {
      logActivity({
        user: options?.user,
        module: 'appointments',
        action: options?.manual ? 'whatsapp_queue_manual' : 'whatsapp_queue_auto',
        summary: `WhatsApp Bot (${options?.manual ? 'manual' : 'automático'}): ${sent} enviado(s)${
          held > 0 ? `, ${held} en revisión (Meta)` : ''
        }, ${failed} con error${stoppedByPause ? ` (detenido por pausa: ${skippedByPause} omitido(s))` : ''}`,
      });
    }

    return {
      sent,
      held,
      failed,
      skippedByLock,
      ...(stoppedByPause ? { skippedByPause, stoppedByPause: true } : {}),
    };
  } finally {
    isSendingQueue = false;
  }
}

/**
 * Background scheduler tick (called on startup and every 15 minutes from electron/main.ts).
 * Respects master switch, credentials, Mon–Sat schedule, send hour, and daily/monthly caps.
 */
export async function runScheduledWhatsAppBotIfNeeded(now = new Date()): Promise<void> {
  try {
    if (isSchedulerSuspended) return;
    const config = getWhatsAppBotConfig();
    if (!config.enabled) return;
    if (!config.phone_number_id || !getSetting('whatsapp_api_token', '').trim()) return;

    const { stats } = computeWhatsAppQueue(now);
    if (!stats.in_schedule_window) return;
    if (stats.queued_for_today <= 0) return;

    const res = await runWhatsAppQueueNow({ manual: false, now });
    if (res.sent > 0 || res.failed > 0) {
      console.log(`[whatsapp-bot] Scheduled run complete: sent=${res.sent}, failed=${res.failed}`);
    }
  } catch (err) {
    console.warn('[whatsapp-bot] Scheduled tick warning:', err);
  }
}
