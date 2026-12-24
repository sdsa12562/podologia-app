import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HeartPulse,
  Pin,
  RotateCcw,
  Thermometer,
  Trash2,
  Waves,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  DiapasonPinpointMarker,
  DopplerWaveType,
  FactorDeRiesgoData,
  MonofilamentSiteKey,
  PulseStatus,
  RiskModalityStatus,
  RiskSiteTrials,
  RiskTrialOutcome,
  VascularPulsesData,
} from '../types';
import { VoiceDictationButton } from './VoiceDictationButton';

export interface MonofilamentSiteMeta {
  key: MonofilamentSiteKey;
  num: '1' | '2' | '3';
  code: '01' | '02' | '03';
  label: string;
  shortLabel: string;
  coords: {
    derecho: { x: number; y: number };
    izquierdo: { x: number; y: number };
  };
}

export const MONOFILAMENT_SITES: MonofilamentSiteMeta[] = [
  {
    key: 'pulpejo_1er_dedo',
    num: '1',
    code: '01',
    label: 'Pulpejo del primer dedo',
    shortLabel: '1er dedo',
    coords: {
      derecho: { x: 64, y: 17 },
      izquierdo: { x: 36, y: 17 },
    },
  },
  {
    key: 'cabeza_1er_meta',
    num: '2',
    code: '02',
    label: 'Cabeza del primer metatarsiano',
    shortLabel: '1er meta',
    coords: {
      derecho: { x: 62, y: 35 },
      izquierdo: { x: 38, y: 35 },
    },
  },
  {
    key: 'cabeza_5to_meta',
    num: '3',
    code: '03',
    label: 'Cabeza del quinto metatarsiano',
    shortLabel: '5to meta',
    coords: {
      derecho: { x: 34, y: 41 },
      izquierdo: { x: 66, y: 41 },
    },
  },
];

const DIAPASON_PRIMARY_COORDS = {
  derecho: { x: 35, y: 23 },
  izquierdo: { x: 65, y: 23 },
};

export function createEmptyTrials(): RiskSiteTrials {
  return { ensayo1: null, ensayo2: null, ensayo3: null };
}

export function createEmptyPulses(): VascularPulsesData {
  return {
    pulso_pedio: { derecho: null, izquierdo: null },
    pulso_tibial_posterior: { derecho: null, izquierdo: null },
    itb_derecho: '',
    itb_izquierdo: '',
    idb_derecho: '',
    idb_izquierdo: '',
    doppler_onda_derecho: null,
    doppler_onda_izquierdo: null,
  };
}

export function createEmptyFactorDeRiesgo(): FactorDeRiesgoData {
  return {
    monofilamento_usado: true,
    monofilamento: {
      derecho: {
        pulpejo_1er_dedo: createEmptyTrials(),
        cabeza_1er_meta: createEmptyTrials(),
        cabeza_5to_meta: createEmptyTrials(),
      },
      izquierdo: {
        pulpejo_1er_dedo: createEmptyTrials(),
        cabeza_1er_meta: createEmptyTrials(),
        cabeza_5to_meta: createEmptyTrials(),
      },
    },
    ipswich_usado: false,
    ipswich: {
      derecho_aciertos: null,
      izquierdo_aciertos: null,
    },
    diapason_usado: true,
    diapason: {
      derecho: createEmptyTrials(),
      izquierdo: createEmptyTrials(),
      extra_markers: [],
    },
    temperatura_usada: false,
    temperatura: { derecho: null, izquierdo: null },
    pinchazo_usado: false,
    pinchazo: { derecho: null, izquierdo: null },
    pulsos: createEmptyPulses(),
    observaciones: '',
  };
}

export function normalizeFactorDeRiesgo(raw?: Partial<FactorDeRiesgoData> | null): FactorDeRiesgoData {
  const base = createEmptyFactorDeRiesgo();
  if (!raw || typeof raw !== 'object') return base;
  return {
    monofilamento_usado: raw.monofilamento_usado ?? true,
    monofilamento: {
      derecho: {
        pulpejo_1er_dedo: { ...createEmptyTrials(), ...raw.monofilamento?.derecho?.pulpejo_1er_dedo },
        cabeza_1er_meta: { ...createEmptyTrials(), ...raw.monofilamento?.derecho?.cabeza_1er_meta },
        cabeza_5to_meta: { ...createEmptyTrials(), ...raw.monofilamento?.derecho?.cabeza_5to_meta },
      },
      izquierdo: {
        pulpejo_1er_dedo: { ...createEmptyTrials(), ...raw.monofilamento?.izquierdo?.pulpejo_1er_dedo },
        cabeza_1er_meta: { ...createEmptyTrials(), ...raw.monofilamento?.izquierdo?.cabeza_1er_meta },
        cabeza_5to_meta: { ...createEmptyTrials(), ...raw.monofilamento?.izquierdo?.cabeza_5to_meta },
      },
    },
    ipswich_usado: Boolean(raw.ipswich_usado),
    ipswich: {
      derecho_aciertos: raw.ipswich?.derecho_aciertos ?? null,
      izquierdo_aciertos: raw.ipswich?.izquierdo_aciertos ?? null,
    },
    diapason_usado: raw.diapason_usado ?? true,
    diapason: {
      derecho: { ...createEmptyTrials(), ...raw.diapason?.derecho },
      izquierdo: { ...createEmptyTrials(), ...raw.diapason?.izquierdo },
      extra_markers: Array.isArray(raw.diapason?.extra_markers) ? raw.diapason.extra_markers : [],
    },
    temperatura_usada: Boolean(raw.temperatura_usada),
    temperatura: {
      derecho: raw.temperatura?.derecho ?? null,
      izquierdo: raw.temperatura?.izquierdo ?? null,
    },
    pinchazo_usado: Boolean(raw.pinchazo_usado),
    pinchazo: {
      derecho: raw.pinchazo?.derecho ?? null,
      izquierdo: raw.pinchazo?.izquierdo ?? null,
    },
    pulsos: {
      ...createEmptyPulses(),
      ...raw.pulsos,
      pulso_pedio: { ...createEmptyPulses().pulso_pedio, ...raw.pulsos?.pulso_pedio },
      pulso_tibial_posterior: {
        ...createEmptyPulses().pulso_tibial_posterior,
        ...raw.pulsos?.pulso_tibial_posterior,
      },
    },
    observaciones: typeof raw.observaciones === 'string' ? raw.observaciones : '',
  };
}

export function evaluateTrials(trials: RiskSiteTrials): {
  aciertos: number;
  errores: number;
  completados: number;
  status: 'conservada' | 'ausente' | 'pendiente';
  ratioLabel: string;
} {
  const arr = [trials.ensayo1, trials.ensayo2, trials.ensayo3];
  const aciertos = arr.filter((t) => t === 'acierto').length;
  const errores = arr.filter((t) => t === 'error').length;
  const completados = aciertos + errores;
  let status: 'conservada' | 'ausente' | 'pendiente' = 'pendiente';
  if (aciertos >= 2) {
    status = 'conservada';
  } else if (errores >= 2 || completados === 3) {
    status = 'ausente';
  }
  return {
    aciertos,
    errores,
    completados,
    status,
    ratioLabel: completados === 0 ? '—' : `${aciertos}/3`,
  };
}

