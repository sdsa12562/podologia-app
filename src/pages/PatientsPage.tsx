import {
  AlertOctagon,
  AlertTriangle,
  ArrowUpDown,
  Calendar,
  ChevronRight,
  CircleDollarSign,
  Clock,
  FileSpreadsheet,
  HeartPulse,
  LayoutList,
  Package,
  Phone,
  Pill,
  Rows3,
  Search,
  Star,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import { CsvImportModal } from '../components/CsvImportModal';
import type { ActiveNavSection } from '../components/Layout';
import { hasRealAlertText } from '../components/MedicalAlertBanner';
import { PatientForm } from '../components/PatientForm';
import { SkeletonCardList } from '../components/Skeletons';
import { toast } from '../components/ToastProvider';
import type {
  Appointment,
  InventorySummary,
  Patient,
  PatientFilter,
  PatientPayload,
  PatientSort,
  PatientSummaryCounts,
  UserRole,
} from '../types';
import { getTimeOfDayGreeting } from '../utils/themeEngine';

interface PatientsPageProps {
  currentUserRole: UserRole;
  currentUserName?: string;
  onOpenPatient: (patientId: number) => void;
  onNavigate?: (nav: ActiveNavSection) => void;
}

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

const INITIAL_SUMMARY: PatientSummaryCounts = {
  total: 0,
  active: 0,
  inactive: 0,
  diabetes: 0,
  allergies: 0,
  recurrent: 0,
  vip: 0,
  debt: 0,
  out_of_scope: 0,
};

function formatMxn(amount: number): string {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
  }).format(amount);
}

