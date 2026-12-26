import {
  Activity,
  BarChart3,
  Clock,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  MessageCircle,
  RefreshCw,
  Star,
  TrendingUp,
  UserCheck,
  UserPlus,
  Users,
  UserX,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import { SkeletonChartPanel } from '../components/Skeletons';
import { toast } from '../components/ToastProvider';
import type { ClinicReportsOverview } from '../types';
import { saveDownloadedBlob } from '../utils/saveDownload';
import { openWhatsAppChat } from '../utils/whatsapp';

interface ReportsPageProps {
  onOpenPatient: (patientId: number) => void;
}

function formatShortDateEs(isoDate: string | null): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return 'Sin consultas';
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(y, m - 1, d));
}

type ReportPeriod = 1 | 2 | 3 | 4 | 5 | 6 | 12 | 'all';

const PERIOD_OPTIONS: { value: ReportPeriod; label: string }[] = [
  { value: 1, label: '1 mes' },
  { value: 2, label: '2 meses' },
  { value: 3, label: '3 meses' },
  { value: 4, label: '4 meses' },
  { value: 5, label: '5 meses' },
  { value: 6, label: '6 meses' },
  { value: 12, label: '12 meses' },
  { value: 'all', label: 'Todo el historial' },
];

export function ReportsPage({ onOpenPatient }: ReportsPageProps) {
  const [months, setMonths] = useState<ReportPeriod>(6);
  const [data, setData] = useState<ClinicReportsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<'pdf' | 'csv' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getClinicReportsOverview(months);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar los reportes clínicos.');
    } finally {
      setLoading(false);
    }
  }, [months]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  function handleWhatsAppRecontact(patient: ClinicReportsOverview['inactive_patients'][number]) {
    const msg = `Hola ${patient.nombres}, te saludamos de Cuidando Tus Pies (Podología Clínica). Hace tiempo que no nos visitas y queremos invitarte a agendar tu próxima valoración o mantenimiento podológico. ¿Qué día y horario te gustaría que te apartemos?`;
    openWhatsAppChat(patient.telefono, msg);
  }

  async function handleExport(kind: 'pdf' | 'csv') {
    setError(null);
    setExporting(kind);
    try {
      const blob =
        kind === 'pdf'
          ? await apiClient.fetchClinicReportsPdfBlob(months)
          : await apiClient.fetchClinicReportsCsvBlob(months);
      const suffix = months === 'all' ? 'historial' : `${months}m`;
      const filename = `Reporte-Clinica-${suffix}.${kind}`;
      const result = await saveDownloadedBlob(blob, filename, {
        filterName: kind === 'pdf' ? 'Documento PDF' : 'Excel (CSV)',
        extensions: [kind],
      });
      if (result.status === 'saved') {
        toast.success(
          kind === 'pdf'
            ? 'Reporte clínico PDF guardado correctamente.'
            : 'Reporte clínico Excel (CSV) guardado correctamente.'
        );
      } else if (result.status === 'handed_to_browser') {
        toast.info(
          kind === 'pdf'
            ? 'Reporte clínico PDF listo — elige dónde guardar el archivo.'
            : 'Reporte clínico Excel (CSV) listo — elige dónde guardar el archivo.'
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo exportar el reporte.');
    } finally {
      setExporting(null);
    }
  }

  const maxMonthlyCount = Math.max(
    1,
    ...(data?.monthly_new_patients.map((m) => m.count) ?? [1])
  );
  const maxTreatmentCount = Math.max(
    1,
    ...(data?.top_treatments.map((t) => t.count) ?? [1])
  );

  const spansMultipleYears =
    new Set((data?.monthly_new_patients ?? []).map((b) => b.month.slice(0, 4))).size > 1;

  return (
    <div className="mx-auto max-w-6xl min-w-0 space-y-6 p-4 sm:p-8">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2.5 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
            <BarChart3 className="h-7 w-7 text-emerald-700" />
            <span>Reportes de la clínica</span>
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-1">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={String(opt.value)}
                type="button"
                onClick={() => setMonths(opt.value)}
                className={`min-h-[36px] rounded-lg px-2.5 text-xs font-bold transition ${
                  months === opt.value
                    ? 'bg-emerald-700 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadReports()}
            disabled={loading}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>

          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExport('pdf')}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            <FileText className="h-4 w-4" />
            <span>{exporting === 'pdf' ? 'Generando...' : 'Exportar PDF'}</span>
          </button>

          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExport('csv')}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>{exporting === 'csv' ? 'Exportando...' : 'Excel (CSV)'}</span>
          </button>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
        >
          {error}
        </div>
      )}

      {loading && !data ? (
        <SkeletonChartPanel />
      ) : data ? (
        <>
          {/* KPI Cards */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="flex items-center gap-1.5 text-xs font-bold text-slate-500">
                <Users className="h-4 w-4 text-slate-400" />
                Total pacientes
              </p>
              <p className="mt-1.5 text-2xl font-extrabold text-slate-900">
                {data.kpis.total_patients}
              </p>
            </div>

            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
              <p className="flex items-center gap-1.5 text-xs font-bold text-emerald-800">
                <UserCheck className="h-4 w-4" />
                Activos (≤3m)
              </p>
              <p className="mt-1.5 text-2xl font-extrabold text-emerald-950">
                {data.kpis.active_patients}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-100 p-4">
              <p className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
                <UserX className="h-4 w-4" />
                Inactivos (&gt;3m)
              </p>
              <p className="mt-1.5 text-2xl font-extrabold text-slate-900">
                {data.kpis.inactive_patients}
              </p>
            </div>

            <div className="rounded-2xl border border-violet-200 bg-violet-50 p-4">
              <p className="flex items-center gap-1.5 text-xs font-bold text-violet-800">
                <Clock className="h-4 w-4" />
                Sin consulta aún
              </p>
              <p className="mt-1.5 text-2xl font-extrabold text-violet-950">
                {data.kpis.no_visits_patients ?? 0}
              </p>
            </div>

            <div className="rounded-2xl border border-amber-400 bg-gradient-to-br from-amber-100 via-yellow-50 to-amber-100 p-4 shadow-sm">
              <p className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                <Star className="h-4 w-4 fill-amber-600 text-amber-700" />
                VIP
              </p>
              <p className="mt-1.5 text-2xl font-extrabold text-amber-950">
                {data.kpis.vip_patients}
              </p>
            </div>

            <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4">
              <p className="flex items-center gap-1.5 text-xs font-bold text-sky-800">
                <UserPlus className="h-4 w-4" />
                Nuevos este mes
              </p>
              <p className="mt-1.5 text-2xl font-extrabold text-sky-950">
                {data.kpis.new_patients_this_month}
              </p>
            </div>

            <div className="rounded-2xl border border-teal-200 bg-teal-50 p-4">
              <p className="flex items-center gap-1.5 text-xs font-bold text-teal-800">
                <Activity className="h-4 w-4" />
                Consultas mes
              </p>
              <p className="mt-1.5 text-2xl font-extrabold text-teal-950">
                {data.kpis.visits_this_month}
              </p>
            </div>
          </div>

          {/* Charts Grid: New Patients per Month + Top Treatments */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Monthly New Patients */}
            <section className="min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
                    <TrendingUp className="h-5 w-5 shrink-0 text-emerald-700" />
                    <span>Pacientes nuevos por mes</span>
                  </h3>
                  <p className="text-xs text-slate-500">
                    {months === 'all'
                      ? 'Expedientes registrados en todo el historial (meses con registros + últimos 6 meses)'
                      : months === 1
                        ? 'Expedientes registrados en el último mes'
                        : `Expedientes registrados en los últimos ${months} meses`}
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto pb-2">
                <div className="flex h-56 min-w-full w-max items-end gap-2 pt-4">
                  {data.monthly_new_patients.map((bucket, idx) => {
                    const pct = Math.max(6, Math.round((bucket.count / maxMonthlyCount) * 100));
                    const [shortMonth, fullYear] = bucket.label.split(' ');
                    const axisLabel =
                      spansMultipleYears || months === 'all' || months === 12
                        ? `${shortMonth} ${fullYear ? fullYear.slice(-2) : ''}`.trim()
                        : shortMonth;
                    return (
                      <div
                        key={`${months}-${bucket.month}`}
                        className="flex min-w-[48px] flex-1 shrink-0 flex-col items-center justify-end gap-1.5"
                      >
                        <span className="text-xs font-extrabold text-slate-800">{bucket.count}</span>
                        <div className="flex h-36 w-full items-end justify-center">
                          <div
                            className={`animate-bar-grow-y w-full max-w-[44px] rounded-t-xl transition-all ${
                              bucket.count > 0 ? 'bg-emerald-600' : 'bg-slate-200'
                            }`}
                            style={{
                              height: `${bucket.count > 0 ? pct : 6}%`,
                              animationDelay: `${Math.min(idx * 20, 320)}ms`,
                            }}
                            title={`${bucket.label}: ${bucket.count} paciente(s) nuevo(s)`}
                          />
                        </div>
                        <span className="whitespace-nowrap text-[11px] font-semibold text-slate-500">
                          {axisLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
              {data.monthly_new_patients.length > 8 && (
                <p className="mt-1 text-right text-[11px] font-medium text-slate-400">
                  Desliza horizontalmente para ver todos los meses
                </p>
              )}
            </section>

            {/* Most Requested Treatments */}
            <section className="min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="mb-4">
                <h3 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
                  <BarChart3 className="h-5 w-5 text-emerald-700" />
                  <span>Tratamientos más solicitados</span>
                </h3>
                <p className="text-xs text-slate-500">
                  Combinando procedimientos de consultas y servicios cobrados
                </p>
              </div>

              {data.top_treatments.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
                  Aún no hay suficientes consultas o cobros para calcular el ranking de
                  tratamientos.
                </p>
              ) : (
                <div className="space-y-3">
                  {data.top_treatments.map((item, index) => {
                    const widthPct = Math.max(8, Math.round((item.count / maxTreatmentCount) * 100));
                    return (
                      <div key={`${months}-${item.name}`} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate font-bold text-slate-800">
                            {index + 1}. {item.name}
                          </span>
                          <span className="shrink-0 font-extrabold text-emerald-800">
                            {item.count} ({item.sharePct}%)
                          </span>
                        </div>
                        <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="animate-bar-grow-x h-full rounded-full bg-emerald-600"
                            style={{
                              width: `${widthPct}%`,
                              animationDelay: `${Math.min(index * 25, 250)}ms`,
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* Inactive Patients to Re-contact */}
          <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
                  <UserX className="h-5 w-5 text-amber-600" />
                  <span>
                    Pacientes inactivos para recontactar ({data.inactive_patients.length})
                  </span>
                </h3>
                <p className="text-xs text-slate-500">
                  Pacientes con consulta previa que no han regresado en más de 3 meses — envía un
                  mensaje de seguimiento en 1 clic por WhatsApp.
                  {(data.kpis.no_visits_patients ?? 0) > 0 && (
                    <span className="ml-1 font-semibold text-violet-700">
                      ({data.kpis.no_visits_patients} expediente(s) sin consulta aún se muestran por
                      separado.)
                    </span>
                  )}
                </p>
              </div>
            </div>

            {data.inactive_patients.length === 0 ? (
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6 text-center text-sm font-semibold text-emerald-900">
                ¡Excelente! No hay pacientes con consulta previa inactivos (&gt;3 meses).
              </div>
            ) : (
              <div className="space-y-2.5">
                {data.inactive_patients.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenPatient(p.id)}
                          className="text-sm font-extrabold text-slate-900 hover:text-emerald-700 hover:underline"
                        >
                          {p.apellidos}, {p.nombres}
                        </button>
                        {p.es_vip === 1 && (
                          <span className="inline-flex items-center gap-0.5 rounded-full border border-amber-500 bg-gradient-to-r from-amber-300 via-yellow-300 to-amber-400 px-2 py-0.5 text-[11px] font-extrabold text-amber-950">
                            <Star className="h-3 w-3 fill-amber-700 text-amber-800" />
                            VIP
                          </span>
                        )}
                        {p.tiene_diabetes === 1 && (
                          <span className="rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-extrabold text-red-800">
                            DIABETES
                          </span>
                        )}
                        {p.days_since_last_visit !== null && (
                          <span className="rounded-md bg-slate-200 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                            Hace {p.days_since_last_visit} día(s)
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500">
                        Última consulta: {formatShortDateEs(p.last_visit_date)} •{' '}
                        {p.consultas_completadas} consulta(s) en historial
                        {p.telefono ? ` • Tel: ${p.telefono}` : ' • Sin teléfono'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleWhatsAppRecontact(p)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#25D366] px-3.5 text-xs font-extrabold text-white shadow-sm hover:brightness-95"
                      >
                        <MessageCircle className="h-4 w-4" />
                        <span>Recontactar WhatsApp</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenPatient(p.id)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        <FolderOpen className="h-4 w-4" />
                        <span>Expediente</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