export function computeOverallProtectiveSensitivity(data: FactorDeRiesgoData): {
  conservada: boolean | null;
  evaluatedCount: number;
  alteredSites: string[];
} {
  let evaluatedCount = 0;
  const alteredSites: string[] = [];

  if (data.monofilamento_usado) {
    for (const foot of ['derecho', 'izquierdo'] as const) {
      const footLabel = foot === 'derecho' ? 'PD' : 'PI';
      for (const site of MONOFILAMENT_SITES) {
        const res = evaluateTrials(data.monofilamento[foot][site.key]);
        if (res.status !== 'pendiente') {
          evaluatedCount++;
          if (res.status === 'ausente') {
            alteredSites.push(`Monofilamento ${footLabel}: ${site.label} (${res.ratioLabel})`);
          }
        }
      }
    }
  }

  if (data.ipswich_usado) {
    for (const foot of ['derecho', 'izquierdo'] as const) {
      const val = foot === 'derecho' ? data.ipswich.derecho_aciertos : data.ipswich.izquierdo_aciertos;
      if (val !== null) {
        evaluatedCount++;
        if (val < 2) {
          alteredSites.push(`Ipswich ${foot === 'derecho' ? 'PD' : 'PI'} (${val}/3)`);
        }
      }
    }
  }

  if (data.diapason_usado) {
    for (const foot of ['derecho', 'izquierdo'] as const) {
      const footLabel = foot === 'derecho' ? 'PD' : 'PI';
      const res = evaluateTrials(data.diapason[foot]);
      if (res.status !== 'pendiente') {
        evaluatedCount++;
        if (res.status === 'ausente') {
          alteredSites.push(`Diapasón 128 Hz ${footLabel}: Dorso 1er dedo (${res.ratioLabel})`);
        }
      }
    }
    for (const m of data.diapason.extra_markers) {
      const res = evaluateTrials(m.trials);
      if (res.status !== 'pendiente') {
        evaluatedCount++;
        if (res.status === 'ausente') {
          alteredSites.push(
            `Diapasón ${m.foot === 'derecho' ? 'PD' : 'PI'}: ${m.zona} (${res.ratioLabel})`
          );
        }
      }
    }
  }

  if (data.temperatura_usada) {
    for (const foot of ['derecho', 'izquierdo'] as const) {
      const st = data.temperatura[foot];
      if (st) {
        evaluatedCount++;
        if (st !== 'conservada') alteredSites.push(`Temperatura ${foot === 'derecho' ? 'PD' : 'PI'}: ${st}`);
      }
    }
  }

  if (data.pinchazo_usado) {
    for (const foot of ['derecho', 'izquierdo'] as const) {
      const st = data.pinchazo[foot];
      if (st) {
        evaluatedCount++;
        if (st !== 'conservada') alteredSites.push(`Pinchazo ${foot === 'derecho' ? 'PD' : 'PI'}: ${st}`);
      }
    }
  }

  // Vascular pulses check
  const pulsos = data.pulsos;
  if (pulsos) {
    for (const foot of ['derecho', 'izquierdo'] as const) {
      const fLabel = foot === 'derecho' ? 'PD' : 'PI';
      const ped = pulsos.pulso_pedio[foot];
      if (ped) {
        evaluatedCount++;
        if (ped !== 'presente') alteredSites.push(`Pulso pedio ${fLabel}: ${ped}`);
      }
      const tib = pulsos.pulso_tibial_posterior[foot];
      if (tib) {
        evaluatedCount++;
        if (tib !== 'presente') alteredSites.push(`Pulso tibial posterior ${fLabel}: ${tib}`);
      }
    }
    const itbD = Number(pulsos.itb_derecho);
    const itbI = Number(pulsos.itb_izquierdo);
    if (pulsos.itb_derecho.trim() && Number.isFinite(itbD)) {
      evaluatedCount++;
      if (itbD < 0.9 || itbD > 1.3) alteredSites.push(`ITB PD: ${itbD}`);
    }
    if (pulsos.itb_izquierdo.trim() && Number.isFinite(itbI)) {
      evaluatedCount++;
      if (itbI < 0.9 || itbI > 1.3) alteredSites.push(`ITB PI: ${itbI}`);
    }
    const idbD = Number(pulsos.idb_derecho);
    const idbI = Number(pulsos.idb_izquierdo);
    if (pulsos.idb_derecho.trim() && Number.isFinite(idbD)) {
      evaluatedCount++;
      if (idbD < 0.7) alteredSites.push(`IDB PD: ${idbD}`);
    }
    if (pulsos.idb_izquierdo.trim() && Number.isFinite(idbI)) {
      evaluatedCount++;
      if (idbI < 0.7) alteredSites.push(`IDB PI: ${idbI}`);
    }
  }

  if (evaluatedCount === 0) {
    return { conservada: null, evaluatedCount: 0, alteredSites: [] };
  }
  return {
    conservada: alteredSites.length === 0,
    evaluatedCount,
    alteredSites,
  };
}

function nextTrialState(curr: RiskTrialOutcome): RiskTrialOutcome {
  if (curr === null) return 'acierto';
  if (curr === 'acierto') return 'error';
  return null;
}

function inferDorsalZone(foot: 'derecho' | 'izquierdo', xPct: number, yPct: number): string {
  const medialPct = foot === 'derecho' ? 100 - xPct : xPct;
  if (yPct <= 30) {
    if (medialPct >= 56) return 'Dorso del primer dedo';
    if (medialPct >= 40) return 'Dorso 2do / 3er dedo';
    return 'Dorso 4to / 5to dedo';
  }
  if (yPct <= 52) {
    return medialPct >= 52 ? 'Dorso 1er metatarsiano' : 'Dorso antepié lateral';
  }
  if (yPct <= 78) {
    return medialPct >= 52 ? 'Empeine medial' : 'Empeine lateral';
  }
  return medialPct >= 52 ? 'Maléolo medial / Tobillo' : 'Maléolo lateral / Tobillo';
}

function statusPinClasses(status: 'conservada' | 'ausente' | 'pendiente', selected: boolean): string {
  const ring = selected ? 'ring-4 ring-amber-400 scale-110 z-20' : 'z-10 hover:scale-110';
  if (status === 'conservada') {
    return `bg-emerald-600 text-white border-white shadow-md ${ring}`;
  }
  if (status === 'ausente') {
    return `bg-red-600 text-white border-white shadow-md ${ring}`;
  }
  return `bg-teal-500 text-white border-white shadow-md ${ring}`;
}

function pulsePillLabel(val: PulseStatus): string {
  if (val === 'presente') return 'Presente';
  if (val === 'debil') return 'Débil';
  if (val === 'ausente') return 'Ausente';
  return '—';
}

interface TrialButtonsRowProps {
  trials: RiskSiteTrials;
  readOnly?: boolean;
  onChange: (next: RiskSiteTrials) => void;
}

