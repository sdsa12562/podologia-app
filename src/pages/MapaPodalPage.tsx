import {
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Footprints,
  FolderOpen,
  MessageCircle,
  Printer,
  Save,
  Search,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import { PodogramaEditor } from '../components/PodogramaEditor';
import { VoiceDictationButton } from '../components/VoiceDictationButton';
import type { Patient, PodogramaData, PodogramaReport, User } from '../types';

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function buildWhatsAppUrl(report: PodogramaReport): string {
  const digits = (report.patient_telefono ?? '').replace(/\D/g, '');
  const phone = digits.length === 10 ? `52${digits}` : digits;
  const text = encodeURIComponent(
    `Hola ${report.patient_nombres}, te compartimos tu informe de evaluación podológica (${report.folio}) con fecha ${report.fecha}. Adjunto encontrarás el archivo PDF con tu Mapa Podal y recomendaciones.`
  );
  return phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`;
}

interface ReportPdfModalProps {
  report: PodogramaReport;
  onClose: () => void;
}

function ReportPdfModal({ report, onClose }: ReportPdfModalProps) {
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    let active = true;
    let url: string | null = null;
    apiClient
      .fetchPodogramaReportPdfBlob(report.id)
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setPdfUrl(url);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [report.id]);

  function handleDownload() {
    if (!pdfUrl) return;
    const a = document.createElement('a');
    a.href = pdfUrl;
    a.download = `Informe-Podologico-${report.folio}.pdf`;
    a.click();
  }

  function handlePrint() {
    iframeRef.current?.contentWindow?.focus();
    iframeRef.current?.contentWindow?.print();
  }

  function handleWhatsApp() {
    // Download PDF first so it is immediately ready to attach in WhatsApp
    handleDownload();
    window.open(buildWhatsAppUrl(report), '_blank', 'noopener,noreferrer');
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              Informe Mapa Podal — {report.folio}
            </h3>
            <p className="text-xs text-slate-500">
              {report.patient_apellidos}, {report.patient_nombres} • Dolor: {report.dolor_nivel}/10
              • {report.podograma.markers.length} hallazgo(s)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {pdfUrl && (
              <>
                <button
                  type="button"
                  onClick={handlePrint}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  <Printer className="h-4 w-4" />
                  <span>Imprimir</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800"
                >
                  <Download className="h-4 w-4" />
                  <span>Descargar PDF</span>
                </button>
                <button
                  type="button"
                  onClick={handleWhatsApp}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#25D366] px-3.5 text-xs font-extrabold text-white shadow-sm hover:brightness-95"
                  title="Descarga el PDF y abre WhatsApp con el mensaje listo para adjuntarlo"
                >
                  <MessageCircle className="h-4 w-4" />
                  <span>Enviar por WhatsApp</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 bg-slate-100">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm font-semibold text-slate-500">
              Generando vista previa del informe PDF...
            </div>
          ) : pdfUrl ? (
            <iframe
              ref={iframeRef}
              src={pdfUrl}
              title={report.folio}
              className="h-full w-full border-0"
            />
          ) : (
            <div className="p-6 text-center text-sm font-semibold text-red-700">
              No se pudo cargar el informe PDF.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface MapaPodalPageProps {
  currentUser: User;
  presetPatient?: {
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
  } | null;
  onClearPresetPatient?: () => void;
  onOpenPatient: (patientId: number) => void;
}

export function MapaPodalPage({
  currentUser,
  presetPatient,
  onClearPresetPatient,
  onOpenPatient,
}: MapaPodalPageProps) {
  const isAdmin = currentUser.role === 'podologa';
  const [selectedPatient, setSelectedPatient] = useState<{
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
  } | null>(presetPatient ?? null);
  const [patientQuery, setPatientQuery] = useState('');
  const [patientResults, setPatientResults] = useState<Patient[]>([]);

  const [fecha, setFecha] = useState(getLocalTodayIso());
  const [motivoConsulta, setMotivoConsulta] = useState('');
  const [dolorNivel, setDolorNivel] = useState(0);
  const [podograma, setPodograma] = useState<PodogramaData>({ markers: [], observaciones: '' });
  const [observaciones, setObservaciones] = useState('');
  const [recomendaciones, setRecomendaciones] = useState('');

  const [reports, setReports] = useState<PodogramaReport[]>([]);
  const [loadingReports, setLoadingReports] = useState(true);
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [lastAutoSaveTime, setLastAutoSaveTime] = useState<string>('');
  const [savingRecord, setSavingRecord] = useState(false);
  const [savingPdf, setSavingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [viewingReport, setViewingReport] = useState<PodogramaReport | null>(null);

  const hydratedPatientIdRef = useRef<number | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (presetPatient) {
      setSelectedPatient(presetPatient);
    }
  }, [presetPatient]);

  // Load the patient's auto-saved live Mapa Podal profile whenever selectedPatient changes
  useEffect(() => {
    if (!selectedPatient) {
      hydratedPatientIdRef.current = null;
      setAutoSaveState('idle');
      setLastAutoSaveTime('');
      setPodograma({ markers: [], observaciones: '' });
      setMotivoConsulta('');
      setDolorNivel(0);
      setObservaciones('');
      setRecomendaciones('');
      setFecha(getLocalTodayIso());
      return;
    }

    let active = true;
    const pid = selectedPatient.id;
    hydratedPatientIdRef.current = null;
    setLoadingDraft(true);
    setAutoSaveState('idle');

    apiClient
      .getPodogramaDraft(pid)
      .then((draft) => {
        if (!active) return;
        if (draft) {
          setPodograma(draft.podograma);
          setMotivoConsulta(draft.motivo_consulta);
          setDolorNivel(draft.dolor_nivel);
          setObservaciones(draft.observaciones);
          setRecomendaciones(draft.recomendaciones);
          setFecha(draft.fecha || getLocalTodayIso());
          setAutoSaveState('saved');
          setLastAutoSaveTime(draft.updated_at?.slice(11, 16) || '');
        } else {
          setPodograma({ markers: [], observaciones: '' });
          setMotivoConsulta('');
          setDolorNivel(0);
          setObservaciones('');
          setRecomendaciones('');
          setFecha(getLocalTodayIso());
          setAutoSaveState('idle');
          setLastAutoSaveTime('');
        }
        hydratedPatientIdRef.current = pid;
      })
      .catch(() => {
        if (!active) return;
        hydratedPatientIdRef.current = pid;
      })
      .finally(() => {
        if (active) setLoadingDraft(false);
      });

    return () => {
      active = false;
    };
  }, [selectedPatient]);

  // Auto-save every change to the selected patient's Mapa Podal profile immediately (no Save button needed)
  useEffect(() => {
    if (!selectedPatient || loadingDraft) return;
    if (hydratedPatientIdRef.current !== selectedPatient.id) return;

    const pid = selectedPatient.id;
    if (autoSaveTimerRef.current) {
      window.clearTimeout(autoSaveTimerRef.current);
    }

    setAutoSaveState('saving');
    autoSaveTimerRef.current = window.setTimeout(() => {
      apiClient
        .savePodogramaDraft(pid, {
          fecha,
          motivo_consulta: motivoConsulta,
          dolor_nivel: dolorNivel,
          podograma,
          observaciones,
          recomendaciones,
        })
        .then((saved) => {
          if (hydratedPatientIdRef.current === pid) {
            setAutoSaveState('saved');
            const hhmm =
              saved.updated_at?.slice(11, 16) ||
              new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
            setLastAutoSaveTime(hhmm);
          }
        })
        .catch(() => {
          // Non-blocking background save
        });
    }, 220);

    return () => {
      if (autoSaveTimerRef.current) {
        window.clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, [
    selectedPatient,
    loadingDraft,
    fecha,
    motivoConsulta,
    dolorNivel,
    podograma,
    observaciones,
    recomendaciones,
  ]);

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

  const loadReports = useCallback(async () => {
    setLoadingReports(true);
    try {
      const list = await apiClient.listPodogramaReports(selectedPatient?.id);
      setReports(list);
    } catch {
      setReports([]);
    } finally {
      setLoadingReports(false);
    }
  }, [selectedPatient?.id]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  async function handleSaveToExpediente() {
    setError(null);
    setNotice(null);

    if (!selectedPatient) {
      setError('Selecciona primero el expediente del paciente.');
      return;
    }
    if (podograma.markers.length === 0 && !motivoConsulta.trim() && !observaciones.trim()) {
      setError('Marca al menos un punto en el Mapa Podal o escribe el motivo de consulta.');
      return;
    }

    setSavingRecord(true);
    try {
      const created = await apiClient.createPodogramaReport({
        patient_id: selectedPatient.id,
        fecha,
        motivo_consulta: motivoConsulta.trim(),
        dolor_nivel: dolorNivel,
        podograma,
        observaciones: observaciones.trim(),
        recomendaciones: recomendaciones.trim(),
        generate_pdf: false,
      });
      setNotice(
        `Mapa Podal (${created.folio}) guardado en el expediente con fecha ${created.fecha}.`
      );
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el Mapa Podal.');
    } finally {
      setSavingRecord(false);
    }
  }

  async function handleSavePdf() {
    setError(null);
    setNotice(null);

    if (!selectedPatient) {
      setError('Selecciona primero el expediente del paciente.');
      return;
    }
    if (podograma.markers.length === 0 && !motivoConsulta.trim() && !observaciones.trim()) {
      setError('Marca al menos un punto en el Mapa Podal o escribe el motivo de consulta.');
      return;
    }

    setSavingPdf(true);
    try {
      const created = await apiClient.createPodogramaReport({
        patient_id: selectedPatient.id,
        fecha,
        motivo_consulta: motivoConsulta.trim(),
        dolor_nivel: dolorNivel,
        podograma,
        observaciones: observaciones.trim(),
        recomendaciones: recomendaciones.trim(),
        generate_pdf: true,
      });
      setViewingReport(created);
      setNotice(
        `PDF del Mapa Podal (${created.folio}) generado y listo para descargar o enviar por WhatsApp.`
      );
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo generar el PDF del Mapa Podal.');
    } finally {
      setSavingPdf(false);
    }
  }

  async function handleDeleteReport(id: number) {
    setError(null);
    try {
      await apiClient.deletePodogramaReport(id);
      setReports((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el informe.');
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
      {/* Header */}
      <header>
        <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">
          Evaluación Gráfica Interactivo • PDF para WhatsApp
        </p>
        <h2 className="mt-0.5 flex items-center gap-2.5 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
          <Footprints className="h-7 w-7 text-emerald-700" />
          <span>Mapa Podal</span>
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Selecciona un expediente, marca con el dedo o cursor cada hallazgo en PD/PI dorsal y
          plantar, y genera un informe en PDF listo para enviar por WhatsApp.
        </p>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-900">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" />
          <span>{notice}</span>
        </div>
      )}

      {/* Step 1: Required Expediente Picker */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-500">
          Paso 1 · Selecciona el expediente del paciente (obligatorio)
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
                  {selectedPatient.telefono ? ` • WhatsApp / Tel: ${selectedPatient.telefono}` : ''}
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
                  if (autoSaveTimerRef.current) {
                    window.clearTimeout(autoSaveTimerRef.current);
                    autoSaveTimerRef.current = null;
                    void apiClient.savePodogramaDraft(selectedPatient.id, {
                      fecha,
                      motivo_consulta: motivoConsulta,
                      dolor_nivel: dolorNivel,
                      podograma,
                      observaciones,
                      recomendaciones,
                    });
                  }
                  setSelectedPatient(null);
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
                placeholder="Busca por apellido, nombre o teléfono para vincular el Mapa Podal..."
                className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white pl-10 pr-4 text-sm focus:border-emerald-600 focus:outline-none"
              />
            </div>

            {patientResults.length > 0 && (
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-1.5">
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
                    className="flex w-full items-center justify-between rounded-xl bg-white px-3.5 py-2.5 text-left text-xs hover:bg-emerald-50"
                  >
                    <span className="font-bold text-slate-900">
                      {p.apellidos}, <span className="font-medium">{p.nombres}</span>
                    </span>
                    <span className="text-slate-500">
                      Exp. #{p.id} {p.telefono ? `• ${p.telefono}` : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Step 2: Interactive Graphic Foot Mapper + Report Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSaveToExpediente();
        }}
        className="space-y-6"
      >
        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-extrabold text-slate-900">
                Paso 2 · Mapa Podal Interactivo (PI / PD · Dorsal y Plantar)
              </h3>
              <p className="text-xs text-slate-500">
                Cada marca en el pie se guarda automáticamente en el perfil de este paciente sin
                necesidad de presionar guardar.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              {selectedPatient && (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold ${
                    autoSaveState === 'saving'
                      ? 'bg-amber-100 text-amber-900'
                      : autoSaveState === 'saved'
                        ? 'bg-emerald-100 text-emerald-900'
                        : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>
                    {loadingDraft
                      ? 'Cargando perfil...'
                      : autoSaveState === 'saving'
                        ? 'Guardando automáticamente...'
                        : autoSaveState === 'saved'
                          ? `Guardado automáticamente${lastAutoSaveTime ? ` (${lastAutoSaveTime})` : ''}`
                          : 'Autoguardado activo'}
                  </span>
                </span>
              )}
              <input
                type="date"
                value={fecha}
                onChange={(e) => setFecha(e.target.value)}
                className="min-h-[42px] rounded-xl border border-slate-300 px-3 text-xs font-bold text-slate-900"
              />
            </div>
          </div>

          <PodogramaEditor value={podograma} onChange={setPodograma} layoutMode="tabs" />
        </section>

        {/* Step 3: Pain Level, Reason & Recommendations */}
        <section className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <h3 className="text-base font-extrabold text-slate-900">
            Paso 3 · Detalles del informe clínico
          </h3>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="md:col-span-2">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase text-slate-500">
                  Motivo de consulta
                </label>
                <VoiceDictationButton
                  onTranscript={(t) =>
                    setMotivoConsulta((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                  }
                />
              </div>
              <input
                type="text"
                value={motivoConsulta}
                onChange={(e) => setMotivoConsulta(e.target.value)}
                placeholder="Ej. Dolor en metatarso al caminar, callosidad recurrente, revisión de uñas..."
                className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3.5 text-sm"
              />
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase text-slate-500">Dolor hoy</label>
                <span
                  className={`rounded-lg px-2.5 py-0.5 text-sm font-extrabold ${
                    dolorNivel >= 7
                      ? 'bg-red-100 text-red-800'
                      : dolorNivel >= 4
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-emerald-100 text-emerald-900'
                  }`}
                >
                  {dolorNivel}/10
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={10}
                step={1}
                value={dolorNivel}
                onChange={(e) => setDolorNivel(Number(e.target.value))}
                className="mt-2.5 w-full accent-emerald-700"
              />
              <div className="flex justify-between text-[10px] font-bold text-slate-400">
                <span>0 Sin dolor</span>
                <span>5 Moderado</span>
                <span>10 Intenso</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase text-slate-500">
                  Observaciones clínicas
                </label>
                <VoiceDictationButton
                  onTranscript={(t) =>
                    setObservaciones((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                  }
                />
              </div>
              <textarea
                rows={3}
                value={observaciones}
                onChange={(e) => setObservaciones(e.target.value)}
                placeholder="Hallazgos dermatológicos, biomecánica, estado vascular..."
                className="w-full rounded-xl border border-slate-300 p-3 text-sm"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase text-slate-500">
                  Recomendaciones para el paciente
                </label>
                <VoiceDictationButton
                  onTranscript={(t) =>
                    setRecomendaciones((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                  }
                />
              </div>
              <textarea
                rows={3}
                value={recomendaciones}
                onChange={(e) => setRecomendaciones(e.target.value)}
                placeholder="Cuidados en casa, calzado recomendado, próxima cita de control..."
                className="w-full rounded-xl border border-slate-300 p-3 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 pt-4">
            <button
              type="submit"
              disabled={savingRecord || savingPdf || !selectedPatient}
              className="inline-flex min-h-[52px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-50"
            >
              <Save className="h-5 w-5" />
              <span>
                {savingRecord ? 'Guardando en expediente...' : 'Guardar en expediente (con fecha)'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleSavePdf()}
              disabled={savingPdf || savingRecord || !selectedPatient}
              className="inline-flex min-h-[52px] items-center gap-2 rounded-2xl border-2 border-emerald-700 bg-white px-6 text-sm font-extrabold text-emerald-800 shadow-sm hover:bg-emerald-50 disabled:opacity-50"
            >
              <Download className="h-5 w-5" />
              <span>{savingPdf ? 'Generando PDF...' : 'Guardar PDF'}</span>
            </button>
          </div>
        </section>
      </form>

      {/* Saved Reports History */}
      <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
            <FileText className="h-5 w-5 text-emerald-700" />
            <span>
              Informes de Mapa Podal guardados ({reports.length})
              {selectedPatient ? ` — ${selectedPatient.apellidos}` : ''}
            </span>
          </h3>
        </div>

        {loadingReports ? (
          <p className="text-sm text-slate-500">Cargando informes...</p>
        ) : reports.length === 0 ? (
          <p className="text-sm text-slate-500">
            Aún no hay informes guardados{selectedPatient ? ' para este paciente' : ''}.
          </p>
        ) : (
          <div className="space-y-2.5">
            {reports.map((rep) => (
              <div
                key={rep.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-extrabold text-slate-900">{rep.folio}</span>
                    <button
                      type="button"
                      onClick={() => onOpenPatient(rep.patient_id)}
                      className="text-sm font-bold text-emerald-800 hover:underline"
                    >
                      {rep.patient_apellidos}, {rep.patient_nombres}
                    </button>
                    <span className="rounded-lg bg-white px-2 py-0.5 text-xs font-bold text-slate-700">
                      Dolor: {rep.dolor_nivel}/10
                    </span>
                    <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                      {rep.podograma.markers.length} hallazgo(s)
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    Fecha: {rep.fecha}
                    {rep.motivo_consulta ? ` • ${rep.motivo_consulta}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setViewingReport(rep)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800"
                  >
                    <Eye className="h-4 w-4" />
                    <span>Ver PDF / WhatsApp</span>
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteReport(rep.id)}
                      className="inline-flex min-h-[40px] items-center rounded-xl border border-red-200 bg-white px-2.5 text-red-700 hover:bg-red-50"
                      title="Eliminar informe"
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

      {viewingReport && (
        <ReportPdfModal report={viewingReport} onClose={() => setViewingReport(null)} />
      )}
    </div>
  );
}
