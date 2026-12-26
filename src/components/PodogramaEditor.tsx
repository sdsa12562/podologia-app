import { Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiClient } from '../api/client';
import type {
  CustomPodogramaFinding,
  PodogramaData,
  PodogramaFindingType,
  PodogramaFoot,
  PodogramaMarker,
  PodogramaView,
} from '../types';
import { toast } from './ToastProvider';
import { VoiceDictationButton } from './VoiceDictationButton';

export interface FindingToolMeta {
  type: PodogramaFindingType;
  label: string;
  shortLabel: string;
  color: string;
  badgeClass: string;
  isCustom?: boolean;
}

export const PODOLOGIA_FINDING_TOOLS: FindingToolMeta[] = [
  {
    type: 'hiperqueratosis',
    label: 'Hiperkeratosis',
    shortLabel: 'Hiperkeratosis',
    color: '#d97706',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
  },
  {
    type: 'heloma',
    label: 'Heloma',
    shortLabel: 'Heloma',
    color: '#f59e0b',
    badgeClass: 'bg-amber-100 text-amber-950 border-amber-400',
  },
  {
    type: 'heloma_clavo',
    label: 'Heloma / Clavo',
    shortLabel: 'Heloma / Clavo',
    color: '#b45309',
    badgeClass: 'bg-amber-200 text-amber-950 border-amber-500',
  },
  {
    type: 'verruga',
    label: 'Verruga plantar',
    shortLabel: 'Verruga plantar',
    color: '#7c3aed',
    badgeClass: 'bg-violet-100 text-violet-900 border-violet-300',
  },
  {
    type: 'xerosis',
    label: 'Xerosis',
    shortLabel: 'Xerosis',
    color: '#0891b2',
    badgeClass: 'bg-cyan-100 text-cyan-900 border-cyan-300',
  },
  {
    type: 'creatoderma',
    label: 'Keratodermia',
    shortLabel: 'Keratodermia',
    color: '#92400e',
    badgeClass: 'bg-orange-100 text-orange-950 border-orange-300',
  },
  {
    type: 'pie_de_atleta',
    label: 'Pie de Atleta',
    shortLabel: 'Pie de Atleta',
    color: '#16a34a',
    badgeClass: 'bg-green-100 text-green-900 border-green-300',
  },
  {
    type: 'ampolla',
    label: 'Ampolla',
    shortLabel: 'Ampolla',
    color: '#0284c7',
    badgeClass: 'bg-sky-100 text-sky-900 border-sky-300',
  },
  {
    type: 'ulcera',
    label: 'Úlcera / Herida',
    shortLabel: 'Úlcera / herida',
    color: '#be123c',
    badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
  },
  {
    type: 'dolor',
    label: 'Dolor localizado',
    shortLabel: 'Dolor',
    color: '#dc2626',
    badgeClass: 'bg-red-100 text-red-900 border-red-300',
  },
  {
    type: 'onicocriptosis',
    label: 'Onicocriptosis (Uña encarnada)',
    shortLabel: 'Uña encarnada',
    color: '#e11d48',
    badgeClass: 'bg-red-100 text-red-900 border-red-300',
  },
  {
    type: 'onicomicosis',
    label: 'Onicomicosis (Hongos)',
    shortLabel: 'Onicomicosis',
    color: '#ca8a04',
    badgeClass: 'bg-yellow-100 text-yellow-900 border-yellow-300',
  },
  {
    type: 'onicogrifosis',
    label: 'Onicogrifosis (Uña engrosada)',
    shortLabel: 'Onicogrifosis',
    color: '#a16207',
    badgeClass: 'bg-amber-100 text-amber-950 border-amber-400',
  },
  {
    type: 'onicolisis',
    label: 'Onicolisis',
    shortLabel: 'Onicolisis',
    color: '#9333ea',
    badgeClass: 'bg-purple-100 text-purple-900 border-purple-300',
  },
  {
    type: 'hematoma_subungueal',
    label: 'Hematoma subungueal',
    shortLabel: 'Hematoma subungueal',
    color: '#881337',
    badgeClass: 'bg-rose-100 text-rose-950 border-rose-400',
  },
  {
    type: 'hallux_valgus',
    label: 'Hallux Valgus (Juanete)',
    shortLabel: 'Hallux Valgus',
    color: '#ea580c',
    badgeClass: 'bg-orange-100 text-orange-900 border-orange-300',
  },
  {
    type: 'dedos_garra',
    label: 'Dedos en garra',
    shortLabel: 'Dedos en garra',
    color: '#4f46e5',
    badgeClass: 'bg-indigo-100 text-indigo-900 border-indigo-300',
  },
  {
    type: 'dedos_martillo',
    label: 'Dedos en martillo',
    shortLabel: 'Dedos en martillo',
    color: '#6366f1',
    badgeClass: 'bg-indigo-100 text-indigo-950 border-indigo-400',
  },
  {
    type: 'melanoma',
    label: 'Melanoma',
    shortLabel: 'Melanoma',
    color: '#18181b',
    badgeClass: 'bg-zinc-200 text-zinc-950 border-zinc-400',
  },
  {
    type: 'melanoniquia',
    label: 'Melanoniquia',
    shortLabel: 'Melanoniquia',
    color: '#581c87',
    badgeClass: 'bg-purple-200 text-purple-950 border-purple-400',
  },
  {
    type: 'lunar_plantar',
    label: 'Lunar plantar',
    shortLabel: 'Lunar plantar',
    color: '#78350f',
    badgeClass: 'bg-amber-200 text-amber-950 border-amber-500',
  },
  {
    type: 'espolon',
    label: 'Espolón',
    shortLabel: 'Espolón',
    color: '#0369a1',
    badgeClass: 'bg-sky-200 text-sky-950 border-sky-400',
  },
];

