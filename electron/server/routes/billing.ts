import crypto from 'crypto';
import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import {
  completedVisitSql,
  getDb,
  getSetting,
  getUploadsDir,
  reconcileFirstTrackedLegacyVoidBaseline,
} from '../db';
import { generateCashRegisterPdfBuffer } from '../pdf/cashRegisterPdf';
import { generateTicketPdf } from '../pdf/ticketPdf';
import type {
  CashAdjustmentRecord,
  DebtPaymentRecord,
  ExpenseRecord,
  InventoryItemRecord,
  PatientRecord,
  PaymentBreakdown,
  PaymentMethod,
  ServiceCatalogRecord,
  SimplePaymentMethod,
  TicketItemRecord,
  TicketItemType,
  TicketRecord,
  TicketWithDetails,
} from '../types';

const router = Router();
router.use(requireAuth);

type TicketPdfGeneratorFn = typeof generateTicketPdf;
let activeTicketPdfGenerator: TicketPdfGeneratorFn = generateTicketPdf;
let todayIsoOverrideForTest: string | null = null;

export function setTicketPdfGeneratorForTest(fn: TicketPdfGeneratorFn | null): void {
  activeTicketPdfGenerator = fn ?? generateTicketPdf;
}

export function setBillingTodayOverrideForTest(iso: string | null): void {
  todayIsoOverrideForTest = iso;
}

const VALID_PAYMENT_METHODS = new Set<PaymentMethod>([
  'efectivo',
  'tarjeta',
  'transferencia',
  'mixto',
]);
const VALID_SIMPLE_METHODS = new Set<SimplePaymentMethod>([
  'efectivo',
  'tarjeta',
  'transferencia',
]);
const VALID_ITEM_TYPES = new Set<TicketItemType>(['servicio', 'producto']);

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * F13/F14: Strictly converts a client-provided monetary value to integer centavos.
 * Returns null if not finite or if it contains more than 2 decimal places (e.g. 1.234).
 */
function toExactCents(value: unknown): number | null {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return null;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const scaled = n * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) > 1e-6) {
    return null;
  }
  return rounded;
}

function dbAmountToCents(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

function isValidCalendarIsoDate(iso: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

function getLocalTodayIso(): string {
  if (todayIsoOverrideForTest && isValidCalendarIsoDate(todayIsoOverrideForTest)) {
    return todayIsoOverrideForTest;
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function enrichBillingPatient(db: ReturnType<typeof getDb>, patient: PatientRecord): PatientRecord {
  const now = new Date();
  const fmt = (dt: Date) =>
    `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
      dt.getDate()
    ).padStart(2, '0')}`;
  const threeMonthsAgoIso = fmt(new Date(now.getFullYear(), now.getMonth() - 3, now.getDate()));
  const oneYearAgoIso = fmt(new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()));
  const year = now.getFullYear();
  const yearStartIso = `${year}-01-01`;
  const yearEndIso = `${year}-12-31`;

  const stats = db
    .prepare(
      `SELECT
        (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = @id AND ${completedVisitSql('v')}) AS last_visit_date,
        (SELECT COUNT(*) FROM visits v WHERE v.patient_id = @id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) AS visits_current_year`
    )
    .get({ id: patient.id, yearStartIso, yearEndIso }) as {
    last_visit_date: string | null;
    visits_current_year: number | null;
  };

  const lastVisit = stats?.last_visit_date ?? null;
  const visitsThisYear = Number(stats?.visits_current_year ?? 0);
  const isActive = Boolean(lastVisit && lastVisit >= threeMonthsAgoIso);
  const isActiveWithinYear = Boolean(lastVisit && lastVisit >= oneYearAgoIso);
  const isAutoVip = isActiveWithinYear && visitsThisYear >= 3 ? 1 : 0;
  const isManualVip = Number(patient.vip_manual ?? 0) === 1 ? 1 : 0;

  return {
    ...patient,
    last_visit_date: lastVisit,
    visits_current_year: visitsThisYear,
    estado_expediente: isActive ? 'activo' : 'inactivo',
    is_auto_vip: isAutoVip,
    es_vip: isManualVip === 1 || isAutoVip === 1 ? 1 : 0,
  };
}

function toNullableText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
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

function parseBreakdown(
  jsonStr: string | null,
  metodo: PaymentMethod,
  montoPagado: number
): PaymentBreakdown {
  if (jsonStr) {
    try {
      const parsed = JSON.parse(jsonStr) as Partial<PaymentBreakdown>;
      return {
        efectivo: round2(Number(parsed.efectivo) || 0),
        tarjeta: round2(Number(parsed.tarjeta) || 0),
        transferencia: round2(Number(parsed.transferencia) || 0),
      };
    } catch {
      // fallback below
    }
  }
  return {
    efectivo: metodo === 'efectivo' ? round2(montoPagado) : 0,
    tarjeta: metodo === 'tarjeta' ? round2(montoPagado) : 0,
    transferencia: metodo === 'transferencia' ? round2(montoPagado) : 0,
  };
}

type JoinedTicketRow = TicketRecord & {
  patient_apellidos: string;
  patient_nombres: string;
  created_by_name?: string | null;
  cancelado_by_name?: string | null;
};

const TICKET_HYDRATE_CHUNK_SIZE = 400;

/**
 * P01: Batch-hydrates ticket_items for a list of tickets in constant O(1) SQL queries per chunk
 * instead of issuing 1 SELECT per ticket.
 */
function hydrateTicketsBatch(rows: JoinedTicketRow[]): TicketWithDetails[] {
  if (rows.length === 0) {
    return [];
  }

  const db = getDb();
  const ticketIds = Array.from(new Set(rows.map((r) => r.id)));
  const itemsByTicketId = new Map<number, TicketItemRecord[]>();

  for (let start = 0; start < ticketIds.length; start += TICKET_HYDRATE_CHUNK_SIZE) {
    const chunk = ticketIds.slice(start, start + TICKET_HYDRATE_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const itemRows = db
      .prepare(
        `SELECT *
         FROM ticket_items
         WHERE ticket_id IN (${placeholders})
         ORDER BY ticket_id ASC, id ASC`
      )
      .all(...chunk) as TicketItemRecord[];
    for (const item of itemRows) {
      const list = itemsByTicketId.get(item.ticket_id);
      if (list) list.push(item);
      else itemsByTicketId.set(item.ticket_id, [item]);
    }
  }

  return rows.map((row) => ({
    ...row,
    estado: row.estado === 'cancelado' ? 'cancelado' : 'activo',
    created_by_name: row.created_by_name ?? null,
    cancelado_by_name: row.cancelado_by_name ?? null,
    desglose_pago: parseBreakdown(row.desglose_pago_json, row.metodo_pago, row.monto_pagado),
    items: itemsByTicketId.get(row.id) ?? [],
  }));
}

function hydrateTicket(row: JoinedTicketRow): TicketWithDetails {
  return hydrateTicketsBatch([row])[0];
}

function parsePaginationParams(
  query: Record<string, unknown>,
  defaultLimit: number
): { limit: number; offset: number } {
  const rawLimit = typeof query.limit === 'string' ? Number(query.limit) : NaN;
  const rawOffset = typeof query.offset === 'string' ? Number(query.offset) : NaN;
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(500, rawLimit) : defaultLimit;
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  return { limit, offset };
}

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

// ============================================================================
// SERVICES CATALOG
// ============================================================================

router.get('/services', (req, res) => {
  const db = getDb();
  const includeInactive = req.query.include_inactive === '1';
  const services = db
    .prepare(
      `SELECT * FROM services_catalog ${includeInactive ? '' : 'WHERE activo = 1'} ORDER BY nombre ASC`
    )
    .all() as ServiceCatalogRecord[];
  res.json({ services });
});

router.post('/services', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({ error: 'Solo la podóloga titular puede administrar el catálogo de servicios.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const nombre = typeof body.nombre === 'string' ? body.nombre.trim() : '';
  const precio_base = Number(body.precio_base);
  const hasVipPrice =
    body.precio_vip !== undefined && body.precio_vip !== null && body.precio_vip !== '';
  const precio_vip = hasVipPrice ? Number(body.precio_vip) : null;
  if (!nombre) {
    res.status(400).json({ error: 'El nombre del servicio es obligatorio.' });
    return;
  }
  if (!Number.isFinite(precio_base) || precio_base < 0) {
    res.status(400).json({ error: 'El precio base debe ser un número mayor o igual a 0.' });
    return;
  }
  if (precio_vip !== null && (!Number.isFinite(precio_vip) || precio_vip < 0)) {
    res.status(400).json({ error: 'El precio VIP debe ser un número mayor o igual a 0.' });
    return;
  }

  const db = getDb();
  const info = db
    .prepare(
      'INSERT INTO services_catalog (nombre, precio_base, precio_vip, activo) VALUES (?, ?, ?, 1)'
    )
    .run(nombre, round2(precio_base), precio_vip !== null ? round2(precio_vip) : null);

  const service = db
    .prepare('SELECT * FROM services_catalog WHERE id = ?')
    .get(info.lastInsertRowid) as ServiceCatalogRecord;
  logActivity({
    user: req.user,
    module: 'billing',
    action: 'service_create',
    entityType: 'service',
    entityId: service.id,
    summary: `Agregó servicio "${service.nombre}" ($${service.precio_base.toFixed(2)})`,
  });
  res.status(201).json({ service });
});

router.put('/services/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({ error: 'Solo la podóloga titular puede editar precios de servicios.' });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de servicio inválido.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM services_catalog WHERE id = ?')
    .get(id) as ServiceCatalogRecord | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Servicio no encontrado.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const nombre = typeof body.nombre === 'string' && body.nombre.trim() ? body.nombre.trim() : existing.nombre;
  const precio_base =
    body.precio_base !== undefined ? Number(body.precio_base) : existing.precio_base;
  if (!Number.isFinite(precio_base) || precio_base < 0) {
    res.status(400).json({ error: 'El precio base no es válido.' });
    return;
  }
  let precio_vip: number | null = existing.precio_vip ?? null;
  if (body.precio_vip !== undefined) {
    if (body.precio_vip === null || body.precio_vip === '') {
      precio_vip = null;
    } else {
      const parsedVip = Number(body.precio_vip);
      if (!Number.isFinite(parsedVip) || parsedVip < 0) {
        res.status(400).json({ error: 'El precio VIP no es válido.' });
        return;
      }
      precio_vip = round2(parsedVip);
    }
  }
  const activo =
    body.activo === undefined
      ? existing.activo
      : body.activo === true || body.activo === 1
        ? 1
        : 0;

  db.prepare(
    'UPDATE services_catalog SET nombre = ?, precio_base = ?, precio_vip = ?, activo = ? WHERE id = ?'
  ).run(nombre, round2(precio_base), precio_vip, activo, id);

  const service = db
    .prepare('SELECT * FROM services_catalog WHERE id = ?')
    .get(id) as ServiceCatalogRecord;
  logActivity({
    user: req.user,
    module: 'billing',
    action: 'service_update',
    entityType: 'service',
    entityId: id,
    summary: `Editó servicio "${service.nombre}" (Regular: $${service.precio_base.toFixed(2)}, VIP: ${
      service.precio_vip !== null ? `$${service.precio_vip.toFixed(2)}` : 'Sin precio especial'
    }, Activo: ${service.activo ? 'Sí' : 'No'})`,
  });
  res.json({ service });
});

router.delete('/services/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({ error: 'Solo la podóloga titular puede eliminar servicios del catálogo.' });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de servicio inválido.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT id, nombre, precio_base FROM services_catalog WHERE id = ?')
    .get(id) as { id: number; nombre: string; precio_base: number } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Servicio no encontrado.' });
    return;
  }

  db.prepare('DELETE FROM services_catalog WHERE id = ?').run(id);
  logActivity({
    user: req.user,
    module: 'billing',
    action: 'service_delete',
    entityType: 'service',
    entityId: id,
    summary: `Eliminó servicio "${existing.nombre}" ($${existing.precio_base.toFixed(2)}) del catálogo`,
  });
  res.json({ ok: true });
});

// ============================================================================
// POS TICKETS & RECEIPT PDF
// ============================================================================

router.get('/tickets', (req, res) => {
  const db = getDb();
  const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : '';
  const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : '';
  const patientIdRaw = typeof req.query.patient_id === 'string' ? Number(req.query.patient_id) : NaN;
  const rawEstado = typeof req.query.estado === 'string' ? req.query.estado.trim().toLowerCase() : 'all';
  const { limit, offset } = parsePaginationParams(req.query as Record<string, unknown>, 150);

  const clauses: string[] = [];
  const params: Record<string, unknown> = {};

  if (from) {
    params.from = from;
    clauses.push('t.fecha >= @from');
  }
  if (to) {
    params.to = to;
    clauses.push('t.fecha <= @to');
  }
  if (Number.isInteger(patientIdRaw) && patientIdRaw > 0) {
    params.patientId = patientIdRaw;
    clauses.push('t.patient_id = @patientId');
  }
  if (rawEstado === 'activo') {
    clauses.push("COALESCE(t.estado, 'activo') != 'cancelado'");
  } else if (rawEstado === 'cancelado') {
    clauses.push("t.estado = 'cancelado'");
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM tickets t ${whereSql}`)
    .get(params) as { total: number };
  const total = Number(countRow?.total ?? 0);

  const rows = db
    .prepare(
      `SELECT t.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres,
              u.nombre_completo AS created_by_name, cu.nombre_completo AS cancelado_by_name
       FROM tickets t
       INNER JOIN patients p ON p.id = t.patient_id
       LEFT JOIN users u ON u.id = t.created_by
       LEFT JOIN users cu ON cu.id = t.cancelado_by
       ${whereSql}
       ORDER BY t.fecha DESC, t.id DESC
       LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit, offset }) as JoinedTicketRow[];

  const tickets = hydrateTicketsBatch(rows);
  res.json({
    tickets,
    total,
    limit,
    offset,
    has_more: offset + tickets.length < total,
  });
});

/**
 * v1.6.17 #2: Read-only lookup by checkout idempotency_key so clients can safely recover
 * an already-committed ticket after a dropped HTTP response before ever re-submitting a second POST.
 */
