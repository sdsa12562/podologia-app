import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Columns2,
  FileText,
  Footprints,
  Image as ImageIcon,
  Info,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { apiClient } from '../api/client';
import type {
  EvolutionFindingStatus,
  EvolutionFootFinding,
  EvolutionReferralItem,
  PatientEvolution,
  PodogramaFoot,
  PodogramaView,
  User as AuthUser,
} from '../types';
import { EvolutionPdfModal } from './EvolutionPdfModal';
import { getFindingMeta, getFootImageSrc } from './PodogramaEditor';
import { toast } from './ToastProvider';

interface PatientEvolutionTabProps {
  patientId: number;
  patientName: string;
  currentUser: AuthUser;
  evolution: PatientEvolution | null;
  loading: boolean;
  onEvolutionUpdated: (next: PatientEvolution) => void;
  onStartConsultation: () => void;
  onOpenComparePhotos: () => void;
  onPreviewPdf: (blobUrl: string, title: string, filename: string) => void;
}

const STATUS_CONFIG: Record<
  EvolutionFindingStatus,
  {
    label: string;
    short: string;
    pinBg: string;
    pinRing: string;
    badgeCls: string;
  }
> = {
  resuelto: {
    label: 'Resuelto',
    short: 'Resuelto',
    pinBg: '#059669',
    pinRing: 'ring-emerald-300',
    badgeCls: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  },
  persistente: {
    label: 'Persistente',
    short: 'Persistente',
    pinBg: '#d97706',
    pinRing: 'ring-amber-300',
    badgeCls: 'border-amber-300 bg-amber-50 text-amber-900',
  },
  nuevo: {
    label: 'Nuevo',
    short: 'Nuevo',
    pinBg: '#2563eb',
    pinRing: 'ring-blue-300',
    badgeCls: 'border-blue-300 bg-blue-50 text-blue-800',
  },
  pendiente_reevaluacion: {
    label: 'Pendiente de reevaluación',
    short: 'Reevaluar',
    pinBg: '#7c3aed',
    pinRing: 'ring-violet-300',
    badgeCls: 'border-violet-300 bg-violet-50 text-violet-800',
  },
};