const LEGACY_FINDING_META: Record<string, FindingToolMeta> = {
  fisura: {
    type: 'fisura',
    label: 'Fisura / Grieta',
    shortLabel: 'Fisura',
    color: '#0d9488',
    badgeClass: 'bg-teal-100 text-teal-900 border-teal-300',
  },
  inflamacion: {
    type: 'inflamacion',
    label: 'Inflamación',
    shortLabel: 'Inflamación',
    color: '#2563eb',
    badgeClass: 'bg-blue-100 text-blue-900 border-blue-300',
  },
  otro: {
    type: 'otro',
    label: 'Hallazgo clínico',
    shortLabel: 'Hallazgo',
    color: '#475569',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
  },
};

const NEW_FINDING_SWATCHES = [
  '#0f766e',
  '#be185d',
  '#7c3aed',
  '#dc2626',
  '#ea580c',
  '#d97706',
  '#16a34a',
  '#0284c7',
  '#4f46e5',
  '#334155',
  '#0f172a',
];

// Shared runtime cache for custom & hidden hallazgos across all PodogramaEditor instances
let cachedCustomFindings: CustomPodogramaFinding[] = [];
let cachedHiddenFindings: string[] = [];
let hasFetchedFindingsConfig = false;
const findingsListeners = new Set<() => void>();

function notifyFindingsListeners() {
  for (const fn of findingsListeners) {
    fn();
  }
}

async function ensureFindingsConfigLoaded() {
  if (hasFetchedFindingsConfig) return;
  hasFetchedFindingsConfig = true;
  try {
    const cfg = await apiClient.getPodogramaFindingsConfig();
    cachedCustomFindings = cfg.custom_findings ?? [];
    cachedHiddenFindings = cfg.hidden_findings ?? [];
    notifyFindingsListeners();
  } catch {
    hasFetchedFindingsConfig = false;
  }
}

function customFindingToMeta(f: CustomPodogramaFinding): FindingToolMeta {
  return {
    type: f.type,
    label: f.label,
    shortLabel: f.label,
    color: f.color,
    badgeClass: 'bg-slate-100 text-slate-900 border-slate-300',
    isCustom: true,
  };
}

export function getFindingMeta(type: PodogramaFindingType): FindingToolMeta {
  const builtIn = PODOLOGIA_FINDING_TOOLS.find((t) => t.type === type);
  if (builtIn) return builtIn;
  const custom = cachedCustomFindings.find((c) => c.type === type);
  if (custom) return customFindingToMeta(custom);
  return LEGACY_FINDING_META[String(type)] ?? LEGACY_FINDING_META.otro;
}

export function getFootImageSrc(foot: PodogramaFoot, view: PodogramaView): string {
  const prefix = foot === 'derecho' ? 'pd' : 'pi';
  return `./assets/feet/${prefix}-${view}.jpg`;
}

