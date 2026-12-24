const DICTATION_KEY = 'podologia_dictation_enabled';
const DICTATION_EVENT = 'podologia-dictation-changed';
const LOYALTY_KEY = 'podologia_loyalty_threshold';
const LOYALTY_EVENT = 'podologia-loyalty-changed';

export function getDictationEnabled(): boolean {
  try {
    return window.localStorage.getItem(DICTATION_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setDictationEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(DICTATION_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(DICTATION_EVENT, { detail: enabled }));
}

export function subscribeDictationEnabled(cb: (enabled: boolean) => void): () => void {
  const handler = (e: Event) => {
    const val = (e as CustomEvent<boolean>).detail;
    cb(typeof val === 'boolean' ? val : getDictationEnabled());
  };
  window.addEventListener(DICTATION_EVENT, handler);
  return () => window.removeEventListener(DICTATION_EVENT, handler);
}

export function getLoyaltyThreshold(): number {
  try {
    const raw = Number(window.localStorage.getItem(LOYALTY_KEY));
    if (Number.isInteger(raw) && raw >= 2 && raw <= 20) return raw;
  } catch {
    // ignore
  }
  return 6;
}

export function setLoyaltyThreshold(n: number): void {
  const clamped = Math.max(2, Math.min(20, Math.round(n) || 6));
  try {
    window.localStorage.setItem(LOYALTY_KEY, String(clamped));
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent(LOYALTY_EVENT, { detail: clamped }));
}

export function subscribeLoyaltyThreshold(cb: (n: number) => void): () => void {
  const handler = (e: Event) => {
    const val = (e as CustomEvent<number>).detail;
    cb(typeof val === 'number' ? val : getLoyaltyThreshold());
  };
  window.addEventListener(LOYALTY_EVENT, handler);
  return () => window.removeEventListener(LOYALTY_EVENT, handler);
}
