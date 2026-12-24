import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  MoveHorizontal,
  RotateCcw,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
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
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingCurtainRef = useRef(false);
  const panningRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  function applyZoom(next: number) {
    const clamped = Math.max(1, Math.min(4, Math.round(next * 100) / 100));
    setZoom(clamped);
    if (clamped <= 1) {
      setPan({ x: 0, y: 0 });
    }
  }

  function resetView() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft') {
        setSplitPct((v) => Math.max(0, v - 3));
      } else if (e.key === 'ArrowRight') {
        setSplitPct((v) => Math.min(100, v + 3));
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        applyZoom(zoom + 0.5);
      } else if (e.key === '-') {
        e.preventDefault();
        applyZoom(zoom - 0.5);
      } else if (e.key === '0') {
        resetView();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, zoom]);

  function updateFromClientX(clientX: number) {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(0, Math.min(100, pct)));
  }

  const transformStyle = {
    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
    transformOrigin: 'center center',
    transition: panningRef.current.active ? 'none' : 'transform 120ms ease-out',
  };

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
            {/* Zoom Controls */}
            <div className="inline-flex items-center gap-0.5 rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                disabled={zoom <= 1}
                onClick={() => applyZoom(zoom - 0.5)}
                title="Alejar (-)"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-700 hover:bg-white disabled:opacity-40"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={resetView}
                title="Restablecer zoom (100%)"
                className="min-w-[46px] rounded-lg px-1.5 py-1 text-center font-mono text-[11px] font-extrabold text-slate-800 hover:bg-white"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                disabled={zoom >= 4}
                onClick={() => applyZoom(zoom + 0.5)}
                title="Acercar (+)"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-700 hover:bg-white disabled:opacity-40"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              {zoom > 1 && (
                <button
                  type="button"
                  onClick={resetView}
                  title="Centrar vista"
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 hover:bg-white"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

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
              onWheel={(e) => {
                e.preventDefault();
                applyZoom(zoom + (e.deltaY < 0 ? 0.35 : -0.35));
              }}
              onDoubleClick={() => applyZoom(zoom > 1 ? 1 : 2.25)}
              onPointerDown={(e) => {
                const target = e.target as HTMLElement;
                const isHandle = Boolean(target.closest('[data-curtain-handle="1"]'));
                (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                if (zoom > 1 && !isHandle) {
                  panningRef.current = {
                    active: true,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: pan.x,
                    origY: pan.y,
                  };
                } else {
                  draggingCurtainRef.current = true;
                  updateFromClientX(e.clientX);
                }
              }}
              onPointerMove={(e) => {
                if (panningRef.current.active) {
                  setPan({
                    x: panningRef.current.origX + (e.clientX - panningRef.current.startX),
                    y: panningRef.current.origY + (e.clientY - panningRef.current.startY),
                  });
                  return;
                }
                if (draggingCurtainRef.current) {
                  updateFromClientX(e.clientX);
                }
              }}
              onPointerUp={(e) => {
                draggingCurtainRef.current = false;
                panningRef.current.active = false;
                if ((e.currentTarget as HTMLDivElement).hasPointerCapture(e.pointerId)) {
                  (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
                }
              }}
              onPointerCancel={() => {
                draggingCurtainRef.current = false;
                panningRef.current.active = false;
              }}
              className={`relative aspect-[4/3] max-h-[68vh] w-full max-w-4xl select-none overflow-hidden rounded-2xl border border-slate-700/80 bg-black shadow-2xl touch-none ${
                zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-ew-resize'
              }`}
            >
              {/* Base Layer: AFTER */}
              <img
                src={afterSrc}
                alt={afterLabel}
                draggable={false}
                style={transformStyle}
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
                  style={transformStyle}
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
                data-curtain-handle="1"
                className="absolute inset-y-0 w-1 -translate-x-1/2 cursor-ew-resize bg-white/95 shadow-[0_0_12px_rgba(0,0,0,0.85)]"
                style={{ left: `${splitPct}%` }}
              >
                <div
                  data-curtain-handle="1"
                  className="keep-circle absolute left-1/2 top-1/2 flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-full border-2 border-white bg-emerald-700/95 text-white shadow-xl ring-4 ring-black/30"
                >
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
              {zoom > 1
                ? 'Arrastra la foto para mover el encuadre, arrastra el círculo central para la cortina, o usa la rueda del mouse para zoom.'
                : 'Arrastra la cortina, haz doble clic o usa la rueda del mouse para hacer zoom (hasta 400%).'}
            </p>
          </div>
        ) : viewMode === 'side' ? (
          <div
            onWheel={(e) => {
              e.preventDefault();
              applyZoom(zoom + (e.deltaY < 0 ? 0.35 : -0.35));
            }}
            className="grid flex-1 grid-cols-1 gap-3 overflow-hidden bg-slate-950 p-4 md:grid-cols-2"
          >
            <div
              onDoubleClick={() => applyZoom(zoom > 1 ? 1 : 2.25)}
              onPointerDown={(e) => {
                if (zoom <= 1) return;
                (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                panningRef.current = {
                  active: true,
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: pan.x,
                  origY: pan.y,
                };
              }}
              onPointerMove={(e) => {
                if (!panningRef.current.active) return;
                setPan({
                  x: panningRef.current.origX + (e.clientX - panningRef.current.startX),
                  y: panningRef.current.origY + (e.clientY - panningRef.current.startY),
                });
              }}
              onPointerUp={() => {
                panningRef.current.active = false;
              }}
              className={`relative flex items-center justify-center overflow-hidden rounded-2xl border border-amber-500/40 bg-black p-2 ${
                zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
              }`}
            >
              <span className="pointer-events-none absolute left-3 top-3 z-10 rounded-lg bg-amber-100 px-2.5 py-0.5 text-xs font-extrabold text-amber-950">
                {beforeLabel}
              </span>
              <img
                src={beforeSrc}
                alt={beforeLabel}
                draggable={false}
                style={transformStyle}
                className="max-h-[68vh] w-full select-none object-contain"
              />
            </div>
            <div
              onDoubleClick={() => applyZoom(zoom > 1 ? 1 : 2.25)}
              onPointerDown={(e) => {
                if (zoom <= 1) return;
                (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                panningRef.current = {
                  active: true,
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: pan.x,
                  origY: pan.y,
                };
              }}
              onPointerMove={(e) => {
                if (!panningRef.current.active) return;
                setPan({
                  x: panningRef.current.origX + (e.clientX - panningRef.current.startX),
                  y: panningRef.current.origY + (e.clientY - panningRef.current.startY),
                });
              }}
              onPointerUp={() => {
                panningRef.current.active = false;
              }}
              className={`relative flex items-center justify-center overflow-hidden rounded-2xl border border-emerald-500/40 bg-black p-2 ${
                zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
              }`}
            >
              <span className="pointer-events-none absolute left-3 top-3 z-10 rounded-lg bg-emerald-100 px-2.5 py-0.5 text-xs font-extrabold text-emerald-950">
                {afterLabel}
              </span>
              <img
                src={afterSrc}
                alt={afterLabel}
                draggable={false}
                style={transformStyle}
                className="max-h-[68vh] w-full select-none object-contain"
              />
            </div>
          </div>
        ) : (
          <div
            onWheel={(e) => {
              e.preventDefault();
              applyZoom(zoom + (e.deltaY < 0 ? 0.35 : -0.35));
            }}
            onDoubleClick={() => applyZoom(zoom > 1 ? 1 : 2.25)}
            onPointerDown={(e) => {
              if (zoom <= 1) return;
              (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
              panningRef.current = {
                active: true,
                startX: e.clientX,
                startY: e.clientY,
                origX: pan.x,
                origY: pan.y,
              };
            }}
            onPointerMove={(e) => {
              if (!panningRef.current.active) return;
              setPan({
                x: panningRef.current.origX + (e.clientX - panningRef.current.startX),
                y: panningRef.current.origY + (e.clientY - panningRef.current.startY),
              });
            }}
            onPointerUp={() => {
              panningRef.current.active = false;
            }}
            className={`flex flex-1 items-center justify-center overflow-hidden bg-slate-950 p-4 ${
              zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
            }`}
          >
            <img
              src={savedCompositeSrc}
              alt={title}
              draggable={false}
              style={transformStyle}
              className="max-h-[76vh] w-auto select-none object-contain"
            />
          </div>
        )}
      </div>
    </div>
  );
}

interface ZoomableImageModalProps {
  src: string;
  title: string;
  badge?: string;
  badgeClassName?: string;
  subtitle?: string;
  counterText?: string;
  onPrev?: () => void;
  onNext?: () => void;
  onDownload?: () => void;
  onClose: () => void;
}

export function ZoomableImageModal({
  src,
  title,
  badge,
  badgeClassName = 'bg-emerald-100 text-emerald-900 border-emerald-300',
  subtitle,
  counterText,
  onPrev,
  onNext,
  onDownload,
  onClose,
}: ZoomableImageModalProps) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  // Reset zoom & pan when switching to previous/next photo
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [src]);

  function applyZoom(next: number) {
    const clamped = Math.max(1, Math.min(4.5, Math.round(next * 100) / 100));
    setZoom(clamped);
    if (clamped <= 1) setPan({ x: 0, y: 0 });
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft' && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowRight' && onNext) {
        e.preventDefault();
        onNext();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        applyZoom(zoom + 0.5);
      } else if (e.key === '-') {
        e.preventDefault();
        applyZoom(zoom - 0.5);
      } else if (e.key === '0') {
        applyZoom(1);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, onPrev, onNext, zoom]);

  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-slate-950/85 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {badge && (
              <span className={`shrink-0 rounded-lg border px-2.5 py-0.5 text-xs font-extrabold ${badgeClassName}`}>
                {badge}
              </span>
            )}
            {counterText && (
              <span className="shrink-0 rounded-lg bg-slate-100 px-2 py-0.5 font-mono text-xs font-extrabold text-slate-600">
                {counterText}
              </span>
            )}
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold text-slate-900">{title}</p>
              {subtitle && <p className="truncate text-xs text-slate-500">{subtitle}</p>}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex items-center gap-0.5 rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                disabled={zoom <= 1}
                onClick={() => applyZoom(zoom - 0.5)}
                title="Alejar (-)"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 hover:bg-white disabled:opacity-40"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => applyZoom(1)}
                title="Restablecer zoom (100%)"
                className="min-w-[50px] rounded-lg px-2 py-1 text-center font-mono text-xs font-extrabold text-slate-800 hover:bg-white"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                disabled={zoom >= 4.5}
                onClick={() => applyZoom(zoom + 0.5)}
                title="Acercar (+)"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 hover:bg-white disabled:opacity-40"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              {zoom > 1 && (
                <button
                  type="button"
                  onClick={() => applyZoom(1)}
                  title="Centrar"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-white"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {onDownload && (
              <button
                type="button"
                onClick={onDownload}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3 text-xs font-bold text-white hover:bg-emerald-800"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Descargar</span>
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

        <div
          onWheel={(e) => {
            e.preventDefault();
            applyZoom(zoom + (e.deltaY < 0 ? 0.35 : -0.35));
          }}
          onDoubleClick={() => applyZoom(zoom > 1 ? 1 : 2.5)}
          onPointerDown={(e) => {
            if (zoom <= 1) return;
            (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
            panRef.current = {
              active: true,
              startX: e.clientX,
              startY: e.clientY,
              origX: pan.x,
              origY: pan.y,
            };
          }}
          onPointerMove={(e) => {
            if (!panRef.current.active) return;
            setPan({
              x: panRef.current.origX + (e.clientX - panRef.current.startX),
              y: panRef.current.origY + (e.clientY - panRef.current.startY),
            });
          }}
          onPointerUp={(e) => {
            panRef.current.active = false;
            if ((e.currentTarget as HTMLDivElement).hasPointerCapture(e.pointerId)) {
              (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
            }
          }}
          onPointerCancel={() => {
            panRef.current.active = false;
          }}
          className={`relative flex flex-1 flex-col items-center justify-center overflow-hidden bg-slate-950 p-4 select-none touch-none ${
            zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
          }`}
        >
          {onPrev && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onPrev();
              }}
              onPointerDown={(e) => e.stopPropagation()}
              title="Foto anterior (←)"
              aria-label="Foto anterior"
              className="keep-circle absolute left-3 top-1/2 z-20 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-slate-900/75 text-white shadow-lg backdrop-blur-sm transition hover:scale-105 hover:bg-slate-900"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}
          {onNext && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onNext();
              }}
              onPointerDown={(e) => e.stopPropagation()}
              title="Foto siguiente (→)"
              aria-label="Foto siguiente"
              className="keep-circle absolute right-3 top-1/2 z-20 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-slate-900/75 text-white shadow-lg backdrop-blur-sm transition hover:scale-105 hover:bg-slate-900"
            >
              <ChevronRight className="h-6 w-6" />
            </button>
          )}
          <img
            src={src}
            alt={title}
            draggable={false}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
              transition: panRef.current.active ? 'none' : 'transform 120ms ease-out',
            }}
            className="max-h-[74vh] w-auto object-contain"
          />
          <p className="mt-3 text-[11px] font-medium text-slate-400">
            {zoom > 1
              ? 'Arrastra para recorrer la imagen · Rueda del mouse o + / - para acercar o alejar'
              : 'Haz doble clic, usa la rueda del mouse o los botones + / - para hacer zoom (hasta 450%)'}
          </p>
        </div>
      </div>
    </div>
  );
}
