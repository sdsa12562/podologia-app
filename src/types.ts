export type UserRole = 'podologa' | 'asistente';

export interface User {
  id: number;
  username: string;
  role: UserRole;
  nombre_completo: string;
  activo?: number;
  has_avatar?: boolean;
  using_default_passwords?: boolean;
}

export interface Patient {
  id: number;
  apellidos: string;
  nombres: string;
  fecha_registro: string;
  telefono: string | null;
  domicilio: string | null;
  estado_civil: string | null;
  religion: string | null;
  sexo: string | null;
  edad: number | null;
  fecha_nacimiento?: string | null;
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
  hipertension_detalle: string | null;
  tiene_leucemia: number;
  leucemia_detalle: string | null;
  toma_anticoagulantes?: number;
  anticoagulantes_detalle?: string | null;
  alergias_medicamentos: string | null;
  operaciones: string | null;
  fracturas: string | null;
  otros_padecimientos: string | null;
  antecedentes_familiares: string | null;
  fuera_de_competencia: number;
  alerta_clinica_nota: string | null;
  es_recurrente: number;
  frecuencia_dias: number;
  es_vip: number;
  vip_manual?: number;
  vip_review_needed?: number;
  precio_congelado_vip: number | null;
  consultas_completadas: number;
  contador_lealtad: number;
  recompensa_disponible: number;
  saldo_pendiente: number;
  saldo_a_favor?: number;
  archivado?: number;
  whatsapp_opt_out?: number;
  profile_version?: number;
  created_at: string;
  estado_expediente?: 'activo' | 'inactivo';
  last_visit_date?: string | null;
  visits_current_year?: number;
  is_auto_vip?: number;
}

export interface PatientPayload {
  apellidos: string;
  nombres: string;
  fecha_registro: string;
  telefono: string;
  domicilio: string;
  estado_civil: string;
  religion: string;
  sexo: string;
  edad: string;
  fecha_nacimiento?: string;
  ocupacion: string;
  peso_kg: string;
  estatura_cm: string;
  numero_calzado: string;
  responsable_nombre: string;
  responsable_telefono: string;
  responsable_parentesco: string;
  tiene_diabetes: boolean;
  diabetes_detalle: string;
  tiene_hipertension: boolean;
  hipertension_detalle: string;
  tiene_leucemia: boolean;
  leucemia_detalle: string;
  toma_anticoagulantes?: boolean;
  anticoagulantes_detalle?: string;
  alergias_medicamentos: string;
  operaciones: string;
  fracturas: string;
  otros_padecimientos: string;
  antecedentes_familiares: string;
  fuera_de_competencia: boolean;
  alerta_clinica_nota: string;
  es_recurrente: boolean;
  frecuencia_dias: string;
  es_vip: boolean;
  precio_congelado_vip: string;
  saldo_pendiente: string;
  whatsapp_opt_out?: boolean;
  expected_version?: number;
}

export type PatientSort = 'az' | 'za' | 'newest' | 'oldest';

export type PatientFilter =
  | 'all'
  | 'active'
  | 'inactive'
  | 'diabetes'
  | 'allergies'
  | 'recurrent'
  | 'vip'
  | 'debt'
  | 'out_of_scope'
  | 'archived';

export interface PatientSummaryCounts {
  total: number;
  active: number;
  inactive: number;
  diabetes: number;
  allergies: number;
  recurrent: number;
  vip: number;
  debt: number;
  out_of_scope: number;
  archived?: number;
}

export interface PatientsListResponse {
  patients: Patient[];
  total: number;
  elapsedMs: number;
  summary: PatientSummaryCounts;
}

export type PodogramaFoot = 'izquierdo' | 'derecho';
export type PodogramaView = 'dorsal' | 'plantar';

export type PodogramaFindingType =
  | 'onicocriptosis'
  | 'onicomicosis'
  | 'onicogrifosis'
  | 'onicolisis'
  | 'hematoma_subungueal'
  | 'hiperqueratosis'
  | 'heloma'
  | 'heloma_clavo'
  | 'xerosis'
  | 'creatoderma'
  | 'pie_de_atleta'
  | 'ampolla'
  | 'verruga'
  | 'ulcera'
  | 'fisura'
  | 'inflamacion'
  | 'dolor'
  | 'hallux_valgus'
  | 'dedos_garra'
  | 'dedos_martillo'
  | 'melanoma'
  | 'melanoniquia'
  | 'lunar_plantar'
  | 'espolon'
  | 'otro'
  | (string & {});

