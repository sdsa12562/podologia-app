import { CheckCircle2, Eraser, PenTool } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface SignaturePadProps {
  title?: string;
  signerCaption?: string;
  showConfirmButton?: boolean;
  confirmed?: boolean;
  onConfirmChange?: (confirmed: boolean) => void;
  onChange: (pngDataUrl: string | null) => void;
}

export function SignaturePad({
  title,
  signerCaption,
  showConfirmButton = false,
  confirmed = false,
  onConfirmChange,
  onChange,
}: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const hasStrokeRef = useRef(false);
  const [hasSignature, setHasSignature] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.max(window.devicePixelRatio || 1, 2);
    const width = 560;
    const height = 180;
    canvas.width = width * dpr;
    canvas.height = height * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = '#0f172a';
  }, []);

  function getPoint(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = 560 / rect.width;
    const scaleY = 180 / rect.height;
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY,
    };
  }

  function handlePointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    if (confirmed) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    canvas.setPointerCapture(event.pointerId);
    const { x, y } = getPoint(event);
    drawingRef.current = true;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 0.1, y + 0.1);
    ctx.stroke();
    hasStrokeRef.current = true;
  }

  function handlePointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current || confirmed) return;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const { x, y } = getPoint(event);
    ctx.lineTo(x, y);
    ctx.stroke();
  }

  function finishStroke() {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const canvas = canvasRef.current;
    if (canvas && hasStrokeRef.current) {
      setHasSignature(true);
      onChange(canvas.toDataURL('image/png'));
    }
  }

  function handleClear() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    hasStrokeRef.current = false;
    setHasSignature(false);
    onConfirmChange?.(false);
    onChange(null);
  }

  function handleConfirm() {
    if (!hasSignature) return;
    onConfirmChange?.(!confirmed);
  }

  return (
    <div
      className={`space-y-3 rounded-2xl border p-4 transition ${
        confirmed ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-200 bg-slate-50/60'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-sm font-extrabold text-slate-800">
          <PenTool className="h-4 w-4 text-emerald-700" />
          {title || 'Firma con mouse, dedo o lápiz táctil dentro del recuadro'}
        </span>
        {confirmed && (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-700 px-2.5 py-0.5 text-xs font-bold text-white">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Firma confirmada
          </span>
        )}
      </div>

      <div className="relative overflow-hidden rounded-2xl border-2 border-dashed border-slate-300 bg-white">
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          className={`h-40 w-full touch-none bg-white ${
            confirmed ? 'cursor-default opacity-90' : 'cursor-crosshair'
          }`}
        />
        <div className="pointer-events-none absolute inset-x-8 bottom-7 border-b border-slate-200" />
        <div className="pointer-events-none absolute inset-x-4 bottom-2 flex items-center justify-between text-[11px] font-medium text-slate-400">
          <span>{signerCaption || 'Firme sobre la línea'}</span>
          {!hasSignature && <span>Firme aquí</span>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleClear}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700 hover:bg-slate-100"
        >
          <Eraser className="h-3.5 w-3.5" />
          <span>Borrar</span>
        </button>

        {showConfirmButton && (
          <button
            type="button"
            disabled={!hasSignature}
            onClick={handleConfirm}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-4 text-xs font-bold shadow-sm transition disabled:opacity-40 ${
              confirmed
                ? 'border border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                : 'bg-emerald-900 text-white hover:bg-emerald-800'
            }`}
          >
            <CheckCircle2 className="h-4 w-4" />
            <span>{confirmed ? 'Modificar firma' : 'Confirmar firma'}</span>
          </button>
        )}
      </div>
    </div>
  );
}
