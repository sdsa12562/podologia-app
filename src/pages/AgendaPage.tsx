import {
  AlertTriangle,
  Ban,
  BookOpen,
  Calendar,
  CalendarCheck2,
  CalendarClock,
  CalendarPlus,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  ExternalLink,
  FolderOpen,
  Link2,
  MessageCircle,
  Phone,
  RefreshCw,
  Save,
  Search,
  Star,
  Stethoscope,
  Trash2,
  Upload,
  UserX,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import { AppointmentFormModal } from '../components/AppointmentFormModal';
import { SetupGuidesModal } from '../components/SetupGuidesModal';
import { SkeletonCardList } from '../components/Skeletons';
import { useSlidingTabIndicator } from '../hooks/useSlidingTabIndicator';
import { openWhatsAppChat } from '../utils/whatsapp';
import type {
  AbsencesReportResponse,
  Appointment,
  AppointmentPayload,
  AppointmentStatus,
  AppointmentSummaryCounts,
  RecurrentDueResponse,
  User,
} from '../types';

type AgendaTab = 'schedule' | 'absences' | 'recurrent';
type RangeMode = 'day' | 'week' | '1m' | '2m' | '3m';

function getRangeEndIso(startIso: string, mode: RangeMode): string {
  if (mode === 'day') return startIso;
  if (mode === 'week') return addDaysIso(startIso, 6);
  const months = mode === '1m' ? 1 : mode === '2m' ? 2 : 3;
  const [y, m, d] = startIso.split('-').map(Number);
  const dt = new Date(y, m - 1 + months, d);
  dt.setDate(dt.getDate() - 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function shiftRangeDate(startIso: string, mode: RangeMode, direction: -1 | 1): string {
  if (mode === 'day') return addDaysIso(startIso, direction);
  if (mode === 'week') return addDaysIso(startIso, direction * 7);
  const months = mode === '1m' ? 1 : mode === '2m' ? 2 : 3;
  const [y, m, d] = startIso.split('-').map(Number);
  const dt = new Date(y, m - 1 + direction * months, d);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

const STATUS_META: Record<
  AppointmentStatus,
  { label: string; badgeClass: string; borderClass: string }
> = {
  programada: {
    label: 'Programada',
    badgeClass: 'bg-sky-100 text-sky-900 border-sky-300',
    borderClass: 'border-l-sky-500',
  },
  asistio: {
    label: 'Asistió',
    badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300',
    borderClass: 'border-l-emerald-600',
  },
  no_asistio: {
    label: 'No asistió',
    badgeClass: 'bg-red-100 text-red-900 border-red-300',
    borderClass: 'border-l-red-600',
  },
  cancelo: {
    label: 'Canceló',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
    borderClass: 'border-l-amber-500',
  },
};

const ORIGIN_LABELS: Record<string, string> = {
  confirmafy: 'Confirmafy',
  whatsapp: 'WhatsApp',
  telefono: 'Teléfono',
  presencial: 'Presencial',
  otro: 'Otro',
};

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function formatDateLongEs(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return isoDate;
  }
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Intl.DateTimeFormat('es-MX', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(y, m - 1, d));
}

function formatShortDateEs(isoDate: string | null): string {
  if (!isoDate) return 'Sin fecha';
  const dayPart = isoDate.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayPart)) return isoDate;
  const [y, m, d] = dayPart.split('-').map(Number);
  return new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(y, m - 1, d));
}

function formatTime(fechaHora: string): string {
  if (fechaHora.length >= 16) {
    return fechaHora.slice(11, 16);
  }
  return fechaHora;
}