router.get('/tickets/by-idempotency/:key', (req, res) => {
  const rawKey = typeof req.params.key === 'string' ? req.params.key.trim() : '';
  if (!rawKey || rawKey.length > 128) {
    res.status(400).json({ error: 'Clave de idempotencia inválida.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare(
      `SELECT t.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres,
              u.nombre_completo AS created_by_name, cu.nombre_completo AS cancelado_by_name
       FROM tickets t
       INNER JOIN patients p ON p.id = t.patient_id
       LEFT JOIN users u ON u.id = t.created_by
       LEFT JOIN users cu ON cu.id = t.cancelado_by
       WHERE t.idempotency_key = ?
       LIMIT 1`
    )
    .get(rawKey) as JoinedTicketRow | undefined;

  if (!row) {
    res.status(404).json({ error: 'No se encontró un comprobante registrado con esa clave.' });
    return;
  }

  const patRow = db
    .prepare('SELECT * FROM patients WHERE id = ?')
    .get(row.patient_id) as PatientRecord;

  res.status(200).json({
    ticket: hydrateTicket(row),
    patient: enrichBillingPatient(db, patRow),
  });
});

router.post('/tickets', async (req, res, next) => {
  try {
    const db = getDb();
    const body = (req.body ?? {}) as Record<string, unknown>;

    let idempotencyKey: string | null = null;
    if (body.idempotency_key !== undefined && body.idempotency_key !== null && body.idempotency_key !== '') {
      if (typeof body.idempotency_key !== 'string') {
        res.status(400).json({ error: 'La clave de idempotencia no es válida.' });
        return;
      }
      const trimmedKey = body.idempotency_key.trim();
      if (trimmedKey.length > 128) {
        res.status(400).json({ error: 'La clave de idempotencia excede el límite de 128 caracteres.' });
        return;
      }
      idempotencyKey = trimmedKey.length > 0 ? trimmedKey : null;
    }

    const patientId = Number(body.patient_id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      res.status(400).json({ error: 'Selecciona un paciente para emitir el cobro.' });
      return;
    }

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Agrega al menos un servicio o producto al cobro.' });
      return;
    }

    interface ValidatedItem {
      item_tipo: TicketItemType;
      reference_id: number | null;
      descripcion: string;
      cantidad: number;
      precio_unitario_cents: number;
      subtotal_cents: number;
      precio_unitario: number;
      subtotal: number;
    }

    const rawValidatedItems: ValidatedItem[] = [];
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const it = raw as Record<string, unknown>;
      const item_tipo = it.item_tipo as TicketItemType;
      const descripcion = typeof it.descripcion === 'string' ? it.descripcion.trim() : '';
      const cantidad = Number(it.cantidad);
      const rawUnitNum = Number(it.precio_unitario);
      const precioUnitarioCents = toExactCents(it.precio_unitario);
      const reference_id =
        it.reference_id !== null && it.reference_id !== undefined && it.reference_id !== ''
          ? Number(it.reference_id)
          : null;

      if (
        !VALID_ITEM_TYPES.has(item_tipo) ||
        !descripcion ||
        !Number.isInteger(cantidad) ||
        cantidad <= 0 ||
        !Number.isFinite(rawUnitNum) ||
        rawUnitNum < 0
      ) {
        res.status(400).json({
          error: 'Uno de los conceptos del cobro tiene cantidad o precio inválido.',
        });
        return;
      }

      if (precioUnitarioCents === null) {
        res.status(400).json({
          error: 'Los precios y montos deben tener máximo 2 decimales (centavos).',
        });
        return;
      }

      const subtotalCents = cantidad * precioUnitarioCents;
      rawValidatedItems.push({
        item_tipo,
        reference_id:
          reference_id && Number.isInteger(reference_id) && reference_id > 0 ? reference_id : null,
        descripcion,
        cantidad,
        precio_unitario_cents: precioUnitarioCents,
        subtotal_cents: subtotalCents,
        precio_unitario: fromCents(precioUnitarioCents),
        subtotal: fromCents(subtotalCents),
      });
    }

    if (rawValidatedItems.length === 0) {
      res.status(400).json({ error: 'Agrega al menos un concepto válido al cobro.' });
      return;
    }

    const usoRecompensa =
      body.uso_recompensa_lealtad === true ||
      body.uso_recompensa_lealtad === 1 ||
      body.uso_recompensa_lealtad === 'true';

    // F13: Validate descuento in exact centavos
    let rawDiscountCents = 0;
    if (body.descuento !== undefined && body.descuento !== null && body.descuento !== '') {
      const rawDiscNum = Number(body.descuento);
      if (!Number.isFinite(rawDiscNum) || rawDiscNum < 0) {
        res.status(400).json({ error: 'El descuento no puede ser negativo.' });
        return;
      }
      const exactDisc = toExactCents(body.descuento);
      if (exactDisc === null) {
        res.status(400).json({
          error: 'Los precios y montos deben tener máximo 2 decimales (centavos).',
        });
        return;
      }
      rawDiscountCents = exactDisc;
    }

    const metodoPago = body.metodo_pago as PaymentMethod;
    if (!VALID_PAYMENT_METHODS.has(metodoPago)) {
      res.status(400).json({
        error: 'El método de pago debe ser efectivo, tarjeta, transferencia o mixto.',
      });
      return;
    }

    // F13: Validate monto_pagado in exact centavos (nullable when omitted)
    let rawPaidCents: number | null = null;
    if (body.monto_pagado !== undefined && body.monto_pagado !== null && body.monto_pagado !== '') {
      const rawPaidNum = Number(body.monto_pagado);
      if (!Number.isFinite(rawPaidNum) || rawPaidNum < 0) {
        res.status(400).json({ error: 'El monto pagado debe ser mayor o igual a 0.' });
        return;
      }
      const exactPaid = toExactCents(body.monto_pagado);
      if (exactPaid === null) {
        res.status(400).json({
          error: 'Los precios y montos deben tener máximo 2 decimales (centavos).',
        });
        return;
      }
      rawPaidCents = exactPaid;
    }

    // F14: Parse mixed payment breakdown in exact integer centavos
    let rawDesgloseCents: { efectivo: number; tarjeta: number; transferencia: number } | null = null;
    if (metodoPago === 'mixto') {
      const rawB = (body.desglose_pago ?? {}) as Record<string, unknown>;
      const parseMixPart = (val: unknown): { ok: true; cents: number } | { ok: false; msg: string } => {
        if (val === undefined || val === null || val === '') return { ok: true, cents: 0 };
        const n = Number(val);
        if (!Number.isFinite(n) || n < 0) {
          return { ok: false, msg: 'Los montos del desglose de pago mixto deben ser mayores o iguales a 0.' };
        }
        const c = toExactCents(val);
        if (c === null) {
          return { ok: false, msg: 'Los precios y montos deben tener máximo 2 decimales (centavos).' };
        }
        return { ok: true, cents: c };
      };
      const ef = parseMixPart(rawB.efectivo);
      const tj = parseMixPart(rawB.tarjeta);
      const tr = parseMixPart(rawB.transferencia);
      if (!ef.ok) {
        res.status(400).json({ error: ef.msg });
        return;
      }
      if (!tj.ok) {
        res.status(400).json({ error: tj.msg });
        return;
      }
      if (!tr.ok) {
        res.status(400).json({ error: tr.msg });
        return;
      }
      rawDesgloseCents = { efectivo: ef.cents, tarjeta: tj.cents, transferencia: tr.cents };
    }

    // F12: Preserve rawFecha (null when omitted so midnight rollover never alters the fingerprint)
    let rawFecha: string | null = null;
    if (typeof body.fecha === 'string' && body.fecha.trim().length > 0) {
      const trimmedFecha = body.fecha.trim();
      if (!isValidCalendarIsoDate(trimmedFecha)) {
        res.status(400).json({ error: 'La fecha del cobro debe tener formato válido AAAA-MM-DD.' });
        return;
      }
      rawFecha = trimmedFecha;
    }

    let visitId: number | null = null;
    if (body.visit_id !== null && body.visit_id !== undefined && body.visit_id !== '') {
      const parsedVisitId = Number(body.visit_id);
      if (!Number.isInteger(parsedVisitId) || parsedVisitId <= 0) {
        res.status(400).json({ error: 'El identificador de consulta no es válido.' });
        return;
      }
      visitId = parsedVisitId;
    }

    const notas = typeof body.notas === 'string' ? body.notas.trim() : '';
    const usarSaldoAFavor = body.usar_saldo_a_favor === true || body.usar_saldo_a_favor === 1;

    // F12 Step 1: Role-level RBAC checks (independent of live catalog prices & mutable state)
    const isAdmin = req.user?.role === 'podologa';
    if (!isAdmin && usoRecompensa) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede aplicar la recompensa de lealtad en cobros.',
      });
      return;
    }
    if (!isAdmin && rawDiscountCents > 0) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede aplicar descuentos manuales.',
      });
      return;
    }
    if (!isAdmin) {
      for (const item of rawValidatedItems) {
        if (item.reference_id === null) {
          res.status(403).json({
            error:
              item.item_tipo === 'servicio'
                ? 'Solo la podóloga (administradora) puede cobrar servicios con precio personalizado.'
                : 'Solo la podóloga (administradora) puede cobrar productos con precio personalizado.',
          });
          return;
        }
      }
    }

    // F12 Step 2: Deterministic SHA-256 fingerprint over RAW, unmutated client payload
    // BEFORE appending "(Lealtad X+1 gratis)", BEFORE defaulting omitted fecha to today,
    // and BEFORE live catalog price checks / loyalty eligibility / stock checks.
    const idempotencyFingerprint = idempotencyKey
      ? crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              patient_id: patientId,
              visit_id: visitId,
              fecha: rawFecha,
              notas,
              items: rawValidatedItems.map((it) => ({
                item_tipo: it.item_tipo,
                reference_id: it.reference_id,
                descripcion: it.descripcion,
                cantidad: it.cantidad,
                precio_unitario_cents: it.precio_unitario_cents,
              })),
              descuento_cents: rawDiscountCents,
              uso_recompensa_lealtad: usoRecompensa ? 1 : 0,
              usar_saldo_a_favor: usarSaldoAFavor ? 1 : 0,
              monto_pagado_cents: rawPaidCents,
              metodo_pago: metodoPago,
              desglose_pago_cents: rawDesgloseCents,
              actor_role: req.user?.role ?? null,
            })
          )
          .digest('hex')
      : null;

    // F12 Step 3: Idempotent replay lookup BEFORE live catalog price checks, loyalty checks,
    // visit status checks, and stock checks.
    if (idempotencyKey) {
      const existingTicketRow = db
        .prepare(
          `SELECT t.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres, u.nombre_completo AS created_by_name
           FROM tickets t
           INNER JOIN patients p ON p.id = t.patient_id
           LEFT JOIN users u ON u.id = t.created_by
           WHERE t.idempotency_key = ?
           LIMIT 1`
        )
        .get(idempotencyKey) as
        | (TicketRecord & {
            idempotency_fingerprint?: string | null;
            patient_apellidos: string;
            patient_nombres: string;
            created_by_name?: string | null;
          })
        | undefined;
      if (existingTicketRow) {
        const fingerprintMismatch =
          existingTicketRow.patient_id !== patientId ||
          (existingTicketRow.idempotency_fingerprint &&
            existingTicketRow.idempotency_fingerprint !== idempotencyFingerprint);
        if (fingerprintMismatch) {
          res.status(409).json({
            error:
              'La clave de idempotencia de este cobro ya fue utilizada con un paciente, fecha o conceptos diferentes.',
          });
          return;
        }
        const existingPat = db
          .prepare('SELECT * FROM patients WHERE id = ?')
          .get(existingTicketRow.patient_id) as PatientRecord;
        res.status(200).json({
          ticket: hydrateTicket(existingTicketRow),
          patient: enrichBillingPatient(db, existingPat),
          idempotent_replay: true,
        });
        return;
      }
    }

    // F12 Step 4: Brand-new (non-replay) checkout validations & live DB lookups
    const rawPatient = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId) as
      | PatientRecord
      | undefined;
    if (!rawPatient) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
      return;
    }
    const patient = enrichBillingPatient(db, rawPatient);

    // F07: Verify visit ownership AND reject charges linked to voided consultations (409)
    if (visitId !== null) {
      const vOwned = db
        .prepare('SELECT id, COALESCE(anulada, 0) AS anulada FROM visits WHERE id = ? AND patient_id = ?')
        .get(visitId, patientId) as { id: number; anulada: number } | undefined;
      if (!vOwned) {
        res.status(400).json({
          error: 'La consulta seleccionada no pertenece a este paciente o no existe.',
        });
        return;
      }
      if (vOwned.anulada === 1) {
        res.status(409).json({
          error: 'No se puede emitir un cobro vinculado a una consulta anulada.',
        });
        return;
      }
    }

    const loyaltyThreshold = Math.max(
      2,
      Math.min(20, Number(getSetting('loyalty_threshold', '6')) || 6)
    );

    // Live catalog price verification for non-admin (asistente)
    if (!isAdmin) {
      for (const item of rawValidatedItems) {
        if (item.item_tipo === 'servicio') {
          const svc = db
            .prepare('SELECT precio_base, precio_vip FROM services_catalog WHERE id = ? AND activo = 1')
            .get(item.reference_id) as { precio_base: number; precio_vip: number | null } | undefined;
          if (!svc) {
            res.status(404).json({ error: 'El servicio seleccionado no está disponible en el catálogo.' });
            return;
          }
          const expectedPrice =
            patient.es_vip === 1
              ? svc.precio_vip !== null
                ? dbAmountToCents(svc.precio_vip)
                : patient.precio_congelado_vip !== null
                  ? dbAmountToCents(patient.precio_congelado_vip)
                  : dbAmountToCents(svc.precio_base)
              : dbAmountToCents(svc.precio_base);
          if (Math.abs(item.precio_unitario_cents - expectedPrice) > 1) {
            res.status(403).json({
              error: 'Solo la podóloga (administradora) puede modificar el precio de un servicio.',
            });
            return;
          }
        } else if (item.item_tipo === 'producto') {
          const inv = db
            .prepare('SELECT precio_venta FROM inventory_items WHERE id = ? AND activo = 1')
            .get(item.reference_id) as { precio_venta: number } | undefined;
          if (!inv) {
            res.status(404).json({ error: 'El producto seleccionado no está disponible en inventario.' });
            return;
          }
          if (Math.abs(item.precio_unitario_cents - dbAmountToCents(inv.precio_venta)) > 1) {
            res.status(403).json({
              error: 'Solo la podóloga (administradora) puede modificar el precio de un producto.',
            });
            return;
          }
        }
      }
    }

    // F09: Require at least one eligible clinical service to redeem loyalty reward
    if (usoRecompensa) {
      const hasEligibleService = rawValidatedItems.some(
        (item) =>
          item.item_tipo === 'servicio' &&
          (item.precio_unitario_cents > 0 || item.reference_id !== null)
      );
      if (!hasEligibleService) {
        res.status(400).json({
          error:
            'La recompensa de lealtad solo se puede canjear en un cobro que incluya al menos un servicio clínico.',
        });
        return;
      }

      const isLoyaltyEligible =
        patient.recompensa_disponible === 1 || patient.contador_lealtad >= loyaltyThreshold;
      if (!isLoyaltyEligible) {
        res.status(400).json({
          error: `Este paciente aún no tiene disponible la recompensa de lealtad ${loyaltyThreshold}+1.`,
        });
        return;
      }
    }

    // Clone items and apply Loyalty X+1 $0.00 service redemption (products stay regular price)
    const validatedItems: ValidatedItem[] = rawValidatedItems.map((it) => ({ ...it }));
    if (usoRecompensa) {
      for (const item of validatedItems) {
        if (item.item_tipo === 'servicio') {
          item.precio_unitario_cents = 0;
          item.subtotal_cents = 0;
          item.precio_unitario = 0;
          item.subtotal = 0;
          if (!/lealtad|gratis/i.test(item.descripcion)) {
            item.descripcion = `${item.descripcion} (Lealtad ${loyaltyThreshold}+1 gratis)`;
          }
        }
      }
    }

    // F13 + v1.6.16 #12: Exact integer-centavo totals with optional saldo_a_favor application.
    // Applied saldo_a_favor reduces net due BEFORE new cash collected (monto_pagado), keeping
    // previously collected credit strictly separate from new Cash Register inflows.
    const subtotalCents = validatedItems.reduce((sum, i) => sum + i.subtotal_cents, 0);
    const descuentoCents = Math.min(subtotalCents, rawDiscountCents);
    const totalCents = Math.max(0, subtotalCents - descuentoCents);
    const availableCreditCents = Math.max(0, dbAmountToCents(patient.saldo_a_favor));
    const appliedCreditCents = usarSaldoAFavor ? Math.min(availableCreditCents, totalCents) : 0;
    const netDueCents = Math.max(0, totalCents - appliedCreditCents);
    const montoPagadoCents =
      rawPaidCents !== null ? Math.min(netDueCents, rawPaidCents) : netDueCents;
    const saldoGeneradoCents = Math.max(0, netDueCents - montoPagadoCents);

    const subtotal = fromCents(subtotalCents);
    const descuento = fromCents(descuentoCents);
    const total = fromCents(totalCents);
    const saldoAFavorAplicado = fromCents(appliedCreditCents);
    const montoPagado = fromCents(montoPagadoCents);
    const saldoGenerado = fromCents(saldoGeneradoCents);

    // F14: Exact centavo match for mixed payments (zero tolerance)
    let desglose: PaymentBreakdown;
    if (metodoPago === 'mixto') {
      const mix = rawDesgloseCents!;
      const sumCents = mix.efectivo + mix.tarjeta + mix.transferencia;
      if (sumCents !== montoPagadoCents) {
        res.status(400).json({
          error: `En pago mixto, la suma de efectivo + tarjeta + transferencia ($${fromCents(
            sumCents
          ).toFixed(2)}) debe coincidir exactamente al centavo con el monto pagado ($${montoPagado.toFixed(
            2
          )}).`,
        });
        return;
      }
      desglose = {
        efectivo: fromCents(mix.efectivo),
        tarjeta: fromCents(mix.tarjeta),
        transferencia: fromCents(mix.transferencia),
      };
    } else {
      desglose = {
        efectivo: metodoPago === 'efectivo' ? montoPagado : 0,
        tarjeta: metodoPago === 'tarjeta' ? montoPagado : 0,
        transferencia: metodoPago === 'transferencia' ? montoPagado : 0,
      };
    }

    const fecha = rawFecha ?? getLocalTodayIso();

    // Verify product stock before opening the transaction
    const productRequirements = new Map<number, number>();
    for (const item of validatedItems) {
      if (item.item_tipo === 'producto' && item.reference_id !== null) {
        productRequirements.set(
          item.reference_id,
          (productRequirements.get(item.reference_id) ?? 0) + item.cantidad
        );
      }
    }

    for (const [invId, neededQty] of productRequirements.entries()) {
      const invItem = db
        .prepare('SELECT id, nombre, stock_actual FROM inventory_items WHERE id = ?')
        .get(invId) as Pick<InventoryItemRecord, 'id' | 'nombre' | 'stock_actual'> | undefined;
      if (!invItem) {
        res.status(404).json({ error: `El producto #${invId} ya no existe en inventario.` });
        return;
      }
      if (invItem.stock_actual < neededQty) {
        res.status(400).json({
          error: `Stock insuficiente para "${invItem.nombre}" (disponible: ${invItem.stock_actual}, solicitado: ${neededQty}).`,
        });
        return;
      }
    }

    const shortCode = crypto.randomBytes(3).toString('hex').toUpperCase();
    const folio = `TK-${fecha.replace(/-/g, '')}-${shortCode}`;
    const relativePdfPath = path.posix.join('tickets', `${folio}.pdf`);
    const fullPdfPath = resolveUploadPathSafe(relativePdfPath);
    if (!fullPdfPath) {
      res.status(400).json({ error: 'Ruta de comprobante inválida.' });
      return;
    }

    const hasServiceItem = validatedItems.some((i) => i.item_tipo === 'servicio');

    const createTx = db.transaction(() => {
      const freshPat = db
        .prepare(
          'SELECT contador_lealtad, recompensa_disponible, loyalty_earned_threshold, saldo_pendiente, COALESCE(saldo_a_favor, 0) AS saldo_a_favor FROM patients WHERE id = ?'
        )
        .get(patientId) as {
        contador_lealtad: number;
        recompensa_disponible: number;
        loyalty_earned_threshold: number | null;
        saldo_pendiente: number;
        saldo_a_favor: number;
      };

      const freshCreditCents = Math.max(0, dbAmountToCents(freshPat.saldo_a_favor));
      if (appliedCreditCents > freshCreditCents) {
        const creditErr = new Error(
          'El saldo a favor disponible cambió antes de completar el cobro. Recarga e intenta nuevamente.'
        ) as Error & { statusCode?: number };
        creditErr.statusCode = 409;
        throw creditErr;
      }

      // F10: Compute exact per-ticket loyalty delta, previous snapshot & earned threshold
      const loyaltyPrevCounter = Number(freshPat.contador_lealtad || 0);
      const loyaltyPrevReward = Number(freshPat.recompensa_disponible || 0);
      let nextLoyalty = loyaltyPrevCounter;
      let nextReward = loyaltyPrevReward;
      let nextEarnedThreshold: number | null =
        freshPat.loyalty_earned_threshold !== null && freshPat.loyalty_earned_threshold !== undefined
          ? Number(freshPat.loyalty_earned_threshold)
          : null;
      // F10 (v1.6.12): Snapshot the earned loyalty threshold on redemptions so voiding the
      // free redemption after a later policy change (e.g. 2+1 -> 6+1) restores the earned reward
      // as long as the original qualifying paid services remain active!
      const loyaltyPrevEarnedThreshold: number | null = usoRecompensa
        ? nextEarnedThreshold !== null
          ? nextEarnedThreshold
          : loyaltyPrevReward === 1
            ? Math.min(loyaltyThreshold, Math.max(2, loyaltyPrevCounter))
            : loyaltyThreshold
        : null;
      let loyaltyDelta = 0;

      if (usoRecompensa) {
        nextLoyalty = 0;
        nextReward = 0;
        nextEarnedThreshold = null;
        loyaltyDelta = -loyaltyPrevCounter;
      } else if (hasServiceItem && totalCents > 0) {
        const rawNext = Math.min(loyaltyThreshold, loyaltyPrevCounter + 1);
        loyaltyDelta = rawNext - loyaltyPrevCounter;
        nextLoyalty = rawNext;
        if (nextLoyalty >= loyaltyThreshold) {
          nextReward = 1;
          if (loyaltyPrevReward === 0 || nextEarnedThreshold === null) {
            nextEarnedThreshold = loyaltyThreshold;
          }
        }
      }

      // F10 (v1.6.11): Snapshot pre-existing cancelled legacy paid service tickets so future voids
      // never double-subtract a historical cancellation that already occurred before this cutoff!
      const preVoidedLegacyRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM tickets t
           WHERE t.patient_id = ?
             AND t.loyalty_prev_counter IS NULL
             AND COALESCE(t.estado, 'activo') = 'cancelado'
             AND COALESCE(t.uso_recompensa_lealtad, 0) = 0
             AND t.total > 0
             AND EXISTS (
               SELECT 1 FROM ticket_items ti
               WHERE ti.ticket_id = t.id AND ti.item_tipo = 'servicio'
             )`
        )
        .get(patientId) as { cnt: number };
      const loyaltyPrevVoidedLegacyCount = Number(preVoidedLegacyRow.cnt || 0);

      const info = db
        .prepare(
          `INSERT INTO tickets (
            folio, patient_id, visit_id, fecha, subtotal, descuento,
            uso_recompensa_lealtad, total, monto_pagado, saldo_generado, saldo_a_favor_aplicado,
            metodo_pago, desglose_pago_json, pdf_path, created_by,
            idempotency_key, idempotency_fingerprint,
            pdf_stale, pdf_rendered_estado,
            loyalty_delta, loyalty_prev_counter, loyalty_prev_reward, loyalty_prev_voided_legacy_count, loyalty_prev_earned_threshold, created_at
          ) VALUES (
            @folio, @patient_id, @visit_id, @fecha, @subtotal, @descuento,
            @uso_recompensa_lealtad, @total, @monto_pagado, @saldo_generado, @saldo_a_favor_aplicado,
            @metodo_pago, @desglose_pago_json, @pdf_path, @created_by,
            @idempotency_key, @idempotency_fingerprint,
            1, NULL,
            @loyalty_delta, @loyalty_prev_counter, @loyalty_prev_reward, @loyalty_prev_voided_legacy_count, @loyalty_prev_earned_threshold, datetime('now', 'localtime')
          )`
        )
        .run({
          folio,
          patient_id: patientId,
          visit_id: visitId,
          fecha,
          subtotal,
          descuento,
          uso_recompensa_lealtad: usoRecompensa ? 1 : 0,
          total,
          monto_pagado: montoPagado,
          saldo_generado: saldoGenerado,
          saldo_a_favor_aplicado: saldoAFavorAplicado,
          metodo_pago: metodoPago,
          desglose_pago_json: JSON.stringify(desglose),
          pdf_path: relativePdfPath,
          created_by: req.user?.id ?? null,
          idempotency_key: idempotencyKey,
          idempotency_fingerprint: idempotencyFingerprint,
          loyalty_delta: loyaltyDelta,
          loyalty_prev_counter: loyaltyPrevCounter,
          loyalty_prev_reward: loyaltyPrevReward,
          loyalty_prev_voided_legacy_count: loyaltyPrevVoidedLegacyCount,
          loyalty_prev_earned_threshold: loyaltyPrevEarnedThreshold,
        });

      const ticketId = Number(info.lastInsertRowid);

      const insertItem = db.prepare(
        `INSERT INTO ticket_items (
          ticket_id, item_tipo, reference_id, descripcion, cantidad, precio_unitario, subtotal
        ) VALUES (
          @ticket_id, @item_tipo, @reference_id, @descripcion, @cantidad, @precio_unitario, @subtotal
        )`
      );
      for (const item of validatedItems) {
        insertItem.run({
          ticket_id: ticketId,
          item_tipo: item.item_tipo,
          reference_id: item.reference_id,
          descripcion: item.descripcion,
          cantidad: item.cantidad,
          precio_unitario: item.precio_unitario,
          subtotal: item.subtotal,
        });
      }

      // Deduct product stock and record inventory movements
      for (const [invId, qty] of productRequirements.entries()) {
        const curr = db
          .prepare('SELECT stock_actual FROM inventory_items WHERE id = ?')
          .get(invId) as { stock_actual: number };
        const nextStock = Math.max(0, curr.stock_actual - qty);
        db.prepare('UPDATE inventory_items SET stock_actual = ? WHERE id = ?').run(nextStock, invId);
        db.prepare(
          `INSERT INTO inventory_movements (item_id, tipo_movimiento, cantidad, stock_resultante, motivo, created_by)
           VALUES (?, 'venta', ?, ?, ?, ?)`
        ).run(invId, -qty, nextStock, `Venta en comprobante ${folio}`, req.user?.id ?? null);
      }

      const nextSaldo = fromCents(dbAmountToCents(freshPat.saldo_pendiente) + saldoGeneradoCents);
      const nextSaldoAFavor = fromCents(Math.max(0, freshCreditCents - appliedCreditCents));
      db.prepare(
        `UPDATE patients
         SET saldo_pendiente = ?, saldo_a_favor = ?, contador_lealtad = ?, recompensa_disponible = ?, loyalty_earned_threshold = ?
         WHERE id = ?`
      ).run(nextSaldo, nextSaldoAFavor, nextLoyalty, nextReward, nextEarnedThreshold, patientId);

      return ticketId;
    });

    let ticketId: number;
    try {
      ticketId = createTx();
    } catch (txErr) {
      const typedErr = txErr as Error & { statusCode?: number };
      if (typedErr?.statusCode === 409) {
        res.status(409).json({ error: typedErr.message });
        return;
      }
      if (idempotencyKey) {
        const raceRow = db
          .prepare(
            `SELECT t.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres, u.nombre_completo AS created_by_name
             FROM tickets t
             INNER JOIN patients p ON p.id = t.patient_id
             LEFT JOIN users u ON u.id = t.created_by
             WHERE t.idempotency_key = ?
             LIMIT 1`
          )
          .get(idempotencyKey) as
          | (TicketRecord & {
              patient_apellidos: string;
              patient_nombres: string;
              created_by_name?: string | null;
            })
          | undefined;
        if (raceRow) {
          const raceFp = (raceRow as { idempotency_fingerprint?: string | null }).idempotency_fingerprint;
          if (raceRow.patient_id !== patientId || (raceFp && raceFp !== idempotencyFingerprint)) {
            res.status(409).json({
              error:
                'La clave de idempotencia de este cobro ya fue utilizada con un paciente o conceptos diferentes.',
            });
            return;
          }
          const existingPat = db
            .prepare('SELECT * FROM patients WHERE id = ?')
            .get(raceRow.patient_id) as PatientRecord;
          res.status(200).json({
            ticket: hydrateTicket(raceRow),
            patient: enrichBillingPatient(db, existingPat),
            idempotent_replay: true,
          });
          return;
        }
      }
      throw txErr;
    }

    const rawUpdatedPatient = db
      .prepare('SELECT * FROM patients WHERE id = ?')
      .get(patientId) as PatientRecord;
    const updatedPatient = enrichBillingPatient(db, rawUpdatedPatient);
    const ticketRow = db
      .prepare(
        `SELECT t.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres, u.nombre_completo AS created_by_name
         FROM tickets t
         INNER JOIN patients p ON p.id = t.patient_id
         LEFT JOIN users u ON u.id = t.created_by
         WHERE t.id = ?`
      )
      .get(ticketId) as TicketRecord & {
      patient_apellidos: string;
      patient_nombres: string;
      created_by_name?: string | null;
    };
    const hydrated = hydrateTicket(ticketRow);

    let pdfWarning = false;
    try {
      await activeTicketPdfGenerator({
        outputPath: fullPdfPath,
        folio,
        fecha,
        patient: updatedPatient,
        items: hydrated.items,
        subtotal,
        descuento,
        usoRecompensaLealtad: usoRecompensa,
        total,
        montoPagado,
        saldoGenerado,
        saldoPendienteActual: updatedPatient.saldo_pendiente,
        metodoPago,
        desglosePago: desglose,
        atendidoPor: req.user?.nombre_completo ?? 'Dinorah Salas Blancarte',
        contadorLealtadActual: updatedPatient.contador_lealtad,
        recompensaDisponibleActual: updatedPatient.recompensa_disponible,
        loyaltyThreshold,
      });
      db.prepare("UPDATE tickets SET pdf_stale = 0, pdf_rendered_estado = 'activo' WHERE id = ?").run(
        ticketId
      );
      hydrated.pdf_stale = 0;
      hydrated.pdf_rendered_estado = 'activo';
    } catch (pdfErr) {
      pdfWarning = true;
      console.error(`[billing] Ticket ${folio} committed but PDF generation failed:`, pdfErr);
    }

    logActivity({
      user: req.user,
      module: 'billing',
      action: 'ticket_create',
      entityType: 'ticket',
      entityId: ticketId,
      summary: `Emitió cobro ${folio} para ${updatedPatient.apellidos}, ${updatedPatient.nombres} — Total: $${total.toFixed(2)}, Pagado: $${montoPagado.toFixed(2)} (${metodoPago})${saldoGenerado > 0 ? `, Saldo: $${saldoGenerado.toFixed(2)}` : ''}`,
      details: { folio, total, monto_pagado: montoPagado, saldo_generado: saldoGenerado, metodo_pago: metodoPago, pdf_warning: pdfWarning },
    });

    res.status(201).json({
      ticket: hydrated,
      patient: updatedPatient,
      ...(pdfWarning ? { pdf_warning: true } : {}),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Admin-only: void/cancel an emitted ticket with a mandatory reason logged to Bitácora.
 * F01/F02/F04/F05/F06/F10: Strict boolean confirmation, unallocated credit guard,
 * soft-reversal of linked abonos + immutable cash_adjustments outflow dated on void date,
 * accurate loyalty replay, and atomic pdf_stale invalidation.
 */
router.post('/tickets/:ticketId/void', async (req, res, next) => {
  try {
    if (req.user?.role !== 'podologa') {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede cancelar o anular un cobro emitido.',
      });
      return;
    }

    const ticketId = Number(req.params.ticketId);
    if (!Number.isInteger(ticketId) || ticketId <= 0) {
      res.status(400).json({ error: 'Identificador de comprobante inválido.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const motivo = typeof body.motivo === 'string' ? body.motivo.trim() : '';
    if (motivo.length < 3) {
      res.status(400).json({
        error: 'Escribe el motivo de cancelación (mínimo 3 caracteres) para registrarlo en la Bitácora.',
      });
      return;
    }

    // F04: Strict boolean validation on force_reverse_abonos
    if (body.force_reverse_abonos !== undefined && typeof body.force_reverse_abonos !== 'boolean') {
      res.status(400).json({
        error: 'El parámetro force_reverse_abonos debe ser booleano (true o false).',
      });
      return;
    }
    const forceReverseAbonos = body.force_reverse_abonos === true;

    // F04: Optional reconfirmation snapshot validation
    let expectedAbonoIds: number[] | null = null;
    if (body.expected_abono_ids !== undefined) {
      if (
        !Array.isArray(body.expected_abono_ids) ||
        !body.expected_abono_ids.every((x) => Number.isInteger(Number(x)) && Number(x) > 0)
      ) {
        res.status(400).json({ error: 'El parámetro expected_abono_ids debe ser una lista de IDs numéricos.' });
        return;
      }
      expectedAbonoIds = Array.from(new Set(body.expected_abono_ids.map((x) => Number(x)))).sort(
        (a, b) => a - b
      );
    }

    let expectedAbonosTotalCents: number | null = null;
    if (body.expected_abonos_total !== undefined && body.expected_abonos_total !== null) {
      const c = toExactCents(body.expected_abonos_total);
      if (c === null || c < 0) {
        res.status(400).json({ error: 'El parámetro expected_abonos_total debe ser un monto válido.' });
        return;
      }
      expectedAbonosTotalCents = c;
    }

    // F02: Validate optional unallocated_resolution ('credit' | 'refund')
    let unallocatedResolution: 'credit' | 'refund' | null = null;
    if (
      body.unallocated_resolution !== undefined &&
      body.unallocated_resolution !== null &&
      body.unallocated_resolution !== ''
    ) {
      if (body.unallocated_resolution !== 'credit' && body.unallocated_resolution !== 'refund') {
        res.status(400).json({
          error: "El parámetro unallocated_resolution debe ser 'credit' o 'refund'.",
        });
        return;
      }
      unallocatedResolution = body.unallocated_resolution;
    }

    let unallocatedRefundMethodOverride: SimplePaymentMethod | null = null;
    if (
      body.unallocated_refund_method !== undefined &&
      body.unallocated_refund_method !== null &&
      body.unallocated_refund_method !== ''
    ) {
      if (!VALID_SIMPLE_METHODS.has(body.unallocated_refund_method as SimplePaymentMethod)) {
        res.status(400).json({
          error: 'El método de devolución debe ser efectivo, tarjeta o transferencia.',
        });
        return;
      }
      unallocatedRefundMethodOverride = body.unallocated_refund_method as SimplePaymentMethod;
    }

    // F05: Cancellation date defaults to today (optional valid YYYY-MM-DD fecha_cancelacion)
    let voidDate = getLocalTodayIso();
    if (typeof body.fecha_cancelacion === 'string' && body.fecha_cancelacion.trim().length > 0) {
      const trimmedDate = body.fecha_cancelacion.trim();
      if (!isValidCalendarIsoDate(trimmedDate)) {
        res.status(400).json({
          error: 'La fecha de cancelación debe tener formato válido AAAA-MM-DD.',
        });
        return;
      }
      voidDate = trimmedDate;
    }

    const db = getDb();
    const loyaltyThreshold = Math.max(
      2,
      Math.min(20, Number(getSetting('loyalty_threshold', '6')) || 6)
    );

    interface VoidHttpError extends Error {
      statusCode: number;
      payload: Record<string, unknown>;
    }
    const makeHttpErr = (statusCode: number, payload: Record<string, unknown>): VoidHttpError => {
      const err = new Error(String(payload.error || 'Error al cancelar comprobante')) as VoidHttpError;
      err.statusCode = statusCode;
      err.payload = payload;
      return err;
    };

    const voidTx = db.transaction(() => {
      const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId) as
        | TicketRecord
        | undefined;
      if (!ticket) {
        throw makeHttpErr(404, { error: 'Comprobante no encontrado.' });
      }
      if (ticket.estado === 'cancelado') {
        throw makeHttpErr(400, { error: 'Este comprobante ya fue cancelado anteriormente.' });
      }

      // Query active linked abonos inside transaction
      const linkedAbonos = db
        .prepare(
          `SELECT id, monto, fecha, metodo_pago
           FROM debt_payments
           WHERE ticket_id = ? AND COALESCE(estado, 'activo') = 'activo'
           ORDER BY id ASC`
        )
        .all(ticketId) as {
        id: number;
        monto: number;
        fecha: string;
        metodo_pago: SimplePaymentMethod;
      }[];
      const linkedAbonosCents = linkedAbonos.reduce(
        (sum, a) => sum + dbAmountToCents(a.monto),
        0
      );
      const linkedAbonosTotal = fromCents(linkedAbonosCents);
      const linkedAbonoIds = linkedAbonos.map((a) => a.id);

      if (linkedAbonos.length > 0 && !forceReverseAbonos) {
        throw makeHttpErr(409, {
          error: `Este comprobante tiene ${linkedAbonos.length} abono(s) registrado(s) por $${linkedAbonosTotal.toFixed(
            2
          )} MXN. Para evitar descuadres en Corte de Caja, confirma si deseas cancelar también esos abonos vinculados.`,
          hasLinkedAbonos: true,
          linkedAbonosCount: linkedAbonos.length,
          linkedAbonosTotal,
          linkedAbonoIds,
        });
      }

      // F04: When reversing linked abonos, REQUIRE both expected_abono_ids AND expected_abonos_total
      // so bare { force_reverse_abonos: true } can NEVER blindly reverse newly added abonos!
      if (forceReverseAbonos && linkedAbonos.length > 0) {
        if (expectedAbonoIds === null || expectedAbonosTotalCents === null) {
          throw makeHttpErr(400, {
            error:
              'Para revertir abonos vinculados debes enviar expected_abono_ids y expected_abonos_total confirmados desde el aviso previo.',
            hasLinkedAbonos: true,
            linkedAbonosCount: linkedAbonos.length,
            linkedAbonosTotal,
            linkedAbonoIds,
          });
        }
        const idsMismatch =
          expectedAbonoIds.length !== linkedAbonoIds.length ||
          expectedAbonoIds.some((idVal, idx) => idVal !== linkedAbonoIds[idx]);
        const totalMismatch = expectedAbonosTotalCents !== linkedAbonosCents;
        if (idsMismatch || totalMismatch) {
          throw makeHttpErr(409, {
            error:
              'Los abonos vinculados a este comprobante cambiaron desde tu última revisión. Reconfirma la lista actualizada antes de cancelar.',
            abonosChanged: true,
            hasLinkedAbonos: linkedAbonos.length > 0,
            linkedAbonosCount: linkedAbonos.length,
            linkedAbonosTotal,
            linkedAbonoIds,
          });
        }
      }

      const pat = db.prepare('SELECT * FROM patients WHERE id = ?').get(ticket.patient_id) as
        | PatientRecord
        | undefined;

      // F02 + v1.6.17 #1: Check if unresolved unallocated general abonos (ticket_id IS NULL)
      // would exceed remaining active ticket debt, tracking per-abono credito_convertido & reembolsado
      // so spending credit on a later ticket and voiding it NEVER double-counts the original abono.
      let excessCents = 0;
      let netActiveUnallocatedCents = 0;
      let otherActiveTicketsUnpaidCents = 0;
      let latestUnallocatedMethod: SimplePaymentMethod = 'efectivo';
      const unallocatedWithRemaining: Array<{
        id: number;
        creditoConvertidoCents: number;
        reembolsadoCents: number;
        remainingCents: number;
      }> = [];

      if (pat) {
        const otherTickets = db
          .prepare(
            `SELECT t.id, t.saldo_generado,
                    COALESCE((SELECT SUM(dp.monto) FROM debt_payments dp WHERE dp.ticket_id = t.id AND COALESCE(dp.estado, 'activo') = 'activo'), 0) AS linked_paid
             FROM tickets t
             WHERE t.patient_id = ? AND t.id != ? AND COALESCE(t.estado, 'activo') != 'cancelado'`
          )
          .all(pat.id, ticketId) as { id: number; saldo_generado: number; linked_paid: number }[];

        for (const ot of otherTickets) {
          const rem = Math.max(0, dbAmountToCents(ot.saldo_generado) - dbAmountToCents(ot.linked_paid));
          otherActiveTicketsUnpaidCents += rem;
        }

        const unallocRows = db
          .prepare(
            `SELECT id, monto, metodo_pago,
                    COALESCE(credito_convertido, 0) AS credito_convertido,
                    COALESCE(reembolsado, 0) AS reembolsado
             FROM debt_payments
             WHERE patient_id = ? AND ticket_id IS NULL AND COALESCE(estado, 'activo') = 'activo'
             ORDER BY id ASC`
          )
          .all(pat.id) as Array<{
          id: number;
          monto: number;
          metodo_pago: SimplePaymentMethod;
          credito_convertido: number;
          reembolsado: number;
        }>;

        for (const r of unallocRows) {
          const convCents = dbAmountToCents(r.credito_convertido);
          const refCents = dbAmountToCents(r.reembolsado);
          const remainingCents = Math.max(0, dbAmountToCents(r.monto) - convCents - refCents);
          if (remainingCents > 0) {
            unallocatedWithRemaining.push({
              id: r.id,
              creditoConvertidoCents: convCents,
              reembolsadoCents: refCents,
              remainingCents,
            });
            netActiveUnallocatedCents += remainingCents;
            if (VALID_SIMPLE_METHODS.has(r.metodo_pago)) {
              latestUnallocatedMethod = r.metodo_pago;
            }
          }
        }

        excessCents = Math.max(0, netActiveUnallocatedCents - otherActiveTicketsUnpaidCents);

        if (excessCents > 0 && !unallocatedResolution) {
          throw makeHttpErr(409, {
            error: `Al cancelar este comprobante quedarían $${fromCents(excessCents).toFixed(
              2
            )} MXN de abonos generales sin adeudo activo que cubrir. Indica cómo resolver ese saldo ('credit' para saldo a favor o 'refund' para devolución en caja).`,
            hasUnallocatedCreditOverflow: true,
            excessAmount: fromCents(excessCents),
            unallocatedAbonosTotal: fromCents(netActiveUnallocatedCents),
            remainingActiveTicketDebt: fromCents(otherActiveTicketsUnpaidCents),
          });
        }
      }

      const items = db
        .prepare('SELECT * FROM ticket_items WHERE ticket_id = ?')
        .all(ticketId) as TicketItemRecord[];

      // F06: Atomically mark ticket cancelled AND pdf_stale = 1
      db.prepare(
        `UPDATE tickets
         SET estado = 'cancelado',
             cancelado_motivo = ?,
             cancelado_at = datetime('now', 'localtime'),
             cancelado_by = ?,
             pdf_stale = 1
         WHERE id = ?`
      ).run(motivo, req.user?.id ?? null, ticketId);

      // F05: Soft-mark linked active abonos as 'revertido' (NEVER DELETE historical cash receipts)
      if (linkedAbonos.length > 0) {
        const revertStmt = db.prepare(
          `UPDATE debt_payments
           SET estado = 'revertido',
               revertido_at = datetime('now', 'localtime'),
               revertido_motivo = ?
           WHERE id = ?`
        );
        for (const ab of linkedAbonos) {
          revertStmt.run(`Cancelación de comprobante ${ticket.folio}: ${motivo}`, ab.id);
        }
      }

      // F05: Record immutable reversing cash outflow(s) on voidDate in cash_adjustments
      const insertAdj = db.prepare(
        `INSERT INTO cash_adjustments (
          fecha, tipo, ticket_id, debt_payment_id, patient_id,
          metodo_pago, desglose_pago_json, monto, motivo, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      const ticketPaidCents = dbAmountToCents(ticket.monto_pagado);
      if (ticketPaidCents > 0) {
        const tkBreakdown = parseBreakdown(
          ticket.desglose_pago_json,
          ticket.metodo_pago,
          fromCents(ticketPaidCents)
        );
        insertAdj.run(
          voidDate,
          'devolucion_ticket',
          ticketId,
          null,
          ticket.patient_id,
          ticket.metodo_pago,
          JSON.stringify(tkBreakdown),
          fromCents(ticketPaidCents),
          `Devolución por cancelación de ${ticket.folio}: ${motivo}`,
          req.user?.id ?? null
        );
      }

      for (const ab of linkedAbonos) {
        const abCents = dbAmountToCents(ab.monto);
        if (abCents > 0) {
          const abBreakdown = parseBreakdown(null, ab.metodo_pago, fromCents(abCents));
          insertAdj.run(
            voidDate,
            'devolucion_abono',
            ticketId,
            ab.id,
            ticket.patient_id,
            ab.metodo_pago,
            JSON.stringify(abBreakdown),
            fromCents(abCents),
            `Reversión de abono #${ab.id} por cancelación de ${ticket.folio}: ${motivo}`,
            req.user?.id ?? null
          );
        }
      }

      let nextSaldoAFavorCents = pat ? dbAmountToCents(pat.saldo_a_favor) : 0;
      // v1.6.16 #12: Atomically restore any saldo_a_favor previously applied to this ticket
      const ticketAppliedCreditCents = Math.max(0, dbAmountToCents(ticket.saldo_a_favor_aplicado));
      if (ticketAppliedCreditCents > 0 && pat) {
        nextSaldoAFavorCents += ticketAppliedCreditCents;
      }
      if (excessCents > 0 && pat) {
        // v1.6.17 #1: Atomically allocate resolved excessCents onto the specific debt_payments rows
        // (FIFO) by incrementing credito_convertido or reembolsado inside the same voidTx.
        let toAllocateCents = excessCents;
        const updateDebtResolutionStmt =
          unallocatedResolution === 'credit'
            ? db.prepare('UPDATE debt_payments SET credito_convertido = ? WHERE id = ?')
            : db.prepare('UPDATE debt_payments SET reembolsado = ? WHERE id = ?');

        for (const ab of unallocatedWithRemaining) {
          if (toAllocateCents <= 0) break;
          const takeCents = Math.min(ab.remainingCents, toAllocateCents);
          if (takeCents <= 0) continue;
          if (unallocatedResolution === 'credit') {
            updateDebtResolutionStmt.run(fromCents(ab.creditoConvertidoCents + takeCents), ab.id);
          } else if (unallocatedResolution === 'refund') {
            updateDebtResolutionStmt.run(fromCents(ab.reembolsadoCents + takeCents), ab.id);
          }
          toAllocateCents -= takeCents;
        }

        if (unallocatedResolution === 'credit') {
          nextSaldoAFavorCents += excessCents;
        } else if (unallocatedResolution === 'refund') {
          const refundMethod = unallocatedRefundMethodOverride ?? latestUnallocatedMethod;
          const refBreakdown = parseBreakdown(null, refundMethod, fromCents(excessCents));
          insertAdj.run(
            voidDate,
            'devolucion_saldo',
            ticketId,
            null,
            ticket.patient_id,
            refundMethod,
            JSON.stringify(refBreakdown),
            fromCents(excessCents),
            `Devolución de abono general excedente por cancelación de ${ticket.folio}: ${motivo}`,
            req.user?.id ?? null
          );
        }
      }

      // Restore product stock that was deducted when this ticket was emitted
      for (const item of items) {
        if (item.item_tipo === 'producto' && item.reference_id !== null) {
          const inv = db
            .prepare('SELECT id, stock_actual FROM inventory_items WHERE id = ?')
            .get(item.reference_id) as { id: number; stock_actual: number } | undefined;
          if (inv) {
            const nextStock = inv.stock_actual + item.cantidad;
            db.prepare('UPDATE inventory_items SET stock_actual = ? WHERE id = ?').run(
              nextStock,
              inv.id
            );
            db.prepare(
              `INSERT INTO inventory_movements (item_id, tipo_movimiento, cantidad, stock_resultante, motivo, created_by)
               VALUES (?, 'entrada', ?, ?, ?, ?)`
            ).run(
              inv.id,
              item.cantidad,
              nextStock,
              `Devolución por cancelación de comprobante ${ticket.folio}: ${motivo}`,
              req.user?.id ?? null
            );
          }
        }
      }

      // F01 + F02 + F10: Update patient balance, credit, and exact recalculated loyalty state
      if (pat) {
        const ticketUnpaidCents = Math.max(
          0,
          dbAmountToCents(ticket.saldo_generado) - linkedAbonosCents
        );
        const nextSaldoCents = Math.max(0, dbAmountToCents(pat.saldo_pendiente) - ticketUnpaidCents);

        const hasServiceItem = items.some((it) => it.item_tipo === 'servicio');
        let nextLoyalty = pat.contador_lealtad;
        let nextReward = pat.recompensa_disponible;
        let nextEarnedThreshold: number | null =
          pat.loyalty_earned_threshold !== null && pat.loyalty_earned_threshold !== undefined
            ? Number(pat.loyalty_earned_threshold)
            : null;

        // F10: Product-only tickets (no service item & no reward redemption) NEVER touch loyalty stamps!
        // For ANY service ticket (including 0-delta capped tickets or pre-cutoff legacy tickets) or reward redemption,
        // ALWAYS recompute active loyalty entitlement order-independently!
        const isProductOnlyVoid = ticket.uso_recompensa_lealtad !== 1 && !hasServiceItem;

        if (!isProductOnlyVoid) {
          const newerActiveRedemption = db
            .prepare(
              `SELECT id FROM tickets
               WHERE patient_id = ? AND id > ? AND uso_recompensa_lealtad = 1 AND COALESCE(estado, 'activo') != 'cancelado'
               LIMIT 1`
            )
            .get(pat.id, ticketId) as { id: number } | undefined;

          if (!newerActiveRedemption) {
            const lastActiveRedemption = db
              .prepare(
                `SELECT COALESCE(MAX(id), 0) AS max_id
                 FROM tickets
                 WHERE patient_id = ? AND uso_recompensa_lealtad = 1 AND COALESCE(estado, 'activo') != 'cancelado'`
              )
              .get(pat.id) as { max_id: number };
            const afterId = Number(lastActiveRedemption.max_id || 0);

            // F10 (v1.6.11): Unified order-independent replay for BOTH redemption voids AND paid service voids!
            // Never trusts stale ticket.loyalty_prev_counter on redemption void; also subtracts ONLY
            // newly voided legacy services since firstTracked (excluding pre-existing historical cancellations).
            let totalActiveEligible = 0;

            if (afterId > 0) {
              const activeSinceRedemption = db
                .prepare(
                  `SELECT COUNT(*) AS cnt
                   FROM tickets t
                   WHERE t.patient_id = ?
                     AND t.id > ?
                     AND COALESCE(t.estado, 'activo') != 'cancelado'
                     AND COALESCE(t.uso_recompensa_lealtad, 0) = 0
                     AND t.total > 0
                     AND EXISTS (
                       SELECT 1 FROM ticket_items ti
                       WHERE ti.ticket_id = t.id AND ti.item_tipo = 'servicio'
                     )`
                )
                .get(pat.id, afterId) as { cnt: number };
              totalActiveEligible = Number(activeSinceRedemption.cnt || 0);
            } else {
              const firstTracked = db
                .prepare(
                  `SELECT id, fecha, loyalty_prev_counter, loyalty_prev_voided_legacy_count, created_at
                   FROM tickets
                   WHERE patient_id = ? AND loyalty_prev_counter IS NOT NULL
                   ORDER BY id ASC LIMIT 1`
                )
                .get(pat.id) as
                | {
                    id: number;
                    fecha: string;
                    loyalty_prev_counter: number;
                    loyalty_prev_voided_legacy_count: number | null;
                    created_at: string | null;
                  }
                | undefined;

              if (firstTracked) {
                const cutoffId = firstTracked.id;
                const reconciledBaseline = reconcileFirstTrackedLegacyVoidBaseline(
                  db,
                  pat.id,
                  firstTracked
                );
                if (reconciledBaseline.ambiguous) {
                  db.prepare(
                    `INSERT INTO activity_logs (
                      user_id, username, user_name, user_role,
                      module, action, entity_type, entity_id, summary, details_json
                    ) VALUES (
                      ?, ?, ?, ?,
                      'billing', 'loyalty_voided_baseline_ambiguous', 'patient', ?, ?, ?
                    )`
                  ).run(
                    req.user?.id ?? null,
                    req.user?.username ?? 'system',
                    req.user?.nombre_completo ?? 'Sistema',
                    req.user?.role ?? null,
                    pat.id,
                    `Reconciliación de lealtad: el expediente #${pat.id} tiene cancelaciones previas sin fecha; se conservó el saldo base sin descontar sellos válidos.`,
                    JSON.stringify({
                      patientId: pat.id,
                      firstTrackedTicketId: cutoffId,
                      ...reconciledBaseline,
                    })
                  );
                }
                const effectiveLegacyBase = reconciledBaseline.effectiveLegacyBase;
                const activePaidSinceCutoffRow = db
                  .prepare(
                    `SELECT COUNT(*) AS cnt
                     FROM tickets t
                     WHERE t.patient_id = ?
                       AND t.id >= ?
                       AND COALESCE(t.estado, 'activo') != 'cancelado'
                       AND COALESCE(t.uso_recompensa_lealtad, 0) = 0
                       AND t.total > 0
                       AND EXISTS (
                         SELECT 1 FROM ticket_items ti
                         WHERE ti.ticket_id = t.id AND ti.item_tipo = 'servicio'
                       )`
                  )
                  .get(pat.id, cutoffId) as { cnt: number };
                totalActiveEligible =
                  effectiveLegacyBase + Number(activePaidSinceCutoffRow.cnt || 0);
              } else if (ticket.uso_recompensa_lealtad === 1) {
                // Pure legacy untracked redemption void fallback
                totalActiveEligible = loyaltyThreshold;
              } else {
                // Patient has ONLY pre-cutoff untracked legacy tickets
                totalActiveEligible =
                  ticket.total > 0 ? Math.max(0, pat.contador_lealtad - 1) : pat.contador_lealtad;
              }
            }

            // F10 (v1.6.12): Preserve original earned loyalty threshold both on service voids AND
            // when voiding a redemption after a later threshold increase (e.g. 2+1 -> 6+1)!
            if (ticket.uso_recompensa_lealtad === 1) {
              const restoredEarnedThreshold =
                ticket.loyalty_prev_earned_threshold !== null &&
                ticket.loyalty_prev_earned_threshold !== undefined
                  ? Number(ticket.loyalty_prev_earned_threshold)
                  : ticket.loyalty_prev_counter !== null &&
                      ticket.loyalty_prev_counter !== undefined &&
                      Number(ticket.loyalty_prev_counter) >= 2
                    ? Number(ticket.loyalty_prev_counter)
                    : loyaltyThreshold;

              if (totalActiveEligible >= restoredEarnedThreshold) {
                nextReward = 1;
                nextEarnedThreshold = restoredEarnedThreshold;
              } else if (totalActiveEligible >= loyaltyThreshold) {
                nextReward = 1;
                nextEarnedThreshold = loyaltyThreshold;
              } else {
                nextReward = 0;
                nextEarnedThreshold = null;
              }
            } else if (
              pat.recompensa_disponible === 1 &&
              nextEarnedThreshold !== null &&
              totalActiveEligible >= nextEarnedThreshold
            ) {
              nextReward = 1;
            } else if (totalActiveEligible >= loyaltyThreshold) {
              nextReward = 1;
              nextEarnedThreshold = nextEarnedThreshold ?? loyaltyThreshold;
            } else {
              nextReward = 0;
              nextEarnedThreshold = null;
            }
            nextLoyalty = Math.min(loyaltyThreshold, totalActiveEligible);
          }
        }

        db.prepare(
          `UPDATE patients
           SET saldo_pendiente = ?, saldo_a_favor = ?, contador_lealtad = ?, recompensa_disponible = ?, loyalty_earned_threshold = ?
           WHERE id = ?`
        ).run(
          fromCents(nextSaldoCents),
          fromCents(nextSaldoAFavorCents),
          nextLoyalty,
          nextReward,
          nextEarnedThreshold,
          pat.id
        );
      }

      return {
        ticket,
        items,
        linkedAbonos,
        linkedAbonosTotal,
        excessAmount: fromCents(excessCents),
        saldoAFavor: fromCents(nextSaldoAFavorCents),
      };
    });

    let txResult: ReturnType<typeof voidTx>;
    try {
      txResult = voidTx();
    } catch (err) {
      const httpErr = err as Partial<VoidHttpError>;
      if (httpErr && typeof httpErr.statusCode === 'number' && httpErr.payload) {
        res.status(httpErr.statusCode).json(httpErr.payload);
        return;
      }
      throw err;
    }

    const { ticket, items, linkedAbonos, linkedAbonosTotal, excessAmount, saldoAFavor } = txResult;

    const updatedRow = db
      .prepare(
        `SELECT t.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres,
                u.nombre_completo AS created_by_name, cu.nombre_completo AS cancelado_by_name
         FROM tickets t
         INNER JOIN patients p ON p.id = t.patient_id
         LEFT JOIN users u ON u.id = t.created_by
         LEFT JOIN users cu ON cu.id = t.cancelado_by
         WHERE t.id = ?`
      )
      .get(ticketId) as TicketRecord & {
      patient_apellidos: string;
      patient_nombres: string;
      created_by_name?: string | null;
      cancelado_by_name?: string | null;
    };
    const hydrated = hydrateTicket(updatedRow);
    const rawPat = db
      .prepare('SELECT * FROM patients WHERE id = ?')
      .get(ticket.patient_id) as PatientRecord;
    const updatedPatient = enrichBillingPatient(db, rawPat);

    // F06: Attempt to remove cached PDF and re-stamp with CANCELADO / ANULADO watermark.
    // ONLY clear pdf_stale = 0 and set pdf_rendered_estado = 'cancelado' AFTER writing succeeds.
    let pdfWarning = false;
    const relativePdfPath = ticket.pdf_path || path.posix.join('tickets', `${updatedRow.folio}.pdf`);
    const fullPdfPath = resolveUploadPathSafe(relativePdfPath);
    if (fullPdfPath) {
      try {
        if (fs.existsSync(fullPdfPath)) {
          try {
            fs.unlinkSync(fullPdfPath);
          } catch {
            // Will overwrite or fail in generator below; pdf_stale remains 1 until generator succeeds
          }
        }
        await activeTicketPdfGenerator({
          outputPath: fullPdfPath,
          folio: updatedRow.folio,
          fecha: updatedRow.fecha,
          patient: rawPat,
          items,
          subtotal: updatedRow.subtotal,
          descuento: updatedRow.descuento,
          usoRecompensaLealtad: updatedRow.uso_recompensa_lealtad === 1,
          total: updatedRow.total,
          montoPagado: updatedRow.monto_pagado,
          saldoGenerado: updatedRow.saldo_generado,
          saldoPendienteActual: rawPat.saldo_pendiente,
          metodoPago: updatedRow.metodo_pago,
          desglosePago: hydrated.desglose_pago,
          atendidoPor: updatedRow.created_by_name || 'Dinorah Salas Blancarte',
          contadorLealtadActual: rawPat.contador_lealtad,
          recompensaDisponibleActual: rawPat.recompensa_disponible,
          loyaltyThreshold,
          cancelado: true,
          canceladoMotivo: motivo,
          canceladoAt: updatedRow.cancelado_at ?? null,
        });
        db.prepare(
          "UPDATE tickets SET pdf_path = ?, pdf_stale = 0, pdf_rendered_estado = 'cancelado' WHERE id = ?"
        ).run(relativePdfPath, ticketId);
        hydrated.pdf_stale = 0;
        hydrated.pdf_rendered_estado = 'cancelado';
      } catch (pdfErr) {
        pdfWarning = true;
        hydrated.pdf_stale = 1;
        console.warn('[billing] Could not restamp voided ticket PDF (marked pdf_stale=1):', pdfErr);
      }
    }

    logActivity({
      user: req.user,
      module: 'billing',
      action: 'ticket_void',
      entityType: 'ticket',
      entityId: ticketId,
      summary: `Anuló comprobante ${ticket.folio} (${updatedRow.patient_apellidos}, ${updatedRow.patient_nombres}, $${ticket.total.toFixed(2)}) — Motivo: ${motivo}${
        linkedAbonos.length > 0
          ? ` (+${linkedAbonos.length} abono(s) revertido(s) por $${linkedAbonosTotal.toFixed(2)})`
          : ''
      }`,
      details: {
        folio: ticket.folio,
        total: ticket.total,
        monto_pagado: ticket.monto_pagado,
        motivo,
        void_date: voidDate,
        reversed_abonos_count: linkedAbonos.length,
        reversed_abonos_total: linkedAbonosTotal,
        unallocated_resolution: unallocatedResolution,
        excess_amount: excessAmount,
        pdf_warning: pdfWarning,
      },
    });

    res.json({
      ticket: hydrated,
      patient: updatedPatient,
      ...(pdfWarning ? { pdf_warning: true } : {}),
      ...(excessAmount > 0
        ? {
            unallocated_resolution: unallocatedResolution,
            excess_amount: excessAmount,
            saldo_a_favor: saldoAFavor,
          }
        : {}),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/tickets/:ticketId/pdf', async (req, res, next) => {
  try {
    const ticketId = Number(req.params.ticketId);
    if (!Number.isInteger(ticketId) || ticketId <= 0) {
      res.status(400).json({ error: 'Identificador de comprobante inválido.' });
      return;
    }

    const db = getDb();
    const ticketRow = db
      .prepare(
        `SELECT t.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres, u.nombre_completo AS created_by_name
         FROM tickets t
         INNER JOIN patients p ON p.id = t.patient_id
         LEFT JOIN users u ON u.id = t.created_by
         WHERE t.id = ?`
      )
      .get(ticketId) as
      | (TicketRecord & {
          patient_apellidos: string;
          patient_nombres: string;
          created_by_name?: string | null;
        })
      | undefined;

    if (!ticketRow) {
      res.status(404).json({ error: 'No se encontró el comprobante.' });
      return;
    }

    const relativePdfPath = ticketRow.pdf_path || path.posix.join('tickets', `${ticketRow.folio}.pdf`);
    const fullPath = resolveUploadPathSafe(relativePdfPath);
    if (!fullPath) {
      res.status(400).json({ error: 'Ruta de comprobante inválida.' });
      return;
    }

    const currentEstado = ticketRow.estado === 'cancelado' ? 'cancelado' : 'activo';
    const needsRegen =
      !fs.existsSync(fullPath) ||
      Number(ticketRow.pdf_stale ?? 0) === 1 ||
      ticketRow.pdf_rendered_estado !== currentEstado;

    if (needsRegen) {
      const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(ticketRow.patient_id) as
        | PatientRecord
        | undefined;
      if (!patient) {
        res.status(404).json({ error: 'No se encontró el expediente asociado al comprobante.' });
        return;
      }
      const hydrated = hydrateTicket(ticketRow);
      const loyaltyThreshold = Math.max(
        2,
        Math.min(20, Number(getSetting('loyalty_threshold', '6')) || 6)
      );
      try {
        await activeTicketPdfGenerator({
          outputPath: fullPath,
          folio: ticketRow.folio,
          fecha: ticketRow.fecha,
          patient,
          items: hydrated.items,
          subtotal: ticketRow.subtotal,
          descuento: ticketRow.descuento,
          usoRecompensaLealtad: ticketRow.uso_recompensa_lealtad === 1,
          total: ticketRow.total,
          montoPagado: ticketRow.monto_pagado,
          saldoGenerado: ticketRow.saldo_generado,
          saldoPendienteActual: patient.saldo_pendiente,
          metodoPago: ticketRow.metodo_pago,
          desglosePago: hydrated.desglose_pago,
          atendidoPor: ticketRow.created_by_name ?? req.user?.nombre_completo ?? 'Dinorah Salas Blancarte',
          contadorLealtadActual: patient.contador_lealtad,
          recompensaDisponibleActual: patient.recompensa_disponible,
          loyaltyThreshold,
          cancelado: currentEstado === 'cancelado',
          canceladoMotivo: ticketRow.cancelado_motivo ?? null,
          canceladoAt: ticketRow.cancelado_at ?? null,
        });
        db.prepare(
          'UPDATE tickets SET pdf_path = ?, pdf_stale = 0, pdf_rendered_estado = ? WHERE id = ?'
        ).run(relativePdfPath, currentEstado, ticketId);
      } catch (regenErr) {
        console.error(`[billing] Failed to regenerate stale ticket PDF (${ticketRow.folio}):`, regenErr);
        // F06: NEVER serve stale un-watermarked PDF bytes!
        res.status(503).json({
          error:
            currentEstado === 'cancelado'
              ? 'No se pudo regenerar el comprobante cancelado con sello ANULADO. Verifica que el archivo no esté bloqueado e intenta nuevamente.'
              : 'No se pudo regenerar el PDF del comprobante en este momento. Intenta nuevamente.',
        });
        return;
      }
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${ticketRow.folio}.pdf"`);
    fs.createReadStream(fullPath).pipe(res);
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// DEBT PAYMENTS (ABONOS)
// ============================================================================

router.get('/debt-payments', (req, res) => {
  const db = getDb();
  const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : '';
  const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : '';
  const patientIdRaw = typeof req.query.patient_id === 'string' ? Number(req.query.patient_id) : NaN;
  const rawEstado = typeof req.query.estado === 'string' ? req.query.estado.trim().toLowerCase() : 'all';
  const { limit, offset } = parsePaginationParams(req.query as Record<string, unknown>, 150);

  const clauses: string[] = [];
  const params: Record<string, unknown> = {};
  if (from) {
    params.from = from;
    clauses.push('d.fecha >= @from');
  }
  if (to) {
    params.to = to;
    clauses.push('d.fecha <= @to');
  }
  if (Number.isInteger(patientIdRaw) && patientIdRaw > 0) {
    params.patientId = patientIdRaw;
    clauses.push('d.patient_id = @patientId');
  }
  if (rawEstado === 'activo') {
    clauses.push("COALESCE(d.estado, 'activo') = 'activo'");
  } else if (rawEstado === 'revertido') {
    clauses.push("d.estado = 'revertido'");
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM debt_payments d ${whereSql}`)
    .get(params) as { total: number };
  const total = Number(countRow?.total ?? 0);

  const payments = db
    .prepare(
      `SELECT d.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres
       FROM debt_payments d
       INNER JOIN patients p ON p.id = d.patient_id
       ${whereSql}
       ORDER BY d.fecha DESC, d.id DESC
       LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit, offset }) as DebtPaymentRecord[];

  res.json({
    payments,
    total,
    limit,
    offset,
    has_more: offset + payments.length < total,
  });
});

/**
 * GET /api/billing/debt-payments/by-idempotency/:key
 * Read-only lookup used by BillingPage and PatientDetailPage to recover an abono
 * after an interrupted/lost HTTP response before retrying POST.
 */
router.get('/debt-payments/by-idempotency/:key', (req, res) => {
  const rawKey = typeof req.params.key === 'string' ? req.params.key.trim() : '';
  if (!rawKey || rawKey.length > 128) {
    res.status(400).json({ error: 'Clave de idempotencia inválida.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare(
      `SELECT dp.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres,
              COALESCE(p.saldo_pendiente, 0) AS current_saldo_pendiente
       FROM debt_payments dp
       INNER JOIN patients p ON p.id = dp.patient_id
       WHERE dp.idempotency_key = ?
       LIMIT 1`
    )
    .get(rawKey) as
    | (DebtPaymentRecord & { current_saldo_pendiente: number })
    | undefined;

  if (!row) {
    res.status(404).json({ error: 'No se encontró un abono registrado con esa clave.' });
    return;
  }

  const { current_saldo_pendiente, ...payment } = row;
  res.status(200).json({
    payment,
    saldo_pendiente: round2(Number(current_saldo_pendiente ?? 0)),
  });
});

router.post('/debt-payments', (req, res) => {
  const db = getDb();
  const body = (req.body ?? {}) as Record<string, unknown>;

  // F03: Mandatory non-empty string idempotency_key on POST /api/billing/debt-payments
  if (typeof body.idempotency_key !== 'string' || body.idempotency_key.trim().length === 0) {
    res.status(400).json({
      error: 'Debes incluir una clave de idempotencia (idempotency_key) para registrar el abono.',
    });
    return;
  }
  const trimmedKey = body.idempotency_key.trim();
  if (trimmedKey.length > 128) {
    res.status(400).json({ error: 'La clave de idempotencia excede el límite de 128 caracteres.' });
    return;
  }
  const idempotencyKey: string = trimmedKey;

  const patientId = Number(body.patient_id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'Paciente inválido.' });
    return;
  }

  const rawMontoNum = Number(body.monto);
  if (!Number.isFinite(rawMontoNum) || rawMontoNum <= 0) {
    res.status(400).json({ error: 'El monto del abono debe ser mayor a 0.' });
    return;
  }
  const montoCents = toExactCents(body.monto);
  if (montoCents === null) {
    res.status(400).json({ error: 'Los precios y montos deben tener máximo 2 decimales (centavos).' });
    return;
  }
  const monto = fromCents(montoCents);

  const metodo_pago = body.metodo_pago as SimplePaymentMethod;
  if (!VALID_SIMPLE_METHODS.has(metodo_pago)) {
    res.status(400).json({ error: 'El método de pago debe ser efectivo, tarjeta o transferencia.' });
    return;
  }

  let explicitFecha: string | null = null;
  if (typeof body.fecha === 'string' && body.fecha.trim().length > 0) {
    const trimmedFecha = body.fecha.trim();
    if (!isValidCalendarIsoDate(trimmedFecha)) {
      res.status(400).json({ error: 'La fecha del abono debe tener formato válido AAAA-MM-DD.' });
      return;
    }
    explicitFecha = trimmedFecha;
  }
  const nota = toNullableText(body.nota);

  let ticketId: number | null = null;
  if (body.ticket_id !== null && body.ticket_id !== undefined && body.ticket_id !== '') {
    const parsedTicketId = Number(body.ticket_id);
    if (!Number.isInteger(parsedTicketId) || parsedTicketId <= 0) {
      res.status(400).json({ error: 'El comprobante seleccionado no es válido.' });
      return;
    }
    ticketId = parsedTicketId;
  }

  // F03: Deterministic SHA-256 fingerprint for idempotent debt payments
  const idempotencyFingerprint = idempotencyKey
    ? crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            patient_id: patientId,
            ticket_id: ticketId,
            monto_cents: montoCents,
            metodo_pago,
            fecha: explicitFecha,
            nota,
          })
        )
        .digest('hex')
    : null;

  const lookupExistingIdempotentPayment = () => {
    if (!idempotencyKey) return null;
    return db
      .prepare(
        `SELECT d.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres, p.saldo_pendiente AS current_saldo
         FROM debt_payments d
         INNER JOIN patients p ON p.id = d.patient_id
         WHERE d.idempotency_key = ?
         LIMIT 1`
      )
      .get(idempotencyKey) as
      | (DebtPaymentRecord & {
          idempotency_fingerprint?: string | null;
          current_saldo: number;
        })
      | undefined;
  };

  if (idempotencyKey) {
    const existingPayment = lookupExistingIdempotentPayment();
    if (existingPayment) {
      const mismatch =
        existingPayment.patient_id !== patientId ||
        (existingPayment.idempotency_fingerprint &&
          existingPayment.idempotency_fingerprint !== idempotencyFingerprint);
      if (mismatch) {
        res.status(409).json({
          error:
            'La clave de idempotencia de este abono ya fue utilizada para otro paciente o monto diferente.',
        });
        return;
      }
      const { current_saldo, idempotency_fingerprint: _fp, ...cleanPayment } = existingPayment;
      res.status(200).json({
        payment: cleanPayment,
        saldo_pendiente: round2(current_saldo),
        idempotent_replay: true,
      });
      return;
    }
  }

  const fecha = explicitFecha ?? getLocalTodayIso();

  interface DebtHttpError extends Error {
    statusCode: number;
    payload: Record<string, unknown>;
  }
  const makeDebtErr = (statusCode: number, error: string): DebtHttpError => {
    const err = new Error(error) as DebtHttpError;
    err.statusCode = statusCode;
    err.payload = { error };
    return err;
  };

  // F01: Enforce fresh patient balance, ticket active status, and exact remaining ticket balance INSIDE payTx
  const payTx = db.transaction(() => {
    const patient = db
      .prepare('SELECT id, saldo_pendiente FROM patients WHERE id = ?')
      .get(patientId) as { id: number; saldo_pendiente: number } | undefined;
    if (!patient) {
      throw makeDebtErr(404, 'No se encontró el expediente del paciente.');
    }

    const saldoPendienteCents = dbAmountToCents(patient.saldo_pendiente);
    if (saldoPendienteCents <= 0) {
      throw makeDebtErr(400, 'Este paciente no tiene saldo pendiente por liquidar.');
    }
    if (montoCents > saldoPendienteCents) {
      throw makeDebtErr(
        400,
        `El abono ($${monto.toFixed(2)}) excede el saldo pendiente actual ($${fromCents(
          saldoPendienteCents
        ).toFixed(2)}).`
      );
    }

    if (ticketId !== null) {
      const tkOwned = db
        .prepare('SELECT id, patient_id, estado, saldo_generado FROM tickets WHERE id = ? AND patient_id = ?')
        .get(ticketId, patientId) as
        | { id: number; patient_id: number; estado: string; saldo_generado: number }
        | undefined;
      if (!tkOwned) {
        throw makeDebtErr(400, 'El comprobante seleccionado no pertenece a este paciente o no existe.');
      }
      if (tkOwned.estado === 'cancelado') {
        throw makeDebtErr(409, 'No se puede registrar un abono sobre un comprobante cancelado.');
      }

      const paidRow = db
        .prepare(
          `SELECT COALESCE(SUM(monto), 0) AS paid
           FROM debt_payments
           WHERE ticket_id = ? AND COALESCE(estado, 'activo') = 'activo'`
        )
        .get(ticketId) as { paid: number };
      const ticketRemainingCents =
        dbAmountToCents(tkOwned.saldo_generado) - dbAmountToCents(paidRow.paid);
      if (ticketRemainingCents <= 0) {
        throw makeDebtErr(
          400,
          'Este comprobante ya no tiene saldo pendiente por liquidar ($0.00 restante).'
        );
      }
      if (montoCents > ticketRemainingCents) {
        throw makeDebtErr(
          400,
          `El monto del abono ($${monto.toFixed(
            2
          )}) excede el saldo restante de este comprobante ($${fromCents(
            ticketRemainingCents
          ).toFixed(2)}).`
        );
      }
    }

    const info = db
      .prepare(
        `INSERT INTO debt_payments (
          patient_id, ticket_id, fecha, monto, metodo_pago, nota,
          idempotency_key, idempotency_fingerprint, estado
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'activo')`
      )
      .run(
        patientId,
        ticketId,
        fecha,
        monto,
        metodo_pago,
        nota,
        idempotencyKey,
        idempotencyFingerprint
      );

    const nextSaldoCents = Math.max(0, saldoPendienteCents - montoCents);
    const nextSaldo = fromCents(nextSaldoCents);
    db.prepare('UPDATE patients SET saldo_pendiente = ? WHERE id = ?').run(nextSaldo, patientId);

    return { paymentId: Number(info.lastInsertRowid), nextSaldo };
  });

  let paymentId: number;
  let nextSaldo: number;
  try {
    const out = payTx();
    paymentId = out.paymentId;
    nextSaldo = out.nextSaldo;
  } catch (txErr) {
    const httpErr = txErr as Partial<DebtHttpError>;
    if (httpErr && typeof httpErr.statusCode === 'number' && httpErr.payload) {
      res.status(httpErr.statusCode).json(httpErr.payload);
      return;
    }
    if (idempotencyKey) {
      const racePayment = lookupExistingIdempotentPayment();
      if (racePayment) {
        const mismatch =
          racePayment.patient_id !== patientId ||
          (racePayment.idempotency_fingerprint &&
            racePayment.idempotency_fingerprint !== idempotencyFingerprint);
        if (mismatch) {
          res.status(409).json({
            error:
              'La clave de idempotencia de este abono ya fue utilizada para otro paciente o monto diferente.',
          });
          return;
        }
        const { current_saldo, idempotency_fingerprint: _fp, ...cleanPayment } = racePayment;
        res.status(200).json({
          payment: cleanPayment,
          saldo_pendiente: round2(current_saldo),
          idempotent_replay: true,
        });
        return;
      }
    }
    throw txErr;
  }

  const payment = db
    .prepare(
      `SELECT d.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres
       FROM debt_payments d
       INNER JOIN patients p ON p.id = d.patient_id
       WHERE d.id = ?`
    )
    .get(paymentId) as DebtPaymentRecord;

  logActivity({
    user: req.user,
    module: 'billing',
    action: 'debt_payment',
    entityType: 'debt_payment',
    entityId: paymentId,
    summary: `Registró abono de $${monto.toFixed(2)} (${metodo_pago}) para ${payment.patient_apellidos}, ${payment.patient_nombres} — Saldo restante: $${nextSaldo.toFixed(2)}`,
  });

  res.status(201).json({ payment, saldo_pendiente: nextSaldo });
});

/**
 * GET /api/billing/credit-refunds/by-idempotency/:key
 * Admin-only read-only recovery endpoint for saldo_a_favor credit refunds after a lost HTTP response.
 */
router.get('/credit-refunds/by-idempotency/:key', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede consultar devoluciones de saldo a favor.',
    });
    return;
  }

  const rawKey = typeof req.params.key === 'string' ? req.params.key.trim() : '';
  if (!rawKey || rawKey.length > 128) {
    res.status(400).json({ error: 'Clave de idempotencia inválida.' });
    return;
  }

  const db = getDb();
  const adj = db
    .prepare(
      `SELECT * FROM cash_adjustments
       WHERE idempotency_key = ? AND tipo = 'devolucion_saldo'
       LIMIT 1`
    )
    .get(rawKey) as CashAdjustmentRecord | undefined;

  if (!adj || !adj.patient_id) {
    res.status(404).json({ error: 'No se encontró una devolución de saldo registrada con esa clave.' });
    return;
  }

  const patRow = db
    .prepare('SELECT * FROM patients WHERE id = ?')
    .get(adj.patient_id) as PatientRecord | undefined;
  if (!patRow) {
    res.status(404).json({ error: 'No se encontró el expediente asociado a esta devolución.' });
    return;
  }

  res.status(200).json({
    adjustment: adj,
    patient: enrichBillingPatient(db, patRow),
  });
});