export function PatientsPage({
  currentUserRole,
  currentUserName,
  onOpenPatient,
  onNavigate,
}: PatientsPageProps) {
  const [patients, setPatients] = useState<Patient[]>([]);
  const [summary, setSummary] = useState<PatientSummaryCounts>(INITIAL_SUMMARY);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<PatientFilter>('all');
  const [activeLetter, setActiveLetter] = useState<string>('');
  const [sortBy, setSortBy] = useState<PatientSort>('az');
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showNewModal, setShowNewModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [density, setDensity] = useState<'comfortable' | 'compact'>(() => {
    try {
      return window.localStorage.getItem('podologia_patients_density') === 'compact'
        ? 'compact'
        : 'comfortable';
    } catch {
      return 'comfortable';
    }
  });

  function updateDensity(next: 'comfortable' | 'compact') {
    setDensity(next);
    try {
      window.localStorage.setItem('podologia_patients_density', next);
    } catch {
      // ignore
    }
  }

  // "Resumen de hoy" strip data (today's appointments + inventory alerts)
  const [todayAppointments, setTodayAppointments] = useState<Appointment[]>([]);
  const [inventorySummary, setInventorySummary] = useState<InventorySummary | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    const todayIso = getLocalTodayIso();
    Promise.all([
      apiClient.listAppointments({ date: todayIso }),
      apiClient.listInventory(),
    ])
      .then(([apptsRes, invRes]) => {
        if (!active) return;
        setTodayAppointments(apptsRes.appointments);
        setInventorySummary(invRes.summary);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const fetchPatients = useCallback(
    async (q: string, filter: PatientFilter, letter: string, sort: PatientSort) => {
      setError(null);
      try {
        const res = await apiClient.listPatients({ q, filter, letter, sort });
        setPatients(res.patients);
        setSummary(res.summary);
        setElapsedMs(res.elapsedMs);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'No se pudieron cargar los expedientes de pacientes.'
        );
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchPatients(searchQuery, activeFilter, activeLetter, sortBy);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [searchQuery, activeFilter, activeLetter, sortBy, fetchPatients]);

  async function handleCreatePatient(payload: PatientPayload) {
    const created = await apiClient.createPatient(payload);
    setShowNewModal(false);
    toast.success(`Expediente creado: ${created.apellidos}, ${created.nombres}`);
    onOpenPatient(created.id);
  }

  const filterChips: {
    id: PatientFilter;
    label: string;
    count: number;
    danger?: boolean;
    gold?: boolean;
  }[] = [
    { id: 'all', label: 'Todos', count: summary.total },
    { id: 'active', label: 'Activos', count: summary.active },
    { id: 'inactive', label: 'Inactivos', count: summary.inactive },
    { id: 'vip', label: 'VIP', count: summary.vip, gold: true },
    { id: 'diabetes', label: 'Diabetes', count: summary.diabetes, danger: true },
    { id: 'allergies', label: 'Alergias', count: summary.allergies, danger: true },
    { id: 'out_of_scope', label: 'Fuera de competencia', count: summary.out_of_scope, danger: true },
    { id: 'recurrent', label: 'Recurrentes', count: summary.recurrent },
    { id: 'debt', label: 'Con adeudo', count: summary.debt, danger: true },
    ...((summary.archived ?? 0) > 0
      ? [{ id: 'archived' as PatientFilter, label: 'Archivados', count: summary.archived ?? 0 }]
      : []),
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
      {/* Header Row */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">
            {getTimeOfDayGreeting(currentUserName)}
          </p>
          <h2 className="mt-0.5 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
            Expedientes de Pacientes
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Ordenados alfabéticamente por apellido · Búsqueda instantánea
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="flex min-h-[52px] items-center gap-2 rounded-2xl border border-emerald-300 bg-white px-4 py-3 text-sm font-bold text-emerald-800 shadow-sm transition hover:bg-emerald-50 active:scale-[0.98]"
            title="Importar lista de pacientes desde archivo CSV o Excel"
          >
            <FileSpreadsheet className="h-5 w-5" />
            <span>Importar CSV / Excel</span>
          </button>

          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="flex min-h-[52px] items-center gap-2.5 rounded-2xl bg-emerald-700 px-6 py-3 text-base font-bold text-white shadow-sm transition hover:bg-emerald-800 active:scale-[0.98]"
          >
            <UserPlus className="h-5 w-5" />
            <span>Nuevo paciente</span>
          </button>
        </div>
      </header>

      {/* "Resumen de hoy" Strip: Today's appointments, next upcoming patient & inventory alerts */}
      {(() => {
        const now = new Date();
        const nowHm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        const extractHm = (fh: string) => {
          const match = /(\d{2}:\d{2})/.exec(fh);
          return match ? match[1] : '00:00';
        };
        const activeToday = todayAppointments.filter(
          (a) => a.estado !== 'cancelo' && a.estado !== 'no_asistio'
        );
        const upcomingToday = activeToday
          .filter((a) => a.estado === 'programada' && extractHm(a.fecha_hora) >= nowHm)
          .sort((a, b) => a.fecha_hora.localeCompare(b.fecha_hora));
        const nextAppt =
          upcomingToday[0] ??
          activeToday.find((a) => a.estado === 'programada') ??
          null;
        const lowStockAlerts = (inventorySummary?.low_stock ?? 0) + (inventorySummary?.out_of_stock ?? 0);
        const expAlerts = (inventorySummary?.expiring_soon ?? 0) + (inventorySummary?.expired ?? 0);
        const totalInvAlerts = lowStockAlerts + expAlerts;

        return (
          <section className="grid grid-cols-1 gap-3 rounded-3xl border border-emerald-200 bg-emerald-50/70 p-4 shadow-sm md:grid-cols-3">
            <button
              type="button"
              onClick={() => onNavigate?.('agenda')}
              className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-white px-4 py-3 text-left transition hover:border-emerald-400"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-800">
                <Calendar className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700">
                  Resumen de hoy
                </p>
                <p className="truncate text-sm font-extrabold text-slate-900">
                  {activeToday.length} cita(s) agendada(s) hoy
                </p>
              </div>
            </button>

            <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-800">
                <Clock className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                  Próxima cita
                </p>
                {nextAppt ? (
                  nextAppt.patient_id ? (
                    <button
                      type="button"
                      onClick={() => onOpenPatient(nextAppt.patient_id!)}
                      className="block w-full truncate text-left text-sm font-extrabold text-slate-900 hover:text-emerald-700 hover:underline"
                    >
                      {extractHm(nextAppt.fecha_hora)} · {nextAppt.patient_apellidos ?? 'Paciente'},{' '}
                      {nextAppt.patient_nombres ?? ''}
                    </button>
                  ) : (
                    <p className="truncate text-sm font-extrabold text-slate-900">
                      {extractHm(nextAppt.fecha_hora)} · {nextAppt.motivo || 'Cita programada'}
                    </p>
                  )
                ) : (
                  <p className="truncate text-sm font-semibold text-slate-500">
                    Sin citas pendientes hoy
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => onNavigate?.('inventory')}
              className={`flex items-center gap-3 rounded-2xl border px-4 py-3 text-left transition ${
                totalInvAlerts > 0
                  ? 'border-amber-300 bg-amber-50 hover:border-amber-400'
                  : 'border-slate-200 bg-white hover:border-emerald-300'
              }`}
            >
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  totalInvAlerts > 0
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-emerald-100 text-emerald-800'
                }`}
              >
                <Package className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                  Inventario y caducidad
                </p>
                <p
                  className={`truncate text-sm font-extrabold ${
                    totalInvAlerts > 0 ? 'text-amber-950' : 'text-emerald-900'
                  }`}
                >
                  {totalInvAlerts > 0
                    ? `${lowStockAlerts} stock bajo · ${expAlerts} por caducar`
                    : 'Inventario sin alertas'}
                </p>
              </div>
            </button>
          </section>
        );
      })()}

      {/* Instant Search Bar + Filter Chips */}
      <section className="space-y-4 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar por apellido, nombre o teléfono..."
            aria-label="Buscar paciente por apellido, nombre o teléfono"
            className="min-h-[54px] w-full rounded-2xl border-2 border-slate-200 bg-slate-50 pl-12 pr-28 text-base font-medium text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-100"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
              className="absolute right-2.5 top-1/2 flex min-h-[40px] -translate-y-1/2 items-center gap-1 rounded-xl bg-slate-200 px-3 text-xs font-bold text-slate-700 hover:bg-slate-300"
            >
              <X className="h-4 w-4" />
              <span>Limpiar</span>
            </button>
          )}
        </div>

        {/* Filter Chips */}
        <div className="flex flex-wrap gap-2">
          {filterChips.map((chip) => {
            const isSelected = activeFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setActiveFilter(chip.id)}
                className={`flex min-h-[44px] items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-semibold transition ${
                  isSelected
                    ? chip.danger
                      ? 'border-red-700 bg-red-700 text-white'
                      : chip.gold
                        ? 'border-amber-500 bg-gradient-to-r from-amber-400 via-yellow-400 to-amber-500 text-amber-950 shadow-sm'
                        : 'border-emerald-700 bg-emerald-700 text-white'
                    : chip.gold
                      ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span>{chip.label}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                    isSelected
                      ? chip.gold
                        ? 'bg-amber-950/15 text-amber-950'
                        : 'bg-white/20 text-white'
                      : chip.danger && chip.count > 0
                        ? 'bg-red-100 text-red-700'
                        : chip.gold && chip.count > 0
                          ? 'bg-amber-200 text-amber-950'
                          : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {chip.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Alphabetical A-Z Quick Jump */}
        <div className="flex items-center gap-1 overflow-x-auto pb-1 pt-1" aria-label="Índice alfabético">
          <button
            type="button"
            onClick={() => setActiveLetter('')}
            className={`min-h-[38px] shrink-0 rounded-lg px-3 text-xs font-bold transition ${
              activeLetter === ''
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Todas
          </button>
          {ALPHABET.map((letter) => (
            <button
              key={letter}
              type="button"
              onClick={() => setActiveLetter((prev) => (prev === letter ? '' : letter))}
              className={`flex h-[38px] w-[36px] shrink-0 items-center justify-center rounded-lg text-xs font-bold transition ${
                activeLetter === letter
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : 'bg-slate-100 text-slate-600 hover:bg-emerald-50 hover:text-emerald-800'
              }`}
            >
              {letter}
            </button>
          ))}
        </div>
      </section>

      {/* Results Count Bar + Row Density Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-sm text-slate-600">
        <p className="font-semibold">
          {loading
            ? 'Cargando expedientes...'
            : patients.length === 1
              ? '1 expediente encontrado'
              : `${patients.length} expedientes encontrados`}
          {activeLetter ? ` · Apellido con "${activeLetter}"` : ''}
        </p>
        <div className="flex flex-wrap items-center gap-2.5">
          {elapsedMs !== null && !loading && (
            <span className="font-mono text-xs text-slate-400">Búsqueda en {elapsedMs} ms</span>
          )}
          <div className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1 shadow-sm">
            <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <label htmlFor="patients-sort-select" className="sr-only">
              Ordenar expedientes
            </label>
            <select
              id="patients-sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as PatientSort)}
              className="bg-transparent pr-1 text-xs font-bold text-slate-700 focus:outline-none"
            >
              <option value="az">Orden: A → Z</option>
              <option value="za">Orden: Z → A</option>
              <option value="newest">Más recientes</option>
              <option value="oldest">Más antiguos</option>
            </select>
          </div>
          <div
            className="inline-flex items-center rounded-xl border border-slate-200 bg-white p-0.5 shadow-sm"
            role="group"
            aria-label="Densidad de filas"
          >
            <button
              type="button"
              onClick={() => updateDensity('comfortable')}
              title="Vista cómoda"
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                density === 'comfortable'
                  ? 'bg-emerald-700 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <LayoutList className="h-3.5 w-3.5" />
              <span>Cómoda</span>
            </button>
            <button
              type="button"
              onClick={() => updateDensity('compact')}
              title="Vista compacta para listas largas"
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                density === 'compact'
                  ? 'bg-emerald-700 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Rows3 className="h-3.5 w-3.5" />
              <span>Compacta</span>
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-red-300 bg-red-50 p-4 text-sm font-semibold text-red-800"
        >
          {error}
        </div>
      )}

      {/* Patient Directory List */}
      {loading ? (
        <SkeletonCardList rows={6} />
      ) : patients.length === 0 ? (
        <div className="rounded-3xl border border-slate-200/90 bg-white p-10 text-center shadow-sm">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70">
            <Users className="h-7 w-7" />
          </div>
          <h3 className="text-lg font-bold text-slate-900">
            {searchQuery || activeFilter !== 'all' || activeLetter
              ? 'No hay pacientes que coincidan con tu búsqueda'
              : 'Aún no hay pacientes registrados'}
          </h3>
          <p className="mt-1 text-sm text-slate-500">
            {searchQuery || activeFilter !== 'all' || activeLetter
              ? 'Prueba limpiando los filtros o registra un nuevo expediente.'
              : 'Crea el primer expediente clínico o importa tu directorio CSV para comenzar.'}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            {(searchQuery || activeFilter !== 'all' || activeLetter) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setActiveFilter('all');
                  setActiveLetter('');
                }}
                className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Mostrar todos los pacientes
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowNewModal(true)}
              className="flex min-h-[48px] items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-800"
            >
              <UserPlus className="h-4 w-4" />
              <span>Registrar paciente</span>
            </button>
          </div>
        </div>
      ) : (
        <div
          key={`${sortBy}-${activeFilter}-${activeLetter}`}
          className={`animate-list-reorder ${density === 'compact' ? 'space-y-1.5' : 'space-y-3'}`}
        >
          {patients.map((patient) => {
            const hasDiabetes = patient.tiene_diabetes === 1;
            const hasAnticoag = patient.toma_anticoagulantes === 1;
            const hasHypertension = patient.tiene_hipertension === 1;
            const hasAllergies = hasRealAlertText(patient.alergias_medicamentos);
            const isOutOfScope = patient.fuera_de_competencia === 1;
            const hasDebt = patient.saldo_pendiente > 0;
            const isVip = patient.es_vip === 1;
            const isActiveExpediente = patient.estado_expediente === 'activo';

            return (
              <button
                key={patient.id}
                type="button"
                onClick={() => onOpenPatient(patient.id)}
                className={`card-hover-lift group flex w-full flex-col justify-between rounded-2xl border bg-white text-left shadow-sm hover:border-emerald-500 hover:shadow-md active:scale-[0.995] sm:flex-row sm:items-center ${
                  density === 'compact' ? 'gap-2 px-4 py-2.5' : 'gap-3 p-4 sm:p-5'
                } ${
                  isOutOfScope
                    ? 'border-red-300 bg-red-50/30'
                    : isVip
                      ? 'border-amber-400 bg-gradient-to-r from-amber-50/40 via-white to-yellow-50/30'
                      : 'border-slate-200/90'
                }`}
              >
                <div className={density === 'compact' ? 'min-w-0 space-y-1' : 'min-w-0 space-y-2'}>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <h3
                      className={`font-extrabold text-slate-900 group-hover:text-emerald-800 ${
                        density === 'compact' ? 'text-sm' : 'text-lg'
                      }`}
                    >
                      {patient.apellidos},{' '}
                      <span className="font-semibold text-slate-700">{patient.nombres}</span>
                    </h3>
                    {patient.edad !== null && (
                      <span className="text-sm font-medium text-slate-500">
                        {patient.edad} años
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                        isActiveExpediente
                          ? 'bg-emerald-100 text-emerald-900'
                          : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isActiveExpediente ? 'bg-emerald-600' : 'bg-slate-500'
                        }`}
                      />
                      {isActiveExpediente ? 'Activo' : 'Inactivo'}
                    </span>
                    {isVip && (
                      <span className="animate-vip-sheen inline-flex items-center gap-1 rounded-full border border-amber-500 bg-gradient-to-r from-amber-300 via-yellow-300 to-amber-400 px-2.5 py-0.5 text-xs font-extrabold text-amber-950 shadow-sm">
                        <Star className="h-3.5 w-3.5 fill-amber-700 text-amber-800" />
                        VIP
                      </span>
                    )}
                    {patient.es_recurrente === 1 && (
                      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-900">
                        Recurrente
                      </span>
                    )}
                    {patient.archivado === 1 && (
                      <span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-bold text-slate-700">
                        Archivado
                      </span>
                    )}
                  </div>

                  {/* Contact + Responsible hint */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">
                    <span className="inline-flex items-center gap-1.5">
                      <Phone className="h-4 w-4 text-slate-400" />
                      {patient.telefono || 'Sin teléfono'}
                    </span>
                    {patient.responsable_nombre && (
                      <span className="text-xs font-medium text-slate-500">
                        Responsable: {patient.responsable_nombre}
                        {patient.responsable_parentesco
                          ? ` (${patient.responsable_parentesco})`
                          : ''}
                      </span>
                    )}
                  </div>

                  {/* High-contrast medical risk chips */}
                  {(isOutOfScope ||
                    hasDiabetes ||
                    hasAnticoag ||
                    patient.tiene_leucemia === 1 ||
                    hasHypertension ||
                    hasAllergies ||
                    hasDebt) && (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {isOutOfScope && (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-red-700 px-2.5 py-1 text-xs font-extrabold text-white">
                          <AlertOctagon className="h-3.5 w-3.5" />
                          Fuera de competencia
                        </span>
                      )}
                      {hasDiabetes && (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-red-100 px-2.5 py-1 text-xs font-bold text-red-900">
                          <AlertTriangle className="h-3.5 w-3.5 text-red-700" />
                          Diabetes
                          {patient.diabetes_detalle ? ` (${patient.diabetes_detalle})` : ''}
                        </span>
                      )}
                      {hasAnticoag && (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-xs font-extrabold text-white">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Anticoagulantes
                          {patient.anticoagulantes_detalle
                            ? `: ${patient.anticoagulantes_detalle}`
                            : ''}
                        </span>
                      )}
                      {hasAllergies && (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-white px-2.5 py-1 text-xs font-bold text-red-800">
                          <Pill className="h-3.5 w-3.5 text-red-600" />
                          Alergia: {patient.alergias_medicamentos}
                        </span>
                      )}
                      {patient.tiene_leucemia === 1 && (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-purple-700 px-2.5 py-1 text-xs font-extrabold text-white">
                          <AlertOctagon className="h-3.5 w-3.5" />
                          LEUCEMIA{patient.leucemia_detalle ? `: ${patient.leucemia_detalle}` : ''}
                        </span>
                      )}
                      {hasHypertension && (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-rose-100 px-2.5 py-1 text-xs font-bold text-rose-900">
                          <HeartPulse className="h-3.5 w-3.5 text-rose-700" />
                          Hipertensión
                          {patient.hipertension_detalle ? `: ${patient.hipertension_detalle}` : ''}
                        </span>
                      )}
                      {hasDebt && (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-xs font-bold text-white">
                          <CircleDollarSign className="h-3.5 w-3.5" />
                          Adeudo: {formatMxn(patient.saldo_pendiente)}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2 self-end text-sm font-bold text-emerald-700 sm:self-center">
                  <span>Abrir expediente</span>
                  <ChevronRight className="h-5 w-5 transition group-hover:translate-x-0.5" />
                </div>
              </button>
            );
          })}
        </div>
      )}

      {showNewModal && (
        <PatientForm
          currentUserRole={currentUserRole}
          onOpenExistingPatient={(existingId) => {
            setShowNewModal(false);
            onOpenPatient(existingId);
          }}
          onSubmit={handleCreatePatient}
          onCancel={() => setShowNewModal(false)}
        />
      )}

      <CsvImportModal
        open={showImportModal}
        onClose={() => setShowImportModal(false)}
        onImported={(count) => {
          toast.success(`${count} expediente(s) importado(s) correctamente.`);
          void fetchPatients(searchQuery, activeFilter, activeLetter, sortBy);
        }}
      />
    </div>
  );
}
