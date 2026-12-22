import {
  ArrowLeft,
  Award,
  CalendarDays,
  ClipboardList,
  Edit3,
  Phone,
  RefreshCw,
  Star,
  Trash2,
  User,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import { MedicalAlertBanner } from '../components/MedicalAlertBanner';
import { PatientForm } from '../components/PatientForm';
import type { Patient, PatientPayload, User as AuthUser } from '../types';

interface PatientDetailPageProps {
  patientId: number;
  currentUser: AuthUser;
  onBack: () => void;
  onDeleted: () => void;
}

function formatMxn(amount: number): string {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
  }).format(amount);
}

function formatDateEs(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return isoDate;
  }
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

function InfoField({ label, value }: { label: string; value?: string | number | null }) {
  const display =
    value !== null && value !== undefined && String(value).trim() !== ''
      ? String(value)
      : 'Sin registrar';
  const isEmpty = display === 'Sin registrar';

  return (
    <div className="rounded-xl bg-slate-50 px-3.5 py-2.5">
      <p className="text-xs font-semibold text-slate-500">{label}</p>
      <p className={`mt-0.5 text-sm font-semibold ${isEmpty ? 'text-slate-400' : 'text-slate-900'}`}>
        {display}
      </p>
    </div>
  );
}

export function PatientDetailPage({
  patientId,
  currentUser,
  onBack,
  onDeleted,
}: PatientDetailPageProps) {
  const [patient, setPatient] = useState<Patient | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editSection, setEditSection] = useState<'personal' | 'alerts' | 'family' | 'tracking' | null>(
    null
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadPatient = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.getPatient(patientId);
      setPatient(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el expediente del paciente.');
    } finally {
      setLoading(false);
    }
  }, [patientId]);

  useEffect(() => {
    void loadPatient();
  }, [loadPatient]);

  async function handleUpdate(payload: PatientPayload) {
    if (!patient) {
      return;
    }
    const updated = await apiClient.updatePatient(patient.id, payload);
    setPatient(updated);
    setEditSection(null);
  }

  async function handleDelete() {
    if (!patient) {
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await apiClient.deletePatient(patient.id);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el expediente.');
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl p-6 sm:p-8">
        <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center text-base font-semibold text-slate-500">
          Cargando expediente clínico...
        </div>
      </div>
    );
  }

  if (!patient) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 p-6 sm:p-8">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Volver a expedientes</span>
        </button>
        <div className="rounded-2xl border border-red-300 bg-red-50 p-5 text-sm font-semibold text-red-800">
          {error || 'No se encontró el expediente solicitado.'}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-8">
      {/* Pinned High-Contrast Medical Safety Banner */}
      <MedicalAlertBanner patient={patient} onEditAlerts={() => setEditSection('alerts')} />

      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 transition hover:bg-slate-100"
        >
          <ArrowLeft className="h-5 w-5" />
          <span>Volver a expedientes</span>
        </button>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setEditSection('personal')}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-800"
          >
            <Edit3 className="h-4 w-4" />
            <span>Editar expediente</span>
          </button>

          {currentUser.role === 'podologa' && (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-red-200 bg-white px-4 py-2.5 text-sm font-bold text-red-700 transition hover:bg-red-50"
            >
              <Trash2 className="h-4 w-4" />
              <span>Eliminar</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
        >
          {error}
        </div>
      )}

      {/* Patient Identity Header */}
      <header className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">
              Expediente #{patient.id}
            </p>
            <h2 className="mt-1 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
              {patient.apellidos}, <span className="font-semibold text-slate-700">{patient.nombres}</span>
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-slate-600">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <CalendarDays className="h-4 w-4 text-slate-400" />
                Registro: {formatDateEs(patient.fecha_registro)}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Phone className="h-4 w-4 text-slate-400" />
                {patient.telefono || 'Sin teléfono'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {patient.es_vip === 1 && (
              <span className="inline-flex items-center gap-1.5 rounded-xl bg-teal-100 px-3.5 py-2 text-sm font-bold text-teal-900">
                <Star className="h-4 w-4" />
                Paciente VIP
                {patient.precio_congelado_vip !== null
                  ? ` (${formatMxn(patient.precio_congelado_vip)})`
                  : ''}
              </span>
            )}
            {patient.es_recurrente === 1 && (
              <span className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-100 px-3.5 py-2 text-sm font-bold text-emerald-900">
                <RefreshCw className="h-4 w-4" />
                Cada {patient.frecuencia_dias} días
              </span>
            )}
          </div>
        </div>

        {/* Clinical & Loyalty Summary Strip */}
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
            <p className="text-xs font-semibold text-slate-500">Consultas completadas</p>
            <p className="mt-1 text-2xl font-extrabold text-slate-900">
              {patient.consultas_completadas}
            </p>
            {patient.consultas_completadas >= 3 && patient.es_vip === 0 && (
              <p className="mt-0.5 text-xs font-bold text-teal-700">Elegible para VIP</p>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
            <p className="flex items-center gap-1 text-xs font-semibold text-slate-500">
              <Award className="h-3.5 w-3.5 text-emerald-700" />
              Lealtad 6+1
            </p>
            <p className="mt-1 text-2xl font-extrabold text-slate-900">
              {patient.contador_lealtad} / 6
            </p>
            {patient.recompensa_disponible === 1 && (
              <p className="mt-0.5 text-xs font-bold text-emerald-700">
                ¡7mo servicio gratis listo!
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
            <p className="text-xs font-semibold text-slate-500">Estado VIP</p>
            <p className="mt-1 text-lg font-extrabold text-slate-900">
              {patient.es_vip === 1 ? 'Activo' : 'Estándar'}
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {patient.es_vip === 1 && patient.precio_congelado_vip !== null
                ? `Precio: ${formatMxn(patient.precio_congelado_vip)}`
                : 'Tarifa regular'}
            </p>
          </div>

          <div
            className={`rounded-2xl border p-3.5 ${
              patient.saldo_pendiente > 0
                ? 'border-red-300 bg-red-50'
                : 'border-slate-200 bg-slate-50'
            }`}
          >
            <p
              className={`text-xs font-semibold ${
                patient.saldo_pendiente > 0 ? 'text-red-700' : 'text-slate-500'
              }`}
            >
              Saldo pendiente
            </p>
            <p
              className={`mt-1 text-2xl font-extrabold ${
                patient.saldo_pendiente > 0 ? 'text-red-700' : 'text-slate-900'
              }`}
            >
              {formatMxn(patient.saldo_pendiente)}
            </p>
          </div>
        </div>
      </header>

      {/* Personal Information */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
            <User className="h-5 w-5 text-emerald-700" />
            <span>Datos personales</span>
          </h3>
          <button
            type="button"
            onClick={() => setEditSection('personal')}
            className="min-h-[40px] rounded-xl px-3 text-sm font-semibold text-emerald-700 hover:bg-emerald-50"
          >
            Editar
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <InfoField label="Domicilio" value={patient.domicilio} />
          <InfoField label="Sexo" value={patient.sexo} />
          <InfoField label="Edad" value={patient.edad !== null ? `${patient.edad} años` : null} />
          <InfoField label="Estado civil" value={patient.estado_civil} />
          <InfoField label="Religión" value={patient.religion} />
          <InfoField label="Ocupación" value={patient.ocupacion} />
          <InfoField
            label="Peso"
            value={patient.peso_kg !== null ? `${patient.peso_kg} kg` : null}
          />
          <InfoField
            label="Estatura"
            value={patient.estatura_cm !== null ? `${patient.estatura_cm} cm` : null}
          />
          <InfoField label="Número de calzado" value={patient.numero_calzado} />
        </div>
      </section>

      {/* Responsible Family Member */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
            <Users className="h-5 w-5 text-emerald-700" />
            <span>Familiar o persona responsable</span>
          </h3>
          <button
            type="button"
            onClick={() => setEditSection('family')}
            className="min-h-[40px] rounded-xl px-3 text-sm font-semibold text-emerald-700 hover:bg-emerald-50"
          >
            Editar
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <InfoField label="Nombre del responsable" value={patient.responsable_nombre} />
          <InfoField label="Teléfono del responsable" value={patient.responsable_telefono} />
          <InfoField label="Parentesco" value={patient.responsable_parentesco} />
        </div>
      </section>

      {/* Clinical History Placeholder for Phase 2 */}
      <section className="rounded-3xl border-2 border-dashed border-slate-200 bg-white p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
            <ClipboardList className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-900">Historial de consultas clínicas</h3>
            <p className="mt-1 text-sm text-slate-500">
              Disponible en la Fase 2: registro de consultas con podograma interactivo, dictado por
              voz, fotos antes y después, y consentimiento informado firmado en PDF.
            </p>
          </div>
        </div>
      </section>

      {/* Edit Modal */}
      {editSection && (
        <PatientForm
          initialPatient={patient}
          initialSection={editSection}
          onSubmit={handleUpdate}
          onCancel={() => setEditSection(null)}
        />
      )}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
            <h3 className="text-lg font-extrabold text-slate-900">
              ¿Eliminar este expediente?
            </h3>
            <p className="mt-2 text-sm text-slate-600">
              Se eliminará permanentemente el expediente de{' '}
              <span className="font-bold text-slate-900">
                {patient.apellidos}, {patient.nombres}
              </span>
              . Esta acción no se puede deshacer.
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDelete(false)}
                className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDelete}
                className="min-h-[48px] rounded-xl bg-red-700 px-5 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-60"
              >
                {deleting ? 'Eliminando...' : 'Sí, eliminar expediente'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
