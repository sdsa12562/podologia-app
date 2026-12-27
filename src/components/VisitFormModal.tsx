import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CalendarPlus,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Columns2,
  CreditCard,
  Download,
  FileSignature,
  History,
  Lock,
  MessageCircle,
  Minus,
  Package,
  Plus,
  QrCode,
  Receipt,
  Save,
  ShoppingBag,
  SlidersHorizontal,
  Star,
  Stethoscope,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, apiClient } from '../api/client';
import { AnimatedCheckmark } from './AnimatedCheckmark';
import type {
  DiabeticFootAssessment,
  FactorDeRiesgoData,
  InventoryItem,
  Patient,
  PatientDocument,
  PatientRiskAssessmentsResponse,
  PaymentMethod,
  PhotoComparison,
  PodogramaData,
  RecommendationTemplate,
  RiskAssessmentRecord,
  ServiceCatalogItem,
  Ticket,
  TicketItemType,
  UserRole,
  Visit,
  VisitPayload,
  VisitPhoto,
} from '../types';
import { getLoyaltyThreshold, subscribeLoyaltyThreshold } from '../utils/appPrefs';
import { saveDownloadedBlob } from '../utils/saveDownload';
import { openWhatsAppChat } from '../utils/whatsapp';
import { BeforeAfterCurtain, ZoomableImageModal } from './BeforeAfterCurtain';
import {
  computeOverallProtectiveSensitivity,
  createEmptyFactorDeRiesgo,
  FactorDeRiesgoEditor,
} from './FactorDeRiesgoEditor';
import { MobileQrUploadModal } from './MobileQrUploadModal';
import { PodogramaEditor } from './PodogramaEditor';
import { SignaturePad } from './SignaturePad';
import { toast } from './ToastProvider';
import { VisitPhotosPanel } from './VisitPhotosPanel';
import { VoiceDictationButton } from './VoiceDictationButton';
import {
  applyDiabeticFootRiskFloor,
  buildInlineBeforeAfterPng,
  COMMON_PROCEDURES,
  CONSENT_PROCEDURES,
  evaluateBloodPressure,
  evaluateDiabeticFootIwgdf,
  evaluateGlucose,
  formatMxn,
  generateIdempotencyKey,
  getEffectiveServicePrice,
  getLocalOffsetIso,
  getLocalTodayIso,
  hasDiabeticFootData,
  matchProceduresToServices,
  normText,
  parseMoneyInput,
  readImageFileAsDataUrl,
  round2,
  sanitizeMoneyInput,
} from './visit/visitHelpers';

interface CheckoutCartLine {
  key: string;
  item_tipo: TicketItemType;
  reference_id: number | null;
  descripcion: string;
  cantidad: number;
  precio_unitario: number;
  maxStock?: number;
}

type PhotoSlotKey = 'antes' | 'despues' | 'pedi_antes' | 'pedi_despues';

interface StagedPhotoEntry {
  dataUrl: string;
  filename: string;
  nota: string;
  operationId: string;
}

interface PostSaveFailure {
  key: string;
  kind: 'photo' | 'comparison' | 'pedi_comparison' | 'risk_link' | 'supply';
  label: string;
  error: string;
  slot?: PhotoSlotKey;
  supplyId?: number;
  supplyQty?: number;
}

interface VisitFormModalProps {
  patient: Patient;
  currentUserRole?: UserRole;
  initialVisit?: Visit | null;
  previousPodograma?: PodogramaData | null;
  existingConsents?: PatientDocument[];
  riskStatus?: PatientRiskAssessmentsResponse | null;
  onRiskAssessmentSaved?: (record: RiskAssessmentRecord) => void;
  onConsentSigned?: (doc: PatientDocument) => void;
  onExistingVisitRecovered?: (visit: Visit) => void;
  onSubmit: (
    payload: VisitPayload,
    keepModalOpen?: boolean,
    existingVisitId?: number
  ) => Promise<Visit | void>;
  onTicketCreated?: (ticket: Ticket, updatedPatient: Patient) => void;
  onCancel: () => void;
}

