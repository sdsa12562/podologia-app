import type { DiabeticFootAssessment, Patient, PodogramaData, ServiceCatalogItem } from '../../types';

export const COMMON_PROCEDURES = [
  'Quiropodia completa',
  'Corte y fresado ungueal',
  'Espiculotomía (uña encarnada)',
  'Deslaminación de hiperkeratosis / helomas',
  'Atención de pie diabético',
  'Tratamiento de onicomicosis',
  'Curación y vendaje',
  'Ortonixia / Corrección ungueal',
  'Tratamiento de verruga plantar',
  'Pedigrafía',
  'Estudio biomecánico',
  'Hidratación profunda',
];

export const CONSENT_PROCEDURES = [
  'QUIROPODIA',
  'ONICOTOMIA',
  'AVULSION O ABLANDACION QUIMICA',
  'ABORDAJE QUIRURGICO',
  'DESPICULACION O ESPICULOTOMIA',
  'DEBRIDACION',
  'ORTESIOLOGIA Y ANALISIS BIOMECANICO',
  'PEDIGRAFIA',
  'ORTONIXIA',
  'OTRO (S)',
];

export interface VitalEvaluation {
  level: 'normal' | 'warning' | 'danger';
  label: string | null;
}

export function evaluateGlucose(value: number | null | undefined): VitalEvaluation {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return { level: 'normal', label: null };
  }
  if (value >= 250) {
    return {
      level: 'danger',
      label: '⚠ Hiperglucemia (≥ 250 mg/dL) — Precaución en procedimiento',
    };
  }
  if (value <= 70) {
    return {
      level: 'danger',
      label: '⚠ Hipoglucemia (≤ 70 mg/dL) — Atender antes de iniciar',
    };
  }
  if (value >= 180) {
    return {
      level: 'warning',
      label: 'Glucosa elevada (180–249 mg/dL)',
    };
  }
  return { level: 'normal', label: null };
}

export function evaluateBloodPressure(raw: string | null | undefined): VitalEvaluation {
  const text = (raw ?? '').trim();
  if (!text) return { level: 'normal', label: null };
  const match = text.match(/^(\d{2,3})\s*[/\-:\s]\s*(\d{2,3})$/);
  if (!match) return { level: 'normal', label: null };
  const sys = Number(match[1]);
  const dia = Number(match[2]);
  if (!Number.isFinite(sys) || !Number.isFinite(dia) || sys < 50 || sys > 300 || dia < 30 || dia > 200) {
    return { level: 'normal', label: null };
  }
  if (sys >= 160 || dia >= 100) {
    return {
      level: 'danger',
      label: '⚠ T.A. muy elevada (≥ 160/100) — Precaución en procedimiento',
    };
  }
  if (sys >= 140 || dia >= 90) {
    return {
      level: 'warning',
      label: 'T.A. elevada (≥ 140/90)',
    };
  }
  if (sys < 90 || dia < 60) {
    return {
      level: 'warning',
      label: 'Hipotensión (< 90/60)',
    };
  }
  return { level: 'normal', label: null };
}

export function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalOffsetIso(daysFromNow: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysFromNow);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

export function formatMxn(amount: number): string {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
  }).format(amount);
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function sanitizeMoneyInput(raw: string): string {
  const cleanedRaw =
    raw.includes('.') && raw.includes(',') ? raw.replace(/,/g, '') : raw.replace(',', '.');
  const normalized = cleanedRaw.replace(/[^\d.]/g, '');
  if (!normalized) return '';
  // If user typed a digit at the end of a literal "0.00" (e.g. "0.004"),
  // replace with the newly typed digits instead of swallowing them back to "0.00".
  if (/^0\.00\d+$/.test(normalized)) {
    return normalized.slice(4).replace(/^0+(\d)/, '$1');
  }
  const parts = normalized.split('.');
  const intPart = parts[0].replace(/^0+(\d)/, '$1');
  if (parts.length <= 1) return intPart;
  return `${intPart}.${parts.slice(1).join('').slice(0, 2)}`;
}

