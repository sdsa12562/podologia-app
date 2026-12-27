import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

let dbInstance: Database.Database | null = null;
let currentDataDir: string | null = null;

/**
 * Centralized SQL predicate for a completed clinical consultation:
 * excludes annulled records (anulada = 1) and unsigned assistant drafts (estado_clinico = 'borrador').
 * Use this consistently in every count, last-visit date, VIP, activity, follow-up, and report query.
 */
export const COMPLETED_VISIT_CONDITION =
  "COALESCE(anulada, 0) = 0 AND COALESCE(estado_clinico, 'historica') != 'borrador'";

export function completedVisitSql(alias?: string): string {
  if (!alias || !alias.trim()) {
    return COMPLETED_VISIT_CONDITION;
  }
  const a = alias.trim();
  return `COALESCE(${a}.anulada, 0) = 0 AND COALESCE(${a}.estado_clinico, 'historica') != 'borrador'`;
}

/**
 * C09: Shared SQL predicate ensuring risk_assessments linked to a voided (`anulada = 1`)
 * or unsigned draft (`borrador`) visit are excluded consistently across Evolution, Full-Chart PDF,
 * Complete-Visit PDF, and Risk Assessment due checks.
 */
export function validRiskAssessmentConditionSql(raAlias = 'ra', visitAlias = 'v'): string {
  return `(${raAlias}.visit_id IS NULL OR (${visitAlias}.id IS NOT NULL AND ${visitAlias}.patient_id = ${raAlias}.patient_id AND ${completedVisitSql(visitAlias)}))`;
}

/**
 * C06: Normalized SHA-256 fingerprint of a medical referral text so referral follow-up rows
 * are scoped to the specific referral text version and automatically reopen if the referral is amended.
 */
