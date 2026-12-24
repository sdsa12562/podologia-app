import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

let dbInstance: Database.Database | null = null;
let currentDataDir: string | null = null;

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
  precio_congelado_vip REAL,
  consultas_completadas INTEGER DEFAULT 0,
  contador_lealtad INTEGER DEFAULT 0,
  recompensa_disponible INTEGER DEFAULT 0,
  saldo_pendiente REAL DEFAULT 0,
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
  nota TEXT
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
  status TEXT CHECK(status IN ('sent', 'error', 'skipped')) NOT NULL,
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
`;

const PERFORMANCE_INDEXES_SQL = `
-- Secondary performance indexes for 700+ patients / multi-year clinical scale
CREATE INDEX IF NOT EXISTS idx_patients_archivado
  ON patients (archivado);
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

/**
 * Initializes the SQLite database inside the provided dataDir (Electron userData),
 * enables WAL mode and foreign keys, creates the full schema + FTS5 triggers,
 * and seeds default clinical accounts on first run.
 */
export function initDb(dataDir: string): Database.Database {
  if (dbInstance) {
    return dbInstance;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });

  const dbPath = path.join(dataDir, 'podologia.db');
  const db = new Database(dbPath);

  // Enable WAL mode for high concurrency and crash resilience, plus strict foreign keys
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');

  // Custom deterministic function for instant Spanish accent-insensitive search
  db.function('normalize_es', { deterministic: true }, (input: unknown) =>
    normalizeSpanish(input)
  );

  try {
    db.exec(SCHEMA_SQL);
    ensureSchemaMigrations(db);
    db.exec(PERFORMANCE_INDEXES_SQL);
    seedDefaultUsers(db);
    seedDefaultServices(db);
    seedDefaultSettings(db);
    seedDefaultRecommendationTemplates(db);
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

  const apptCols = db.prepare('PRAGMA table_info(appointments)').all() as { name: string }[];
  const apptColNames = new Set(apptCols.map((c) => c.name));
  if (!apptColNames.has('external_uid')) {
    db.exec('ALTER TABLE appointments ADD COLUMN external_uid TEXT');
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
    ['custom_footer', 'Cuidando Tus Pies • Hidalgo del Parral, Chihuahua'],
    ['auto_backup_enabled', '1'],
    ['auto_backup_retention', '7'],
    ['auto_backup_dir', ''],
    ['last_auto_backup_date', ''],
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