export function parseMoneyInput(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  if (!cleaned) return 0;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export function normText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function matchProceduresToServices(
  procs: string[],
  services: ServiceCatalogItem[]
): ServiceCatalogItem[] {
  const active = services.filter((s) => s.activo === 1);
  const matched = new Map<number, ServiceCatalogItem>();

  for (const proc of procs) {
    const pNorm = normText(proc);
    if (!pNorm) continue;

    // 1. Exact or substring match
    let hit = active.find((s) => {
      const sNorm = normText(s.nombre);
      return sNorm === pNorm || sNorm.includes(pNorm) || pNorm.includes(sNorm);
    });

    // 2. Clinical keyword match
    if (!hit) {
      const keywords = [
        'quiropodia',
        'diabetico',
        'espiculotomia',
        'encarnada',
        'onicomicosis',
        'verruga',
        'curacion',
        'ortonixia',
        'pedigrafia',
        'biomecanico',
      ];
      for (const kw of keywords) {
        if (pNorm.includes(kw)) {
          hit = active.find((s) => normText(s.nombre).includes(kw));
          if (hit) break;
        }
      }
    }

    if (hit) {
      matched.set(hit.id, hit);
    }
  }

  return Array.from(matched.values());
}

export function getEffectiveServicePrice(svc: ServiceCatalogItem, pat: Patient): number {
  if (pat.es_vip === 1) {
    if (svc.precio_vip !== null && svc.precio_vip !== undefined && svc.precio_vip >= 0) {
      return svc.precio_vip;
    }
    if (pat.precio_congelado_vip !== null && pat.precio_congelado_vip >= 0) {
      return pat.precio_congelado_vip;
    }
  }
  return svc.precio_base;
}

export function readImageFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
    reader.onload = () => {
      const rawUrl = String(reader.result ?? '');
      if (file.size <= 1.5 * 1024 * 1024 && /^data:image\/(jpeg|png|webp);base64,/.test(rawUrl)) {
        resolve(rawUrl);
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('Archivo de imagen inválido.'));
      img.onload = () => {
        const maxDim = 1600;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.88));
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

export async function buildInlineBeforeAfterPng(params: {
  beforeUrl: string;
  afterUrl: string;
  title: string;
  note?: string;
}): Promise<string> {
  const loadImg = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('No se pudo generar la comparativa.'));
      img.src = src;
    });
  const [beforeImg, afterImg] = await Promise.all([
    loadImg(params.beforeUrl),
    loadImg(params.afterUrl),
  ]);
  const width = 1440;
  const headerH = 82;
  const footerH = params.note?.trim() ? 66 : 44;
  const photoAreaH = 660;
  const height = headerH + photoAreaH + footerH;
  const gap = 24;
  const padX = 28;
  const halfW = (width - padX * 2 - gap) / 2;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo inicializar el lienzo.');

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, width, headerH);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 28px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText(params.title || 'Comparativa Antes vs. Después', padX, 46);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 16px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText('Cuidando Tus Pies · Podología Clínica', padX, 68);

  const drawPanel = (img: HTMLImageElement, x: number, label: string, pillBg: string, pillText: string) => {
    const y = headerH + 16;
    const h = photoAreaH - 32;
    ctx.fillStyle = '#020617';
    ctx.fillRect(x, y, halfW, h);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, halfW, h);
    const scale = Math.min((halfW - 16) / img.width, (h - 16) / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, x + (halfW - dw) / 2, y + (h - dh) / 2, dw, dh);
    ctx.fillStyle = pillBg;
    ctx.fillRect(x + 16, y + 16, 148, 40);
    ctx.fillStyle = pillText;
    ctx.font = 'bold 20px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.fillText(label, x + 32, y + 43);
  };

  drawPanel(beforeImg, padX, 'ANTES', '#fef3c7', '#92400e');
  drawPanel(afterImg, padX + halfW + gap, 'DESPUÉS', '#d1fae5', '#065f46');

  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, height - footerH, width, footerH);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '600 18px system-ui, -apple-system, Segoe UI, sans-serif';
  const footerText = params.note?.trim()
    ? `Nota: ${params.note.trim()}`
    : `Generado el ${new Date().toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' })}`;
  ctx.fillText(footerText, padX, height - Math.round(footerH / 2) + 6);
  return canvas.toDataURL('image/png');
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `chk-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export interface DiabeticFootIwgdfEvaluation {
  minRisk: '' | 'moderado' | 'alto';
  effectiveRisk: '' | 'bajo' | 'moderado' | 'alto';
  wasAutoElevated: boolean;
  urgentIschemia: boolean;
  followUpSuggestion: string | null;
}

const RISK_RANK: Record<string, number> = { '': 0, bajo: 1, moderado: 2, alto: 3 };

export function evaluateDiabeticFootIwgdf(
  d: DiabeticFootAssessment | null | undefined,
  podograma?: PodogramaData | null
): DiabeticFootIwgdfEvaluation {
  const pulsos = d?.pulsos_pedio_tibial ?? '';
  const sens = d?.sensibilidad_monofilamento ?? '';
  const piel = d?.integridad_piel ?? '';
  const current = d?.riesgo_nivel ?? '';
  const hasPodogramaUlcer = Boolean(podograma?.markers?.some((m) => m.type === 'ulcera'));
  const hasUlcer = piel === 'lesion_ulcera' || hasPodogramaUlcer;

  let minRisk: '' | 'moderado' | 'alto' = '';
  if (hasUlcer || pulsos === 'ausentes' || sens === 'ausente') {
    minRisk = 'alto';
  } else if (
    pulsos === 'disminuidos' ||
    sens === 'disminuida' ||
    piel === 'hiperqueratosis_fisuras'
  ) {
    minRisk = 'moderado';
  }

  const needsElevation = Boolean(minRisk) && (RISK_RANK[current] ?? 0) < (RISK_RANK[minRisk] ?? 0);
  const effectiveRisk = (needsElevation ? minRisk : current) as '' | 'bajo' | 'moderado' | 'alto';
  const urgentIschemia =
    hasUlcer && (pulsos === 'ausentes' || pulsos === 'disminuidos');

  let followUpSuggestion: string | null = null;
  if (effectiveRisk === 'alto') {
    followUpSuggestion = 'Seguimiento podológico IWGDF recomendado cada 1–3 meses.';
  } else if (effectiveRisk === 'moderado') {
    followUpSuggestion = 'Seguimiento podológico IWGDF recomendado cada 3–6 meses.';
  }

  return {
    minRisk,
    effectiveRisk,
    wasAutoElevated: needsElevation,
    urgentIschemia,
    followUpSuggestion,
  };
}

export function applyDiabeticFootRiskFloor(
  d: DiabeticFootAssessment,
  podograma?: PodogramaData | null
): DiabeticFootAssessment {
  const evalRes = evaluateDiabeticFootIwgdf(d, podograma);
  if (evalRes.effectiveRisk !== (d.riesgo_nivel ?? '')) {
    return { ...d, riesgo_nivel: evalRes.effectiveRisk };
  }
  return d;
}

export function hasDiabeticFootData(d: DiabeticFootAssessment | null | undefined): boolean {
  if (!d) return false;
  return Boolean(
    d.pulsos_pedio_tibial ||
      d.sensibilidad_monofilamento ||
      d.integridad_piel ||
      d.calzado_adecuado ||
      d.riesgo_nivel ||
      (d.disposicion_clinica && d.disposicion_clinica.trim()) ||
      (d.notas && d.notas.trim())
  );
}
