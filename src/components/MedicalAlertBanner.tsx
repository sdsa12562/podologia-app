import {
  AlertOctagon,
  AlertTriangle,
  Bone,
  CheckCircle2,
  CircleDollarSign,
  HeartPulse,
  Pill,
  Scissors,
  ShieldAlert,
  Users,
} from 'lucide-react';
import type { Patient } from '../types';

interface MedicalAlertBannerProps {
  patient: Patient;
  onEditAlerts?: () => void;
}

function formatMxn(amount: number): string {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
  }).format(amount);
}

export function hasRealAlertText(value: string | null | undefined): boolean {
  if (!value) return false;
  const cleaned = value.trim().toLowerCase().replace(/[.\s]+$/g, '');
  if (!cleaned) return false;
  return !['ninguna', 'ninguno', 'ningun', 'ningún', 'no', 'n/a', 'na', 'sin', 'nada', '-'].includes(
    cleaned
  );
}

export function hasMedicalAlerts(patient: Patient): boolean {
  return Boolean(
    patient.fuera_de_competencia === 1 ||
      patient.tiene_diabetes === 1 ||
      patient.tiene_hipertension === 1 ||
      patient.tiene_leucemia === 1 ||
      patient.toma_anticoagulantes === 1 ||
      hasRealAlertText(patient.alergias_medicamentos) ||
      hasRealAlertText(patient.operaciones) ||
      hasRealAlertText(patient.fracturas) ||
      hasRealAlertText(patient.otros_padecimientos) ||
      hasRealAlertText(patient.antecedentes_familiares) ||
      hasRealAlertText(patient.alerta_clinica_nota) ||
      patient.saldo_pendiente > 0
  );
}

/**
 * Always-pinned high-contrast clinical safety banner displayed at the top of PatientDetailPage.
 */
