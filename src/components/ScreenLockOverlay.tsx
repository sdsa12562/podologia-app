import { Eye, EyeOff, Lock, LogOut, ShieldCheck, Unlock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import type { LoginBgMode, User } from '../types';
import { getTimeOfDayGreeting } from '../utils/themeEngine';

interface ScreenLockOverlayProps {
  user: User;
  logoSrc?: string;
  userAvatarSrc?: string | null;
  loginBgMode?: LoginBgMode;
  loginBgSrc?: string | null;
  onUnlock: () => void;
  onLogout: () => void;
}

export function ScreenLockOverlay({
  user,
  logoSrc,
  userAvatarSrc,
  loginBgMode = 'gradient',
  loginBgSrc,
  onUnlock,
  onLogout,
}: ScreenLockOverlayProps) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shakeTick, setShakeTick] = useState(0);
  const [closing, setClosing] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();

    function blockUnderlyingShortcuts(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
      }
    }
    window.addEventListener('keydown', blockUnderlyingShortcuts, true);
    return () => window.removeEventListener('keydown', blockUnderlyingShortcuts, true);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!password.trim()) {
      setError('Ingresa tu contraseña para desbloquear la pantalla.');
      setShakeTick((t) => t + 1);
      return;
    }
    setVerifying(true);
    setError(null);
    try {
      await apiClient.verifyPassword(password);
      setPassword('');
      setClosing(true);
      window.setTimeout(() => {
        onUnlock();
      }, 110);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Contraseña incorrecta. Intenta nuevamente.'
      );
      setShakeTick((t) => t + 1);
      inputRef.current?.focus();
      inputRef.current?.select();
    } finally {
      setVerifying(false);
    }
  }

  const roleLabel =
    user.role === 'podologa' ? 'Podóloga (Administradora)' : 'Asistente clínica';
  const greeting = getTimeOfDayGreeting(user.nombre_completo);

  return (
    <div
      className={`fixed inset-0 z-[100] flex items-center justify-center overflow-hidden bg-slate-950/75 p-4 backdrop-blur-2xl ${
        closing ? 'modal-backdrop-exit' : ''
      }`}
      role="dialog"
      aria-modal="true"
      aria-label="Pantalla bloqueada"
    >
      {loginBgMode === 'custom_photo' && loginBgSrc && (
        <>
          <div
            aria-hidden="true"
            style={{ backgroundImage: `url("${loginBgSrc}")` }}
            className="pointer-events-none absolute inset-0 scale-105 bg-cover bg-center opacity-45 blur-xl"
          />
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-slate-950/55" />
        </>
      )}

      <div
        key={shakeTick > 0 ? `lock-shake-${shakeTick}` : 'lock-init'}
        className={`${
          shakeTick > 0 ? 'animate-shake' : 'animate-card-stagger'
        } relative z-10 w-full max-w-md overflow-hidden rounded-3xl border border-slate-200/80 bg-white p-7 shadow-2xl`}
      >
        <div className="flex flex-col items-center text-center">
          <div className="relative mb-4">
            <img
              src={userAvatarSrc || logoSrc || './assets/logo.png'}
              alt={user.nombre_completo}
              className="keep-circle h-20 w-20 rounded-full object-cover shadow-md ring-4 ring-emerald-100"
            />
            <span className="keep-circle absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full bg-emerald-700 text-white shadow">
              <Lock className="h-4 w-4" />
            </span>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-emerald-800">
            <ShieldCheck className="h-3.5 w-3.5" />
            Expedientes protegidos
          </span>

          <h2 className="mt-3 text-xl font-extrabold tracking-tight text-slate-900">
            {greeting}
          </h2>
          <p className="mt-1 text-xs font-medium text-slate-500">
            Pantalla bloqueada · Tu trabajo sigue abierto y seguro en segundo plano.
          </p>

          <div className="mt-4 flex w-full items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-left">
            <div className="keep-circle h-9 w-9 shrink-0 overflow-hidden rounded-full bg-emerald-100 ring-2 ring-white">
              <img
                src={userAvatarSrc || logoSrc || './assets/logo.png'}
                alt={user.nombre_completo}
                className="h-full w-full object-cover"
              />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold text-slate-900">
                {user.nombre_completo}
              </p>
              <p className="truncate text-xs font-medium text-slate-500">
                {roleLabel} · @{user.username}
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
              Contraseña para desbloquear
            </label>
            <div className="relative">
              <input
                ref={inputRef}
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Ingresa tu contraseña..."
                autoComplete="current-password"
                className="min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white pl-4 pr-12 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={verifying}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-700 px-5 text-sm font-extrabold text-white shadow-sm transition hover:bg-emerald-800 active:scale-[0.98] disabled:opacity-60"
          >
            <Unlock className="h-4 w-4" />
            <span>{verifying ? 'Verificando...' : 'Desbloquear pantalla'}</span>
          </button>
        </form>

        <div className="mt-4 border-t border-slate-100 pt-3.5 text-center">
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 transition hover:text-red-700"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Cambiar de usuario (Cerrar sesión)</span>
          </button>
        </div>
      </div>
    </div>
  );
}