/**
 * POST /api/billing/patients/:patientId/credit-refund
 * Admin-only (`podologa`): Refunds all or part of a patient's `saldo_a_favor` via cash, card,
 * or transfer, recording an immutable `cash_adjustments` ('devolucion_saldo') entry for Corte
 * de Caja and logging the action to Bitácora. Supports idempotency_key + SHA-256 fingerprint
 * validation to prevent duplicate or mismatched refunds.
 */
router.post('/patients/:patientId/credit-refund', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede devolver saldo a favor en caja.',
    });
    return;
  }

  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'El identificador del paciente no es válido.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const montoCents = toExactCents(body.monto);
  if (montoCents === null || montoCents <= 0) {
    res.status(400).json({
      error: 'El monto de la devolución debe ser mayor a $0.00 y tener máximo 2 decimales.',
    });
    return;
  }
  const metodoPago = String(body.metodo_pago ?? 'efectivo') as SimplePaymentMethod;
  if (!VALID_SIMPLE_METHODS.has(metodoPago)) {
    res.status(400).json({
      error: 'El método de devolución debe ser efectivo, tarjeta o transferencia.',
    });
    return;
  }
  const motivo = typeof body.motivo === 'string' ? body.motivo.trim() : '';
  if (motivo.length < 3) {
    res.status(400).json({
      error: 'Indica el motivo de la devolución del saldo a favor (mínimo 3 caracteres).',
    });
    return;
  }
  const explicitFecha =
    typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
      ? body.fecha.trim()
      : null;
  const fecha = explicitFecha ?? getLocalTodayIso();
  const idempotencyKey =
    typeof body.idempotency_key === 'string' && body.idempotency_key.trim()
      ? body.idempotency_key.trim().slice(0, 128)
      : null;

  const idempotencyFingerprint = idempotencyKey
    ? crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            patient_id: patientId,
            monto_cents: montoCents,
            metodo_pago: metodoPago,
            motivo,
            fecha: explicitFecha ?? null,
          })
        )
        .digest('hex')
    : null;

  const isCreditRefundReplayMatch = (adj: CashAdjustmentRecord): boolean => {
    if (adj.patient_id !== patientId) return false;
    if (adj.idempotency_fingerprint && idempotencyFingerprint) {
      return adj.idempotency_fingerprint === idempotencyFingerprint;
    }
    // Legacy pre-v1.6.18 fallback when idempotency_fingerprint was NULL
    return (
      dbAmountToCents(adj.monto) === montoCents &&
      adj.metodo_pago === metodoPago &&
      (adj.motivo ?? '').trim() === motivo
    );
  };

  const db = getDb();
  if (idempotencyKey) {
    const existingAdj = db
      .prepare('SELECT * FROM cash_adjustments WHERE idempotency_key = ? LIMIT 1')
      .get(idempotencyKey) as CashAdjustmentRecord | undefined;
    if (existingAdj) {
      if (!isCreditRefundReplayMatch(existingAdj)) {
        res.status(409).json({
          error:
            'La clave de idempotencia de esta devolución ya fue utilizada con otro paciente, monto o detalle diferente.',
        });
        return;
      }
      const existingPat = db
        .prepare('SELECT * FROM patients WHERE id = ?')
        .get(patientId) as PatientRecord;
      res.status(200).json({
        adjustment: existingAdj,
        patient: enrichBillingPatient(db, existingPat),
        idempotent_replay: true,
      });
      return;
    }
  }

  interface RefundHttpError extends Error {
    statusCode: number;
    payload: Record<string, unknown>;
  }
  const makeErr = (statusCode: number, error: string): RefundHttpError => {
    const err = new Error(error) as RefundHttpError;
    err.statusCode = statusCode;
    err.payload = { error };
    return err;
  };

  const monto = fromCents(montoCents);
  const refundTx = db.transaction(() => {
    const pat = db
      .prepare(
        'SELECT id, apellidos, nombres, COALESCE(saldo_a_favor, 0) AS saldo_a_favor FROM patients WHERE id = ?'
      )
      .get(patientId) as
      | { id: number; apellidos: string; nombres: string; saldo_a_favor: number }
      | undefined;
    if (!pat) {
      throw makeErr(404, 'No se encontró el expediente del paciente.');
    }
    const availableCents = Math.max(0, dbAmountToCents(pat.saldo_a_favor));
    if (availableCents <= 0) {
      throw makeErr(400, 'Este paciente no tiene saldo a favor disponible para devolver.');
    }
    if (montoCents > availableCents) {
      throw makeErr(
        400,
        `El monto a devolver ($${monto.toFixed(2)}) excede el saldo a favor disponible ($${fromCents(
          availableCents
        ).toFixed(2)}).`
      );
    }

    const nextCredit = fromCents(availableCents - montoCents);
    db.prepare('UPDATE patients SET saldo_a_favor = ? WHERE id = ?').run(nextCredit, patientId);

    const breakdown = parseBreakdown(null, metodoPago, monto);
    const info = db
      .prepare(
        `INSERT INTO cash_adjustments (
          fecha, tipo, ticket_id, debt_payment_id, patient_id,
          metodo_pago, desglose_pago_json, monto, motivo, created_by, idempotency_key, idempotency_fingerprint
        ) VALUES (?, 'devolucion_saldo', NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        fecha,
        patientId,
        metodoPago,
        JSON.stringify(breakdown),
        monto,
        motivo,
        req.user?.id ?? null,
        idempotencyKey,
        idempotencyFingerprint
      );

    return {
      adjustmentId: Number(info.lastInsertRowid),
      patientName: `${pat.apellidos}, ${pat.nombres}`,
      nextCredit,
    };
  });

  let result: ReturnType<typeof refundTx>;
  try {
    result = refundTx();
  } catch (err) {
    const httpErr = err as Partial<RefundHttpError>;
    if (httpErr && typeof httpErr.statusCode === 'number' && httpErr.payload) {
      res.status(httpErr.statusCode).json(httpErr.payload);
      return;
    }
    if (idempotencyKey) {
      const raceAdj = db
        .prepare('SELECT * FROM cash_adjustments WHERE idempotency_key = ? LIMIT 1')
        .get(idempotencyKey) as CashAdjustmentRecord | undefined;
      if (raceAdj) {
        if (!isCreditRefundReplayMatch(raceAdj)) {
          res.status(409).json({
            error:
              'La clave de idempotencia de esta devolución ya fue utilizada con otro paciente, monto o detalle diferente.',
          });
          return;
        }
        const existingPat = db
          .prepare('SELECT * FROM patients WHERE id = ?')
          .get(patientId) as PatientRecord;
        res.status(200).json({
          adjustment: raceAdj,
          patient: enrichBillingPatient(db, existingPat),
          idempotent_replay: true,
        });
        return;
      }
    }
    throw err;
  }

  const adjustment = db
    .prepare('SELECT * FROM cash_adjustments WHERE id = ?')
    .get(result.adjustmentId) as CashAdjustmentRecord;
  const rawUpdated = db
    .prepare('SELECT * FROM patients WHERE id = ?')
    .get(patientId) as PatientRecord;

  logActivity({
    user: req.user,
    module: 'billing',
    action: 'credit_refund',
    entityType: 'cash_adjustment',
    entityId: result.adjustmentId,
    summary: `Devolvió $${monto.toFixed(2)} MXN de saldo a favor (${metodoPago}) a ${result.patientName} — Saldo a favor restante: $${result.nextCredit.toFixed(2)}`,
    details: { patient_id: patientId, monto, metodo_pago: metodoPago, motivo },
  });

  res.status(201).json({
    adjustment,
    patient: enrichBillingPatient(db, rawUpdated),
  });
});

// ============================================================================
// CLINIC EXPENSES (GASTOS)
// ============================================================================

router.get('/expenses', (req, res) => {
  const db = getDb();
  const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : '';
  const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : '';
  const { limit, offset } = parsePaginationParams(req.query as Record<string, unknown>, 200);

  const clauses: string[] = [];
  const params: Record<string, unknown> = {};
  if (from) {
    params.from = from;
    clauses.push('fecha >= @from');
  }
  if (to) {
    params.to = to;
    clauses.push('fecha <= @to');
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM expenses ${whereSql}`)
    .get(params) as { total: number };
  const total = Number(countRow?.total ?? 0);

  const expenses = db
    .prepare(`SELECT * FROM expenses ${whereSql} ORDER BY fecha DESC, id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit, offset }) as ExpenseRecord[];

  res.json({
    expenses,
    total,
    limit,
    offset,
    has_more: offset + expenses.length < total,
  });
});

/**
 * GET /api/billing/expenses/by-idempotency/:key
 * Read-only recovery endpoint for clinic expenses after a lost HTTP response.
 */
router.get('/expenses/by-idempotency/:key', (req, res) => {
  const rawKey = typeof req.params.key === 'string' ? req.params.key.trim() : '';
  if (!rawKey || rawKey.length > 128) {
    res.status(400).json({ error: 'Clave de idempotencia inválida.' });
    return;
  }

  const db = getDb();
  const expense = db
    .prepare('SELECT * FROM expenses WHERE idempotency_key = ? LIMIT 1')
    .get(rawKey) as ExpenseRecord | undefined;

  if (!expense) {
    res.status(404).json({ error: 'No se encontró un gasto registrado con esa clave.' });
    return;
  }

  res.status(200).json({ expense });
});

router.post('/expenses', (req, res) => {
  const db = getDb();
  const body = (req.body ?? {}) as Record<string, unknown>;

  const categoria = typeof body.categoria === 'string' ? body.categoria.trim() : '';
  const descripcion = typeof body.descripcion === 'string' ? body.descripcion.trim() : '';
  const rawMontoNum = Number(body.monto);
  const montoCents = toExactCents(body.monto);
  const metodo_pago = body.metodo_pago as SimplePaymentMethod;

  if (!categoria) {
    res.status(400).json({ error: 'Selecciona o escribe la categoría del gasto.' });
    return;
  }
  if (!descripcion) {
    res.status(400).json({ error: 'Escribe una descripción del gasto.' });
    return;
  }
  if (!Number.isFinite(rawMontoNum) || rawMontoNum <= 0) {
    res.status(400).json({ error: 'El monto del gasto debe ser mayor a 0.' });
    return;
  }
  if (montoCents === null || montoCents <= 0) {
    res.status(400).json({
      error: 'El monto del gasto debe ser mayor a $0.00 y tener máximo 2 decimales (centavos).',
    });
    return;
  }
  if (!VALID_SIMPLE_METHODS.has(metodo_pago)) {
    res.status(400).json({ error: 'El método de pago debe ser efectivo, tarjeta o transferencia.' });
    return;
  }

  let idempotencyKey: string | null = null;
  if (body.idempotency_key !== undefined && body.idempotency_key !== null && body.idempotency_key !== '') {
    if (typeof body.idempotency_key !== 'string') {
      res.status(400).json({ error: 'La clave de idempotencia del gasto no es válida.' });
      return;
    }
    const trimmedKey = body.idempotency_key.trim();
    if (trimmedKey.length > 128) {
      res.status(400).json({ error: 'La clave de idempotencia excede el límite de 128 caracteres.' });
      return;
    }
    idempotencyKey = trimmedKey.length > 0 ? trimmedKey : null;
  }

  const explicitFecha =
    typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
      ? body.fecha.trim()
      : null;
  const fecha = explicitFecha ?? getLocalTodayIso();
  const monto = fromCents(montoCents);

  const idempotencyFingerprint = idempotencyKey
    ? crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            categoria,
            descripcion,
            monto_cents: montoCents,
            metodo_pago,
            fecha: explicitFecha ?? null,
          })
        )
        .digest('hex')
    : null;

  const isExpenseReplayMatch = (exp: ExpenseRecord): boolean => {
    if (exp.idempotency_fingerprint && idempotencyFingerprint) {
      return exp.idempotency_fingerprint === idempotencyFingerprint;
    }
    return (
      exp.categoria === categoria &&
      exp.descripcion === descripcion &&
      dbAmountToCents(exp.monto) === montoCents &&
      exp.metodo_pago === metodo_pago
    );
  };

  if (idempotencyKey) {
    const existingExp = db
      .prepare('SELECT * FROM expenses WHERE idempotency_key = ? LIMIT 1')
      .get(idempotencyKey) as ExpenseRecord | undefined;
    if (existingExp) {
      if (!isExpenseReplayMatch(existingExp)) {
        res.status(409).json({
          error:
            'La clave de idempotencia de este gasto ya fue utilizada con un monto, categoría o concepto diferente.',
        });
        return;
      }
      res.status(200).json({ expense: existingExp, idempotent_replay: true });
      return;
    }
  }

  let expenseId: number;
  try {
    const info = db
      .prepare(
        `INSERT INTO expenses (
          fecha, categoria, descripcion, monto, metodo_pago, idempotency_key, idempotency_fingerprint
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(fecha, categoria, descripcion, monto, metodo_pago, idempotencyKey, idempotencyFingerprint);
    expenseId = Number(info.lastInsertRowid);
  } catch (err) {
    if (idempotencyKey) {
      const raceExp = db
        .prepare('SELECT * FROM expenses WHERE idempotency_key = ? LIMIT 1')
        .get(idempotencyKey) as ExpenseRecord | undefined;
      if (raceExp) {
        if (!isExpenseReplayMatch(raceExp)) {
          res.status(409).json({
            error:
              'La clave de idempotencia de este gasto ya fue utilizada con un monto, categoría o concepto diferente.',
          });
          return;
        }
        res.status(200).json({ expense: raceExp, idempotent_replay: true });
        return;
      }
    }
    throw err;
  }

  const expense = db
    .prepare('SELECT * FROM expenses WHERE id = ?')
    .get(expenseId) as ExpenseRecord;

  logActivity({
    user: req.user,
    module: 'billing',
    action: 'expense_create',
    entityType: 'expense',
    entityId: expense.id,
    summary: `Registró gasto "${expense.descripcion}" (${expense.categoria}) por $${expense.monto.toFixed(2)} (${expense.metodo_pago})`,
  });

  res.status(201).json({ expense });
});

router.delete('/expenses/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({ error: 'Solo la podóloga titular puede eliminar gastos registrados.' });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de gasto inválido.' });
    return;
  }

  const db = getDb();
  const existingExp = db
    .prepare('SELECT descripcion, monto FROM expenses WHERE id = ?')
    .get(id) as { descripcion: string; monto: number } | undefined;
  const result = db.prepare('DELETE FROM expenses WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Gasto no encontrado.' });
    return;
  }
  logActivity({
    user: req.user,
    module: 'billing',
    action: 'expense_delete',
    entityType: 'expense',
    entityId: id,
    summary: `Eliminó gasto #${id}${existingExp ? `: "${existingExp.descripcion}" ($${existingExp.monto.toFixed(2)})` : ''}`,
  });
  res.json({ ok: true });
});