export function VisitFormModal({
  patient,
  currentUserRole = 'podologa',
  initialVisit,
  previousPodograma = null,
  existingConsents = [],
  riskStatus = null,
  onRiskAssessmentSaved,
  onConsentSigned,
  onExistingVisitRecovered,
  onSubmit,
  onTicketCreated,
  onCancel,
}: VisitFormModalProps) {
  const [isEditing] = useState<boolean>(() => Boolean(initialVisit));
  const isAdmin = currentUserRole === 'podologa';
  const latestConsent = existingConsents.find((d) => d.tipo === 'consentimiento') ?? null;

  const [liveRiskStatus, setLiveRiskStatus] = useState<PatientRiskAssessmentsResponse | null>(
    riskStatus
  );
  const [riskData, setRiskData] = useState<FactorDeRiesgoData>(() => createEmptyFactorDeRiesgo());
  const [savingRisk, setSavingRisk] = useState(false);
  const [savedRiskRecord, setSavedRiskRecord] = useState<RiskAssessmentRecord | null>(null);
  const [skippedRiskStep, setSkippedRiskStep] = useState(false);

  const initialNeedsRisk = !isEditing && Boolean(riskStatus?.dueForAssessment);
  const [step, setStep] = useState<'risk' | 'consent' | 'diagnosis' | 'checkout' | 'done'>(
    isEditing ? 'diagnosis' : initialNeedsRisk ? 'risk' : 'consent'
  );
  const [showNewConsentForm, setShowNewConsentForm] = useState<boolean>(!latestConsent);
  const [signedConsentDoc, setSignedConsentDoc] = useState<PatientDocument | null>(latestConsent);

  // Embedded Carta de Consentimiento state (auto-default guardian signer for minors < 18)
  const isMinorPatient = patient.edad !== null && patient.edad < 18;
  const [consentFecha, setConsentFecha] = useState(getLocalTodayIso());
  const [firmanteTipo, setFirmanteTipo] = useState<'paciente' | 'responsable'>(
    isMinorPatient ? 'responsable' : 'paciente'
  );
  const [firmanteNombre, setFirmanteNombre] = useState(
    isMinorPatient ? (patient.responsable_nombre || '') : `${patient.nombres} ${patient.apellidos}`
  );
  const [firmanteParentesco, setFirmanteParentesco] = useState(
    isMinorPatient ? (patient.responsable_parentesco || 'Padre / Madre / Tutor') : (patient.responsable_parentesco ?? '')
  );
  const [consentEnfermedad, setConsentEnfermedad] = useState('');
  const [consentProcs, setConsentProcs] = useState<string[]>(['QUIROPODIA']);
  const [otroProcDetalle, setOtroProcDetalle] = useState('');
  const [consentRiesgos, setConsentRiesgos] = useState(
    'Sensibilidad o molestia local transitoria, sangrado mínimo en procedimientos ungueales, inflamación leve y necesidad de seguir las medidas de higiene y cuidados en casa.'
  );
  const [autorizaFotos, setAutorizaFotos] = useState(false);
  const [autorizaPublicidad, setAutorizaPublicidad] = useState(false);
  const [patientSigUrl, setPatientSigUrl] = useState<string | null>(null);
  const [profSigUrl, setProfSigUrl] = useState<string | null>(null);
  const [savingConsent, setSavingConsent] = useState(false);

  // Consultation / Diagnosis state
  const [fecha, setFecha] = useState(initialVisit?.fecha ?? getLocalTodayIso());
  const [motivoConsulta, setMotivoConsulta] = useState(initialVisit?.motivo_consulta ?? '');
  const [diagnostico, setDiagnostico] = useState(initialVisit?.diagnostico ?? '');
  const [pedigrafia, setPedigrafia] = useState(initialVisit?.pedigrafia ?? '');
  const [estudioBiomecanico, setEstudioBiomecanico] = useState(
    initialVisit?.estudio_biomecanico ?? ''
  );
  const [pieDiabetico, setPieDiabetico] = useState<DiabeticFootAssessment>(
    initialVisit?.pie_diabetico ?? {}
  );
  const [diabeticPanelOpen, setDiabeticPanelOpen] = useState<boolean>(
    patient.tiene_diabetes === 1 || hasDiabeticFootData(initialVisit?.pie_diabetico)
  );
  const [procedimientos, setProcedimientos] = useState<string[]>(
    initialVisit?.procedimientos ?? []
  );
  const [selectedServiceIds, setSelectedServiceIds] = useState<number[]>([]);
  const [customTreatments, setCustomTreatments] = useState<
    Array<{ id: string; nombre: string; precio: number }>
  >([]);
  const [otroModalOpen, setOtroModalOpen] = useState(false);
  const [otroNameInput, setOtroNameInput] = useState('');
  const [otroPriceInput, setOtroPriceInput] = useState('');
  const [otroError, setOtroError] = useState<string | null>(null);
  const [podograma, setPodograma] = useState<PodogramaData>(
    initialVisit?.podograma ?? { markers: [], observaciones: '' }
  );
  const [loadingPrevPodo, setLoadingPrevPodo] = useState(false);
  const [podoNotice, setPodoNotice] = useState<string | null>(null);
  const [notasEvolucion, setNotasEvolucion] = useState(initialVisit?.notas_evolucion ?? '');
  const [resenaPaciente, setResenaPaciente] = useState(initialVisit?.resena_paciente ?? '');
  const [recomendaciones, setRecomendaciones] = useState(initialVisit?.recomendaciones ?? '');
  const [referenciaMedica, setReferenciaMedica] = useState(initialVisit?.referencia_medica ?? '');
  const [enmiendaMotivo, setEnmiendaMotivo] = useState('');

  // Chair-side vitals, EVA pain scale (0-10) & ulcer dimensions (optional)
  const [glucosaCapilarInput, setGlucosaCapilarInput] = useState(
    initialVisit?.glucosa_capilar != null ? String(initialVisit.glucosa_capilar) : ''
  );
  const [presionArterial, setPresionArterial] = useState(initialVisit?.presion_arterial ?? '');
  const [dolorEva, setDolorEva] = useState<number | null>(initialVisit?.dolor_eva ?? null);
  const [lesionLargoInput, setLesionLargoInput] = useState(
    initialVisit?.lesion_largo_cm != null ? String(initialVisit.lesion_largo_cm) : ''
  );
  const [lesionAnchoInput, setLesionAnchoInput] = useState(
    initialVisit?.lesion_ancho_cm != null ? String(initialVisit.lesion_ancho_cm) : ''
  );
  const [lesionProfundidadInput, setLesionProfundidadInput] = useState(
    initialVisit?.lesion_profundidad_cm != null ? String(initialVisit.lesion_profundidad_cm) : ''
  );
  const [showLesionFields, setShowLesionFields] = useState<boolean>(
    Boolean(
      initialVisit?.lesion_largo_cm != null ||
        initialVisit?.lesion_ancho_cm != null ||
        initialVisit?.lesion_profundidad_cm != null
    )
  );

  // Inline Before & After photos during consultation (works both for new and edited consultations)
  const [stagedBeforePhoto, setStagedBeforePhoto] = useState<StagedPhotoEntry | null>(null);
  const [stagedAfterPhoto, setStagedAfterPhoto] = useState<StagedPhotoEntry | null>(null);
  const [saveComparisonOnSubmit, setSaveComparisonOnSubmit] = useState(true);
  const [comparisonTitle, setComparisonTitle] = useState('Comparativa Antes vs. Después');
  const [comparisonNote, setComparisonNote] = useState('');
  const [visitPhotosLive, setVisitPhotosLive] = useState<VisitPhoto[]>(initialVisit?.photos ?? []);
  const [visitComparisonsLive, setVisitComparisonsLive] = useState<PhotoComparison[]>(
    initialVisit?.comparisons ?? []
  );
  // Dedicated Pedigrafía Before & After photos (+ QR)
  const [pediBeforePhoto, setPediBeforePhoto] = useState<StagedPhotoEntry | null>(null);
  const [pediAfterPhoto, setPediAfterPhoto] = useState<StagedPhotoEntry | null>(null);
  const [savePediCompOnSubmit, setSavePediCompOnSubmit] = useState(true);
  const [qrPhotoSlot, setQrPhotoSlot] = useState<PhotoSlotKey | null>(null);
  // Per-task post-save tracking & retryable failures
  const [postSaveFailures, setPostSaveFailures] = useState<PostSaveFailure[]>([]);
  const [retryingPostSave, setRetryingPostSave] = useState(false);
  const uploadedSlotIdsRef = useRef<Partial<Record<PhotoSlotKey, number>>>({});
  const stagedSlotCacheRef = useRef<Partial<Record<PhotoSlotKey, StagedPhotoEntry>>>({});
  const comparisonSavedRef = useRef<boolean>(false);
  const pediComparisonSavedRef = useRef<boolean>(false);
  const riskLinkedRef = useRef<boolean>(false);
  const deductedSupplyIdsRef = useRef<Set<number>>(new Set());
  const clinicalCompOpIdRef = useRef<string>(generateIdempotencyKey());
  const pediCompOpIdRef = useRef<string>(generateIdempotencyKey());
  const supplyOpIdsRef = useRef<Record<number, string>>({});
  const visitCreateIdempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const [curtainPreview, setCurtainPreview] = useState<{
    beforeSrc: string;
    afterSrc: string;
    title: string;
    subtitle?: string;
  } | null>(null);
  const [zoomPhotoPreview, setZoomPhotoPreview] = useState<{
    src: string;
    title: string;
    badge: string;
    badgeClassName?: string;
  } | null>(null);
  const beforeFileRef = useRef<HTMLInputElement | null>(null);
  const afterFileRef = useRef<HTMLInputElement | null>(null);
  const pediBeforeFileRef = useRef<HTMLInputElement | null>(null);
  const pediAfterFileRef = useRef<HTMLInputElement | null>(null);

  // Quick clinical-supply deduction (optional collapsible)
  const [suppliesOpen, setSuppliesOpen] = useState(false);
  const [clinicalSupplies, setClinicalSupplies] = useState<InventoryItem[]>([]);
  const [usedSupplies, setUsedSupplies] = useState<Record<number, number>>({});

  // Integrated Step 3 Checkout state
  const [savedVisit, setSavedVisit] = useState<Visit | null>(initialVisit ?? null);
  const effectiveExistingVisit = savedVisit ?? initialVisit;
  const requiresAmendmentReason = Boolean(
    effectiveExistingVisit && effectiveExistingVisit.estado_clinico !== 'borrador'
  );
  const [servicesCatalog, setServicesCatalog] = useState<ServiceCatalogItem[]>([]);
  const [retailProducts, setRetailProducts] = useState<InventoryItem[]>([]);
  const [cart, setCart] = useState<CheckoutCartLine[]>([]);
  const [loyaltyThreshold, setLoyaltyThresholdState] = useState<number>(() =>
    getLoyaltyThreshold()
  );
  useEffect(() => subscribeLoyaltyThreshold(setLoyaltyThresholdState), []);
  const isLoyaltyEligible =
    patient.recompensa_disponible === 1 || patient.contador_lealtad >= loyaltyThreshold;
  const [useLoyaltyReward, setUseLoyaltyReward] = useState<boolean>(
    isAdmin && isLoyaltyEligible
  );
  const [useSaldoAFavor, setUseSaldoAFavor] = useState<boolean>(false);
  useEffect(() => {
    setUseLoyaltyReward(isAdmin && isLoyaltyEligible);
  }, [isAdmin, isLoyaltyEligible]);
  const [descuentoInput, setDescuentoInput] = useState('');
  const [montoPagadoInput, setMontoPagadoInput] = useState('');
  const [metodoPago, setMetodoPago] = useState<PaymentMethod>('efectivo');
  const [mixEfectivo, setMixEfectivo] = useState('');
  const [mixTarjeta, setMixTarjeta] = useState('');
  const [mixTransferencia, setMixTransferencia] = useState('');
  const [submittingCheckout, setSubmittingCheckout] = useState(false);
  const [emittedTicket, setEmittedTicket] = useState<Ticket | null>(null);

  // Step 4 Next Appointment + WhatsApp bundle state
  const [nextApptDate, setNextApptDate] = useState(getLocalOffsetIso(30));
  const [nextApptTime, setNextApptTime] = useState('10:00');
  const [showCustomApptDate, setShowCustomApptDate] = useState(false);
  const [bookingNextAppt, setBookingNextAppt] = useState(false);
  const [bookedNextApptInfo, setBookedNextApptInfo] = useState<{ fecha: string; hora: string } | null>(
    null
  );
  const [sendingBundle, setSendingBundle] = useState(false);

  // General & Unsaved-changes guard state
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedProfSigUrl, setSavedProfSigUrl] = useState<string | null>(null);
  const [useManualProfSig, setUseManualProfSig] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [recommendationTemplates, setRecommendationTemplates] = useState<RecommendationTemplate[]>(
    []
  );

  // Auto-load saved professional signature, clinical supplies, services, products & recommendation templates
  useEffect(() => {
    let active = true;
    apiClient
      .getProfessionalSignature()
      .then((sig) => {
        if (active && sig) {
          setSavedProfSigUrl(sig);
          setProfSigUrl(sig);
        }
      })
      .catch(() => undefined);

    Promise.all([
      apiClient.listServices(false),
      apiClient.listInventory({ tipo: 'insumo_clinico' }),
      apiClient.listInventory({ tipo: 'producto_venta' }),
      apiClient.listRecommendationTemplates().catch(() => [] as RecommendationTemplate[]),
    ])
      .then(([svcs, ins, prods, tpls]) => {
        if (!active) return;
        setServicesCatalog(svcs);
        if (initialVisit?.procedimientos?.length) {
          const matched = matchProceduresToServices(initialVisit.procedimientos, svcs);
          setSelectedServiceIds(matched.map((s) => s.id));
        }
        setClinicalSupplies(ins.items);
        setRetailProducts(prods.items);
        setRecommendationTemplates(tpls);
      })
      .catch(() => undefined);

    // Fetch live Factor de Riesgo semiannual schedule if not supplied by parent
    if (!isEditing && !riskStatus) {
      apiClient
        .getPatientRiskAssessments(patient.id)
        .then((rs) => {
          if (!active) return;
          setLiveRiskStatus(rs);
          if (rs.dueForAssessment) {
            setStep((curr) => (curr === 'consent' ? 'risk' : curr));
          }
        })
        .catch(() => undefined);
    }

    return () => {
      active = false;
    };
  }, [isEditing, patient.id, riskStatus]);

  // Resolve effective photo consent policy (matches backend mediaValidation.ts: newest digital consent prevails)
  const allConsentDocs = (() => {
    const map = new Map<number, PatientDocument>();
    for (const d of existingConsents) {
      if (d.tipo === 'consentimiento') map.set(d.id, d);
    }
    if (signedConsentDoc && signedConsentDoc.tipo === 'consentimiento') {
      map.set(signedConsentDoc.id, signedConsentDoc);
    }
    return Array.from(map.values()).sort((a, b) => {
      const cmp = String(b.fecha_documento || '').localeCompare(String(a.fecha_documento || ''));
      return cmp !== 0 ? cmp : b.id - a.id;
    });
  })();
  const latestDigitalConsent = allConsentDocs.find(
    (d) =>
      d.firmado_digitalmente === 1 &&
      d.autoriza_fotos !== null &&
      d.autoriza_fotos !== undefined
  );
  const effectivePhotoConsentStatus: 'permitted' | 'declined' | 'unknown' = latestDigitalConsent
    ? latestDigitalConsent.autoriza_fotos === 1
      ? 'permitted'
      : 'declined'
    : initialVisit?.foto_consent_status === 'declined'
      ? 'declined'
      : initialVisit?.foto_consent_status === 'permitted'
        ? 'permitted'
        : 'unknown';
  const photoConsentDeclined = effectivePhotoConsentStatus === 'declined';

  const buildDiagnosisSnapshotFromVisit = (v: Visit): string =>
    JSON.stringify({
      fecha: v.fecha,
      motivoConsulta: (v.motivo_consulta ?? '').trim(),
      diagnostico: (v.diagnostico ?? '').trim(),
      pedigrafia: (v.pedigrafia ?? '').trim(),
      estudioBiomecanico: (v.estudio_biomecanico ?? '').trim(),
      notasEvolucion: (v.notas_evolucion ?? '').trim(),
      resenaPaciente: (v.resena_paciente ?? '').trim(),
      recomendaciones: (v.recomendaciones ?? '').trim(),
      referenciaMedica: (v.referencia_medica ?? '').trim(),
      enmiendaMotivo: '',
      procedimientos: v.procedimientos ?? [],
      podograma: v.podograma ?? { markers: [], observaciones: '' },
      pieDiabetico: v.pie_diabetico ?? {},
      glucosaCapilarInput: v.glucosa_capilar != null ? String(v.glucosa_capilar) : '',
      presionArterial: (v.presion_arterial ?? '').trim(),
      dolorEva: v.dolor_eva ?? null,
      lesionLargoInput: v.lesion_largo_cm != null ? String(v.lesion_largo_cm) : '',
      lesionAnchoInput: v.lesion_ancho_cm != null ? String(v.lesion_ancho_cm) : '',
      lesionProfundidadInput:
        v.lesion_profundidad_cm != null ? String(v.lesion_profundidad_cm) : '',
      customTreatments: [],
    });

  const currentDiagnosisSnapshot = JSON.stringify({
    fecha,
    motivoConsulta: motivoConsulta.trim(),
    diagnostico: diagnostico.trim(),
    pedigrafia: pedigrafia.trim(),
    estudioBiomecanico: estudioBiomecanico.trim(),
    notasEvolucion: notasEvolucion.trim(),
    resenaPaciente: resenaPaciente.trim(),
    recomendaciones: recomendaciones.trim(),
    referenciaMedica: referenciaMedica.trim(),
    enmiendaMotivo: enmiendaMotivo.trim(),
    procedimientos,
    podograma,
    pieDiabetico,
    glucosaCapilarInput: glucosaCapilarInput.trim(),
    presionArterial: presionArterial.trim(),
    dolorEva,
    lesionLargoInput: lesionLargoInput.trim(),
    lesionAnchoInput: lesionAnchoInput.trim(),
    lesionProfundidadInput: lesionProfundidadInput.trim(),
    customTreatments,
  });
  const [savedSnapshot, setSavedSnapshot] = useState<string>(() => currentDiagnosisSnapshot);

  const riskOverall = computeOverallProtectiveSensitivity(riskData);
  const riskHasInput =
    riskOverall.evaluatedCount > 0 || riskData.observaciones.trim().length > 0;

  const hasUnresolvedPostSave = postSaveFailures.length > 0;

  const isDirty =
    hasUnresolvedPostSave ||
    (step !== 'done' &&
      (currentDiagnosisSnapshot !== savedSnapshot ||
        (!savedRiskRecord && riskHasInput) ||
        (!signedConsentDoc && Boolean(patientSigUrl)) ||
        Boolean(stagedBeforePhoto) ||
        Boolean(stagedAfterPhoto) ||
        Boolean(pediBeforePhoto) ||
        Boolean(pediAfterPhoto) ||
        Object.entries(usedSupplies).some(
          ([id, q]) => q > 0 && !deductedSupplyIdsRef.current.has(Number(id))
        )));

  function requestClose() {
    if (saving || savingConsent || savingRisk || submittingCheckout) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
    } else {
      onCancel();
    }
  }

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  const confirmDiscardOpenRef = useRef(confirmDiscardOpen);
  confirmDiscardOpenRef.current = confirmDiscardOpen;

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmDiscardOpenRef.current) {
          setConfirmDiscardOpen(false);
        } else {
          requestCloseRef.current();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Electron Window-Close Guard (beforeunload): prevents losing half-written clinical notes on top-right ×
  useEffect(() => {
    if (!isDirty) return;
    function onBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  // Checkout totals (defaults montoPagadoInput to 0.00; when Loyalty 6+1 is active, ALL services are $0.00, inventory products stay normal)
  const hasServiceInCart = cart.some((l) => l.item_tipo === 'servicio');
  const effectiveCheckoutLinePrice = (line: CheckoutCartLine) =>
    useLoyaltyReward && isLoyaltyEligible && hasServiceInCart && line.item_tipo === 'servicio'
      ? 0
      : line.precio_unitario;
  const subtotal = round2(
    cart.reduce((sum, l) => sum + l.cantidad * effectiveCheckoutLinePrice(l), 0)
  );
  const rawDescuento = round2(parseMoneyInput(descuentoInput));
  const descuento = round2(Math.min(subtotal, rawDescuento));
  const total = round2(Math.max(0, subtotal - descuento));
  const availableSaldoAFavor = round2(Math.max(0, patient.saldo_a_favor ?? 0));
  const appliedSaldoAFavor =
    useSaldoAFavor && availableSaldoAFavor > 0 ? round2(Math.min(availableSaldoAFavor, total)) : 0;
  const netDue = round2(Math.max(0, total - appliedSaldoAFavor));
  const montoRecibido = round2(parseMoneyInput(montoPagadoInput));
  const montoPagado = round2(Math.min(netDue, montoRecibido));
  const cambio = round2(Math.max(0, montoRecibido - netDue));
  const saldoGenerado = round2(Math.max(0, netDue - montoPagado));

  // v1.6.17 #2: Normalize checkout signature strictly in integer centavos and keep
  // pendingUncertainCheckoutRef locked across transport/5xx errors so reformatting or editing
  // amounts after a dropped response NEVER creates a duplicate ticket.
  const normalizedCheckoutSignature = JSON.stringify({
    pid: patient.id,
    vid: savedVisit?.id ?? null,
    cart: cart.map((l) => [
      l.item_tipo,
      l.reference_id ?? null,
      l.descripcion,
      l.cantidad,
      Math.round(effectiveCheckoutLinePrice(l) * 100),
    ]),
    discCents: Math.round(descuento * 100),
    paidCents: Math.round(montoPagado * 100),
    method: metodoPago,
    loyalty: Boolean(isAdmin && useLoyaltyReward && isLoyaltyEligible && hasServiceInCart),
    credit: Boolean(useSaldoAFavor && availableSaldoAFavor > 0),
    mix:
      metodoPago === 'mixto' && montoPagado > 0
        ? [
            Math.round(round2(parseMoneyInput(mixEfectivo)) * 100),
            Math.round(round2(parseMoneyInput(mixTarjeta)) * 100),
            Math.round(round2(parseMoneyInput(mixTransferencia)) * 100),
          ]
        : [0, 0, 0],
  });

  const checkoutIdempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const pendingUncertainCheckoutRef = useRef<{
    key: string;
    normalizedSignature: string;
  } | null>(null);
  useEffect(() => {
    if (pendingUncertainCheckoutRef.current) return;
    checkoutIdempotencyKeyRef.current = generateIdempotencyKey();
  }, [normalizedCheckoutSignature]);

  useEffect(() => {
    if (metodoPago !== 'mixto') return;
    if (montoPagado <= 0) {
      setMixEfectivo('');
      setMixTarjeta('');
      setMixTransferencia('');
      return;
    }
    if (parseMoneyInput(mixTarjeta) === 0 && parseMoneyInput(mixTransferencia) === 0) {
      setMixEfectivo(montoPagado.toFixed(2));
    }
  }, [metodoPago, montoPagado, mixTarjeta, mixTransferencia]);

  async function handleSaveRiskStep() {
    setError(null);
    if (riskOverall.evaluatedCount === 0 && !riskData.observaciones.trim()) {
      setError(
        'Marca al menos un sitio en Monofilamento de 10 g, Diapasón de 128 Hz, otra modalidad o escribe una observación clínica.'
      );
      return;
    }
    setSavingRisk(true);
    try {
      const payload = {
        patient_id: patient.id,
        visit_id: savedVisit?.id ?? null,
        fecha,
        assessment: riskData,
        sensibilidad_conservada: riskOverall.conservada,
        observaciones: riskData.observaciones.trim(),
      };
      const saved = savedRiskRecord
        ? await apiClient.updateRiskAssessment(savedRiskRecord.id, payload)
        : await apiClient.createRiskAssessment(payload);
      setSavedRiskRecord(saved);
      onRiskAssessmentSaved?.(saved);
      setStep('consent');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo guardar la evaluación de Factor de Riesgo.'
      );
    } finally {
      setSavingRisk(false);
    }
  }

  function appendDictation(
    setter: React.Dispatch<React.SetStateAction<string>>,
    transcript: string
  ) {
    setter((prev) => {
      const trimmed = prev.trim();
      return trimmed ? `${trimmed} ${transcript}` : transcript;
    });
  }

  function toggleConsentProc(proc: string) {
    setConsentProcs((prev) =>
      prev.includes(proc) ? prev.filter((p) => p !== proc) : [...prev, proc]
    );
  }

  function handleSignerTypeChange(nextType: 'paciente' | 'responsable') {
    setFirmanteTipo(nextType);
    if (nextType === 'responsable') {
      setFirmanteNombre(patient.responsable_nombre || '');
      setFirmanteParentesco(patient.responsable_parentesco || '');
    } else {
      setFirmanteNombre(`${patient.nombres} ${patient.apellidos}`);
      setFirmanteParentesco('');
    }
  }

  async function handleSignConsentAndContinue(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (consentProcs.length === 0) {
      setError('Selecciona al menos un procedimiento a realizar en la carta de consentimiento.');
      return;
    }
    if (!firmanteNombre.trim()) {
      setError('Escribe el nombre completo del paciente o familiar responsable que firma.');
      return;
    }
    if (!patientSigUrl) {
      setError('Se requiere la firma del paciente (o responsable) antes de pasar al diagnóstico.');
      return;
    }

    setSavingConsent(true);
    try {
      const procedureSummary = consentProcs
        .map((p) =>
          p === 'OTRO (S)' && otroProcDetalle.trim() ? `OTRO: ${otroProcDetalle.trim()}` : p
        )
        .join(', ');

      const { document } = await apiClient.createSignedConsent(patient.id, {
        fecha_documento: consentFecha,
        fecha_inicio: consentFecha,
        enfermedad: consentEnfermedad.trim() || undefined,
        procedimientos_seleccionados: consentProcs,
        otro_procedimiento_detalle: otroProcDetalle.trim() || undefined,
        procedimiento: procedureSummary,
        riesgos_explicados: consentRiesgos.trim(),
        autoriza_fotos: autorizaFotos,
        autoriza_publicidad: autorizaFotos && autorizaPublicidad,
        firmante_tipo: firmanteTipo,
        firmante_nombre: firmanteNombre.trim(),
        firmante_parentesco: firmanteTipo === 'responsable' ? firmanteParentesco.trim() : undefined,
        profesional_nombre: 'Dinorah Salas Blancarte',
        signatureDataUrl: patientSigUrl,
        professionalSignatureDataUrl: profSigUrl ?? undefined,
      });

      setSignedConsentDoc(document);
      onConsentSigned?.(document);
      if (consentEnfermedad.trim() && !motivoConsulta.trim()) {
        setMotivoConsulta(consentEnfermedad.trim());
      }
      setStep('diagnosis');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo guardar la carta de consentimiento.'
      );
    } finally {
      setSavingConsent(false);
    }
  }

  function toggleServiceProcedure(svc: ServiceCatalogItem) {
    const isCurrentlySelected =
      selectedServiceIds.includes(svc.id) ||
      procedimientos.some((p) => normText(p) === normText(svc.nombre));

    if (isCurrentlySelected) {
      setSelectedServiceIds((prev) => prev.filter((id) => id !== svc.id));
      setProcedimientos((prev) => prev.filter((p) => normText(p) !== normText(svc.nombre)));
    } else {
      setSelectedServiceIds((prev) => (prev.includes(svc.id) ? prev : [...prev, svc.id]));
      setProcedimientos((prev) =>
        prev.some((p) => normText(p) === normText(svc.nombre)) ? prev : [...prev, svc.nombre]
      );
    }
  }

  function toggleProcedure(proc: string) {
    setProcedimientos((prev) =>
      prev.includes(proc) ? prev.filter((p) => p !== proc) : [...prev, proc]
    );
  }

  function handleConfirmOtroTreatment(e: React.FormEvent) {
    e.preventDefault();
    setOtroError(null);
    const cleanedName = otroNameInput.trim();
    const parsedPrice = parseMoneyInput(otroPriceInput);
    if (!cleanedName) {
      setOtroError('Escribe el nombre del tratamiento.');
      return;
    }
    if (!otroPriceInput.trim() || !Number.isFinite(parsedPrice) || parsedPrice < 0) {
      setOtroError('Escribe un precio válido mayor o igual a $0.00.');
      return;
    }
    const label = `Otro: ${cleanedName}`;
    const entry = {
      id: `otro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      nombre: cleanedName,
      precio: round2(parsedPrice),
    };
    setCustomTreatments((prev) => [...prev, entry]);
    setProcedimientos((prev) =>
      prev.some((p) => p.toLowerCase() === label.toLowerCase()) ? prev : [...prev, label]
    );
    setOtroNameInput('');
    setOtroPriceInput('');
    setOtroModalOpen(false);
  }

  function removeCustomTreatment(entryId: string, nombre: string) {
    const label = `Otro: ${nombre}`;
    setCustomTreatments((prev) => prev.filter((c) => c.id !== entryId));
    setProcedimientos((prev) => prev.filter((p) => p.toLowerCase() !== label.toLowerCase()));
  }

  async function handleLoadPreviousPodograma() {
    setLoadingPrevPodo(true);
    setPodoNotice(null);
    setError(null);
    try {
      let source: PodogramaData | null = null;
      let sourceLabel = '';
      if (previousPodograma && (previousPodograma.markers.length > 0 || previousPodograma.observaciones?.trim())) {
        source = previousPodograma;
        sourceLabel = 'la consulta anterior';
      } else {
        const draft = await apiClient.getPodogramaDraft(patient.id);
        if (draft && (draft.podograma.markers.length > 0 || draft.podograma.observaciones?.trim())) {
          source = draft.podograma;
          sourceLabel = 'el Mapa Podal guardado del expediente';
        }
      }

      if (!source) {
        setPodoNotice('Este paciente aún no tiene un Mapa Podal anterior con marcas registradas.');
        return;
      }

      setPodograma({
        markers: source.markers.map((m) => ({
          ...m,
          id: `${m.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          lesion_id: m.lesion_id || m.id,
        })),
        observaciones: source.observaciones ?? '',
      });
      setPodoNotice(
        `Se cargaron ${source.markers.length} marca(s) desde ${sourceLabel}. Actualiza solo lo que cambió.`
      );
    } catch {
      setPodoNotice('No se pudo cargar el Mapa Podal anterior.');
    } finally {
      setLoadingPrevPodo(false);
    }
  }

  function adjustSupplyQty(itemId: number, delta: number, maxStock: number) {
    delete supplyOpIdsRef.current[itemId];
    deductedSupplyIdsRef.current.delete(itemId);
    setUsedSupplies((prev) => {
      const curr = prev[itemId] || 0;
      const next = Math.max(0, Math.min(maxStock, curr + delta));
      const copy = { ...prev };
      if (next === 0) delete copy[itemId];
      else copy[itemId] = next;
      return copy;
    });
  }

  function prefillCartFromProcedures() {
    const activeSvcs = servicesCatalog.filter((s) => s.activo === 1);
    const byId = new Map<number, ServiceCatalogItem>();
    for (const id of selectedServiceIds) {
      const found = activeSvcs.find((s) => s.id === id);
      if (found) byId.set(found.id, found);
    }
    for (const svc of matchProceduresToServices(procedimientos, activeSvcs)) {
      byId.set(svc.id, svc);
    }
    const matched = Array.from(byId.values());
    const lines: CheckoutCartLine[] = matched.map((svc) => {
      const isVipApplied =
        patient.es_vip === 1 &&
        ((svc.precio_vip !== null && svc.precio_vip !== undefined) ||
          (patient.precio_congelado_vip !== null && patient.precio_congelado_vip >= 0));
      return {
        key: `svc-${svc.id}`,
        item_tipo: 'servicio',
        reference_id: svc.id,
        descripcion: isVipApplied ? `${svc.nombre} (Tarifa VIP)` : svc.nombre,
        cantidad: 1,
        precio_unitario: getEffectiveServicePrice(svc, patient),
      };
    });
    const customLines: CheckoutCartLine[] = customTreatments.map((ct) => ({
      key: `custom-${ct.id}`,
      item_tipo: 'servicio',
      reference_id: null,
      descripcion: `Otro: ${ct.nombre}`,
      cantidad: 1,
      precio_unitario: ct.precio,
    }));
    setCart([...lines, ...customLines]);
  }

  function stagePhotoForSlot(slot: PhotoSlotKey, dataUrl: string, filename: string) {
    const entry: StagedPhotoEntry = {
      dataUrl,
      filename,
      nota: slot.startsWith('pedi_') ? 'Pedigrafía' : '',
      operationId: generateIdempotencyKey(),
    };
    delete uploadedSlotIdsRef.current[slot];
    delete stagedSlotCacheRef.current[slot];
    if (slot === 'antes' || slot === 'despues') {
      comparisonSavedRef.current = false;
      clinicalCompOpIdRef.current = generateIdempotencyKey();
    } else {
      pediComparisonSavedRef.current = false;
      pediCompOpIdRef.current = generateIdempotencyKey();
    }
    if (slot === 'antes') setStagedBeforePhoto(entry);
    else if (slot === 'despues') setStagedAfterPhoto(entry);
    else if (slot === 'pedi_antes') setPediBeforePhoto(entry);
    else setPediAfterPhoto(entry);
  }

  async function handlePickStagedPhoto(slot: PhotoSlotKey, file: File | undefined) {
    if (!file) return;
    if (photoConsentDeclined) {
      setError(
        'El paciente no autorizó fotografías clínicas en el consentimiento vigente. Firma un nuevo consentimiento con permiso fotográfico para adjuntar imágenes.'
      );
      return;
    }
    setError(null);
    try {
      const dataUrl = await readImageFileAsDataUrl(file);
      stagePhotoForSlot(slot, dataUrl, file.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la fotografía.');
    }
  }

  async function runPostSaveTasks(visitId: number): Promise<PostSaveFailure[]> {
    const failures: PostSaveFailure[] = [];
    const nextPhotos = [...visitPhotosLive];
    const nextComps = [...visitComparisonsLive];
    let photosChanged = false;
    let compsChanged = false;

    // 1. Link Factor de Riesgo assessment to this visit
    if (savedRiskRecord && !savedRiskRecord.visit_id && !riskLinkedRef.current) {
      try {
        const linked = await apiClient.updateRiskAssessment(savedRiskRecord.id, {
          visit_id: visitId,
        });
        riskLinkedRef.current = true;
        setSavedRiskRecord(linked);
      } catch (err) {
        failures.push({
          key: 'risk_link',
          kind: 'risk_link',
          label: 'Vincular evaluación de Factor de Riesgo',
          error: err instanceof Error ? err.message : 'No se pudo vincular la evaluación.',
        });
      }
    }

    // 2. Deduct selected clinical supplies independently (never re-deduct already succeeded items)
    for (const [idStr, qty] of Object.entries(usedSupplies)) {
      const supplyId = Number(idStr);
      if (qty <= 0 || deductedSupplyIdsRef.current.has(supplyId)) continue;
      const itemLabel =
        clinicalSupplies.find((s) => s.id === supplyId)?.nombre ?? `Insumo #${supplyId}`;
      try {
        const supplyOpId =
          supplyOpIdsRef.current[supplyId] ??
          (supplyOpIdsRef.current[supplyId] = generateIdempotencyKey());
        await apiClient.adjustInventoryStock(supplyId, {
          tipo_movimiento: 'salida',
          cantidad: qty,
          motivo: `Insumo utilizado en consulta #${visitId} (${patient.apellidos}, ${patient.nombres})`,
          operation_id: supplyOpId,
        });
        deductedSupplyIdsRef.current.add(supplyId);
      } catch (err) {
        failures.push({
          key: `supply-${supplyId}`,
          kind: 'supply',
          label: `Descontar insumo "${itemLabel}" (${qty})`,
          error: err instanceof Error ? err.message : 'No se pudo descontar del inventario.',
          supplyId,
          supplyQty: qty,
        });
      }
    }

    // 3. Upload each staged photo slot independently (clear each slot immediately upon success)
    const slotDefs: Array<{
      slot: PhotoSlotKey;
      entry: StagedPhotoEntry | null;
      momento: 'antes' | 'despues';
      label: string;
      defaultNota?: string;
      clear: () => void;
    }> = [
      {
        slot: 'antes',
        entry: stagedBeforePhoto ?? stagedSlotCacheRef.current.antes ?? null,
        momento: 'antes',
        label: 'Foto clínica (Antes)',
        clear: () => setStagedBeforePhoto(null),
      },
      {
        slot: 'despues',
        entry: stagedAfterPhoto ?? stagedSlotCacheRef.current.despues ?? null,
        momento: 'despues',
        label: 'Foto clínica (Después)',
        clear: () => setStagedAfterPhoto(null),
      },
      {
        slot: 'pedi_antes',
        entry: pediBeforePhoto ?? stagedSlotCacheRef.current.pedi_antes ?? null,
        momento: 'antes',
        label: 'Foto de Pedigrafía (Antes)',
        defaultNota: 'Pedigrafía (Antes)',
        clear: () => setPediBeforePhoto(null),
      },
      {
        slot: 'pedi_despues',
        entry: pediAfterPhoto ?? stagedSlotCacheRef.current.pedi_despues ?? null,
        momento: 'despues',
        label: 'Foto de Pedigrafía (Después)',
        defaultNota: 'Pedigrafía (Después)',
        clear: () => setPediAfterPhoto(null),
      },
    ];

    for (const def of slotDefs) {
      if (!def.entry) continue;
      stagedSlotCacheRef.current[def.slot] = def.entry;
      if (uploadedSlotIdsRef.current[def.slot]) {
        def.clear();
        continue;
      }
      try {
        const created = await apiClient.uploadVisitPhoto(visitId, {
          momento: def.momento,
          dataUrl: def.entry.dataUrl,
          nota: def.defaultNota ?? (def.entry.nota.trim() || undefined),
          operation_id: def.entry.operationId,
        });
        uploadedSlotIdsRef.current[def.slot] = created.id;
        nextPhotos.push(created);
        photosChanged = true;
        def.clear();
      } catch (err) {
        failures.push({
          key: `photo-${def.slot}`,
          kind: 'photo',
          slot: def.slot,
          label: def.label,
          error: err instanceof Error ? err.message : 'No se pudo subir la fotografía.',
        });
      }
    }

    // 4. Clinical Before vs. After comparison PNG (only if both photos succeeded)
    const beforeCached = stagedSlotCacheRef.current.antes;
    const afterCached = stagedSlotCacheRef.current.despues;
    if (saveComparisonOnSubmit && beforeCached && afterCached && !comparisonSavedRef.current) {
      const beforeId = uploadedSlotIdsRef.current.antes;
      const afterId = uploadedSlotIdsRef.current.despues;
      if (beforeId && afterId) {
        try {
          const compDataUrl = await buildInlineBeforeAfterPng({
            beforeUrl: beforeCached.dataUrl,
            afterUrl: afterCached.dataUrl,
            title: comparisonTitle.trim() || 'Comparativa Antes vs. Después',
            note: comparisonNote.trim() || undefined,
          });
          const comp = await apiClient.savePhotoComparison(visitId, {
            before_photo_id: beforeId,
            after_photo_id: afterId,
            titulo: comparisonTitle.trim() || 'Comparativa Antes vs. Después',
            nota: comparisonNote.trim() || undefined,
            dataUrl: compDataUrl,
            operation_id: clinicalCompOpIdRef.current,
          });
          comparisonSavedRef.current = true;
          nextComps.unshift(comp);
          compsChanged = true;
        } catch (err) {
          failures.push({
            key: 'comparison',
            kind: 'comparison',
            label: 'Comparativa Antes vs. Después (PNG)',
            error: err instanceof Error ? err.message : 'No se pudo guardar la comparativa.',
          });
        }
      }
    }

    // 5. Pedigrafía Before vs. After comparison PNG (only if both photos succeeded)
    const pediBeforeCached = stagedSlotCacheRef.current.pedi_antes;
    const pediAfterCached = stagedSlotCacheRef.current.pedi_despues;
    if (
      savePediCompOnSubmit &&
      pediBeforeCached &&
      pediAfterCached &&
      !pediComparisonSavedRef.current
    ) {
      const pediBeforeId = uploadedSlotIdsRef.current.pedi_antes;
      const pediAfterId = uploadedSlotIdsRef.current.pedi_despues;
      if (pediBeforeId && pediAfterId) {
        try {
          const pediCompDataUrl = await buildInlineBeforeAfterPng({
            beforeUrl: pediBeforeCached.dataUrl,
            afterUrl: pediAfterCached.dataUrl,
            title: 'Pedigrafía: Antes vs. Después',
            note: pedigrafia.trim()
              ? pedigrafia.trim().slice(0, 100)
              : 'Comparativa de huella plantar',
          });
          const pediComp = await apiClient.savePhotoComparison(visitId, {
            before_photo_id: pediBeforeId,
            after_photo_id: pediAfterId,
            titulo: 'Pedigrafía: Antes vs. Después',
            nota: pedigrafia.trim() || undefined,
            dataUrl: pediCompDataUrl,
            operation_id: pediCompOpIdRef.current,
          });
          pediComparisonSavedRef.current = true;
          nextComps.unshift(pediComp);
          compsChanged = true;
        } catch (err) {
          failures.push({
            key: 'pedi_comparison',
            kind: 'pedi_comparison',
            label: 'Comparativa de Pedigrafía (PNG)',
            error:
              err instanceof Error
                ? err.message
                : 'No se pudo guardar la comparativa de pedigrafía.',
          });
        }
      }
    }

    if (photosChanged) setVisitPhotosLive(nextPhotos);
    if (compsChanged) setVisitComparisonsLive(nextComps);
    setPostSaveFailures(failures);
    return failures;
  }

  async function handleRetryPostSaveFailures() {
    if (!savedVisit || retryingPostSave) return;
    setRetryingPostSave(true);
    setError(null);
    try {
      const remaining = await runPostSaveTasks(savedVisit.id);
      if (remaining.length === 0) {
        toast.success('Todos los elementos pendientes se guardaron correctamente.');
      } else {
        toast.warning(
          `Aún quedan ${remaining.length} elemento(s) pendiente(s) por guardar. Revisa el detalle.`
        );
      }
    } finally {
      setRetryingPostSave(false);
    }
  }

  async function saveVisitCore(goToCheckout: boolean) {
    setError(null);

    if (
      !motivoConsulta.trim() &&
      !diagnostico.trim() &&
      !pedigrafia.trim() &&
      !estudioBiomecanico.trim() &&
      procedimientos.length === 0 &&
      podograma.markers.length === 0 &&
      !notasEvolucion.trim() &&
      !hasDiabeticFootData(pieDiabetico)
    ) {
      setError(
        'Agrega al menos motivo de consulta, diagnóstico, pedigrafía, estudio biomecánico, procedimiento, una marca en el podograma o nota de evolución.'
      );
      return;
    }

    if (requiresAmendmentReason && enmiendaMotivo.trim().length < 3) {
      setError(
        'Por cumplimiento NOM-004, indica el motivo de enmienda (mínimo 3 caracteres) para guardar cambios en una consulta firmada o histórica.'
      );
      return;
    }

    const iwgdfCheck = evaluateDiabeticFootIwgdf(pieDiabetico, podograma);
    if (
      isAdmin &&
      iwgdfCheck.urgentIschemia &&
      referenciaMedica.trim().length < 3 &&
      (pieDiabetico.disposicion_clinica ?? '').trim().length < 3
    ) {
      setError(
        'Alerta clínica urgente (úlcera + pulsos alterados): documenta la Disposición Clínica o la Referencia Médica antes de firmar la consulta.'
      );
      return;
    }

    setSaving(true);
    try {
      const parsedGlucosa =
        glucosaCapilarInput.trim() !== '' && Number.isFinite(Number(glucosaCapilarInput))
          ? Number(glucosaCapilarInput)
          : null;
      const parsedLargo =
        lesionLargoInput.trim() !== '' && Number.isFinite(Number(lesionLargoInput))
          ? Number(lesionLargoInput)
          : null;
      const parsedAncho =
        lesionAnchoInput.trim() !== '' && Number.isFinite(Number(lesionAnchoInput))
          ? Number(lesionAnchoInput)
          : null;
      const parsedProf =
        lesionProfundidadInput.trim() !== '' && Number.isFinite(Number(lesionProfundidadInput))
          ? Number(lesionProfundidadInput)
          : null;

      const hasPendingPostSave = Boolean(
        (savedRiskRecord && !savedRiskRecord.visit_id && !riskLinkedRef.current) ||
          Object.entries(usedSupplies).some(
            ([id, q]) => q > 0 && !deductedSupplyIdsRef.current.has(Number(id))
          ) ||
          stagedBeforePhoto ||
          stagedAfterPhoto ||
          pediBeforePhoto ||
          pediAfterPhoto ||
          postSaveFailures.length > 0
      );
      const shouldKeepOpen = goToCheckout || hasPendingPostSave;

      const result = await onSubmit(
        {
          fecha,
          motivo_consulta: motivoConsulta.trim(),
          diagnostico: diagnostico.trim(),
          pedigrafia: pedigrafia.trim(),
          estudio_biomecanico: estudioBiomecanico.trim(),
          pie_diabetico: hasDiabeticFootData(pieDiabetico) ? pieDiabetico : null,
          procedimientos,
          podograma,
          notas_evolucion: notasEvolucion.trim(),
          resena_paciente: resenaPaciente.trim(),
          recomendaciones: recomendaciones.trim(),
          referencia_medica: referenciaMedica.trim(),
          glucosa_capilar: parsedGlucosa,
          presion_arterial: presionArterial.trim(),
          dolor_eva: dolorEva,
          lesion_largo_cm: parsedLargo,
          lesion_ancho_cm: parsedAncho,
          lesion_profundidad_cm: parsedProf,
          ...(!isEditing && !savedVisit
            ? {
                idempotency_key: visitCreateIdempotencyKeyRef.current,
                consent_document_id: signedConsentDoc?.id ?? null,
              }
            : {}),
          ...(requiresAmendmentReason ? { enmienda_motivo: enmiendaMotivo.trim() } : {}),
        },
        shouldKeepOpen,
        savedVisit?.id
      );

      let failures: PostSaveFailure[] = [];
      if (result) {
        setSavedVisit(result);
        setSavedSnapshot(currentDiagnosisSnapshot);
        failures = await runPostSaveTasks(result.id);
      }

      if (failures.length > 0) {
        toast.warning(
          `Consulta guardada, pero ${failures.length} elemento(s) pendiente(s) fallaron. Reinténtalos sin duplicar la consulta.`
        );
        if (goToCheckout) {
          prefillCartFromProcedures();
          setStep('checkout');
        }
      } else if (goToCheckout) {
        prefillCartFromProcedures();
        setStep('checkout');
      } else if (shouldKeepOpen) {
        // Post-save tasks all succeeded on a "Guardar consulta" flow: close modal cleanly
        onCancel();
      }
    } catch (err) {
      // v1.6.17 #3: If the visit was already committed before a lost response and the clinician
      // modified diagnosis/notes before retrying, recover the existing visit WITHOUT overwriting
      // the clinician's edited inputs and activate NOM-004 amendment mode right in Step 3.
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        err.data?.idempotency_conflict === true &&
        err.data?.existing_visit
      ) {
        const recovered = err.data.existing_visit as Visit;
        setSavedVisit(recovered);
        onExistingVisitRecovered?.(recovered);
        setSavedSnapshot(buildDiagnosisSnapshotFromVisit(recovered));
        setStep('diagnosis');
        setError(err.message);
        toast.warning(err.message);
        return;
      }
      setError(err instanceof Error ? err.message : 'No se pudo guardar la consulta clínica.');
    } finally {
      setSaving(false);
    }
  }

  function addServiceToCart(svc: ServiceCatalogItem) {
    const isVipApplied =
      patient.es_vip === 1 &&
      ((svc.precio_vip !== null && svc.precio_vip !== undefined) ||
        (patient.precio_congelado_vip !== null && patient.precio_congelado_vip >= 0));
    const unitPrice = getEffectiveServicePrice(svc, patient);
    const key = `svc-${svc.id}`;
    setCart((prev) => {
      const existing = prev.find((l) => l.key === key);
      if (existing) {
        return prev.map((l) => (l.key === key ? { ...l, cantidad: l.cantidad + 1 } : l));
      }
      return [
        ...prev,
        {
          key,
          item_tipo: 'servicio',
          reference_id: svc.id,
          descripcion: isVipApplied ? `${svc.nombre} (Tarifa VIP)` : svc.nombre,
          cantidad: 1,
          precio_unitario: unitPrice,
        },
      ];
    });
  }

  function addProductToCart(prod: InventoryItem) {
    if (prod.stock_actual <= 0) return;
    const key = `prod-${prod.id}`;
    setCart((prev) => {
      const existing = prev.find((l) => l.key === key);
      if (existing) {
        if (existing.cantidad >= prod.stock_actual) return prev;
        return prev.map((l) => (l.key === key ? { ...l, cantidad: l.cantidad + 1 } : l));
      }
      return [
        ...prev,
        {
          key,
          item_tipo: 'producto',
          reference_id: prod.id,
          descripcion: prod.nombre,
          cantidad: 1,
          precio_unitario: prod.precio_venta,
          maxStock: prod.stock_actual,
        },
      ];
    });
  }

  function updateCartQty(key: string, delta: number) {
    setCart((prev) =>
      prev
        .map((line) => {
          if (line.key !== key) return line;
          const nextQty = line.cantidad + delta;
          if (line.maxStock !== undefined && nextQty > line.maxStock) return line;
          return { ...line, cantidad: nextQty };
        })
        .filter((l) => l.cantidad > 0)
    );
  }

  async function handleEmitIntegratedTicket() {
    setError(null);
    if (cart.length === 0) {
      setError('Agrega al menos un servicio o producto al cobro (o presiona "Omitir cobro por ahora").');
      return;
    }

    const mixEf = metodoPago === 'mixto' && montoPagado > 0 ? round2(parseMoneyInput(mixEfectivo)) : 0;
    const mixTj = metodoPago === 'mixto' && montoPagado > 0 ? round2(parseMoneyInput(mixTarjeta)) : 0;
    const mixTr =
      metodoPago === 'mixto' && montoPagado > 0 ? round2(parseMoneyInput(mixTransferencia)) : 0;
    if (metodoPago === 'mixto' && montoPagado > 0) {
      const sumMix = round2(mixEf + mixTj + mixTr);
      if (Math.round(sumMix * 100) !== Math.round(montoPagado * 100)) {
        setError(
          `En pago mixto, la suma asignada (${formatMxn(sumMix)}) debe coincidir exactamente al centavo con el monto pagado (${formatMxn(montoPagado)}).`
        );
        return;
      }
    }

    setSubmittingCheckout(true);
    try {
      // v1.6.17 #2: If a previous submission failed with an uncertain transport/5xx error,
      // check read-only whether the server already committed that key before sending a new POST.
      if (pendingUncertainCheckoutRef.current) {
        const pending = pendingUncertainCheckoutRef.current;
        const recovered = await apiClient.getTicketByIdempotencyKey(pending.key);
        if (recovered) {
          pendingUncertainCheckoutRef.current = null;
          checkoutIdempotencyKeyRef.current = generateIdempotencyKey();
          if (pending.normalizedSignature !== normalizedCheckoutSignature) {
            toast.warning(
              `Se recuperó el comprobante existente (${recovered.ticket.folio}) registrado antes de la interrupción para evitar doble cobro.`
            );
          } else {
            toast.info(`Comprobante ${recovered.ticket.folio} recuperado correctamente.`);
          }
          setEmittedTicket(recovered.ticket);
          onTicketCreated?.(recovered.ticket, recovered.patient);
          setStep('done');
          return;
        }
        // Confirmed 404 (never committed): clear lock & rotate only if normalized payload genuinely changed
        pendingUncertainCheckoutRef.current = null;
        if (pending.normalizedSignature !== normalizedCheckoutSignature) {
          checkoutIdempotencyKeyRef.current = generateIdempotencyKey();
        }
      }

      pendingUncertainCheckoutRef.current = {
        key: checkoutIdempotencyKeyRef.current,
        normalizedSignature: normalizedCheckoutSignature,
      };

      const { ticket, patient: updatedPatient, pdf_warning } = await apiClient.createTicket({
        patient_id: patient.id,
        visit_id: savedVisit?.id ?? null,
        fecha: getLocalTodayIso(),
        items: cart.map((l) => ({
          item_tipo: l.item_tipo,
          reference_id: l.reference_id,
          descripcion: l.descripcion,
          cantidad: l.cantidad,
          precio_unitario: effectiveCheckoutLinePrice(l),
        })),
        descuento,
        uso_recompensa_lealtad: isAdmin && useLoyaltyReward && isLoyaltyEligible && hasServiceInCart,
        usar_saldo_a_favor: useSaldoAFavor && availableSaldoAFavor > 0,
        monto_pagado: montoPagado,
        metodo_pago: metodoPago,
        desglose_pago:
          metodoPago === 'mixto'
            ? { efectivo: mixEf, tarjeta: mixTj, transferencia: mixTr }
            : undefined,
        idempotency_key: checkoutIdempotencyKeyRef.current,
      });

      pendingUncertainCheckoutRef.current = null;
      checkoutIdempotencyKeyRef.current = generateIdempotencyKey();
      if (pdf_warning) {
        toast.info('Cobro guardado. El comprobante PDF se regenerará al abrirlo.');
      }
      setEmittedTicket(ticket);
      onTicketCreated?.(ticket, updatedPatient);
      setStep('done');
    } catch (err) {
      if (err instanceof ApiError && [400, 403, 404, 409].includes(err.status)) {
        pendingUncertainCheckoutRef.current = null;
      }
      setError(err instanceof Error ? err.message : 'No se pudo registrar el cobro.');
    } finally {
      setSubmittingCheckout(false);
    }
  }

  async function handleBookQuickNextAppointment(targetDateIso: string) {
    setBookingNextAppt(true);
    setError(null);
    const timeStr = nextApptTime || '10:00';
    try {
      await apiClient.createAppointment({
        patient_id: patient.id,
        fecha_hora: `${targetDateIso} ${timeStr}`,
        origen: 'presencial',
        estado: 'programada',
        motivo: 'Control y seguimiento podológico',
        notas: savedVisit ? `Seguimiento de consulta del ${savedVisit.fecha}` : '',
      });
      setBookedNextApptInfo({ fecha: targetDateIso, hora: timeStr });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo agendar la próxima cita.');
    } finally {
      setBookingNextAppt(false);
    }
  }

  async function savePdfBlob(blob: Blob, filename: string, label: string): Promise<boolean> {
    const result = await saveDownloadedBlob(blob, filename, {
      filterName: 'Documento PDF',
      extensions: ['pdf'],
    });
    if (result.status === 'saved') {
      toast.success(`${label} guardado correctamente.`);
    } else if (result.status === 'handed_to_browser') {
      toast.info(`${label} listo — elige dónde guardar el archivo.`);
    }
    return result.status !== 'canceled';
  }

  async function handleSendClosingWhatsAppBundle() {
    setSendingBundle(true);
    setError(null);
    try {
      let savedAnyPdf = false;
      if (savedVisit) {
        const summaryBlob = await apiClient.fetchVisitSummaryPdfBlob(savedVisit.id);
        const okSummary = await savePdfBlob(
          summaryBlob,
          `Recomendaciones-${savedVisit.fecha}-${patient.apellidos.replace(/\s+/g, '_')}.pdf`,
          'Hoja de Recomendaciones (PDF)'
        );
        if (!okSummary) {
          toast.info(
            'Envío por WhatsApp cancelado: guarda los PDFs primero para poder adjuntarlos.'
          );
          return;
        }
        savedAnyPdf = true;
      }
      if (emittedTicket) {
        const ticketBlob = await apiClient.fetchTicketPdfBlob(emittedTicket.id);
        const okTicket = await savePdfBlob(
          ticketBlob,
          `${emittedTicket.folio}.pdf`,
          `Comprobante ${emittedTicket.folio}`
        );
        if (!okTicket) {
          toast.info(
            'Envío por WhatsApp cancelado: guarda los PDFs primero para poder adjuntarlos.'
          );
          return;
        }
        savedAnyPdf = true;
      }

      const parts: string[] = [
        `Hola ${patient.nombres}, gracias por tu visita hoy en Cuidando Tus Pies (Podología Clínica).`,
      ];
      if (procedimientos.length > 0) {
        parts.push(`Procedimientos realizados: ${procedimientos.join(', ')}.`);
      }
      if (recomendaciones.trim()) {
        parts.push(`Recomendaciones para casa: ${recomendaciones.trim()}.`);
      }
      if (emittedTicket) {
        parts.push(
          `Comprobante ${emittedTicket.folio}: Total ${formatMxn(emittedTicket.total)}, pagado ${formatMxn(
            emittedTicket.monto_pagado
          )}.`
        );
      }
      if (bookedNextApptInfo) {
        parts.push(
          `Tu próxima cita quedó agendada para el ${bookedNextApptInfo.fecha} a las ${bookedNextApptInfo.hora}.`
        );
      }
      parts.push('Adjunto encontrarás tus documentos en PDF.');
      openWhatsAppChat(patient.telefono, parts.join(' '));
      if (savedAnyPdf) {
        toast.info(
          'Recuerda adjuntar manualmente los archivos PDF guardados en el chat de WhatsApp.'
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudieron preparar los PDFs para WhatsApp.'
      );
    } finally {
      setSendingBundle(false);
    }
  }

  const hasSafetyFlag =
    patient.tiene_diabetes === 1 ||
    patient.tiene_leucemia === 1 ||
    patient.toma_anticoagulantes === 1 ||
    patient.fuera_de_competencia === 1 ||
    Boolean(patient.alergias_medicamentos);

  const numericGlucose =
    glucosaCapilarInput.trim() !== '' && Number.isFinite(Number(glucosaCapilarInput))
      ? Number(glucosaCapilarInput)
      : null;
  const glucoseEval = evaluateGlucose(numericGlucose);
  const bpEval = evaluateBloodPressure(presionArterial);
  const hasUlcerMarker = podograma.markers.some((m) => m.type === 'ulcera');

  const selectedSuppliesCount = Object.values(usedSupplies).reduce((a, b) => a + b, 0);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div className="relative flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
              {step === 'consent' ? (
                <FileSignature className="h-5 w-5" />
              ) : step === 'checkout' ? (
                <CreditCard className="h-5 w-5" />
              ) : step === 'done' ? (
                <CheckCircle2 className="h-5 w-5" />
              ) : (
                <Stethoscope className="h-5 w-5" />
              )}
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">
                {isEditing && step === 'diagnosis'
                  ? 'Editar consulta clínica'
                  : step === 'risk'
                    ? 'Paso 1: Factor de Riesgo'
                    : step === 'consent'
                      ? 'Paso 2: Carta de consentimiento informado'
                      : step === 'diagnosis'
                        ? 'Paso 3: Diagnóstico y Mapa Podal'
                        : step === 'checkout'
                          ? 'Paso 4: Cobro'
                          : 'Cierre de consulta · Próxima cita y WhatsApp'}
              </h2>
              <p className="text-xs font-medium text-slate-500">
                Paciente: {patient.apellidos}, {patient.nombres} (Expediente #{patient.id})
                {patient.es_vip === 1 ? ' · ★ VIP' : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={requestClose}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 4-Step Flow Progress Bar (Factor de Riesgo -> Consentimiento -> Diagnóstico -> Cobro) */}
        {!isEditing && (
          <div className="grid shrink-0 grid-cols-2 gap-2 border-b border-slate-200 bg-slate-50 px-6 py-2.5 sm:grid-cols-4">
            <button
              type="button"
              disabled={step === 'checkout' || step === 'done'}
              onClick={() => {
                setError(null);
                setStep('risk');
              }}
              className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-extrabold transition disabled:opacity-75 ${
                step === 'risk'
                  ? 'bg-teal-700 text-white shadow-sm'
                  : savedRiskRecord || (liveRiskStatus && !liveRiskStatus.dueForAssessment)
                    ? 'border border-emerald-200 bg-emerald-50 text-emerald-900'
                    : skippedRiskStep
                      ? 'border border-amber-200 bg-amber-50 text-amber-900'
                      : 'border border-teal-300 bg-white text-teal-800 hover:bg-teal-50'
              }`}
              title={
                liveRiskStatus?.dueReason === 'first_time'
                  ? 'Primera evaluación de Factor de Riesgo requerida'
                  : liveRiskStatus?.dueReason === 'semiannual_due'
                    ? 'Revisión semestral (cada 6 meses) pendiente'
                    : 'Factor de Riesgo vigente (toca para realizar una nueva evaluación)'
              }
            >
              {savedRiskRecord || (liveRiskStatus && !liveRiskStatus.dueForAssessment) ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Activity className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">1. Factor de Riesgo</span>
            </button>

            <button
              type="button"
              disabled={step === 'checkout' || step === 'done'}
              onClick={() => {
                setError(null);
                setStep('consent');
              }}
              className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-extrabold transition disabled:opacity-75 ${
                step === 'consent'
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : signedConsentDoc
                    ? 'border border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              {signedConsentDoc ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <FileSignature className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">2. Consentimiento</span>
            </button>

            <button
              type="button"
              disabled={!signedConsentDoc || step === 'done' || (!isEditing && Boolean(savedVisit))}
              title={
                !isEditing && savedVisit
                  ? 'Consulta ya guardada. Para hacer correcciones usa Editar / Enmendar desde el expediente'
                  : undefined
              }
              onClick={() => {
                if (signedConsentDoc && step !== 'done' && (isEditing || !savedVisit)) {
                  setError(null);
                  setStep('diagnosis');
                }
              }}
              className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-extrabold transition disabled:cursor-not-allowed disabled:opacity-60 ${
                step === 'diagnosis'
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : savedVisit
                    ? 'border border-emerald-200 bg-emerald-50 text-emerald-900'
                    : signedConsentDoc
                      ? 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                      : 'border border-slate-200 bg-slate-100 text-slate-400'
              }`}
            >
              {savedVisit ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : signedConsentDoc ? (
                <Stethoscope className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Lock className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">3. Diagnóstico</span>
            </button>

            <div
              className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-extrabold ${
                step === 'checkout' || step === 'done'
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : 'border border-slate-200 bg-slate-100 text-slate-400'
              }`}
            >
              {step === 'done' ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <CreditCard className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">4. Cobro y cita</span>
            </div>
          </div>
        )}

        {/* STEP 1: FACTOR DE RIESGO (First timers & every 6 months prior to consentimiento) */}
        {step === 'risk' && !isEditing && (
          <>
            <div key="step-risk" className="animate-step-enter flex-1 space-y-5 overflow-y-auto p-6">
              {error && (
                <div
                  role="alert"
                  className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
                >
                  {error}
                </div>
              )}

              <FactorDeRiesgoEditor
                value={riskData}
                onChange={setRiskData}
                dueBadge={
                  liveRiskStatus?.dueReason === 'first_time'
                    ? 'Requerido: Primera vez'
                    : liveRiskStatus?.dueReason === 'semiannual_due'
                      ? `Revisión semestral (hace ${Math.floor((liveRiskStatus.daysSinceLast ?? 180) / 30)} meses)`
                      : liveRiskStatus?.lastAssessmentDate
                        ? `Última evaluación: ${liveRiskStatus.lastAssessmentDate}`
                        : 'Evaluación semestral'
                }
              />
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
              <button
                type="button"
                disabled={savingRisk}
                onClick={requestClose}
                className="min-h-[46px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-semibold text-slate-700 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={savingRisk}
                  onClick={() => {
                    setError(null);
                    setSkippedRiskStep(true);
                    setStep('consent');
                  }}
                  className="min-h-[46px] rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-600 hover:bg-slate-100"
                >
                  Omitir por hoy → Consentimiento
                </button>
                <button
                  type="button"
                  disabled={savingRisk}
                  onClick={() => void handleSaveRiskStep()}
                  className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-teal-700 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-teal-800 disabled:opacity-60"
                >
                  <Save className="h-4 w-4" />
                  <span>
                    {savingRisk
                      ? 'Guardando evaluación...'
                      : 'Guardar Factor de Riesgo y continuar →'}
                  </span>
                </button>
              </div>
            </div>
          </>
        )}

        {/* STEP 2: INTEGRATED CARTA DE CONSENTIMIENTO */}
        {step === 'consent' && !isEditing && (
          <>
            <div key="step-consent" className="animate-step-enter flex-1 space-y-5 overflow-y-auto p-6">
              {error && (
                <div
                  role="alert"
                  className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
                >
                  {error}
                </div>
              )}

              {signedConsentDoc && !showNewConsentForm ? (
                (() => {
                  const isScannedConsent = signedConsentDoc.firmado_digitalmente !== 1;
                  return (
                    <div
                      className={`space-y-4 rounded-3xl border-2 p-6 ${
                        isScannedConsent
                          ? 'border-amber-300 bg-amber-50/70'
                          : 'border-emerald-300 bg-emerald-50/70'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        {isScannedConsent ? (
                          <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-amber-600" />
                        ) : (
                          <AnimatedCheckmark size={26} className="mt-0.5" />
                        )}
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-extrabold text-slate-900">
                              {isScannedConsent
                                ? 'Consentimiento escaneado · verificar'
                                : 'Carta de consentimiento firmada registrada'}
                            </h3>
                            {!isScannedConsent && (
                              <span
                                className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                                  signedConsentDoc.autoriza_fotos === 1
                                    ? 'bg-emerald-100 text-emerald-900'
                                    : signedConsentDoc.autoriza_fotos === 0
                                      ? 'bg-amber-100 text-amber-900'
                                      : 'bg-slate-200 text-slate-700'
                                }`}
                              >
                                {signedConsentDoc.autoriza_fotos === 1
                                  ? 'Fotos clínicas autorizadas'
                                  : signedConsentDoc.autoriza_fotos === 0
                                    ? 'Sin permiso de fotografías clínicas'
                                    : 'Permiso de fotos no especificado'}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-sm text-slate-700">
                            <strong>{signedConsentDoc.titulo}</strong> (Fecha:{' '}
                            {signedConsentDoc.fecha_documento ||
                              signedConsentDoc.created_at.slice(0, 10)}
                            ).
                          </p>
                          <p className="mt-1 text-xs text-slate-600">
                            {isScannedConsent
                              ? 'Este archivo fue escaneado y no cuenta con firma digital verificada ni permiso fotográfico estructurado. Verifica el documento en papel o firma una nueva carta digital hoy.'
                              : 'Puedes continuar directamente al diagnóstico con esta carta vigente o firmar una nueva para esta consulta.'}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            setError(null);
                            setStep('diagnosis');
                          }}
                          className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800"
                        >
                          <span>Continuar al diagnóstico</span>
                          <ArrowRight className="h-4 w-4" />
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setAutorizaFotos(false);
                            setAutorizaPublicidad(false);
                            setShowNewConsentForm(true);
                          }}
                          className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-50"
                        >
                          <FileSignature className="h-4 w-4" />
                          <span>
                            {isScannedConsent
                              ? 'Firmar nueva carta digital hoy'
                              : 'Firmar nueva carta hoy'}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <form
                  id="visit-consent-form"
                  onSubmit={(e) => void handleSignConsentAndContinue(e)}
                  className="space-y-5"
                >
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 text-xs text-emerald-950">
                    <strong>Requisito previo a la consulta:</strong> Antes de diagnosticar o iniciar
                    procedimientos, el paciente o su responsable debe aceptar y firmar la Carta de
                    Consentimiento Informado. Se guardará automáticamente en el expediente como PDF.
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500">
                        Fecha de consentimiento
                      </label>
                      <input
                        type="date"
                        value={consentFecha}
                        onChange={(e) => setConsentFecha(e.target.value)}
                        required
                        className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                          Motivo / Enfermedad actual
                        </label>
                        <VoiceDictationButton
                          size="sm"
                          onTranscript={(t) => appendDictation(setConsentEnfermedad, t)}
                        />
                      </div>
                      <input
                        type="text"
                        value={consentEnfermedad}
                        onChange={(e) => setConsentEnfermedad(e.target.value)}
                        placeholder="Ej. Onicocriptosis, hiperkeratosis, pie diabético..."
                        className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-500">
                      Procedimiento(s) autorizados *
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {CONSENT_PROCEDURES.map((proc) => {
                        const checked = consentProcs.includes(proc);
                        return (
                          <button
                            key={proc}
                            type="button"
                            onClick={() => toggleConsentProc(proc)}
                            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                              checked
                                ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {checked && <Check className="h-3.5 w-3.5" />}
                            <span>{proc}</span>
                          </button>
                        );
                      })}
                    </div>
                    {consentProcs.includes('OTRO (S)') && (
                      <input
                        type="text"
                        value={otroProcDetalle}
                        onChange={(e) => setOtroProcDetalle(e.target.value)}
                        placeholder="Especifica otro procedimiento..."
                        className="mt-2 min-h-[42px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                      />
                    )}
                  </div>

                  <div>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        Riesgos explicados al paciente
                      </label>
                      <VoiceDictationButton
                        size="sm"
                        onTranscript={(t) => appendDictation(setConsentRiesgos, t)}
                      />
                    </div>
                    <textarea
                      rows={2}
                      value={consentRiesgos}
                      onChange={(e) => setConsentRiesgos(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 p-3 text-xs text-slate-800"
                    />
                  </div>

                  <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    {isMinorPatient && (
                      <div className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
                        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                        <span>
                          Paciente menor de 18 años ({patient.edad} años) · Requiere firma de
                          padre, madre o tutor responsable.
                        </span>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        ¿Quién firma?
                      </span>
                      <button
                        type="button"
                        onClick={() => handleSignerTypeChange('paciente')}
                        className={`min-h-[36px] rounded-xl px-3 text-xs font-bold ${
                          firmanteTipo === 'paciente'
                            ? 'bg-emerald-700 text-white'
                            : 'border border-slate-300 bg-white text-slate-700'
                        }`}
                      >
                        El paciente
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSignerTypeChange('responsable')}
                        className={`min-h-[36px] rounded-xl px-3 text-xs font-bold ${
                          firmanteTipo === 'responsable'
                            ? 'bg-emerald-700 text-white'
                            : 'border border-slate-300 bg-white text-slate-700'
                        }`}
                      >
                        Familiar / Responsable
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <input
                        type="text"
                        value={firmanteNombre}
                        onChange={(e) => setFirmanteNombre(e.target.value)}
                        placeholder="Nombre completo de quien firma"
                        required
                        className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      />
                      {firmanteTipo === 'responsable' && (
                        <input
                          type="text"
                          value={firmanteParentesco}
                          onChange={(e) => setFirmanteParentesco(e.target.value)}
                          placeholder="Parentesco (ej. Hijo, Esposa, Tutor)"
                          className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                        />
                      )}
                    </div>
                  </div>

                  {/* A. Mandatory Clinical Conditions & Informed Consent (NO checkbox — required upon signing) */}
                  <div className="space-y-2 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 text-xs leading-relaxed text-slate-800">
                    <p className="font-extrabold uppercase tracking-wider text-emerald-900">
                      1. Conocimiento de condiciones clínicas y autorización del tratamiento (obligatorio al firmar)
                    </p>
                    <p>
                      Manifiesto haber recibido información clara, veraz y suficiente por parte de la
                      Podóloga <strong>Dinorah Salas Blancarte</strong> sobre mi diagnóstico, alcance
                      de los procedimientos podológicos propuestos, posibles molestias o riesgos,
                      alternativas y cuidados posteriores en casa.
                    </p>
                    <p>
                      Declaro bajo protesta de decir verdad que no he omitido padecimientos crónicos
                      (como diabetes, hipertensión, trastornos de coagulación o leucemia), alergias,
                      cirugías ni medicamentos actuales; entiendo que no seguir las indicaciones
                      clínicas puede comprometer la evolución, y autorizo libremente la realización
                      del tratamiento y las medidas clínicas necesarias para mi bienestar.
                    </p>
                  </div>

                  {/* B. Separate Optional Photo Permission & Optional Educational/Publicity Permission */}
                  <div className="space-y-2.5">
                    <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-xs leading-relaxed text-slate-700 transition hover:border-emerald-300">
                      <input
                        type="checkbox"
                        checked={autorizaFotos}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setAutorizaFotos(checked);
                          if (!checked) setAutorizaPublicidad(false);
                        }}
                        className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                      />
                      <span>
                        <strong className="block text-slate-900">
                          2. Permiso opcional de fotografías clínicas en expediente (Antes y Después)
                        </strong>
                        Autorizo la toma de fotografías o video clínico únicamente de la zona
                        tratada para documentar el progreso evolutivo en mi expediente clínico.
                        (Puedes dejar esta casilla sin marcar si no deseas autorización
                        fotográfica).
                      </span>
                    </label>

                    <label
                      className={`flex items-start gap-3 rounded-2xl border border-slate-200 p-4 text-xs leading-relaxed transition ${
                        autorizaFotos
                          ? 'cursor-pointer bg-white text-slate-700 hover:border-emerald-300'
                          : 'cursor-not-allowed bg-slate-100/70 text-slate-500 opacity-70'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!autorizaFotos}
                        checked={autorizaFotos && autorizaPublicidad}
                        onChange={(e) => setAutorizaPublicidad(e.target.checked)}
                        className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 disabled:opacity-50"
                      />
                      <span>
                        <strong className="block text-slate-900">
                          Permiso adicional (opcional): uso informativo, educativo o difusión anónima
                        </strong>
                        Autorizo de forma separada el uso discreto de las fotografías de la zona
                        tratada con fines educativos o informativos sin revelar jamás mi identidad.
                      </span>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <SignaturePad
                      title="Firma del paciente o responsable *"
                      signerCaption={firmanteNombre || `${patient.nombres} ${patient.apellidos}`}
                      onChange={setPatientSigUrl}
                    />
                    {savedProfSigUrl && !useManualProfSig ? (
                      <div className="flex flex-col justify-between space-y-3 rounded-2xl border border-emerald-400 bg-emerald-50/40 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-extrabold text-slate-800">
                            Firma de la profesional
                          </span>
                          <span className="rounded-full bg-emerald-700 px-2.5 py-0.5 text-[11px] font-bold text-white">
                            Firma guardada activa
                          </span>
                        </div>
                        <div className="flex h-40 flex-col items-center justify-center rounded-2xl border-2 border-dashed border-emerald-300 bg-white p-3">
                          <img
                            src={savedProfSigUrl}
                            alt="Firma profesional guardada"
                            className="max-h-28 object-contain"
                          />
                          <span className="mt-1 text-xs font-semibold text-slate-500">
                            Dinorah Salas Blancarte
                          </span>
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              setUseManualProfSig(true);
                              setProfSigUrl(null);
                            }}
                            className="min-h-[34px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
                          >
                            Firmar manualmente esta vez
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <SignaturePad
                          title="Firma de la profesional"
                          signerCaption="Dinorah Salas Blancarte"
                          onChange={setProfSigUrl}
                        />
                        {savedProfSigUrl && (
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => {
                                setUseManualProfSig(false);
                                setProfSigUrl(savedProfSigUrl);
                              }}
                              className="text-xs font-bold text-emerald-700 hover:underline"
                            >
                              Usar firma guardada
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </form>
              )}
            </div>

            {/* Sticky Footer for Step 1 */}
            {(!signedConsentDoc || showNewConsentForm) && (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
                <button
                  type="button"
                  disabled={savingConsent}
                  onClick={requestClose}
                  className="min-h-[46px] rounded-2xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <div className="flex items-center gap-2.5">
                  {signedConsentDoc && (
                    <button
                      type="button"
                      onClick={() => setShowNewConsentForm(false)}
                      className="min-h-[46px] rounded-2xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100"
                    >
                      Usar carta existente
                    </button>
                  )}
                  <button
                    type="submit"
                    form="visit-consent-form"
                    disabled={savingConsent}
                    className="inline-flex min-h-[46px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
                  >
                    <span>
                      {savingConsent
                        ? 'Guardando carta PDF...'
                        : 'Firmar y continuar al diagnóstico'}
                    </span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {/* STEP 2: DIAGNOSIS, PODOGAMA & QUICK CLINICAL SUPPLIES */}
        {step === 'diagnosis' && (
          <>
            <form
              key="step-diagnosis"
              id="visit-diagnosis-form"
              onSubmit={(e) => {
                e.preventDefault();
                void saveVisitCore(false);
              }}
              className="animate-step-enter flex-1 space-y-6 overflow-y-auto p-6"
            >
              {postSaveFailures.length > 0 && savedVisit && (
                <div
                  role="alert"
                  className="space-y-3 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 text-xs text-amber-950"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                      <div>
                        <p className="text-sm font-extrabold text-amber-950">
                          Consulta guardada (#{savedVisit.id}), pero {postSaveFailures.length}{' '}
                          elemento(s) pendiente(s) fallaron
                        </p>
                        <p className="mt-0.5 text-amber-900">
                          Los elementos que ya se guardaron no se duplicarán. Reintenta solo los
                          pendientes:
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={retryingPostSave}
                        onClick={() => void handleRetryPostSaveFailures()}
                        className="min-h-[36px] rounded-xl bg-amber-700 px-3.5 text-xs font-extrabold text-white shadow-sm hover:bg-amber-800 disabled:opacity-60"
                      >
                        {retryingPostSave ? 'Reintentando...' : 'Reintentar pendientes'}
                      </button>
                      <button
                        type="button"
                        disabled={retryingPostSave}
                        onClick={onCancel}
                        className="min-h-[36px] rounded-xl border border-amber-400 bg-white px-3 text-xs font-bold text-amber-950 hover:bg-amber-100"
                      >
                        Cerrar sin reintentar
                      </button>
                    </div>
                  </div>
                  <ul className="space-y-1 pl-7">
                    {postSaveFailures.map((f) => (
                      <li key={f.key} className="list-disc">
                        <strong>{f.label}:</strong> {f.error}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {hasSafetyFlag && (
                <div className="flex items-start gap-2.5 rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-semibold text-red-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  <div>
                    <span className="font-extrabold uppercase">Recordatorio de seguridad: </span>
                    {patient.tiene_diabetes === 1 && 'Paciente diabético. '}
                    {patient.toma_anticoagulantes === 1 &&
                      `Toma anticoagulantes${
                        patient.anticoagulantes_detalle
                          ? ` (${patient.anticoagulantes_detalle})`
                          : ''
                      } — riesgo de sangrado. `}
                    {patient.tiene_leucemia === 1 && 'Paciente con leucemia. '}
                    {patient.alergias_medicamentos &&
                      `Alergias: ${patient.alergias_medicamentos}. `}
                    {patient.fuera_de_competencia === 1 && 'Marcado fuera de competencia. '}
                  </div>
                </div>
              )}

              {/* Optional Diabetic Foot Quick Assessment (auto-shown when patient has Diabetes flagged) */}
              {(patient.tiene_diabetes === 1 || hasDiabeticFootData(pieDiabetico)) && (
                <div className="overflow-hidden rounded-2xl border border-rose-200 bg-rose-50/40">
                  <button
                    type="button"
                    onClick={() => setDiabeticPanelOpen((v) => !v)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-rose-50/80"
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700">
                        <Activity className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-extrabold text-slate-900">
                            Evaluación de Pie Diabético
                          </span>
                          <span className="rounded-md bg-rose-100 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-800">
                            Opcional · Protección clínica
                          </span>
                          {pieDiabetico.riesgo_nivel && (
                            <span
                              className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                                pieDiabetico.riesgo_nivel === 'alto'
                                  ? 'bg-red-600 text-white'
                                  : pieDiabetico.riesgo_nivel === 'moderado'
                                    ? 'bg-amber-500 text-white'
                                    : 'bg-emerald-600 text-white'
                              }`}
                            >
                              Riesgo {pieDiabetico.riesgo_nivel}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500">
                          Checklist rápido de pulsos, sensibilidad, piel, calzado y clasificación de riesgo.
                        </p>
                      </div>
                    </div>
                    {diabeticPanelOpen ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-slate-500" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
                    )}
                  </button>

                  {diabeticPanelOpen && (
                    <div className="space-y-3.5 border-t border-rose-200/80 bg-white/80 p-4">
                      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                        {/* Pulsos pedio/tibial */}
                        <div>
                          <label className="mb-1.5 block text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                            Pulsos (pedio / tibial posterior)
                          </label>
                          <div className="flex flex-wrap gap-1.5">
                            {(
                              [
                                { value: 'presentes', label: 'Presentes', tone: 'emerald' },
                                { value: 'disminuidos', label: 'Disminuidos', tone: 'amber' },
                                { value: 'ausentes', label: 'Ausentes', tone: 'red' },
                              ] as const
                            ).map((opt) => {
                              const active = pieDiabetico.pulsos_pedio_tibial === opt.value;
                              const activeCls =
                                opt.tone === 'red'
                                  ? 'border-red-600 bg-red-600 text-white'
                                  : opt.tone === 'amber'
                                    ? 'border-amber-500 bg-amber-500 text-white'
                                    : 'border-emerald-700 bg-emerald-700 text-white';
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() =>
                                    setPieDiabetico((prev) =>
                                      applyDiabeticFootRiskFloor({
                                        ...prev,
                                        pulsos_pedio_tibial: active ? '' : opt.value,
                                      })
                                    )
                                  }
                                  className={`min-h-[36px] rounded-xl border px-3 text-xs font-bold transition ${
                                    active
                                      ? activeCls
                                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Sensibilidad / monofilamento */}
                        <div>
                          <label className="mb-1.5 block text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                            Sensibilidad (monofilamento)
                          </label>
                          <div className="flex flex-wrap gap-1.5">
                            {(
                              [
                                { value: 'conservada', label: 'Conservada', tone: 'emerald' },
                                { value: 'disminuida', label: 'Disminuida', tone: 'amber' },
                                { value: 'ausente', label: 'Ausente', tone: 'red' },
                              ] as const
                            ).map((opt) => {
                              const active = pieDiabetico.sensibilidad_monofilamento === opt.value;
                              const activeCls =
                                opt.tone === 'red'
                                  ? 'border-red-600 bg-red-600 text-white'
                                  : opt.tone === 'amber'
                                    ? 'border-amber-500 bg-amber-500 text-white'
                                    : 'border-emerald-700 bg-emerald-700 text-white';
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() =>
                                    setPieDiabetico((prev) =>
                                      applyDiabeticFootRiskFloor({
                                        ...prev,
                                        sensibilidad_monofilamento: active ? '' : opt.value,
                                      })
                                    )
                                  }
                                  className={`min-h-[36px] rounded-xl border px-3 text-xs font-bold transition ${
                                    active
                                      ? activeCls
                                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Integridad de piel */}
                        <div>
                          <label className="mb-1.5 block text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                            Integridad de la piel
                          </label>
                          <div className="flex flex-wrap gap-1.5">
                            {(
                              [
                                { value: 'integra', label: 'Íntegra', tone: 'emerald' },
                                {
                                  value: 'hiperqueratosis_fisuras',
                                  label: 'Hiperkeratosis / fisuras',
                                  tone: 'amber',
                                },
                                {
                                  value: 'lesion_ulcera',
                                  label: 'Lesión / úlcera',
                                  tone: 'red',
                                },
                              ] as const
                            ).map((opt) => {
                              const active = pieDiabetico.integridad_piel === opt.value;
                              const activeCls =
                                opt.tone === 'red'
                                  ? 'border-red-600 bg-red-600 text-white'
                                  : opt.tone === 'amber'
                                    ? 'border-amber-500 bg-amber-500 text-white'
                                    : 'border-emerald-700 bg-emerald-700 text-white';
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() =>
                                    setPieDiabetico((prev) =>
                                      applyDiabeticFootRiskFloor({
                                        ...prev,
                                        integridad_piel: active ? '' : opt.value,
                                      })
                                    )
                                  }
                                  className={`min-h-[36px] rounded-xl border px-3 text-xs font-bold transition ${
                                    active
                                      ? activeCls
                                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Calzado adecuado */}
                        <div>
                          <label className="mb-1.5 block text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                            Calzado adecuado
                          </label>
                          <div className="flex flex-wrap gap-1.5">
                            {(
                              [
                                { value: 'adecuado', label: 'Adecuado', tone: 'emerald' },
                                { value: 'inadecuado', label: 'Inadecuado', tone: 'red' },
                                {
                                  value: 'requiere_plantilla',
                                  label: 'Requiere plantilla',
                                  tone: 'amber',
                                },
                              ] as const
                            ).map((opt) => {
                              const active = pieDiabetico.calzado_adecuado === opt.value;
                              const activeCls =
                                opt.tone === 'red'
                                  ? 'border-red-600 bg-red-600 text-white'
                                  : opt.tone === 'amber'
                                    ? 'border-amber-500 bg-amber-500 text-white'
                                    : 'border-emerald-700 bg-emerald-700 text-white';
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() =>
                                    setPieDiabetico((prev) => ({
                                      ...prev,
                                      calzado_adecuado: active ? '' : opt.value,
                                    }))
                                  }
                                  className={`min-h-[36px] rounded-xl border px-3 text-xs font-bold transition ${
                                    active
                                      ? activeCls
                                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      {/* Clasificación de riesgo (con validación clínica IWGDF) + notas */}
                      {(() => {
                        const iwgdf = evaluateDiabeticFootIwgdf(pieDiabetico, podograma);
                        const riskRank: Record<string, number> = { '': 0, bajo: 1, moderado: 2, alto: 3 };
                        const minRank = riskRank[iwgdf.minRisk] ?? 0;
                        return (
                          <div className="space-y-3 border-t border-slate-100 pt-3">
                            {iwgdf.urgentIschemia && (
                              <div className="space-y-2.5 rounded-xl border-2 border-red-400 bg-red-50 px-3.5 py-3 text-xs text-red-950">
                                <div className="flex items-start gap-2.5 font-extrabold">
                                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                                  <div>
                                    <p>
                                      Derivación médica inmediata recomendada (posible isquemia):
                                      coexiste lesión/úlcera con pulsos{' '}
                                      {pieDiabetico.pulsos_pedio_tibial}.
                                    </p>
                                    <p className="mt-0.5 font-semibold text-red-800">
                                      {iwgdf.followUpSuggestion}
                                    </p>
                                  </div>
                                </div>
                                <div className="space-y-1.5 border-t border-red-200 pt-2">
                                  <label className="block text-[11px] font-extrabold uppercase tracking-wider text-red-900">
                                    Disposición clínica / derivación urgente (obligatoria para firmar si no hay Referencia Médica) *
                                  </label>
                                  <div className="flex flex-wrap gap-1.5">
                                    {[
                                      'Derivación urgente a angiología / médico tratante',
                                      'Referido a valoración vascular en urgencias hoy',
                                      'Paciente informado de riesgo isquémico — rechaza derivación inmediata',
                                    ].map((preset) => (
                                      <button
                                        key={preset}
                                        type="button"
                                        onClick={() =>
                                          setPieDiabetico((prev) => ({
                                            ...prev,
                                            disposicion_clinica: preset,
                                          }))
                                        }
                                        className="rounded-lg border border-red-300 bg-white px-2.5 py-1 text-[11px] font-bold text-red-900 hover:bg-red-100"
                                      >
                                        + {preset}
                                      </button>
                                    ))}
                                  </div>
                                  <input
                                    type="text"
                                    value={pieDiabetico.disposicion_clinica ?? ''}
                                    onChange={(e) =>
                                      setPieDiabetico((prev) => ({
                                        ...prev,
                                        disposicion_clinica: e.target.value,
                                      }))
                                    }
                                    placeholder="Documenta el destino de derivación médica o resultado de la conducta urgente..."
                                    className="min-h-[38px] w-full rounded-xl border border-red-300 bg-white px-3 text-xs font-semibold text-slate-900 focus:border-red-600 focus:outline-none"
                                  />
                                </div>
                              </div>
                            )}
                            {!iwgdf.urgentIschemia && iwgdf.minRisk === 'alto' && (
                              <div className="flex items-start gap-2 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs font-bold text-red-900">
                                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                                <div>
                                  <span>
                                    Riesgo elevado automáticamente a <strong>ALTO (IWGDF)</strong> por
                                    hallazgos críticos (lesión/úlcera, pulsos ausentes o sensibilidad
                                    ausente).
                                  </span>
                                  {iwgdf.followUpSuggestion && (
                                    <span className="ml-1 font-semibold text-red-800">
                                      {iwgdf.followUpSuggestion}
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}
                            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                              <div>
                                <label className="mb-1.5 block text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                                  Clasificación de riesgo (IWGDF)
                                </label>
                                <div className="flex flex-wrap gap-2">
                                  {(
                                    [
                                      { value: 'bajo', label: 'Riesgo Bajo', cls: 'border-emerald-700 bg-emerald-700 text-white' },
                                      { value: 'moderado', label: 'Riesgo Moderado', cls: 'border-amber-500 bg-amber-500 text-white' },
                                      { value: 'alto', label: 'Riesgo Alto', cls: 'border-red-600 bg-red-600 text-white' },
                                    ] as const
                                  ).map((opt) => {
                                    const active = iwgdf.effectiveRisk === opt.value;
                                    const belowFloor = riskRank[opt.value] < minRank;
                                    return (
                                      <button
                                        key={opt.value}
                                        type="button"
                                        disabled={belowFloor}
                                        title={
                                          belowFloor
                                            ? `No permitido por guía IWGDF: mínimo Riesgo ${iwgdf.minRisk.toUpperCase()}`
                                            : undefined
                                        }
                                        onClick={() =>
                                          setPieDiabetico((prev) =>
                                            applyDiabeticFootRiskFloor(
                                              {
                                                ...prev,
                                                riesgo_nivel: active && minRank === 0 ? '' : opt.value,
                                              },
                                              podograma
                                            )
                                          )
                                        }
                                        className={`min-h-[38px] rounded-xl border px-3.5 text-xs font-extrabold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                                          active
                                            ? opt.cls
                                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                        }`}
                                      >
                                        {opt.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              <div>
                                <div className="mb-1.5 flex items-center justify-between gap-2">
                                  <label className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                                    Observaciones de pie diabético (opcional)
                                  </label>
                                  <VoiceDictationButton
                                    onTranscript={(text) =>
                                      setPieDiabetico((prev) => ({
                                        ...prev,
                                        notas: prev.notas?.trim() ? `${prev.notas.trim()} ${text}` : text,
                                      }))
                                    }
                                  />
                                </div>
                                <input
                                  type="text"
                                  value={pieDiabetico.notas ?? ''}
                                  onChange={(e) =>
                                    setPieDiabetico((prev) => ({ ...prev, notas: e.target.value }))
                                  }
                                  placeholder="Ej. Temperatura plantar, coloración, llenado capilar, educación en casa..."
                                  className="min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
                >
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
                    Fecha de consulta
                  </label>
                  <input
                    type="date"
                    value={fecha}
                    onChange={(e) => setFecha(e.target.value)}
                    required
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Motivo de consulta
                    </label>
                    <VoiceDictationButton
                      onTranscript={(text) => appendDictation(setMotivoConsulta, text)}
                    />
                  </div>
                  <input
                    type="text"
                    value={motivoConsulta}
                    onChange={(e) => setMotivoConsulta(e.target.value)}
                    placeholder="Ej. Dolor en borde medial de hallux derecho, control diabético..."
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              {/* Chair-side Vitals, EVA Pain Scale (0–10) & Optional Ulcer Size */}
              <div className="space-y-3.5 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
                    Signos en sillón y dolor (opcional)
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowLesionFields((v) => !v)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                      showLesionFields || hasUlcerMarker
                        ? 'border-rose-300 bg-rose-50 text-rose-800'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {showLesionFields || hasUlcerMarker
                      ? 'Medición de lesión / úlcera'
                      : '+ Medir lesión / úlcera (cm)'}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  {/* Glucosa capilar */}
                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Glucosa capilar (mg/dL)
                    </label>
                    <input
                      type="number"
                      min={20}
                      max={800}
                      step="1"
                      value={glucosaCapilarInput}
                      onChange={(e) => setGlucosaCapilarInput(e.target.value)}
                      placeholder="Ej. 115"
                      className={`min-h-[42px] w-full rounded-xl border px-3 text-sm font-bold tabular-nums focus:outline-none ${
                        glucoseEval.level === 'danger'
                          ? 'border-red-500 bg-red-50 text-red-900 focus:border-red-600'
                          : glucoseEval.level === 'warning'
                            ? 'border-amber-500 bg-amber-50 text-amber-950 focus:border-amber-600'
                            : 'border-slate-300 bg-white text-slate-900 focus:border-emerald-600'
                      }`}
                    />
                    {glucoseEval.label && (
                      <p
                        className={`mt-1 text-[11px] font-extrabold ${
                          glucoseEval.level === 'danger' ? 'text-red-700' : 'text-amber-800'
                        }`}
                      >
                        {glucoseEval.label}
                      </p>
                    )}
                  </div>

                  {/* Presión arterial T.A. */}
                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Presión arterial (T.A.)
                    </label>
                    <input
                      type="text"
                      value={presionArterial}
                      onChange={(e) => setPresionArterial(e.target.value)}
                      placeholder="Ej. 120/80"
                      className={`min-h-[42px] w-full rounded-xl border px-3 text-sm font-bold tabular-nums focus:outline-none ${
                        bpEval.level === 'danger'
                          ? 'border-red-500 bg-red-50 text-red-900 focus:border-red-600'
                          : bpEval.level === 'warning'
                            ? 'border-amber-500 bg-amber-50 text-amber-950 focus:border-amber-600'
                            : 'border-slate-300 bg-white text-slate-900 focus:border-emerald-600'
                      }`}
                    />
                    {bpEval.label && (
                      <p
                        className={`mt-1 text-[11px] font-extrabold ${
                          bpEval.level === 'danger' ? 'text-red-700' : 'text-amber-800'
                        }`}
                      >
                        {bpEval.label}
                      </p>
                    )}
                  </div>

                  {/* Dolor EVA 0–10 */}
                  <div className="sm:col-span-6">
                    <div className="mb-1 flex items-center justify-between">
                      <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Dolor EVA (0–10)
                      </label>
                      {dolorEva !== null && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                            dolorEva >= 7
                              ? 'bg-red-100 text-red-800'
                              : dolorEva >= 4
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          EVA {dolorEva}/10
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {Array.from({ length: 11 }, (_, n) => {
                        const active = dolorEva === n;
                        const activeCls =
                          n >= 7
                            ? 'border-red-600 bg-red-600 text-white'
                            : n >= 4
                              ? 'border-amber-500 bg-amber-500 text-white'
                              : 'border-emerald-700 bg-emerald-700 text-white';
                        return (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setDolorEva(active ? null : n)}
                            className={`flex h-9 w-8 items-center justify-center rounded-lg border text-xs font-extrabold tabular-nums transition ${
                              active
                                ? `${activeCls} shadow-sm`
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            {n}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {(showLesionFields || hasUlcerMarker) && (
                  <div className="grid grid-cols-1 gap-3 border-t border-slate-200/80 pt-3 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-rose-700">
                        Largo lesión (cm)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={50}
                        step="0.1"
                        value={lesionLargoInput}
                        onChange={(e) => setLesionLargoInput(e.target.value)}
                        placeholder="Ej. 1.5"
                        className="min-h-[40px] w-full rounded-xl border border-rose-200 bg-white px-3 text-sm font-semibold tabular-nums focus:border-rose-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-rose-700">
                        Ancho lesión (cm)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={50}
                        step="0.1"
                        value={lesionAnchoInput}
                        onChange={(e) => setLesionAnchoInput(e.target.value)}
                        placeholder="Ej. 1.0"
                        className="min-h-[40px] w-full rounded-xl border border-rose-200 bg-white px-3 text-sm font-semibold tabular-nums focus:border-rose-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-rose-700">
                        Profundidad (cm)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={20}
                        step="0.1"
                        value={lesionProfundidadInput}
                        onChange={(e) => setLesionProfundidadInput(e.target.value)}
                        placeholder="Opcional"
                        className="min-h-[40px] w-full rounded-xl border border-rose-200 bg-white px-3 text-sm font-semibold tabular-nums focus:border-rose-500 focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Procedures Checklist — Exact match with Servicios Clínicos (no prices shown; auto-added to Step 3 Cart) */}
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Servicios clínicos realizados (se agregan automáticamente al carrito del Paso 3)
                </label>
                <div className="flex flex-wrap gap-2">
                  {(servicesCatalog.filter((s) => s.activo === 1).length > 0
                    ? servicesCatalog.filter((s) => s.activo === 1)
                    : COMMON_PROCEDURES.map((nombre, i) => ({
                        id: -(i + 1),
                        nombre,
                        precio_base: 0,
                        precio_vip: null,
                        activo: 1,
                      }))
                  ).map((svc) => {
                    const selected =
                      (svc.id > 0 && selectedServiceIds.includes(svc.id)) ||
                      procedimientos.some((p) => normText(p) === normText(svc.nombre));
                    return (
                      <button
                        key={svc.id}
                        type="button"
                        onClick={() =>
                          svc.id > 0
                            ? toggleServiceProcedure(svc)
                            : toggleProcedure(svc.nombre)
                        }
                        className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                          selected
                            ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {selected && <Check className="h-3.5 w-3.5" />}
                        <span>{svc.nombre}</span>
                      </button>
                    );
                  })}

                  {customTreatments.map((ct) => (
                    <button
                      key={ct.id}
                      type="button"
                      onClick={() => removeCustomTreatment(ct.id, ct.nombre)}
                      title="Toca para quitar"
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-800"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>
                        Otro: {ct.nombre} ({formatMxn(ct.precio)})
                      </span>
                      <X className="h-3.5 w-3.5 opacity-80" />
                    </button>
                  ))}

                  {procedimientos
                    .filter((p) => {
                      const activeList = servicesCatalog.filter((s) => s.activo === 1);
                      const isCustom = customTreatments.some(
                        (ct) => normText(`Otro: ${ct.nombre}`) === normText(p)
                      );
                      if (isCustom) return false;
                      if (activeList.length > 0) {
                        return !activeList.some((s) => normText(s.nombre) === normText(p));
                      }
                      return !COMMON_PROCEDURES.includes(p);
                    })
                    .map((proc) => (
                      <button
                        key={proc}
                        type="button"
                        onClick={() => toggleProcedure(proc)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white shadow-sm"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>{proc}</span>
                      </button>
                    ))}

                  {/* Special "Otro" chip (Admin-only: prevents custom-price RBAC bypass by asistente) */}
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setOtroError(null);
                        setOtroNameInput('');
                        setOtroPriceInput('');
                        setOtroModalOpen(true);
                      }}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border-2 border-dashed border-emerald-400 bg-emerald-50/70 px-3.5 py-1.5 text-xs font-extrabold text-emerald-900 transition hover:border-emerald-600 hover:bg-emerald-100"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Otro</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Interactive Podograma + 1-tap Cargar Mapa Podal anterior */}
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-extrabold text-slate-900">Podograma interactivo</h3>
                  <button
                    type="button"
                    disabled={loadingPrevPodo}
                    onClick={() => void handleLoadPreviousPodograma()}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-cyan-300 bg-cyan-50 px-3 text-xs font-bold text-cyan-900 hover:bg-cyan-100 disabled:opacity-50"
                  >
                    <History className="h-3.5 w-3.5" />
                    <span>
                      {loadingPrevPodo ? 'Cargando...' : 'Cargar Mapa Podal anterior'}
                    </span>
                  </button>
                </div>
                {podoNotice && (
                  <p className="rounded-xl bg-cyan-50 px-3 py-2 text-xs font-semibold text-cyan-900">
                    {podoNotice}
                  </p>
                )}
                <PodogramaEditor value={podograma} onChange={setPodograma} />
              </div>

              {/* Dedicated Pedigrafía & Estudio Biomecánico Clinical Section */}
              <div className="space-y-3 rounded-2xl border border-teal-200 bg-teal-50/40 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900">
                      Pedigrafía y Estudio Biomecánico
                    </h3>
                    <p className="text-xs text-slate-500">
                      Registra hallazgos de huella plantar, apoyos, marcha y recomendaciones de
                      plantillas u ortesis.
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <label className="text-xs font-bold uppercase tracking-wider text-slate-600">
                        Pedigrafía (huella plantar)
                      </label>
                      <VoiceDictationButton
                        onTranscript={(text) => appendDictation(setPedigrafia, text)}
                      />
                    </div>
                    <textarea
                      rows={3}
                      value={pedigrafia}
                      onChange={(e) => setPedigrafia(e.target.value)}
                      placeholder="Ej. Arco plantar plano/cavo/normal, zonas de hiperpresión metatarsal o calcánea, asimetrías..."
                      className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <label className="text-xs font-bold uppercase tracking-wider text-slate-600">
                        Estudio biomecánico
                      </label>
                      <VoiceDictationButton
                        onTranscript={(text) => appendDictation(setEstudioBiomecanico, text)}
                      />
                    </div>
                    <textarea
                      rows={3}
                      value={estudioBiomecanico}
                      onChange={(e) => setEstudioBiomecanico(e.target.value)}
                      placeholder="Ej. Marcha pronadora/supinadora, alineación retropié valgo/varo, valoración para plantillas ortopédicas..."
                      className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Pedigrafía Before & After Photos (+ QR from phone) */}
                <div className="space-y-2.5 border-t border-teal-200/80 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-extrabold text-teal-900">
                      <Columns2 className="h-3.5 w-3.5" />
                      <span>Fotos de Pedigrafía: Antes y Después (con opción QR)</span>
                    </span>
                    <div className="flex items-center gap-2">
                      {pediBeforePhoto && pediAfterPhoto && (
                        <button
                          type="button"
                          onClick={() =>
                            setCurtainPreview({
                              beforeSrc: pediBeforePhoto.dataUrl,
                              afterSrc: pediAfterPhoto.dataUrl,
                              title: 'Pedigrafía: Antes vs. Después',
                              subtitle: 'Arrastra la cortina para comparar la huella plantar',
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-3 py-1 text-[11px] font-extrabold text-white shadow-sm hover:bg-teal-800"
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                          <span>Cortina interactiva</span>
                        </button>
                      )}
                      <span className="text-[11px] font-medium text-slate-500">
                        Se guardan automáticamente en la consulta
                      </span>
                    </div>
                  </div>

                  <input
                    ref={pediBeforeFileRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      void handlePickStagedPhoto('pedi_antes', e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <input
                    ref={pediAfterFileRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      void handlePickStagedPhoto('pedi_despues', e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />

                  {photoConsentDeclined ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                      <span className="font-semibold">
                        Fotografías bloqueadas: el paciente no autorizó fotografías clínicas en el
                        consentimiento vigente.
                      </span>
                      {!isEditing && !savedVisit && (
                        <button
                          type="button"
                          onClick={() => {
                            setAutorizaFotos(false);
                            setAutorizaPublicidad(false);
                            setShowNewConsentForm(true);
                            setStep('consent');
                          }}
                          className="rounded-lg border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-extrabold text-amber-900 hover:bg-amber-100"
                        >
                          Firmar nueva carta con permiso
                        </button>
                      )}
                    </div>
                  ) : (
                  <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {/* Pedigrafía BEFORE */}
                    <div className="rounded-2xl border border-amber-200 bg-white p-2.5">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-[11px] font-extrabold uppercase text-amber-900">
                          Pedigrafía Antes
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setQrPhotoSlot('pedi_antes')}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                          >
                            <QrCode className="h-3 w-3" />
                            <span>QR</span>
                          </button>
                          {pediBeforePhoto && (
                            <button
                              type="button"
                              onClick={() => setPediBeforePhoto(null)}
                              className="inline-flex items-center gap-0.5 text-[11px] font-bold text-red-600 hover:underline"
                            >
                              <Trash2 className="h-3 w-3" />
                              Quitar
                            </button>
                          )}
                        </div>
                      </div>
                      {pediBeforePhoto ? (
                        <div className="group relative overflow-hidden rounded-xl">
                          <img
                            src={pediBeforePhoto.dataUrl}
                            alt="Pedigrafía Antes"
                            onClick={() =>
                              setZoomPhotoPreview({
                                src: pediBeforePhoto.dataUrl,
                                title: 'Pedigrafía · Huella Plantar (Antes)',
                                badge: 'PEDIGRAFÍA ANTES',
                                badgeClassName: 'bg-amber-100 text-amber-900 border-amber-300',
                              })
                            }
                            className="h-36 w-full cursor-zoom-in rounded-xl object-cover shadow-sm transition group-hover:brightness-95"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setZoomPhotoPreview({
                                src: pediBeforePhoto.dataUrl,
                                title: 'Pedigrafía · Huella Plantar (Antes)',
                                badge: 'PEDIGRAFÍA ANTES',
                                badgeClassName: 'bg-amber-100 text-amber-900 border-amber-300',
                              })
                            }
                            title="Ampliar y hacer zoom"
                            className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-lg bg-slate-900/80 px-2 py-1 text-[10px] font-bold text-white shadow hover:bg-slate-900"
                          >
                            <ZoomIn className="h-3 w-3" />
                            <span>Zoom</span>
                          </button>
                        </div>
                      ) : (
                        <div className="grid h-32 grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => pediBeforeFileRef.current?.click()}
                            className="flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-amber-300 bg-amber-50/30 px-2 text-center text-[11px] font-bold text-amber-900 hover:bg-amber-50"
                          >
                            <Camera className="h-4 w-4 text-amber-600" />
                            <span>Desde PC</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setQrPhotoSlot('pedi_antes')}
                            className="flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-amber-400 bg-amber-50/70 px-2 text-center text-[11px] font-bold text-amber-950 hover:bg-amber-100"
                          >
                            <QrCode className="h-4 w-4 text-amber-700" />
                            <span>Celular (QR)</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Pedigrafía AFTER */}
                    <div className="rounded-2xl border border-teal-200 bg-white p-2.5">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="rounded-lg bg-teal-100 px-2 py-0.5 text-[11px] font-extrabold uppercase text-teal-900">
                          Pedigrafía Después
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setQrPhotoSlot('pedi_despues')}
                            className="inline-flex items-center gap-1 rounded-lg border border-teal-300 bg-teal-50 px-2 py-0.5 text-[11px] font-bold text-teal-900 hover:bg-teal-100"
                          >
                            <QrCode className="h-3 w-3" />
                            <span>QR</span>
                          </button>
                          {pediAfterPhoto && (
                            <button
                              type="button"
                              onClick={() => setPediAfterPhoto(null)}
                              className="inline-flex items-center gap-0.5 text-[11px] font-bold text-red-600 hover:underline"
                            >
                              <Trash2 className="h-3 w-3" />
                              Quitar
                            </button>
                          )}
                        </div>
                      </div>
                      {pediAfterPhoto ? (
                        <div className="group relative overflow-hidden rounded-xl">
                          <img
                            src={pediAfterPhoto.dataUrl}
                            alt="Pedigrafía Después"
                            onClick={() =>
                              setZoomPhotoPreview({
                                src: pediAfterPhoto.dataUrl,
                                title: 'Pedigrafía · Huella Plantar (Después)',
                                badge: 'PEDIGRAFÍA DESPUÉS',
                                badgeClassName: 'bg-teal-100 text-teal-900 border-teal-300',
                              })
                            }
                            className="h-36 w-full cursor-zoom-in rounded-xl object-cover shadow-sm transition group-hover:brightness-95"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setZoomPhotoPreview({
                                src: pediAfterPhoto.dataUrl,
                                title: 'Pedigrafía · Huella Plantar (Después)',
                                badge: 'PEDIGRAFÍA DESPUÉS',
                                badgeClassName: 'bg-teal-100 text-teal-900 border-teal-300',
                              })
                            }
                            title="Ampliar y hacer zoom"
                            className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-lg bg-slate-900/80 px-2 py-1 text-[10px] font-bold text-white shadow hover:bg-slate-900"
                          >
                            <ZoomIn className="h-3 w-3" />
                            <span>Zoom</span>
                          </button>
                        </div>
                      ) : (
                        <div className="grid h-32 grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => pediAfterFileRef.current?.click()}
                            className="flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-teal-300 bg-teal-50/30 px-2 text-center text-[11px] font-bold text-teal-900 hover:bg-teal-50"
                          >
                            <Camera className="h-4 w-4 text-teal-600" />
                            <span>Desde PC</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setQrPhotoSlot('pedi_despues')}
                            className="flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-teal-400 bg-teal-50/70 px-2 text-center text-[11px] font-bold text-teal-950 hover:bg-teal-100"
                          >
                            <QrCode className="h-4 w-4 text-teal-700" />
                            <span>Celular (QR)</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {pediBeforePhoto && pediAfterPhoto && (
                    <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-teal-200 bg-white px-3 py-2 text-xs font-bold text-teal-950">
                      <input
                        type="checkbox"
                        checked={savePediCompOnSubmit}
                        onChange={(e) => setSavePediCompOnSubmit(e.target.checked)}
                        className="h-4 w-4 rounded border-teal-400 text-teal-700"
                      />
                      <span>Guardar comparativa lado a lado de Pedigrafía (Antes vs. Después)</span>
                    </label>
                  )}
                  </>
                  )}
                </div>
              </div>

              {/* Before & After Clinical Photos + Comparison directly inside Consultation */}
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Columns2 className="h-4 w-4 text-emerald-700" />
                    <h3 className="text-sm font-extrabold text-slate-900">
                      Fotos Antes y Después (Comparativa clínica)
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                      {stagedBeforePhoto && stagedAfterPhoto && (
                        <button
                          type="button"
                          onClick={() =>
                            setCurtainPreview({
                              beforeSrc: stagedBeforePhoto.dataUrl,
                              afterSrc: stagedAfterPhoto.dataUrl,
                              title: comparisonTitle.trim() || 'Comparativa Antes vs. Después',
                              subtitle:
                                comparisonNote.trim() ||
                                'Arrastra la cortina para mostrar el avance al paciente',
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3 py-1 text-[11px] font-extrabold text-white shadow-sm hover:bg-emerald-800"
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                          <span>Cortina interactiva</span>
                        </button>
                      )}
                      <span className="text-xs font-medium text-slate-500">
                        {savedVisit
                          ? 'Se guardan al instante en esta consulta'
                          : 'Se guardan automáticamente junto con la consulta'}
                      </span>
                    </div>
                </div>

                {savedVisit ? (
                  <VisitPhotosPanel
                    visitId={savedVisit.id}
                    photos={visitPhotosLive}
                    comparisons={visitComparisonsLive}
                    canDelete={isAdmin}
                    photoConsentDeclined={photoConsentDeclined}
                    onPhotosChanged={setVisitPhotosLive}
                    onComparisonsChanged={setVisitComparisonsLive}
                  />
                ) : photoConsentDeclined ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                      <div>
                        <p className="font-extrabold">
                          Fotografías clínicas bloqueadas por consentimiento vigente
                        </p>
                        <p className="mt-0.5 text-amber-900">
                          El paciente no autorizó la toma de fotografías clínicas. Los botones de
                          carga desde PC y celular (QR) están deshabilitados.
                        </p>
                      </div>
                    </div>
                    {!isEditing && (
                      <button
                        type="button"
                        onClick={() => {
                          setAutorizaFotos(false);
                          setAutorizaPublicidad(false);
                          setShowNewConsentForm(true);
                          setStep('consent');
                        }}
                        className="inline-flex min-h-[36px] shrink-0 items-center rounded-xl border border-amber-400 bg-white px-3 text-xs font-extrabold text-amber-900 hover:bg-amber-100"
                      >
                        Firmar nueva carta con permiso
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <input
                      ref={beforeFileRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        void handlePickStagedPhoto('antes', e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={afterFileRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        void handlePickStagedPhoto('despues', e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {/* BEFORE slot */}
                      <div className="rounded-2xl border border-amber-200 bg-amber-50/40 p-3">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="rounded-lg bg-amber-100 px-2.5 py-0.5 text-xs font-extrabold uppercase text-amber-900">
                            Antes
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setQrPhotoSlot('antes')}
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                              title="Tomar o enviar foto ANTES desde tu celular por Wi-Fi local (QR)"
                            >
                              <QrCode className="h-3.5 w-3.5" />
                              <span>Celular (QR)</span>
                            </button>
                            {stagedBeforePhoto && (
                              <button
                                type="button"
                                onClick={() => setStagedBeforePhoto(null)}
                                className="inline-flex items-center gap-1 text-xs font-bold text-red-600 hover:underline"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Quitar
                              </button>
                            )}
                          </div>
                        </div>
                        {stagedBeforePhoto ? (
                          <div className="group relative overflow-hidden rounded-xl">
                            <img
                              src={stagedBeforePhoto.dataUrl}
                              alt="Foto Antes"
                              onClick={() =>
                                setZoomPhotoPreview({
                                  src: stagedBeforePhoto.dataUrl,
                                  title: 'Fotografía de Consulta (Antes)',
                                  badge: 'ANTES',
                                  badgeClassName: 'bg-amber-100 text-amber-900 border-amber-300',
                                })
                              }
                              className="h-44 w-full cursor-zoom-in rounded-xl object-cover shadow-sm transition group-hover:brightness-95"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setZoomPhotoPreview({
                                  src: stagedBeforePhoto.dataUrl,
                                  title: 'Fotografía de Consulta (Antes)',
                                  badge: 'ANTES',
                                  badgeClassName: 'bg-amber-100 text-amber-900 border-amber-300',
                                })
                              }
                              title="Ampliar y hacer zoom"
                              className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-lg bg-slate-900/80 px-2.5 py-1 text-[11px] font-bold text-white shadow hover:bg-slate-900"
                            >
                              <ZoomIn className="h-3.5 w-3.5" />
                              <span>Zoom</span>
                            </button>
                          </div>
                        ) : (
                          <div className="grid h-44 grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => beforeFileRef.current?.click()}
                              className="flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-amber-300 bg-white px-2 text-center text-xs font-bold text-amber-900 transition hover:bg-amber-50"
                            >
                              <Camera className="h-5 w-5 text-amber-600" />
                              <span>Desde PC</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setQrPhotoSlot('antes')}
                              className="flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-amber-400 bg-amber-50/70 px-2 text-center text-xs font-bold text-amber-950 transition hover:bg-amber-100"
                            >
                              <QrCode className="h-5 w-5 text-amber-700" />
                              <span>Desde celular (QR)</span>
                            </button>
                          </div>
                        )}
                      </div>

                      {/* AFTER slot */}
                      <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-3">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="rounded-lg bg-emerald-100 px-2.5 py-0.5 text-xs font-extrabold uppercase text-emerald-900">
                            Después
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setQrPhotoSlot('despues')}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
                              title="Tomar o enviar foto DESPUÉS desde tu celular por Wi-Fi local (QR)"
                            >
                              <QrCode className="h-3.5 w-3.5" />
                              <span>Celular (QR)</span>
                            </button>
                            {stagedAfterPhoto && (
                              <button
                                type="button"
                                onClick={() => setStagedAfterPhoto(null)}
                                className="inline-flex items-center gap-1 text-xs font-bold text-red-600 hover:underline"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Quitar
                              </button>
                            )}
                          </div>
                        </div>
                        {stagedAfterPhoto ? (
                          <div className="group relative overflow-hidden rounded-xl">
                            <img
                              src={stagedAfterPhoto.dataUrl}
                              alt="Foto Después"
                              onClick={() =>
                                setZoomPhotoPreview({
                                  src: stagedAfterPhoto.dataUrl,
                                  title: 'Fotografía de Consulta (Después)',
                                  badge: 'DESPUÉS',
                                  badgeClassName: 'bg-emerald-100 text-emerald-900 border-emerald-300',
                                })
                              }
                              className="h-44 w-full cursor-zoom-in rounded-xl object-cover shadow-sm transition group-hover:brightness-95"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setZoomPhotoPreview({
                                  src: stagedAfterPhoto.dataUrl,
                                  title: 'Fotografía de Consulta (Después)',
                                  badge: 'DESPUÉS',
                                  badgeClassName: 'bg-emerald-100 text-emerald-900 border-emerald-300',
                                })
                              }
                              title="Ampliar y hacer zoom"
                              className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-lg bg-slate-900/80 px-2.5 py-1 text-[11px] font-bold text-white shadow hover:bg-slate-900"
                            >
                              <ZoomIn className="h-3.5 w-3.5" />
                              <span>Zoom</span>
                            </button>
                          </div>
                        ) : (
                          <div className="grid h-44 grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => afterFileRef.current?.click()}
                              className="flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-emerald-300 bg-white px-2 text-center text-xs font-bold text-emerald-900 transition hover:bg-emerald-50"
                            >
                              <Camera className="h-5 w-5 text-emerald-600" />
                              <span>Desde PC</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setQrPhotoSlot('despues')}
                              className="flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-emerald-400 bg-emerald-50/70 px-2 text-center text-xs font-bold text-emerald-950 transition hover:bg-emerald-100"
                            >
                              <QrCode className="h-5 w-5 text-emerald-700" />
                              <span>Desde celular (QR)</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {stagedBeforePhoto && stagedAfterPhoto && (
                      <div className="space-y-2 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3.5">
                        <label className="flex cursor-pointer items-center gap-2 text-xs font-extrabold text-emerald-950">
                          <input
                            type="checkbox"
                            checked={saveComparisonOnSubmit}
                            onChange={(e) => setSaveComparisonOnSubmit(e.target.checked)}
                            className="h-4 w-4 rounded border-emerald-400 text-emerald-700"
                          />
                          <span>
                            Generar y guardar imagen comparativa lado a lado (Antes vs. Después) al
                            guardar la consulta
                          </span>
                        </label>
                        {saveComparisonOnSubmit && (
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <input
                              type="text"
                              value={comparisonTitle}
                              onChange={(e) => setComparisonTitle(e.target.value)}
                              placeholder="Título de la comparativa"
                              className="min-h-[38px] rounded-xl border border-emerald-300 bg-white px-3 text-xs font-semibold"
                            />
                            <input
                              type="text"
                              value={comparisonNote}
                              onChange={(e) => setComparisonNote(e.target.value)}
                              placeholder="Nota breve (opcional)"
                              className="min-h-[38px] rounded-xl border border-emerald-300 bg-white px-3 text-xs"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Optional Collapsible Clinical Supplies Deduction */}
              <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-50/70">
                <button
                  type="button"
                  onClick={() => setSuppliesOpen((v) => !v)}
                  className="flex min-h-[48px] w-full items-center justify-between px-4 py-3 text-left"
                >
                  <span className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-slate-700">
                    <Package className="h-4 w-4 text-emerald-700" />
                    <span>Insumos utilizados (descuento rápido de inventario)</span>
                    {selectedSuppliesCount > 0 && (
                      <span className="rounded-full bg-emerald-700 px-2 py-0.5 text-[11px] font-extrabold text-white">
                        {selectedSuppliesCount} seleccionado(s)
                      </span>
                    )}
                  </span>
                  {suppliesOpen ? (
                    <ChevronUp className="h-4 w-4 text-slate-500" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-slate-500" />
                  )}
                </button>
                {suppliesOpen && (
                  <div className="border-t border-slate-200 bg-white p-4">
                    {clinicalSupplies.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        No hay insumos clínicos activos en Inventario.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {clinicalSupplies.map((item) => {
                          const qty = usedSupplies[item.id] || 0;
                          const outOfStock = item.stock_actual <= 0;
                          return (
                            <div
                              key={item.id}
                              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-bold transition ${
                                qty > 0
                                  ? 'border-emerald-500 bg-emerald-50 text-emerald-950'
                                  : 'border-slate-200 bg-slate-50 text-slate-700'
                              } ${outOfStock ? 'opacity-50' : ''}`}
                            >
                              <button
                                type="button"
                                disabled={outOfStock}
                                onClick={() => adjustSupplyQty(item.id, qty > 0 ? 1 : 1, item.stock_actual)}
                                className="text-left"
                              >
                                {item.nombre}{' '}
                                <span className="font-normal text-slate-500">
                                  ({item.stock_actual})
                                </span>
                              </button>
                              {qty > 0 && (
                                <div className="ml-1 flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => adjustSupplyQty(item.id, -1, item.stock_actual)}
                                    className="flex h-6 w-6 items-center justify-center rounded-md border border-emerald-300 bg-white text-emerald-900"
                                  >
                                    <Minus className="h-3 w-3" />
                                  </button>
                                  <span className="min-w-[18px] text-center font-extrabold">
                                    {qty}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => adjustSupplyQty(item.id, 1, item.stock_actual)}
                                    className="flex h-6 w-6 items-center justify-center rounded-md border border-emerald-300 bg-white text-emerald-900"
                                  >
                                    <Plus className="h-3 w-3" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Clinical Notes with Voice Dictation */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Diagnóstico podológico
                    </label>
                    <VoiceDictationButton
                      onTranscript={(text) => appendDictation(setDiagnostico, text)}
                    />
                  </div>
                  <textarea
                    rows={3}
                    value={diagnostico}
                    onChange={(e) => setDiagnostico(e.target.value)}
                    placeholder="Hallazgos clínicos, estadio de onicocriptosis, valoración dérmica..."
                    className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Notas de evolución
                    </label>
                    <VoiceDictationButton
                      onTranscript={(text) => appendDictation(setNotasEvolucion, text)}
                    />
                  </div>
                  <textarea
                    rows={3}
                    value={notasEvolucion}
                    onChange={(e) => setNotasEvolucion(e.target.value)}
                    placeholder="Detalle del procedimiento realizado, tolerancia del paciente, evolución..."
                    className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Recomendaciones para casa
                    </label>
                    <VoiceDictationButton
                      onTranscript={(text) => appendDictation(setRecomendaciones, text)}
                    />
                  </div>
                  {recommendationTemplates.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {recommendationTemplates.map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() =>
                            setRecomendaciones((prev) =>
                              prev.trim() ? `${prev.trim()}\n• ${tpl.contenido}` : tpl.contenido
                            )
                          }
                          title={tpl.contenido}
                          className="rounded-full border border-emerald-200 bg-emerald-50/80 px-2.5 py-1 text-[11px] font-bold text-emerald-900 transition hover:bg-emerald-100 active:scale-[0.97]"
                        >
                          + {tpl.titulo}
                        </button>
                      ))}
                    </div>
                  )}
                  <textarea
                    rows={3}
                    value={recomendaciones}
                    onChange={(e) => setRecomendaciones(e.target.value)}
                    placeholder="Higiene diaria, aplicación tópica, calzado, fecha sugerida de control..."
                    className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Reseña / comentarios del paciente
                    </label>
                    <VoiceDictationButton
                      onTranscript={(text) => appendDictation(setResenaPaciente, text)}
                    />
                  </div>
                  <textarea
                    rows={3}
                    value={resenaPaciente}
                    onChange={(e) => setResenaPaciente(e.target.value)}
                    placeholder="Sensación de alivio, comentarios referidos por el paciente..."
                    className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Referencia médica (opcional)
                  </label>
                  <VoiceDictationButton
                    onTranscript={(text) => appendDictation(setReferenciaMedica, text)}
                  />
                </div>
                <input
                  type="text"
                  value={referenciaMedica}
                  onChange={(e) => setReferenciaMedica(e.target.value)}
                  placeholder="Ej. Se refiere a angiólogo / médico internista por lesión sospechosa..."
                  className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              {requiresAmendmentReason && (
                <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-4">
                  <label className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-amber-950">
                    Motivo de enmienda NOM-004 (obligatorio para consultas firmadas/históricas) *
                  </label>
                  <p className="mb-2 text-xs text-amber-900">
                    Se conservará una copia íntegra de la versión anterior en el historial de
                    enmiendas y la firma original permanecerá intacta.
                  </p>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={enmiendaMotivo}
                    onChange={(e) => setEnmiendaMotivo(e.target.value)}
                    placeholder="Ej. Aclaración de diagnóstico, corrección de medida de lesión..."
                    className="min-h-[42px] w-full rounded-xl border border-amber-400 bg-white px-3.5 text-sm font-semibold text-slate-900 focus:border-amber-600 focus:outline-none"
                  />
                </div>
              )}
            </form>

            {/* Sticky Pinned Footer for Step 2 */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <button
                type="button"
                disabled={saving}
                onClick={requestClose}
                className="min-h-[46px] rounded-2xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  form="visit-diagnosis-form"
                  disabled={saving}
                  className="inline-flex min-h-[46px] items-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 px-5 text-sm font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-60"
                >
                  <Save className="h-4 w-4" />
                  <span>{saving ? 'Guardando...' : 'Guardar consulta'}</span>
                </button>
                {!isEditing && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void saveVisitCore(true)}
                    className="inline-flex min-h-[46px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
                  >
                    <CreditCard className="h-4 w-4" />
                    <span>{saving ? 'Guardando...' : 'Guardar y pasar a cobro'}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </>
        )}

        {/* STEP 3: INTEGRATED CHECKOUT LINKED TO visit_id */}
        {step === 'checkout' && (
          <>
            <div key="step-checkout" className="animate-step-enter flex-1 space-y-5 overflow-y-auto p-6">
              {error && (
                <div
                  role="alert"
                  className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
                >
                  {error}
                </div>
              )}

              {postSaveFailures.length > 0 && savedVisit ? (
                <div
                  role="alert"
                  className="space-y-2.5 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 text-xs text-amber-950"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                      <div>
                        <p className="text-sm font-extrabold text-amber-950">
                          Consulta guardada con {postSaveFailures.length} elemento(s) pendiente(s)
                        </p>
                        <p className="mt-0.5 text-amber-900">
                          Reintenta guardar los elementos fallidos sin duplicar la consulta ni los
                          que ya se guardaron.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={retryingPostSave}
                      onClick={() => void handleRetryPostSaveFailures()}
                      className="min-h-[36px] rounded-xl bg-amber-700 px-3.5 text-xs font-extrabold text-white shadow-sm hover:bg-amber-800 disabled:opacity-60"
                    >
                      {retryingPostSave ? 'Reintentando...' : 'Reintentar pendientes'}
                    </button>
                  </div>
                  <ul className="space-y-1 pl-7">
                    {postSaveFailures.map((f) => (
                      <li key={f.key} className="list-disc">
                        <strong>{f.label}:</strong> {f.error}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-950">
                  <span>
                    ✓ Consulta guardada correctamente. Revisa los servicios precargados o agrega
                    productos para emitir el cobro ligado a esta consulta.
                  </span>
                  {patient.es_vip === 1 && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500 bg-gradient-to-r from-amber-300 via-yellow-300 to-amber-400 px-2.5 py-0.5 text-[11px] font-extrabold text-amber-950">
                      <Star className="h-3 w-3 fill-amber-700" />
                      Tarifa VIP activa
                    </span>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                {/* Services & Products Picker */}
                <div className="space-y-4 lg:col-span-7">
                  <div>
                    <p className="mb-2 text-xs font-extrabold uppercase tracking-wider text-slate-500">
                      Servicios clínicos
                    </p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {servicesCatalog.map((svc) => {
                        const isVip = patient.es_vip === 1;
                        const isFreeLoyalty = useLoyaltyReward && isLoyaltyEligible;
                        const price = isFreeLoyalty ? 0 : getEffectiveServicePrice(svc, patient);
                        return (
                          <button
                            key={svc.id}
                            type="button"
                            onClick={() => addServiceToCart(svc)}
                            className={`flex min-h-[48px] items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-bold transition ${
                              isFreeLoyalty
                                ? 'border-emerald-400 bg-emerald-50 text-emerald-950 hover:bg-emerald-100'
                                : isVip
                                  ? 'border-amber-400 bg-gradient-to-r from-amber-100 via-yellow-50 to-amber-100 text-amber-950 hover:border-amber-500'
                                  : 'border-slate-200 bg-slate-50 text-slate-900 hover:border-emerald-400 hover:bg-emerald-50'
                            }`}
                          >
                            <span className="truncate">{svc.nombre}</span>
                            <span className="shrink-0 rounded-lg bg-white px-2 py-0.5 font-extrabold text-emerald-800 shadow-sm">
                              {isFreeLoyalty ? `$0.00 · ${loyaltyThreshold}+1` : formatMxn(price)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {retailProducts.length > 0 && (
                    <div>
                      <p className="mb-2 flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-500">
                        <ShoppingBag className="h-3.5 w-3.5 text-teal-700" />
                        <span>Productos de venta</span>
                      </p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {retailProducts.slice(0, 8).map((prod) => (
                          <button
                            key={prod.id}
                            type="button"
                            disabled={prod.stock_actual <= 0}
                            onClick={() => addProductToCart(prod)}
                            className="flex min-h-[46px] items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-bold text-slate-900 hover:border-teal-400 hover:bg-teal-50 disabled:opacity-50"
                          >
                            <span className="truncate">
                              {prod.nombre}{' '}
                              <span className="font-normal text-slate-500">({prod.stock_actual})</span>
                            </span>
                            <span className="shrink-0 rounded-lg bg-white px-2 py-0.5 font-extrabold text-teal-800">
                              {formatMxn(prod.precio_venta)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Checkout Cart & Payment */}
                <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 lg:col-span-5">
                  <p className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                    <Receipt className="h-4 w-4 text-emerald-700" />
                    <span>Resumen del cobro</span>
                  </p>

                  {cart.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-center text-xs text-slate-500">
                      Toca un servicio o producto de la izquierda para agregarlo al cobro.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {cart.map((line) => {
                        const unit = effectiveCheckoutLinePrice(line);
                        const isFreeLoyalty =
                          useLoyaltyReward && isLoyaltyEligible && line.item_tipo === 'servicio';
                        return (
                          <div
                            key={line.key}
                            className="animate-cart-item-in flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-bold text-slate-900">{line.descripcion}</p>
                              <p className="text-[11px] text-slate-500">
                                {isFreeLoyalty ? (
                                  <>
                                    <span className="line-through">
                                      {formatMxn(line.precio_unitario)}
                                    </span>{' '}
                                    <span className="font-extrabold text-emerald-700">
                                      $0.00 (Lealtad {loyaltyThreshold}+1)
                                    </span>
                                  </>
                                ) : (
                                  `${formatMxn(unit)} c/u`
                                )}
                              </p>
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => updateCartQty(line.key, -1)}
                                className="flex h-6 w-6 items-center justify-center rounded-md border border-slate-300 bg-slate-50"
                              >
                                <Minus className="h-3 w-3" />
                              </button>
                              <span className="w-5 text-center font-extrabold">{line.cantidad}</span>
                              <button
                                type="button"
                                onClick={() => updateCartQty(line.key, 1)}
                                className="flex h-6 w-6 items-center justify-center rounded-md border border-slate-300 bg-slate-50"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                            </div>
                            <span className="w-16 text-right font-extrabold text-slate-900">
                              {formatMxn(line.cantidad * unit)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {isLoyaltyEligible && (
                    <label
                      className={`flex items-center gap-2.5 rounded-xl border p-2.5 ${
                        isAdmin && hasServiceInCart
                          ? 'cursor-pointer border-emerald-300 bg-emerald-50'
                          : 'cursor-not-allowed border-slate-200 bg-slate-100 opacity-80'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!isAdmin || !hasServiceInCart}
                        checked={isAdmin && useLoyaltyReward && hasServiceInCart}
                        onChange={(e) => setUseLoyaltyReward(e.target.checked)}
                        className="h-4 w-4 rounded border-emerald-400 text-emerald-700 disabled:opacity-50"
                      />
                      <AnimatedCheckmark size={18} />
                      <span className="text-[11px] font-bold text-emerald-900">
                        {!isAdmin
                          ? `Recompensa Lealtad ${loyaltyThreshold}+1 disponible — Servicios en $0.00 (Solo administradora puede canjear)`
                          : !hasServiceInCart
                            ? 'La recompensa de lealtad aplica solo al incluir un servicio clínico.'
                            : `Recompensa Lealtad ${loyaltyThreshold}+1 disponible — Servicios en $0.00 (productos se cobran normal)`}
                      </span>
                    </label>
                  )}

                  {availableSaldoAFavor > 0 && (
                    <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-emerald-300 bg-emerald-50/90 p-2.5">
                      <input
                        type="checkbox"
                        checked={useSaldoAFavor}
                        onChange={(e) => setUseSaldoAFavor(e.target.checked)}
                        className="h-4 w-4 rounded border-emerald-400 text-emerald-700"
                      />
                      <span className="text-[11px] font-bold text-emerald-950">
                        Aplicar saldo a favor disponible ({formatMxn(availableSaldoAFavor)} MXN)
                      </span>
                    </label>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-slate-500">
                        Descuento (MXN) {!isAdmin && '(Solo admin)'}
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        disabled={!isAdmin}
                        value={descuentoInput}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => setDescuentoInput(sanitizeMoneyInput(e.target.value))}
                        placeholder="0.00"
                        className="min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold disabled:opacity-60"
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between gap-1">
                        <label className="block text-[11px] font-bold text-slate-500">
                          Monto recibido
                        </label>
                        {netDue > 0 && (
                          <button
                            type="button"
                            onClick={() => setMontoPagadoInput(netDue.toFixed(2))}
                            className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-900 hover:bg-emerald-200"
                          >
                            Exacto
                          </button>
                        )}
                      </div>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={montoPagadoInput}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => setMontoPagadoInput(sanitizeMoneyInput(e.target.value))}
                        placeholder="0.00"
                        className="min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { key: 'efectivo', label: 'Efectivo' },
                        { key: 'tarjeta', label: 'Tarjeta' },
                        { key: 'transferencia', label: 'Transferencia' },
                        { key: 'mixto', label: 'Mixto' },
                      ] as { key: PaymentMethod; label: string }[]
                    ).map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => setMetodoPago(m.key)}
                        className={`min-h-[36px] rounded-xl border text-xs font-bold ${
                          metodoPago === m.key
                            ? 'border-emerald-700 bg-emerald-700 text-white'
                            : 'border-slate-200 bg-white text-slate-700'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {metodoPago === 'mixto' && (
                    <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-200 bg-white p-2">
                      <div>
                        <label className="mb-0.5 block text-[10px] font-bold text-slate-500">
                          Efectivo
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={mixEfectivo}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => setMixEfectivo(sanitizeMoneyInput(e.target.value))}
                          placeholder="0.00"
                          className="min-h-[34px] w-full rounded-lg border border-slate-300 px-2 text-xs font-bold"
                        />
                      </div>
                      <div>
                        <label className="mb-0.5 block text-[10px] font-bold text-slate-500">
                          Tarjeta
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={mixTarjeta}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => setMixTarjeta(sanitizeMoneyInput(e.target.value))}
                          placeholder="0.00"
                          className="min-h-[34px] w-full rounded-lg border border-slate-300 px-2 text-xs font-bold"
                        />
                      </div>
                      <div>
                        <label className="mb-0.5 block text-[10px] font-bold text-slate-500">
                          Transf.
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={mixTransferencia}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => setMixTransferencia(sanitizeMoneyInput(e.target.value))}
                          placeholder="0.00"
                          className="min-h-[34px] w-full rounded-lg border border-slate-300 px-2 text-xs font-bold"
                        />
                      </div>
                    </div>
                  )}

                  <div className="space-y-1 border-t border-slate-200 pt-2 text-xs">
                    <div className="flex justify-between text-slate-600">
                      <span>Subtotal</span>
                      <span className="font-bold">{formatMxn(subtotal)}</span>
                    </div>
                    {descuento > 0 && (
                      <div className="flex justify-between text-emerald-700">
                        <span>Descuento</span>
                        <span className="font-bold">- {formatMxn(descuento)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-base font-extrabold text-slate-900">
                      <span>Total</span>
                      <span key={total} className="animate-total-pulse">
                        {formatMxn(total)}
                      </span>
                    </div>
                    {appliedSaldoAFavor > 0 && (
                      <>
                        <div className="flex justify-between font-bold text-emerald-700">
                          <span>Saldo a favor aplicado</span>
                          <span>- {formatMxn(appliedSaldoAFavor)}</span>
                        </div>
                        <div className="flex justify-between text-sm font-extrabold text-slate-900">
                          <span>Restante a cobrar</span>
                          <span>{formatMxn(netDue)}</span>
                        </div>
                      </>
                    )}
                    {cambio > 0 && (
                      <div className="flex justify-between font-bold text-emerald-700">
                        <span>Cambio</span>
                        <span>{formatMxn(cambio)}</span>
                      </div>
                    )}
                    {saldoGenerado > 0 && (
                      <div className="flex justify-between font-bold text-red-700">
                        <span>Saldo pendiente</span>
                        <span>{formatMxn(saldoGenerado)}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Sticky Footer for Step 3 */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <button
                type="button"
                disabled={submittingCheckout}
                onClick={() => {
                  setError(null);
                  setStep('done');
                }}
                className="min-h-[46px] rounded-2xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-100"
              >
                Omitir cobro por ahora
              </button>
              <button
                type="button"
                disabled={submittingCheckout}
                onClick={() => void handleEmitIntegratedTicket()}
                className="inline-flex min-h-[46px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>
                  {submittingCheckout
                    ? 'Emitiendo cobro...'
                    : `Registrar cobro (${formatMxn(montoPagado)} pagado)`}
                </span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </>
        )}

        {/* STEP 4: NEXT APPOINTMENT 1-TAP + WHATSAPP CLOSING BUNDLE */}
        {step === 'done' && (
          <>
            <div key="step-done" className="animate-step-enter flex-1 space-y-5 overflow-y-auto p-6">
              {error && (
                <div
                  role="alert"
                  className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
                >
                  {error}
                </div>
              )}

              {hasUnresolvedPostSave && savedVisit && (
                <div
                  role="alert"
                  className="space-y-3 rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 text-xs text-amber-950"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                      <div>
                        <p className="text-sm font-extrabold text-amber-950">
                          Faltan {postSaveFailures.length} elemento(s) pendiente(s) por guardar
                        </p>
                        <p className="mt-0.5 text-amber-900">
                          Tu consulta y el comprobante permanecen guardados. Reintenta aquí los
                          adjuntos o insumos fallidos sin duplicar registros:
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={retryingPostSave}
                      onClick={() => void handleRetryPostSaveFailures()}
                      className="min-h-[38px] rounded-xl bg-amber-700 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-amber-800 disabled:opacity-60"
                    >
                      {retryingPostSave ? 'Reintentando...' : 'Reintentar pendientes'}
                    </button>
                  </div>
                  <ul className="space-y-1 pl-7">
                    {postSaveFailures.map((f) => (
                      <li key={f.key} className="list-disc">
                        <strong>{f.label}:</strong> {f.error}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div
                className={`rounded-3xl border-2 p-5 ${
                  hasUnresolvedPostSave
                    ? 'border-amber-300 bg-amber-50/70'
                    : 'border-emerald-300 bg-emerald-50'
                }`}
              >
                <div className="flex items-start gap-3.5">
                  {hasUnresolvedPostSave ? (
                    <AlertTriangle className="mt-0.5 h-7 w-7 shrink-0 text-amber-600" />
                  ) : (
                    <AnimatedCheckmark size={30} className="mt-0.5" />
                  )}
                  <div>
                    <h3 className="text-lg font-extrabold text-slate-900">
                      {hasUnresolvedPostSave
                        ? 'Consulta registrada con adjuntos/insumos pendientes'
                        : '¡Consulta registrada correctamente!'}
                    </h3>
                    <p className="mt-1 text-sm text-slate-700">
                      {emittedTicket
                        ? `Comprobante ${emittedTicket.folio} emitido por ${formatMxn(emittedTicket.total)} (pagado: ${formatMxn(emittedTicket.monto_pagado)}).`
                        : 'La consulta quedó guardada como pendiente de cobro (puedes cobrarla en cualquier momento desde el expediente).'}
                      {hasUnresolvedPostSave
                        ? ' Reintenta los elementos pendientes arriba antes de salir para no perder fotos o descuentos de insumos.'
                        : ''}
                    </p>
                  </div>
                </div>
              </div>

              {/* 1-Tap Next Appointment */}
              <section className="space-y-3 rounded-3xl border border-slate-200 bg-slate-50 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
                      <CalendarPlus className="h-5 w-5 text-emerald-700" />
                      <span>Agendar próxima cita en 1 toque</span>
                    </h4>
                    <p className="text-xs text-slate-500">
                      Aparta de inmediato el siguiente control sin salir de esta pantalla.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-bold text-slate-600">Hora:</label>
                    <input
                      type="time"
                      value={nextApptTime}
                      onChange={(e) => setNextApptTime(e.target.value)}
                      className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                    />
                  </div>
                </div>

                {bookedNextApptInfo ? (
                  <div className="flex items-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm font-extrabold text-emerald-900">
                    <CheckCircle2 className="h-5 w-5 text-emerald-700" />
                    <span>
                      Próxima cita agendada para el {bookedNextApptInfo.fecha} a las{' '}
                      {bookedNextApptInfo.hora}.
                    </span>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      {[15, 30, 45].map((days) => {
                        const dtIso = getLocalOffsetIso(days);
                        return (
                          <button
                            key={days}
                            type="button"
                            disabled={bookingNextAppt}
                            onClick={() => void handleBookQuickNextAppointment(dtIso)}
                            className="flex min-h-[54px] flex-col items-center justify-center rounded-2xl border border-emerald-300 bg-white px-3 py-2 text-center transition hover:bg-emerald-50 disabled:opacity-50"
                          >
                            <span className="text-sm font-extrabold text-emerald-900">
                              En {days} días
                            </span>
                            <span className="text-[11px] font-semibold text-slate-500">{dtIso}</span>
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => setShowCustomApptDate((v) => !v)}
                        className="flex min-h-[54px] flex-col items-center justify-center rounded-2xl border border-slate-300 bg-white px-3 py-2 text-center transition hover:bg-slate-100"
                      >
                        <span className="text-sm font-extrabold text-slate-900">Elegir fecha</span>
                        <span className="text-[11px] font-semibold text-slate-500">
                          Personalizada
                        </span>
                      </button>
                    </div>

                    {showCustomApptDate && (
                      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3">
                        <input
                          type="date"
                          value={nextApptDate}
                          onChange={(e) => setNextApptDate(e.target.value)}
                          className="min-h-[42px] flex-1 rounded-xl border border-slate-300 px-3 text-sm font-bold"
                        />
                        <button
                          type="button"
                          disabled={bookingNextAppt || !nextApptDate}
                          onClick={() => void handleBookQuickNextAppointment(nextApptDate)}
                          className="min-h-[42px] rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50"
                        >
                          {bookingNextAppt ? 'Agendando...' : 'Confirmar cita'}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Print / WhatsApp Closing Bundle */}
              <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5">
                <h4 className="text-base font-extrabold text-slate-900">
                  Enviar cierre de consulta al paciente
                </h4>
                <p className="text-xs text-slate-500">
                  Prepara y descarga la Hoja de Recomendaciones PDF
                  {emittedTicket ? ' junto con el comprobante de cobro PDF' : ''} y abre WhatsApp
                  con el resumen completo listo para enviar.
                </p>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={sendingBundle}
                    onClick={() => void handleSendClosingWhatsAppBundle()}
                    className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-[#25D366] px-5 text-sm font-extrabold text-white shadow-sm hover:brightness-95 disabled:opacity-60"
                  >
                    <MessageCircle className="h-5 w-5" />
                    <span>
                      {sendingBundle
                        ? 'Preparando PDFs...'
                        : 'Enviar cierre de consulta por WhatsApp'}
                    </span>
                  </button>

                  {savedVisit && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const blob = await apiClient.fetchVisitSummaryPdfBlob(savedVisit.id);
                          await savePdfBlob(
                            blob,
                            `Recomendaciones-${savedVisit.fecha}-${patient.apellidos.replace(/\s+/g, '_')}.pdf`,
                            'Hoja de Recomendaciones (PDF)'
                          );
                        } catch (err) {
                          setError(
                            err instanceof Error
                              ? err.message
                              : 'No se pudo descargar la Hoja de Recomendaciones.'
                          );
                        }
                      }}
                      className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                    >
                      <Download className="h-4 w-4" />
                      <span>Recomendaciones PDF</span>
                    </button>
                  )}

                  {emittedTicket && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const blob = await apiClient.fetchTicketPdfBlob(emittedTicket.id);
                          await savePdfBlob(
                            blob,
                            `${emittedTicket.folio}.pdf`,
                            `Comprobante ${emittedTicket.folio}`
                          );
                        } catch (err) {
                          setError(
                            err instanceof Error
                              ? err.message
                              : 'No se pudo descargar el comprobante PDF.'
                          );
                        }
                      }}
                      className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700 hover:bg-slate-100"
                    >
                      <Receipt className="h-4 w-4" />
                      <span>Comprobante PDF</span>
                    </button>
                  )}
                </div>
              </section>
            </div>

            <div className="flex shrink-0 items-center justify-end border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <button
                type="button"
                onClick={hasUnresolvedPostSave ? requestClose : onCancel}
                className="min-h-[46px] rounded-2xl bg-slate-900 px-7 text-sm font-extrabold text-white hover:bg-slate-800"
              >
                Finalizar y volver al expediente
              </button>
            </div>
          </>
        )}

        {/* Phone QR Photo Upload Modal for Before & After + Pedigrafía slots during Consultation */}
        <MobileQrUploadModal
          open={qrPhotoSlot !== null && !photoConsentDeclined}
          target="ocr"
          momento={
            qrPhotoSlot === 'despues' || qrPhotoSlot === 'pedi_despues' ? 'despues' : 'antes'
          }
          patientName={`${patient.nombres} ${patient.apellidos} (${
            qrPhotoSlot === 'pedi_antes'
              ? 'Pedigrafía ANTES'
              : qrPhotoSlot === 'pedi_despues'
                ? 'Pedigrafía DESPUÉS'
                : qrPhotoSlot === 'despues'
                  ? 'Foto DESPUÉS'
                  : 'Foto ANTES'
          })`}
          onOcrFileReceived={(file) => {
            const slot: PhotoSlotKey = qrPhotoSlot ?? 'antes';
            stagePhotoForSlot(slot, file.dataUrl, file.name || `celular-${slot}.jpg`);
            setQrPhotoSlot(null);
          }}
          onClose={() => setQrPhotoSlot(null)}
        />

        {curtainPreview && (
          <BeforeAfterCurtain
            beforeSrc={curtainPreview.beforeSrc}
            afterSrc={curtainPreview.afterSrc}
            title={curtainPreview.title}
            subtitle={curtainPreview.subtitle}
            onClose={() => setCurtainPreview(null)}
          />
        )}

        {zoomPhotoPreview && (
          <ZoomableImageModal
            src={zoomPhotoPreview.src}
            title={zoomPhotoPreview.title}
            badge={zoomPhotoPreview.badge}
            badgeClassName={zoomPhotoPreview.badgeClassName}
            onClose={() => setZoomPhotoPreview(null)}
          />
        )}

        {/* Special "Otro" Treatment Popup Modal (Name + Price) */}
        {otroModalOpen && (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={() => setOtroModalOpen(false)}
          >
            <form
              onSubmit={handleConfirmOtroTreatment}
              onClick={(e) => e.stopPropagation()}
              className="animate-modal-pop w-full max-w-md space-y-4 rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-extrabold text-slate-900">
                  Otro tratamiento / procedimiento
                </h3>
                <button
                  type="button"
                  onClick={() => setOtroModalOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {otroError && (
                <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs font-bold text-red-800">
                  {otroError}
                </div>
              )}

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    Nombre del tratamiento *
                  </label>
                  <VoiceDictationButton
                    size="sm"
                    onTranscript={(t) =>
                      setOtroNameInput((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                    }
                  />
                </div>
                <input
                  type="text"
                  autoFocus
                  value={otroNameInput}
                  onChange={(e) => setOtroNameInput(e.target.value)}
                  placeholder="Ej. Curación especial, retiro de fibra..."
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Precio (MXN) *
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={otroPriceInput}
                  onChange={(e) => setOtroPriceInput(sanitizeMoneyInput(e.target.value))}
                  placeholder="Ej. 350.00"
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-extrabold tabular-nums text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setOtroModalOpen(false)}
                  className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-700 px-5 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-800"
                >
                  <Plus className="h-4 w-4" />
                  <span>Agregar al tratamiento y cobro</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Unsaved-changes guard overlay */}
        {confirmDiscardOpen && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
            <div className="w-full max-w-md rounded-2xl border border-amber-300 bg-white p-5 shadow-2xl">
              <div className="flex items-center gap-2.5 text-amber-700">
                <AlertTriangle className="h-6 w-6 shrink-0" />
                <h3 className="text-base font-extrabold text-slate-900">
                  {hasUnresolvedPostSave
                    ? '¿Salir con elementos pendientes sin guardar?'
                    : '¿Cerrar sin guardar cambios?'}
                </h3>
              </div>
              {hasUnresolvedPostSave ? (
                <div className="mt-2 space-y-2 text-xs text-slate-600">
                  <p>
                    La consulta ya fue guardada, pero quedan{' '}
                    <strong>{postSaveFailures.length} elemento(s) pendiente(s)</strong> que se
                    perderán si sales sin reintentar:
                  </p>
                  <ul className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-950">
                    {postSaveFailures.map((f) => (
                      <li key={f.key} className="list-inside list-disc">
                        <strong>{f.label}:</strong> {f.error}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="mt-2 text-xs text-slate-600">
                  Tienes información clínica o firmas sin guardar en esta consulta. Si sales ahora
                  se perderán.
                </p>
              )}
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDiscardOpen(false)}
                  className="min-h-[40px] rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white hover:bg-emerald-800"
                >
                  {hasUnresolvedPostSave ? 'Volver y reintentar' : 'Seguir editando'}
                </button>
                <button
                  type="button"
                  onClick={onCancel}
                  className="min-h-[40px] rounded-xl border border-red-200 bg-red-50 px-4 text-xs font-bold text-red-800 hover:bg-red-100"
                >
                  Descartar y cerrar
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
