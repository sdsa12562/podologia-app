import { Camera, CheckCircle2, Columns2, Download, Maximize2, Plus, QrCode, Save, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import type { PhotoComparison, PhotoMoment, VisitPhoto } from '../types';
import { BeforeAfterCurtain } from './BeforeAfterCurtain';
import { MobileQrUploadModal } from './MobileQrUploadModal';

const MOMENT_META: Record<
  PhotoMoment,
  { label: string; badgeClass: string; buttonClass: string }
> = {
  antes: {
    label: 'Antes',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
    buttonClass: 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100',
  },
  despues: {
    label: 'Después',
    badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300',
    buttonClass: 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100',
  },
  seguimiento: {
    label: 'Seguimiento',
    badgeClass: 'bg-sky-100 text-sky-900 border-sky-300',
    buttonClass: 'border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100',
  },
};

function readFileAsOptimizedDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo de imagen.'));
    reader.onload = () => {
      const rawUrl = String(reader.result ?? '');
      if (file.size <= 1.5 * 1024 * 1024 && /^data:image\/(jpeg|png|webp);base64,/.test(rawUrl)) {
        resolve(rawUrl);
        return;
      }

      const img = new Image();
      img.onerror = () => reject(new Error('El archivo seleccionado no es una imagen válida.'));
      img.onload = () => {
        const maxDim = 1800;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.88));
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo cargar la imagen para la comparativa.'));
    img.src = src;
  });
}

async function buildSideBySideComparisonPng(params: {
  beforeUrl: string;
  afterUrl: string;
  title: string;
  note?: string;
}): Promise<string> {
  const [beforeImg, afterImg] = await Promise.all([
    loadImage(params.beforeUrl),
    loadImage(params.afterUrl),
  ]);

  const width = 1440;
  const headerH = 82;
  const footerH = params.note?.trim() ? 66 : 44;
  const photoAreaH = 660;
  const height = headerH + photoAreaH + footerH;
  const gap = 24;
  const padX = 28;
  const halfW = (width - padX * 2 - gap) / 2;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No se pudo inicializar el lienzo de comparativa.');
  }

  // Background
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, height);

  // Header bar
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, width, headerH);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 28px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText(params.title || 'Comparativa Antes vs. Después', padX, 46);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 16px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText('Cuidando Tus Pies · Podología Clínica', padX, 68);

  const drawPanel = (img: HTMLImageElement, x: number, label: string, pillBg: string, pillText: string) => {
    const y = headerH + 16;
    const h = photoAreaH - 32;

    // Frame
    ctx.fillStyle = '#020617';
    ctx.fillRect(x, y, halfW, h);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, halfW, h);

    // Contain-fit image
    const scale = Math.min((halfW - 16) / img.width, (h - 16) / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    const dx = x + (halfW - dw) / 2;
    const dy = y + (h - dh) / 2;
    ctx.drawImage(img, dx, dy, dw, dh);

    // Label pill
    ctx.fillStyle = pillBg;
    ctx.fillRect(x + 16, y + 16, 148, 40);
    ctx.fillStyle = pillText;
    ctx.font = 'bold 20px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.fillText(label, x + 32, y + 43);
  };

  drawPanel(beforeImg, padX, 'ANTES', '#fef3c7', '#92400e');
  drawPanel(afterImg, padX + halfW + gap, 'DESPUÉS', '#d1fae5', '#065f46');

  // Footer
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, height - footerH, width, footerH);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '600 18px system-ui, -apple-system, Segoe UI, sans-serif';
  const footerText = params.note?.trim()
    ? `Nota: ${params.note.trim()}`
    : `Generado el ${new Date().toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' })}`;
  ctx.fillText(footerText, padX, height - Math.round(footerH / 2) + 6);

  return canvas.toDataURL('image/png');
}

