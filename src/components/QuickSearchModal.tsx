import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Calendar,
  CreditCard,
  FileSignature,
  Footprints,
  Package,
  ScanLine,
  ScrollText,
  Search,
  Star,
  User,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import type { Patient } from '../types';
import type { ActiveNavSection } from './Layout';

interface QuickSearchModalProps {
  open: boolean;
  isAdmin: boolean;
  onClose: () => void;
  onOpenPatient: (patientId: number) => void;
  onSelectNav: (nav: ActiveNavSection) => void;
}

interface QuickModuleItem {
  key: ActiveNavSection;
  label: string;
  group: string;
  keywords: string;
  icon: typeof Users;
  adminOnly?: boolean;
}

const MODULE_ITEMS: QuickModuleItem[] = [
  { key: 'patients', label: 'Expedientes', group: 'Clínica', keywords: 'pacientes expedientes lista inicio', icon: Users },
  { key: 'mapa_podal', label: 'Mapa Podal', group: 'Clínica', keywords: 'pies podograma dorsal plantar mapa', icon: Footprints },
  { key: 'consentimiento', label: 'Carta de consentimiento', group: 'Clínica', keywords: 'firma carta consentimiento pdf', icon: FileSignature },
  { key: 'agenda', label: 'Agenda e inasistencias', group: 'Clínica', keywords: 'citas agenda calendario faltas', icon: Calendar },
  { key: 'billing', label: 'Cobros', group: 'Operación', keywords: 'caja cobros pagos tickets vip precios', icon: CreditCard },
  { key: 'inventory', label: 'Inventario', group: 'Operación', keywords: 'stock productos insumos caducidad', icon: Package },
  { key: 'ocr', label: 'Escáner OCR', group: 'Operación', keywords: 'escanear ocr foto carpetas antiguas', icon: ScanLine },
  { key: 'reports', label: 'Reportes', group: 'Administración', keywords: 'estadisticas reportes graficas inactivos', icon: BarChart3 },
  { key: 'logs', label: 'Bitácora (Logs)', group: 'Administración', keywords: 'bitacora logs auditoria historial', icon: ScrollText, adminOnly: true },
];

type ResultEntry =
  | { kind: 'patient'; patient: Patient }
  | { kind: 'module'; module: QuickModuleItem };