export function inferFootZoneName(
  foot: PodogramaFoot,
  view: PodogramaView,
  xPct: number,
  yPct: number
): string {
  // PD dorsal: big toe is on LEFT; PI dorsal: big toe is on RIGHT
  // PD plantar: big toe is on RIGHT; PI plantar: big toe is on LEFT
  const halluxOnRight =
    (foot === 'izquierdo' && view === 'dorsal') || (foot === 'derecho' && view === 'plantar');
  const medialPct = halluxOnRight ? xPct : 100 - xPct;

  if (yPct <= 30) {
    if (medialPct >= 62) {
      return view === 'dorsal' ? '1er dedo / Uña (Hallux)' : 'Pulpejo 1er dedo';
    }
    if (medialPct >= 46) {
      return view === 'dorsal' ? '2do dedo / Uña' : '2do dedo plantar';
    }
    if (medialPct >= 34) {
      return view === 'dorsal' ? '3er dedo / Uña' : '3er dedo plantar';
    }
    if (medialPct >= 23) {
      return view === 'dorsal' ? '4to dedo / Uña' : '4to dedo plantar';
    }
    return view === 'dorsal' ? '5to dedo / Uña' : '5to dedo plantar';
  }

  if (yPct <= 52) {
    return view === 'dorsal' ? 'Antepié dorsal' : 'Metatarso / Antepié plantar';
  }

  if (yPct <= 76) {
    if (medialPct >= 54) {
      return view === 'dorsal' ? 'Empeine medial' : 'Arco plantar interno';
    }
    return view === 'dorsal' ? 'Empeine lateral' : 'Borde externo mediopié';
  }

  return view === 'dorsal' ? 'Tobillo / Retropié' : 'Talón / Calcáneo';
}

interface FootCanvasCardProps {
  foot: PodogramaFoot;
  view: PodogramaView;
  markers: PodogramaMarker[];
  allMarkers: PodogramaMarker[];
  selectedMarkerId?: string | null;
  readOnly?: boolean;
  large?: boolean;
  onPlaceMarker?: (foot: PodogramaFoot, view: PodogramaView, xPct: number, yPct: number) => void;
  onRemoveMarker?: (markerId: string) => void;
  onSelectMarker?: (markerId: string) => void;
}