// ============================================================================
// CASH REGISTER REPORT (CORTE DE CAJA)
// ============================================================================

function computeCashRegisterData(from: string, to: string) {
  const db = getDb();

  const allTicketRows = db
    .prepare(
      `SELECT t.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres,
              u.nombre_completo AS created_by_name, cu.nombre_completo AS cancelado_by_name
       FROM tickets t
       INNER JOIN patients p ON p.id = t.patient_id
       LEFT JOIN users u ON u.id = t.created_by
       LEFT JOIN users cu ON cu.id = t.cancelado_by
       WHERE t.fecha >= ? AND t.fecha <= ?
       ORDER BY t.fecha DESC, t.id DESC`
    )
    .all(from, to) as (TicketRecord & {
    patient_apellidos: string;
    patient_nombres: string;
    created_by_name?: string | null;
    cancelado_by_name?: string | null;
  })[];

  const activeTicketRows = allTicketRows.filter((t) => t.estado !== 'cancelado');
  const voidedCount = allTicketRows.length - activeTicketRows.length;

  // F05: Preserve original physical drawer inflows on the day cash was actually collected
  // (so voiding on Day 3 does NOT rewrite Day 1's cash register!), while exposing active sales separately.
  let tkEfCents = 0;
  let tkTjCents = 0;
  let tkTrCents = 0;
  let tkTotalCents = 0;
  let tkActiveSaldoCents = 0;
  let ventasActivasTotalCents = 0;
  let ventasActivasPagadoCents = 0;

  for (const t of allTicketRows) {
    const b = parseBreakdown(t.desglose_pago_json, t.metodo_pago, t.monto_pagado);
    tkEfCents += dbAmountToCents(b.efectivo);
    tkTjCents += dbAmountToCents(b.tarjeta);
    tkTrCents += dbAmountToCents(b.transferencia);
    tkTotalCents += dbAmountToCents(t.monto_pagado);
    if (t.estado !== 'cancelado') {
      tkActiveSaldoCents += dbAmountToCents(t.saldo_generado);
      ventasActivasTotalCents += dbAmountToCents(t.total);
      ventasActivasPagadoCents += dbAmountToCents(t.monto_pagado);
    }
  }

  const ticketTotals = {
    efectivo: fromCents(tkEfCents),
    tarjeta: fromCents(tkTjCents),
    transferencia: fromCents(tkTrCents),
    total: fromCents(tkTotalCents),
    saldo_generado: fromCents(tkActiveSaldoCents),
  };

  const ventasActivas = {
    count: activeTicketRows.length,
    total: fromCents(ventasActivasTotalCents),
    monto_pagado: fromCents(ventasActivasPagadoCents),
    saldo_generado: fromCents(tkActiveSaldoCents),
  };

  // F05: Keep all debt_payments collected on their original payment day (even if later 'revertido' on a later day)
  const debtRows = db
    .prepare(
      `SELECT d.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres
       FROM debt_payments d
       INNER JOIN patients p ON p.id = d.patient_id
       WHERE d.fecha >= ? AND d.fecha <= ?
       ORDER BY d.fecha DESC, d.id DESC`
    )
    .all(from, to) as DebtPaymentRecord[];

  let dpEfCents = 0;
  let dpTjCents = 0;
  let dpTrCents = 0;
  let dpTotalCents = 0;
  for (const d of debtRows) {
    const c = dbAmountToCents(d.monto);
    if (d.metodo_pago === 'efectivo') dpEfCents += c;
    else if (d.metodo_pago === 'tarjeta') dpTjCents += c;
    else if (d.metodo_pago === 'transferencia') dpTrCents += c;
    dpTotalCents += c;
  }
  const debtTotals = {
    efectivo: fromCents(dpEfCents),
    tarjeta: fromCents(dpTjCents),
    transferencia: fromCents(dpTrCents),
    total: fromCents(dpTotalCents),
  };

  // F05: Immutable refund outflows dated on the cancellation day
  const refundRowsRaw = db
    .prepare(
      `SELECT ca.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres, t.folio AS ticket_folio
       FROM cash_adjustments ca
       LEFT JOIN patients p ON p.id = ca.patient_id
       LEFT JOIN tickets t ON t.id = ca.ticket_id
       WHERE ca.fecha >= ? AND ca.fecha <= ?
       ORDER BY ca.fecha DESC, ca.id DESC`
    )
    .all(from, to) as CashAdjustmentRecord[];

  let refEfCents = 0;
  let refTjCents = 0;
  let refTrCents = 0;
  let refTotalCents = 0;
  const refunds: CashAdjustmentRecord[] = refundRowsRaw.map((r) => {
    const b = parseBreakdown(r.desglose_pago_json, r.metodo_pago, r.monto);
    refEfCents += dbAmountToCents(b.efectivo);
    refTjCents += dbAmountToCents(b.tarjeta);
    refTrCents += dbAmountToCents(b.transferencia);
    refTotalCents += dbAmountToCents(r.monto);
    return { ...r, desglose_pago: b };
  });
  const refundTotals = {
    efectivo: fromCents(refEfCents),
    tarjeta: fromCents(refTjCents),
    transferencia: fromCents(refTrCents),
    total: fromCents(refTotalCents),
  };

  const expenseRows = db
    .prepare('SELECT * FROM expenses WHERE fecha >= ? AND fecha <= ? ORDER BY fecha DESC, id DESC')
    .all(from, to) as ExpenseRecord[];

  let expEfCents = 0;
  let expTjCents = 0;
  let expTrCents = 0;
  let expTotalCents = 0;
  const expByCatCents = new Map<string, number>();
  for (const e of expenseRows) {
    const c = dbAmountToCents(e.monto);
    if (e.metodo_pago === 'efectivo') expEfCents += c;
    else if (e.metodo_pago === 'tarjeta') expTjCents += c;
    else if (e.metodo_pago === 'transferencia') expTrCents += c;
    expTotalCents += c;
    expByCatCents.set(e.categoria, (expByCatCents.get(e.categoria) ?? 0) + c);
  }
  const expenseTotals = {
    efectivo: fromCents(expEfCents),
    tarjeta: fromCents(expTjCents),
    transferencia: fromCents(expTrCents),
    total: fromCents(expTotalCents),
  };

  const ingEfCents = tkEfCents + dpEfCents;
  const ingTjCents = tkTjCents + dpTjCents;
  const ingTrCents = tkTrCents + dpTrCents;
  const ingTotalCents = tkTotalCents + dpTotalCents;

  const ingresosTotales = {
    efectivo: fromCents(ingEfCents),
    tarjeta: fromCents(ingTjCents),
    transferencia: fromCents(ingTrCents),
    total: fromCents(ingTotalCents),
  };

  const balanceNeto = {
    efectivo: fromCents(ingEfCents - refEfCents - expEfCents),
    tarjeta: fromCents(ingTjCents - refTjCents - expTjCents),
    transferencia: fromCents(ingTrCents - refTrCents - expTrCents),
    total: fromCents(ingTotalCents - refTotalCents - expTotalCents),
  };

  const pendingRow = db
    .prepare(
      'SELECT SUM(saldo_pendiente) AS total_debt FROM patients WHERE saldo_pendiente > 0 AND COALESCE(archivado, 0) = 0'
    )
    .get() as { total_debt: number | null };

  const summary = {
    from,
    to,
    tickets_count: activeTicketRows.length,
    voided_tickets_count: voidedCount,
    debt_payments_count: debtRows.length,
    refunds_count: refunds.length,
    expenses_count: expenseRows.length,
    ingresos_tickets: ticketTotals,
    ingresos_abonos: debtTotals,
    ingresos_totales: ingresosTotales,
    devoluciones: refundTotals,
    refundTotals,
    refunds,
    ventas_netas_activas: ventasActivas,
    ventasActivas,
    gastos: expenseTotals,
    balance_neto: balanceNeto,
    caja_neta: balanceNeto,
    adeudos_pendientes_totales: round2(pendingRow.total_debt ?? 0),
    gastos_por_categoria: Array.from(expByCatCents.entries())
      .map(([categoria, cents]) => ({ categoria, total: fromCents(cents) }))
      .sort((a, b) => b.total - a.total),
  };

  return {
    summary,
    tickets: hydrateTicketsBatch(allTicketRows),
    debtPayments: debtRows,
    refunds,
    expenses: expenseRows,
  };
}

