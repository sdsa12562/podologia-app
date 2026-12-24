import crypto from 'crypto';
import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import { completedVisitSql, getDb, getSetting, getUploadsDir } from '../db';
import { generateCashRegisterPdfBuffer } from '../pdf/cashRegisterPdf';
import { generateTicketPdf } from '../pdf/ticketPdf';
import type {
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

function getLocalTodayIso(): string {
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

  return {
    ...patient,
    last_visit_date: lastVisit,
    visits_current_year: visitsThisYear,
    estado_expediente: isActive ? 'activo' : 'inactivo',
    is_auto_vip: isAutoVip,
    es_vip: patient.es_vip === 1 || isAutoVip === 1 ? 1 : 0,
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

function hydrateTicket(
  row: TicketRecord & {
    patient_apellidos: string;
    patient_nombres: string;
    created_by_name?: string | null;
    cancelado_by_name?: string | null;
  }
): TicketWithDetails {
  const db = getDb();
  const items = db
    .prepare('SELECT * FROM ticket_items WHERE ticket_id = ? ORDER BY id ASC')
    .all(row.id) as TicketItemRecord[];

  return {
    ...row,
    estado: row.estado === 'cancelado' ? 'cancelado' : 'activo',
    created_by_name: row.created_by_name ?? null,
    cancelado_by_name: row.cancelado_by_name ?? null,
    desglose_pago: parseBreakdown(row.desglose_pago_json, row.metodo_pago, row.monto_pagado),
    items,
  };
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

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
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
       LIMIT 150`
    )
    .all(params) as (TicketRecord & {
    patient_apellidos: string;
    patient_nombres: string;
    created_by_name?: string | null;
    cancelado_by_name?: string | null;
  })[];

  res.json({ tickets: rows.map(hydrateTicket) });
});

router.post('/tickets', async (req, res, next) => {
  try {
    const db = getDb();
    const body = (req.body ?? {}) as Record<string, unknown>;

    const idempotencyKey =
      typeof body.idempotency_key === 'string' && body.idempotency_key.trim().length > 0
        ? body.idempotency_key.trim().slice(0, 128)
        : null;

    const patientId = Number(body.patient_id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      res.status(400).json({ error: 'Selecciona un paciente para emitir el cobro.' });
      return;
    }

    const rawPatient = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId) as
      | PatientRecord
      | undefined;
    if (!rawPatient) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
      return;
    }
    const patient = enrichBillingPatient(db, rawPatient);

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
      precio_unitario: number;
      subtotal: number;
    }

    const validatedItems: ValidatedItem[] = [];
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const it = raw as Record<string, unknown>;
      const item_tipo = it.item_tipo as TicketItemType;
      const descripcion = typeof it.descripcion === 'string' ? it.descripcion.trim() : '';
      const cantidad = Number(it.cantidad);
      const precio_unitario = Number(it.precio_unitario);
      const reference_id =
        it.reference_id !== null && it.reference_id !== undefined && it.reference_id !== ''
          ? Number(it.reference_id)
          : null;

      if (
        !VALID_ITEM_TYPES.has(item_tipo) ||
        !descripcion ||
        !Number.isInteger(cantidad) ||
        cantidad <= 0 ||
        !Number.isFinite(precio_unitario) ||
        precio_unitario < 0
      ) {
        res.status(400).json({
          error: 'Uno de los conceptos del cobro tiene cantidad o precio inválido.',
        });
        return;
      }

      validatedItems.push({
        item_tipo,
        reference_id: reference_id && Number.isInteger(reference_id) && reference_id > 0 ? reference_id : null,
        descripcion,
        cantidad,
        precio_unitario: round2(precio_unitario),
        subtotal: round2(cantidad * precio_unitario),
      });
    }

    if (validatedItems.length === 0) {
      res.status(400).json({ error: 'Agrega al menos un concepto válido al cobro.' });
      return;
    }

    const loyaltyThreshold = Math.max(
      2,
      Math.min(20, Number(getSetting('loyalty_threshold', '6')) || 6)
    );
    const usoRecompensa =
      body.uso_recompensa_lealtad === true ||
      body.uso_recompensa_lealtad === 1 ||
      body.uso_recompensa_lealtad === 'true';

    const isAdmin = req.user?.role === 'podologa';
    if (!isAdmin && usoRecompensa) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede aplicar la recompensa de lealtad en cobros.',
      });
      return;
    }
    if (!isAdmin) {
      for (const item of validatedItems) {
        if (item.item_tipo === 'servicio') {
          if (item.reference_id === null) {
            res.status(403).json({
              error: 'Solo la podóloga (administradora) puede cobrar servicios con precio personalizado.',
            });
            return;
          }
          const svc = db
            .prepare('SELECT precio_base, precio_vip FROM services_catalog WHERE id = ? AND activo = 1')
            .get(item.reference_id) as { precio_base: number; precio_vip: number | null } | undefined;
          if (!svc) {
            res.status(404).json({ error: 'El servicio seleccionado no está disponible en el catálogo.' });
            return;
          }
          if (!usoRecompensa) {
            const expectedPrice =
              patient.es_vip === 1
                ? svc.precio_vip !== null
                  ? round2(svc.precio_vip)
                  : patient.precio_congelado_vip !== null
                    ? round2(patient.precio_congelado_vip)
                    : round2(svc.precio_base)
                : round2(svc.precio_base);
            if (Math.abs(item.precio_unitario - expectedPrice) > 0.01) {
              res.status(403).json({
                error: 'Solo la podóloga (administradora) puede modificar el precio de un servicio.',
              });
              return;
            }
          }
        } else if (item.item_tipo === 'producto') {
          if (item.reference_id === null) {
            res.status(403).json({
              error: 'Solo la podóloga (administradora) puede cobrar productos con precio personalizado.',
            });
            return;
          }
          const inv = db
            .prepare('SELECT precio_venta FROM inventory_items WHERE id = ? AND activo = 1')
            .get(item.reference_id) as { precio_venta: number } | undefined;
          if (!inv) {
            res.status(404).json({ error: 'El producto seleccionado no está disponible en inventario.' });
            return;
          }
          if (Math.abs(item.precio_unitario - round2(inv.precio_venta)) > 0.01) {
            res.status(403).json({
              error: 'Solo la podóloga (administradora) puede modificar el precio de un producto.',
            });
            return;
          }
        }
      }
    }

    // When Loyalty X+1 reward is redeemed, ALL clinical services are $0.00 (inventory products stay regular price)
    if (usoRecompensa) {
      for (const item of validatedItems) {
        if (item.item_tipo === 'servicio') {
          item.precio_unitario = 0;
          item.subtotal = 0;
          if (!/lealtad|gratis/i.test(item.descripcion)) {
            item.descripcion = `${item.descripcion} (Lealtad ${loyaltyThreshold}+1 gratis)`;
          }
        }
      }
    }

    const subtotal = round2(validatedItems.reduce((sum, i) => sum + i.subtotal, 0));

    const rawDiscount = Number(body.descuento ?? 0);
    if (!Number.isFinite(rawDiscount) || rawDiscount < 0) {
      res.status(400).json({ error: 'El descuento no puede ser negativo.' });
      return;
    }
    const descuento = round2(Math.min(subtotal, rawDiscount));

    if (!isAdmin && descuento > 0) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede aplicar descuentos manuales.',
      });
      return;
    }

    const total = round2(Math.max(0, subtotal - descuento));

    const metodoPago = body.metodo_pago as PaymentMethod;
    if (!VALID_PAYMENT_METHODS.has(metodoPago)) {
      res.status(400).json({
        error: 'El método de pago debe ser efectivo, tarjeta, transferencia o mixto.',
      });
      return;
    }

    const rawPaid = body.monto_pagado !== undefined ? Number(body.monto_pagado) : total;
    if (!Number.isFinite(rawPaid) || rawPaid < 0) {
      res.status(400).json({ error: 'El monto pagado debe ser mayor o igual a 0.' });
      return;
    }
    const montoPagado = round2(Math.min(total, rawPaid));
    const saldoGenerado = round2(Math.max(0, total - montoPagado));

    let desglose: PaymentBreakdown;
    if (metodoPago === 'mixto') {
      const rawB = (body.desglose_pago ?? {}) as Record<string, unknown>;
      const ef = round2(Math.max(0, Number(rawB.efectivo) || 0));
      const tj = round2(Math.max(0, Number(rawB.tarjeta) || 0));
      const tr = round2(Math.max(0, Number(rawB.transferencia) || 0));
      const sumB = round2(ef + tj + tr);
      if (Math.abs(sumB - montoPagado) > 0.05) {
        res.status(400).json({
          error: `En pago mixto, la suma de efectivo + tarjeta + transferencia ($${sumB.toFixed(
            2
          )}) debe coincidir con el monto pagado ($${montoPagado.toFixed(2)}).`,
        });
        return;
      }
      desglose = { efectivo: ef, tarjeta: tj, transferencia: tr };
    } else {
      desglose = {
        efectivo: metodoPago === 'efectivo' ? montoPagado : 0,
        tarjeta: metodoPago === 'tarjeta' ? montoPagado : 0,
        transferencia: metodoPago === 'transferencia' ? montoPagado : 0,
      };
    }

    const fecha =
      typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
        ? body.fecha.trim()
        : getLocalTodayIso();

    let visitId: number | null = null;
    if (body.visit_id !== null && body.visit_id !== undefined && body.visit_id !== '') {
      const parsedVisitId = Number(body.visit_id);
      if (!Number.isInteger(parsedVisitId) || parsedVisitId <= 0) {
        res.status(400).json({ error: 'El identificador de consulta no es válido.' });
        return;
      }
      const vOwned = db
        .prepare('SELECT id FROM visits WHERE id = ? AND patient_id = ?')
        .get(parsedVisitId, patientId);
      if (!vOwned) {
        res.status(400).json({
          error: 'La consulta seleccionada no pertenece a este paciente o no existe.',
        });
        return;
      }
      visitId = parsedVisitId;
    }

    const notas = typeof body.notas === 'string' ? body.notas.trim() : '';

    // Deterministic SHA-256 request fingerprint for checkout idempotency safety:
    // replays with identical payload (including fecha & notas) return 200 BEFORE mutable state checks
    // (loyalty eligibility, inventory stock); mismatched payloads on the same key return 409 Conflict
    // without leaking another patient's ticket.
    const idempotencyFingerprint = idempotencyKey
      ? crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              patient_id: patientId,
              visit_id: visitId,
              fecha,
              notas,
              items: validatedItems.map((it) => ({
                item_tipo: it.item_tipo,
                reference_id: it.reference_id,
                descripcion: it.descripcion,
                cantidad: it.cantidad,
                precio_unitario: it.precio_unitario,
              })),
              descuento,
              uso_recompensa_lealtad: usoRecompensa,
              monto_pagado: montoPagado,
              metodo_pago: metodoPago,
              desglose_pago: desglose,
            })
          )
          .digest('hex')
      : null;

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

    // Mutable state checks run AFTER idempotent replay so retrying an already-committed
    // loyalty redemption or last-stock sale cleanly replays 200 instead of failing with 400.
    const isLoyaltyEligible =
      patient.recompensa_disponible === 1 || patient.contador_lealtad >= loyaltyThreshold;
    if (usoRecompensa && !isLoyaltyEligible) {
      res.status(400).json({
        error: `Este paciente aún no tiene disponible la recompensa de lealtad ${loyaltyThreshold}+1.`,
      });
      return;
    }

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
      const info = db
        .prepare(
          `INSERT INTO tickets (
            folio, patient_id, visit_id, fecha, subtotal, descuento,
            uso_recompensa_lealtad, total, monto_pagado, saldo_generado,
            metodo_pago, desglose_pago_json, pdf_path, created_by, idempotency_key, idempotency_fingerprint
          ) VALUES (
            @folio, @patient_id, @visit_id, @fecha, @subtotal, @descuento,
            @uso_recompensa_lealtad, @total, @monto_pagado, @saldo_generado,
            @metodo_pago, @desglose_pago_json, @pdf_path, @created_by, @idempotency_key, @idempotency_fingerprint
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
          metodo_pago: metodoPago,
          desglose_pago_json: JSON.stringify(desglose),
          pdf_path: relativePdfPath,
          created_by: req.user?.id ?? null,
          idempotency_key: idempotencyKey,
          idempotency_fingerprint: idempotencyFingerprint,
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
        insertItem.run({ ticket_id: ticketId, ...item });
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

      // Update patient debt + dynamic X+1 loyalty counter
      let nextLoyalty = patient.contador_lealtad;
      let nextReward = patient.recompensa_disponible;
      if (usoRecompensa) {
        nextLoyalty = 0;
        nextReward = 0;
      } else if (hasServiceItem && total > 0) {
        nextLoyalty = Math.min(loyaltyThreshold, patient.contador_lealtad + 1);
        if (nextLoyalty >= loyaltyThreshold) {
          nextReward = 1;
        }
      }

      const nextSaldo = round2((patient.saldo_pendiente || 0) + saldoGenerado);
      db.prepare(
        `UPDATE patients
         SET saldo_pendiente = ?, contador_lealtad = ?, recompensa_disponible = ?
         WHERE id = ?`
      ).run(nextSaldo, nextLoyalty, nextReward, patientId);

      return ticketId;
    });

    let ticketId: number;
    try {
      ticketId = createTx();
    } catch (txErr) {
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
      await generateTicketPdf({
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
 * Protects against orphaned abonos (debt_payments), restores deducted product stock,
 * reverses pending balance, adjusts loyalty, and stamps the ticket PDF with CANCELADO / ANULADO.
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

  const motivo = typeof req.body?.motivo === 'string' ? req.body.motivo.trim() : '';
  if (motivo.length < 3) {
    res.status(400).json({
      error: 'Escribe el motivo de cancelación (mínimo 3 caracteres) para registrarlo en la Bitácora.',
    });
    return;
  }

  const forceReverseAbonos = Boolean(req.body?.force_reverse_abonos);

  const db = getDb();
  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId) as
    | TicketRecord
    | undefined;
  if (!ticket) {
    res.status(404).json({ error: 'Comprobante no encontrado.' });
    return;
  }
  if (ticket.estado === 'cancelado') {
    res.status(400).json({ error: 'Este comprobante ya fue cancelado anteriormente.' });
    return;
  }

  // Check for linked debt_payments (abonos) so Corte de Caja is never left out of sync
  const linkedAbonos = db
    .prepare('SELECT id, monto, fecha FROM debt_payments WHERE ticket_id = ?')
    .all(ticketId) as { id: number; monto: number; fecha: string }[];
  const linkedAbonosTotal = round2(linkedAbonos.reduce((sum, a) => sum + Number(a.monto || 0), 0));

  if (linkedAbonos.length > 0 && !forceReverseAbonos) {
    res.status(409).json({
      error: `Este comprobante tiene ${linkedAbonos.length} abono(s) registrado(s) por $${linkedAbonosTotal.toFixed(
        2
      )} MXN. Para evitar descuadres en Corte de Caja, confirma si deseas cancelar también esos abonos vinculados.`,
      hasLinkedAbonos: true,
      linkedAbonosCount: linkedAbonos.length,
      linkedAbonosTotal,
    });
    return;
  }

  const items = db
    .prepare('SELECT * FROM ticket_items WHERE ticket_id = ?')
    .all(ticketId) as TicketItemRecord[];
  const hasServiceItem = items.some((i) => i.item_tipo === 'servicio');
  const loyaltyThreshold = Math.max(
    2,
    Math.min(20, Number(getSetting('loyalty_threshold', '6')) || 6)
  );

  const voidTx = db.transaction(() => {
    db.prepare(
      `UPDATE tickets
       SET estado = 'cancelado',
           cancelado_motivo = ?,
           cancelado_at = datetime('now', 'localtime'),
           cancelado_by = ?
       WHERE id = ?`
    ).run(motivo, req.user?.id ?? null, ticketId);

    if (linkedAbonos.length > 0) {
      db.prepare('DELETE FROM debt_payments WHERE ticket_id = ?').run(ticketId);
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

    // Reverse only the still-unpaid portion of saldo_generado (if abonos already paid part of it)
    const pat = db.prepare('SELECT * FROM patients WHERE id = ?').get(ticket.patient_id) as
      | PatientRecord
      | undefined;
    if (pat) {
      const remainingDebtFromTicket = round2(Math.max(0, (ticket.saldo_generado || 0) - linkedAbonosTotal));
      const nextSaldo = round2(Math.max(0, (pat.saldo_pendiente || 0) - remainingDebtFromTicket));
      let nextLoyalty = pat.contador_lealtad;
      let nextReward = pat.recompensa_disponible;
      if (ticket.uso_recompensa_lealtad === 1) {
        nextLoyalty = loyaltyThreshold;
        nextReward = 1;
      } else if (hasServiceItem && ticket.total > 0) {
        nextLoyalty = Math.max(0, pat.contador_lealtad - 1);
        if (nextLoyalty < loyaltyThreshold) {
          nextReward = 0;
        }
      }
      db.prepare(
        `UPDATE patients
         SET saldo_pendiente = ?, contador_lealtad = ?, recompensa_disponible = ?
         WHERE id = ?`
      ).run(nextSaldo, nextLoyalty, nextReward, pat.id);
    }
  });

  voidTx();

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
  const rawPat = db.prepare('SELECT * FROM patients WHERE id = ?').get(ticket.patient_id) as PatientRecord;
  const updatedPatient = enrichBillingPatient(db, rawPat);

  // Re-stamp the existing ticket PDF on disk with the crimson CANCELADO / ANULADO watermark
  if (ticket.pdf_path) {
    const fullPdfPath = resolveUploadPathSafe(ticket.pdf_path);
    if (fullPdfPath) {
      try {
        await generateTicketPdf({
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
      } catch (pdfErr) {
        console.warn('[billing] Could not restamp voided ticket PDF:', pdfErr);
      }
    }
  }

  logActivity({
    user: req.user,
    module: 'billing',
    action: 'ticket_void',
    entityType: 'ticket',
    entityId: ticketId,
    summary: `Anuló comprobante ${ticket.folio} (${updatedRow.patient_apellidos}, ${updatedRow.patient_nombres}, $${ticket.total.toFixed(2)}) — Motivo: ${motivo}${
      linkedAbonos.length > 0 ? ` (+${linkedAbonos.length} abono(s) revertido(s) por $${linkedAbonosTotal.toFixed(2)})` : ''
    }`,
    details: {
      folio: ticket.folio,
      total: ticket.total,
      monto_pagado: ticket.monto_pagado,
      motivo,
      reversed_abonos_count: linkedAbonos.length,
      reversed_abonos_total: linkedAbonosTotal,
    },
  });

  res.json({ ticket: hydrated, patient: updatedPatient });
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

    if (!fs.existsSync(fullPath)) {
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
      await generateTicketPdf({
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
        cancelado: ticketRow.estado === 'cancelado',
        canceladoMotivo: ticketRow.cancelado_motivo ?? null,
        canceladoAt: ticketRow.cancelado_at ?? null,
      });
      if (!ticketRow.pdf_path) {
        db.prepare('UPDATE tickets SET pdf_path = ? WHERE id = ?').run(relativePdfPath, ticketId);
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

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const payments = db
    .prepare(
      `SELECT d.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres
       FROM debt_payments d
       INNER JOIN patients p ON p.id = d.patient_id
       ${whereSql}
       ORDER BY d.fecha DESC, d.id DESC
       LIMIT 150`
    )
    .all(params) as DebtPaymentRecord[];

  res.json({ payments });
});

router.post('/debt-payments', (req, res) => {
  const db = getDb();
  const body = (req.body ?? {}) as Record<string, unknown>;

  const patientId = Number(body.patient_id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'Paciente inválido.' });
    return;
  }

  const patient = db
    .prepare('SELECT id, saldo_pendiente FROM patients WHERE id = ?')
    .get(patientId) as { id: number; saldo_pendiente: number } | undefined;
  if (!patient) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  const monto = round2(Number(body.monto));
  if (!Number.isFinite(monto) || monto <= 0) {
    res.status(400).json({ error: 'El monto del abono debe ser mayor a 0.' });
    return;
  }
  if (monto > round2(patient.saldo_pendiente) + 0.01) {
    res.status(400).json({
      error: `El abono ($${monto.toFixed(2)}) excede el saldo pendiente actual ($${patient.saldo_pendiente.toFixed(2)}).`,
    });
    return;
  }

  const metodo_pago = body.metodo_pago as SimplePaymentMethod;
  if (!VALID_SIMPLE_METHODS.has(metodo_pago)) {
    res.status(400).json({ error: 'El método de pago debe ser efectivo, tarjeta o transferencia.' });
    return;
  }

  const fecha =
    typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
      ? body.fecha.trim()
      : getLocalTodayIso();
  const nota = toNullableText(body.nota);
  let ticketId: number | null = null;
  if (body.ticket_id !== null && body.ticket_id !== undefined && body.ticket_id !== '') {
    const parsedTicketId = Number(body.ticket_id);
    if (!Number.isInteger(parsedTicketId) || parsedTicketId <= 0) {
      res.status(400).json({ error: 'El comprobante seleccionado no es válido.' });
      return;
    }
    const tkOwned = db
      .prepare('SELECT id FROM tickets WHERE id = ? AND patient_id = ?')
      .get(parsedTicketId, patientId);
    if (!tkOwned) {
      res.status(400).json({
        error: 'El comprobante seleccionado no pertenece a este paciente o no existe.',
      });
      return;
    }
    ticketId = parsedTicketId;
  }

  const payTx = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO debt_payments (patient_id, ticket_id, fecha, monto, metodo_pago, nota)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(patientId, ticketId, fecha, monto, metodo_pago, nota);

    const nextSaldo = round2(Math.max(0, patient.saldo_pendiente - monto));
    db.prepare('UPDATE patients SET saldo_pendiente = ? WHERE id = ?').run(nextSaldo, patientId);

    return { paymentId: Number(info.lastInsertRowid), nextSaldo };
  });

  const { paymentId, nextSaldo } = payTx();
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

// ============================================================================
// CLINIC EXPENSES (GASTOS)
// ============================================================================

router.get('/expenses', (req, res) => {
  const db = getDb();
  const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : '';
  const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : '';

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
  const expenses = db
    .prepare(`SELECT * FROM expenses ${whereSql} ORDER BY fecha DESC, id DESC LIMIT 200`)
    .all(params) as ExpenseRecord[];

  res.json({ expenses });
});

router.post('/expenses', (req, res) => {
  const db = getDb();
  const body = (req.body ?? {}) as Record<string, unknown>;

  const categoria = typeof body.categoria === 'string' ? body.categoria.trim() : '';
  const descripcion = typeof body.descripcion === 'string' ? body.descripcion.trim() : '';
  const monto = round2(Number(body.monto));
  const metodo_pago = body.metodo_pago as SimplePaymentMethod;

  if (!categoria) {
    res.status(400).json({ error: 'Selecciona o escribe la categoría del gasto.' });
    return;
  }
  if (!descripcion) {
    res.status(400).json({ error: 'Escribe una descripción del gasto.' });
    return;
  }
  if (!Number.isFinite(monto) || monto <= 0) {
    res.status(400).json({ error: 'El monto del gasto debe ser mayor a 0.' });
    return;
  }
  if (!VALID_SIMPLE_METHODS.has(metodo_pago)) {
    res.status(400).json({ error: 'El método de pago debe ser efectivo, tarjeta o transferencia.' });
    return;
  }

  const fecha =
    typeof body.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha.trim())
      ? body.fecha.trim()
      : getLocalTodayIso();

  const info = db
    .prepare(
      'INSERT INTO expenses (fecha, categoria, descripcion, monto, metodo_pago) VALUES (?, ?, ?, ?, ?)'
    )
    .run(fecha, categoria, descripcion, monto, metodo_pago);

  const expense = db
    .prepare('SELECT * FROM expenses WHERE id = ?')
    .get(info.lastInsertRowid) as ExpenseRecord;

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

  const ticketTotals = { efectivo: 0, tarjeta: 0, transferencia: 0, total: 0, saldo_generado: 0 };
  for (const t of activeTicketRows) {
    const b = parseBreakdown(t.desglose_pago_json, t.metodo_pago, t.monto_pagado);
    ticketTotals.efectivo = round2(ticketTotals.efectivo + b.efectivo);
    ticketTotals.tarjeta = round2(ticketTotals.tarjeta + b.tarjeta);
    ticketTotals.transferencia = round2(ticketTotals.transferencia + b.transferencia);
    ticketTotals.total = round2(ticketTotals.total + t.monto_pagado);
    ticketTotals.saldo_generado = round2(ticketTotals.saldo_generado + t.saldo_generado);
  }

  const debtRows = db
    .prepare(
      `SELECT d.*, p.apellidos AS patient_apellidos, p.nombres AS patient_nombres
       FROM debt_payments d
       INNER JOIN patients p ON p.id = d.patient_id
       WHERE d.fecha >= ? AND d.fecha <= ?
       ORDER BY d.fecha DESC, d.id DESC`
    )
    .all(from, to) as DebtPaymentRecord[];

  const debtTotals = { efectivo: 0, tarjeta: 0, transferencia: 0, total: 0 };
  for (const d of debtRows) {
    debtTotals[d.metodo_pago] = round2(debtTotals[d.metodo_pago] + d.monto);
    debtTotals.total = round2(debtTotals.total + d.monto);
  }

  const expenseRows = db
    .prepare('SELECT * FROM expenses WHERE fecha >= ? AND fecha <= ? ORDER BY fecha DESC, id DESC')
    .all(from, to) as ExpenseRecord[];

  const expenseTotals = { efectivo: 0, tarjeta: 0, transferencia: 0, total: 0 };
  const expByCat = new Map<string, number>();
  for (const e of expenseRows) {
    expenseTotals[e.metodo_pago] = round2(expenseTotals[e.metodo_pago] + e.monto);
    expenseTotals.total = round2(expenseTotals.total + e.monto);
    expByCat.set(e.categoria, round2((expByCat.get(e.categoria) ?? 0) + e.monto));
  }

  const ingresosTotales = {
    efectivo: round2(ticketTotals.efectivo + debtTotals.efectivo),
    tarjeta: round2(ticketTotals.tarjeta + debtTotals.tarjeta),
    transferencia: round2(ticketTotals.transferencia + debtTotals.transferencia),
    total: round2(ticketTotals.total + debtTotals.total),
  };

  const balanceNeto = {
    efectivo: round2(ingresosTotales.efectivo - expenseTotals.efectivo),
    tarjeta: round2(ingresosTotales.tarjeta - expenseTotals.tarjeta),
    transferencia: round2(ingresosTotales.transferencia - expenseTotals.transferencia),
    total: round2(ingresosTotales.total - expenseTotals.total),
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
    expenses_count: expenseRows.length,
    ingresos_tickets: ticketTotals,
    ingresos_abonos: debtTotals,
    ingresos_totales: ingresosTotales,
    gastos: expenseTotals,
    balance_neto: balanceNeto,
    adeudos_pendientes_totales: round2(pendingRow.total_debt ?? 0),
    gastos_por_categoria: Array.from(expByCat.entries())
      .map(([categoria, total]) => ({ categoria, total }))
      .sort((a, b) => b.total - a.total),
  };

  return {
    summary,
    tickets: allTicketRows.map(hydrateTicket),
    debtPayments: debtRows,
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
      'Ingresos por cobros (activos)',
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
