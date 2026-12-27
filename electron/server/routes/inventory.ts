import { Router } from 'express';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import { getDb, normalizeSpanish } from '../db';
import type {
  InventoryItemRecord,
  InventoryItemType,
  InventoryMovementRecord,
  InventoryMovementType,
} from '../types';

const router = Router();
router.use(requireAuth);

function requireAdmin(
  req: Parameters<typeof requireAuth>[0],
  res: Parameters<typeof requireAuth>[1]
): boolean {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede agregar, editar o ajustar el inventario y sus precios.',
    });
    return false;
  }
  return true;
}

const VALID_ITEM_TYPES = new Set<InventoryItemType>(['producto_venta', 'insumo_clinico']);
const VALID_ADJUST_TYPES = new Set<InventoryMovementType>(['entrada', 'salida', 'ajuste']);

function toNullableText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toNonNegativeNumber(value: unknown, fallback = 0): number | null {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Number(parsed.toFixed(2));
}

function toNonNegativeInt(value: unknown, fallback = 0): number | null {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) return null;
  return parsed;
}

function getLocalDateOffsetIso(offsetDays: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * GET /api/inventory
 * Lists inventory items with alert & type filtering plus clinic inventory KPIs.
 */
router.get('/', (req, res) => {
  const db = getDb();
  const tipo = typeof req.query.tipo === 'string' ? req.query.tipo : 'all';
  const alert = typeof req.query.alert === 'string' ? req.query.alert : 'all';
  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const includeInactive = req.query.include_inactive === '1';

  const todayIso = getLocalDateOffsetIso(0);
  const soonIso = getLocalDateOffsetIso(30);

  const clauses: string[] = [];
  const params: Record<string, unknown> = { todayIso, soonIso };

  if (!includeInactive) {
    clauses.push('activo = 1');
  }

  if (tipo !== 'all' && VALID_ITEM_TYPES.has(tipo as InventoryItemType)) {
    params.tipo = tipo;
    clauses.push('tipo = @tipo');
  }

const LOW_STOCK_SQL =
  '(stock_actual = 0 OR (stock_minimo > 0 AND stock_actual <= MAX(1, CAST(ROUND(stock_minimo * 0.05) AS INTEGER))))';

  if (alert === 'low_stock') {
    clauses.push(LOW_STOCK_SQL);
  } else if (alert === 'expiring') {
    clauses.push("fecha_caducidad IS NOT NULL AND fecha_caducidad <> '' AND fecha_caducidad <= @soonIso");
  }

  if (rawQuery) {
    params.qLike = `%${normalizeSpanish(rawQuery)}%`;
    clauses.push(`(
      normalize_es(nombre) LIKE @qLike
      OR normalize_es(COALESCE(categoria, '')) LIKE @qLike
    )`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const items = db
    .prepare(
      `SELECT *
       FROM inventory_items
       ${whereSql}
       ORDER BY
         CASE WHEN ${LOW_STOCK_SQL} THEN 0 ELSE 1 END ASC,
         normalize_es(nombre) ASC,
         id ASC`
    )
    .all(params) as InventoryItemRecord[];

  const summaryRow = db
    .prepare(
      `SELECT
        COUNT(*) AS total_active,
        SUM(CASE WHEN tipo = 'producto_venta' THEN 1 ELSE 0 END) AS productos_venta,
        SUM(CASE WHEN tipo = 'insumo_clinico' THEN 1 ELSE 0 END) AS insumos_clinicos,
        SUM(CASE WHEN ${LOW_STOCK_SQL} THEN 1 ELSE 0 END) AS low_stock,
        SUM(CASE WHEN stock_actual = 0 THEN 1 ELSE 0 END) AS out_of_stock,
        SUM(CASE WHEN fecha_caducidad IS NOT NULL AND fecha_caducidad <> '' AND fecha_caducidad <= @soonIso AND fecha_caducidad >= @todayIso THEN 1 ELSE 0 END) AS expiring_soon,
        SUM(CASE WHEN fecha_caducidad IS NOT NULL AND fecha_caducidad <> '' AND fecha_caducidad < @todayIso THEN 1 ELSE 0 END) AS expired,
        SUM(stock_actual * costo_unitario) AS inventory_value_cost,
        SUM(CASE WHEN tipo = 'producto_venta' THEN stock_actual * precio_venta ELSE 0 END) AS inventory_value_retail
       FROM inventory_items
       WHERE activo = 1`
    )
    .get({ todayIso, soonIso }) as Record<string, number | null>;

  res.json({
    items,
    today: todayIso,
    soonCutoff: soonIso,
    summary: {
      total_active: summaryRow.total_active ?? 0,
      productos_venta: summaryRow.productos_venta ?? 0,
      insumos_clinicos: summaryRow.insumos_clinicos ?? 0,
      low_stock: summaryRow.low_stock ?? 0,
      out_of_stock: summaryRow.out_of_stock ?? 0,
      expiring_soon: summaryRow.expiring_soon ?? 0,
      expired: summaryRow.expired ?? 0,
      inventory_value_cost: Number((summaryRow.inventory_value_cost ?? 0).toFixed(2)),
      inventory_value_retail: Number((summaryRow.inventory_value_retail ?? 0).toFixed(2)),
    },
  });
});

/**
 * GET /api/inventory/movements
 * Returns recent inventory stock movements audit trail.
 */
router.get('/movements', (req, res) => {
  const db = getDb();
  const itemIdRaw = typeof req.query.item_id === 'string' ? Number(req.query.item_id) : NaN;
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 40;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.round(limitRaw)) : 40;

  const hasItemFilter = Number.isInteger(itemIdRaw) && itemIdRaw > 0;
  const movements = db
    .prepare(
      `SELECT m.*, i.nombre AS item_nombre, u.nombre_completo AS created_by_name
       FROM inventory_movements m
       INNER JOIN inventory_items i ON i.id = m.item_id
       LEFT JOIN users u ON u.id = m.created_by
       ${hasItemFilter ? 'WHERE m.item_id = ?' : ''}
       ORDER BY m.id DESC
       LIMIT ?`
    )
    .all(...(hasItemFilter ? [itemIdRaw, limit] : [limit])) as InventoryMovementRecord[];

  res.json({ movements });
});

/**
 * POST /api/inventory
 * Creates a new product for sale or clinical supply item.
 */
router.post('/', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const db = getDb();
  const body = (req.body ?? {}) as Record<string, unknown>;

  const nombre = typeof body.nombre === 'string' ? body.nombre.trim() : '';
  if (!nombre) {
    res.status(400).json({ error: 'El nombre del producto o insumo es obligatorio.' });
    return;
  }

  const tipo = body.tipo as InventoryItemType;
  if (!VALID_ITEM_TYPES.has(tipo)) {
    res.status(400).json({ error: 'El tipo debe ser "producto_venta" o "insumo_clinico".' });
    return;
  }

  const precio_venta = toNonNegativeNumber(body.precio_venta, 0);
  if (precio_venta === null) {
    res.status(400).json({ error: 'El precio de venta no es válido.' });
    return;
  }

  const costo_unitario = toNonNegativeNumber(body.costo_unitario, 0);
  if (costo_unitario === null) {
    res.status(400).json({ error: 'El costo unitario no es válido.' });
    return;
  }

  const stock_actual = toNonNegativeInt(body.stock_actual, 0);
  if (stock_actual === null) {
    res.status(400).json({ error: 'El stock inicial debe ser un entero mayor o igual a 0.' });
    return;
  }

  const stock_minimo = toNonNegativeInt(body.stock_minimo, 999);
  if (stock_minimo === null) {
    res.status(400).json({ error: 'El stock de referencia debe ser un entero mayor o igual a 0.' });
    return;
  }

  const rawExp = typeof body.fecha_caducidad === 'string' ? body.fecha_caducidad.trim() : '';
  const fecha_caducidad = /^\d{4}-\d{2}-\d{2}$/.test(rawExp) ? rawExp : null;
  const categoria = toNullableText(body.categoria);

  const createTx = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO inventory_items (
          nombre, tipo, categoria, precio_venta, costo_unitario,
          stock_actual, stock_minimo, fecha_caducidad, activo
        ) VALUES (
          @nombre, @tipo, @categoria, @precio_venta, @costo_unitario,
          @stock_actual, @stock_minimo, @fecha_caducidad, 1
        )`
      )
      .run({
        nombre,
        tipo,
        categoria,
        precio_venta,
        costo_unitario,
        stock_actual,
        stock_minimo,
        fecha_caducidad,
      });

    const newId = Number(info.lastInsertRowid);
    if (stock_actual > 0) {
      db.prepare(
        `INSERT INTO inventory_movements (item_id, tipo_movimiento, cantidad, stock_resultante, motivo, created_by)
         VALUES (?, 'entrada', ?, ?, ?, ?)`
      ).run(newId, stock_actual, stock_actual, 'Inventario inicial', req.user?.id ?? null);
    }
    return newId;
  });

  const id = createTx();
  const item = db
    .prepare('SELECT * FROM inventory_items WHERE id = ?')
    .get(id) as InventoryItemRecord;

  logActivity({
    user: req.user,
    module: 'inventory',
    action: 'create',
    entityType: 'inventory_item',
    entityId: id,
    summary: `Agregó artículo al inventario: ${item.nombre} (Stock: ${item.stock_actual}, Ref: ${item.stock_minimo}, Venta: $${item.precio_venta.toFixed(2)})`,
    details: { tipo: item.tipo, stock_actual: item.stock_actual, stock_minimo: item.stock_minimo, precio_venta: item.precio_venta },
  });

  res.status(201).json({ item });
});

/**
 * PUT /api/inventory/:id
 * Updates an inventory item's metadata (and logs an adjustment if stock changed directly).
 */
router.put('/:id', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de artículo inválido.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM inventory_items WHERE id = ?')
    .get(id) as InventoryItemRecord | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró el artículo en inventario.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const nombre = typeof body.nombre === 'string' ? body.nombre.trim() : existing.nombre;
  if (!nombre) {
    res.status(400).json({ error: 'El nombre del artículo es obligatorio.' });
    return;
  }

  const tipo = (body.tipo as InventoryItemType) || existing.tipo;
  if (!VALID_ITEM_TYPES.has(tipo)) {
    res.status(400).json({ error: 'Tipo de artículo inválido.' });
    return;
  }

  const precio_venta = toNonNegativeNumber(body.precio_venta, existing.precio_venta);
  const costo_unitario = toNonNegativeNumber(body.costo_unitario, existing.costo_unitario);
  const stock_actual = toNonNegativeInt(body.stock_actual, existing.stock_actual);
  const stock_minimo = toNonNegativeInt(body.stock_minimo, existing.stock_minimo);
  if (
    precio_venta === null ||
    costo_unitario === null ||
    stock_actual === null ||
    stock_minimo === null
  ) {
    res.status(400).json({ error: 'Revisa que precios y existencias sean números válidos no negativos.' });
    return;
  }

  const rawExp =
    typeof body.fecha_caducidad === 'string' ? body.fecha_caducidad.trim() : existing.fecha_caducidad ?? '';
  const fecha_caducidad = /^\d{4}-\d{2}-\d{2}$/.test(rawExp) ? rawExp : null;
  const categoria =
    body.categoria !== undefined ? toNullableText(body.categoria) : existing.categoria;
  const activo =
    body.activo === undefined
      ? existing.activo
      : body.activo === true || body.activo === 1
        ? 1
        : 0;

  const updateTx = db.transaction(() => {
    db.prepare(
      `UPDATE inventory_items SET
        nombre = @nombre,
        tipo = @tipo,
        categoria = @categoria,
        precio_venta = @precio_venta,
        costo_unitario = @costo_unitario,
        stock_actual = @stock_actual,
        stock_minimo = @stock_minimo,
        fecha_caducidad = @fecha_caducidad,
        activo = @activo
       WHERE id = @id`
    ).run({
      id,
      nombre,
      tipo,
      categoria,
      precio_venta,
      costo_unitario,
      stock_actual,
      stock_minimo,
      fecha_caducidad,
      activo,
    });

    if (stock_actual !== existing.stock_actual) {
      const diff = stock_actual - existing.stock_actual;
      db.prepare(
        `INSERT INTO inventory_movements (item_id, tipo_movimiento, cantidad, stock_resultante, motivo, created_by)
         VALUES (?, 'ajuste', ?, ?, ?, ?)`
      ).run(id, diff, stock_actual, 'Ajuste manual desde edición', req.user?.id ?? null);
    }
  });
  updateTx();

  const updated = db
    .prepare('SELECT * FROM inventory_items WHERE id = ?')
    .get(id) as InventoryItemRecord;

  logActivity({
    user: req.user,
    module: 'inventory',
    action: 'update',
    entityType: 'inventory_item',
    entityId: id,
    summary: `Editó inventario "${updated.nombre}" (Stock: ${existing.stock_actual} -> ${updated.stock_actual}, Venta: $${existing.precio_venta.toFixed(2)} -> $${updated.precio_venta.toFixed(2)})`,
    details: { prev_stock: existing.stock_actual, next_stock: updated.stock_actual, prev_price: existing.precio_venta, next_price: updated.precio_venta },
  });

  res.json({ item: updated });
});

/**
 * POST /api/inventory/:id/adjust
 * Fast stock entry (+), clinical usage / exit (-), or direct count adjustment.
 */
router.post('/:id/adjust', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de artículo inválido.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const tipo_movimiento = body.tipo_movimiento as InventoryMovementType;
  if (!VALID_ADJUST_TYPES.has(tipo_movimiento)) {
    res.status(400).json({ error: 'El movimiento debe ser entrada, salida o ajuste.' });
    return;
  }

  const cantidad = toNonNegativeInt(body.cantidad, -1);
  if (cantidad === null || (tipo_movimiento !== 'ajuste' && cantidad <= 0)) {
    res.status(400).json({ error: 'Indica una cantidad entera válida.' });
    return;
  }

  const operationId =
    typeof body.operation_id === 'string' && body.operation_id.trim()
      ? body.operation_id.trim().slice(0, 128)
      : null;

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM inventory_items WHERE id = ?')
    .get(id) as InventoryItemRecord | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró el artículo en inventario.' });
    return;
  }

  const motivo =
    toNullableText(body.motivo) ??
    (tipo_movimiento === 'entrada'
      ? 'Compra / reabastecimiento'
      : tipo_movimiento === 'salida'
        ? 'Uso en clínica / salida'
        : 'Ajuste de inventario físico');

  interface AdjustHttpErr extends Error {
    statusCode: number;
  }
  const makeAdjustErr = (statusCode: number, message: string): AdjustHttpErr => {
    const err = new Error(message) as AdjustHttpErr;
    err.statusCode = statusCode;
    return err;
  };

  const adjustTx = db.transaction(() => {
    // v1.6.17 #6: Atomic idempotency check by operation_id inside transaction
    if (operationId) {
      const existingMov = db
        .prepare('SELECT * FROM inventory_movements WHERE operation_id = ? LIMIT 1')
        .get(operationId) as Record<string, unknown> | undefined;
      if (existingMov) {
        if (Number(existingMov.item_id) !== id) {
          throw makeAdjustErr(
            409,
            'El operation_id de este movimiento ya fue utilizado en otro artículo de inventario.'
          );
        }
        return { replay: true, movement: existingMov, signedDelta: Number(existingMov.cantidad) };
      }
    }

    const freshItem = db
      .prepare('SELECT * FROM inventory_items WHERE id = ?')
      .get(id) as InventoryItemRecord | undefined;
    if (!freshItem) {
      throw makeAdjustErr(404, 'No se encontró el artículo en inventario.');
    }

    let nextStock = freshItem.stock_actual;
    let signedDelta = cantidad;
    if (tipo_movimiento === 'entrada') {
      nextStock = freshItem.stock_actual + cantidad;
      signedDelta = cantidad;
    } else if (tipo_movimiento === 'salida') {
      if (cantidad > freshItem.stock_actual) {
        throw makeAdjustErr(
          400,
          `No hay existencias suficientes (stock actual: ${freshItem.stock_actual}).`
        );
      }
      nextStock = freshItem.stock_actual - cantidad;
      signedDelta = -cantidad;
    } else {
      // ajuste sets exact stock count
      nextStock = cantidad;
      signedDelta = nextStock - freshItem.stock_actual;
    }

    db.prepare('UPDATE inventory_items SET stock_actual = ? WHERE id = ?').run(nextStock, id);
    const movInfo = db
      .prepare(
        `INSERT INTO inventory_movements (item_id, tipo_movimiento, cantidad, stock_resultante, motivo, created_by, operation_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, tipo_movimiento, signedDelta, nextStock, motivo, req.user?.id ?? null, operationId);
    const movement = db
      .prepare('SELECT * FROM inventory_movements WHERE id = ?')
      .get(movInfo.lastInsertRowid) as Record<string, unknown>;
    return { replay: false, movement, signedDelta };
  });

  let txResult: { replay: boolean; movement: Record<string, unknown>; signedDelta: number };
  try {
    txResult = adjustTx();
  } catch (err) {
    const typed = err as AdjustHttpErr;
    if (typed?.statusCode) {
      res.status(typed.statusCode).json({ error: typed.message });
      return;
    }
    throw err;
  }

  const updated = db
    .prepare('SELECT * FROM inventory_items WHERE id = ?')
    .get(id) as InventoryItemRecord;

  if (!txResult.replay) {
    logActivity({
      user: req.user,
      module: 'inventory',
      action: 'stock_adjust',
      entityType: 'inventory_item',
      entityId: id,
      summary: `Movimiento de stock (${tipo_movimiento}) en "${updated.nombre}": ${txResult.signedDelta >= 0 ? '+' : ''}${txResult.signedDelta} (Stock final: ${updated.stock_actual}) — ${motivo}`,
      details: {
        tipo_movimiento,
        delta: txResult.signedDelta,
        stock_resultante: updated.stock_actual,
        motivo,
      },
    });
  }

  res.status(200).json({
    item: updated,
    movement: txResult.movement,
    ...(txResult.replay ? { idempotent_replay: true } : {}),
  });
});

/**
 * DELETE /api/inventory/:id
 * Podóloga-only: deletes an inventory item.
 */
router.delete('/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga titular puede eliminar artículos del inventario.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de artículo inválido.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT nombre FROM inventory_items WHERE id = ?').get(id) as
    | { nombre: string }
    | undefined;
  const result = db.prepare('DELETE FROM inventory_items WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'No se encontró el artículo en inventario.' });
    return;
  }

  logActivity({
    user: req.user,
    module: 'inventory',
    action: 'delete',
    entityType: 'inventory_item',
    entityId: id,
    summary: `Eliminó artículo del inventario: ${existing?.nombre ?? `#${id}`}`,
  });

  res.json({ ok: true });
});

export default router;
