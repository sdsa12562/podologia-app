import {
  AlertTriangle,
  Award,
  Banknote,
  Ban,
  Calculator,
  CheckCircle2,
  CreditCard,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileText,
  MessageCircle,
  Minus,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Save,
  Search,
  ShoppingBag,
  Star,
  Stethoscope,
  Trash2,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiClient } from '../api/client';
import { AnimatedCheckmark } from '../components/AnimatedCheckmark';
import { SkeletonKpiGrid, SkeletonTableRows } from '../components/Skeletons';
import { toast } from '../components/ToastProvider';
import { generateIdempotencyKey } from '../components/visit/visitHelpers';
import { useSlidingTabIndicator } from '../hooks/useSlidingTabIndicator';
import { getLoyaltyThreshold, subscribeLoyaltyThreshold } from '../utils/appPrefs';
import {
  clearPendingFinanceOp,
  getPendingFinanceOp,
  setPendingFinanceOp,
  type PendingFinanceOp,
} from '../utils/pendingFinanceOps';
import { saveDownloadedBlob } from '../utils/saveDownload';
import { openWhatsAppChat } from '../utils/whatsapp';
import type {
  CashRegisterReport,
  DebtPayment,
  Expense,
  InventoryItem,
  Patient,
  PaymentMethod,
  ServiceCatalogItem,
  SimplePaymentMethod,
  Ticket,
  TicketItemType,
  User,
} from '../types';

type BillingTab = 'pos' | 'cash' | 'debts' | 'services';

type PendingReconcileState =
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
  | { phase: 'uncertain'; pending: PendingFinanceOp; errorMessage: string };

const EXPENSE_CATEGORIES = [
  'Insumos clínicos',
  'Renta y servicios',
  'Mantenimiento y esterilización',
  'Sueldos y comisiones',
  'Publicidad / Confirmafy',
  'Otros gastos',
];

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function getLocalDateOffsetIso(offsetDays: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function getMonthStartIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

function formatMxn(amount: number): string {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
  }).format(amount);
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function sanitizeMoneyInput(raw: string): string {
  const normalized = raw.replace(',', '.').replace(/[^\d.]/g, '');
  const parts = normalized.split('.');
  if (parts.length <= 1) return normalized;
  return `${parts[0]}.${parts.slice(1).join('').slice(0, 2)}`;
}

