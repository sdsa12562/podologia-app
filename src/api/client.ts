import type {
  Patient,
  PatientFilter,
  PatientPayload,
  PatientsListResponse,
  User,
} from '../types';

const TOKEN_STORAGE_KEY = 'podologia_auth_token';

let resolvedApiBaseUrl: string | null = null;

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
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
      setStoredToken(null);
    }
    throw new ApiError(message, response.status);
  }

  return payload as T;
}

export const apiClient = {
  async getLoginProfiles(): Promise<User[]> {
    const data = await request<{ users: User[] }>('/api/auth/users');
    return data.users;
  },

  async login(username: string, password: string): Promise<{ token: string; user: User }> {
    const data = await request<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setStoredToken(data.token);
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
};
