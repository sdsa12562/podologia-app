import {
  CheckCircle2,
  FlaskConical,
  Footprints,
  MessageCircle,
  PackageCheck,
  Plus,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { apiClient } from '../api/client';
import type { OrthoticOrder, OrthoticStatus, Patient, UserRole } from '../types';
import { openWhatsAppChat } from '../utils/whatsapp';
import { toast } from './ToastProvider';
import { VoiceDictationButton } from './VoiceDictationButton';

const ORTHOTIC_TYPES = [
  'Plantilla personalizada',
  'Plantilla deportiva',
  'Plantilla pie diabético',
  'Órtesis de silicona',
  'Separador / protector',
  'Otro',
];

const STAGES: Array<{
  id: OrthoticStatus;
  label: string;
  shortLabel: string;
  activeCls: string;
}> = [
  {
    id: 'molde',
    label: 'Molde tomado',
    shortLabel: '1. Molde',
    activeCls: 'border-sky-600 bg-sky-600 text-white',
  },
  {
    id: 'laboratorio',
    label: 'En laboratorio',
    shortLabel: '2. Laboratorio',
    activeCls: 'border-amber-500 bg-amber-500 text-white',
  },
  {
    id: 'lista',
    label: 'Lista para entrega',
    shortLabel: '3. Lista',
    activeCls: 'border-emerald-600 bg-emerald-600 text-white',
  },
  {
    id: 'entregada',
    label: 'Entregada',
    shortLabel: '4. Entregada',
    activeCls: 'border-slate-700 bg-slate-700 text-white',
  },
];

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

interface OrthoticsTabPanelProps {
  patient: Patient;
  orders: OrthoticOrder[];
  currentUserRole: UserRole;
  onOrdersChange: (next: OrthoticOrder[]) => void;
}

export function OrthoticsTabPanel({
  patient,
  orders,
  currentUserRole,
  onOrdersChange,
}: OrthoticsTabPanelProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [tipo, setTipo] = useState(ORTHOTIC_TYPES[0]);
  const [talla, setTalla] = useState(patient.numero_calzado ?? '');
  const [materialNotas, setMaterialNotas] = useState('');
  const [fechaOrden, setFechaOrden] = useState(getLocalTodayIso());
  const [fechaEntregaEstimada, setFechaEntregaEstimada] = useState('');
  const [costoInput, setCostoInput] = useState('');
  const [notas, setNotas] = useState('');
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const parsedCosto =
        costoInput.trim() !== '' && Number.isFinite(Number(costoInput))
          ? Number(costoInput)
          : null;
      const created = await apiClient.createOrthoticOrder({
        patient_id: patient.id,
        tipo,
        talla: talla.trim() || undefined,
        material_notas: materialNotas.trim() || undefined,
        fecha_orden: fechaOrden,
        fecha_entrega_estimada: fechaEntregaEstimada || undefined,
        estado: 'molde',
        costo: parsedCosto,
        notas: notas.trim() || undefined,
      });
      onOrdersChange([created, ...orders]);
      setMaterialNotas('');
      setFechaEntregaEstimada('');
      setCostoInput('');
      setNotas('');
      setFormOpen(false);
      toast.success('Orden de plantilla / órtesis registrada.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo registrar la orden.');
    } finally {
      setSaving(false);
    }
  }

  async function handleChangeStage(order: OrthoticOrder, nextStatus: OrthoticStatus) {
    if (order.estado === nextStatus || busyId === order.id) return;
    setBusyId(order.id);
    try {
      const updated = await apiClient.updateOrthoticOrder(order.id, {
        estado: nextStatus,
      });
      onOrdersChange(orders.map((o) => (o.id === order.id ? updated : o)));
      const stageName = STAGES.find((s) => s.id === nextStatus)?.label ?? nextStatus;
      toast.success(`Estado actualizado: ${stageName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo actualizar el estado.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(order: OrthoticOrder) {
    if (busyId === order.id) return;
    setBusyId(order.id);
    try {
      await apiClient.deleteOrthoticOrder(order.id);
      onOrdersChange(orders.filter((o) => o.id !== order.id));
      toast.success('Orden eliminada.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo eliminar la orden.');
    } finally {
      setBusyId(null);
    }
  }

  function handleNotifyReady(order: OrthoticOrder) {
    const itemDesc = order.material_notas
      ? `${order.tipo} (${order.material_notas})`
      : order.tipo;
    const msg = `Hola ${patient.nombres}, te avisamos de Cuidando Tus Pies que tu ${itemDesc} ya está lista para entrega en consultorio. ¿Qué día y hora te gustaría pasar a recogerla?`;
    openWhatsAppChat(patient.telefono, msg);
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-800">
            <FlaskConical className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-lg font-extrabold text-slate-900">Plantillas y Órtesis</h3>
            <p className="text-xs text-slate-500">Molde → Laboratorio → Lista → Entregada</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setFormOpen((v) => !v)}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-2xl bg-emerald-700 px-5 text-sm font-bold text-white shadow-sm hover:bg-emerald-800"
        >
          <Plus className="h-4 w-4" />
          <span>{formOpen ? 'Cerrar formulario' : 'Nueva orden'}</span>
        </button>
      </div>

      {formOpen && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="space-y-4 rounded-3xl border border-emerald-200 bg-emerald-50/40 p-5 shadow-sm"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">
                Tipo
              </label>
              <select
                value={tipo}
                onChange={(e) => setTipo(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
              >
                {ORTHOTIC_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">
                Fecha de molde
              </label>
              <input
                type="date"
                value={fechaOrden}
                onChange={(e) => setFechaOrden(e.target.value)}
                required
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">
                Entrega estimada (opcional)
              </label>
              <input
                type="date"
                value={fechaEntregaEstimada}
                onChange={(e) => setFechaEntregaEstimada(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">
                Talla / calzado
              </label>
              <input
                type="text"
                value={talla}
                onChange={(e) => setTalla(e.target.value)}
                placeholder="Ej. 25.5"
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Material / corrección / laboratorio
                </label>
                <VoiceDictationButton
                  size="sm"
                  onTranscript={(t) =>
                    setMaterialNotas((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                  }
                />
              </div>
              <input
                type="text"
                value={materialNotas}
                onChange={(e) => setMaterialNotas(e.target.value)}
                placeholder="Ej. EVA densidad media, descarga metatarsal..."
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">
                Costo MXN (opcional)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={costoInput}
                onChange={(e) => setCostoInput(e.target.value)}
                placeholder="Ej. 1800"
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm tabular-nums"
              />
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Notas (opcional)
              </label>
              <VoiceDictationButton
                size="sm"
                onTranscript={(t) =>
                  setNotas((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t))
                }
              />
            </div>
            <input
              type="text"
              value={notas}
              onChange={(e) => setNotas(e.target.value)}
              placeholder="Indicaciones de uso o seguimiento..."
              className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[42px] rounded-xl bg-emerald-700 px-5 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60"
            >
              {saving ? 'Guardando...' : 'Registrar orden'}
            </button>
          </div>
        </form>
      )}

      {orders.length === 0 ? (
        <div className="rounded-3xl border border-slate-200/90 bg-white p-10 text-center shadow-sm">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/70">
            <Footprints className="h-7 w-7" />
          </div>
          <h4 className="mt-4 text-base font-extrabold text-slate-900">
            Sin órdenes de plantillas u órtesis
          </h4>
          <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">
            Registra el seguimiento desde la toma de molde hasta la entrega al paciente.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((order) => {
            const currentStageIdx = STAGES.findIndex((s) => s.id === order.estado);
            return (
              <article
                key={order.id}
                className="space-y-3.5 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-extrabold text-slate-900">{order.tipo}</span>
                      {order.talla && (
                        <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">
                          Talla {order.talla}
                        </span>
                      )}
                      {order.costo != null && (
                        <span className="rounded-lg bg-emerald-50 px-2 py-0.5 text-xs font-extrabold tabular-nums text-emerald-800">
                          ${order.costo.toFixed(2)} MXN
                        </span>
                      )}
                      {order.estado === 'lista' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-900">
                          <PackageCheck className="h-3.5 w-3.5" />
                          Lista para entrega
                        </span>
                      )}
                      {order.estado === 'entregada' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2.5 py-0.5 text-[11px] font-extrabold text-slate-700">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Entregada
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      Molde: <strong>{order.fecha_orden}</strong>
                      {order.fecha_entrega_estimada ? ` · Est: ${order.fecha_entrega_estimada}` : ''}
                    </p>
                    {order.material_notas && (
                      <p className="mt-1 text-sm font-medium text-slate-800">
                        {order.material_notas}
                      </p>
                    )}
                    {order.notas && <p className="mt-0.5 text-xs text-slate-500">{order.notas}</p>}
                  </div>

                  <div className="flex items-center gap-2">
                    {order.estado === 'lista' && (
                      <button
                        type="button"
                        onClick={() => handleNotifyReady(order)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#25D366] px-3.5 text-xs font-extrabold text-white shadow-sm hover:brightness-95"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        <span>Avisar por WhatsApp</span>
                      </button>
                    )}
                    {currentUserRole === 'podologa' && (
                      <button
                        type="button"
                        disabled={busyId === order.id}
                        onClick={() => void handleDelete(order)}
                        className="inline-flex min-h-[38px] items-center justify-center rounded-xl border border-red-200 bg-white px-2.5 text-red-700 hover:bg-red-50 disabled:opacity-50"
                        title="Eliminar orden"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* 4-Stage Clickable Pipeline */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {STAGES.map((st, idx) => {
                    const isCurrent = order.estado === st.id;
                    const isPast = idx < currentStageIdx;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        disabled={busyId === order.id || currentUserRole !== 'podologa'}
                        title={
                          currentUserRole !== 'podologa'
                            ? 'Solo la podóloga (administradora) puede cambiar etapa'
                            : undefined
                        }
                        onClick={() => void handleChangeStage(order, st.id)}
                        className={`min-h-[38px] rounded-xl border px-3 text-xs font-extrabold transition disabled:cursor-not-allowed disabled:opacity-70 ${
                          isCurrent
                            ? `${st.activeCls} shadow-sm`
                            : isPast
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                              : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {st.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