function openExternal(url: string) {
  if (window.podologiaAPI?.openExternalUrl) {
    void window.podologiaAPI.openExternalUrl(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

function buildConfirmafyGoogleCalUrl(appt: Appointment, clinicAddress?: string): string {
  const datePart = appt.fecha_hora.slice(0, 10);
  const timePart = appt.fecha_hora.slice(11, 16) || '10:00';
  const [y, m, d] = datePart.split('-').map(Number);
  const [hh, mm] = timePart.split(':').map(Number);
  const startStr = `${datePart.replace(/-/g, '')}T${timePart.replace(':', '')}00`;
  const endDt = new Date(y, m - 1, d, hh, mm + 45);
  const endStr = `${endDt.getFullYear()}${String(endDt.getMonth() + 1).padStart(2, '0')}${String(
    endDt.getDate()
  ).padStart(2, '0')}T${String(endDt.getHours()).padStart(2, '0')}${String(
    endDt.getMinutes()
  ).padStart(2, '0')}00`;

  const patientName = appt.patient_apellidos
    ? `${appt.patient_nombres ?? ''} ${appt.patient_apellidos}`.trim()
    : 'Paciente';
  const phoneDigits = (appt.patient_telefono || '').replace(/\D/g, '');
  const phoneForConfirmafy = phoneDigits.length === 10 ? `+52${phoneDigits}` : appt.patient_telefono || '';

  // Confirmafy reads the client's name & WhatsApp number from Google Calendar event title/details
  const title = `${patientName}${phoneForConfirmafy ? ` ${phoneForConfirmafy}` : ''} - Cuidando Tus Pies`;
  const details = [
    `Paciente: ${patientName}`,
    phoneForConfirmafy ? `WhatsApp: ${phoneForConfirmafy}` : '',
    appt.motivo ? `Motivo: ${appt.motivo}` : 'Consulta podológica',
    appt.notas ? `Notas: ${appt.notas}` : '',
    'Clínica: Cuidando Tus Pies (Podología Clínica)',
  ]
    .filter(Boolean)
    .join('\n');

  const locationText = clinicAddress?.trim()
    ? `Cuidando Tus Pies - ${clinicAddress.trim()}`
    : 'Cuidando Tus Pies - Independencia y Constitución local 13, Plaza Aztlán';

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${startStr}/${endStr}`,
    details,
    location: locationText,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

interface AgendaPageProps {
  currentUser: User;
  onOpenPatient: (patientId: number) => void;
  onStartVisitForAppointment: (patientId: number, appointmentId: number) => void;
}

export function AgendaPage({
  currentUser,
  onOpenPatient,
  onStartVisitForAppointment,
}: AgendaPageProps) {
  const [activeTab, setActiveTab] = useState<AgendaTab>('schedule');
  const { listRef: agendaTabsRef, indicator: agendaTabBar } = useSlidingTabIndicator(activeTab);
  const [rangeMode, setRangeMode] = useState<RangeMode>('day');
  const [selectedDate, setSelectedDate] = useState<string>(getLocalTodayIso());
  const [statusFilter, setStatusFilter] = useState<AppointmentStatus | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [summary, setSummary] = useState<AppointmentSummaryCounts>({
    total: 0,
    programada: 0,
    asistio: 0,
    no_asistio: 0,
    cancelo: 0,
  });
  const [loadingSchedule, setLoadingSchedule] = useState(true);

  const [absenceDays, setAbsenceDays] = useState(90);
  const [absencesReport, setAbsencesReport] = useState<AbsencesReportResponse | null>(null);
  const [loadingAbsences, setLoadingAbsences] = useState(false);

  const [recurrentDue, setRecurrentDue] = useState<RecurrentDueResponse | null>(null);
  const [loadingRecurrent, setLoadingRecurrent] = useState(false);

  const [error, setError] = useState<string | null>(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAppt, setEditingAppt] = useState<Appointment | null>(null);
  const [presetPatient, setPresetPatient] = useState<{
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
  } | null>(null);
  const [presetMotivo, setPresetMotivo] = useState<string | undefined>(undefined);
  const [confirmDeleteAppt, setConfirmDeleteAppt] = useState<Appointment | null>(null);
  const [deletingAppt, setDeletingAppt] = useState(false);

  // Confirmafy integration & clinic metadata state
  const [confirmafyOpen, setConfirmafyOpen] = useState(false);
  const [confirmafyGuideOpen, setConfirmafyGuideOpen] = useState(false);
  const [confirmafyDashboardUrl, setConfirmafyDashboardUrl] = useState('https://app.confirmafy.com');
  const [confirmafyIcalUrl, setConfirmafyIcalUrl] = useState('');
  const [clinicAddress, setClinicAddress] = useState('');
  const [savingConfirmafyCfg, setSavingConfirmafyCfg] = useState(false);
  const [syncingConfirmafy, setSyncingConfirmafy] = useState(false);
  const [confirmafyNotice, setConfirmafyNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const confirmafyFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    apiClient
      .getSettings()
      .then((res) => {
        if (res.settings.confirmafy_dashboard_url) {
          setConfirmafyDashboardUrl(res.settings.confirmafy_dashboard_url);
        }
        if (res.settings.confirmafy_ical_url) {
          setConfirmafyIcalUrl(res.settings.confirmafy_ical_url);
        }
        if (res.settings.clinic_address) {
          setClinicAddress(res.settings.clinic_address);
        }
      })
      .catch(() => undefined);
  }, []);

  async function handleSaveConfirmafyConfig() {
    setSavingConfirmafyCfg(true);
    setConfirmafyNotice(null);
    try {
      const res = await apiClient.updateSettings({
        confirmafy_dashboard_url: confirmafyDashboardUrl.trim() || 'https://app.confirmafy.com',
        confirmafy_ical_url: confirmafyIcalUrl.trim(),
      });
      setConfirmafyDashboardUrl(
        res.settings.confirmafy_dashboard_url || 'https://app.confirmafy.com'
      );
      setConfirmafyIcalUrl(res.settings.confirmafy_ical_url || '');
      setConfirmafyNotice({
        type: 'success',
        text: 'Enlace de Confirmafy guardado. Ya puedes sincronizar tus citas en 1 clic.',
      });
    } catch (err) {
      setConfirmafyNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar la configuración de Confirmafy.',
      });
    } finally {
      setSavingConfirmafyCfg(false);
    }
  }

  async function handleSyncConfirmafyUrl() {
    setSyncingConfirmafy(true);
    setConfirmafyNotice(null);
    try {
      if (confirmafyIcalUrl.trim()) {
        await apiClient.updateSettings({ confirmafy_ical_url: confirmafyIcalUrl.trim() });
      }
      const stats = await apiClient.syncConfirmafy({
        ical_url: confirmafyIcalUrl.trim() || undefined,
        days_back: 45,
      });
      setConfirmafyNotice({
        type: 'success',
        text: `Sincronización completada: ${stats.imported} cita(s) nueva(s), ${stats.updated} actualizada(s), ${stats.matchedPatients} vinculada(s) automáticamente a expedientes.`,
      });
      await Promise.all([loadSchedule(), loadRecurrent()]);
    } catch (err) {
      setConfirmafyNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'No se pudo sincronizar con el calendario de Confirmafy.',
      });
    } finally {
      setSyncingConfirmafy(false);
    }
  }

  async function handleImportConfirmafyFile(file: File | undefined) {
    if (!file) return;
    setSyncingConfirmafy(true);
    setConfirmafyNotice(null);
    try {
      const content = await file.text();
      const format = file.name.toLowerCase().endsWith('.csv') ? 'csv' : 'ics';
      const stats = await apiClient.syncConfirmafy({ content, format, days_back: 120 });
      setConfirmafyNotice({
        type: 'success',
        text: `Archivo importado (${file.name}): ${stats.imported} cita(s) nueva(s), ${stats.updated} actualizada(s), ${stats.matchedPatients} paciente(s) vinculado(s).`,
      });
      await Promise.all([loadSchedule(), loadRecurrent()]);
    } catch (err) {
      setConfirmafyNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo importar el archivo.',
      });
    } finally {
      setSyncingConfirmafy(false);
    }
  }

  async function handleExportAgendaIcs() {
    try {
      const blob = await apiClient.fetchAppointmentsIcsBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `citas-cuidando-tus-pies-${getLocalTodayIso()}.ics`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setConfirmafyNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo exportar la agenda .ics.',
      });
    }
  }

  const loadSchedule = useCallback(async () => {
    setLoadingSchedule(true);
    setError(null);
    try {
      const params =
        rangeMode === 'day'
          ? {
              date: selectedDate,
              estado: statusFilter,
              q: searchQuery.trim() || undefined,
            }
          : {
              from: selectedDate,
              to: getRangeEndIso(selectedDate, rangeMode),
              estado: statusFilter,
              q: searchQuery.trim() || undefined,
            };
      const data = await apiClient.listAppointments(params);
      setAppointments(data.appointments);
      setSummary(data.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la agenda.');
    } finally {
      setLoadingSchedule(false);
    }
  }, [rangeMode, selectedDate, statusFilter, searchQuery]);

  const loadAbsences = useCallback(async () => {
    setLoadingAbsences(true);
    setError(null);
    try {
      const data = await apiClient.getAbsencesReport(absenceDays);
      setAbsencesReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el reporte de inasistencias.');
    } finally {
      setLoadingAbsences(false);
    }
  }, [absenceDays]);

  const loadRecurrent = useCallback(async () => {
    setLoadingRecurrent(true);
    setError(null);
    try {
      const data = await apiClient.getRecurrentDue();
      setRecurrentDue(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo cargar el seguimiento de recurrentes.'
      );
    } finally {
      setLoadingRecurrent(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'schedule') {
      const timer = window.setTimeout(() => {
        void loadSchedule();
      }, 120);
      return () => window.clearTimeout(timer);
    }
    if (activeTab === 'absences') {
      void loadAbsences();
    }
    if (activeTab === 'recurrent') {
      void loadRecurrent();
    }
  }, [activeTab, loadSchedule, loadAbsences, loadRecurrent]);

  // Also load recurrent overdue count once for badge awareness
  useEffect(() => {
    void apiClient
      .getRecurrentDue()
      .then(setRecurrentDue)
      .catch(() => undefined);
  }, []);

  function openNewAppointmentModal(options?: {
    patient?: { id: number; apellidos: string; nombres: string; telefono?: string | null };
    motivo?: string;
  }) {
    setEditingAppt(null);
    setPresetPatient(options?.patient ?? null);
    setPresetMotivo(options?.motivo);
    setModalOpen(true);
  }

  async function handleSaveAppointment(payload: AppointmentPayload) {
    if (editingAppt) {
      await apiClient.updateAppointment(editingAppt.id, payload);
    } else {
      await apiClient.createAppointment(payload);
    }
    setModalOpen(false);
    setEditingAppt(null);
    setPresetPatient(null);
    setPresetMotivo(undefined);

    await Promise.all([
      loadSchedule(),
      activeTab === 'absences' ? loadAbsences() : Promise.resolve(),
      loadRecurrent(),
    ]);
  }

  async function handleQuickStatus(appt: Appointment, nextStatus: AppointmentStatus) {
    setError(null);
    try {
      await apiClient.updateAppointmentStatus(appt.id, nextStatus);
      await loadSchedule();
      if (absencesReport) {
        void loadAbsences();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el estado de la cita.');
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDeleteAppt) return;
    setDeletingAppt(true);
    setError(null);
    try {
      await apiClient.deleteAppointment(confirmDeleteAppt.id);
      setConfirmDeleteAppt(null);
      await loadSchedule();
      if (absencesReport) {
        void loadAbsences();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la cita.');
      setConfirmDeleteAppt(null);
    } finally {
      setDeletingAppt(false);
    }
  }

  // Group appointments by YYYY-MM-DD for clean day headers in Week view
  const groupedAppointments = appointments.reduce<Record<string, Appointment[]>>((acc, appt) => {
    const dayKey = appt.fecha_hora.slice(0, 10);
    if (!acc[dayKey]) acc[dayKey] = [];
    acc[dayKey].push(appt);
    return acc;
  }, {});

  const overdueCount = recurrentDue?.summary.vencido ?? 0;

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
            Agenda e inasistencias
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {confirmafyIcalUrl.trim() && (
            <button
              type="button"
              disabled={syncingConfirmafy}
              onClick={() => void handleSyncConfirmafyUrl()}
              className="inline-flex min-h-[50px] items-center gap-2 rounded-2xl border border-teal-300 bg-teal-50 px-4 text-sm font-bold text-teal-900 shadow-sm transition hover:bg-teal-100 disabled:opacity-60"
              title="Traer citas nuevas y confirmaciones desde el calendario vinculado a Confirmafy"
            >
              <RefreshCw className={`h-4 w-4 ${syncingConfirmafy ? 'animate-spin' : ''}`} />
              <span>{syncingConfirmafy ? 'Sincronizando...' : 'Sincronizar ahora'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setConfirmafyNotice(null);
              setConfirmafyOpen(true);
            }}
            className="inline-flex min-h-[50px] items-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 text-sm font-extrabold text-emerald-900 shadow-sm transition hover:bg-emerald-100"
          >
            <Link2 className="h-4 w-4" />
            <span>Confirmafy</span>
          </button>

          <button
            type="button"
            onClick={() => openNewAppointmentModal()}
            className="inline-flex min-h-[50px] items-center gap-2 rounded-2xl bg-emerald-700 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-800"
          >
            <CalendarPlus className="h-5 w-5" />
            <span>Nueva cita</span>
          </button>
        </div>
      </header>

      {/* Sleek Underline Module Tabs with smooth sliding active indicator */}
      <div
        ref={agendaTabsRef}
        role="tablist"
        aria-label="Secciones de agenda"
        className="relative flex items-center gap-1 overflow-x-auto border-b border-slate-200"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'schedule'}
          onClick={() => setActiveTab('schedule')}
          className={`inline-flex min-h-[46px] shrink-0 items-center gap-2 border-b-2 border-transparent px-4 py-2.5 text-sm transition-colors duration-150 ${
            activeTab === 'schedule'
              ? 'font-extrabold text-emerald-800'
              : 'font-semibold text-slate-500 hover:text-slate-800'
          }`}
        >
          <Calendar className={`h-4 w-4 ${activeTab === 'schedule' ? 'text-emerald-700' : 'text-slate-400'}`} />
          <span>Agenda</span>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
              activeTab === 'schedule'
                ? 'bg-emerald-100 text-emerald-900'
                : 'bg-slate-200/80 text-slate-600'
            }`}
          >
            {summary.total}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'absences'}
          onClick={() => setActiveTab('absences')}
          className={`inline-flex min-h-[46px] shrink-0 items-center gap-2 border-b-2 border-transparent px-4 py-2.5 text-sm transition-colors duration-150 ${
            activeTab === 'absences'
              ? 'font-extrabold text-emerald-800'
              : 'font-semibold text-slate-500 hover:text-slate-800'
          }`}
        >
          <UserX className={`h-4 w-4 ${activeTab === 'absences' ? 'text-emerald-700' : 'text-slate-400'}`} />
          <span>Inasistencias y cancelaciones</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'recurrent'}
          onClick={() => setActiveTab('recurrent')}
          className={`inline-flex min-h-[46px] shrink-0 items-center gap-2 border-b-2 border-transparent px-4 py-2.5 text-sm transition-colors duration-150 ${
            activeTab === 'recurrent'
              ? 'font-extrabold text-emerald-800'
              : 'font-semibold text-slate-500 hover:text-slate-800'
          }`}
        >
          <RefreshCw className={`h-4 w-4 ${activeTab === 'recurrent' ? 'text-emerald-700' : 'text-slate-400'}`} />
          <span>Seguimiento recurrentes</span>
          {overdueCount > 0 && (
            <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-extrabold text-red-800 tabular-nums">
              {overdueCount}
            </span>
          )}
        </button>
        {agendaTabBar.ready && (
          <span
            aria-hidden="true"
            style={{
              transform: `translateX(${agendaTabBar.left}px)`,
              width: `${agendaTabBar.width}px`,
            }}
            className="sliding-tab-indicator pointer-events-none absolute bottom-0 left-0 h-[2.5px] rounded-full bg-emerald-700 transition-[transform,width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
          />
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
        >
          {error}
        </div>
      )}

      {/* TAB 1: DAILY / WEEKLY SCHEDULE */}
      {activeTab === 'schedule' && (
        <div key="agenda-tab-schedule" className="animate-tab-enter space-y-5">
          {/* Date Controls & Search Bar */}
          <div className="space-y-4 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Day / Week / 1-3 Months Range Toggle */}
              <div className="flex flex-wrap rounded-xl border border-slate-200 bg-slate-50 p-1">
                {(
                  [
                    { key: 'day', label: 'Día' },
                    { key: 'week', label: '7 días' },
                    { key: '1m', label: '1 mes' },
                    { key: '2m', label: '2 meses' },
                    { key: '3m', label: '3 meses' },
                  ] as { key: RangeMode; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setRangeMode(opt.key)}
                    className={`min-h-[38px] rounded-lg px-3.5 text-xs font-bold transition ${
                      rangeMode === opt.key
                        ? 'bg-emerald-700 text-white shadow-sm'
                        : 'text-slate-600 hover:bg-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Date Navigation */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedDate((d) => shiftRangeDate(d, rangeMode, -1))}
                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  title="Anterior"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>

                <input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
                />

                <button
                  type="button"
                  onClick={() => setSelectedDate((d) => shiftRangeDate(d, rangeMode, 1))}
                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  title="Siguiente"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>

                <button
                  type="button"
                  onClick={() => setSelectedDate(getLocalTodayIso())}
                  className="min-h-[40px] rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                >
                  Hoy
                </button>
              </div>

              {/* Search */}
              <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar paciente, teléfono o motivo..."
                  className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
            </div>

            {/* Status Filter Strip */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {(
                [
                  { key: 'all', label: 'Todas', count: summary.total },
                  { key: 'programada', label: 'Programadas', count: summary.programada },
                  { key: 'asistio', label: 'Asistieron', count: summary.asistio },
                  { key: 'no_asistio', label: 'No asistieron', count: summary.no_asistio },
                  { key: 'cancelo', label: 'Cancelaron', count: summary.cancelo },
                ] as { key: AppointmentStatus | 'all'; label: string; count: number }[]
              ).map((item) => {
                const active = statusFilter === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setStatusFilter(item.key)}
                    className={`flex min-h-[46px] items-center justify-between rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                      active
                        ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span>{item.label}</span>
                    <span
                      className={`rounded-lg px-2 py-0.5 text-xs font-extrabold ${
                        active ? 'bg-white/20 text-white' : 'bg-white text-slate-900'
                      }`}
                    >
                      {item.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Appointment List */}
          {loadingSchedule ? (
            <SkeletonCardList rows={4} />
          ) : appointments.length === 0 ? (
            <div className="rounded-3xl border border-slate-200/90 bg-white p-10 text-center shadow-sm">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70">
                <CalendarClock className="h-7 w-7" />
              </div>
              <h3 className="mt-4 text-lg font-extrabold text-slate-900">
                No hay citas en este periodo
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                {rangeMode === 'day'
                  ? `Día seleccionado: ${formatDateLongEs(selectedDate)}`
                  : `Del ${formatShortDateEs(selectedDate)} al ${formatShortDateEs(
                      getRangeEndIso(selectedDate, rangeMode)
                    )}`}
              </p>
              <button
                type="button"
                onClick={() => openNewAppointmentModal()}
                className="mt-5 inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-bold text-white shadow-sm hover:bg-emerald-800"
              >
                <CalendarPlus className="h-4 w-4" />
                <span>Agendar cita</span>
              </button>
            </div>
          ) : (
            <div className="space-y-6">
              {Object.entries(groupedAppointments).map(([dayKey, dayAppts]) => (
                <div key={dayKey} className="space-y-3">
                  <h3 className="px-1 text-sm font-extrabold capitalize text-slate-700">
                    {formatDateLongEs(dayKey)} ({dayAppts.length})
                  </h3>

                  <div className="space-y-3">
                    {dayAppts.map((appt) => {
                      const meta = STATUS_META[appt.estado];
                      const patientFullName = appt.patient_apellidos
                        ? `${appt.patient_apellidos}, ${appt.patient_nombres ?? ''}`
                        : null;

                      return (
                        <article
                          key={appt.id}
                          className={`rounded-2xl border border-slate-200 border-l-4 ${meta.borderClass} bg-white p-4 shadow-sm`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-4">
                            {/* Left: Time + Patient + Alerts */}
                            <div className="flex min-w-0 flex-1 items-start gap-4">
                              <div className="flex min-w-[74px] flex-col items-center justify-center rounded-2xl bg-slate-100 px-3 py-2.5 text-center">
                                <Clock className="mb-0.5 h-3.5 w-3.5 text-slate-500" />
                                <span className="text-base font-extrabold text-slate-900">
                                  {formatTime(appt.fecha_hora)}
                                </span>
                              </div>

                              <div className="min-w-0 flex-1 space-y-1.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  {patientFullName && appt.patient_id ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenPatient(appt.patient_id!)}
                                      className="text-left text-base font-extrabold text-slate-900 hover:text-emerald-700 hover:underline"
                                    >
                                      {patientFullName}
                                    </button>
                                  ) : (
                                    <span className="text-base font-extrabold text-slate-900">
                                      Paciente sin expediente vinculado
                                    </span>
                                  )}

                                  <span
                                    className={`rounded-lg border px-2 py-0.5 text-[11px] font-bold ${meta.badgeClass}`}
                                  >
                                    {meta.label}
                                  </span>

                                  <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                                    {ORIGIN_LABELS[appt.origen] || appt.origen}
                                  </span>

                                  {appt.visit_id && (
                                    <span className="rounded-lg bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                                      Consulta registrada
                                    </span>
                                  )}

                                  {appt.sync_conflict === 1 && (
                                    <span className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-amber-100 px-2 py-0.5 text-[11px] font-extrabold text-amber-950">
                                      <AlertTriangle className="h-3 w-3 text-amber-700" />
                                      Conflicto de Confirmafy — recordatorios pausados
                                    </span>
                                  )}
                                </div>

                                {appt.sync_conflict === 1 && (
                                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                                    <p className="min-w-0 flex-1 leading-snug">
                                      <strong className="font-extrabold">Revisión pendiente:</strong>{' '}
                                      {appt.sync_conflict_reason ||
                                        'Los datos recibidos de Confirmafy no coinciden con el paciente asignado.'}
                                    </p>
                                    {currentUser.role === 'podologa' ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingAppt(appt);
                                          setPresetPatient(null);
                                          setPresetMotivo(undefined);
                                          setModalOpen(true);
                                        }}
                                        className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg bg-amber-700 px-3 text-[11px] font-extrabold text-white shadow-sm hover:bg-amber-800"
                                      >
                                        <Edit3 className="h-3 w-3" />
                                        <span>Revisar y resolver</span>
                                      </button>
                                    ) : (
                                      <span className="shrink-0 text-[11px] font-bold text-amber-800">
                                        Requiere revisión de la podóloga
                                      </span>
                                    )}
                                  </div>
                                )}

                                {/* Clinical Safety Badges */}
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {appt.patient_telefono && (
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600">
                                      <Phone className="h-3.5 w-3.5 text-slate-400" />
                                      {appt.patient_telefono}
                                    </span>
                                  )}
                                  {appt.tiene_diabetes === 1 && (
                                    <span className="inline-flex items-center gap-1 rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-extrabold text-red-800">
                                      <AlertTriangle className="h-3 w-3" />
                                      DIABETES
                                    </span>
                                  )}
                                  {appt.alergias_medicamentos && (
                                    <span className="rounded-md bg-orange-100 px-2 py-0.5 text-[11px] font-extrabold text-orange-900">
                                      ALERGIA
                                    </span>
                                  )}
                                  {appt.fuera_de_competencia === 1 && (
                                    <span className="rounded-md bg-rose-700 px-2 py-0.5 text-[11px] font-extrabold text-white">
                                      FUERA DE COMPETENCIA
                                    </span>
                                  )}
                                  {appt.es_vip === 1 && (
                                    <span className="inline-flex items-center gap-0.5 rounded-md border border-amber-500 bg-gradient-to-r from-amber-300 via-yellow-300 to-amber-400 px-2 py-0.5 text-[11px] font-extrabold text-amber-950 shadow-sm">
                                      <Star className="h-3 w-3 fill-amber-700 text-amber-800" />
                                      VIP
                                    </span>
                                  )}
                                  {appt.saldo_pendiente > 0 && (
                                    <span className="rounded-md bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-700">
                                      Saldo: ${appt.saldo_pendiente.toFixed(2)}
                                    </span>
                                  )}
                                </div>

                                {(appt.motivo || appt.notas) && (
                                  <p className="text-xs text-slate-600">
                                    {appt.motivo && (
                                      <span className="font-semibold text-slate-800">
                                        {appt.motivo}
                                      </span>
                                    )}
                                    {appt.motivo && appt.notas ? ' • ' : ''}
                                    {appt.notas}
                                  </p>
                                )}
                              </div>
                            </div>

                            {/* Right: 1-Tap Attendance & Action Buttons */}
                            <div className="flex flex-wrap items-center gap-1.5">
                              {appt.estado !== 'asistio' && (
                                <button
                                  type="button"
                                  onClick={() => void handleQuickStatus(appt, 'asistio')}
                                  className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  <span>Asistió</span>
                                </button>
                              )}

                              {appt.estado !== 'no_asistio' && (
                                <button
                                  type="button"
                                  onClick={() => void handleQuickStatus(appt, 'no_asistio')}
                                  className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-3 text-xs font-bold text-red-800 hover:bg-red-100"
                                >
                                  <UserX className="h-3.5 w-3.5" />
                                  <span>No asistió</span>
                                </button>
                              )}

                              {appt.estado !== 'cancelo' && (
                                <button
                                  type="button"
                                  onClick={() => void handleQuickStatus(appt, 'cancelo')}
                                  className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-amber-200 bg-amber-50 px-3 text-xs font-bold text-amber-900 hover:bg-amber-100"
                                >
                                  <Ban className="h-3.5 w-3.5" />
                                  <span>Canceló</span>
                                </button>
                              )}

                              {appt.patient_id && !appt.visit_id && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onStartVisitForAppointment(appt.patient_id!, appt.id)
                                  }
                                  className="inline-flex min-h-[38px] items-center gap-1 rounded-xl bg-emerald-700 px-3 text-xs font-bold text-white hover:bg-emerald-800"
                                >
                                  <Stethoscope className="h-3.5 w-3.5" />
                                  <span>Iniciar consulta</span>
                                </button>
                              )}

                              {appt.patient_id && (
                                <button
                                  type="button"
                                  onClick={() => openExternal(buildConfirmafyGoogleCalUrl(appt, clinicAddress))}
                                  className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-teal-300 bg-teal-50 px-3 text-xs font-bold text-teal-900 hover:bg-teal-100"
                                  title="Enviar esta cita con teléfono a Google Calendar para que Confirmafy envíe el recordatorio automático"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                  <span>Confirmafy</span>
                                </button>
                              )}

                              {appt.patient_id && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const nombre = appt.patient_nombres || 'paciente';
                                    const msg = `Hola ${nombre}, te recordamos tu cita en Cuidando Tus Pies (Podología Clínica) el día ${formatShortDateEs(
                                      appt.fecha_hora
                                    )} a las ${formatTime(
                                      appt.fecha_hora
                                    )}. Por favor confírmanos tu asistencia. ¡Te esperamos!`;
                                    openWhatsAppChat(appt.patient_telefono, msg);
                                  }}
                                  className="inline-flex min-h-[38px] items-center gap-1 rounded-xl bg-[#25D366] px-3 text-xs font-extrabold text-white shadow-sm hover:brightness-95"
                                  title="Enviar recordatorio de cita por WhatsApp"
                                >
                                  <MessageCircle className="h-3.5 w-3.5" />
                                  <span>WhatsApp</span>
                                </button>
                              )}

                              {appt.patient_id && (
                                <button
                                  type="button"
                                  onClick={() => onOpenPatient(appt.patient_id!)}
                                  className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                                  title="Abrir expediente"
                                >
                                  <FolderOpen className="h-3.5 w-3.5" />
                                </button>
                              )}

                              {currentUser.role === 'podologa' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingAppt(appt);
                                    setPresetPatient(null);
                                    setPresetMotivo(undefined);
                                    setModalOpen(true);
                                  }}
                                  className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                                  title="Editar / reprogramar"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                              )}

                              {currentUser.role === 'podologa' && (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteAppt(appt)}
                                  className="inline-flex min-h-[38px] items-center rounded-xl border border-red-200 bg-white px-2.5 text-red-700 hover:bg-red-50"
                                  title="Eliminar cita"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ABSENCES & CANCELLATIONS REPORT */}
      {activeTab === 'absences' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <div>
              <h3 className="text-lg font-extrabold text-slate-900">
                Control de inasistencias y cancelaciones
              </h3>
              <p className="text-xs text-slate-500">
                Identifica pacientes que faltaron o cancelaron para reagendar su seguimiento.
              </p>
            </div>

            <div className="flex items-center gap-2">
              {[30, 90, 365].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setAbsenceDays(d)}
                  className={`min-h-[38px] rounded-xl border px-3 text-xs font-bold ${
                    absenceDays === d
                      ? 'border-emerald-700 bg-emerald-700 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Últimos {d} días
                </button>
              ))}
            </div>
          </div>

          {loadingAbsences ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center text-sm font-semibold text-slate-500">
              Analizando inasistencias...
            </div>
          ) : !absencesReport || absencesReport.recentAbsences.length === 0 ? (
            <div className="rounded-3xl border-2 border-dashed border-slate-200 bg-white p-10 text-center">
              <CalendarCheck2 className="mx-auto h-10 w-10 text-emerald-600" />
              <h4 className="mt-3 text-base font-extrabold text-slate-900">
                Sin inasistencias ni cancelaciones en los últimos {absenceDays} días
              </h4>
              <p className="mt-1 text-sm text-slate-500">
                Cuando marques una cita como “No asistió” o “Canceló”, aparecerá aquí automáticamente.
              </p>
            </div>
          ) : (
            <>
              {/* KPI Strip */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-2xl border border-red-200 bg-red-50 p-4">
                  <p className="text-xs font-bold text-red-700">No asistieron (Faltas)</p>
                  <p className="mt-1 text-3xl font-extrabold text-red-800">
                    {absencesReport.totals.no_asistio}
                  </p>
                </div>
                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
                  <p className="text-xs font-bold text-amber-800">Cancelaciones</p>
                  <p className="mt-1 text-3xl font-extrabold text-amber-900">
                    {absencesReport.totals.cancelo}
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-bold text-slate-500">Pacientes con incidencias</p>
                  <p className="mt-1 text-3xl font-extrabold text-slate-900">
                    {absencesReport.totals.patients_affected}
                  </p>
                </div>
              </div>

              {/* Repeat Patients Table */}
              {absencesReport.repeatPatients.length > 0 && (
                <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h4 className="mb-3 text-sm font-extrabold uppercase tracking-wider text-slate-500">
                    Pacientes con faltas o cancelaciones (para seguimiento)
                  </h4>
                  <div className="space-y-2.5">
                    {absencesReport.repeatPatients.map((rp) => (
                      <div
                        key={rp.patient_id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onOpenPatient(rp.patient_id)}
                              className="text-sm font-extrabold text-slate-900 hover:text-emerald-700 hover:underline"
                            >
                              {rp.apellidos}, {rp.nombres}
                            </button>
                            {rp.no_asistio_count > 0 && (
                              <span className="rounded-lg bg-red-100 px-2 py-0.5 text-xs font-extrabold text-red-800">
                                {rp.no_asistio_count} falta(s)
                              </span>
                            )}
                            {rp.cancelo_count > 0 && (
                              <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-xs font-extrabold text-amber-900">
                                {rp.cancelo_count} cancelación(es)
                              </span>
                            )}
                            {rp.next_appointment_date && (
                              <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-900">
                                Reagendado: {formatShortDateEs(rp.next_appointment_date)}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-600">
                            Tel: {rp.telefono || 'Sin teléfono'}
                            {rp.responsable_nombre
                              ? ` • Responsable: ${rp.responsable_nombre} (${
                                  rp.responsable_telefono || 'sin tel.'
                                })`
                              : ''}
                            {rp.last_absence_date
                              ? ` • Última incidencia: ${formatShortDateEs(rp.last_absence_date)}`
                              : ''}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              openNewAppointmentModal({
                                patient: {
                                  id: rp.patient_id,
                                  apellidos: rp.apellidos,
                                  nombres: rp.nombres,
                                  telefono: rp.telefono,
                                },
                                motivo: 'Reagendada tras inasistencia / cancelación',
                              })
                            }
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800"
                          >
                            <CalendarPlus className="h-3.5 w-3.5" />
                            <span>Reagendar</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Recent Absences Log */}
              <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
                <h4 className="mb-3 text-sm font-extrabold uppercase tracking-wider text-slate-500">
                  Historial reciente de inasistencias ({absencesReport.recentAbsences.length})
                </h4>
                <div className="space-y-2">
                  {absencesReport.recentAbsences.map((appt) => {
                    const meta = STATUS_META[appt.estado];
                    return (
                      <div
                        key={appt.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-slate-700">
                            {formatShortDateEs(appt.fecha_hora)} {formatTime(appt.fecha_hora)}
                          </span>
                          <span className={`rounded-md border px-2 py-0.5 font-bold ${meta.badgeClass}`}>
                            {meta.label}
                          </span>
                          <span className="font-extrabold text-slate-900">
                            {appt.patient_apellidos
                              ? `${appt.patient_apellidos}, ${appt.patient_nombres ?? ''}`
                              : appt.motivo || 'Sin expediente'}
                          </span>
                          {appt.notas && <span className="text-slate-500">• {appt.notas}</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {/* TAB 3: RECURRENT PATIENTS FOLLOW-UP */}
      {activeTab === 'recurrent' && (
        <div className="space-y-5">
          <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-lg font-extrabold text-slate-900">
              Seguimiento de pacientes recurrentes
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Calculado automáticamente según la última consulta y la frecuencia de retorno de cada
              paciente recurrente.
            </p>
          </div>

          {loadingRecurrent ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center text-sm font-semibold text-slate-500">
              Calculando próximos controles...
            </div>
          ) : !recurrentDue || recurrentDue.items.length === 0 ? (
            <div className="rounded-3xl border-2 border-dashed border-slate-200 bg-white p-10 text-center">
              <RefreshCw className="mx-auto h-10 w-10 text-slate-400" />
              <h4 className="mt-3 text-base font-extrabold text-slate-900">
                No hay pacientes marcados como recurrentes todavía
              </h4>
              <p className="mt-1 text-sm text-slate-500">
                Activa “Paciente recurrente” en el expediente de cualquier paciente para darle
                seguimiento automático aquí.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {recurrentDue.items.map((item) => {
                const statusBadge =
                  item.status === 'vencido'
                    ? {
                        label: `Vencido hace ${item.days_overdue} día(s)`,
                        cls: 'bg-red-100 text-red-900 border-red-300',
                      }
                    : item.status === 'proximo'
                      ? {
                          label:
                            item.days_overdue === 0
                              ? 'Toca hoy'
                              : `Toca en ${Math.abs(item.days_overdue)} día(s)`,
                          cls: 'bg-amber-100 text-amber-900 border-amber-300',
                        }
                      : item.status === 'agendado'
                        ? {
                            label: `Agendado: ${formatShortDateEs(item.next_appointment_date)}`,
                            cls: 'bg-emerald-100 text-emerald-900 border-emerald-300',
                          }
                        : {
                            label: `Al día (${formatShortDateEs(item.due_date)})`,
                            cls: 'bg-slate-100 text-slate-700 border-slate-300',
                          };

                return (
                  <div
                    key={item.patient_id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenPatient(item.patient_id)}
                          className="text-base font-extrabold text-slate-900 hover:text-emerald-700 hover:underline"
                        >
                          {item.apellidos}, {item.nombres}
                        </button>
                        <span
                          className={`rounded-lg border px-2.5 py-0.5 text-xs font-bold ${statusBadge.cls}`}
                        >
                          {statusBadge.label}
                        </span>
                        {item.tiene_diabetes === 1 && (
                          <span className="rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-extrabold text-red-800">
                            DIABETES
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600">
                        Frecuencia: cada {item.frecuencia_dias} días • Última consulta:{' '}
                        {item.last_visit_date
                          ? formatShortDateEs(item.last_visit_date)
                          : 'Sin consultas aún'}
                        {item.telefono ? ` • Tel: ${item.telefono}` : ''}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const msg = `Hola ${item.nombres}, te saludamos de Cuidando Tus Pies. Ya está próximo tu control podológico recurrente (cada ${item.frecuencia_dias} días). ¿Te gustaría que te agendemos tu cita?`;
                          openWhatsAppChat(item.telefono, msg);
                        }}
                        className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#25D366] px-3.5 text-xs font-extrabold text-white shadow-sm hover:brightness-95"
                        title="Enviar recordatorio de seguimiento por WhatsApp"
                      >
                        <MessageCircle className="h-4 w-4" />
                        <span>Recordar WhatsApp</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          openNewAppointmentModal({
                            patient: {
                              id: item.patient_id,
                              apellidos: item.apellidos,
                              nombres: item.nombres,
                              telefono: item.telefono,
                            },
                            motivo: `Control podológico recurrente (cada ${item.frecuencia_dias} días)`,
                          })
                        }
                        className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-bold text-white hover:bg-emerald-800"
                      >
                        <CalendarPlus className="h-4 w-4" />
                        <span>Agendar control</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* New / Edit Appointment Modal */}
      {modalOpen && (
        <AppointmentFormModal
          initialAppointment={editingAppt}
          presetPatient={presetPatient}
          defaultDate={selectedDate}
          defaultMotivo={presetMotivo}
          onSubmit={handleSaveAppointment}
          onCancel={() => {
            setModalOpen(false);
            setEditingAppt(null);
            setPresetPatient(null);
            setPresetMotivo(undefined);
          }}
        />
      )}

      {/* Confirmafy Integration & 2-Way Sync Modal */}
      {confirmafyOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Integración con Confirmafy"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmafyOpen(false);
          }}
        >
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-teal-100 text-teal-800">
                  <Link2 className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-lg font-extrabold text-slate-900">
                    Integración con Confirmafy
                  </h3>
                  <p className="text-xs text-slate-500">
                    Conecta tus citas de Confirmafy y Google Calendar en ambos sentidos
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmafyOpen(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-6">
              {confirmafyNotice && (
                <div
                  className={`rounded-2xl border px-4 py-3 text-xs font-bold ${
                    confirmafyNotice.type === 'success'
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                      : 'border-red-300 bg-red-50 text-red-800'
                  }`}
                >
                  {confirmafyNotice.text}
                </div>
              )}

              {/* Quick Launch Panel */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4">
                <div>
                  <p className="text-sm font-extrabold text-emerald-950">
                    Abrir panel de Confirmafy
                  </p>
                  <p className="text-xs text-emerald-800">
                    Abre tu agenda y confirmaciones automáticas de WhatsApp en tu navegador.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmafyGuideOpen(true)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-teal-300 bg-white px-4 text-xs font-extrabold text-teal-900 shadow-sm hover:bg-teal-50"
                  >
                    <BookOpen className="h-4 w-4 text-teal-700" />
                    <span>Guía paso a paso</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openExternal(confirmafyDashboardUrl || 'https://app.confirmafy.com')}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-700 px-5 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-800"
                  >
                    <ExternalLink className="h-4 w-4" />
                    <span>Abrir Confirmafy</span>
                  </button>
                </div>
              </div>

              {/* Dashboard URL + iCal Sync Link */}
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div>
                  <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Enlace de tu panel o página de reservas Confirmafy
                  </label>
                  <input
                    type="url"
                    value={confirmafyDashboardUrl}
                    onChange={(e) => setConfirmafyDashboardUrl(e.target.value)}
                    placeholder="https://app.confirmafy.com"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Enlace iCal (.ics) del Google Calendar conectado a Confirmafy
                  </label>
                  <input
                    type="url"
                    value={confirmafyIcalUrl}
                    onChange={(e) => setConfirmafyIcalUrl(e.target.value)}
                    placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-xs"
                  />
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                    En Google Calendar (el mismo que vinculaste en Confirmafy):{' '}
                    <strong>Configuración del calendario → Integrar calendario → Dirección secreta en formato iCal</strong>.
                    Al sincronizar, vinculamos automáticamente cada cita con el expediente del
                    paciente por teléfono o nombre.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={savingConfirmafyCfg}
                    onClick={() => void handleSaveConfirmafyConfig()}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <Save className="h-4 w-4" />
                    <span>{savingConfirmafyCfg ? 'Guardando...' : 'Guardar enlaces'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={syncingConfirmafy || !confirmafyIcalUrl.trim()}
                    onClick={() => void handleSyncConfirmafyUrl()}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-teal-700 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-teal-800 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-4 w-4 ${syncingConfirmafy ? 'animate-spin' : ''}`} />
                    <span>
                      {syncingConfirmafy ? 'Sincronizando citas...' : 'Sincronizar desde Confirmafy ahora'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Offline / Manual Import & Export */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-extrabold text-slate-900">
                    Importar archivo (.ics o .csv)
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Sube un calendario exportado de Google Calendar o Confirmafy para cargarlo aquí.
                  </p>
                  <input
                    ref={confirmafyFileInputRef}
                    type="file"
                    accept=".ics,.csv,text/calendar,text/csv"
                    className="hidden"
                    onChange={(e) => {
                      void handleImportConfirmafyFile(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={syncingConfirmafy}
                    onClick={() => confirmafyFileInputRef.current?.click()}
                    className="mt-3 inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                  >
                    <Upload className="h-4 w-4" />
                    <span>Importar .ics / .csv</span>
                  </button>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-extrabold text-slate-900">
                    Exportar agenda hacia Confirmafy
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Descarga tus citas en formato .ics con teléfonos listos para Google Calendar /
                    Confirmafy, o usa el botón <strong>Confirmafy</strong> en cada cita individual.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleExportAgendaIcs()}
                    className="mt-3 inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs font-bold text-slate-800 hover:bg-slate-100"
                  >
                    <Download className="h-4 w-4" />
                    <span>Exportar citas (.ics)</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="flex justify-end border-t border-slate-200 px-6 py-3.5">
              <button
                type="button"
                onClick={() => setConfirmafyOpen(false)}
                className="min-h-[42px] rounded-xl bg-slate-900 px-5 text-xs font-bold text-white hover:bg-slate-800"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Appointment Confirmation Modal */}
      {confirmDeleteAppt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
            <h3 className="text-lg font-extrabold text-slate-900">¿Eliminar esta cita?</h3>
            <p className="mt-2 text-sm text-slate-600">
              Se eliminará la cita del{' '}
              <span className="font-bold text-slate-900">
                {formatShortDateEs(confirmDeleteAppt.fecha_hora)} a las{' '}
                {formatTime(confirmDeleteAppt.fecha_hora)}
              </span>
              . Las consultas clínicas ya registradas en el expediente se conservarán.
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={deletingAppt}
                onClick={() => setConfirmDeleteAppt(null)}
                className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deletingAppt}
                onClick={() => void handleConfirmDelete()}
                className="min-h-[48px] rounded-xl bg-red-700 px-5 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-60"
              >
                {deletingAppt ? 'Eliminando...' : 'Sí, eliminar cita'}
              </button>
            </div>
          </div>
        </div>
      )}
      <SetupGuidesModal
        open={confirmafyGuideOpen}
        guide="confirmafy"
        onClose={() => setConfirmafyGuideOpen(false)}
      />
    </div>
  );
}
