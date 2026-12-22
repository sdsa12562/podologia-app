export type UserRole = 'podologa' | 'asistente';

export interface UserRecord {
  id: number;
  username: string;
  password_hash: string;
  role: UserRole;
  nombre_completo: string;
  activo: number;
}

export interface PublicUser {
  id: number;
  username: string;
  role: UserRole;
  nombre_completo: string;
  activo: number;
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

export interface AuthenticatedRequestUser {
  id: number;
  username: string;
  role: UserRole;
  nombre_completo: string;
}