router.get('/cash-register', (req, res) => {
  const today = getLocalTodayIso();
  const from =
    typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
      ? req.query.from
      : today;
  const to =
    typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)
      ? req.query.to
      : today;

  const { summary } = computeCashRegisterData(from, to);
  res.json(summary);
});

router.get('/cash-register/pdf', async (req, res, next) => {
  try {
    const today = getLocalTodayIso();
    const from =
      typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
        ? req.query.from
        : today;
    const to =
      typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)
        ? req.query.to
        : today;

    const data = computeCashRegisterData(from, to);
    const pdfBuf = await generateCashRegisterPdfBuffer({
      from,
      to,
      generatedBy: req.user?.nombre_completo ?? 'Dinorah Salas Blancarte',
      summary: data.summary,
      tickets: data.tickets,
      debtPayments: data.debtPayments,
      expenses: data.expenses,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Corte-de-Caja-${from}_a_${to}.pdf"`
    );
    res.send(pdfBuf);
  } catch (err) {
    next(err);
  }
});

router.get('/cash-register/csv', (req, res) => {
  const today = getLocalTodayIso();
  const from =
    typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
      ? req.query.from
      : today;
  const to =
    typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)
      ? req.query.to
      : today;

  const { summary, tickets, debtPayments, expenses } = computeCashRegisterData(from, to);
  const lines: string[] = [];
  lines.push(['CORTE DE CAJA - CUIDANDO TUS PIES', `Periodo: ${from} a ${to}`].map(csvCell).join(','));
  lines.push('');
  lines.push(['RESUMEN', 'Efectivo', 'Tarjeta', 'Transferencia', 'Total'].map(csvCell).join(','));
  lines.push(
    [
      'Ingresos por cobros (caja)',
      summary.ingresos_tickets.efectivo.toFixed(2),
      summary.ingresos_tickets.tarjeta.toFixed(2),
      summary.ingresos_tickets.transferencia.toFixed(2),
      summary.ingresos_tickets.total.toFixed(2),
    ].join(',')
  );
  lines.push(
    [
      'Ingresos por abonos',
      summary.ingresos_abonos.efectivo.toFixed(2),
      summary.ingresos_abonos.tarjeta.toFixed(2),
      summary.ingresos_abonos.transferencia.toFixed(2),
      summary.ingresos_abonos.total.toFixed(2),
    ].join(',')
  );
  lines.push(
    [
      'Total ingresos',
      summary.ingresos_totales.efectivo.toFixed(2),
      summary.ingresos_totales.tarjeta.toFixed(2),
      summary.ingresos_totales.transferencia.toFixed(2),
      summary.ingresos_totales.total.toFixed(2),
    ].join(',')
  );
  if (summary.devoluciones.total > 0) {
    lines.push(
      [
        'Devoluciones y cancelaciones',
        (-summary.devoluciones.efectivo).toFixed(2),
        (-summary.devoluciones.tarjeta).toFixed(2),
        (-summary.devoluciones.transferencia).toFixed(2),
        (-summary.devoluciones.total).toFixed(2),
      ].join(',')
    );
  }
  lines.push(
    [
      'Gastos del periodo',
      summary.gastos.efectivo.toFixed(2),
      summary.gastos.tarjeta.toFixed(2),
      summary.gastos.transferencia.toFixed(2),
      summary.gastos.total.toFixed(2),
    ].join(',')
  );
  lines.push(
    [
      'Balance neto',
      summary.balance_neto.efectivo.toFixed(2),
      summary.balance_neto.tarjeta.toFixed(2),
      summary.balance_neto.transferencia.toFixed(2),
      summary.balance_neto.total.toFixed(2),
    ].join(',')
  );
  lines.push(
    ['Cartera por cobrar total', '', '', '', summary.adeudos_pendientes_totales.toFixed(2)].join(',')
  );
  lines.push('');
  lines.push(
    [
      'COMPROBANTES',
      'Folio',
      'Fecha',
      'Paciente',
      'Estado',
      'Metodo',
      'Subtotal',
      'Descuento',
      'Total',
      'Pagado',
      'Saldo',
      'Motivo cancelacion',
    ]
      .map(csvCell)
      .join(',')
  );
  for (const tk of tickets) {
    lines.push(
      [
        'Cobro',
        tk.folio,
        tk.fecha,
        `${tk.patient_apellidos}, ${tk.patient_nombres}`,
        tk.estado === 'cancelado' ? 'CANCELADO' : 'ACTIVO',
        tk.metodo_pago,
        tk.subtotal.toFixed(2),
        tk.descuento.toFixed(2),
        tk.total.toFixed(2),
        tk.monto_pagado.toFixed(2),
        tk.saldo_generado.toFixed(2),
        tk.cancelado_motivo || '',
      ]
        .map(csvCell)
        .join(',')
    );
  }
  lines.push('');
  lines.push(['ABONOS A SALDO', 'Fecha', 'Paciente', 'Metodo', 'Monto', 'Nota'].map(csvCell).join(','));
  for (const dp of debtPayments) {
    lines.push(
      [
        'Abono',
        dp.fecha,
        `${dp.patient_apellidos ?? ''}, ${dp.patient_nombres ?? ''}`,
        dp.metodo_pago,
        dp.monto.toFixed(2),
        dp.nota || '',
      ]
        .map(csvCell)
        .join(',')
    );
  }
  lines.push('');
  lines.push(['GASTOS', 'Fecha', 'Categoria', 'Descripcion', 'Metodo', 'Monto'].map(csvCell).join(','));
  for (const exp of expenses) {
    lines.push(
      ['Gasto', exp.fecha, exp.categoria, exp.descripcion, exp.metodo_pago, exp.monto.toFixed(2)]
        .map(csvCell)
        .join(',')
    );
  }

  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="Corte-de-Caja-${from}_a_${to}.csv"`
  );
  res.send(csvContent);
});

export default router;
