export type UserRole = 'podologa' | 'asistente';

export interface UserRecord {
  id: number;
  username: string;
  password_hash: string;
  role: UserRole;
  nombre_completo: string;
  activo: number;
  token_version?: number;
  avatar_path?: string | null;
}

export interface PublicUser {
  id: number;
  username: string;
  role: UserRole;
  nombre_completo: string;
  activo: number;
  has_avatar?: boolean;
  using_default_passwords?: boolean;
}

export interface PatientRecord {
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
  loyalty_earned_threshold?: number | null;
  saldo_pendiente: number;
  saldo_a_favor?: number;
  archivado?: number;
  whatsapp_opt_out?: number;
  profile_version?: number;
  created_at: string;
  // Computed dynamically on read
  estado_expediente?: 'activo' | 'inactivo';
  last_visit_date?: string | null;
  visits_current_year?: number;
  is_auto_vip?: number;
}

export interface AuthenticatedRequestUser {
  id: number;
  username: string;
  role: UserRole;
  nombre_completo: string;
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
  x: number; // 0..100 percentage within foot SVG viewBox
  y: number; // 0..100 percentage within foot SVG viewBox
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

export interface VisitPhotoRecord {
  id: number;
  visit_id: number;
  patient_id: number;
  momento: PhotoMoment;
  file_path: string;
  nota: string | null;
  finding_key?: string | null;
  anatomical_zone?: string | null;
  finding_link_review_needed?: number;
  finding_link_review_reason?: string | null;
  created_at: string;
}

export interface PhotoComparisonRecord {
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

export interface VisitAmendmentRecord {
  id: number;
  visit_id: number;
  amended_by: number | null;
  amended_by_name?: string | null;
  amended_at: string;
  motivo: string;
  previous_snapshot_json: string;
}

export interface VisitRecord {
  id: number;
  patient_id: number;
  appointment_id: number | null;
  fecha: string;
  motivo_consulta: string | null;
  diagnostico: string | null;
  procedimientos_json: string | null;
  podograma_json: string | null;
  notas_evolucion: string | null;
  resena_paciente: string | null;
  recomendaciones: string | null;
  referencia_medica: string | null;
  pedigrafia?: string | null;
  estudio_biomecanico?: string | null;
  pie_diabetico_json?: string | null;
  glucosa_capilar?: number | null;
  presion_arterial?: string | null;
  dolor_eva?: number | null;
  lesion_largo_cm?: number | null;
  lesion_ancho_cm?: number | null;
  lesion_profundidad_cm?: number | null;
  created_by: number | null;
  created_at?: string | null;
  estado_clinico?: 'firmada' | 'borrador' | 'historica';
  signed_by?: number | null;
  signed_at?: string | null;
  amended_at?: string | null;
  amended_by?: number | null;
  anulada?: number;
  anulada_motivo?: string | null;
  anulada_at?: string | null;
  anulada_by?: number | null;
  clinical_revision?: number;
  referral_issuance_id?: string | null;
  idempotency_key?: string | null;
  consent_document_id?: number | null;
  foto_consent_status?: 'permitted' | 'declined' | 'unknown' | null;
}

export interface VisitWithDetails extends VisitRecord {
  created_by_name: string | null;
  created_by_role?: UserRole | null;
  signed_by_name?: string | null;
  amended_by_name?: string | null;
  anulada_by_name?: string | null;
  amendments?: VisitAmendmentRecord[];
  procedimientos: string[];
  podograma: PodogramaData;
  pie_diabetico?: DiabeticFootAssessment | null;
  photos: VisitPhotoRecord[];
  comparisons: PhotoComparisonRecord[];
}

export type DocumentType =
  | 'consentimiento'
  | 'expediente_antiguo'
  | 'estudio'
  | 'receta'
  | 'otro';

export interface DocumentRecord {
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

export type AppointmentStatus = 'programada' | 'asistio' | 'no_asistio' | 'cancelo';
export type AppointmentOrigin = 'confirmafy' | 'whatsapp' | 'telefono' | 'presencial' | 'otro';

export interface AppointmentRecord {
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
}

export interface AppointmentWithPatient extends AppointmentRecord {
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

// --- Phase 4: Inventory ---
export type InventoryItemType = 'producto_venta' | 'insumo_clinico';
export type InventoryMovementType = 'entrada' | 'salida' | 'ajuste' | 'venta';

export interface InventoryItemRecord {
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

export interface InventoryMovementRecord {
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

export interface ServiceCatalogRecord {
  id: number;
  nombre: string;
  precio_base: number;
  precio_vip: number | null;
  activo: number;
}

export interface TicketItemRecord {
  id: number;
  ticket_id: number;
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

export interface TicketRecord {
  id: number;
  folio: string;
  patient_id: number;
  visit_id: number | null;
  fecha: string;
  subtotal: number;
  descuento: number;
  uso_recompensa_lealtad: number;
  total: number;
  monto_pagado: number;
  saldo_generado: number;
  metodo_pago: PaymentMethod;
  desglose_pago_json: string | null;
  pdf_path: string | null;
  created_by: number | null;
  estado?: 'activo' | 'cancelado';
  cancelado_motivo?: string | null;
  cancelado_at?: string | null;
  cancelado_by?: number | null;
  pdf_stale?: number;
  pdf_rendered_estado?: string | null;
  loyalty_delta?: number;
  loyalty_prev_counter?: number | null;
  loyalty_prev_reward?: number | null;
  loyalty_prev_voided_legacy_count?: number | null;
  loyalty_prev_earned_threshold?: number | null;
  saldo_a_favor_aplicado?: number;
}

export interface TicketWithDetails extends TicketRecord {
  patient_apellidos: string;
  patient_nombres: string;
  created_by_name: string | null;
  cancelado_by_name?: string | null;
  desglose_pago: PaymentBreakdown;
  items: TicketItemRecord[];
}

export interface DebtPaymentRecord {
  id: number;
  patient_id: number;
  ticket_id: number | null;
  fecha: string;
  monto: number;
  metodo_pago: SimplePaymentMethod;
  nota: string | null;
  idempotency_key?: string | null;
  estado?: 'activo' | 'revertido';
  revertido_at?: string | null;
  revertido_motivo?: string | null;
  patient_apellidos?: string;
  patient_nombres?: string;
}

export type CashAdjustmentType = 'devolucion_ticket' | 'devolucion_abono' | 'devolucion_saldo';

export interface CashAdjustmentRecord {
  id: number;
  fecha: string;
  tipo: CashAdjustmentType;
  ticket_id: number | null;
  debt_payment_id: number | null;
  patient_id: number | null;
  metodo_pago: PaymentMethod;
  desglose_pago_json: string | null;
  desglose_pago?: PaymentBreakdown;
  monto: number;
  motivo: string | null;
  created_by: number | null;
  created_at: string;
  idempotency_key?: string | null;
  idempotency_fingerprint?: string | null;
  patient_apellidos?: string | null;
  patient_nombres?: string | null;
  ticket_folio?: string | null;
}

export interface ExpenseRecord {
  id: number;
  fecha: string;
  categoria: string;
  descripcion: string;
  monto: number;
  metodo_pago: SimplePaymentMethod;
  idempotency_key?: string | null;
  idempotency_fingerprint?: string | null;
}

// --- Phase 6: Documents & Global OCR Search ---
export interface DocumentSearchResult extends DocumentRecord {
  patient_apellidos: string;
  patient_nombres: string;
  patient_telefono: string | null;
  snippet: string | null;
}

// --- Admin Activity Logs ---
export interface ActivityLogRecord {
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

// --- Mapa Podal Reports ---
export interface PodogramaReportRecord {
  id: number;
  folio: string;
  patient_id: number;
  fecha: string;
  motivo_consulta: string | null;
  dolor_nivel: number;
  podograma_json: string;
  observaciones: string | null;
  recomendaciones: string | null;
  pdf_path: string | null;
  created_by: number | null;
  created_at: string;
}

export interface PodogramaReportWithDetails extends PodogramaReportRecord {
  patient_apellidos: string;
  patient_nombres: string;
  patient_telefono: string | null;
  created_by_name: string | null;
  podograma: PodogramaData;
}