function formatDateShort(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return 'Sin registro';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

function formatSpanLabel(days: number | null): string {
  if (days === null) return 'Primera visita';
  if (days === 0) return 'Mismo día';
  if (days < 30) return `${days} día${days === 1 ? '' : 's'}`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} mes${months === 1 ? '' : 'es'}`;
  const years = Math.floor(months / 12);
  const remMonths = months % 12;
  return remMonths > 0
    ? `${years} año${years === 1 ? '' : 's'}, ${remMonths} m.`
    : `${years} año${years === 1 ? '' : 's'}`;
}

function formatRiskBadge(level: 'bajo' | 'moderado' | 'alto'): { label: string; cls: string } {
  if (level === 'alto') return { label: 'Alto', cls: 'bg-red-100 text-red-800 border-red-200' };
  if (level === 'moderado')
    return { label: 'Moderado', cls: 'bg-amber-100 text-amber-900 border-amber-200' };
  return { label: 'Bajo', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
}

export function PatientEvolutionTab({
  patientId,
  patientName,
  currentUser,
  evolution,
  loading,
  onEvolutionUpdated,
  onStartConsultation,
  onOpenComparePhotos,
  onPreviewPdf,
}: PatientEvolutionTabProps) {
  const isAdmin = currentUser.role === 'podologa';
  const [statusFilter, setStatusFilter] = useState<'all' | EvolutionFindingStatus>('all');
  const [selectedFindingKey, setSelectedFindingKey] = useState<string | null>(null);
  const [resolvingKey, setResolvingKey] = useState<string | null>(null);
  const [pdfModalOpen, setPdfModalOpen] = useState(false);
  const [photoThumbs, setPhotoThumbs] = useState<Record<number, string>>({});

  // Inline referral follow-up editor state (Admin only)
  const [editingReferralVisitId, setEditingReferralVisitId] = useState<number | null>(null);
  const [referralOutcomeInput, setReferralOutcomeInput] = useState('');
  const [savingReferralVisitId, setSavingReferralVisitId] = useState<number | null>(null);

  // Held historical photo link confirmation state (Admin only)
  const [photoLinkSelections, setPhotoLinkSelections] = useState<Record<number, string>>({});
  const [confirmingPhotoId, setConfirmingPhotoId] = useState<number | null>(null);

  // Auto-select first individual lesion so the side panel is immediately informative
  useEffect(() => {
    if (!evolution) return;
    if (selectedFindingKey && evolution.foot_map.findings.some((f) => f.key === selectedFindingKey)) {
      return;
    }
    setSelectedFindingKey(evolution.foot_map.findings[0]?.key ?? null);
  }, [evolution, selectedFindingKey]);

  // Load authenticated photo thumbnails cleanly
  useEffect(() => {
    let cancelled = false;
    const created: string[] = [];

    async function loadPhotos() {
      if (!evolution || evolution.photos.items.length === 0) {
        setPhotoThumbs({});
        return;
      }
      const next: Record<number, string> = {};
      for (const ph of evolution.photos.items) {
        try {
          const blob = await apiClient.fetchVisitPhotoBlob(ph.id);
          if (cancelled) return;
          const url = URL.createObjectURL(blob);
          created.push(url);
          next[ph.id] = url;
        } catch {
          // ignore
        }
      }
      if (!cancelled) {
        setPhotoThumbs(next);
      }
    }

    void loadPhotos();
    return () => {
      cancelled = true;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [evolution]);

  const filteredFindings = useMemo(() => {
    if (!evolution) return [];
    if (statusFilter === 'all') return evolution.foot_map.findings;
    return evolution.foot_map.findings.filter((f) => f.status === statusFilter);
  }, [evolution, statusFilter]);

  const selectedFinding: EvolutionFootFinding | null = useMemo(() => {
    if (!evolution || !selectedFindingKey) return null;
    return evolution.foot_map.findings.find((f) => f.key === selectedFindingKey) ?? null;
  }, [evolution, selectedFindingKey]);

  // Other individual lesions in the same zone (so Dinorah can switch between Ulcer #1 and Ulcer #2 in 1 tap!)
  const siblingFindingsInSameZone: EvolutionFootFinding[] = useMemo(() => {
    if (!evolution || !selectedFinding) return [];
    return evolution.foot_map.findings.filter(
      (f) =>
        f.foot === selectedFinding.foot &&
        f.view === selectedFinding.view &&
        f.zone.toLowerCase() === selectedFinding.zone.toLowerCase()
    );
  }, [evolution, selectedFinding]);

  async function handleConfirmPhotoLink(photoId: number, defaultValue: string) {
    if (!isAdmin) return;
    const selected = (photoLinkSelections[photoId] ?? defaultValue).trim();
    if (!selected) return;
    setConfirmingPhotoId(photoId);
    try {
      const updated = await apiClient.confirmEvolutionPhotoLink(
        patientId,
        photoId,
        selected === '__visit__' ? { scope: 'visit' } : { finding_key: selected }
      );
      onEvolutionUpdated(updated);
      toast.success(
        selected === '__visit__'
          ? 'Fotografía confirmada como foto general de consulta.'
          : 'Vínculo fotográfico de lesión confirmado correctamente.'
      );
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'No se pudo confirmar el vínculo fotográfico.'
      );
    } finally {
      setConfirmingPhotoId(null);
    }
  }

  async function handleSetFindingStatus(
    finding: EvolutionFootFinding,
    target: 'resuelto' | 'persistente' | 'pendiente_reevaluacion' | 'auto'
  ) {
    if (!isAdmin) return;
    setResolvingKey(finding.key);
    try {
      let updated: PatientEvolution;
      if (target === 'auto') {
        if (!finding.resolution?.id) return;
        updated = await apiClient.deleteEvolutionResolution(patientId, finding.resolution.id);
        toast.success(`"${finding.zone}" regresó a clasificación automática.`);
      } else {
        updated = await apiClient.upsertEvolutionResolution(patientId, {
          finding_key: finding.key,
          foot: finding.foot,
          view: finding.view,
          zone: finding.zone,
          finding_type: finding.finding_type,
          status: target,
          source_visit_id: finding.last_visit_id,
        });
        const labels: Record<'resuelto' | 'persistente' | 'pendiente_reevaluacion', string> = {
          resuelto: 'Confirmado como resuelto',
          persistente: 'Marcado como persistente',
          pendiente_reevaluacion: 'Marcado para reevaluar',
        };
        toast.success(`${labels[target]}: ${finding.zone}.`);
      }
      onEvolutionUpdated(updated);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'No se pudo actualizar el estado del hallazgo.'
      );
    } finally {
      setResolvingKey(null);
    }
  }

  async function handleCloseReferral(
    ref: EvolutionReferralItem,
    nextStatus: 'atendida' | 'cerrada'
  ) {
    if (!isAdmin) return;
    setSavingReferralVisitId(ref.visit_id);
    try {
      const updated = await apiClient.updateEvolutionReferralFollowup(patientId, ref.visit_id, {
        status: nextStatus,
        outcome_note: referralOutcomeInput.trim() || undefined,
      });
      onEvolutionUpdated(updated);
      setEditingReferralVisitId(null);
      setReferralOutcomeInput('');
      toast.success(
        nextStatus === 'atendida'
          ? 'Referencia médica marcada como atendida.'
          : 'Seguimiento de referencia médica cerrado.'
      );
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'No se pudo actualizar el seguimiento de referencia.'
      );
    } finally {
      setSavingReferralVisitId(null);
    }
  }

  if (loading && !evolution) {
    return (
      <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex items-center gap-3 text-sm font-semibold text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-700" />
          Sintetizando historia clínica evolutiva...
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-20 animate-pulse rounded-2xl bg-slate-100" />
          ))}
        </div>
      </div>
    );
  }

  if (!evolution) {
    return null;
  }

  const { summary, metrics, photos, foot_map, pending_today, open_referrals } = evolution;

  // Graceful empty state when patient has 0 completed consultations
  if (summary.completed_visits_count === 0) {
    return (
      <section className="space-y-4">
        {summary.pending_drafts_count > 0 && (
          <div className="flex items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>
              Este expediente tiene{' '}
              <strong>
                {summary.pending_drafts_count} borrador
                {summary.pending_drafts_count === 1 ? '' : 'es'} pendiente
                {summary.pending_drafts_count === 1 ? '' : 's'} de firma
              </strong>{' '}
              de la podóloga titular. Los borradores no se muestran en la evolución clínica hasta
              ser firmados.
            </span>
          </div>
        )}

        <div className="flex flex-col items-center justify-center rounded-3xl border border-slate-200 bg-white px-6 py-12 text-center shadow-sm">
          <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
            <Sparkles className="h-7 w-7" />
          </div>
          <h3 className="text-lg font-extrabold text-slate-900">
            Historia Clínica Evolutiva lista para comenzar
          </h3>
          <p className="mt-1.5 max-w-md text-sm text-slate-500">
            A medida que registres consultas firmadas, signos, mapa podal y fotografías, esta vista
            construirá automáticamente la evolución completa sin capturas extra.
          </p>
          <button
            type="button"
            onClick={onStartConsultation}
            className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-700 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800"
          >
            <Plus className="h-4 w-4" />
            Iniciar primera consulta
          </button>
        </div>

        {pending_today.length > 0 && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h4 className="mb-3 flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <ClipboardCheck className="h-4 w-4 text-emerald-700" />
              Pendiente para hoy
            </h4>
            <div className="space-y-2">
              {pending_today.map((item) => (
                <div
                  key={item.id}
                  className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs ${
                    item.severity === 'high'
                      ? 'border-red-200 bg-red-50/70 text-red-950'
                      : item.severity === 'medium'
                        ? 'border-amber-200 bg-amber-50/70 text-amber-950'
                        : 'border-slate-200 bg-slate-50 text-slate-800'
                  }`}
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-bold">{item.title}</p>
                    <p className="mt-0.5 opacity-90">{item.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    );
  }

  // Match PodogramaEditor foot grouping: PI + PI together, PD + PD together
  const footPanels: Array<{ foot: PodogramaFoot; view: PodogramaView; title: string }> = [
    { foot: 'izquierdo', view: 'dorsal', title: 'PIE IZQUIERDO · DORSAL' },
    { foot: 'izquierdo', view: 'plantar', title: 'PIE IZQUIERDO · PLANTAR' },
    { foot: 'derecho', view: 'dorsal', title: 'PIE DERECHO · DORSAL' },
    { foot: 'derecho', view: 'plantar', title: 'PIE DERECHO · PLANTAR' },
  ];

  const heldReviewPhotos = photos.items.filter((ph) => ph.finding_link_review_needed === 1);
  const heldPhotoPendingIds = new Set(heldReviewPhotos.map((ph) => `photo-link-review-${ph.id}`));
  const nonReferralPending = pending_today.filter(
    (p) => p.category !== 'referencia' && !heldPhotoPendingIds.has(p.id)
  );

  return (
    <section className="space-y-5">
      {/* 1. Compact Clinical Snapshot Strip + Quick Action Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-100 bg-slate-50/80 px-3.5 py-2.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Consultas firmadas
              </p>
              <p className="mt-0.5 text-xl font-extrabold tabular-nums text-slate-900">
                {summary.completed_visits_count}
              </p>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/80 px-3.5 py-2.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Seguimiento
              </p>
              <p className="mt-0.5 text-base font-extrabold text-slate-900">
                {formatSpanLabel(summary.followup_span_days)}
              </p>
              {summary.first_visit_date && (
                <p className="text-[11px] text-slate-500">
                  Desde {formatDateShort(summary.first_visit_date)}
                </p>
              )}
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/80 px-3.5 py-2.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Última consulta
              </p>
              <p className="mt-0.5 text-base font-extrabold text-slate-900">
                {formatDateShort(summary.last_visit_date)}
              </p>
              {summary.days_since_last_visit !== null && (
                <p className="text-[11px] text-slate-500">
                  {summary.days_since_last_visit === 0
                    ? 'Hoy'
                    : `Hace ${summary.days_since_last_visit} día${
                        summary.days_since_last_visit === 1 ? '' : 's'
                      }`}
                </p>
              )}
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/80 px-3.5 py-2.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Hallazgos podales
              </p>
              <p className="mt-0.5 text-xl font-extrabold tabular-nums text-slate-900">
                {foot_map.counts.total}
              </p>
              <p className="text-[11px] text-emerald-700">
                {foot_map.counts.resuelto} resuelto{foot_map.counts.resuelto === 1 ? '' : 's'}
              </p>
            </div>
          </div>

          {(photos.items.length >= 2 || isAdmin) && (
            <div className="flex flex-wrap items-center gap-2">
              {photos.items.length >= 2 && (
                <button
                  type="button"
                  onClick={onOpenComparePhotos}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  <Columns2 className="h-4 w-4 text-cyan-600" />
                  Comparar fotos
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setPdfModalOpen(true)}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-sm font-bold text-emerald-800 hover:bg-emerald-100"
                >
                  <FileText className="h-4 w-4" />
                  Informe &ldquo;Mi evolución&rdquo; (PDF)
                </button>
              )}
            </div>
          )}
        </div>

        {/* Non-intrusive notice if unsigned draft(s) exist */}
        {summary.pending_drafts_count > 0 && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2 text-xs font-semibold text-amber-900">
            <Clock className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span>
              Hay {summary.pending_drafts_count} borrador
              {summary.pending_drafts_count === 1 ? '' : 'es'} pendiente
              {summary.pending_drafts_count === 1 ? '' : 's'} de firma de la podóloga (no incluido
              {summary.pending_drafts_count === 1 ? '' : 's'} en estas métricas evolutivas).
            </span>
          </div>
        )}
      </div>

      {/* 2. "Pendiente para hoy" Actionable Clinical Reminders + Persistent Open Referrals + Held Photo Links */}
      {(open_referrals.length > 0 || heldReviewPhotos.length > 0 || nonReferralPending.length > 0) && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <ClipboardCheck className="h-4 w-4 text-emerald-700" />
              Pendiente para hoy
            </h3>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-600">
              {open_referrals.length + heldReviewPhotos.length + nonReferralPending.length} punto
              {open_referrals.length + heldReviewPhotos.length + nonReferralPending.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {/* Held historical multi-lesion photo links awaiting clinician confirmation */}
            {heldReviewPhotos.map((ph) => {
              const visitFindings = foot_map.findings.filter((f) =>
                f.history.some((h) => h.visit_id === ph.visit_id)
              );
              const defaultChoice =
                (ph.finding_key && visitFindings.some((f) => f.key === ph.finding_key)
                  ? ph.finding_key
                  : visitFindings[0]?.key) ?? '__visit__';
              const currentSelection = photoLinkSelections[ph.id] ?? defaultChoice;
              const isSavingPhoto = confirmingPhotoId === ph.id;
              return (
                <div
                  key={`held-photo-${ph.id}`}
                  className="flex flex-col gap-2.5 rounded-xl border border-amber-300 bg-amber-50/85 px-3.5 py-3 text-xs text-amber-950"
                >
                  <div className="flex items-start gap-2.5">
                    {photoThumbs[ph.id] ? (
                      <img
                        src={photoThumbs[ph.id]}
                        alt={`Foto #${ph.id}`}
                        className="h-12 w-12 shrink-0 rounded-lg border border-amber-200 object-cover"
                      />
                    ) : (
                      <ImageIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-extrabold">
                          Confirmar vínculo fotográfico (Foto #{ph.id})
                        </p>
                        <span className="shrink-0 text-[10px] font-semibold opacity-75">
                          {formatDateShort(ph.fecha)}
                        </span>
                      </div>
                      <p className="mt-0.5 leading-relaxed opacity-90">
                        {ph.finding_link_review_reason ||
                          'Fotografía histórica en zona con múltiples lesiones — confirmar lesión asociada.'}
                      </p>
                    </div>
                  </div>
                  {isAdmin && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-amber-200/80 pt-2">
                      <select
                        value={currentSelection}
                        disabled={isSavingPhoto}
                        onChange={(e) =>
                          setPhotoLinkSelections((prev) => ({
                            ...prev,
                            [ph.id]: e.target.value,
                          }))
                        }
                        className="min-h-[32px] flex-1 rounded-lg border border-amber-300 bg-white px-2.5 text-xs font-semibold text-slate-800 focus:border-emerald-600 focus:outline-none"
                      >
                        {visitFindings.map((f) => {
                          const meta = getFindingMeta(f.finding_type);
                          const occ = f.history.find((h) => h.visit_id === ph.visit_id);
                          return (
                            <option key={f.key} value={f.key}>
                              {f.foot === 'izquierdo' ? 'PI' : 'PD'} ·{' '}
                              {f.view === 'dorsal' ? 'Dorsal' : 'Plantar'} — {f.zone} ({meta.label}
                              {occ ? `, x=${Math.round(occ.x)}, y=${Math.round(occ.y)}` : ''})
                            </option>
                          );
                        })}
                        <option value="__visit__">Foto general de consulta (sin lesión específica)</option>
                      </select>
                      <button
                        type="button"
                        disabled={isSavingPhoto}
                        onClick={() => void handleConfirmPhotoLink(ph.id, defaultChoice)}
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-[11px] font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
                      >
                        {isSavingPhoto ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        Confirmar vínculo
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {/* Persistent unresolved medical referrals (with Admin-only close/outcome control) */}
            {open_referrals.map((ref) => {
              const isEditing = editingReferralVisitId === ref.visit_id;
              const isSaving = savingReferralVisitId === ref.visit_id;
              return (
                <div
                  key={`open-ref-${ref.visit_id}`}
                  className="flex flex-col gap-2 rounded-xl border border-red-200 bg-red-50/80 px-3.5 py-3 text-xs text-red-950"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-extrabold">Referencia médica pendiente</p>
                        <span className="shrink-0 text-[10px] font-semibold opacity-75">
                          {formatDateShort(ref.fecha)}
                        </span>
                      </div>
                      <p className="mt-0.5 leading-relaxed opacity-95">{ref.referencia_medica}</p>
                    </div>
                  </div>

                  {isAdmin && !isEditing && (
                    <div className="pl-6">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingReferralVisitId(ref.visit_id);
                          setReferralOutcomeInput(ref.outcome_note ?? '');
                        }}
                        className="inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border border-red-300 bg-white px-2.5 text-[11px] font-bold text-red-900 hover:bg-red-100"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Registrar resultado / Cerrar seguimiento
                      </button>
                    </div>
                  )}

                  {isAdmin && isEditing && (
                    <div className="space-y-2 border-t border-red-200 pt-2 pl-6">
                      <input
                        type="text"
                        value={referralOutcomeInput}
                        onChange={(e) => setReferralOutcomeInput(e.target.value)}
                        placeholder="Resultado o nota de seguimiento (ej. Valorado por angiología, sin obstrucción)..."
                        className="w-full rounded-lg border border-red-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-red-600 focus:outline-none"
                      />
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() => handleCloseReferral(ref, 'atendida')}
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-lg bg-emerald-700 px-2.5 text-[11px] font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
                        >
                          {isSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                          Marcar atendida
                        </button>
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() => handleCloseReferral(ref, 'cerrada')}
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                        >
                          Cerrar seguimiento
                        </button>
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() => {
                            setEditingReferralVisitId(null);
                            setReferralOutcomeInput('');
                          }}
                          className="inline-flex min-h-[30px] items-center rounded-lg px-2 text-[11px] font-semibold text-red-800 hover:bg-red-100"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {nonReferralPending.map((item) => (
              <div
                key={item.id}
                className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-xs ${
                  item.severity === 'high'
                    ? 'border-red-200 bg-red-50/80 text-red-950'
                    : item.severity === 'medium'
                      ? 'border-amber-200 bg-amber-50/75 text-amber-950'
                      : 'border-sky-200 bg-sky-50/70 text-sky-950'
                }`}
              >
                {item.severity === 'high' ? (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                ) : item.severity === 'medium' ? (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                ) : (
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-extrabold">{item.title}</p>
                    {item.date && (
                      <span className="shrink-0 text-[10px] font-semibold opacity-75">
                        {formatDateShort(item.date)}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 leading-relaxed opacity-90">{item.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3. Evolución Clínica Table (Primera / Anterior / Actual) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
            <Activity className="h-4 w-4 text-emerald-700" />
            Evolución clínica
          </h3>
          {summary.completed_visits_count === 1 && (
            <span className="text-xs font-medium text-slate-500">
              Línea base inicial — se comparará a partir de la 2da consulta
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[540px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                <th className="py-2.5 pr-4">Indicador</th>
                <th className="px-3 py-2.5">Primera registrada</th>
                <th className="px-3 py-2.5">Anterior</th>
                <th className="pl-3 py-2.5">Actual</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {/* Dolor EVA */}
              <tr>
                <td className="py-3 pr-4 font-bold text-slate-800">Dolor (EVA 0–10)</td>
                {(['first', 'previous', 'latest'] as const).map((slot) => {
                  const pt = metrics.dolor_eva[slot];
                  return (
                    <td key={slot} className="px-3 py-3 tabular-nums">
                      {pt ? (
                        <div>
                          <span
                            className={`inline-flex rounded-lg border px-2 py-0.5 text-xs font-extrabold ${
                              pt.value >= 7
                                ? 'border-red-200 bg-red-50 text-red-800'
                                : pt.value >= 4
                                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                                  : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            }`}
                          >
                            {pt.value}/10
                          </span>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {formatDateShort(pt.date)}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs italic text-slate-400">Sin registro</span>
                      )}
                    </td>
                  );
                })}
              </tr>

              {/* Tamaño de lesión */}
              <tr>
                <td className="py-3 pr-4 font-bold text-slate-800">Tamaño de lesión (consulta)</td>
                {(['first', 'previous', 'latest'] as const).map((slot) => {
                  const pt = metrics.lesion[slot];
                  return (
                    <td key={slot} className="px-3 py-3 tabular-nums">
                      {pt ? (
                        <div>
                          <span className="font-bold text-slate-900">{pt.value.formatted}</span>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {formatDateShort(pt.date)}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs italic text-slate-400">Sin registro</span>
                      )}
                    </td>
                  );
                })}
              </tr>

              {/* Glucosa capilar */}
              <tr>
                <td className="py-3 pr-4 font-bold text-slate-800">Glucosa capilar</td>
                {(['first', 'previous', 'latest'] as const).map((slot) => {
                  const pt = metrics.glucosa_capilar[slot];
                  const highOrLow = pt ? pt.value >= 250 || pt.value <= 70 : false;
                  return (
                    <td key={slot} className="px-3 py-3 tabular-nums">
                      {pt ? (
                        <div>
                          <span
                            className={`font-bold ${
                              highOrLow ? 'text-red-700' : 'text-slate-900'
                            }`}
                          >
                            {pt.value} mg/dL
                          </span>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {formatDateShort(pt.date)}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs italic text-slate-400">Sin registro</span>
                      )}
                    </td>
                  );
                })}
              </tr>

              {/* Presión arterial */}
              <tr>
                <td className="py-3 pr-4 font-bold text-slate-800">Presión arterial (T.A.)</td>
                {(['first', 'previous', 'latest'] as const).map((slot) => {
                  const pt = metrics.presion_arterial[slot];
                  return (
                    <td key={slot} className="px-3 py-3 tabular-nums">
                      {pt ? (
                        <div>
                          <span className="font-bold text-slate-900">{pt.value}</span>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {formatDateShort(pt.date)}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs italic text-slate-400">Sin registro</span>
                      )}
                    </td>
                  );
                })}
              </tr>

              {/* Nivel de riesgo podológico (IWGDF — never downgraded by intact monofilament!) */}
              <tr>
                <td className="py-3 pr-4 font-bold text-slate-800">Nivel de riesgo podológico</td>
                {(['first', 'previous', 'latest'] as const).map((slot) => {
                  const pt = metrics.riesgo_nivel[slot];
                  const badge = pt ? formatRiskBadge(pt.value) : null;
                  return (
                    <td key={slot} className="px-3 py-3">
                      {pt && badge ? (
                        <div>
                          <span
                            className={`inline-flex rounded-lg border px-2 py-0.5 text-xs font-extrabold ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {formatDateShort(pt.date)}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs italic text-slate-400">Sin registro</span>
                      )}
                    </td>
                  );
                })}
              </tr>

              {/* Sensibilidad protectora (Factor de Riesgo) — tracked independently */}
              <tr>
                <td className="py-3 pr-4 font-bold text-slate-800">
                  Sensibilidad protectora (Factor de Riesgo)
                </td>
                {(['first', 'previous', 'latest'] as const).map((slot) => {
                  const pt = metrics.sensibilidad_protectora[slot];
                  return (
                    <td key={slot} className="px-3 py-3">
                      {pt ? (
                        <div>
                          <span
                            className={`inline-flex rounded-lg border px-2 py-0.5 text-xs font-extrabold ${
                              pt.value === 'conservada'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : 'border-red-200 bg-red-50 text-red-800'
                            }`}
                          >
                            {pt.value === 'conservada' ? 'Conservada' : 'Alterada'}
                          </span>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {formatDateShort(pt.date)}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs italic text-slate-400">Sin registro</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 4. Interactive Historical Foot Map + Individual Lesion Chronology Panel */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
              <Footprints className="h-4 w-4 text-emerald-700" />
              Mapa Podal Evolutivo
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Color del círculo = tipo de hallazgo · Punto de estado en esquina = evolución. Toca
              cualquier punto para ver el historial individual de esa lesión
              {isAdmin ? ' o cambiar su estado (Resuelto, Persistente, Reevaluar).' : '.'}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              Automático por consultas: <strong>Nuevo</strong> (solo última visita) ·{' '}
              <strong>Persistente</strong> (2+ consultas o marcado crónico) ·{' '}
              <strong>Reevaluar</strong> (visita anterior sin confirmar) ·{' '}
              <strong>Resuelto</strong> (confirmado por podóloga).
            </p>
          </div>

          {/* Status filter pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'Todos', count: foot_map.counts.total, dot: '#475569' },
                {
                  id: 'persistente',
                  label: 'Persistente',
                  count: foot_map.counts.persistente,
                  dot: STATUS_CONFIG.persistente.pinBg,
                },
                {
                  id: 'nuevo',
                  label: 'Nuevo',
                  count: foot_map.counts.nuevo,
                  dot: STATUS_CONFIG.nuevo.pinBg,
                },
                {
                  id: 'pendiente_reevaluacion',
                  label: 'Reevaluar',
                  count: foot_map.counts.pendiente_reevaluacion,
                  dot: STATUS_CONFIG.pendiente_reevaluacion.pinBg,
                },
                {
                  id: 'resuelto',
                  label: 'Resuelto',
                  count: foot_map.counts.resuelto,
                  dot: STATUS_CONFIG.resuelto.pinBg,
                },
              ] as const
            ).map((pill) => {
              const active = statusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setStatusFilter(pill.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold transition ${
                    active
                      ? 'border-slate-800 bg-slate-900 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: pill.dot }}
                  />
                  <span>{pill.label}</span>
                  <span className="tabular-nums opacity-80">{pill.count}</span>
                </button>
              );
            })}
          </div>
        </div>

        {foot_map.counts.total === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 px-5 py-8 text-center text-sm text-slate-500">
            Aún no hay marcadores registrados en el Mapa Podal de consultas completadas.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* 4 interactive foot views — exact PodogramaEditor aspect & circular colored numbered pins */}
            <div className="grid grid-cols-2 gap-3 lg:col-span-7">
              {footPanels.map((panel) => {
                const panelFindings = filteredFindings.filter(
                  (f) => f.foot === panel.foot && f.view === panel.view
                );
                return (
                  <div
                    key={`${panel.foot}-${panel.view}`}
                    className="flex flex-col items-center rounded-2xl border border-slate-200 bg-white p-3 shadow-sm"
                  >
                    <p className="mb-2 text-center text-[11px] font-extrabold tracking-wider text-slate-500">
                      {panel.title}
                    </p>
                    <div
                      className="relative w-full max-w-[190px] select-none overflow-visible rounded-2xl border border-slate-100 bg-white"
                      style={{ aspectRatio: '3 / 4' }}
                    >
                      <img
                        src={getFootImageSrc(panel.foot, panel.view)}
                        alt={panel.title}
                        className="pointer-events-none h-full w-full rounded-2xl object-cover"
                        draggable={false}
                      />
                      {panelFindings.map((finding) => {
                        const globalIndex =
                          foot_map.findings.findIndex((f) => f.key === finding.key) + 1;
                        const isSelected = selectedFindingKey === finding.key;
                        const meta = getFindingMeta(finding.finding_type);
                        const st = STATUS_CONFIG[finding.status];
                        return (
                          <button
                            key={finding.key}
                            type="button"
                            onClick={() => setSelectedFindingKey(finding.key)}
                            style={{
                              left: `${finding.x}%`,
                              top: `${finding.y}%`,
                              backgroundColor: meta.color,
                            }}
                            title={`#${globalIndex} ${meta.shortLabel} · ${finding.zone} (${st.label})`}
                            className={`group keep-circle animate-pin-pop absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white text-[10px] font-extrabold text-white shadow-md transition-transform duration-150 hover:z-[60] focus-visible:z-[60] hover:scale-125 ${
                              isSelected ? 'z-30 scale-115' : 'z-10'
                            } ${finding.status === 'resuelto' ? 'opacity-75' : ''}`}
                          >
                            {isSelected && (
                              <span
                                aria-hidden="true"
                                style={{ borderColor: meta.color }}
                                className="keep-circle animate-pin-pulse pointer-events-none absolute -inset-1 rounded-full border-2"
                              />
                            )}
                            <span className="relative z-10">{globalIndex}</span>
                            <span
                              aria-hidden="true"
                              style={{ backgroundColor: st.pinBg }}
                              className="keep-circle pointer-events-none absolute -right-1 -top-1 z-20 h-2.5 w-2.5 rounded-full border border-white shadow-sm"
                            />
                            <span className="pointer-events-none absolute bottom-full left-1/2 z-[70] mb-2 -translate-x-1/2 translate-y-1 scale-95 whitespace-nowrap rounded-lg bg-slate-900/95 px-2.5 py-1 text-[10px] font-bold text-white opacity-0 shadow-xl ring-1 ring-white/15 transition-all duration-150 ease-out group-hover:translate-y-0 group-hover:scale-100 group-hover:opacity-100">
                              #{globalIndex} · {meta.shortLabel} · {st.short}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Inline Individual Lesion Timeline Side Panel */}
            <div className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-slate-50/50 p-4 lg:col-span-5">
              {selectedFinding ? (
                <>
                  <div className="border-b border-slate-200 pb-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                          {selectedFinding.foot === 'derecho' ? 'Pie Derecho' : 'Pie Izquierdo'} ·{' '}
                          {selectedFinding.view === 'dorsal' ? 'Dorsal' : 'Plantar'}
                        </p>
                        <h4 className="break-words text-base font-extrabold text-slate-900">
                          {selectedFinding.zone}
                        </h4>
                      </div>
                      <span
                        className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold ${
                          STATUS_CONFIG[selectedFinding.status].badgeCls
                        }`}
                      >
                        {STATUS_CONFIG[selectedFinding.status].short}
                      </span>
                    </div>

                    {/* Quick selector when multiple distinct lesions exist in the same zone */}
                    {siblingFindingsInSameZone.length > 1 && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        {siblingFindingsInSameZone.map((sib) => {
                          const sibIdx =
                            foot_map.findings.findIndex((f) => f.key === sib.key) + 1;
                          const sibMeta = getFindingMeta(sib.finding_type);
                          const active = sib.key === selectedFinding.key;
                          return (
                            <button
                              key={sib.key}
                              type="button"
                              onClick={() => setSelectedFindingKey(sib.key)}
                              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                                active
                                  ? 'border-slate-900 bg-slate-900 text-white'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              <span
                                style={{ backgroundColor: sibMeta.color }}
                                className="keep-circle inline-block h-2 w-2 rounded-full"
                              />
                              #{sibIdx} {sibMeta.shortLabel}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Selected Individual Lesion Card + Admin 1-tap Status Controls */}
                    {(() => {
                      const globalIndex =
                        foot_map.findings.findIndex((f) => f.key === selectedFinding.key) + 1;
                      const meta = getFindingMeta(selectedFinding.finding_type);
                      const isBusy = resolvingKey === selectedFinding.key;
                      return (
                        <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex min-w-0 flex-1 items-start gap-2">
                              <span
                                style={{ backgroundColor: meta.color }}
                                className="keep-circle mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-extrabold text-white"
                              >
                                {globalIndex}
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="break-words text-xs font-extrabold text-slate-900">
                                  {meta.label}
                                </p>
                                <p className="mt-0.5 text-[11px] text-slate-500">
                                  {selectedFinding.occurrences_count} registro
                                  {selectedFinding.occurrences_count === 1 ? '' : 's'} ·{' '}
                                  {formatDateShort(selectedFinding.first_date)}
                                  {selectedFinding.first_date !== selectedFinding.last_date
                                    ? ` → ${formatDateShort(selectedFinding.last_date)}`
                                    : ''}
                                </p>
                              </div>
                            </div>
                          </div>

                          {selectedFinding.resolution && (
                            <p className="mt-1.5 text-[11px] font-medium text-slate-500">
                              Actualizado por{' '}
                              {selectedFinding.resolution.resolved_by_name ||
                                'Dinorah Salas Blancarte'}{' '}
                              el {formatDateShort(selectedFinding.resolution.resolved_at)}
                            </p>
                          )}

                          {isAdmin && (
                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy || selectedFinding.status === 'resuelto'}
                                onClick={() => handleSetFindingStatus(selectedFinding, 'resuelto')}
                                className={`inline-flex min-h-[30px] items-center gap-1 rounded-lg border px-2.5 text-[11px] font-bold transition disabled:opacity-50 ${
                                  selectedFinding.status === 'resuelto'
                                    ? 'border-emerald-500 bg-emerald-600 text-white'
                                    : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                }`}
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="h-3 w-3" />
                                )}
                                Resuelto
                              </button>
                              <button
                                type="button"
                                disabled={isBusy || selectedFinding.status === 'persistente'}
                                onClick={() =>
                                  handleSetFindingStatus(selectedFinding, 'persistente')
                                }
                                className={`inline-flex min-h-[30px] items-center gap-1 rounded-lg border px-2.5 text-[11px] font-bold transition disabled:opacity-50 ${
                                  selectedFinding.status === 'persistente'
                                    ? 'border-amber-500 bg-amber-500 text-white'
                                    : 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
                                }`}
                              >
                                Persistente
                              </button>
                              <button
                                type="button"
                                disabled={
                                  isBusy || selectedFinding.status === 'pendiente_reevaluacion'
                                }
                                onClick={() =>
                                  handleSetFindingStatus(
                                    selectedFinding,
                                    'pendiente_reevaluacion'
                                  )
                                }
                                className={`inline-flex min-h-[30px] items-center gap-1 rounded-lg border px-2.5 text-[11px] font-bold transition disabled:opacity-50 ${
                                  selectedFinding.status === 'pendiente_reevaluacion'
                                    ? 'border-violet-500 bg-violet-600 text-white'
                                    : 'border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-100'
                                }`}
                              >
                                Reevaluar
                              </button>
                              {selectedFinding.resolution?.id && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSetFindingStatus(selectedFinding, 'auto')}
                                  title="Volver a clasificación automática por consultas"
                                  className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 text-[11px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Auto
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  {/* Dedicated Longitudinal Timeline for THIS Individual Lesion */}
                  <div className="mt-3 max-h-[290px] flex-1 space-y-2.5 overflow-y-auto pr-1">
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                      Línea evolutiva de esta lesión ({selectedFinding.history.length})
                    </p>
                    {selectedFinding.history.map((h, idx) => {
                      const meta = getFindingMeta(h.finding_type);
                      return (
                        <div
                          key={`${h.visit_id}-${h.finding_key}-${idx}`}
                          className="rounded-xl border border-slate-200 bg-white p-3 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1 font-extrabold text-slate-900">
                              <CalendarDays className="h-3.5 w-3.5 text-emerald-700" />
                              {formatDateShort(h.fecha)}
                            </span>
                            <span className="font-bold text-slate-600">{meta.shortLabel}</span>
                          </div>
                          {h.note && <p className="mt-1 text-slate-700">{h.note}</p>}

                          {/* Lesion-specific measurement */}
                          {h.lesion_measurement && (
                            <p className="mt-1 font-semibold text-rose-700">
                              Medida de esta lesión: {h.lesion_measurement.formatted}
                            </p>
                          )}

                          {/* Visit-wide measurement explicitly distinguished */}
                          {!h.lesion_measurement && h.visit_lesion && (
                            <p className="mt-1 text-[11px] text-slate-500">
                              <span className="font-semibold">
                                Registro general de la consulta (sin zona asignada):
                              </span>{' '}
                              {h.visit_lesion.formatted}
                            </p>
                          )}

                          {h.procedimientos.length > 0 && (
                            <p className="mt-1 text-[11px] text-slate-500">
                              Procedimientos: {h.procedimientos.join(', ')}
                            </p>
                          )}

                          {/* Lesion-specific photos */}
                          {h.lesion_photos.length > 0 && (
                            <div className="mt-2">
                              <p className="mb-1 text-[10px] font-bold text-emerald-700">
                                Fotos vinculadas a esta zona:
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {h.lesion_photos.slice(0, 3).map((ph) =>
                                  photoThumbs[ph.id] ? (
                                    <img
                                      key={ph.id}
                                      src={photoThumbs[ph.id]}
                                      alt={ph.momento}
                                      className="h-12 w-12 rounded-lg border border-emerald-200 object-cover"
                                    />
                                  ) : null
                                )}
                              </div>
                            </div>
                          )}

                          {/* Unlinked visit-wide photos explicitly labeled */}
                          {h.lesion_photos.length === 0 && h.visit_photos.length > 0 && (
                            <div className="mt-2">
                              <p className="mb-1 text-[10px] italic text-slate-400">
                                Registro general de la consulta (sin zona asignada):
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {h.visit_photos.slice(0, 3).map((ph) =>
                                  photoThumbs[ph.id] ? (
                                    <img
                                      key={ph.id}
                                      src={photoThumbs[ph.id]}
                                      alt={ph.momento}
                                      className="h-11 w-11 rounded-lg border border-slate-200 object-cover opacity-90"
                                    />
                                  ) : null
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center py-8 text-center text-xs text-slate-500">
                  <Footprints className="mb-2 h-6 w-6 text-slate-300" />
                  <p>Selecciona un punto en el Mapa Podal para inspeccionar su evolución.</p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 5. Evolución Fotográfica Strip */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
            <ImageIcon className="h-4 w-4 text-emerald-700" />
            Evolución fotográfica ({photos.items.length})
          </h3>
          {photos.items.length >= 2 && (
            <button
              type="button"
              onClick={onOpenComparePhotos}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-cyan-200 bg-cyan-50 px-3 text-xs font-extrabold text-cyan-800 hover:bg-cyan-100"
            >
              <Columns2 className="h-3.5 w-3.5" />
              Comparador interactivo (cortina)
            </button>
          )}
        </div>

        {photos.items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 px-5 py-6 text-center text-xs text-slate-500">
            No hay fotografías en consultas completadas todavía.
          </div>
        ) : (
          <div className="flex gap-3 overflow-x-auto pb-2">
            {photos.items.map((photo, idx) => {
              const isFirst = photos.highlights.first?.id === photo.id;
              const isLatest = photos.highlights.latest?.id === photo.id;
              const momentLabel =
                photo.momento === 'antes'
                  ? 'Antes'
                  : photo.momento === 'despues'
                    ? 'Después'
                    : 'Seguimiento';
              return (
                <div
                  key={photo.id}
                  className="w-44 shrink-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
                >
                  <div className="relative aspect-[4/3] w-full bg-slate-100">
                    {photoThumbs[photo.id] ? (
                      <img
                        src={photoThumbs[photo.id]}
                        alt={`${momentLabel} ${photo.fecha}`}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-slate-400">
                        <ImageIcon className="h-5 w-5" />
                      </div>
                    )}
                    {(isFirst || isLatest) && (
                      <span className="absolute left-2 top-2 rounded-full bg-slate-900/80 px-2 py-0.5 text-[10px] font-bold text-white">
                        {isFirst && idx === 0 ? 'Inicial' : 'Más reciente'}
                      </span>
                    )}
                  </div>
                  <div className="p-2.5">
                    <p className="text-xs font-extrabold text-slate-900">
                      {momentLabel} · {formatDateShort(photo.fecha)}
                    </p>
                    {photo.anatomical_zone && (
                      <p className="mt-0.5 truncate text-[10px] font-bold text-emerald-700">
                        Zona: {photo.anatomical_zone}
                      </p>
                    )}
                    {photo.nota && (
                      <p className="mt-0.5 truncate text-[11px] text-slate-500">{photo.nota}</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Curated "Mi evolución podológica" PDF Modal (Admin only) */}
      {isAdmin && pdfModalOpen && (
        <EvolutionPdfModal
          patientId={patientId}
          patientName={patientName}
          evolution={evolution}
          onClose={() => setPdfModalOpen(false)}
          onPreviewPdf={onPreviewPdf}
        />
      )}
    </section>
  );
}
