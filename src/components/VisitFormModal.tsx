import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  FileSignature,
  Lock,
  Plus,
  Save,
  Stethoscope,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import type {
  Patient,
  PatientDocument,
  PodogramaData,
  Visit,
  VisitPayload,
} from '../types';
import { PodogramaEditor } from './PodogramaEditor';
import { SignaturePad } from './SignaturePad';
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

const CONSENT_PROCEDURES = [
  'QUIROPODIA',
  'ONICOTOMIA',
  'AVULSION O ABLANDACION QUIMICA',
  'ABORDAJE QUIRURGICO',
  'DESPICULACION O ESPICULOTOMIA',
  'DEBRIDACION',
  'ORTESIOLOGIA Y ANALISIS BIOMECANICO',
  'ORTONIXIA',
  'OTRO (S)',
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
  existingConsents?: PatientDocument[];
  onConsentSigned?: (doc: PatientDocument) => void;
  onSubmit: (payload: VisitPayload) => Promise<void>;
  onCancel: () => void;
}

export function VisitFormModal({
  patient,
  initialVisit,
  existingConsents = [],
  onConsentSigned,
  onSubmit,
  onCancel,
}: VisitFormModalProps) {
  const isEditing = Boolean(initialVisit);
  const latestConsent = existingConsents.find((d) => d.tipo === 'consentimiento') ?? null;

  // For new consultations, Step 1 is Carta de Consentimiento before Step 2 (Diagnóstico) unlocks
  const [step, setStep] = useState<'consent' | 'diagnosis'>(isEditing ? 'diagnosis' : 'consent');
  const [showNewConsentForm, setShowNewConsentForm] = useState<boolean>(!latestConsent);
  const [signedConsentDoc, setSignedConsentDoc] = useState<PatientDocument | null>(latestConsent);

  // Embedded Carta de Consentimiento state
  const [consentFecha, setConsentFecha] = useState(getLocalTodayIso());
  const [firmanteTipo, setFirmanteTipo] = useState<'paciente' | 'responsable'>('paciente');
  const [firmanteNombre, setFirmanteNombre] = useState(`${patient.nombres} ${patient.apellidos}`);
  const [firmanteParentesco, setFirmanteParentesco] = useState(
    patient.responsable_parentesco ?? ''
  );
  const [consentEnfermedad, setConsentEnfermedad] = useState('');
  const [consentProcs, setConsentProcs] = useState<string[]>(['QUIROPODIA']);
  const [otroProcDetalle, setOtroProcDetalle] = useState('');
  const [consentRiesgos, setConsentRiesgos] = useState(
    'Sensibilidad o molestia local transitoria, sangrado mínimo en procedimientos ungueales, inflamación leve y necesidad de seguir las medidas de higiene y cuidados en casa.'
  );
  const [patientSigUrl, setPatientSigUrl] = useState<string | null>(null);
  const [profSigUrl, setProfSigUrl] = useState<string | null>(null);
  const [savingConsent, setSavingConsent] = useState(false);

  // Consultation / Diagnosis state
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
  const [savedProfSigUrl, setSavedProfSigUrl] = useState<string | null>(null);
  const [useManualProfSig, setUseManualProfSig] = useState(false);

  // Auto-load saved professional signature from Settings
  useEffect(() => {
    let active = true;
    apiClient
      .getProfessionalSignature()
      .then((sig) => {
        if (active && sig) {
          setSavedProfSigUrl(sig);
          setProfSigUrl(sig);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  function appendDictation(
    setter: React.Dispatch<React.SetStateAction<string>>,
    transcript: string
  ) {
    setter((prev) => {
      const trimmed = prev.trim();
      return trimmed ? `${trimmed} ${transcript}` : transcript;
    });
  }

  function toggleConsentProc(proc: string) {
    setConsentProcs((prev) =>
      prev.includes(proc) ? prev.filter((p) => p !== proc) : [...prev, proc]
    );
  }

  function handleSignerTypeChange(nextType: 'paciente' | 'responsable') {
    setFirmanteTipo(nextType);
    if (nextType === 'responsable') {
      setFirmanteNombre(patient.responsable_nombre || '');
      setFirmanteParentesco(patient.responsable_parentesco || '');
    } else {
      setFirmanteNombre(`${patient.nombres} ${patient.apellidos}`);
      setFirmanteParentesco('');
    }
  }

  async function handleSignConsentAndContinue(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (consentProcs.length === 0) {
      setError('Selecciona al menos un procedimiento a realizar en la carta de consentimiento.');
      return;
    }
    if (!firmanteNombre.trim()) {
      setError('Escribe el nombre completo del paciente o familiar responsable que firma.');
      return;
    }
    if (!patientSigUrl) {
      setError('Se requiere la firma del paciente (o responsable) antes de pasar al diagnóstico.');
      return;
    }

    setSavingConsent(true);
    try {
      const procedureSummary = consentProcs
        .map((p) =>
          p === 'OTRO (S)' && otroProcDetalle.trim() ? `OTRO: ${otroProcDetalle.trim()}` : p
        )
        .join(', ');

      const { document } = await apiClient.createSignedConsent(patient.id, {
        fecha_documento: consentFecha,
        fecha_inicio: consentFecha,
        enfermedad: consentEnfermedad.trim() || undefined,
        procedimientos_seleccionados: consentProcs,
        otro_procedimiento_detalle: otroProcDetalle.trim() || undefined,
        procedimiento: procedureSummary,
        riesgos_explicados: consentRiesgos.trim(),
        autoriza_fotos: true,
        autoriza_publicidad: true,
        firmante_tipo: firmanteTipo,
        firmante_nombre: firmanteNombre.trim(),
        firmante_parentesco: firmanteTipo === 'responsable' ? firmanteParentesco.trim() : undefined,
        profesional_nombre: 'Dinorah Salas Blancarte',
        signatureDataUrl: patientSigUrl,
        professionalSignatureDataUrl: profSigUrl ?? undefined,
      });

      setSignedConsentDoc(document);
      onConsentSigned?.(document);
      if (consentEnfermedad.trim() && !motivoConsulta.trim()) {
        setMotivoConsulta(consentEnfermedad.trim());
      }
      setStep('diagnosis');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo guardar la carta de consentimiento.'
      );
    } finally {
      setSavingConsent(false);
    }
  }

  function toggleProcedure(proc: string) {
    setProcedimientos((prev) =>
      prev.includes(proc) ? prev.filter((p) => p !== proc) : [...prev, proc]
    );
  }

  function addCustomProcedure() {
    const cleaned = customProcedure.trim();
    if (!cleaned) return;
    if (!procedimientos.some((p) => p.toLowerCase() === cleaned.toLowerCase())) {
      setProcedimientos((prev) => [...prev, cleaned]);
    }
    setCustomProcedure('');
  }

  async function handleSubmitVisit(event: React.FormEvent) {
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
    patient.tiene_leucemia === 1 ||
    patient.fuera_de_competencia === 1 ||
    Boolean(patient.alergias_medicamentos);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
              {step === 'consent' ? (
                <FileSignature className="h-5 w-5" />
              ) : (
                <Stethoscope className="h-5 w-5" />
              )}
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">
                {isEditing
                  ? 'Editar consulta clínica'
                  : step === 'consent'
                    ? 'Paso 1: Carta de consentimiento informado'
                    : 'Paso 2: Nueva consulta y diagnóstico'}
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

        {/* 2-Step Bar for New Consultations */}
        {!isEditing && (
          <div className="grid grid-cols-2 gap-2 border-b border-slate-200 bg-slate-50 px-6 py-3">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep('consent');
              }}
              className={`flex min-h-[42px] items-center justify-center gap-2 rounded-xl px-3 text-xs font-extrabold transition ${
                step === 'consent'
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : 'border border-emerald-200 bg-emerald-50 text-emerald-900'
              }`}
            >
              {signedConsentDoc ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                <FileSignature className="h-4 w-4" />
              )}
              <span>1. Carta de consentimiento</span>
            </button>

            <button
              type="button"
              disabled={!signedConsentDoc}
              onClick={() => {
                if (signedConsentDoc) {
                  setError(null);
                  setStep('diagnosis');
                }
              }}
              className={`flex min-h-[42px] items-center justify-center gap-2 rounded-xl px-3 text-xs font-extrabold transition disabled:cursor-not-allowed disabled:opacity-60 ${
                step === 'diagnosis'
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : signedConsentDoc
                    ? 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                    : 'border border-slate-200 bg-slate-100 text-slate-400'
              }`}
            >
              {signedConsentDoc ? (
                <Stethoscope className="h-4 w-4" />
              ) : (
                <Lock className="h-4 w-4" />
              )}
              <span>2. Diagnóstico y consulta</span>
            </button>
          </div>
        )}

        {/* STEP 1: INTEGRATED CARTA DE CONSENTIMIENTO BEFORE DIAGNOSING */}
        {step === 'consent' && !isEditing ? (
          <div className="flex-1 space-y-5 overflow-y-auto p-6">
            {error && (
              <div
                role="alert"
                className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
              >
                {error}
              </div>
            )}

            {/* If patient already has a signed consent, offer 1-tap continue OR sign a fresh one */}
            {signedConsentDoc && !showNewConsentForm ? (
              <div className="space-y-4 rounded-3xl border-2 border-emerald-300 bg-emerald-50/70 p-6">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-700" />
                  <div>
                    <h3 className="text-base font-extrabold text-slate-900">
                      Carta de consentimiento firmada registrada
                    </h3>
                    <p className="mt-1 text-sm text-slate-700">
                      <strong>{signedConsentDoc.titulo}</strong> (Fecha:{' '}
                      {signedConsentDoc.fecha_documento || signedConsentDoc.created_at.slice(0, 10)}
                      ).
                    </p>
                    <p className="mt-1 text-xs text-slate-600">
                      Puedes continuar directamente al diagnóstico con esta carta vigente o firmar
                      una nueva carta de consentimiento para la consulta de hoy.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowNewConsentForm(true)}
                    className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-emerald-300 bg-white px-5 text-sm font-bold text-emerald-900 hover:bg-emerald-50"
                  >
                    <FileSignature className="h-4 w-4" />
                    <span>Firmar nueva carta hoy</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep('diagnosis')}
                    className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800"
                  >
                    <span>Continuar al diagnóstico</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={(e) => void handleSignConsentAndContinue(e)} className="space-y-5">
                <div className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-950">
                  Antes de diagnosticar o atender al paciente, es obligatorio contar con su{' '}
                  <strong>Carta de Consentimiento Informado</strong> firmada. Al guardar se
                  archivará automáticamente en el expediente como PDF y se desbloqueará la consulta.
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                      Fecha
                    </label>
                    <input
                      type="date"
                      value={consentFecha}
                      onChange={(e) => setConsentFecha(e.target.value)}
                      required
                      className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                      Padecimiento / motivo de atención
                    </label>
                    <input
                      type="text"
                      value={consentEnfermedad}
                      onChange={(e) => setConsentEnfermedad(e.target.value)}
                      placeholder="Ej. Onicocriptosis, heloma plantar, quiropodia preventiva..."
                      className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    />
                  </div>
                </div>

                {/* Procedures */}
                <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Tratamientos / Procedimientos a realizar *
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {CONSENT_PROCEDURES.map((proc) => {
                      const active = consentProcs.includes(proc);
                      return (
                        <button
                          key={proc}
                          type="button"
                          onClick={() => toggleConsentProc(proc)}
                          className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition ${
                            active
                              ? 'border-emerald-700 bg-emerald-700 text-white'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {active && <Check className="h-3.5 w-3.5" />}
                          <span>{proc}</span>
                        </button>
                      );
                    })}
                  </div>
                  {consentProcs.includes('OTRO (S)') && (
                    <input
                      type="text"
                      value={otroProcDetalle}
                      onChange={(e) => setOtroProcDetalle(e.target.value)}
                      placeholder="Especifica otro procedimiento..."
                      className="mt-2 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    />
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Riesgos y cuidados explicados
                  </label>
                  <textarea
                    rows={2}
                    value={consentRiesgos}
                    onChange={(e) => setConsentRiesgos(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm"
                  />
                </div>

                {/* Signer Info */}
                <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold uppercase text-slate-500">¿Quién firma?</span>
                    <button
                      type="button"
                      onClick={() => handleSignerTypeChange('paciente')}
                      className={`min-h-[36px] rounded-xl px-3 text-xs font-bold ${
                        firmanteTipo === 'paciente'
                          ? 'bg-emerald-700 text-white'
                          : 'border border-slate-300 bg-white text-slate-700'
                      }`}
                    >
                      El paciente
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSignerTypeChange('responsable')}
                      className={`min-h-[36px] rounded-xl px-3 text-xs font-bold ${
                        firmanteTipo === 'responsable'
                          ? 'bg-emerald-700 text-white'
                          : 'border border-slate-300 bg-white text-slate-700'
                      }`}
                    >
                      Familiar / Responsable
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <input
                      type="text"
                      value={firmanteNombre}
                      onChange={(e) => setFirmanteNombre(e.target.value)}
                      placeholder="Nombre completo de quien firma"
                      required
                      className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    />
                    {firmanteTipo === 'responsable' && (
                      <input
                        type="text"
                        value={firmanteParentesco}
                        onChange={(e) => setFirmanteParentesco(e.target.value)}
                        placeholder="Parentesco (ej. Hijo, Esposa, Tutor)"
                        className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      />
                    )}
                  </div>
                </div>

                {/* Legal photo/video acceptance note (no checkmarks — accepted by signing) */}
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-700">
                  <p className="font-bold text-slate-900">
                    Declaración y autorizaciones (se aceptan al firmar):
                  </p>
                  <p className="mt-1">
                    Al firmar esta carta, el paciente o responsable declara haber recibido
                    explicación clara del tratamiento podológico, riesgos y cuidados, y autoriza la
                    toma de fotografías/video clínico para seguimiento del expediente y material
                    informativo sin revelar identidad personal. Profesional: Podóloga{' '}
                    <strong>Dinorah Salas Blancarte</strong>.
                  </p>
                </div>

                {/* Signatures */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <SignaturePad
                    title="Firma del paciente o responsable *"
                    signerCaption={firmanteNombre || `${patient.nombres} ${patient.apellidos}`}
                    onChange={setPatientSigUrl}
                  />
                  {savedProfSigUrl && !useManualProfSig ? (
                    <div className="flex flex-col justify-between space-y-3 rounded-2xl border border-emerald-400 bg-emerald-50/40 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-extrabold text-slate-800">
                          Firma de la profesional
                        </span>
                        <span className="rounded-full bg-emerald-700 px-2.5 py-0.5 text-[11px] font-bold text-white">
                          Firma guardada activa
                        </span>
                      </div>
                      <div className="flex h-40 flex-col items-center justify-center rounded-2xl border-2 border-dashed border-emerald-300 bg-white p-3">
                        <img
                          src={savedProfSigUrl}
                          alt="Firma profesional guardada"
                          className="max-h-28 object-contain"
                        />
                        <span className="mt-1 text-xs font-semibold text-slate-500">
                          Dinorah Salas Blancarte
                        </span>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            setUseManualProfSig(true);
                            setProfSigUrl(null);
                          }}
                          className="min-h-[34px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
                        >
                          Firmar manualmente esta vez
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <SignaturePad
                        title="Firma de la profesional"
                        signerCaption="Dinorah Salas Blancarte"
                        onChange={setProfSigUrl}
                      />
                      {savedProfSigUrl && (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              setUseManualProfSig(false);
                              setProfSigUrl(savedProfSigUrl);
                            }}
                            className="text-xs font-bold text-emerald-700 hover:underline"
                          >
                            Usar firma guardada
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                  <button
                    type="button"
                    disabled={savingConsent}
                    onClick={onCancel}
                    className="min-h-[48px] rounded-2xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
                  >
                    Cancelar
                  </button>
                  <div className="flex items-center gap-2.5">
                    {signedConsentDoc && (
                      <button
                        type="button"
                        onClick={() => setShowNewConsentForm(false)}
                        className="min-h-[48px] rounded-2xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-50"
                      >
                        Usar carta existente
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={savingConsent}
                      className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
                    >
                      <FileSignature className="h-4 w-4" />
                      <span>
                        {savingConsent
                          ? 'Guardando carta PDF...'
                          : 'Firmar consentimiento y pasar al diagnóstico →'}
                      </span>
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        ) : (
          /* STEP 2: CLINICAL CONSULTATION & DIAGNOSIS FORM */
          <form
            onSubmit={(e) => void handleSubmitVisit(e)}
            className="flex-1 space-y-6 overflow-y-auto p-6"
          >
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
                      patient.tiene_leucemia === 1
                        ? `Leucemia (${patient.leucemia_detalle || 'riesgo hematológico'})`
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
                {isEditing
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
        )}
      </div>
    </div>
  );
}
