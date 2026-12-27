import type { SimplePaymentMethod } from '../types';

export type PendingFinanceOpKind = 'abono' | 'credit_refund';

export interface PendingFinanceOp {
  key: string;
  patientId: number;
  normalizedSignature: string;
  monto: number;
  metodo: SimplePaymentMethod;
  notaOrMotivo: string;
  createdAt: number;
}

export const PENDING_FINANCE_OPS_STORAGE_KEY = 'podologia_pending_finance_ops';

const memoryStore = new Map<string, PendingFinanceOp>();
let storageWritable = true;

function storageKeyFor(kind: PendingFinanceOpKind, patientId: number): string {
  return `${kind}:${patientId}`;
}

function getSafeSessionStorage(): Storage | null {
  try {
    const g = globalThis as { sessionStorage?: Storage };
    if (g && g.sessionStorage && typeof g.sessionStorage.getItem === 'function') {
      return g.sessionStorage;
    }
  } catch {
    // Storage unavailable (e.g. restricted sandbox or SSR/Node without mock)
  }
  return null;
}

function isValidPendingOp(value: unknown): value is PendingFinanceOp {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.key === 'string' &&
    v.key.trim().length > 0 &&
    typeof v.patientId === 'number' &&
    Number.isInteger(v.patientId) &&
    v.patientId > 0 &&
    typeof v.normalizedSignature === 'string' &&
    typeof v.monto === 'number' &&
    Number.isFinite(v.monto) &&
    v.monto >= 0 &&
    (v.metodo === 'efectivo' || v.metodo === 'tarjeta' || v.metodo === 'transferencia') &&
    typeof v.notaOrMotivo === 'string' &&
    typeof v.createdAt === 'number' &&
    Number.isFinite(v.createdAt)
  );
}

function readPersistedMap(): Record<string, PendingFinanceOp> {
  const storage = getSafeSessionStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(PENDING_FINANCE_OPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const valid: Record<string, PendingFinanceOp> = {};
    for (const [k, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (isValidPendingOp(entry)) {
        valid[k] = { ...entry };
      }
    }
    return valid;
  } catch {
    return {};
  }
}

function writePersistedMap(mapObj: Record<string, PendingFinanceOp>): void {
  const storage = getSafeSessionStorage();
  if (!storage) return;
  try {
    const keys = Object.keys(mapObj);
    if (keys.length === 0) {
      storage.removeItem(PENDING_FINANCE_OPS_STORAGE_KEY);
      return;
    }
    storage.setItem(PENDING_FINANCE_OPS_STORAGE_KEY, JSON.stringify(mapObj));
  } catch {
    // Storage failed (e.g. QuotaExceededError); fall back to in-memory map for the active session
    storageWritable = false;
  }
}

export function getPendingFinanceOp(
  kind: PendingFinanceOpKind,
  patientId: number
): PendingFinanceOp | null {
  const compositeKey = storageKeyFor(kind, patientId);
  const storage = getSafeSessionStorage();
  if (storage && storageWritable) {
    const persisted = readPersistedMap();
    const fromStorage = persisted[compositeKey];
    if (fromStorage) {
      memoryStore.set(compositeKey, { ...fromStorage });
      return { ...fromStorage };
    }
    memoryStore.delete(compositeKey);
    return null;
  }

  const inMemory = memoryStore.get(compositeKey);
  return inMemory ? { ...inMemory } : null;
}

export function setPendingFinanceOp(kind: PendingFinanceOpKind, op: PendingFinanceOp): void {
  const compositeKey = storageKeyFor(kind, op.patientId);
  const clone: PendingFinanceOp = { ...op };
  memoryStore.set(compositeKey, clone);

  const storage = getSafeSessionStorage();
  if (storage && storageWritable) {
    const persisted = readPersistedMap();
    persisted[compositeKey] = clone;
    writePersistedMap(persisted);
  }
}

export function clearPendingFinanceOp(kind: PendingFinanceOpKind, patientId: number): void {
  const compositeKey = storageKeyFor(kind, patientId);
  memoryStore.delete(compositeKey);

  const storage = getSafeSessionStorage();
  if (storage && storageWritable) {
    const persisted = readPersistedMap();
    delete persisted[compositeKey];
    writePersistedMap(persisted);
  }
}

export function clearAllPendingFinanceOps(): void {
  memoryStore.clear();
  const storage = getSafeSessionStorage();
  if (storage) {
    try {
      storage.removeItem(PENDING_FINANCE_OPS_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }
}

/**
 * Test helper: resets only the in-memory cache without touching sessionStorage,
 * allowing automated tests to verify real hydration from sessionStorage.
 */
export function _resetPendingFinanceOpsMemoryForTest(): void {
  memoryStore.clear();
}