function parseMoneyInput(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  if (!cleaned) return 0;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

interface CartLine {
  key: string;
  item_tipo: TicketItemType;
  reference_id: number | null;
  descripcion: string;
  cantidad: number;
  precio_unitario: number;
  maxStock?: number;
}

interface TicketPdfModalProps {
  ticket: Ticket;
  patientPhone?: string | null;
  onClose: () => void;
}

export function TicketPdfModal({ ticket, patientPhone, onClose }: TicketPdfModalProps) {
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  const [loading, setLoading] = useState(true);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    let active = true;
    let url: string | null = null;
    setLoading(true);
    setPdfError(null);
    apiClient
      .fetchTicketPdfBlob(ticket.id)
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setPdfBlob(blob);
        setPdfUrl(url);
      })
      .catch((err) => {
        if (active) {
          setPdfError(err instanceof Error ? err.message : 'No se pudo cargar el comprobante PDF.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [ticket.id]);

  async function handleDownload(): Promise<boolean> {
    if (!pdfBlob) return false;
    try {
      const result = await saveDownloadedBlob(pdfBlob, `${ticket.folio}.pdf`, {
        filterName: 'Documento PDF',
        extensions: ['pdf'],
      });
      if (result.status === 'saved') {
        toast.success(`Comprobante ${ticket.folio} guardado correctamente.`);
      } else if (result.status === 'handed_to_browser') {
        toast.info(`Comprobante ${ticket.folio} listo — elige dónde guardar el archivo.`);
      }
      return result.status !== 'canceled';
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo guardar el comprobante PDF.');
      return false;
    }
  }

  function handlePrint() {
    iframeRef.current?.contentWindow?.focus();
    iframeRef.current?.contentWindow?.print();
  }

  async function handleWhatsAppTicket() {
    const ok = await handleDownload();
    if (!ok) return;
    const msg = `Hola ${ticket.patient_nombres}, te compartimos tu comprobante de atención (${ticket.folio}) del ${ticket.fecha} en Cuidando Tus Pies por ${formatMxn(
      ticket.total
    )}. Adjunto encontrarás el PDF del ticket.`;
    openWhatsAppChat(patientPhone, msg);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <AnimatedCheckmark size={26} />
            <div>
              <h3 className="text-base font-extrabold text-slate-900">
                Comprobante {ticket.folio}
              </h3>
              <p className="text-xs text-slate-500">
                {ticket.patient_apellidos}, {ticket.patient_nombres} • Total: {formatMxn(ticket.total)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {pdfUrl && (
              <>
                <button
                  type="button"
                  onClick={handlePrint}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  <Printer className="h-4 w-4" />
                  <span>Imprimir</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownload()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800"
                >
                  <Download className="h-4 w-4" />
                  <span>Descargar PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleWhatsAppTicket()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#25D366] px-3.5 text-xs font-extrabold text-white shadow-sm hover:brightness-95"
                  title="Descarga el ticket PDF y abre WhatsApp con el mensaje listo para enviarlo"
                >
                  <MessageCircle className="h-4 w-4" />
                  <span>Enviar por WhatsApp</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
        <div className="flex-1 bg-slate-100">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm font-semibold text-slate-500">
              Cargando comprobante PDF...
            </div>
          ) : pdfUrl ? (
            <iframe
              ref={iframeRef}
              src={pdfUrl}
              title={ticket.folio}
              className="h-full w-full border-0"
            />
          ) : (
            <div className="p-6 text-center text-sm font-semibold text-red-700">
              {pdfError || 'No se pudo cargar el comprobante.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface BillingPageProps {
  currentUser: User;
  presetPatient?: {
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
    visitId?: number;
  } | null;
  onClearPresetPatient?: () => void;
  onOpenPatient: (patientId: number) => void;
}

export function BillingPage({
  currentUser,
  presetPatient,
  onClearPresetPatient,
  onOpenPatient,
}: BillingPageProps) {
  const isAdmin = currentUser.role === 'podologa';
  const [activeTab, setActiveTab] = useState<BillingTab>('pos');
  const { listRef: billingTabsRef, indicator: billingTabBar } = useSlidingTabIndicator(activeTab);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (notice) {
      toast.success(notice);
      setNotice(null);
    }
  }, [notice]);

  useEffect(() => {
    if (error) {
      toast.error(error);
    }
  }, [error]);

  // Catalogs
  const [services, setServices] = useState<ServiceCatalogItem[]>([]);
  const [products, setProducts] = useState<InventoryItem[]>([]);

  // POS state
  const [patientQuery, setPatientQuery] = useState('');
  const [patientResults, setPatientResults] = useState<Patient[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [useLoyaltyReward, setUseLoyaltyReward] = useState(false);
  const [useSaldoAFavor, setUseSaldoAFavor] = useState(false);
  const [descuentoInput, setDescuentoInput] = useState('');
  const [metodoPago, setMetodoPago] = useState<PaymentMethod>('efectivo');
  const [montoPagadoInput, setMontoPagadoInput] = useState('');
  const [mixEfectivo, setMixEfectivo] = useState('0');
  const [mixTarjeta, setMixTarjeta] = useState('0');
  const [mixTransferencia, setMixTransferencia] = useState('0');
  const [submittingTicket, setSubmittingTicket] = useState(false);
  const [viewingTicket, setViewingTicket] = useState<Ticket | null>(null);

  // Admin-only credit refund modal state (saldo_a_favor -> devolución trazable en caja)
  const [creditRefundModalOpen, setCreditRefundModalOpen] = useState(false);
  const [creditRefundMonto, setCreditRefundMonto] = useState('');
  const [creditRefundMetodo, setCreditRefundMetodo] = useState<SimplePaymentMethod>('efectivo');
  const [creditRefundMotivo, setCreditRefundMotivo] = useState('');
  const [savingCreditRefund, setSavingCreditRefund] = useState(false);
  const [creditRefundReconcile, setCreditRefundReconcile] = useState<PendingReconcileState>({
    phase: 'idle',
  });
  const creditRefundReconcileReqIdRef = useRef(0);
  const normalizedCreditRefundSignature = JSON.stringify({
    pid: selectedPatient?.id ?? null,
    montoCents: Math.round(round2(parseMoneyInput(creditRefundMonto)) * 100),
    metodo: creditRefundMetodo,
    motivo: creditRefundMotivo.trim(),
  });
  const creditRefundIdempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const pendingUncertainCreditRefundRef = useRef<{
    key: string;
    normalizedSignature: string;
  } | null>(null);
  const preserveCreditRefundKeyForSigRef = useRef<string | null>(null);
  useEffect(() => {
    // NEVER rotate creditRefundIdempotencyKeyRef while an uncertain transport failure is unresolved
    if (pendingUncertainCreditRefundRef.current) return;
    if (
      preserveCreditRefundKeyForSigRef.current !== null &&
      preserveCreditRefundKeyForSigRef.current === normalizedCreditRefundSignature
    ) {
      return;
    }
    preserveCreditRefundKeyForSigRef.current = null;
    creditRefundIdempotencyKeyRef.current = generateIdempotencyKey();
  }, [normalizedCreditRefundSignature]);

  // Cash register & expenses state
  const [fromDate, setFromDate] = useState(getLocalTodayIso());
  const [toDate, setToDate] = useState(getLocalTodayIso());
  const [cashReport, setCashReport] = useState<CashRegisterReport | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [loadingCash, setLoadingCash] = useState(false);
  const [exportingCash, setExportingCash] = useState<'pdf' | 'csv' | null>(null);
  const [voidingTicket, setVoidingTicket] = useState<Ticket | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidLinkedWarning, setVoidLinkedWarning] = useState<string | null>(null);
  const [voidExpectedAbonos, setVoidExpectedAbonos] = useState<{
    ids: number[];
    total: number;
  } | null>(null);
  const [voidConfirmedForceAbonos, setVoidConfirmedForceAbonos] = useState(false);
  const [voidOverflowWarning, setVoidOverflowWarning] = useState<{
    message: string;
    excessAmount: number;
  } | null>(null);
  const [voidUnallocatedResolution, setVoidUnallocatedResolution] = useState<'credit' | 'refund'>(
    'credit'
  );
  const [voidRefundMethod, setVoidRefundMethod] = useState<SimplePaymentMethod>('efectivo');
  const [submittingVoid, setSubmittingVoid] = useState(false);
  const [confirmDeleteExpense, setConfirmDeleteExpense] = useState<Expense | null>(null);
  const [deletingExpense, setDeletingExpense] = useState(false);
  const [confirmDeleteService, setConfirmDeleteService] = useState<ServiceCatalogItem | null>(null);
  const [deletingService, setDeletingService] = useState(false);

  // New expense form
  const [expCategory, setExpCategory] = useState(EXPENSE_CATEGORIES[0]);
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expMethod, setExpMethod] = useState<SimplePaymentMethod>('efectivo');
  const [savingExpense, setSavingExpense] = useState(false);

  // Debts & payments state
  const [debtPatients, setDebtPatients] = useState<Patient[]>([]);
  const [debtPayments, setDebtPayments] = useState<DebtPayment[]>([]);
  const [payingPatient, setPayingPatient] = useState<Patient | null>(null);
  const [abonoMonto, setAbonoMonto] = useState('');
  const [abonoMetodo, setAbonoMetodo] = useState<SimplePaymentMethod>('efectivo');
  const [abonoNota, setAbonoNota] = useState('');
  const [savingAbono, setSavingAbono] = useState(false);

  // Service catalog admin & inline POS procedure price edit (regular + VIP mode)
  const [newSvcName, setNewSvcName] = useState('');
  const [newSvcPrice, setNewSvcPrice] = useState('');
  const [newSvcVipPrice, setNewSvcVipPrice] = useState('');
  const [savingSvc, setSavingSvc] = useState(false);
  const [editingSvcId, setEditingSvcId] = useState<number | null>(null);
  const [editSvcName, setEditSvcName] = useState('');
  const [editSvcPrice, setEditSvcPrice] = useState('');
  const [editSvcVipPrice, setEditSvcVipPrice] = useState('');
  const [posEditingSvcId, setPosEditingSvcId] = useState<number | null>(null);
  const [posEditPrice, setPosEditPrice] = useState('');
  const [vipPriceMode, setVipPriceMode] = useState(false);

  const loadCatalogs = useCallback(async () => {
    try {
      const [svcs, inv] = await Promise.all([
        apiClient.listServices(true),
        apiClient.listInventory({ tipo: 'producto_venta' }),
      ]);
      setServices(svcs);
      setProducts(inv.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar servicios y productos.');
    }
  }, []);

  const loadCashData = useCallback(async () => {
    setLoadingCash(true);
    setError(null);
    try {
      const [report, tks, exps] = await Promise.all([
        apiClient.getCashRegisterReport(fromDate, toDate),
        apiClient.listTickets({ from: fromDate, to: toDate }),
        apiClient.listExpenses({ from: fromDate, to: toDate }),
      ]);
      setCashReport(report);
      setTickets(tks);
      setExpenses(exps);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el corte de caja.');
    } finally {
      setLoadingCash(false);
    }
  }, [fromDate, toDate]);

  const loadDebtsData = useCallback(async () => {
    setError(null);
    try {
      const [patientsRes, paymentsRes] = await Promise.all([
        apiClient.listPatients({ filter: 'debt' }),
        apiClient.listDebtPayments(),
      ]);
      setDebtPatients(patientsRes.patients);
      setDebtPayments(paymentsRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar los adeudos.');
    }
  }, []);

  useEffect(() => {
    void loadCatalogs();
  }, [loadCatalogs]);

  useEffect(() => {
    if (!presetPatient) return;
    let active = true;
    apiClient
      .getPatient(presetPatient.id)
      .then((fullPatient) => {
        if (active) {
          setSelectedPatient(fullPatient);
          setActiveTab('pos');
        }
      })
      .catch(() => {
        // ignore
      });
    return () => {
      active = false;
    };
  }, [presetPatient]);

  useEffect(() => {
    if (activeTab === 'cash') {
      void loadCashData();
    } else if (activeTab === 'debts') {
      void loadDebtsData();
    }
  }, [activeTab, loadCashData, loadDebtsData]);

  // Live patient search for POS
  useEffect(() => {
    if (selectedPatient) {
      setPatientResults([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      apiClient
        .listPatients({ q: patientQuery.trim() || undefined })
        .then((res) => {
          if (active) setPatientResults(res.patients.slice(0, 8));
        })
        .catch(() => {
          if (active) setPatientResults([]);
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [patientQuery, selectedPatient]);

  const [loyaltyThreshold, setLoyaltyThresholdState] = useState<number>(() => getLoyaltyThreshold());
  useEffect(() => subscribeLoyaltyThreshold(setLoyaltyThresholdState), []);

  const isSelectedPatientLoyaltyEligible = Boolean(
    selectedPatient &&
      (selectedPatient.recompensa_disponible === 1 ||
        selectedPatient.contador_lealtad >= loyaltyThreshold)
  );
  const hasServiceInCart = cart.some((l) => l.item_tipo === 'servicio');

  // Auto-enable Loyalty reward for Admin whenever an eligible patient is selected & reset saldo a favor toggle on patient switch
  useEffect(() => {
    const enable = isAdmin && isSelectedPatientLoyaltyEligible;
    setUseLoyaltyReward(enable);
    setUseSaldoAFavor(false);
    if (enable) {
      setDescuentoInput('');
    }
  }, [isAdmin, selectedPatient?.id, isSelectedPatientLoyaltyEligible]);

  // Cart totals (when Loyalty 6+1 is active, ALL clinical services are $0.00; inventory products keep normal price)
  const effectiveLinePrice = (line: CartLine) =>
    useLoyaltyReward &&
    isSelectedPatientLoyaltyEligible &&
    hasServiceInCart &&
    line.item_tipo === 'servicio'
      ? 0
      : line.precio_unitario;
  const subtotal = round2(
    cart.reduce((sum, l) => sum + l.cantidad * effectiveLinePrice(l), 0)
  );
  const rawDescuento = round2(parseMoneyInput(descuentoInput));
  const descuento = round2(Math.min(subtotal, rawDescuento));
  const total = round2(Math.max(0, subtotal - descuento));
  const availableSaldoAFavor = round2(Math.max(0, selectedPatient?.saldo_a_favor ?? 0));
  const appliedSaldoAFavor =
    useSaldoAFavor && availableSaldoAFavor > 0
      ? round2(Math.min(availableSaldoAFavor, total))
      : 0;
  const netDue = round2(Math.max(0, total - appliedSaldoAFavor));
  const montoRecibido =
    montoPagadoInput.trim() === ''
      ? netDue
      : round2(parseMoneyInput(montoPagadoInput));
  const montoPagado = round2(Math.min(netDue, montoRecibido));
  const cambio = round2(Math.max(0, montoRecibido - netDue));
  const saldoGenerado = round2(Math.max(0, netDue - montoPagado));

  // Keep mixed payment breakdown aligned when total/discount changes and user hasn't split yet
  useEffect(() => {
    if (metodoPago !== 'mixto') return;
    if (montoPagado <= 0) {
      setMixEfectivo('0');
      setMixTarjeta('0');
      setMixTransferencia('0');
      return;
    }
    const tj = parseMoneyInput(mixTarjeta);
    const tr = parseMoneyInput(mixTransferencia);
    if (tj === 0 && tr === 0) {
      setMixEfectivo(montoPagado.toFixed(2));
    }
  }, [metodoPago, montoPagado, mixTarjeta, mixTransferencia]);

  function getEffectiveServicePrice(svc: ServiceCatalogItem, pat: Patient | null): number {
    if (pat?.es_vip === 1) {
      if (svc.precio_vip !== null && svc.precio_vip !== undefined && svc.precio_vip >= 0) {
        return svc.precio_vip;
      }
      if (pat.precio_congelado_vip !== null && pat.precio_congelado_vip >= 0) {
        return pat.precio_congelado_vip;
      }
    }
    return svc.precio_base;
  }

  // When selecting/changing a patient, automatically update any treatments already in cart to VIP/regular prices (NOT products)
  useEffect(() => {
    if (services.length === 0) return;
    setCart((prev) =>
      prev.map((line) => {
        if (line.item_tipo !== 'servicio' || !line.reference_id) return line;
        const svc = services.find((s) => s.id === line.reference_id);
        if (!svc) return line;
        const nextPrice = getEffectiveServicePrice(svc, selectedPatient);
        const isVipApplied =
          selectedPatient?.es_vip === 1 &&
          (svc.precio_vip !== null || selectedPatient.precio_congelado_vip !== null);
        return {
          ...line,
          descripcion: isVipApplied ? `${svc.nombre} (Tarifa VIP)` : svc.nombre,
          precio_unitario: nextPrice,
        };
      })
    );
  }, [selectedPatient, services]);

  function addServiceToCart(svc: ServiceCatalogItem) {
    const isVipApplied =
      selectedPatient?.es_vip === 1 &&
      ((svc.precio_vip !== null && svc.precio_vip !== undefined) ||
        (selectedPatient.precio_congelado_vip !== null &&
          selectedPatient.precio_congelado_vip >= 0));
    const unitPrice = getEffectiveServicePrice(svc, selectedPatient);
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

  async function handleSavePosServicePrice(svc: ServiceCatalogItem) {
    const trimmed = posEditPrice.trim();
    if (vipPriceMode && trimmed === '') {
      // Allow clearing special VIP price back to default
      setError(null);
      setSavingSvc(true);
      try {
        await apiClient.updateService(svc.id, { precio_vip: null });
        setPosEditingSvcId(null);
        setNotice(`Precio VIP de "${svc.nombre}" restablecido al precio regular.`);
        await loadCatalogs();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No se pudo actualizar el precio VIP.');
      } finally {
        setSavingSvc(false);
      }
      return;
    }

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setError('Ingresa un precio válido mayor o igual a 0.');
      return;
    }
    setError(null);
    setSavingSvc(true);
    try {
      const updated = await apiClient.updateService(
        svc.id,
        vipPriceMode ? { precio_vip: round2(parsed) } : { precio_base: round2(parsed) }
      );
      setPosEditingSvcId(null);
      setNotice(
        vipPriceMode
          ? `Precio VIP de "${updated.nombre}" actualizado a ${formatMxn(updated.precio_vip ?? updated.precio_base)}.`
          : `Precio regular de "${updated.nombre}" actualizado a ${formatMxn(updated.precio_base)}.`
      );
      await loadCatalogs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el precio.');
    } finally {
      setSavingSvc(false);
    }
  }

  // v1.6.17 #2: Normalize checkout signature strictly in integer centavos (never raw strings like "150" vs "150.00")
  // and keep pendingUncertainCheckoutRef across dropped responses so reformatting or editing amounts
  // after an interrupted response NEVER creates a duplicate ticket!
  const normalizedCheckoutSignature = JSON.stringify({
    pid: selectedPatient?.id ?? null,
    cart: cart.map((l) => [
      l.item_tipo,
      l.reference_id ?? null,
      l.descripcion,
      l.cantidad,
      Math.round(effectiveLinePrice(l) * 100),
    ]),
    discCents: Math.round(descuento * 100),
    paidCents: Math.round(montoPagado * 100),
    method: metodoPago,
    loyalty: Boolean(
      isAdmin && useLoyaltyReward && isSelectedPatientLoyaltyEligible && hasServiceInCart
    ),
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
    // NEVER rotate checkoutIdempotencyKeyRef while an uncertain transport failure is unresolved
    if (pendingUncertainCheckoutRef.current) return;
    checkoutIdempotencyKeyRef.current = generateIdempotencyKey();
  }, [normalizedCheckoutSignature]);

  async function reconcilePendingCreditRefund(targetPatient: Patient, pending: PendingFinanceOp) {
    const reqId = ++creditRefundReconcileReqIdRef.current;
    setCreditRefundReconcile({ phase: 'checking', pending });
    setError(null);
    try {
      const recovered = await apiClient.getCreditRefundByIdempotencyKey(pending.key);
      if (reqId !== creditRefundReconcileReqIdRef.current) return;
      if (recovered) {
        clearPendingFinanceOp('credit_refund', targetPatient.id);
        pendingUncertainCreditRefundRef.current = null;
        preserveCreditRefundKeyForSigRef.current = null;
        creditRefundIdempotencyKeyRef.current = generateIdempotencyKey();
        const remainingCredit = round2(Math.max(0, recovered.patient.saldo_a_favor ?? 0));
        setSelectedPatient(recovered.patient);
        setCreditRefundMonto(remainingCredit > 0 ? remainingCredit.toFixed(2) : '');
        setCreditRefundMotivo('');
        setCreditRefundReconcile({
          phase: 'recovered',
          amount: recovered.adjustment.monto,
          method: recovered.adjustment.metodo_pago,
          remainingBalance: remainingCredit,
          notaOrMotivo: recovered.adjustment.motivo ?? pending.notaOrMotivo,
        });
        void Promise.all([loadCashData(), loadDebtsData()]);
        return;
      }

      // Case B: Confirmed 404 (server never saved the previous refund attempt)
      clearPendingFinanceOp('credit_refund', targetPatient.id);
      pendingUncertainCreditRefundRef.current = null;
      creditRefundIdempotencyKeyRef.current = pending.key;
      preserveCreditRefundKeyForSigRef.current = pending.normalizedSignature;
      setCreditRefundMonto(pending.monto.toFixed(2));
      setCreditRefundMetodo(pending.metodo);
      setCreditRefundMotivo(pending.notaOrMotivo);
      setCreditRefundReconcile({ phase: 'not_saved', pending });
      void apiClient
        .getPatient(targetPatient.id)
        .then((fresh) => {
          if (reqId === creditRefundReconcileReqIdRef.current) {
            setSelectedPatient((prev) => (prev && prev.id === fresh.id ? fresh : prev));
          }
        })
        .catch(() => undefined);
    } catch (err) {
      if (reqId !== creditRefundReconcileReqIdRef.current) return;
      // Case C: Lookup unavailable -> preserve key & show explicit uncertainty panel
      creditRefundIdempotencyKeyRef.current = pending.key;
      pendingUncertainCreditRefundRef.current = {
        key: pending.key,
        normalizedSignature: pending.normalizedSignature,
      };
      setCreditRefundMonto(pending.monto.toFixed(2));
      setCreditRefundMetodo(pending.metodo);
      setCreditRefundMotivo(pending.notaOrMotivo);
      setCreditRefundReconcile({
        phase: 'uncertain',
        pending,
        errorMessage:
          err instanceof Error
            ? err.message
            : 'No se pudo consultar el estado de la devolución anterior.',
      });
    }
  }

  function openCreditRefundModal() {
    if (!selectedPatient || !isAdmin) return;
    setError(null);
    const pending = getPendingFinanceOp('credit_refund', selectedPatient.id);
    setCreditRefundModalOpen(true);
    if (pending) {
      creditRefundIdempotencyKeyRef.current = pending.key;
      pendingUncertainCreditRefundRef.current = {
        key: pending.key,
        normalizedSignature: pending.normalizedSignature,
      };
      setCreditRefundMonto(pending.monto.toFixed(2));
      setCreditRefundMetodo(pending.metodo);
      setCreditRefundMotivo(pending.notaOrMotivo);
      void reconcilePendingCreditRefund(selectedPatient, pending);
      return;
    }

    const reqId = ++creditRefundReconcileReqIdRef.current;
    pendingUncertainCreditRefundRef.current = null;
    preserveCreditRefundKeyForSigRef.current = null;
    creditRefundIdempotencyKeyRef.current = generateIdempotencyKey();
    setCreditRefundReconcile({ phase: 'idle' });
    const cachedCreditStr = round2(Math.max(0, selectedPatient.saldo_a_favor ?? 0)).toFixed(2);
    setCreditRefundMonto(cachedCreditStr);
    setCreditRefundMetodo('efectivo');
    setCreditRefundMotivo('');

    // Background refresh to avoid displaying a stale credit balance
    const targetId = selectedPatient.id;
    void apiClient
      .getPatient(targetId)
      .then((fresh) => {
        if (reqId !== creditRefundReconcileReqIdRef.current) return;
        setSelectedPatient((prev) => (prev && prev.id === fresh.id ? fresh : prev));
        const freshCreditStr = round2(Math.max(0, fresh.saldo_a_favor ?? 0)).toFixed(2);
        setCreditRefundMonto((prev) => (prev === cachedCreditStr ? freshCreditStr : prev));
      })
      .catch(() => undefined);
  }

  function closeCreditRefundModal() {
    // NEVER clear pendingFinanceOps on cancel/close so reopening reconciles the unresolved key
    creditRefundReconcileReqIdRef.current++;
    setCreditRefundModalOpen(false);
    setCreditRefundReconcile({ phase: 'idle' });
  }

  async function handleConfirmCreditRefund(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedPatient || !isAdmin) return;
    setSavingCreditRefund(true);
    setError(null);
    try {
      // v1.6.18 + v1.6.19: Check read-only whether an uncertain refund already committed before sending POST.
      const activePending =
        pendingUncertainCreditRefundRef.current ??
        getPendingFinanceOp('credit_refund', selectedPatient.id);
      if (activePending) {
        const recovered = await apiClient.getCreditRefundByIdempotencyKey(activePending.key);
        if (recovered) {
          clearPendingFinanceOp('credit_refund', selectedPatient.id);
          pendingUncertainCreditRefundRef.current = null;
          preserveCreditRefundKeyForSigRef.current = null;
          creditRefundIdempotencyKeyRef.current = generateIdempotencyKey();
          setSelectedPatient(recovered.patient);
          setCreditRefundModalOpen(false);
          setCreditRefundReconcile({ phase: 'idle' });
          setCreditRefundMonto('');
          setCreditRefundMotivo('');
          if (activePending.normalizedSignature !== normalizedCreditRefundSignature) {
            toast.warning(
              'Se recuperó la devolución de saldo a favor registrada antes de la interrupción para evitar duplicarla.'
            );
          } else {
            toast.info('Devolución de saldo a favor recuperada correctamente.');
          }
          await Promise.all([loadCashData(), loadDebtsData()]);
          return;
        }
        // Confirmed 404 (never committed): clear lock & rotate only if normalized payload genuinely changed
        clearPendingFinanceOp('credit_refund', selectedPatient.id);
        pendingUncertainCreditRefundRef.current = null;
        preserveCreditRefundKeyForSigRef.current = null;
        if (activePending.normalizedSignature !== normalizedCreditRefundSignature) {
          creditRefundIdempotencyKeyRef.current = generateIdempotencyKey();
        }
      }

      const monto = round2(parseMoneyInput(creditRefundMonto));
      if (monto <= 0) {
        setError('Ingresa un monto de devolución mayor a $0.00.');
        return;
      }
      if (monto > availableSaldoAFavor + 0.001) {
        setError(
          `El monto (${formatMxn(monto)}) excede el saldo a favor disponible (${formatMxn(availableSaldoAFavor)}).`
        );
        return;
      }
      if (creditRefundMotivo.trim().length < 3) {
        setError('Escribe un motivo de devolución (mínimo 3 caracteres).');
        return;
      }

      const pendingOp: PendingFinanceOp = {
        key: creditRefundIdempotencyKeyRef.current,
        patientId: selectedPatient.id,
        normalizedSignature: normalizedCreditRefundSignature,
        monto,
        metodo: creditRefundMetodo,
        notaOrMotivo: creditRefundMotivo.trim(),
        createdAt: Date.now(),
      };
      pendingUncertainCreditRefundRef.current = {
        key: pendingOp.key,
        normalizedSignature: pendingOp.normalizedSignature,
      };
      setPendingFinanceOp('credit_refund', pendingOp);

      const res = await apiClient.refundPatientCredit(selectedPatient.id, {
        monto,
        metodo_pago: creditRefundMetodo,
        motivo: creditRefundMotivo.trim(),
        fecha: getLocalTodayIso(),
        idempotency_key: creditRefundIdempotencyKeyRef.current,
      });
      clearPendingFinanceOp('credit_refund', selectedPatient.id);
      pendingUncertainCreditRefundRef.current = null;
      preserveCreditRefundKeyForSigRef.current = null;
      creditRefundIdempotencyKeyRef.current = generateIdempotencyKey();
      setSelectedPatient(res.patient);
      setCreditRefundModalOpen(false);
      setCreditRefundReconcile({ phase: 'idle' });
      setCreditRefundMonto('');
      setCreditRefundMotivo('');
      setNotice(
        `Devolución de saldo a favor registrada por ${formatMxn(monto)} (${creditRefundMetodo}).`
      );
      await Promise.all([loadCashData(), loadDebtsData()]);
    } catch (err) {
      if (err instanceof ApiError && [400, 403, 404, 409].includes(err.status)) {
        clearPendingFinanceOp('credit_refund', selectedPatient.id);
        pendingUncertainCreditRefundRef.current = null;
      }
      setError(
        err instanceof Error ? err.message : 'No se pudo registrar la devolución de saldo a favor.'
      );
    } finally {
      setSavingCreditRefund(false);
    }
  }

  function handleToggleLoyalty(checked: boolean) {
    setUseLoyaltyReward(checked);
    if (checked) {
      setDescuentoInput('');
    }
  }

  async function handleEmitTicket(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (!selectedPatient) {
      setError('Selecciona un paciente antes de registrar el cobro.');
      return;
    }
    if (cart.length === 0) {
      setError(
        vipPriceMode
          ? 'Sal del modo "Editando precios VIP" y toca un servicio o producto para agregarlo al cobro.'
          : 'Agrega al menos un servicio o producto antes de registrar el cobro.'
      );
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
          `En pago mixto, la suma asignada (${formatMxn(sumMix)}) debe coincidir exactamente al centavo con el monto pagado (${formatMxn(montoPagado)}). Usa "Cuadrar exacto" o ajusta los montos.`
        );
        return;
      }
    }

    setSubmittingTicket(true);
    try {
      // v1.6.17 #2: If a previous submission failed with an uncertain transport/5xx error,
      // check read-only whether the server already committed that key before sending a new POST!
      if (pendingUncertainCheckoutRef.current) {
        const pending = pendingUncertainCheckoutRef.current;
        const recovered = await apiClient.getTicketByIdempotencyKey(pending.key);
        if (recovered) {
          pendingUncertainCheckoutRef.current = null;
          checkoutIdempotencyKeyRef.current = generateIdempotencyKey();
          setSelectedPatient(recovered.patient);
          setCart([]);
          setUseLoyaltyReward(false);
          setUseSaldoAFavor(false);
          setDescuentoInput('');
          setMontoPagadoInput('');
          setMixEfectivo('0');
          setMixTarjeta('0');
          setMixTransferencia('0');
          setViewingTicket(recovered.ticket);
          if (pending.normalizedSignature !== normalizedCheckoutSignature) {
            toast.warning(
              `Se recuperó el comprobante existente (${recovered.ticket.folio}) registrado antes de la interrupción para evitar doble cobro.`
            );
          } else {
            toast.info(`Comprobante ${recovered.ticket.folio} recuperado correctamente.`);
          }
          await loadCatalogs();
          return;
        }
        // Confirmed 404 (never saved on server): clear pending lock & rotate only if payload genuinely changed
        pendingUncertainCheckoutRef.current = null;
        if (pending.normalizedSignature !== normalizedCheckoutSignature) {
          checkoutIdempotencyKeyRef.current = generateIdempotencyKey();
        }
      }

      pendingUncertainCheckoutRef.current = {
        key: checkoutIdempotencyKeyRef.current,
        normalizedSignature: normalizedCheckoutSignature,
      };

      const { ticket, patient, pdf_warning } = await apiClient.createTicket({
        patient_id: selectedPatient.id,
        visit_id:
          presetPatient && presetPatient.id === selectedPatient.id
            ? presetPatient.visitId ?? null
            : null,
        fecha: getLocalTodayIso(),
        items: cart.map((l) => ({
          item_tipo: l.item_tipo,
          reference_id: l.reference_id,
          descripcion: l.descripcion,
          cantidad: l.cantidad,
          precio_unitario: effectiveLinePrice(l),
        })),
        descuento,
        uso_recompensa_lealtad:
          isAdmin && useLoyaltyReward && isSelectedPatientLoyaltyEligible && hasServiceInCart,
        usar_saldo_a_favor: useSaldoAFavor && availableSaldoAFavor > 0,
        monto_pagado: montoPagado,
        metodo_pago: metodoPago,
        desglose_pago:
          metodoPago === 'mixto'
            ? {
                efectivo: mixEf,
                tarjeta: mixTj,
                transferencia: mixTr,
              }
            : undefined,
        idempotency_key: checkoutIdempotencyKeyRef.current,
      });

      pendingUncertainCheckoutRef.current = null;
      checkoutIdempotencyKeyRef.current = generateIdempotencyKey();
      if (pdf_warning) {
        toast.info('Cobro registrado. El comprobante PDF se regenerará al abrirlo.');
      }
      setSelectedPatient(patient);
      setCart([]);
      setUseLoyaltyReward(false);
      setUseSaldoAFavor(false);
      setDescuentoInput('');
      setMontoPagadoInput('');
      setMixEfectivo('0');
      setMixTarjeta('0');
      setMixTransferencia('0');
      setViewingTicket(ticket);
      setNotice(`Cobro ${ticket.folio} registrado por ${formatMxn(ticket.monto_pagado)}.`);
      await loadCatalogs();
    } catch (err) {
      // Clear uncertain lock ONLY on definitive 4xx client/business rejections; keep it on network/5xx errors
      if (err instanceof ApiError && [400, 403, 404, 409].includes(err.status)) {
        pendingUncertainCheckoutRef.current = null;
      }
      setError(err instanceof Error ? err.message : 'No se pudo registrar el cobro.');
    } finally {
      setSubmittingTicket(false);
    }
  }

  const normalizedExpenseSignature = JSON.stringify({
    cat: expCategory,
    desc: expDesc.trim(),
    montoCents: Math.round(round2(parseMoneyInput(expAmount)) * 100),
    metodo: expMethod,
  });
  const expenseIdempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const pendingUncertainExpenseRef = useRef<{
    key: string;
    normalizedSignature: string;
  } | null>(null);
  useEffect(() => {
    // NEVER rotate expenseIdempotencyKeyRef while an uncertain transport failure is unresolved
    if (pendingUncertainExpenseRef.current) return;
    expenseIdempotencyKeyRef.current = generateIdempotencyKey();
  }, [normalizedExpenseSignature]);

  async function handleCreateExpense(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSavingExpense(true);
    try {
      // v1.6.18: Check read-only whether a prior uncertain expense POST was already committed
      if (pendingUncertainExpenseRef.current) {
        const pending = pendingUncertainExpenseRef.current;
        const recovered = await apiClient.getExpenseByIdempotencyKey(pending.key);
        if (recovered) {
          pendingUncertainExpenseRef.current = null;
          expenseIdempotencyKeyRef.current = generateIdempotencyKey();
          setExpDesc('');
          setExpAmount('');
          if (pending.normalizedSignature !== normalizedExpenseSignature) {
            toast.warning(
              `Se recuperó el gasto existente ("${recovered.expense.descripcion}" por ${formatMxn(recovered.expense.monto)}) registrado antes de la interrupción para evitar duplicarlo.`
            );
          } else {
            toast.info(
              `Gasto "${recovered.expense.descripcion}" (${formatMxn(recovered.expense.monto)}) recuperado correctamente.`
            );
          }
          await loadCashData();
          return;
        }
        pendingUncertainExpenseRef.current = null;
        if (pending.normalizedSignature !== normalizedExpenseSignature) {
          expenseIdempotencyKeyRef.current = generateIdempotencyKey();
        }
      }

      const monto = round2(parseMoneyInput(expAmount));
      if (!expDesc.trim()) {
        setError('Escribe una descripción del gasto.');
        return;
      }
      if (monto <= 0) {
        setError('Ingresa un monto de gasto mayor a $0.00.');
        return;
      }

      pendingUncertainExpenseRef.current = {
        key: expenseIdempotencyKeyRef.current,
        normalizedSignature: normalizedExpenseSignature,
      };

      await apiClient.createExpense({
        fecha: getLocalTodayIso(),
        categoria: expCategory,
        descripcion: expDesc.trim(),
        monto,
        metodo_pago: expMethod,
        idempotency_key: expenseIdempotencyKeyRef.current,
      });
      pendingUncertainExpenseRef.current = null;
      expenseIdempotencyKeyRef.current = generateIdempotencyKey();
      setExpDesc('');
      setExpAmount('');
      await loadCashData();
    } catch (err) {
      if (err instanceof ApiError && [400, 403, 404, 409].includes(err.status)) {
        pendingUncertainExpenseRef.current = null;
      }
      setError(err instanceof Error ? err.message : 'No se pudo registrar el gasto.');
    } finally {
      setSavingExpense(false);
    }
  }

  async function handleConfirmDeleteExpense() {
    if (!confirmDeleteExpense) return;
    setError(null);
    setDeletingExpense(true);
    try {
      await apiClient.deleteExpense(confirmDeleteExpense.id);
      setConfirmDeleteExpense(null);
      setNotice('Gasto eliminado correctamente.');
      await loadCashData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el gasto.');
    } finally {
      setDeletingExpense(false);
    }
  }

  async function handleConfirmDeleteService() {
    if (!confirmDeleteService) return;
    setError(null);
    setDeletingService(true);
    try {
      await apiClient.deleteService(confirmDeleteService.id);
      setConfirmDeleteService(null);
      setNotice(`Servicio "${confirmDeleteService.nombre}" eliminado del catálogo.`);
      await loadCatalogs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el servicio.');
    } finally {
      setDeletingService(false);
    }
  }

  async function handleExportCash(kind: 'pdf' | 'csv') {
    setError(null);
    setExportingCash(kind);
    try {
      const blob =
        kind === 'pdf'
          ? await apiClient.fetchCashRegisterPdfBlob(fromDate, toDate)
          : await apiClient.fetchCashRegisterCsvBlob(fromDate, toDate);
      const filename = `Corte-de-Caja-${fromDate}_a_${toDate}.${kind}`;
      const result = await saveDownloadedBlob(blob, filename, {
        filterName: kind === 'pdf' ? 'Documento PDF' : 'Excel (CSV)',
        extensions: [kind],
      });
      if (result.status === 'saved') {
        const msg =
          kind === 'pdf'
            ? `Corte de caja PDF guardado correctamente (${fromDate} a ${toDate}).`
            : `Corte de caja Excel (CSV) guardado correctamente (${fromDate} a ${toDate}).`;
        setNotice(msg);
        toast.success(msg);
      } else if (result.status === 'handed_to_browser') {
        toast.info(
          kind === 'pdf'
            ? 'Corte de caja PDF listo — elige dónde guardar el archivo.'
            : 'Corte de caja Excel (CSV) listo — elige dónde guardar el archivo.'
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo exportar el corte de caja.');
    } finally {
      setExportingCash(null);
    }
  }

  const [abonoReconcile, setAbonoReconcile] = useState<PendingReconcileState>({ phase: 'idle' });
  const abonoReconcileReqIdRef = useRef(0);
  const normalizedAbonoSignature = JSON.stringify({
    pid: payingPatient?.id ?? null,
    montoCents: Math.round(round2(parseMoneyInput(abonoMonto)) * 100),
    metodo: abonoMetodo,
    nota: abonoNota.trim(),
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
    setError(null);
    try {
      const recovered = await apiClient.getDebtPaymentByIdempotencyKey(pending.key);
      if (reqId !== abonoReconcileReqIdRef.current) return;
      if (recovered) {
        clearPendingFinanceOp('abono', targetPatient.id);
        pendingUncertainAbonoRef.current = null;
        preserveAbonoKeyForSigRef.current = null;
        abonoIdempotencyKeyRef.current = generateIdempotencyKey();
        const remainingDebt = round2(Math.max(0, recovered.saldo_pendiente));
        setPayingPatient((prev) =>
          prev && prev.id === targetPatient.id ? { ...prev, saldo_pendiente: remainingDebt } : prev
        );
        setSelectedPatient((prev) =>
          prev && prev.id === targetPatient.id ? { ...prev, saldo_pendiente: remainingDebt } : prev
        );
        setAbonoMonto(remainingDebt > 0 ? remainingDebt.toFixed(2) : '');
        setAbonoNota('');
        setAbonoReconcile({
          phase: 'recovered',
          amount: recovered.payment.monto,
          method: recovered.payment.metodo_pago,
          remainingBalance: remainingDebt,
          notaOrMotivo: recovered.payment.nota ?? pending.notaOrMotivo,
        });
        void Promise.all([loadDebtsData(), loadCashData()]);
        return;
      }

      // Case B: Confirmed 404 (server never saved the previous abono attempt)
      clearPendingFinanceOp('abono', targetPatient.id);
      pendingUncertainAbonoRef.current = null;
      abonoIdempotencyKeyRef.current = pending.key;
      preserveAbonoKeyForSigRef.current = pending.normalizedSignature;
      setAbonoMonto(pending.monto.toFixed(2));
      setAbonoMetodo(pending.metodo);
      setAbonoNota(pending.notaOrMotivo);
      setAbonoReconcile({ phase: 'not_saved', pending });
      void apiClient
        .getPatient(targetPatient.id)
        .then((fresh) => {
          if (reqId === abonoReconcileReqIdRef.current) {
            setPayingPatient((prev) => (prev && prev.id === fresh.id ? fresh : prev));
          }
        })
        .catch(() => undefined);
    } catch (err) {
      if (reqId !== abonoReconcileReqIdRef.current) return;
      // Case C: Lookup unavailable -> keep key persisted and display explicit uncertainty panel
      abonoIdempotencyKeyRef.current = pending.key;
      pendingUncertainAbonoRef.current = {
        key: pending.key,
        normalizedSignature: pending.normalizedSignature,
      };
      setAbonoMonto(pending.monto.toFixed(2));
      setAbonoMetodo(pending.metodo);
      setAbonoNota(pending.notaOrMotivo);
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

  function openAbonoModal(targetPatient: Patient) {
    setError(null);
    setPayingPatient(targetPatient);
    const pending = getPendingFinanceOp('abono', targetPatient.id);
    if (pending) {
      abonoIdempotencyKeyRef.current = pending.key;
      pendingUncertainAbonoRef.current = {
        key: pending.key,
        normalizedSignature: pending.normalizedSignature,
      };
      setAbonoMonto(pending.monto.toFixed(2));
      setAbonoMetodo(pending.metodo);
      setAbonoNota(pending.notaOrMotivo);
      void reconcilePendingAbono(targetPatient, pending);
      return;
    }

    const reqId = ++abonoReconcileReqIdRef.current;
    pendingUncertainAbonoRef.current = null;
    preserveAbonoKeyForSigRef.current = null;
    abonoIdempotencyKeyRef.current = generateIdempotencyKey();
    setAbonoReconcile({ phase: 'idle' });
    const cachedDebtStr = round2(Math.max(0, targetPatient.saldo_pendiente)).toFixed(2);
    setAbonoMonto(cachedDebtStr);
    setAbonoMetodo('efectivo');
    setAbonoNota('');

    // Background refresh to prevent stale balance if debt was paid from Expediente
    void apiClient
      .getPatient(targetPatient.id)
      .then((fresh) => {
        if (reqId !== abonoReconcileReqIdRef.current) return;
        setPayingPatient((prev) => (prev && prev.id === fresh.id ? fresh : prev));
        const freshDebtStr = round2(Math.max(0, fresh.saldo_pendiente)).toFixed(2);
        setAbonoMonto((prev) => (prev === cachedDebtStr ? freshDebtStr : prev));
      })
      .catch(() => undefined);
  }

  function closeAbonoModal() {
    // NEVER clear pendingFinanceOps on cancel/close so reopening reconciles the unresolved key
    abonoReconcileReqIdRef.current++;
    setPayingPatient(null);
    setAbonoReconcile({ phase: 'idle' });
  }

  function resetVoidModalState() {
    setVoidingTicket(null);
    setVoidReason('');
    setVoidLinkedWarning(null);
    setVoidExpectedAbonos(null);
    setVoidConfirmedForceAbonos(false);
    setVoidOverflowWarning(null);
    setVoidUnallocatedResolution('credit');
    setVoidRefundMethod('efectivo');
  }

  async function handleConfirmVoidTicket(
    event: React.FormEvent,
    options?: {
      forceReverseAbonos?: boolean;
      useOverflowResolution?: boolean;
    }
  ) {
    event.preventDefault();
    if (!voidingTicket) return;
    if (voidReason.trim().length < 3) {
      setError('Escribe un motivo de cancelación (mínimo 3 caracteres).');
      return;
    }
    const forceReverseAbonos = Boolean(options?.forceReverseAbonos || voidConfirmedForceAbonos);
    const sendOverflowResolution = Boolean(options?.useOverflowResolution && voidOverflowWarning);

    setSubmittingVoid(true);
    setError(null);
    if (!forceReverseAbonos && !sendOverflowResolution) {
      setVoidLinkedWarning(null);
      setVoidExpectedAbonos(null);
      setVoidOverflowWarning(null);
    }
    try {
      await apiClient.voidTicket(voidingTicket.id, voidReason.trim(), forceReverseAbonos, {
        ...(forceReverseAbonos && voidExpectedAbonos
          ? {
              expected_abono_ids: voidExpectedAbonos.ids,
              expected_abonos_total: voidExpectedAbonos.total,
            }
          : {}),
        ...(sendOverflowResolution
          ? {
              unallocated_resolution: voidUnallocatedResolution,
              ...(voidUnallocatedResolution === 'refund'
                ? { unallocated_refund_method: voidRefundMethod }
                : {}),
            }
          : {}),
      });
      setNotice(
        `Comprobante ${voidingTicket.folio} anulado correctamente (PDF sellado como CANCELADO, stock, saldo y bitácora actualizados).`
      );
      resetVoidModalState();
      await Promise.all([loadCashData(), loadCatalogs()]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo anular el comprobante.';
      const errData = err instanceof ApiError ? err.data : undefined;
      const linkedIds = Array.isArray(errData?.linkedAbonoIds)
        ? (errData.linkedAbonoIds as unknown[])
            .map((id) => Number(id))
            .filter((n) => Number.isInteger(n) && n > 0)
        : null;
      const linkedTotal =
        typeof errData?.linkedAbonosTotal === 'number' ? errData.linkedAbonosTotal : null;

      if (errData?.hasUnallocatedCreditOverflow === true) {
        if (forceReverseAbonos) {
          setVoidConfirmedForceAbonos(true);
        }
        setVoidOverflowWarning({
          message: msg,
          excessAmount: Number(errData.excessAmount ?? 0),
        });
      } else if (
        (!forceReverseAbonos && (Boolean(errData?.hasLinkedAbonos) || /abono/i.test(msg))) ||
        (forceReverseAbonos && Boolean(errData?.abonosChanged))
      ) {
        setVoidLinkedWarning(msg);
        if (linkedIds && linkedTotal !== null) {
          setVoidExpectedAbonos({ ids: linkedIds, total: linkedTotal });
        }
      } else {
        setError(msg);
      }
    } finally {
      setSubmittingVoid(false);
    }
  }

  async function handleRecordAbono(event: React.FormEvent) {
    event.preventDefault();
    if (!payingPatient) return;
    setSavingAbono(true);
    setError(null);
    try {
      // v1.6.18 + v1.6.19: Check read-only whether a prior uncertain abono POST was already committed
      const activePending =
        pendingUncertainAbonoRef.current ?? getPendingFinanceOp('abono', payingPatient.id);
      if (activePending) {
        const recovered = await apiClient.getDebtPaymentByIdempotencyKey(activePending.key);
        if (recovered) {
          clearPendingFinanceOp('abono', payingPatient.id);
          pendingUncertainAbonoRef.current = null;
          preserveAbonoKeyForSigRef.current = null;
          abonoIdempotencyKeyRef.current = generateIdempotencyKey();
          setPayingPatient(null);
          setAbonoReconcile({ phase: 'idle' });
          setAbonoMonto('');
          setAbonoNota('');
          if (activePending.normalizedSignature !== normalizedAbonoSignature) {
            toast.warning(
              `Se recuperó el abono existente (${formatMxn(recovered.payment.monto)}) registrado antes de la interrupción para evitar duplicarlo.`
            );
          } else {
            toast.info(`Abono de ${formatMxn(recovered.payment.monto)} recuperado correctamente.`);
          }
          await Promise.all([loadDebtsData(), loadCashData()]);
          return;
        }
        clearPendingFinanceOp('abono', payingPatient.id);
        pendingUncertainAbonoRef.current = null;
        preserveAbonoKeyForSigRef.current = null;
        if (activePending.normalizedSignature !== normalizedAbonoSignature) {
          abonoIdempotencyKeyRef.current = generateIdempotencyKey();
        }
      }

      const monto = round2(parseMoneyInput(abonoMonto));
      if (monto <= 0) {
        setError('Ingresa un monto de abono mayor a $0.00.');
        return;
      }

      const pendingOp: PendingFinanceOp = {
        key: abonoIdempotencyKeyRef.current,
        patientId: payingPatient.id,
        normalizedSignature: normalizedAbonoSignature,
        monto,
        metodo: abonoMetodo,
        notaOrMotivo: abonoNota.trim(),
        createdAt: Date.now(),
      };
      pendingUncertainAbonoRef.current = {
        key: pendingOp.key,
        normalizedSignature: pendingOp.normalizedSignature,
      };
      setPendingFinanceOp('abono', pendingOp);

      await apiClient.recordDebtPayment({
        patient_id: payingPatient.id,
        fecha: getLocalTodayIso(),
        monto,
        metodo_pago: abonoMetodo,
        nota: abonoNota.trim() || undefined,
        idempotency_key: abonoIdempotencyKeyRef.current,
      });
      clearPendingFinanceOp('abono', payingPatient.id);
      pendingUncertainAbonoRef.current = null;
      preserveAbonoKeyForSigRef.current = null;
      abonoIdempotencyKeyRef.current = generateIdempotencyKey();
      setPayingPatient(null);
      setAbonoReconcile({ phase: 'idle' });
      setAbonoMonto('');
      setAbonoNota('');
      setNotice('Abono registrado correctamente.');
      await Promise.all([loadDebtsData(), loadCashData()]);
    } catch (err) {
      if (err instanceof ApiError && [400, 403, 404, 409].includes(err.status)) {
        clearPendingFinanceOp('abono', payingPatient.id);
        pendingUncertainAbonoRef.current = null;
      }
      setError(err instanceof Error ? err.message : 'No se pudo registrar el abono.');
    } finally {
      setSavingAbono(false);
    }
  }

  async function handleCreateService(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSavingSvc(true);
    try {
      await apiClient.createService({
        nombre: newSvcName.trim(),
        precio_base: Number(newSvcPrice),
        precio_vip: newSvcVipPrice.trim() !== '' ? Number(newSvcVipPrice) : null,
      });
      setNewSvcName('');
      setNewSvcPrice('');
      setNewSvcVipPrice('');
      await loadCatalogs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear el servicio.');
    } finally {
      setSavingSvc(false);
    }
  }

  async function handleToggleServiceActive(svc: ServiceCatalogItem) {
    setError(null);
    try {
      await apiClient.updateService(svc.id, { activo: svc.activo !== 1 });
      await loadCatalogs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el servicio.');
    }
  }

  async function handleSaveServiceEdit(event: React.FormEvent, svcId: number) {
    event.preventDefault();
    setError(null);
    setSavingSvc(true);
    try {
      await apiClient.updateService(svcId, {
        nombre: editSvcName.trim(),
        precio_base: Number(editSvcPrice),
        precio_vip: editSvcVipPrice.trim() !== '' ? Number(editSvcVipPrice) : null,
      });
      setEditingSvcId(null);
      setNotice('Precios del servicio actualizados correctamente.');
      await loadCatalogs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el precio del servicio.');
    } finally {
      setSavingSvc(false);
    }
  }

  const activeServices = services.filter((s) => s.activo === 1);

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
      {/* Header */}
      <header>
        <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
          Cobros
        </h2>
      </header>

      {/* Sleek Underline Tabs with smooth sliding active indicator */}
      <div
        ref={billingTabsRef}
        role="tablist"
        aria-label="Secciones de cobros"
        className="relative flex items-center gap-1 overflow-x-auto border-b border-slate-200"
      >
        {(
          [
            { key: 'pos', label: 'Cobrar (POS)', icon: CreditCard },
            { key: 'cash', label: 'Corte de caja y gastos', icon: Calculator },
            { key: 'debts', label: 'Adeudos y abonos', icon: Wallet },
            { key: 'services', label: 'Catálogo de servicios', icon: Receipt },
          ] as { key: BillingTab; label: string; icon: typeof CreditCard }[]
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.key)}
              className={`inline-flex min-h-[46px] shrink-0 items-center gap-2 border-b-2 border-transparent px-4 py-2.5 text-sm transition-colors duration-150 ${
                active
                  ? 'font-extrabold text-emerald-800'
                  : 'font-semibold text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-emerald-700' : 'text-slate-400'}`} />
              <span>{tab.label}</span>
            </button>
          );
        })}
        {billingTabBar.ready && (
          <span
            aria-hidden="true"
            style={{
              transform: `translateX(${billingTabBar.left}px)`,
              width: `${billingTabBar.width}px`,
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

      {/* TAB 1: POINT OF SALE */}
      {activeTab === 'pos' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left Column: Patient & Catalog */}
          <div className="space-y-5 lg:col-span-7">
            {/* Patient Selector */}
            <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="mb-3 text-sm font-extrabold uppercase tracking-wider text-slate-500">
                Selecciona el paciente
              </h3>

              {selectedPatient ? (
                <div className="space-y-3 rounded-2xl border border-emerald-300 bg-emerald-50/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-base font-extrabold text-slate-900">
                        {selectedPatient.apellidos}, {selectedPatient.nombres}
                      </p>
                      <p className="text-xs text-slate-600">
                        Expediente #{selectedPatient.id} • Lealtad {loyaltyThreshold}+1:{' '}
                        <strong>
                          {selectedPatient.contador_lealtad}/{loyaltyThreshold}
                        </strong>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPatient(null);
                        setUseLoyaltyReward(false);
                        setDescuentoInput('');
                        onClearPresetPatient?.();
                      }}
                      className="min-h-[36px] rounded-xl border border-emerald-300 bg-white px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                    >
                      Cambiar paciente
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {selectedPatient.es_vip === 1 && (
                      <span className="animate-vip-sheen inline-flex items-center gap-1 rounded-lg border border-amber-500 bg-gradient-to-r from-amber-300 via-yellow-300 to-amber-400 px-2.5 py-1 text-xs font-extrabold text-amber-950 shadow-sm">
                        <Star className="h-3.5 w-3.5 fill-amber-700 text-amber-800" />
                        VIP
                        {selectedPatient.precio_congelado_vip !== null
                          ? ` (${formatMxn(selectedPatient.precio_congelado_vip)})`
                          : ''}
                      </span>
                    )}
                    {isSelectedPatientLoyaltyEligible && (
                      <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-xs font-bold text-white">
                        <Award className="h-3.5 w-3.5" />
                        ¡{loyaltyThreshold + 1}° servicio gratis disponible!
                      </span>
                    )}
                    {selectedPatient.saldo_pendiente > 0 && (
                      <span className="rounded-lg bg-red-100 px-2.5 py-1 text-xs font-bold text-red-800">
                        Adeudo previo: {formatMxn(selectedPatient.saldo_pendiente)}
                      </span>
                    )}
                    {(selectedPatient.saldo_a_favor ?? 0) > 0 && (
                      <div className="inline-flex flex-wrap items-center gap-1.5">
                        <span className="rounded-lg border border-emerald-300 bg-emerald-100 px-2.5 py-1 text-xs font-extrabold text-emerald-900">
                          Saldo a favor: {formatMxn(selectedPatient.saldo_a_favor ?? 0)} MXN
                        </span>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={openCreditRefundModal}
                            className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-xs font-bold text-rose-700 hover:bg-rose-50"
                          >
                            Devolver saldo a favor
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={patientQuery}
                      onChange={(e) => setPatientQuery(e.target.value)}
                      placeholder="Buscar paciente por apellido, nombre o teléfono..."
                      className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white pl-10 pr-4 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                  {patientResults.length > 0 && (
                    <div className="max-h-48 space-y-1 overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-1.5">
                      {patientResults.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setSelectedPatient(p)}
                          className="flex w-full items-center justify-between rounded-xl bg-white px-3 py-2 text-left text-xs hover:bg-emerald-50"
                        >
                          <span className="font-bold text-slate-900">
                            {p.apellidos}, <span className="font-medium">{p.nombres}</span>
                          </span>
                          <span className="text-slate-500">
                            {p.es_vip === 1 ? 'VIP • ' : ''}
                            {p.recompensa_disponible === 1 || p.contador_lealtad >= loyaltyThreshold
                              ? `${loyaltyThreshold}+1 LISTO`
                              : `${p.contador_lealtad}/${loyaltyThreshold}`}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Clinical Services Picker (with Admin inline regular & VIP price editing + golden VIP buttons) */}
            <section
              className={`rounded-3xl border p-5 shadow-sm transition ${
                vipPriceMode || selectedPatient?.es_vip === 1
                  ? 'border-amber-400 bg-gradient-to-br from-amber-50/50 via-white to-yellow-50/40'
                  : 'border-slate-200 bg-white'
              }`}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-extrabold uppercase tracking-wider text-slate-600">
                  <Stethoscope
                    className={`h-4 w-4 ${
                      vipPriceMode || selectedPatient?.es_vip === 1
                        ? 'text-amber-600'
                        : 'text-emerald-700'
                    }`}
                  />
                  <span>
                    Servicios clínicos
                    {selectedPatient?.es_vip === 1 && !vipPriceMode ? ' (Tarifas VIP activas)' : ''}
                  </span>
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setVipPriceMode((prev) => !prev);
                        setPosEditingSvcId(null);
                      }}
                      className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border px-3 text-xs font-extrabold transition ${
                        vipPriceMode
                          ? 'border-amber-600 bg-gradient-to-r from-amber-400 via-yellow-400 to-amber-500 text-amber-950 shadow-sm'
                          : 'border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100'
                      }`}
                      title="Configurar precios especiales VIP para tratamientos (solo Administradora)"
                    >
                      <Star className="h-3.5 w-3.5 fill-amber-600 text-amber-800" />
                      <span>{vipPriceMode ? 'Editando precios VIP' : 'VIP'}</span>
                    </button>
                  )}
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('services')}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Agregar / administrar</span>
                    </button>
                  )}
                </div>
              </div>

              {vipPriceMode && isAdmin && (
                <div className="mb-3 flex items-center justify-between gap-2 rounded-2xl border border-amber-400 bg-amber-100/80 px-3.5 py-2.5 text-xs font-bold text-amber-950">
                  <span>
                    Modo Precios VIP: toca el lápiz en cualquier tratamiento para definir su precio
                    especial VIP (no afecta productos).
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setVipPriceMode(false);
                      setPosEditingSvcId(null);
                    }}
                    className="shrink-0 rounded-lg bg-amber-900 px-2.5 py-1 text-[11px] font-extrabold text-white hover:bg-amber-950"
                  >
                    Listo
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {activeServices.map((svc) => {
                  const isEditingPrice = isAdmin && posEditingSvcId === svc.id;
                  const isVipHighlight = vipPriceMode || selectedPatient?.es_vip === 1;
                  const isLoyaltyFreeSvc =
                    !vipPriceMode && useLoyaltyReward && isSelectedPatientLoyaltyEligible;
                  const displayPrice = vipPriceMode
                    ? svc.precio_vip !== null && svc.precio_vip !== undefined
                      ? svc.precio_vip
                      : svc.precio_base
                    : isLoyaltyFreeSvc
                      ? 0
                      : getEffectiveServicePrice(svc, selectedPatient);

                  if (isEditingPrice) {
                    return (
                      <div
                        key={svc.id}
                        className={`flex min-h-[54px] items-center gap-1.5 rounded-2xl border-2 px-3 py-2 ${
                          vipPriceMode
                            ? 'border-amber-500 bg-amber-50'
                            : 'border-emerald-500 bg-emerald-50/70'
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate text-xs font-bold text-slate-900">
                          {vipPriceMode ? `VIP: ${svc.nombre}` : svc.nombre}
                        </span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          autoFocus
                          value={posEditPrice}
                          onChange={(e) => setPosEditPrice(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleSavePosServicePrice(svc);
                            } else if (e.key === 'Escape') {
                              setPosEditingSvcId(null);
                            }
                          }}
                          className="h-9 w-24 rounded-lg border border-amber-400 bg-white px-2 text-right text-xs font-extrabold text-slate-900 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={savingSvc}
                          onClick={() => void handleSavePosServicePrice(svc)}
                          title="Guardar nuevo precio"
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white disabled:opacity-50 ${
                            vipPriceMode
                              ? 'bg-amber-600 hover:bg-amber-700'
                              : 'bg-emerald-700 hover:bg-emerald-800'
                          }`}
                        >
                          <Save className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPosEditingSvcId(null)}
                          title="Cancelar"
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={svc.id}
                      className={`flex min-h-[54px] items-center gap-1.5 rounded-2xl border pr-2 transition active:scale-[0.98] ${
                        isVipHighlight
                          ? 'border-amber-400 bg-gradient-to-r from-amber-100 via-yellow-50 to-amber-100 shadow-sm hover:border-amber-500 hover:from-amber-200 hover:to-yellow-100'
                          : 'border-slate-200 bg-slate-50 hover:border-emerald-400 hover:bg-emerald-50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (vipPriceMode && isAdmin) {
                            setPosEditingSvcId(svc.id);
                            setPosEditPrice(
                              svc.precio_vip !== null && svc.precio_vip !== undefined
                                ? String(svc.precio_vip)
                                : String(svc.precio_base)
                            );
                          } else {
                            addServiceToCart(svc);
                          }
                        }}
                        className="flex min-h-[52px] min-w-0 flex-1 items-center justify-between gap-2 px-3.5 py-2.5 text-left"
                      >
                        <div className="min-w-0">
                          <span
                            className={`block truncate text-xs font-bold ${
                              isVipHighlight ? 'text-amber-950' : 'text-slate-900'
                            }`}
                          >
                            {svc.nombre}
                          </span>
                          {isVipHighlight &&
                            svc.precio_vip !== null &&
                            svc.precio_vip !== undefined &&
                            svc.precio_vip !== svc.precio_base && (
                              <span className="text-[10px] font-semibold text-amber-800 line-through">
                                Regular: {formatMxn(svc.precio_base)}
                              </span>
                            )}
                        </div>
                        <span
                          className={`shrink-0 rounded-lg px-2 py-1 text-xs font-extrabold shadow-sm ${
                            isLoyaltyFreeSvc
                              ? 'border border-emerald-400 bg-emerald-100 text-emerald-900'
                              : isVipHighlight
                                ? 'border border-amber-400 bg-gradient-to-r from-amber-300 to-yellow-300 text-amber-950'
                                : 'bg-white text-emerald-800'
                          }`}
                        >
                          {isLoyaltyFreeSvc ? `$0.00 · ${loyaltyThreshold}+1` : formatMxn(displayPrice)}
                        </span>
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            setPosEditingSvcId(svc.id);
                            setPosEditPrice(
                              vipPriceMode
                                ? svc.precio_vip !== null && svc.precio_vip !== undefined
                                  ? String(svc.precio_vip)
                                  : String(svc.precio_base)
                                : String(svc.precio_base)
                            );
                          }}
                          title={
                            vipPriceMode
                              ? `Editar precio VIP de ${svc.nombre}`
                              : `Editar precio regular de ${svc.nombre}`
                          }
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border bg-white ${
                            isVipHighlight
                              ? 'border-amber-400 text-amber-800 hover:bg-amber-100'
                              : 'border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                          }`}
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Retail Products Picker */}
            <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-extrabold uppercase tracking-wider text-slate-500">
                <ShoppingBag className="h-4 w-4 text-teal-700" />
                <span>Productos de venta</span>
              </h3>
              {products.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Agrega productos de venta en el módulo <strong>Inventario</strong> para venderlos
                  aquí.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {products.map((prod) => (
                    <button
                      key={prod.id}
                      type="button"
                      disabled={prod.stock_actual <= 0}
                      onClick={() => addProductToCart(prod)}
                      className="flex min-h-[54px] items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-left transition hover:border-teal-400 hover:bg-teal-50 disabled:opacity-50"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-slate-900">{prod.nombre}</p>
                        <p className="text-[11px] text-slate-500">
                          Stock: {prod.stock_actual}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-lg bg-white px-2 py-1 text-xs font-extrabold text-teal-800 shadow-sm">
                        {formatMxn(prod.precio_venta)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Right Column: Ticket / Checkout */}
          <div className="lg:col-span-5">
            <form
              noValidate
              onSubmit={(e) => void handleEmitTicket(e)}
              className="sticky top-6 space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <h3 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
                <Receipt className="h-5 w-5 text-emerald-700" />
                <span>Resumen del cobro</span>
              </h3>

              {cart.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
                  Toca servicios o productos de la izquierda para armar el ticket.
                </p>
              ) : (
                <div className="space-y-2">
                  {cart.map((line) => {
                    const lineUnit = effectiveLinePrice(line);
                    const isFreeByLoyalty =
                      useLoyaltyReward &&
                      isSelectedPatientLoyaltyEligible &&
                      line.item_tipo === 'servicio';
                    return (
                      <div
                        key={line.key}
                        className="animate-cart-item-in flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-bold text-slate-900">
                            {line.descripcion}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {isFreeByLoyalty ? (
                              <>
                                <span className="line-through">{formatMxn(line.precio_unitario)}</span>{' '}
                                <span className="font-extrabold text-emerald-700">
                                  $0.00 (Lealtad {loyaltyThreshold}+1)
                                </span>
                              </>
                            ) : (
                              `${formatMxn(lineUnit)} c/u`
                            )}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => updateCartQty(line.key, -1)}
                            className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <span className="w-6 text-center text-xs font-extrabold">
                            {line.cantidad}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateCartQty(line.key, 1)}
                            className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <span className="w-20 text-right text-xs font-extrabold text-slate-900">
                          {formatMxn(line.cantidad * lineUnit)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Loyalty Reward Toggle (Admin-only; applies only when cart includes at least one clinical service) */}
              {isSelectedPatientLoyaltyEligible && (
                <label
                  className={`flex items-center gap-2.5 rounded-2xl border p-3 ${
                    isAdmin && hasServiceInCart
                      ? 'cursor-pointer border-emerald-300 bg-emerald-50'
                      : 'cursor-not-allowed border-slate-200 bg-slate-100 opacity-80'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!isAdmin || !hasServiceInCart}
                    checked={isAdmin && useLoyaltyReward && hasServiceInCart}
                    onChange={(e) => handleToggleLoyalty(e.target.checked)}
                    className="h-5 w-5 rounded border-emerald-400 text-emerald-700 disabled:opacity-50"
                  />
                  <AnimatedCheckmark size={20} />
                  <span className="text-xs font-bold text-emerald-900">
                    {!isAdmin
                      ? `Recompensa Lealtad ${loyaltyThreshold}+1 disponible — Servicios en $0.00 (Solo administradora puede canjear)`
                      : !hasServiceInCart
                        ? 'La recompensa de lealtad aplica solo al incluir un servicio clínico.'
                        : `Recompensa Lealtad ${loyaltyThreshold}+1 disponible — Servicios en $0.00 (productos de inventario se cobran normal)`}
                  </span>
                </label>
              )}

              {selectedPatient && availableSaldoAFavor > 0 && (
                <label className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-emerald-300 bg-emerald-50/90 p-3">
                  <input
                    type="checkbox"
                    checked={useSaldoAFavor}
                    onChange={(e) => setUseSaldoAFavor(e.target.checked)}
                    className="h-5 w-5 rounded border-emerald-400 text-emerald-700"
                  />
                  <span className="text-xs font-bold text-emerald-950">
                    Aplicar saldo a favor disponible ({formatMxn(availableSaldoAFavor)} MXN)
                  </span>
                </label>
              )}

              {/* Discount & Payment Method */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-500">
                    Descuento (MXN) {!isAdmin && '(Solo admin)'}
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="decimal"
                      disabled={!isAdmin}
                      value={descuentoInput}
                      onChange={(e) => setDescuentoInput(sanitizeMoneyInput(e.target.value))}
                      placeholder="0.00"
                      className="min-h-[42px] w-full rounded-xl border border-slate-300 px-3 pr-8 text-sm font-bold text-slate-900 focus:border-emerald-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
                    />
                    {isAdmin && descuentoInput.trim() !== '' && (
                      <button
                        type="button"
                        onClick={() => {
                          setDescuentoInput('');
                          setUseLoyaltyReward(false);
                        }}
                        title="Quitar descuento"
                        className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  {rawDescuento > 0 && subtotal === 0 && (
                    <p className="mt-1 text-[11px] font-semibold text-amber-700">
                      Se aplicará al agregar servicios o productos.
                    </p>
                  )}
                  {rawDescuento > subtotal && subtotal > 0 && (
                    <p className="mt-1 text-[11px] font-semibold text-amber-700">
                      Tope al subtotal ({formatMxn(subtotal)})
                    </p>
                  )}
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-500">
                    Monto recibido (MXN)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={montoPagadoInput}
                    onChange={(e) => setMontoPagadoInput(sanitizeMoneyInput(e.target.value))}
                    placeholder={netDue.toFixed(2)}
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 px-3 text-sm font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              {/* Payment Method Buttons */}
              <div>
                <label className="mb-1.5 block text-xs font-bold text-slate-500">
                  Método de pago
                </label>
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
                      onClick={() => {
                        setMetodoPago(m.key);
                        if (
                          m.key === 'mixto' &&
                          (Number(mixEfectivo) || 0) +
                            (Number(mixTarjeta) || 0) +
                            (Number(mixTransferencia) || 0) ===
                            0 &&
                          montoPagado > 0
                        ) {
                          setMixEfectivo(montoPagado.toFixed(2));
                          setMixTarjeta('0');
                          setMixTransferencia('0');
                        }
                      }}
                      className={`min-h-[40px] rounded-xl border text-xs font-bold transition ${
                        metodoPago === m.key
                          ? 'border-emerald-700 bg-emerald-700 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {metodoPago === 'mixto' && (
                <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-3">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-slate-600">
                        Efectivo
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={mixEfectivo}
                        onChange={(e) => setMixEfectivo(e.target.value)}
                        className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-slate-600">
                        Tarjeta
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={mixTarjeta}
                        onChange={(e) => setMixTarjeta(e.target.value)}
                        className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-slate-600">
                        Transf.
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={mixTransferencia}
                        onChange={(e) => setMixTransferencia(e.target.value)}
                        className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold"
                      />
                    </div>
                  </div>
                  {(() => {
                    const assigned = round2(
                      parseMoneyInput(mixEfectivo) +
                        parseMoneyInput(mixTarjeta) +
                        parseMoneyInput(mixTransferencia)
                    );
                    const diffCents = Math.round(montoPagado * 100) - Math.round(assigned * 100);
                    const diff = diffCents / 100;
                    const exactMatch = diffCents === 0;
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p
                          className={`text-[11px] font-bold ${
                            exactMatch ? 'text-emerald-700' : 'text-amber-800'
                          }`}
                        >
                          Asignado: {formatMxn(assigned)} de {formatMxn(montoPagado)}
                          {!exactMatch
                            ? diff > 0
                              ? ` (faltan ${formatMxn(diff)})`
                              : ` (excede por ${formatMxn(Math.abs(diff))})`
                            : ' • Cuadra exacto'}
                        </p>
                        {!exactMatch && (
                          <button
                            type="button"
                            onClick={() => {
                              const tj = parseMoneyInput(mixTarjeta);
                              const tr = parseMoneyInput(mixTransferencia);
                              if (tj + tr <= montoPagado) {
                                setMixEfectivo(round2(montoPagado - tj - tr).toFixed(2));
                              } else {
                                setMixEfectivo(montoPagado.toFixed(2));
                                setMixTarjeta('0');
                                setMixTransferencia('0');
                              }
                            }}
                            className="rounded-lg bg-amber-600 px-2 py-1 text-[11px] font-extrabold text-white hover:bg-amber-700"
                          >
                            Cuadrar exacto
                          </button>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Totals */}
              <div className="space-y-1.5 border-t border-slate-200 pt-3 text-sm">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span className="font-semibold">{formatMxn(subtotal)}</span>
                </div>
                {descuento > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Descuento</span>
                    <span className="font-bold">- {formatMxn(descuento)}</span>
                  </div>
                )}
                <div className="flex justify-between text-lg font-extrabold text-slate-900">
                  <span>Total a cobrar</span>
                  <span key={total} className="animate-total-pulse">
                    {formatMxn(total)}
                  </span>
                </div>
                {appliedSaldoAFavor > 0 && (
                  <>
                    <div className="flex justify-between text-emerald-700">
                      <span>Saldo a favor aplicado</span>
                      <span className="font-bold">- {formatMxn(appliedSaldoAFavor)}</span>
                    </div>
                    <div className="flex justify-between text-base font-extrabold text-slate-900">
                      <span>Restante a pagar</span>
                      <span>{formatMxn(netDue)}</span>
                    </div>
                  </>
                )}
                {cambio > 0 && (
                  <div className="flex justify-between rounded-xl bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800">
                    <span>Cambio a entregar</span>
                    <span>{formatMxn(cambio)}</span>
                  </div>
                )}
                {saldoGenerado > 0 && (
                  <div className="flex justify-between rounded-xl bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700">
                    <span>Quedará como saldo pendiente</span>
                    <span>{formatMxn(saldoGenerado)}</span>
                  </div>
                )}
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800"
                >
                  {error}
                </div>
              )}

              {(!selectedPatient || cart.length === 0) && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                  {!selectedPatient && cart.length === 0
                    ? 'Selecciona un paciente y toca al menos un servicio o producto.'
                    : !selectedPatient
                      ? 'Selecciona un paciente para emitir el cobro.'
                      : vipPriceMode
                        ? 'Tienes activo el modo "Editando precios VIP". Toca "Listo" para agregar servicios al cobro.'
                        : 'Toca al menos un servicio o producto de la izquierda.'}
                </div>
              )}

              <button
                type="submit"
                disabled={submittingTicket}
                className={`flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl text-sm font-extrabold text-white shadow-sm transition disabled:opacity-50 ${
                  !selectedPatient || cart.length === 0
                    ? 'bg-emerald-700/70 hover:bg-emerald-700'
                    : 'bg-emerald-700 hover:bg-emerald-800'
                }`}
              >
                <CheckCircle2 className="h-5 w-5" />
                <span>{submittingTicket ? 'Emitiendo comprobante...' : 'Registrar cobro y generar PDF'}</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 2: CASH REGISTER & EXPENSES */}
      {activeTab === 'cash' && (
        <div className="space-y-5">
          {/* Period Selector */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              {(() => {
                const todayIso = getLocalTodayIso();
                const last7Iso = getLocalDateOffsetIso(-6);
                const monthStartIso = getMonthStartIso();
                const isTodayActive = fromDate === todayIso && toDate === todayIso;
                const isLast7Active = fromDate === last7Iso && toDate === todayIso;
                const isMonthActive = fromDate === monthStartIso && toDate === todayIso;
                return (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setFromDate(todayIso);
                        setToDate(todayIso);
                      }}
                      className={`min-h-[38px] rounded-xl border px-3.5 text-xs font-extrabold transition ${
                        isTodayActive
                          ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      Hoy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFromDate(last7Iso);
                        setToDate(todayIso);
                      }}
                      className={`min-h-[38px] rounded-xl border px-3.5 text-xs font-extrabold transition ${
                        isLast7Active
                          ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      Últimos 7 días
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFromDate(monthStartIso);
                        setToDate(todayIso);
                      }}
                      className={`min-h-[38px] rounded-xl border px-3.5 text-xs font-extrabold transition ${
                        isMonthActive
                          ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      Este mes
                    </button>
                  </>
                );
              })()}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="min-h-[38px] rounded-xl border border-slate-300 px-3 text-xs font-bold"
              />
              <span className="text-xs font-bold text-slate-400">a</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="min-h-[38px] rounded-xl border border-slate-300 px-3 text-xs font-bold"
              />
              <button
                type="button"
                disabled={exportingCash !== null}
                onClick={() => void handleExportCash('pdf')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                <FileText className="h-3.5 w-3.5" />
                <span>{exportingCash === 'pdf' ? 'Generando...' : 'Exportar PDF'}</span>
              </button>
              <button
                type="button"
                disabled={exportingCash !== null}
                onClick={() => void handleExportCash('csv')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>{exportingCash === 'csv' ? 'Exportando...' : 'Exportar Excel (CSV)'}</span>
              </button>
            </div>
          </div>

          {loadingCash || !cashReport ? (
            <div className="space-y-4">
              <SkeletonKpiGrid count={4} />
              <SkeletonTableRows rows={4} />
            </div>
          ) : (
            <>
              {/* Financial KPIs */}
              <div
                className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${
                  (cashReport.devoluciones?.total ?? 0) > 0 ? 'lg:grid-cols-5' : 'lg:grid-cols-4'
                }`}
              >
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                  <p className="flex items-center gap-1.5 text-xs font-bold text-emerald-800">
                    <TrendingUp className="h-4 w-4" />
                    Ingresos cobrados
                  </p>
                  <p className="mt-1 text-2xl font-extrabold text-emerald-900">
                    {formatMxn(cashReport.ingresos_totales.total)}
                  </p>
                  <p className="mt-1 text-[11px] text-emerald-800">
                    {cashReport.tickets_count} cobro(s) • {cashReport.debt_payments_count} abono(s)
                  </p>
                </div>

                {(cashReport.devoluciones?.total ?? 0) > 0 && (
                  <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4">
                    <p className="flex items-center gap-1.5 text-xs font-bold text-rose-800">
                      <Ban className="h-4 w-4" />
                      Devoluciones / cancelaciones
                    </p>
                    <p className="mt-1 text-2xl font-extrabold text-rose-900">
                      -{formatMxn(cashReport.devoluciones?.total ?? 0)}
                    </p>
                    <p className="mt-1 text-[11px] text-rose-800">
                      Restadas del balance neto
                    </p>
                  </div>
                )}

                <div className="rounded-2xl border border-red-200 bg-red-50 p-4">
                  <p className="flex items-center gap-1.5 text-xs font-bold text-red-700">
                    <TrendingDown className="h-4 w-4" />
                    Gastos del periodo
                  </p>
                  <p className="mt-1 text-2xl font-extrabold text-red-800">
                    {formatMxn(cashReport.gastos.total)}
                  </p>
                  <p className="mt-1 text-[11px] text-red-700">
                    {cashReport.expenses_count} gasto(s) registrado(s)
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="flex items-center gap-1.5 text-xs font-bold text-slate-500">
                    <Banknote className="h-4 w-4 text-emerald-700" />
                    Balance neto
                  </p>
                  <p
                    className={`mt-1 text-2xl font-extrabold ${
                      cashReport.balance_neto.total >= 0 ? 'text-slate-900' : 'text-red-700'
                    }`}
                  >
                    {formatMxn(cashReport.balance_neto.total)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Efectivo neto: {formatMxn(cashReport.balance_neto.efectivo)}
                  </p>
                  {(cashReport.devoluciones?.total ?? 0) > 0 && (
                    <p className="mt-0.5 text-[11px] font-semibold text-rose-700">
                      Incluye -{formatMxn(cashReport.devoluciones?.total ?? 0)} en devoluciones
                    </p>
                  )}
                </div>

                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
                  <p className="text-xs font-bold text-amber-900">Cartera por cobrar</p>
                  <p className="mt-1 text-2xl font-extrabold text-amber-950">
                    {formatMxn(cashReport.adeudos_pendientes_totales)}
                  </p>
                  <p className="mt-1 text-[11px] text-amber-800">
                    Nuevo en periodo: {formatMxn(cashReport.ingresos_tickets.saldo_generado)}
                  </p>
                </div>
              </div>

              {/* Payment Method Breakdown */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-bold uppercase text-slate-400">Efectivo</p>
                  <p className="mt-1 text-lg font-extrabold text-slate-900">
                    Ingresos: {formatMxn(cashReport.ingresos_totales.efectivo)}
                  </p>
                  {(cashReport.devoluciones?.total ?? 0) > 0 && (
                    <p className="text-xs font-semibold text-rose-700">
                      Devoluciones: -{formatMxn(cashReport.devoluciones?.efectivo ?? 0)}
                    </p>
                  )}
                  <p className="text-xs text-red-700">
                    Gastos: -{formatMxn(cashReport.gastos.efectivo)}
                  </p>
                  <p className="mt-1 text-xs font-extrabold text-emerald-800">
                    En caja: {formatMxn(cashReport.balance_neto.efectivo)}
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-bold uppercase text-slate-400">Tarjeta</p>
                  <p className="mt-1 text-lg font-extrabold text-slate-900">
                    Ingresos: {formatMxn(cashReport.ingresos_totales.tarjeta)}
                  </p>
                  {(cashReport.devoluciones?.total ?? 0) > 0 && (
                    <p className="text-xs font-semibold text-rose-700">
                      Devoluciones: -{formatMxn(cashReport.devoluciones?.tarjeta ?? 0)}
                    </p>
                  )}
                  <p className="text-xs text-red-700">
                    Gastos: -{formatMxn(cashReport.gastos.tarjeta)}
                  </p>
                  <p className="mt-1 text-xs font-extrabold text-emerald-800">
                    Neto: {formatMxn(cashReport.balance_neto.tarjeta)}
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-bold uppercase text-slate-400">Transferencia</p>
                  <p className="mt-1 text-lg font-extrabold text-slate-900">
                    Ingresos: {formatMxn(cashReport.ingresos_totales.transferencia)}
                  </p>
                  {(cashReport.devoluciones?.total ?? 0) > 0 && (
                    <p className="text-xs font-semibold text-rose-700">
                      Devoluciones: -{formatMxn(cashReport.devoluciones?.transferencia ?? 0)}
                    </p>
                  )}
                  <p className="text-xs text-red-700">
                    Gastos: -{formatMxn(cashReport.gastos.transferencia)}
                  </p>
                  <p className="mt-1 text-xs font-extrabold text-emerald-800">
                    Neto: {formatMxn(cashReport.balance_neto.transferencia)}
                  </p>
                </div>
              </div>

              {/* Quick Expense Form + Recent Expenses & Tickets */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <section className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="text-base font-extrabold text-slate-900">Registrar gasto</h3>
                  <form onSubmit={(e) => void handleCreateExpense(e)} className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <select
                        value={expCategory}
                        onChange={(e) => setExpCategory(e.target.value)}
                        className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold"
                      >
                        {EXPENSE_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                      <select
                        value={expMethod}
                        onChange={(e) => setExpMethod(e.target.value as SimplePaymentMethod)}
                        className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold"
                      >
                        <option value="efectivo">Efectivo</option>
                        <option value="tarjeta">Tarjeta</option>
                        <option value="transferencia">Transferencia</option>
                      </select>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        value={expDesc}
                        onChange={(e) => setExpDesc(e.target.value)}
                        placeholder="Concepto del gasto (ej. Gasas y guantes)"
                        className="min-h-[42px] flex-1 rounded-xl border border-slate-300 px-3 text-xs"
                      />
                      <input
                        type="number"
                        required
                        min="0.01"
                        step="0.01"
                        value={expAmount}
                        onChange={(e) => setExpAmount(e.target.value)}
                        placeholder="$0.00"
                        className="min-h-[42px] w-28 rounded-xl border border-slate-300 px-3 text-xs font-bold"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={savingExpense}
                      className="min-h-[42px] w-full rounded-xl bg-slate-900 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {savingExpense ? 'Guardando...' : 'Agregar gasto'}
                    </button>
                  </form>

                  <div className="space-y-2 border-t border-slate-100 pt-3">
                    <p className="text-xs font-bold uppercase text-slate-400">
                      Gastos del periodo ({expenses.length})
                    </p>
                    {expenses.length === 0 ? (
                      <p className="text-xs text-slate-500">Sin gastos en este rango.</p>
                    ) : (
                      expenses.map((exp) => (
                        <div
                          key={exp.id}
                          className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-bold text-slate-900">{exp.descripcion}</p>
                            <p className="text-[11px] text-slate-500">
                              {exp.fecha} • {exp.categoria} • {exp.metodo_pago}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-extrabold text-red-700">
                              -{formatMxn(exp.monto)}
                            </span>
                            {currentUser.role === 'podologa' && (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteExpense(exp)}
                                title="Eliminar gasto"
                                className="rounded-lg p-1 text-red-600 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </section>

                <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="text-base font-extrabold text-slate-900">
                    Comprobantes emitidos ({tickets.length})
                  </h3>
                  {tickets.length === 0 ? (
                    <p className="text-xs text-slate-500">Sin cobros registrados en este rango.</p>
                  ) : (
                    <div className="max-h-[420px] space-y-2 overflow-y-auto">
                      {tickets.map((tk) => {
                        const isVoid = tk.estado === 'cancelado';
                        return (
                          <div
                            key={tk.id}
                            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs ${
                              isVoid
                                ? 'border border-red-200 bg-red-50/70'
                                : 'bg-slate-50'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p
                                  className={`font-extrabold ${
                                    isVoid ? 'text-red-900 line-through' : 'text-slate-900'
                                  }`}
                                >
                                  {tk.folio} — {tk.patient_apellidos}, {tk.patient_nombres}
                                </p>
                                {isVoid && (
                                  <span className="rounded-md bg-red-600 px-1.5 py-0.5 text-[10px] font-extrabold uppercase text-white">
                                    Cancelado
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-500">
                                {tk.fecha} • {tk.metodo_pago} • Pagado: {formatMxn(tk.monto_pagado)}
                                {tk.saldo_generado > 0
                                  ? ` • Saldo: ${formatMxn(tk.saldo_generado)}`
                                  : ''}
                              </p>
                              {isVoid && tk.cancelado_motivo && (
                                <p className="mt-0.5 text-[11px] font-semibold text-red-700">
                                  Motivo: {tk.cancelado_motivo}
                                </p>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setViewingTicket(tk)}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-emerald-700 px-3 text-xs font-bold text-white hover:bg-emerald-800"
                              >
                                <Eye className="h-3.5 w-3.5" />
                                <span>PDF</span>
                              </button>
                              {isAdmin && !isVoid && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setVoidingTicket(tk);
                                    setVoidReason('');
                                  }}
                                  title="Anular / cancelar comprobante (solo Admin)"
                                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 text-xs font-bold text-red-700 hover:bg-red-50"
                                >
                                  <Ban className="h-3.5 w-3.5" />
                                  <span>Anular</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 3: DEBTS & ABONOS */}
      {activeTab === 'debts' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-base font-extrabold text-slate-900">
              Pacientes con saldo pendiente ({debtPatients.length})
            </h3>
            {debtPatients.length === 0 ? (
              <p className="text-sm text-slate-500">
                ¡Excelente! Ningún paciente tiene adeudos pendientes.
              </p>
            ) : (
              <div className="space-y-2.5">
                {debtPatients.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-200 bg-red-50/50 p-3.5"
                  >
                    <div>
                      <button
                        type="button"
                        onClick={() => onOpenPatient(p.id)}
                        className="text-sm font-extrabold text-slate-900 hover:text-emerald-700 hover:underline"
                      >
                        {p.apellidos}, {p.nombres}
                      </button>
                      <p className="text-xs text-slate-600">{p.telefono || 'Sin teléfono'}</p>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <span className="text-base font-extrabold text-red-700">
                        {formatMxn(p.saldo_pendiente)}
                      </span>
                      <button
                        type="button"
                        onClick={() => openAbonoModal(p)}
                        className="min-h-[38px] rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800"
                      >
                        Registrar abono
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-base font-extrabold text-slate-900">
              Historial de abonos ({debtPayments.length})
            </h3>
            {debtPayments.length === 0 ? (
              <p className="text-sm text-slate-500">Aún no se han registrado abonos.</p>
            ) : (
              <div className="space-y-2">
                {debtPayments.map((dp) => (
                  <div
                    key={dp.id}
                    className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <p className="font-bold text-slate-900">
                        {dp.patient_apellidos}, {dp.patient_nombres}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {dp.fecha} • {dp.metodo_pago}
                        {dp.nota ? ` • ${dp.nota}` : ''}
                      </p>
                    </div>
                    <span className="font-extrabold text-emerald-700">
                      +{formatMxn(dp.monto)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 4: SERVICES CATALOG */}
      {activeTab === 'services' && (
        <section className="space-y-5 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-extrabold text-slate-900">Catálogo de servicios</h3>
              <p className="text-xs text-slate-500">
                Precios base usados en el punto de venta (solo la podóloga puede modificarlos).
              </p>
            </div>
          </div>

          {!isAdmin && (
            <div className="rounded-2xl border border-slate-200 bg-slate-100/80 px-4 py-3 text-xs font-semibold text-slate-700">
              Modo solo consulta (Asistente): solo la podóloga (administradora) puede agregar o
              editar precios del catálogo de servicios.
            </div>
          )}

          {isAdmin && (
            <form onSubmit={(e) => void handleCreateService(e)} className="flex flex-wrap gap-2">
              <input
                type="text"
                required
                value={newSvcName}
                onChange={(e) => setNewSvcName(e.target.value)}
                placeholder="Nuevo servicio (ej. Reflexología podal)"
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 px-3.5 text-sm"
              />
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={newSvcPrice}
                onChange={(e) => setNewSvcPrice(e.target.value)}
                placeholder="Precio regular"
                className="min-h-[44px] w-36 rounded-xl border border-slate-300 px-3 text-sm font-bold"
              />
              <input
                type="number"
                min="0"
                step="0.01"
                value={newSvcVipPrice}
                onChange={(e) => setNewSvcVipPrice(e.target.value)}
                placeholder="Precio VIP"
                className="min-h-[44px] w-32 rounded-xl border border-amber-400 bg-amber-50/40 px-3 text-sm font-bold"
              />
              <button
                type="submit"
                disabled={savingSvc}
                className="min-h-[44px] rounded-xl bg-emerald-700 px-5 text-sm font-bold text-white hover:bg-emerald-800"
              >
                Agregar servicio
              </button>
            </form>
          )}

          <div className="space-y-2">
            {services.map((svc) => {
              const isEditingThis = isAdmin && editingSvcId === svc.id;
              return (
                <div
                  key={svc.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3"
                >
                  {isEditingThis ? (
                    <form
                      onSubmit={(e) => void handleSaveServiceEdit(e, svc.id)}
                      className="flex w-full flex-wrap items-center gap-2"
                    >
                      <input
                        type="text"
                        required
                        value={editSvcName}
                        onChange={(e) => setEditSvcName(e.target.value)}
                        className="min-h-[40px] flex-1 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
                      />
                      <input
                        type="number"
                        required
                        min="0"
                        step="0.01"
                        value={editSvcPrice}
                        onChange={(e) => setEditSvcPrice(e.target.value)}
                        placeholder="Regular"
                        className="min-h-[40px] w-28 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold"
                      />
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={editSvcVipPrice}
                        onChange={(e) => setEditSvcVipPrice(e.target.value)}
                        placeholder="VIP"
                        className="min-h-[40px] w-28 rounded-xl border border-amber-400 bg-amber-50 px-3 text-sm font-bold"
                      />
                      <button
                        type="submit"
                        disabled={savingSvc}
                        className="inline-flex min-h-[40px] items-center gap-1 rounded-xl bg-emerald-700 px-3.5 text-xs font-bold text-white hover:bg-emerald-800"
                      >
                        <Save className="h-3.5 w-3.5" />
                        <span>Guardar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingSvcId(null)}
                        className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700"
                      >
                        Cancelar
                      </button>
                    </form>
                  ) : (
                    <>
                      <div>
                        <p className="text-sm font-extrabold text-slate-900">{svc.nombre}</p>
                        <p className="text-xs text-slate-500">
                          Estado: {svc.activo === 1 ? 'Activo' : 'Inactivo'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="text-base font-extrabold text-emerald-800">
                          {formatMxn(svc.precio_base)}
                        </span>
                        {svc.precio_vip !== null && svc.precio_vip !== undefined && (
                          <span className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-gradient-to-r from-amber-200 to-yellow-200 px-2.5 py-1 text-xs font-extrabold text-amber-950">
                            <Star className="h-3 w-3 fill-amber-700 text-amber-800" />
                            VIP: {formatMxn(svc.precio_vip)}
                          </span>
                        )}
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSvcId(svc.id);
                                setEditSvcName(svc.nombre);
                                setEditSvcPrice(String(svc.precio_base));
                                setEditSvcVipPrice(
                                  svc.precio_vip !== null && svc.precio_vip !== undefined
                                    ? String(svc.precio_vip)
                                    : ''
                                );
                              }}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              <span>Editar precios</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleServiceActive(svc)}
                              className="min-h-[36px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
                            >
                              {svc.activo === 1 ? 'Desactivar' : 'Activar'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteService(svc)}
                              title={`Eliminar ${svc.nombre} del catálogo`}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-red-200 bg-white px-3 text-xs font-bold text-red-700 hover:bg-red-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Eliminar</span>
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Abono Modal */}
      {payingPatient && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
            <h3 className="text-lg font-extrabold text-slate-900">Registrar abono a saldo</h3>
            <p className="mt-1 text-xs text-slate-500">
              {payingPatient.apellidos}, {payingPatient.nombres} • Saldo pendiente:{' '}
              <strong className="text-red-700">{formatMxn(payingPatient.saldo_pendiente)}</strong>
            </p>

            {abonoReconcile.phase === 'checking' ? (
              <div className="mt-5 space-y-4">
                <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-700">
                  <RefreshCw className="h-5 w-5 shrink-0 animate-spin text-emerald-700" />
                  <span>Verificando movimiento anterior...</span>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={closeAbonoModal}
                    className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700"
                  >
                    Cerrar
                  </button>
                </div>
              </div>
            ) : abonoReconcile.phase === 'recovered' ? (
              <div className="mt-4 space-y-4">
                <div className="space-y-2 rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-xs text-emerald-950">
                  <div className="flex items-center gap-2 font-extrabold text-emerald-800">
                    <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" />
                    <span>Movimiento anterior ya registrado</span>
                  </div>
                  <p className="leading-relaxed">
                    El abono anterior de <strong>{formatMxn(abonoReconcile.amount)}</strong> (
                    {abonoReconcile.method}) ya quedó registrado antes de la interrupción. Saldo
                    pendiente actual: <strong>{formatMxn(abonoReconcile.remainingBalance)}</strong>.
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
                        setAbonoMonto(abonoReconcile.remainingBalance.toFixed(2));
                        setAbonoMetodo('efectivo');
                        setAbonoNota('');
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
                    className="min-h-[44px] rounded-xl bg-emerald-700 px-5 text-sm font-bold text-white hover:bg-emerald-800"
                  >
                    Listo, cerrar
                  </button>
                </div>
              </div>
            ) : abonoReconcile.phase === 'uncertain' ? (
              <div className="mt-4 space-y-4">
                <div className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
                  <div className="flex items-center gap-2 font-extrabold text-amber-900">
                    <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
                    <span>No se pudo verificar el abono anterior</span>
                  </div>
                  <p className="leading-relaxed">
                    No se pudo verificar si el movimiento anterior de{' '}
                    <strong>{formatMxn(abonoReconcile.pending.monto)}</strong> (
                    {abonoReconcile.pending.metodo}) quedó registrado. Reintenta verificar antes de
                    ingresar otro movimiento para evitar duplicados.
                  </p>
                  {abonoReconcile.errorMessage && (
                    <p className="text-[11px] font-semibold text-amber-800">
                      Detalle: {abonoReconcile.errorMessage}
                    </p>
                  )}
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={closeAbonoModal}
                    className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700"
                  >
                    Cerrar
                  </button>
                  <button
                    type="button"
                    onClick={() => void reconcilePendingAbono(payingPatient, abonoReconcile.pending)}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-amber-600 px-4 text-xs font-extrabold text-white hover:bg-amber-700"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Reintentar verificación</span>
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={(e) => void handleRecordAbono(e)} className="mt-4 space-y-4">
                {abonoReconcile.phase === 'not_saved' && (
                  <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs font-semibold text-sky-900">
                    El intento anterior no llegó a guardarse; puedes reintentarlo ahora.
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Monto del abono (MXN)
                  </label>
                  <input
                    type="number"
                    required
                    min="0.01"
                    max={payingPatient.saldo_pendiente}
                    step="0.01"
                    value={abonoMonto}
                    onChange={(e) => setAbonoMonto(e.target.value)}
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3 text-base font-extrabold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Método de pago
                  </label>
                  <select
                    value={abonoMetodo}
                    onChange={(e) => setAbonoMetodo(e.target.value as SimplePaymentMethod)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold"
                  >
                    <option value="efectivo">Efectivo</option>
                    <option value="tarjeta">Tarjeta</option>
                    <option value="transferencia">Transferencia</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Nota (opcional)
                  </label>
                  <input
                    type="text"
                    value={abonoNota}
                    onChange={(e) => setAbonoNota(e.target.value)}
                    placeholder="Ej. Liquidó adeudo de consulta anterior"
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div className="flex justify-end gap-3 pt-2">
                  <button
                    type="button"
                    disabled={savingAbono}
                    onClick={closeAbonoModal}
                    className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={savingAbono}
                    className="min-h-[44px] rounded-xl bg-emerald-700 px-5 text-sm font-bold text-white hover:bg-emerald-800"
                  >
                    {savingAbono ? 'Guardando...' : 'Guardar abono'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Confirm Delete Expense Modal */}
      {confirmDeleteExpense && isAdmin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingExpense) setConfirmDeleteExpense(null);
          }}
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
            <h3 className="text-lg font-extrabold text-slate-900">¿Eliminar este gasto?</h3>
            <p className="mt-2 text-sm text-slate-600">
              ¿Estás segura de eliminar el gasto{' '}
              <strong className="text-slate-900">"{confirmDeleteExpense.descripcion}"</strong> por{' '}
              <strong className="text-red-700">{formatMxn(confirmDeleteExpense.monto)}</strong> (
              {confirmDeleteExpense.fecha})? Esta acción actualizará el corte de caja y quedará
              registrada en la Bitácora.
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={deletingExpense}
                onClick={() => setConfirmDeleteExpense(null)}
                className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deletingExpense}
                onClick={() => void handleConfirmDeleteExpense()}
                className="min-h-[44px] rounded-xl bg-red-700 px-5 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-60"
              >
                {deletingExpense ? 'Eliminando...' : 'Sí, eliminar gasto'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Service Modal */}
      {confirmDeleteService && isAdmin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingService) setConfirmDeleteService(null);
          }}
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
            <h3 className="text-lg font-extrabold text-slate-900">¿Eliminar este servicio?</h3>
            <p className="mt-2 text-sm text-slate-600">
              Se eliminará permanentemente{' '}
              <strong className="text-slate-900">"{confirmDeleteService.nombre}"</strong> del
              catálogo de servicios clínicos. Los cobros anteriores emitidos con este servicio no se
              verán afectados.
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={deletingService}
                onClick={() => setConfirmDeleteService(null)}
                className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deletingService}
                onClick={() => void handleConfirmDeleteService()}
                className="min-h-[44px] rounded-xl bg-red-700 px-5 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-60"
              >
                {deletingService ? 'Eliminando...' : 'Sí, eliminar servicio'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Void Ticket Modal (Admin-only) */}
      {voidingTicket && isAdmin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
            <div className="flex items-center gap-2.5 text-red-700">
              <Ban className="h-6 w-6 shrink-0" />
              <h3 className="text-lg font-extrabold text-slate-900">
                Anular comprobante {voidingTicket.folio}
              </h3>
            </div>
            <p className="mt-2 text-xs text-slate-600">
              Paciente:{' '}
              <strong>
                {voidingTicket.patient_apellidos}, {voidingTicket.patient_nombres}
              </strong>{' '}
              • Total: <strong>{formatMxn(voidingTicket.total)}</strong>. Al anular, se excluirá del
              corte de caja, se devolverá el stock de productos vendidos, se ajustará el saldo y se
              registrará en la Bitácora.
            </p>
            <form
              onSubmit={(e) => void handleConfirmVoidTicket(e, { forceReverseAbonos: false })}
              className="mt-4 space-y-4"
            >
              <div>
                <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                  Motivo de cancelación (obligatorio)
                </label>
                <textarea
                  rows={3}
                  required
                  minLength={3}
                  autoFocus
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  placeholder="Ej. Error de captura en el precio o servicio duplicado"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-red-500 focus:outline-none"
                />
              </div>

              {voidLinkedWarning && !voidOverflowWarning && (
                <div className="rounded-xl border border-amber-400 bg-amber-50 p-3 text-xs text-amber-950">
                  <p className="font-bold">⚠️ Abonos vinculados detectados</p>
                  <p className="mt-1">{voidLinkedWarning}</p>
                  <button
                    type="button"
                    disabled={submittingVoid}
                    onClick={(e) => void handleConfirmVoidTicket(e, { forceReverseAbonos: true })}
                    className="mt-2.5 min-h-[38px] w-full rounded-xl bg-amber-700 px-3 py-2 text-xs font-extrabold text-white hover:bg-amber-800 disabled:opacity-50"
                  >
                    {submittingVoid
                      ? 'Anulando y revirtiendo abonos...'
                      : 'Sí, anular comprobante y revertir abonos vinculados'}
                  </button>
                </div>
              )}

              {voidOverflowWarning && (
                <div className="space-y-3 rounded-xl border border-amber-400 bg-amber-50 p-3.5 text-xs text-amber-950">
                  <div>
                    <p className="font-extrabold">
                      ⚠️ Saldo excedente de abonos generales ({formatMxn(voidOverflowWarning.excessAmount)})
                    </p>
                    <p className="mt-1 leading-relaxed">{voidOverflowWarning.message}</p>
                  </div>

                  <div className="space-y-2">
                    <label
                      className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 transition ${
                        voidUnallocatedResolution === 'credit'
                          ? 'border-emerald-500 bg-white'
                          : 'border-amber-200 bg-white/70'
                      }`}
                    >
                      <input
                        type="radio"
                        name="unallocated-resolution"
                        checked={voidUnallocatedResolution === 'credit'}
                        onChange={() => setVoidUnallocatedResolution('credit')}
                        className="mt-0.5 accent-emerald-700"
                      />
                      <span className="font-bold text-slate-900">
                        Guardar {formatMxn(voidOverflowWarning.excessAmount)} como saldo a favor del
                        paciente
                      </span>
                    </label>

                    <label
                      className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 transition ${
                        voidUnallocatedResolution === 'refund'
                          ? 'border-rose-500 bg-white'
                          : 'border-amber-200 bg-white/70'
                      }`}
                    >
                      <input
                        type="radio"
                        name="unallocated-resolution"
                        checked={voidUnallocatedResolution === 'refund'}
                        onChange={() => setVoidUnallocatedResolution('refund')}
                        className="mt-0.5 accent-rose-700"
                      />
                      <span className="font-bold text-slate-900">
                        Registrar devolución en caja de {formatMxn(voidOverflowWarning.excessAmount)}
                      </span>
                    </label>

                    {voidUnallocatedResolution === 'refund' && (
                      <div className="rounded-xl border border-rose-200 bg-white p-2.5">
                        <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
                          Método de devolución en caja
                        </label>
                        <select
                          value={voidRefundMethod}
                          onChange={(e) =>
                            setVoidRefundMethod(e.target.value as SimplePaymentMethod)
                          }
                          className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-900"
                        >
                          <option value="efectivo">Efectivo</option>
                          <option value="tarjeta">Tarjeta</option>
                          <option value="transferencia">Transferencia</option>
                        </select>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={submittingVoid}
                    onClick={(e) =>
                      void handleConfirmVoidTicket(e, {
                        forceReverseAbonos: voidConfirmedForceAbonos || Boolean(voidLinkedWarning),
                        useOverflowResolution: true,
                      })
                    }
                    className="min-h-[40px] w-full rounded-xl bg-red-700 px-3 py-2 text-xs font-extrabold text-white hover:bg-red-800 disabled:opacity-50"
                  >
                    {submittingVoid
                      ? 'Procesando anulación...'
                      : voidUnallocatedResolution === 'credit'
                        ? `Confirmar anulación y guardar ${formatMxn(voidOverflowWarning.excessAmount)} a favor`
                        : `Confirmar anulación y devolver ${formatMxn(voidOverflowWarning.excessAmount)} (${voidRefundMethod})`}
                  </button>
                </div>
              )}

              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  disabled={submittingVoid}
                  onClick={resetVoidModalState}
                  className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700"
                >
                  Cerrar
                </button>
                {!voidLinkedWarning && !voidOverflowWarning && (
                  <button
                    type="submit"
                    disabled={submittingVoid}
                    className="min-h-[42px] rounded-xl bg-red-600 px-5 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {submittingVoid ? 'Anulando...' : 'Sí, anular comprobante'}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin-only Credit Refund Modal (Devolver saldo a favor) */}
      {creditRefundModalOpen && selectedPatient && isAdmin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-rose-700">
                <Wallet className="h-5 w-5 shrink-0" />
                <h3 className="text-lg font-extrabold text-slate-900">Devolver saldo a favor</h3>
              </div>
              <button
                type="button"
                disabled={savingCreditRefund}
                onClick={closeCreditRefundModal}
                className="flex h-8 w-8 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-2 text-xs text-slate-600">
              Paciente:{' '}
              <strong>
                {selectedPatient.apellidos}, {selectedPatient.nombres}
              </strong>{' '}
              • Disponible:{' '}
              <strong className="text-emerald-700">{formatMxn(availableSaldoAFavor)}</strong>. Se
              registrará un ajuste negativo trazable en Corte de Caja y en la Bitácora.
            </p>

            {creditRefundReconcile.phase === 'checking' ? (
              <div className="mt-5 space-y-4">
                <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-700">
                  <RefreshCw className="h-5 w-5 shrink-0 animate-spin text-rose-600" />
                  <span>Verificando movimiento anterior...</span>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={closeCreditRefundModal}
                    className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700"
                  >
                    Cerrar
                  </button>
                </div>
              </div>
            ) : creditRefundReconcile.phase === 'recovered' ? (
              <div className="mt-4 space-y-4">
                <div className="space-y-2 rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-xs text-emerald-950">
                  <div className="flex items-center gap-2 font-extrabold text-emerald-800">
                    <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" />
                    <span>Devolución anterior ya registrada</span>
                  </div>
                  <p className="leading-relaxed">
                    La devolución anterior de{' '}
                    <strong>{formatMxn(creditRefundReconcile.amount)}</strong> (
                    {creditRefundReconcile.method}) ya quedó registrada antes de la interrupción.
                    Saldo a favor actual:{' '}
                    <strong>{formatMxn(creditRefundReconcile.remainingBalance)}</strong>.
                  </p>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                  {creditRefundReconcile.remainingBalance > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        pendingUncertainCreditRefundRef.current = null;
                        preserveCreditRefundKeyForSigRef.current = null;
                        creditRefundIdempotencyKeyRef.current = generateIdempotencyKey();
                        setCreditRefundMonto(creditRefundReconcile.remainingBalance.toFixed(2));
                        setCreditRefundMetodo('efectivo');
                        setCreditRefundMotivo('');
                        setCreditRefundReconcile({ phase: 'idle' });
                      }}
                      className="min-h-[42px] rounded-xl border border-rose-300 bg-rose-50 px-4 text-xs font-extrabold text-rose-800 hover:bg-rose-100"
                    >
                      Registrar otra devolución adicional
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={closeCreditRefundModal}
                    className="min-h-[42px] rounded-xl bg-emerald-700 px-5 text-xs font-extrabold text-white hover:bg-emerald-800"
                  >
                    Listo, cerrar
                  </button>
                </div>
              </div>
            ) : creditRefundReconcile.phase === 'uncertain' ? (
              <div className="mt-4 space-y-4">
                <div className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
                  <div className="flex items-center gap-2 font-extrabold text-amber-900">
                    <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
                    <span>No se pudo verificar la devolución anterior</span>
                  </div>
                  <p className="leading-relaxed">
                    No se pudo verificar si el movimiento anterior de{' '}
                    <strong>{formatMxn(creditRefundReconcile.pending.monto)}</strong> (
                    {creditRefundReconcile.pending.metodo}) quedó registrado. Reintenta verificar
                    antes de ingresar otro movimiento para evitar duplicados.
                  </p>
                  {creditRefundReconcile.errorMessage && (
                    <p className="text-[11px] font-semibold text-amber-800">
                      Detalle: {creditRefundReconcile.errorMessage}
                    </p>
                  )}
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={closeCreditRefundModal}
                    className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700"
                  >
                    Cerrar
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void reconcilePendingCreditRefund(
                        selectedPatient,
                        creditRefundReconcile.pending
                      )
                    }
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-amber-600 px-4 text-xs font-extrabold text-white hover:bg-amber-700"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Reintentar verificación</span>
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={(e) => void handleConfirmCreditRefund(e)}
                className="mt-4 space-y-3.5"
              >
                {creditRefundReconcile.phase === 'not_saved' && (
                  <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs font-semibold text-sky-900">
                    El intento anterior no llegó a guardarse; puedes reintentarlo ahora.
                  </div>
                )}
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-xs font-bold uppercase text-slate-500">
                      Monto a devolver (MXN) *
                    </label>
                    <button
                      type="button"
                      onClick={() => setCreditRefundMonto(availableSaldoAFavor.toFixed(2))}
                      className="rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-extrabold text-emerald-900 hover:bg-emerald-200"
                    >
                      Devolver todo
                    </button>
                  </div>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={creditRefundMonto}
                    onChange={(e) => setCreditRefundMonto(sanitizeMoneyInput(e.target.value))}
                    placeholder="0.00"
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm font-extrabold text-slate-900 focus:border-rose-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Método de devolución *
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['efectivo', 'tarjeta', 'transferencia'] as SimplePaymentMethod[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setCreditRefundMetodo(m)}
                        className={`min-h-[38px] rounded-xl border text-xs font-bold capitalize transition ${
                          creditRefundMetodo === m
                            ? 'border-rose-600 bg-rose-600 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Motivo de devolución (obligatorio) *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={creditRefundMotivo}
                    onChange={(e) => setCreditRefundMotivo(e.target.value)}
                    placeholder="Ej. Paciente solicitó devolución en efectivo del saldo a favor"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 focus:border-rose-500 focus:outline-none"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={savingCreditRefund}
                    onClick={closeCreditRefundModal}
                    className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={savingCreditRefund}
                    className="min-h-[42px] rounded-xl bg-rose-600 px-5 text-xs font-extrabold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    {savingCreditRefund ? 'Procesando...' : 'Confirmar devolución'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Printable Ticket PDF Preview Modal */}
      {viewingTicket && (
        <TicketPdfModal
          ticket={viewingTicket}
          patientPhone={
            selectedPatient?.id === viewingTicket.patient_id ? selectedPatient.telefono : undefined
          }
          onClose={() => setViewingTicket(null)}
        />
      )}
    </div>
  );
}
