import type {
  AbsencesReportResponse,
  ActivityLogsResponse,
  AppSettings,
  Appointment,
  AppointmentPayload,
  AppointmentsListResponse,
  AppointmentStatus,
  BackupFileInfo,
  BackupInspectResult,
  CashRegisterReport,
  ClinicReportsOverview,
  ConsentPayload,
  CreatePodogramaReportPayload,
  CreateTicketPayload,
  CustomPodogramaFinding,
  DebtPayment,
  DocumentSearchResult,
  DocumentType,
  DuplicatePatientMatch,
  EvolutionPdfPayload,
  Expense,
  InventoryItem,
  InventoryItemPayload,
  InventoryItemType,
  InventoryListResponse,
  InventoryMovement,
  InventoryMovementType,
  MobileBridgeSessionInfo,
  MobileBridgeSessionStatus,
  MobileOcrFile,
  OrthoticOrder,
  OrthoticStatus,
  Patient,
  PatientDocument,
  PatientEvolution,
  PatientFilter,
  PatientPayload,
  PatientRiskAssessmentsResponse,
  PatientSort,
  PatientsListResponse,
  PhotoComparison,
  PhotoMoment,
  PodogramaDraft,
  PodogramaFindingsConfig,
  PodogramaReport,
  PublicBranding,
  RecommendationTemplate,
  RecurrentDueResponse,
  RiskAssessmentRecord,
  FactorDeRiesgoData,
  ServiceCatalogItem,
  SettingsResponse,
  SimplePaymentMethod,
  StorageStats,
  Ticket,
  UploadDocumentPayload,
  User,
  Visit,
  VisitPayload,
  VisitPhoto,
  WhatsAppBotConfig,
  WhatsAppBotStatusResponse,
  WhatsAppLogEntry,
  WhatsAppRuleType,
} from '../types';

const TOKEN_STORAGE_KEY = 'podologia_auth_token';

let resolvedApiBaseUrl: string | null = null;

export class ApiError extends Error {
  status: number;
  data?: Record<string, unknown>;

  constructor(message: string, status: number, data?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export function getStoredToken(): string | null {
  try {
    return (
      window.sessionStorage.getItem(TOKEN_STORAGE_KEY) ||
      window.localStorage.getItem(TOKEN_STORAGE_KEY)
    );
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null, rememberMe = false): void {
  try {
    if (!token) {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    } else if (rememberMe) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

async function getApiBaseUrl(): Promise<string> {
  if (resolvedApiBaseUrl !== null) {
    return resolvedApiBaseUrl;
  }
  if (window.podologiaAPI?.getAppConfig) {
    try {
      const config = await window.podologiaAPI.getAppConfig();
      if (config.apiBaseUrl) {
        resolvedApiBaseUrl = config.apiBaseUrl;
        return resolvedApiBaseUrl;
      }
    } catch (err) {
      console.warn('[api] Failed to fetch Electron app config, falling back to relative origin:', err);
    }
  }
  resolvedApiBaseUrl = '';
  return resolvedApiBaseUrl;
}

function handleUnauthorizedResponse(path: string): void {
  if (
    path === '/api/auth/verify-password' ||
    path === '/api/auth/change-password' ||
    path === '/api/auth/login'
  ) {
    return;
  }
  const hadToken = Boolean(getStoredToken());
  setStoredToken(null);
  if (hadToken && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('podologia:session-expired'));
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const baseUrl = await getApiBaseUrl();
  const token = getStoredToken();
  const headers = new Headers(init.headers);

  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers,
    });
  } catch {
    throw new ApiError(
      'No se pudo conectar con el servidor interno de la clínica. Verifica que la aplicación esté abierta.',
      0
    );
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
        ? payload.error
        : 'Ocurrió un error al procesar la solicitud.';
    if (response.status === 401) {
      handleUnauthorizedResponse(path);
    }
    const payloadObj =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : undefined;
    throw new ApiError(message, response.status, payloadObj);
  }

  return payload as T;
}

async function fetchAuthenticatedBlob(path: string): Promise<Blob> {
  const baseUrl = await getApiBaseUrl();
  const token = getStoredToken();
  const headers = new Headers();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, { headers });
  } catch {
    throw new ApiError('No se pudo cargar el archivo desde el servidor local.', 0);
  }

  if (!response.ok) {
    if (response.status === 401) {
      handleUnauthorizedResponse(path);
    }
    throw new ApiError('No se pudo abrir el archivo solicitado.', response.status);
  }

  return response.blob();
}

