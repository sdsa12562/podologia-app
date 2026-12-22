import { Camera, Columns2, Maximize2, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import type { PhotoMoment, VisitPhoto } from '../types';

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
      // Keep small images or PNGs under 1.5MB as-is; resize very large camera shots cleanly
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

interface VisitPhotosPanelProps {
  visitId: number;
  photos: VisitPhoto[];
  onPhotosChanged: (nextPhotos: VisitPhoto[]) => void;
}

export function VisitPhotosPanel({
  visitId,
  photos,
  onPhotosChanged,
}: VisitPhotosPanelProps) {
  const [blobUrls, setBlobUrls] = useState<Record<number, string>>({});
  const [selectedMoment, setSelectedMoment] = useState<PhotoMoment>('antes');
  const [nota, setNota] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<VisitPhoto | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Fetch authenticated blobs for any photos not yet cached in state
  useEffect(() => {
    let active = true;
    const missing = photos.filter((p) => !blobUrls[p.id]);
    if (missing.length === 0) {
      return;
    }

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
          if (r) {
            URL.revokeObjectURL(r.url);
          }
        }
        return;
      }
      setBlobUrls((prev) => {
        const next = { ...prev };
        for (const r of results) {
          if (r && !next[r.id]) {
            next[r.id] = r.url;
          }
        }
        return next;
      });
    });

    return () => {
      active = false;
    };
  }, [photos, blobUrls]);

  // Revoke object URLs on unmount
  const blobUrlsRef = useRef(blobUrls);
  blobUrlsRef.current = blobUrls;
  useEffect(() => {
    return () => {
      for (const url of Object.values(blobUrlsRef.current)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  async function handleFilesSelected(event: React.ChangeEvent<HTMLInputElement>) {
    const files = event.target.files;
    if (!files || files.length === 0) {
      return;
    }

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
      if (lightboxPhoto?.id === photo.id) {
        setLightboxPhoto(null);
      }
      onPhotosChanged(photos.filter((p) => p.id !== photo.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la fotografía.');
    }
  }

  const antesPhotos = photos.filter((p) => p.momento === 'antes');
  const despuesPhotos = photos.filter((p) => p.momento === 'despues');
  const canCompare = antesPhotos.length > 0 && despuesPhotos.length > 0;

  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <Camera className="h-4 w-4 text-emerald-700" />
          <span>Fotografías clínicas ({photos.length})</span>
        </h4>

        {canCompare && (
          <button
            type="button"
            onClick={() => setCompareOpen(true)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
          >
            <Columns2 className="h-4 w-4" />
            <span>Comparar Antes vs. Después</span>
          </button>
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
          <span>{uploading ? 'Subiendo...' : `Agregar foto (${MOMENT_META[selectedMoment].label})`}</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
          {error}
        </div>
      )}

      {/* Photo Grid */}
      {photos.length === 0 ? (
        <p className="text-xs text-slate-500">
          Aún no hay fotos en esta consulta. Sube fotos de <span className="font-semibold">Antes</span> y{' '}
          <span className="font-semibold">Después</span> para comparar resultados.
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
                    <button
                      type="button"
                      onClick={() => void handleDeletePhoto(photo)}
                      title="Eliminar foto"
                      className="flex h-7 w-7 items-center justify-center rounded-lg bg-red-600/85 text-white hover:bg-red-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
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

      {/* Lightbox Modal */}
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

      {/* Side-by-Side Before vs. After Modal */}
      {compareOpen && canCompare && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setCompareOpen(false)}
        >
          <div
            className="max-h-[90vh] w-full max-w-5xl overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="flex items-center gap-2 text-lg font-extrabold text-slate-900">
                <Columns2 className="h-5 w-5 text-emerald-700" />
                <span>Comparativa Antes vs. Después</span>
              </h3>
              <button
                type="button"
                onClick={() => setCompareOpen(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-3">
                <p className="inline-block rounded-lg border border-amber-300 bg-amber-100 px-3 py-1 text-xs font-extrabold uppercase text-amber-900">
                  Antes ({antesPhotos.length})
                </p>
                {antesPhotos.map((p) => (
                  <div key={p.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-900">
                    {blobUrls[p.id] && (
                      <img
                        src={blobUrls[p.id]}
                        alt={p.nota || 'Antes'}
                        className="max-h-[380px] w-full object-contain"
                      />
                    )}
                    {p.nota && (
                      <p className="bg-white px-3 py-2 text-xs font-medium text-slate-700">{p.nota}</p>
                    )}
                  </div>
                ))}
              </div>

              <div className="space-y-3">
                <p className="inline-block rounded-lg border border-emerald-300 bg-emerald-100 px-3 py-1 text-xs font-extrabold uppercase text-emerald-900">
                  Después ({despuesPhotos.length})
                </p>
                {despuesPhotos.map((p) => (
                  <div key={p.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-900">
                    {blobUrls[p.id] && (
                      <img
                        src={blobUrls[p.id]}
                        alt={p.nota || 'Después'}
                        className="max-h-[380px] w-full object-contain"
                      />
                    )}
                    {p.nota && (
                      <p className="bg-white px-3 py-2 text-xs font-medium text-slate-700">{p.nota}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
