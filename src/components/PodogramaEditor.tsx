import { RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type {
  PodogramaData,
  PodogramaFindingType,
  PodogramaFoot,
  PodogramaMarker,
  PodogramaView,
} from '../types';

export interface FindingToolMeta {
  type: PodogramaFindingType;
  label: string;
  shortLabel: string;
  color: string;
  badgeClass: string;
}

export const PODOLOGIA_FINDING_TOOLS: FindingToolMeta[] = [
  {
    type: 'onicocriptosis',
    label: 'Onicocriptosis (Uña encarnada)',
    shortLabel: 'Uña encarnada',
    color: '#dc2626',
    badgeClass: 'bg-red-100 text-red-900 border-red-300',
  },
  {
    type: 'onicomicosis',
    label: 'Onicomicosis (Hongos)',
    shortLabel: 'Onicomicosis',
    color: '#d97706',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
  },
  {
    type: 'hiperqueratosis',
    label: 'Hiperqueratosis / Heloma (Callo)',
    shortLabel: 'Callo / Heloma',
    color: '#ea580c',
    badgeClass: 'bg-orange-100 text-orange-900 border-orange-300',
  },
  {
    type: 'verruga',
    label: 'Verruga plantar',
    shortLabel: 'Verruga',
    color: '#7c3aed',
    badgeClass: 'bg-violet-100 text-violet-900 border-violet-300',
  },
  {
    type: 'ulcera',
    label: 'Úlcera / Lesión abierta',
    shortLabel: 'Úlcera / Lesión',
    color: '#be123c',
    badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
  },
  {
    type: 'fisura',
    label: 'Fisura / Grieta',
    shortLabel: 'Fisura',
    color: '#0d9488',
    badgeClass: 'bg-teal-100 text-teal-900 border-teal-300',
  },
  {
    type: 'inflamacion',
    label: 'Inflamación / Dolor',
    shortLabel: 'Inflamación',
    color: '#2563eb',
    badgeClass: 'bg-blue-100 text-blue-900 border-blue-300',
  },
  {
    type: 'otro',
    label: 'Otro hallazgo',
    shortLabel: 'Otro',
    color: '#475569',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
  },
];

export function getFindingMeta(type: PodogramaFindingType): FindingToolMeta {
  return PODOLOGIA_FINDING_TOOLS.find((t) => t.type === type) ?? PODOLOGIA_FINDING_TOOLS[7];
}

function inferZoneName(foot: PodogramaFoot, view: PodogramaView, xPct: number, yPct: number): string {
  // Determine whether the big toe (hallux) is on the right or left side of this diagram
  // Left dorsal: big toe is on the RIGHT (inner medial side); Left plantar: big toe is on the LEFT
  // Right dorsal: big toe is on the LEFT (inner medial side); Right plantar: big toe is on the RIGHT
  const halluxOnRight =
    (foot === 'izquierdo' && view === 'dorsal') || (foot === 'derecho' && view === 'plantar');
  const medialPct = halluxOnRight ? xPct : 100 - xPct;

  if (yPct <= 27) {
    if (medialPct >= 62) {
      return view === 'dorsal' ? '1er dedo / Uña (Hallux)' : 'Pulpejo 1er dedo';
    }
    if (medialPct >= 44) {
      return view === 'dorsal' ? '2do dedo / Uña' : '2do dedo plantar';
    }
    if (medialPct >= 30) {
      return view === 'dorsal' ? '3er dedo / Uña' : '3er dedo plantar';
    }
    if (medialPct >= 18) {
      return view === 'dorsal' ? '4to dedo / Uña' : '4to dedo plantar';
    }
    return view === 'dorsal' ? '5to dedo / Uña' : '5to dedo plantar';
  }

  if (yPct <= 48) {
    return view === 'dorsal' ? 'Antepié dorsal' : 'Metatarso / Antepié plantar';
  }

  if (yPct <= 73) {
    if (medialPct >= 55) {
      return view === 'dorsal' ? 'Empeine medial' : 'Arco plantar interno';
    }
    return view === 'dorsal' ? 'Empeine lateral' : 'Borde externo mediopié';
  }

  return view === 'dorsal' ? 'Tobillo / Retropié' : 'Talón / Calcáneo';
}

interface FootDiagramProps {
  foot: PodogramaFoot;
  view: PodogramaView;
  markers: PodogramaMarker[];
  allMarkers: PodogramaMarker[];
  readOnly?: boolean;
  onPlaceMarker?: (foot: PodogramaFoot, view: PodogramaView, xPct: number, yPct: number) => void;
  onRemoveMarker?: (markerId: string) => void;
}

function FootDiagram({
  foot,
  view,
  markers,
  allMarkers,
  readOnly,
  onPlaceMarker,
  onRemoveMarker,
}: FootDiagramProps) {
  const title = `${foot === 'izquierdo' ? 'Pie Izquierdo' : 'Pie Derecho'} — ${
    view === 'dorsal' ? 'Dorsal (Uñas)' : 'Plantar (Planta)'
  }`;

  // Base SVG silhouette has the big toe (hallux) on the RIGHT side (x ~ 66).
  // Mirror horizontally when hallux should appear on the LEFT.
  const halluxOnRight =
    (foot === 'izquierdo' && view === 'dorsal') || (foot === 'derecho' && view === 'plantar');

  function handleSvgClick(event: React.MouseEvent<SVGSVGElement>) {
    if (readOnly || !onPlaceMarker) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const xPct = Math.max(4, Math.min(96, ((event.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(4, Math.min(96, ((event.clientY - rect.top) / rect.height) * 100));
    onPlaceMarker(foot, view, Number(xPct.toFixed(1)), Number(yPct.toFixed(1)));
  }

  return (
    <div className="flex flex-col items-center rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
      <p className="mb-2 text-center text-xs font-bold uppercase tracking-wide text-slate-600">
        {title}
      </p>

      <div className="relative w-full max-w-[165px]">
        <svg
          viewBox="0 0 100 180"
          onClick={handleSvgClick}
          role="img"
          aria-label={title}
          className={`h-auto w-full select-none ${
            readOnly ? 'cursor-default' : 'cursor-crosshair'
          }`}
        >
          {/* Anatomical Foot Silhouette */}
          <g transform={halluxOnRight ? undefined : 'translate(100, 0) scale(-1, 1)'}>
            {/* Foot sole / body */}
            <path
              d="M 27 52
                 C 20 62, 18 82, 23 108
                 C 27 128, 28 148, 34 162
                 C 40 174, 62 174, 69 162
                 C 75 150, 74 132, 72 114
                 C 70 96, 76 80, 79 64
                 C 82 50, 76 42, 66 42
                 C 52 42, 36 44, 27 52 Z"
              fill={view === 'dorsal' ? '#fff7ed' : '#fef3c7'}
              stroke="#94a3b8"
              strokeWidth="2"
            />

            {/* Plantar arch & metatarsal subtle guide lines */}
            {view === 'plantar' && (
              <g stroke="#cbd5e1" strokeWidth="1.2" fill="none" strokeDasharray="3 2">
                <ellipse cx="52" cy="64" rx="22" ry="11" />
                <path d="M 68 82 C 56 92, 56 116, 68 128" />
                <ellipse cx="51" cy="148" rx="15" ry="14" />
              </g>
            )}

            {/* 5 Toes (1st big toe on right, 5th little toe on left) */}
            {/* 1st toe (Hallux) */}
            <ellipse cx="70" cy="24" rx="10.5" ry="15" fill="#fff7ed" stroke="#94a3b8" strokeWidth="2" />
            {/* 2nd toe */}
            <ellipse cx="52" cy="21" rx="6.8" ry="12.5" fill="#fff7ed" stroke="#94a3b8" strokeWidth="1.8" />
            {/* 3rd toe */}
            <ellipse cx="38" cy="25" rx="6" ry="11" fill="#fff7ed" stroke="#94a3b8" strokeWidth="1.8" />
            {/* 4th toe */}
            <ellipse cx="26" cy="32" rx="5.4" ry="9.5" fill="#fff7ed" stroke="#94a3b8" strokeWidth="1.8" />
            {/* 5th toe */}
            <ellipse cx="16.5" cy="42" rx="4.8" ry="8" fill="#fff7ed" stroke="#94a3b8" strokeWidth="1.8" />

            {/* Nails visible in Dorsal view */}
            {view === 'dorsal' && (
              <g fill="#f1f5f9" stroke="#64748b" strokeWidth="1.1">
                <rect x="63.5" y="13" width="13" height="11" rx="4" />
                <rect x="48" y="12" width="8" height="8" rx="3" />
                <rect x="34.5" y="17" width="7" height="7" rx="2.5" />
                <rect x="23" y="25" width="6" height="6" rx="2" />
                <rect x="14" y="36" width="5" height="5" rx="2" />
              </g>
            )}
          </g>

          {/* Placed Clinical Markers */}
          {markers.map((marker) => {
            const globalIndex = allMarkers.findIndex((m) => m.id === marker.id) + 1;
            const meta = getFindingMeta(marker.type);
            const cx = marker.x;
            const cy = (marker.y / 100) * 180;
            return (
              <g
                key={marker.id}
                onClick={(e) => {
                  if (!readOnly && onRemoveMarker) {
                    e.stopPropagation();
                    onRemoveMarker(marker.id);
                  }
                }}
                className={readOnly ? undefined : 'cursor-pointer'}
              >
                <title>
                  #{globalIndex} {meta.shortLabel} ({marker.zone})
                  {marker.note ? ` — ${marker.note}` : ''}
                  {readOnly ? '' : ' — Clic para quitar'}
                </title>
                <circle cx={cx} cy={cy} r="7.5" fill={meta.color} stroke="#ffffff" strokeWidth="2" />
                <text
                  x={cx}
                  y={cy + 2.8}
                  textAnchor="middle"
                  fontSize="7.5"
                  fontWeight="800"
                  fill="#ffffff"
                >
                  {globalIndex}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {!readOnly && (
        <p className="mt-1 text-[11px] font-medium text-slate-400">
          Toca sobre el pie para marcar
        </p>
      )}
    </div>
  );
}

interface PodogramaEditorProps {
  value: PodogramaData;
  onChange?: (next: PodogramaData) => void;
  readOnly?: boolean;
}

export function PodogramaEditor({ value, onChange, readOnly = false }: PodogramaEditorProps) {
  const [selectedTool, setSelectedTool] = useState<PodogramaFindingType>('onicocriptosis');

  function handlePlaceMarker(foot: PodogramaFoot, view: PodogramaView, xPct: number, yPct: number) {
    if (!onChange) {
      return;
    }
    const newMarker: PodogramaMarker = {
      id: `mk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      foot,
      view,
      x: xPct,
      y: yPct,
      type: selectedTool,
      zone: inferZoneName(foot, view, xPct, yPct),
    };
    onChange({
      ...value,
      markers: [...value.markers, newMarker],
    });
  }

  function handleRemoveMarker(markerId: string) {
    if (!onChange) {
      return;
    }
    onChange({
      ...value,
      markers: value.markers.filter((m) => m.id !== markerId),
    });
  }

  function handleUpdateMarkerNote(markerId: string, note: string) {
    if (!onChange) {
      return;
    }
    onChange({
      ...value,
      markers: value.markers.map((m) => (m.id === markerId ? { ...m, note } : m)),
    });
  }

  function handleClearAll() {
    if (!onChange) {
      return;
    }
    onChange({ ...value, markers: [] });
  }

  const diagrams: { foot: PodogramaFoot; view: PodogramaView }[] = [
    { foot: 'izquierdo', view: 'dorsal' },
    { foot: 'derecho', view: 'dorsal' },
    { foot: 'izquierdo', view: 'plantar' },
    { foot: 'derecho', view: 'plantar' },
  ];

  return (
    <div className="space-y-4">
      {!readOnly && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
              1. Selecciona el hallazgo y toca la zona del pie
            </p>
            {value.markers.length > 0 && (
              <button
                type="button"
                onClick={handleClearAll}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Limpiar marcas ({value.markers.length})</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {PODOLOGIA_FINDING_TOOLS.map((tool) => {
              const active = selectedTool === tool.type;
              return (
                <button
                  key={tool.type}
                  type="button"
                  onClick={() => setSelectedTool(tool.type)}
                  className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                    active
                      ? 'border-slate-900 bg-slate-900 text-white shadow-sm'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span
                    className="h-3 w-3 shrink-0 rounded-full border border-white/60"
                    style={{ backgroundColor: tool.color }}
                  />
                  <span>{tool.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 4 Foot Diagrams */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {diagrams.map(({ foot, view }) => (
          <FootDiagram
            key={`${foot}-${view}`}
            foot={foot}
            view={view}
            markers={value.markers.filter((m) => m.foot === foot && m.view === view)}
            allMarkers={value.markers}
            readOnly={readOnly}
            onPlaceMarker={handlePlaceMarker}
            onRemoveMarker={handleRemoveMarker}
          />
        ))}
      </div>

      {/* Marker Legend & Notes List */}
      {value.markers.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3.5">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Hallazgos marcados ({value.markers.length})
          </p>
          <div className="space-y-2">
            {value.markers.map((marker, idx) => {
              const meta = getFindingMeta(marker.type);
              return (
                <div
                  key={marker.id}
                  className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2"
                >
                  <span
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-extrabold text-white"
                    style={{ backgroundColor: meta.color }}
                  >
                    {idx + 1}
                  </span>
                  <span className={`rounded-lg border px-2 py-0.5 text-xs font-bold ${meta.badgeClass}`}>
                    {meta.shortLabel}
                  </span>
                  <span className="text-xs font-semibold text-slate-700">
                    Pie {marker.foot} ({marker.view}) — {marker.zone}
                  </span>

                  {readOnly ? (
                    marker.note ? (
                      <span className="text-xs text-slate-600">• {marker.note}</span>
                    ) : null
                  ) : (
                    <div className="ml-auto flex flex-1 items-center gap-2 sm:max-w-xs">
                      <input
                        type="text"
                        value={marker.note ?? ''}
                        onChange={(e) => handleUpdateMarkerNote(marker.id, e.target.value)}
                        placeholder="Nota breve (ej. borde tibial)"
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-800 focus:border-emerald-600 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => handleRemoveMarker(marker.id)}
                        title="Quitar marca"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-red-200 bg-white text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!readOnly && onChange && (
        <div>
          <label className="mb-1 block text-xs font-bold text-slate-600">
            Observaciones generales del podograma
          </label>
          <input
            type="text"
            value={value.observaciones ?? ''}
            onChange={(e) => onChange({ ...value, observaciones: e.target.value })}
            placeholder="Ej. Piel reseca en talones, pulso pedio presente, sensibilidad conservada..."
            className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
          />
        </div>
      )}

      {readOnly && value.observaciones && (
        <p className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs font-medium text-slate-700">
          <span className="font-bold text-slate-900">Observaciones del podograma:</span>{' '}
          {value.observaciones}
        </p>
      )}
    </div>
  );
}