interface VisitPhotosPanelProps {
  visitId: number;
  photos: VisitPhoto[];
  comparisons?: PhotoComparison[];
  canDelete?: boolean;
  onPhotosChanged: (nextPhotos: VisitPhoto[]) => void;
  onComparisonsChanged?: (nextComparisons: PhotoComparison[]) => void;
}

export function VisitPhotosPanel({
  visitId,
  photos,
  comparisons = [],
  canDelete = true,
  onPhotosChanged,
  onComparisonsChanged,
}: VisitPhotosPanelProps) {
  const [blobUrls, setBlobUrls] = useState<Record<number, string>>({});
  const [comparisonUrls, setComparisonUrls] = useState<Record<number, string>>({});
  const [selectedMoment, setSelectedMoment] = useState<PhotoMoment>('antes');
  const [nota, setNota] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<VisitPhoto | null>(null);
  const [lightboxComparison, setLightboxComparison] = useState<PhotoComparison | null>(null);
  const [curtainPair, setCurtainPair] = useState<{
    beforeSrc: string;
    afterSrc: string;
    title: string;
    subtitle?: string;
    savedCompositeSrc?: string;
    onDownloadComposite?: () => void;
  } | null>(null);

  const [compareOpen, setCompareOpen] = useState(false);
  const [selectedBeforeId, setSelectedBeforeId] = useState<number | null>(null);
  const [selectedAfterId, setSelectedAfterId] = useState<number | null>(null);
  const [compTitle, setCompTitle] = useState('Comparativa Antes vs. Después');
  const [compNote, setCompNote] = useState('');
  const [savingComparison, setSavingComparison] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photosRef = useRef<VisitPhoto[]>(photos);
  photosRef.current = photos;
  const onPhotosChangedRef = useRef(onPhotosChanged);
  onPhotosChangedRef.current = onPhotosChanged;

  // Keep linked phone synced to this visit & moment and auto-receive photos without reopening QR modal
  useEffect(() => {
    void apiClient
      .setMobileActiveTarget({ target: 'visit', visitId, momento: selectedMoment })
      .catch(() => undefined);
  }, [visitId, selectedMoment]);

  useEffect(() => {
    if (qrModalOpen) return;
    let active = true;
    const timer = window.setInterval(() => {
      apiClient
        .pollMobileInbox('visit', visitId)
        .then((res) => {
          if (!active || res.visitPhotos.length === 0) return;
          const existingIds = new Set(photosRef.current.map((p) => p.id));
          const fresh = res.visitPhotos.filter((p) => !existingIds.has(p.id));
          for (const p of res.visitPhotos) {
            void apiClient.ackMobileInbox({ visitId, photoId: p.id }).catch(() => undefined);
          }
          if (fresh.length > 0) {
            onPhotosChangedRef.current([...photosRef.current, ...fresh]);
            setSuccessMsg(
              `${fresh.length} foto(s) recibida(s) automáticamente desde tu celular vinculado.`
            );
            window.setTimeout(() => setSuccessMsg(null), 5000);
          }
        })
        .catch(() => undefined);
    }, 2500);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [visitId, qrModalOpen]);

  // Fetch authenticated blobs for photos
  useEffect(() => {
    let active = true;
    const missing = photos.filter((p) => !blobUrls[p.id]);
    if (missing.length === 0) return;

    Promise.all(
      missing.map(async (photo) => {
        try {
          const blob = await apiClient.fetchVisitPhotoBlob(photo.id);
          return { id: photo.id, url: URL.createObjectURL(blob) };
        } catch {
          return null;
        }
      })
    ).then((results) => {
      if (!active) {
        for (const r of results) {
          if (r) URL.revokeObjectURL(r.url);
        }
        return;
      }
      setBlobUrls((prev) => {
        const next = { ...prev };
        for (const r of results) {
          if (r && !next[r.id]) next[r.id] = r.url;
        }
        return next;
      });
    });

    return () => {
      active = false;
    };
  }, [photos, blobUrls]);

  // Fetch authenticated blobs for saved comparisons
  useEffect(() => {
    let active = true;
    const missing = comparisons.filter((c) => !comparisonUrls[c.id]);
    if (missing.length === 0) return;

    Promise.all(
      missing.map(async (comp) => {
        try {
          const blob = await apiClient.fetchComparisonBlob(comp.id);
          return { id: comp.id, url: URL.createObjectURL(blob) };
        } catch {
          return null;
        }
      })
    ).then((results) => {
      if (!active) {
        for (const r of results) {
          if (r) URL.revokeObjectURL(r.url);
        }
        return;
      }
      setComparisonUrls((prev) => {
        const next = { ...prev };
        for (const r of results) {
          if (r && !next[r.id]) next[r.id] = r.url;
        }
        return next;
      });
    });

    return () => {
      active = false;
    };
  }, [comparisons, comparisonUrls]);

  // Cleanup object URLs on unmount
  const blobUrlsRef = useRef(blobUrls);
  blobUrlsRef.current = blobUrls;
  const comparisonUrlsRef = useRef(comparisonUrls);
  comparisonUrlsRef.current = comparisonUrls;
  useEffect(() => {
    return () => {
      for (const url of Object.values(blobUrlsRef.current)) {
        URL.revokeObjectURL(url);
      }
      for (const url of Object.values(comparisonUrlsRef.current)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  const antesPhotos = photos.filter((p) => p.momento === 'antes');
  const despuesPhotos = photos.filter((p) => p.momento === 'despues');
  const canCompare = antesPhotos.length > 0 && despuesPhotos.length > 0;

  function openCompareModal() {
    setSelectedBeforeId(antesPhotos[0]?.id ?? null);
    setSelectedAfterId(despuesPhotos[0]?.id ?? null);
    setCompTitle('Comparativa Antes vs. Después');
    setCompNote('');
    setError(null);
    setCompareOpen(true);
  }

  async function handleFilesSelected(event: React.ChangeEvent<HTMLInputElement>) {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    setUploading(true);
    setError(null);
    const uploaded: VisitPhoto[] = [];

    try {
      for (const file of Array.from(files)) {
        const dataUrl = await readFileAsOptimizedDataUrl(file);
        const created = await apiClient.uploadVisitPhoto(visitId, {
          momento: selectedMoment,
          dataUrl,
          nota: nota.trim() || undefined,
        });
        uploaded.push(created);
      }
      onPhotosChanged([...photos, ...uploaded]);
      setNota('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo subir la fotografía.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  async function handleDeletePhoto(photo: VisitPhoto) {
    setError(null);
    try {
      await apiClient.deleteVisitPhoto(photo.id);
      if (blobUrls[photo.id]) {
        URL.revokeObjectURL(blobUrls[photo.id]);
        setBlobUrls((prev) => {
          const next = { ...prev };
          delete next[photo.id];
          return next;
        });
      }
      if (lightboxPhoto?.id === photo.id) setLightboxPhoto(null);
      onPhotosChanged(photos.filter((p) => p.id !== photo.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la fotografía.');
    }
  }

  async function handleSaveComparison() {
    if (!selectedBeforeId || !selectedAfterId) {
      setError('Selecciona una foto de Antes y una foto de Después.');
      return;
    }
    const beforeUrl = blobUrls[selectedBeforeId];
    const afterUrl = blobUrls[selectedAfterId];
    if (!beforeUrl || !afterUrl) {
      setError('Espera un momento a que carguen las dos fotografías.');
      return;
    }

    setSavingComparison(true);
    setError(null);
    try {
      const dataUrl = await buildSideBySideComparisonPng({
        beforeUrl,
        afterUrl,
        title: compTitle.trim() || 'Comparativa Antes vs. Después',
        note: compNote.trim() || undefined,
      });

      const created = await apiClient.savePhotoComparison(visitId, {
        before_photo_id: selectedBeforeId,
        after_photo_id: selectedAfterId,
        titulo: compTitle.trim() || 'Comparativa Antes vs. Después',
        nota: compNote.trim() || undefined,
        dataUrl,
      });

      onComparisonsChanged?.([created, ...comparisons]);
      setCompareOpen(false);
      setSuccessMsg('Comparativa Antes vs. Después guardada permanentemente en el expediente.');
      window.setTimeout(() => setSuccessMsg(null), 5000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la comparativa.');
    } finally {
      setSavingComparison(false);
    }
  }

  async function handleDeleteComparison(comp: PhotoComparison) {
    setError(null);
    try {
      await apiClient.deletePhotoComparison(comp.id);
      if (comparisonUrls[comp.id]) {
        URL.revokeObjectURL(comparisonUrls[comp.id]);
        setComparisonUrls((prev) => {
          const next = { ...prev };
          delete next[comp.id];
          return next;
        });
      }
      if (lightboxComparison?.id === comp.id) setLightboxComparison(null);
      onComparisonsChanged?.(comparisons.filter((c) => c.id !== comp.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la comparativa.');
    }
  }

  function handleDownloadComparison(comp: PhotoComparison) {
    const url = comparisonUrls[comp.id];
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    const safeName =
      comp.titulo.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ _-]/g, '').trim() || `comparativa-${comp.id}`;
    a.download = `${safeName}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  return (
    <div className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <Camera className="h-4 w-4 text-emerald-700" />
          <span>Fotografías clínicas ({photos.length})</span>
        </h4>

        {canCompare && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const firstBefore = antesPhotos[0];
                const firstAfter = despuesPhotos[0];
                if (firstBefore && firstAfter && blobUrls[firstBefore.id] && blobUrls[firstAfter.id]) {
                  setCurtainPair({
                    beforeSrc: blobUrls[firstBefore.id],
                    afterSrc: blobUrls[firstAfter.id],
                    title: 'Comparativa interactiva Antes vs. Después',
                    subtitle: 'Arrastra la cortina para mostrar la evolución clínica al paciente',
                  });
                }
              }}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-800"
            >
              <SlidersHorizontal className="h-4 w-4" />
              <span>Cortina interactiva</span>
            </button>
            <button
              type="button"
              onClick={openCompareModal}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
            >
              <Columns2 className="h-4 w-4" />
              <span>Guardar PNG comparativa</span>
            </button>
          </div>
        )}
      </div>

      {/* Upload Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl border border-slate-200 bg-white p-1">
          {(['antes', 'despues', 'seguimiento'] as PhotoMoment[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setSelectedMoment(m)}
              className={`min-h-[34px] rounded-lg px-2.5 text-xs font-bold transition ${
                selectedMoment === m
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {MOMENT_META[m].label}
            </button>
          ))}
        </div>

        <input
          type="text"
          value={nota}
          onChange={(e) => setNota(e.target.value)}
          placeholder="Nota opcional (ej. Hallux derecho)"
          className="min-h-[40px] min-w-[180px] flex-1 rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-800 focus:border-emerald-600 focus:outline-none"
        />

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          onChange={(e) => void handleFilesSelected(e)}
          className="hidden"
        />

        <button
          type="button"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
        >
          <Plus className="h-4 w-4" />
          <span>
            {uploading ? 'Subiendo...' : `Agregar foto (${MOMENT_META[selectedMoment].label})`}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setQrModalOpen(true)}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3.5 text-xs font-bold text-emerald-800 shadow-sm hover:bg-emerald-50"
          title="Escanea un código QR desde tu celular en el mismo Wi-Fi para enviar la foto directo a esta consulta"
        >
          <QrCode className="h-4 w-4" />
          <span>Foto desde el celular</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
          {error}
        </div>
      )}

      {successMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Photo Grid */}
      {photos.length === 0 ? (
        <p className="text-xs text-slate-500">
          Aún no hay fotos en esta consulta. Sube fotos de <span className="font-semibold">Antes</span> y{' '}
          <span className="font-semibold">Después</span> para crear y guardar comparativas en el expediente.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {photos.map((photo) => {
            const meta = MOMENT_META[photo.momento];
            const src = blobUrls[photo.id];
            return (
              <div
                key={photo.id}
                className="group overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
              >
                <div className="relative aspect-[4/3] bg-slate-100">
                  {src ? (
                    <img
                      src={src}
                      alt={photo.nota || `Foto ${meta.label}`}
                      onClick={() => setLightboxPhoto(photo)}
                      className="h-full w-full cursor-pointer object-cover transition group-hover:scale-[1.02]"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-slate-400">
                      Cargando...
                    </div>
                  )}

                  <span
                    className={`absolute left-2 top-2 rounded-lg border px-2 py-0.5 text-[11px] font-bold shadow-sm ${meta.badgeClass}`}
                  >
                    {meta.label}
                  </span>

                  <div className="absolute right-2 top-2 flex gap-1">
                    {src && (
                      <button
                        type="button"
                        onClick={() => setLightboxPhoto(photo)}
                        title="Ampliar"
                        className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900/70 text-white hover:bg-slate-900"
                      >
                        <Maximize2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => void handleDeletePhoto(photo)}
                        title="Eliminar foto"
                        className="flex h-7 w-7 items-center justify-center rounded-lg bg-red-600/85 text-white hover:bg-red-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {photo.nota && (
                  <p className="truncate px-2.5 py-2 text-xs font-medium text-slate-700">
                    {photo.nota}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Saved Before/After Comparisons Gallery */}
      {comparisons.length > 0 && (
        <div className="space-y-2.5 border-t border-slate-200 pt-3">
          <h5 className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-emerald-800">
            <Columns2 className="h-3.5 w-3.5" />
            <span>Comparativas Antes / Después guardadas ({comparisons.length})</span>
          </h5>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {comparisons.map((comp) => {
              const src = comparisonUrls[comp.id];
              return (
                <div
                  key={comp.id}
                  className="overflow-hidden rounded-2xl border border-emerald-200 bg-white shadow-sm"
                >
                  <div className="relative aspect-[16/9] bg-slate-900">
                    {src ? (
                      <img
                        src={src}
                        alt={comp.titulo}
                        onClick={() => {
                          const bSrc = comp.before_photo_id ? blobUrls[comp.before_photo_id] : undefined;
                          const aSrc = comp.after_photo_id ? blobUrls[comp.after_photo_id] : undefined;
                          if (bSrc && aSrc) {
                            setCurtainPair({
                              beforeSrc: bSrc,
                              afterSrc: aSrc,
                              title: comp.titulo,
                              subtitle: comp.nota || undefined,
                              savedCompositeSrc: src,
                              onDownloadComposite: () => handleDownloadComparison(comp),
                            });
                          } else {
                            setLightboxComparison(comp);
                          }
                        }}
                        className="h-full w-full cursor-pointer object-contain"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-xs text-slate-400">
                        Cargando comparativa...
                      </div>
                    )}
                    <div className="absolute right-2 top-2 flex gap-1">
                      {src && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              const bSrc = comp.before_photo_id ? blobUrls[comp.before_photo_id] : undefined;
                              const aSrc = comp.after_photo_id ? blobUrls[comp.after_photo_id] : undefined;
                              if (bSrc && aSrc) {
                                setCurtainPair({
                                  beforeSrc: bSrc,
                                  afterSrc: aSrc,
                                  title: comp.titulo,
                                  subtitle: comp.nota || undefined,
                                  savedCompositeSrc: src,
                                  onDownloadComposite: () => handleDownloadComparison(comp),
                                });
                              } else {
                                setLightboxComparison(comp);
                              }
                            }}
                            title="Abrir en cortina interactiva / ampliar"
                            className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900/75 text-white hover:bg-slate-900"
                          >
                            <Maximize2 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownloadComparison(comp)}
                            title="Descargar PNG"
                            className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-700/90 text-white hover:bg-emerald-800"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteComparison(comp)}
                          title="Eliminar comparativa"
                          className="flex h-7 w-7 items-center justify-center rounded-lg bg-red-600/85 text-white hover:bg-red-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="px-3 py-2">
                    <p className="truncate text-xs font-bold text-slate-900">{comp.titulo}</p>
                    {comp.nota && (
                      <p className="mt-0.5 truncate text-[11px] text-slate-500">{comp.nota}</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Photo Lightbox Modal */}
      {lightboxPhoto && blobUrls[lightboxPhoto.id] && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxPhoto(null)}
        >
          <div
            className="relative max-h-[90vh] max-w-4xl overflow-hidden rounded-3xl bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-lg border px-2.5 py-0.5 text-xs font-bold ${
                    MOMENT_META[lightboxPhoto.momento].badgeClass
                  }`}
                >
                  {MOMENT_META[lightboxPhoto.momento].label}
                </span>
                <span className="text-sm font-semibold text-slate-800">
                  {lightboxPhoto.nota || 'Fotografía clínica'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLightboxPhoto(null)}
                className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex max-h-[78vh] items-center justify-center bg-slate-900 p-2">
              <img
                src={blobUrls[lightboxPhoto.id]}
                alt={lightboxPhoto.nota || 'Fotografía clínica'}
                className="max-h-[74vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* Saved Comparison Lightbox Modal */}
      {lightboxComparison && comparisonUrls[lightboxComparison.id] && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxComparison(null)}
        >
          <div
            className="relative max-h-[92vh] w-full max-w-5xl overflow-hidden rounded-3xl bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div>
                <p className="text-sm font-extrabold text-slate-900">{lightboxComparison.titulo}</p>
                {lightboxComparison.nota && (
                  <p className="text-xs text-slate-500">{lightboxComparison.nota}</p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadComparison(lightboxComparison)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800"
                >
                  <Download className="h-4 w-4" />
                  <span>Descargar PNG</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxComparison(null)}
                  className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <div className="flex max-h-[80vh] items-center justify-center bg-slate-950 p-3">
              <img
                src={comparisonUrls[lightboxComparison.id]}
                alt={lightboxComparison.titulo}
                className="max-h-[76vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* Side-by-Side Before vs. After Builder & Save Modal */}
      {compareOpen && canCompare && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => !savingComparison && setCompareOpen(false)}
        >
          <div
            className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="flex items-center gap-2 text-lg font-extrabold text-slate-900">
                  <Columns2 className="h-5 w-5 text-emerald-700" />
                  <span>Comparativa Antes vs. Después</span>
                </h3>
                <p className="text-xs text-slate-500">
                  Elige una foto de Antes y una de Después para generar y guardar la comparativa en
                  el expediente.
                </p>
              </div>
              <button
                type="button"
                disabled={savingComparison}
                onClick={() => setCompareOpen(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Title & Note */}
            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Título de la comparativa
                </label>
                <input
                  type="text"
                  value={compTitle}
                  onChange={(e) => setCompTitle(e.target.value)}
                  placeholder="Ej. Evolución Hallux Derecho"
                  className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Nota clínica (opcional)
                </label>
                <input
                  type="text"
                  value={compNote}
                  onChange={(e) => setCompNote(e.target.value)}
                  placeholder="Ej. Después de 1ra sesión de ortonixia"
                  className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
            </div>

            {/* Side-by-Side Live Preview */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {/* Before Column */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="inline-block rounded-lg border border-amber-300 bg-amber-100 px-3 py-1 text-xs font-extrabold uppercase text-amber-900">
                    Antes ({antesPhotos.length})
                  </span>
                </div>

                {selectedBeforeId && blobUrls[selectedBeforeId] && (
                  <div className="overflow-hidden rounded-2xl border-2 border-amber-400 bg-slate-900">
                    <img
                      src={blobUrls[selectedBeforeId]}
                      alt="Antes seleccionada"
                      className="h-[300px] w-full object-contain"
                    />
                  </div>
                )}

                {antesPhotos.length > 1 && (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {antesPhotos.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedBeforeId(p.id)}
                        className={`h-16 w-20 shrink-0 overflow-hidden rounded-xl border-2 ${
                          selectedBeforeId === p.id
                            ? 'border-amber-500 ring-2 ring-amber-300'
                            : 'border-slate-200 opacity-70 hover:opacity-100'
                        }`}
                      >
                        {blobUrls[p.id] && (
                          <img src={blobUrls[p.id]} alt="Antes" className="h-full w-full object-cover" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* After Column */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="inline-block rounded-lg border border-emerald-300 bg-emerald-100 px-3 py-1 text-xs font-extrabold uppercase text-emerald-900">
                    Después ({despuesPhotos.length})
                  </span>
                </div>

                {selectedAfterId && blobUrls[selectedAfterId] && (
                  <div className="overflow-hidden rounded-2xl border-2 border-emerald-500 bg-slate-900">
                    <img
                      src={blobUrls[selectedAfterId]}
                      alt="Después seleccionada"
                      className="h-[300px] w-full object-contain"
                    />
                  </div>
                )}

                {despuesPhotos.length > 1 && (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {despuesPhotos.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedAfterId(p.id)}
                        className={`h-16 w-20 shrink-0 overflow-hidden rounded-xl border-2 ${
                          selectedAfterId === p.id
                            ? 'border-emerald-600 ring-2 ring-emerald-300'
                            : 'border-slate-200 opacity-70 hover:opacity-100'
                        }`}
                      >
                        {blobUrls[p.id] && (
                          <img src={blobUrls[p.id]} alt="Después" className="h-full w-full object-cover" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 pt-4">
              <button
                type="button"
                disabled={savingComparison}
                onClick={() => setCompareOpen(false)}
                className="min-h-[46px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={savingComparison || !selectedBeforeId || !selectedAfterId}
                onClick={() => void handleSaveComparison()}
                className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-emerald-700 px-6 text-sm font-bold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
              >
                <Save className="h-4 w-4" />
                <span>{savingComparison ? 'Guardando comparativa...' : 'Guardar comparativa en expediente'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Interactive Draggable Curtain Before/After Lightbox */}
      {curtainPair && (
        <BeforeAfterCurtain
          beforeSrc={curtainPair.beforeSrc}
          afterSrc={curtainPair.afterSrc}
          title={curtainPair.title}
          subtitle={curtainPair.subtitle}
          savedCompositeSrc={curtainPair.savedCompositeSrc}
          onDownloadComposite={curtainPair.onDownloadComposite}
          onClose={() => setCurtainPair(null)}
        />
      )}

      {/* Local Wi-Fi QR Phone Upload Bridge */}
      <MobileQrUploadModal
        open={qrModalOpen}
        target="visit"
        visitId={visitId}
        momento={selectedMoment}
        onVisitPhotosReceived={(newPhotos) => {
          const existingIds = new Set(photos.map((p) => p.id));
          const uniqueNew = newPhotos.filter((p) => !existingIds.has(p.id));
          if (uniqueNew.length > 0) {
            onPhotosChanged([...photos, ...uniqueNew]);
          }
          setSuccessMsg(
            `${newPhotos.length} foto(s) recibida(s) desde el celular y guardada(s) en la consulta.`
          );
          window.setTimeout(() => setSuccessMsg(null), 5000);
        }}
        onClose={() => setQrModalOpen(false)}
      />
    </div>
  );
}