function TrialButtonsRow({ trials, readOnly, onChange }: TrialButtonsRowProps) {
  const evalRes = evaluateTrials(trials);
  const keys: ('ensayo1' | 'ensayo2' | 'ensayo3')[] = ['ensayo1', 'ensayo2', 'ensayo3'];

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {keys.map((k, idx) => {
        const val = trials[k];
        return (
          <button
            key={k}
            type="button"
            disabled={readOnly}
            onClick={() => onChange({ ...trials, [k]: nextTrialState(val) })}
            className={`inline-flex min-h-[34px] min-w-[72px] items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-extrabold transition disabled:cursor-default ${
              val === 'acierto'
                ? 'border-emerald-600 bg-emerald-600 text-white shadow-sm'
                : val === 'error'
                  ? 'border-red-600 bg-red-600 text-white shadow-sm'
                  : 'border-slate-300 bg-white text-slate-600 hover:border-teal-400 hover:bg-teal-50'
            }`}
          >
            {val === 'acierto' ? (
              <Check className="h-3.5 w-3.5 shrink-0" />
            ) : val === 'error' ? (
              <X className="h-3.5 w-3.5 shrink-0" />
            ) : null}
            <span>E{idx + 1}</span>
          </button>
        );
      })}
      {!readOnly && (
        <button
          type="button"
          onClick={() =>
            onChange({
              ensayo1: 'acierto',
              ensayo2: 'acierto',
              ensayo3: 'acierto',
            })
          }
          className="min-h-[34px] rounded-lg border border-emerald-200 bg-emerald-50 px-2 text-[10px] font-extrabold text-emerald-800 hover:bg-emerald-100"
        >
          3/3
        </button>
      )}
      <span
        className={`ml-auto inline-flex min-w-[44px] items-center justify-center rounded-lg px-2 py-1 text-xs font-extrabold tabular-nums ${
          evalRes.status === 'conservada'
            ? 'bg-emerald-100 text-emerald-900'
            : evalRes.status === 'ausente'
              ? 'bg-red-100 text-red-900'
              : 'bg-slate-100 text-slate-500'
        }`}
      >
        {evalRes.ratioLabel}
      </span>
    </div>
  );
}

interface FactorDeRiesgoEditorProps {
  value: FactorDeRiesgoData;
  onChange?: (next: FactorDeRiesgoData) => void;
  readOnly?: boolean;
  dueBadge?: string | null;
}

