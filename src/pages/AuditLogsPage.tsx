import {
  Clock,
  Lock,
  RefreshCw,
  ScrollText,
  Search,
  ShieldCheck,
  UserCircle2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import { SkeletonTableRows } from '../components/Skeletons';
import type { ActivityLog, ActivityLogsResponse, User } from '../types';

const MODULE_META: Record<string, { label: string; badgeClass: string }> = {
  auth: { label: 'Sesión', badgeClass: 'bg-slate-200 text-slate-800' },
  patients: { label: 'Expedientes', badgeClass: 'bg-emerald-100 text-emerald-900' },
  visits: { label: 'Consultas', badgeClass: 'bg-teal-100 text-teal-900' },
  podograma: { label: 'Mapa Podal', badgeClass: 'bg-cyan-100 text-cyan-900' },
  appointments: { label: 'Agenda', badgeClass: 'bg-sky-100 text-sky-900' },
  inventory: { label: 'Inventario', badgeClass: 'bg-amber-100 text-amber-900' },
  billing: { label: 'Cobros y caja', badgeClass: 'bg-violet-100 text-violet-900' },
  documents: { label: 'Documentos / OCR', badgeClass: 'bg-rose-100 text-rose-900' },
};

const MODULE_OPTIONS = [
  { key: 'all', label: 'Todos los módulos' },
  { key: 'auth', label: 'Sesión' },
  { key: 'patients', label: 'Expedientes' },
  { key: 'visits', label: 'Consultas' },
  { key: 'podograma', label: 'Mapa Podal' },
  { key: 'appointments', label: 'Agenda' },
  { key: 'inventory', label: 'Inventario' },
  { key: 'billing', label: 'Cobros y caja' },
  { key: 'documents', label: 'Documentos / OCR' },
];

interface AuditLogsPageProps {
  currentUser: User;
}

export function AuditLogsPage({ currentUser }: AuditLogsPageProps) {
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [summary, setSummary] = useState<ActivityLogsResponse['summary']>({
    total_all: 0,
    today_count: 0,
    podologa_count: 0,
    asistente_count: 0,
    filtered_count: 0,
  });
  const [moduleFilter, setModuleFilter] = useState('all');
  const [userFilter, setUserFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    if (currentUser.role !== 'podologa') return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.listActivityLogs({
        module: moduleFilter,
        username: userFilter,
        from: fromDate || undefined,
        to: toDate || undefined,
        q: searchQuery.trim() || undefined,
        limit: 300,
      });
      setLogs(data.logs);
      setSummary(data.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la bitácora de actividad.');
    } finally {
      setLoading(false);
    }
  }, [currentUser.role, moduleFilter, userFilter, fromDate, toDate, searchQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadLogs();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loadLogs]);

  if (currentUser.role !== 'podologa') {
    return (
      <div className="mx-auto max-w-2xl p-8">
        <div className="rounded-3xl border border-red-200 bg-white p-10 text-center shadow-sm">
          <Lock className="mx-auto h-10 w-10 text-red-600" />
          <h2 className="mt-4 text-xl font-extrabold text-slate-900">Acceso solo para administradora</h2>
          <p className="mt-2 text-sm text-slate-600">
            La bitácora de actividad del sistema solo puede ser consultada por la cuenta de{' '}
            <strong>Dinorah Salas Blancarte</strong>.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">
            Solo Administradora • Auditoría Completa
          </p>
          <h2 className="mt-0.5 flex items-center gap-2.5 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
            <ScrollText className="h-7 w-7 text-emerald-700" />
            <span>Bitácora de actividad (Logs)</span>
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Registro cronológico con día y hora exacta de todo lo que sucede y se modifica en la
            clínica.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadLogs()}
          className="inline-flex min-h-[46px] items-center gap-2 rounded-2xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 shadow-sm hover:bg-slate-50"
        >
          <RefreshCw className="h-4 w-4" />
          <span>Actualizar</span>
        </button>
      </header>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
          <p className="text-xs font-bold text-emerald-800">Movimientos hoy</p>
          <p className="mt-1 text-2xl font-extrabold text-emerald-950">{summary.today_count}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-bold text-slate-500">Total registrados</p>
          <p className="mt-1 text-2xl font-extrabold text-slate-900">{summary.total_all}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-bold text-slate-500">Por Podóloga (Admin)</p>
          <p className="mt-1 text-2xl font-extrabold text-emerald-800">{summary.podologa_count}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-bold text-slate-500">Por Asistente</p>
          <p className="mt-1 text-2xl font-extrabold text-sky-800">{summary.asistente_count}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="relative md:col-span-5">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar por acción, paciente, folio, producto o usuario..."
              className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3 text-sm focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <select
            value={userFilter}
            onChange={(e) => setUserFilter(e.target.value)}
            className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold md:col-span-2"
          >
            <option value="all">Todos los usuarios</option>
            <option value="podologa">Podóloga (Admin)</option>
            <option value="asistente">Asistente</option>
          </select>

          <div className="flex items-center gap-2 md:col-span-5">
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="min-h-[44px] flex-1 rounded-xl border border-slate-300 px-3 text-xs font-bold"
              title="Desde fecha"
            />
            <span className="text-xs font-bold text-slate-400">a</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="min-h-[44px] flex-1 rounded-xl border border-slate-300 px-3 text-xs font-bold"
              title="Hasta fecha"
            />
            {(fromDate || toDate || searchQuery || moduleFilter !== 'all' || userFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setFromDate('');
                  setToDate('');
                  setSearchQuery('');
                  setModuleFilter('all');
                  setUserFilter('all');
                }}
                className="min-h-[44px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-600 hover:bg-slate-100"
              >
                Limpiar
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {MODULE_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setModuleFilter(opt.key)}
              className={`min-h-[36px] rounded-xl border px-3 text-xs font-bold transition ${
                moduleFilter === opt.key
                  ? 'border-emerald-700 bg-emerald-700 text-white'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
        >
          {error}
        </div>
      )}

      {/* Chronological Activity Log Feed */}
      <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-5 py-3.5 text-xs font-bold uppercase tracking-wider text-slate-500">
          Mostrando {logs.length} evento(s) más recientes
        </div>

        {loading ? (
          <div className="p-4">
            <SkeletonTableRows rows={6} />
          </div>
        ) : logs.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No se encontraron registros con estos filtros.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {logs.map((entry) => {
              const mod = MODULE_META[entry.module] ?? {
                label: entry.module,
                badgeClass: 'bg-slate-100 text-slate-700',
              };
              const isAdminUser = entry.user_role === 'podologa';
              const [datePart, timePart] = entry.created_at.split(' ');

              return (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5 transition hover:bg-slate-50/70"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-lg px-2 py-0.5 text-[11px] font-bold ${mod.badgeClass}`}>
                        {mod.label}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                        {isAdminUser ? (
                          <ShieldCheck className="h-3 w-3 text-emerald-700" />
                        ) : (
                          <UserCircle2 className="h-3 w-3 text-sky-700" />
                        )}
                        {entry.user_name || entry.username || 'Sistema'}
                      </span>
                      <span className="rounded bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-500">
                        {entry.action}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-slate-900">{entry.summary}</p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700">
                    <Clock className="h-3.5 w-3.5 text-slate-500" />
                    <span>{datePart}</span>
                    {timePart && <span className="text-emerald-800">{timePart}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