export function QuickSearchModal({
  open,
  isAdmin,
  onClose,
  onOpenPatient,
  onSelectNav,
}: QuickSearchModalProps) {
  const [query, setQuery] = useState('');
  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [closing, setClosing] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Map<number, HTMLButtonElement | null>>(new Map());

  function requestClose(afterClose?: () => void) {
    if (closing) return;
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setClosing(false);
      afterClose?.();
      onClose();
    }, 110);
  }

  useEffect(() => {
    if (!open) return;
    setClosing(false);
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setQuery('');
    setSelectedIndex(0);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  // Smoothly keep the keyboard-highlighted item in view when navigating with ↑ / ↓
  useEffect(() => {
    if (!open) return;
    const node = itemRefs.current.get(selectedIndex);
    node?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [open, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      apiClient
        .listPatients({ q: query.trim() || undefined })
        .then((res) => {
          if (active) {
            setPatients(res.patients.slice(0, 8));
          }
        })
        .catch(() => {
          if (active) setPatients([]);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, query.trim() ? 110 : 0);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const matchingModules = useMemo(() => {
    const allowed = MODULE_ITEMS.filter((m) => !m.adminOnly || isAdmin);
    const q = query
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (!q) return allowed.slice(0, 5);
    return allowed.filter((m) => {
      const hay = `${m.label} ${m.group} ${m.keywords}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      return hay.includes(q);
    });
  }, [query, isAdmin]);

  const entries: ResultEntry[] = useMemo(() => {
    const list: ResultEntry[] = [];
    for (const p of patients) {
      list.push({ kind: 'patient', patient: p });
    }
    for (const m of matchingModules) {
      list.push({ kind: 'module', module: m });
    }
    return list;
  }, [patients, matchingModules]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [entries.length, query]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        requestClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (entries.length > 0 ? (prev + 1) % entries.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          entries.length > 0 ? (prev - 1 + entries.length) % entries.length : 0
        );
      } else if (e.key === 'Enter' && entries[selectedIndex]) {
        e.preventDefault();
        const chosen = entries[selectedIndex];
        requestClose(() => {
          if (chosen.kind === 'patient') {
            onOpenPatient(chosen.patient.id);
          } else {
            onSelectNav(chosen.module.key);
          }
        });
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, entries, selectedIndex, closing, onClose, onOpenPatient, onSelectNav]);

  if (!open) return null;

  const patientCount = patients.length;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-start justify-center bg-slate-950/50 px-4 pt-[10vh] backdrop-blur-sm ${
        closing ? 'modal-backdrop-exit' : ''
      }`}
      role="dialog"
      aria-modal="true"
      aria-label="Búsqueda rápida de pacientes y módulos"
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div className="flex max-h-[74vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        {/* Search Bar */}
        <div className="flex items-center gap-3 border-b border-slate-200 px-5 py-4">
          <Search className="h-5 w-5 shrink-0 text-emerald-700" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar paciente por nombre o teléfono, o ir a un módulo..."
            className="w-full border-0 bg-transparent text-base font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="rounded-lg px-2 py-1 text-xs font-bold text-slate-500 hover:bg-slate-100"
            >
              Limpiar
            </button>
          )}
          <button
            type="button"
            onClick={() => requestClose()}
            aria-label="Cerrar búsqueda rápida"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto p-3">
          {/* Patients section */}
          <div className="mb-2">
            <div className="flex items-center justify-between px-3 py-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Pacientes {query.trim() ? `(${patients.length})` : '(Recientes)'}
              </span>
              {loading && <span className="text-[11px] font-medium text-slate-400">Buscando...</span>}
            </div>

            {patients.length === 0 && !loading ? (
              <p className="px-3 py-3 text-sm text-slate-500">
                No se encontraron pacientes con “{query}”.
              </p>
            ) : (
              <div className="space-y-1">
                {patients.map((p, idx) => {
                  const isSelected = selectedIndex === idx;
                  const isVip = p.es_vip === 1 || p.is_auto_vip === 1;
                  return (
                    <button
                      key={p.id}
                      ref={(el) => {
                        itemRefs.current.set(idx, el);
                      }}
                      type="button"
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => requestClose(() => onOpenPatient(p.id))}
                      className={`flex min-h-[52px] w-full items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 text-left transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                        isSelected
                          ? 'translate-x-[2px] bg-emerald-50 text-emerald-950 shadow-sm ring-1 ring-emerald-300'
                          : 'text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div
                          className={`keep-circle flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
                            isVip
                              ? 'bg-gradient-to-br from-amber-300 to-amber-500 text-amber-950'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {isVip ? <Star className="h-4 w-4 fill-current" /> : <User className="h-4 w-4" />}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-bold text-slate-900">
                              {p.apellidos}, {p.nombres}
                            </span>
                            {isVip && (
                              <span className="rounded-full bg-gradient-to-r from-amber-300 to-amber-400 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-950">
                                VIP
                              </span>
                            )}
                            {p.tiene_diabetes === 1 && (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                                <AlertTriangle className="h-2.5 w-2.5" />
                                Diabetes
                              </span>
                            )}
                          </div>
                          <p className="truncate text-xs text-slate-500">
                            {p.telefono || 'Sin teléfono'} · Exp. #{p.id}
                          </p>
                        </div>
                      </div>
                      <ArrowRight
                        className={`h-4 w-4 shrink-0 transition ${
                          isSelected ? 'translate-x-0.5 text-emerald-700' : 'text-slate-300'
                        }`}
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Modules section */}
          {matchingModules.length > 0 && (
            <div className="mt-3 border-t border-slate-100 pt-2">
              <p className="px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Ir a módulo
              </p>
              <div className="space-y-1">
                {matchingModules.map((mod, mIdx) => {
                  const globalIdx = patientCount + mIdx;
                  const isSelected = selectedIndex === globalIdx;
                  const Icon = mod.icon;
                  return (
                    <button
                      key={mod.key}
                      ref={(el) => {
                        itemRefs.current.set(globalIdx, el);
                      }}
                      type="button"
                      onMouseEnter={() => setSelectedIndex(globalIdx)}
                      onClick={() => requestClose(() => onSelectNav(mod.key))}
                      className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2 text-left transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                        isSelected
                          ? 'translate-x-[2px] bg-emerald-50 text-emerald-950 shadow-sm ring-1 ring-emerald-300'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="flex items-center gap-3">
                        <Icon className="h-4 w-4 shrink-0 text-emerald-700" />
                        <span className="text-sm font-semibold">{mod.label}</span>
                        <span className="text-[11px] font-medium text-slate-400">· {mod.group}</span>
                      </span>
                      <ArrowRight className="h-4 w-4 text-slate-300" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Keyboard hint footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-2.5 text-[11px] font-medium text-slate-500">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                ↑↓
              </kbd>{' '}
              mover
            </span>
            <span>
              <kbd className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                Enter
              </kbd>{' '}
              abrir
            </span>
            <span>
              <kbd className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                Esc
              </kbd>{' '}
              cerrar
            </span>
          </div>
          <span className="font-semibold text-emerald-700">Salto rápido</span>
        </div>
      </div>
    </div>
  );
}
