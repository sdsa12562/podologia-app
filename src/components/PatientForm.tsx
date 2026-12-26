import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  HeartPulse,
  Save,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiClient } from '../api/client';
import type { DuplicatePatientMatch, Patient, PatientPayload, UserRole } from '../types';
import { VoiceDictationButton } from './VoiceDictationButton';

interface PatientFormProps {
  initialPatient?: Patient | null;
  initialSection?: 'personal' | 'alerts' | 'family' | 'tracking';
  currentUserRole?: UserRole;
  onOpenExistingPatient?: (patientId: number) => void;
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
    fecha_nacimiento: patient?.fecha_nacimiento ?? '',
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
    hipertension_detalle: patient?.hipertension_detalle ?? '',
    tiene_leucemia: patient?.tiene_leucemia === 1,
    leucemia_detalle: patient?.leucemia_detalle ?? '',
    toma_anticoagulantes: patient?.toma_anticoagulantes === 1,
    anticoagulantes_detalle: patient?.anticoagulantes_detalle ?? '',
    alergias_medicamentos: patient?.alergias_medicamentos ?? '',
    operaciones: patient?.operaciones ?? '',
    fracturas: patient?.fracturas ?? '',
    otros_padecimientos: patient?.otros_padecimientos ?? '',
    antecedentes_familiares: patient?.antecedentes_familiares ?? '',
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
    whatsapp_opt_out: patient?.whatsapp_opt_out === 1,
    ...(patient ? { expected_version: patient.profile_version ?? 1 } : {}),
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
const HYPERTENSION_CHIPS = [
  'Controlada con medicamento',
  'Descontrolada / Presión alta',
  'Toma anticoagulantes',
];
const LEUKEMIA_CHIPS = [
  'En tratamiento activo',
  'En remisión',
  'Plaquetas bajas / riesgo de sangrado',
];
const ANTICOAGULANT_CHIPS = [
  'Aspirina / AAS',
  'Clopidogrel',
  'Warfarina / Acenocumarol',
  'Rivaroxabán / Apixabán',
];

function computeAgeFromDobStr(dobIso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dobIso)) return '';
  const [y, m, d] = dobIso.split('-').map(Number);
  const today = new Date();
  let age = today.getFullYear() - y;
  const monthDiff = today.getMonth() + 1 - m;
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < d)) age--;
  return age >= 0 && age <= 125 ? String(age) : '';
}
const KINSHIP_CHIPS = ['Hijo(a)', 'Esposo(a)', 'Madre', 'Padre', 'Hermano(a)', 'Cuidador(a)'];
const FREQUENCY_CHIPS = ['15', '30', '45', '60'];

// Input sanitizers: disallow unwanted special characters on fields that don't need them
function sanitizePersonName(val: string): string {
  return val.replace(/[^a-zA-ZáéíóúÁÉÍÓÚüÜñÑ\s]/g, '');
}

function sanitizePhone(val: string): string {
  return val.replace(/[^0-9\s\-()+]/g, '');
}

function sanitizeDigitsOnly(val: string): string {
  return val.replace(/[^0-9]/g, '');
}

function sanitizeDecimal(val: string): string {
  const cleaned = val.replace(/[^0-9.]/g, '');
  const parts = cleaned.split('.');
  return parts.length <= 2 ? cleaned : `${parts[0]}.${parts.slice(1).join('')}`;
}

function sanitizeShoeSize(val: string): string {
  return val.replace(/[^0-9a-zA-Z.\s/]/g, '');
}

function sanitizeLettersBasic(val: string): string {
  return val.replace(/[^a-zA-ZáéíóúÁÉÍÓÚüÜñÑ\s()]/g, '');
}

