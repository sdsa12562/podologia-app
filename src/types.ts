export type UserRole = 'podologa' | 'asistente';

export interface User {
  id: number;
  username: string;
  role: UserRole;
  nombre_completo: string;
  activo?: number;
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
  consultas_completadas: number;
  contador_lealtad: number;
  recompensa_disponible: number;
  saldo_pendiente: number;
  created_at: string;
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
  alergias_medicamentos: string;
  operaciones: string;
  fracturas: string;
  otros_padecimientos: string;
  fuera_de_competencia: boolean;
  alerta_clinica_nota: string;
  es_recurrente: boolean;
  frecuencia_dias: string;
  es_vip: boolean;
  precio_congelado_vip: string;
  saldo_pendiente: string;
}

export type PatientFilter =
  | 'all'
  | 'diabetes'
  | 'allergies'
  | 'recurrent'
  | 'vip'
  | 'debt'
  | 'out_of_scope';

export interface PatientSummaryCounts {
  total: number;
  diabetes: number;
  allergies: number;
  recurrent: number;
  vip: number;
  debt: number;
  out_of_scope: number;
}

export interface PatientsListResponse {
  patients: Patient[];
  total: number;
  elapsedMs: number;
  summary: PatientSummaryCounts;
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
    };
  }
}
