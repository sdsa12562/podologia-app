import {
  BarChart3,
  Calendar,
  ChevronsLeft,
  ChevronsRight,
  CreditCard,
  FileSignature,
  Footprints,
  Lock,
  LogOut,
  Package,
  ScanLine,
  ScrollText,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UserCircle2,
  Users,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { User } from '../types';
import { isFramelessWindowsDesktop } from './TitleBar';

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

export interface SidebarBadges {
  agendaTodayPending: number;
  inventoryAlertCount: number;
  inventoryAlertCritical: boolean;
  updateAvailable?: boolean;
}

interface LayoutProps {
  user: User;
  activeNav: ActiveNavSection;
  onSelectNav: (nav: ActiveNavSection) => void;
  onOpenSettings: (initialTab?: 'appearance' | 'clinic' | 'backups' | 'security' | 'system') => void;
  onOpenQuickSearch: () => void;
  onLockScreen?: () => void;
  onLogout: () => void;
  badges?: SidebarBadges;
  customFooter?: string;
  logoSrc?: string;
  userAvatarSrc?: string | null;
  children: ReactNode;
}

interface NavItemDef {
  key: ActiveNavSection;
  label: string;
  shortLabel?: string;
  icon: typeof Users;
  adminOnly?: boolean;
}

interface NavGroupDef {
  id: string;
  label: string;
  items: NavItemDef[];
}

const NAV_GROUPS: NavGroupDef[] = [
  {
    id: 'clinica',
    label: 'Clínica',
    items: [
      { key: 'patients', label: 'Expedientes', icon: Users },
      { key: 'mapa_podal', label: 'Mapa Podal', icon: Footprints },
      { key: 'consentimiento', label: 'Carta de consentimiento', shortLabel: 'Consentimiento', icon: FileSignature },
      { key: 'agenda', label: 'Agenda e inasistencias', shortLabel: 'Agenda', icon: Calendar },
    ],
  },
  {
    id: 'operacion',
    label: 'Operación',
    items: [
      { key: 'billing', label: 'Cobros', icon: CreditCard },
      { key: 'inventory', label: 'Inventario', icon: Package },
      { key: 'ocr', label: 'Escáner OCR', icon: ScanLine },
    ],
  },
  {
    id: 'administracion',
    label: 'Administración',
    items: [
      { key: 'reports', label: 'Reportes', icon: BarChart3 },
      { key: 'logs', label: 'Bitácora (Logs)', shortLabel: 'Bitácora', icon: ScrollText, adminOnly: true },
    ],
  },
];

const SIDEBAR_COLLAPSED_KEY = 'podologia_sidebar_collapsed';

function loadSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function Layout({
  user,
  activeNav,
  onSelectNav,
  onOpenSettings,
  onOpenQuickSearch,
  onLockScreen,
  onLogout,
  badges,
  customFooter,
  logoSrc,
  userAvatarSrc,
  children,
}: LayoutProps) {
  const [collapsed, setCollapsed] = useState<boolean>(
    () => loadSidebarCollapsed() || (typeof window !== 'undefined' && window.innerWidth <= 1040)
  );
  const hasFramelessBar = isFramelessWindowsDesktop();
  const isAdmin = user.role === 'podologa';
  const roleLabel = isAdmin ? 'Podóloga (Administradora)' : 'Asistente';

  // Auto-collapse sidebar on half-screen / narrow windows (e.g., 960x680 next to WhatsApp Web)
  useEffect(() => {
    function handleResize() {
      if (window.innerWidth <= 1040) {
        setCollapsed(true);
      } else {
        setCollapsed(loadSidebarCollapsed());
      }
    }
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  function renderNavBadge(key: ActiveNavSection, active: boolean) {
    if (key === 'agenda' && badges && badges.agendaTodayPending > 0) {
      return (
        <span
          title={`${badges.agendaTodayPending} cita(s) pendiente(s) hoy`}
          className={`keep-circle inline-flex min-w-[22px] items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-extrabold tabular-nums ${
            active
              ? 'bg-white/25 text-white'
              : 'bg-emerald-100 text-emerald-800'
          }`}
        >
          {badges.agendaTodayPending}
        </span>
      );
    }

    if (key === 'inventory' && badges && badges.inventoryAlertCount > 0) {
      return (
        <span
          title={`${badges.inventoryAlertCount} artículo(s) con Stock Bajo o Por caducar`}
          className={`keep-circle inline-flex min-w-[22px] items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-extrabold tabular-nums ${
            active
              ? 'bg-white/25 text-white'
              : badges.inventoryAlertCritical
              ? 'bg-red-100 text-red-700'
              : 'bg-amber-100 text-amber-800'
          }`}
        >
          {badges.inventoryAlertCount}
        </span>
      );
    }

    return null;
  }

  return (
    <div
      className={`flex min-h-screen bg-slate-50 text-slate-900 ${hasFramelessBar ? 'pt-9' : ''}`}
    >
      {/* Touch-friendly Clinical Sidebar (viewport-locked, collapsible icon-rail, sticky bottom) */}
      <aside
        className={`sticky flex shrink-0 flex-col border-r border-slate-200 bg-white shadow-sm transition-[width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          hasFramelessBar ? 'top-9 h-[calc(100vh-36px)]' : 'top-0 h-screen'
        } ${collapsed ? 'w-20' : 'w-72'}`}
      >
        {/* Top Clinic Brand + Collapse Toggle */}
        <div
          className={`shrink-0 border-b border-slate-200 ${
            collapsed ? 'flex flex-col items-center gap-2 px-2 py-3.5' : 'px-4 py-4'
          }`}
        >
          <div className={`flex items-center ${collapsed ? 'justify-center' : 'justify-between gap-2'}`}>
            <div className="flex min-w-0 items-center gap-3">
              <img
                src={logoSrc || './assets/logo.png'}
                alt="Cuidando Tus Pies"
                className={`keep-circle shrink-0 rounded-full object-cover shadow-sm ring-2 ring-emerald-200 transition-all duration-200 ${
                  collapsed ? 'h-10 w-10' : 'h-11 w-11'
                }`}
              />
              {!collapsed && (
                <div className="min-w-0 animate-tab-enter">
                  <h1 className="truncate text-base font-extrabold tracking-tight text-slate-900">
                    Cuidando Tus Pies
                  </h1>
                  <p className="truncate text-[11px] font-semibold text-emerald-700">
                    Podología Clínica Integral
                  </p>
                </div>
              )}
            </div>

            {!collapsed && (
              <button
                type="button"
                onClick={toggleCollapsed}
                title="Contraer barra lateral"
                aria-label="Contraer barra lateral"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500 transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700"
              >
                <ChevronsLeft className="h-4 w-4" />
              </button>
            )}
          </div>

          {collapsed && (
            <button
              type="button"
              onClick={toggleCollapsed}
              title="Expandir barra lateral"
              aria-label="Expandir barra lateral"
              className="flex h-8 w-10 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500 transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700"
            >
              <ChevronsRight className="h-4 w-4" />
            </button>
          )}

          {/* Global Quick-Jump Search Trigger (Ctrl+K) */}
          <button
            type="button"
            onClick={onOpenQuickSearch}
            title="Buscar paciente o módulo (Ctrl+K)"
            className={`mt-3 flex items-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500 transition hover:border-emerald-300 hover:bg-emerald-50/70 hover:text-emerald-800 ${
              collapsed
                ? 'h-10 w-10 justify-center p-0'
                : 'min-h-[40px] w-full justify-between gap-2 px-3 py-1.5 text-left text-xs font-semibold'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <Search className="h-4 w-4 shrink-0 text-emerald-700" />
              {!collapsed && <span className="truncate">Buscar paciente...</span>}
            </span>
            {!collapsed && (
              <kbd className="shrink-0 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-500">
                Ctrl+K
              </kbd>
            )}
          </button>
        </div>

        {/* Grouped Scrollable Navigation */}
        <nav
          className={`flex-1 overflow-y-auto ${collapsed ? 'space-y-3 px-2 py-3' : 'space-y-4 p-3.5'}`}
          aria-label="Navegación principal"
        >
          {NAV_GROUPS.map((group, groupIdx) => {
            const visibleItems = group.items.filter((item) => !item.adminOnly || isAdmin);
            if (visibleItems.length === 0) return null;

            return (
              <div
                key={group.id}
                className={groupIdx > 0 ? 'border-t border-slate-100 pt-3' : ''}
              >
                {!collapsed && (
                  <p className="mb-1.5 px-3 text-[10px] font-extrabold uppercase tracking-widest text-slate-400">
                    {group.label}
                  </p>
                )}

                <div className="space-y-1">
                  {visibleItems.map((item) => {
                    const Icon = item.icon;
                    const active = activeNav === item.key;
                    const badge = renderNavBadge(item.key, active);

                    if (collapsed) {
                      const dotCount =
                        item.key === 'agenda'
                          ? badges?.agendaTodayPending ?? 0
                          : item.key === 'inventory'
                          ? badges?.inventoryAlertCount ?? 0
                          : 0;
                      const dotColor =
                        item.key === 'inventory'
                          ? badges?.inventoryAlertCritical
                            ? 'bg-red-600 text-white'
                            : 'bg-amber-500 text-white'
                          : 'bg-emerald-600 text-white';

                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => onSelectNav(item.key)}
                          title={item.label}
                          aria-label={item.label}
                          className={`relative mx-auto flex h-12 w-12 items-center justify-center rounded-xl transition-all duration-150 active:scale-[0.96] ${
                            active
                              ? 'bg-emerald-700 text-white shadow-sm'
                              : 'text-slate-600 hover:scale-105 hover:bg-slate-100 hover:text-slate-900'
                          }`}
                        >
                          {active && (
                            <span
                              aria-hidden="true"
                              className="absolute -left-2 top-2 bottom-2 w-1 rounded-r-full bg-emerald-700 transition-all duration-200"
                            />
                          )}
                          <Icon className="h-5 w-5" />
                          {dotCount > 0 && (
                            <span
                              className={`keep-circle absolute -right-1 -top-1 flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[10px] font-extrabold tabular-nums shadow-sm ${dotColor}`}
                            >
                              {dotCount > 99 ? '99+' : dotCount}
                            </span>
                          )}
                        </button>
                      );
                    }

                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => onSelectNav(item.key)}
                        className={`relative flex min-h-[46px] w-full items-center justify-between gap-2 overflow-hidden rounded-xl px-3.5 py-2 text-left text-sm font-semibold transition-all duration-150 active:scale-[0.98] ${
                          active
                            ? 'bg-emerald-700 text-white shadow-sm'
                            : 'text-slate-700 hover:translate-x-[2px] hover:bg-slate-100'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`absolute left-0 top-2 bottom-2 w-[3.5px] rounded-r-full transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                            active ? 'scale-y-100 bg-white/90 opacity-100' : 'scale-y-0 bg-emerald-600 opacity-0'
                          }`}
                        />
                        <span className="flex min-w-0 items-center gap-3">
                          <Icon className="h-[18px] w-[18px] shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {badge}
                          {item.adminOnly && (
                            <span
                              className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                                active
                                  ? 'bg-white/20 text-white'
                                  : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              Admin
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        {/* Active user card, Settings & Logout pinned at bottom */}
        <div className={`shrink-0 border-t border-slate-200 bg-white ${collapsed ? 'p-2.5' : 'p-4'}`}>
          {collapsed ? (
            <div className="flex flex-col items-center gap-2">
              <div
                title={`${user.nombre_completo} · ${roleLabel}`}
                className="keep-circle flex h-10 w-10 items-center justify-center overflow-hidden rounded-full bg-emerald-100 text-emerald-800 ring-2 ring-emerald-200/70"
              >
                {userAvatarSrc ? (
                  <img
                    src={userAvatarSrc}
                    alt={user.nombre_completo}
                    className="h-full w-full object-cover"
                  />
                ) : isAdmin ? (
                  <ShieldCheck className="h-5 w-5" />
                ) : (
                  <UserCircle2 className="h-5 w-5" />
                )}
              </div>

              {onLockScreen && (
                <button
                  type="button"
                  onClick={onLockScreen}
                  title="Bloquear pantalla (Ctrl+L)"
                  aria-label="Bloquear pantalla"
                  className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition hover:border-amber-400 hover:bg-amber-50 hover:text-amber-800"
                >
                  <Lock className="h-4 w-4" />
                </button>
              )}

              <button
                type="button"
                onClick={() => onOpenSettings()}
                title="Configuración y actualizaciones"
                aria-label="Configuración"
                className="relative flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition hover:border-emerald-400 hover:bg-emerald-50 hover:text-emerald-800"
              >
                <Settings className="h-4 w-4" />
                {badges?.updateAvailable && (
                  <span className="keep-circle absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-600 ring-2 ring-white" />
                )}
              </button>

              <button
                type="button"
                onClick={onLogout}
                title="Cerrar sesión"
                aria-label="Cerrar sesión"
                className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 transition hover:border-red-300 hover:bg-red-50 hover:text-red-700"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <>
              {isAdmin && user.using_default_passwords && (
                <button
                  type="button"
                  onClick={() => onOpenSettings('security')}
                  className="mb-2.5 flex w-full items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-left text-[11px] font-bold text-amber-950 transition hover:bg-amber-100"
                  title="Cambia las contraseñas iniciales por seguridad antes de cargar expedientes reales"
                >
                  <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700" />
                  <span className="leading-tight">
                    Clave inicial activa · Toca para cambiarla
                  </span>
                </button>
              )}

              <div className="mb-3 flex items-center gap-3 rounded-xl bg-slate-50 p-3">
                <div className="keep-circle flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-emerald-100 text-emerald-800 ring-2 ring-emerald-200/70">
                  {userAvatarSrc ? (
                    <img
                      src={userAvatarSrc}
                      alt={user.nombre_completo}
                      className="h-full w-full object-cover"
                    />
                  ) : isAdmin ? (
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
                {onLockScreen && (
                  <button
                    type="button"
                    onClick={onLockScreen}
                    title="Proteger expedientes con pantalla bloqueada (Ctrl+L)"
                    className="flex min-h-[42px] w-full items-center justify-between gap-2 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-sm font-semibold text-slate-700 transition hover:border-amber-400 hover:bg-amber-50 hover:text-amber-900"
                  >
                    <span className="flex items-center gap-2">
                      <Lock className="h-4 w-4" />
                      <span>Bloquear pantalla</span>
                    </span>
                    <kbd className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-500">
                      Ctrl+L
                    </kbd>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onOpenSettings()}
                  className="relative flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-emerald-400 hover:bg-emerald-50 hover:text-emerald-800"
                >
                  <Settings className="h-4 w-4" />
                  <span>Configuración</span>
                  {badges?.updateAvailable && (
                    <span className="keep-circle ml-1 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                      Nueva
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={onLogout}
                  className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-red-300 hover:bg-red-50 hover:text-red-700"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Cerrar sesión</span>
                </button>
              </div>
            </>
          )}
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