export function MedicalAlertBanner({ patient, onEditAlerts }: MedicalAlertBannerProps) {
  const isOutOfScope = patient.fuera_de_competencia === 1;
  const hasDiabetes = patient.tiene_diabetes === 1;
  const isHighRiskDiabetes =
    hasDiabetes &&
    Boolean(
      patient.diabetes_detalle &&
        /hiper|alto riesgo|descontrol|insulina|neuropat/i.test(patient.diabetes_detalle)
    );
  const hasHypertension = patient.tiene_hipertension === 1;
  const hasLeukemia = patient.tiene_leucemia === 1;
  const hasAnticoagulants = patient.toma_anticoagulantes === 1;
  const allergies = hasRealAlertText(patient.alergias_medicamentos)
    ? patient.alergias_medicamentos!.trim()
    : '';
  const surgeries = hasRealAlertText(patient.operaciones) ? patient.operaciones!.trim() : '';
  const fractures = hasRealAlertText(patient.fracturas) ? patient.fracturas!.trim() : '';
  const otherConditions = hasRealAlertText(patient.otros_padecimientos)
    ? patient.otros_padecimientos!.trim()
    : '';
  const familyHistory = hasRealAlertText(patient.antecedentes_familiares)
    ? patient.antecedentes_familiares!.trim()
    : '';
  const clinicalNote = hasRealAlertText(patient.alerta_clinica_nota)
    ? patient.alerta_clinica_nota!.trim()
    : '';
  const balance = Number(patient.saldo_pendiente || 0);

  const anyAlert = hasMedicalAlerts(patient);
  const hasCriticalMedicalRisk =
    isOutOfScope || hasDiabetes || hasLeukemia || hasAnticoagulants || Boolean(allergies);

  if (!anyAlert) {
    return (
      <div
        role="status"
        aria-label="Estado de seguridad médica"
        className="sticky top-0 z-30 rounded-2xl border-2 border-emerald-300 bg-emerald-50 px-4 py-3 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-700" />
            <div>
              <p className="text-sm font-bold text-emerald-950">
                Sin alertas médicas críticas ni adeudos registrados
              </p>
              <p className="text-xs text-emerald-800">
                Verifica verbalmente alergias o cambios de salud antes de iniciar la consulta.
              </p>
            </div>
          </div>
          {onEditAlerts && (
            <button
              type="button"
              onClick={onEditAlerts}
              className="min-h-[44px] rounded-xl border border-emerald-400 bg-white px-4 py-2 text-sm font-semibold text-emerald-900 transition hover:bg-emerald-100"
            >
              Actualizar alertas
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <section
      role="alert"
      aria-label="Alertas médicas críticas del paciente"
      className={`sticky top-0 z-30 overflow-hidden rounded-2xl border-2 shadow-md ${
        hasCriticalMedicalRisk
          ? 'border-red-600 bg-red-50'
          : 'border-amber-500 bg-amber-50'
      }`}
    >
      {/* Top high-contrast header strip */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-white ${
          isOutOfScope
            ? 'bg-red-800'
            : hasCriticalMedicalRisk
              ? 'bg-red-700'
              : 'bg-amber-600'
        }`}
      >
        <div className="flex items-center gap-2.5">
          {isOutOfScope ? (
            <AlertOctagon className="h-5 w-5 shrink-0" />
          ) : (
            <ShieldAlert className="h-5 w-5 shrink-0" />
          )}
          <span className="text-sm font-extrabold uppercase tracking-wide">
            {isOutOfScope
              ? '⚠️ Requiere valoración médica / Fuera de competencia'
              : 'Alertas médicas del paciente — Revisar antes de atender'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {balance > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs font-extrabold text-red-700 shadow-sm">
              <CircleDollarSign className="h-4 w-4" />
              Saldo pendiente: {formatMxn(balance)}
            </span>
          )}
          {onEditAlerts && (
            <button
              type="button"
              onClick={onEditAlerts}
              className="min-h-[36px] rounded-lg bg-white/15 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-white/25"
            >
              Editar alertas
            </button>
          )}
        </div>
      </div>

      {/* Alert details body */}
      <div className="space-y-2.5 px-4 py-3">
        <div className="flex flex-wrap gap-2">
          {isOutOfScope && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border-2 border-red-800 bg-red-700 px-3 py-1.5 text-sm font-extrabold text-white">
              <AlertOctagon className="h-4 w-4 shrink-0" />
              Fuera de competencia / Referir
            </span>
          )}

          {hasDiabetes && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-xl border-2 px-3 py-1.5 text-sm font-extrabold ${
                isHighRiskDiabetes
                  ? 'border-red-700 bg-red-600 text-white'
                  : 'border-red-500 bg-red-100 text-red-950'
              }`}
            >
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {isHighRiskDiabetes ? 'DIABETES ALTO RIESGO' : 'DIABETES'}
              {patient.diabetes_detalle ? `: ${patient.diabetes_detalle}` : ''}
            </span>
          )}

          {hasLeukemia && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border-2 border-purple-700 bg-purple-700 px-3 py-1.5 text-sm font-extrabold text-white">
              <AlertOctagon className="h-4 w-4 shrink-0" />
              LEUCEMIA{patient.leucemia_detalle ? `: ${patient.leucemia_detalle}` : ''}
            </span>
          )}

          {hasAnticoagulants && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border-2 border-red-800 bg-red-700 px-3 py-1.5 text-sm font-extrabold text-white shadow-sm">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              ANTICOAGULANTES
              {patient.anticoagulantes_detalle ? `: ${patient.anticoagulantes_detalle}` : ''}
            </span>
          )}

          {hasHypertension && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400 bg-rose-100 px-3 py-1.5 text-sm font-bold text-rose-950">
              <HeartPulse className="h-4 w-4 shrink-0 text-rose-700" />
              Hipertensión{patient.hipertension_detalle ? `: ${patient.hipertension_detalle}` : ''}
            </span>
          )}

          {allergies && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border-2 border-red-500 bg-white px-3 py-1.5 text-sm font-bold text-red-900">
              <Pill className="h-4 w-4 shrink-0 text-red-600" />
              Alergias: {allergies}
            </span>
          )}

          {surgeries && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400 bg-amber-100 px-3 py-1.5 text-sm font-semibold text-amber-950">
              <Scissors className="h-4 w-4 shrink-0 text-amber-800" />
              Cirugías: {surgeries}
            </span>
          )}

          {fractures && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400 bg-amber-100 px-3 py-1.5 text-sm font-semibold text-amber-950">
              <Bone className="h-4 w-4 shrink-0 text-amber-800" />
              Fracturas: {fractures}
            </span>
          )}

          {otherConditions && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-900">
              Otros: {otherConditions}
            </span>
          )}

          {familyHistory && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-sm font-semibold text-indigo-950">
              <Users className="h-4 w-4 shrink-0 text-indigo-700" />
              Antecedentes familiares: {familyHistory}
            </span>
          )}
        </div>

        {clinicalNote && (
          <div className="rounded-xl border border-red-300 bg-white px-3.5 py-2 text-sm font-semibold text-red-950">
            <span className="font-extrabold text-red-700">Nota clínica importante: </span>
            {clinicalNote}
          </div>
        )}
      </div>
    </section>
  );
}