export interface CustomPodogramaFinding {
  type: string;
  label: string;
  color: string;
}

export interface PodogramaFindingsConfig {
  custom_findings: CustomPodogramaFinding[];
  hidden_findings: string[];
}

export interface PodogramaMarkerMeasurement {
  largo_cm?: number | null;
  ancho_cm?: number | null;
  profundidad_cm?: number | null;
}

export interface PodogramaMarker {
  id: string;
  lesion_id?: string;
  foot: PodogramaFoot;
  view: PodogramaView;
  x: number;
  y: number;
  type: PodogramaFindingType;
  zone: string;
  note?: string;
  measurement?: PodogramaMarkerMeasurement;
}

export interface PodogramaData {
  markers: PodogramaMarker[];
  observaciones?: string;
}

export type PhotoMoment = 'antes' | 'despues' | 'seguimiento';

export interface VisitPhoto {
  id: number;
  visit_id: number;
  patient_id: number;
  momento: PhotoMoment;
  file_path: string;
  nota: string | null;
  created_at: string;
}

export interface PhotoComparison {
  id: number;
  patient_id: number;
  visit_id: number;
  before_photo_id: number | null;
  after_photo_id: number | null;
  titulo: string;
  nota: string | null;
  file_path: string;
  created_by: number | null;
  created_at: string;
}

export interface DiabeticFootAssessment {
  pulsos_pedio_tibial?: 'presentes' | 'disminuidos' | 'ausentes' | '';
  sensibilidad_monofilamento?: 'conservada' | 'disminuida' | 'ausente' | '';
  integridad_piel?: 'integra' | 'hiperqueratosis_fisuras' | 'lesion_ulcera' | '';
  calzado_adecuado?: 'adecuado' | 'inadecuado' | 'requiere_plantilla' | '';
  riesgo_nivel?: 'bajo' | 'moderado' | 'alto' | '';
  disposicion_clinica?: string;
  notas?: string;
}

export interface VisitAmendment {
  id: number;
  visit_id: number;
  amended_by: number | null;
  amended_by_name?: string | null;
  amended_at: string;
  motivo: string;
  previous_snapshot_json: string;
}

export interface Visit {
  id: number;
  patient_id: number;
  appointment_id: number | null;
  fecha: string;
  motivo_consulta: string | null;
  diagnostico: string | null;
  procedimientos: string[];
  podograma: PodogramaData;
  notas_evolucion: string | null;
  resena_paciente: string | null;
  recomendaciones: string | null;
  referencia_medica: string | null;
  pedigrafia?: string | null;
  estudio_biomecanico?: string | null;
  pie_diabetico?: DiabeticFootAssessment | null;
  glucosa_capilar?: number | null;
  presion_arterial?: string | null;
  dolor_eva?: number | null;
  lesion_largo_cm?: number | null;
  lesion_ancho_cm?: number | null;
  lesion_profundidad_cm?: number | null;
  created_by: number | null;
  created_by_name: string | null;
  created_by_role?: UserRole | null;
  created_at?: string | null;
  estado_clinico?: 'firmada' | 'borrador' | 'historica';
  signed_by?: number | null;
  signed_by_name?: string | null;
  signed_at?: string | null;
  amended_at?: string | null;
  amended_by?: number | null;
  amended_by_name?: string | null;
  amendments?: VisitAmendment[];
  anulada?: number;
  anulada_motivo?: string | null;
  anulada_at?: string | null;
  anulada_by?: number | null;
  anulada_by_name?: string | null;
  clinical_revision?: number;
  consent_document_id?: number | null;
  foto_consent_status?: 'permitted' | 'declined' | 'unknown' | null;
  photos: VisitPhoto[];
  comparisons?: PhotoComparison[];
}

export interface VisitPayload {
  appointment_id?: number | null;
  idempotency_key?: string;
  consent_document_id?: number | null;
  fecha: string;
  motivo_consulta: string;
  diagnostico: string;
  procedimientos: string[];
  podograma: PodogramaData;
  notas_evolucion: string;
  resena_paciente: string;
  recomendaciones: string;
  referencia_medica: string;
  pedigrafia?: string;
  estudio_biomecanico?: string;
  pie_diabetico?: DiabeticFootAssessment | null;
  glucosa_capilar?: number | null;
  presion_arterial?: string | null;
  dolor_eva?: number | null;
  lesion_largo_cm?: number | null;
  lesion_ancho_cm?: number | null;
  lesion_profundidad_cm?: number | null;
  enmienda_motivo?: string;
}

