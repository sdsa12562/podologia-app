import {
  CheckCircle2,
  Eye,
  FileSearch,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  QrCode,
  Save,
  ScanLine,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import { PdfViewerModal } from '../components/ConsentModal';
import { MobileQrUploadModal } from '../components/MobileQrUploadModal';
import { VoiceDictationButton } from '../components/VoiceDictationButton';
import type {
  DocumentSearchResult,
  DocumentType,
  DuplicatePatientMatch,
  Patient,
  PatientDocument,
  User,
} from '../types';

type OcrTab = 'scan' | 'search';

const DOC_TYPE_META: Record<DocumentType, { label: string; badgeClass: string }> = {
  expediente_antiguo: {
    label: 'Expediente antiguo',
    badgeClass: 'bg-amber-100 text-amber-900',
  },
  consentimiento: {
    label: 'Consentimiento',
    badgeClass: 'bg-teal-100 text-teal-900',
  },
  estudio: {
    label: 'Estudio / Lab',
    badgeClass: 'bg-sky-100 text-sky-900',
  },
  receta: {
    label: 'Receta médica',
    badgeClass: 'bg-violet-100 text-violet-900',
  },
  otro: {
    label: 'Otro documento',
    badgeClass: 'bg-slate-100 text-slate-700',
  },
};

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'));
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.readAsDataURL(file);
  });
}

interface OcrScannerPageProps {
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

export function OcrScannerPage({
  currentUser,
  presetPatient,
  onClearPresetPatient,
  onOpenPatient,
}: OcrScannerPageProps) {
  const [activeTab, setActiveTab] = useState<OcrTab>('scan');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Scan / Upload state
  const [selectedPatient, setSelectedPatient] = useState<{
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
  } | null>(presetPatient ?? null);
  const [patientQuery, setPatientQuery] = useState('');
  const [patientResults, setPatientResults] = useState<Patient[]>([]);

  const [docType, setDocType] = useState<DocumentType>('expediente_antiguo');
  const [titulo, setTitulo] = useState('');
  const [fechaDocumento, setFechaDocumento] = useState(getLocalTodayIso());
  const [selectedFile, setSelectedFile] = useState<{
    name: string;
    mime: string;
    dataUrl: string;
  } | null>(null);
  const [ocrText, setOcrText] = useState('');
  const [runningOcr, setRunningOcr] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrStatusLabel, setOcrStatusLabel] = useState('');
  const [savingDoc, setSavingDoc] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Fast just-in-time patient creation for paper folders (~700 folders workflow)
  const [showQuickPatient, setShowQuickPatient] = useState(false);
  const [quickApellidos, setQuickApellidos] = useState('');
  const [quickNombres, setQuickNombres] = useState('');
  const [quickTelefono, setQuickTelefono] = useState('');
  const [quickDuplicates, setQuickDuplicates] = useState<DuplicatePatientMatch[]>([]);
  const [creatingQuickPatient, setCreatingQuickPatient] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // Global FTS5 Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchType, setSearchType] = useState<DocumentType | 'all'>('all');
  const [searchResults, setSearchResults] = useState<DocumentSearchResult[]>([]);
  const [searchElapsedMs, setSearchElapsedMs] = useState<number | null>(null);
  const [searchingDocs, setSearchingDocs] = useState(false);
  const [viewingDoc, setViewingDoc] = useState<PatientDocument | null>(null);

  useEffect(() => {
    if (presetPatient) {
      setSelectedPatient(presetPatient);
      setActiveTab('scan');
    }
  }, [presetPatient]);

