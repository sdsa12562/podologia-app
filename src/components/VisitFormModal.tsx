import { AlertTriangle, Check, Plus, Save, Stethoscope, X } from 'lucide-react';
import { useState } from 'react';
import type { Patient, PodogramaData, Visit, VisitPayload } from '../types';
import { PodogramaEditor } from './PodogramaEditor';
import { VoiceDictationButton } from './VoiceDictationButton';

const COMMON_PROCEDURES = [
  'Quiropodia completa',
  'Corte y fresado ungueal',
  'Espiculotomía (uña encarnada)',
  'Deslaminación de hiperqueratosis / helomas',
  'Atención de pie diabético',
  'Tratamiento de onicomicosis',
  'Curación y vendaje',
  'Ortonixia / Corrección ungueal',
  'Tratamiento de verruga plantar',
  'Hidratación profunda',
];

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

interface VisitFormModalProps {
  patient: Patient;
  initialVisit?: Visit | null;
  onSubmit: (payload: VisitPayload) => Promise<void>;
  onCancel: () => void;
}

export function VisitFormModal({
  patient,
  initialVisit,
  onSubmit,
  onCancel,
}: VisitFormModalProps) {
  const [fecha, setFecha] = useState(initialVisit?.fecha ?? getLocalTodayIso());
  const [motivoConsulta, setMotivoConsulta] = useState(initialVisit?.motivo_consulta ?? '');
  const [diagnostico, setDiagnostico] = useState(initialVisit?.diagnostico ?? '');
  const [procedimientos, setProcedimientos] = useState<string[]>(
    initialVisit?.procedimientos ?? []
  );
  const [customProcedure, setCustomProcedure] = useState('');
  const [podograma, setPodograma] = useState<PodogramaData>(
    initialVisit?.podograma ?? { markers: [], observaciones: '' }
  );
  const [notasEvolucion, setNotasEvolucion] = useState(initialVisit?.notas_evolucion ?? '');
  const [resenaPaciente, setResenaPaciente] = useState(initialVisit?.resena_paciente ?? '');
  const [recomendaciones, setRecomendaciones] = useState(initialVisit?.recomendaciones ?? '');
  const [referenciaMedica, setReferenciaMedica] = useState(initialVisit?.referencia_medica ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function appendDictation(
    setter: React.Dispatch<React.SetStateAction<string>>,
    transcript: string
  ) {
    setter((prev) => {
      const trimmed = prev.trim();
      return trimmed ? `${trimmed} ${transcript}` : transcript;
    });
  }

  function toggleProcedure(proc: string) {
    setProcedimientos((prev) =>
      prev.includes(proc) ? prev.filter((p) => p !== proc) : [...prev, proc]
    );
  }

  function addCustomProcedure() {
    const cleaned = customProcedure.trim();
    if (!cleaned) {
      return;
    }
    if (!procedimientos.some((p) => p.toLowerCase() === cleaned.toLowerCase())) {
      setProcedimientos((prev) => [...prev, cleaned]);
    }
    setCustomProcedure('');
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (
      !motivoConsulta.trim() &&
      !diagnostico.trim() &&
      procedimientos.length === 0 &&
      podograma.markers.length === 0 &&
      !notasEvolucion.trim()
    ) {
      setError(
        'Agrega al menos motivo de consulta, diagnóstico, procedimiento, una marca en el podograma o nota de evolución.'
      );
      return;
    }

    setSaving(true);
    try {
      await onSubmit({
        fecha,
        motivo_consulta: motivoConsulta.trim(),
        diagnostico: diagnostico.trim(),
        procedimientos,
        podograma,
        notas_evolucion: notasEvolucion.trim(),
        resena_paciente: resenaPaciente.trim(),
        recomendaciones: recomendaciones.trim(),
        referencia_medica: referenciaMedica.trim(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la consulta clínica.');
    } finally {
      setSaving(false);
    }
  }

  const hasSafetyFlag =
    patient.tiene_diabetes === 1 ||
    patient.fuera_de_competencia === 1 ||
    Boolean(patient.alergias_medicamentos);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
              <Stethoscope className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">
                {initialVisit ? 'Editar consulta clínica' : 'Nueva consulta clínica'}
              </h2>
              <p className="text-xs font-medium text-slate-500">
                Paciente: {patient.apellidos}, {patient.nombres} (Expediente #{patient.id})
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

        {/* Form Body */}
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 space-y-6 overflow-y-auto p-6">
          {hasSafetyFlag && (
            <div className="flex items-start gap-3 rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-900">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
              <div className="space-y-0.5">
                <p className="font-extrabold uppercase">Recordatorio de seguridad clínica</p>
                <p>
                  {[
                    patient.tiene_diabetes === 1
                      ? `Diabetes (${patient.diabetes_detalle || 'protocolo pie diabético'})`
                      : null,
                    patient.alergias_medicamentos
                      ? `Alergias: ${patient.alergias_medicamentos}`
                      : null,
                    patient.fuera_de_competencia === 1 ? 'Marcado fuera de competencia' : null,
                  ]
                    .filter(Boolean)
                    .join(' • ')}
                </p>
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
            >
              {error}
            </div>
          )}

          {/* Date + Reason */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
                Fecha de consulta
              </label>
              <input
                type="date"
                value={fecha}
                onChange={(e) => setFecha(e.target.value)}
                required
                className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Motivo de consulta
                </label>
                <VoiceDictationButton
                  onTranscript={(text) => appendDictation(setMotivoConsulta, text)}
                />
              </div>
              <input
                type="text"
                value={motivoConsulta}
                onChange={(e) => setMotivoConsulta(e.target.value)}
                placeholder="Ej. Dolor en borde lateral del 1er dedo derecho, control mensual..."
                className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
          </div>

          {/* Procedures Chips */}
          <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Procedimientos realizados ({procedimientos.length})
            </p>
            <div className="flex flex-wrap gap-2">
              {COMMON_PROCEDURES.map((proc) => {
                const selected = procedimientos.includes(proc);
                return (
                  <button
                    key={proc}
                    type="button"
                    onClick={() => toggleProcedure(proc)}
                    className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                      selected
                        ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {selected && <Check className="h-3.5 w-3.5" />}
                    <span>{proc}</span>
                  </button>
                );
              })}

              {/* Custom procedures already added */}
              {procedimientos
                .filter((p) => !COMMON_PROCEDURES.includes(p))
                .map((proc) => (
                  <button
                    key={proc}
                    type="button"
                    onClick={() => toggleProcedure(proc)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white shadow-sm"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{proc}</span>
                  </button>
                ))}
            </div>

            <div className="flex gap-2 pt-1">
              <input
                type="text"
                value={customProcedure}
                onChange={(e) => setCustomProcedure(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addCustomProcedure();
                  }
                }}
                placeholder="Agregar otro procedimiento personalizado..."
                className="min-h-[42px] flex-1 rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
              <button
                type="button"
                onClick={addCustomProcedure}
                className="inline-flex min-h-[42px] items-center gap-1 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
              >
                <Plus className="h-4 w-4" />
                <span>Agregar</span>
              </button>
            </div>
          </div>

          {/* Interactive Podograma */}
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-extrabold text-slate-900">Podograma interactivo</h3>
            <PodogramaEditor value={podograma} onChange={setPodograma} />
          </div>

          {/* Clinical Notes with Voice Dictation */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Diagnóstico podológico
                </label>
                <VoiceDictationButton
                  onTranscript={(text) => appendDictation(setDiagnostico, text)}
                />
              </div>
              <textarea
                rows={3}
                value={diagnostico}
                onChange={(e) => setDiagnostico(e.target.value)}
                placeholder="Hallazgos clínicos, estadio de onicocriptosis, valoración dérmica..."
                className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Notas de evolución
                </label>
                <VoiceDictationButton
                  onTranscript={(text) => appendDictation(setNotasEvolucion, text)}
                />
              </div>
              <textarea
                rows={3}
                value={notasEvolucion}
                onChange={(e) => setNotasEvolucion(e.target.value)}
                placeholder="Detalle del procedimiento realizado, tolerancia del paciente, evolución..."
                className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Recomendaciones para casa
                </label>
                <VoiceDictationButton
                  onTranscript={(text) => appendDictation(setRecomendaciones, text)}
                />
              </div>
              <textarea
                rows={3}
                value={recomendaciones}
                onChange={(e) => setRecomendaciones(e.target.value)}
                placeholder="Higiene diaria, aplicación tópica, calzado, fecha sugerida de control..."
                className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Reseña / comentarios del paciente
                </label>
                <VoiceDictationButton
                  onTranscript={(text) => appendDictation(setResenaPaciente, text)}
                />
              </div>
              <textarea
                rows={3}
                value={resenaPaciente}
                onChange={(e) => setResenaPaciente(e.target.value)}
                placeholder="Sensación de alivio, comentarios referidos por el paciente..."
                className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
          </div>

          {/* Medical Referral */}
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Referencia médica (opcional)
              </label>
              <VoiceDictationButton
                onTranscript={(text) => appendDictation(setReferenciaMedica, text)}
              />
            </div>
            <input
              type="text"
              value={referenciaMedica}
              onChange={(e) => setReferenciaMedica(e.target.value)}
              placeholder="Ej. Se refiere a angiólogo / médico internista por lesión sospechosa..."
              className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          {/* Footer Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <p className="text-xs text-slate-500">
              {initialVisit
                ? 'Las fotos clínicas se administran directamente en la tarjeta de la consulta.'
                : 'Al guardar, podrás agregar fotos de Antes y Después en la consulta.'}
            </p>
            <div className="flex items-center gap-3">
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
                <span>{saving ? 'Guardando...' : 'Guardar consulta'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