export function computeReferralTextHash(text: string | null | undefined): string {
  const normalized = (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normalized) return '';
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

/**
 * Normalizes Spanish text for accent-insensitive and case-insensitive search.
 */
export function normalizeSpanish(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * P03: Normalizes phone numbers by stripping all non-digit characters so
 * punctuation ("555.555.5511", "(555) 555-5511") and country prefixes search consistently.
 */
export function normalizePhoneDigits(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  return raw.replace(/\D/g, '');
}

/**
 * Hashes a password with a per-user random salt using Node's built-in scrypt.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

/**
 * Verifies a plaintext password against a stored scrypt hash using timing-safe comparison.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, originalHex] = parts;
  const candidateBuffer = crypto.scryptSync(password, salt, 64);
  const originalBuffer = Buffer.from(originalHex, 'hex');
  if (candidateBuffer.length !== originalBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidateBuffer, originalBuffer);
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT CHECK(role IN ('podologa', 'asistente')) NOT NULL,
  nombre_completo TEXT NOT NULL,
  activo INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS patients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  apellidos TEXT NOT NULL,
  nombres TEXT NOT NULL,
  fecha_registro TEXT NOT NULL,
  telefono TEXT,
  telefono_digits TEXT,
  domicilio TEXT,
  estado_civil TEXT,
  religion TEXT,
  sexo TEXT,
  edad INTEGER,
  ocupacion TEXT,
  peso_kg REAL,
  estatura_cm REAL,
  numero_calzado TEXT,
  responsable_nombre TEXT,
  responsable_telefono TEXT,
  responsable_parentesco TEXT,
  tiene_diabetes INTEGER DEFAULT 0,
  diabetes_detalle TEXT,
  tiene_hipertension INTEGER DEFAULT 0,
  hipertension_detalle TEXT,
  tiene_leucemia INTEGER DEFAULT 0,
  leucemia_detalle TEXT,
  alergias_medicamentos TEXT,
  operaciones TEXT,
  fracturas TEXT,
  otros_padecimientos TEXT,
  antecedentes_familiares TEXT,
  fuera_de_competencia INTEGER DEFAULT 0,
  alerta_clinica_nota TEXT,
  es_recurrente INTEGER DEFAULT 0,
  frecuencia_dias INTEGER DEFAULT 30,
  es_vip INTEGER DEFAULT 0,
  vip_review_needed INTEGER NOT NULL DEFAULT 0,
  precio_congelado_vip REAL,
  consultas_completadas INTEGER DEFAULT 0,
  contador_lealtad INTEGER DEFAULT 0,
  recompensa_disponible INTEGER DEFAULT 0,
  loyalty_earned_threshold INTEGER,
  saldo_pendiente REAL DEFAULT 0,
  saldo_a_favor REAL NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_patients_apellidos_nombres
  ON patients (apellidos COLLATE NOCASE ASC, nombres COLLATE NOCASE ASC);

CREATE INDEX IF NOT EXISTS idx_patients_telefono
  ON patients (telefono);

CREATE TABLE IF NOT EXISTS appointments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER REFERENCES patients(id),
  fecha_hora TEXT NOT NULL,
  origen TEXT DEFAULT 'confirmafy',
  estado TEXT CHECK(estado IN ('programada', 'asistio', 'no_asistio', 'cancelo')) DEFAULT 'programada',
  motivo TEXT,
  notas TEXT,
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id),
  appointment_id INTEGER REFERENCES appointments(id),
  fecha TEXT NOT NULL,
  motivo_consulta TEXT,
  diagnostico TEXT,
  procedimientos_json TEXT,
  podograma_json TEXT,
  notas_evolucion TEXT,
  resena_paciente TEXT,
  recomendaciones TEXT,
  referencia_medica TEXT,
  created_by INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS visit_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visit_id INTEGER NOT NULL REFERENCES visits(id),
  patient_id INTEGER NOT NULL REFERENCES patients(id),
  momento TEXT CHECK(momento IN ('antes', 'despues', 'seguimiento')) NOT NULL,
  file_path TEXT NOT NULL,
  nota TEXT,
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id),
  tipo TEXT CHECK(tipo IN ('consentimiento', 'expediente_antiguo', 'estudio', 'receta', 'otro')) NOT NULL,
  titulo TEXT NOT NULL,
  file_path TEXT NOT NULL,
  ocr_text TEXT,
  firmado_digitalmente INTEGER DEFAULT 0,
  fecha_documento TEXT,
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
  titulo,
  ocr_text,
  content='documents',
  content_rowid='id'
);

CREATE TRIGGER IF NOT EXISTS documents_ai AFTER INSERT ON documents BEGIN
  INSERT INTO documents_fts(rowid, titulo, ocr_text)
  VALUES (new.id, new.titulo, COALESCE(new.ocr_text, ''));
END;

CREATE TRIGGER IF NOT EXISTS documents_ad AFTER DELETE ON documents BEGIN
  INSERT INTO documents_fts(documents_fts, rowid, titulo, ocr_text)
  VALUES ('delete', old.id, old.titulo, COALESCE(old.ocr_text, ''));
END;

CREATE TRIGGER IF NOT EXISTS documents_au AFTER UPDATE ON documents BEGIN
  INSERT INTO documents_fts(documents_fts, rowid, titulo, ocr_text)
  VALUES ('delete', old.id, old.titulo, COALESCE(old.ocr_text, ''));
  INSERT INTO documents_fts(rowid, titulo, ocr_text)
  VALUES (new.id, new.titulo, COALESCE(new.ocr_text, ''));
END;

CREATE TABLE IF NOT EXISTS inventory_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  tipo TEXT CHECK(tipo IN ('producto_venta', 'insumo_clinico')) NOT NULL,
  categoria TEXT,
  precio_venta REAL DEFAULT 0,
  costo_unitario REAL DEFAULT 0,
  stock_actual INTEGER DEFAULT 0,
  stock_minimo INTEGER DEFAULT 999,
  fecha_caducidad TEXT,
  activo INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  tipo_movimiento TEXT CHECK(tipo_movimiento IN ('entrada', 'salida', 'ajuste', 'venta')) NOT NULL,
  cantidad INTEGER NOT NULL,
  stock_resultante INTEGER NOT NULL,
  motivo TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS services_catalog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  precio_base REAL NOT NULL,
  precio_vip REAL,
  activo INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folio TEXT UNIQUE NOT NULL,
  patient_id INTEGER NOT NULL REFERENCES patients(id),
  visit_id INTEGER REFERENCES visits(id),
  fecha TEXT NOT NULL,
  subtotal REAL NOT NULL,
  descuento REAL DEFAULT 0,
  uso_recompensa_lealtad INTEGER DEFAULT 0,
  total REAL NOT NULL,
  monto_pagado REAL NOT NULL,
  saldo_generado REAL DEFAULT 0,
  metodo_pago TEXT CHECK(metodo_pago IN ('efectivo', 'tarjeta', 'transferencia', 'mixto')) NOT NULL,
  desglose_pago_json TEXT,
  pdf_path TEXT,
  created_by INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS ticket_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id),
  item_tipo TEXT CHECK(item_tipo IN ('servicio', 'producto')) NOT NULL,
  reference_id INTEGER,
  descripcion TEXT NOT NULL,
  cantidad INTEGER DEFAULT 1,
  precio_unitario REAL NOT NULL,
  subtotal REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS debt_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id),
  ticket_id INTEGER REFERENCES tickets(id),
  fecha TEXT NOT NULL,
  monto REAL NOT NULL,
  metodo_pago TEXT CHECK(metodo_pago IN ('efectivo', 'tarjeta', 'transferencia')) NOT NULL,
  nota TEXT,
  idempotency_key TEXT,
  idempotency_fingerprint TEXT,
  estado TEXT NOT NULL DEFAULT 'activo',
  revertido_at TEXT,
  revertido_motivo TEXT
);

CREATE TABLE IF NOT EXISTS cash_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha TEXT NOT NULL,
  tipo TEXT CHECK(tipo IN ('devolucion_ticket', 'devolucion_abono', 'devolucion_saldo')) NOT NULL,
  ticket_id INTEGER REFERENCES tickets(id),
  debt_payment_id INTEGER REFERENCES debt_payments(id),
  patient_id INTEGER REFERENCES patients(id),
  metodo_pago TEXT CHECK(metodo_pago IN ('efectivo', 'tarjeta', 'transferencia', 'mixto')) NOT NULL,
  desglose_pago_json TEXT,
  monto REAL NOT NULL,
  motivo TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha TEXT NOT NULL,
  categoria TEXT NOT NULL,
  descripcion TEXT NOT NULL,
  monto REAL NOT NULL,
  metodo_pago TEXT CHECK(metodo_pago IN ('efectivo', 'tarjeta', 'transferencia')) NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  username TEXT,
  user_name TEXT,
  user_role TEXT,
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id INTEGER,
  summary TEXT NOT NULL,
  details_json TEXT,
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at
  ON activity_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_logs_module
  ON activity_logs (module);

CREATE TABLE IF NOT EXISTS podograma_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folio TEXT UNIQUE NOT NULL,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  fecha TEXT NOT NULL,
  motivo_consulta TEXT,
  dolor_nivel INTEGER DEFAULT 0,
  podograma_json TEXT NOT NULL,
  observaciones TEXT,
  recomendaciones TEXT,
  pdf_path TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS podograma_drafts (
  patient_id INTEGER PRIMARY KEY REFERENCES patients(id) ON DELETE CASCADE,
  fecha TEXT NOT NULL,
  motivo_consulta TEXT,
  dolor_nivel INTEGER DEFAULT 0,
  podograma_json TEXT NOT NULL DEFAULT '{"markers":[],"observaciones":""}',
  observaciones TEXT,
  recomendaciones TEXT,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS photo_comparisons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  before_photo_id INTEGER REFERENCES visit_photos(id) ON DELETE SET NULL,
  after_photo_id INTEGER REFERENCES visit_photos(id) ON DELETE SET NULL,
  titulo TEXT NOT NULL,
  nota TEXT,
  file_path TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS whatsapp_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER REFERENCES patients(id) ON DELETE SET NULL,
  patient_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  rule_type TEXT NOT NULL,
  cycle_key TEXT NOT NULL,
  template_name TEXT NOT NULL,
  status TEXT CHECK(status IN ('pending', 'held', 'sent', 'delivered', 'error', 'skipped')) NOT NULL,
  provider_status TEXT,
  meta_message_id TEXT,
  error_message TEXT,
  estimated_cost_mxn REAL DEFAULT 0,
  sent_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS risk_assessments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id INTEGER REFERENCES visits(id) ON DELETE SET NULL,
  fecha TEXT NOT NULL,
  assessment_json TEXT NOT NULL,
  sensibilidad_conservada INTEGER,
  observaciones TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS orthotic_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id INTEGER REFERENCES visits(id) ON DELETE SET NULL,
  tipo TEXT NOT NULL,
  talla TEXT,
  material_notas TEXT,
  fecha_orden TEXT NOT NULL,
  fecha_entrega_estimada TEXT,
  estado TEXT CHECK(estado IN ('molde', 'laboratorio', 'lista', 'entregada')) NOT NULL DEFAULT 'molde',
  costo REAL,
  notas TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS recommendation_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  titulo TEXT NOT NULL,
  contenido TEXT NOT NULL,
  orden INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS visit_amendments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  amended_by INTEGER REFERENCES users(id),
  amended_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  motivo TEXT NOT NULL,
  previous_snapshot_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS podograma_finding_resolutions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  finding_key TEXT NOT NULL,
  foot TEXT CHECK(foot IN ('izquierdo', 'derecho')) NOT NULL,
  view TEXT CHECK(view IN ('dorsal', 'plantar')) NOT NULL,
  zone TEXT NOT NULL,
  finding_type TEXT NOT NULL,
  status TEXT CHECK(status IN ('resuelto', 'reabierto', 'persistente', 'pendiente_reevaluacion')) NOT NULL DEFAULT 'resuelto',
  resolved_by INTEGER REFERENCES users(id),
  resolved_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  source_visit_id INTEGER REFERENCES visits(id) ON DELETE SET NULL,
  nota TEXT,
  UNIQUE(patient_id, finding_key)
);

CREATE TABLE IF NOT EXISTS clinical_referral_followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  referral_version INTEGER NOT NULL DEFAULT 1,
  referral_issuance_id TEXT,
  referral_text_hash TEXT,
  referral_snapshot TEXT,
  status TEXT CHECK(status IN ('pendiente', 'atendida', 'cerrada')) NOT NULL DEFAULT 'pendiente',
  outcome_note TEXT,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE(patient_id, visit_id, referral_version)
);
`;

const PERFORMANCE_INDEXES_SQL = `
-- Secondary performance indexes for 700+ patients / multi-year clinical scale
CREATE INDEX IF NOT EXISTS idx_patients_archivado
  ON patients (archivado);
CREATE INDEX IF NOT EXISTS idx_patients_telefono_digits
  ON patients (telefono_digits);
CREATE INDEX IF NOT EXISTS idx_risk_assessments_patient_fecha
  ON risk_assessments (patient_id, fecha DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_orthotic_orders_patient
  ON orthotic_orders (patient_id, fecha_orden DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_logs_sent_at
  ON whatsapp_logs (sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_logs_patient_rule
  ON whatsapp_logs (patient_id, rule_type, status);
CREATE INDEX IF NOT EXISTS idx_whatsapp_logs_cycle
  ON whatsapp_logs (patient_id, rule_type, cycle_key);
CREATE INDEX IF NOT EXISTS idx_visits_patient_fecha
  ON visits (patient_id, fecha DESC);
CREATE INDEX IF NOT EXISTS idx_visits_fecha
  ON visits (fecha DESC);
CREATE INDEX IF NOT EXISTS idx_appointments_patient_fecha
  ON appointments (patient_id, fecha_hora DESC);
CREATE INDEX IF NOT EXISTS idx_appointments_fecha_estado
  ON appointments (fecha_hora, estado);
CREATE INDEX IF NOT EXISTS idx_tickets_patient_fecha
  ON tickets (patient_id, fecha DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_visit_id
  ON tickets (visit_id);
CREATE INDEX IF NOT EXISTS idx_tickets_fecha_estado
  ON tickets (fecha DESC, estado);
CREATE INDEX IF NOT EXISTS idx_ticket_items_ticket_id
  ON ticket_items (ticket_id);
CREATE INDEX IF NOT EXISTS idx_visit_photos_visit_id
  ON visit_photos (visit_id);
CREATE INDEX IF NOT EXISTS idx_documents_patient_tipo
  ON documents (patient_id, tipo);
CREATE INDEX IF NOT EXISTS idx_debt_payments_patient_fecha
  ON debt_payments (patient_id, fecha DESC);
CREATE INDEX IF NOT EXISTS idx_debt_payments_ticket_id
  ON debt_payments (ticket_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_debt_payments_idempotency_key
  ON debt_payments (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cash_adjustments_fecha
  ON cash_adjustments (fecha DESC);
CREATE INDEX IF NOT EXISTS idx_cash_adjustments_ticket_id
  ON cash_adjustments (ticket_id);
CREATE INDEX IF NOT EXISTS idx_expenses_fecha
  ON expenses (fecha DESC);
CREATE INDEX IF NOT EXISTS idx_podograma_reports_patient_fecha
  ON podograma_reports (patient_id, fecha DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_idempotency_key
  ON tickets (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_external_uid
  ON appointments (external_uid) WHERE external_uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_visit_amendments_visit_id
  ON visit_amendments (visit_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_podograma_resolutions_patient
  ON podograma_finding_resolutions (patient_id, foot, view);
CREATE INDEX IF NOT EXISTS idx_referral_followups_patient
  ON clinical_referral_followups (patient_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_referral_followups_issuance
  ON clinical_referral_followups (patient_id, visit_id, referral_issuance_id)
  WHERE referral_issuance_id IS NOT NULL;
`;

export function getDataDir(): string {
  if (!currentDataDir) {
    throw new Error('Database has not been initialized yet. Call initDb(dataDir) first.');
  }
  return currentDataDir;
}

export function getUploadsDir(): string {
  const uploadsDir = path.join(getDataDir(), 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  return uploadsDir;
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    throw new Error('Database has not been initialized yet. Call initDb(dataDir) first.');
  }
  return dbInstance;
}

export const RESTORE_JOURNAL_FILENAME = 'restore-journal.json';

export interface UploadsInventoryFileEntry {
  rel: string;
  size: number;
  sha256: string;
}

export interface UploadsInventorySnapshot {
  version: 2;
  fileCount: number;
  totalBytes: number;
  digest: string;
  files: UploadsInventoryFileEntry[];
}

const STREAM_HASH_THRESHOLD_BYTES = 4 * 1024 * 1024; // 4 MB
const STREAM_HASH_CHUNK_BYTES = 64 * 1024; // 64 KB

function computeFileSha256Sync(filePath: string, sizeBytes: number): string {
  const hash = crypto.createHash('sha256');
  if (sizeBytes <= STREAM_HASH_THRESHOLD_BYTES) {
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex');
  }
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(STREAM_HASH_CHUNK_BYTES);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, STREAM_HASH_CHUNK_BYTES, null)) > 0) {
      hash.update(bytesRead === STREAM_HASH_CHUNK_BYTES ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * B01 (v1.6.12): Full content-based SHA-256 inventory snapshot for uploads/.
 * Hashes every file's actual bytes (chunk-streaming files > 4 MB) so same-size byte
 * corruption or tampering during interrupted rollback is ALWAYS detected.
 */
export function buildUploadsInventorySnapshot(uploadsDir: string): UploadsInventorySnapshot {
  if (!fs.existsSync(uploadsDir)) {
    const digest = crypto.createHash('sha256').update('EMPTY_DIR_V2').digest('hex');
    return { version: 2, fileCount: 0, totalBytes: 0, digest, files: [] };
  }
  const files: UploadsInventoryFileEntry[] = [];
  const walk = (dir: string, relPrefix: string) => {
    const children = fs.readdirSync(dir, { withFileTypes: true });
    for (const child of children) {
      const full = path.join(dir, child.name);
      const rel = relPrefix ? `${relPrefix}/${child.name}` : child.name;
      if (child.isDirectory()) {
        walk(full, rel);
      } else if (child.isFile()) {
        const st = fs.statSync(full);
        const sha256 = computeFileSha256Sync(full, st.size);
        files.push({ rel, size: st.size, sha256 });
      }
    }
  };
  walk(uploadsDir, '');
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  let totalBytes = 0;
  const hash = crypto.createHash('sha256');
  for (const e of files) {
    totalBytes += e.size;
    hash.update(`${e.rel}:${e.size}:${e.sha256}\n`);
  }
  return {
    version: 2,
    fileCount: files.length,
    totalBytes,
    digest: hash.digest('hex'),
    files,
  };
}

function uploadsInventoriesMatch(
  current: UploadsInventorySnapshot | null | undefined,
  recorded: UploadsInventorySnapshot | null | undefined
): boolean {
  if (!current || !recorded) return false;
  if (recorded.version !== 2) return false;
  if (
    current.fileCount !== recorded.fileCount ||
    current.totalBytes !== recorded.totalBytes ||
    current.digest !== recorded.digest
  ) {
    return false;
  }
  if (Array.isArray(recorded.files)) {
    if (current.files.length !== recorded.files.length) return false;
    for (let i = 0; i < current.files.length; i++) {
      const c = current.files[i];
      const r = recorded.files[i];
      if (c.rel !== r.rel || c.size !== r.size || c.sha256 !== r.sha256) {
        return false;
      }
    }
  }
  return true;
}

export interface RestoreJournalRecord {
  restoreId: string;
  startedAt: string;
  mode: 'full' | 'db_only' | 'legacy';
  hasUploads: boolean;
  bakDbName: string;
  bakUploadsName: string | null;
  originalUploadsInventory?: UploadsInventorySnapshot | null;
  dbMoveStarted?: boolean;
  dbMovedToBak?: boolean;
  uploadsMoveStarted?: boolean;
  uploadsMovedToBak?: boolean;
  dbRestored?: boolean;
  uploadsRestored?: boolean;
  stage: 'swapping' | 'rolling_back' | 'committed';
}

export class RestoreGenerationMismatchError extends Error {
  public readonly code = 'RESTORE_GENERATION_MISMATCH';
  public readonly dbCandidate: string;
  public readonly uploadsCandidates: string[];

  constructor(dbCandidate: string, uploadsCandidates: string[]) {
    super(
      `Recuperación interrumpida detenida por seguridad: se encontró "${dbCandidate}" pero la carpeta de respaldos de archivos (${uploadsCandidates.join(
        ', '
      )}) pertenece a una generación diferente. Ambos respaldos se conservaron intactos para evitar mezclar expedientes con fotos de otra fecha.`
    );
    this.name = 'RestoreGenerationMismatchError';
    this.dbCandidate = dbCandidate;
    this.uploadsCandidates = uploadsCandidates;
  }
}

export function writeRestoreJournalAtomic(dataDir: string, journal: RestoreJournalRecord): void {
  const journalPath = path.join(dataDir, RESTORE_JOURNAL_FILENAME);
  const tmpPath = path.join(
    dataDir,
    `${RESTORE_JOURNAL_FILENAME}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
  );
  const payload = JSON.stringify(journal, null, 2);
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, payload, 'utf-8');
    try {
      fs.fsyncSync(fd);
    } catch {
      // Some virtual/network filesystems do not support fsync
    }
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmpPath, journalPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

function verifySqliteQuickCheck(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const st = fs.statSync(filePath);
    if (st.size < 100) return false;
    const fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(16);
    try {
      fs.readSync(fd, header, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (header.toString('utf8') !== 'SQLite format 3\u0000') {
      return false;
    }
    const probe = new Database(filePath, { readonly: true, fileMustExist: true });
    try {
      const quickRows = probe.pragma('quick_check') as Array<Record<string, unknown>>;
      const firstQuick = quickRows[0]
        ? String(Object.values(quickRows[0])[0] ?? '').toLowerCase()
        : '';
      return quickRows.length === 1 && firstQuick === 'ok';
    } finally {
      probe.close();
    }
  } catch {
    return false;
  }
}

function removeLiveDbFiles(dataDir: string): void {
  for (const stray of ['podologia.db', 'podologia.db-wal', 'podologia.db-shm']) {
    const p = path.join(dataDir, stray);
    if (fs.existsSync(p)) {
      try {
        fs.rmSync(p, { force: true });
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Checks whether an interrupted backup restore left either:
 *  (B01) an uncommitted `restore-journal.json` (even when `podologia.db` is non-empty, e.g. crash mid-uploads copy), OR
 *  (B02) a missing/0-byte `podologia.db` with a valid `podologia.db.restore-bak*` candidate.
 *
 * Strictly pairs DB and `uploads/` backups by exact generation ID. Never silently combines
 * mismatched DB and uploads generations — throws RestoreGenerationMismatchError leaving all
 * candidates untouched on disk.
 */
export function recoverInterruptedRestoreIfNeeded(
  dataDir: string,
  options?: {
    _testFailUploadsRollback?: () => void;
    _testAfterUploadsRollbackMoveBeforeJournal?: () => void;
  }
): {
  recoveredDbFrom: string | null;
  recoveredUploadsFrom: string | null;
  viaJournal: boolean;
} {
  const result = {
    recoveredDbFrom: null as string | null,
    recoveredUploadsFrom: null as string | null,
    viaJournal: false,
  };
  if (!fs.existsSync(dataDir)) {
    return result;
  }

  const liveDbPath = path.join(dataDir, 'podologia.db');
  const liveUploads = path.join(dataDir, 'uploads');
  const journalPath = path.join(dataDir, RESTORE_JOURNAL_FILENAME);

  // =========================================================================
  // B01: Phase-tracked, repeatable, lock-resilient Durable Restore Journal recovery
  // (runs EVEN IF podologia.db is non-empty, e.g. crash mid-uploads copy or 2nd startup after upload lock)
  // =========================================================================
  if (fs.existsSync(journalPath)) {
    let journal: RestoreJournalRecord | null = null;
    try {
      const raw = fs.readFileSync(journalPath, 'utf-8');
      journal = JSON.parse(raw) as RestoreJournalRecord;
    } catch (parseErr) {
      throw new Error(
        `El diario de restauración (${RESTORE_JOURNAL_FILENAME}) está dañado y requiere revisión manual antes de abrir la base de datos: ${
          parseErr instanceof Error ? parseErr.message : String(parseErr)
        }`
      );
    }

    if (journal && journal.stage === 'committed') {
      try {
        fs.rmSync(journalPath, { force: true });
      } catch {
        // non-fatal
      }
      return result;
    }

    if (!journal || typeof journal.bakDbName !== 'string' || !journal.bakDbName.trim()) {
      throw new Error(
        `Se detectó una restauración interrumpida en ${RESTORE_JOURNAL_FILENAME}, pero falta la referencia del respaldo de base de datos.`
      );
    }

    const safeBakDbName = path.basename(journal.bakDbName);
    const bakDbPath = path.join(dataDir, safeBakDbName);
    const safeBakUploadsName = journal.bakUploadsName ? path.basename(journal.bakUploadsName) : null;
    const bakUploadsPath = safeBakUploadsName ? path.join(dataDir, safeBakUploadsName) : null;

    // B01: ALWAYS reconcile journal booleans against ACTUAL files on disk using logical OR!
    // Never trust `false` when the backup artifact exists on disk (e.g. crash between renameSync and journal write).
    const dbMovedToBak = Boolean(journal.dbMovedToBak) || fs.existsSync(bakDbPath);
    const uploadsMovedToBak =
      Boolean(journal.uploadsMovedToBak) || Boolean(bakUploadsPath && fs.existsSync(bakUploadsPath));
    let dbRestored = Boolean(journal.dbRestored);
    let uploadsRestored = Boolean(journal.uploadsRestored);

    const persistJournalState = () => {
      writeRestoreJournalAtomic(dataDir, {
        ...journal!,
        dbMoveStarted: Boolean(journal!.dbMoveStarted) || dbMovedToBak,
        dbMovedToBak,
        uploadsMoveStarted: Boolean(journal!.uploadsMoveStarted) || uploadsMovedToBak,
        uploadsMovedToBak,
        dbRestored,
        uploadsRestored,
        stage: 'rolling_back',
      });
    };

    // Transition into rolling_back immediately before any filesystem mutation
    persistJournalState();

    // Phase 1: Roll back podologia.db ONLY if it was moved to bak and has not yet been restored.
    // NEVER delete bakDbPath inside Phase 1 — keep it intact until Phase 3 verifies BOTH DB and uploads!
    if (!dbRestored) {
      if (dbMovedToBak) {
        if (!verifySqliteQuickCheck(bakDbPath)) {
          throw new Error(
            `Se detectó una restauración interrumpida (${journal.restoreId}), pero el respaldo previo "${safeBakDbName}" no existe o está dañado. No se modificó ningún archivo.`
          );
        }
        removeLiveDbFiles(dataDir);
        fs.copyFileSync(bakDbPath, liveDbPath);
        if (!verifySqliteQuickCheck(liveDbPath)) {
          throw new Error(
            `La verificación posterior a la recuperación de podologia.db desde "${safeBakDbName}" falló.`
          );
        }
        dbRestored = true;
        result.recoveredDbFrom = safeBakDbName;
        // Persist dbRestored=true immediately while keeping bakDbPath intact until Phase 3!
        persistJournalState();
      } else {
        // Interrupted before live DB was moved to bak -> liveDbPath MUST exist, be non-empty, AND pass quick_check!
        // NEVER mark dbRestored=true when no valid live DB exists!
        if (!verifySqliteQuickCheck(liveDbPath)) {
          throw new Error(
            `Se detectó una restauración interrumpida (${journal.restoreId}) sin respaldo "${safeBakDbName}" en disco y podologia.db no existe o no pasó quick_check. Recuperación detenida para revisión manual.`
          );
        }
        dbRestored = true;
        persistJournalState();
      }
    } else {
      // Second startup resuming after DB was already restored on startup #1
      if (!verifySqliteQuickCheck(liveDbPath)) {
        throw new Error(
          `El diario indica que podologia.db ya había sido restaurada (${journal.restoreId}), pero el archivo actual no pasó quick_check.`
        );
      }
    }

    // Phase 2: Roll back uploads/ whenever uploadsMovedToBak is true (journal OR bakUploadsPath on disk).
    // B01 (v1.6.11): Verify media inventory fingerprint so a crash right after bakUploads -> liveUploads
    // (before uploadsRestored: true flushed) recovers cleanly on next startup without accepting tampered/unverified folders!
    const needsUploadsRollback = Boolean(
      uploadsMovedToBak && safeBakUploadsName && bakUploadsPath
    );
    if (needsUploadsRollback && !uploadsRestored) {
      if (fs.existsSync(bakUploadsPath!)) {
        if (options?._testFailUploadsRollback) {
          options._testFailUploadsRollback();
        }
        if (fs.existsSync(liveUploads)) {
          fs.rmSync(liveUploads, { recursive: true, force: true });
        }
        fs.renameSync(bakUploadsPath!, liveUploads);
        if (options?._testAfterUploadsRollbackMoveBeforeJournal) {
          options._testAfterUploadsRollbackMoveBeforeJournal();
        }
        if (journal.originalUploadsInventory) {
          const restoredInv = buildUploadsInventorySnapshot(liveUploads);
          if (!uploadsInventoriesMatch(restoredInv, journal.originalUploadsInventory)) {
            throw new Error(
              `La verificación del inventario de uploads/ tras restaurar "${safeBakUploadsName}" (${journal.restoreId}) no coincide con el estado original.`
            );
          }
        }
        uploadsRestored = true;
        result.recoveredUploadsFrom = safeBakUploadsName;
        persistJournalState();
      } else {
        // bakUploadsPath is already gone (e.g., crash immediately after an earlier rollback renameSync
        // before uploadsRestored: true flushed). Accept liveUploads ONLY if originalUploadsInventory
        // exists in the journal AND matches liveUploads 100% (fileCount, totalBytes, digest)!
        if (journal.originalUploadsInventory && fs.existsSync(liveUploads)) {
          const currentInv = buildUploadsInventorySnapshot(liveUploads);
          if (uploadsInventoriesMatch(currentInv, journal.originalUploadsInventory)) {
            uploadsRestored = true;
            result.recoveredUploadsFrom = 'verified-live-uploads';
            persistJournalState();
          } else {
            throw new Error(
              `Se detectó una restauración interrumpida (${journal.restoreId}): falta "${safeBakUploadsName}" y el contenido actual de uploads/ no coincide con el inventario original verificado. Recuperación detenida para evitar pérdida o mezcla de fotos.`
            );
          }
        } else {
          throw new Error(
            `Se detectó una restauración interrumpida (${journal.restoreId}), pero falta la carpeta de respaldo previo "${safeBakUploadsName}" y no hay un inventario verificado en el diario para validar uploads/.`
          );
        }
      }
    } else if (!needsUploadsRollback) {
      uploadsRestored = true;
    }

    result.viaJournal = true;

    // Phase 3: Verify BOTH liveDbPath quick_check AND uploads rollback BEFORE removing journal or bakDbPath!
    if (dbRestored && (!needsUploadsRollback || uploadsRestored)) {
      if (!verifySqliteQuickCheck(liveDbPath)) {
        throw new Error(
          `La verificación final de podologia.db en fase 3 falló (${journal.restoreId}); se conservaron el diario y el respaldo intactos.`
        );
      }
      try {
        fs.rmSync(journalPath, { force: true });
      } catch (rmErr) {
        console.warn('[db] Non-fatal warning removing restore-journal.json after rollback:', rmErr);
      }
      for (const cleanupPath of [bakDbPath, `${bakDbPath}-wal`, `${bakDbPath}-shm`]) {
        if (fs.existsSync(cleanupPath)) {
          try {
            fs.rmSync(cleanupPath, { force: true });
          } catch {
            // non-fatal
          }
        }
      }
    }

    console.warn(
      `[db] Journal recovery rolled back interrupted restore (${journal.restoreId}): db=${result.recoveredDbFrom ?? 'already-restored'}, uploads=${result.recoveredUploadsFrom ?? 'n/a'}`
    );
    return result;
  }

  // =========================================================================
  // B02: No-journal startup recovery with STRICT generation pairing
  // =========================================================================
  const liveDbMissingOrEmpty =
    !fs.existsSync(liveDbPath) ||
    (() => {
      try {
        return fs.statSync(liveDbPath).size === 0;
      } catch {
        return true;
      }
    })();

  if (!liveDbMissingOrEmpty) {
    return result;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dataDir, { withFileTypes: true });
  } catch {
    return result;
  }

  const dbBackupCandidates = entries
    .filter((e) => e.isFile() && /^podologia\.db\.restore-bak/i.test(e.name))
    .map((e) => {
      const fullPath = path.join(dataDir, e.name);
      let mtimeMs = 0;
      let size = 0;
      try {
        const st = fs.statSync(fullPath);
        mtimeMs = st.mtimeMs;
        size = st.size;
      } catch {
        // ignore
      }
      return { name: e.name, fullPath, mtimeMs, size };
    })
    .filter((c) => c.size >= 100)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  let chosenBackup: { name: string; fullPath: string } | null = null;
  for (const cand of dbBackupCandidates) {
    if (verifySqliteQuickCheck(cand.fullPath)) {
      chosenBackup = { name: cand.name, fullPath: cand.fullPath };
      break;
    }
  }

  if (!chosenBackup) {
    return result;
  }

  // Check uploads generation pairing BEFORE mutating anything on disk!
  const uploadsMissingOrEmpty =
    !fs.existsSync(liveUploads) ||
    (() => {
      try {
        return fs.readdirSync(liveUploads).length === 0;
      } catch {
        return true;
      }
    })();

  const suffix = chosenBackup.name.slice('podologia.db'.length); // e.g. ".restore-bak-12345-abc"
  const expectedUploadsName = `uploads${suffix}`;
  const uploadsCandidates = entries
    .filter((e) => e.isDirectory() && /^uploads\.restore-bak/i.test(e.name))
    .map((e) => ({
      name: e.name,
      fullPath: path.join(dataDir, e.name),
      isExactMatch: e.name.toLowerCase() === expectedUploadsName.toLowerCase(),
    }));

  const exactUploadsMatch = uploadsCandidates.find((c) => c.isExactMatch) ?? null;

  if (uploadsMissingOrEmpty && !exactUploadsMatch && uploadsCandidates.length > 0) {
    // B02: Refuse to silently combine mismatched DB and uploads generations.
    // Leave BOTH candidates untouched on disk!
    throw new RestoreGenerationMismatchError(
      chosenBackup.name,
      uploadsCandidates.map((c) => c.name)
    );
  }

  removeLiveDbFiles(dataDir);

  try {
    fs.renameSync(chosenBackup.fullPath, liveDbPath);
  } catch {
    fs.copyFileSync(chosenBackup.fullPath, liveDbPath);
  }
  result.recoveredDbFrom = chosenBackup.name;
  console.warn(
    `[db] Recovered podologia.db on startup from interrupted restore backup: ${chosenBackup.name}`
  );

  if (uploadsMissingOrEmpty && exactUploadsMatch) {
    try {
      if (fs.existsSync(liveUploads)) {
        fs.rmSync(liveUploads, { recursive: true, force: true });
      }
      fs.renameSync(exactUploadsMatch.fullPath, liveUploads);
      result.recoveredUploadsFrom = exactUploadsMatch.name;
      console.warn(
        `[db] Recovered uploads/ on startup from exact matching generation: ${exactUploadsMatch.name}`
      );
    } catch (err) {
      console.warn('[db] Could not recover uploads.restore-bak on startup:', err);
    }
  }

  return result;
}

/**
 * Initializes the SQLite database inside the provided dataDir (Electron userData),
 * enables WAL mode and foreign keys, creates the full schema + FTS5 triggers,
 * and seeds default clinical accounts on first run.
 */
export function initDb(
  dataDir: string,
  options?: {
    skipStartupRecovery?: boolean;
    _testFailUploadsRollback?: () => void;
    _testAfterUploadsRollbackMoveBeforeJournal?: () => void;
  }
): Database.Database {
  if (dbInstance) {
    return dbInstance;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const startupRecovery = options?.skipStartupRecovery
    ? { recoveredDbFrom: null, recoveredUploadsFrom: null, viaJournal: false }
    : recoverInterruptedRestoreIfNeeded(dataDir, {
        _testFailUploadsRollback: options?._testFailUploadsRollback,
        _testAfterUploadsRollbackMoveBeforeJournal:
          options?._testAfterUploadsRollbackMoveBeforeJournal,
      });
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });

  const dbPath = path.join(dataDir, 'podologia.db');
  const db = new Database(dbPath);

  // Enable WAL mode for high concurrency and crash resilience, plus strict foreign keys
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');

  // Custom deterministic functions for instant Spanish accent-insensitive & normalized-phone search
  db.function('normalize_es', { deterministic: true }, (input: unknown) =>
    normalizeSpanish(input)
  );
  db.function('normalize_phone', { deterministic: true }, (input: unknown) =>
    normalizePhoneDigits(input)
  );

  try {
    db.exec(SCHEMA_SQL);
    ensureSchemaMigrations(db);
    db.exec(PERFORMANCE_INDEXES_SQL);
    seedDefaultUsers(db);
    seedDefaultServices(db);
    seedDefaultSettings(db);
    seedDefaultRecommendationTemplates(db);

    if (startupRecovery.recoveredDbFrom) {
      try {
        db.prepare(
          `INSERT INTO activity_logs (
            user_id, username, user_name, user_role,
            module, action, entity_type, entity_id, summary, details_json
          ) VALUES (
            NULL, 'system', 'Sistema', NULL,
            'patients', 'startup_restore_recovery', 'database', NULL, ?, ?
          )`
        ).run(
          `Recuperación automática en arranque: se restauró podologia.db desde ${startupRecovery.recoveredDbFrom}`,
          JSON.stringify(startupRecovery)
        );
      } catch {
        // non-fatal
      }
    }
  } catch (err) {
    try {
      db.close();
    } catch {
      // ignore
    }
    throw err;
  }

  dbInstance = db;
  currentDataDir = dataDir;
  console.log(`[db] SQLite initialized in WAL mode at ${dbPath}`);
  return db;
}

function ensureSchemaMigrations(db: Database.Database): void {
  const cols = db.prepare('PRAGMA table_info(patients)').all() as { name: string }[];
  const colNames = new Set(cols.map((c) => c.name));

  if (!colNames.has('hipertension_detalle')) {
    db.exec('ALTER TABLE patients ADD COLUMN hipertension_detalle TEXT');
  }
  if (!colNames.has('tiene_leucemia')) {
    db.exec('ALTER TABLE patients ADD COLUMN tiene_leucemia INTEGER DEFAULT 0');
  }
  if (!colNames.has('leucemia_detalle')) {
    db.exec('ALTER TABLE patients ADD COLUMN leucemia_detalle TEXT');
  }
  if (!colNames.has('antecedentes_familiares')) {
    db.exec('ALTER TABLE patients ADD COLUMN antecedentes_familiares TEXT');
  }
  if (!colNames.has('archivado')) {
    db.exec('ALTER TABLE patients ADD COLUMN archivado INTEGER NOT NULL DEFAULT 0');
  }
  if (!colNames.has('whatsapp_opt_out')) {
    db.exec('ALTER TABLE patients ADD COLUMN whatsapp_opt_out INTEGER NOT NULL DEFAULT 0');
  }
  if (!colNames.has('toma_anticoagulantes')) {
    db.exec('ALTER TABLE patients ADD COLUMN toma_anticoagulantes INTEGER NOT NULL DEFAULT 0');
  }
  if (!colNames.has('anticoagulantes_detalle')) {
    db.exec('ALTER TABLE patients ADD COLUMN anticoagulantes_detalle TEXT');
  }
  if (!colNames.has('fecha_nacimiento')) {
    db.exec('ALTER TABLE patients ADD COLUMN fecha_nacimiento TEXT');
  }
  if (!colNames.has('vip_manual')) {
    db.exec('ALTER TABLE patients ADD COLUMN vip_manual INTEGER NOT NULL DEFAULT 0');
  }
  if (!colNames.has('vip_review_needed')) {
    db.exec('ALTER TABLE patients ADD COLUMN vip_review_needed INTEGER NOT NULL DEFAULT 0');
  }
  if (!colNames.has('profile_version')) {
    db.exec('ALTER TABLE patients ADD COLUMN profile_version INTEGER NOT NULL DEFAULT 1');
  }
  if (!colNames.has('saldo_a_favor')) {
    db.exec('ALTER TABLE patients ADD COLUMN saldo_a_favor REAL NOT NULL DEFAULT 0');
  }
  if (!colNames.has('loyalty_earned_threshold')) {
    db.exec('ALTER TABLE patients ADD COLUMN loyalty_earned_threshold INTEGER');
  }
  if (!colNames.has('telefono_digits')) {
    db.exec('ALTER TABLE patients ADD COLUMN telefono_digits TEXT');
  }
  // P03: Keep telefono_digits backfilled in sync with normalize_phone(telefono)
  db.exec(
    "UPDATE patients SET telefono_digits = normalize_phone(telefono) WHERE telefono_digits IS NULL OR telefono_digits != normalize_phone(telefono)"
  );

  const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
  const userColNames = new Set(userCols.map((c) => c.name));
  if (!userColNames.has('token_version')) {
    db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1');
  }
  if (!userColNames.has('avatar_path')) {
    db.exec('ALTER TABLE users ADD COLUMN avatar_path TEXT');
  }

  const svcCols = db.prepare('PRAGMA table_info(services_catalog)').all() as { name: string }[];
  const svcColNames = new Set(svcCols.map((c) => c.name));
  if (!svcColNames.has('precio_vip')) {
    db.exec('ALTER TABLE services_catalog ADD COLUMN precio_vip REAL');
  }

  const ticketCols = db.prepare('PRAGMA table_info(tickets)').all() as { name: string }[];
  const ticketColNames = new Set(ticketCols.map((c) => c.name));
  if (!ticketColNames.has('estado')) {
    db.exec("ALTER TABLE tickets ADD COLUMN estado TEXT NOT NULL DEFAULT 'activo'");
  }
  if (!ticketColNames.has('cancelado_motivo')) {
    db.exec('ALTER TABLE tickets ADD COLUMN cancelado_motivo TEXT');
  }
  if (!ticketColNames.has('cancelado_at')) {
    db.exec('ALTER TABLE tickets ADD COLUMN cancelado_at TEXT');
  }
  if (!ticketColNames.has('cancelado_by')) {
    db.exec('ALTER TABLE tickets ADD COLUMN cancelado_by INTEGER REFERENCES users(id)');
  }
  if (!ticketColNames.has('idempotency_key')) {
    db.exec('ALTER TABLE tickets ADD COLUMN idempotency_key TEXT');
  }
  if (!ticketColNames.has('idempotency_fingerprint')) {
    db.exec('ALTER TABLE tickets ADD COLUMN idempotency_fingerprint TEXT');
  }
  if (!ticketColNames.has('pdf_stale')) {
    db.exec('ALTER TABLE tickets ADD COLUMN pdf_stale INTEGER NOT NULL DEFAULT 0');
  }
  if (!ticketColNames.has('pdf_rendered_estado')) {
    db.exec('ALTER TABLE tickets ADD COLUMN pdf_rendered_estado TEXT');
    db.exec(
      "UPDATE tickets SET pdf_rendered_estado = COALESCE(estado, 'activo') WHERE pdf_path IS NOT NULL AND pdf_rendered_estado IS NULL"
    );
  }
  if (!ticketColNames.has('loyalty_delta')) {
    db.exec('ALTER TABLE tickets ADD COLUMN loyalty_delta INTEGER NOT NULL DEFAULT 0');
  }
  if (!ticketColNames.has('loyalty_prev_counter')) {
    db.exec('ALTER TABLE tickets ADD COLUMN loyalty_prev_counter INTEGER');
  }
  if (!ticketColNames.has('loyalty_prev_reward')) {
    db.exec('ALTER TABLE tickets ADD COLUMN loyalty_prev_reward INTEGER');
  }
  if (!ticketColNames.has('loyalty_prev_voided_legacy_count')) {
    db.exec('ALTER TABLE tickets ADD COLUMN loyalty_prev_voided_legacy_count INTEGER');
  }
  if (!ticketColNames.has('loyalty_prev_earned_threshold')) {
    db.exec('ALTER TABLE tickets ADD COLUMN loyalty_prev_earned_threshold INTEGER');
  }
  if (!ticketColNames.has('created_at')) {
    db.exec('ALTER TABLE tickets ADD COLUMN created_at TEXT');
  }
  if (!ticketColNames.has('saldo_a_favor_aplicado')) {
    db.exec('ALTER TABLE tickets ADD COLUMN saldo_a_favor_aplicado REAL NOT NULL DEFAULT 0');
  }

  const cashAdjCols = db.prepare('PRAGMA table_info(cash_adjustments)').all() as { name: string }[];
  const cashAdjColNames = new Set(cashAdjCols.map((c) => c.name));
  if (!cashAdjColNames.has('idempotency_key')) {
    db.exec('ALTER TABLE cash_adjustments ADD COLUMN idempotency_key TEXT');
  }
  if (!cashAdjColNames.has('idempotency_fingerprint')) {
    db.exec('ALTER TABLE cash_adjustments ADD COLUMN idempotency_fingerprint TEXT');
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_adjustments_idempotency_key ON cash_adjustments(idempotency_key) WHERE idempotency_key IS NOT NULL'
  );

  // v1.6.18: Idempotency key & SHA-256 fingerprint on clinic expenses
  const expCols = db.prepare('PRAGMA table_info(expenses)').all() as { name: string }[];
  const expColNames = new Set(expCols.map((c) => c.name));
  if (!expColNames.has('idempotency_key')) {
    db.exec('ALTER TABLE expenses ADD COLUMN idempotency_key TEXT');
  }
  if (!expColNames.has('idempotency_fingerprint')) {
    db.exec('ALTER TABLE expenses ADD COLUMN idempotency_fingerprint TEXT');
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_idempotency_key ON expenses(idempotency_key) WHERE idempotency_key IS NOT NULL'
  );

  const docCols = db.prepare('PRAGMA table_info(documents)').all() as { name: string }[];
  const docColNames = new Set(docCols.map((c) => c.name));
  if (!docColNames.has('autoriza_fotos')) {
    db.exec('ALTER TABLE documents ADD COLUMN autoriza_fotos INTEGER');
  }
  if (!docColNames.has('autoriza_publicidad')) {
    db.exec('ALTER TABLE documents ADD COLUMN autoriza_publicidad INTEGER');
  }

  const debtCols = db.prepare('PRAGMA table_info(debt_payments)').all() as { name: string }[];
  const debtColNames = new Set(debtCols.map((c) => c.name));
  if (!debtColNames.has('idempotency_key')) {
    db.exec('ALTER TABLE debt_payments ADD COLUMN idempotency_key TEXT');
  }
  if (!debtColNames.has('idempotency_fingerprint')) {
    db.exec('ALTER TABLE debt_payments ADD COLUMN idempotency_fingerprint TEXT');
  }
  if (!debtColNames.has('estado')) {
    db.exec("ALTER TABLE debt_payments ADD COLUMN estado TEXT NOT NULL DEFAULT 'activo'");
  }
  if (!debtColNames.has('revertido_at')) {
    db.exec('ALTER TABLE debt_payments ADD COLUMN revertido_at TEXT');
  }
  if (!debtColNames.has('revertido_motivo')) {
    db.exec('ALTER TABLE debt_payments ADD COLUMN revertido_motivo TEXT');
  }
  if (!debtColNames.has('credito_convertido')) {
    db.exec('ALTER TABLE debt_payments ADD COLUMN credito_convertido REAL NOT NULL DEFAULT 0');
  }
  if (!debtColNames.has('reembolsado')) {
    db.exec('ALTER TABLE debt_payments ADD COLUMN reembolsado REAL NOT NULL DEFAULT 0');
  }

  // v1.6.17 #1: One-time deterministic backfill of per-abono credito_convertido & reembolsado
  // on pre-existing unallocated general abonos (ticket_id IS NULL) so prior resolutions are never
  // double-counted as excess when voiding future tickets paid partially/fully with saldo_a_favor.
  const debtResFlag = db
    .prepare("SELECT value FROM app_settings WHERE key = 'migration_v1617_debt_payments_resolution_backfill'")
    .get() as { value: string } | undefined;
  if (!debtResFlag || debtResFlag.value !== '1') {
    const backfillDebtResTx = db.transaction(() => {
      const toCentsDb = (v: unknown) => Math.max(0, Math.round((Number(v) || 0) * 100));
      const patientIds = (
        db
          .prepare(
            `SELECT DISTINCT patient_id
             FROM debt_payments
             WHERE ticket_id IS NULL AND COALESCE(estado, 'activo') = 'activo'`
          )
          .all() as Array<{ patient_id: number }>
      ).map((r) => r.patient_id);

      const updDebtRes = db.prepare(
        'UPDATE debt_payments SET credito_convertido = ?, reembolsado = ? WHERE id = ?'
      );

      for (const pid of patientIds) {
        const patRow = db
          .prepare('SELECT COALESCE(saldo_a_favor, 0) AS saldo_a_favor FROM patients WHERE id = ?')
          .get(pid) as { saldo_a_favor: number } | undefined;
        if (!patRow) continue;

        const appliedTicketsRow = db
          .prepare(
            `SELECT COALESCE(SUM(COALESCE(saldo_a_favor_aplicado, 0)), 0) AS applied
             FROM tickets
             WHERE patient_id = ? AND COALESCE(estado, 'activo') != 'cancelado'`
          )
          .get(pid) as { applied: number };
        const directCreditRefundRow = db
          .prepare(
            `SELECT COALESCE(SUM(monto), 0) AS direct_refunded
             FROM cash_adjustments
             WHERE patient_id = ? AND tipo = 'devolucion_saldo' AND ticket_id IS NULL`
          )
          .get(pid) as { direct_refunded: number };
        const voidOverflowRefundRow = db
          .prepare(
            `SELECT COALESCE(SUM(monto), 0) AS void_refunded
             FROM cash_adjustments
             WHERE patient_id = ? AND tipo = 'devolucion_saldo' AND ticket_id IS NOT NULL`
          )
          .get(pid) as { void_refunded: number };

        let remainingVoidRefundCents = toCentsDb(voidOverflowRefundRow.void_refunded);
        let remainingCreditCents =
          toCentsDb(patRow.saldo_a_favor) +
          toCentsDb(appliedTicketsRow.applied) +
          toCentsDb(directCreditRefundRow.direct_refunded);

        if (remainingVoidRefundCents <= 0 && remainingCreditCents <= 0) continue;

        const abonoRows = db
          .prepare(
            `SELECT id, monto,
                    COALESCE(credito_convertido, 0) AS credito_convertido,
                    COALESCE(reembolsado, 0) AS reembolsado
             FROM debt_payments
             WHERE patient_id = ? AND ticket_id IS NULL AND COALESCE(estado, 'activo') = 'activo'
             ORDER BY id ASC`
          )
          .all(pid) as Array<{
          id: number;
          monto: number;
          credito_convertido: number;
          reembolsado: number;
        }>;

        for (const ab of abonoRows) {
          const montoCents = toCentsDb(ab.monto);
          let convCents = toCentsDb(ab.credito_convertido);
          let refCents = toCentsDb(ab.reembolsado);
          let availCents = Math.max(0, montoCents - convCents - refCents);
          if (availCents <= 0) continue;

          if (remainingVoidRefundCents > 0) {
            const takeRef = Math.min(availCents, remainingVoidRefundCents);
            refCents += takeRef;
            availCents -= takeRef;
            remainingVoidRefundCents -= takeRef;
          }
          if (availCents > 0 && remainingCreditCents > 0) {
            const takeCred = Math.min(availCents, remainingCreditCents);
            convCents += takeCred;
            availCents -= takeCred;
            remainingCreditCents -= takeCred;
          }

          updDebtRes.run(
            Math.round(convCents) / 100,
            Math.round(refCents) / 100,
            ab.id
          );
        }
      }

      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v1617_debt_payments_resolution_backfill', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
    });
    backfillDebtResTx();
  }

  // W06 (v1.6.7): Upgrade whatsapp_logs to track provider_status & expanded status CHECK constraint
  // ('pending', 'held', 'sent', 'delivered', 'error', 'skipped') while preserving all existing rows.
  const waTableDdl = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'whatsapp_logs'")
    .get() as { sql?: string } | undefined;
  const waCols = db.prepare('PRAGMA table_info(whatsapp_logs)').all() as { name: string }[];
  const waColNames = new Set(waCols.map((c) => c.name));
  if (
    waTableDdl?.sql &&
    (!waColNames.has('provider_status') ||
      !waTableDdl.sql.includes("'held'") ||
      !waTableDdl.sql.includes("'pending'") ||
      !waTableDdl.sql.includes("'delivered'"))
  ) {
    const migrateWaTx = db.transaction(() => {
      const hasProviderCol = waColNames.has('provider_status');
      db.exec(`
        CREATE TABLE whatsapp_logs_v167 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          patient_id INTEGER REFERENCES patients(id) ON DELETE SET NULL,
          patient_name TEXT NOT NULL,
          phone TEXT NOT NULL,
          rule_type TEXT NOT NULL,
          cycle_key TEXT NOT NULL,
          template_name TEXT NOT NULL,
          status TEXT CHECK(status IN ('pending', 'held', 'sent', 'delivered', 'error', 'skipped')) NOT NULL,
          provider_status TEXT,
          meta_message_id TEXT,
          error_message TEXT,
          estimated_cost_mxn REAL DEFAULT 0,
          sent_at TEXT DEFAULT (datetime('now', 'localtime'))
        );
        INSERT INTO whatsapp_logs_v167
          (id, patient_id, patient_name, phone, rule_type, cycle_key, template_name, status, provider_status, meta_message_id, error_message, estimated_cost_mxn, sent_at)
        SELECT id, patient_id, patient_name, phone, rule_type, cycle_key, template_name, status,
          ${hasProviderCol ? 'provider_status' : 'NULL'},
          meta_message_id, error_message, estimated_cost_mxn, sent_at
        FROM whatsapp_logs;
        DROP TABLE whatsapp_logs;
        ALTER TABLE whatsapp_logs_v167 RENAME TO whatsapp_logs;
      `);
    });
    migrateWaTx();
  }

  const apptCols = db.prepare('PRAGMA table_info(appointments)').all() as { name: string }[];
  const apptColNames = new Set(apptCols.map((c) => c.name));
  if (!apptColNames.has('external_uid')) {
    db.exec('ALTER TABLE appointments ADD COLUMN external_uid TEXT');
  }
  if (!apptColNames.has('sync_conflict')) {
    db.exec('ALTER TABLE appointments ADD COLUMN sync_conflict INTEGER NOT NULL DEFAULT 0');
  }
  if (!apptColNames.has('sync_conflict_reason')) {
    db.exec('ALTER TABLE appointments ADD COLUMN sync_conflict_reason TEXT');
  }
  if (!apptColNames.has('external_notes')) {
    db.exec('ALTER TABLE appointments ADD COLUMN external_notes TEXT');
  }

  const visitCols = db.prepare('PRAGMA table_info(visits)').all() as { name: string }[];
  const visitColNames = new Set(visitCols.map((c) => c.name));
  if (!visitColNames.has('pedigrafia')) {
    db.exec('ALTER TABLE visits ADD COLUMN pedigrafia TEXT');
  }
  if (!visitColNames.has('estudio_biomecanico')) {
    db.exec('ALTER TABLE visits ADD COLUMN estudio_biomecanico TEXT');
  }
  if (!visitColNames.has('pie_diabetico_json')) {
    db.exec('ALTER TABLE visits ADD COLUMN pie_diabetico_json TEXT');
  }
  if (!visitColNames.has('glucosa_capilar')) {
    db.exec('ALTER TABLE visits ADD COLUMN glucosa_capilar REAL');
  }
  if (!visitColNames.has('presion_arterial')) {
    db.exec('ALTER TABLE visits ADD COLUMN presion_arterial TEXT');
  }
  if (!visitColNames.has('dolor_eva')) {
    db.exec('ALTER TABLE visits ADD COLUMN dolor_eva INTEGER');
  }
  if (!visitColNames.has('lesion_largo_cm')) {
    db.exec('ALTER TABLE visits ADD COLUMN lesion_largo_cm REAL');
  }
  if (!visitColNames.has('lesion_ancho_cm')) {
    db.exec('ALTER TABLE visits ADD COLUMN lesion_ancho_cm REAL');
  }
  if (!visitColNames.has('lesion_profundidad_cm')) {
    db.exec('ALTER TABLE visits ADD COLUMN lesion_profundidad_cm REAL');
  }
  if (!visitColNames.has('created_at')) {
    db.exec('ALTER TABLE visits ADD COLUMN created_at TEXT');
  }
  if (!visitColNames.has('estado_clinico')) {
    db.exec("ALTER TABLE visits ADD COLUMN estado_clinico TEXT NOT NULL DEFAULT 'historica'");
  }
  if (!visitColNames.has('signed_by')) {
    db.exec('ALTER TABLE visits ADD COLUMN signed_by INTEGER REFERENCES users(id)');
  }
  if (!visitColNames.has('signed_at')) {
    db.exec('ALTER TABLE visits ADD COLUMN signed_at TEXT');
  }
  if (!visitColNames.has('amended_at')) {
    db.exec('ALTER TABLE visits ADD COLUMN amended_at TEXT');
  }
  if (!visitColNames.has('amended_by')) {
    db.exec('ALTER TABLE visits ADD COLUMN amended_by INTEGER REFERENCES users(id)');
  }
  if (!visitColNames.has('anulada')) {
    db.exec('ALTER TABLE visits ADD COLUMN anulada INTEGER NOT NULL DEFAULT 0');
  }
  if (!visitColNames.has('anulada_motivo')) {
    db.exec('ALTER TABLE visits ADD COLUMN anulada_motivo TEXT');
  }
  if (!visitColNames.has('anulada_at')) {
    db.exec('ALTER TABLE visits ADD COLUMN anulada_at TEXT');
  }
  if (!visitColNames.has('anulada_by')) {
    db.exec('ALTER TABLE visits ADD COLUMN anulada_by INTEGER REFERENCES users(id)');
  }
  if (!visitColNames.has('clinical_revision')) {
    db.exec('ALTER TABLE visits ADD COLUMN clinical_revision INTEGER NOT NULL DEFAULT 1');
  }
  if (!visitColNames.has('referral_issuance_id')) {
    db.exec('ALTER TABLE visits ADD COLUMN referral_issuance_id TEXT');
  }
  if (!visitColNames.has('idempotency_key')) {
    db.exec('ALTER TABLE visits ADD COLUMN idempotency_key TEXT');
  }
  if (!visitColNames.has('idempotency_hash')) {
    db.exec('ALTER TABLE visits ADD COLUMN idempotency_hash TEXT');
  }
  if (!visitColNames.has('consent_document_id')) {
    db.exec('ALTER TABLE visits ADD COLUMN consent_document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL');
  }
  if (!visitColNames.has('foto_consent_status')) {
    db.exec('ALTER TABLE visits ADD COLUMN foto_consent_status TEXT');
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_visits_idempotency_key ON visits(idempotency_key) WHERE idempotency_key IS NOT NULL'
  );

  // Reconcile any legacy pre-v1.5.3 rows that were previously stamped as 'firmada' without a signer
  // or given a fabricated 12:00:00 timestamp so legacy records honestly show as 'historica' (date-only).
  db.exec(
    `UPDATE visits
     SET estado_clinico = 'historica'
     WHERE estado_clinico = 'firmada' AND signed_by IS NULL AND signed_at IS NULL`
  );
  db.exec(
    `UPDATE visits
     SET created_at = NULL
     WHERE estado_clinico = 'historica' AND signed_at IS NULL AND created_at = fecha || ' 12:00:00'`
  );

  // Ensure the titular podologa account displays Dinorah Salas Blancarte
  db.prepare(
    "UPDATE users SET nombre_completo = 'Dinorah Salas Blancarte' WHERE username = 'podologa' AND nombre_completo = 'Podóloga Titular'"
  ).run();

  // Upgrade podograma_finding_resolutions if created by v1.6.0/v1.6.1 (adding finding_key + UNIQUE(patient_id, finding_key))
  const resTableDdl = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'podograma_finding_resolutions'"
    )
    .get() as { sql?: string } | undefined;
  const resCols = db
    .prepare('PRAGMA table_info(podograma_finding_resolutions)')
    .all() as { name: string }[];
  const resColNames = new Set(resCols.map((c) => c.name));
  if (resTableDdl?.sql && (!resColNames.has('finding_key') || !resTableDdl.sql.includes('persistente'))) {
    const migrateResTx = db.transaction(() => {
      const hasKeyCol = resColNames.has('finding_key');
      db.exec(`
        CREATE TABLE podograma_finding_resolutions_v162 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
          finding_key TEXT NOT NULL,
          foot TEXT CHECK(foot IN ('izquierdo', 'derecho')) NOT NULL,
          view TEXT CHECK(view IN ('dorsal', 'plantar')) NOT NULL,
          zone TEXT NOT NULL,
          finding_type TEXT NOT NULL,
          status TEXT CHECK(status IN ('resuelto', 'reabierto', 'persistente', 'pendiente_reevaluacion')) NOT NULL DEFAULT 'resuelto',
          resolved_by INTEGER REFERENCES users(id),
          resolved_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
          source_visit_id INTEGER REFERENCES visits(id) ON DELETE SET NULL,
          nota TEXT,
          UNIQUE(patient_id, finding_key)
        );
        INSERT INTO podograma_finding_resolutions_v162
          (id, patient_id, finding_key, foot, view, zone, finding_type, status, resolved_by, resolved_at, source_visit_id, nota)
        SELECT id, patient_id,
          ${hasKeyCol ? "COALESCE(NULLIF(TRIM(finding_key), ''), foot || '|' || view || '|' || LOWER(TRIM(zone)) || '|' || finding_type)" : "foot || '|' || view || '|' || LOWER(TRIM(zone)) || '|' || finding_type"},
          foot, view, zone, finding_type, status, resolved_by, resolved_at, source_visit_id, nota
        FROM podograma_finding_resolutions;
        DROP TABLE podograma_finding_resolutions;
        ALTER TABLE podograma_finding_resolutions_v162 RENAME TO podograma_finding_resolutions;
      `);
    });
    migrateResTx();
  }

  // Add optional anatomical linkage columns to visit_photos (v1.6.2)
  const photoCols = db.prepare('PRAGMA table_info(visit_photos)').all() as { name: string }[];
  const photoColNames = new Set(photoCols.map((c) => c.name));
  if (!photoColNames.has('finding_key')) {
    db.exec('ALTER TABLE visit_photos ADD COLUMN finding_key TEXT');
  }
  if (!photoColNames.has('anatomical_zone')) {
    db.exec('ALTER TABLE visit_photos ADD COLUMN anatomical_zone TEXT');
  }
  if (!photoColNames.has('finding_link_review_needed')) {
    db.exec('ALTER TABLE visit_photos ADD COLUMN finding_link_review_needed INTEGER NOT NULL DEFAULT 0');
  }
  if (!photoColNames.has('finding_link_review_reason')) {
    db.exec('ALTER TABLE visit_photos ADD COLUMN finding_link_review_reason TEXT');
  }
  if (!photoColNames.has('operation_id')) {
    db.exec('ALTER TABLE visit_photos ADD COLUMN operation_id TEXT');
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_visit_photos_operation_id ON visit_photos(operation_id) WHERE operation_id IS NOT NULL'
  );

  // v1.6.17 #6: Idempotency operation_id on photo_comparisons & inventory_movements
  const compCols = db.prepare('PRAGMA table_info(photo_comparisons)').all() as { name: string }[];
  const compColNames = new Set(compCols.map((c) => c.name));
  if (!compColNames.has('operation_id')) {
    db.exec('ALTER TABLE photo_comparisons ADD COLUMN operation_id TEXT');
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_photo_comparisons_operation_id ON photo_comparisons(operation_id) WHERE operation_id IS NOT NULL'
  );

  const movCols = db.prepare('PRAGMA table_info(inventory_movements)').all() as { name: string }[];
  const movColNames = new Set(movCols.map((c) => c.name));
  if (!movColNames.has('operation_id')) {
    db.exec('ALTER TABLE inventory_movements ADD COLUMN operation_id TEXT');
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_movements_operation_id ON inventory_movements(operation_id) WHERE operation_id IS NOT NULL'
  );

  // C06: Upgrade clinical_referral_followups to versioned schema with referral_text_hash + referral_snapshot
  const refTableDdl = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'clinical_referral_followups'"
    )
    .get() as { sql?: string } | undefined;
  const refCols = db
    .prepare('PRAGMA table_info(clinical_referral_followups)')
    .all() as { name: string }[];
  const refColNames = new Set(refCols.map((c) => c.name));
  if (refTableDdl?.sql && (!refColNames.has('referral_text_hash') || !refColNames.has('referral_version'))) {
    const migrateRefTx = db.transaction(() => {
      db.exec(`
        CREATE TABLE clinical_referral_followups_v164 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
          visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
          referral_version INTEGER NOT NULL DEFAULT 1,
          referral_text_hash TEXT,
          referral_snapshot TEXT,
          status TEXT CHECK(status IN ('pendiente', 'atendida', 'cerrada')) NOT NULL DEFAULT 'pendiente',
          outcome_note TEXT,
          updated_by INTEGER REFERENCES users(id),
          updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
          UNIQUE(patient_id, visit_id, referral_version)
        );
        INSERT INTO clinical_referral_followups_v164
          (id, patient_id, visit_id, referral_version, referral_text_hash, referral_snapshot, status, outcome_note, updated_by, updated_at)
        SELECT id, patient_id, visit_id, 1, NULL, NULL, status, outcome_note, updated_by, updated_at
        FROM clinical_referral_followups;
        DROP TABLE clinical_referral_followups;
        ALTER TABLE clinical_referral_followups_v164 RENAME TO clinical_referral_followups;
      `);
    });
    migrateRefTx();
  }
  // Backfill referral_text_hash & referral_snapshot for any pre-v1.6.4 rows missing hash
  const unhashedReferrals = db
    .prepare(
      `SELECT f.id, v.referencia_medica
       FROM clinical_referral_followups f
       INNER JOIN visits v ON v.id = f.visit_id
       WHERE f.referral_text_hash IS NULL AND v.referencia_medica IS NOT NULL AND TRIM(v.referencia_medica) != ''`
    )
    .all() as Array<{ id: number; referencia_medica: string }>;
  if (unhashedReferrals.length > 0) {
    const updateHashStmt = db.prepare(
      'UPDATE clinical_referral_followups SET referral_text_hash = ?, referral_snapshot = ? WHERE id = ?'
    );
    const backfillHashTx = db.transaction(() => {
      for (const r of unhashedReferrals) {
        updateHashStmt.run(computeReferralTextHash(r.referencia_medica), r.referencia_medica.trim(), r.id);
      }
    });
    backfillHashTx();
  }

  // C06 (v1.6.9): Explicit referral_issuance_id on visits and clinical_referral_followups
  // so re-issuing identical referral text after closing an older referral starts a brand-new pending cycle
  // while preserving every prior closed outcome.
  const refColsAfter = db
    .prepare('PRAGMA table_info(clinical_referral_followups)')
    .all() as { name: string }[];
  const refColNamesAfter = new Set(refColsAfter.map((c) => c.name));
  if (!refColNamesAfter.has('referral_issuance_id')) {
    db.exec('ALTER TABLE clinical_referral_followups ADD COLUMN referral_issuance_id TEXT');
  }

  const visitsMissingIssuance = db
    .prepare(
      `SELECT id, referencia_medica FROM visits
       WHERE referral_issuance_id IS NULL
         AND referencia_medica IS NOT NULL
         AND TRIM(referencia_medica) != ''`
    )
    .all() as Array<{ id: number; referencia_medica: string }>;
  const followupsMissingIssuance = db
    .prepare(
      `SELECT id, visit_id, referral_version, referral_text_hash, referral_snapshot
       FROM clinical_referral_followups
       WHERE referral_issuance_id IS NULL`
    )
    .all() as Array<{
    id: number;
    visit_id: number;
    referral_version: number;
    referral_text_hash: string | null;
    referral_snapshot: string | null;
  }>;

  if (visitsMissingIssuance.length > 0 || followupsMissingIssuance.length > 0) {
    const updVisitIss = db.prepare('UPDATE visits SET referral_issuance_id = ? WHERE id = ?');
    const updFupIss = db.prepare(
      'UPDATE clinical_referral_followups SET referral_issuance_id = ? WHERE id = ?'
    );
    const backfillIssTx = db.transaction(() => {
      for (const v of visitsMissingIssuance) {
        const h = computeReferralTextHash(v.referencia_medica).slice(0, 12);
        updVisitIss.run(`legacy-v${v.id}-${h}`, v.id);
      }
      const seenKeys = new Set<string>();
      for (const f of followupsMissingIssuance) {
        const h =
          (f.referral_text_hash && f.referral_text_hash.slice(0, 12)) ||
          (f.referral_snapshot ? computeReferralTextHash(f.referral_snapshot).slice(0, 12) : `ver${f.referral_version}`);
        let candidate = `legacy-v${f.visit_id}-${h}`;
        if (seenKeys.has(`${f.visit_id}|${candidate}`)) {
          candidate = `legacy-v${f.visit_id}-${h}-v${f.referral_version}`;
        }
        seenKeys.add(`${f.visit_id}|${candidate}`);
        updFupIss.run(candidate, f.id);
      }
    });
    backfillIssTx();
  }

  // C03: One-time backfill assigning persistent lesion_id to legacy podograma markers lacking lesion_id,
  // processing COMPLETED visits FIRST so an older unsigned draft can NEVER steal slot 1 from a completed visit,
  // and remapping BOTH podograma_finding_resolutions.finding_key AND visit_photos.finding_key atomically.
  const lesionFlag = db
    .prepare("SELECT value FROM app_settings WHERE key = 'migration_v164_lesion_ids_done'")
    .get() as { value: string } | undefined;
  if (!lesionFlag || lesionFlag.value !== '1') {
    const backfillLesionTx = db.transaction(() => {
      const patientIds = (
        db
          .prepare("SELECT DISTINCT patient_id FROM visits WHERE podograma_json IS NOT NULL AND podograma_json != ''")
          .all() as Array<{ patient_id: number }>
      ).map((r) => r.patient_id);

      const updateVisitPod = db.prepare('UPDATE visits SET podograma_json = ? WHERE id = ?');
      const selectRes = db.prepare(
        'SELECT id, finding_key, source_visit_id, foot, view, zone, finding_type FROM podograma_finding_resolutions WHERE patient_id = ?'
      );
      const updateResKey = db.prepare(
        'UPDATE OR IGNORE podograma_finding_resolutions SET finding_key = ? WHERE id = ?'
      );
      const selectPhotos = db.prepare(
        "SELECT id, visit_id, finding_key FROM visit_photos WHERE patient_id = ? AND finding_key IS NOT NULL AND TRIM(finding_key) != '' AND finding_key NOT LIKE 'lesion:%'"
      );
      const updatePhotoKey = db.prepare('UPDATE visit_photos SET finding_key = ? WHERE id = ?');

      const assignForVisitList = (
        pid: number,
        visitList: Array<{ id: number; fecha: string; podograma_json: string | null }>,
        recordLegacyMaps: boolean,
        legacyKeyToLesionKey: Map<string, string>,
        visitMarkerMap: Map<string, string[]>
      ) => {
        const knownClusters: Array<{
          lesionId: string;
          legacyKey: string;
          foot: string;
          view: string;
          zoneNorm: string;
          type: string;
          x: number;
          y: number;
        }> = [];
        const slotCounters = new Map<string, number>();

        for (const v of visitList) {
          if (!v.podograma_json) continue;
          let parsed: { markers?: Array<Record<string, unknown>>; observaciones?: string } | null = null;
          try {
            parsed = JSON.parse(v.podograma_json) as {
              markers?: Array<Record<string, unknown>>;
              observaciones?: string;
            };
          } catch {
            continue;
          }
          if (!parsed || !Array.isArray(parsed.markers) || parsed.markers.length === 0) continue;

          let changed = false;
          const claimedInVisit = new Set<string>();

          for (let idx = 0; idx < parsed.markers.length; idx++) {
            const m = parsed.markers[idx];
            if (!m || typeof m !== 'object') continue;
            const foot = String(m.foot || '');
            const view = String(m.view || '');
            const type = String(m.type || '');
            const x = Number(m.x);
            const y = Number(m.y);
            if (!foot || !view || !type || !Number.isFinite(x) || !Number.isFinite(y)) continue;
            const zoneNorm = String(m.zone || 'Zona marcada').trim().replace(/\s+/g, ' ').toLowerCase();
            const baseLegacy = `${foot}|${view}|${zoneNorm}|${type}`;

            const existingLesionId =
              typeof m.lesion_id === 'string' && m.lesion_id.trim() ? m.lesion_id.trim() : null;
            let resolvedLesionId: string;
            if (existingLesionId) {
              resolvedLesionId = existingLesionId;
              claimedInVisit.add(existingLesionId);
            } else {
              // Spatial match against earlier known legacy clusters within <= 10%
              let matchedCluster: (typeof knownClusters)[number] | null = null;
              let bestDist = Infinity;
              for (const c of knownClusters) {
                if (
                  c.foot === foot &&
                  c.view === view &&
                  c.zoneNorm === zoneNorm &&
                  c.type === type &&
                  !claimedInVisit.has(c.lesionId)
                ) {
                  const dist = Math.hypot(c.x - x, c.y - y);
                  if (dist <= 10 && dist < bestDist) {
                    bestDist = dist;
                    matchedCluster = c;
                  }
                }
              }

              if (matchedCluster) {
                resolvedLesionId = matchedCluster.lesionId;
                m.lesion_id = resolvedLesionId;
                matchedCluster.x = x;
                matchedCluster.y = y;
                claimedInVisit.add(resolvedLesionId);
                changed = true;
              } else {
                const slot = (slotCounters.get(baseLegacy) ?? 0) + 1;
                slotCounters.set(baseLegacy, slot);
                const legacyKey = slot === 1 ? baseLegacy : `${baseLegacy}#${slot}`;
                const digest = crypto
                  .createHash('sha1')
                  .update(`${pid}|${v.id}|${idx}|${baseLegacy}|${x.toFixed(1)},${y.toFixed(1)}`)
                  .digest('hex')
                  .slice(0, 10);
                resolvedLesionId = `leg-${v.id}-${digest}`;
                m.lesion_id = resolvedLesionId;
                claimedInVisit.add(resolvedLesionId);
                knownClusters.push({
                  lesionId: resolvedLesionId,
                  legacyKey,
                  foot,
                  view,
                  zoneNorm,
                  type,
                  x,
                  y,
                });
                if (recordLegacyMaps) {
                  legacyKeyToLesionKey.set(legacyKey, `lesion:${resolvedLesionId}`);
                }
                changed = true;
              }
            }

            const vmKey = `${v.id}|${baseLegacy}`;
            const list = visitMarkerMap.get(vmKey) ?? [];
            list.push(`lesion:${resolvedLesionId}`);
            visitMarkerMap.set(vmKey, list);
          }

          if (changed) {
            updateVisitPod.run(JSON.stringify(parsed), v.id);
          }
        }
      };

      for (const pid of patientIds) {
        const legacyKeyToLesionKey = new Map<string, string>();
        const visitMarkerMap = new Map<string, string[]>();

        // 1) Completed visits FIRST — never let an older draft steal slot 1!
        const completedVisits = db
          .prepare(
            `SELECT id, fecha, podograma_json FROM visits
             WHERE patient_id = ? AND ${COMPLETED_VISIT_CONDITION}
             ORDER BY fecha ASC, id ASC`
          )
          .all(pid) as Array<{ id: number; fecha: string; podograma_json: string | null }>;
        assignForVisitList(pid, completedVisits, true, legacyKeyToLesionKey, visitMarkerMap);

        // 2) Draft/void visits AFTER completed visits, without polluting completed-visit legacy slot map
        const nonCompletedVisits = db
          .prepare(
            `SELECT id, fecha, podograma_json FROM visits
             WHERE patient_id = ? AND NOT (${COMPLETED_VISIT_CONDITION})
             ORDER BY fecha ASC, id ASC`
          )
          .all(pid) as Array<{ id: number; fecha: string; podograma_json: string | null }>;
        assignForVisitList(pid, nonCompletedVisits, false, legacyKeyToLesionKey, visitMarkerMap);

        // 3) Remap podograma_finding_resolutions (preferring source_visit_id match, then legacyKey map)
        const resRows = selectRes.all(pid) as Array<{
          id: number;
          finding_key: string;
          source_visit_id: number | null;
          foot: string;
          view: string;
          zone: string;
          finding_type: string;
        }>;
        for (const rr of resRows) {
          if (rr.finding_key.startsWith('lesion:')) continue;
          let mapped: string | undefined;
          if (rr.source_visit_id) {
            const zoneNorm = rr.zone.trim().replace(/\s+/g, ' ').toLowerCase();
            const candidates = visitMarkerMap.get(
              `${rr.source_visit_id}|${rr.foot}|${rr.view}|${zoneNorm}|${rr.finding_type}`
            );
            if (candidates && candidates.length === 1) {
              mapped = candidates[0];
            }
          }
          if (!mapped) {
            mapped = legacyKeyToLesionKey.get(rr.finding_key);
          }
          if (mapped) {
            updateResKey.run(mapped, rr.id);
          }
        }

        // 4) C03: Remap visit_photos.finding_key strictly by historical cluster mapping (NEVER by Visit marker array index!)
        const photoRows = selectPhotos.all(pid) as Array<{
          id: number;
          visit_id: number;
          finding_key: string;
        }>;
        const ambiguousV164PhotoIds: number[] = [];
        for (const ph of photoRows) {
          const slotMatch = /^(.*)#(\d+)$/.exec(ph.finding_key);
          const baseKey = slotMatch ? slotMatch[1] : ph.finding_key;
          const visitCandidates = visitMarkerMap.get(`${ph.visit_id}|${baseKey}`) ?? [];
          const normalizedLookupKey =
            slotMatch && slotMatch[2] === '1' ? baseKey : ph.finding_key;
          const clusterTarget =
            legacyKeyToLesionKey.get(ph.finding_key) ??
            legacyKeyToLesionKey.get(normalizedLookupKey);

          let mapped: string | undefined;
          if (clusterTarget && visitCandidates.includes(clusterTarget)) {
            mapped = clusterTarget;
          } else if (!slotMatch && visitCandidates.length === 1) {
            mapped = visitCandidates[0];
          } else if (visitCandidates.length > 0) {
            // Ambiguous or unverified slot — leave untouched and record for clinician review (never index by array position!)
            ambiguousV164PhotoIds.push(ph.id);
          }

          if (mapped) {
            updatePhotoKey.run(mapped, ph.id);
          }
        }
        if (ambiguousV164PhotoIds.length > 0) {
          db.prepare(
            `INSERT INTO activity_logs (
              user_id, username, user_name, user_role,
              module, action, entity_type, entity_id, summary, details_json
            ) VALUES (
              NULL, 'system', 'Sistema', NULL,
              'visits', 'migration_v164_ambiguous_photo_links', 'migration', ?, ?, ?
            )`
          ).run(
            pid,
            `Migración de lesiones: ${ambiguousV164PhotoIds.length} foto(s) con vínculo ambiguo en expediente #${pid} se conservaron intactas para revisión.`,
            JSON.stringify({ patientId: pid, ambiguousPhotoIds: ambiguousV164PhotoIds })
          );
        }
      }

      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v164_lesion_ids_done', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
      // C03 (v1.6.11): Mark that this DB ran cluster-safe lesion photo migration directly (not via buggy v1.6.9!)
      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v1610_cluster_safe_applied', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
    });
    backfillLesionTx();
  }

  // Helper for C03 (v1.6.9 / v1.6.10): Repair legacy visit_photos.finding_key strictly by
  // reconstructing each patient's historical completed-visit chronological cluster order (NEVER Visit array position!).
  const runHistoricalClusterPhotoRepair = (auditAction: string, label: string) => {
    const parseMarkers = (jsonStr: string | null) => {
      if (!jsonStr) return [] as Array<{ foot: string; view: string; zoneNorm: string; type: string; lesionId: string }>;
      try {
        const parsed = JSON.parse(jsonStr) as { markers?: Array<Record<string, unknown>> };
        if (!Array.isArray(parsed.markers)) return [];
        const out: Array<{ foot: string; view: string; zoneNorm: string; type: string; lesionId: string }> = [];
        for (const m of parsed.markers) {
          if (!m || typeof m !== 'object') continue;
          const lid = typeof m.lesion_id === 'string' && m.lesion_id.trim() ? m.lesion_id.trim() : '';
          if (!lid) continue;
          out.push({
            foot: String(m.foot || ''),
            view: String(m.view || ''),
            zoneNorm: String(m.zone || 'Zona marcada').trim().replace(/\s+/g, ' ').toLowerCase(),
            type: String(m.type || ''),
            lesionId: lid,
          });
        }
        return out;
      } catch {
        return [];
      }
    };

    const visitCache = new Map<
      number,
      { patientId: number; completed: boolean; markers: ReturnType<typeof parseMarkers> }
    >();
    const getVisitMarkers = (visitId: number) => {
      const cached = visitCache.get(visitId);
      if (cached) return cached;
      const row = db
        .prepare(
          `SELECT patient_id, podograma_json, (${COMPLETED_VISIT_CONDITION}) AS is_completed
           FROM visits WHERE id = ?`
        )
        .get(visitId) as { patient_id: number; podograma_json: string | null; is_completed: number } | undefined;
      const entry = {
        patientId: Number(row?.patient_id ?? 0),
        completed: Boolean(row && row.is_completed === 1),
        markers: parseMarkers(row?.podograma_json ?? null),
      };
      visitCache.set(visitId, entry);
      return entry;
    };

    // Reconstruct per-patient chronological first-seen lesion_id order across COMPLETED visits
    const patientClusterCache = new Map<number, Map<string, string[]>>();
    const getPatientHistoricalClusters = (patientId: number): Map<string, string[]> => {
      const cached = patientClusterCache.get(patientId);
      if (cached) return cached;
      const firstSeenByBase = new Map<string, string[]>();
      const completedRows = db
        .prepare(
          `SELECT podograma_json FROM visits
           WHERE patient_id = ? AND ${COMPLETED_VISIT_CONDITION}
           ORDER BY fecha ASC, id ASC`
        )
        .all(patientId) as Array<{ podograma_json: string | null }>;
      for (const vr of completedRows) {
        const markers = parseMarkers(vr.podograma_json);
        for (const m of markers) {
          const baseKey = `${m.foot}|${m.view}|${m.zoneNorm}|${m.type}`;
          let ordered = firstSeenByBase.get(baseKey);
          if (!ordered) {
            ordered = [];
            firstSeenByBase.set(baseKey, ordered);
          }
          if (!ordered.includes(m.lesionId)) {
            ordered.push(m.lesionId);
          }
        }
      }
      patientClusterCache.set(patientId, firstSeenByBase);
      return firstSeenByBase;
    };

    const ambiguousPhotoIds: number[] = [];

    // Step 1: Repair legacy (non-"lesion:") visit_photos.finding_key rows via historical cluster order
    const legacyPhotos = db
      .prepare(
        `SELECT id, patient_id, visit_id, finding_key FROM visit_photos
         WHERE finding_key IS NOT NULL AND TRIM(finding_key) != '' AND finding_key NOT LIKE 'lesion:%'`
      )
      .all() as Array<{ id: number; patient_id: number; visit_id: number; finding_key: string }>;
    const updPhoto = db.prepare('UPDATE visit_photos SET finding_key = ? WHERE id = ?');

    for (const ph of legacyPhotos) {
      const slotMatch = /^(.*)#(\d+)$/.exec(ph.finding_key);
      const baseKey = slotMatch ? slotMatch[1] : ph.finding_key;
      const slotNumber = slotMatch ? Number(slotMatch[2]) : 1;
      const parts = baseKey.split('|');
      if (parts.length !== 4 || !Number.isInteger(slotNumber) || slotNumber < 1) continue;
      const [foot, view, zoneNorm, type] = parts;
      const visitInfo = getVisitMarkers(ph.visit_id);
      const visitMatches = visitInfo.markers.filter(
        (m) => m.foot === foot && m.view === view && m.zoneNorm === zoneNorm && m.type === type
      );
      const pid = ph.patient_id || visitInfo.patientId;
      const historicalClusters = pid > 0 ? getPatientHistoricalClusters(pid) : new Map<string, string[]>();
      const historicalOrder = historicalClusters.get(baseKey) ?? [];
      const targetLesionId = historicalOrder[slotNumber - 1];

      if (targetLesionId && visitMatches.some((m) => m.lesionId === targetLesionId)) {
        updPhoto.run(`lesion:${targetLesionId}`, ph.id);
      } else if (!slotMatch && visitMatches.length === 1) {
        updPhoto.run(`lesion:${visitMatches[0].lesionId}`, ph.id);
      } else if (visitMatches.length > 0) {
        // Never fall back to raw Visit marker array index! Quarantine for clinician review.
        ambiguousPhotoIds.push(ph.id);
      }
    }

    // Step 2: Repair podograma_finding_resolutions whose finding_key was stolen by a draft
    const resRows = db
      .prepare(
        `SELECT id, patient_id, finding_key, foot, view, zone, finding_type, source_visit_id
         FROM podograma_finding_resolutions
         WHERE source_visit_id IS NOT NULL`
      )
      .all() as Array<{
      id: number;
      patient_id: number;
      finding_key: string;
      foot: string;
      view: string;
      zone: string;
      finding_type: string;
      source_visit_id: number;
    }>;
    const updRes = db.prepare(
      'UPDATE OR IGNORE podograma_finding_resolutions SET finding_key = ? WHERE id = ?'
    );
    const updVisitPhotoByOldKey = db.prepare(
      'UPDATE visit_photos SET finding_key = ? WHERE visit_id = ? AND finding_key = ?'
    );

    for (const rr of resRows) {
      const info = getVisitMarkers(rr.source_visit_id);
      if (!info.completed) continue;
      const currentLid = rr.finding_key.startsWith('lesion:') ? rr.finding_key.slice(7) : null;
      if (currentLid && info.markers.some((m) => m.lesionId === currentLid)) {
        continue; // Already properly attached to this completed visit's lesion!
      }
      const zoneNorm = rr.zone.trim().replace(/\s+/g, ' ').toLowerCase();
      const matches = info.markers.filter(
        (m) =>
          m.foot === rr.foot &&
          m.view === rr.view &&
          m.zoneNorm === zoneNorm &&
          m.type === rr.finding_type
      );
      if (matches.length === 1) {
        const repairedKey = `lesion:${matches[0].lesionId}`;
        updRes.run(repairedKey, rr.id);
        updVisitPhotoByOldKey.run(repairedKey, rr.source_visit_id, rr.finding_key);
      }
    }

    if (ambiguousPhotoIds.length > 0) {
      db.prepare(
        `INSERT INTO activity_logs (
          user_id, username, user_name, user_role,
          module, action, entity_type, entity_id, summary, details_json
        ) VALUES (
          NULL, 'system', 'Sistema', NULL,
          'visits', ?, 'migration', NULL, ?, ?
        )`
      ).run(
        auditAction,
        `Reparación ${label}: ${ambiguousPhotoIds.length} foto(s) con vínculo de lesión ambiguo se conservaron intactas para revisión clínica.`,
        JSON.stringify({ ambiguousPhotoIds })
      );
    }
  };

  // Snapshot pre-existing v1.6.9 / cluster-safe flags BEFORE running v1.6.9/v1.6.10 repair blocks
  // so v1.6.11 can reliably distinguish installations that passed through v1.6.9 from direct/v1.6.8 upgrades!
  const repairV169Flag = db
    .prepare("SELECT value FROM app_settings WHERE key = 'migration_v169_lesion_photo_repair_done'")
    .get() as { value: string } | undefined;
  const clusterSafePreFlag = db
    .prepare("SELECT value FROM app_settings WHERE key = 'migration_v1610_cluster_safe_applied'")
    .get() as { value: string } | undefined;
  const passedThroughBuggyV169 =
    Boolean(repairV169Flag && repairV169Flag.value === '1') &&
    !(clusterSafePreFlag && clusterSafePreFlag.value === '1');

  // C03 (v1.6.9): Non-destructive idempotent repair migration for already-upgraded v1.6.4-v1.6.8 DBs
  if (!repairV169Flag || repairV169Flag.value !== '1') {
    const repairTx = db.transaction(() => {
      runHistoricalClusterPhotoRepair('migration_v169_ambiguous_photo_links', 'v1.6.9');
      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v169_lesion_photo_repair_done', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v1610_cluster_safe_applied', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
    });
    repairTx();
  }

  // C03 (v1.6.10): Dedicated idempotent cluster-ordered photo repair pass for v1.6.8/v1.6.9 DBs
  const repairV1610Flag = db
    .prepare(
      "SELECT value FROM app_settings WHERE key = 'migration_v1610_lesion_photo_cluster_repair_done'"
    )
    .get() as { value: string } | undefined;
  if (!repairV1610Flag || repairV1610Flag.value !== '1') {
    const repairV1610Tx = db.transaction(() => {
      runHistoricalClusterPhotoRepair('migration_v1610_ambiguous_photo_links', 'v1.6.10');
      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v1610_lesion_photo_cluster_repair_done', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
      // Only mark cluster-safe applied if this DB did NOT already run buggy v1.6.9
      if (!passedThroughBuggyV169) {
        db.prepare(
          "INSERT INTO app_settings (key, value) VALUES ('migration_v1610_cluster_safe_applied', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
        ).run();
      }
    });
    repairV1610Tx();
  }

  // C03 (v1.6.11): One-time idempotent review migration for DBs that upgraded through v1.6.9
  // (where reversed multi-lesion Visit-2 photos may have been mapped by array position to the wrong lesion).
  // NEVER blindly swaps lesion links — sets finding_link_review_needed=1 + detailed reason + audit log!
  const v1611PhotoReviewFlag = db
    .prepare(
      "SELECT value FROM app_settings WHERE key = 'migration_v1611_v169_multilesion_photo_review_done'"
    )
    .get() as { value: string } | undefined;
  if (!v1611PhotoReviewFlag || v1611PhotoReviewFlag.value !== '1') {
    const v1611PhotoReviewTx = db.transaction(() => {
      if (passedThroughBuggyV169) {
        type ParsedMarkerWithCoords = {
          foot: string;
          view: string;
          zoneNorm: string;
          type: string;
          lesionId: string;
          x: number;
          y: number;
        };
        const parseMarkersCoords = (jsonStr: string | null): ParsedMarkerWithCoords[] => {
          if (!jsonStr) return [];
          try {
            const parsed = JSON.parse(jsonStr) as { markers?: Array<Record<string, unknown>> };
            if (!Array.isArray(parsed.markers)) return [];
            const out: ParsedMarkerWithCoords[] = [];
            for (const m of parsed.markers) {
              if (!m || typeof m !== 'object') continue;
              const lid = typeof m.lesion_id === 'string' && m.lesion_id.trim() ? m.lesion_id.trim() : '';
              if (!lid) continue;
              out.push({
                foot: String(m.foot || ''),
                view: String(m.view || ''),
                zoneNorm: String(m.zone || 'Zona marcada').trim().replace(/\s+/g, ' ').toLowerCase(),
                type: String(m.type || ''),
                lesionId: lid,
                x: Number(m.x ?? 0),
                y: Number(m.y ?? 0),
              });
            }
            return out;
          } catch {
            return [];
          }
        };

        const candidatePhotos = db
          .prepare(
            `SELECT vp.id, vp.patient_id, vp.visit_id, vp.finding_key, v.podograma_json
             FROM visit_photos vp
             INNER JOIN visits v ON v.id = vp.visit_id
             WHERE vp.finding_key LIKE 'lesion:leg-%'
               AND COALESCE(vp.finding_link_review_needed, 0) = 0
               AND ${completedVisitSql('v')}`
          )
          .all() as Array<{
          id: number;
          patient_id: number;
          visit_id: number;
          finding_key: string;
          podograma_json: string | null;
        }>;

        const patientHistoryCache = new Map<number, Map<string, string[]>>();
        const getPatientHistoryOrder = (pid: number): Map<string, string[]> => {
          const cached = patientHistoryCache.get(pid);
          if (cached) return cached;
          const map = new Map<string, string[]>();
          const vRows = db
            .prepare(
              `SELECT podograma_json FROM visits
               WHERE patient_id = ? AND ${completedVisitSql()}
               ORDER BY fecha ASC, id ASC`
            )
            .all(pid) as Array<{ podograma_json: string | null }>;
          for (const vr of vRows) {
            for (const m of parseMarkersCoords(vr.podograma_json)) {
              const bk = `${m.foot}|${m.view}|${m.zoneNorm}|${m.type}`;
              let list = map.get(bk);
              if (!list) {
                list = [];
                map.set(bk, list);
              }
              if (!list.includes(m.lesionId)) list.push(m.lesionId);
            }
          }
          patientHistoryCache.set(pid, map);
          return map;
        };

        const markPhotoReview = db.prepare(
          'UPDATE visit_photos SET finding_link_review_needed = 1, finding_link_review_reason = ? WHERE id = ?'
        );
        const flaggedPhotos: Array<{
          photoId: number;
          patientId: number;
          visitId: number;
          currentKey: string;
          competingKeys: string[];
        }> = [];

        for (const ph of candidatePhotos) {
          const linkedLid = ph.finding_key.slice('lesion:'.length);
          const visitMarkers = parseMarkersCoords(ph.podograma_json);
          const linkedMarker = visitMarkers.find((m) => m.lesionId === linkedLid);
          if (!linkedMarker) continue;

          const baseKey = `${linkedMarker.foot}|${linkedMarker.view}|${linkedMarker.zoneNorm}|${linkedMarker.type}`;
          const sameGroupOnVisit = visitMarkers.filter(
            (m) => `${m.foot}|${m.view}|${m.zoneNorm}|${m.type}` === baseKey
          );
          if (sameGroupOnVisit.length < 2) continue;

          const visitOrder = sameGroupOnVisit.map((m) => m.lesionId);
          const visitSet = new Set(visitOrder);
          const historicalOrder = (getPatientHistoryOrder(ph.patient_id).get(baseKey) ?? []).filter(
            (lid) => visitSet.has(lid)
          );

          if (historicalOrder.length >= 2 && visitOrder.join(',') !== historicalOrder.join(',')) {
            const competingSummary = sameGroupOnVisit
              .map((m) => `lesion:${m.lesionId} (x=${m.x}, y=${m.y})`)
              .join(' vs ');
            const reason = `Fotografía histórica en zona con múltiples lesiones (${competingSummary}) — confirmar lesión asociada antes de usar en comparativas.`;
            markPhotoReview.run(reason, ph.id);
            flaggedPhotos.push({
              photoId: ph.id,
              patientId: ph.patient_id,
              visitId: ph.visit_id,
              currentKey: ph.finding_key,
              competingKeys: sameGroupOnVisit.map((m) => `lesion:${m.lesionId}`),
            });
          }
        }

        if (flaggedPhotos.length > 0) {
          db.prepare(
            `INSERT INTO activity_logs (
              user_id, username, user_name, user_role,
              module, action, entity_type, entity_id, summary, details_json
            ) VALUES (
              NULL, 'system', 'Sistema', NULL,
              'visits', 'v169_multilesion_photo_review', 'migration', NULL, ?, ?
            )`
          ).run(
            `Revisión fotográfica: ${flaggedPhotos.length} fotografía(s) histórica(s) en zona con múltiples lesiones quedaron retenidas para confirmación clínica.`,
            JSON.stringify({ flaggedPhotos })
          );
        }
      }

      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v1611_v169_multilesion_photo_review_done', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
    });
    v1611PhotoReviewTx();
  }

  // One-time v1.5.5 reconciliation for pre-v1.5.4 unsigned draft side effects:
  // 1) Recalculate patients.consultas_completadas strictly from completed clinical visits.
  // 2) Flag (never silently wipe) any patient with es_vip = 1, vip_manual = 0, unsigned draft(s),
  //    and < 3 completed visits in the current calendar year.
  // 3) Flag any appointment marked 'asistio' whose only linked non-annulled visit(s) are still 'borrador'.
  const reconcileFlag = db
    .prepare("SELECT value FROM app_settings WHERE key = 'migration_v155_draft_reconcile_done'")
    .get() as { value: string } | undefined;

  if (!reconcileFlag || reconcileFlag.value !== '1') {
    const currentYear = new Date().getFullYear();
    const yearStartIso = `${currentYear}-01-01`;
    const yearEndIso = `${currentYear}-12-31`;

    const reconcileTx = db.transaction(() => {
      db.exec(
        `UPDATE patients
         SET consultas_completadas = (
           SELECT COUNT(*) FROM visits v
           WHERE v.patient_id = patients.id AND ${completedVisitSql('v')}
         )`
      );

      const affectedVipPatients = db
        .prepare(
          `SELECT p.id, p.apellidos, p.nombres,
            (SELECT COUNT(*) FROM visits v
             WHERE v.patient_id = p.id
               AND COALESCE(v.anulada, 0) = 0
               AND v.estado_clinico = 'borrador') AS draft_count,
            (SELECT COUNT(*) FROM visits v
             WHERE v.patient_id = p.id
               AND ${completedVisitSql('v')}
               AND v.fecha >= @yearStartIso
               AND v.fecha <= @yearEndIso) AS completed_current_year
           FROM patients p
           WHERE p.es_vip = 1
             AND COALESCE(p.vip_manual, 0) = 0
             AND EXISTS (
               SELECT 1 FROM visits v
               WHERE v.patient_id = p.id
                 AND COALESCE(v.anulada, 0) = 0
                 AND v.estado_clinico = 'borrador'
             )
             AND (
               SELECT COUNT(*) FROM visits v
               WHERE v.patient_id = p.id
                 AND ${completedVisitSql('v')}
                 AND v.fecha >= @yearStartIso
                 AND v.fecha <= @yearEndIso
             ) < 3`
        )
        .all({ yearStartIso, yearEndIso }) as {
        id: number;
        apellidos: string;
        nombres: string;
        draft_count: number;
        completed_current_year: number;
      }[];

      const affectedAppointments = db
        .prepare(
          `SELECT a.id, a.patient_id, a.fecha_hora, p.apellidos, p.nombres
           FROM appointments a
           LEFT JOIN patients p ON p.id = a.patient_id
           WHERE a.estado = 'asistio'
             AND EXISTS (
               SELECT 1 FROM visits v
               WHERE v.appointment_id = a.id
                 AND COALESCE(v.anulada, 0) = 0
                 AND v.estado_clinico = 'borrador'
             )
             AND NOT EXISTS (
               SELECT 1 FROM visits v
               WHERE v.appointment_id = a.id
                 AND ${completedVisitSql('v')}
             )`
        )
        .all() as {
        id: number;
        patient_id: number | null;
        fecha_hora: string;
        apellidos: string | null;
        nombres: string | null;
      }[];

      if (affectedVipPatients.length > 0 || affectedAppointments.length > 0) {
        const noticePayload = {
          migratedAt: new Date().toISOString(),
          affectedVipPatients,
          affectedAppointments,
        };
        const summaryParts: string[] = [];
        if (affectedVipPatients.length > 0) {
          summaryParts.push(
            `${affectedVipPatients.length} paciente(s) VIP sin confirmación manual con borrador(es) pendiente(s) (VIP conservado para revisión)`
          );
        }
        if (affectedAppointments.length > 0) {
          summaryParts.push(
            `${affectedAppointments.length} cita(s) marcada(s) como asistió vinculada(s) únicamente a borrador(es)`
          );
        }
        const summary = `Reconciliación v1.5.5 de borradores: ${summaryParts.join('; ')}.`;

        db.prepare(
          `INSERT INTO activity_logs (
            user_id, username, user_name, user_role,
            module, action, entity_type, entity_id, summary, details_json
          ) VALUES (
            NULL, 'system', 'Sistema', NULL,
            'patients', 'migration_v155_draft_reconcile', 'migration', NULL, ?, ?
          )`
        ).run(summary, JSON.stringify(noticePayload));

        db.prepare(
          "INSERT INTO app_settings (key, value) VALUES ('migration_v155_draft_reconcile_notice', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
        ).run(JSON.stringify(noticePayload));
      }

      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v155_draft_reconcile_done', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
    });

    reconcileTx();
  }

  // F10 (v1.6.9): Record loyalty tracking cutoff ticket ID once for upgraded DBs so legacy pre-cutoff tickets
  // are never double-counted alongside baseLegacyStamps.
  const loyaltyCutoffRow = db
    .prepare("SELECT value FROM app_settings WHERE key = 'loyalty_tracking_cutoff_ticket_id'")
    .get() as { value: string } | undefined;
  if (!loyaltyCutoffRow) {
    const maxLegacyTk = db
      .prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM tickets WHERE loyalty_prev_counter IS NULL')
      .get() as { max_id: number };
    db.prepare(
      "INSERT INTO app_settings (key, value) VALUES ('loyalty_tracking_cutoff_ticket_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(String(maxLegacyTk?.max_id ?? 0));
  }

  // F10 (v1.6.12): One-time idempotent backfill for v1.6.6-v1.6.10 firstTracked tickets where
  // loyalty_prev_voided_legacy_count IS NULL (distinguishes unknown NULL from known 0!).
  const loyaltyBaselineBackfillFlag = db
    .prepare(
      "SELECT value FROM app_settings WHERE key = 'migration_v1612_loyalty_voided_baseline_backfill'"
    )
    .get() as { value: string } | undefined;
  if (!loyaltyBaselineBackfillFlag || loyaltyBaselineBackfillFlag.value !== '1') {
    const backfillLoyaltyBaselineTx = db.transaction(() => {
      const firstTrackedNullRows = db
        .prepare(
          `SELECT t.id, t.patient_id, t.fecha, t.loyalty_prev_counter, t.created_at
           FROM tickets t
           WHERE t.loyalty_prev_counter IS NOT NULL
             AND t.loyalty_prev_voided_legacy_count IS NULL
             AND t.id = (
               SELECT MIN(t2.id) FROM tickets t2
               WHERE t2.patient_id = t.patient_id AND t2.loyalty_prev_counter IS NOT NULL
             )`
        )
        .all() as Array<{
        id: number;
        patient_id: number;
        fecha: string;
        loyalty_prev_counter: number;
        created_at: string | null;
      }>;

      const updBaseline = db.prepare(
        'UPDATE tickets SET loyalty_prev_voided_legacy_count = ? WHERE id = ?'
      );
      const ambiguousPatients: Array<{
        patientId: number;
        firstTrackedTicketId: number;
        openingRaw: number;
        activeLegacyBeforeCutoff: number;
        undatedCancelled: number;
      }> = [];

      for (const ft of firstTrackedNullRows) {
        const rec = reconcileFirstTrackedLegacyVoidBaseline(db, ft.patient_id, {
          id: ft.id,
          fecha: ft.fecha,
          loyalty_prev_counter: ft.loyalty_prev_counter,
          loyalty_prev_voided_legacy_count: null,
          created_at: ft.created_at,
        });
        updBaseline.run(rec.baselinePreVoided, ft.id);
        if (rec.ambiguous) {
          ambiguousPatients.push({
            patientId: ft.patient_id,
            firstTrackedTicketId: ft.id,
            openingRaw: Number(ft.loyalty_prev_counter || 0),
            activeLegacyBeforeCutoff: rec.activeLegacyBeforeCutoff,
            undatedCancelled: rec.undatedCancelled,
          });
        }
      }

      if (ambiguousPatients.length > 0) {
        db.prepare(
          `INSERT INTO activity_logs (
            user_id, username, user_name, user_role,
            module, action, entity_type, entity_id, summary, details_json
          ) VALUES (
            NULL, 'system', 'Sistema', NULL,
            'billing', 'loyalty_voided_baseline_ambiguous', 'migration', NULL, ?, ?
          )`
        ).run(
          `Reconciliación de lealtad v1.6.12: ${ambiguousPatients.length} expediente(s) presentan cancelaciones históricas sin fecha; se preservó el saldo base sin descontar sellos válidos.`,
          JSON.stringify({ ambiguousPatients })
        );
      }

      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v1612_loyalty_voided_baseline_backfill', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
    });
    backfillLoyaltyBaselineTx();
  }

  // F11 (v1.6.9): Stop silently promoting ambiguous legacy auto-VIP rows (es_vip=1, vip_manual=0)
  // to permanent vip_manual=1! Promote ONLY when positive manual evidence exists (precio_congelado_vip IS NOT NULL
  // or admin VIP audit log); flag ambiguous rows with vip_review_needed = 1 + audit notice for clinician review.
  const vipBackfillFlag = db
    .prepare("SELECT value FROM app_settings WHERE key = 'migration_v166_vip_manual_backfill_done'")
    .get() as { value: string } | undefined;

  if (!vipBackfillFlag || vipBackfillFlag.value !== '1') {
    const now = new Date();
    const currentYear = now.getFullYear();
    const yearStartIso = `${currentYear}-01-01`;
    const yearEndIso = `${currentYear}-12-31`;
    const oneYearAgo = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
    const oneYearAgoIso = `${oneYearAgo.getFullYear()}-${String(oneYearAgo.getMonth() + 1).padStart(
      2,
      '0'
    )}-${String(oneYearAgo.getDate()).padStart(2, '0')}`;

    const backfillVipTx = db.transaction(() => {
      // 1) Promote ONLY rows with positive manual VIP evidence (precio_congelado_vip or admin VIP log)
      db.prepare(
        `UPDATE patients
         SET vip_manual = 1, vip_review_needed = 0
         WHERE es_vip = 1
           AND COALESCE(vip_manual, 0) = 0
           AND (
             precio_congelado_vip IS NOT NULL
             OR EXISTS (
               SELECT 1 FROM activity_logs al
               WHERE al.module = 'patients'
                 AND al.entity_id = patients.id
                 AND al.action IN ('create', 'update')
                 AND al.user_role = 'podologa'
                 AND (al.details_json LIKE '%"es_vip":1%' OR al.details_json LIKE '%"es_vip":true%')
             )
           )`
      ).run();

      // 2) Flag ambiguous legacy es_vip=1, vip_manual=0 rows that do NOT currently qualify via Auto-VIP
      const ambiguousRows = db
        .prepare(
          `SELECT p.id, p.apellidos, p.nombres
           FROM patients p
           WHERE p.es_vip = 1
             AND COALESCE(p.vip_manual, 0) = 0
             AND NOT (
               (SELECT MAX(v.fecha) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')}) >= @oneYearAgoIso
               AND (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND ${completedVisitSql('v')} AND v.fecha >= @yearStartIso AND v.fecha <= @yearEndIso) >= 3
             )`
        )
        .all({ oneYearAgoIso, yearStartIso, yearEndIso }) as Array<{
        id: number;
        apellidos: string;
        nombres: string;
      }>;

      if (ambiguousRows.length > 0) {
        const markReview = db.prepare('UPDATE patients SET vip_review_needed = 1 WHERE id = ?');
        for (const r of ambiguousRows) {
          markReview.run(r.id);
        }
        db.prepare(
          `INSERT INTO activity_logs (
            user_id, username, user_name, user_role,
            module, action, entity_type, entity_id, summary, details_json
          ) VALUES (
            NULL, 'system', 'Sistema', NULL,
            'patients', 'migration_v169_vip_review', 'migration', NULL, ?, ?
          )`
        ).run(
          `Revisión VIP v1.6.9: ${ambiguousRows.length} expediente(s) legado(s) con VIP sin confirmación manual requieren revisión de la podóloga.`,
          JSON.stringify({
            patientIds: ambiguousRows.map((r) => r.id),
            patients: ambiguousRows,
          })
        );
      }

      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v166_vip_manual_backfill_done', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
    });
    backfillVipTx();
  }

  // F11 (v1.6.10): One-time idempotent reconciliation for installations upgraded through v1.6.6-v1.6.8
  // where `migration_v166_vip_manual_backfill_done` already silently promoted ambiguous es_vip=1 rows to vip_manual=1.
  // NEVER silently revokes vip_manual or alters precio_congelado_vip — only flags vip_review_needed=1 + logs audit notice.
  const vipV168ReviewFlag = db
    .prepare("SELECT value FROM app_settings WHERE key = 'migration_v1610_vip_v168_review_done'")
    .get() as { value: string } | undefined;

  if (!vipV168ReviewFlag || vipV168ReviewFlag.value !== '1') {
    const currentYear = new Date().getFullYear();
    const yearStartIso = `${currentYear}-01-01`;
    const yearEndIso = `${currentYear}-12-31`;

    const reviewV168VipTx = db.transaction(() => {
      const suspectRows = db
        .prepare(
          `SELECT p.id, p.apellidos, p.nombres
           FROM patients p
           WHERE COALESCE(p.vip_manual, 0) = 1
             AND COALESCE(p.vip_review_needed, 0) = 0
             AND p.precio_congelado_vip IS NULL
             AND (
               SELECT COUNT(*) FROM visits v
               WHERE v.patient_id = p.id
                 AND ${completedVisitSql('v')}
                 AND v.fecha >= @yearStartIso
                 AND v.fecha <= @yearEndIso
             ) < 3
             AND NOT EXISTS (
               SELECT 1 FROM activity_logs al
               WHERE al.module = 'patients'
                 AND al.entity_id = p.id
                 AND al.action IN ('create', 'update')
                 AND al.user_role = 'podologa'
                 AND (
                   al.details_json LIKE '%"es_vip":1%'
                   OR al.details_json LIKE '%"es_vip":true%'
                   OR al.details_json LIKE '%"vip_manual":1%'
                   OR al.details_json LIKE '%"vip_manual":true%'
                 )
             )`
        )
        .all({ yearStartIso, yearEndIso }) as Array<{
        id: number;
        apellidos: string;
        nombres: string;
      }>;

      if (suspectRows.length > 0) {
        const markReview = db.prepare('UPDATE patients SET vip_review_needed = 1 WHERE id = ?');
        for (const r of suspectRows) {
          markReview.run(r.id);
        }
        db.prepare(
          `INSERT INTO activity_logs (
            user_id, username, user_name, user_role,
            module, action, entity_type, entity_id, summary, details_json
          ) VALUES (
            NULL, 'system', 'Sistema', NULL,
            'patients', 'migration_v1610_vip_v168_review', 'migration', NULL, ?, ?
          )`
        ).run(
          `Reconciliación VIP v1.6.10: ${suspectRows.length} expediente(s) promovido(s) a VIP manual sin precio congelado ni registro explícito requieren revisión de la podóloga.`,
          JSON.stringify({
            patientIds: suspectRows.map((r) => r.id),
            patients: suspectRows,
          })
        );
      }

      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v1610_vip_v168_review_done', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
    });
    reviewV168VipTx();
  }

  // v1.6.13: Clear the legacy default bottom footer so existing installs don't show the
  // old hardcoded footer bar, while preserving any custom footer text the user saved in Settings.
  const clearDefaultFooterFlag = db
    .prepare("SELECT value FROM app_settings WHERE key = 'migration_v1613_clear_default_footer_done'")
    .get() as { value: string } | undefined;

  if (!clearDefaultFooterFlag || clearDefaultFooterFlag.value !== '1') {
    const clearFooterTx = db.transaction(() => {
      db.prepare(
        "UPDATE app_settings SET value = '' WHERE key = 'custom_footer' AND value = 'Cuidando Tus Pies • Hidalgo del Parral, Chihuahua'"
      ).run();
      db.prepare(
        "INSERT INTO app_settings (key, value) VALUES ('migration_v1613_clear_default_footer_done', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
      ).run();
    });
    clearFooterTx();
  }
}

