import { AlertTriangle, CalendarPlus, Clock, Save, Search, UserCheck, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import type {
  Appointment,
  AppointmentOrigin,
  AppointmentPayload,
  AppointmentStatus,
  Patient,
} from '../types';
import { VoiceDictationButton } from './VoiceDictationButton';

const QUICK_TIMES = [
  '09:00',
  '10:00',
  '11:00',
  '12:00',
  '13:00',
  '16:00',
  '17:00',
  '18:00',
];

const ORIGIN_OPTIONS: { value: AppointmentOrigin; label: string }[] = [
  { value: 'confirmafy', label: 'Confirmafy' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'telefono', label: 'Teléfono' },
  { value: 'presencial', label: 'Presencial' },
  { value: 'otro', label: 'Otro' },
];

const STATUS_OPTIONS: { value: AppointmentStatus; label: string }[] = [
  { value: 'programada', label: 'Programada' },
  { value: 'asistio', label: 'Asistió' },
  { value: 'no_asistio', label: 'No asistió' },
  { value: 'cancelo', label: 'Canceló' },
];

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function splitFechaHora(fechaHora?: string, defaultDate?: string): { date: string; time: string } {
  if (fechaHora && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(fechaHora)) {
    return {
      date: fechaHora.slice(0, 10),
      time: fechaHora.slice(11, 16),
    };
  }
  return {
    date: defaultDate || getLocalTodayIso(),
    time: '10:00',
  };
}

interface PresetPatient {
  id: number;
  apellidos: string;
  nombres: string;
  telefono?: string | null;
}

interface AppointmentFormModalProps {
  initialAppointment?: Appointment | null;
  presetPatient?: PresetPatient | null;
  defaultDate?: string;
  defaultMotivo?: string;
  onSubmit: (payload: AppointmentPayload) => Promise<void>;
  onCancel: () => void;
}

export function AppointmentFormModal({
  initialAppointment,
  presetPatient,
  defaultDate,
  defaultMotivo,
  onSubmit,
  onCancel,
}: AppointmentFormModalProps) {
  const initialDT = splitFechaHora(initialAppointment?.fecha_hora, defaultDate);

  const [selectedPatient, setSelectedPatient] = useState<PresetPatient | null>(() => {
    if (initialAppointment?.patient_id && initialAppointment.patient_apellidos) {
      return {
        id: initialAppointment.patient_id,
        apellidos: initialAppointment.patient_apellidos,
        nombres: initialAppointment.patient_nombres ?? '',
        telefono: initialAppointment.patient_telefono,
      };
    }
    return presetPatient ?? null;
  });

  const [patientQuery, setPatientQuery] = useState('');
  const [patientResults, setPatientResults] = useState<Patient[]>([]);
  const [searchingPatients, setSearchingPatients] = useState(false);

  const [date, setDate] = useState(initialDT.date);
  const [time, setTime] = useState(initialDT.time);
  const [origen, setOrigen] = useState<AppointmentOrigin>(
    (initialAppointment?.origen as AppointmentOrigin) || 'confirmafy'
  );
  const [estado, setEstado] = useState<AppointmentStatus>(
    initialAppointment?.estado || 'programada'
  );
  const [motivo, setMotivo] = useState(initialAppointment?.motivo ?? defaultMotivo ?? '');
  const [notas, setNotas] = useState(initialAppointment?.notas ?? '');
  const [resolveConflict, setResolveConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasSyncConflict = initialAppointment?.sync_conflict === 1;

  useEffect(() => {
    if (selectedPatient) {
      setPatientResults([]);
      return;
    }

    let active = true;
    const timer = window.setTimeout(() => {
      setSearchingPatients(true);
      apiClient
        .listPatients({ q: patientQuery.trim() || undefined })
        .then((res) => {
          if (active) {
            setPatientResults(res.patients.slice(0, 8));
          }
        })
        .catch(() => {
          if (active) {
            setPatientResults([]);
          }
        })
        .finally(() => {
          if (active) {
            setSearchingPatients(false);
          }
        });
    }, 150);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [patientQuery, selectedPatient]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (!date || !time) {
      setError('Selecciona fecha y hora para la cita.');
      return;
    }

    if (!selectedPatient && !motivo.trim() && !notas.trim()) {
      setError('Selecciona un paciente del expediente o escribe nombre y motivo de la cita.');
      return;
    }

    setSaving(true);
    try {
      await onSubmit({
        patient_id: selectedPatient?.id ?? null,
        fecha_hora: `${date}T${time}`,
        origen,
        estado,
        motivo: motivo.trim(),
        notas: notas.trim(),
        ...(hasSyncConflict && resolveConflict ? { resolve_conflict: true } : {}),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la cita.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
              <CalendarPlus className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">
                {initialAppointment ? 'Editar / Reprogramar cita' : 'Agendar nueva cita'}
              </h2>
              <p className="text-xs font-medium text-slate-500">
                Control de agenda, Confirmafy y seguimiento de asistencia
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 space-y-5 overflow-y-auto p-6">
          {error && (
            <div
              role="alert"
              className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
            >
              {error}
            </div>
          )}

          {hasSyncConflict && (
            <div className="space-y-2.5 rounded-2xl border border-amber-400 bg-amber-50 p-4 text-xs text-amber-950">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div className="space-y-1">
                  <p className="text-sm font-extrabold text-amber-950">
                    Conflicto de Confirmafy — recordatorios pausados
                  </p>
                  {initialAppointment?.sync_conflict_reason && (
                    <p className="leading-relaxed text-amber-900">
                      {initialAppointment.sync_conflict_reason}
                    </p>
                  )}
                </div>
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-amber-300 bg-white/90 px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={resolveConflict}
                  onChange={(e) => setResolveConflict(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-amber-400 accent-emerald-700"
                />
                <span className="font-bold text-slate-900">
                  Confirmo que el paciente asignado es correcto y deseo resolver el conflicto
                  (reactiva recordatorios de WhatsApp)
                </span>
              </label>
            </div>
          )}

          {/* Patient Picker */}
          <div className="space-y-2">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500">
              Paciente
            </label>

            {selectedPatient ? (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <UserCheck className="h-5 w-5 text-emerald-700" />
                  <div>
                    <p className="text-sm font-extrabold text-slate-900">
                      {selectedPatient.apellidos}, {selectedPatient.nombres}
                    </p>
                    <p className="text-xs text-slate-600">
                      Expediente #{selectedPatient.id}
                      {selectedPatient.telefono ? ` • Tel: ${selectedPatient.telefono}` : ''}
                    </p>
                  </div>
                </div>
                {!presetPatient && (
                  <button
                    type="button"
                    onClick={() => setSelectedPatient(null)}
                    className="min-h-[36px] rounded-xl border border-emerald-300 bg-white px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                  >
                    Cambiar
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={patientQuery}
                    onChange={(e) => setPatientQuery(e.target.value)}
                    placeholder="Buscar paciente por apellido, nombre o teléfono (opcional si es 1ra vez)..."
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white pl-10 pr-4 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>

                {searchingPatients ? (
                  <p className="text-xs text-slate-400">Buscando expedientes...</p>
                ) : patientResults.length > 0 ? (
                  <div className="max-h-44 space-y-1 overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-1.5">
                    {patientResults.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() =>
                          setSelectedPatient({
                            id: p.id,
                            apellidos: p.apellidos,
                            nombres: p.nombres,
                            telefono: p.telefono,
                          })
                        }
                        className="flex w-full items-center justify-between rounded-xl bg-white px-3 py-2 text-left text-xs transition hover:bg-emerald-50"
                      >
                        <span className="font-bold text-slate-900">
                          {p.apellidos}, <span className="font-medium text-slate-700">{p.nombres}</span>
                        </span>
                        <span className="text-slate-500">{p.telefono || `#${p.id}`}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    Si es paciente de primera vez sin expediente, deja esto vacío y anota su nombre en{' '}
                    <span className="font-semibold">Motivo</span>.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Date & Time */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
                Fecha
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
                className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
                Hora
              </label>
              <div className="relative">
                <Clock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  required
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Quick Time Slots */}
          <div className="flex flex-wrap gap-1.5">
            {QUICK_TIMES.map((slot) => (
              <button
                key={slot}
                type="button"
                onClick={() => setTime(slot)}
                className={`min-h-[36px] rounded-xl border px-3 text-xs font-bold transition ${
                  time === slot
                    ? 'border-emerald-700 bg-emerald-700 text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-emerald-50'
                }`}
              >
                {slot}
              </button>
            ))}
          </div>

          {/* Origin & Status */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
                Origen de la cita
              </label>
              <select
                value={origen}
                onChange={(e) => setOrigen(e.target.value as AppointmentOrigin)}
                className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
              >
                {ORIGIN_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
                Estado
              </label>
              <select
                value={estado}
                onChange={(e) => setEstado(e.target.value as AppointmentStatus)}
                className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
              >
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Motivo & Notas */}
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Motivo / servicio agendado
              </label>
              <VoiceDictationButton
                size="sm"
                onTranscript={(t) =>
                  setMotivo((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                }
              />
            </div>
            <input
              type="text"
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              placeholder="Ej. Quiropodia mensual, revisión uña encarnada, paciente nuevo..."
              className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Notas de agenda / confirmación (opcional)
              </label>
              <VoiceDictationButton
                size="sm"
                onTranscript={(t) =>
                  setNotas((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                }
              />
            </div>
            <textarea
              rows={2}
              value={notas}
              onChange={(e) => setNotas(e.target.value)}
              placeholder="Ej. Confirmó por Confirmafy, avisó que llega 10 min tarde, canceló por lluvia..."
              className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          {/* Actions */}
          <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              disabled={saving}
              onClick={onCancel}
              className="min-h-[48px] rounded-2xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-bold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
            >
              <Save className="h-4 w-4" />
              <span>{saving ? 'Guardando...' : 'Guardar cita'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
