import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';

export type ToastTone = 'success' | 'error' | 'info' | 'warning';

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
  durationMs: number;
}

type ToastListener = (items: ToastItem[]) => void;

let nextToastId = 1;
let activeToasts: ToastItem[] = [];
const listeners = new Set<ToastListener>();
const timers = new Map<number, number>();

function notifyListeners() {
  const snapshot = [...activeToasts];
  for (const fn of listeners) {
    fn(snapshot);
  }
}

function dismissToast(id: number) {
  const t = timers.get(id);
  if (t !== undefined) {
    window.clearTimeout(t);
    timers.delete(id);
  }
  activeToasts = activeToasts.filter((item) => item.id !== id);
  notifyListeners();
}

function pushToast(tone: ToastTone, message: string, durationMs = 4000) {
  const trimmed = message.trim();
  if (!trimmed) return;
  const id = nextToastId++;
  // Cap visible stack at 4 toasts to stay calm and uncluttered
  if (activeToasts.length >= 4) {
    const oldest = activeToasts[0];
    if (oldest) dismissToast(oldest.id);
  }
  activeToasts = [...activeToasts, { id, tone, message: trimmed, durationMs }];
  notifyListeners();

  const timer = window.setTimeout(() => {
    dismissToast(id);
  }, durationMs);
  timers.set(id, timer);
}

export const toast = {
  success: (message: string, durationMs = 4000) => pushToast('success', message, durationMs),
  error: (message: string, durationMs = 5200) => pushToast('error', message, durationMs),
  info: (message: string, durationMs = 4000) => pushToast('info', message, durationMs),
  warning: (message: string, durationMs = 4600) => pushToast('warning', message, durationMs),
  dismiss: dismissToast,
};

const TONE_META: Record<
  ToastTone,
  { border: string; iconColor: string; Icon: typeof CheckCircle2 }
> = {
  success: {
    border: 'border-l-emerald-600',
    iconColor: 'text-emerald-600',
    Icon: CheckCircle2,
  },
  error: {
    border: 'border-l-red-600',
    iconColor: 'text-red-600',
    Icon: XCircle,
  },
  warning: {
    border: 'border-l-amber-500',
    iconColor: 'text-amber-600',
    Icon: AlertTriangle,
  },
  info: {
    border: 'border-l-sky-600',
    iconColor: 'text-sky-600',
    Icon: Info,
  },
};

export function ToastViewport() {
  const [items, setItems] = useState<ToastItem[]>(activeToasts);

  useEffect(() => {
    listeners.add(setItems);
    return () => {
      listeners.delete(setItems);
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed bottom-5 right-5 z-[95] flex w-[360px] max-w-[calc(100vw-2rem)] flex-col gap-2.5"
      aria-live="polite"
      aria-atomic="false"
    >
      {items.map((item) => {
        const meta = TONE_META[item.tone];
        const Icon = meta.Icon;
        return (
          <div
            key={item.id}
            role={item.tone === 'error' ? 'alert' : 'status'}
            className={`toast-slide-in pointer-events-auto flex items-start gap-3 rounded-2xl border border-slate-200/90 border-l-4 ${meta.border} bg-white/95 px-4 py-3 text-slate-900 shadow-lg backdrop-blur-md`}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${meta.iconColor}`} />
            <p className="min-w-0 flex-1 text-xs font-semibold leading-relaxed text-slate-800">
              {item.message}
            </p>
            <button
              type="button"
              onClick={() => dismissToast(item.id)}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              aria-label="Cerrar notificación"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
