import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Award,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Clock,
  Columns2,
  CreditCard,
  Download,
  Edit3,
  Eye,
  FileCheck2,
  FileText,
  FlaskConical,
  Footprints,
  MessageCircle,
  MessageCircleOff,
  Phone,
  Plus,
  Receipt,
  RefreshCw,
  Save,
  ScanLine,
  Star,
  Stethoscope,
  Trash2,
  TrendingUp,
  User,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, apiClient } from '../api/client';
import {
  clearPendingFinanceOp,
  getPendingFinanceOp,
  setPendingFinanceOp,
  type PendingFinanceOp,
} from '../utils/pendingFinanceOps';
import { saveDownloadedBlob } from '../utils/saveDownload';
import { AnimatedCheckmark } from '../components/AnimatedCheckmark';
import { AppointmentFormModal } from '../components/AppointmentFormModal';
import { useSlidingTabIndicator } from '../hooks/useSlidingTabIndicator';
import { ConsentModal, PdfViewerModal } from '../components/ConsentModal';
import {
  CrossVisitPhotoCompareModal,
  type CrossVisitPhotoItem,
} from '../components/CrossVisitPhotoCompareModal';
import {
  computeOverallProtectiveSensitivity,
  createEmptyFactorDeRiesgo,
  FactorDeRiesgoEditor,
  normalizeFactorDeRiesgo,
} from '../components/FactorDeRiesgoEditor';
import { hasRealAlertText, MedicalAlertBanner } from '../components/MedicalAlertBanner';
import { OrthoticsTabPanel } from '../components/OrthoticsTabPanel';
import { PatientEvolutionTab } from '../components/PatientEvolutionTab';
import { PatientForm } from '../components/PatientForm';
import { PodogramaEditor } from '../components/PodogramaEditor';
import { SkeletonPatientDetail } from '../components/Skeletons';
import { isFramelessWindowsDesktop } from '../components/TitleBar';
import { toast } from '../components/ToastProvider';
import {
  evaluateBloodPressure,
  evaluateGlucose,
  generateIdempotencyKey,
  parseMoneyInput,
  round2,
} from '../components/visit/visitHelpers';
import { VisitFormModal } from '../components/VisitFormModal';
import { VisitPhotosPanel } from '../components/VisitPhotosPanel';
import { getLoyaltyThreshold, subscribeLoyaltyThreshold } from '../utils/appPrefs';
import { openWhatsAppChat } from '../utils/whatsapp';
import { TicketPdfModal } from './BillingPage';
import type {
  AppointmentPayload,
  DebtPayment,
  FactorDeRiesgoData,
  OrthoticOrder,
  Patient,
  PatientDocument,
  PatientEvolution,
  PatientPayload,
  PatientRiskAssessmentsResponse,
  PhotoComparison,
  PodogramaReport,
  RiskAssessmentRecord,
  SimplePaymentMethod,
  Ticket,
  User as AuthUser,
  Visit,
  VisitPayload,
  VisitPhoto,
} from '../types';

interface PatientDetailPageProps {
  patientId: number;
  currentUser: AuthUser;
  initialAppointmentId?: number | null;
  onConsumedInitialAppointment?: () => void;
  onScanDocument?: (patient: {
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
  }) => void;
  onOpenMapaPodal?: (patient: {
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
  }) => void;
  onOpenConsent?: (patient: {
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
  }) => void;
  onOpenBilling?: (patient: {
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
    visitId?: number;
  }) => void;
  onBack: () => void;
  onDeleted: () => void;
}

type DetailTab =
  | 'evolution'
  | 'visits'
  | 'risk'
  | 'podograma'
  | 'orthotics'
  | 'billing'
  | 'documents'
  | 'profile';

function formatMxn(amount: number): string {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
  }).format(amount);
}