export type DocumentType =
  | 'consentimiento'
  | 'expediente_antiguo'
  | 'estudio'
  | 'receta'
  | 'otro';

export interface PatientDocument {
  id: number;
  patient_id: number;
  tipo: DocumentType;
  titulo: string;
  file_path: string;
  ocr_text: string | null;
  firmado_digitalmente: number;
  autoriza_fotos?: number | null;
  autoriza_publicidad?: number | null;
  fecha_documento: string | null;
  created_at: string;
}

export interface ConsentPayload {
  titulo?: string;
  fecha_documento: string;
  fecha_inicio?: string;
  fecha_fin?: string;
  enfermedad?: string;
  procedimientos_seleccionados?: string[];
  otro_procedimiento_detalle?: string;
  masaje_detalle?: string;
  procedimiento: string;
  riesgos_explicados: string;
  autoriza_fotos: boolean;
  autoriza_publicidad?: boolean;
  firmante_tipo: 'paciente' | 'responsable';
  firmante_nombre: string;
  firmante_parentesco?: string;
  profesional_nombre: string;
  referencias?: string;
  notas_adicionales?: string;
  signatureDataUrl: string;
  professionalSignatureDataUrl?: string;
}

export type AppointmentStatus = 'programada' | 'asistio' | 'no_asistio' | 'cancelo';
export type AppointmentOrigin = 'confirmafy' | 'whatsapp' | 'telefono' | 'presencial' | 'otro';

export interface Appointment {
  id: number;
  patient_id: number | null;
  fecha_hora: string;
  origen: string;
  estado: AppointmentStatus;
  motivo: string | null;
  notas: string | null;
  external_uid?: string | null;
  external_notes?: string | null;
  sync_conflict?: number;
  sync_conflict_reason?: string | null;
  created_at: string;
  patient_apellidos: string | null;
  patient_nombres: string | null;
  patient_telefono: string | null;
  tiene_diabetes: number;
  alergias_medicamentos: string | null;
  fuera_de_competencia: number;
  es_vip: number;
  saldo_pendiente: number;
  visit_id: number | null;
}

export interface AppointmentPayload {
  patient_id: number | null;
  fecha_hora: string;
  origen: AppointmentOrigin;
  estado: AppointmentStatus;
  motivo: string;
  notas: string;
  resolve_conflict?: boolean;
}

export interface AppointmentSummaryCounts {
  total: number;
  programada: number;
  asistio: number;
  no_asistio: number;
  cancelo: number;
}

export interface AppointmentsListResponse {
  appointments: Appointment[];
  summary: AppointmentSummaryCounts;
}

export interface RepeatAbsencePatient {
  patient_id: number;
  apellidos: string;
  nombres: string;
  telefono: string | null;
  responsable_nombre: string | null;
  responsable_telefono: string | null;
  tiene_diabetes: number;
  es_vip: number;
  no_asistio_count: number;
  cancelo_count: number;
  asistio_count: number;
  last_absence_date: string | null;
  next_appointment_date: string | null;
}

export interface AbsencesReportResponse {
  days: number;
  totals: {
    no_asistio: number;
    cancelo: number;
    patients_affected: number;
  };
  recentAbsences: Appointment[];
  repeatPatients: RepeatAbsencePatient[];
}

export interface RecurrentDueItem {
  patient_id: number;
  apellidos: string;
  nombres: string;
  telefono: string | null;
  frecuencia_dias: number;
  fecha_registro: string;
  tiene_diabetes: number;
  es_vip: number;
  saldo_pendiente: number;
  last_visit_date: string | null;
  next_appointment_date: string | null;
  past_today_unresolved_appointment?: string | null;
  reference_date: string;
  due_date: string;
  days_overdue: number;
  status: 'vencido' | 'proximo' | 'agendado' | 'al_dia';
}

export interface RecurrentDueResponse {
  today: string;
  items: RecurrentDueItem[];
  summary: {
    total: number;
    vencido: number;
    proximo: number;
    agendado: number;
  };
}

// --- Phase 4: Inventory ---
export type InventoryItemType = 'producto_venta' | 'insumo_clinico';
export type InventoryMovementType = 'entrada' | 'salida' | 'ajuste' | 'venta';

export interface InventoryItem {
  id: number;
  nombre: string;
  tipo: InventoryItemType;
  categoria: string | null;
  precio_venta: number;
  costo_unitario: number;
  stock_actual: number;
  stock_minimo: number;
  fecha_caducidad: string | null;
  activo: number;
}