function seedDefaultUsers(db: Database.Database): void {
  const row = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
  if (row.count > 0) {
    return;
  }

  const insert = db.prepare(`
    INSERT INTO users (username, password_hash, role, nombre_completo, activo)
    VALUES (@username, @password_hash, @role, @nombre_completo, 1)
  `);

  const seed = db.transaction(() => {
    insert.run({
      username: 'podologa',
      password_hash: hashPassword('podologia123'),
      role: 'podologa',
      nombre_completo: 'Dinorah Salas Blancarte',
    });
    insert.run({
      username: 'asistente',
      password_hash: hashPassword('asistente123'),
      role: 'asistente',
      nombre_completo: 'Asistente de Clínica',
    });
  });

  seed();
  console.log('[db] Seeded default accounts: podologa, asistente');
}

function seedDefaultServices(db: Database.Database): void {
  const row = db.prepare('SELECT COUNT(*) AS count FROM services_catalog').get() as {
    count: number;
  };
  if (row.count > 0) {
    return;
  }

  const insert = db.prepare(`
    INSERT INTO services_catalog (nombre, precio_base, activo)
    VALUES (@nombre, @precio_base, 1)
  `);

  const defaults = [
    { nombre: 'Quiropodia completa', precio_base: 450 },
    { nombre: 'Atención de pie diabético', precio_base: 500 },
    { nombre: 'Espiculotomía (Uña encarnada)', precio_base: 550 },
    { nombre: 'Tratamiento de onicomicosis', precio_base: 480 },
    { nombre: 'Tratamiento de verruga plantar', precio_base: 450 },
    { nombre: 'Curación y seguimiento', precio_base: 250 },
    { nombre: 'Ortonixia / Corrección ungueal', precio_base: 650 },
    { nombre: 'Pedigrafía', precio_base: 350 },
    { nombre: 'Estudio biomecánico', precio_base: 600 },
  ];

  const seedTx = db.transaction(() => {
    for (const svc of defaults) {
      insert.run(svc);
    }
  });
  seedTx();
  console.log('[db] Seeded default clinical services catalog');
}

