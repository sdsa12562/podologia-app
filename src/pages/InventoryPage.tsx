import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  CalendarX2,
  Edit3,
  History,
  LayoutList,
  Package,
  PackageCheck,
  PackagePlus,
  Rows3,
  Save,
  Search,
  ShoppingBag,
  Syringe,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import { SkeletonTableRows } from '../components/Skeletons';
import { toast } from '../components/ToastProvider';
import type {
  InventoryItem,
  InventoryItemPayload,
  InventoryItemType,
  InventoryMovement,
  InventorySummary,
  User,
} from '../types';

function formatMxn(amount: number): string {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
  }).format(amount);
}

interface InventoryPageProps {
  currentUser: User;
}

export function InventoryPage({ currentUser }: InventoryPageProps) {
  const isAdmin = currentUser.role === 'podologa';
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [today, setToday] = useState('');
  const [soonCutoff, setSoonCutoff] = useState('');
  const [summary, setSummary] = useState<InventorySummary>({
    total_active: 0,
    productos_venta: 0,
    insumos_clinicos: 0,
    low_stock: 0,
    out_of_stock: 0,
    expiring_soon: 0,
    expired: 0,
    inventory_value_cost: 0,
    inventory_value_retail: 0,
  });

  const [tipoFilter, setTipoFilter] = useState<InventoryItemType | 'all'>('all');
  const [alertFilter, setAlertFilter] = useState<'all' | 'low_stock' | 'expiring'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<'items' | 'movements'>('items');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [density, setDensity] = useState<'comfortable' | 'compact'>(() => {
    try {
      return window.localStorage.getItem('podologia_inventory_density') === 'compact'
        ? 'compact'
        : 'comfortable';
    } catch {
      return 'comfortable';
    }
  });

  function updateDensity(next: 'comfortable' | 'compact') {
    setDensity(next);
    try {
      window.localStorage.setItem('podologia_inventory_density', next);
    } catch {
      // ignore
    }
  }

  // Add/Edit Item Modal
  const [formOpen, setFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [nombre, setNombre] = useState('');
  const [tipo, setTipo] = useState<InventoryItemType>('producto_venta');
  const [categoria, setCategoria] = useState('');
  const [precioVenta, setPrecioVenta] = useState('0');
  const [costoUnitario, setCostoUnitario] = useState('0');
  const [stockActual, setStockActual] = useState('0');
  const [stockMinimo, setStockMinimo] = useState('999');
  const [fechaCaducidad, setFechaCaducidad] = useState('');
  const [savingItem, setSavingItem] = useState(false);

  // Stock Adjust Modal
  const [adjustItem, setAdjustItem] = useState<InventoryItem | null>(null);
  const [adjustMode, setAdjustMode] = useState<'entrada' | 'salida' | 'ajuste'>('entrada');
  const [adjustQty, setAdjustQty] = useState('1');
  const [adjustMotivo, setAdjustMotivo] = useState('');
  const [savingAdjust, setSavingAdjust] = useState(false);

  // Delete confirm
  const [deleteTarget, setDeleteTarget] = useState<InventoryItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadInventory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [invRes, movs] = await Promise.all([
        apiClient.listInventory({
          tipo: tipoFilter,
          alert: alertFilter,
          q: searchQuery.trim() || undefined,
        }),
        apiClient.listInventoryMovements(undefined, 50),
      ]);
      setItems(invRes.items);
      setToday(invRes.today);
      setSoonCutoff(invRes.soonCutoff);
      setSummary(invRes.summary);
      setMovements(movs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el inventario.');
    } finally {
      setLoading(false);
    }
  }, [tipoFilter, alertFilter, searchQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadInventory();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [loadInventory]);

  function openCreateModal() {
    setEditingItem(null);
    setNombre('');
    setTipo('producto_venta');
    setCategoria('');
    setPrecioVenta('0');
    setCostoUnitario('0');
    setStockActual('0');
    setStockMinimo('999');
    setFechaCaducidad('');
    setFormOpen(true);
  }

  function openEditModal(item: InventoryItem) {
    setEditingItem(item);
    setNombre(item.nombre);
    setTipo(item.tipo);
    setCategoria(item.categoria ?? '');
    setPrecioVenta(String(item.precio_venta));
    setCostoUnitario(String(item.costo_unitario));
    setStockActual(String(item.stock_actual));
    setStockMinimo(String(item.stock_minimo));
    setFechaCaducidad(item.fecha_caducidad ?? '');
    setFormOpen(true);
  }

  async function handleSaveItem(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSavingItem(true);

    const payload: InventoryItemPayload = {
      nombre: nombre.trim(),
      tipo,
      categoria: categoria.trim(),
      precio_venta: Number(precioVenta || 0),
      costo_unitario: Number(costoUnitario || 0),
      stock_actual: Number(stockActual || 0),
      stock_minimo: Number(stockMinimo || 0),
      fecha_caducidad: fechaCaducidad.trim(),
    };

    try {
      if (editingItem) {
        await apiClient.updateInventoryItem(editingItem.id, payload);
        toast.success(`Artículo actualizado: ${payload.nombre}`);
      } else {
        await apiClient.createInventoryItem(payload);
        toast.success(`Artículo agregado al inventario: ${payload.nombre}`);
      }
      setFormOpen(false);
      setEditingItem(null);
      await loadInventory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el artículo.');
    } finally {
      setSavingItem(false);
    }
  }

  function openAdjustModal(item: InventoryItem, mode: 'entrada' | 'salida' | 'ajuste') {
    setAdjustItem(item);
    setAdjustMode(mode);
    setAdjustQty(mode === 'ajuste' ? String(item.stock_actual) : '1');
    setAdjustMotivo('');
  }

  async function handleConfirmAdjust(event: React.FormEvent) {
    event.preventDefault();
    if (!adjustItem) return;
    setSavingAdjust(true);
    setError(null);
    try {
      await apiClient.adjustInventoryStock(adjustItem.id, {
        tipo_movimiento: adjustMode,
        cantidad: Number(adjustQty),
        motivo: adjustMotivo.trim() || undefined,
      });
      setAdjustItem(null);
      await loadInventory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo ajustar el stock.');
    } finally {
      setSavingAdjust(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      await apiClient.deleteInventoryItem(deleteTarget.id);
      setDeleteTarget(null);
      await loadInventory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el artículo.');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">
            Inventario Clínico y Ventas
          </p>
          <h2 className="mt-0.5 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
            Inventario
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Productos para venta a pacientes, insumos clínicos, alertas de stock mínimo y caducidad.
          </p>
        </div>

        {isAdmin && (
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex min-h-[50px] items-center gap-2 rounded-2xl bg-emerald-700 px-5 text-sm font-bold text-white shadow-sm hover:bg-emerald-800"
          >
            <PackagePlus className="h-5 w-5" />
            <span>Nuevo artículo</span>
          </button>
        )}
      </header>

      {!isAdmin && (
        <div className="rounded-2xl border border-slate-200 bg-slate-100/80 px-4 py-3 text-xs font-semibold text-slate-700">
          Modo solo consulta (Asistente): puedes consultar existencias, precios y alertas de stock.
          Solo la podóloga (administradora) puede agregar, editar o ajustar inventario y precios.
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-bold text-slate-500">Artículos activos</p>
          <p className="mt-1 text-2xl font-extrabold text-slate-900">{summary.total_active}</p>
          <p className="mt-0.5 text-xs text-slate-500">
            {summary.productos_venta} venta • {summary.insumos_clinicos} insumos
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            setAlertFilter((prev) => (prev === 'low_stock' ? 'all' : 'low_stock'))
          }
          className={`rounded-2xl border p-4 text-left shadow-sm transition ${
            summary.low_stock > 0
              ? 'border-red-300 bg-red-50 hover:bg-red-100/70'
              : 'border-slate-200 bg-white'
          }`}
        >
          <p className="flex items-center gap-1.5 text-xs font-bold text-red-700">
            <AlertTriangle className="h-3.5 w-3.5" />
            Stock bajo / agotado
          </p>
          <p className="mt-1 text-2xl font-extrabold text-red-800">{summary.low_stock}</p>
          <p className="mt-0.5 text-xs text-red-700">{summary.out_of_stock} agotado(s)</p>
        </button>

        <button
          type="button"
          onClick={() =>
            setAlertFilter((prev) => (prev === 'expiring' ? 'all' : 'expiring'))
          }
          className={`rounded-2xl border p-4 text-left shadow-sm transition ${
            summary.expired + summary.expiring_soon > 0
              ? 'border-amber-300 bg-amber-50 hover:bg-amber-100/70'
              : 'border-slate-200 bg-white'
          }`}
        >
          <p className="flex items-center gap-1.5 text-xs font-bold text-amber-800">
            <CalendarX2 className="h-3.5 w-3.5" />
            Caducidad (≤ 30 días)
          </p>
          <p className="mt-1 text-2xl font-extrabold text-amber-900">
            {summary.expired + summary.expiring_soon}
          </p>
          <p className="mt-0.5 text-xs text-amber-800">
            {summary.expired} caducado(s) • {summary.expiring_soon} próximo(s)
          </p>
        </button>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-bold text-slate-500">Valor en inventario</p>
          <p className="mt-1 text-xl font-extrabold text-emerald-800">
            {formatMxn(summary.inventory_value_cost)}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Precio venta: {formatMxn(summary.inventory_value_retail)}
          </p>
        </div>
      </div>

      {/* Sleek Underline Tabs */}
      <div
        role="tablist"
        aria-label="Secciones de inventario"
        className="flex items-center gap-1 overflow-x-auto border-b border-slate-200"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'items'}
          onClick={() => setActiveTab('items')}
          className={`inline-flex min-h-[46px] shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm transition ${
            activeTab === 'items'
              ? 'border-emerald-700 font-extrabold text-emerald-800'
              : 'border-transparent font-semibold text-slate-500 hover:border-slate-300 hover:text-slate-800'
          }`}
        >
          <Package className={`h-4 w-4 ${activeTab === 'items' ? 'text-emerald-700' : 'text-slate-400'}`} />
          <span>Catálogo y existencias</span>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
              activeTab === 'items'
                ? 'bg-emerald-100 text-emerald-900'
                : 'bg-slate-200/80 text-slate-600'
            }`}
          >
            {items.length}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'movements'}
          onClick={() => setActiveTab('movements')}
          className={`inline-flex min-h-[46px] shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm transition ${
            activeTab === 'movements'
              ? 'border-emerald-700 font-extrabold text-emerald-800'
              : 'border-transparent font-semibold text-slate-500 hover:border-slate-300 hover:text-slate-800'
          }`}
        >
          <History className={`h-4 w-4 ${activeTab === 'movements' ? 'text-emerald-700' : 'text-slate-400'}`} />
          <span>Historial de movimientos</span>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
              activeTab === 'movements'
                ? 'bg-emerald-100 text-emerald-900'
                : 'bg-slate-200/80 text-slate-600'
            }`}
          >
            {movements.length}
          </span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
        >
          {error}
        </div>
      )}

      {/* TAB 1: ITEMS */}
      {activeTab === 'items' && (
        <div className="space-y-4">
          {/* Filters Bar */}
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar producto, crema, antimicótico o insumo..."
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white pl-10 pr-4 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { key: 'all', label: 'Todos' },
                  { key: 'producto_venta', label: 'Venta' },
                  { key: 'insumo_clinico', label: 'Insumos' },
                ] as { key: InventoryItemType | 'all'; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setTipoFilter(opt.key)}
                  className={`min-h-[40px] rounded-xl border px-3.5 text-xs font-bold transition ${
                    tipoFilter === opt.key
                      ? 'border-emerald-700 bg-emerald-700 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}

              <button
                type="button"
                onClick={() =>
                  setAlertFilter((prev) => (prev === 'low_stock' ? 'all' : 'low_stock'))
                }
                className={`min-h-[40px] rounded-xl border px-3 text-xs font-bold ${
                  alertFilter === 'low_stock'
                    ? 'border-red-600 bg-red-600 text-white'
                    : 'border-red-200 bg-red-50 text-red-800 hover:bg-red-100'
                }`}
              >
                Stock bajo
              </button>

              <button
                type="button"
                onClick={() =>
                  setAlertFilter((prev) => (prev === 'expiring' ? 'all' : 'expiring'))
                }
                className={`min-h-[40px] rounded-xl border px-3 text-xs font-bold ${
                  alertFilter === 'expiring'
                    ? 'border-amber-600 bg-amber-600 text-white'
                    : 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
                }`}
              >
                Por caducar
              </button>

              <div
                className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5"
                role="group"
                aria-label="Densidad de inventario"
              >
                <button
                  type="button"
                  onClick={() => updateDensity('comfortable')}
                  title="Vista cómoda"
                  className={`inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[11px] font-bold transition ${
                    density === 'comfortable'
                      ? 'bg-emerald-700 text-white'
                      : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  <LayoutList className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Cómoda</span>
                </button>
                <button
                  type="button"
                  onClick={() => updateDensity('compact')}
                  title="Vista compacta"
                  className={`inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[11px] font-bold transition ${
                    density === 'compact'
                      ? 'bg-emerald-700 text-white'
                      : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  <Rows3 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Compacta</span>
                </button>
              </div>
            </div>
          </div>

          {/* Items List */}
          {loading ? (
            <SkeletonTableRows rows={6} />
          ) : items.length === 0 ? (
            <div className="rounded-3xl border border-slate-200/90 bg-white p-10 text-center shadow-sm">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70">
                <Package className="h-7 w-7" />
              </div>
              <h3 className="mt-4 text-base font-extrabold text-slate-900">
                No hay artículos registrados con estos filtros
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                Agrega cremas, antimicóticos, plantillas o insumos clínicos para llevar control de
                existencias y ventas.
              </p>
              {isAdmin && (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="mt-5 inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-bold text-white hover:bg-emerald-800"
                >
                  <PackagePlus className="h-4 w-4" />
                  <span>Agregar primer artículo</span>
                </button>
              )}
            </div>
          ) : (
            <div className={density === 'compact' ? 'space-y-1.5' : 'space-y-3'}>
              {items.map((item) => {
                const lowThreshold =
                  item.stock_minimo > 0 ? Math.max(1, Math.round(item.stock_minimo * 0.05)) : 0;
                const isLow = item.stock_actual === 0 || (item.stock_minimo > 0 && item.stock_actual <= lowThreshold);
                const isOut = item.stock_actual === 0;
                const pct =
                  item.stock_minimo > 0
                    ? Math.round((item.stock_actual / item.stock_minimo) * 100)
                    : 100;
                const isExpired =
                  Boolean(item.fecha_caducidad) && Boolean(today) && item.fecha_caducidad! < today;
                const isExpiringSoon =
                  Boolean(item.fecha_caducidad) &&
                  Boolean(today) &&
                  !isExpired &&
                  item.fecha_caducidad! <= soonCutoff;

                return (
                  <article
                    key={item.id}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-white shadow-sm ${
                      density === 'compact' ? 'px-4 py-2.5' : 'p-4'
                    } ${
                      isOut || isExpired
                        ? 'border-red-300'
                        : isLow || isExpiringSoon
                          ? 'border-amber-300'
                          : 'border-slate-200/90'
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <div
                        className={`flex shrink-0 items-center justify-center rounded-2xl ${
                          density === 'compact' ? 'h-9 w-9' : 'h-11 w-11'
                        } ${
                          item.tipo === 'producto_venta'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-sky-100 text-sky-800'
                        }`}
                      >
                        {item.tipo === 'producto_venta' ? (
                          <ShoppingBag className="h-5 w-5" />
                        ) : (
                          <Syringe className="h-5 w-5" />
                        )}
                      </div>

                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-extrabold text-slate-900">{item.nombre}</h3>
                          <span
                            className={`rounded-lg px-2 py-0.5 text-[11px] font-bold ${
                              item.tipo === 'producto_venta'
                                ? 'bg-emerald-100 text-emerald-900'
                                : 'bg-sky-100 text-sky-900'
                            }`}
                          >
                            {item.tipo === 'producto_venta' ? 'Producto de venta' : 'Insumo clínico'}
                          </span>
                          {item.categoria && (
                            <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                              {item.categoria}
                            </span>
                          )}
                          {isOut ? (
                            <span className="rounded-lg bg-red-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                              AGOTADO
                            </span>
                          ) : isLow ? (
                            <span className="rounded-lg bg-red-100 px-2 py-0.5 text-[11px] font-extrabold text-red-800">
                              STOCK BAJO ({pct}% • ≤ {lowThreshold})
                            </span>
                          ) : null}
                          {isExpired && (
                            <span className="rounded-lg bg-red-700 px-2 py-0.5 text-[11px] font-extrabold text-white">
                              CADUCADO ({item.fecha_caducidad})
                            </span>
                          )}
                          {isExpiringSoon && (
                            <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-[11px] font-extrabold text-amber-900">
                              CADUCA PRONTO ({item.fecha_caducidad})
                            </span>
                          )}
                        </div>

                        <p className="text-xs text-slate-600">
                          {item.tipo === 'producto_venta' && (
                            <>
                              Precio venta:{' '}
                              <span className="font-bold text-slate-900">
                                {formatMxn(item.precio_venta)}
                              </span>{' '}
                              •{' '}
                            </>
                          )}
                          Costo unitario:{' '}
                          <span className="font-semibold text-slate-800">
                            {formatMxn(item.costo_unitario)}
                          </span>
                          {item.fecha_caducidad && !isExpired && !isExpiringSoon
                            ? ` • Caducidad: ${item.fecha_caducidad}`
                            : ''}
                        </p>
                      </div>
                    </div>

                    {/* Green Existencia Badge & Actions */}
                    <div className="flex flex-wrap items-center gap-2">
                      <div
                        className={`min-w-[96px] rounded-2xl border px-3.5 py-2 text-center ${
                          isLow
                            ? 'border-red-300 bg-red-50 text-red-800'
                            : 'border-emerald-300 bg-emerald-50 text-emerald-900'
                        }`}
                      >
                        <p className="flex items-center justify-center gap-1 text-[10px] font-extrabold uppercase text-emerald-700">
                          <PackageCheck className="h-3.5 w-3.5 text-emerald-600" />
                          <span>Existencia</span>
                        </p>
                        <p className="text-lg font-extrabold">{item.stock_actual}</p>
                      </div>

                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => openAdjustModal(item, 'entrada')}
                            className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                          >
                            <ArrowUpCircle className="h-4 w-4" />
                            <span>Entrada</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => openAdjustModal(item, 'salida')}
                            disabled={item.stock_actual === 0}
                            className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                          >
                            <ArrowDownCircle className="h-4 w-4" />
                            <span>Salida</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => openEditModal(item)}
                            className="inline-flex min-h-[40px] items-center rounded-xl border border-slate-200 bg-white px-2.5 text-slate-700 hover:bg-slate-50"
                            title="Editar"
                          >
                            <Edit3 className="h-4 w-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => setDeleteTarget(item)}
                            className="inline-flex min-h-[40px] items-center rounded-xl border border-red-200 bg-white px-2.5 text-red-700 hover:bg-red-50"
                            title="Eliminar"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: MOVEMENTS AUDIT */}
      {activeTab === 'movements' && (
        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-4 text-base font-extrabold text-slate-900">
            Últimos movimientos de inventario
          </h3>
          {movements.length === 0 ? (
            <p className="text-sm text-slate-500">Aún no hay movimientos registrados.</p>
          ) : (
            <div className="space-y-2">
              {movements.map((mov) => {
                const isPositive = mov.cantidad > 0;
                return (
                  <div
                    key={mov.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-lg px-2 py-0.5 font-extrabold uppercase ${
                          mov.tipo_movimiento === 'entrada'
                            ? 'bg-emerald-100 text-emerald-900'
                            : mov.tipo_movimiento === 'venta'
                              ? 'bg-teal-100 text-teal-900'
                              : mov.tipo_movimiento === 'salida'
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-slate-200 text-slate-800'
                        }`}
                      >
                        {mov.tipo_movimiento}
                      </span>
                      <span className="font-extrabold text-slate-900">{mov.item_nombre}</span>
                      <span
                        className={`font-extrabold ${
                          isPositive ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {isPositive ? `+${mov.cantidad}` : mov.cantidad}
                      </span>
                      <span className="text-slate-500">
                        (Stock: <span className="font-bold text-slate-700">{mov.stock_resultante}</span>)
                      </span>
                      {mov.motivo && <span className="text-slate-600">• {mov.motivo}</span>}
                    </div>
                    <span className="text-slate-400">
                      {mov.created_by_name ? `${mov.created_by_name} • ` : ''}
                      {mov.created_at}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Create / Edit Item Modal */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-xl overflow-hidden rounded-3xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-lg font-extrabold text-slate-900">
                {editingItem ? 'Editar artículo' : 'Nuevo artículo en inventario'}
              </h3>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveItem(e)} className="space-y-4 p-6">
              <div>
                <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                  Nombre del producto o insumo *
                </label>
                <input
                  type="text"
                  value={nombre}
                  onChange={(e) => setNombre(e.target.value)}
                  required
                  placeholder="Ej. Crema Urea 20% 100ml, Gasas estériles, Antimicótico tópico..."
                  className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Tipo
                  </label>
                  <select
                    value={tipo}
                    onChange={(e) => setTipo(e.target.value as InventoryItemType)}
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  >
                    <option value="producto_venta">Producto de venta</option>
                    <option value="insumo_clinico">Insumo clínico</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Categoría
                  </label>
                  <input
                    type="text"
                    value={categoria}
                    onChange={(e) => setCategoria(e.target.value)}
                    placeholder="Ej. Cremas, Antimicóticos, Material curación"
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Precio venta (MXN)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={precioVenta}
                    onChange={(e) => setPrecioVenta(e.target.value)}
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Costo unitario (MXN)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={costoUnitario}
                    onChange={(e) => setCostoUnitario(e.target.value)}
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Stock actual
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={stockActual}
                    onChange={(e) => setStockActual(e.target.value)}
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Stock referencia (Base)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={stockMinimo}
                    onChange={(e) => setStockMinimo(e.target.value)}
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                  <p className="mt-1 text-[10px] font-semibold text-slate-500">
                    Stock bajo al 5% (≤ {Math.max(1, Math.round(Number(stockMinimo || 0) * 0.05))})
                  </p>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                    Caducidad
                  </label>
                  <input
                    type="date"
                    value={fechaCaducidad}
                    onChange={(e) => setFechaCaducidad(e.target.value)}
                    className="min-h-[46px] w-full rounded-xl border border-slate-300 px-2.5 text-xs font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  disabled={savingItem}
                  onClick={() => setFormOpen(false)}
                  className="min-h-[46px] rounded-xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingItem}
                  className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-emerald-700 px-6 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  <Save className="h-4 w-4" />
                  <span>{savingItem ? 'Guardando...' : 'Guardar artículo'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Stock Adjust Modal */}
      {adjustItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
            <h3 className="text-lg font-extrabold text-slate-900">
              {adjustMode === 'entrada'
                ? 'Registrar entrada de inventario'
                : adjustMode === 'salida'
                  ? 'Registrar salida / uso clínico'
                  : 'Ajustar existencia exacta'}
            </h3>
            <p className="mt-1 text-xs font-medium text-slate-500">
              {adjustItem.nombre} • Stock actual: <strong>{adjustItem.stock_actual}</strong>
            </p>

            <form onSubmit={(e) => void handleConfirmAdjust(e)} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                  {adjustMode === 'ajuste' ? 'Nuevo stock exacto' : 'Cantidad'}
                </label>
                <input
                  type="number"
                  min={adjustMode === 'ajuste' ? '0' : '1'}
                  max={adjustMode === 'salida' ? String(adjustItem.stock_actual) : undefined}
                  step="1"
                  required
                  value={adjustQty}
                  onChange={(e) => setAdjustQty(e.target.value)}
                  className="min-h-[48px] w-full rounded-xl border border-slate-300 px-3.5 text-base font-extrabold text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold uppercase text-slate-500">
                  Motivo (opcional)
                </label>
                <input
                  type="text"
                  value={adjustMotivo}
                  onChange={(e) => setAdjustMotivo(e.target.value)}
                  placeholder={
                    adjustMode === 'entrada'
                      ? 'Ej. Compra a proveedor'
                      : 'Ej. Uso en cabina / merma'
                  }
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={savingAdjust}
                  onClick={() => setAdjustItem(null)}
                  className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingAdjust}
                  className="min-h-[44px] rounded-xl bg-emerald-700 px-5 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  {savingAdjust ? 'Aplicando...' : 'Confirmar movimiento'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
            <h3 className="text-lg font-extrabold text-slate-900">¿Eliminar artículo?</h3>
            <p className="mt-2 text-sm text-slate-600">
              Se eliminará <strong className="text-slate-900">{deleteTarget.nombre}</strong> del
              inventario junto con su historial de movimientos.
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[46px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="min-h-[46px] rounded-xl bg-red-700 px-5 text-sm font-bold text-white hover:bg-red-800"
              >
                {deleting ? 'Eliminando...' : 'Sí, eliminar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