export interface InventoryItemPayload {
  nombre: string;
  tipo: InventoryItemType;
  categoria: string;
  precio_venta: number;
  costo_unitario: number;
  stock_actual: number;
  stock_minimo: number;
  fecha_caducidad: string;
}

export interface InventorySummary {
  total_active: number;
  productos_venta: number;
  insumos_clinicos: number;
  low_stock: number;
  out_of_stock: number;
  expiring_soon: number;
  expired: number;
  inventory_value_cost: number;
  inventory_value_retail: number;
}

export interface InventoryListResponse {
  items: InventoryItem[];
  today: string;
  soonCutoff: string;
  summary: InventorySummary;
}

export interface InventoryMovement {
  id: number;
  item_id: number;
  item_nombre?: string;
  tipo_movimiento: InventoryMovementType;
  cantidad: number;
  stock_resultante: number;
  motivo: string | null;
  created_by: number | null;
  created_by_name?: string | null;
  created_at: string;
}

// --- Phase 5: Billing, Services, Debts, Expenses & Cash Register ---
export type PaymentMethod = 'efectivo' | 'tarjeta' | 'transferencia' | 'mixto';
export type SimplePaymentMethod = 'efectivo' | 'tarjeta' | 'transferencia';
export type TicketItemType = 'servicio' | 'producto';

export interface ServiceCatalogItem {
  id: number;
  nombre: string;
  precio_base: number;
  precio_vip: number | null;
  activo: number;
}

export interface TicketItem {
  id?: number;
  ticket_id?: number;
  item_tipo: TicketItemType;
  reference_id: number | null;
  descripcion: string;
  cantidad: number;
  precio_unitario: number;
  subtotal: number;
}

export interface PaymentBreakdown {
  efectivo: number;
  tarjeta: number;
  transferencia: number;
}

export interface Ticket {
  id: number;
  folio: string;
  patient_id: number;
  visit_id: number | null;
  fecha: string;
  subtotal: number;
  descuento: number;
  uso_recompensa_lealtad: number;
  saldo_a_favor_aplicado?: number;
  total: number;
  monto_pagado: number;
  saldo_generado: number;
  metodo_pago: PaymentMethod;
  desglose_pago: PaymentBreakdown;
  pdf_path: string | null;
  created_by: number | null;
  estado?: 'activo' | 'cancelado';
  cancelado_motivo?: string | null;
  cancelado_at?: string | null;
  cancelado_by?: number | null;
  cancelado_by_name?: string | null;
  patient_apellidos: string;
  patient_nombres: string;
  created_by_name: string | null;
  items: TicketItem[];
}

export interface CreateTicketPayload {
  patient_id: number;
  visit_id?: number | null;
  fecha: string;
  items: {
    item_tipo: TicketItemType;
    reference_id?: number | null;
    descripcion: string;
    cantidad: number;
    precio_unitario: number;
  }[];
  descuento: number;
  uso_recompensa_lealtad: boolean;
  usar_saldo_a_favor?: boolean;
  monto_pagado: number;
  metodo_pago: PaymentMethod;
  desglose_pago?: PaymentBreakdown;
  idempotency_key?: string;
}

export interface DebtPayment {
  id: number;
  patient_id: number;
  ticket_id: number | null;
  fecha: string;
  monto: number;
  metodo_pago: SimplePaymentMethod;
  nota: string | null;
  patient_apellidos?: string;
  patient_nombres?: string;
}

export interface Expense {
  id: number;
  fecha: string;
  categoria: string;
  descripcion: string;
  monto: number;
  metodo_pago: SimplePaymentMethod;
}

export interface CashRegisterReport {
  from: string;
  to: string;
  tickets_count: number;
  debt_payments_count: number;
  expenses_count: number;
  ingresos_tickets: PaymentBreakdown & { total: number; saldo_generado: number };
  ingresos_abonos: PaymentBreakdown & { total: number };
  ingresos_totales: PaymentBreakdown & { total: number };
  devoluciones?: PaymentBreakdown & { total: number };
  gastos: PaymentBreakdown & { total: number };
  balance_neto: PaymentBreakdown & { total: number };
  adeudos_pendientes_totales: number;
  gastos_por_categoria: { categoria: string; total: number }[];
}

// --- Phase 6: OCR Scanner & Global Document Search ---
export interface DocumentSearchResult extends PatientDocument {
  patient_apellidos: string;
  patient_nombres: string;
  patient_telefono: string | null;
  snippet: string | null;
}

