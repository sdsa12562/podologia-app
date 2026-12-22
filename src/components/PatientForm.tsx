import {
  AlertOctagon,
  AlertTriangle,
  HeartPulse,
  Save,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { Patient, PatientPayload } from '../types';

interface PatientFormProps {
  initialPatient?: Patient | null;
  initialSection?: 'personal' | 'alerts' | 'family' | 'tracking';
  onSubmit: (payload: PatientPayload) => Promise<void>;
  onCancel: () => void;
}

type FormSection = 'personal' | 'alerts' | 'family' | 'tracking';

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildInitialPayload(patient?: Patient | null): PatientPayload {
  return {
    apellidos: patient?.apellidos ?? '',
    nombres: patient?.nombres ?? '',
    fecha_registro: patient?.fecha_registro ?? getTodayIso(),
    telefono: patient?.telefono ?? '',
    domicilio: patient?.domicilio ?? '',
    estado_civil: patient?.estado_civil ?? '',
    religion: patient?.religion ?? '',
    sexo: patient?.sexo ?? '',
    edad: patient?.edad !== null && patient?.edad !== undefined ? String(patient.edad) : '',
    ocupacion: patient?.ocupacion ?? '',
    peso_kg:
      patient?.peso_kg !== null && patient?.peso_kg !== undefined ? String(patient.peso_kg) : '',
    estatura_cm:
      patient?.estatura_cm !== null && patient?.estatura_cm !== undefined
        ? String(patient.estatura_cm)
        : '',
    numero_calzado: patient?.numero_calzado ?? '',
    responsable_nombre: patient?.responsable_nombre ?? '',
    responsable_telefono: patient?.responsable_telefono ?? '',
    responsable_parentesco: patient?.responsable_parentesco ?? '',
    tiene_diabetes: patient?.tiene_diabetes === 1,
    diabetes_detalle: patient?.diabetes_detalle ?? '',
    tiene_hipertension: patient?.tiene_hipertension === 1,
    alergias_medicamentos: patient?.alergias_medicamentos ?? '',
    operaciones: patient?.operaciones ?? '',
    fracturas: patient?.fracturas ?? '',
    otros_padecimientos: patient?.otros_padecimientos ?? '',
    fuera_de_competencia: patient?.fuera_de_competencia === 1,
    alerta_clinica_nota: patient?.alerta_clinica_nota ?? '',
    es_recurrente: patient?.es_recurrente === 1,
    frecuencia_dias: String(patient?.frecuencia_dias ?? 30),
    es_vip: patient?.es_vip === 1,
    precio_congelado_vip:
      patient?.precio_congelado_vip !== null && patient?.precio_congelado_vip !== undefined
        ? String(patient.precio_congelado_vip)
        : '',
    saldo_pendiente:
      patient?.saldo_pendiente !== null && patient?.saldo_pendiente !== undefined
        ? String(patient.saldo_pendiente)
        : '0',
  };
}

const SEX_OPTIONS = ['Femenino', 'Masculino', 'Otro'];
const CIVIL_STATUS_OPTIONS = ['Soltero(a)', 'Casado(a)', 'Unión libre', 'Viudo(a)', 'Divorciado(a)'];
const DIABETES_CHIPS = [
  'Tipo 2 controlada',
  'Tipo 2 con insulina',
  'Tipo 1',
  'Hiperdiabético / Alto riesgo',
  'Con neuropatía periférica',
];
const KINSHIP_CHIPS = ['Hijo(a)', 'Esposo(a)', 'Madre', 'Padre', 'Hermano(a)', 'Cuidador(a)'];
const FREQUENCY_CHIPS = ['15', '30', '45', '60'];

export function PatientForm({
  initialPatient,
  initialSection = 'personal',
  onSubmit,
  onCancel,
}: PatientFormProps) {
  const [form, setForm] = useState<PatientPayload>(() => buildInitialPayload(initialPatient));
  const [activeSection, setActiveSection] = useState<FormSection>(initialSection);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isEditing = Boolean(initialPatient);

  function updateField<K extends keyof PatientPayload>(key: K, value: PatientPayload[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!form.apellidos.trim()) {
      setActiveSection('personal');
      setError('Escribe los apellidos del paciente.');
      return;
    }
    if (!form.nombres.trim()) {
      setActiveSection('personal');
      setError('Escribe el nombre del paciente.');
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit(form);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo guardar el expediente. Intenta de nuevo.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  const sections: { id: FormSection; label: string; badge?: boolean }[] = [
    { id: 'personal', label: '1. Datos personales' },
    {
      id: 'alerts',
      label: '2. Alertas médicas',
      badge:
        form.tiene_diabetes ||
        form.tiene_hipertension ||
        form.fuera_de_competencia ||
        Boolean(form.alergias_medicamentos.trim()),
    },
    { id: 'family', label: '3. Familiar responsable' },
    { id: 'tracking', label: '4. Seguimiento y VIP' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="patient-form-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="patient-form-title" className="text-xl font-bold text-slate-900">
              {isEditing ? 'Editar expediente del paciente' : 'Registrar nuevo paciente'}
            </h2>
            <p className="text-sm text-slate-500">
              Los campos marcados con * son obligatorios.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cerrar formulario"
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Touch-friendly Section Tabs */}
        <div className="flex gap-2 overflow-x-auto border-b border-slate-200 bg-slate-50 px-6 py-3">
          {sections.map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => setActiveSection(sec.id)}
              className={`flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition ${
                activeSection === sec.id
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span>{sec.label}</span>
              {sec.badge && (
                <span
                  className={`h-2.5 w-2.5 rounded-full ${
                    activeSection === sec.id ? 'bg-amber-300' : 'bg-red-600'
                  }`}
                />
              )}
            </button>
          ))}
        </div>

        {/* Form Body */}
        <form id="patient-intake-form" onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6">
          {error && (
            <div
              role="alert"
              className="mb-5 flex items-center gap-2.5 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
            >
              <AlertTriangle className="h-5 w-5 shrink-0 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          {/* Section 1: Personal Data */}
          {activeSection === 'personal' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-sm font-bold text-slate-800">
                    Apellidos *
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={form.apellidos}
                    onChange={(e) => updateField('apellidos', e.target.value)}
                    placeholder="Ej. García López"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-bold text-slate-800">
                    Nombre(s) *
                  </label>
                  <input
                    type="text"
                    required
                    value={form.nombres}
                    onChange={(e) => updateField('nombres', e.target.value)}
                    placeholder="Ej. María Guadalupe"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Teléfono / WhatsApp
                  </label>
                  <input
                    type="tel"
                    value={form.telefono}
                    onChange={(e) => updateField('telefono', e.target.value)}
                    placeholder="Ej. 55 1234 5678"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Fecha de registro
                  </label>
                  <input
                    type="date"
                    value={form.fecha_registro}
                    onChange={(e) => updateField('fecha_registro', e.target.value)}
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Edad (años)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={125}
                    value={form.edad}
                    onChange={(e) => updateField('edad', e.target.value)}
                    placeholder="Ej. 64"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700">Sexo</label>
                <div className="flex flex-wrap gap-2">
                  {SEX_OPTIONS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => updateField('sexo', form.sexo === option ? '' : option)}
                      className={`min-h-[44px] rounded-xl border px-4 py-2 text-sm font-semibold transition ${
                        form.sexo === option
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                  Domicilio
                </label>
                <input
                  type="text"
                  value={form.domicilio}
                  onChange={(e) => updateField('domicilio', e.target.value)}
                  placeholder="Calle, número, colonia y referencia"
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Peso (kg)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={400}
                    value={form.peso_kg}
                    onChange={(e) => updateField('peso_kg', e.target.value)}
                    placeholder="Ej. 72.5"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Estatura (cm)
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min={0}
                    max={260}
                    value={form.estatura_cm}
                    onChange={(e) => updateField('estatura_cm', e.target.value)}
                    placeholder="Ej. 165"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Número de calzado
                  </label>
                  <input
                    type="text"
                    value={form.numero_calzado}
                    onChange={(e) => updateField('numero_calzado', e.target.value)}
                    placeholder="Ej. 24.5 MX"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Ocupación
                  </label>
                  <input
                    type="text"
                    value={form.ocupacion}
                    onChange={(e) => updateField('ocupacion', e.target.value)}
                    placeholder="Ej. Maestra jubilada"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Estado civil
                  </label>
                  <select
                    value={form.estado_civil}
                    onChange={(e) => updateField('estado_civil', e.target.value)}
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  >
                    <option value="">Sin especificar</option>
                    {CIVIL_STATUS_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Religión
                  </label>
                  <input
                    type="text"
                    value={form.religion}
                    onChange={(e) => updateField('religion', e.target.value)}
                    placeholder="Opcional"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Section 2: Critical Medical Alerts */}
          {activeSection === 'alerts' && (
            <div className="space-y-5">
              {/* Out-of-scope critical toggle */}
              <div
                className={`rounded-2xl border-2 p-4 transition ${
                  form.fuera_de_competencia
                    ? 'border-red-600 bg-red-50'
                    : 'border-slate-200 bg-slate-50'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <AlertOctagon
                      className={`mt-0.5 h-6 w-6 shrink-0 ${
                        form.fuera_de_competencia ? 'text-red-700' : 'text-slate-500'
                      }`}
                    />
                    <div>
                      <p className="text-base font-bold text-slate-900">
                        Requiere valoración médica / Fuera de competencia
                      </p>
                      <p className="text-xs text-slate-600">
                        Activa esta alerta si el caso debe referirse a médico especialista antes de
                        proceder.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => updateField('fuera_de_competencia', !form.fuera_de_competencia)}
                    className={`min-h-[48px] min-w-[120px] rounded-xl px-5 text-sm font-extrabold transition ${
                      form.fuera_de_competencia
                        ? 'bg-red-700 text-white shadow-sm hover:bg-red-800'
                        : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {form.fuera_de_competencia ? 'SÍ — ACTIVADA' : 'No'}
                  </button>
                </div>
              </div>

              {/* Diabetes & Hypertension big touch cards */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div
                  className={`rounded-2xl border-2 p-4 ${
                    form.tiene_diabetes
                      ? 'border-red-500 bg-red-50/70'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <AlertTriangle
                        className={`h-5 w-5 ${
                          form.tiene_diabetes ? 'text-red-600' : 'text-slate-400'
                        }`}
                      />
                      <span className="text-base font-bold text-slate-900">¿Tiene diabetes?</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => updateField('tiene_diabetes', !form.tiene_diabetes)}
                      className={`min-h-[46px] min-w-[96px] rounded-xl px-4 text-sm font-bold transition ${
                        form.tiene_diabetes
                          ? 'bg-red-600 text-white'
                          : 'border border-slate-300 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {form.tiene_diabetes ? 'SÍ' : 'No'}
                    </button>
                  </div>

                  {form.tiene_diabetes && (
                    <div className="mt-3 space-y-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {DIABETES_CHIPS.map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            onClick={() => updateField('diabetes_detalle', chip)}
                            className={`min-h-[38px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                              form.diabetes_detalle === chip
                                ? 'border-red-600 bg-red-600 text-white'
                                : 'border-red-200 bg-white text-red-900 hover:bg-red-100'
                            }`}
                          >
                            {chip}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={form.diabetes_detalle}
                        onChange={(e) => updateField('diabetes_detalle', e.target.value)}
                        placeholder="Detalle (ej. Hiperdiabético, usa insulina, neuropatía)"
                        className="min-h-[44px] w-full rounded-xl border border-red-300 bg-white px-3.5 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
                      />
                    </div>
                  )}
                </div>

                <div
                  className={`rounded-2xl border-2 p-4 ${
                    form.tiene_hipertension
                      ? 'border-rose-400 bg-rose-50/70'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <HeartPulse
                        className={`h-5 w-5 ${
                          form.tiene_hipertension ? 'text-rose-600' : 'text-slate-400'
                        }`}
                      />
                      <span className="text-base font-bold text-slate-900">
                        ¿Tiene hipertensión?
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => updateField('tiene_hipertension', !form.tiene_hipertension)}
                      className={`min-h-[46px] min-w-[96px] rounded-xl px-4 text-sm font-bold transition ${
                        form.tiene_hipertension
                          ? 'bg-rose-600 text-white'
                          : 'border border-slate-300 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {form.tiene_hipertension ? 'SÍ' : 'No'}
                    </button>
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    Aparecerá fijada en la barra superior de seguridad del expediente.
                  </p>
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-bold text-slate-800">
                  Alergias a medicamentos o materiales
                </label>
                <input
                  type="text"
                  value={form.alergias_medicamentos}
                  onChange={(e) => updateField('alergias_medicamentos', e.target.value)}
                  placeholder="Ej. Penicilina, lidocaína, látex (dejar vacío si no tiene)"
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-red-500 focus:outline-none focus:ring-2 focus:ring-red-100"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Operaciones previas
                  </label>
                  <input
                    type="text"
                    value={form.operaciones}
                    onChange={(e) => updateField('operaciones', e.target.value)}
                    placeholder="Ej. Cirugía de juanete pie derecho (2021)"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Fracturas previas
                  </label>
                  <input
                    type="text"
                    value={form.fracturas}
                    onChange={(e) => updateField('fracturas', e.target.value)}
                    placeholder="Ej. Tobillo izquierdo (2019)"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                  Otros padecimientos relevantes
                </label>
                <input
                  type="text"
                  value={form.otros_padecimientos}
                  onChange={(e) => updateField('otros_padecimientos', e.target.value)}
                  placeholder="Ej. Insuficiencia venosa, artritis, anticoagulantes"
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                  Nota destacada de alerta clínica
                </label>
                <textarea
                  rows={2}
                  value={form.alerta_clinica_nota}
                  onChange={(e) => updateField('alerta_clinica_nota', e.target.value)}
                  placeholder="Instrucción especial visible en la barra fija superior (ej. Extremar cuidado con bisturí, baja sensibilidad plantar)"
                  className="w-full rounded-xl border border-slate-300 px-4 py-3 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                />
              </div>
            </div>
          )}

          {/* Section 3: Responsible Family Member */}
          {activeSection === 'family' && (
            <div className="space-y-5">
              <div className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <Users className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    Familiar o persona responsable (adultos mayores o menores de edad)
                  </p>
                  <p className="text-xs text-slate-600">
                    Útil para contacto rápido de emergencia, seguimiento de citas y consentimientos.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Nombre completo del responsable
                  </label>
                  <input
                    type="text"
                    value={form.responsable_nombre}
                    onChange={(e) => updateField('responsable_nombre', e.target.value)}
                    placeholder="Ej. Carlos García Ruiz"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Teléfono del responsable
                  </label>
                  <input
                    type="tel"
                    value={form.responsable_telefono}
                    onChange={(e) => updateField('responsable_telefono', e.target.value)}
                    placeholder="Ej. 55 9876 5432"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                  Parentesco
                </label>
                <div className="mb-2.5 flex flex-wrap gap-2">
                  {KINSHIP_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => updateField('responsable_parentesco', chip)}
                      className={`min-h-[42px] rounded-xl border px-3.5 text-sm font-semibold transition ${
                        form.responsable_parentesco === chip
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={form.responsable_parentesco}
                  onChange={(e) => updateField('responsable_parentesco', e.target.value)}
                  placeholder="O escribe otro parentesco"
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                />
              </div>
            </div>
          )}

          {/* Section 4: Recurrence, VIP & Balance */}
          {activeSection === 'tracking' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-base font-bold text-slate-900">Paciente recurrente</p>
                      <p className="text-xs text-slate-500">
                        Para recordatorios periódicos de seguimiento.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => updateField('es_recurrente', !form.es_recurrente)}
                      className={`min-h-[46px] min-w-[96px] rounded-xl px-4 text-sm font-bold transition ${
                        form.es_recurrente
                          ? 'bg-emerald-700 text-white'
                          : 'border border-slate-300 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {form.es_recurrente ? 'SÍ' : 'No'}
                    </button>
                  </div>

                  {form.es_recurrente && (
                    <div className="mt-4 space-y-2">
                      <label className="block text-xs font-semibold text-slate-600">
                        Frecuencia sugerida (días)
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {FREQUENCY_CHIPS.map((days) => (
                          <button
                            key={days}
                            type="button"
                            onClick={() => updateField('frecuencia_dias', days)}
                            className={`min-h-[40px] rounded-xl border px-3.5 text-sm font-semibold ${
                              form.frecuencia_dias === days
                                ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                                : 'border-slate-300 bg-white text-slate-700'
                            }`}
                          >
                            Cada {days} días
                          </button>
                        ))}
                      </div>
                      <input
                        type="number"
                        min={1}
                        max={365}
                        value={form.frecuencia_dias}
                        onChange={(e) => updateField('frecuencia_dias', e.target.value)}
                        className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-sm"
                      />
                    </div>
                  )}
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-base font-bold text-slate-900">Paciente VIP</p>
                      <p className="text-xs text-slate-500">
                        Mantiene precio preferencial congelado.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => updateField('es_vip', !form.es_vip)}
                      className={`min-h-[46px] min-w-[96px] rounded-xl px-4 text-sm font-bold transition ${
                        form.es_vip
                          ? 'bg-teal-700 text-white'
                          : 'border border-slate-300 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {form.es_vip ? 'SÍ — VIP' : 'No'}
                    </button>
                  </div>

                  {form.es_vip && (
                    <div className="mt-4">
                      <label className="mb-1 block text-xs font-semibold text-slate-600">
                        Precio congelado VIP ($ MXN)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={form.precio_congelado_vip}
                        onChange={(e) => updateField('precio_congelado_vip', e.target.value)}
                        placeholder="Ej. 450"
                        className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3.5 text-base"
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-2.5">
                    <UserCheck className="h-5 w-5 text-slate-600" />
                    <div>
                      <label
                        htmlFor="saldo-pendiente-input"
                        className="block text-sm font-bold text-slate-900"
                      >
                        Saldo pendiente actual ($ MXN)
                      </label>
                      <p className="text-xs text-slate-500">
                        Si el paciente tiene un adeudo previo, aparecerá en rojo en la barra fija.
                      </p>
                    </div>
                  </div>
                  <input
                    id="saldo-pendiente-input"
                    type="number"
                    min={0}
                    step="0.01"
                    value={form.saldo_pendiente}
                    onChange={(e) => updateField('saldo_pendiente', e.target.value)}
                    className="min-h-[46px] w-44 rounded-xl border border-slate-300 bg-white px-4 text-right text-base font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}
        </form>

        {/* Modal Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-base font-semibold text-slate-700 transition hover:bg-slate-100"
          >
            Cancelar
          </button>

          <button
            type="submit"
            form="patient-intake-form"
            disabled={submitting}
            className="flex min-h-[48px] items-center gap-2 rounded-xl bg-emerald-700 px-6 py-2.5 text-base font-bold text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-60"
          >
            <Save className="h-5 w-5" />
            <span>
              {submitting
                ? 'Guardando...'
                : isEditing
                  ? 'Guardar cambios'
                  : 'Crear expediente'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
