import { Router } from 'express';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import { getDb } from '../db';

const router = Router();
router.use(requireAuth);

export type OrthoticStatus = 'molde' | 'laboratorio' | 'lista' | 'entregada';
const VALID_STATUSES = new Set<OrthoticStatus>(['molde', 'laboratorio', 'lista', 'entregada']);

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

interface OrthoticOrderRow {
  id: number;
  patient_id: number;
  visit_id: number | null;
  tipo: string;
  talla: string | null;
  material_notas: string | null;
  fecha_orden: string;
  fecha_entrega_estimada: string | null;
  estado: OrthoticStatus;
  costo: number | null;
  notas: string | null;
  created_by: number | null;
  created_by_name?: string | null;
  created_at: string;
  updated_at: string;
}

router.get('/patient/:patientId', (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'Identificador de paciente inválido.' });
    return;
  }

  const db = getDb();
  const orders = db
    .prepare(
      `SELECT o.*, u.nombre_completo AS created_by_name
       FROM orthotic_orders o
       LEFT JOIN users u ON u.id = o.created_by
       WHERE o.patient_id = ?
       ORDER BY o.fecha_orden DESC, o.id DESC`
    )
    .all(patientId) as OrthoticOrderRow[];

  res.json({ orders });
});

router.post('/', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patientId = Number(body.patient_id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: 'Paciente inválido para crear orden de plantillas/órtesis.' });
    return;
  }

  const db = getDb();
  const patient = db
    .prepare('SELECT id, apellidos, nombres FROM patients WHERE id = ?')
    .get(patientId) as { id: number; apellidos: string; nombres: string } | undefined;
  if (!patient) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  const tipo = typeof body.tipo === 'string' && body.tipo.trim() ? body.tipo.trim() : 'Plantillas personalizadas';
  const talla = typeof body.talla === 'string' && body.talla.trim() ? body.talla.trim() : null;
  const material_notas =
    typeof body.material_notas === 'string' && body.material_notas.trim()
      ? body.material_notas.trim()
      : null;
  const fecha_orden =
    typeof body.fecha_orden === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha_orden.trim())
      ? body.fecha_orden.trim()
      : getLocalTodayIso();
  const fecha_entrega_estimada =
    typeof body.fecha_entrega_estimada === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(body.fecha_entrega_estimada.trim())
      ? body.fecha_entrega_estimada.trim()
      : null;
  const estado: OrthoticStatus = VALID_STATUSES.has(body.estado as OrthoticStatus)
    ? (body.estado as OrthoticStatus)
    : 'molde';
  const costoNum = body.costo !== undefined && body.costo !== null && body.costo !== '' ? Number(body.costo) : null;
  const costo = costoNum !== null && Number.isFinite(costoNum) && costoNum >= 0 ? costoNum : null;
  const notas = typeof body.notas === 'string' && body.notas.trim() ? body.notas.trim() : null;

  let visitId: number | null = null;
  if (body.visit_id !== undefined && body.visit_id !== null && body.visit_id !== '') {
    const parsedVid = Number(body.visit_id);
    if (!Number.isInteger(parsedVid) || parsedVid <= 0) {
      res.status(400).json({ error: 'Identificador de consulta inválido.' });
      return;
    }
    const vOwned = db
      .prepare('SELECT id FROM visits WHERE id = ? AND patient_id = ?')
      .get(parsedVid, patientId);
    if (!vOwned) {
      res.status(400).json({ error: 'La consulta seleccionada no pertenece a este paciente.' });
      return;
    }
    visitId = parsedVid;
  }

  const info = db
    .prepare(
      `INSERT INTO orthotic_orders (
         patient_id, visit_id, tipo, talla, material_notas, fecha_orden, fecha_entrega_estimada,
         estado, costo, notas, created_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      patientId,
      visitId,
      tipo,
      talla,
      material_notas,
      fecha_orden,
      fecha_entrega_estimada,
      estado,
      costo,
      notas,
      req.user?.id ?? null
    );

  const created = db
    .prepare(
      `SELECT o.*, u.nombre_completo AS created_by_name
       FROM orthotic_orders o
       LEFT JOIN users u ON u.id = o.created_by
       WHERE o.id = ?`
    )
    .get(info.lastInsertRowid) as OrthoticOrderRow;

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'orthotic_create',
    entityType: 'orthotic_order',
    entityId: created.id,
    summary: `Registró orden de ${tipo} (${estado}) para ${patient.apellidos}, ${patient.nombres}`,
  });

  res.status(201).json({ order: created });
});

router.put('/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede editar órdenes de plantillas/órtesis.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de orden inválido.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM orthotic_orders WHERE id = ?')
    .get(id) as OrthoticOrderRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'No se encontró la orden de plantillas/órtesis.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const tipo = typeof body.tipo === 'string' && body.tipo.trim() ? body.tipo.trim() : existing.tipo;
  const talla =
    body.talla !== undefined
      ? typeof body.talla === 'string' && body.talla.trim()
        ? body.talla.trim()
        : null
      : existing.talla;
  const material_notas =
    body.material_notas !== undefined
      ? typeof body.material_notas === 'string' && body.material_notas.trim()
        ? body.material_notas.trim()
        : null
      : existing.material_notas;
  const fecha_entrega_estimada =
    body.fecha_entrega_estimada !== undefined
      ? typeof body.fecha_entrega_estimada === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(body.fecha_entrega_estimada.trim())
        ? body.fecha_entrega_estimada.trim()
        : null
      : existing.fecha_entrega_estimada;
  const estado: OrthoticStatus = VALID_STATUSES.has(body.estado as OrthoticStatus)
    ? (body.estado as OrthoticStatus)
    : existing.estado;
  const costo =
    body.costo !== undefined
      ? body.costo === null || body.costo === ''
        ? null
        : Number.isFinite(Number(body.costo)) && Number(body.costo) >= 0
          ? Number(body.costo)
          : existing.costo
      : existing.costo;
  const notas =
    body.notas !== undefined
      ? typeof body.notas === 'string' && body.notas.trim()
        ? body.notas.trim()
        : null
      : existing.notas;

  let nextVisitId: number | null = existing.visit_id;
  if (body.visit_id !== undefined) {
    if (body.visit_id === null || body.visit_id === '') {
      nextVisitId = null;
    } else {
      const parsedVid = Number(body.visit_id);
      if (!Number.isInteger(parsedVid) || parsedVid <= 0) {
        res.status(400).json({ error: 'Identificador de consulta inválido.' });
        return;
      }
      const vOwned = db
        .prepare('SELECT id FROM visits WHERE id = ? AND patient_id = ?')
        .get(parsedVid, existing.patient_id);
      if (!vOwned) {
        res.status(400).json({ error: 'La consulta seleccionada no pertenece a este paciente.' });
        return;
      }
      nextVisitId = parsedVid;
    }
  }

  db.prepare(
    `UPDATE orthotic_orders
     SET visit_id = ?, tipo = ?, talla = ?, material_notas = ?, fecha_entrega_estimada = ?,
         estado = ?, costo = ?, notas = ?, updated_at = datetime('now', 'localtime')
     WHERE id = ?`
  ).run(nextVisitId, tipo, talla, material_notas, fecha_entrega_estimada, estado, costo, notas, id);

  const updated = db
    .prepare(
      `SELECT o.*, u.nombre_completo AS created_by_name
       FROM orthotic_orders o
       LEFT JOIN users u ON u.id = o.created_by
       WHERE o.id = ?`
    )
    .get(id) as OrthoticOrderRow;

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'orthotic_update',
    entityType: 'orthotic_order',
    entityId: id,
    summary: `Actualizó orden de ${updated.tipo} #${id} → ${updated.estado}`,
  });

  res.json({ order: updated });
});

router.delete('/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede eliminar órdenes de plantillas/órtesis.',
    });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador inválido.' });
    return;
  }

  const db = getDb();
  const result = db.prepare('DELETE FROM orthotic_orders WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Orden no encontrada.' });
    return;
  }

  logActivity({
    user: req.user,
    module: 'visits',
    action: 'orthotic_delete',
    entityType: 'orthotic_order',
    entityId: id,
    summary: `Eliminó orden de plantillas/órtesis #${id}`,
  });

  res.json({ ok: true });
});

export default router;