export interface UploadDocumentPayload {
  tipo: DocumentType;
  titulo: string;
  fecha_documento: string;
  filename: string;
  dataUrl: string;
  ocr_text: string;
}

// --- Admin Activity Logs ---
export interface ActivityLog {
  id: number;
  user_id: number | null;
  username: string | null;
  user_name: string | null;
  user_role: string | null;
  module: string;
  action: string;
  entity_type: string | null;
  entity_id: number | null;
  summary: string;
  details_json: string | null;
  created_at: string;
}

export interface ActivityLogsResponse {
  logs: ActivityLog[];
  summary: {
    total_all: number;
    today_count: number;
    podologa_count: number;
    asistente_count: number;
    filtered_count: number;
  };
}

// --- Mapa Podal Reports ---
export interface PodogramaReport {
  id: number;
  folio: string;
  patient_id: number;
  fecha: string;
  motivo_consulta: string | null;
  dolor_nivel: number;
  podograma: PodogramaData;
  observaciones: string | null;
  recomendaciones: string | null;
  pdf_path: string | null;
  created_by: number | null;
  created_by_name: string | null;
  patient_apellidos: string;
  patient_nombres: string;
  patient_telefono: string | null;
  created_at: string;
}

export interface CreatePodogramaReportPayload {
  patient_id: number;
  fecha: string;
  motivo_consulta: string;
  dolor_nivel: number;
  podograma: PodogramaData;
  observaciones: string;
  recomendaciones: string;
  generate_pdf?: boolean;
}

export interface PodogramaDraft {
  patient_id: number;
  fecha: string;
  motivo_consulta: string;
  dolor_nivel: number;
  podograma: PodogramaData;
  observaciones: string;
  recomendaciones: string;
  updated_at: string;
}

export type AccentColor =
  | 'emerald'
  | 'turquoise'
  | 'blue'
  | 'sage'
  | 'rose'
  | 'lavender'
  | 'terracotta'
  | 'custom';

export type DefaultStartPage = 'patients' | 'agenda' | 'billing' | 'reports';
export type LoginBgMode = 'clean' | 'gradient' | 'custom_photo';
export type PdfStyle = 'color' | 'minimal';

export interface RecommendationTemplate {
  id: number;
  titulo: string;
  contenido: string;
  orden: number;
  created_at: string;
}

export interface PublicBranding {
  theme: 'light' | 'dark';
  accent_color: AccentColor;
  accent_custom_hex: string;
  border_style: 'rounded' | 'square';
  reduced_motion: boolean;
  login_bg_mode: LoginBgMode;
  has_custom_logo: boolean;
  has_login_bg: boolean;
  custom_footer: string;
}

export interface AppSettings {
  theme: 'light' | 'dark';
  font_size: 'small' | 'normal' | 'large' | 'xlarge';
  border_style?: 'rounded' | 'square';
  accent_color?: AccentColor;
  accent_custom_hex?: string;
  reduced_motion?: boolean;
  default_start_page?: DefaultStartPage;
  login_bg_mode?: LoginBgMode;
  has_login_bg?: boolean;
  has_custom_logo?: boolean;
  pdf_style?: PdfStyle;
  custom_footer: string;
  auto_backup_enabled: boolean;
  auto_backup_retention: number;
  auto_backup_dir?: string;
  last_auto_backup_date: string;
  last_auto_backup_local_date?: string;
  last_auto_backup_custom_date?: string;
  usb_backup_pending?: boolean;
  pending_custom_backup_mode?: '' | 'full' | 'db_only';
  next_auto_backup_date?: string;
  professional_signature_data_url?: string;
  has_github_token?: boolean;
  github_update_token?: string;
  confirmafy_dashboard_url?: string;
  confirmafy_ical_url?: string;
  idle_lock_minutes?: number;
  clinic_address?: string;
  clinic_phone?: string;
  clinic_email?: string;
  clinic_web?: string;
  clinic_cedula?: string;
  loyalty_threshold?: number;
  dictation_enabled?: boolean;
  auto_backup_mode?: 'smart' | 'full' | 'db_only';
  backup_exclude_secrets?: boolean;
  whatsapp_bot_paused_by_restore?: boolean;
  last_backup_warning?: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  source?: 'release' | 'branch';
  releaseName?: string;
  releaseNotes?: string;
  publishedAt?: string;
  htmlUrl?: string;
  assetId?: number;
  assetName?: string;
  assetSizeBytes?: number;
  downloadUrl?: string;
  latestYmlAssetId?: number;
  latestYmlDownloadUrl?: string;
  needsToken?: boolean;
  error?: string;
}

