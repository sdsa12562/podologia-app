import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Pin,
  RotateCcw,
  Thermometer,
  Trash2,
  Waves,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type {
  DiapasonPinpointMarker,
  FactorDeRiesgoData,
  MonofilamentSiteKey,
  RiskModalityStatus,
  RiskSiteTrials,
  RiskTrialOutcome,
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

// Primary Diapasón 128 Hz pinpoint (Dorso de la falange distal del primer dedo)
const DIAPASON_PRIMARY_COORDS = {
  derecho: { x: 35, y: 23 },
  izquierdo: { x: 65, y: 23 },
};

export function createEmptyTrials(): RiskSiteTrials {
  return { ensayo1: null, ensayo2: null, ensayo3: null };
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
          alteredSites.push(`Tacto de Ipswich ${foot === 'derecho' ? 'PD' : 'PI'} (${val}/3)`);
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
        if (st !== 'conservada') {
          alteredSites.push(`Temperatura ${foot === 'derecho' ? 'PD' : 'PI'}: ${st}`);
        }
      }
    }
  }

  if (data.pinchazo_usado) {
    for (const foot of ['derecho', 'izquierdo'] as const) {
      const st = data.pinchazo[foot];
      if (st) {
        evaluatedCount++;
        if (st !== 'conservada') {
          alteredSites.push(`Pinchazo ${foot === 'derecho' ? 'PD' : 'PI'}: ${st}`);
        }
      }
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
  const ring = selected ? 'ring-4 ring-amber-400 scale-110 z-20' : 'z-10 hover:scale-105';
  if (status === 'conservada') {
    return `bg-emerald-600 text-white border-white shadow-md ${ring}`;
  }
  if (status === 'ausente') {
    return `bg-red-600 text-white border-white shadow-md ${ring}`;
  }
  return `bg-teal-500 text-white border-white shadow-md ${ring}`;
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
            title="Toca para alternar: Pendiente → Acierto (✓) → Error (✕)"
            className={`inline-flex min-h-[34px] min-w-[74px] items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-extrabold transition disabled:cursor-default ${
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
          title="Marcar 3/3 aciertos rápidamente"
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

  const overall = computeOverallProtectiveSensitivity(value);

  function update(patch: Partial<FactorDeRiesgoData>) {
    if (!onChange || readOnly) return;
    onChange({ ...value, ...patch });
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

  return (
    <div className="space-y-6">
      {/* Clinical Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-teal-200 bg-teal-50/70 px-4 py-3.5">
        <div className="flex items-start gap-2.5">
          <Activity className="mt-0.5 h-5 w-5 shrink-0 text-teal-700" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-extrabold text-slate-900">
                Evaluación de Factor de Riesgo — Sensibilidad Protectora
              </h3>
              {dueBadge && (
                <span className="rounded-full bg-teal-700 px-2.5 py-0.5 text-[10px] font-extrabold text-white">
                  {dueBadge}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              Protocolo IWGDF / Schaper et al., 2024 &amp; ADA 2026 · Se realiza en primera visita y
              cada 6 meses (2 veces al año).
            </p>
          </div>
        </div>
        {!readOnly && (
          <button
            type="button"
            onClick={() => onChange?.(createEmptyFactorDeRiesgo())}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-600 hover:bg-slate-100"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Limpiar prueba</span>
          </button>
        )}
      </div>

      {/* ===================================================================== */}
      {/* SECTION 1: PHOTO 1 & PHOTO 2 — MONOFILAMENTO DE 10 g (TRES SITIOS)    */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-teal-700">
              Prueba 1 · «Tres sitios por pie» (Plantar)
            </p>
            <h4 className="text-base font-extrabold text-slate-900">
              Monofilamento de 10 g — ¿Lo sintió? ¿Dónde?
            </h4>
            <p className="mt-0.5 text-xs text-slate-500">
              Por sitio, alterne al azar <strong>dos contactos reales y un ensayo simulado sin
              contacto</strong>. Anote acierto o error por sitio y por pie.
            </p>
          </div>
          <span className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] font-bold text-amber-950">
            Evite callos, cicatrices, úlceras y zonas de necrosis.
          </span>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Interactive Dual Plantar Feet Graphic (Derecho left, Izquierdo right — matching Photo 1) */}
          <div className="space-y-3 xl:col-span-5">
            <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
              {(['derecho', 'izquierdo'] as const).map((foot) => {
                const footTitle = foot === 'derecho' ? 'Derecho' : 'Izquierdo';
                const imgSrc =
                  foot === 'derecho' ? './assets/feet/pd-plantar.jpg' : './assets/feet/pi-plantar.jpg';

                return (
                  <div key={foot} className="flex flex-col items-center">
                    <div
                      className="relative w-full max-w-[185px] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-inner select-none"
                      style={{ aspectRatio: '3 / 4' }}
                    >
                      <img
                        src={imgSrc}
                        alt={`Pie ${footTitle} Plantar`}
                        draggable={false}
                        className="pointer-events-none h-full w-full object-cover"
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
                            onClick={() => setSelectedMono({ foot, site: site.key })}
                            style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                            title={`Pie ${footTitle} · ${site.code} ${site.label} (${res.ratioLabel})`}
                            className={`keep-circle absolute flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border-2 text-xs font-extrabold transition ${statusPinClasses(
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
                          </button>
                        );
                      })}
                    </div>
                    <span className="mt-2 text-xs font-extrabold text-slate-800">{footTitle}</span>
                  </div>
                );
              })}
            </div>

            {/* Site Legend matching Photo 1 */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
              <div className="space-y-1">
                {MONOFILAMENT_SITES.map((site) => (
                  <div key={site.key} className="flex items-center gap-2">
                    <span className="keep-circle inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-600 text-[10px] font-extrabold text-white">
                      {site.num}
                    </span>
                    <span className="font-bold text-slate-800">
                      {site.code} · {site.label}
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-2 text-[10px] font-bold">
                <span className="inline-flex items-center gap-1 text-teal-700">
                  <span className="keep-circle h-2.5 w-2.5 rounded-full bg-teal-500" /> Pendiente
                </span>
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <span className="keep-circle h-2.5 w-2.5 rounded-full bg-emerald-600" /> 2–3/3 Conservada
                </span>
                <span className="inline-flex items-center gap-1 text-red-700">
                  <span className="keep-circle h-2.5 w-2.5 rounded-full bg-red-600" /> 0–1/3 Ausente
                </span>
              </div>
            </div>
          </div>

          {/* Photo 2: Ensayos 1, 2, 3 Matrix for Derecho & Izquierdo */}
          <div className="space-y-3 xl:col-span-7">
            {(['derecho', 'izquierdo'] as const).map((foot) => (
              <div
                key={foot}
                className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5"
              >
                <p className="mb-2.5 text-xs font-extrabold uppercase tracking-wider text-slate-700">
                  Pie {foot === 'derecho' ? 'Derecho (PD)' : 'Izquierdo (PI)'} — Ensayo 1 · Ensayo 2 · Ensayo 3
                </p>
                <div className="space-y-2">
                  {MONOFILAMENT_SITES.map((site) => {
                    const trials = value.monofilamento[foot][site.key];
                    const res = evaluateTrials(trials);
                    const isSelected =
                      selectedMono.foot === foot && selectedMono.site === site.key;
                    return (
                      <div
                        key={site.key}
                        onClick={() => setSelectedMono({ foot, site: site.key })}
                        className={`rounded-xl border bg-white px-3 py-2.5 transition ${
                          isSelected
                            ? 'border-teal-500 ring-2 ring-teal-200'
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
                              ? 'Sensibilidad protectora conservada'
                              : res.status === 'ausente'
                                ? 'Sensibilidad protectora ausente'
                                : 'Sin evaluar'}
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

            {/* Interpretation Key matching Photo 2 */}
            <div className="rounded-xl border border-teal-200 bg-teal-50/70 px-3.5 py-2.5 text-xs text-teal-950">
              <p>
                <strong className="text-emerald-800">2 o 3 aciertos →</strong> Sensibilidad
                protectora conservada en ese sitio.
              </p>
              <p className="mt-0.5">
                <strong className="text-red-700">0 o 1 acierto →</strong> Sensibilidad protectora
                ausente en ese sitio.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ===================================================================== */}
      {/* SECTION 2: PHOTO 3 — DIAPASÓN DE 128 Hz + DORSAL PINPOINT FEET        */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-700">
              Prueba 2 · Sensibilidad vibratoria (Dorsal con círculos de ubicación)
            </p>
            <h4 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
              <Waves className="h-4 w-4 text-indigo-600" />
              Diapasón de 128 Hz
            </h4>
            <p className="mt-0.5 text-xs text-slate-500">
              <strong>01</strong> Demuestre la vibración en la muñeca · <strong>02</strong> Apoye la
              base perpendicular sobre el <strong>dorso de la falange distal del primer dedo</strong>{' '}
              con presión constante · <strong>03</strong> Alterne al azar dos ensayos con vibración y
              uno sin ella.
            </p>
          </div>
          {!readOnly && (
            <span className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-[11px] font-bold text-indigo-900">
              <Pin className="h-3.5 w-3.5" />
              Toca el círculo del 1er dedo o haz clic en otro punto del pie para marcar más sitios
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Interactive Dual Dorsal Feet Graphic with Pinpoint Circles */}
          <div className="space-y-2.5 xl:col-span-5">
            <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
              {(['derecho', 'izquierdo'] as const).map((foot) => {
                const footTitle = foot === 'derecho' ? 'Derecho (Dorsal)' : 'Izquierdo (Dorsal)';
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
                      className={`relative w-full max-w-[185px] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-inner select-none ${
                        readOnly ? 'cursor-default' : 'cursor-crosshair'
                      }`}
                      style={{ aspectRatio: '3 / 4' }}
                    >
                      <img
                        src={imgSrc}
                        alt={`Pie ${footTitle}`}
                        draggable={false}
                        className="pointer-events-none h-full w-full object-cover"
                      />

                      {/* Primary pinpoint circle on Dorso falange distal 1er dedo */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedDiapasonId(primaryId);
                        }}
                        style={{ left: `${primaryPos.x}%`, top: `${primaryPos.y}%` }}
                        title={`Diapasón 128 Hz · Pie ${foot} · Dorso 1er dedo (${primaryRes.ratioLabel})`}
                        className={`keep-circle absolute flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border-2 text-[10px] font-extrabold transition ${statusPinClasses(
                          primaryRes.status,
                          selectedDiapasonId === primaryId
                        )}`}
                      >
                        <span className="leading-none">1</span>
                        {primaryRes.completados > 0 && (
                          <span className="text-[8px] leading-none">{primaryRes.aciertos}/3</span>
                        )}
                      </button>

                      {/* Additional custom pinpoint circles placed by Dinorah */}
                      {extras.map((m, idx) => {
                        const res = evaluateTrials(m.trials);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDiapasonId(m.id);
                            }}
                            style={{ left: `${m.x}%`, top: `${m.y}%` }}
                            title={`${m.zona} (${res.ratioLabel})`}
                            className={`keep-circle absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border-2 text-[10px] font-extrabold transition ${statusPinClasses(
                              res.status,
                              selectedDiapasonId === m.id
                            )}`}
                          >
                            <span className="leading-none">{idx + 2}</span>
                          </button>
                        );
                      })}
                    </div>
                    <span className="mt-2 text-xs font-extrabold text-slate-800">{footTitle}</span>
                  </div>
                );
              })}
            </div>
            <p className="text-center text-[11px] font-semibold text-slate-500">
              Al menos <strong>2 de 3 aciertos</strong> indican percepción vibratoria conservada en
              ese sitio.
            </p>
          </div>

          {/* Diapasón 128 Hz Trials Panel */}
          <div className="space-y-3 xl:col-span-7">
            {(['derecho', 'izquierdo'] as const).map((foot) => {
              const primaryId = `primary-${foot}`;
              const res = evaluateTrials(value.diapason[foot]);
              const isSelected = selectedDiapasonId === primaryId;
              return (
                <div
                  key={foot}
                  onClick={() => setSelectedDiapasonId(primaryId)}
                  className={`rounded-2xl border bg-slate-50/70 p-3.5 transition ${
                    isSelected
                      ? 'border-indigo-500 ring-2 ring-indigo-200'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-slate-900">
                      Pie {foot === 'derecho' ? 'Derecho (PD)' : 'Izquierdo (PI)'} · Dorso del primer
                      dedo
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
                        ? 'Percepción vibratoria conservada'
                        : res.status === 'ausente'
                          ? 'Percepción vibratoria ausente'
                          : 'Sin evaluar'}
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

            {/* Additional custom dorsal pinpoint circles */}
            {value.diapason.extra_markers.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-3.5">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-800">
                  Puntos adicionales marcados en los pies ({value.diapason.extra_markers.length})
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
                          title="Quitar punto"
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
      {/* SECTION 3: PHOTO 4 — PRUEBAS COMPLEMENTARIAS (ADA 2026)               */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3">
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-teal-700">
            Prueba 3 · Modalidades complementarias (ADA, 2026)
          </p>
          <h4 className="text-base font-extrabold text-slate-900">
            ¿Qué otra modalidad aporta información?
          </h4>
          <p className="text-xs text-slate-500">
            Complemente el monofilamento de 10 g con al menos una prueba (Vibración con Diapasón de
            128 Hz arriba, Temperatura y/o Pinchazo).
          </p>
        </div>

        <div className="space-y-2.5">
          {/* Temperatura */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-2.5">
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={value.temperatura_usada}
                  onChange={(e) => update({ temperatura_usada: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 accent-teal-700"
                />
                <Thermometer className="h-4 w-4 text-sky-600" />
                <div>
                  <span className="text-xs font-extrabold text-slate-900">
                    Temperatura (Frío o calor)
                  </span>
                  <span className="ml-2 text-[11px] text-slate-500">
                    Pregunta: «¿Lo siente frío o caliente?»
                  </span>
                </div>
              </label>
            </div>
            {value.temperatura_usada && (
              <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-200 pt-3 sm:grid-cols-2">
                {(['derecho', 'izquierdo'] as const).map((foot) => (
                  <div key={foot}>
                    <p className="mb-1.5 text-[11px] font-bold text-slate-600">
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
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <label className="flex cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={value.pinchazo_usado}
                onChange={(e) => update({ pinchazo_usado: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 accent-teal-700"
              />
              <Pin className="h-4 w-4 text-violet-600" />
              <div>
                <span className="text-xs font-extrabold text-slate-900">
                  Pinchazo (Punta aguda o roma)
                </span>
                <span className="ml-2 text-[11px] text-slate-500">
                  Pregunta: «¿Punta aguda o roma?»
                </span>
              </div>
            </label>
            {value.pinchazo_usado && (
              <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-200 pt-3 sm:grid-cols-2">
                {(['derecho', 'izquierdo'] as const).map((foot) => (
                  <div key={foot}>
                    <p className="mb-1.5 text-[11px] font-bold text-slate-600">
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

          {/* Optional Tacto de Ipswich */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <label className="flex cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={value.ipswich_usado}
                onChange={(e) => update({ ipswich_usado: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 accent-teal-700"
              />
              <div>
                <span className="text-xs font-extrabold text-slate-900">
                  Tacto de Ipswich (alternativa si no hay monofilamento)
                </span>
                <span className="ml-2 text-[11px] text-slate-500">
                  Toque ligero en 1er, 3er y 5to dedo por pie (aciertos de 3)
                </span>
              </div>
            </label>
            {value.ipswich_usado && (
              <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-200 pt-3 sm:grid-cols-2">
                {(['derecho', 'izquierdo'] as const).map((foot) => {
                  const key = foot === 'derecho' ? 'derecho_aciertos' : 'izquierdo_aciertos';
                  const curr = value.ipswich[key];
                  return (
                    <div key={foot}>
                      <p className="mb-1.5 text-[11px] font-bold text-slate-600">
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
      {/* SECTION 4: PHOTO 5 — RESUMEN COMPARATIVO + OBSERVACIÓN MANUAL         */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-teal-700">
              Resumen comparativo · Respuestas correctas de 3 intentos
            </p>
            <h4 className="text-base font-extrabold text-slate-900">
              ¿Conserva la sensibilidad protectora?
            </h4>
          </div>

          {overall.conservada === true && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-extrabold text-emerald-900">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Sensibilidad protectora conservada
            </span>
          )}
          {overall.conservada === false && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-extrabold text-red-900">
              <AlertTriangle className="h-4 w-4 text-red-600" />
              Pérdida de sensibilidad protectora ({overall.alteredSites.length} sitio(s) alterado(s))
            </span>
          )}
        </div>

        {/* Comparison Table matching Photo 5 */}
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

              {/* Diapasón 128 Hz row */}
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

              {/* Extra Diapasón markers if placed */}
              {value.diapason.extra_markers.map((m) => {
                const res = evaluateTrials(m.trials);
                return (
                  <tr key={m.id}>
                    <td className="border-r border-slate-100 px-3.5 py-2 font-bold text-slate-700">
                      Diapasón (adicional)
                    </td>
                    <td className="px-3.5 py-2 font-semibold text-slate-700">{m.zona}</td>
                    <td className="px-3.5 py-2 text-center font-extrabold tabular-nums">
                      {m.foot === 'derecho' ? (
                        <span
                          className={`inline-block rounded-md px-2 py-0.5 ${
                            res.status === 'conservada'
                              ? 'bg-emerald-100 text-emerald-900'
                              : res.status === 'ausente'
                                ? 'bg-red-100 text-red-900'
                                : 'text-slate-400'
                          }`}
                        >
                          {res.ratioLabel}
                        </span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-3.5 py-2 text-center font-extrabold tabular-nums">
                      {m.foot === 'izquierdo' ? (
                        <span
                          className={`inline-block rounded-md px-2 py-0.5 ${
                            res.status === 'conservada'
                              ? 'bg-emerald-100 text-emerald-900'
                              : res.status === 'ausente'
                                ? 'bg-red-100 text-red-900'
                                : 'text-slate-400'
                          }`}
                        >
                          {res.ratioLabel}
                        </span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}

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

        {/* Manual Observation / Clinical Justification (100% Manual as requested) */}
        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <label className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
              Observaciones y conclusión clínica (captura manual)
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
              {value.observaciones?.trim() || 'Sin observaciones manuales registradas.'}
            </div>
          ) : (
            <textarea
              rows={3}
              value={value.observaciones}
              onChange={(e) => update({ observaciones: e.target.value })}
              placeholder="Escribe manualmente tu interpretación clínica, comparación entre pruebas y recomendaciones preventivas para este paciente..."
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-200"
            />
          )}
        </div>
      </section>
    </div>
  );
}