function seedDefaultSettings(db: Database.Database): void {
  const insert = db.prepare('INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)');
  const defaults: [string, string][] = [
    ['theme', 'light'],
    ['font_size', 'normal'],
    ['border_style', 'rounded'],
    ['accent_color', 'emerald'],
    ['accent_custom_hex', '#047857'],
    ['reduced_motion', '0'],
    ['default_start_page', 'patients'],
    ['login_bg_mode', 'clean'],
    ['login_bg_image_path', ''],
    ['pdf_style', 'color'],
    ['custom_logo_path', ''],
    ['podograma_custom_findings_json', '[]'],
    ['podograma_hidden_findings_json', '[]'],
    ['custom_footer', ''],
    ['auto_backup_enabled', '1'],
    ['auto_backup_retention', '7'],
    ['auto_backup_dir', ''],
    ['last_auto_backup_date', ''],
    ['last_auto_backup_local_date', ''],
    ['last_auto_full_backup_local_date', ''],
    ['last_auto_backup_custom_date', ''],
    ['last_auto_full_backup_custom_date', ''],
    ['last_auto_backup_custom_dir', ''],
    ['usb_backup_pending', '0'],
    ['pending_custom_backup_mode', ''],
    ['professional_signature_data_url', ''],
    ['github_update_token', ''],
    ['confirmafy_dashboard_url', 'https://app.confirmafy.com'],
    ['confirmafy_ical_url', ''],
    ['idle_lock_minutes', '15'],
    ['clinic_address', 'Independencia y Constitución local 13, Plaza Aztlán'],
    ['clinic_phone', '6272797509'],
    ['clinic_email', ''],
    ['clinic_web', '@cuidandotuspies'],
    ['clinic_cedula', ''],
    ['auto_backup_mode', 'smart'],
    ['backup_exclude_secrets', '1'],
    // WhatsApp Business Cloud API Automatic Reminder Bot (paused by default until configured & tested)
    ['whatsapp_bot_enabled', '0'],
    ['whatsapp_bot_paused_by_restore', '0'],
    ['whatsapp_phone_number_id', ''],
    ['whatsapp_api_token', ''],
    ['whatsapp_language', 'es_MX'],
    ['whatsapp_tpl_inactive', 'recordatorio_regreso'],
    ['whatsapp_tpl_diabetes', 'control_pie_diabetico'],
    ['whatsapp_tpl_loyalty', 'recompensa_lealtad'],
    ['whatsapp_tpl_appointment', 'recordatorio_cita_24h'],
    ['whatsapp_rule_inactive', '1'],
    ['whatsapp_inactive_scope', 'vip_recurrent'],
    ['whatsapp_inactive_max_attempts', '1'],
    ['whatsapp_rule_diabetes', '1'],
    ['whatsapp_diabetes_days', '45'],
    ['whatsapp_rule_loyalty', '1'],
    ['whatsapp_rule_appointment', '0'],
    ['whatsapp_require_visit', '1'],
    ['whatsapp_daily_cap', '10'],
    ['whatsapp_monthly_cap', '80'],
    ['whatsapp_send_hour', '10'],
    ['whatsapp_allow_sundays', '0'],
  ];
  const tx = db.transaction(() => {
    for (const [k, v] of defaults) {
      insert.run(k, v);
    }
  });
  tx();
}