export const apiClient = {
  async getLoginProfiles(): Promise<User[]> {
    const data = await request<{ users: User[] }>('/api/auth/users');
    return data.users;
  },

  async login(
    username: string,
    password: string,
    rememberMe = false
  ): Promise<{ token: string; user: User }> {
    const data = await request<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password, rememberMe }),
    });
    setStoredToken(data.token, rememberMe);
    return data;
  },

  async getCurrentUser(): Promise<User> {
    const data = await request<{ user: User }>('/api/auth/me');
    return data.user;
  },

  async logout(): Promise<void> {
    try {
      await request('/api/auth/logout', { method: 'POST' });
    } finally {
      setStoredToken(null);
    }
  },

  async listPatients(params: {
    q?: string;
    filter?: PatientFilter;
    letter?: string;
    sort?: PatientSort;
  } = {}): Promise<PatientsListResponse> {
    const searchParams = new URLSearchParams();
    if (params.q && params.q.trim()) {
      searchParams.set('q', params.q.trim());
    }
    if (params.filter && params.filter !== 'all') {
      searchParams.set('filter', params.filter);
    }
    if (params.letter) {
      searchParams.set('letter', params.letter);
    }
    if (params.sort && params.sort !== 'az') {
      searchParams.set('sort', params.sort);
    }
    const qs = searchParams.toString();
    return request<PatientsListResponse>(`/api/patients${qs ? `?${qs}` : ''}`);
  },

  async getPatient(id: number): Promise<Patient> {
    const data = await request<{ patient: Patient }>(`/api/patients/${id}`);
    return data.patient;
  },

  async createPatient(payload: PatientPayload): Promise<Patient> {
    const data = await request<{ patient: Patient }>('/api/patients', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.patient;
  },

  async updatePatient(id: number, payload: PatientPayload): Promise<Patient> {
    const data = await request<{ patient: Patient }>(`/api/patients/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return data.patient;
  },

  async deletePatient(id: number): Promise<void> {
    await request(`/api/patients/${id}`, { method: 'DELETE' });
  },

  async archivePatient(id: number, archivado: boolean): Promise<Patient> {
    const data = await request<{ patient: Patient }>(`/api/patients/${id}/archive`, {
      method: 'POST',
      body: JSON.stringify({ archivado }),
    });
    return data.patient;
  },

  // --- Phase 2: Clinical Visits & Photos ---
  async listVisits(patientId: number, includeVoided = false): Promise<Visit[]> {
    const qs = includeVoided ? '?include_voided=1' : '';
    const data = await request<{ visits: Visit[] }>(`/api/patients/${patientId}/visits${qs}`);
    return data.visits;
  },

  async signVisit(
    visitId: number,
    payload?: {
      expected_revision?: number;
      referencia_medica?: string;
      disposicion_clinica?: string;
    }
  ): Promise<Visit> {
    const data = await request<{ visit: Visit }>(`/api/visits/${visitId}/sign`, {
      method: 'POST',
      body: payload ? JSON.stringify(payload) : undefined,
    });
    return data.visit;
  },

  async voidVisit(
    visitId: number,
    motivo: string
  ): Promise<{ visit: Visit; consultas_completadas: number }> {
    return request<{ visit: Visit; consultas_completadas: number }>(`/api/visits/${visitId}/void`, {
      method: 'POST',
      body: JSON.stringify({ motivo }),
    });
  },

  async createVisit(
    patientId: number,
    payload: VisitPayload
  ): Promise<{ visit: Visit; consultas_completadas: number }> {
    return request<{ visit: Visit; consultas_completadas: number }>(
      `/api/patients/${patientId}/visits`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  async updateVisit(visitId: number, payload: VisitPayload): Promise<Visit> {
    const data = await request<{ visit: Visit }>(`/api/visits/${visitId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return data.visit;
  },

  async deleteVisit(visitId: number): Promise<{ consultas_completadas: number }> {
    return request<{ consultas_completadas: number }>(`/api/visits/${visitId}`, {
      method: 'DELETE',
    });
  },

  async uploadVisitPhoto(
    visitId: number,
    payload: { momento: PhotoMoment; dataUrl: string; nota?: string; operation_id?: string }
  ): Promise<VisitPhoto> {
    const data = await request<{ photo: VisitPhoto }>(`/api/visits/${visitId}/photos`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.photo;
  },

  async fetchVisitPhotoBlob(photoId: number): Promise<Blob> {
    return fetchAuthenticatedBlob(`/api/visits/photos/${photoId}/file`);
  },

  async deleteVisitPhoto(photoId: number): Promise<void> {
    await request(`/api/visits/photos/${photoId}`, { method: 'DELETE' });
  },

  async savePhotoComparison(
    visitId: number,
    payload: {
      before_photo_id?: number | null;
      after_photo_id?: number | null;
      titulo: string;
      nota?: string;
      dataUrl: string;
      operation_id?: string;
    }
  ): Promise<PhotoComparison> {
    const data = await request<{ comparison: PhotoComparison }>(
      `/api/visits/${visitId}/comparisons`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return data.comparison;
  },

  async fetchComparisonBlob(comparisonId: number): Promise<Blob> {
    return fetchAuthenticatedBlob(`/api/visits/comparisons/${comparisonId}/file`);
  },

  async deletePhotoComparison(comparisonId: number): Promise<void> {
    await request(`/api/visits/comparisons/${comparisonId}`, { method: 'DELETE' });
  },

  async fetchVisitSummaryPdfBlob(visitId: number): Promise<Blob> {
    return fetchAuthenticatedBlob(`/api/visits/${visitId}/summary-pdf`);
  },

  async fetchVisitCompletePdfBlob(visitId: number): Promise<Blob> {
    return fetchAuthenticatedBlob(`/api/visits/${visitId}/complete-pdf`);
  },

  // --- Local Wi-Fi QR Phone Upload Bridge ---
  async createMobileBridgeSession(payload: {
    target: 'visit' | 'ocr';
    visitId?: number;
    momento?: PhotoMoment;
    patientName?: string;
  }): Promise<MobileBridgeSessionInfo> {
    return request<MobileBridgeSessionInfo>('/api/mobile-bridge/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async pollMobileBridgeSession(sessionId: string): Promise<MobileBridgeSessionStatus> {
    return request<MobileBridgeSessionStatus>(
      `/api/mobile-bridge/sessions/${encodeURIComponent(sessionId)}`
    );
  },

  async closeMobileBridgeSession(sessionId: string): Promise<void> {
    await request(`/api/mobile-bridge/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  },

  async setMobileActiveTarget(payload: {
    target: 'visit' | 'ocr';
    visitId?: number;
    momento?: PhotoMoment;
    patientName?: string;
  }): Promise<void> {
    await request('/api/mobile-bridge/active-target', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async pollMobileInbox(
    target: 'visit' | 'ocr',
    visitId?: number
  ): Promise<{ visitPhotos: VisitPhoto[]; ocrFiles: MobileOcrFile[] }> {
    const sp = new URLSearchParams({ target });
    if (visitId) sp.set('visitId', String(visitId));
    return request<{ visitPhotos: VisitPhoto[]; ocrFiles: MobileOcrFile[] }>(
      `/api/mobile-bridge/inbox?${sp.toString()}`
    );
  },

  async ackMobileInbox(payload: {
    ocrFileId?: string;
    visitId?: number;
    photoId?: number;
  }): Promise<void> {
    await request('/api/mobile-bridge/inbox/ack', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async regenerateMobileBridgeToken(): Promise<{
    uploadUrl: string;
    qrDataUrl: string;
    lanIp: string;
    port: number;
    persistent: boolean;
  }> {
    return request('/api/mobile-bridge/regenerate-token', {
      method: 'POST',
    });
  },

  // --- Clinic Reports / Dashboard ---
  async getClinicReportsOverview(months: number | 'all' = 6): Promise<ClinicReportsOverview> {
    return request<ClinicReportsOverview>(
      `/api/reports/overview?months=${encodeURIComponent(String(months))}`
    );
  },

  // --- Phase 2: Informed Consent PDF & Documents ---
  async listDocuments(patientId: number): Promise<PatientDocument[]> {
    const data = await request<{ documents: PatientDocument[] }>(
      `/api/patients/${patientId}/documents`
    );
    return data.documents;
  },

  async createSignedConsent(
    patientId: number,
    payload: ConsentPayload
  ): Promise<{ document: PatientDocument; folio: string }> {
    return request<{ document: PatientDocument; folio: string }>(
      `/api/patients/${patientId}/documents/consent`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  async fetchDocumentBlob(documentId: number): Promise<Blob> {
    return fetchAuthenticatedBlob(`/api/documents/${documentId}/file`);
  },

  async deleteDocument(documentId: number): Promise<void> {
    await request(`/api/documents/${documentId}`, { method: 'DELETE' });
  },

  // --- Phase 3: Agenda, Attendance, Absences & Recurrent Follow-ups ---
  async listAppointments(params: {
    date?: string;
    from?: string;
    to?: string;
    estado?: AppointmentStatus | 'all';
    patient_id?: number;
    q?: string;
  } = {}): Promise<AppointmentsListResponse> {
    const searchParams = new URLSearchParams();
    if (params.date) searchParams.set('date', params.date);
    if (params.from) searchParams.set('from', params.from);
    if (params.to) searchParams.set('to', params.to);
    if (params.estado && params.estado !== 'all') searchParams.set('estado', params.estado);
    if (params.patient_id) searchParams.set('patient_id', String(params.patient_id));
    if (params.q && params.q.trim()) searchParams.set('q', params.q.trim());
    const qs = searchParams.toString();
    return request<AppointmentsListResponse>(`/api/appointments${qs ? `?${qs}` : ''}`);
  },

  async createAppointment(payload: AppointmentPayload): Promise<Appointment> {
    const data = await request<{ appointment: Appointment }>('/api/appointments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.appointment;
  },

  async updateAppointment(id: number, payload: AppointmentPayload): Promise<Appointment> {
    const data = await request<{ appointment: Appointment }>(`/api/appointments/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return data.appointment;
  },

  async updateAppointmentStatus(
    id: number,
    estado: AppointmentStatus,
    notas?: string
  ): Promise<Appointment> {
    const data = await request<{ appointment: Appointment }>(`/api/appointments/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify(notas !== undefined ? { estado, notas } : { estado }),
    });
    return data.appointment;
  },

  async deleteAppointment(id: number): Promise<void> {
    await request(`/api/appointments/${id}`, { method: 'DELETE' });
  },

  async getAbsencesReport(days = 90): Promise<AbsencesReportResponse> {
    return request<AbsencesReportResponse>(`/api/appointments/absences?days=${days}`);
  },

  async getRecurrentDue(): Promise<RecurrentDueResponse> {
    return request<RecurrentDueResponse>('/api/appointments/recurrent-due');
  },

  // --- Phase 4: Inventory ---
  async listInventory(params: {
    tipo?: InventoryItemType | 'all';
    alert?: 'all' | 'low_stock' | 'expiring';
    q?: string;
    include_inactive?: boolean;
  } = {}): Promise<InventoryListResponse> {
    const sp = new URLSearchParams();
    if (params.tipo && params.tipo !== 'all') sp.set('tipo', params.tipo);
    if (params.alert && params.alert !== 'all') sp.set('alert', params.alert);
    if (params.q && params.q.trim()) sp.set('q', params.q.trim());
    if (params.include_inactive) sp.set('include_inactive', '1');
    const qs = sp.toString();
    return request<InventoryListResponse>(`/api/inventory${qs ? `?${qs}` : ''}`);
  },

  async listInventoryMovements(itemId?: number, limit = 40): Promise<InventoryMovement[]> {
    const sp = new URLSearchParams();
    if (itemId) sp.set('item_id', String(itemId));
    sp.set('limit', String(limit));
    const data = await request<{ movements: InventoryMovement[] }>(
      `/api/inventory/movements?${sp.toString()}`
    );
    return data.movements;
  },

  async createInventoryItem(payload: InventoryItemPayload): Promise<InventoryItem> {
    const data = await request<{ item: InventoryItem }>('/api/inventory', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.item;
  },

  async updateInventoryItem(
    id: number,
    payload: Partial<InventoryItemPayload> & { activo?: boolean }
  ): Promise<InventoryItem> {
    const data = await request<{ item: InventoryItem }>(`/api/inventory/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return data.item;
  },

  async adjustInventoryStock(
    id: number,
    payload: {
      tipo_movimiento: Exclude<InventoryMovementType, 'venta'>;
      cantidad: number;
      motivo?: string;
      operation_id?: string;
    }
  ): Promise<InventoryItem> {
    const data = await request<{ item: InventoryItem }>(`/api/inventory/${id}/adjust`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.item;
  },

  async deleteInventoryItem(id: number): Promise<void> {
    await request(`/api/inventory/${id}`, { method: 'DELETE' });
  },

  // --- Phase 5: Billing, Services, Debts, Expenses & Cash Register ---
  async listServices(includeInactive = false): Promise<ServiceCatalogItem[]> {
    const data = await request<{ services: ServiceCatalogItem[] }>(
      `/api/billing/services${includeInactive ? '?include_inactive=1' : ''}`
    );
    return data.services;
  },

  async createService(payload: {
    nombre: string;
    precio_base: number;
    precio_vip?: number | null;
  }): Promise<ServiceCatalogItem> {
    const data = await request<{ service: ServiceCatalogItem }>('/api/billing/services', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.service;
  },

  async updateService(
    id: number,
    payload: { nombre?: string; precio_base?: number; precio_vip?: number | null; activo?: boolean }
  ): Promise<ServiceCatalogItem> {
    const data = await request<{ service: ServiceCatalogItem }>(`/api/billing/services/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return data.service;
  },

  async deleteService(id: number): Promise<void> {
    await request(`/api/billing/services/${id}`, { method: 'DELETE' });
  },

  async listTickets(
    params: {
      from?: string;
      to?: string;
      patient_id?: number;
      estado?: 'activo' | 'cancelado' | 'all';
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<Ticket[]> {
    const sp = new URLSearchParams();
    if (params.from) sp.set('from', params.from);
    if (params.to) sp.set('to', params.to);
    if (params.patient_id) sp.set('patient_id', String(params.patient_id));
    if (params.estado) sp.set('estado', params.estado);
    if (params.limit !== undefined) sp.set('limit', String(params.limit));
    if (params.offset !== undefined) sp.set('offset', String(params.offset));
    const qs = sp.toString();
    const data = await request<{
      tickets: Ticket[];
      total: number;
      limit: number;
      offset: number;
      has_more: boolean;
    }>(`/api/billing/tickets${qs ? `?${qs}` : ''}`);
    return data.tickets;
  },

  async getTicketByIdempotencyKey(
    key: string
  ): Promise<{ ticket: Ticket; patient: Patient } | null> {
    try {
      return await request<{ ticket: Ticket; patient: Patient }>(
        `/api/billing/tickets/by-idempotency/${encodeURIComponent(key)}`
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  },

  async createTicket(
    payload: CreateTicketPayload
  ): Promise<{
    ticket: Ticket;
    patient: Patient;
    pdf_warning?: boolean;
    idempotent_replay?: boolean;
  }> {
    return request<{
      ticket: Ticket;
      patient: Patient;
      pdf_warning?: boolean;
      idempotent_replay?: boolean;
    }>('/api/billing/tickets', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async fetchTicketPdfBlob(ticketId: number): Promise<Blob> {
    return fetchAuthenticatedBlob(`/api/billing/tickets/${ticketId}/pdf`);
  },

  async listDebtPayments(
    params: {
      from?: string;
      to?: string;
      patient_id?: number;
      estado?: 'activo' | 'revertido' | 'all';
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<DebtPayment[]> {
    const sp = new URLSearchParams();
    if (params.from) sp.set('from', params.from);
    if (params.to) sp.set('to', params.to);
    if (params.patient_id) sp.set('patient_id', String(params.patient_id));
    if (params.estado) sp.set('estado', params.estado);
    if (params.limit !== undefined) sp.set('limit', String(params.limit));
    if (params.offset !== undefined) sp.set('offset', String(params.offset));
    const qs = sp.toString();
    const data = await request<{
      payments: DebtPayment[];
      total: number;
      limit: number;
      offset: number;
      has_more: boolean;
    }>(`/api/billing/debt-payments${qs ? `?${qs}` : ''}`);
    return data.payments;
  },

  async getDebtPaymentByIdempotencyKey(
    key: string
  ): Promise<{ payment: DebtPayment; saldo_pendiente: number } | null> {
    try {
      return await request<{ payment: DebtPayment; saldo_pendiente: number }>(
        `/api/billing/debt-payments/by-idempotency/${encodeURIComponent(key)}`
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  },

  async recordDebtPayment(payload: {
    patient_id: number;
    ticket_id?: number | null;
    fecha: string;
    monto: number;
    metodo_pago: SimplePaymentMethod;
    nota?: string;
    idempotency_key: string;
  }): Promise<{ payment: DebtPayment; saldo_pendiente: number; idempotent_replay?: boolean }> {
    return request<{ payment: DebtPayment; saldo_pendiente: number; idempotent_replay?: boolean }>(
      '/api/billing/debt-payments',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  async listExpenses(
    params: { from?: string; to?: string; limit?: number; offset?: number } = {}
  ): Promise<Expense[]> {
    const sp = new URLSearchParams();
    if (params.from) sp.set('from', params.from);
    if (params.to) sp.set('to', params.to);
    if (params.limit !== undefined) sp.set('limit', String(params.limit));
    if (params.offset !== undefined) sp.set('offset', String(params.offset));
    const qs = sp.toString();
    const data = await request<{
      expenses: Expense[];
      total: number;
      limit: number;
      offset: number;
      has_more: boolean;
    }>(`/api/billing/expenses${qs ? `?${qs}` : ''}`);
    return data.expenses;
  },

  async getExpenseByIdempotencyKey(key: string): Promise<{ expense: Expense } | null> {
    try {
      return await request<{ expense: Expense }>(
        `/api/billing/expenses/by-idempotency/${encodeURIComponent(key)}`
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  },

  async createExpense(payload: {
    fecha: string;
    categoria: string;
    descripcion: string;
    monto: number;
    metodo_pago: SimplePaymentMethod;
    idempotency_key?: string;
  }): Promise<Expense> {
    const data = await request<{ expense: Expense }>('/api/billing/expenses', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.expense;
  },

  async deleteExpense(id: number): Promise<void> {
    await request(`/api/billing/expenses/${id}`, { method: 'DELETE' });
  },

  async getCashRegisterReport(from: string, to: string): Promise<CashRegisterReport> {
    return request<CashRegisterReport>(
      `/api/billing/cash-register?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    );
  },

  async fetchCashRegisterPdfBlob(from: string, to: string): Promise<Blob> {
    return fetchAuthenticatedBlob(
      `/api/billing/cash-register/pdf?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    );
  },

  async fetchCashRegisterCsvBlob(from: string, to: string): Promise<Blob> {
    return fetchAuthenticatedBlob(
      `/api/billing/cash-register/csv?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    );
  },

  async voidTicket(
    ticketId: number,
    motivo: string,
    forceReverseAbonos = false,
    options?: {
      expected_abono_ids?: number[];
      expected_abonos_total?: number;
      unallocated_resolution?: 'credit' | 'refund';
      unallocated_refund_method?: SimplePaymentMethod;
    }
  ): Promise<{
    ticket: Ticket;
    patient: Patient;
    unallocated_resolution?: 'credit' | 'refund' | null;
    excess_amount?: number;
    saldo_a_favor?: number;
  }> {
    return request<{
      ticket: Ticket;
      patient: Patient;
      unallocated_resolution?: 'credit' | 'refund' | null;
      excess_amount?: number;
      saldo_a_favor?: number;
    }>(`/api/billing/tickets/${ticketId}/void`, {
      method: 'POST',
      body: JSON.stringify({
        motivo,
        force_reverse_abonos: forceReverseAbonos,
        ...(options?.expected_abono_ids !== undefined
          ? { expected_abono_ids: options.expected_abono_ids }
          : {}),
        ...(options?.expected_abonos_total !== undefined
          ? { expected_abonos_total: options.expected_abonos_total }
          : {}),
        ...(options?.unallocated_resolution !== undefined
          ? { unallocated_resolution: options.unallocated_resolution }
          : {}),
        ...(options?.unallocated_refund_method !== undefined
          ? { unallocated_refund_method: options.unallocated_refund_method }
          : {}),
      }),
    });
  },

  async getCreditRefundByIdempotencyKey(key: string): Promise<{
    adjustment: {
      id: number;
      monto: number;
      metodo_pago: SimplePaymentMethod;
      motivo?: string | null;
      fecha?: string;
    };
    patient: Patient;
  } | null> {
    try {
      return await request<{
        adjustment: {
          id: number;
          monto: number;
          metodo_pago: SimplePaymentMethod;
          motivo?: string | null;
          fecha?: string;
        };
        patient: Patient;
      }>(`/api/billing/credit-refunds/by-idempotency/${encodeURIComponent(key)}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  },

  async refundPatientCredit(
    patientId: number,
    payload: {
      monto: number;
      metodo_pago: SimplePaymentMethod;
      motivo: string;
      fecha?: string;
      idempotency_key?: string;
    }
  ): Promise<{ adjustment: unknown; patient: Patient }> {
    return request<{ adjustment: unknown; patient: Patient }>(
      `/api/billing/patients/${patientId}/credit-refund`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  async fetchClinicReportsPdfBlob(months: number | 'all' = 6): Promise<Blob> {
    return fetchAuthenticatedBlob(
      `/api/reports/overview/pdf?months=${encodeURIComponent(String(months))}`
    );
  },

  async fetchClinicReportsCsvBlob(months: number | 'all' = 6): Promise<Blob> {
    return fetchAuthenticatedBlob(
      `/api/reports/overview/csv?months=${encodeURIComponent(String(months))}`
    );
  },

  async checkDuplicatePatients(params: {
    apellidos: string;
    nombres: string;
    telefono?: string;
    excludeId?: number;
  }): Promise<DuplicatePatientMatch[]> {
    const sp = new URLSearchParams();
    if (params.apellidos.trim()) sp.set('apellidos', params.apellidos.trim());
    if (params.nombres.trim()) sp.set('nombres', params.nombres.trim());
    if (params.telefono?.trim()) sp.set('telefono', params.telefono.trim());
    if (params.excludeId) sp.set('exclude_id', String(params.excludeId));
    const data = await request<{ duplicates: DuplicatePatientMatch[] }>(
      `/api/patients/check-duplicate?${sp.toString()}`
    );
    return data.duplicates;
  },

  async fetchFullChartPdfBlob(patientId: number): Promise<Blob> {
    return fetchAuthenticatedBlob(`/api/patients/${patientId}/full-chart-pdf`);
  },

  // --- Phase 6: OCR Scanner & Global Document Search ---
  async uploadPatientDocument(
    patientId: number,
    payload: UploadDocumentPayload
  ): Promise<PatientDocument> {
    const data = await request<{ document: PatientDocument }>(
      `/api/patients/${patientId}/documents/upload`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return data.document;
  },

  async updateDocumentOcr(
    documentId: number,
    payload: { titulo?: string; tipo?: DocumentType; ocr_text?: string; fecha_documento?: string }
  ): Promise<PatientDocument> {
    const data = await request<{ document: PatientDocument }>(`/api/documents/${documentId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return data.document;
  },

  async searchDocuments(params: {
    q?: string;
    tipo?: DocumentType | 'all';
    patient_id?: number;
  } = {}): Promise<{ results: DocumentSearchResult[]; total: number; elapsedMs: number }> {
    const sp = new URLSearchParams();
    if (params.q && params.q.trim()) sp.set('q', params.q.trim());
    if (params.tipo && params.tipo !== 'all') sp.set('tipo', params.tipo);
    if (params.patient_id) sp.set('patient_id', String(params.patient_id));
    const qs = sp.toString();
    return request<{ results: DocumentSearchResult[]; total: number; elapsedMs: number }>(
      `/api/documents/search${qs ? `?${qs}` : ''}`
    );
  },

  // --- Mapa Podal Drafts (Auto-Save per Patient) & Reports ---
  async getPodogramaDraft(patientId: number): Promise<PodogramaDraft | null> {
    const data = await request<{ draft: PodogramaDraft | null }>(
      `/api/podograma/draft/${patientId}`
    );
    return data.draft;
  },

  async savePodogramaDraft(
    patientId: number,
    payload: Omit<CreatePodogramaReportPayload, 'patient_id' | 'generate_pdf'>
  ): Promise<PodogramaDraft> {
    const data = await request<{ draft: PodogramaDraft }>(`/api/podograma/draft/${patientId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return data.draft;
  },

  async listPodogramaReports(patientId?: number): Promise<PodogramaReport[]> {
    const qs = patientId ? `?patient_id=${patientId}` : '';
    const data = await request<{ reports: PodogramaReport[] }>(`/api/podograma/reports${qs}`);
    return data.reports;
  },

  async createPodogramaReport(payload: CreatePodogramaReportPayload): Promise<PodogramaReport> {
    const data = await request<{ report: PodogramaReport }>('/api/podograma/reports', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.report;
  },

  async fetchPodogramaReportPdfBlob(reportId: number): Promise<Blob> {
    return fetchAuthenticatedBlob(`/api/podograma/reports/${reportId}/pdf`);
  },

  async deletePodogramaReport(reportId: number): Promise<void> {
    await request(`/api/podograma/reports/${reportId}`, { method: 'DELETE' });
  },

  // --- Admin-only Activity Logs ---
  async listActivityLogs(params: {
    module?: string;
    username?: string;
    from?: string;
    to?: string;
    q?: string;
    limit?: number;
  } = {}): Promise<ActivityLogsResponse> {
    const sp = new URLSearchParams();
    if (params.module && params.module !== 'all') sp.set('module', params.module);
    if (params.username && params.username !== 'all') sp.set('username', params.username);
    if (params.from) sp.set('from', params.from);
    if (params.to) sp.set('to', params.to);
    if (params.q && params.q.trim()) sp.set('q', params.q.trim());
    if (params.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString();
    return request<ActivityLogsResponse>(`/api/logs${qs ? `?${qs}` : ''}`);
  },

  // --- Settings, Backups & Restore ---
  async getSettings(): Promise<SettingsResponse> {
    return request<SettingsResponse>('/api/settings');
  },

  async updateSettings(payload: Partial<AppSettings>): Promise<SettingsResponse> {
    return request<SettingsResponse>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async createBackupNow(
    targetDir?: string
  ): Promise<{
    backup: BackupFileInfo;
    settings?: AppSettings;
    storage: StorageStats;
    backups: BackupFileInfo[];
  }> {
    return request<{
      backup: BackupFileInfo;
      settings?: AppSettings;
      storage: StorageStats;
      backups: BackupFileInfo[];
    }>(
      '/api/settings/backup',
      {
        method: 'POST',
        body: JSON.stringify(targetDir ? { targetDir } : {}),
      }
    );
  },

  async fetchBackupZipBlob(filename: string): Promise<Blob> {
    return fetchAuthenticatedBlob(`/api/settings/backups/${encodeURIComponent(filename)}/download`);
  },

  async fetchRawDatabaseBlob(): Promise<Blob> {
    return fetchAuthenticatedBlob('/api/settings/database/download');
  },

  async getProfessionalSignature(): Promise<string> {
    const data = await request<{ professional_signature_data_url: string }>('/api/settings/signature');
    return data.professional_signature_data_url || '';
  },

  // --- Password & Staff Management ---
  async verifyPassword(password: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>('/api/auth/verify-password', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  async changePassword(payload: {
    current_password: string;
    new_password: string;
  }): Promise<{ ok: boolean; message: string; token?: string }> {
    const res = await request<{ ok: boolean; message: string; token?: string }>(
      '/api/auth/change-password',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    if (res.token) {
      const remembered = Boolean(window.localStorage.getItem(TOKEN_STORAGE_KEY));
      setStoredToken(res.token, remembered);
    }
    return res;
  },

  async listStaff(): Promise<User[]> {
    const data = await request<{ users: User[] }>('/api/auth/staff');
    return data.users;
  },

  async createStaff(payload: {
    username: string;
    nombre_completo: string;
    role: 'podologa' | 'asistente';
    password: string;
  }): Promise<User> {
    const data = await request<{ user: User }>('/api/auth/staff', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.user;
  },

  async updateStaff(
    id: number,
    payload: { nombre_completo?: string; activo?: boolean; new_password?: string }
  ): Promise<User> {
    const data = await request<{ user: User }>(`/api/auth/staff/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return data.user;
  },

  async inspectBackup(payload: {
    filename?: string;
    zipPath?: string;
  }): Promise<BackupInspectResult> {
    return request<BackupInspectResult>('/api/settings/backups/inspect', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async restoreBackup(payload: {
    filename?: string;
    zipPath?: string;
    allowDbOnlyFallback?: boolean;
    allowPartialMedia?: boolean;
  }): Promise<
    { ok: boolean; safetyBackupFilename: string; cleanupWarnings?: string[] } & SettingsResponse
  > {
    return request<
      { ok: boolean; safetyBackupFilename: string; cleanupWarnings?: string[] } & SettingsResponse
    >('/api/settings/restore', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // --- Confirmafy Agenda Sync & Export ---
  async syncConfirmafy(payload: {
    ical_url?: string;
    content?: string;
    format?: 'ics' | 'csv';
    days_back?: number;
  }): Promise<{
    ok: boolean;
    imported: number;
    updated: number;
    matchedPatients: number;
    skippedDuplicates: number;
    conflicts?: number;
    warnings?: string[];
    totalParsed: number;
  }> {
    return request('/api/appointments/confirmafy/sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async fetchAppointmentsIcsBlob(): Promise<Blob> {
    return fetchAuthenticatedBlob('/api/appointments/export-ics');
  },

  async importPatientsCsv(payload: {
    rows: {
      apellidos?: string;
      nombres?: string;
      telefono?: string;
      edad?: string | number | null;
      sexo?: string;
      domicilio?: string;
      tiene_diabetes?: boolean;
      alergias_medicamentos?: string;
      alerta_clinica_nota?: string;
    }[];
    skipDuplicates?: boolean;
  }): Promise<{ ok: boolean; imported: number; skippedDuplicates: number; skippedInvalid: number }> {
    return request('/api/patients/import-csv', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async setPatientWhatsAppOptOut(id: number, optOut: boolean): Promise<Patient> {
    const data = await request<{ patient: Patient }>(`/api/patients/${id}/whatsapp-opt-out`, {
      method: 'POST',
      body: JSON.stringify({ whatsapp_opt_out: Boolean(optOut) }),
    });
    return data.patient;
  },

  // --- Automatic WhatsApp Reminder Bot (Admin-only, Meta Cloud API) ---
  async getWhatsAppBotStatus(): Promise<WhatsAppBotStatusResponse> {
    return request<WhatsAppBotStatusResponse>('/api/whatsapp-bot/status');
  },

  async updateWhatsAppBotConfig(
    payload: Partial<WhatsAppBotConfig> & { api_token?: string }
  ): Promise<WhatsAppBotStatusResponse> {
    return request<WhatsAppBotStatusResponse>('/api/whatsapp-bot/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async sendWhatsAppBotTest(payload: {
    phone: string;
    template_name?: string;
    sample_name?: string;
  }): Promise<{
    ok: boolean;
    messageId?: string;
    providerStatus?: string | null;
    isHeld?: boolean;
    phone?: string;
    templateName?: string;
    error?: string;
    logs: WhatsAppLogEntry[];
  }> {
    return request('/api/whatsapp-bot/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async skipWhatsAppQueueItem(payload: {
    patient_id: number;
    patient_name: string;
    phone: string;
    rule_type: WhatsAppRuleType;
    cycle_key: string;
    template_name: string;
  }): Promise<WhatsAppBotStatusResponse> {
    return request<WhatsAppBotStatusResponse>('/api/whatsapp-bot/queue/skip', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async runWhatsAppBotNow(): Promise<
    { sent: number; held?: number; failed: number; skippedByLock: number; paused?: boolean; error?: string } & WhatsAppBotStatusResponse
  > {
    return request('/api/whatsapp-bot/send-now', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  // --- Factor de Riesgo (Semiannual / First-Time Sensitivity Evaluation) ---
  async getPatientRiskAssessments(patientId: number): Promise<PatientRiskAssessmentsResponse> {
    return request<PatientRiskAssessmentsResponse>(`/api/risk-assessments/patient/${patientId}`);
  },

  async createRiskAssessment(payload: {
    patient_id: number;
    visit_id?: number | null;
    fecha: string;
    assessment: FactorDeRiesgoData;
    sensibilidad_conservada: boolean | null;
    observaciones: string;
  }): Promise<RiskAssessmentRecord> {
    const data = await request<{ assessment: RiskAssessmentRecord }>('/api/risk-assessments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.assessment;
  },

  async updateRiskAssessment(
    id: number,
    payload: {
      visit_id?: number | null;
      fecha?: string;
      assessment?: FactorDeRiesgoData;
      sensibilidad_conservada?: boolean | null;
      observaciones?: string;
    }
  ): Promise<RiskAssessmentRecord> {
    const data = await request<{ assessment: RiskAssessmentRecord }>(`/api/risk-assessments/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return data.assessment;
  },

  async deleteRiskAssessment(id: number): Promise<void> {
    await request(`/api/risk-assessments/${id}`, { method: 'DELETE' });
  },

  // --- Plantillas / Órtesis Lab-Order Tracker ---
  async listOrthoticOrders(patientId: number): Promise<OrthoticOrder[]> {
    const data = await request<{ orders: OrthoticOrder[] }>(`/api/orthotics/patient/${patientId}`);
    return data.orders;
  },

  async createOrthoticOrder(payload: {
    patient_id: number;
    tipo: string;
    talla?: string;
    material_notas?: string;
    fecha_orden?: string;
    fecha_entrega_estimada?: string;
    estado?: OrthoticStatus;
    costo?: number | null;
    notas?: string;
  }): Promise<OrthoticOrder> {
    const data = await request<{ order: OrthoticOrder }>('/api/orthotics', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return data.order;
  },

  async updateOrthoticOrder(
    id: number,
    payload: {
      tipo?: string;
      talla?: string | null;
      material_notas?: string | null;
      fecha_entrega_estimada?: string | null;
      estado?: OrthoticStatus;
      costo?: number | null;
      notas?: string | null;
    }
  ): Promise<OrthoticOrder> {
    const data = await request<{ order: OrthoticOrder }>(`/api/orthotics/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return data.order;
  },

  async deleteOrthoticOrder(id: number): Promise<void> {
    await request(`/api/orthotics/${id}`, { method: 'DELETE' });
  },

  // --- Branding, Logos, Avatars, Templates & Custom Hallazgos (v1.5.0) ---
  async resolveAssetUrl(apiPath: string): Promise<string> {
    const base = await getApiBaseUrl();
    return `${base}${apiPath}`;
  },

  async getPublicBranding(): Promise<PublicBranding> {
    return request<PublicBranding>('/api/settings/branding');
  },

  async uploadClinicLogo(dataUrl: string): Promise<{ ok: boolean; settings: AppSettings }> {
    return request<{ ok: boolean; settings: AppSettings }>('/api/settings/clinic-logo', {
      method: 'POST',
      body: JSON.stringify({ data_url: dataUrl }),
    });
  },

  async restoreClinicLogo(): Promise<{ ok: boolean; settings: AppSettings }> {
    return request<{ ok: boolean; settings: AppSettings }>('/api/settings/clinic-logo', {
      method: 'DELETE',
    });
  },

  async uploadLoginBg(dataUrl: string): Promise<{ ok: boolean; settings: AppSettings }> {
    return request<{ ok: boolean; settings: AppSettings }>('/api/settings/login-bg', {
      method: 'POST',
      body: JSON.stringify({ data_url: dataUrl }),
    });
  },

  async deleteLoginBg(): Promise<{ ok: boolean; settings: AppSettings }> {
    return request<{ ok: boolean; settings: AppSettings }>('/api/settings/login-bg', {
      method: 'DELETE',
    });
  },

  async uploadUserAvatar(userId: number, dataUrl: string): Promise<{ ok: boolean; has_avatar: boolean }> {
    return request<{ ok: boolean; has_avatar: boolean }>(`/api/auth/users/${userId}/avatar`, {
      method: 'POST',
      body: JSON.stringify({ data_url: dataUrl }),
    });
  },

  async deleteUserAvatar(userId: number): Promise<{ ok: boolean; has_avatar: boolean }> {
    return request<{ ok: boolean; has_avatar: boolean }>(`/api/auth/users/${userId}/avatar`, {
      method: 'DELETE',
    });
  },

  async listRecommendationTemplates(): Promise<RecommendationTemplate[]> {
    const data = await request<{ templates: RecommendationTemplate[] }>(
      '/api/settings/recommendation-templates'
    );
    return data.templates;
  },

  async createRecommendationTemplate(payload: {
    titulo: string;
    contenido: string;
  }): Promise<RecommendationTemplate> {
    const data = await request<{ template: RecommendationTemplate }>(
      '/api/settings/recommendation-templates',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return data.template;
  },

  async updateRecommendationTemplate(
    id: number,
    payload: { titulo: string; contenido: string }
  ): Promise<RecommendationTemplate> {
    const data = await request<{ template: RecommendationTemplate }>(
      `/api/settings/recommendation-templates/${id}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
    return data.template;
  },

  async deleteRecommendationTemplate(id: number): Promise<void> {
    await request(`/api/settings/recommendation-templates/${id}`, { method: 'DELETE' });
  },

  async getPodogramaFindingsConfig(): Promise<PodogramaFindingsConfig> {
    return request<PodogramaFindingsConfig>('/api/podograma/findings');
  },

  async addCustomPodogramaFinding(payload: {
    label: string;
    color: string;
  }): Promise<{ finding: CustomPodogramaFinding } & PodogramaFindingsConfig> {
    return request<{ finding: CustomPodogramaFinding } & PodogramaFindingsConfig>(
      '/api/podograma/findings',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  async deletePodogramaFinding(type: string): Promise<{ ok: boolean } & PodogramaFindingsConfig> {
    return request<{ ok: boolean } & PodogramaFindingsConfig>(
      `/api/podograma/findings/${encodeURIComponent(type)}`,
      { method: 'DELETE' }
    );
  },

  // --- Historia Clínica Evolutiva (v1.6.0) ---
  async getPatientEvolution(patientId: number): Promise<PatientEvolution> {
    const data = await request<{ evolution: PatientEvolution }>(
      `/api/patients/${patientId}/evolution`
    );
    return data.evolution;
  },

  async upsertEvolutionResolution(
    patientId: number,
    payload: {
      finding_key?: string;
      foot: 'izquierdo' | 'derecho';
      view: 'dorsal' | 'plantar';
      zone: string;
      finding_type: string;
      status: 'resuelto' | 'reabierto' | 'persistente' | 'pendiente_reevaluacion';
      source_visit_id?: number | null;
      nota?: string;
    }
  ): Promise<PatientEvolution> {
    const data = await request<{ evolution: PatientEvolution }>(
      `/api/patients/${patientId}/evolution/resolutions`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return data.evolution;
  },

  async deleteEvolutionResolution(
    patientId: number,
    resolutionId: number
  ): Promise<PatientEvolution> {
    const data = await request<{ evolution: PatientEvolution }>(
      `/api/patients/${patientId}/evolution/resolutions/${resolutionId}`,
      { method: 'DELETE' }
    );
    return data.evolution;
  },

  async updateEvolutionReferralFollowup(
    patientId: number,
    visitId: number,
    payload: {
      status: 'pendiente' | 'atendida' | 'cerrada';
      outcome_note?: string;
    }
  ): Promise<PatientEvolution> {
    const data = await request<{ evolution: PatientEvolution }>(
      `/api/patients/${patientId}/evolution/referrals/${visitId}`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return data.evolution;
  },

  async confirmEvolutionPhotoLink(
    patientId: number,
    photoId: number,
    payload: { finding_key: string } | { scope: 'visit' }
  ): Promise<PatientEvolution> {
    const data = await request<{ ok: boolean; evolution: PatientEvolution }>(
      `/api/patients/${patientId}/evolution/photos/${photoId}/confirm-link`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return data.evolution;
  },

  async fetchEvolutionPdfBlob(
    patientId: number,
    payload: EvolutionPdfPayload
  ): Promise<Blob> {
    const baseUrl = await getApiBaseUrl();
    const token = getStoredToken();
    const headers = new Headers();
    headers.set('Content-Type', 'application/json');
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    let response: Response;
    try {
      response = await fetch(`${baseUrl}/api/patients/${patientId}/evolution-pdf`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
    } catch {
      throw new ApiError('No se pudo conectar con el servidor interno para generar el PDF.', 0);
    }

    if (!response.ok) {
      let msg = 'No se pudo generar el informe "Mi evolución podológica".';
      let errData: Record<string, unknown> | undefined;
      try {
        const errJson = (await response.json()) as Record<string, unknown>;
        errData = errJson;
        if (typeof errJson?.error === 'string' && errJson.error) msg = errJson.error;
      } catch {
        // ignore
      }
      if (response.status === 401) {
        setStoredToken(null);
      }
      throw new ApiError(msg, response.status, errData);
    }

    return response.blob();
  },
};
