import { Download, FileCheck2, Printer, ShieldAlert, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import type { Patient, PatientDocument, User } from '../types';
import { SignaturePad } from './SignaturePad';
import { VoiceDictationButton } from './VoiceDictationButton';

const DEFAULT_CONSENT_PROCEDURES = [
  'Atención podológica integral (quiropodia)',
  'Tratamiento de onicocriptosis (uña encarnada / espiculotomía)',
  'Atención podológica especializada de pie diabético',
  'Tratamiento podológico de onicomicosis y fresado ungueal',
  'Tratamiento de helomas, hiperkeratosis o verruga plantar',
];

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

interface ConsentModalProps {
  patient: Patient;
  currentUser: User;
  onCreated: (doc: PatientDocument) => void;
  onCancel: () => void;
}

export function ConsentModal({
  patient,
  currentUser,
  onCreated,
  onCancel,
}: ConsentModalProps) {
  const isMinorPatient = patient.edad !== null && patient.edad < 18;
  const [fechaDocumento, setFechaDocumento] = useState(getLocalTodayIso());
  const [procedimiento, setProcedimiento] = useState(DEFAULT_CONSENT_PROCEDURES[0]);
  const [riesgosExplicados, setRiesgosExplicados] = useState(
    'Posible sensibilidad o molestia temporal en la zona tratada, sangrado mínimo en procedimientos ungueales, y necesidad de cumplir las medidas de higiene, curación y calzado indicadas.'
  );
  const [autorizaFotos, setAutorizaFotos] = useState(false);
  const [autorizaPublicidad, setAutorizaPublicidad] = useState(false);
  const [firmanteTipo, setFirmanteTipo] = useState<'paciente' | 'responsable'>(
    isMinorPatient ? 'responsable' : 'paciente'
  );
  const [firmanteNombre, setFirmanteNombre] = useState(
    isMinorPatient ? (patient.responsable_nombre || '') : `${patient.nombres} ${patient.apellidos}`
  );
  const [firmanteParentesco, setFirmanteParentesco] = useState(
    isMinorPatient
      ? (patient.responsable_parentesco || 'Padre / Madre / Tutor')
      : (patient.responsable_parentesco ?? '')
  );
  const [notasAdicionales, setNotasAdicionales] = useState('');
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  const isDirty = Boolean(signatureDataUrl) || Boolean(notasAdicionales.trim());

  function requestClose() {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
    } else {
      onCancel();
    }
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmDiscardOpen) setConfirmDiscardOpen(false);
        else requestClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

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

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (!procedimiento.trim()) {
      setError('Indica el procedimiento o atención podológica que se autoriza.');
      return;
    }
    if (!firmanteNombre.trim()) {
      setError('Escribe el nombre completo de quien firma el consentimiento.');
      return;
    }
    if (!signatureDataUrl) {
      setError('La firma digital es obligatoria antes de generar el PDF.');
      return;
    }

    setSaving(true);
    try {
      const { document } = await apiClient.createSignedConsent(patient.id, {
        fecha_documento: fechaDocumento,
        procedimiento: procedimiento.trim(),
        riesgos_explicados: riesgosExplicados.trim(),
        autoriza_fotos: autorizaFotos,
        autoriza_publicidad: autorizaFotos && autorizaPublicidad,
        firmante_tipo: firmanteTipo,
        firmante_nombre: firmanteNombre.trim(),
        firmante_parentesco: firmanteTipo === 'responsable' ? firmanteParentesco.trim() : undefined,
        profesional_nombre: currentUser.nombre_completo,
        notas_adicionales: notasAdicionales.trim() || undefined,
        signatureDataUrl,
      });
      onCreated(document);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo generar el PDF de consentimiento.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div className="relative flex max-h-[94vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
              <FileCheck2 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">
                Consentimiento informado firmado en PDF
              </h2>
              <p className="text-xs font-medium text-slate-500">
                {patient.apellidos}, {patient.nombres} (Expediente #{patient.id})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={requestClose}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form id="consent-modal-form" onSubmit={(e) => void handleSubmit(e)} className="flex-1 space-y-5 overflow-y-auto p-6">
          {(patient.tiene_diabetes === 1 ||
            patient.toma_anticoagulantes === 1 ||
            patient.tiene_leucemia === 1 ||
            patient.fuera_de_competencia === 1 ||
            patient.alergias_medicamentos) && (
            <div className="flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <p>
                Las alertas clínicas del expediente (diabetes, alergias o advertencias) se incluirán
                automáticamente en el documento PDF firmado.
              </p>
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

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
                Fecha
              </label>
              <input
                type="date"
                value={fechaDocumento}
                onChange={(e) => setFechaDocumento(e.target.value)}
                required
                className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
                Procedimiento / atención autorizada
              </label>
              <input
                type="text"
                value={procedimiento}
                onChange={(e) => setProcedimiento(e.target.value)}
                required
                className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {DEFAULT_CONSENT_PROCEDURES.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setProcedimiento(preset)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-emerald-50 hover:text-emerald-800"
              >
                {preset}
              </button>
            ))}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Riesgos, alcances y cuidados explicados
              </label>
              <VoiceDictationButton
                size="sm"
                onTranscript={(t) =>
                  setRiesgosExplicados((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                }
              />
            </div>
            <textarea
              rows={3}
              value={riesgosExplicados}
              onChange={(e) => setRiesgosExplicados(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          {/* A. Mandatory Conditions & Treatment Authorization (NO checkbox) */}
          <div className="space-y-1.5 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 text-xs leading-relaxed text-slate-800">
            <p className="font-extrabold uppercase tracking-wider text-emerald-900">
              1. Conocimiento de condiciones clínicas y autorización del tratamiento (obligatorio al firmar)
            </p>
            <p>
              Confirmo haber recibido explicación clara sobre mi valoración podológica, el
              procedimiento autorizado, posibles riesgos y cuidados posteriores. Declaro no haber
              omitido padecimientos crónicos, alergias ni medicamentos y autorizo la atención
              clínica y las medidas necesarias para mi seguridad y mejoría.
            </p>
          </div>

          {/* B. Separate Optional Photo Permission (WITH checkbox) */}
          <div className="space-y-2">
            <label className="flex min-h-[48px] cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 transition hover:border-emerald-300">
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
              <span className="text-xs leading-relaxed text-slate-700">
                <strong className="block text-sm text-slate-900">
                  2. Permiso opcional de fotografías clínicas en expediente (Antes y Después)
                </strong>
                Autorizo la toma de fotografías clínicas únicamente de la zona tratada para control
                evolutivo en mi expediente clínico. (Puedes dejarlo sin marcar si no deseas
                autorizar fotos).
              </span>
            </label>

            <label
              className={`flex min-h-[44px] items-start gap-3 rounded-2xl border border-slate-200 px-4 py-3 transition ${
                autorizaFotos
                  ? 'cursor-pointer bg-slate-50 hover:border-emerald-300'
                  : 'cursor-not-allowed bg-slate-100/70 opacity-70'
              }`}
            >
              <input
                type="checkbox"
                disabled={!autorizaFotos}
                checked={autorizaFotos && autorizaPublicidad}
                onChange={(e) => setAutorizaPublicidad(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 disabled:opacity-50"
              />
              <span className="text-xs leading-relaxed text-slate-700">
                <strong className="block text-xs text-slate-900">
                  Permiso adicional (opcional): fines informativos / educativos sin revelar identidad
                </strong>
                Autorizo de forma separada el uso discreto y anónimo de las fotografías con fines
                educativos o de difusión de servicios.
              </span>
            </label>
          </div>

          {/* Signer Selector */}
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
            {isMinorPatient && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
                <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  Paciente menor de 18 años ({patient.edad} años) · Requiere firma de padre, madre
                  o tutor responsable.
                </span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                ¿Quién firma?
              </span>
              <button
                type="button"
                onClick={() => handleSignerTypeChange('paciente')}
                className={`min-h-[38px] rounded-xl px-3.5 text-xs font-bold ${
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
                className={`min-h-[38px] rounded-xl px-3.5 text-xs font-bold ${
                  firmanteTipo === 'responsable'
                    ? 'bg-emerald-700 text-white'
                    : 'border border-slate-300 bg-white text-slate-700'
                }`}
              >
                Familiar / Responsable
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">
                  Nombre completo de quien firma
                </label>
                <input
                  type="text"
                  value={firmanteNombre}
                  onChange={(e) => setFirmanteNombre(e.target.value)}
                  required
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
              {firmanteTipo === 'responsable' && (
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">Parentesco</label>
                  <input
                    type="text"
                    value={firmanteParentesco}
                    onChange={(e) => setFirmanteParentesco(e.target.value)}
                    placeholder="Ej. Hijo(a), Esposo(a), Tutor"
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
              Observaciones adicionales (opcional)
            </label>
            <input
              type="text"
              value={notasAdicionales}
              onChange={(e) => setNotasAdicionales(e.target.value)}
              placeholder="Ej. Paciente acompañado por familiar, comprende cuidados post-procedimiento..."
              className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          {/* Signature Pad */}
          <SignaturePad onChange={setSignatureDataUrl} />
        </form>

        {/* Sticky Pinned Actions Footer */}
        <div className="flex shrink-0 justify-end gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <button
            type="button"
            disabled={saving}
            onClick={requestClose}
            className="min-h-[46px] rounded-2xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-100"
          >
            Cancelar
          </button>
          <button
            type="submit"
            form="consent-modal-form"
            disabled={saving}
            className="inline-flex min-h-[46px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-bold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
          >
            <FileCheck2 className="h-4 w-4" />
            <span>{saving ? 'Generando PDF...' : 'Generar y guardar PDF firmado'}</span>
          </button>
        </div>

        {/* Unsaved-changes guard */}
        {confirmDiscardOpen && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
            <div className="w-full max-w-sm rounded-2xl border border-amber-300 bg-white p-5 shadow-2xl">
              <div className="flex items-center gap-2 text-amber-700">
                <ShieldAlert className="h-6 w-6 shrink-0" />
                <h3 className="text-base font-extrabold text-slate-900">
                  ¿Cerrar sin guardar la firma?
                </h3>
              </div>
              <p className="mt-2 text-xs text-slate-600">
                Ya hay una firma u observaciones capturadas. Si sales ahora se perderán.
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDiscardOpen(false)}
                  className="min-h-[40px] rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white"
                >
                  Seguir editando
                </button>
                <button
                  type="button"
                  onClick={onCancel}
                  className="min-h-[40px] rounded-xl border border-red-200 bg-red-50 px-4 text-xs font-bold text-red-800"
                >
                  Descartar
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface PdfViewerModalProps {
  documentRecord: PatientDocument;
  onClose: () => void;
}

export function PdfViewerModal({ documentRecord, onClose }: PdfViewerModalProps) {
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState<string>('application/pdf');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    setLoading(true);
    setError(null);

    apiClient
      .fetchDocumentBlob(documentRecord.id)
      .then((blob) => {
        if (!active) {
          return;
        }
        setMimeType(blob.type || 'application/pdf');
        createdUrl = URL.createObjectURL(blob);
        setFileUrl(createdUrl);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'No se pudo cargar el documento.');
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [documentRecord.id]);

  const isImage = mimeType.startsWith('image/');

  function handleDownload() {
    if (!fileUrl) {
      return;
    }
    const a = document.createElement('a');
    a.href = fileUrl;
    const ext = mimeType === 'image/png' ? '.png' : mimeType === 'image/jpeg' ? '.jpg' : mimeType === 'image/webp' ? '.webp' : '.pdf';
    const safeName = documentRecord.titulo.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ _-]/g, '').trim();
    a.download = `${safeName || `documento-${documentRecord.id}`}${ext}`;
    a.click();
  }

  function handlePrint() {
    if (isImage) {
      window.print();
      return;
    }
    iframeRef.current?.contentWindow?.focus();
    iframeRef.current?.contentWindow?.print();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
          <div className="min-w-0">
            <h3 className="truncate text-base font-extrabold text-slate-900">
              {documentRecord.titulo}
            </h3>
            <p className="text-xs text-slate-500">
              Fecha: {documentRecord.fecha_documento || documentRecord.created_at}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {fileUrl && (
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
                  <span>Descargar</span>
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

        <div className="flex-1 overflow-auto bg-slate-100">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm font-semibold text-slate-500">
              Cargando vista previa del archivo...
            </div>
          ) : error ? (
            <div className="p-6 text-center text-sm font-semibold text-red-700">{error}</div>
          ) : fileUrl ? (
            isImage ? (
              <div className="flex h-full flex-col items-center justify-center gap-4 p-4">
                <img
                  src={fileUrl}
                  alt={documentRecord.titulo}
                  className="max-h-[70vh] w-auto rounded-xl object-contain shadow-lg"
                />
                {documentRecord.ocr_text && (
                  <div className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-700">
                    <p className="mb-1 font-bold uppercase text-slate-400">Texto OCR indexado</p>
                    <p className="whitespace-pre-wrap">{documentRecord.ocr_text}</p>
                  </div>
                )}
              </div>
            ) : (
              <iframe
                ref={iframeRef}
                src={fileUrl}
                title={documentRecord.titulo}
                className="h-full w-full border-0"
              />
            )
          ) : null}
        </div>
      </div>
    </div>
  );
}
