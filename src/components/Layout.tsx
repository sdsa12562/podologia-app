import {
  BarChart3,
  Calendar,
  CreditCard,
  FileSignature,
  Footprints,
  LogOut,
  Package,
  ScanLine,
  ScrollText,
  Settings,
  ShieldCheck,
  UserCircle2,
  Users,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { User } from '../types';

export type ActiveNavSection =
  | 'patients'
  | 'mapa_podal'
  | 'consentimiento'
  | 'agenda'
  | 'inventory'
  | 'billing'
  | 'ocr'
  | 'reports'
  | 'logs';

interface LayoutProps {
  user: User;
  activeNav: ActiveNavSection;
  onSelectNav: (nav: ActiveNavSection) => void;
  onOpenSettings: () => void;
  onLogout: () => void;
  customFooter?: string;
  children: ReactNode;
}

const NAV_ITEMS: {
  key: ActiveNavSection;
  label: string;
  icon: typeof Users;
  adminOnly?: boolean;
}[] = [
  { key: 'patients', label: 'Expedientes', icon: Users },
  { key: 'mapa_podal', label: 'Mapa Podal', icon: Footprints },
  { key: 'consentimiento', label: 'Carta de consentimiento', icon: FileSignature },
  { key: 'inventory', label: 'Inventario', icon: Package },
  { key: 'billing', label: 'Cobros', icon: CreditCard },
  { key: 'ocr', label: 'Escáner OCR', icon: ScanLine },
  { key: 'reports', label: 'Reportes', icon: BarChart3 },
  { key: 'agenda', label: 'Agenda e inasistencias', icon: Calendar },
  { key: 'logs', label: 'Bitácora (Logs)', icon: ScrollText, adminOnly: true },
];

export function Layout({
  user,
  activeNav,
  onSelectNav,
  onOpenSettings,
  onLogout,
  customFooter,
  children,
}: LayoutProps) {
  const isAdmin = user.role === 'podologa';
  const roleLabel = isAdmin ? 'Podóloga (Administradora)' : 'Asistente';
  const visibleItems = NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin);

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Touch-friendly Clinical Sidebar (viewport-locked with sticky bottom settings/logout) */}
      <aside className="sticky top-0 flex h-screen w-72 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="shrink-0 border-b border-slate-200 px-5 py-5">
          <div className="flex items-center gap-3">
            <img
              src="./assets/logo.png"
              alt="Cuidando Tus Pies"
              className="h-12 w-12 shrink-0 rounded-full object-cover shadow-sm ring-2 ring-emerald-200"
            />
            <div className="min-w-0">
              <h1 className="truncate text-lg font-bold tracking-tight text-slate-900">
                Cuidando Tus Pies
              </h1>
              <p className="truncate text-xs font-medium text-emerald-700">
                Podología Clínica Integral
              </p>
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1.5 overflow-y-auto p-4" aria-label="Navegación principal">
          <p className="px-3 pb-1 text-xs font-bold uppercase tracking-wider text-slate-400">
            Módulos clínicos
          </p>
          {visibleItems.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelectNav(item.key)}
                className={`flex min-h-[50px] w-full items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-left text-sm font-semibold transition ${
                  active
                    ? 'bg-emerald-700 text-white shadow-sm'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="h-5 w-5 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.adminOnly && (
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                      active ? 'bg-white/20 text-white' : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    Admin
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Active user card & logout pinned at bottom */}
        <div className="shrink-0 border-t border-slate-200 bg-white p-4">
          <div className="mb-3 flex items-center gap-3 rounded-xl bg-slate-50 p-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-800">
              {isAdmin ? (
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

          <div className="space-y-2">
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-emerald-400 hover:bg-emerald-50 hover:text-emerald-800"
            >
              <Settings className="h-4 w-4" />
              <span>Configuración</span>
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-red-300 hover:bg-red-50 hover:text-red-700"
            >
              <LogOut className="h-4 w-4" />
              <span>Cerrar sesión</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
        <div className="min-w-0 flex-1">{children}</div>
        {customFooter && customFooter.trim() !== '' && (
          <footer className="border-t border-slate-200 bg-white/80 px-6 py-3 text-center text-xs font-medium text-slate-500">
            {customFooter}
          </footer>
        )}
      </main>
    </div>
  );
}