function formatDateEs(isoDate: string | null): string {
  if (!isoDate) {
    return 'Sin fecha';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return isoDate;
  }
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

function InfoField({ label, value }: { label: string; value?: string | number | null }) {
  const display =
    value !== null && value !== undefined && String(value).trim() !== ''
      ? String(value)
      : 'Sin registrar';
  const isEmpty = display === 'Sin registrar';

  return (
    <div className="rounded-xl bg-slate-50 px-3.5 py-2.5">
      <p className="text-xs font-semibold text-slate-500">{label}</p>
      <p className={`mt-0.5 text-sm font-semibold ${isEmpty ? 'text-slate-400' : 'text-slate-900'}`}>
        {display}
      </p>
    </div>
  );
}

export function PatientDetailPage({
  patientId,
  currentUser,
  initialAppointmentId,
  onConsumedInitialAppointment,
  onScanDocument,
  onOpenMapaPodal,
  onOpenConsent,
  onOpenBilling,
  onBack,
  onDeleted,
}: PatientDetailPageProps) {
  const [patient, setPatient] = useState<Patient | null>(null);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [podogramaReports, setPodogramaReports] = useState<PodogramaReport[]>([]);
  const [expandedPodogramaIds, setExpandedPodogramaIds] = useState<Set<number>>(new Set());
  const [downloadingPodogramaId, setDownloadingPodogramaId] = useState<number | null>(null);
  const [downloadingVisitPdfId, setDownloadingVisitPdfId] = useState<number | null>(null);
  const [downloadingVisitCompletePdfId, setDownloadingVisitCompletePdfId] = useState<number | null>(
    null
  );
  const [downloadingFullChart, setDownloadingFullChart] = useState(false);
  const [loyaltyThreshold, setLoyaltyThresholdState] = useState<number>(() => getLoyaltyThreshold());
  useEffect(() => subscribeLoyaltyThreshold(setLoyaltyThresholdState), []);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [debtPayments, setDebtPayments] = useState<DebtPayment[]>([]);
  const [viewingTicket, setViewingTicket] = useState<Ticket | null>(null);
  const [documents, setDocuments] = useState<PatientDocument[]>([]);
  const [riskInfo, setRiskInfo] = useState<PatientRiskAssessmentsResponse | null>(null);
  const [orthoticOrders, setOrthoticOrders] = useState<OrthoticOrder[]>([]);
  const [comparePhotosModalOpen, setComparePhotosModalOpen] = useState(false);
  const [compareMapsMode, setCompareMapsMode] = useState(false);
  const [compareMapLeftId, setCompareMapLeftId] = useState<number | null>(null);
  const [compareMapRightId, setCompareMapRightId] = useState<number | null>(null);
  const [expandedRiskIds, setExpandedRiskIds] = useState<Set<number>>(new Set());
  const [newRiskModalOpen, setNewRiskModalOpen] = useState(false);
  const [newRiskDraft, setNewRiskDraft] = useState<FactorDeRiesgoData>(() =>
    createEmptyFactorDeRiesgo()
  );
  const [savingStandaloneRisk, setSavingStandaloneRisk] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [evolution, setEvolution] = useState<PatientEvolution | null>(null);
  const [evolutionPdfPreview, setEvolutionPdfPreview] = useState<{
    url: string;
    title: string;
    filename: string;
  } | null>(null);
  const initialTabPatientRef = useRef<number | null>(null);

  const [activeTab, setActiveTab] = useState<DetailTab>('visits');
  const { listRef: detailTabsRef, indicator: detailTabBar } = useSlidingTabIndicator(activeTab);
  const [expandedVisitIds, setExpandedVisitIds] = useState<Set<number>>(new Set());

  const [editSection, setEditSection] = useState<'personal' | 'alerts' | 'family' | 'tracking' | null>(
    null
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [archiving, setArchiving] = useState(false);

  async function handleToggleArchive() {
    if (!patient || archiving) return;
    setArchiving(true);
    setError(null);
    try {
      const nextArchived = patient.archivado !== 1;
      const updated = await apiClient.archivePatient(patient.id, nextArchived);
      setPatient(updated);
      setConfirmDelete(false);
      toast.success(
        nextArchived
          ? `Expediente archivado: ${updated.apellidos}, ${updated.nombres} (historial conservado).`
          : `Expediente restaurado a la lista activa: ${updated.apellidos}, ${updated.nombres}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cambiar el estado de archivo.');
    } finally {
      setArchiving(false);
    }
  }

  // Phase 2 modals
  const [visitModalOpen, setVisitModalOpen] = useState(false);
  const [editingVisit, setEditingVisit] = useState<Visit | null>(null);
  const [confirmDeleteVisit, setConfirmDeleteVisit] = useState<Visit | null>(null);
  const [deletingVisit, setDeletingVisit] = useState(false);
  const [voidVisitTarget, setVoidVisitTarget] = useState<Visit | null>(null);
  const [voidVisitMotivo, setVoidVisitMotivo] = useState('');
  const [voidingVisit, setVoidingVisit] = useState(false);
  const [signingVisitId, setSigningVisitId] = useState<number | null>(null);
  const [showVoidedVisits, setShowVoidedVisits] = useState(false);

  const [consentModalOpen, setConsentModalOpen] = useState(false);
  const [viewingDocument, setViewingDocument] = useState<PatientDocument | null>(null);
  const [downloadingDocId, setDownloadingDocId] = useState<number | null>(null);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<PatientDocument | null>(null);
  const [deletingDoc, setDeletingDoc] = useState(false);

  // Phase 3 quick scheduling from patient profile
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [linkedAppointmentId, setLinkedAppointmentId] = useState<number | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [headerScrolledPast, setHeaderScrolledPast] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = headerRef.current;
    if (!el || loading || !patient) {
      setHeaderScrolledPast(false);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        setHeaderScrolledPast(!entry.isIntersecting);
      },
      { threshold: 0, rootMargin: '-44px 0px 0px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loading, patient]);

  useEffect(() => {
    if (successNotice) {
      toast.success(successNotice);
      setSuccessNotice(null);
    }
  }, [successNotice]);

  // Direct Abono / Balance Payment modal right on the Expediente
  const [abonoModalOpen, setAbonoModalOpen] = useState(false);
  const [abonoAmountInput, setAbonoAmountInput] = useState('');
  const [abonoMethod, setAbonoMethod] = useState<SimplePaymentMethod>('efectivo');
  const [abonoNote, setAbonoNote] = useState('');
  const [savingAbono, setSavingAbono] = useState(false);
  const [abonoError, setAbonoError] = useState<string | null>(null);
  const [abonoReconcile, setAbonoReconcile] = useState<
    | { phase: 'idle' }
    | { phase: 'checking'; pending: PendingFinanceOp }
    | {
        phase: 'recovered';
        amount: number;
        method: SimplePaymentMethod;
        remainingBalance: number;
        notaOrMotivo?: string | null;
      }
    | { phase: 'not_saved'; pending: PendingFinanceOp }
    | { phase: 'uncertain'; pending: PendingFinanceOp; errorMessage: string }
  >({ phase: 'idle' });
  const abonoReconcileReqIdRef = useRef(0);
  const abonoParsedAmount = round2(parseMoneyInput(abonoAmountInput));
  const abonoEffectiveAmount = patient
    ? Math.min(round2(patient.saldo_pendiente), abonoParsedAmount)
    : abonoParsedAmount;
  const normalizedAbonoSignature = JSON.stringify({
    pid: patient?.id ?? null,
    montoCents: Math.round(abonoEffectiveAmount * 100),
    metodo: abonoMethod,
    nota: abonoNote.trim(),
  });
  const abonoIdempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const pendingUncertainAbonoRef = useRef<{
    key: string;
    normalizedSignature: string;
  } | null>(null);
  const preserveAbonoKeyForSigRef = useRef<string | null>(null);

  useEffect(() => {
    // NEVER rotate abonoIdempotencyKeyRef while an uncertain transport failure is unresolved
    if (pendingUncertainAbonoRef.current) return;
    if (
      preserveAbonoKeyForSigRef.current !== null &&
      preserveAbonoKeyForSigRef.current === normalizedAbonoSignature
    ) {
      return;
    }
    preserveAbonoKeyForSigRef.current = null;
    abonoIdempotencyKeyRef.current = generateIdempotencyKey();
  }, [normalizedAbonoSignature]);

  async function reconcilePendingAbono(targetPatient: Patient, pending: PendingFinanceOp) {
    const reqId = ++abonoReconcileReqIdRef.current;
    setAbonoReconcile({ phase: 'checking', pending });
    setAbonoError(null);
    try {
      const recovered = await apiClient.getDebtPaymentByIdempotencyKey(pending.key);
      if (reqId !== abonoReconcileReqIdRef.current) return;
      if (recovered) {
        clearPendingFinanceOp('abono', targetPatient.id);
        pendingUncertainAbonoRef.current = null;
        preserveAbonoKeyForSigRef.current = null;
        abonoIdempotencyKeyRef.current = generateIdempotencyKey();
        const remainingDebt = round2(Math.max(0, recovered.saldo_pendiente));
        setPatient((prev) =>
          prev && prev.id === targetPatient.id ? { ...prev, saldo_pendiente: remainingDebt } : prev
        );
        setDebtPayments((prev) => {
          if (prev.some((p) => p.id === recovered.payment.id)) return prev;
          return [recovered.payment, ...prev];
        });
        setAbonoAmountInput(remainingDebt > 0 ? remainingDebt.toFixed(2) : '');
        setAbonoNote('');
        setAbonoReconcile({
          phase: 'recovered',
          amount: recovered.payment.monto,
          method: recovered.payment.metodo_pago,
          remainingBalance: remainingDebt,
          notaOrMotivo: recovered.payment.nota ?? pending.notaOrMotivo,
        });
        return;
      }

      // Case B: Confirmed 404 (server never saved previous attempt)
      clearPendingFinanceOp('abono', targetPatient.id);
      pendingUncertainAbonoRef.current = null;
      abonoIdempotencyKeyRef.current = pending.key;
      preserveAbonoKeyForSigRef.current = pending.normalizedSignature;
      setAbonoAmountInput(pending.monto.toFixed(2));
      setAbonoMethod(pending.metodo);
      setAbonoNote(pending.notaOrMotivo);
      setAbonoReconcile({ phase: 'not_saved', pending });
      void apiClient
        .getPatient(targetPatient.id)
        .then((fresh) => {
          if (reqId === abonoReconcileReqIdRef.current) {
            setPatient((prev) => (prev && prev.id === fresh.id ? fresh : prev));
          }
        })
        .catch(() => undefined);
    } catch (err) {
      if (reqId !== abonoReconcileReqIdRef.current) return;
      // Case C: Lookup failed -> preserve key & display explicit uncertainty panel
      abonoIdempotencyKeyRef.current = pending.key;
      pendingUncertainAbonoRef.current = {
        key: pending.key,
        normalizedSignature: pending.normalizedSignature,
      };
      setAbonoAmountInput(pending.monto.toFixed(2));
      setAbonoMethod(pending.metodo);
      setAbonoNote(pending.notaOrMotivo);
      setAbonoReconcile({
        phase: 'uncertain',
        pending,
        errorMessage:
          err instanceof Error
            ? err.message
            : 'No se pudo consultar el estado del abono anterior.',
      });
    }
  }

  function openAbonoModal() {
    if (!patient) return;
    const pending = getPendingFinanceOp('abono', patient.id);
    if (!pending && patient.saldo_pendiente <= 0) return;
    setAbonoError(null);
    setAbonoModalOpen(true);

    if (pending) {
      abonoIdempotencyKeyRef.current = pending.key;
      pendingUncertainAbonoRef.current = {
        key: pending.key,
        normalizedSignature: pending.normalizedSignature,
      };
      setAbonoAmountInput(pending.monto.toFixed(2));
      setAbonoMethod(pending.metodo);
      setAbonoNote(pending.notaOrMotivo);
      void reconcilePendingAbono(patient, pending);
      return;
    }

    const reqId = ++abonoReconcileReqIdRef.current;
    pendingUncertainAbonoRef.current = null;
    preserveAbonoKeyForSigRef.current = null;
    abonoIdempotencyKeyRef.current = generateIdempotencyKey();
    setAbonoReconcile({ phase: 'idle' });
    const cachedDebtStr = round2(Math.max(0, patient.saldo_pendiente)).toFixed(2);
    setAbonoAmountInput(cachedDebtStr);
    setAbonoMethod('efectivo');
    setAbonoNote('');

    // Background refresh to prevent stale balance if debt was paid from Cobros
    const targetId = patient.id;
    void apiClient
      .getPatient(targetId)
      .then((fresh) => {
        if (reqId !== abonoReconcileReqIdRef.current) return;
        setPatient((prev) => (prev && prev.id === fresh.id ? fresh : prev));
        const freshDebtStr = round2(Math.max(0, fresh.saldo_pendiente)).toFixed(2);
        setAbonoAmountInput((prev) => (prev === cachedDebtStr ? freshDebtStr : prev));
      })
      .catch(() => undefined);
  }

  function closeAbonoModal() {
    // NEVER clear pendingFinanceOps on cancel/close so reopening reconciles the unresolved key
    abonoReconcileReqIdRef.current++;
    setAbonoModalOpen(false);
    setAbonoReconcile({ phase: 'idle' });
  }

  async function handleSubmitAbono(event: React.FormEvent) {
    event.preventDefault();
    if (!patient) return;
    setAbonoError(null);
    setSavingAbono(true);
    try {
      // v1.6.18 + v1.6.19: Check read-only whether a prior uncertain abono POST was already committed
      const activePending =
        pendingUncertainAbonoRef.current ?? getPendingFinanceOp('abono', patient.id);
      if (activePending) {
        const recovered = await apiClient.getDebtPaymentByIdempotencyKey(activePending.key);
        if (recovered) {
          clearPendingFinanceOp('abono', patient.id);
          pendingUncertainAbonoRef.current = null;
          preserveAbonoKeyForSigRef.current = null;
          abonoIdempotencyKeyRef.current = generateIdempotencyKey();
          setPatient((prev) => (prev ? { ...prev, saldo_pendiente: recovered.saldo_pendiente } : prev));
          setDebtPayments((prev) => {
            if (prev.some((p) => p.id === recovered.payment.id)) return prev;
            return [recovered.payment, ...prev];
          });
          setAbonoModalOpen(false);
          setAbonoReconcile({ phase: 'idle' });
          if (activePending.normalizedSignature !== normalizedAbonoSignature) {
            toast.warning(
              `Se recuperó el abono existente (${formatMxn(recovered.payment.monto)}) registrado antes de la interrupción para evitar duplicarlo.`
            );
          } else {
            toast.info(`Abono de ${formatMxn(recovered.payment.monto)} recuperado correctamente.`);
          }
          return;
        }
        // Confirmed 404 (never committed): clear lock & rotate only if normalized payload genuinely changed
        clearPendingFinanceOp('abono', patient.id);
        pendingUncertainAbonoRef.current = null;
        preserveAbonoKeyForSigRef.current = null;
        if (activePending.normalizedSignature !== normalizedAbonoSignature) {
          abonoIdempotencyKeyRef.current = generateIdempotencyKey();
        }
      }

      const parsed = round2(parseMoneyInput(abonoAmountInput));
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setAbonoError('Ingresa un monto válido mayor a $0.00.');
        return;
      }
      const maxPayable = round2(patient.saldo_pendiente);
      const monto = Math.min(maxPayable, parsed);

      const pendingOp: PendingFinanceOp = {
        key: abonoIdempotencyKeyRef.current,
        patientId: patient.id,
        normalizedSignature: normalizedAbonoSignature,
        monto,
        metodo: abonoMethod,
        notaOrMotivo: abonoNote.trim(),
        createdAt: Date.now(),
      };
      pendingUncertainAbonoRef.current = {
        key: pendingOp.key,
        normalizedSignature: pendingOp.normalizedSignature,
      };
      setPendingFinanceOp('abono', pendingOp);

      const now = new Date();
      const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
        now.getDate()
      ).padStart(2, '0')}`;
      const res = await apiClient.recordDebtPayment({
        patient_id: patient.id,
        fecha: todayIso,
        monto,
        metodo_pago: abonoMethod,
        nota: abonoNote.trim() || undefined,
        idempotency_key: abonoIdempotencyKeyRef.current,
      });
      clearPendingFinanceOp('abono', patient.id);
      pendingUncertainAbonoRef.current = null;
      preserveAbonoKeyForSigRef.current = null;
      abonoIdempotencyKeyRef.current = generateIdempotencyKey();
      setPatient((prev) => (prev ? { ...prev, saldo_pendiente: res.saldo_pendiente } : prev));
      setDebtPayments((prev) => {
        if (prev.some((p) => p.id === res.payment.id)) return prev;
        return [res.payment, ...prev];
      });
      setAbonoModalOpen(false);
      setAbonoReconcile({ phase: 'idle' });
      setSuccessNotice(
        res.saldo_pendiente <= 0
          ? `¡Saldo liquidado! Se registró el pago de ${formatMxn(monto)} (${abonoMethod}).`
          : `Abono de ${formatMxn(monto)} registrado (${abonoMethod}). Saldo restante: ${formatMxn(
              res.saldo_pendiente
            )}.`
      );
    } catch (err) {
      if (err instanceof ApiError && [400, 403, 404, 409].includes(err.status)) {
        clearPendingFinanceOp('abono', patient.id);
        pendingUncertainAbonoRef.current = null;
      }
      setAbonoError(err instanceof Error ? err.message : 'No se pudo registrar el abono.');
    } finally {
      setSavingAbono(false);
    }
  }

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        patientData,
        visitsData,
        docsData,
        podoData,
        ticketsData,
        debtData,
        riskData,
        orthoticsData,
        evolutionData,
      ] = await Promise.all([
        apiClient.getPatient(patientId),
        apiClient.listVisits(patientId, true),
        apiClient.listDocuments(patientId),
        apiClient.listPodogramaReports(patientId),
        apiClient.listTickets({ patient_id: patientId }),
        apiClient.listDebtPayments({ patient_id: patientId }),
        apiClient.getPatientRiskAssessments(patientId),
        apiClient.listOrthoticOrders(patientId).catch(() => [] as OrthoticOrder[]),
        apiClient.getPatientEvolution(patientId).catch(() => null as PatientEvolution | null),
      ]);
      setPatient(patientData);
      setVisits(visitsData);
      setDocuments(docsData);
      setPodogramaReports(podoData);
      if (podoData.length >= 2) {
        setCompareMapLeftId(podoData[podoData.length - 1].id);
        setCompareMapRightId(podoData[0].id);
      }
      setTickets(ticketsData);
      setDebtPayments(debtData);
      setRiskInfo(riskData);
      setOrthoticOrders(orthoticsData);
      setEvolution(evolutionData);
      if (initialTabPatientRef.current !== patientId) {
        initialTabPatientRef.current = patientId;
        setActiveTab('visits');
      }
      setExpandedRiskIds(
        riskData.assessments.length > 0 ? new Set([riskData.assessments[0].id]) : new Set()
      );
      // Start Mapa Podal items minimized/collapsed by default so dates are scannable
      setExpandedPodogramaIds(new Set());
      // Expand the most recent active visit by default for quick clinical review
      const firstActiveVisit = visitsData.find((v) => !v.anulada);
      if (firstActiveVisit) {
        setExpandedVisitIds(new Set([firstActiveVisit.id]));
      } else {
        setExpandedVisitIds(new Set());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el expediente del paciente.');
    } finally {
      setLoading(false);
    }
  }, [patientId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (initialAppointmentId && !loading && patient) {
      setLinkedAppointmentId(initialAppointmentId);
      setEditingVisit(null);
      setVisitModalOpen(true);
      onConsumedInitialAppointment?.();
    }
  }, [initialAppointmentId, loading, patient, onConsumedInitialAppointment]);

  function toggleVisitExpanded(visitId: number) {
    setExpandedVisitIds((prev) => {
      const next = new Set(prev);
      if (next.has(visitId)) {
        next.delete(visitId);
      } else {
        next.add(visitId);
      }
      return next;
    });
  }

  async function handleUpdatePatient(payload: PatientPayload) {
    if (!patient) {
      return;
    }
    const prevOptOut = Boolean(patient.whatsapp_opt_out === 1);
    const nextOptOut = Boolean(payload.whatsapp_opt_out);
    const updated = await apiClient.updatePatient(patient.id, payload);
    // Commit the updated patient (and its incremented profile_version) immediately
    // so retrying a failed opt-out call never hits a stale-version 409 Conflict.
    setPatient(updated);
    if (nextOptOut !== prevOptOut) {
      try {
        const optUpdated = await apiClient.setPatientWhatsAppOptOut(patient.id, nextOptOut);
        setPatient(optUpdated);
      } catch (err) {
        const detail =
          err instanceof Error && err.message ? ` (${err.message})` : '';
        throw new Error(
          `Los datos del expediente se guardaron, pero falló actualizar la exclusión de WhatsApp${detail}. Pulsa Guardar de nuevo para reintentar.`
        );
      }
    }
    setEditSection(null);
  }

  async function handleDeletePatient() {
    if (!patient) {
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await apiClient.deletePatient(patient.id);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el expediente.');
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  }

  async function handleSaveVisit(
    payload: VisitPayload,
    keepModalOpen = false,
    existingVisitId?: number
  ): Promise<Visit | void> {
    if (!patient) {
      return;
    }
    const targetVisitId = existingVisitId ?? editingVisit?.id ?? null;
    if (targetVisitId) {
      const updated = await apiClient.updateVisit(targetVisitId, payload);
      setVisits((prev) => prev.map((v) => (v.id === updated.id ? updated : v)));
      if (!keepModalOpen) {
        setEditingVisit(null);
        setVisitModalOpen(false);
      } else {
        setEditingVisit(updated);
      }
      try {
        const refreshedPatient = await apiClient.getPatient(patient.id);
        setPatient(refreshedPatient);
      } catch {
        // Non-fatal: visit is already persisted; keep modal state intact
      }
      return updated;
    } else {
      const { visit } = await apiClient.createVisit(patient.id, {
        ...payload,
        appointment_id: linkedAppointmentId,
      });
      setVisits((prev) => (prev.some((v) => v.id === visit.id) ? prev.map((v) => (v.id === visit.id ? visit : v)) : [visit, ...prev]));
      setExpandedVisitIds((prev) => new Set(prev).add(visit.id));
      setActiveTab('visits');
      setLinkedAppointmentId(null);
      if (keepModalOpen) {
        setEditingVisit(visit);
      } else {
        setVisitModalOpen(false);
      }
      try {
        const refreshedPatient = await apiClient.getPatient(patient.id);
        setPatient(refreshedPatient);
      } catch {
        // Non-fatal: return the saved visit so VisitFormModal never retries as a duplicate create
      }
      return visit;
    }
  }

  async function handleQuickSchedule(payload: AppointmentPayload) {
    await apiClient.createAppointment(payload);
    setScheduleModalOpen(false);
    setSuccessNotice('Cita agendada correctamente en la agenda de la clínica.');
    window.setTimeout(() => setSuccessNotice(null), 5000);
  }

  async function handleSignVisit(visit: Visit) {
    setSigningVisitId(visit.id);
    setError(null);
    try {
      const signed = await apiClient.signVisit(visit.id, {
        expected_revision: visit.clinical_revision ?? 1,
      });
      setVisits((prev) => prev.map((v) => (v.id === signed.id ? signed : v)));
      if (patient) {
        const refreshedPatient = await apiClient.getPatient(patient.id);
        setPatient(refreshedPatient);
      }
      toast.success('Consulta firmada y validada por la podóloga titular.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo firmar la consulta.');
    } finally {
      setSigningVisitId(null);
    }
  }

  async function handleConfirmVoidVisit(e: React.FormEvent) {
    e.preventDefault();
    if (!voidVisitTarget) return;
    const reason = voidVisitMotivo.trim();
    if (reason.length < 3) {
      setError('Escribe el motivo de anulación (mínimo 3 caracteres).');
      return;
    }
    setVoidingVisit(true);
    setError(null);
    try {
      const { visit: voided } = await apiClient.voidVisit(voidVisitTarget.id, reason);
      setVisits((prev) => prev.map((v) => (v.id === voided.id ? voided : v)));
      if (patient) {
        const refreshedPatient = await apiClient.getPatient(patient.id);
        setPatient(refreshedPatient);
      }
      setVoidVisitTarget(null);
      setVoidVisitMotivo('');
      toast.success('Consulta anulada (historial conservado conforme a NOM-004).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo anular la consulta clínica.');
    } finally {
      setVoidingVisit(false);
    }
  }

  async function handleConfirmDeleteVisit() {
    if (!confirmDeleteVisit) {
      return;
    }
    setDeletingVisit(true);
    setError(null);
    try {
      await apiClient.deleteVisit(confirmDeleteVisit.id);
      setVisits((prev) => prev.filter((v) => v.id !== confirmDeleteVisit.id));
      if (patient) {
        const refreshedPatient = await apiClient.getPatient(patient.id);
        setPatient(refreshedPatient);
      }
      setConfirmDeleteVisit(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la consulta clínica.');
      setConfirmDeleteVisit(null);
    } finally {
      setDeletingVisit(false);
    }
  }

  function handleVisitPhotosChanged(visitId: number, nextPhotos: VisitPhoto[]) {
    setVisits((prev) =>
      prev.map((v) => (v.id === visitId ? { ...v, photos: nextPhotos } : v))
    );
  }

  function handleVisitComparisonsChanged(visitId: number, nextComparisons: PhotoComparison[]) {
    setVisits((prev) =>
      prev.map((v) => (v.id === visitId ? { ...v, comparisons: nextComparisons } : v))
    );
  }

  async function handleDownloadDocument(doc: PatientDocument) {
    setDownloadingDocId(doc.id);
    setError(null);
    try {
      const blob = await apiClient.fetchDocumentBlob(doc.id);
      const safeName = doc.titulo.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ _-]/g, '').trim() || `documento-${doc.id}`;
      const filename = safeName.toLowerCase().endsWith('.pdf') ? safeName : `${safeName}.pdf`;
      const result = await saveDownloadedBlob(blob, filename, {
        filterName: 'Documento PDF',
        extensions: ['pdf'],
      });
      if (result.status === 'saved') {
        toast.success('Documento PDF guardado correctamente.');
      } else if (result.status === 'handed_to_browser') {
        toast.info('Documento PDF listo — elige dónde guardar el archivo.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo descargar el documento PDF.');
    } finally {
      setDownloadingDocId(null);
    }
  }

  function togglePodogramaExpanded(reportId: number) {
    setExpandedPodogramaIds((prev) => {
      const next = new Set(prev);
      if (next.has(reportId)) {
        next.delete(reportId);
      } else {
        next.add(reportId);
      }
      return next;
    });
  }

  async function handleDownloadPodogramaPdf(report: PodogramaReport) {
    setDownloadingPodogramaId(report.id);
    setError(null);
    try {
      const blob = await apiClient.fetchPodogramaReportPdfBlob(report.id);
      const result = await saveDownloadedBlob(blob, `Mapa-Podal-${report.fecha}-${report.folio}.pdf`, {
        filterName: 'Documento PDF',
        extensions: ['pdf'],
      });
      if (result.status === 'saved') {
        toast.success('Mapa Podal PDF guardado correctamente.');
      } else if (result.status === 'handed_to_browser') {
        toast.info('Mapa Podal PDF listo — elige dónde guardar el archivo.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo descargar el PDF del Mapa Podal.');
    } finally {
      setDownloadingPodogramaId(null);
    }
  }

  async function handleDownloadFullChartPdf() {
    if (!patient) return;
    setDownloadingFullChart(true);
    setError(null);
    try {
      const blob = await apiClient.fetchFullChartPdfBlob(patient.id);
      const filename = `Expediente-Completo-${patient.id}-${patient.apellidos.replace(/\s+/g, '_')}.pdf`;
      const result = await saveDownloadedBlob(blob, filename, {
        filterName: 'Documento PDF',
        extensions: ['pdf'],
      });
      if (result.status === 'saved') {
        setSuccessNotice('Expediente completo (PDF) guardado correctamente.');
      } else if (result.status === 'handed_to_browser') {
        setSuccessNotice('Expediente completo (PDF) listo — elige dónde guardar el archivo.');
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo generar el expediente completo PDF.'
      );
    } finally {
      setDownloadingFullChart(false);
    }
  }

  async function handleDownloadVisitCompletePdf(visit: Visit) {
    if (!patient) return;
    setDownloadingVisitCompletePdfId(visit.id);
    setError(null);
    try {
      const blob = await apiClient.fetchVisitCompletePdfBlob(visit.id);
      const filename = `Resumen-Consulta-${visit.fecha}-${patient.apellidos.replace(/\s+/g, '_')}.pdf`;
      const result = await saveDownloadedBlob(blob, filename, {
        filterName: 'Documento PDF',
        extensions: ['pdf'],
      });
      if (result.status === 'saved') {
        toast.success('Resumen completo de consulta (PDF) guardado correctamente.');
      } else if (result.status === 'handed_to_browser') {
        toast.info('Resumen completo de consulta (PDF) listo — elige dónde guardar el archivo.');
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo generar el resumen completo de la consulta en PDF.'
      );
    } finally {
      setDownloadingVisitCompletePdfId(null);
    }
  }

  async function handleDownloadVisitSummaryPdf(visit: Visit, alsoOpenWhatsApp = false) {
    if (!patient) return;
    setDownloadingVisitPdfId(visit.id);
    setError(null);
    try {
      const blob = await apiClient.fetchVisitSummaryPdfBlob(visit.id);
      const filename = `Recomendaciones-${visit.fecha}-${patient.apellidos.replace(/\s+/g, '_')}.pdf`;
      const result = await saveDownloadedBlob(blob, filename, {
        filterName: 'Documento PDF',
        extensions: ['pdf'],
      });
      if (result.status === 'saved') {
        toast.success('Hoja de Recomendaciones (PDF) guardada correctamente.');
      } else if (result.status === 'handed_to_browser') {
        toast.info('Hoja de Recomendaciones (PDF) lista — elige dónde guardar el archivo.');
      }

      if (alsoOpenWhatsApp && result.status !== 'canceled') {
        const procLine =
          visit.procedimientos.length > 0
            ? `Procedimientos realizados: ${visit.procedimientos.join(', ')}. `
            : '';
        const recLine = visit.recomendaciones?.trim()
          ? `Recomendaciones: ${visit.recomendaciones.trim()}. `
          : '';
        const refLine = visit.referencia_medica?.trim()
          ? `Referencia médica: ${visit.referencia_medica.trim()}. `
          : '';
        const msg = `Hola ${patient.nombres}, te compartimos tu Hoja de Recomendaciones de tu consulta del ${formatDateEs(
          visit.fecha
        )} en Cuidando Tus Pies. ${procLine}${recLine}${refLine}Adjunto encontrarás el PDF completo.`;
        openWhatsAppChat(patient.telefono, msg);
        toast.info('Recuerda adjuntar manualmente el PDF guardado en el chat de WhatsApp.');
      } else if (alsoOpenWhatsApp && result.status === 'canceled') {
        toast.info('Envío por WhatsApp cancelado: guarda el PDF primero para poder adjuntarlo.');
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo generar la Hoja de Recomendaciones PDF.'
      );
    } finally {
      setDownloadingVisitPdfId(null);
    }
  }

  function handleConsentCreated(doc: PatientDocument) {
    setDocuments((prev) => [doc, ...prev]);
    setConsentModalOpen(false);
    setActiveTab('documents');
    setViewingDocument(doc);
  }

  async function handleConfirmDeleteDoc() {
    if (!confirmDeleteDoc) {
      return;
    }
    setDeletingDoc(true);
    setError(null);
    try {
      await apiClient.deleteDocument(confirmDeleteDoc.id);
      setDocuments((prev) => prev.filter((d) => d.id !== confirmDeleteDoc.id));
      if (viewingDocument?.id === confirmDeleteDoc.id) {
        setViewingDocument(null);
      }
      setConfirmDeleteDoc(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el documento.');
      setConfirmDeleteDoc(null);
    } finally {
      setDeletingDoc(false);
    }
  }

  if (loading) {
    return <SkeletonPatientDetail />;
  }

  if (!patient) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 p-6 sm:p-8">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Volver a expedientes</span>
        </button>
        <div className="rounded-2xl border border-red-300 bg-red-50 p-5 text-sm font-semibold text-red-800">
          {error || 'No se encontró el expediente solicitado.'}
        </div>
      </div>
    );
  }

  const latestVisitDate = visits.length > 0 ? visits[0].fecha : null;
  const daysSinceLastVisit = (() => {
    if (!latestVisitDate || !/^\d{4}-\d{2}-\d{2}$/.test(latestVisitDate)) return null;
    const [y, m, d] = latestVisitDate.split('-').map(Number);
    const diff = Math.floor((Date.now() - new Date(y, m - 1, d).getTime()) / (1000 * 60 * 60 * 24));
    return diff >= 0 ? diff : 0;
  })();
  const initials = `${(patient.nombres || '').trim().charAt(0)}${(patient.apellidos || '').trim().charAt(0)}`.toUpperCase() || 'PX';
  const hasAllergyFlag = hasRealAlertText(patient.alergias_medicamentos);
  const hasFramelessBar = isFramelessWindowsDesktop();
  const allPatientPhotos: CrossVisitPhotoItem[] = visits.flatMap((v) =>
    (v.photos ?? []).map((photo) => ({
      photo,
      visitId: v.id,
      visitFecha: v.fecha,
    }))
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-8">
      {/* Slim Sticky Patient Safety Header — smooth fade + slide in/out when scrolled past the main patient header */}
      <div
        aria-hidden={!headerScrolledPast}
        className={`fixed left-0 right-0 z-30 border-b border-slate-200/90 bg-white/95 px-4 py-2.5 shadow-md backdrop-blur-md transition-all duration-300 ease-out sm:px-8 ${
          hasFramelessBar ? 'top-9' : 'top-0'
        } ${
          headerScrolledPast
            ? 'pointer-events-auto translate-y-0 opacity-100'
            : 'pointer-events-none -translate-y-2 opacity-0'
        }`}
      >
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="keep-circle flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-extrabold text-emerald-800">
              {initials}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-sm font-extrabold text-slate-900">
                  {patient.apellidos}, {patient.nombres}
                </span>
                {patient.es_vip === 1 && (
                  <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-300 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-950">
                    <Star className="h-2.5 w-2.5 fill-amber-800" />
                    VIP
                  </span>
                )}
                {patient.tiene_diabetes === 1 && (
                  <span className="rounded-md bg-red-600 px-2 py-0.5 text-[10px] font-extrabold uppercase text-white">
                    DIABETES
                  </span>
                )}
                {patient.toma_anticoagulantes === 1 && (
                  <span className="rounded-md bg-red-700 px-2 py-0.5 text-[10px] font-extrabold uppercase text-white">
                    ANTICOAGULANTES
                  </span>
                )}
                {patient.tiene_leucemia === 1 && (
                  <span className="rounded-md bg-purple-700 px-2 py-0.5 text-[10px] font-extrabold uppercase text-white">
                    LEUCEMIA
                  </span>
                )}
                {hasAllergyFlag && (
                  <span className="max-w-[200px] truncate rounded-md border border-red-300 bg-red-50 px-2 py-0.5 text-[10px] font-extrabold text-red-800">
                    ALERGIA: {patient.alergias_medicamentos}
                  </span>
                )}
                {patient.fuera_de_competencia === 1 && (
                  <span className="rounded-md bg-red-800 px-2 py-0.5 text-[10px] font-extrabold uppercase text-white">
                    FUERA DE COMPETENCIA
                  </span>
                )}
                {patient.saldo_pendiente > 0 && (
                  <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-950">
                    ADEUDO {formatMxn(patient.saldo_pendiente)}
                  </span>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            tabIndex={headerScrolledPast ? 0 : -1}
            onClick={() => {
              setEditingVisit(null);
              setVisitModalOpen(true);
            }}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-800"
          >
            <Stethoscope className="h-3.5 w-3.5" />
            <span>Nueva consulta</span>
          </button>
        </div>
      </div>

      {/* Pinned High-Contrast Medical Safety Banner */}
      <MedicalAlertBanner
        patient={patient}
        onEditAlerts={currentUser.role === 'podologa' ? () => setEditSection('alerts') : undefined}
      />

      {/* Top Action Bar — Volver on left, Expediente PDF + Editar & Eliminar grouped on top right */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Volver a expedientes</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={downloadingFullChart}
              onClick={() => void handleDownloadFullChartPdf()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 shadow-sm transition hover:border-emerald-300 hover:bg-emerald-50/60 hover:text-emerald-900 disabled:opacity-50"
              title="Descargar historial clínico completo del paciente en PDF"
            >
              <Download className="h-4 w-4 text-emerald-700" />
              <span>{downloadingFullChart ? 'Generando PDF...' : 'Expediente PDF'}</span>
            </button>

            {currentUser.role === 'podologa' && (
              <>
                <button
                  type="button"
                  onClick={() => setEditSection('personal')}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50"
                >
                  <Edit3 className="h-4 w-4 text-slate-500" />
                  <span>Editar</span>
                </button>

                <button
                  type="button"
                  disabled={archiving}
                  onClick={() => void handleToggleArchive()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-2xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-50"
                  title={
                    patient.archivado === 1
                      ? 'Restaurar este expediente a la lista diaria'
                      : 'Ocultar de la lista diaria sin borrar historial clínico'
                  }
                >
                  {patient.archivado === 1 ? (
                    <ArchiveRestore className="h-4 w-4 text-emerald-700" />
                  ) : (
                    <Archive className="h-4 w-4 text-slate-500" />
                  )}
                  <span>{patient.archivado === 1 ? 'Restaurar' : 'Archivar'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-2xl border border-red-200/80 bg-white px-4 py-2 text-sm font-bold text-red-700 shadow-sm transition hover:bg-red-50"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>Eliminar</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Calm Clinical Hierarchy: 1 solid primary CTA (+ Nueva consulta) + 4 crisp neutral cards with colored icons */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          <button
            type="button"
            onClick={() => {
              setEditingVisit(null);
              setVisitModalOpen(true);
            }}
            className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-700 px-3.5 py-2 text-center text-sm font-bold text-white shadow-sm transition hover:bg-emerald-800 active:scale-[0.98]"
          >
            <Stethoscope className="h-4 w-4 shrink-0" />
            <span className="truncate">Nueva consulta</span>
          </button>

          {onOpenMapaPodal && (
            <button
              type="button"
              onClick={() =>
                onOpenMapaPodal({
                  id: patient.id,
                  apellidos: patient.apellidos,
                  nombres: patient.nombres,
                  telefono: patient.telefono,
                })
              }
              className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl border border-slate-200/90 bg-white px-3.5 py-2 text-center text-sm font-bold text-slate-800 shadow-sm transition hover:border-cyan-300 hover:bg-slate-50"
            >
              <Footprints className="h-4 w-4 shrink-0 text-cyan-600" />
              <span className="truncate">Mapa Podal</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setScheduleModalOpen(true)}
            className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl border border-slate-200/90 bg-white px-3.5 py-2 text-center text-sm font-bold text-slate-800 shadow-sm transition hover:border-emerald-300 hover:bg-slate-50"
          >
            <CalendarPlus className="h-4 w-4 shrink-0 text-emerald-600" />
            <span className="truncate">Agendar cita</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (onOpenConsent) {
                onOpenConsent({
                  id: patient.id,
                  apellidos: patient.apellidos,
                  nombres: patient.nombres,
                  telefono: patient.telefono,
                });
              } else {
                setConsentModalOpen(true);
              }
            }}
            className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl border border-slate-200/90 bg-white px-3.5 py-2 text-center text-sm font-bold text-slate-800 shadow-sm transition hover:border-teal-300 hover:bg-slate-50"
          >
            <FileCheck2 className="h-4 w-4 shrink-0 text-teal-600" />
            <span className="truncate">Consentimiento</span>
          </button>

          {onOpenBilling && (
            <button
              type="button"
              onClick={() =>
                onOpenBilling({
                  id: patient.id,
                  apellidos: patient.apellidos,
                  nombres: patient.nombres,
                  telefono: patient.telefono,
                })
              }
              className="col-span-2 inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl border border-slate-200/90 bg-white px-3.5 py-2 text-center text-sm font-bold text-slate-800 shadow-sm transition hover:border-amber-300 hover:bg-slate-50 sm:col-span-1"
            >
              <CreditCard className="h-4 w-4 shrink-0 text-amber-600" />
              <span className="truncate">Cobrar</span>
            </button>
          )}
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

      {/* Patient Identity Header */}
      <header ref={headerRef} className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">
              Expediente #{patient.id}
            </p>
            <h2 className="mt-1 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
              {patient.apellidos},{' '}
              <span className="font-semibold text-slate-700">{patient.nombres}</span>
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-slate-600">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <CalendarDays className="h-4 w-4 text-slate-400" />
                Registro: {formatDateEs(patient.fecha_registro)}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Phone className="h-4 w-4 text-slate-400" />
                {patient.telefono || 'Sin teléfono'}
              </span>
            </div>
          </div>

          {/* Pure Status Badges (Actions moved cleanly to top bar) */}
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-extrabold ${
                patient.estado_expediente === 'activo'
                  ? 'border border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border border-slate-300 bg-slate-100 text-slate-700'
              }`}
              title={
                patient.estado_expediente === 'activo'
                  ? 'Tuvo consulta dentro de los últimos 3 meses'
                  : 'Sin consultas en los últimos 3 meses'
              }
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  patient.estado_expediente === 'activo' ? 'bg-emerald-600' : 'bg-slate-500'
                }`}
              />
              {patient.estado_expediente === 'activo' ? 'Expediente Activo' : 'Expediente Inactivo'}
            </span>
            {patient.es_vip === 1 && (
              <span className="animate-vip-sheen inline-flex items-center gap-1.5 rounded-xl border border-amber-500 bg-gradient-to-r from-amber-300 via-yellow-300 to-amber-400 px-3.5 py-2 text-xs font-extrabold text-amber-950 shadow-sm">
                <Star className="h-3.5 w-3.5 fill-amber-700 text-amber-800" />
                Paciente VIP
                {patient.precio_congelado_vip !== null
                  ? ` (${formatMxn(patient.precio_congelado_vip)})`
                  : ''}
              </span>
            )}
            {patient.es_recurrente === 1 && (
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-900">
                <RefreshCw className="h-3.5 w-3.5" />
                Cada {patient.frecuencia_dias} días
              </span>
            )}
            {(patient.saldo_a_favor ?? 0) > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-extrabold text-emerald-900">
                Saldo a favor: {formatMxn(patient.saldo_a_favor ?? 0)} MXN
              </span>
            )}
            <button
              type="button"
              onClick={async () => {
                try {
                  const nextVal = patient.whatsapp_opt_out !== 1;
                  const updated = await apiClient.setPatientWhatsAppOptOut(patient.id, nextVal);
                  setPatient(updated);
                  toast.success(
                    nextVal
                      ? 'Paciente excluido de recordatorios automáticos de WhatsApp.'
                      : 'Recordatorios automáticos de WhatsApp reactivados para este paciente.'
                  );
                } catch (err) {
                  toast.error(
                    err instanceof Error
                      ? err.message
                      : 'No se pudo actualizar la preferencia de WhatsApp.'
                  );
                }
              }}
              title={
                patient.whatsapp_opt_out === 1
                  ? 'Este paciente NO recibe recordatorios automáticos del WhatsApp Bot. Toca para reactivar.'
                  : 'Este paciente puede recibir recordatorios del WhatsApp Bot. Toca para excluir.'
              }
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                patient.whatsapp_opt_out === 1
                  ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
              }`}
            >
              {patient.whatsapp_opt_out === 1 ? (
                <>
                  <MessageCircleOff className="h-3.5 w-3.5 text-amber-700" />
                  <span>Sin bot WhatsApp</span>
                </>
              ) : (
                <>
                  <MessageCircle className="h-3.5 w-3.5 text-emerald-600" />
                  <span>Bot WhatsApp: Sí</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Clinical & Loyalty Summary Strip (4th slot = Última visita / Seguimiento instead of duplicate VIP) */}
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
            <p className="text-xs font-semibold text-slate-500">Consultas completadas</p>
            <p className="mt-1 text-2xl font-extrabold text-slate-900">
              {patient.consultas_completadas}
            </p>
            <p className="mt-0.5 text-xs font-medium text-slate-500">
              {patient.visits_current_year ?? 0} en {new Date().getFullYear()}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
            <p className="flex items-center gap-1 text-xs font-semibold text-slate-500">
              <Award className="h-3.5 w-3.5 text-emerald-700" />
              Lealtad {loyaltyThreshold}+1
            </p>
            <p className="mt-1 text-2xl font-extrabold text-slate-900">
              {patient.contador_lealtad} / {loyaltyThreshold}
            </p>
            {patient.recompensa_disponible === 1 || patient.contador_lealtad >= loyaltyThreshold ? (
              <p className="mt-0.5 inline-flex items-center gap-1 text-xs font-bold text-emerald-700">
                <AnimatedCheckmark size={16} />
                <span>¡{loyaltyThreshold + 1}° servicio gratis listo!</span>
              </p>
            ) : (
              <p className="mt-0.5 text-xs font-medium text-slate-500">
                {patient.es_vip === 1
                  ? 'Tarifa VIP activa'
                  : `${patient.visits_current_year ?? 0}/3 para VIP`}
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
            <p className="flex items-center gap-1 text-xs font-semibold text-slate-500">
              <Clock className="h-3.5 w-3.5 text-sky-700" />
              Última visita
            </p>
            <p className="mt-1 text-base font-extrabold text-slate-900">
              {latestVisitDate ? formatDateEs(latestVisitDate) : 'Sin consultas'}
            </p>
            <p className="mt-0.5 text-xs font-medium text-slate-500">
              {daysSinceLastVisit !== null
                ? daysSinceLastVisit === 0
                  ? 'Atendido hoy'
                  : `Hace ${daysSinceLastVisit} día(s)`
                : patient.es_recurrente === 1
                  ? `Frecuencia: cada ${patient.frecuencia_dias} días`
                  : 'Expediente nuevo'}
            </p>
          </div>

          <div
            className={`rounded-2xl border p-3.5 ${
              patient.saldo_pendiente > 0
                ? 'border-red-300 bg-red-50'
                : 'border-slate-200 bg-slate-50'
            }`}
          >
            <p
              className={`text-xs font-semibold ${
                patient.saldo_pendiente > 0 ? 'text-red-700' : 'text-slate-500'
              }`}
            >
              Saldo pendiente
            </p>
            <p
              className={`mt-1 text-2xl font-extrabold ${
                patient.saldo_pendiente > 0 ? 'text-red-700' : 'text-slate-900'
              }`}
            >
              {formatMxn(patient.saldo_pendiente)}
            </p>
            {patient.saldo_pendiente > 0 && (
              <button
                type="button"
                onClick={openAbonoModal}
                className="mt-2 inline-flex min-h-[34px] w-full items-center justify-center gap-1.5 rounded-xl bg-red-700 px-3 text-xs font-extrabold text-white shadow-sm transition hover:bg-red-800"
              >
                <CreditCard className="h-3.5 w-3.5" />
                <span>Pagar / Abonar saldo</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Sleek Underline Tabs with smooth sliding horizontal active indicator */}
      <div
        ref={detailTabsRef}
        role="tablist"
        aria-label="Secciones del expediente"
        className="relative flex items-center gap-1 overflow-x-auto border-b border-slate-200"
      >
        {(() => {
          const visitsTab = {
            id: 'visits' as const,
            label: 'Consultas clínicas',
            count: visits.length,
            icon: ClipboardList,
          };
          const evolutionTab = {
            id: 'evolution' as const,
            label: 'Evolución',
            count: evolution ? evolution.foot_map.counts.total : null,
            icon: TrendingUp,
          };
          const tabsList = [
            visitsTab,
            evolutionTab,
            {
              id: 'risk' as const,
              label: 'Factor de Riesgo',
              count: riskInfo?.assessments.length ?? 0,
              icon: Activity,
            },
            { id: 'podograma' as const, label: 'Mapa Podal', count: podogramaReports.length, icon: Footprints },
            {
              id: 'orthotics' as const,
              label: 'Plantillas / Órtesis',
              count: orthoticOrders.length,
              icon: FlaskConical,
            },
            { id: 'billing' as const, label: 'Cobros', count: tickets.length, icon: CreditCard },
            { id: 'documents' as const, label: 'Consentimientos y PDFs', count: documents.length, icon: FileCheck2 },
            { id: 'profile' as const, label: 'Datos y familiar', count: null, icon: User },
          ];
          return tabsList;
        })().map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex min-h-[46px] shrink-0 items-center gap-2 border-b-2 border-transparent px-4 py-2.5 text-sm transition-colors duration-150 ${
                active
                  ? 'font-extrabold text-emerald-800'
                  : 'font-semibold text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className={`h-4 w-4 ${active ? 'text-emerald-700' : 'text-slate-400'}`} />
              <span>{tab.label}</span>
              {tab.count !== null && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
                    active ? 'bg-emerald-100 text-emerald-900' : 'bg-slate-200/80 text-slate-600'
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
        {detailTabBar.ready && (
          <span
            aria-hidden="true"
            style={{
              transform: `translateX(${detailTabBar.left}px)`,
              width: `${detailTabBar.width}px`,
            }}
            className="sliding-tab-indicator pointer-events-none absolute bottom-0 left-0 h-[2.5px] rounded-full bg-emerald-700 transition-[transform,width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
          />
        )}
      </div>

      {/* TAB 0: Historia Clínica Evolutiva */}
      {activeTab === 'evolution' && (
        <PatientEvolutionTab
          patientId={patient.id}
          patientName={`${patient.nombres} ${patient.apellidos}`}
          currentUser={currentUser}
          evolution={evolution}
          loading={loading}
          onEvolutionUpdated={(nextEv) => setEvolution(nextEv)}
          onStartConsultation={() => {
            setEditingVisit(null);
            setLinkedAppointmentId(null);
            setVisitModalOpen(true);
          }}
          onOpenComparePhotos={() => setComparePhotosModalOpen(true)}
          onPreviewPdf={(url, title, filename) => setEvolutionPdfPreview({ url, title, filename })}
        />
      )}

      {/* TAB 1: Clinical Visits Vertical Medical Timeline */}
      {activeTab === 'visits' && (
        <section className="animate-tab-enter space-y-4">
          {visits.length === 0 ? (
            <div className="rounded-3xl border border-slate-200/90 bg-white p-10 text-center shadow-sm">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70">
                <Stethoscope className="h-7 w-7" />
              </div>
              <h3 className="mt-4 text-lg font-extrabold text-slate-900">
                Aún no hay consultas registradas
              </h3>
              <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                Registra la primera consulta con podograma interactivo, dictado por voz y fotos
                clínicas de antes y después.
              </p>
              <button
                type="button"
                onClick={() => {
                  setEditingVisit(null);
                  setVisitModalOpen(true);
                }}
                className="mt-5 inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-bold text-white shadow-sm hover:bg-emerald-800"
              >
                <Plus className="h-4 w-4" />
                <span>Registrar primera consulta</span>
              </button>
            </div>
          ) : (
            (() => {
              const activeVisits = visits.filter((v) => !v.anulada);
              const voidedCount = visits.length - activeVisits.length;
              const visibleVisits = showVoidedVisits ? visits : activeVisits;
              return (
            <>
              {(allPatientPhotos.length >= 2 || voidedCount > 0) && (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {voidedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowVoidedVisits((prev) => !prev)}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-2xl border px-3.5 text-xs font-extrabold transition ${
                        showVoidedVisits
                          ? 'border-rose-300 bg-rose-50 text-rose-900'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <Eye className="h-4 w-4" />
                      <span>
                        {showVoidedVisits
                          ? `Ocultar anuladas (${voidedCount})`
                          : `Ver anuladas (${voidedCount})`}
                      </span>
                    </button>
                  )}
                  {allPatientPhotos.length >= 2 && (
                    <button
                      type="button"
                      onClick={() => setComparePhotosModalOpen(true)}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 text-xs font-extrabold text-emerald-900 shadow-sm transition hover:bg-emerald-100"
                    >
                      <Columns2 className="h-4 w-4" />
                      <span>Comparar fotos entre visitas ({allPatientPhotos.length})</span>
                    </button>
                  )}
                </div>
              )}
              {visibleVisits.length === 0 ? (
                <div className="rounded-3xl border border-slate-200 bg-white p-8 text-center text-sm font-semibold text-slate-500">
                  No hay consultas clínicas activas. Usa &quot;Ver anuladas&quot; para consultar el historial NOM-004.
                </div>
              ) : (
              <div className="relative space-y-4 pl-6 sm:pl-8">
              {/* Vertical Timeline Rail */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute bottom-6 left-[9px] top-6 w-0.5 bg-gradient-to-b from-emerald-400 via-slate-200 to-slate-200 sm:left-[13px]"
              />
              {visibleVisits.map((visit, visitIdx) => {
                const expanded = expandedVisitIds.has(visit.id);
                const isVoided = visit.anulada === 1;
                const isDraft = visit.estado_clinico === 'borrador';
                const isHistorical = visit.estado_clinico === 'historica';
                const amendmentsCount = visit.amendments?.length ?? 0;
                const hasPodograma =
                  visit.podograma.markers.length > 0 || Boolean(visit.podograma.observaciones);
                const linkedTicket =
                  tickets.find((tk) => tk.visit_id === visit.id && tk.estado !== 'cancelado') ?? null;
                const visitTimeLabel =
                  visit.created_at && visit.created_at.length >= 16
                    ? visit.created_at.slice(11, 16)
                    : null;

                return (
                  <div key={visit.id} className="relative">
                    {/* Timeline Node Dot */}
                    <span
                      aria-hidden="true"
                      className={`keep-circle absolute -left-6 top-6 flex h-5 w-5 items-center justify-center rounded-full ring-4 ring-[#f6f8f7] sm:-left-8 ${
                        isVoided
                          ? 'bg-rose-400'
                          : visitIdx === 0
                            ? 'bg-emerald-600 shadow-sm'
                            : 'border-2 border-emerald-500 bg-white'
                      }`}
                    >
                      {visitIdx === 0 && !isVoided && (
                        <span className="keep-circle h-2 w-2 rounded-full bg-white" />
                      )}
                    </span>

                    <article
                      className={`overflow-hidden rounded-3xl border bg-white shadow-sm transition-shadow duration-200 hover:shadow-md ${
                        isVoided
                          ? 'border-rose-200/90 opacity-75'
                          : isDraft
                            ? 'border-amber-300/90'
                            : 'border-slate-200/90'
                      }`}
                    >
                  {/* Visit Summary Bar — Clean 2-Row Layout so date/vitals NEVER collide with action buttons */}
                  <div className="px-5 py-4 sm:px-6">
                    {/* Row 1: Full-width Visit Identity + Expand Chevron */}
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => toggleVisitExpanded(visit.id)}
                        className="flex min-w-0 flex-1 items-start gap-3 text-left"
                      >
                        <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
                          <Stethoscope className="h-5 w-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                            <span className="text-base font-extrabold text-slate-900">
                              {formatDateEs(visit.fecha)}
                              {visitTimeLabel && (
                                <span className="ml-1.5 text-xs font-bold tabular-nums text-slate-400">
                                  · {visitTimeLabel} h
                                </span>
                              )}
                            </span>
                            {isVoided && (
                              <span className="rounded-lg bg-rose-100 px-2 py-0.5 text-xs font-extrabold text-rose-900">
                                ANULADA (NOM-004)
                              </span>
                            )}
                            {!isVoided && isDraft && (
                              <span className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-extrabold text-amber-950">
                                Pendiente firma de Podóloga
                              </span>
                            )}
                            {!isVoided && isHistorical && (
                              <span className="rounded-lg border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-600">
                                Registro histórico
                              </span>
                            )}
                            {amendmentsCount > 0 && (
                              <span
                                className="rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-xs font-extrabold text-indigo-900"
                                title={`Última enmienda: ${visit.amended_at || ''}`}
                              >
                                Enmendada ({amendmentsCount})
                              </span>
                            )}
                            {visit.created_by_name && (
                              <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                                {isDraft
                                  ? `Borrador: ${visit.created_by_name}`
                                  : visit.signed_by_name || visit.created_by_name}
                              </span>
                            )}
                            {visit.podograma.markers.length > 0 && (
                              <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                                {visit.podograma.markers.length} marca(s)
                              </span>
                            )}
                            {visit.photos.length > 0 && (
                              <span className="rounded-lg bg-sky-100 px-2 py-0.5 text-xs font-bold text-sky-900">
                                {visit.photos.length} foto(s)
                              </span>
                            )}
                            {visit.glucosa_capilar != null && (() => {
                              const gEval = evaluateGlucose(visit.glucosa_capilar);
                              return (
                                <span
                                  className={`rounded-lg px-2 py-0.5 text-xs font-extrabold tabular-nums ${
                                    gEval.level === 'danger'
                                      ? 'bg-red-100 text-red-900'
                                      : gEval.level === 'warning'
                                        ? 'bg-amber-100 text-amber-900'
                                        : 'bg-teal-100 text-teal-900'
                                  }`}
                                  title={gEval.label ?? undefined}
                                >
                                  Glucosa {visit.glucosa_capilar}
                                </span>
                              );
                            })()}
                            {visit.presion_arterial && (() => {
                              const bpEval = evaluateBloodPressure(visit.presion_arterial);
                              return (
                                <span
                                  className={`rounded-lg px-2 py-0.5 text-xs font-bold tabular-nums ${
                                    bpEval.level === 'danger'
                                      ? 'bg-red-100 text-red-900'
                                      : bpEval.level === 'warning'
                                        ? 'bg-amber-100 text-amber-900'
                                        : 'bg-slate-100 text-slate-700'
                                  }`}
                                  title={bpEval.label ?? undefined}
                                >
                                  T.A. {visit.presion_arterial}
                                </span>
                              );
                            })()}
                            {visit.dolor_eva != null && (
                              <span
                                className={`rounded-lg px-2 py-0.5 text-xs font-bold tabular-nums ${
                                  visit.dolor_eva >= 7
                                    ? 'bg-red-100 text-red-900'
                                    : visit.dolor_eva >= 4
                                      ? 'bg-amber-100 text-amber-900'
                                      : 'bg-emerald-100 text-emerald-900'
                                }`}
                              >
                                EVA {visit.dolor_eva}/10
                              </span>
                            )}
                          </div>
                          <p className="mt-1 truncate text-sm font-medium text-slate-600">
                            {visit.motivo_consulta ||
                              visit.diagnostico ||
                              visit.procedimientos.join(', ') ||
                              'Consulta podológica'}
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleVisitExpanded(visit.id)}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100"
                        aria-label={expanded ? 'Contraer consulta' : 'Expandir consulta'}
                      >
                        {expanded ? (
                          <ChevronUp className="h-5 w-5" />
                        ) : (
                          <ChevronDown className="h-5 w-5" />
                        )}
                      </button>
                    </div>

                    {/* Row 2: Clean Dedicated Action Bar */}
                    {isVoided ? (
                      <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-900">
                        <strong>Motivo de anulación:</strong>{' '}
                        {visit.anulada_motivo || 'Anulada por la podóloga titular'}
                        {visit.anulada_at ? ` · ${visit.anulada_at}` : ''}
                      </div>
                    ) : (
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                      {currentUser.role === 'podologa' && isDraft && (
                        <button
                          type="button"
                          disabled={signingVisitId === visit.id}
                          onClick={() => void handleSignVisit(visit)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3 text-xs font-extrabold text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-60"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>
                            {signingVisitId === visit.id
                              ? 'Firmando...'
                              : 'Firmar / Validar consulta'}
                          </span>
                        </button>
                      )}
                      {linkedTicket ? (
                        <button
                          type="button"
                          onClick={() => setViewingTicket(linkedTicket)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-100 px-3 text-xs font-extrabold text-emerald-900 transition hover:bg-emerald-200"
                          title={`Ver comprobante ${linkedTicket.folio}`}
                        >
                          <CreditCard className="h-3.5 w-3.5" />
                          <span>Cobrado ({formatMxn(linkedTicket.monto_pagado)})</span>
                        </button>
                      ) : (
                        onOpenBilling && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenBilling({
                                id: patient.id,
                                apellidos: patient.apellidos,
                                nombres: patient.nombres,
                                telefono: patient.telefono,
                                visitId: visit.id,
                              })
                            }
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-extrabold text-amber-950 transition hover:bg-amber-100"
                            title="Cobrar esta consulta y ligar el comprobante automáticamente"
                          >
                            <CreditCard className="h-3.5 w-3.5" />
                            <span>Pendiente de cobro</span>
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        disabled={downloadingVisitCompletePdfId === visit.id}
                        onClick={() => void handleDownloadVisitCompletePdf(visit)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-teal-300 bg-teal-50 px-3 text-xs font-extrabold text-teal-900 transition hover:bg-teal-100 disabled:opacity-60"
                        title="Descargar resumen completo de esta consulta en PDF (incluye fotos, mapa podal con gráficos, signos y datos clínicos)"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        <span>
                          {downloadingVisitCompletePdfId === visit.id
                            ? 'Generando...'
                            : 'Resumen completo PDF'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={downloadingVisitPdfId === visit.id}
                        onClick={() => void handleDownloadVisitSummaryPdf(visit, false)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-900 transition hover:bg-emerald-100 disabled:opacity-60"
                        title="Descargar Hoja de Recomendaciones / Referencia en PDF"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>
                          {downloadingVisitPdfId === visit.id
                            ? 'Generando...'
                            : visit.referencia_medica
                              ? 'Hoja y Referencia PDF'
                              : 'Recomendaciones PDF'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={downloadingVisitPdfId === visit.id}
                        onClick={() => void handleDownloadVisitSummaryPdf(visit, true)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#25D366] px-3 text-xs font-extrabold text-white shadow-sm transition hover:brightness-95 disabled:opacity-60"
                        title="Descarga el PDF de recomendaciones y abre WhatsApp con el mensaje listo"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        <span>WhatsApp</span>
                      </button>

                      {currentUser.role === 'podologa' && (
                        <div className="ml-auto flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingVisit(visit);
                              setVisitModalOpen(true);
                            }}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            <span>Editar</span>
                          </button>

                          {isDraft ? (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteVisit(visit)}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-red-200 bg-white px-2.5 text-xs font-bold text-red-700 transition hover:bg-red-50"
                              title="Eliminar borrador de consulta"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setVoidVisitTarget(visit);
                                setVoidVisitMotivo('');
                              }}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-rose-200 bg-white px-2.5 text-xs font-bold text-rose-700 transition hover:bg-rose-50"
                              title="Anular consulta (NOM-004 — conserva historial médico-legal)"
                            >
                              <AlertTriangle className="h-3.5 w-3.5" />
                              <span>Anular</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    )}
                  </div>

                  {/* Expanded Clinical Details (smooth GPU grid-template-rows accordion) */}
                  <div className="accordion-grid" data-open={expanded ? 'true' : 'false'}>
                    <div className="accordion-inner">
                    {expanded && (
                      <div className="space-y-5 border-t border-slate-100 px-6 py-5">
                      {visit.procedimientos.length > 0 && (
                        <div>
                          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                            Procedimientos realizados
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {visit.procedimientos.map((proc) => (
                              <span
                                key={proc}
                                className="rounded-xl bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-900"
                              >
                                {proc}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        {(visit.glucosa_capilar != null ||
                          visit.presion_arterial ||
                          visit.dolor_eva != null ||
                          visit.lesion_largo_cm != null ||
                          visit.lesion_ancho_cm != null) && (
                          <InfoField
                            label="Signos en sillón, dolor y lesión"
                            value={[
                              visit.glucosa_capilar != null
                                ? `Glucosa: ${visit.glucosa_capilar} mg/dL`
                                : '',
                              visit.presion_arterial ? `T.A.: ${visit.presion_arterial}` : '',
                              visit.dolor_eva != null ? `Dolor EVA: ${visit.dolor_eva}/10` : '',
                              visit.lesion_largo_cm != null || visit.lesion_ancho_cm != null
                                ? `Lesión: ${visit.lesion_largo_cm ?? '?'} × ${visit.lesion_ancho_cm ?? '?'}${
                                    visit.lesion_profundidad_cm != null
                                      ? ` × ${visit.lesion_profundidad_cm}`
                                      : ''
                                  } cm`
                                : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          />
                        )}
                        {visit.motivo_consulta && (
                          <InfoField label="Motivo de consulta" value={visit.motivo_consulta} />
                        )}
                        {visit.diagnostico && (
                          <InfoField label="Diagnóstico podológico" value={visit.diagnostico} />
                        )}
                        {visit.pedigrafia && (
                          <InfoField label="Pedigrafía" value={visit.pedigrafia} />
                        )}
                        {visit.estudio_biomecanico && (
                          <InfoField
                            label="Estudio biomecánico"
                            value={visit.estudio_biomecanico}
                          />
                        )}
                        {visit.notas_evolucion && (
                          <InfoField label="Notas de evolución" value={visit.notas_evolucion} />
                        )}
                        {visit.recomendaciones && (
                          <InfoField label="Recomendaciones en casa" value={visit.recomendaciones} />
                        )}
                        {visit.resena_paciente && (
                          <InfoField
                            label="Reseña / comentarios del paciente"
                            value={visit.resena_paciente}
                          />
                        )}
                      </div>

                      {visit.pie_diabetico &&
                        (visit.pie_diabetico.pulsos_pedio_tibial ||
                          visit.pie_diabetico.sensibilidad_monofilamento ||
                          visit.pie_diabetico.integridad_piel ||
                          visit.pie_diabetico.calzado_adecuado ||
                          visit.pie_diabetico.riesgo_nivel ||
                          visit.pie_diabetico.disposicion_clinica ||
                          visit.pie_diabetico.notas) && (
                          <div className="rounded-2xl border border-rose-200 bg-rose-50/60 p-4">
                            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs font-extrabold uppercase tracking-wider text-rose-900">
                                Evaluación de Pie Diabético
                              </p>
                              {visit.pie_diabetico.riesgo_nivel && (
                                <span
                                  className={`rounded-lg px-2.5 py-0.5 text-xs font-extrabold uppercase ${
                                    visit.pie_diabetico.riesgo_nivel === 'alto'
                                      ? 'bg-red-600 text-white'
                                      : visit.pie_diabetico.riesgo_nivel === 'moderado'
                                        ? 'bg-amber-500 text-white'
                                        : 'bg-emerald-600 text-white'
                                  }`}
                                >
                                  Riesgo {visit.pie_diabetico.riesgo_nivel}
                                </span>
                              )}
                            </div>
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                              {visit.pie_diabetico.pulsos_pedio_tibial && (
                                <div className="rounded-xl border border-rose-200/70 bg-white px-3 py-2">
                                  <p className="text-[10px] font-bold uppercase text-slate-500">
                                    Pulsos (pedio/tibial)
                                  </p>
                                  <p className="mt-0.5 text-xs font-extrabold capitalize text-slate-900">
                                    {visit.pie_diabetico.pulsos_pedio_tibial}
                                  </p>
                                </div>
                              )}
                              {visit.pie_diabetico.sensibilidad_monofilamento && (
                                <div className="rounded-xl border border-rose-200/70 bg-white px-3 py-2">
                                  <p className="text-[10px] font-bold uppercase text-slate-500">
                                    Sensibilidad (monofilamento)
                                  </p>
                                  <p className="mt-0.5 text-xs font-extrabold capitalize text-slate-900">
                                    {visit.pie_diabetico.sensibilidad_monofilamento}
                                  </p>
                                </div>
                              )}
                              {visit.pie_diabetico.integridad_piel && (
                                <div className="rounded-xl border border-rose-200/70 bg-white px-3 py-2">
                                  <p className="text-[10px] font-bold uppercase text-slate-500">
                                    Integridad de piel
                                  </p>
                                  <p className="mt-0.5 text-xs font-extrabold text-slate-900">
                                    {visit.pie_diabetico.integridad_piel === 'integra'
                                      ? 'Íntegra'
                                      : visit.pie_diabetico.integridad_piel ===
                                          'hiperqueratosis_fisuras'
                                        ? 'Hiperkeratosis / fisuras'
                                        : 'Lesión / úlcera'}
                                  </p>
                                </div>
                              )}
                              {visit.pie_diabetico.calzado_adecuado && (
                                <div className="rounded-xl border border-rose-200/70 bg-white px-3 py-2">
                                  <p className="text-[10px] font-bold uppercase text-slate-500">
                                    Calzado
                                  </p>
                                  <p className="mt-0.5 text-xs font-extrabold text-slate-900">
                                    {visit.pie_diabetico.calzado_adecuado === 'adecuado'
                                      ? 'Adecuado'
                                      : visit.pie_diabetico.calzado_adecuado === 'inadecuado'
                                        ? 'Inadecuado'
                                        : 'Requiere plantilla'}
                                  </p>
                                </div>
                              )}
                            </div>
                            {visit.pie_diabetico.notas && (
                              <p className="mt-2.5 rounded-xl bg-white/90 px-3 py-2 text-xs font-medium text-slate-700">
                                <span className="font-bold text-slate-900">Notas: </span>
                                {visit.pie_diabetico.notas}
                              </p>
                            )}
                          </div>
                        )}

                      {visit.referencia_medica && (
                        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                          <div>
                            <p className="text-xs font-extrabold uppercase tracking-wider text-amber-800">
                              Referencia médica
                            </p>
                            <p className="mt-0.5 font-semibold">{visit.referencia_medica}</p>
                          </div>
                        </div>
                      )}

                      {hasPodograma && (
                        <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-4">
                          <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                            Podograma registrado
                          </p>
                          <PodogramaEditor value={visit.podograma} readOnly />
                        </div>
                      )}

                      <VisitPhotosPanel
                        visitId={visit.id}
                        photos={visit.photos}
                        comparisons={visit.comparisons ?? []}
                        canDelete={currentUser.role === 'podologa' && isDraft && !isVoided}
                        photoConsentDeclined={(() => {
                          const latestDigitalConsent = documents
                            .filter(
                              (d) =>
                                d.tipo === 'consentimiento' &&
                                d.firmado_digitalmente === 1 &&
                                d.autoriza_fotos !== null &&
                                d.autoriza_fotos !== undefined
                            )
                            .sort((a, b) => {
                              const cmp = String(b.fecha_documento || '').localeCompare(
                                String(a.fecha_documento || '')
                              );
                              return cmp !== 0 ? cmp : b.id - a.id;
                            })[0];
                          if (latestDigitalConsent) {
                            return latestDigitalConsent.autoriza_fotos === 0;
                          }
                          return visit.foto_consent_status === 'declined';
                        })()}
                        onRequestNewConsent={() => setConsentModalOpen(true)}
                        onPhotosChanged={(nextPhotos) =>
                          handleVisitPhotosChanged(visit.id, nextPhotos)
                        }
                        onComparisonsChanged={(nextComparisons) =>
                          handleVisitComparisonsChanged(visit.id, nextComparisons)
                        }
                      />

                      {visit.pie_diabetico?.disposicion_clinica && (
                        <div className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-950">
                          <p className="font-extrabold uppercase tracking-wider text-red-800">
                            Disposición clínica urgente (Pie Diabético)
                          </p>
                          <p className="mt-0.5 font-semibold">
                            {visit.pie_diabetico.disposicion_clinica}
                          </p>
                        </div>
                      )}

                      {amendmentsCount > 0 && visit.amendments && (
                        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/60 p-4">
                          <p className="text-xs font-extrabold uppercase tracking-wider text-indigo-900">
                            Historial de enmiendas NOM-004 ({amendmentsCount})
                          </p>
                          <ul className="mt-2 space-y-1.5 text-xs text-indigo-950">
                            {visit.amendments.map((am) => (
                              <li
                                key={am.id}
                                className="rounded-xl border border-indigo-200/70 bg-white px-3 py-2"
                              >
                                <span className="font-bold">{am.amended_at}</span>
                                {am.amended_by_name ? ` · ${am.amended_by_name}` : ''}:{' '}
                                <span>{am.motivo}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                    )}
                    </div>
                  </div>
                    </article>
                  </div>
                );
              })}
            </div>
              )}
            </>
              );
            })()
          )}
        </section>
      )}

      {/* TAB 1B: Saved Mapa Podal Evaluations with Dates */}
      {activeTab === 'podograma' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <div>
              <h3 className="text-lg font-extrabold text-slate-900">
                Historial de Mapa Podal guardado
              </h3>
              <p className="text-xs text-slate-500">
                Consulta las fechas y hallazgos guardados para este expediente o descarga su PDF en
                cualquier momento.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {podogramaReports.length >= 2 && (
                <button
                  type="button"
                  onClick={() => setCompareMapsMode((v) => !v)}
                  className={`inline-flex min-h-[48px] items-center gap-2 rounded-2xl border px-4 text-sm font-bold shadow-sm transition ${
                    compareMapsMode
                      ? 'border-cyan-700 bg-cyan-700 text-white'
                      : 'border-cyan-300 bg-cyan-50 text-cyan-900 hover:bg-cyan-100'
                  }`}
                >
                  <Columns2 className="h-4 w-4" />
                  <span>{compareMapsMode ? 'Cerrar comparativa' : 'Comparar 2 fechas'}</span>
                </button>
              )}
              {onOpenMapaPodal && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenMapaPodal({
                      id: patient.id,
                      apellidos: patient.apellidos,
                      nombres: patient.nombres,
                      telefono: patient.telefono,
                    })
                  }
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-5 text-sm font-bold text-white shadow-sm hover:bg-emerald-800"
                >
                  <Footprints className="h-4 w-4" />
                  <span>Abrir Mapa Podal</span>
                </button>
              )}
            </div>
          </div>

          {compareMapsMode && podogramaReports.length >= 2 && (() => {
            const leftRep =
              podogramaReports.find((r) => r.id === compareMapLeftId) ??
              podogramaReports[podogramaReports.length - 1];
            const rightRep =
              podogramaReports.find((r) => r.id === compareMapRightId) ?? podogramaReports[0];
            return (
              <div className="space-y-4 rounded-3xl border border-cyan-200 bg-cyan-50/40 p-5 shadow-sm">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                      Fecha A (Anterior)
                    </label>
                    <select
                      value={leftRep.id}
                      onChange={(e) => setCompareMapLeftId(Number(e.target.value))}
                      className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold"
                    >
                      {podogramaReports.map((r) => (
                        <option key={r.id} value={r.id}>
                          {formatDateEs(r.fecha)} · {r.folio} ({r.podograma.markers.length} hallazgos)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                      Fecha B (Reciente)
                    </label>
                    <select
                      value={rightRep.id}
                      onChange={(e) => setCompareMapRightId(Number(e.target.value))}
                      className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold"
                    >
                      {podogramaReports.map((r) => (
                        <option key={r.id} value={r.id}>
                          {formatDateEs(r.fecha)} · {r.folio} ({r.podograma.markers.length} hallazgos)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <p className="mb-2 text-xs font-extrabold text-slate-800">
                      {formatDateEs(leftRep.fecha)} · Dolor {leftRep.dolor_nivel}/10 ·{' '}
                      {leftRep.podograma.markers.length} hallazgo(s)
                    </p>
                    <PodogramaEditor value={leftRep.podograma} readOnly />
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <p className="mb-2 text-xs font-extrabold text-slate-800">
                      {formatDateEs(rightRep.fecha)} · Dolor {rightRep.dolor_nivel}/10 ·{' '}
                      {rightRep.podograma.markers.length} hallazgo(s)
                    </p>
                    <PodogramaEditor value={rightRep.podograma} readOnly />
                  </div>
                </div>
              </div>
            );
          })()}

          {podogramaReports.length === 0 ? (
            <div className="rounded-3xl border border-slate-200/90 bg-white p-10 text-center shadow-sm">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-cyan-50 text-cyan-700 ring-1 ring-cyan-200/70">
                <Footprints className="h-7 w-7" />
              </div>
              <h4 className="mt-4 text-base font-extrabold text-slate-900">
                Aún no hay Mapas Podales guardados con fecha
              </h4>
              <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                Abre el módulo de Mapa Podal y presiona “Guardar en expediente” para registrar una
                evaluación con fecha aquí.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {podogramaReports.map((rep) => {
                const isExpanded = expandedPodogramaIds.has(rep.id);
                return (
                  <article
                    key={rep.id}
                    className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
                      <button
                        type="button"
                        onClick={() => togglePodogramaExpanded(rep.id)}
                        className="flex min-w-0 flex-1 items-start gap-3 text-left"
                      >
                        <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-cyan-100 text-cyan-800">
                          <Footprints className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-base font-extrabold text-slate-900">
                              {formatDateEs(rep.fecha)}
                            </span>
                            <span className="rounded-lg bg-slate-100 px-2 py-0.5 font-mono text-xs font-bold text-slate-700">
                              {rep.folio}
                            </span>
                            <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                              {rep.podograma.markers.length} hallazgo(s)
                            </span>
                            <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-900">
                              Dolor: {rep.dolor_nivel}/10
                            </span>
                          </div>
                          {rep.motivo_consulta && (
                            <p className="mt-0.5 truncate text-sm font-medium text-slate-600">
                              {rep.motivo_consulta}
                            </p>
                          )}
                        </div>
                      </button>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={downloadingPodogramaId === rep.id}
                          onClick={() => void handleDownloadPodogramaPdf(rep)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-60"
                        >
                          <Download className="h-4 w-4" />
                          <span>
                            {downloadingPodogramaId === rep.id ? 'Generando...' : 'Guardar PDF'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => togglePodogramaExpanded(rep.id)}
                          className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
                          aria-label={isExpanded ? 'Contraer mapa podal' : 'Expandir mapa podal'}
                        >
                          {isExpanded ? (
                            <ChevronUp className="h-5 w-5" />
                          ) : (
                            <ChevronDown className="h-5 w-5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="accordion-grid" data-open={isExpanded ? 'true' : 'false'}>
                      <div className="accordion-inner">
                        {isExpanded && (
                          <div className="space-y-4 border-t border-slate-100 px-6 py-5">
                            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                              {rep.motivo_consulta && (
                                <InfoField label="Motivo de consulta" value={rep.motivo_consulta} />
                              )}
                              {rep.observaciones && (
                                <InfoField label="Observaciones clínicas" value={rep.observaciones} />
                              )}
                              {rep.recomendaciones && (
                                <InfoField label="Recomendaciones" value={rep.recomendaciones} />
                              )}
                            </div>
                            <PodogramaEditor value={rep.podograma} readOnly />
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB: PLANTILLAS / ÓRTESIS */}
      {activeTab === 'orthotics' && (
        <OrthoticsTabPanel
          patient={patient}
          orders={orthoticOrders}
          currentUserRole={currentUser.role}
          onOrdersChange={setOrthoticOrders}
        />
      )}

      {/* TAB 1C: Cobros y comprobantes del expediente */}
      {activeTab === 'billing' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <div>
              <h3 className="text-lg font-extrabold text-slate-900">
                Historial de cobros y comprobantes
              </h3>
              <p className="text-xs text-slate-500">
                Todos los cobros, servicios pagados, abonos y comprobantes PDF ligados a este
                expediente.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {patient.saldo_pendiente > 0 && (
                <button
                  type="button"
                  onClick={openAbonoModal}
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-red-700 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-red-800"
                >
                  <CreditCard className="h-4 w-4" />
                  <span>Pagar saldo ({formatMxn(patient.saldo_pendiente)})</span>
                </button>
              )}
              {onOpenBilling && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenBilling({
                      id: patient.id,
                      apellidos: patient.apellidos,
                      nombres: patient.nombres,
                      telefono: patient.telefono,
                    })
                  }
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-5 text-sm font-bold text-white shadow-sm hover:bg-emerald-800"
                >
                  <CreditCard className="h-4 w-4" />
                  <span>Nuevo cobro</span>
                </button>
              )}
            </div>
          </div>

          {tickets.length === 0 ? (
            <div className="rounded-3xl border border-slate-200/90 bg-white p-10 text-center shadow-sm">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 text-amber-700 ring-1 ring-amber-200/70">
                <Receipt className="h-7 w-7" />
              </div>
              <h4 className="mt-4 text-base font-extrabold text-slate-900">
                Sin cobros registrados en este expediente
              </h4>
              <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                Cada cobro emitido para este paciente aparecerá aquí automáticamente con su folio,
                detalle y comprobante PDF descargable.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {tickets.map((tk) => {
                const isVoid = tk.estado === 'cancelado';
                return (
                  <article
                    key={tk.id}
                    className={`rounded-2xl border p-4 shadow-sm ${
                      isVoid ? 'border-red-200 bg-red-50/60' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`text-sm font-extrabold ${
                              isVoid ? 'text-red-900 line-through' : 'text-slate-900'
                            }`}
                          >
                            {formatDateEs(tk.fecha)}
                          </span>
                          <span className="rounded-lg bg-slate-100 px-2 py-0.5 font-mono text-xs font-bold text-slate-700">
                            {tk.folio}
                          </span>
                          {isVoid ? (
                            <span className="rounded-lg bg-red-600 px-2 py-0.5 text-xs font-extrabold uppercase text-white">
                              Cancelado
                            </span>
                          ) : (
                            <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-xs font-extrabold text-emerald-900">
                              Pagado: {formatMxn(tk.monto_pagado)}
                            </span>
                          )}
                          <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-xs font-semibold uppercase text-slate-600">
                            {tk.metodo_pago}
                          </span>
                          {!isVoid && tk.saldo_generado > 0 && (
                            <span className="rounded-lg bg-red-100 px-2 py-0.5 text-xs font-bold text-red-800">
                              Saldo generado: {formatMxn(tk.saldo_generado)}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600">
                          {tk.items.map((it) => `${it.cantidad}× ${it.descripcion}`).join(' • ')}
                        </p>
                        {isVoid && tk.cancelado_motivo && (
                          <p className="text-xs font-semibold text-red-700">
                            Motivo de cancelación: {tk.cancelado_motivo}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => setViewingTicket(tk)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-bold text-white hover:bg-emerald-800"
                      >
                        <Eye className="h-4 w-4" />
                        <span>Ver / Descargar PDF</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {debtPayments.length > 0 && (
            <div className="space-y-2.5 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <h4 className="text-sm font-extrabold uppercase tracking-wider text-slate-500">
                Abonos a saldo ({debtPayments.length})
              </h4>
              {debtPayments.map((dp) => (
                <div
                  key={dp.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-2.5 text-xs"
                >
                  <div>
                    <span className="font-bold text-slate-900">{formatDateEs(dp.fecha)}</span>
                    <span className="text-slate-500">
                      {' '}
                      • {dp.metodo_pago}
                      {dp.nota ? ` • ${dp.nota}` : ''}
                    </span>
                  </div>
                  <span className="font-extrabold text-emerald-700">
                    +{formatMxn(dp.monto)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: Signed Informed Consents & Documents */}
      {activeTab === 'documents' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <div>
              <h3 className="text-lg font-extrabold text-slate-900">
                Consentimientos informados y documentos
              </h3>
              <p className="text-xs text-slate-500">
                Genera consentimientos firmados digitalmente en PDF listos para imprimir o archivar.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onScanDocument && (
                <button
                  type="button"
                  onClick={() =>
                    onScanDocument({
                      id: patient.id,
                      apellidos: patient.apellidos,
                      nombres: patient.nombres,
                      telefono: patient.telefono,
                    })
                  }
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 text-sm font-bold text-emerald-900 hover:bg-emerald-100"
                >
                  <ScanLine className="h-4 w-4" />
                  <span>Digitalizar OCR</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (onOpenConsent) {
                    onOpenConsent({
                      id: patient.id,
                      apellidos: patient.apellidos,
                      nombres: patient.nombres,
                      telefono: patient.telefono,
                    });
                  } else {
                    setConsentModalOpen(true);
                  }
                }}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-5 text-sm font-bold text-white shadow-sm hover:bg-emerald-800"
              >
                <FileCheck2 className="h-4 w-4" />
                <span>Nueva carta firmada</span>
              </button>
            </div>
          </div>

          {documents.length === 0 ? (
            <div className="rounded-3xl border-2 border-dashed border-slate-200 bg-white p-10 text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-50 text-teal-700">
                <FileText className="h-7 w-7" />
              </div>
              <h4 className="mt-4 text-base font-extrabold text-slate-900">
                Sin documentos firmados todavía
              </h4>
              <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                Crea el consentimiento informado con la firma digital del paciente o familiar y
                guárdalo automáticamente en formato PDF.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {documents.map((doc) => (
                <div
                  key={doc.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-teal-100 text-teal-800">
                      <FileCheck2 className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-extrabold text-slate-900">{doc.titulo}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span>{formatDateEs(doc.fecha_documento)}</span>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                          {doc.tipo === 'consentimiento'
                            ? 'Consentimiento'
                            : doc.tipo === 'expediente_antiguo'
                              ? 'Expediente antiguo'
                              : doc.tipo === 'estudio'
                                ? 'Estudio / Lab'
                                : doc.tipo === 'receta'
                                  ? 'Receta'
                                  : 'Documento'}
                        </span>
                        {doc.firmado_digitalmente === 1 && (
                          <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-900">
                            Firmado digitalmente
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={downloadingDocId === doc.id}
                      onClick={() => void handleDownloadDocument(doc)}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-60"
                    >
                      <Download className="h-4 w-4" />
                      <span>{downloadingDocId === doc.id ? 'Descargando...' : 'Descargar PDF'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setViewingDocument(doc)}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-bold text-white hover:bg-emerald-800"
                    >
                      <Eye className="h-4 w-4" />
                      <span>Ver / Imprimir</span>
                    </button>

                    {currentUser.role === 'podologa' && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteDoc(doc)}
                        className="inline-flex min-h-[42px] items-center justify-center rounded-xl border border-red-200 bg-white px-3 text-red-700 hover:bg-red-50"
                        title="Eliminar documento"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: Personal Information & Responsible Family Member */}
      {activeTab === 'profile' && (
        <div className="animate-tab-enter space-y-6">
          <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <User className="h-5 w-5 text-emerald-700" />
                <span>Datos personales</span>
              </h3>
              {currentUser.role === 'podologa' && (
                <button
                  type="button"
                  onClick={() => setEditSection('personal')}
                  className="min-h-[40px] rounded-xl px-3 text-sm font-semibold text-emerald-700 hover:bg-emerald-50"
                >
                  Editar
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <InfoField label="Domicilio" value={patient.domicilio} />
              <InfoField label="Sexo" value={patient.sexo} />
              <InfoField
                label="Fecha de nacimiento"
                value={patient.fecha_nacimiento ? formatDateEs(patient.fecha_nacimiento) : null}
              />
              <InfoField
                label="Edad"
                value={patient.edad !== null ? `${patient.edad} años` : null}
              />
              <InfoField label="Estado civil" value={patient.estado_civil} />
              <InfoField label="Religión" value={patient.religion} />
              <InfoField label="Ocupación" value={patient.ocupacion} />
              <InfoField
                label="Peso"
                value={patient.peso_kg !== null ? `${patient.peso_kg} kg` : null}
              />
              <InfoField
                label="Estatura"
                value={patient.estatura_cm !== null ? `${patient.estatura_cm} cm` : null}
              />
              <InfoField label="Número de calzado" value={patient.numero_calzado} />
            </div>
          </section>

          <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <AlertCircle className="h-5 w-5 text-emerald-700" />
                <span>Antecedentes médicos y familiares</span>
              </h3>
              {currentUser.role === 'podologa' && (
                <button
                  type="button"
                  onClick={() => setEditSection('alerts')}
                  className="min-h-[40px] rounded-xl px-3 text-sm font-semibold text-emerald-700 hover:bg-emerald-50"
                >
                  Editar
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <InfoField label="Alergias a medicamentos o materiales" value={patient.alergias_medicamentos} />
              <InfoField label="Cirugías / Operaciones previas" value={patient.operaciones} />
              <InfoField label="Fracturas previas" value={patient.fracturas} />
              <InfoField label="Otros padecimientos relevantes" value={patient.otros_padecimientos} />
              <InfoField label="Antecedentes familiares" value={patient.antecedentes_familiares} />
              <InfoField label="Nota destacada de alerta clínica" value={patient.alerta_clinica_nota} />
            </div>

            <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50/80 px-4 py-3 text-xs font-semibold text-amber-950">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <p>
                <strong>Aviso clínico sobre cirugías y antecedentes:</strong> En caso de que el
                paciente o responsable no advierta sobre cirugías previas, padecimientos, alergias o
                medicamentos, la profesional queda deslindada de cualquier complicación o
                responsabilidad derivada de dicha omisión.
              </p>
            </div>
          </section>

          <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                <Users className="h-5 w-5 text-emerald-700" />
                <span>Familiar o persona responsable</span>
              </h3>
              {currentUser.role === 'podologa' && (
                <button
                  type="button"
                  onClick={() => setEditSection('family')}
                  className="min-h-[40px] rounded-xl px-3 text-sm font-semibold text-emerald-700 hover:bg-emerald-50"
                >
                  Editar
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <InfoField label="Nombre del responsable" value={patient.responsable_nombre} />
              <InfoField label="Teléfono del responsable" value={patient.responsable_telefono} />
              <InfoField label="Parentesco" value={patient.responsable_parentesco} />
            </div>
          </section>
        </div>
      )}

      {/* TAB: FACTOR DE RIESGO (Semiannual 6-Month Sensitivity Assessments) */}
      {activeTab === 'risk' && (
        <section className="animate-tab-enter space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-teal-200 bg-teal-50/70 p-5 shadow-sm">
            <div className="flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-teal-700 text-white">
                <Activity className="h-5 w-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-extrabold text-slate-900">
                    Factor de Riesgo
                  </h3>
                  {riskInfo?.dueForAssessment ? (
                    <span className="rounded-full bg-amber-600 px-2.5 py-0.5 text-[11px] font-extrabold text-white">
                      {riskInfo.dueReason === 'first_time'
                        ? 'Pendiente · Primera vez'
                        : 'Pendiente · Revisión semestral'}
                    </span>
                  ) : (
                    <span className="rounded-full bg-emerald-700 px-2.5 py-0.5 text-[11px] font-extrabold text-white">
                      Al día · Próxima: {formatDateEs(riskInfo?.nextDueDate ?? null)}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  Monofilamento 10 g · Diapasón 128 Hz · Pulsos pedio y tibial posterior · Cada 6 meses
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setNewRiskDraft(createEmptyFactorDeRiesgo());
                setNewRiskModalOpen(true);
              }}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-2xl bg-teal-700 px-5 text-xs font-extrabold text-white shadow-sm hover:bg-teal-800"
            >
              <Plus className="h-4 w-4" />
              <span>Nueva evaluación de Factor de Riesgo</span>
            </button>
          </div>

          {!riskInfo || riskInfo.assessments.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center shadow-sm">
              <Activity className="mx-auto h-10 w-10 text-teal-600" />
              <h4 className="mt-3 text-base font-extrabold text-slate-900">
                Sin evaluaciones de Factor de Riesgo registradas aún
              </h4>
              <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">
                Se abrirá automáticamente como Paso 1 en la próxima consulta, o puedes registrarla
                ahora mismo.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {riskInfo.assessments.map((rec: RiskAssessmentRecord) => {
                const expanded = expandedRiskIds.has(rec.id);
                const normalized = normalizeFactorDeRiesgo(rec.assessment);
                return (
                  <article
                    key={rec.id}
                    className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedRiskIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(rec.id)) next.delete(rec.id);
                            else next.add(rec.id);
                            return next;
                          })
                        }
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-teal-100 text-teal-800">
                          <Activity className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-extrabold text-slate-900">
                              {formatDateEs(rec.fecha)}
                            </span>
                            {rec.sensibilidad_conservada === true && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-900">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Sensibilidad protectora conservada
                              </span>
                            )}
                            {rec.sensibilidad_conservada === false && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2.5 py-0.5 text-[11px] font-extrabold text-red-900">
                                <AlertTriangle className="h-3.5 w-3.5" />
                                Pérdida de sensibilidad protectora
                              </span>
                            )}
                            {rec.created_by_name && (
                              <span className="text-xs font-medium text-slate-500">
                                · {rec.created_by_name}
                              </span>
                            )}
                          </div>
                          {rec.observaciones && (
                            <p className="mt-0.5 truncate text-xs text-slate-500">
                              Obs: {rec.observaciones}
                            </p>
                          )}
                        </div>
                        {expanded ? (
                          <ChevronUp className="h-5 w-5 shrink-0 text-slate-400" />
                        ) : (
                          <ChevronDown className="h-5 w-5 shrink-0 text-slate-400" />
                        )}
                      </button>

                      {currentUser.role === 'podologa' && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiClient.deleteRiskAssessment(rec.id);
                              const refreshed = await apiClient.getPatientRiskAssessments(patient.id);
                              setRiskInfo(refreshed);
                              toast.success('Evaluación de Factor de Riesgo eliminada.');
                            } catch (err) {
                              toast.error(
                                err instanceof Error
                                  ? err.message
                                  : 'No se pudo eliminar la evaluación.'
                              );
                            }
                          }}
                          className="inline-flex min-h-[36px] items-center rounded-xl border border-red-200 bg-white px-2.5 text-red-700 hover:bg-red-50"
                          title="Eliminar evaluación"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>

                    {expanded && (
                      <div className="border-t border-slate-200 bg-slate-50/40 p-5">
                        <FactorDeRiesgoEditor value={normalized} readOnly />
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Cross-Visit Photo Comparison Modal */}
      {comparePhotosModalOpen && allPatientPhotos.length >= 2 && (
        <CrossVisitPhotoCompareModal
          patientName={`${patient.apellidos}, ${patient.nombres}`}
          items={allPatientPhotos}
          onClose={() => setComparePhotosModalOpen(false)}
        />
      )}

      {/* Standalone New Factor de Riesgo Modal */}
      {newRiskModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="text-lg font-extrabold text-slate-900">
                  Nueva evaluación de Factor de Riesgo
                </h3>
                <p className="text-xs text-slate-500">
                  Paciente: {patient.apellidos}, {patient.nombres} (Expediente #{patient.id})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNewRiskModalOpen(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6">
              <FactorDeRiesgoEditor value={newRiskDraft} onChange={setNewRiskDraft} />
            </div>
            <div className="flex shrink-0 justify-end gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-4">
              <button
                type="button"
                disabled={savingStandaloneRisk}
                onClick={() => setNewRiskModalOpen(false)}
                className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={savingStandaloneRisk}
                onClick={async () => {
                  const overall = computeOverallProtectiveSensitivity(newRiskDraft);
                  if (overall.evaluatedCount === 0 && !newRiskDraft.observaciones.trim()) {
                    toast.error('Registra al menos un hallazgo u observación antes de guardar.');
                    return;
                  }
                  setSavingStandaloneRisk(true);
                  try {
                    const now = new Date();
                    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
                      2,
                      '0'
                    )}-${String(now.getDate()).padStart(2, '0')}`;
                    await apiClient.createRiskAssessment({
                      patient_id: patient.id,
                      fecha: todayIso,
                      assessment: newRiskDraft,
                      sensibilidad_conservada: overall.conservada,
                      observaciones: newRiskDraft.observaciones.trim(),
                    });
                    const refreshed = await apiClient.getPatientRiskAssessments(patient.id);
                    setRiskInfo(refreshed);
                    if (refreshed.assessments[0]) {
                      setExpandedRiskIds(new Set([refreshed.assessments[0].id]));
                    }
                    setNewRiskModalOpen(false);
                    toast.success('Evaluación de Factor de Riesgo guardada en el expediente.');
                  } catch (err) {
                    toast.error(
                      err instanceof Error ? err.message : 'No se pudo guardar la evaluación.'
                    );
                  } finally {
                    setSavingStandaloneRisk(false);
                  }
                }}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-700 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-teal-800 disabled:opacity-60"
              >
                <Save className="h-4 w-4" />
                <span>{savingStandaloneRisk ? 'Guardando...' : 'Guardar Factor de Riesgo'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Patient Modal */}
      {editSection && (
        <PatientForm
          initialPatient={patient}
          initialSection={editSection}
          currentUserRole={currentUser.role}
          onSubmit={handleUpdatePatient}
          onCancel={() => setEditSection(null)}
        />
      )}

      {/* New / Edit Clinical Visit Modal (Consent -> Diagnosis -> Checkout -> Next Appt & WhatsApp) */}
      {visitModalOpen && (
        <VisitFormModal
          patient={patient}
          currentUserRole={currentUser.role}
          initialVisit={editingVisit}
          previousPodograma={
            visits.find(
              (v) =>
                v.id !== editingVisit?.id &&
                (v.podograma.markers.length > 0 || Boolean(v.podograma.observaciones?.trim()))
            )?.podograma ?? null
          }
          existingConsents={documents}
          riskStatus={riskInfo}
          onRiskAssessmentSaved={() => {
            void apiClient
              .getPatientRiskAssessments(patient.id)
              .then((rs) => setRiskInfo(rs))
              .catch(() => undefined);
          }}
          onConsentSigned={(newDoc) => setDocuments((prev) => [newDoc, ...prev])}
          onExistingVisitRecovered={(recovered) => {
            setVisits((prev) =>
              prev.some((v) => v.id === recovered.id)
                ? prev.map((v) => (v.id === recovered.id ? recovered : v))
                : [recovered, ...prev]
            );
            setEditingVisit(recovered);
          }}
          onSubmit={handleSaveVisit}
          onTicketCreated={(newTicket, updatedPat) => {
            setTickets((prev) => [newTicket, ...prev]);
            setPatient(updatedPat);
          }}
          onCancel={() => {
            setVisitModalOpen(false);
            setEditingVisit(null);
          }}
        />
      )}

      {/* Ticket PDF Preview Modal from Expediente */}
      {viewingTicket && (
        <TicketPdfModal
          ticket={viewingTicket}
          patientPhone={patient.telefono}
          onClose={() => setViewingTicket(null)}
        />
      )}

      {/* Quick Schedule Appointment Modal */}
      {scheduleModalOpen && (
        <AppointmentFormModal
          presetPatient={{
            id: patient.id,
            apellidos: patient.apellidos,
            nombres: patient.nombres,
            telefono: patient.telefono,
          }}
          onSubmit={handleQuickSchedule}
          onCancel={() => setScheduleModalOpen(false)}
        />
      )}

      {/* Signed Informed Consent Modal */}
      {consentModalOpen && (
        <ConsentModal
          patient={patient}
          currentUser={currentUser}
          onCreated={handleConsentCreated}
          onCancel={() => setConsentModalOpen(false)}
        />
      )}

      {/* PDF Preview Modal */}
      {viewingDocument && (
        <PdfViewerModal
          documentRecord={viewingDocument}
          onClose={() => setViewingDocument(null)}
        />
      )}

      {/* Delete Patient Confirmation Modal (portaled to document.body so it always centers in viewport) */}
      {confirmDelete &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget && !deleting) setConfirmDelete(false);
            }}
          >
            <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl">
              <h3 className="text-lg font-extrabold text-slate-900">¿Eliminar este expediente?</h3>
              <p className="mt-2 text-sm text-slate-600">
                Se eliminará permanentemente el expediente de{' '}
                <span className="font-bold text-slate-900">
                  {patient.apellidos}, {patient.nombres}
                </span>
                . Esta acción no se puede deshacer.
              </p>
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(false)}
                  className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleDeletePatient()}
                  className="min-h-[48px] rounded-xl bg-red-700 px-5 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-60"
                >
                  {deleting ? 'Eliminando...' : 'Sí, eliminar expediente'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* NOM-004 Void Signed Visit Modal */}
      {voidVisitTarget &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget && !voidingVisit) setVoidVisitTarget(null);
            }}
          >
            <form
              onSubmit={(e) => void handleConfirmVoidVisit(e)}
              className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl"
            >
              <h3 className="text-lg font-extrabold text-slate-900">
                Anular consulta clínica (NOM-004)
              </h3>
              <p className="mt-2 text-sm text-slate-600">
                La consulta del{' '}
                <span className="font-bold text-slate-900">
                  {formatDateEs(voidVisitTarget.fecha)}
                </span>{' '}
                se marcará como <strong>Anulada</strong> y se excluirá de conteos y PDFs activos,
                pero se conservará en el expediente para cumplimiento médico-legal de 5 años.
              </p>
              <div className="mt-4">
                <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Motivo de anulación *
                </label>
                <textarea
                  rows={3}
                  required
                  minLength={3}
                  value={voidVisitMotivo}
                  onChange={(e) => setVoidVisitMotivo(e.target.value)}
                  placeholder="Ej. Registro duplicado, paciente equivocado, captura errónea..."
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-rose-500 focus:outline-none"
                />
              </div>
              <div className="mt-5 flex justify-end gap-3">
                <button
                  type="button"
                  disabled={voidingVisit}
                  onClick={() => setVoidVisitTarget(null)}
                  className="min-h-[46px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={voidingVisit || voidVisitMotivo.trim().length < 3}
                  className="min-h-[46px] rounded-xl bg-rose-700 px-5 text-sm font-bold text-white hover:bg-rose-800 disabled:opacity-60"
                >
                  {voidingVisit ? 'Anulando...' : 'Sí, anular consulta'}
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}

      {/* Delete Draft Visit Confirmation Modal */}
      {confirmDeleteVisit &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget && !deletingVisit) setConfirmDeleteVisit(null);
            }}
          >
            <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl">
              <h3 className="text-lg font-extrabold text-slate-900">¿Eliminar esta consulta?</h3>
              <p className="mt-2 text-sm text-slate-600">
                Se eliminará la consulta del{' '}
                <span className="font-bold text-slate-900">
                  {formatDateEs(confirmDeleteVisit.fecha)}
                </span>{' '}
                junto con su podograma y fotografías asociadas.
              </p>
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  disabled={deletingVisit}
                  onClick={() => setConfirmDeleteVisit(null)}
                  className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={deletingVisit}
                  onClick={() => void handleConfirmDeleteVisit()}
                  className="min-h-[48px] rounded-xl bg-red-700 px-5 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-60"
                >
                  {deletingVisit ? 'Eliminando...' : 'Sí, eliminar consulta'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Direct Abono / Balance Payment Modal */}
      {abonoModalOpen &&
        patient &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            aria-label="Registrar abono a saldo pendiente"
            onClick={(e) => {
              if (e.target === e.currentTarget && !savingAbono) closeAbonoModal();
            }}
          >
            <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
              <div className="border-b border-slate-200 px-6 py-4">
                <h3 className="text-lg font-extrabold text-slate-900">
                  Pagar / Abonar saldo pendiente
                </h3>
                <p className="mt-0.5 text-xs font-medium text-slate-500">
                  {patient.apellidos}, {patient.nombres}
                </p>
              </div>

              {abonoReconcile.phase === 'checking' ? (
                <div className="space-y-4 p-6">
                  <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-700">
                    <RefreshCw className="h-5 w-5 shrink-0 animate-spin text-emerald-700" />
                    <span>Verificando movimiento anterior...</span>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={closeAbonoModal}
                      className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                    >
                      Cerrar
                    </button>
                  </div>
                </div>
              ) : abonoReconcile.phase === 'recovered' ? (
                <div className="space-y-4 p-6">
                  <div className="flex items-center justify-between rounded-2xl border border-red-200 bg-red-50 px-4 py-3">
                    <span className="text-xs font-bold uppercase tracking-wider text-red-800">
                      Saldo pendiente actual
                    </span>
                    <span className="text-xl font-extrabold text-red-700">
                      {formatMxn(abonoReconcile.remainingBalance)}
                    </span>
                  </div>
                  <div className="space-y-2 rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-xs text-emerald-950">
                    <div className="flex items-center gap-2 font-extrabold text-emerald-800">
                      <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" />
                      <span>Movimiento anterior ya registrado</span>
                    </div>
                    <p className="leading-relaxed">
                      El abono anterior de <strong>{formatMxn(abonoReconcile.amount)}</strong> (
                      {abonoReconcile.method}) ya quedó registrado antes de la interrupción. Saldo
                      pendiente actual: <strong>{formatMxn(abonoReconcile.remainingBalance)}</strong>
                      .
                    </p>
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                    {abonoReconcile.remainingBalance > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          pendingUncertainAbonoRef.current = null;
                          preserveAbonoKeyForSigRef.current = null;
                          abonoIdempotencyKeyRef.current = generateIdempotencyKey();
                          setAbonoAmountInput(abonoReconcile.remainingBalance.toFixed(2));
                          setAbonoMethod('efectivo');
                          setAbonoNote('');
                          setAbonoError(null);
                          setAbonoReconcile({ phase: 'idle' });
                        }}
                        className="min-h-[44px] rounded-xl border border-emerald-300 bg-emerald-50 px-4 text-xs font-extrabold text-emerald-900 hover:bg-emerald-100"
                      >
                        Registrar otro abono adicional
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={closeAbonoModal}
                      className="min-h-[44px] rounded-xl bg-emerald-700 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800"
                    >
                      Listo, cerrar
                    </button>
                  </div>
                </div>
              ) : abonoReconcile.phase === 'uncertain' ? (
                <div className="space-y-4 p-6">
                  <div className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
                    <div className="flex items-center gap-2 font-extrabold text-amber-900">
                      <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
                      <span>No se pudo verificar el abono anterior</span>
                    </div>
                    <p className="leading-relaxed">
                      No se pudo verificar si el movimiento anterior de{' '}
                      <strong>{formatMxn(abonoReconcile.pending.monto)}</strong> (
                      {abonoReconcile.pending.metodo}) quedó registrado. Reintenta verificar antes
                      de ingresar otro movimiento para evitar duplicados.
                    </p>
                    {abonoReconcile.errorMessage && (
                      <p className="text-[11px] font-semibold text-amber-800">
                        Detalle: {abonoReconcile.errorMessage}
                      </p>
                    )}
                  </div>
                  <div className="flex justify-end gap-2.5">
                    <button
                      type="button"
                      onClick={closeAbonoModal}
                      className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                    >
                      Cerrar
                    </button>
                    <button
                      type="button"
                      onClick={() => void reconcilePendingAbono(patient, abonoReconcile.pending)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-amber-600 px-4 text-xs font-extrabold text-white hover:bg-amber-700"
                    >
                      <RefreshCw className="h-4 w-4" />
                      <span>Reintentar verificación</span>
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={(e) => void handleSubmitAbono(e)}>
                  <div className="space-y-4 p-6">
                    <div className="flex items-center justify-between rounded-2xl border border-red-200 bg-red-50 px-4 py-3">
                      <span className="text-xs font-bold uppercase tracking-wider text-red-800">
                        Saldo pendiente actual
                      </span>
                      <span className="text-xl font-extrabold text-red-700">
                        {formatMxn(patient.saldo_pendiente)}
                      </span>
                    </div>

                    {abonoReconcile.phase === 'not_saved' && (
                      <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs font-semibold text-sky-900">
                        El intento anterior no llegó a guardarse; puedes reintentarlo ahora.
                      </div>
                    )}

                    {abonoError && (
                      <div className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800">
                        {abonoError}
                      </div>
                    )}

                    <div>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <label className="text-xs font-bold uppercase tracking-wider text-slate-600">
                          Monto que paga el paciente (MXN) *
                        </label>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => setAbonoAmountInput(patient.saldo_pendiente.toFixed(2))}
                            className="rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
                          >
                            Liquidar todo
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setAbonoAmountInput((patient.saldo_pendiente / 2).toFixed(2))
                            }
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                          >
                            50%
                          </button>
                        </div>
                      </div>
                      <input
                        type="text"
                        inputMode="decimal"
                        required
                        value={abonoAmountInput}
                        onChange={(e) =>
                          setAbonoAmountInput(e.target.value.replace(',', '.').replace(/[^\d.]/g, ''))
                        }
                        placeholder="0.00"
                        className="min-h-[50px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-lg font-extrabold text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                      />
                      {(() => {
                        const val = Number(abonoAmountInput.replace(',', '.')) || 0;
                        const remaining = Math.max(
                          0,
                          Math.round((patient.saldo_pendiente - val) * 100) / 100
                        );
                        return (
                          <p className="mt-1.5 text-xs font-semibold text-slate-600">
                            Nuevo saldo restante:{' '}
                            <strong
                              className={remaining <= 0 ? 'text-emerald-700' : 'text-amber-700'}
                            >
                              {formatMxn(remaining)} {remaining <= 0 ? '(Liquidado)' : ''}
                            </strong>
                          </p>
                        );
                      })()}
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                        Método de pago
                      </label>
                      <div className="grid grid-cols-3 gap-2">
                        {(['efectivo', 'tarjeta', 'transferencia'] as SimplePaymentMethod[]).map(
                          (m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => setAbonoMethod(m)}
                              className={`min-h-[42px] rounded-xl border text-xs font-bold capitalize transition ${
                                abonoMethod === m
                                  ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {m}
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">
                        Nota (opcional)
                      </label>
                      <input
                        type="text"
                        value={abonoNote}
                        onChange={(e) => setAbonoNote(e.target.value)}
                        placeholder="Ej. Pagó saldo pendiente en recepción"
                        className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
                    <button
                      type="button"
                      disabled={savingAbono}
                      onClick={closeAbonoModal}
                      className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={savingAbono}
                      className="min-h-[44px] rounded-xl bg-emerald-700 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
                    >
                      {savingAbono ? 'Registrando...' : 'Confirmar pago'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>,
          document.body
        )}

      {/* Curated "Mi evolución podológica" PDF Preview Modal */}
      {evolutionPdfPreview &&
        createPortal(
          <div
            className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                URL.revokeObjectURL(evolutionPdfPreview.url);
                setEvolutionPdfPreview(null);
              }
            }}
          >
            <div className="flex h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
              <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
                <h3 className="text-base font-extrabold text-slate-900">
                  {evolutionPdfPreview.title}
                </h3>
                <div className="flex items-center gap-2">
                  <a
                    href={evolutionPdfPreview.url}
                    download={evolutionPdfPreview.filename}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white hover:bg-emerald-800"
                  >
                    <Download className="h-4 w-4" />
                    Descargar PDF
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      URL.revokeObjectURL(evolutionPdfPreview.url);
                      setEvolutionPdfPreview(null);
                    }}
                    className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>
              <iframe
                src={evolutionPdfPreview.url}
                title={evolutionPdfPreview.title}
                className="flex-1 w-full bg-slate-100"
              />
            </div>
          </div>,
          document.body
        )}

      {/* Delete Document Confirmation Modal */}
      {confirmDeleteDoc &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget && !deletingDoc) setConfirmDeleteDoc(null);
            }}
          >
            <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl">
              <h3 className="text-lg font-extrabold text-slate-900">¿Eliminar este documento?</h3>
              <p className="mt-2 text-sm text-slate-600">
                Se eliminará permanentemente{' '}
                <span className="font-bold text-slate-900">{confirmDeleteDoc.titulo}</span> del
                expediente.
              </p>
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  disabled={deletingDoc}
                  onClick={() => setConfirmDeleteDoc(null)}
                  className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={deletingDoc}
                  onClick={() => void handleConfirmDeleteDoc()}
                  className="min-h-[48px] rounded-xl bg-red-700 px-5 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-60"
                >
                  {deletingDoc ? 'Eliminando...' : 'Sí, eliminar documento'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