  // Keep linked phone synced to OCR scanner and auto-receive photos even without opening QR modal
  const handledMobileOcrIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (activeTab !== 'scan') return;
    const label = selectedPatient
      ? `${selectedPatient.apellidos}, ${selectedPatient.nombres}`
      : 'Escáner OCR';
    void apiClient.setMobileActiveTarget({ target: 'ocr', patientName: label }).catch(() => undefined);
  }, [activeTab, selectedPatient]);

  useEffect(() => {
    if (activeTab !== 'scan' || qrModalOpen) return;
    let active = true;
    const poll = () => {
      apiClient
        .pollMobileInbox('ocr')
        .then((res) => {
          if (!active || res.ocrFiles.length === 0) return;
          const unseen = res.ocrFiles.filter((f) => !handledMobileOcrIdsRef.current.has(f.id));
          if (unseen.length === 0) return;
          const latest = unseen[unseen.length - 1];
          for (const f of unseen) {
            handledMobileOcrIdsRef.current.add(f.id);
            void apiClient.ackMobileInbox({ ocrFileId: f.id }).catch(() => undefined);
          }
          setSelectedFile({
            name: latest.name,
            mime: latest.mime,
            dataUrl: latest.dataUrl,
          });
          setTitulo((prev) =>
            prev.trim()
              ? prev
              : selectedPatient
                ? `Expediente antiguo - ${selectedPatient.apellidos}`
                : latest.name.replace(/\.[^.]+$/, '')
          );
          setNotice(
            'Foto recibida automáticamente desde tu celular vinculado. Ahora puedes ejecutar el OCR o guardar.'
          );
        })
        .catch(() => undefined);
    };
    poll();
    const timer = window.setInterval(poll, 2200);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [activeTab, qrModalOpen, selectedPatient]);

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

  useEffect(() => {
    if (!showQuickPatient) {
      setQuickDuplicates([]);
      return;
    }
    const ap = quickApellidos.trim();
    const nom = quickNombres.trim();
    const tel = quickTelefono.trim();
    if (ap.length + nom.length < 3 && tel.replace(/\D/g, '').length < 7) {
      setQuickDuplicates([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      apiClient
        .checkDuplicatePatients({ apellidos: ap, nombres: nom, telefono: tel })
        .then((dups) => {
          if (active) setQuickDuplicates(dups);
        })
        .catch(() => {
          if (active) setQuickDuplicates([]);
        });
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [showQuickPatient, quickApellidos, quickNombres, quickTelefono]);

  async function handleQuickCreatePatient() {
    setError(null);
    if (!quickApellidos.trim() || !quickNombres.trim()) {
      setError('Escribe al menos apellidos y nombre(s) para crear el expediente rápido.');
      return;
    }
    setCreatingQuickPatient(true);
    try {
      const created = await apiClient.createPatient({
        apellidos: quickApellidos.replace(/[^a-zA-ZáéíóúÁÉÍÓÚüÜñÑ\s]/g, '').trim(),
        nombres: quickNombres.replace(/[^a-zA-ZáéíóúÁÉÍÓÚüÜñÑ\s]/g, '').trim(),
        fecha_registro: getLocalTodayIso(),
        telefono: quickTelefono.replace(/[^0-9\s\-()+]/g, '').trim(),
        domicilio: '',
        estado_civil: '',
        religion: '',
        sexo: '',
        edad: '',
        ocupacion: '',
        peso_kg: '',
        estatura_cm: '',
        numero_calzado: '',
        responsable_nombre: '',
        responsable_telefono: '',
        responsable_parentesco: '',
        tiene_diabetes: false,
        diabetes_detalle: '',
        tiene_hipertension: false,
        hipertension_detalle: '',
        tiene_leucemia: false,
        leucemia_detalle: '',
        alergias_medicamentos: '',
        operaciones: '',
        fracturas: '',
        otros_padecimientos: '',
        antecedentes_familiares: '',
        fuera_de_competencia: false,
        alerta_clinica_nota: '',
        es_recurrente: false,
        frecuencia_dias: '30',
        es_vip: false,
        precio_congelado_vip: '',
        saldo_pendiente: '0',
      });
      setSelectedPatient({
        id: created.id,
        apellidos: created.apellidos,
        nombres: created.nombres,
        telefono: created.telefono,
      });
      setQuickApellidos('');
      setQuickNombres('');
      setQuickTelefono('');
      setShowQuickPatient(false);
      setNotice(
        `Expediente rápido #${created.id} creado para ${created.apellidos}, ${created.nombres}. Ahora sube o escanea su carpeta.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear el expediente rápido.');
    } finally {
      setCreatingQuickPatient(false);
    }
  }

  async function loadPickedFile(file: File) {
    setError(null);
    setNotice(null);
    const dataUrl = await readFileAsDataUrl(file);
    setSelectedFile({ name: file.name, mime: file.type || 'image/jpeg', dataUrl });
    if (!titulo.trim()) {
      setTitulo(file.name.replace(/\.[^.]+$/, ''));
    }
  }

  const runSearch = useCallback(async () => {
    setSearchingDocs(true);
    setError(null);
    try {
      const res = await apiClient.searchDocuments({
        q: searchQuery.trim() || undefined,
        tipo: searchType,
      });
      setSearchResults(res.results);
      setSearchElapsedMs(res.elapsedMs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo realizar la búsqueda.');
    } finally {
      setSearchingDocs(false);
    }
  }, [searchQuery, searchType]);

  useEffect(() => {
    if (activeTab !== 'search') return;
    const timer = window.setTimeout(() => {
      void runSearch();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [activeTab, runSearch]);

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);

    try {
      const dataUrl = await readFileAsDataUrl(file);
      setSelectedFile({
        name: file.name,
        mime: file.type || 'application/octet-stream',
        dataUrl,
      });
      if (!titulo.trim()) {
        const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
        setTitulo(baseName || 'Expediente escaneado');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo leer el archivo.');
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  async function handleRunOcr() {
    if (!selectedFile) return;
    if (!selectedFile.mime.startsWith('image/')) {
      setError(
        'El reconocimiento OCR automático funciona directamente sobre imágenes (JPG, PNG, WebP). Para archivos PDF, puedes pegar o dictar el texto resumen abajo.'
      );
      return;
    }

    setRunningOcr(true);
    setOcrProgress(5);
    setOcrStatusLabel('Iniciando motor OCR en español...');
    setError(null);

    try {
      const Tesseract = await import('tesseract.js');
      const ocrBaseUrl = new URL('./ocr', window.location.href).href.replace(/\/$/, '');
      const worker = await Tesseract.createWorker('spa', 1, {
        workerPath: `${ocrBaseUrl}/worker.min.js`,
        corePath: ocrBaseUrl,
        langPath: ocrBaseUrl,
        workerBlobURL: false,
        logger: (m) => {
          if (typeof m.progress === 'number') {
            setOcrProgress(Math.max(5, Math.round(m.progress * 100)));
          }
          if (m.status) {
            const labels: Record<string, string> = {
              'loading tesseract core': 'Cargando núcleo OCR local (sin internet)...',
              'initializing tesseract': 'Inicializando motor offline...',
              'loading language traineddata': 'Cargando diccionario español local...',
              'initializing api': 'Preparando reconocimiento...',
              'recognizing text': 'Leyendo texto del documento...',
            };
            setOcrStatusLabel(labels[m.status] || 'Procesando imagen...');
          }
        },
      });
      let extracted = '';
      try {
        const result = await worker.recognize(selectedFile.dataUrl);
        extracted = result.data.text.trim();
      } finally {
        await worker.terminate();
      }

      if (extracted) {
        setOcrText((prev) => (prev.trim() ? `${prev.trim()}\n\n${extracted}` : extracted));
        setNotice(
          `Texto extraído correctamente en modo 100% offline (${extracted.length} caracteres). Puedes revisarlo o corregirlo antes de guardar.`
        );
      } else {
        setNotice(
          'No se detectó texto legible en la imagen. Puedes escribir o dictar una nota manualmente.'
        );
      }
    } catch (err) {
      setError(
        `No se pudo completar el OCR automático (${
          err instanceof Error ? err.message : 'error inesperado del motor OCR'
        }). Aún puedes escribir o dictar el texto y guardar el documento.`
      );
    } finally {
      setRunningOcr(false);
      setOcrProgress(0);
      setOcrStatusLabel('');
    }
  }

  async function handleSaveDocument(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (!selectedPatient) {
      setError('Selecciona un paciente para guardar el documento.');
      return;
    }
    if (!selectedFile) {
      setError('Selecciona una imagen o PDF escaneado primero.');
      return;
    }
    if (!titulo.trim()) {
      setError('Escribe un título para el documento.');
      return;
    }

    setSavingDoc(true);
    try {
      await apiClient.uploadPatientDocument(selectedPatient.id, {
        tipo: docType,
        titulo: titulo.trim(),
        fecha_documento: fechaDocumento,
        filename: selectedFile.name,
        dataUrl: selectedFile.dataUrl,
        ocr_text: ocrText.trim(),
      });

      setSelectedFile(null);
      setTitulo('');
      setOcrText('');
      setNotice(
        `Documento guardado e indexado en el expediente de ${selectedPatient.apellidos}, ${selectedPatient.nombres}. Ya puedes buscarlo por cualquier palabra.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el documento.');
    } finally {
      setSavingDoc(false);
    }
  }

  async function handleDeleteDoc(docId: number) {
    setError(null);
    try {
      await apiClient.deleteDocument(docId);
      setSearchResults((prev) => prev.filter((d) => d.id !== docId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el documento.');
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
      {/* Header */}
      <header>
        <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
          Escáner OCR y archivo digital
        </h2>
      </header>

      {/* Tabs */}
      <div className="flex gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
        <button
          type="button"
          onClick={() => setActiveTab('scan')}
          className={`inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold transition ${
            activeTab === 'scan'
              ? 'bg-emerald-700 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <ScanLine className="h-4 w-4" />
          <span>Digitalizar y extraer texto (OCR)</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('search')}
          className={`inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold transition ${
            activeTab === 'search'
              ? 'bg-emerald-700 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <FileSearch className="h-4 w-4" />
          <span>Búsqueda global en documentos (FTS5)</span>
        </button>
      </div>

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

      {/* TAB 1: SCAN & OCR */}
      {activeTab === 'scan' && (
        <form onSubmit={(e) => void handleSaveDocument(e)} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left: Patient + File Picker + Preview */}
          <div className="space-y-5 lg:col-span-6">
            {/* Patient Picker + Fast Quick-Create for paper folder migration */}
            <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  1. Expediente del paciente
                </label>
                {!selectedPatient && (
                  <button
                    type="button"
                    onClick={() => setShowQuickPatient((prev) => !prev)}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    <span>{showQuickPatient ? 'Cancelar alta rápida' : '+ Paciente rápido'}</span>
                  </button>
                )}
              </div>

              {selectedPatient ? (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <UserCheck className="h-5 w-5 text-emerald-700" />
                    <div>
                      <p className="text-sm font-extrabold text-slate-900">
                        {selectedPatient.apellidos}, {selectedPatient.nombres}
                      </p>
                      <p className="text-xs text-slate-600">Expediente #{selectedPatient.id}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPatient(null);
                      onClearPresetPatient?.();
                    }}
                    className="min-h-[36px] rounded-xl border border-emerald-300 bg-white px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                  >
                    Cambiar
                  </button>
                </div>
              ) : showQuickPatient ? (
                <div className="space-y-2.5 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3.5">
                  <p className="text-xs font-bold text-emerald-900">
                    Alta rápida de expediente antiguo (completa el resto cuando regrese el paciente)
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      value={quickApellidos}
                      onChange={(e) => setQuickApellidos(e.target.value)}
                      placeholder="Apellidos *"
                      className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    />
                    <input
                      type="text"
                      value={quickNombres}
                      onChange={(e) => setQuickNombres(e.target.value)}
                      placeholder="Nombre(s) *"
                      className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    />
                  </div>
                  {quickDuplicates.length > 0 && (
                    <div className="space-y-1.5 rounded-xl border border-amber-400 bg-amber-50 p-2.5 text-xs">
                      <p className="font-extrabold text-amber-950">
                        ⚠️ Posible paciente ya registrado:
                      </p>
                      {quickDuplicates.map((dup) => (
                        <div
                          key={dup.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5"
                        >
                          <span className="font-bold text-slate-800">
                            {dup.apellidos}, {dup.nombres} (Exp. #{dup.id}
                            {dup.telefono ? ` • ${dup.telefono}` : ''})
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedPatient({
                                id: dup.id,
                                apellidos: dup.apellidos,
                                nombres: dup.nombres,
                                telefono: dup.telefono,
                              });
                              setShowQuickPatient(false);
                              setQuickDuplicates([]);
                            }}
                            className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-extrabold text-white hover:bg-amber-700"
                          >
                            Usar este expediente
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="tel"
                      value={quickTelefono}
                      onChange={(e) => setQuickTelefono(e.target.value)}
                      placeholder="Teléfono / WhatsApp (opcional)"
                      className="min-h-[42px] flex-1 rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    />
                    <button
                      type="button"
                      disabled={creatingQuickPatient}
                      onClick={() => void handleQuickCreatePatient()}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      <UserPlus className="h-4 w-4" />
                      <span>{creatingQuickPatient ? 'Creando...' : 'Crear y seleccionar'}</span>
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
                      placeholder="Buscar paciente por apellido o nombre..."
                      className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white pl-10 pr-4 text-sm focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                  {patientResults.length > 0 && (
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
                          className="flex w-full items-center justify-between rounded-xl bg-white px-3 py-2 text-left text-xs hover:bg-emerald-50"
                        >
                          <span className="font-bold text-slate-900">
                            {p.apellidos}, <span className="font-medium">{p.nombres}</span>
                          </span>
                          <span className="text-slate-500">#{p.id}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* File Upload, Drag-and-Drop & QR Phone Upload */}
            <section
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) void loadPickedFile(dropped);
              }}
              className={`space-y-4 rounded-3xl border-2 bg-white p-5 shadow-sm transition ${
                dragOver ? 'border-emerald-500 bg-emerald-50/40' : 'border-slate-200'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  2. Imagen escaneada o PDF
                </span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => void handleFileChange(e)}
                  className="hidden"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setQrModalOpen(true)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                    title="Escanea un código QR desde tu celular en el mismo Wi-Fi para enviar la foto directo aquí"
                  >
                    <QrCode className="h-4 w-4" />
                    <span>Foto desde el celular</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-bold text-white hover:bg-emerald-800"
                  >
                    <Upload className="h-4 w-4" />
                    <span>{selectedFile ? 'Cambiar archivo' : 'Seleccionar archivo'}</span>
                  </button>
                </div>
              </div>

              {selectedFile ? (
                <div className="space-y-3">
                  <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-100">
                    {selectedFile.mime.startsWith('image/') ? (
                      <img
                        src={selectedFile.dataUrl}
                        alt={selectedFile.name}
                        className="max-h-72 w-full object-contain"
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center gap-2 p-8 text-slate-600">
                        <FileText className="h-10 w-10 text-emerald-700" />
                        <p className="text-sm font-bold">{selectedFile.name}</p>
                        <p className="text-xs text-slate-500">Documento PDF listo para archivar</p>
                      </div>
                    )}
                  </div>

                  {selectedFile.mime.startsWith('image/') ? (
                    <button
                      type="button"
                      disabled={runningOcr}
                      onClick={() => void handleRunOcr()}
                      className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 text-sm font-extrabold text-emerald-900 hover:bg-emerald-100 disabled:opacity-60"
                    >
                      {runningOcr ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>
                            {ocrStatusLabel} ({ocrProgress}%)
                          </span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="h-4 w-4" />
                          <span>Extraer texto automáticamente (OCR Español)</span>
                        </>
                      )}
                    </button>
                  ) : (
                    <div className="rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs leading-relaxed text-sky-900">
                      <p className="font-bold">Archivo PDF listo para guardar en el expediente</p>
                      <p className="mt-0.5 text-sky-800">
                        Los archivos PDF se archivan directamente en el expediente. Agrega palabras
                        clave o una nota a la derecha para indexarlo en el buscador (el
                        reconocimiento automático OCR aplica a fotografías JPG/PNG).
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 p-10 text-center transition hover:border-emerald-400 hover:bg-emerald-50/40"
                >
                  <ImageIcon className="h-10 w-10 text-slate-400" />
                  <p className="text-sm font-bold text-slate-700">
                    Sube una foto o escaneo del expediente en papel
                  </p>
                  <p className="text-xs text-slate-500">Formatos soportados: JPG, PNG, WebP o PDF</p>
                </button>
              )}
            </section>
          </div>

          {/* Right: Metadata & Editable OCR Text */}
          <div className="lg:col-span-6">
            <section className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                3. Datos del documento y texto buscable
              </h3>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">
                    Tipo de documento
                  </label>
                  <select
                    value={docType}
                    onChange={(e) => setDocType(e.target.value as DocumentType)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                  >
                    <option value="expediente_antiguo">Expediente antiguo</option>
                    <option value="estudio">Estudio / laboratorio</option>
                    <option value="receta">Receta médica</option>
                    <option value="consentimiento">Consentimiento escaneado</option>
                    <option value="otro">Otro documento</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">
                    Fecha del documento
                  </label>
                  <input
                    type="date"
                    value={fechaDocumento}
                    onChange={(e) => setFechaDocumento(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">
                  Título descriptivo *
                </label>
                <input
                  type="text"
                  required
                  value={titulo}
                  onChange={(e) => setTitulo(e.target.value)}
                  placeholder="Ej. Expediente papel 2023 - Hoja 1, Química sanguínea..."
                  className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3.5 text-sm"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-600">
                    Texto extraído / notas indexadas (FTS5)
                  </label>
                  <VoiceDictationButton
                    onTranscript={(t) =>
                      setOcrText((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                    }
                  />
                </div>
                <textarea
                  rows={10}
                  value={ocrText}
                  onChange={(e) => setOcrText(e.target.value)}
                  placeholder={
                    selectedFile && !selectedFile.mime.startsWith('image/')
                      ? 'Agrega palabras clave o una breve nota sobre este PDF (diagnósticos, estudios, medicamentos) para encontrarlo al instante en el buscador...'
                      : 'El texto extraído por OCR aparecerá aquí. También puedes escribir o dictar palabras clave (diagnósticos, medicamentos, alergias) para encontrar este documento al instante.'
                  }
                  className="w-full rounded-2xl border border-slate-300 p-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={savingDoc || !selectedPatient || !selectedFile}
                className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-700 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-50"
              >
                <Save className="h-5 w-5" />
                <span>{savingDoc ? 'Guardando e indexando...' : 'Guardar e indexar en expediente'}</span>
              </button>
            </section>
          </div>
        </form>
      )}

      {/* TAB 2: GLOBAL FTS5 SEARCH */}
      {activeTab === 'search' && (
        <div className="space-y-4">
          <div className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="relative">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar dentro de TODOS los documentos y expedientes antiguos (ej. penicilina, glucosa, onicocriptosis, folio)..."
                className="min-h-[52px] w-full rounded-2xl border border-slate-300 bg-white pl-12 pr-4 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { key: 'all', label: 'Todos' },
                    { key: 'expediente_antiguo', label: 'Expedientes antiguos' },
                    { key: 'consentimiento', label: 'Consentimientos' },
                    { key: 'estudio', label: 'Estudios' },
                    { key: 'receta', label: 'Recetas' },
                    { key: 'otro', label: 'Otros' },
                  ] as { key: DocumentType | 'all'; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setSearchType(opt.key)}
                    className={`min-h-[36px] rounded-xl border px-3 text-xs font-bold transition ${
                      searchType === opt.key
                        ? 'border-emerald-700 bg-emerald-700 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {searchElapsedMs !== null && (
                <span className="text-xs font-semibold text-slate-400">
                  {searchResults.length} resultado(s) en {searchElapsedMs} ms
                </span>
              )}
            </div>
          </div>

          {searchingDocs ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center text-sm font-semibold text-slate-500">
              Buscando en el archivo digital...
            </div>
          ) : searchResults.length === 0 ? (
            <div className="rounded-3xl border-2 border-dashed border-slate-200 bg-white p-10 text-center">
              <FileSearch className="mx-auto h-10 w-10 text-slate-400" />
              <h3 className="mt-3 text-base font-extrabold text-slate-900">
                Sin coincidencias en el archivo
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                Digitaliza expedientes antiguos o prueba con otro término de búsqueda.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {searchResults.map((doc) => {
                const meta = DOC_TYPE_META[doc.tipo] ?? DOC_TYPE_META.otro;
                return (
                  <article
                    key={doc.id}
                    className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-extrabold text-slate-900">{doc.titulo}</h4>
                        <span className={`rounded-lg px-2 py-0.5 text-[11px] font-bold ${meta.badgeClass}`}>
                          {meta.label}
                        </span>
                        {doc.firmado_digitalmente === 1 && (
                          <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-900">
                            Firmado digitalmente
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-slate-600">
                        Paciente:{' '}
                        <button
                          type="button"
                          onClick={() => onOpenPatient(doc.patient_id)}
                          className="font-bold text-emerald-800 hover:underline"
                        >
                          {doc.patient_apellidos}, {doc.patient_nombres}
                        </button>{' '}
                        • Fecha: {doc.fecha_documento || doc.created_at}
                      </p>

                      {doc.snippet && (
                        <p className="rounded-xl bg-amber-50/70 px-3 py-2 text-xs text-slate-700">
                          {doc.snippet}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setViewingDoc(doc)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800"
                      >
                        <Eye className="h-4 w-4" />
                        <span>Ver archivo</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenPatient(doc.patient_id)}
                        className="inline-flex min-h-[40px] items-center rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
                        title="Ir al expediente"
                      >
                        <FolderOpen className="h-4 w-4" />
                      </button>

                      {currentUser.role === 'podologa' && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteDoc(doc.id)}
                          className="inline-flex min-h-[40px] items-center rounded-xl border border-red-200 bg-white px-2.5 text-red-700 hover:bg-red-50"
                          title="Eliminar documento"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Document Viewer Modal */}
      {viewingDoc && (
        <PdfViewerModal documentRecord={viewingDoc} onClose={() => setViewingDoc(null)} />
      )}

      {/* Local Wi-Fi QR Phone Upload Bridge for OCR */}
      <MobileQrUploadModal
        open={qrModalOpen}
        target="ocr"
        allowRegenerate={currentUser.role === 'podologa'}
        patientName={
          selectedPatient
            ? `${selectedPatient.apellidos}, ${selectedPatient.nombres}`
            : 'Escáner OCR'
        }
        onOcrFileReceived={(received) => {
          setSelectedFile({
            name: received.name,
            mime: received.mime,
            dataUrl: received.dataUrl,
          });
          if (!titulo.trim()) {
            setTitulo(
              selectedPatient
                ? `Expediente antiguo - ${selectedPatient.apellidos}`
                : received.name.replace(/\.[^.]+$/, '')
            );
          }
          setNotice('Foto recibida desde el celular. Ahora puedes ejecutar el OCR o guardar.');
        }}
        onClose={() => setQrModalOpen(false)}
      />
    </div>
  );
}