function seedDefaultRecommendationTemplates(db: Database.Database): void {
  const row = db.prepare('SELECT COUNT(*) AS count FROM recommendation_templates').get() as {
    count: number;
  };
  if (row.count > 0) return;

  const defaults = [
    {
      titulo: 'Quiropodia general',
      contenido:
        'Lavar los pies diariamente con agua tibia y jabón neutro, secar cuidadosamente entre los dedos, aplicar crema hidratante en talones (evitando espacios interdigitales) y usar calzado cómodo y ventilado.',
      orden: 1,
    },
    {
      titulo: 'Pie diabético',
      contenido:
        'Revisar diariamente plantas y espacios entre dedos con espejo, nunca caminar descalzo, evitar agua caliente o bolsas térmicas, usar calcetín sin costura y acudir a valoración inmediata ante enrojecimiento, ampolla o lesión.',
      orden: 2,
    },
    {
      titulo: 'Uña encarnada / Espiculotomía',
      contenido:
        'Mantener la zona limpia y seca, aplicar antiséptico indicado 2 veces al día durante 5 días, evitar calzado apretado o en punta, no manipular la lámina ungueal en casa y acudir a revisión en 7–10 días.',
      orden: 3,
    },
    {
      titulo: 'Onicomicosis (Hongos)',
      contenido:
        'Aplicar el antimicótico tópico diariamente sobre uña limpia y seca, desinfectar calzado con spray o talco antimicótico, usar calcetín de algodón limpio cada día y mantener citas mensuales de fresado.',
      orden: 4,
    },
    {
      titulo: 'Hiperkeratosis / Helomas',
      contenido:
        'Hidratar diariamente con crema con urea al 15–20% por la noche, evitar parches callicidas con ácido y utilizar calzado con plantilla acolchada o descarga según indicación.',
      orden: 5,
    },
    {
      titulo: 'Ortonixia / Corrección ungueal',
      contenido:
        'No jalar ni cortar el dispositivo corrector, secar muy bien después del baño, evitar golpes frontales con calzado ajustado y acudir a control de ajuste en 4 semanas.',
      orden: 6,
    },
  ];

  const insert = db.prepare(
    'INSERT INTO recommendation_templates (titulo, contenido, orden) VALUES (@titulo, @contenido, @orden)'
  );
  const tx = db.transaction(() => {
    for (const tpl of defaults) insert.run(tpl);
  });
  tx();
}

