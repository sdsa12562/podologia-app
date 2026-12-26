import {
  Check,
  Download,
  Eye,
  FileCheck2,
  FileSignature,
  FolderOpen,
  Globe,
  Mail,
  MapPin,
  Phone,
  Save,
  Search,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import { AnimatedCheckmark } from '../components/AnimatedCheckmark';
import { PdfViewerModal } from '../components/ConsentModal';
import { SignaturePad } from '../components/SignaturePad';
import { toast } from '../components/ToastProvider';
import { VoiceDictationButton } from '../components/VoiceDictationButton';
import type { DocumentSearchResult, Patient, PatientDocument, User } from '../types';
import { saveDownloadedBlob } from '../utils/saveDownload';

const CONSENT_PROCEDURES = [
  'QUIROPODIA',
  'ONICOTOMIA',
  'AVULSION O ABLANDACION QUIMICA',
  'ABORDAJE QUIRURGICO',
  'DESPICULACION O ESPICULOTOMIA',
  'DEBRIDACION',
  'ORTESIOLOGIA Y ANALISIS BIOMECANICO',
  'PEDIGRAFIA',
  'ORTONIXIA',
  'OTRO (S)',
];

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function formatDateBanner(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-').map(Number);
  const months = [
    'enero',
    'febrero',
    'marzo',
    'abril',
    'mayo',
    'junio',
    'julio',
    'agosto',
    'septiembre',
    'octubre',
    'noviembre',
    'diciembre',
  ];
  return `Hidalgo del Parral Chihuahua a ${String(d).padStart(2, '0')} de ${
    months[(m - 1) % 12]
  } de ${y}.`;
}

interface PatientPreset {
  id: number;
  apellidos: string;
  nombres: string;
  telefono?: string | null;
}

interface CartaConsentimientoPageProps {
  currentUser: User;
  presetPatient?: PatientPreset | null;
  onClearPresetPatient?: () => void;
  onOpenPatient: (patientId: number) => void;
}

export function CartaConsentimientoPage({
  currentUser,
  presetPatient,
  onClearPresetPatient,
  onOpenPatient,
}: CartaConsentimientoPageProps) {
  const isAdmin = currentUser.role === 'podologa';

  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [patientQuery, setPatientQuery] = useState('');
  const [patientResults, setPatientResults] = useState<Patient[]>([]);

  // Form fields matching Cuidando Tus Pies PDF verbatim
  const [fechaDocumento, setFechaDocumento] = useState(getLocalTodayIso());
  const [fechaInicio, setFechaInicio] = useState(getLocalTodayIso());
  const [fechaFin, setFechaFin] = useState('');
  const [firmanteTipo, setFirmanteTipo] = useState<'paciente' | 'responsable'>('paciente');
  const [firmanteNombre, setFirmanteNombre] = useState('');
  const [firmanteParentesco, setFirmanteParentesco] = useState('');
  const [profesionalNombre, setProfesionalNombre] = useState('Dinorah Salas Blancarte');
  const [enfermedad, setEnfermedad] = useState('');
  const [selectedProcedures, setSelectedProcedures] = useState<string[]>(['QUIROPODIA']);
  const [otroProcedimientoDetalle, setOtroProcedimientoDetalle] = useState('');
  const [masajeDetalle, setMasajeDetalle] = useState('');
  const [riesgosExplicados, setRiesgosExplicados] = useState(
    'Sensibilidad o molestia local transitoria, sangrado mínimo en procedimientos ungueales, inflamación leve y necesidad de seguir las medidas de higiene y cuidados en casa.'
  );
  const [autorizaFotos, setAutorizaFotos] = useState(false);
  const [autorizaPublicidad, setAutorizaPublicidad] = useState(false);
  const [referencias, setReferencias] = useState('');
  const [lastSavedDoc, setLastSavedDoc] = useState<PatientDocument | null>(null);

  // Dual Signatures (Patient + Professional)
  const [patientSigUrl, setPatientSigUrl] = useState<string | null>(null);
  const [patientSigConfirmed, setPatientSigConfirmed] = useState(false);
  const [profSigUrl, setProfSigUrl] = useState<string | null>(null);
  const [profSigConfirmed, setProfSigConfirmed] = useState(false);
  const [savedProfSigUrl, setSavedProfSigUrl] = useState<string | null>(null);
  const [useManualProfSig, setUseManualProfSig] = useState(false);
  const [sigResetKey, setSigResetKey] = useState(0);

  // Auto-load saved professional signature from Settings so Dinorah doesn't have to re-sign every time
  useEffect(() => {
    let active = true;
    apiClient
      .getProfessionalSignature()
      .then((sig) => {
        if (active && sig) {
          setSavedProfSigUrl(sig);
          setProfSigUrl(sig);
          setProfSigConfirmed(true);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // History & UI state
  const [consentsHistory, setConsentsHistory] = useState<DocumentSearchResult[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [viewingDoc, setViewingDoc] = useState<PatientDocument | null>(null);

  // Load preset patient details if navigated from PatientDetailPage
  useEffect(() => {
    if (!presetPatient) return;
    let active = true;
    apiClient
      .getPatient(presetPatient.id)
      .then((fullPatient) => {
        if (active) {
          applyPatientSelection(fullPatient);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [presetPatient]);

  function applyPatientSelection(p: Patient) {
    const isMinor = p.edad !== null && p.edad < 18;
    setSelectedPatient(p);
    setFirmanteTipo(isMinor ? 'responsable' : 'paciente');
    setFirmanteNombre(isMinor ? (p.responsable_nombre || '') : `${p.nombres} ${p.apellidos}`);
    setFirmanteParentesco(isMinor ? (p.responsable_parentesco || 'Padre / Madre / Tutor') : '');
    setAutorizaFotos(false);
    setAutorizaPublicidad(false);
  }

  function handleSignerTypeChange(nextType: 'paciente' | 'responsable') {
    setFirmanteTipo(nextType);
    if (!selectedPatient) return;
    if (nextType === 'responsable') {
      setFirmanteNombre(selectedPatient.responsable_nombre || '');
      setFirmanteParentesco(selectedPatient.responsable_parentesco || '');
    } else {
      setFirmanteNombre(`${selectedPatient.nombres} ${selectedPatient.apellidos}`);
      setFirmanteParentesco('');
    }
  }

  useEffect(() => {
    if (selectedPatient) {
      setPatientResults([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      apiClient
        .listPatients({ q: patientQuery.trim() || undefined })
        .then((res) => {
          if (active) setPatientResults(res.patients.slice(0, 8));
        })
        .catch(() => {
          if (active) setPatientResults([]);
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [patientQuery, selectedPatient]);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const res = await apiClient.searchDocuments({
        tipo: 'consentimiento',
        patient_id: selectedPatient?.id,
      });
      setConsentsHistory(res.results);
    } catch {
      setConsentsHistory([]);
    } finally {
      setLoadingHistory(false);
    }
  }, [selectedPatient?.id]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  function toggleProcedure(proc: string) {
    setSelectedProcedures((prev) =>
      prev.includes(proc) ? prev.filter((p) => p !== proc) : [...prev, proc]
    );
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (!selectedPatient) {
      setError('Selecciona primero el expediente del paciente.');
      return;
    }
    if (selectedProcedures.length === 0 && !masajeDetalle.trim()) {
      setError('Marca al menos un procedimiento (o especifica el masaje) en la carta.');
      return;
    }
    if (!firmanteNombre.trim()) {
      setError('Escribe el nombre del paciente o responsable que firma.');
      return;
    }
    if (!patientSigUrl) {
      setError('Falta la firma del paciente en la sección final.');
      return;
    }
    if (!profSigUrl) {
      setError('Falta la firma del profesional (podólogo/a) en la sección final.');
      return;
    }

    const procedureSummary = [
      ...selectedProcedures.map((p) =>
        p === 'OTRO (S)' && otroProcedimientoDetalle.trim()
          ? `OTRO (${otroProcedimientoDetalle.trim()})`
          : p
      ),
      masajeDetalle.trim() ? `MASAJE: ${masajeDetalle.trim()}` : null,
    ]
      .filter(Boolean)
      .join(', ');

    setSaving(true);
    try {
      const { document, folio } = await apiClient.createSignedConsent(selectedPatient.id, {
        titulo: `Carta de Consentimiento Informado - ${folioSafeTitle(procedureSummary)}`,
        fecha_documento: fechaDocumento,
        fecha_inicio: fechaInicio || undefined,
        fecha_fin: fechaFin || undefined,
        enfermedad: enfermedad.trim() || undefined,
        procedimientos_seleccionados: selectedProcedures,
        otro_procedimiento_detalle: otroProcedimientoDetalle.trim() || undefined,
        masaje_detalle: masajeDetalle.trim() || undefined,
        procedimiento: procedureSummary,
        riesgos_explicados: riesgosExplicados.trim(),
        autoriza_fotos: autorizaFotos,
        autoriza_publicidad: autorizaFotos && autorizaPublicidad,
        firmante_tipo: firmanteTipo,
        firmante_nombre: firmanteNombre.trim(),
        firmante_parentesco: firmanteTipo === 'responsable' ? firmanteParentesco.trim() : undefined,
        profesional_nombre: profesionalNombre.trim() || currentUser.nombre_completo,
        referencias: referencias.trim() || undefined,
        signatureDataUrl: patientSigUrl,
        professionalSignatureDataUrl: profSigUrl,
      });

      setLastSavedDoc(document);
      setViewingDoc(document);
      const savedText = `Carta ${folio} guardada en el expediente de ${selectedPatient.apellidos}, ${selectedPatient.nombres}.`;
      setNotice(savedText);
      toast.success(savedText);
      setEnfermedad('');
      setOtroProcedimientoDetalle('');
      setMasajeDetalle('');
      setReferencias('');
      setAutorizaFotos(false);
      setAutorizaPublicidad(false);
      setPatientSigUrl(null);
      setPatientSigConfirmed(false);
      setProfSigUrl(null);
      setProfSigConfirmed(false);
      setSigResetKey((k) => k + 1);
      await loadHistory();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo generar la Carta de Consentimiento en PDF.'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleDownloadDocPdf(doc: PatientDocument) {
    setError(null);
    try {
      const blob = await apiClient.fetchDocumentBlob(doc.id);
      const safeName = doc.titulo.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ _-]/g, '').trim();
      const filename = `${safeName || `carta-consentimiento-${doc.id}`}.pdf`;
      const result = await saveDownloadedBlob(blob, filename, {
        filterName: 'Documento PDF',
        extensions: ['pdf'],
      });
      if (result.status === 'saved') {
        toast.success('Carta de consentimiento (PDF) guardada correctamente.');
      } else if (result.status === 'handed_to_browser') {
        toast.info('Carta de consentimiento (PDF) lista — elige dónde guardar el archivo.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo descargar el PDF.');
    }
  }

  async function handleDeleteDoc(id: number) {
    setError(null);
    try {
      await apiClient.deleteDocument(id);
      setConsentsHistory((prev) => prev.filter((d) => d.id !== id));
      toast.success('Carta de consentimiento eliminada.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la carta.');
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
      {/* Page Header */}
      <header>
        <h2 className="flex items-center gap-2.5 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
          <FileSignature className="h-7 w-7 text-emerald-700" />
          <span>Carta de consentimiento</span>
        </h2>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
        >
          {error}
        </div>
      )}

      {lastSavedDoc && (
        <div
          key={lastSavedDoc.id}
          className="animate-tab-enter flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-900"
        >
          <div className="flex items-center gap-2.5">
            <AnimatedCheckmark size={24} />
            <span>{notice || 'Carta de consentimiento guardada en el expediente.'}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleDownloadDocPdf(lastSavedDoc)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800"
          >
            <Download className="h-4 w-4" />
            <span>Descargar PDF ahora</span>
          </button>
        </div>
      )}

      {/* Patient Picker */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-500">
          Selecciona el expediente del paciente
        </label>

        {selectedPatient ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3">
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
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenPatient(selectedPatient.id)}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>Ver expediente</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedPatient(null);
                  setFirmanteNombre('');
                  onClearPresetPatient?.();
                }}
                className="min-h-[36px] rounded-xl border border-emerald-300 bg-white px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
              >
                Cambiar paciente
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={patientQuery}
                onChange={(e) => setPatientQuery(e.target.value)}
                placeholder="Buscar paciente por apellido, nombre o teléfono..."
                className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white pl-10 pr-4 text-sm focus:border-emerald-600 focus:outline-none"
              />
            </div>

            {patientResults.length > 0 && (
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-1.5">
                {patientResults.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyPatientSelection(p)}
                    className="flex w-full items-center justify-between rounded-xl bg-white px-3.5 py-2.5 text-left text-xs hover:bg-emerald-50"
                  >
                    <span className="font-bold text-slate-900">
                      {p.apellidos}, <span className="font-medium">{p.nombres}</span>
                    </span>
                    <span className="text-slate-500">Exp. #{p.id}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Digitized Official Consent Form */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm"
      >
        {/* Top Navy Accent matching Cuidando Tus Pies PDF */}
        <div className="bg-[#1e4e79] px-6 py-4 text-white">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-extrabold tracking-widest text-sky-200 uppercase">
                Cuidando Tus Pies
              </p>
              <h3 className="text-xl font-extrabold">Carta de consentimiento Informado</h3>
            </div>
            <p className="text-xs font-semibold text-sky-100">{formatDateBanner(fechaDocumento)}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12">
          {/* Left Clinic Contact Sidebar matching PDF */}
          <aside className="space-y-4 border-b border-slate-200 bg-slate-50/70 p-5 lg:col-span-3 lg:border-b-0 lg:border-r">
            <div className="mx-auto flex h-32 w-32 items-center justify-center overflow-hidden rounded-full border-4 border-[#2b7bb9] bg-slate-900 shadow-md">
              <img
                src="./assets/logo.png"
                alt="Cuidando Tus Pies"
                className="h-full w-full object-cover"
              />
            </div>

            <div className="space-y-3 text-xs text-slate-700">
              <div className="flex items-start gap-2.5">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#1e4e79]" />
                <span>
                  Independencia y constitución local 13, Plaza Aztlán — Hidalgo del Parral,
                  Chihuahua
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <Phone className="h-4 w-4 shrink-0 text-[#1e4e79]" />
                <span className="font-bold">6272797509</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Mail className="h-4 w-4 shrink-0 text-[#1e4e79]" />
                <span className="break-all">dinorahsalasblancarte</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Globe className="h-4 w-4 shrink-0 text-[#1e4e79]" />
                <span>cuidandotuspies</span>
              </div>
            </div>

            {selectedPatient &&
              (selectedPatient.tiene_diabetes === 1 ||
                selectedPatient.toma_anticoagulantes === 1 ||
                selectedPatient.tiene_hipertension === 1 ||
                selectedPatient.tiene_leucemia === 1 ||
                selectedPatient.alergias_medicamentos) && (
                <div className="rounded-2xl border border-red-300 bg-red-50 p-3 text-xs text-red-900">
                  <p className="font-extrabold uppercase text-red-800">Alertas del expediente</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {selectedPatient.tiene_diabetes === 1 && (
                      <li>Diabetes {selectedPatient.diabetes_detalle || ''}</li>
                    )}
                    {selectedPatient.toma_anticoagulantes === 1 && (
                      <li>
                        Anticoagulantes{' '}
                        {selectedPatient.anticoagulantes_detalle
                          ? `(${selectedPatient.anticoagulantes_detalle})`
                          : ''}
                      </li>
                    )}
                    {selectedPatient.tiene_hipertension === 1 && (
                      <li>Hipertensión {selectedPatient.hipertension_detalle || ''}</li>
                    )}
                    {selectedPatient.tiene_leucemia === 1 && (
                      <li>Leucemia {selectedPatient.leucemia_detalle || ''}</li>
                    )}
                    {selectedPatient.alergias_medicamentos && (
                      <li>Alergias: {selectedPatient.alergias_medicamentos}</li>
                    )}
                  </ul>
                </div>
              )}
          </aside>

          {/* Right Digitized Letter Content */}
          <div className="space-y-6 p-6 lg:col-span-9">
            {/* Dates Row */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                  Fecha de firma
                </label>
                <input
                  type="date"
                  value={fechaDocumento}
                  onChange={(e) => setFechaDocumento(e.target.value)}
                  required
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                  Fecha de inicio
                </label>
                <input
                  type="date"
                  value={fechaInicio}
                  onChange={(e) => setFechaInicio(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                  Fecha de finalización (opcional)
                </label>
                <input
                  type="date"
                  value={fechaFin}
                  onChange={(e) => setFechaFin(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
                />
              </div>
            </div>

            {/* Patient & Podólogo Fields */}
            <div className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
              {selectedPatient && selectedPatient.edad !== null && selectedPatient.edad < 18 && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
                  Paciente menor de 18 años ({selectedPatient.edad} años) · Se seleccionó firma de
                  Familiar / Responsable automáticamente.
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold uppercase text-slate-500">¿Quién firma?</span>
                <button
                  type="button"
                  onClick={() => handleSignerTypeChange('paciente')}
                  className={`min-h-[36px] rounded-xl px-3 text-xs font-bold ${
                    firmanteTipo === 'paciente'
                      ? 'bg-[#1e4e79] text-white'
                      : 'border border-slate-300 bg-white text-slate-700'
                  }`}
                >
                  Paciente (Px)
                </button>
                <button
                  type="button"
                  onClick={() => handleSignerTypeChange('responsable')}
                  className={`min-h-[36px] rounded-xl px-3 text-xs font-bold ${
                    firmanteTipo === 'responsable'
                      ? 'bg-[#1e4e79] text-white'
                      : 'border border-slate-300 bg-white text-slate-700'
                  }`}
                >
                  Familiar / Responsable
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Yo (Px) / Nombre de quien firma *
                  </label>
                  <input
                    type="text"
                    required
                    value={firmanteNombre}
                    onChange={(e) => setFirmanteNombre(e.target.value)}
                    placeholder="Nombre completo del paciente"
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                  />
                </div>
                {firmanteTipo === 'responsable' ? (
                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-700">
                      Parentesco
                    </label>
                    <input
                      type="text"
                      value={firmanteParentesco}
                      onChange={(e) => setFirmanteParentesco(e.target.value)}
                      placeholder="Ej. Hijo(a), Tutor, Esposo(a)"
                      className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-700">
                      He sido informado por el/la Podólogo (a): *
                    </label>
                    <input
                      type="text"
                      required
                      value={profesionalNombre}
                      onChange={(e) => setProfesionalNombre(e.target.value)}
                      className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                    />
                  </div>
                )}
              </div>

              {firmanteTipo === 'responsable' && (
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    He sido informado por el/la Podólogo (a): *
                  </label>
                  <input
                    type="text"
                    required
                    value={profesionalNombre}
                    onChange={(e) => setProfesionalNombre(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                  />
                </div>
              )}

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-700">
                    Que padezco una enfermedad llamada:
                  </label>
                  <VoiceDictationButton
                    onTranscript={(t) =>
                      setEnfermedad((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                    }
                  />
                </div>
                <input
                  type="text"
                  value={enfermedad}
                  onChange={(e) => setEnfermedad(e.target.value)}
                  placeholder="Ej. Onicocriptosis, hiperkeratosis plantar, heloma, onicomicosis..."
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm"
                />
              </div>
            </div>

            {/* Procedure Checkboxes (Exact list from PDF) */}
            <div className="space-y-3">
              <p className="text-sm font-bold text-slate-800">
                y que para mi estudio y tratamiento se requiere me sometan a un procedimiento de:
              </p>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {CONSENT_PROCEDURES.map((proc) => {
                  const checked = selectedProcedures.includes(proc);
                  return (
                    <button
                      key={proc}
                      type="button"
                      onClick={() => toggleProcedure(proc)}
                      className={`flex min-h-[46px] items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-left text-xs font-bold transition ${
                        checked
                          ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span>{proc}</span>
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                          checked
                            ? 'border-white bg-white text-emerald-800'
                            : 'border-slate-300 bg-white'
                        }`}
                      >
                        {checked && <Check className="h-3.5 w-3.5" />}
                      </span>
                    </button>
                  );
                })}
              </div>

              {selectedProcedures.includes('OTRO (S)') && (
                <input
                  type="text"
                  value={otroProcedimientoDetalle}
                  onChange={(e) => setOtroProcedimientoDetalle(e.target.value)}
                  placeholder="Especificar OTRO (S) procedimiento(s)..."
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-sm"
                />
              )}

              <div>
                <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                  MASAJE (opcional)
                </label>
                <input
                  type="text"
                  value={masajeDetalle}
                  onChange={(e) => setMasajeDetalle(e.target.value)}
                  placeholder="Ej. Masaje podal relajante / reflexología (dejar vacío si no aplica)"
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-sm"
                />
              </div>
            </div>

            {/* Risks Explanation */}
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-slate-700">
                  Y me fue explicado a mi entera satisfacción que el mencionado procedimiento tiene
                  riesgos, siendo los más importantes:
                </label>
                <VoiceDictationButton
                  onTranscript={(t) =>
                    setRiesgosExplicados((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                  }
                />
              </div>
              <textarea
                rows={3}
                value={riesgosExplicados}
                onChange={(e) => setRiesgosExplicados(e.target.value)}
                className="w-full rounded-xl border border-slate-300 p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            {/* SECTION A: Profound Mandatory Informed Consent & Conditions (ALWAYS accepted by signing — NO checkbox) */}
            <div className="space-y-3 rounded-2xl border-2 border-[#1e4e79]/25 bg-slate-50 p-4 text-xs leading-relaxed text-slate-800">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#1e4e79]">
                A. Conocimiento de condiciones, riesgos y autorización del tratamiento (obligatorio al firmar)
              </p>
              <p>
                <strong>1. Alcance y comprensión clínica:</strong> Confirmo que la profesional me ha
                explicado de forma clara, comprensible y suficiente mi diagnóstico, el objetivo y
                alcance de los procedimientos podológicos marcados, los cuidados posteriores en casa
                y las consecuencias de no recibir atención oportuna, resolviendo todas mis dudas.
              </p>
              <p>
                <strong>2. Riesgos y autorización del procedimiento:</strong> Soy consciente de la
                posibilidad de molestias transitorias o complicaciones inherentes a mi estado de
                salud y a la patología tratada; por tal motivo, otorgo mi consentimiento libre e
                informado y autorizo a la podóloga tratante a ejecutar los procedimientos propuestos
                y aplicar las medidas clínicas necesarias para mi seguridad, mejoría y/o solución.
              </p>
              <p>
                <strong>3. Responsabilidad y cuidados posteriores:</strong> Me comprometo a seguir
                estrictamente las indicaciones de higiene, curación, calzado y citas de seguimiento
                para favorecer la correcta evolución clínica, entendiendo que tengo el derecho de
                hacer preguntas o revocar mi autorización antes de iniciar cualquier procedimiento.
              </p>
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-amber-950">
                <p className="font-bold">
                  4. Declaración de veracidad del historial médico:
                </p>
                <p className="mt-1">
                  Declaro bajo protesta de decir verdad no haber omitido ningún padecimiento crónico
                  o enfermedad (como diabetes, hipertensión, leucemia, alteraciones circulatorias,
                  neuropatías o trastornos de coagulación), alergias, cirugías previas ni consumo de
                  estimulantes o medicamentos que puedan poner en riesgo el resultado del
                  procedimiento, y manifiesto encontrarme en condiciones aptas para recibir la
                  atención.
                </p>
              </div>
            </div>

            {/* SECTION B: Separate Optional Photo / Video Authorization (WITH checkbox — check or leave unchecked) */}
            <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-800">
                B. Permisos opcionales de fotografías clínicas y difusión
              </p>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs leading-relaxed text-slate-800 transition hover:border-emerald-400 hover:bg-emerald-50/40">
                <input
                  type="checkbox"
                  checked={autorizaFotos}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setAutorizaFotos(checked);
                    if (!checked) setAutorizaPublicidad(false);
                  }}
                  className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                />
                <div className="space-y-1">
                  <p className="font-bold text-slate-900">
                    Autorizo fotografías o video clínico en mi expediente (Antes y Después)
                  </p>
                  <p className="text-slate-600">
                    Al marcar esta casilla autorizo recabar fotografías o video únicamente de la
                    zona tratada para documentar la evolución clínica en mi expediente.{' '}
                    <span className="font-semibold text-slate-700">
                      (Si no deseas autorizar fotografías, deja esta casilla desmarcada; esto no
                      impide recibir tu atención clínica).
                    </span>
                  </p>
                </div>
              </label>

              <label
                className={`flex items-start gap-3 rounded-xl border border-slate-200 p-3.5 text-xs leading-relaxed transition ${
                  autorizaFotos
                    ? 'cursor-pointer bg-slate-50/70 text-slate-800 hover:border-emerald-400 hover:bg-emerald-50/40'
                    : 'cursor-not-allowed bg-slate-100/70 text-slate-500 opacity-70'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!autorizaFotos}
                  checked={autorizaFotos && autorizaPublicidad}
                  onChange={(e) => setAutorizaPublicidad(e.target.checked)}
                  className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 disabled:opacity-50"
                />
                <div className="space-y-1">
                  <p className="font-bold text-slate-900">
                    Permiso adicional (opcional): uso informativo, educativo o de difusión anónima
                  </p>
                  <p className="text-slate-600">
                    Autorizo de manera independiente el uso discreto de las fotografías de la zona
                    tratada con fines educativos, informativos o de difusión de servicios, sin
                    revelar jamás mi rostro ni datos personales.
                  </p>
                </div>
              </label>
            </div>

            {/* Referencias */}
            <div>
              <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                Referencias (opcional)
              </label>
              <input
                type="text"
                value={referencias}
                onChange={(e) => setReferencias(e.target.value)}
                placeholder="Referencias médicas, acompañante o notas finales..."
                className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-sm"
              />
            </div>

            {/* FINAL SECTION: DUAL SIGNATURES (Patient + Professional) */}
            <div className="space-y-4 border-t-2 border-slate-200 pt-6">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">
                  Sección final · Firmado antes de empezar
                </p>
                <h4 className="text-base font-extrabold text-slate-900">
                  Firmas digitales (Paciente y Profesional)
                </h4>
              </div>

              <div key={sigResetKey} className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <SignaturePad
                  title="Firma del paciente"
                  signerCaption={firmanteNombre || 'Nombre y firma del paciente'}
                  showConfirmButton
                  confirmed={patientSigConfirmed}
                  onConfirmChange={setPatientSigConfirmed}
                  onChange={setPatientSigUrl}
                />

                {savedProfSigUrl && !useManualProfSig ? (
                  <div className="flex flex-col justify-between space-y-3 rounded-2xl border border-emerald-400 bg-emerald-50/40 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-extrabold text-slate-800">
                        Firma del profesional
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-700 px-2.5 py-0.5 text-xs font-bold text-white">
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
                        {profesionalNombre || 'Dinorah Salas Blancarte'}
                      </span>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setUseManualProfSig(true);
                          setProfSigUrl(null);
                          setProfSigConfirmed(false);
                        }}
                        className="min-h-[36px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        Firmar manualmente esta vez
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <SignaturePad
                      title="Firma del profesional"
                      signerCaption={profesionalNombre || 'Nombre y firma del podólogo'}
                      showConfirmButton
                      confirmed={profSigConfirmed}
                      onConfirmChange={setProfSigConfirmed}
                      onChange={setProfSigUrl}
                    />
                    {savedProfSigUrl && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            setUseManualProfSig(false);
                            setProfSigUrl(savedProfSigUrl);
                            setProfSigConfirmed(true);
                          }}
                          className="text-xs font-bold text-emerald-700 hover:underline"
                        >
                          Usar firma profesional guardada
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Sticky Bottom Action Bar for Tablet / Long Form Reach */}
              <div className="sticky bottom-0 z-10 -mx-6 -mb-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white/95 px-6 py-4 backdrop-blur-sm">
                <div className="text-xs font-semibold text-slate-600">
                  {!selectedPatient
                    ? 'Falta seleccionar un paciente arriba'
                    : !patientSigUrl
                      ? 'Falta la firma del paciente'
                      : !profSigUrl
                        ? 'Falta la firma del profesional'
                        : '✓ Listo para guardar y generar PDF'}
                </div>
                <button
                  type="submit"
                  disabled={saving || !selectedPatient}
                  className="inline-flex min-h-[50px] items-center gap-2 rounded-2xl bg-emerald-700 px-7 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-50"
                >
                  <Save className="h-5 w-5" />
                  <span>
                    {saving
                      ? 'Generando Carta en PDF...'
                      : 'Guardar Carta de Consentimiento firmada en PDF'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </form>

      {/* Signed Consents History */}
      <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
          <FileCheck2 className="h-5 w-5 text-emerald-700" />
          <span>
            Cartas de consentimiento firmadas ({consentsHistory.length})
            {selectedPatient ? ` — ${selectedPatient.apellidos}` : ''}
          </span>
        </h3>

        {loadingHistory ? (
          <p className="text-sm text-slate-500">Cargando cartas firmadas...</p>
        ) : consentsHistory.length === 0 ? (
          <p className="text-sm text-slate-500">Aún no hay cartas firmadas guardadas.</p>
        ) : (
          <div className="space-y-2.5">
            {consentsHistory.map((doc) => (
              <div
                key={doc.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-extrabold text-slate-900">{doc.titulo}</p>
                  <p className="text-xs text-slate-600">
                    <button
                      type="button"
                      onClick={() => onOpenPatient(doc.patient_id)}
                      className="font-bold text-emerald-800 hover:underline"
                    >
                      {doc.patient_apellidos}, {doc.patient_nombres}
                    </button>{' '}
                    • {doc.fecha_documento || doc.created_at}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDownloadDocPdf(doc)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                  >
                    <Download className="h-4 w-4" />
                    <span>Descargar PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewingDoc(doc)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800"
                  >
                    <Eye className="h-4 w-4" />
                    <span>Ver / Imprimir</span>
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteDoc(doc.id)}
                      className="inline-flex min-h-[40px] items-center rounded-xl border border-red-200 bg-white px-2.5 text-red-700 hover:bg-red-50"
                      title="Eliminar"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {viewingDoc && (
        <PdfViewerModal documentRecord={viewingDoc} onClose={() => setViewingDoc(null)} />
      )}
    </div>
  );
}

function folioSafeTitle(summary: string): string {
  return summary.length > 60 ? `${summary.slice(0, 57)}...` : summary;
}