export function FactorDeRiesgoEditor({
  value,
  onChange,
  readOnly = false,
  dueBadge,
}: FactorDeRiesgoEditorProps) {
  const [selectedMono, setSelectedMono] = useState<{
    foot: 'derecho' | 'izquierdo';
    site: MonofilamentSiteKey;
  }>({ foot: 'derecho', site: 'pulpejo_1er_dedo' });

  const [selectedDiapasonId, setSelectedDiapasonId] = useState<string>('primary-derecho');
  const [selectedPulseKey, setSelectedPulseKey] = useState<
    'pulso_pedio' | 'pulso_tibial_posterior' | null
  >(null);
  const [shineKey, setShineKey] = useState<string | null>(null);
  const shineTimerRef = useRef<number | null>(null);

  function triggerShine(targetKey: string) {
    if (shineTimerRef.current !== null) {
      window.clearTimeout(shineTimerRef.current);
    }
    setShineKey(null);
    window.requestAnimationFrame(() => {
      setShineKey(targetKey);
      shineTimerRef.current = window.setTimeout(() => {
        setShineKey((curr) => (curr === targetKey ? null : curr));
      }, 820);
    });
  }

  useEffect(() => {
    return () => {
      if (shineTimerRef.current !== null) {
        window.clearTimeout(shineTimerRef.current);
      }
    };
  }, []);

  const [vascularIndicesOpen, setVascularIndicesOpen] = useState<boolean>(() =>
    Boolean(
      value.pulsos?.itb_derecho ||
        value.pulsos?.itb_izquierdo ||
        value.pulsos?.idb_derecho ||
        value.pulsos?.idb_izquierdo ||
        value.pulsos?.doppler_onda_derecho ||
        value.pulsos?.doppler_onda_izquierdo
    )
  );

  const pulsos = value.pulsos ?? createEmptyPulses();
  const overall = computeOverallProtectiveSensitivity(value);

  function update(patch: Partial<FactorDeRiesgoData>) {
    if (!onChange || readOnly) return;
    onChange({ ...value, ...patch });
  }

  function updatePulses(patch: Partial<VascularPulsesData>) {
    if (!onChange || readOnly) return;
    onChange({
      ...value,
      pulsos: { ...pulsos, ...patch },
    });
  }

  function updateMonoSite(
    foot: 'derecho' | 'izquierdo',
    site: MonofilamentSiteKey,
    trials: RiskSiteTrials
  ) {
    if (!onChange || readOnly) return;
    onChange({
      ...value,
      monofilamento_usado: true,
      monofilamento: {
        ...value.monofilamento,
        [foot]: {
          ...value.monofilamento[foot],
          [site]: trials,
        },
      },
    });
  }

  function updateDiapasonPrimary(foot: 'derecho' | 'izquierdo', trials: RiskSiteTrials) {
    if (!onChange || readOnly) return;
    onChange({
      ...value,
      diapason_usado: true,
      diapason: {
        ...value.diapason,
        [foot]: trials,
      },
    });
  }

  function handlePlaceExtraDiapasonMarker(
    foot: 'derecho' | 'izquierdo',
    event: React.MouseEvent<HTMLDivElement>
  ) {
    if (!onChange || readOnly) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Number(
      Math.max(6, Math.min(94, ((event.clientX - rect.left) / rect.width) * 100)).toFixed(1)
    );
    const y = Number(
      Math.max(6, Math.min(94, ((event.clientY - rect.top) / rect.height) * 100)).toFixed(1)
    );
    const marker: DiapasonPinpointMarker = {
      id: `dp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      foot,
      x,
      y,
      zona: inferDorsalZone(foot, x, y),
      trials: createEmptyTrials(),
    };
    onChange({
      ...value,
      diapason_usado: true,
      diapason: {
        ...value.diapason,
        extra_markers: [...value.diapason.extra_markers, marker],
      },
    });
    setSelectedDiapasonId(marker.id);
  }

  function updateExtraMarker(id: string, patch: Partial<DiapasonPinpointMarker>) {
    if (!onChange || readOnly) return;
    onChange({
      ...value,
      diapason: {
        ...value.diapason,
        extra_markers: value.diapason.extra_markers.map((m) =>
          m.id === id ? { ...m, ...patch } : m
        ),
      },
    });
  }

  function removeExtraMarker(id: string) {
    if (!onChange || readOnly) return;
    onChange({
      ...value,
      diapason: {
        ...value.diapason,
        extra_markers: value.diapason.extra_markers.filter((m) => m.id !== id),
      },
    });
  }

  function renderModalityLabel(status: RiskModalityStatus): string {
    if (status === 'conservada') return 'Conservada';
    if (status === 'disminuida') return 'Disminuida';
    if (status === 'ausente') return 'Ausente';
    return '—';
  }

  function itbAlert(val: string): 'calc' | 'pad' | null {
    if (!val.trim()) return null;
    const n = Number(val);
    if (!Number.isFinite(n)) return null;
    if (n > 1.3) return 'calc';
    if (n < 0.9) return 'pad';
    return null;
  }

  function idbAlert(val: string): boolean {
    if (!val.trim()) return false;
    const n = Number(val);
    return Number.isFinite(n) && n < 0.7;
  }

  return (
    <div className="space-y-5">
      {/* Clean Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-teal-200 bg-teal-50/70 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <Activity className="h-5 w-5 shrink-0 text-teal-700" />
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-extrabold text-slate-900">Factor de Riesgo</h3>
            {dueBadge && (
              <span className="rounded-full bg-teal-700 px-2.5 py-0.5 text-[10px] font-extrabold text-white">
                {dueBadge}
              </span>
            )}
          </div>
        </div>
        {!readOnly && (
          <button
            type="button"
            onClick={() => onChange?.(createEmptyFactorDeRiesgo())}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-600 hover:bg-slate-100"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Limpiar</span>
          </button>
        )}
      </div>

      {/* ===================================================================== */}
      {/* 1. MONOFILAMENTO DE 10 g (TRES SITIOS POR PIE)                        */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-base font-extrabold text-slate-900">
              1. Monofilamento de 10 g · Tres sitios por pie
            </h4>
            <p className="text-xs text-slate-500">
              2 contactos reales + 1 simulado · 2–3 aciertos = conservada · 0–1 = ausente
            </p>
          </div>
          <span className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-1 text-[11px] font-bold text-amber-950">
            Evite callos, cicatrices y úlceras
          </span>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Interactive Dual Plantar Feet Graphic */}
          <div className="space-y-3 xl:col-span-5">
            <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
              {(['derecho', 'izquierdo'] as const).map((foot) => {
                const footTitle = foot === 'derecho' ? 'Derecho' : 'Izquierdo';
                const imgSrc =
                  foot === 'derecho' ? './assets/feet/pd-plantar.jpg' : './assets/feet/pi-plantar.jpg';

                return (
                  <div key={foot} className="flex flex-col items-center">
                    <div
                      className="relative w-full max-w-[185px] overflow-visible rounded-2xl border border-slate-200 bg-white shadow-inner select-none"
                      style={{ aspectRatio: '3 / 4' }}
                    >
                      <img
                        src={imgSrc}
                        alt={`Pie ${footTitle}`}
                        draggable={false}
                        className="pointer-events-none h-full w-full rounded-2xl object-cover"
                      />
                      {MONOFILAMENT_SITES.map((site) => {
                        const pos = site.coords[foot];
                        const res = evaluateTrials(value.monofilamento[foot][site.key]);
                        const isSelected =
                          selectedMono.foot === foot && selectedMono.site === site.key;
                        return (
                          <button
                            key={site.key}
                            type="button"
                            onClick={() => {
                              setSelectedMono({ foot, site: site.key });
                              triggerShine(`mono-${foot}-${site.key}`);
                            }}
                            style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                            className={`group keep-circle absolute z-10 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border-2 text-xs font-extrabold transition duration-150 hover:z-[60] focus-visible:z-[60] ${statusPinClasses(
                              res.status,
                              isSelected
                            )}`}
                          >
                            <span className="leading-none">{site.num}</span>
                            {res.completados > 0 && (
                              <span className="text-[8px] font-bold leading-none opacity-95">
                                {res.aciertos}/3
                              </span>
                            )}
                            {/* Smooth subtle hover tooltip — always above sibling pins */}
                            <span className="pointer-events-none absolute bottom-full left-1/2 z-[70] mb-2 -translate-x-1/2 translate-y-1 scale-95 whitespace-nowrap rounded-lg bg-slate-900/95 px-2.5 py-1 text-[10px] font-bold text-white opacity-0 shadow-xl ring-1 ring-white/15 transition-all duration-150 ease-out group-hover:translate-y-0 group-hover:scale-100 group-hover:opacity-100">
                              {site.label}
                              {res.completados > 0 ? ` · ${res.ratioLabel}` : ''}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <span className="mt-2 text-xs font-extrabold text-slate-800">{footTitle}</span>
                  </div>
                );
              })}
            </div>

            {/* Compact Site Legend */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
              <div className="space-y-1">
                {MONOFILAMENT_SITES.map((site) => (
                  <div key={site.key} className="flex items-center gap-2">
                    <span className="keep-circle inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-600 text-[10px] font-extrabold text-white">
                      {site.num}
                    </span>
                    <span className="font-bold text-slate-800">{site.label}</span>
                  </div>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-2 text-[10px] font-bold">
                <span className="inline-flex items-center gap-1 text-teal-700">
                  <span className="keep-circle h-2.5 w-2.5 rounded-full bg-teal-500" /> Pendiente
                </span>
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <span className="keep-circle h-2.5 w-2.5 rounded-full bg-emerald-600" /> Conservada
                </span>
                <span className="inline-flex items-center gap-1 text-red-700">
                  <span className="keep-circle h-2.5 w-2.5 rounded-full bg-red-600" /> Ausente
                </span>
              </div>
            </div>
          </div>

          {/* Ensayos 1, 2, 3 Matrix */}
          <div className="space-y-3 xl:col-span-7">
            {(['derecho', 'izquierdo'] as const).map((foot) => (
              <div
                key={foot}
                className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5"
              >
                <p className="mb-2 text-xs font-extrabold uppercase tracking-wider text-slate-700">
                  Pie {foot === 'derecho' ? 'Derecho (PD)' : 'Izquierdo (PI)'}
                </p>
                <div className="space-y-2">
                  {MONOFILAMENT_SITES.map((site) => {
                    const trials = value.monofilamento[foot][site.key];
                    const res = evaluateTrials(trials);
                    const isSelected =
                      selectedMono.foot === foot && selectedMono.site === site.key;
                    const monoKey = `mono-${foot}-${site.key}`;
                    const isShining = shineKey === monoKey;
                    return (
                      <div
                        key={site.key}
                        onClick={() => setSelectedMono({ foot, site: site.key })}
                        className={`rounded-xl border bg-white px-3 py-2 transition-all duration-200 ${
                          isShining ? 'animate-section-shine ' : ''
                        }${
                          isSelected
                            ? 'border-teal-500 ring-2 ring-teal-300 shadow-sm'
                            : 'border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                            <span
                              className={`keep-circle inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-extrabold text-white ${
                                res.status === 'conservada'
                                  ? 'bg-emerald-600'
                                  : res.status === 'ausente'
                                    ? 'bg-red-600'
                                    : 'bg-teal-500'
                              }`}
                            >
                              {site.num}
                            </span>
                            {site.label}
                          </span>
                          <span
                            className={`text-[11px] font-bold ${
                              res.status === 'conservada'
                                ? 'text-emerald-700'
                                : res.status === 'ausente'
                                  ? 'text-red-700'
                                  : 'text-slate-400'
                            }`}
                          >
                            {res.status === 'conservada'
                              ? 'Conservada'
                              : res.status === 'ausente'
                                ? 'Ausente'
                                : 'Pendiente'}
                          </span>
                        </div>
                        <TrialButtonsRow
                          trials={trials}
                          readOnly={readOnly}
                          onChange={(next) => updateMonoSite(foot, site.key, next)}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ===================================================================== */}
      {/* 2. DIAPASÓN DE 128 Hz + DORSAL PINPOINT FEET                          */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
              <Waves className="h-4 w-4 text-indigo-600" />
              2. Diapasón de 128 Hz
            </h4>
            <p className="text-xs text-slate-500">
              Dorso de la falange distal del 1er dedo · 2 con vibración + 1 sin ella (≥2/3 conservada)
            </p>
          </div>
          {!readOnly && (
            <span className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1 text-[11px] font-bold text-indigo-900">
              <Pin className="h-3.5 w-3.5" />
              Clic en el pie para agregar más puntos
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3 xl:col-span-5">
            {(['derecho', 'izquierdo'] as const).map((foot) => {
              const footTitle = foot === 'derecho' ? 'Derecho' : 'Izquierdo';
              const imgSrc =
                foot === 'derecho' ? './assets/feet/pd-dorsal.jpg' : './assets/feet/pi-dorsal.jpg';
              const primaryPos = DIAPASON_PRIMARY_COORDS[foot];
              const primaryRes = evaluateTrials(value.diapason[foot]);
              const primaryId = `primary-${foot}`;
              const extras = value.diapason.extra_markers.filter((m) => m.foot === foot);

              return (
                <div key={foot} className="flex flex-col items-center">
                  <div
                    onClick={(e) => handlePlaceExtraDiapasonMarker(foot, e)}
                    className={`relative w-full max-w-[185px] overflow-visible rounded-2xl border border-slate-200 bg-white shadow-inner select-none ${
                      readOnly ? 'cursor-default' : 'cursor-crosshair'
                    }`}
                    style={{ aspectRatio: '3 / 4' }}
                  >
                    <img
                      src={imgSrc}
                      alt={`Pie ${footTitle} Dorsal`}
                      draggable={false}
                      className="pointer-events-none h-full w-full rounded-2xl object-cover"
                    />

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedDiapasonId(primaryId);
                        triggerShine(`diap-${primaryId}`);
                      }}
                      style={{ left: `${primaryPos.x}%`, top: `${primaryPos.y}%` }}
                      className={`group keep-circle absolute z-10 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border-2 text-[10px] font-extrabold transition duration-150 hover:z-[60] focus-visible:z-[60] ${statusPinClasses(
                        primaryRes.status,
                        selectedDiapasonId === primaryId
                      )}`}
                    >
                      <span className="leading-none">1</span>
                      {primaryRes.completados > 0 && (
                        <span className="text-[8px] leading-none">{primaryRes.aciertos}/3</span>
                      )}
                      <span className="pointer-events-none absolute bottom-full left-1/2 z-[70] mb-2 -translate-x-1/2 translate-y-1 scale-95 whitespace-nowrap rounded-lg bg-slate-900/95 px-2.5 py-1 text-[10px] font-bold text-white opacity-0 shadow-xl ring-1 ring-white/15 transition-all duration-150 ease-out group-hover:translate-y-0 group-hover:scale-100 group-hover:opacity-100">
                        Diapasón 128 Hz · Dorso 1er dedo
                      </span>
                    </button>

                    {extras.map((m, idx) => {
                      const res = evaluateTrials(m.trials);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedDiapasonId(m.id);
                            triggerShine(`diap-${m.id}`);
                          }}
                          style={{ left: `${m.x}%`, top: `${m.y}%` }}
                          className={`group keep-circle absolute z-10 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border-2 text-[10px] font-extrabold transition duration-150 hover:z-[60] focus-visible:z-[60] ${statusPinClasses(
                            res.status,
                            selectedDiapasonId === m.id
                          )}`}
                        >
                          <span className="leading-none">{idx + 2}</span>
                          <span className="pointer-events-none absolute bottom-full left-1/2 z-[70] mb-2 -translate-x-1/2 translate-y-1 scale-95 whitespace-nowrap rounded-lg bg-slate-900/95 px-2.5 py-1 text-[10px] font-bold text-white opacity-0 shadow-xl ring-1 ring-white/15 transition-all duration-150 ease-out group-hover:translate-y-0 group-hover:scale-100 group-hover:opacity-100">
                            {m.zona}
                            {res.completados > 0 ? ` · ${res.ratioLabel}` : ''}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <span className="mt-2 text-xs font-extrabold text-slate-800">{footTitle}</span>
                </div>
              );
            })}
          </div>

          <div className="space-y-3 xl:col-span-7">
            {(['derecho', 'izquierdo'] as const).map((foot) => {
              const primaryId = `primary-${foot}`;
              const res = evaluateTrials(value.diapason[foot]);
              const isSelected = selectedDiapasonId === primaryId;
              const isShining = shineKey === `diap-${primaryId}`;
              return (
                <div
                  key={foot}
                  onClick={() => setSelectedDiapasonId(primaryId)}
                  className={`rounded-2xl border bg-slate-50/70 p-3.5 transition-all duration-200 ${
                    isShining ? 'animate-section-shine ' : ''
                  }${
                    isSelected
                      ? 'border-indigo-500 ring-2 ring-indigo-300 shadow-sm'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-slate-900">
                      Pie {foot === 'derecho' ? 'Derecho (PD)' : 'Izquierdo (PI)'} · Dorso del 1er dedo
                    </span>
                    <span
                      className={`text-[11px] font-bold ${
                        res.status === 'conservada'
                          ? 'text-emerald-700'
                          : res.status === 'ausente'
                            ? 'text-red-700'
                            : 'text-slate-400'
                      }`}
                    >
                      {res.status === 'conservada'
                        ? 'Conservada'
                        : res.status === 'ausente'
                          ? 'Ausente'
                          : 'Pendiente'}
                    </span>
                  </div>
                  <TrialButtonsRow
                    trials={value.diapason[foot]}
                    readOnly={readOnly}
                    onChange={(next) => updateDiapasonPrimary(foot, next)}
                  />
                </div>
              );
            })}

            {value.diapason.extra_markers.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-3.5">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-800">
                  Puntos adicionales ({value.diapason.extra_markers.length})
                </p>
                {value.diapason.extra_markers.map((marker) => (
                  <div
                    key={marker.id}
                    onClick={() => setSelectedDiapasonId(marker.id)}
                    className={`rounded-xl border bg-white p-3 ${
                      selectedDiapasonId === marker.id
                        ? 'border-indigo-500 ring-2 ring-indigo-200'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="mb-2 flex items-center gap-2">
                      <span className="rounded-md bg-indigo-100 px-2 py-0.5 text-[10px] font-extrabold text-indigo-900">
                        {marker.foot === 'derecho' ? 'PD' : 'PI'}
                      </span>
                      {readOnly ? (
                        <span className="flex-1 text-xs font-bold text-slate-900">
                          {marker.zona}
                        </span>
                      ) : (
                        <input
                          type="text"
                          value={marker.zona}
                          onChange={(e) => updateExtraMarker(marker.id, { zona: e.target.value })}
                          className="min-h-[30px] flex-1 rounded-lg border border-slate-200 px-2 text-xs font-bold text-slate-900"
                        />
                      )}
                      {!readOnly && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeExtraMarker(marker.id);
                          }}
                          className="rounded-lg p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <TrialButtonsRow
                      trials={marker.trials}
                      readOnly={readOnly}
                      onChange={(trials) => updateExtraMarker(marker.id, { trials })}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ===================================================================== */}
      {/* 3. PULSO PEDIO Y TIBIAL POSTERIOR (+ ITB / IDB / DOPPLER)             */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
              <HeartPulse className="h-4 w-4 text-rose-600" />
              3. Pulsos arteriales · Pulso pedio y tibial posterior
            </h4>
            <p className="text-xs text-slate-500">
              Compara ambos pies y registra los hallazgos de cada lado.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setVascularIndicesOpen((v) => !v)}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
          >
            <span>ITB / IDB / Doppler</span>
            {vascularIndicesOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Anatomical Pulse Palpation Guides (Interactive with live bilateral feedback + section shine) */}
          {(() => {
            const pulsePinStyle = (key: 'pulso_pedio' | 'pulso_tibial_posterior') => {
              const pd = pulsos[key].derecho;
              const pi = pulsos[key].izquierdo;
              const isSel = selectedPulseKey === key;
              const ring = isSel ? ' ring-4 ring-teal-300/80 scale-110' : '';
              if (pd === 'ausente' || pi === 'ausente') {
                return `bg-red-600 border-white text-white shadow-md${ring}`;
              }
              if (pd === 'debil' || pi === 'debil') {
                return `bg-amber-500 border-white text-white shadow-md${ring}`;
              }
              if (pd === 'presente' || pi === 'presente') {
                return `bg-emerald-600 border-white text-white shadow-md${ring}`;
              }
              return `bg-teal-600 border-white text-white shadow-md${ring}`;
            };
            const pulseTooltip = (
              label: string,
              key: 'pulso_pedio' | 'pulso_tibial_posterior'
            ) => {
              const fmt = (v: PulseStatus | null) =>
                v === 'presente' ? 'Presente' : v === 'debil' ? 'Débil' : v === 'ausente' ? 'Ausente' : '—';
              const pd = pulsos[key].derecho;
              const pi = pulsos[key].izquierdo;
              if (!pd && !pi) return `${label} · Toca para registrar`;
              return `${label} · PD: ${fmt(pd)} · PI: ${fmt(pi)}`;
            };

            return (
          <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3 xl:col-span-5">
            {/* Pulso pedio on dorsal foot */}
            <div className="flex flex-col items-center">
              <div
                className="relative w-full max-w-[170px] overflow-visible rounded-2xl border border-slate-200 bg-white shadow-inner select-none"
                style={{ aspectRatio: '3 / 4' }}
              >
                <img
                  src="./assets/feet/pd-dorsal.jpg"
                  alt="Pulso pedio"
                  draggable={false}
                  className="pointer-events-none h-full w-full rounded-2xl object-cover"
                />
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPulseKey('pulso_pedio');
                    triggerShine('pulse-pulso_pedio');
                  }}
                  style={{ left: '48%', top: '49%' }}
                  className={`group keep-circle absolute z-10 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 transition-all duration-150 hover:z-[60] focus-visible:z-[60] hover:scale-125 ${pulsePinStyle(
                    'pulso_pedio'
                  )}`}
                >
                  <span className="keep-circle h-2 w-2 rounded-full bg-white" />
                  <span className="pointer-events-none absolute bottom-full left-1/2 z-[70] mb-2 -translate-x-1/2 translate-y-1 scale-95 whitespace-nowrap rounded-lg bg-slate-900/95 px-2.5 py-1 text-[10px] font-bold text-white opacity-0 shadow-xl ring-1 ring-white/15 transition-all duration-150 ease-out group-hover:translate-y-0 group-hover:scale-100 group-hover:opacity-100">
                    {pulseTooltip('Pulso pedio', 'pulso_pedio')}
                  </span>
                </button>
              </div>
              <p className="mt-2 text-center text-xs font-extrabold text-slate-900">Pulso pedio</p>
              <p className="mt-0.5 text-center text-[10px] leading-tight text-slate-500">
                Dorso del pie, lateral al tendón extensor del 1er dedo
              </p>
            </div>

            {/* Pulso tibial posterior (photorealistic medial ankle studio photograph) */}
            <div className="flex flex-col items-center">
              <div
                className="relative flex w-full max-w-[170px] items-center justify-center overflow-visible rounded-2xl border border-slate-200 bg-white shadow-inner select-none"
                style={{ aspectRatio: '3 / 4' }}
              >
                <img
                  src="./assets/feet/tibial-medial.jpg"
                  alt="Pulso tibial posterior"
                  draggable={false}
                  className="pointer-events-none h-full w-full rounded-2xl object-contain bg-white"
                />
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPulseKey('pulso_tibial_posterior');
                    triggerShine('pulse-pulso_tibial_posterior');
                  }}
                  style={{ left: '77%', top: '57%' }}
                  className={`group keep-circle absolute z-10 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 transition-all duration-150 hover:z-[60] focus-visible:z-[60] hover:scale-125 ${pulsePinStyle(
                    'pulso_tibial_posterior'
                  )}`}
                >
                  <span className="keep-circle h-2 w-2 rounded-full bg-white" />
                  <span className="pointer-events-none absolute bottom-full left-1/2 z-[70] mb-2 -translate-x-1/2 translate-y-1 scale-95 whitespace-nowrap rounded-lg bg-slate-900/95 px-2.5 py-1 text-[10px] font-bold text-white opacity-0 shadow-xl ring-1 ring-white/15 transition-all duration-150 ease-out group-hover:translate-y-0 group-hover:scale-100 group-hover:opacity-100">
                    {pulseTooltip('Pulso tibial posterior', 'pulso_tibial_posterior')}
                  </span>
                </button>
              </div>
              <p className="mt-2 text-center text-xs font-extrabold text-slate-900">
                Tibial posterior
              </p>
              <p className="mt-0.5 text-center text-[10px] leading-tight text-slate-500">
                Detrás del maléolo medial, junto al tendón de Aquiles
              </p>
            </div>
          </div>
            );
          })()}

          {/* Bilateral Pulse Selectors */}
          <div className="space-y-3 xl:col-span-7">
            {(
              [
                { key: 'pulso_pedio', label: 'Pulso pedio' },
                { key: 'pulso_tibial_posterior', label: 'Pulso tibial posterior' },
              ] as const
            ).map((pulse) => {
              const isSelected = selectedPulseKey === pulse.key;
              const isShining = shineKey === `pulse-${pulse.key}`;
              return (
              <div
                key={pulse.key}
                onClick={() => setSelectedPulseKey(pulse.key)}
                className={`rounded-2xl border bg-slate-50/70 p-3.5 transition-all duration-200 ${
                  isShining ? 'animate-section-shine ' : ''
                }${
                  isSelected
                    ? 'border-teal-500 ring-2 ring-teal-300 shadow-sm'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <p className="mb-2.5 text-xs font-extrabold text-slate-900">{pulse.label}</p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(['derecho', 'izquierdo'] as const).map((foot) => {
                    const curr = pulsos[pulse.key][foot];
                    return (
                      <div key={foot}>
                        <p className="mb-1 text-[11px] font-bold text-slate-600">
                          Pie {foot === 'derecho' ? 'Derecho (PD)' : 'Izquierdo (PI)'}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            [
                              { val: 'presente', label: 'Presente' },
                              { val: 'debil', label: 'Débil' },
                              { val: 'ausente', label: 'Ausente' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.val}
                              type="button"
                              disabled={readOnly}
                              onClick={() =>
                                updatePulses({
                                  [pulse.key]: {
                                    ...pulsos[pulse.key],
                                    [foot]: curr === opt.val ? null : opt.val,
                                  },
                                })
                              }
                              className={`min-h-[34px] rounded-lg border px-3 text-xs font-bold transition ${
                                curr === opt.val
                                  ? opt.val === 'presente'
                                    ? 'border-emerald-600 bg-emerald-600 text-white'
                                    : opt.val === 'debil'
                                      ? 'border-amber-600 bg-amber-500 text-white'
                                      : 'border-red-600 bg-red-600 text-white'
                                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              );
            })}

            {/* Optional Vascular Indices (ITB, IDB, Doppler) */}
            {vascularIndicesOpen && (
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
                <p className="text-xs font-extrabold text-slate-900">
                  Estudios vasculares complementarios (opcional)
                </p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-slate-600">ITB PD</label>
                    <input
                      type="text"
                      disabled={readOnly}
                      value={pulsos.itb_derecho}
                      onChange={(e) => updatePulses({ itb_derecho: e.target.value })}
                      placeholder="Ej. 1.05"
                      className={`min-h-[36px] w-full rounded-lg border px-2.5 text-xs font-bold ${
                        itbAlert(pulsos.itb_derecho) === 'pad'
                          ? 'border-red-400 bg-red-50 text-red-900'
                          : itbAlert(pulsos.itb_derecho) === 'calc'
                            ? 'border-amber-400 bg-amber-50 text-amber-950'
                            : 'border-slate-300 bg-white text-slate-900'
                      }`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-slate-600">ITB PI</label>
                    <input
                      type="text"
                      disabled={readOnly}
                      value={pulsos.itb_izquierdo}
                      onChange={(e) => updatePulses({ itb_izquierdo: e.target.value })}
                      placeholder="Ej. 1.05"
                      className={`min-h-[36px] w-full rounded-lg border px-2.5 text-xs font-bold ${
                        itbAlert(pulsos.itb_izquierdo) === 'pad'
                          ? 'border-red-400 bg-red-50 text-red-900'
                          : itbAlert(pulsos.itb_izquierdo) === 'calc'
                            ? 'border-amber-400 bg-amber-50 text-amber-950'
                            : 'border-slate-300 bg-white text-slate-900'
                      }`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-slate-600">IDB PD</label>
                    <input
                      type="text"
                      disabled={readOnly}
                      value={pulsos.idb_derecho}
                      onChange={(e) => updatePulses({ idb_derecho: e.target.value })}
                      placeholder="Ej. 0.75"
                      className={`min-h-[36px] w-full rounded-lg border px-2.5 text-xs font-bold ${
                        idbAlert(pulsos.idb_derecho)
                          ? 'border-red-400 bg-red-50 text-red-900'
                          : 'border-slate-300 bg-white text-slate-900'
                      }`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-slate-600">IDB PI</label>
                    <input
                      type="text"
                      disabled={readOnly}
                      value={pulsos.idb_izquierdo}
                      onChange={(e) => updatePulses({ idb_izquierdo: e.target.value })}
                      placeholder="Ej. 0.75"
                      className={`min-h-[36px] w-full rounded-lg border px-2.5 text-xs font-bold ${
                        idbAlert(pulsos.idb_izquierdo)
                          ? 'border-red-400 bg-red-50 text-red-900'
                          : 'border-slate-300 bg-white text-slate-900'
                      }`}
                    />
                  </div>
                </div>

                {(itbAlert(pulsos.itb_derecho) === 'calc' ||
                  itbAlert(pulsos.itb_izquierdo) === 'calc') && (
                  <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] font-bold text-amber-950">
                    ITB &gt; 1.30 indica arterias poco compresibles: ampliar con IDB o Doppler arterial.
                  </p>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(
                    [
                      { key: 'doppler_onda_derecho', label: 'Onda Doppler PD' },
                      { key: 'doppler_onda_izquierdo', label: 'Onda Doppler PI' },
                    ] as const
                  ).map((d) => (
                    <div key={d.key}>
                      <label className="mb-1 block text-[11px] font-bold text-slate-600">
                        {d.label}
                      </label>
                      <select
                        disabled={readOnly}
                        value={pulsos[d.key] ?? ''}
                        onChange={(e) =>
                          updatePulses({
                            [d.key]: (e.target.value || null) as DopplerWaveType,
                          })
                        }
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-800"
                      >
                        <option value="">— Sin evaluar —</option>
                        <option value="trifasica">Trifásica (normal)</option>
                        <option value="bifasica">Bifásica</option>
                        <option value="monofasica">Monofásica (sospecha EAP)</option>
                        <option value="ausente">Ausente</option>
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ===================================================================== */}
      {/* 4. MODALIDADES COMPLEMENTARIAS                                        */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h4 className="mb-3 text-base font-extrabold text-slate-900">
          4. Pruebas complementarias
        </h4>

        <div className="space-y-2.5">
          {/* Temperatura */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <label className="flex cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={value.temperatura_usada}
                onChange={(e) => update({ temperatura_usada: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 accent-teal-700"
              />
              <Thermometer className="h-4 w-4 text-sky-600" />
              <span className="text-xs font-extrabold text-slate-900">
                Temperatura (Frío / Calor)
              </span>
            </label>
            {value.temperatura_usada && (
              <div className="mt-2.5 grid grid-cols-1 gap-3 border-t border-slate-200 pt-2.5 sm:grid-cols-2">
                {(['derecho', 'izquierdo'] as const).map((foot) => (
                  <div key={foot}>
                    <p className="mb-1 text-[11px] font-bold text-slate-600">
                      Pie {foot === 'derecho' ? 'Derecho' : 'Izquierdo'}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {(['conservada', 'disminuida', 'ausente'] as const).map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          disabled={readOnly}
                          onClick={() =>
                            update({
                              temperatura: {
                                ...value.temperatura,
                                [foot]: value.temperatura[foot] === opt ? null : opt,
                              },
                            })
                          }
                          className={`min-h-[34px] rounded-lg border px-3 text-xs font-bold capitalize transition ${
                            value.temperatura[foot] === opt
                              ? opt === 'conservada'
                                ? 'border-emerald-600 bg-emerald-600 text-white'
                                : opt === 'disminuida'
                                  ? 'border-amber-600 bg-amber-500 text-white'
                                  : 'border-red-600 bg-red-600 text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Pinchazo */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <label className="flex cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={value.pinchazo_usado}
                onChange={(e) => update({ pinchazo_usado: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 accent-teal-700"
              />
              <Pin className="h-4 w-4 text-violet-600" />
              <span className="text-xs font-extrabold text-slate-900">
                Pinchazo (Punta aguda / roma)
              </span>
            </label>
            {value.pinchazo_usado && (
              <div className="mt-2.5 grid grid-cols-1 gap-3 border-t border-slate-200 pt-2.5 sm:grid-cols-2">
                {(['derecho', 'izquierdo'] as const).map((foot) => (
                  <div key={foot}>
                    <p className="mb-1 text-[11px] font-bold text-slate-600">
                      Pie {foot === 'derecho' ? 'Derecho' : 'Izquierdo'}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {(['conservada', 'disminuida', 'ausente'] as const).map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          disabled={readOnly}
                          onClick={() =>
                            update({
                              pinchazo: {
                                ...value.pinchazo,
                                [foot]: value.pinchazo[foot] === opt ? null : opt,
                              },
                            })
                          }
                          className={`min-h-[34px] rounded-lg border px-3 text-xs font-bold capitalize transition ${
                            value.pinchazo[foot] === opt
                              ? opt === 'conservada'
                                ? 'border-emerald-600 bg-emerald-600 text-white'
                                : opt === 'disminuida'
                                  ? 'border-amber-600 bg-amber-500 text-white'
                                  : 'border-red-600 bg-red-600 text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Tacto de Ipswich */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <label className="flex cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={value.ipswich_usado}
                onChange={(e) => update({ ipswich_usado: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 accent-teal-700"
              />
              <span className="text-xs font-extrabold text-slate-900">Tacto de Ipswich</span>
            </label>
            {value.ipswich_usado && (
              <div className="mt-2.5 grid grid-cols-1 gap-3 border-t border-slate-200 pt-2.5 sm:grid-cols-2">
                {(['derecho', 'izquierdo'] as const).map((foot) => {
                  const key = foot === 'derecho' ? 'derecho_aciertos' : 'izquierdo_aciertos';
                  const curr = value.ipswich[key];
                  return (
                    <div key={foot}>
                      <p className="mb-1 text-[11px] font-bold text-slate-600">
                        Pie {foot === 'derecho' ? 'Derecho' : 'Izquierdo'} (aciertos / 3)
                      </p>
                      <div className="flex gap-1.5">
                        {[0, 1, 2, 3].map((n) => (
                          <button
                            key={n}
                            type="button"
                            disabled={readOnly}
                            onClick={() =>
                              update({
                                ipswich: {
                                  ...value.ipswich,
                                  [key]: curr === n ? null : n,
                                },
                              })
                            }
                            className={`min-h-[34px] min-w-[44px] rounded-lg border text-xs font-extrabold tabular-nums transition ${
                              curr === n
                                ? n >= 2
                                  ? 'border-emerald-600 bg-emerald-600 text-white'
                                  : 'border-red-600 bg-red-600 text-white'
                                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            {n}/3
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ===================================================================== */}
      {/* 5. RESUMEN COMPARATIVO + OBSERVACIÓN MANUAL                           */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-base font-extrabold text-slate-900">Resumen comparativo</h4>
          {overall.conservada === true && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-extrabold text-emerald-900">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Conservada
            </span>
          )}
          {overall.conservada === false && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-red-300 bg-red-50 px-3 py-1 text-xs font-extrabold text-red-900">
              <AlertTriangle className="h-4 w-4 text-red-600" />
              Alterada ({overall.alteredSites.length} hallazgo(s))
            </span>
          )}
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-100 text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
              <tr>
                <th className="px-3.5 py-2.5">Prueba</th>
                <th className="px-3.5 py-2.5">Sitio evaluado</th>
                <th className="px-3.5 py-2.5 text-center">Pie derecho</th>
                <th className="px-3.5 py-2.5 text-center">Pie izquierdo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {MONOFILAMENT_SITES.map((site, idx) => {
                const pd = evaluateTrials(value.monofilamento.derecho[site.key]);
                const pi = evaluateTrials(value.monofilamento.izquierdo[site.key]);
                return (
                  <tr key={site.key}>
                    {idx === 0 && (
                      <td
                        rowSpan={MONOFILAMENT_SITES.length}
                        className="border-r border-slate-100 px-3.5 py-2.5 align-middle font-extrabold text-slate-900"
                      >
                        Monofilamento de 10 g
                      </td>
                    )}
                    <td className="px-3.5 py-2 font-semibold text-slate-700">{site.label}</td>
                    <td className="px-3.5 py-2 text-center font-extrabold tabular-nums">
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 ${
                          pd.status === 'conservada'
                            ? 'bg-emerald-100 text-emerald-900'
                            : pd.status === 'ausente'
                              ? 'bg-red-100 text-red-900'
                              : 'text-slate-400'
                        }`}
                      >
                        {pd.ratioLabel}
                      </span>
                    </td>
                    <td className="px-3.5 py-2 text-center font-extrabold tabular-nums">
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 ${
                          pi.status === 'conservada'
                            ? 'bg-emerald-100 text-emerald-900'
                            : pi.status === 'ausente'
                              ? 'bg-red-100 text-red-900'
                              : 'text-slate-400'
                        }`}
                      >
                        {pi.ratioLabel}
                      </span>
                    </td>
                  </tr>
                );
              })}

              {(() => {
                const pd = evaluateTrials(value.diapason.derecho);
                const pi = evaluateTrials(value.diapason.izquierdo);
                return (
                  <tr className="bg-slate-50/50">
                    <td className="border-r border-slate-100 px-3.5 py-2.5 font-extrabold text-slate-900">
                      Diapasón de 128 Hz
                    </td>
                    <td className="px-3.5 py-2 font-semibold text-slate-700">
                      Dorso del primer dedo
                    </td>
                    <td className="px-3.5 py-2 text-center font-extrabold tabular-nums">
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 ${
                          pd.status === 'conservada'
                            ? 'bg-emerald-100 text-emerald-900'
                            : pd.status === 'ausente'
                              ? 'bg-red-100 text-red-900'
                              : 'text-slate-400'
                        }`}
                      >
                        {pd.ratioLabel}
                      </span>
                    </td>
                    <td className="px-3.5 py-2 text-center font-extrabold tabular-nums">
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 ${
                          pi.status === 'conservada'
                            ? 'bg-emerald-100 text-emerald-900'
                            : pi.status === 'ausente'
                              ? 'bg-red-100 text-red-900'
                              : 'text-slate-400'
                        }`}
                      >
                        {pi.ratioLabel}
                      </span>
                    </td>
                  </tr>
                );
              })()}

              {/* Pulsos rows */}
              {(pulsos.pulso_pedio.derecho ||
                pulsos.pulso_pedio.izquierdo ||
                pulsos.pulso_tibial_posterior.derecho ||
                pulsos.pulso_tibial_posterior.izquierdo) && (
                <>
                  <tr>
                    <td
                      rowSpan={2}
                      className="border-r border-slate-100 px-3.5 py-2 align-middle font-extrabold text-slate-900"
                    >
                      Pulsos arteriales
                    </td>
                    <td className="px-3.5 py-2 font-semibold text-slate-700">Pulso pedio</td>
                    <td className="px-3.5 py-2 text-center font-bold text-slate-800">
                      {pulsePillLabel(pulsos.pulso_pedio.derecho)}
                    </td>
                    <td className="px-3.5 py-2 text-center font-bold text-slate-800">
                      {pulsePillLabel(pulsos.pulso_pedio.izquierdo)}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-2 font-semibold text-slate-700">Tibial posterior</td>
                    <td className="px-3.5 py-2 text-center font-bold text-slate-800">
                      {pulsePillLabel(pulsos.pulso_tibial_posterior.derecho)}
                    </td>
                    <td className="px-3.5 py-2 text-center font-bold text-slate-800">
                      {pulsePillLabel(pulsos.pulso_tibial_posterior.izquierdo)}
                    </td>
                  </tr>
                </>
              )}

              {value.temperatura_usada && (
                <tr>
                  <td className="border-r border-slate-100 px-3.5 py-2 font-extrabold text-slate-900">
                    Temperatura
                  </td>
                  <td className="px-3.5 py-2 font-semibold text-slate-700">Frío / Calor</td>
                  <td className="px-3.5 py-2 text-center font-bold text-slate-800">
                    {renderModalityLabel(value.temperatura.derecho)}
                  </td>
                  <td className="px-3.5 py-2 text-center font-bold text-slate-800">
                    {renderModalityLabel(value.temperatura.izquierdo)}
                  </td>
                </tr>
              )}

              {value.pinchazo_usado && (
                <tr>
                  <td className="border-r border-slate-100 px-3.5 py-2 font-extrabold text-slate-900">
                    Pinchazo
                  </td>
                  <td className="px-3.5 py-2 font-semibold text-slate-700">Punta aguda / roma</td>
                  <td className="px-3.5 py-2 text-center font-bold text-slate-800">
                    {renderModalityLabel(value.pinchazo.derecho)}
                  </td>
                  <td className="px-3.5 py-2 text-center font-bold text-slate-800">
                    {renderModalityLabel(value.pinchazo.izquierdo)}
                  </td>
                </tr>
              )}

              {value.ipswich_usado && (
                <tr>
                  <td className="border-r border-slate-100 px-3.5 py-2 font-extrabold text-slate-900">
                    Tacto de Ipswich
                  </td>
                  <td className="px-3.5 py-2 font-semibold text-slate-700">1er, 3er y 5to dedo</td>
                  <td className="px-3.5 py-2 text-center font-extrabold tabular-nums">
                    {value.ipswich.derecho_aciertos !== null
                      ? `${value.ipswich.derecho_aciertos}/3`
                      : '—'}
                  </td>
                  <td className="px-3.5 py-2 text-center font-extrabold tabular-nums">
                    {value.ipswich.izquierdo_aciertos !== null
                      ? `${value.ipswich.izquierdo_aciertos}/3`
                      : '—'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Manual Observations */}
        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <label className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
              Observaciones
            </label>
            {!readOnly && (
              <VoiceDictationButton
                onTranscript={(text) =>
                  update({
                    observaciones: value.observaciones
                      ? `${value.observaciones.trim()} ${text}`
                      : text,
                  })
                }
              />
            )}
          </div>
          {readOnly ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs leading-relaxed text-slate-800">
              {value.observaciones?.trim() || 'Sin observaciones.'}
            </div>
          ) : (
            <textarea
              rows={3}
              value={value.observaciones}
              onChange={(e) => update({ observaciones: e.target.value })}
              placeholder="Escribe tus observaciones clínicas..."
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-200"
            />
          )}
        </div>
      </section>
    </div>
  );
}
