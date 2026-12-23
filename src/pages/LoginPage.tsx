import {
  AlertCircle,
  Eye,
  EyeOff,
  HelpCircle,
  Lock,
  ShieldCheck,
  Sparkles,
  UserCircle2,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { apiClient } from '../api/client';
import { isFramelessWindowsDesktop } from '../components/TitleBar';
import type { User } from '../types';

interface LoginPageProps {
  onLoginSuccess: (user: User) => void;
}

const FALLBACK_PROFILES: User[] = [
  { id: 1, username: 'podologa', role: 'podologa', nombre_completo: 'Dinorah Salas Blancarte' },
  { id: 2, username: 'asistente', role: 'asistente', nombre_completo: 'Asistente de Clínica' },
];

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Buenos días';
  if (hour < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

export function LoginPage({ onLoginSuccess }: LoginPageProps) {
  const [profiles, setProfiles] = useState<User[]>(FALLBACK_PROFILES);
  const [selectedUsername, setSelectedUsername] = useState<string>('podologa');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showInitialHint, setShowInitialHint] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const greeting = getTimeGreeting();

  useEffect(() => {
    let active = true;
    apiClient
      .getLoginProfiles()
      .then((users) => {
        if (active && users.length > 0) {
          setProfiles(users);
          setSelectedUsername(users[0].username);
        }
      })
      .catch(() => {
        // Keep fallback profiles so login remains usable even if profiles endpoint fails
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!selectedUsername.trim() || !password) {
      setError('Selecciona tu perfil e ingresa tu contraseña.');
      return;
    }

    setLoading(true);
    try {
      const { user } = await apiClient.login(selectedUsername, password, rememberMe);
      onLoginSuccess(user);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo iniciar sesión. Intenta nuevamente.'
      );
    } finally {
      setLoading(false);
    }
  }

  const hasFramelessBar = isFramelessWindowsDesktop();

  return (
    <div
      className={`relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-emerald-50/90 via-slate-50 to-teal-50/90 p-4 sm:p-8 ${
        hasFramelessBar ? 'pt-14' : ''
      }`}
    >
      {/* Soft ambient logo-inspired green-to-teal glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -left-24 -top-24 h-96 w-96 rounded-full bg-emerald-200/35 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-24 -right-24 h-96 w-96 rounded-full bg-teal-200/35 blur-3xl"
      />

      <div className="relative z-10 w-full max-w-lg rounded-3xl border border-slate-200/90 bg-white/95 p-6 shadow-[0_20px_60px_-15px_rgba(15,23,42,0.14)] backdrop-blur-sm sm:p-10">
        {/* Clinical Branding + Warm Greeting */}
        <div className="mb-7 text-center">
          <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-800">
            <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
            <span>{greeting}, bienvenida a tu clínica</span>
          </div>

          <div className="relative mx-auto mb-3.5 h-24 w-24">
            <div
              aria-hidden="true"
              className="keep-circle absolute -inset-1.5 rounded-full bg-gradient-to-tr from-emerald-400/40 via-teal-300/35 to-cyan-300/35 blur-md"
            />
            <img
              src="./assets/logo.png"
              alt="Cuidando Tus Pies"
              className="keep-circle relative h-24 w-24 rounded-full object-cover shadow-md ring-4 ring-white"
            />
          </div>

          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
            Cuidando Tus Pies
          </h1>
          <p className="mt-1 text-sm font-medium text-slate-500">
            Podología Clínica Integral · Sistema local de expedientes
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          {/* 1-Tap Role Selection Cards */}
          <div>
            <label className="mb-2.5 block text-sm font-bold text-slate-800">
              1. Toca tu perfil
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {profiles.map((profile) => {
                const isSelected = selectedUsername === profile.username;
                const isPodologa = profile.role === 'podologa';
                return (
                  <button
                    key={profile.username}
                    type="button"
                    onClick={() => {
                      setSelectedUsername(profile.username);
                      setError(null);
                    }}
                    className={`flex min-h-[76px] items-center gap-3 rounded-2xl border-2 p-4 text-left transition ${
                      isSelected
                        ? 'border-emerald-700 bg-emerald-50 shadow-sm'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <div
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition ${
                        isSelected
                          ? 'bg-emerald-700 text-white shadow-sm'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {isPodologa ? (
                        <ShieldCheck className="h-6 w-6" />
                      ) : (
                        <UserCircle2 className="h-6 w-6" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-base font-bold text-slate-900">
                        {isPodologa ? 'Podóloga' : 'Asistente'}
                      </p>
                      <p className="truncate text-xs font-medium text-slate-500">
                        {profile.nombre_completo}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Password Field */}
          <div>
            <label htmlFor="login-password" className="mb-2 block text-sm font-bold text-slate-800">
              2. Contraseña
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Ingresa tu contraseña"
                className="min-h-[54px] w-full rounded-2xl border border-slate-300 bg-white pl-12 pr-14 text-base text-slate-900 transition focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                className="absolute right-2 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
              </button>
            </div>
          </div>

          {/* Stay Signed In Option (unchecked by default so app opens on Login) */}
          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 transition hover:bg-slate-100">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="h-5 w-5 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
            />
            <div className="min-w-0">
              <span className="block text-sm font-bold text-slate-800">
                Mantener sesión iniciada
              </span>
              <span className="block text-[11px] text-slate-500">
                Si no se marca, la aplicación pedirá iniciar sesión cada vez que se abra.
              </span>
            </div>
          </label>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
            >
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="min-h-[56px] w-full rounded-2xl bg-emerald-700 px-6 py-3.5 text-lg font-bold text-white shadow-md transition hover:bg-emerald-800 active:scale-[0.99] disabled:opacity-60"
          >
            {loading ? 'Verificando acceso...' : 'Iniciar sesión'}
          </button>
        </form>

        {/* Subtle collapsible initial-credentials helper for first-time clinic setup */}
        <div className="mt-6 border-t border-slate-100 pt-4 text-center">
          <button
            type="button"
            onClick={() => setShowInitialHint((prev) => !prev)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <HelpCircle className="h-4 w-4" />
            <span>
              {showInitialHint ? 'Ocultar accesos iniciales' : '¿Primera vez? Ver accesos iniciales'}
            </span>
          </button>

          {showInitialHint && (
            <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 text-left text-xs text-slate-700">
              <p className="font-bold text-slate-900">Credenciales iniciales de instalación:</p>
              <ul className="mt-1.5 space-y-1">
                <li>
                  <span className="font-semibold">Podóloga:</span> usuario{' '}
                  <span className="font-mono font-bold">podologa</span> · contraseña{' '}
                  <span className="font-mono font-bold">podologia123</span>
                </li>
                <li>
                  <span className="font-semibold">Asistente:</span> usuario{' '}
                  <span className="font-mono font-bold">asistente</span> · contraseña{' '}
                  <span className="font-mono font-bold">asistente123</span>
                </li>
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
