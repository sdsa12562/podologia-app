import { CheckCircle2, Loader2, QrCode, Smartphone, Wifi, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import type { MobileBridgeSessionInfo, MobileOcrFile, PhotoMoment, VisitPhoto } from '../types';

interface MobileQrUploadModalProps {
  open: boolean;
  target: 'visit' | 'ocr';
  visitId?: number;
  momento?: PhotoMoment;
  patientName?: string;
  onVisitPhotosReceived?: (photos: VisitPhoto[]) => void;
  onOcrFileReceived?: (file: MobileOcrFile) => void;
  onClose: () => void;
}

export function MobileQrUploadModal({
  open,
  target,
  visitId,
  momento = 'antes',
  patientName,
  onVisitPhotosReceived,
  onOcrFileReceived,
  onClose,
}: MobileQrUploadModalProps) {
  const [session, setSession] = useState<MobileBridgeSessionInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receivedCount, setReceivedCount] = useState(0);

  const deliveredIdsRef = useRef<Set<string>>(new Set());
  const sessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;

    let active = true;
    deliveredIdsRef.current = new Set();
    setReceivedCount(0);
    setError(null);
    setLoading(true);
    setSession(null);

    apiClient
      .createMobileBridgeSession({
        target,
        visitId,
        momento,
        patientName,
      })
      .then((created) => {
        if (!active) {
          void apiClient.closeMobileBridgeSession(created.sessionId);
          return;
        }
        sessionIdRef.current = created.sessionId;
        setSession(created);
      })
      .catch((err) => {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : 'No se pudo iniciar el puente local Wi-Fi para el celular.'
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (sessionIdRef.current) {
        const sid = sessionIdRef.current;
        sessionIdRef.current = null;
        void apiClient.closeMobileBridgeSession(sid).catch(() => undefined);
      }
    };
  }, [open, target, visitId, momento, patientName]);

  // Poll session every 1.5s to receive photos beamed from the phone in real time
  useEffect(() => {
    if (!open || !session) return;
    let active = true;

    const timer = window.setInterval(() => {
      apiClient
        .pollMobileBridgeSession(session.sessionId)
        .then((status) => {
          if (!active) return;
          setReceivedCount(status.uploadedCount);

          if (target === 'visit' && status.visitPhotos.length > 0) {
            const newlyArrived = status.visitPhotos.filter(
              (p) => !deliveredIdsRef.current.has(`v-${p.id}`)
            );
            if (newlyArrived.length > 0) {
              for (const p of newlyArrived) deliveredIdsRef.current.add(`v-${p.id}`);
              onVisitPhotosReceived?.(newlyArrived);
            }
          }

          if (target === 'ocr' && status.ocrFiles.length > 0) {
            const newlyArrived = status.ocrFiles.filter(
              (f) => !deliveredIdsRef.current.has(`o-${f.id}`)
            );
            if (newlyArrived.length > 0) {
              const latest = newlyArrived[newlyArrived.length - 1];
              for (const f of newlyArrived) deliveredIdsRef.current.add(`o-${f.id}`);
              onOcrFileReceived?.(latest);
            }
          }
        })
        .catch(() => {
          // Ignore transient poll errors
        });
    }, 1500);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open, session, target, onVisitPhotosReceived, onOcrFileReceived]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label="Subir foto desde el celular por Wi-Fi local"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-extrabold text-slate-900">Foto desde el celular</h3>
              <p className="text-xs text-slate-500">Puente Wi-Fi local · Sin nube ni internet</p>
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

        <div className="space-y-4 p-5 text-center">
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-sm font-semibold text-slate-500">
              <Loader2 className="h-8 w-8 animate-spin text-emerald-700" />
              <span>Generando código QR local...</span>
            </div>
          ) : error ? (
            <div className="rounded-2xl border border-red-300 bg-red-50 p-4 text-sm font-semibold text-red-800">
              {error}
            </div>
          ) : session ? (
            <>
              <div className="mx-auto inline-block rounded-3xl border-2 border-emerald-200 bg-white p-3 shadow-sm">
                <img
                  src={session.qrDataUrl}
                  alt="Código QR para subir foto desde el celular"
                  className="h-56 w-56"
                />
              </div>

              <div className="space-y-1.5 text-left">
                <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-900">
                  <Wifi className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>
                    1. Conecta tu celular o tablet al <strong>mismo Wi-Fi</strong> de la clínica.
                  </span>
                </div>
                <div className="flex items-center gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs font-semibold text-slate-700">
                  <QrCode className="h-4 w-4 shrink-0 text-slate-500" />
                  <span>
                    2. Escanea el QR con la cámara de tu celular, toma la foto y presiona{' '}
                    <strong>Enviar</strong>.
                  </span>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-[11px] font-medium text-amber-950">
                  <strong>Nota para iPhone / Brave / Safari:</strong> Si aparece el aviso{' '}
                  <em>“La conexión no es segura”</em>, toca <strong>“Continuar al sitio”</strong> —
                  es normal porque viaja por tu Wi-Fi privado local (sin internet ni nube).
                </div>
              </div>

              <p className="break-all rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] font-semibold text-slate-600">
                {session.uploadUrl}
              </p>

              {receivedCount > 0 ? (
                <div className="flex items-center justify-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm font-extrabold text-emerald-900">
                  <CheckCircle2 className="h-5 w-5 text-emerald-700" />
                  <span>
                    ¡{receivedCount} foto(s) recibida(s) desde el celular!
                  </span>
                </div>
              ) : (
                <p className="text-xs font-medium text-slate-500">
                  Esperando foto desde el celular... (enlace válido por 15 minutos)
                </p>
              )}
            </>
          ) : null}

          <button
            type="button"
            onClick={onClose}
            className="min-h-[46px] w-full rounded-2xl bg-slate-900 text-sm font-bold text-white hover:bg-slate-800"
          >
            {receivedCount > 0 ? 'Listo, usar foto(s)' : 'Cerrar'}
          </button>
        </div>
      </div>
    </div>
  );
}