export interface UpdateProgressEvent {
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
}

export interface DuplicatePatientMatch {
  id: number;
  apellidos: string;
  nombres: string;
  telefono: string | null;
  fecha_registro: string;
  matchReason: 'nombre' | 'telefono' | 'ambos';
}

export interface StorageStats {
  dataDir: string;
  dbSizeBytes: number;
  uploadsSizeBytes: number;
  backupsSizeBytes: number;
  totalSizeBytes: number;
}

export interface BackupFileInfo {
  filename: string;
  fullPath: string;
  sizeBytes: number;
  createdAt: string;
  isAuto: boolean;
  complete?: boolean;
  missingReferencedCount?: number;
  missingReferencedFiles?: string[];
}

export interface BackupInspectResult {
  mode: 'full' | 'db_only' | 'legacy';
  hasUploads: boolean;
  createdAt: string | null;
  appVersion: string | null;
  filename: string;
  sizeBytes: number;
  complete?: boolean;
  missingReferencedCount?: number;
  missingReferencedFiles?: string[];
}

export interface SettingsResponse {
  settings: AppSettings;
  storage: StorageStats;
  backups: BackupFileInfo[];
}

export interface MobileOcrFile {
  id: string;
  name: string;
  mime: string;
  dataUrl: string;
  receivedAt: string;
}

export interface MobileBridgeSessionInfo {
  sessionId: string;
  uploadUrl: string;
  qrDataUrl: string;
  lanIp: string;
  port: number;
  persistent?: boolean;
  expiresAt: string;
}

export interface MobileBridgeSessionStatus {
  sessionId: string;
  target: 'visit' | 'ocr';
  uploadedCount: number;
  visitPhotos: VisitPhoto[];
  ocrFiles: MobileOcrFile[];
  expiresAt: string;
}

export interface ClinicReportsOverview {
  months: number | 'all';
  kpis: {
    total_patients: number;
    active_patients: number;
    inactive_patients: number;
    no_visits_patients?: number;
    vip_patients: number;
    new_patients_this_month: number;
    visits_this_month: number;
    visits_total: number;
  };
  monthly_new_patients: {
    month: string;
    label: string;
    count: number;
  }[];
  top_treatments: {
    name: string;
    count: number;
    sharePct: number;
  }[];
  inactive_patients: {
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
  }[];
  patients_without_visits?: {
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
  }[];
}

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