function sanitizeAddress(val: string): string {
  return val.replace(/[^0-9a-zA-ZáéíóúÁÉÍÓÚüÜñÑ\s,.#-]/g, '');
}

function sanitizeClinicalText(val: string): string {
  return val.replace(/[^0-9a-zA-ZáéíóúÁÉÍÓÚüÜñÑ\s,./()\-]/g, '');
}

function getMissingPersonalFields(
  form: PatientPayload,
  skipped: { peso: boolean; estatura: boolean; calzado: boolean }
): string[] {
  const missing: string[] = [];
  if (!form.apellidos.trim()) missing.push('Apellidos');
  if (!form.nombres.trim()) missing.push('Nombre(s)');
  if (!form.telefono.trim()) missing.push('Teléfono / WhatsApp');
  if (!form.fecha_registro.trim()) missing.push('Fecha de registro');
  if (!form.edad.trim()) missing.push('Edad');
  if (!form.sexo.trim()) missing.push('Sexo');
  if (!form.domicilio.trim()) missing.push('Domicilio');
  if (!form.peso_kg.trim() && !skipped.peso) missing.push('Peso (kg)');
  if (!form.estatura_cm.trim() && !skipped.estatura) missing.push('Estatura (cm)');
  if (!form.numero_calzado.trim() && !skipped.calzado) missing.push('Número de calzado');
  if (!form.ocupacion.trim()) missing.push('Ocupación');
  if (!form.estado_civil.trim()) missing.push('Estado civil');
  // Religión is intentionally optional
  return missing;
}

function getMissingAlertFields(form: PatientPayload): string[] {
  const missing: string[] = [];
  if (form.tiene_diabetes && !form.diabetes_detalle.trim()) missing.push('Detalle de diabetes');
  if (form.tiene_hipertension && !form.hipertension_detalle.trim())
    missing.push('Detalle de hipertensión');
  if (form.tiene_leucemia && !form.leucemia_detalle.trim()) missing.push('Detalle de leucemia');
  // Alergias, Cirugías, Fracturas, Otros padecimientos y Antecedentes familiares:
  // si se dejan en blanco, se registran automáticamente como sin antecedentes / ninguno.
  return missing;
}

export function PatientForm({
  initialPatient,
  initialSection = 'personal',
  currentUserRole = 'podologa',
  onOpenExistingPatient,
  onSubmit,
  onCancel,
}: PatientFormProps) {
  const isAdmin = currentUserRole === 'podologa';
  const [form, setForm] = useState<PatientPayload>(() => buildInitialPayload(initialPatient));
  const [activeSection, setActiveSection] = useState<FormSection>(initialSection);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicatePatientMatch[]>([]);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [skippedMeasurements, setSkippedMeasurements] = useState({
    peso: false,
    estatura: false,
    calzado: false,
  });

  const isEditing = Boolean(initialPatient);
  const initialSnapshot = JSON.stringify(buildInitialPayload(initialPatient));
  const isDirty = JSON.stringify(form) !== initialSnapshot;

  // Keep expected_version synced when parent refreshes initialPatient after a partial save (e.g. opt-out retry)
  useEffect(() => {
    if (initialPatient?.profile_version !== undefined) {
      setForm((prev) =>
        prev.expected_version === initialPatient.profile_version
          ? prev
          : { ...prev, expected_version: initialPatient.profile_version }
      );
    }
  }, [initialPatient?.profile_version]);

  function requestClose() {
    if (submitting) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
    } else {
      onCancel();
    }
  }

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  const confirmDiscardRef = useRef(confirmDiscardOpen);
  confirmDiscardRef.current = confirmDiscardOpen;

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmDiscardRef.current) {
          setConfirmDiscardOpen(false);
        } else {
          requestCloseRef.current();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!isDirty) return;
    function onBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  // Live duplicate patient detection when creating a new profile
  useEffect(() => {
    if (isEditing) {
      setDuplicates([]);
      return;
    }
    const ap = form.apellidos.trim();
    const nom = form.nombres.trim();
    const tel = form.telefono.trim();
    if (ap.length + nom.length < 3 && tel.replace(/\D/g, '').length < 7) {
      setDuplicates([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      apiClient
        .checkDuplicatePatients({ apellidos: ap, nombres: nom, telefono: tel })
        .then((matches) => {
          if (active) setDuplicates(matches);
        })
        .catch(() => {
          if (active) setDuplicates([]);
        });
    }, 320);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isEditing, form.apellidos, form.nombres, form.telefono]);

  function updateField<K extends keyof PatientPayload>(key: K, value: PatientPayload[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function appendDictatedField(
    key:
      | 'domicilio'
      | 'ocupacion'
      | 'alergias_medicamentos'
      | 'operaciones'
      | 'fracturas'
      | 'otros_padecimientos'
      | 'antecedentes_familiares'
      | 'alerta_clinica_nota'
      | 'responsable_nombre',
    transcript: string,
    sanitizer: (val: string) => string = sanitizeClinicalText
  ) {
    setForm((prev) => {
      const current = String(prev[key] ?? '').trim();
      const combined = current ? `${current} ${transcript}` : transcript;
      return { ...prev, [key]: sanitizer(combined) };
    });
  }

  const missingPersonal = getMissingPersonalFields(form, skippedMeasurements);
  const missingAlerts = getMissingAlertFields(form);
  const personalComplete = missingPersonal.length === 0;
  const alertsComplete = missingAlerts.length === 0;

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

    // For new patients, Sections 1 and 2 must be completed (except Religión and Nota destacada)
    if (!isEditing) {
      if (missingPersonal.length > 0) {
        setActiveSection('personal');
        setError(
          `Completa la sección 1 (Datos personales) antes de crear el expediente. Falta: ${missingPersonal.join(', ')}.`
        );
        return;
      }
      if (missingAlerts.length > 0) {
        setActiveSection('alerts');
        setError(
          `Completa el detalle en la sección 2 (Alertas médicas) antes de crear el expediente. Falta: ${missingAlerts.join(', ')}.`
        );
        return;
      }
    }

    setSubmitting(true);
    try {
      await onSubmit({
        ...form,
        expected_version: initialPatient?.profile_version ?? form.expected_version,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo guardar el expediente. Intenta de nuevo.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  const sections: {
    id: FormSection;
    label: string;
    badge?: boolean;
    requiredComplete?: boolean;
  }[] = [
    {
      id: 'personal',
      label: '1. Datos personales',
      requiredComplete: !isEditing ? personalComplete : undefined,
    },
    {
      id: 'alerts',
      label: '2. Alertas médicas',
      badge:
        form.tiene_diabetes ||
        form.tiene_hipertension ||
        form.tiene_leucemia ||
        form.fuera_de_competencia ||
        Boolean(
          form.alergias_medicamentos.trim() &&
            form.alergias_medicamentos.trim().toLowerCase() !== 'ninguna'
        ),
      requiredComplete: !isEditing ? alertsComplete : undefined,
    },
    { id: 'family', label: '3. Familiar responsable' },
    { id: 'tracking', label: '4. Seguimiento y VIP' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="patient-form-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        {/* Modal Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="patient-form-title" className="text-xl font-bold text-slate-900">
              {isEditing ? 'Editar expediente del paciente' : 'Registrar nuevo paciente'}
            </h2>
            <p className="text-sm text-slate-500">
              {isEditing
                ? 'Actualiza los datos del expediente.'
                : 'Completa las secciones 1 y 2 (obligatorias, excepto Religión y Nota destacada).'}
            </p>
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Cerrar formulario"
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Touch-friendly Section Tabs */}
        <div className="flex shrink-0 gap-2 overflow-x-auto border-b border-slate-200 bg-slate-50 px-6 py-3">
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
              {sec.requiredComplete === true && (
                <CheckCircle2
                  className={`h-4 w-4 ${
                    activeSection === sec.id ? 'text-emerald-200' : 'text-emerald-600'
                  }`}
                />
              )}
              {sec.requiredComplete === false && (
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                    activeSection === sec.id
                      ? 'bg-white/20 text-white'
                      : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  Requerido
                </span>
              )}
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
        <form id="patient-intake-form" noValidate onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6">
          {error && (
            <div
              role="alert"
              className="mb-5 flex items-center gap-2.5 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
            >
              <AlertTriangle className="h-5 w-5 shrink-0 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          {!isEditing && duplicates.length > 0 && (
            <div className="mb-5 space-y-2 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4">
              <div className="flex items-start gap-2 text-amber-950">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                <div>
                  <p className="text-sm font-extrabold">
                    Posible expediente duplicado encontrado ({duplicates.length})
                  </p>
                  <p className="text-xs text-amber-900">
                    Verifica antes de crear un registro nuevo si este paciente ya existe en el
                    sistema:
                  </p>
                </div>
              </div>
              <div className="space-y-1.5">
                {duplicates.map((dup) => (
                  <div
                    key={dup.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-white px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-extrabold text-slate-900">
                        {dup.apellidos}, {dup.nombres}
                      </span>{' '}
                      <span className="text-slate-500">
                        • Exp. #{dup.id}
                        {dup.telefono ? ` • Tel: ${dup.telefono}` : ''} • Coincide por{' '}
                        <strong>
                          {dup.matchReason === 'ambos'
                            ? 'nombre y teléfono'
                            : dup.matchReason === 'nombre'
                              ? 'nombre'
                              : 'teléfono'}
                        </strong>
                      </span>
                    </div>
                    {onOpenExistingPatient && (
                      <button
                        type="button"
                        onClick={() => onOpenExistingPatient(dup.id)}
                        className="min-h-[34px] rounded-lg bg-amber-600 px-3 text-xs font-extrabold text-white hover:bg-amber-700"
                      >
                        Abrir expediente existente
                      </button>
                    )}
                  </div>
                ))}
              </div>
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
                    onChange={(e) => updateField('apellidos', sanitizePersonName(e.target.value))}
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
                    onChange={(e) => updateField('nombres', sanitizePersonName(e.target.value))}
                    placeholder="Ej. María Guadalupe"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Teléfono / WhatsApp {!isEditing && '*'}
                  </label>
                  <input
                    type="tel"
                    value={form.telefono}
                    onChange={(e) => updateField('telefono', sanitizePhone(e.target.value))}
                    placeholder="Ej. 55 1234 5678"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Fecha de registro {!isEditing && '*'}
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
                    Fecha de nacimiento
                  </label>
                  <input
                    type="date"
                    value={form.fecha_nacimiento ?? ''}
                    onChange={(e) => {
                      const dob = e.target.value;
                      const calcAge = computeAgeFromDobStr(dob);
                      setForm((prev) => ({
                        ...prev,
                        fecha_nacimiento: dob,
                        ...(calcAge ? { edad: calcAge } : {}),
                      }));
                    }}
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-3 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 flex items-center justify-between text-sm font-semibold text-slate-700">
                    <span>Edad (años) {!isEditing && '*'}</span>
                    {form.edad && Number(form.edad) < 18 && (
                      <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-900">
                        Menor &lt;18
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={3}
                    value={form.edad}
                    onChange={(e) => updateField('edad', sanitizeDigitsOnly(e.target.value))}
                    placeholder="Ej. 64"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                  Sexo {!isEditing && '*'}
                </label>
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
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-sm font-semibold text-slate-700">
                    Domicilio {!isEditing && '*'}
                  </label>
                  <VoiceDictationButton
                    size="sm"
                    onTranscript={(t) => appendDictatedField('domicilio', t, sanitizeAddress)}
                  />
                </div>
                <input
                  type="text"
                  value={form.domicilio}
                  onChange={(e) => updateField('domicilio', sanitizeAddress(e.target.value))}
                  placeholder="Calle, número, colonia y referencia"
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-sm font-semibold text-slate-700">
                      Peso (kg) {!isEditing && !skippedMeasurements.peso && '*'}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setSkippedMeasurements((prev) => {
                          const next = !prev.peso;
                          if (next) updateField('peso_kg', '');
                          return { ...prev, peso: next };
                        });
                      }}
                      className={`rounded-lg border px-2 py-0.5 text-[10px] font-bold transition ${
                        skippedMeasurements.peso
                          ? 'border-amber-400 bg-amber-100 text-amber-950'
                          : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                      }`}
                    >
                      {skippedMeasurements.peso ? 'Pendiente ✓' : 'No sabe / Pendiente'}
                    </button>
                  </div>
                  <input
                    type="text"
                    inputMode="decimal"
                    disabled={skippedMeasurements.peso}
                    value={form.peso_kg}
                    onChange={(e) => {
                      updateField('peso_kg', sanitizeDecimal(e.target.value));
                      if (skippedMeasurements.peso) {
                        setSkippedMeasurements((p) => ({ ...p, peso: false }));
                      }
                    }}
                    placeholder={skippedMeasurements.peso ? 'Pendiente por confirmar' : 'Ej. 72.5'}
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200 disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-sm font-semibold text-slate-700">
                      Estatura (cm) {!isEditing && !skippedMeasurements.estatura && '*'}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setSkippedMeasurements((prev) => {
                          const next = !prev.estatura;
                          if (next) updateField('estatura_cm', '');
                          return { ...prev, estatura: next };
                        });
                      }}
                      className={`rounded-lg border px-2 py-0.5 text-[10px] font-bold transition ${
                        skippedMeasurements.estatura
                          ? 'border-amber-400 bg-amber-100 text-amber-950'
                          : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                      }`}
                    >
                      {skippedMeasurements.estatura ? 'Pendiente ✓' : 'No sabe / Pendiente'}
                    </button>
                  </div>
                  <input
                    type="text"
                    inputMode="decimal"
                    disabled={skippedMeasurements.estatura}
                    value={form.estatura_cm}
                    onChange={(e) => {
                      updateField('estatura_cm', sanitizeDecimal(e.target.value));
                      if (skippedMeasurements.estatura) {
                        setSkippedMeasurements((p) => ({ ...p, estatura: false }));
                      }
                    }}
                    placeholder={skippedMeasurements.estatura ? 'Pendiente por confirmar' : 'Ej. 165'}
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200 disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-sm font-semibold text-slate-700">
                      Núm. calzado {!isEditing && !skippedMeasurements.calzado && '*'}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setSkippedMeasurements((prev) => {
                          const next = !prev.calzado;
                          if (next) updateField('numero_calzado', '');
                          return { ...prev, calzado: next };
                        });
                      }}
                      className={`rounded-lg border px-2 py-0.5 text-[10px] font-bold transition ${
                        skippedMeasurements.calzado
                          ? 'border-amber-400 bg-amber-100 text-amber-950'
                          : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                      }`}
                    >
                      {skippedMeasurements.calzado ? 'Pendiente ✓' : 'No sabe / Pendiente'}
                    </button>
                  </div>
                  <input
                    type="text"
                    disabled={skippedMeasurements.calzado}
                    value={form.numero_calzado}
                    onChange={(e) => {
                      updateField('numero_calzado', sanitizeShoeSize(e.target.value));
                      if (skippedMeasurements.calzado) {
                        setSkippedMeasurements((p) => ({ ...p, calzado: false }));
                      }
                    }}
                    placeholder={skippedMeasurements.calzado ? 'Pendiente por confirmar' : 'Ej. 24.5 MX'}
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200 disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-sm font-semibold text-slate-700">
                      Ocupación {!isEditing && '*'}
                    </label>
                    <VoiceDictationButton
                      size="sm"
                      onTranscript={(t) =>
                        appendDictatedField('ocupacion', t, sanitizeLettersBasic)
                      }
                    />
                  </div>
                  <input
                    type="text"
                    value={form.ocupacion}
                    onChange={(e) => updateField('ocupacion', sanitizeLettersBasic(e.target.value))}
                    placeholder="Ej. Maestra jubilada"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Estado civil {!isEditing && '*'}
                  </label>
                  <select
                    value={form.estado_civil}
                    onChange={(e) => updateField('estado_civil', e.target.value)}
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  >
                    <option value="">Selecciona una opción</option>
                    {CIVIL_STATUS_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                    Religión <span className="text-xs font-normal text-slate-400">(opcional)</span>
                  </label>
                  <input
                    type="text"
                    value={form.religion}
                    onChange={(e) => updateField('religion', sanitizeLettersBasic(e.target.value))}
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
                        onChange={(e) =>
                          updateField('diabetes_detalle', sanitizeClinicalText(e.target.value))
                        }
                        placeholder="Detalle obligatorio (ej. Tipo 2 controlada, usa insulina)"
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

                  {form.tiene_hipertension ? (
                    <div className="mt-3 space-y-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {HYPERTENSION_CHIPS.map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            onClick={() => updateField('hipertension_detalle', chip)}
                            className={`min-h-[38px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                              form.hipertension_detalle === chip
                                ? 'border-rose-600 bg-rose-600 text-white'
                                : 'border-rose-200 bg-white text-rose-900 hover:bg-rose-100'
                            }`}
                          >
                            {chip}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={form.hipertension_detalle}
                        onChange={(e) =>
                          updateField('hipertension_detalle', sanitizeClinicalText(e.target.value))
                        }
                        placeholder="Detalle obligatorio (ej. Losartán 50mg, controlada, 140/90)"
                        className="min-h-[44px] w-full rounded-xl border border-rose-300 bg-white px-3.5 text-sm text-slate-900 focus:border-rose-600 focus:outline-none"
                      />
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-slate-500">
                      Aparecerá fijada en la barra superior de seguridad del expediente.
                    </p>
                  )}
                </div>

                {/* Leucemia Alert Card */}
                <div
                  className={`rounded-2xl border-2 p-4 sm:col-span-2 ${
                    form.tiene_leucemia
                      ? 'border-purple-500 bg-purple-50/70'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <AlertOctagon
                        className={`h-5 w-5 ${
                          form.tiene_leucemia ? 'text-purple-700' : 'text-slate-400'
                        }`}
                      />
                      <div>
                        <span className="text-base font-bold text-slate-900">¿Tiene leucemia?</span>
                        <p className="text-xs text-slate-500">
                          Alerta crítica por riesgo de hemorragia, cicatrización lenta o inmunosupresión.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => updateField('tiene_leucemia', !form.tiene_leucemia)}
                      className={`min-h-[46px] min-w-[96px] rounded-xl px-4 text-sm font-bold transition ${
                        form.tiene_leucemia
                          ? 'bg-purple-700 text-white'
                          : 'border border-slate-300 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {form.tiene_leucemia ? 'SÍ' : 'No'}
                    </button>
                  </div>

                  {form.tiene_leucemia && (
                    <div className="mt-3 space-y-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {LEUKEMIA_CHIPS.map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            onClick={() => updateField('leucemia_detalle', chip)}
                            className={`min-h-[38px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                              form.leucemia_detalle === chip
                                ? 'border-purple-700 bg-purple-700 text-white'
                                : 'border-purple-200 bg-white text-purple-900 hover:bg-purple-100'
                            }`}
                          >
                            {chip}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={form.leucemia_detalle}
                        onChange={(e) =>
                          updateField('leucemia_detalle', sanitizeClinicalText(e.target.value))
                        }
                        placeholder="Detalle obligatorio (ej. En remisión, quimioterapia actual)"
                        className="min-h-[44px] w-full rounded-xl border border-purple-300 bg-white px-3.5 text-sm text-slate-900 focus:border-purple-600 focus:outline-none"
                      />
                    </div>
                  )}
                </div>

                {/* First-Class Anticoagulantes Red Alert Card */}
                <div
                  className={`rounded-2xl border-2 p-4 sm:col-span-2 ${
                    form.toma_anticoagulantes
                      ? 'border-red-600 bg-red-50/80'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <AlertTriangle
                        className={`h-5 w-5 ${
                          form.toma_anticoagulantes ? 'text-red-700' : 'text-slate-400'
                        }`}
                      />
                      <div>
                        <span className="text-base font-bold text-slate-900">
                          ¿Toma anticoagulantes?
                        </span>
                        <p className="text-xs text-slate-500">
                          Alerta crítica de sangrado (Aspirina, Clopidogrel, Warfarina, Rivaroxabán).
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        updateField('toma_anticoagulantes', !form.toma_anticoagulantes)
                      }
                      className={`min-h-[46px] min-w-[96px] rounded-xl px-4 text-sm font-bold transition ${
                        form.toma_anticoagulantes
                          ? 'bg-red-700 text-white'
                          : 'border border-slate-300 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {form.toma_anticoagulantes ? 'SÍ' : 'No'}
                    </button>
                  </div>

                  {form.toma_anticoagulantes && (
                    <div className="mt-3 space-y-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {ANTICOAGULANT_CHIPS.map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            onClick={() => updateField('anticoagulantes_detalle', chip)}
                            className={`min-h-[38px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                              form.anticoagulantes_detalle === chip
                                ? 'border-red-700 bg-red-700 text-white'
                                : 'border-red-200 bg-white text-red-900 hover:bg-red-100'
                            }`}
                          >
                            {chip}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={form.anticoagulantes_detalle ?? ''}
                        onChange={(e) =>
                          updateField(
                            'anticoagulantes_detalle',
                            sanitizeClinicalText(e.target.value)
                          )
                        }
                        placeholder="Medicamento y dosis (ej. Aspirina 100mg diaria, Warfarina)"
                        className="min-h-[44px] w-full rounded-xl border border-red-300 bg-white px-3.5 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Surgery & Medical-Omission Liability Notice */}
              <div className="flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50/85 px-4 py-3 text-xs font-semibold text-amber-950">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <p>
                  <strong>Aviso sobre cirugías y padecimientos:</strong> En caso de no reportar
                  cirugías previas, padecimientos, alergias o medicamentos, la profesional queda
                  deslindada de cualquier problema o complicación derivada de dicha omisión. Los
                  campos que se dejen en blanco se registran automáticamente como sin antecedentes.
                </p>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-sm font-bold text-slate-800">
                    Alergias a medicamentos o materiales{' '}
                    <span className="text-xs font-normal text-slate-400">(dejar vacío si no aplica)</span>
                  </label>
                  <VoiceDictationButton
                    size="sm"
                    onTranscript={(t) => appendDictatedField('alergias_medicamentos', t)}
                  />
                </div>
                <input
                  type="text"
                  value={form.alergias_medicamentos}
                  onChange={(e) =>
                    updateField('alergias_medicamentos', sanitizeClinicalText(e.target.value))
                  }
                  placeholder="Ej. Penicilina, lidocaína, látex (vacío = ninguna)"
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-red-500 focus:outline-none focus:ring-2 focus:ring-red-100"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-sm font-semibold text-slate-700">
                      Cirugías / Operaciones previas
                    </label>
                    <VoiceDictationButton
                      size="sm"
                      onTranscript={(t) => appendDictatedField('operaciones', t)}
                    />
                  </div>
                  <input
                    type="text"
                    value={form.operaciones}
                    onChange={(e) =>
                      updateField('operaciones', sanitizeClinicalText(e.target.value))
                    }
                    placeholder="Ej. Cirugía de juanete pie derecho (vacío = ninguna)"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-sm font-semibold text-slate-700">
                      Fracturas previas
                    </label>
                    <VoiceDictationButton
                      size="sm"
                      onTranscript={(t) => appendDictatedField('fracturas', t)}
                    />
                  </div>
                  <input
                    type="text"
                    value={form.fracturas}
                    onChange={(e) =>
                      updateField('fracturas', sanitizeClinicalText(e.target.value))
                    }
                    placeholder="Ej. Tobillo izquierdo (vacío = ninguna)"
                    className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-sm font-semibold text-slate-700">
                    Otros padecimientos relevantes
                  </label>
                  <VoiceDictationButton
                    size="sm"
                    onTranscript={(t) => appendDictatedField('otros_padecimientos', t)}
                  />
                </div>
                <input
                  type="text"
                  value={form.otros_padecimientos}
                  onChange={(e) =>
                    updateField('otros_padecimientos', sanitizeClinicalText(e.target.value))
                  }
                  placeholder="Ej. Insuficiencia venosa, artritis (vacío = ninguno)"
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-sm font-semibold text-slate-700">
                    Antecedentes familiares
                  </label>
                  <VoiceDictationButton
                    size="sm"
                    onTranscript={(t) => appendDictatedField('antecedentes_familiares', t)}
                  />
                </div>
                <input
                  type="text"
                  value={form.antecedentes_familiares}
                  onChange={(e) =>
                    updateField('antecedentes_familiares', sanitizeClinicalText(e.target.value))
                  }
                  placeholder="Ej. Madre con diabetes tipo 2 (vacío = ninguno)"
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 px-4 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-sm font-semibold text-slate-700">
                    Nota destacada de alerta clínica{' '}
                    <span className="text-xs font-normal text-slate-400">(opcional)</span>
                  </label>
                  <VoiceDictationButton
                    size="sm"
                    onTranscript={(t) => appendDictatedField('alerta_clinica_nota', t)}
                  />
                </div>
                <textarea
                  rows={2}
                  value={form.alerta_clinica_nota}
                  onChange={(e) =>
                    updateField('alerta_clinica_nota', sanitizeClinicalText(e.target.value))
                  }
                  placeholder="Instrucción especial visible en la barra fija superior (opcional)"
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
                    onChange={(e) =>
                      updateField('responsable_nombre', sanitizePersonName(e.target.value))
                    }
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
                    onChange={(e) =>
                      updateField('responsable_telefono', sanitizePhone(e.target.value))
                    }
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
                  onChange={(e) =>
                    updateField('responsable_parentesco', sanitizeLettersBasic(e.target.value))
                  }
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
                      <p className="text-base font-bold text-slate-900">
                        Paciente VIP {!isAdmin && <span className="text-xs font-semibold text-slate-400">(Solo admin)</span>}
                      </p>
                      <p className="text-xs text-slate-500">
                        Mantiene precio preferencial congelado.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={!isAdmin}
                      onClick={() => updateField('es_vip', !form.es_vip)}
                      className={`min-h-[46px] min-w-[96px] rounded-xl px-4 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-60 ${
                        form.es_vip
                          ? 'border border-amber-500 bg-gradient-to-r from-amber-300 via-yellow-300 to-amber-400 text-amber-950 shadow-sm'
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
                        disabled={!isAdmin}
                        value={form.precio_congelado_vip}
                        onChange={(e) => updateField('precio_congelado_vip', e.target.value)}
                        placeholder="Ej. 450"
                        className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3.5 text-base disabled:bg-slate-100 disabled:text-slate-500"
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
                        Saldo pendiente actual ($ MXN){' '}
                        {isEditing ? (
                          <span className="text-xs font-semibold text-slate-400">(Solo lectura)</span>
                        ) : (
                          !isAdmin && (
                            <span className="text-xs font-semibold text-slate-400">(Solo admin)</span>
                          )
                        )}
                      </label>
                      <p className="text-xs text-slate-500">
                        {isEditing
                          ? 'En expedientes existentes, los adeudos y abonos se registran desde Cobros → Adeudos para conservar la trazabilidad.'
                          : 'Si el paciente tiene un adeudo previo, aparecerá en rojo en la barra fija.'}
                      </p>
                    </div>
                  </div>
                  <input
                    id="saldo-pendiente-input"
                    type="number"
                    min={0}
                    step="0.01"
                    disabled={isEditing || !isAdmin}
                    value={form.saldo_pendiente}
                    onChange={(e) => updateField('saldo_pendiente', e.target.value)}
                    className="min-h-[46px] w-44 rounded-xl border border-slate-300 bg-white px-4 text-right text-base font-bold text-slate-900 focus:border-emerald-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
                  />
                </div>
              </div>

              {/* Per-patient WhatsApp Bot Opt-Out */}
              <label className="flex cursor-pointer items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 transition hover:bg-slate-50">
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    No enviar recordatorios automáticos de WhatsApp
                  </p>
                  <p className="text-xs text-slate-500">
                    Marca esta casilla si el paciente pidió no recibir mensajes automáticos del bot
                    (aún podrás enviarle recibos o citas manualmente).
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(form.whatsapp_opt_out)}
                  onChange={(e) => updateField('whatsapp_opt_out', e.target.checked)}
                  className="h-5 w-5 shrink-0 rounded border-slate-300 accent-emerald-700"
                />
              </label>
            </div>
          )}
        </form>

        {/* Sticky Modal Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <button
            type="button"
            onClick={requestClose}
            disabled={submitting}
            className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-base font-semibold text-slate-700 transition hover:bg-slate-100"
          >
            Cancelar
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            {!isEditing && activeSection === 'personal' && (
              <button
                type="button"
                onClick={() => setActiveSection('alerts')}
                className="min-h-[48px] rounded-xl bg-emerald-700 px-6 py-2.5 text-base font-bold text-white shadow-sm transition hover:bg-emerald-800"
              >
                Ir a 2. Alertas médicas →
              </button>
            )}
            {!isEditing && activeSection === 'alerts' && (
              <button
                type="button"
                onClick={() => setActiveSection('family')}
                className="min-h-[48px] rounded-xl border border-emerald-300 bg-emerald-50 px-5 py-2.5 text-sm font-bold text-emerald-900 transition hover:bg-emerald-100"
              >
                Ir a 3. Familiar responsable →
              </button>
            )}
            {!isEditing && activeSection === 'family' && (
              <button
                type="button"
                onClick={() => setActiveSection('tracking')}
                className="min-h-[48px] rounded-xl border border-emerald-300 bg-emerald-50 px-5 py-2.5 text-sm font-bold text-emerald-900 transition hover:bg-emerald-100"
              >
                Ir a 4. Seguimiento y VIP →
              </button>
            )}
            {(isEditing || activeSection !== 'personal') && (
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
            )}
          </div>
        </div>

        {/* Unsaved-changes Guard Overlay */}
        {confirmDiscardOpen && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
            <div className="w-full max-w-sm rounded-2xl border border-amber-300 bg-white p-5 shadow-2xl">
              <div className="flex items-center gap-2.5 text-amber-700">
                <AlertTriangle className="h-6 w-6 shrink-0" />
                <h3 className="text-base font-extrabold text-slate-900">
                  ¿Salir sin guardar el expediente?
                </h3>
              </div>
              <p className="mt-2 text-xs text-slate-600">
                Hay datos capturados sin guardar. Si cierras ahora se perderán los cambios.
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDiscardOpen(false)}
                  className="min-h-[40px] rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white hover:bg-emerald-800"
                >
                  Seguir editando
                </button>
                <button
                  type="button"
                  onClick={onCancel}
                  className="min-h-[40px] rounded-xl border border-red-200 bg-red-50 px-4 text-xs font-bold text-red-800 hover:bg-red-100"
                >
                  Descartar y cerrar
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
