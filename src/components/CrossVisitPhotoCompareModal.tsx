import { ArrowLeftRight, Columns2, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import type { VisitPhoto } from '../types';
import { BeforeAfterCurtain } from './BeforeAfterCurtain';

export interface CrossVisitPhotoItem {
  photo: VisitPhoto;
  visitId: number;
  visitFecha: string;
}

interface CrossVisitPhotoCompareModalProps {
  patientName: string;
  items: CrossVisitPhotoItem[];
  onClose: () => void;
}

export function CrossVisitPhotoCompareModal({
  patientName,
  items,
  onClose,
}: CrossVisitPhotoCompareModalProps) {
  // Default: oldest photo on the left ("Antes"), newest photo on the right ("Después")
  const [leftId, setLeftId] = useState<number>(items[items.length - 1]?.photo.id ?? items[0].photo.id);
  const [rightId, setRightId] = useState<number>(items[0].photo.id);
  const [leftUrl, setLeftUrl] = useState<string | null>(null);
  const [rightUrl, setRightUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [curtainOpen, setCurtainOpen] = useState(false);

  const leftItem = items.find((i) => i.photo.id === leftId) ?? items[0];
  const rightItem = items.find((i) => i.photo.id === rightId) ?? items[0];

  useEffect(() => {
    let active = true;
    const urlsToRevoke: string[] = [];
    setLoading(true);

    Promise.all([
      apiClient.fetchVisitPhotoBlob(leftItem.photo.id),
      apiClient.fetchVisitPhotoBlob(rightItem.photo.id),
    ])
      .then(([b1, b2]) => {
        if (!active) return;
        const u1 = URL.createObjectURL(b1);
        const u2 = URL.createObjectURL(b2);
        urlsToRevoke.push(u1, u2);
        setLeftUrl(u1);
        setRightUrl(u2);
      })
      .catch(() => {
        if (active) {
          setLeftUrl(null);
          setRightUrl(null);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      urlsToRevoke.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [leftItem.photo.id, rightItem.photo.id]);

  function formatOptionLabel(item: CrossVisitPhotoItem): string {
    const mom = item.photo.momento === 'antes' ? 'Antes' : 'Después';
    const nota = item.photo.nota ? ` · ${item.photo.nota}` : '';
    return `${item.visitFecha} · ${mom}${nota}`;
  }

  const leftLabel = `${leftItem.visitFecha} · ${leftItem.photo.momento === 'antes' ? 'Antes' : 'Después'}`;
  const rightLabel = `${rightItem.visitFecha} · ${rightItem.photo.momento === 'antes' ? 'Antes' : 'Después'}`;

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 backdrop-blur-sm sm:p-6"
        role="dialog"
        aria-modal="true"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
          {/* Header */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
                <Columns2 className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Comparativa entre visitas
                </h3>
                <p className="text-xs text-slate-500">{patientName}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {leftUrl && rightUrl && (
                <button
                  type="button"
                  onClick={() => setCurtainOpen(true)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-800"
                >
                  <SlidersHorizontal className="h-4 w-4" />
                  <span>Telón deslizable y zoom</span>
                </button>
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

          {/* Selectors */}
          <div className="grid shrink-0 grid-cols-1 items-end gap-3 border-b border-slate-200 bg-slate-50 px-6 py-3.5 sm:grid-cols-11">
            <div className="sm:col-span-5">
              <label className="mb-1 block text-[11px] font-extrabold uppercase tracking-wider text-amber-800">
                Foto izquierda
              </label>
              <select
                value={leftId}
                onChange={(e) => setLeftId(Number(e.target.value))}
                className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800 focus:border-emerald-600 focus:outline-none"
              >
                {items.map((item) => (
                  <option key={item.photo.id} value={item.photo.id}>
                    {formatOptionLabel(item)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-center sm:col-span-1">
              <button
                type="button"
                onClick={() => {
                  setLeftId(rightId);
                  setRightId(leftId);
                }}
                title="Intercambiar fotos"
                className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
              >
                <ArrowLeftRight className="h-4 w-4" />
              </button>
            </div>

            <div className="sm:col-span-5">
              <label className="mb-1 block text-[11px] font-extrabold uppercase tracking-wider text-emerald-800">
                Foto derecha
              </label>
              <select
                value={rightId}
                onChange={(e) => setRightId(Number(e.target.value))}
                className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800 focus:border-emerald-600 focus:outline-none"
              >
                {items.map((item) => (
                  <option key={item.photo.id} value={item.photo.id}>
                    {formatOptionLabel(item)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Side-by-side preview */}
          <div className="flex-1 overflow-y-auto p-6">
            {loading || !leftUrl || !rightUrl ? (
              <div className="flex h-80 items-center justify-center rounded-2xl border border-slate-200 bg-slate-50 text-sm font-semibold text-slate-500">
                Cargando fotografías clínicas...
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-950">
                  <div className="flex items-center justify-between bg-slate-900 px-3.5 py-2 text-xs font-bold text-amber-200">
                    <span>{leftLabel}</span>
                    {leftItem.photo.nota && (
                      <span className="truncate text-[11px] text-slate-300">
                        {leftItem.photo.nota}
                      </span>
                    )}
                  </div>
                  <img
                    src={leftUrl}
                    alt={leftLabel}
                    onClick={() => setCurtainOpen(true)}
                    className="h-80 w-full cursor-zoom-in object-contain p-2"
                  />
                </div>
                <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-950">
                  <div className="flex items-center justify-between bg-slate-900 px-3.5 py-2 text-xs font-bold text-emerald-200">
                    <span>{rightLabel}</span>
                    {rightItem.photo.nota && (
                      <span className="truncate text-[11px] text-slate-300">
                        {rightItem.photo.nota}
                      </span>
                    )}
                  </div>
                  <img
                    src={rightUrl}
                    alt={rightLabel}
                    onClick={() => setCurtainOpen(true)}
                    className="h-80 w-full cursor-zoom-in object-contain p-2"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {curtainOpen && leftUrl && rightUrl && (
        <BeforeAfterCurtain
          beforeSrc={leftUrl}
          afterSrc={rightUrl}
          beforeLabel={leftLabel}
          afterLabel={rightLabel}
          title={`Comparativa entre visitas · ${patientName}`}
          onClose={() => setCurtainOpen(false)}
        />
      )}
    </>
  );
}