export interface WhatsAppLogEntry {
  id: number;
  patient_id: number | null;
  patient_name: string;
  phone: string;
  rule_type: WhatsAppRuleType | 'test';
  cycle_key: string;
  template_name: string;
  status: WhatsAppLogStatus;
  provider_status?: string | null;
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

export interface WhatsAppBotStatusResponse {
  config: WhatsAppBotConfig;
  stats: WhatsAppQueueStats;
  queue: WhatsAppQueueCandidate[];
  logs: WhatsAppLogEntry[];
}

// --- Factor de Riesgo (Monofilamento 10 g + Diapasón 128 Hz + Modalidades Complementarias) ---
export type RiskTrialOutcome = 'acierto' | 'error' | null;
export type MonofilamentSiteKey = 'pulpejo_1er_dedo' | 'cabeza_1er_meta' | 'cabeza_5to_meta';
export type RiskModalityStatus = 'conservada' | 'disminuida' | 'ausente' | null;
export type PulseStatus = 'presente' | 'debil' | 'ausente' | null;
export type DopplerWaveType = 'trifasica' | 'bifasica' | 'monofasica' | 'ausente' | null;

export interface VascularPulsesData {
  pulso_pedio: { derecho: PulseStatus; izquierdo: PulseStatus };
  pulso_tibial_posterior: { derecho: PulseStatus; izquierdo: PulseStatus };
  itb_derecho: string;
  itb_izquierdo: string;
  idb_derecho: string;
  idb_izquierdo: string;
  doppler_onda_derecho: DopplerWaveType;
  doppler_onda_izquierdo: DopplerWaveType;
}

export type OrthoticStatus = 'molde' | 'laboratorio' | 'lista' | 'entregada';

export interface OrthoticOrder {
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
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface RiskSiteTrials {
  ensayo1: RiskTrialOutcome;
  ensayo2: RiskTrialOutcome;
  ensayo3: RiskTrialOutcome;
}

export interface DiapasonPinpointMarker {
  id: string;
  foot: 'derecho' | 'izquierdo';
  x: number; // 0..100%
  y: number; // 0..100%
  zona: string;
  trials: RiskSiteTrials;
}

export interface FactorDeRiesgoData {
  monofilamento_usado: boolean;
  monofilamento: {
    derecho: Record<MonofilamentSiteKey, RiskSiteTrials>;
    izquierdo: Record<MonofilamentSiteKey, RiskSiteTrials>;
  };
  ipswich_usado: boolean;
  ipswich: {
    derecho_aciertos: number | null;
    izquierdo_aciertos: number | null;
  };
  diapason_usado: boolean;
  diapason: {
    derecho: RiskSiteTrials;
    izquierdo: RiskSiteTrials;
    extra_markers: DiapasonPinpointMarker[];
  };
  temperatura_usada: boolean;
  temperatura: {
    derecho: RiskModalityStatus;
    izquierdo: RiskModalityStatus;
  };
  pinchazo_usado: boolean;
  pinchazo: {
    derecho: RiskModalityStatus;
    izquierdo: RiskModalityStatus;
  };
  pulsos?: VascularPulsesData;
  observaciones: string;
}

export interface RiskAssessmentRecord {
  id: number;
  patient_id: number;
  visit_id: number | null;
  fecha: string;
  assessment: FactorDeRiesgoData;
  sensibilidad_conservada: boolean | null;
  observaciones: string;
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
}

export interface PatientRiskAssessmentsResponse {
  assessments: RiskAssessmentRecord[];
  visitsCount: number;
  lastAssessmentDate: string | null;
  daysSinceLast: number | null;
  nextDueDate: string;
  daysUntilNextDue: number;
  dueForAssessment: boolean;
  dueReason: 'first_time' | 'semiannual_due' | 'up_to_date';
}

// --- Historia Clínica Evolutiva (v1.6.0) ---
export type EvolutionFindingStatus =
  | 'resuelto'
  | 'persistente'
  | 'nuevo'
  | 'pendiente_reevaluacion';

export interface EvolutionMetricPoint<T> {
  value: T;
  date: string;
  visit_id: number | null;
  source?: 'visit' | 'risk_assessment';
}

export interface EvolutionMetricTriple<T> {
  first: EvolutionMetricPoint<T> | null;
  previous: EvolutionMetricPoint<T> | null;
  latest: EvolutionMetricPoint<T> | null;
  count: number;
}

export interface EvolutionLesionValue {
  largo_cm: number | null;
  ancho_cm: number | null;
  profundidad_cm: number | null;
  formatted: string;
  scope?: 'lesion' | 'visit';
}

export interface EvolutionPhotoItem {
  id: number;
  visit_id: number;
  fecha: string;
  momento: PhotoMoment;
  nota: string | null;
  url: string;
  file_path: string;
  finding_key: string | null;
  anatomical_zone: string | null;
  finding_link_review_needed?: number;
  finding_link_review_reason?: string | null;
  created_at: string;
}

export interface EvolutionScopedPhotoRef {
  id: number;
  momento: PhotoMoment;
  url: string;
  nota: string | null;
  scope: 'lesion' | 'visit';
  finding_link_review_needed?: number;
  finding_link_review_reason?: string | null;
}

export type EvolutionResolutionStatus =
  | 'resuelto'
  | 'reabierto'
  | 'persistente'
  | 'pendiente_reevaluacion';

export type ReferralFollowupStatus = 'pendiente' | 'atendida' | 'cerrada';

export interface EvolutionResolutionInfo {
  id: number;
  finding_key: string;
  status: EvolutionResolutionStatus;
  resolved_by: number | null;
  resolved_by_name: string | null;
  resolved_at: string;
  source_visit_id: number | null;
  nota: string | null;
}

export interface EvolutionZoneHistoryEntry {
  visit_id: number;
  fecha: string;
  finding_key: string;
  finding_type: PodogramaFindingType;
  note: string | null;
  x: number;
  y: number;
  procedimientos: string[];
  lesion_measurement: EvolutionLesionValue | null;
  visit_lesion: EvolutionLesionValue | null;
  lesion_photos: EvolutionScopedPhotoRef[];
  visit_photos: EvolutionScopedPhotoRef[];
}

export interface EvolutionFootFinding {
  key: string;
  lesion_id: string | null;
  foot: PodogramaFoot;
  view: PodogramaView;
  zone: string;
  finding_type: PodogramaFindingType;
  status: EvolutionFindingStatus;
  x: number;
  y: number;
  first_date: string;
  last_date: string;
  last_visit_id: number;
  occurrences_count: number;
  in_latest_visit: boolean;
  notes: string[];
  resolution: EvolutionResolutionInfo | null;
  history: EvolutionZoneHistoryEntry[];
}

export interface EvolutionZoneSummary {
  zone_key: string;
  foot: PodogramaFoot;
  view: PodogramaView;
  zone: string;
  x: number;
  y: number;
  primary_status: EvolutionFindingStatus;
  findings: EvolutionFootFinding[];
  history: EvolutionZoneHistoryEntry[];
}

export interface EvolutionReferralItem {
  visit_id: number;
  fecha: string;
  referencia_medica: string;
  status: ReferralFollowupStatus;
  outcome_note: string | null;
  updated_by: number | null;
  updated_by_name: string | null;
  updated_at: string | null;
}

export interface EvolutionPendingItem {
  id: string;
  category: 'ulcera' | 'reevaluacion' | 'plantillas' | 'referencia' | 'recomendaciones' | 'factor_riesgo';
  severity: 'high' | 'medium' | 'info';
  title: string;
  detail: string;
  date?: string | null;
  visit_id?: number | null;
}

export interface EvolutionTreatmentSummary {
  name: string;
  count: number;
  last_date: string;
}

export interface PatientEvolution {
  patient_id: number;
  summary: {
    completed_visits_count: number;
    first_visit_date: string | null;
    last_visit_date: string | null;
    followup_span_days: number | null;
    days_since_last_visit: number | null;
    pending_drafts_count: number;
  };
  metrics: {
    dolor_eva: EvolutionMetricTriple<number>;
    lesion: EvolutionMetricTriple<EvolutionLesionValue>;
    glucosa_capilar: EvolutionMetricTriple<number>;
    presion_arterial: EvolutionMetricTriple<string>;
    riesgo_nivel: EvolutionMetricTriple<'bajo' | 'moderado' | 'alto'>;
    sensibilidad_protectora: EvolutionMetricTriple<'conservada' | 'alterada'>;
  };
  photos: {
    items: EvolutionPhotoItem[];
    highlights: {
      first: EvolutionPhotoItem | null;
      milestone: EvolutionPhotoItem | null;
      latest: EvolutionPhotoItem | null;
    };
  };
  foot_map: {
    findings: EvolutionFootFinding[];
    zones: EvolutionZoneSummary[];
    counts: {
      resuelto: number;
      persistente: number;
      nuevo: number;
      pendiente_reevaluacion: number;
      total: number;
    };
  };
  open_referrals: EvolutionReferralItem[];
  referrals: EvolutionReferralItem[];
  pending_today: EvolutionPendingItem[];
  treatments: EvolutionTreatmentSummary[];
  latest_recommendations: {
    text: string;
    date: string;
    visit_id: number;
    is_from_latest_visit: boolean;
  } | null;
}

export interface EvolutionPdfPayload {
  photo_ids?: number[];
  include_metrics?: boolean;
  include_foot_map?: boolean;
  include_treatments?: boolean;
  include_recommendations?: boolean;
  confirm_historical_recommendations?: boolean;
  allow_missing_photos?: boolean;
  custom_note?: string;
}

declare global {
  interface Window {
    podologiaAPI?: {
      getAppConfig: () => Promise<{
        apiBaseUrl: string;
        version: string;
        platform: string;
        dataDir: string;
      }>;
      setTitleBarTheme?: (theme: 'light' | 'dark') => Promise<{ ok: boolean }>;
      openDataDir?: () => Promise<{ ok: boolean; error?: string }>;
      openExternalUrl?: (url: string) => Promise<{ ok: boolean; error?: string }>;
      selectBackupDir?: () => Promise<string | null>;
      selectRestoreFile?: () => Promise<string | null>;
      saveFile?: (payload: {
        defaultFilename: string;
        dataBase64: string;
        filterName?: string;
        extensions?: string[];
      }) => Promise<{ ok: boolean; canceled?: boolean; filePath?: string; error?: string }>;
      triggerNativeDictation?: () => Promise<{ ok: boolean; reason?: string }>;
      checkForUpdates?: () => Promise<UpdateCheckResult>;
      downloadAndInstallUpdate?: (payload: {
        downloadUrl?: string;
        assetId?: number;
        assetName?: string;
        version?: string;
        latestYmlAssetId?: number;
        latestYmlDownloadUrl?: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      installLocalUpdateExe?: () => Promise<{ ok: boolean; canceled?: boolean; error?: string }>;
      onUpdateProgress?: (cb: (progress: UpdateProgressEvent) => void) => () => void;
    };
  }
}