export function FootCanvasCard({
  foot,
  view,
  markers,
  allMarkers,
  selectedMarkerId,
  readOnly = false,
  large = false,
  onPlaceMarker,
  onRemoveMarker,
  onSelectMarker,
}: FootCanvasCardProps) {
  const heading = `${foot === 'derecho' ? 'PIE DERECHO' : 'PIE IZQUIERDO'} · ${
    view === 'dorsal' ? 'DORSAL' : 'PLANTAR'
  }`;

  function handleClick(event: React.MouseEvent<HTMLDivElement>) {
    if (readOnly || !onPlaceMarker) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = Math.max(3, Math.min(97, ((event.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(3, Math.min(97, ((event.clientY - rect.top) / rect.height) * 100));
    onPlaceMarker(foot, view, Number(xPct.toFixed(1)), Number(yPct.toFixed(1)));
  }

  return (
    <div className="flex flex-col items-center rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
      <p className="mb-2 text-center text-[11px] font-extrabold tracking-wider text-slate-500">
        {heading}
      </p>

      <div
        onClick={handleClick}
        className={`relative w-full overflow-visible rounded-2xl border border-slate-100 bg-white select-none ${
          large ? 'max-w-[360px]' : 'max-w-[190px]'
        } ${readOnly ? 'cursor-default' : 'cursor-crosshair'}`}
        style={{ aspectRatio: '3 / 4' }}
      >
        <img
          src={getFootImageSrc(foot, view)}
          alt={heading}
          draggable={false}
          className="pointer-events-none h-full w-full rounded-2xl object-cover"
        />

        {markers.map((marker) => {
          const globalIndex = allMarkers.findIndex((m) => m.id === marker.id) + 1;
          const meta = getFindingMeta(marker.type);
          const isSelected = selectedMarkerId === marker.id;
          return (
            <button
              key={marker.id}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (!readOnly && onRemoveMarker) {
                  onRemoveMarker(marker.id);
                } else if (onSelectMarker) {
                  onSelectMarker(marker.id);
                }
              }}
              style={{
                left: `${marker.x}%`,
                top: `${marker.y}%`,
                backgroundColor: meta.color,
              }}
              className={`group keep-circle animate-pin-pop absolute z-10 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white font-extrabold text-white shadow-md transition-transform duration-150 hover:z-[60] focus-visible:z-[60] hover:scale-125 ${
                large ? 'h-8 w-8 text-xs' : 'h-6 w-6 text-[10px]'
              } ${readOnly ? 'cursor-default' : 'cursor-pointer'}`}
            >
              {/* Subtle pulsing ring on currently selected / most recently placed marker */}
              {isSelected && (
                <span
                  aria-hidden="true"
                  style={{ borderColor: meta.color }}
                  className="keep-circle animate-pin-pulse pointer-events-none absolute -inset-1 rounded-full border-2"
                />
              )}
              <span className="relative z-10">{globalIndex}</span>
              {/* Subtle animated hover tooltip — always overlaps every other pinpoint */}
              <span className="pointer-events-none absolute bottom-full left-1/2 z-[70] mb-2 -translate-x-1/2 translate-y-1 scale-95 whitespace-nowrap rounded-lg bg-slate-900/95 px-2.5 py-1 text-[10px] font-bold text-white opacity-0 shadow-xl ring-1 ring-white/15 transition-all duration-150 ease-out group-hover:translate-y-0 group-hover:scale-100 group-hover:opacity-100">
                #{globalIndex} · {meta.shortLabel}
                {marker.note ? ` (${marker.note})` : ''}
              </span>
            </button>
          );
        })}
      </div>

      {!readOnly && (
        <p className="mt-2 text-[11px] font-medium text-slate-400">
          Toca el punto exacto en el pie para marcar
        </p>
      )}
    </div>
  );
}

interface PodogramaEditorProps {
  value: PodogramaData;
  onChange?: (next: PodogramaData) => void;
  readOnly?: boolean;
  /** 'tabs' shows the big focused 1-foot interactive canvas with PD/PI dorsal/plantar pills; 'grid' shows all 4 feet side-by-side */
  layoutMode?: 'tabs' | 'grid';
}

// Grouped by foot: PI + PI together, and PD + PD together to avoid any confusion
const VIEW_TABS: { foot: PodogramaFoot; view: PodogramaView; label: string }[] = [
  { foot: 'izquierdo', view: 'dorsal', label: 'PI dorsal' },
  { foot: 'izquierdo', view: 'plantar', label: 'PI plantar' },
  { foot: 'derecho', view: 'dorsal', label: 'PD dorsal' },
  { foot: 'derecho', view: 'plantar', label: 'PD plantar' },
];

export function PodogramaEditor({
  value,
  onChange,
  readOnly = false,
  layoutMode = 'grid',
}: PodogramaEditorProps) {
  const [, setConfigTick] = useState(0);
  const [selectedTool, setSelectedTool] = useState<PodogramaFindingType>('hiperqueratosis');
  const [activeViewIdx, setActiveViewIdx] = useState(0); // PI dorsal default (PI + PI, PD + PD)
  const [selectedMarkerId, setSelectedMarkerId] = useState<string | null>(null);

  // Add-hallazgo modal state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newFindingLabel, setNewFindingLabel] = useState('');
  const [newFindingColor, setNewFindingColor] = useState('#0f766e');
  const [savingFinding, setSavingFinding] = useState(false);

  // Right-click context menu on hallazgo chips
  const [contextMenu, setContextMenu] = useState<{
    tool: FindingToolMeta;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    const onUpdate = () => setConfigTick((t) => t + 1);
    findingsListeners.add(onUpdate);
    void ensureFindingsConfigLoaded();
    return () => {
      findingsListeners.delete(onUpdate);
    };
  }, []);

  // Dismiss right-click context menu on click or Escape
  useEffect(() => {
    if (!contextMenu) return;
    function handleClose() {
      setContextMenu(null);
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setContextMenu(null);
    }
    window.addEventListener('click', handleClose);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('click', handleClose);
      window.removeEventListener('keydown', handleKey);
    };
  }, [contextMenu]);

  const activeTools: FindingToolMeta[] = [
    ...PODOLOGIA_FINDING_TOOLS.filter((t) => !cachedHiddenFindings.includes(String(t.type))),
    ...cachedCustomFindings.map(customFindingToMeta),
  ];

  // Keep selectedTool valid if the active one was deleted
  useEffect(() => {
    if (activeTools.length > 0 && !activeTools.some((t) => t.type === selectedTool)) {
      setSelectedTool(activeTools[0].type);
    }
  }, [activeTools.length, selectedTool]);

  function handlePlaceMarker(foot: PodogramaFoot, view: PodogramaView, xPct: number, yPct: number) {
    if (!onChange) return;
    const rand = Math.random().toString(36).slice(2, 7);
    const now = Date.now();
    const newId = `mk-${now}-${rand}`;
    const newMarker: PodogramaMarker = {
      id: newId,
      lesion_id: `les-${now}-${rand}`,
      foot,
      view,
      x: xPct,
      y: yPct,
      type: selectedTool,
      zone: inferFootZoneName(foot, view, xPct, yPct),
    };
    setSelectedMarkerId(newId);
    onChange({
      ...value,
      markers: [...value.markers, newMarker],
    });
  }

  function handleRemoveMarker(markerId: string) {
    if (!onChange) return;
    if (selectedMarkerId === markerId) setSelectedMarkerId(null);
    onChange({
      ...value,
      markers: value.markers.filter((m) => m.id !== markerId),
    });
  }

  function handleUpdateMarkerNote(markerId: string, note: string) {
    if (!onChange) return;
    onChange({
      ...value,
      markers: value.markers.map((m) => (m.id === markerId ? { ...m, note } : m)),
    });
  }

  function handleClearAll() {
    if (!onChange) return;
    setSelectedMarkerId(null);
    onChange({ ...value, markers: [] });
  }

  async function handleAddCustomFinding() {
    const label = newFindingLabel.trim();
    if (label.length < 2) {
      toast.warning('Escribe el nombre del hallazgo (mínimo 2 caracteres).');
      return;
    }
    setSavingFinding(true);
    try {
      const res = await apiClient.addCustomPodogramaFinding({
        label,
        color: newFindingColor,
      });
      cachedCustomFindings = res.custom_findings;
      cachedHiddenFindings = res.hidden_findings;
      notifyFindingsListeners();
      setSelectedTool(res.finding.type);
      setNewFindingLabel('');
      setAddModalOpen(false);
      toast.success(`Hallazgo "${res.finding.label}" agregado.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo agregar el hallazgo.');
    } finally {
      setSavingFinding(false);
    }
  }

  async function handleDeleteFindingTool(tool: FindingToolMeta) {
    setContextMenu(null);
    try {
      const res = await apiClient.deletePodogramaFinding(String(tool.type));
      cachedCustomFindings = res.custom_findings;
      cachedHiddenFindings = res.hidden_findings;
      notifyFindingsListeners();
      toast.info(`Hallazgo "${tool.shortLabel}" eliminado del selector.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo eliminar el hallazgo.');
    }
  }

  const activeTab = VIEW_TABS[activeViewIdx] ?? VIEW_TABS[0];

  return (
    <div className="space-y-4">
      {!readOnly && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
              1. Elige el hallazgo y toca el punto exacto en el pie{' '}
              <span className="font-normal normal-case text-slate-400">
                (clic derecho en un hallazgo para eliminarlo)
              </span>
            </p>
            {value.markers.length > 0 && (
              <button
                type="button"
                onClick={handleClearAll}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 active:scale-[0.98]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Limpiar marcas ({value.markers.length})</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {activeTools.map((tool) => {
              const active = selectedTool === tool.type;
              return (
                <button
                  key={tool.type}
                  type="button"
                  onClick={() => setSelectedTool(tool.type)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({ tool, x: e.clientX, y: e.clientY });
                  }}
                  title={`${tool.label} — Clic derecho para eliminar`}
                  className={`inline-flex min-h-[42px] items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-bold transition active:scale-[0.97] ${
                    active
                      ? 'border-emerald-900 bg-emerald-900 text-white shadow-sm'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <span
                    className="keep-circle h-3 w-3 shrink-0 rounded-full border border-white/70"
                    style={{ backgroundColor: tool.color }}
                  />
                  <span>{tool.shortLabel}</span>
                </button>
              );
            })}

            {/* "+" button to add a custom hallazgo */}
            <button
              type="button"
              onClick={() => {
                setNewFindingLabel('');
                setNewFindingColor('#0f766e');
                setAddModalOpen(true);
              }}
              title="Agregar nuevo hallazgo personalizado"
              aria-label="Agregar nuevo hallazgo"
              className="keep-circle inline-flex h-[42px] w-[42px] items-center justify-center rounded-full border-2 border-dashed border-emerald-400 bg-emerald-50/70 text-emerald-700 transition hover:border-emerald-600 hover:bg-emerald-100 active:scale-95"
            >
              <Plus className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}

      {/* Right-click context menu to delete a hallazgo */}
      {contextMenu && (
        <div
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 220),
            top: Math.min(contextMenu.y, window.innerHeight - 90),
          }}
          onClick={(e) => e.stopPropagation()}
          className="animate-context-pop fixed z-[90] min-w-[205px] rounded-2xl border border-slate-200/90 bg-white/95 p-1.5 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-center gap-2 border-b border-slate-100 px-2.5 py-1.5 text-[11px] font-bold text-slate-500">
            <span
              className="keep-circle h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: contextMenu.tool.color }}
            />
            <span className="truncate">{contextMenu.tool.shortLabel}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleDeleteFindingTool(contextMenu.tool)}
            className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-bold text-red-700 transition hover:bg-red-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Eliminar hallazgo</span>
          </button>
        </div>
      )}

      {/* Mini modal to create a custom hallazgo (portaled to document.body & uses <div> — never nested inside parent <form>) */}
      {addModalOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[85] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={() => setAddModalOpen(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl"
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <h4 className="text-base font-extrabold text-slate-900">Agregar hallazgo</h4>
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Nombre del hallazgo
                  </label>
                  <input
                    type="text"
                    autoFocus
                    maxLength={48}
                    value={newFindingLabel}
                    onChange={(e) => setNewFindingLabel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        void handleAddCustomFinding();
                      }
                    }}
                    placeholder="Ej. Fascitis plantar, Onicauxis, Talalgia..."
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-bold text-slate-700">
                    Color del marcador
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    {NEW_FINDING_SWATCHES.map((swatch) => (
                      <button
                        key={swatch}
                        type="button"
                        onClick={() => setNewFindingColor(swatch)}
                        style={{ backgroundColor: swatch }}
                        className={`keep-circle h-7 w-7 rounded-full border-2 transition active:scale-90 ${
                          newFindingColor.toLowerCase() === swatch
                            ? 'scale-110 border-slate-900 ring-2 ring-emerald-200'
                            : 'border-white shadow-sm'
                        }`}
                        aria-label={`Color ${swatch}`}
                      />
                    ))}
                    <label className="ml-1 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-600">
                      <input
                        type="color"
                        value={newFindingColor}
                        onChange={(e) => setNewFindingColor(e.target.value)}
                        className="h-5 w-5 cursor-pointer border-0 bg-transparent p-0"
                      />
                      <span>Otro</span>
                    </label>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setAddModalOpen(false)}
                    className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAddCustomFinding()}
                    disabled={savingFinding || newFindingLabel.trim().length < 2}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-800 active:scale-[0.98] disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" />
                    <span>{savingFinding ? 'Agregando...' : 'Agregar'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Foot Views */}
      {layoutMode === 'tabs' && !readOnly ? (
        <div className="space-y-3">
          {/* Grouped clearly: Pie Izquierdo (PI + PI) and Pie Derecho (PD + PD) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-2xl border border-sky-200 bg-sky-50/50 p-2.5">
              <p className="mb-2 px-1 text-[11px] font-extrabold uppercase tracking-wider text-sky-800">
                Pie Izquierdo (PI)
              </p>
              <div className="grid grid-cols-2 gap-2">
                {VIEW_TABS.slice(0, 2).map((tab, offset) => {
                  const idx = offset;
                  const count = value.markers.filter(
                    (m) => m.foot === tab.foot && m.view === tab.view
                  ).length;
                  const isSelected = idx === activeViewIdx;
                  return (
                    <button
                      key={tab.label}
                      type="button"
                      onClick={() => setActiveViewIdx(idx)}
                      className={`flex min-h-[46px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-extrabold transition active:scale-[0.98] ${
                        isSelected
                          ? 'border-sky-800 bg-sky-800 text-white shadow-sm'
                          : 'border-sky-200 bg-white text-slate-700 hover:bg-sky-50'
                      }`}
                    >
                      <span>{tab.label}</span>
                      {count > 0 && (
                        <span
                          className={`keep-circle flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-extrabold ${
                            isSelected ? 'bg-white text-sky-900' : 'bg-sky-100 text-sky-900'
                          }`}
                        >
                          {count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-2.5">
              <p className="mb-2 px-1 text-[11px] font-extrabold uppercase tracking-wider text-emerald-800">
                Pie Derecho (PD)
              </p>
              <div className="grid grid-cols-2 gap-2">
                {VIEW_TABS.slice(2, 4).map((tab, offset) => {
                  const idx = offset + 2;
                  const count = value.markers.filter(
                    (m) => m.foot === tab.foot && m.view === tab.view
                  ).length;
                  const isSelected = idx === activeViewIdx;
                  return (
                    <button
                      key={tab.label}
                      type="button"
                      onClick={() => setActiveViewIdx(idx)}
                      className={`flex min-h-[46px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-extrabold transition active:scale-[0.98] ${
                        isSelected
                          ? 'border-emerald-900 bg-emerald-900 text-white shadow-sm'
                          : 'border-emerald-200 bg-white text-slate-700 hover:bg-emerald-50'
                      }`}
                    >
                      <span>{tab.label}</span>
                      {count > 0 && (
                        <span
                          className={`keep-circle flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-extrabold ${
                            isSelected ? 'bg-white text-emerald-900' : 'bg-emerald-100 text-emerald-900'
                          }`}
                        >
                          {count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div key={`${activeTab.foot}-${activeTab.view}`} className="animate-tab-enter flex justify-center">
            <div className="w-full max-w-md">
              <FootCanvasCard
                foot={activeTab.foot}
                view={activeTab.view}
                markers={value.markers.filter(
                  (m) => m.foot === activeTab.foot && m.view === activeTab.view
                )}
                allMarkers={value.markers}
                selectedMarkerId={selectedMarkerId}
                readOnly={false}
                large
                onPlaceMarker={handlePlaceMarker}
                onRemoveMarker={handleRemoveMarker}
                onSelectMarker={setSelectedMarkerId}
              />
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {VIEW_TABS.map(({ foot, view }) => (
            <FootCanvasCard
              key={`${foot}-${view}`}
              foot={foot}
              view={view}
              markers={value.markers.filter((m) => m.foot === foot && m.view === view)}
              allMarkers={value.markers}
              selectedMarkerId={selectedMarkerId}
              readOnly={readOnly}
              onPlaceMarker={handlePlaceMarker}
              onRemoveMarker={handleRemoveMarker}
              onSelectMarker={setSelectedMarkerId}
            />
          ))}
        </div>
      )}

      {/* Marker Legend & Notes List */}
      {value.markers.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3.5">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Hallazgos marcados ({value.markers.length})
          </p>
          <div className="space-y-2">
            {value.markers.map((marker, idx) => {
              const meta = getFindingMeta(marker.type);
              const shortFoot = marker.foot === 'derecho' ? 'PD' : 'PI';
              const isSelected = selectedMarkerId === marker.id;
              return (
                <div
                  key={marker.id}
                  onMouseEnter={() => setSelectedMarkerId(marker.id)}
                  onClick={() => setSelectedMarkerId(marker.id)}
                  className={`flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 transition ${
                    isSelected
                      ? 'bg-emerald-50/70 ring-1 ring-emerald-300'
                      : 'bg-slate-50 hover:bg-slate-100/80'
                  }`}
                >
                  <span
                    className="keep-circle flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-extrabold text-white"
                    style={{ backgroundColor: meta.color }}
                  >
                    {idx + 1}
                  </span>
                  <span
                    className={`rounded-lg border px-2 py-0.5 text-xs font-bold ${meta.badgeClass}`}
                  >
                    {meta.shortLabel}
                  </span>
                  <span className="text-xs font-semibold text-slate-700">
                    {shortFoot} {marker.view} — {marker.zone}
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
                        placeholder="Nota breve (ej. borde lateral)"
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-800 focus:border-emerald-600 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveMarker(marker.id);
                        }}
                        title="Quitar marca"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-red-200 bg-white text-red-600 transition hover:bg-red-50 active:scale-95"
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
          <div className="mb-1 flex items-center justify-between gap-2">
            <label className="text-xs font-bold text-slate-600">
              Observaciones generales del mapa podal
            </label>
            <VoiceDictationButton
              size="sm"
              onTranscript={(t) =>
                onChange({
                  ...value,
                  observaciones: value.observaciones?.trim()
                    ? `${value.observaciones.trim()} ${t}`
                    : t,
                })
              }
            />
          </div>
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
          <span className="font-bold text-slate-900">Observaciones del mapa podal:</span>{' '}
          {value.observaciones}
        </p>
      )}
    </div>
  );
}
