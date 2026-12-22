import {
  Calendar,
  CreditCard,
  Footprints,
  LogOut,
  Package,
  ScanLine,
  ShieldCheck,
  UserCircle2,
  Users,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { User } from '../types';

export type ActiveNavSection = 'patients' | 'agenda' | 'inventory' | 'billing' | 'ocr';

interface LayoutProps {
  user: User;
  activeNav: ActiveNavSection;
  onSelectNav: (nav: ActiveNavSection) => void;
  onLogout: () => void;
  children: ReactNode;
}

const NAV_ITEMS: { key: ActiveNavSection; label: string; icon: typeof Users }[] = [
  { key: 'patients', label: 'Expedientes', icon: Users },
  { key: 'agenda', label: 'Agenda e inasistencias', icon: Calendar },
  { key: 'inventory', label: 'Inventario', icon: Package },
  { key: 'billing', label: 'Cobros y caja', icon: CreditCard },
  { key: 'ocr', label: 'Escáner OCR', icon: ScanLine },
];

export function Layout({ user, activeNav, onSelectNav, onLogout, children }: LayoutProps) {
  const roleLabel = user.role === 'podologa' ? 'Podóloga (Administradora)' : 'Asistente';

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Touch-friendly Clinical Sidebar */}
      <aside className="flex w-72 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-5">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-700 text-white shadow-sm">
              <Footprints className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-lg font-bold tracking-tight text-slate-900">
                Podología Clínica
              </h1>
              <p className="truncate text-xs font-medium text-emerald-700">
                Sistema Clínico Integral
              </p>
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1.5 p-4" aria-label="Navegación principal">
          <p className="px-3 pb-1 text-xs font-bold uppercase tracking-wider text-slate-400">
            Módulos clínicos
          </p>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelectNav(item.key)}
                className={`flex min-h-[52px] w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-base font-semibold transition ${
                  active
                    ? 'bg-emerald-700 text-white shadow-sm'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Icon className="h-5 w-5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Active user card & logout */}
        <div className="border-t border-slate-200 p-4">
          <div className="mb-3 flex items-center gap-3 rounded-xl bg-slate-50 p-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-800">
              {user.role === 'podologa' ? (
                <ShieldCheck className="h-5 w-5" />
              ) : (
                <UserCircle2 className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-slate-900">{user.nombre_completo}</p>
              <p className="truncate text-xs font-medium text-slate-500">{roleLabel}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:border-red-300 hover:bg-red-50 hover:text-red-700"
          >
            <LogOut className="h-4 w-4" />
            <span>Cerrar sesión</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
    </div>
  );
}
