import { Columns2, Download, MoveHorizontal, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface BeforeAfterCurtainProps {
  beforeSrc: string;
  afterSrc: string;
  beforeLabel?: string;
  afterLabel?: string;
  title?: string;
  subtitle?: string;
  savedCompositeSrc?: string;
  onDownloadComposite?: () => void;
  onClose: () => void;
}

export function BeforeAfterCurtain({
  beforeSrc,
  afterSrc,
  beforeLabel = 'ANTES',
  afterLabel = 'DESPUÉS',
  title = 'Comparativa interactiva Antes / Después',
  subtitle,
  savedCompositeSrc,
  onDownloadComposite,
  onClose,
}: BeforeAfterCurtainProps) {
  const [splitPct, setSplitPct] = useState(50);
  const [viewMode, setViewMode] = useState<'curtain' | 'side' | 'composite'>('curtain');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft') {
        setSplitPct((v) => Math.max(0, v - 3));
      } else if (e.key === 'ArrowRight') {
        setSplitPct((v) => Math.min(100, v + 3));
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  function updateFromClientX(clientX: number) {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(0, Math.min(100, pct)));
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/85 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-extrabold text-slate-900">{title}</p>
            {subtitle && <p className="truncate text-xs text-slate-500">{subtitle}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Mode Switcher */}
            <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('curtain')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                  viewMode === 'curtain'
                    ? 'bg-emerald-700 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-white'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>Cortina</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('side')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                  viewMode === 'side'
                    ? 'bg-emerald-700 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-white'
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                <span>Lado a lado</span>
              </button>
              {savedCompositeSrc && (
                <button
                  type="button"
                  onClick={() => setViewMode('composite')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                    viewMode === 'composite'
                      ? 'bg-emerald-700 text-white shadow-sm'
                      : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  <span>PNG guardado</span>
                </button>
              )}
            </div>

            {onDownloadComposite && (
              <button
                type="button"
                onClick={onDownloadComposite}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3 text-xs font-bold text-white hover:bg-emerald-800"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Descargar PNG</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              aria-label="Cerrar"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Viewer Stage */}
        {viewMode === 'curtain' ? (
          <div className="flex flex-1 flex-col items-center justify-center bg-slate-950 p-4">
            <div
              ref={stageRef}
              onPointerDown={(e) => {
                draggingRef.current = true;
                (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                updateFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (!draggingRef.current) return;
                updateFromClientX(e.clientX);
              }}
              onPointerUp={(e) => {
                draggingRef.current = false;
                if ((e.currentTarget as HTMLDivElement).hasPointerCapture(e.pointerId)) {
                  (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
                }
              }}
              onPointerCancel={() => {
                draggingRef.current = false;
              }}
              className="relative aspect-[4/3] max-h-[68vh] w-full max-w-4xl cursor-ew-resize select-none overflow-hidden rounded-2xl border border-slate-700/80 bg-black shadow-2xl touch-none"
            >
              {/* Base Layer: AFTER */}
              <img
                src={afterSrc}
                alt={afterLabel}
                draggable={false}
                className="pointer-events-none absolute inset-0 h-full w-full object-contain"
              />

              {/* Top Clipped Layer: BEFORE */}
              <div
                className="pointer-events-none absolute inset-0 overflow-hidden"
                style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
              >
                <img
                  src={beforeSrc}
                  alt={beforeLabel}
                  draggable={false}
                  className="h-full w-full object-contain"
                />
              </div>

              {/* Corner Pills */}
              <span className="pointer-events-none absolute left-3.5 top-3.5 rounded-lg bg-amber-100/95 px-3 py-1 text-xs font-extrabold tracking-wide text-amber-950 shadow">
                {beforeLabel}
              </span>
              <span className="pointer-events-none absolute right-3.5 top-3.5 rounded-lg bg-emerald-100/95 px-3 py-1 text-xs font-extrabold tracking-wide text-emerald-950 shadow">
                {afterLabel}
              </span>

              {/* Draggable Vertical Curtain Divider + Circular Handle */}
              <div
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_12px_rgba(0,0,0,0.85)]"
                style={{ left: `${splitPct}%` }}
              >
                <div className="keep-circle absolute left-1/2 top-1/2 flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-emerald-700/95 text-white shadow-xl ring-4 ring-black/30">
                  <MoveHorizontal className="h-5 w-5" />
                </div>
              </div>
            </div>

            {/* Bottom Precision Slider */}
            <div className="mt-4 flex w-full max-w-xl items-center gap-3 px-2">
              <span className="text-xs font-extrabold text-amber-300">{beforeLabel}</span>
              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                value={splitPct}
                onChange={(e) => setSplitPct(Number(e.target.value))}
                aria-label="Deslizar cortina Antes y Después"
                className="h-2 flex-1 cursor-pointer accent-emerald-500"
              />
              <span className="text-xs font-extrabold text-emerald-300">{afterLabel}</span>
            </div>
            <p className="mt-1.5 text-[11px] font-medium text-slate-400">
              Arrastra sobre la foto o usa las flechas ← → para comparar la evolución clínica.
            </p>
          </div>
        ) : viewMode === 'side' ? (
          <div className="grid flex-1 grid-cols-1 gap-3 overflow-y-auto bg-slate-950 p-4 md:grid-cols-2">
            <div className="relative flex items-center justify-center overflow-hidden rounded-2xl border border-amber-500/40 bg-black p-2">
              <span className="absolute left-3 top-3 rounded-lg bg-amber-100 px-2.5 py-0.5 text-xs font-extrabold text-amber-950">
                {beforeLabel}
              </span>
              <img
                src={beforeSrc}
                alt={beforeLabel}
                className="max-h-[68vh] w-full object-contain"
              />
            </div>
            <div className="relative flex items-center justify-center overflow-hidden rounded-2xl border border-emerald-500/40 bg-black p-2">
              <span className="absolute left-3 top-3 rounded-lg bg-emerald-100 px-2.5 py-0.5 text-xs font-extrabold text-emerald-950">
                {afterLabel}
              </span>
              <img
                src={afterSrc}
                alt={afterLabel}
                className="max-h-[68vh] w-full object-contain"
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center bg-slate-950 p-4">
            <img
              src={savedCompositeSrc}
              alt={title}
              className="max-h-[76vh] w-auto object-contain"
            />
          </div>
        )}
      </div>
    </div>
  );
}