export function getSetting(key: string, fallback = ''): string {
  try {
    const db = getDb();
    const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : fallback;
  } catch {
    return fallback;
  }
}

export function setSetting(key: string, value: string): void {
  const db = getDb();
  db.prepare(
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

/**
 * F10 (v1.6.12): Reconciles pre-cutoff legacy cancelled paid service tickets for a patient's
 * first tracked ticket. Distinguishes known `loyalty_prev_voided_legacy_count` (>= 0) from
 * unknown `NULL` (tickets issued on v1.6.6-v1.6.10) using cancelado_at vs created_at ordering
 * and active-legacy balance checks so predating cancellations are NEVER double-subtracted.
 */
export function reconcileFirstTrackedLegacyVoidBaseline(
  db: Database.Database,
  patientId: number,
  firstTracked: {
    id: number;
    fecha?: string | null;
    loyalty_prev_counter: number;
    loyalty_prev_voided_legacy_count: number | null;
    created_at?: string | null;
  }
): {
  baselinePreVoided: number;
  newlyVoidedLegacySinceCutoff: number;
  effectiveLegacyBase: number;
  activeLegacyBeforeCutoff: number;
  undatedCancelled: number;
  ambiguous: boolean;
} {
  const openingRaw = Number(firstTracked.loyalty_prev_counter || 0);
  const preCutoffServices = db
    .prepare(
      `SELECT t.id, COALESCE(t.estado, 'activo') AS estado, t.cancelado_at
       FROM tickets t
       WHERE t.patient_id = ?
         AND t.id < ?
         AND COALESCE(t.uso_recompensa_lealtad, 0) = 0
         AND t.total > 0
         AND EXISTS (
           SELECT 1 FROM ticket_items ti
           WHERE ti.ticket_id = t.id AND ti.item_tipo = 'servicio'
         )`
    )
    .all(patientId, firstTracked.id) as Array<{
    id: number;
    estado: string;
    cancelado_at: string | null;
  }>;

  let ftCreatedAt: string | null = firstTracked.created_at ?? null;
  if (!ftCreatedAt) {
    const logRow = db
      .prepare(
        `SELECT created_at FROM activity_logs
         WHERE module = 'billing'
           AND entity_type = 'ticket'
           AND entity_id = ?
           AND action IN ('ticket_create', 'create', 'create_ticket')
         ORDER BY id ASC LIMIT 1`
      )
      .get(firstTracked.id) as { created_at: string | null } | undefined;
    if (logRow?.created_at) {
      ftCreatedAt = logRow.created_at;
    }
  }

  let activeLegacyBeforeCutoff = 0;
  let totalCancelledBeforeCutoff = 0;
  let predatingCancelled = 0;
  let subsequentCancelled = 0;
  let undatedCancelled = 0;

  const ftFecha = firstTracked.fecha ? firstTracked.fecha.slice(0, 10) : null;
  for (const row of preCutoffServices) {
    if (row.estado !== 'cancelado') {
      activeLegacyBeforeCutoff++;
      continue;
    }
    totalCancelledBeforeCutoff++;
    if (row.cancelado_at && ftCreatedAt) {
      if (row.cancelado_at <= ftCreatedAt) {
        predatingCancelled++;
      } else {
        subsequentCancelled++;
      }
    } else if (row.cancelado_at && ftFecha) {
      const cancelDate = row.cancelado_at.slice(0, 10);
      if (cancelDate < ftFecha) {
        predatingCancelled++;
      } else if (cancelDate > ftFecha) {
        subsequentCancelled++;
      } else {
        undatedCancelled++;
      }
    } else {
      undatedCancelled++;
    }
  }

  // Known explicit baseline recorded at ticket creation (v1.6.11+) or backfilled by v1.6.12 migration
  if (
    firstTracked.loyalty_prev_voided_legacy_count !== null &&
    firstTracked.loyalty_prev_voided_legacy_count !== undefined
  ) {
    const baselinePreVoided = Math.max(0, Number(firstTracked.loyalty_prev_voided_legacy_count));
    const newlyVoidedLegacySinceCutoff = Math.max(0, totalCancelledBeforeCutoff - baselinePreVoided);
    return {
      baselinePreVoided,
      newlyVoidedLegacySinceCutoff,
      effectiveLegacyBase: Math.max(0, openingRaw - newlyVoidedLegacySinceCutoff),
      activeLegacyBeforeCutoff,
      undatedCancelled,
      ambiguous: false,
    };
  }

  // Unknown NULL baseline (tickets originated in v1.6.6-v1.6.10): NEVER blindly coerce NULL -> 0!
  if (undatedCancelled === 0) {
    const baselinePreVoided = predatingCancelled;
    const newlyVoidedLegacySinceCutoff = subsequentCancelled;
    return {
      baselinePreVoided,
      newlyVoidedLegacySinceCutoff,
      effectiveLegacyBase: Math.max(0, openingRaw - newlyVoidedLegacySinceCutoff),
      activeLegacyBeforeCutoff,
      undatedCancelled: 0,
      ambiguous: false,
    };
  }

  // Undated legacy cancellations exist (cancelado_at IS NULL):
  if (activeLegacyBeforeCutoff >= openingRaw) {
    // All openingRaw stamps are backed by active legacy tickets -> undated cancellations predated firstTracked!
    const baselinePreVoided = predatingCancelled + undatedCancelled;
    const newlyVoidedLegacySinceCutoff = subsequentCancelled;
    return {
      baselinePreVoided,
      newlyVoidedLegacySinceCutoff,
      effectiveLegacyBase: Math.max(0, openingRaw - newlyVoidedLegacySinceCutoff),
      activeLegacyBeforeCutoff,
      undatedCancelled,
      ambiguous: false,
    };
  }

  // Genuinely ambiguous (undated cancellations exist AND activeLegacyBeforeCutoff < openingRaw):
  // Cap deduction safely so valid active legacy stamps are never silently wiped below activeLegacyBeforeCutoff!
  const maxDeductibleFromUndated = Math.max(
    0,
    Math.min(undatedCancelled, openingRaw - subsequentCancelled - activeLegacyBeforeCutoff)
  );
  const newlyVoidedLegacySinceCutoff = subsequentCancelled + maxDeductibleFromUndated;
  const baselinePreVoided = Math.max(0, totalCancelledBeforeCutoff - newlyVoidedLegacySinceCutoff);
  return {
    baselinePreVoided,
    newlyVoidedLegacySinceCutoff,
    effectiveLegacyBase: Math.max(0, openingRaw - newlyVoidedLegacySinceCutoff),
    activeLegacyBeforeCutoff,
    undatedCancelled,
    ambiguous: true,
  };
}

export function closeDb(): void {
  if (dbInstance) {
    try {
      dbInstance.pragma('wal_checkpoint(TRUNCATE)');
    } catch (err) {
      console.warn('[db] WAL checkpoint warning during shutdown:', err);
    }
    dbInstance.close();
    dbInstance = null;
    currentDataDir = null;
    console.log('[db] SQLite connection closed cleanly');
  }
}
