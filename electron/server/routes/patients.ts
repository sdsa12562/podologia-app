import { Router } from 'express';
import { requireAuth } from '../auth';
import { getDb, normalizeSpanish } from '../db';
import type { PatientRecord } from '../types';

const router = Router();
router.use(requireAuth);

type PatientFilter =
  | 'all'
  | 'diabetes'
  | 'allergies'
  | 'recurrent'
  | 'vip'
  | 'debt'
  | 'out_of_scope';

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
  alergias_medicamentos: string | null;
  operaciones: string | null;
  fracturas: string | null;
  otros_padecimientos: string | null;
  fuera_de_competencia: number;
  alerta_clinica_nota: string | null;
  es_recurrente: number;
  frecuencia_dias: number;
  es_vip: number;
  precio_congelado_vip: number | null;
  saldo_pendiente: number;
}

function parseAndValidatePatient(
  body: Record<string, unknown>
): { data?: ParsedPatientInput; error?: string } {
  const apellidos = typeof body.apellidos === 'string' ? body.apellidos.trim() : '';
  const nombres = typeof body.nombres === 'string' ? body.nombres.trim() : '';

  if (!apellidos) {
    return { error: 'Los apellidos del paciente son obligatorios.' };
  }
  if (!nombres) {
    return { error: 'El nombre o nombres del paciente son obligatorios.' };
  }

  const fecha_registro =
    typeof body.fecha_registro === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fecha_registro.trim())
      ? body.fecha_registro.trim()
      : getLocalTodayIso();

  const edad = toNullableNumber(body.edad);
  if (edad !== null && (!Number.isInteger(edad) || edad < 0 || edad > 125)) {
    return { error: 'La edad debe ser un número entero entre 0 y 125 años.' };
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
      ocupacion: toNullableText(body.ocupacion),
      peso_kg,
      estatura_cm,
      numero_calzado: toNullableText(body.numero_calzado),
      responsable_nombre: toNullableText(body.responsable_nombre),
      responsable_telefono: toNullableText(body.responsable_telefono),
      responsable_parentesco: toNullableText(body.responsable_parentesco),
      tiene_diabetes,
      diabetes_detalle: tiene_diabetes ? toNullableText(body.diabetes_detalle) : null,
      tiene_hipertension: toBooleanInt(body.tiene_hipertension),
      alergias_medicamentos: toNullableText(body.alergias_medicamentos),
      operaciones: toNullableText(body.operaciones),
      fracturas: toNullableText(body.fracturas),
      otros_padecimientos: toNullableText(body.otros_padecimientos),
      fuera_de_competencia: toBooleanInt(body.fuera_de_competencia),
      alerta_clinica_nota: toNullableText(body.alerta_clinica_nota),
      es_recurrente: toBooleanInt(body.es_recurrente),
      frecuencia_dias,
      es_vip,
      precio_congelado_vip: es_vip ? precio_congelado_vip : null,
      saldo_pendiente,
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

  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const filter = (typeof req.query.filter === 'string' ? req.query.filter : 'all') as PatientFilter;
  const letter = typeof req.query.letter === 'string' ? normalizeSpanish(req.query.letter).slice(0, 1) : '';

  const whereClauses: string[] = [];
  const params: Record<string, unknown> = {};

  if (rawQuery.length > 0) {
    const normalized = normalizeSpanish(rawQuery);
    const digitsOnly = rawQuery.replace(/\D/g, '');
    params.qLike = `%${normalized}%`;

    if (digitsOnly.length >= 2) {
      params.phoneLike = `%${digitsOnly}%`;
      whereClauses.push(`(
        normalize_es(apellidos) LIKE @qLike
        OR normalize_es(nombres) LIKE @qLike
        OR normalize_es(apellidos || ' ' || nombres) LIKE @qLike
        OR normalize_es(nombres || ' ' || apellidos) LIKE @qLike
        OR REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(telefono, ''), ' ', ''), '-', ''), '(', ''), ')', '') LIKE @phoneLike
      )`);
    } else {
      whereClauses.push(`(
        normalize_es(apellidos) LIKE @qLike
        OR normalize_es(nombres) LIKE @qLike
        OR normalize_es(apellidos || ' ' || nombres) LIKE @qLike
        OR normalize_es(nombres || ' ' || apellidos) LIKE @qLike
        OR COALESCE(telefono, '') LIKE @qLike
      )`);
    }
  }

  if (letter && /^[a-z]$/.test(letter)) {
    params.letterLike = `${letter}%`;
    whereClauses.push('normalize_es(apellidos) LIKE @letterLike');
  }

  switch (filter) {
    case 'diabetes':
      whereClauses.push('tiene_diabetes = 1');
      break;
    case 'allergies':
      whereClauses.push("alergias_medicamentos IS NOT NULL AND TRIM(alergias_medicamentos) <> ''");
      break;
    case 'recurrent':
      whereClauses.push('es_recurrente = 1');
      break;
    case 'vip':
      whereClauses.push('es_vip = 1');
      break;
    case 'debt':
      whereClauses.push('saldo_pendiente > 0');
      break;
    case 'out_of_scope':
      whereClauses.push('fuera_de_competencia = 1');
      break;
    case 'all':
    default:
      break;
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const patients = db
    .prepare(
      `SELECT *
       FROM patients
       ${whereSql}
       ORDER BY normalize_es(apellidos) ASC, normalize_es(nombres) ASC, id ASC`
    )
    .all(params) as PatientRecord[];

  const summary = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN tiene_diabetes = 1 THEN 1 ELSE 0 END) AS diabetes,
        SUM(CASE WHEN alergias_medicamentos IS NOT NULL AND TRIM(alergias_medicamentos) <> '' THEN 1 ELSE 0 END) AS allergies,
        SUM(CASE WHEN es_recurrente = 1 THEN 1 ELSE 0 END) AS recurrent,
        SUM(CASE WHEN es_vip = 1 THEN 1 ELSE 0 END) AS vip,
        SUM(CASE WHEN saldo_pendiente > 0 THEN 1 ELSE 0 END) AS debt,
        SUM(CASE WHEN fuera_de_competencia = 1 THEN 1 ELSE 0 END) AS out_of_scope
       FROM patients`
    )
    .get() as Record<string, number | null>;

  const elapsedMs = Number((performance.now() - start).toFixed(2));

  res.json({
    patients,
    total: patients.length,
    elapsedMs,
    summary: {
      total: summary.total ?? 0,
      diabetes: summary.diabetes ?? 0,
      allergies: summary.allergies ?? 0,
      recurrent: summary.recurrent ?? 0,
      vip: summary.vip ?? 0,
      debt: summary.debt ?? 0,
      out_of_scope: summary.out_of_scope ?? 0,
    },
  });
});

router.get('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador del paciente no es válido.' });
    return;
  }

  const db = getDb();
  const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(id) as
    | PatientRecord
    | undefined;

  if (!patient) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  res.json({ patient });
});

router.post('/', (req, res) => {
  const { data, error } = parseAndValidatePatient(req.body ?? {});
  if (error || !data) {
    res.status(400).json({ error: error ?? 'Datos del paciente inválidos.' });
    return;
  }

  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO patients (
        apellidos, nombres, fecha_registro, telefono, domicilio,
        estado_civil, religion, sexo, edad, ocupacion,
        peso_kg, estatura_cm, numero_calzado,
        responsable_nombre, responsable_telefono, responsable_parentesco,
        tiene_diabetes, diabetes_detalle, tiene_hipertension,
        alergias_medicamentos, operaciones, fracturas, otros_padecimientos,
        fuera_de_competencia, alerta_clinica_nota,
        es_recurrente, frecuencia_dias, es_vip, precio_congelado_vip,
        saldo_pendiente
      ) VALUES (
        @apellidos, @nombres, @fecha_registro, @telefono, @domicilio,
        @estado_civil, @religion, @sexo, @edad, @ocupacion,
        @peso_kg, @estatura_cm, @numero_calzado,
        @responsable_nombre, @responsable_telefono, @responsable_parentesco,
        @tiene_diabetes, @diabetes_detalle, @tiene_hipertension,
        @alergias_medicamentos, @operaciones, @fracturas, @otros_padecimientos,
        @fuera_de_competencia, @alerta_clinica_nota,
        @es_recurrente, @frecuencia_dias, @es_vip, @precio_congelado_vip,
        @saldo_pendiente
      )`
    )
    .run(data);

  const created = db
    .prepare('SELECT * FROM patients WHERE id = ?')
    .get(result.lastInsertRowid) as PatientRecord;

  res.status(201).json({ patient: created });
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'El identificador del paciente no es válido.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM patients WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
    return;
  }

  const { data, error } = parseAndValidatePatient(req.body ?? {});
  if (error || !data) {
    res.status(400).json({ error: error ?? 'Datos del paciente inválidos.' });
    return;
  }

  db.prepare(
    `UPDATE patients SET
      apellidos = @apellidos,
      nombres = @nombres,
      fecha_registro = @fecha_registro,
      telefono = @telefono,
      domicilio = @domicilio,
      estado_civil = @estado_civil,
      religion = @religion,
      sexo = @sexo,
      edad = @edad,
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
      alergias_medicamentos = @alergias_medicamentos,
      operaciones = @operaciones,
      fracturas = @fracturas,
      otros_padecimientos = @otros_padecimientos,
      fuera_de_competencia = @fuera_de_competencia,
      alerta_clinica_nota = @alerta_clinica_nota,
      es_recurrente = @es_recurrente,
      frecuencia_dias = @frecuencia_dias,
      es_vip = @es_vip,
      precio_congelado_vip = @precio_congelado_vip,
      saldo_pendiente = @saldo_pendiente
    WHERE id = @id`
  ).run({ ...data, id });

  const updated = db.prepare('SELECT * FROM patients WHERE id = ?').get(id) as PatientRecord;
  res.json({ patient: updated });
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
  try {
    const result = db.prepare('DELETE FROM patients WHERE id = ?').run(id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'No se encontró el expediente del paciente.' });
      return;
    }
    res.json({ ok: true, message: 'Expediente eliminado correctamente.' });
  } catch (err) {
    console.error('[patients] Delete failed due to related clinical records:', err);
    res.status(409).json({
      error:
        'No se puede eliminar este expediente porque ya tiene consultas, citas, documentos o cobros registrados.',
    });
  }
});

export default router;
