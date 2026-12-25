import { Check, Download, Eye, FileText, Image as ImageIcon, Loader2, ShieldCheck, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiClient, ApiError } from '../api/client';
import type { EvolutionPhotoItem, PatientEvolution } from '../types';
import { toast } from './ToastProvider';

interface EvolutionPdfModalProps {
  patientId: number;
  patientName: string;
  evolution: PatientEvolution;
  onClose: () => void;
  onPreviewPdf: (blobUrl: string, title: string, filename: string) => void;
}

function formatDateShort(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso;
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

export function EvolutionPdfModal({
  patientId,
  patientName,
  evolution,
  onClose,
  onPreviewPdf,
}: EvolutionPdfModalProps) {
  const isHistoricalRec = Boolean(
    evolution.latest_recommendations && !evolution.latest_recommendations.is_from_latest_visit
  );
  const [includeMetrics, setIncludeMetrics] = useState(true);
  const [includeFootMap, setIncludeFootMap] = useState(evolution.foot_map.findings.length > 0);
  const [includeTreatments, setIncludeTreatments] = useState(evolution.treatments.length > 0);
  const [includeRecommendations, setIncludeRecommendations] = useState(
    Boolean(evolution.latest_recommendations?.is_from_latest_visit)
  );
  const [confirmHistoricalRecs, setConfirmHistoricalRecs] = useState(false);
  const [customNote, setCustomNote] = useState('');
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<number[]>(() => {
    // Pre-select up to 2 milestone photos (first & latest) when available
    const picks: number[] = [];
    if (evolution.photos.highlights.first) picks.push(evolution.photos.highlights.first.id);
    if (
      evolution.photos.highlights.latest &&
      !picks.includes(evolution.photos.highlights.latest.id)
    ) {
      picks.push(evolution.photos.highlights.latest.id);
    }
    return picks;
  });
  const [thumbUrls, setThumbUrls] = useState<Record<number, string>>({});
  const [generatingMode, setGeneratingMode] = useState<'preview' | 'download' | null>(null);
  const [missingPhotoWarning, setMissingPhotoWarning] = useState<{
    mode: 'preview' | 'download';
    message: string;
    missingIds: number[];
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const created: string[] = [];

    async function loadThumbs() {
      const next: Record<number, string> = {};
      for (const photo of evolution.photos.items) {
        try {
          const blob = await apiClient.fetchVisitPhotoBlob(photo.id);
          if (cancelled) return;
          const url = URL.createObjectURL(blob);
          created.push(url);
          next[photo.id] = url;
        } catch {
          // ignore unreadable photo
        }
      }
      if (!cancelled) {
        setThumbUrls(next);
      }
    }

    if (evolution.photos.items.length > 0) {
      void loadThumbs();
    }

    return () => {
      cancelled = true;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [evolution.photos.items]);

  function togglePhoto(photoId: number) {
    setSelectedPhotoIds((prev) =>
      prev.includes(photoId) ? prev.filter((id) => id !== photoId) : [...prev, photoId]
    );
  }

  async function handleGenerate(mode: 'preview' | 'download', allowMissingPhotos = false) {
    if (includeRecommendations && isHistoricalRec && !confirmHistoricalRecs) {
      toast.error(
        'Confirma que las indicaciones de la consulta anterior siguen vigentes antes de incluirlas.'
      );
      return;
    }
    setGeneratingMode(mode);
    setMissingPhotoWarning(null);
    try {
      const blob = await apiClient.fetchEvolutionPdfBlob(patientId, {
        photo_ids: selectedPhotoIds,
        include_metrics: includeMetrics,
        include_foot_map: includeFootMap,
        include_treatments: includeTreatments,
        include_recommendations: includeRecommendations,
        confirm_historical_recommendations: isHistoricalRec ? confirmHistoricalRecs : undefined,
        allow_missing_photos: allowMissingPhotos ? true : undefined,
        custom_note: customNote.trim() || undefined,
      });

      const url = URL.createObjectURL(blob);
      const safeName = patientName
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 36);
      const filename = `Mi-Evolucion-${patientId}-${safeName}.pdf`;

      if (mode === 'download') {
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        toast.success('Informe "Mi evolución podológica" descargado.');
        onClose();
      } else {
        onPreviewPdf(url, `Mi evolución podológica — ${patientName}`, filename);
        onClose();
      }
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        Array.isArray(err.data?.missing_photo_ids)
      ) {
        setMissingPhotoWarning({
          mode,
          message: err.message,
          missingIds: err.data.missing_photo_ids as number[],
        });
      } else {
        toast.error(
          err instanceof Error ? err.message : 'No se pudo generar el informe de evolución.'
        );
      }
    } finally {
      setGeneratingMode(null);
    }
  }

  const momentBadge = (m: EvolutionPhotoItem['momento']) =>
    m === 'antes' ? 'Antes' : m === 'despues' ? 'Después' : 'Seguimiento';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm modal-backdrop-enter"
      role="dialog"
      aria-modal="true"
      aria-label='Informe "Mi evolución podológica"'
    >
      <div className="modal-card-enter flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
              <FileText className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-extrabold text-slate-900">
                Informe &ldquo;Mi evolución podológica&rdquo; (PDF)
              </h3>
              <p className="text-xs text-slate-500">
                Paciente: {patientName} · Selecciona qué incluir para compartir por WhatsApp o imprimir
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Privacy assurance banner */}
          <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-900">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
            <p>
              <strong>Privacidad clínica garantizada:</strong> Este informe nunca incluye notas
              internas de evolución, saldos/cobros, borradores sin firma ni consultas anuladas.
            </p>
          </div>

          {/* Section toggles */}
          <div>
            <p className="mb-2.5 text-xs font-extrabold uppercase tracking-wider text-slate-500">
              Secciones del informe
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {[
                {
                  checked: includeMetrics,
                  onChange: setIncludeMetrics,
                  label: 'Indicadores clínicos',
                  desc: 'Tabla Primera / Anterior / Actual',
                },
                {
                  checked: includeFootMap,
                  onChange: setIncludeFootMap,
                  label: 'Mapa podal evolutivo',
                  desc: `${evolution.foot_map.counts.total} hallazgo(s) registrado(s)`,
                },
                {
                  checked: includeTreatments,
                  onChange: setIncludeTreatments,
                  label: 'Tratamientos realizados',
                  desc: `${evolution.treatments.length} procedimiento(s)`,
                },
                {
                  checked: includeRecommendations,
                  onChange: (val: boolean) => {
                    setIncludeRecommendations(val);
                    if (!val) setConfirmHistoricalRecs(false);
                  },
                  label: 'Recomendaciones en casa',
                  desc: evolution.latest_recommendations
                    ? evolution.latest_recommendations.is_from_latest_visit
                      ? `Última consulta (${formatDateShort(evolution.latest_recommendations.date)})`
                      : `Consulta anterior (${formatDateShort(evolution.latest_recommendations.date)}) — requiere confirmación`
                    : 'Sin indicaciones registradas',
                },
              ].map((item) => (
                <label
                  key={item.label}
                  className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-3.5 transition ${
                    item.checked
                      ? 'border-emerald-300 bg-emerald-50/50'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={item.checked}
                    onChange={(e) => item.onChange(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <div>
                    <p className="text-sm font-bold text-slate-900">{item.label}</p>
                    <p className="text-xs text-slate-500">{item.desc}</p>
                  </div>
                </label>
              ))}
            </div>

            {includeRecommendations && isHistoricalRec && evolution.latest_recommendations && (
              <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
                <input
                  type="checkbox"
                  checked={confirmHistoricalRecs}
                  onChange={(e) => setConfirmHistoricalRecs(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-700 focus:ring-amber-600"
                />
                <span>
                  <strong>Confirmar indicaciones anteriores:</strong> la última consulta no registró
                  recomendaciones nuevas. Confirmo que las indicaciones del{' '}
                  <strong>{formatDateShort(evolution.latest_recommendations.date)}</strong> siguen
                  vigentes y deseo incluirlas con su fecha original en el PDF.
                </span>
              </label>
            )}
          </div>

          {/* Curated photo selector */}
          <div>
            <div className="mb-2.5 flex items-center justify-between">
              <p className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                Fotografías seleccionadas ({selectedPhotoIds.length} de {evolution.photos.items.length})
              </p>
              {evolution.photos.items.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedPhotoIds(
                      selectedPhotoIds.length === evolution.photos.items.length
                        ? []
                        : evolution.photos.items.map((p) => p.id)
                    )
                  }
                  className="text-xs font-bold text-emerald-700 hover:underline"
                >
                  {selectedPhotoIds.length === evolution.photos.items.length
                    ? 'Quitar todas'
                    : 'Seleccionar todas'}
                </button>
              )}
            </div>

            {evolution.photos.items.length === 0 ? (
              <div className="flex items-center gap-2 rounded-2xl border border-dashed border-slate-200 px-4 py-4 text-xs text-slate-500">
                <ImageIcon className="h-4 w-4 text-slate-400" />
                <span>No hay fotografías clínicas en consultas completadas todavía.</span>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {evolution.photos.items.map((photo) => {
                  const selected = selectedPhotoIds.includes(photo.id);
                  return (
                    <button
                      key={photo.id}
                      type="button"
                      onClick={() => togglePhoto(photo.id)}
                      className={`group relative overflow-hidden rounded-2xl border-2 text-left transition ${
                        selected
                          ? 'border-emerald-600 ring-2 ring-emerald-500/20'
                          : 'border-slate-200 opacity-75 hover:opacity-100'
                      }`}
                    >
                      <div className="aspect-[4/3] w-full bg-slate-100">
                        {thumbUrls[photo.id] ? (
                          <img
                            src={thumbUrls[photo.id]}
                            alt={`${momentBadge(photo.momento)} ${photo.fecha}`}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center text-slate-400">
                            <ImageIcon className="h-5 w-5" />
                          </div>
                        )}
                      </div>
                      <div className="bg-white px-2.5 py-2">
                        <p className="text-[11px] font-extrabold text-slate-800">
                          {momentBadge(photo.momento)} · {formatDateShort(photo.fecha)}
                        </p>
                        {photo.nota && (
                          <p className="truncate text-[10px] text-slate-500">{photo.nota}</p>
                        )}
                      </div>
                      {selected && (
                        <span className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-white shadow">
                          <Check className="h-3.5 w-3.5" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {missingPhotoWarning && (
            <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950">
              <p className="font-bold">{missingPhotoWarning.message}</p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={generatingMode !== null}
                  onClick={() => void handleGenerate(missingPhotoWarning.mode, true)}
                  className="rounded-xl bg-amber-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-amber-800 disabled:opacity-60"
                >
                  Continuar sin las {missingPhotoWarning.missingIds.length} foto(s) faltante(s)
                </button>
                <button
                  type="button"
                  onClick={() => setMissingPhotoWarning(null)}
                  className="rounded-xl border border-amber-300 bg-white px-3 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {/* Optional patient-friendly note */}
          <div>
            <label
              htmlFor="evolution-custom-note"
              className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-slate-500"
            >
              Mensaje personalizado para el paciente (opcional)
            </label>
            <textarea
              id="evolution-custom-note"
              rows={3}
              value={customNote}
              onChange={(e) => setCustomNote(e.target.value)}
              placeholder="Ej. Excelente avance en la cicatrización, continúa con tu crema hidratante y nos vemos en 30 días."
              className="w-full rounded-2xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
            />
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <button
            type="button"
            disabled={generatingMode !== null}
            onClick={onClose}
            className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={generatingMode !== null}
            onClick={() => handleGenerate('preview')}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 text-sm font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60"
          >
            {generatingMode === 'preview' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Eye className="h-4 w-4" />
            )}
            Vista previa PDF
          </button>
          <button
            type="button"
            disabled={generatingMode !== null}
            onClick={() => handleGenerate('download')}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-emerald-700 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
          >
            {generatingMode === 'download' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            Descargar PDF
          </button>
        </div>
      </div>
    </div>
  );
}
