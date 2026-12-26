import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Loader2,
  MessageCircle,
  Play,
  Power,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  SkipForward,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import type {
  WhatsAppBotConfig,
  WhatsAppBotStatusResponse,
  WhatsAppInactiveScope,
  WhatsAppQueueCandidate,
} from '../types';
import { SetupGuidesModal } from './SetupGuidesModal';
import { toast } from './ToastProvider';
import { getLoyaltyThreshold, subscribeLoyaltyThreshold } from '../utils/appPrefs';

interface WhatsAppBotPanelProps {
  onEnabledChange?: (enabled: boolean) => void;
}

const RULE_BADGE_STYLES: Record<string, string> = {
  appointment_24h: 'bg-sky-100 text-sky-900 border-sky-200',
  diabetes: 'bg-rose-100 text-rose-900 border-rose-200',
  loyalty: 'bg-amber-100 text-amber-950 border-amber-300',
  inactive: 'bg-emerald-100 text-emerald-900 border-emerald-200',
  test: 'bg-slate-100 text-slate-700 border-slate-200',
};

function formatLogDate(iso: string): string {
  try {
    const d = new Date(iso.replace(' ', 'T'));
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('es-MX', {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function WhatsAppBotPanel({ onEnabledChange }: WhatsAppBotPanelProps) {
  const [data, setData] = useState<WhatsAppBotStatusResponse | null>(null);
  const [loyaltyThreshold, setLoyaltyThresholdState] = useState<number>(() =>
    getLoyaltyThreshold()
  );
  useEffect(() => subscribeLoyaltyThreshold(setLoyaltyThresholdState), []);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Connection form drafts
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [apiTokenDraft, setApiTokenDraft] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [language, setLanguage] = useState('es_MX');
  const [tplInactive, setTplInactive] = useState('recordatorio_regreso');
  const [tplDiabetes, setTplDiabetes] = useState('control_pie_diabetico');
  const [tplLoyalty, setTplLoyalty] = useState('recompensa_lealtad');
  const [tplAppointment, setTplAppointment] = useState('recordatorio_cita_24h');

  // Test message form
  const [testPhone, setTestPhone] = useState('');
  const [testTemplate, setTestTemplate] = useState('recordatorio_regreso');
  const [sendingTest, setSendingTest] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  // Queue & Send Now state
  const [showQueuePreview, setShowQueuePreview] = useState(true);
  const [skippingKey, setSkippingKey] = useState<string | null>(null);
  const [sendingQueue, setSendingQueue] = useState(false);
  const [confirmSendNow, setConfirmSendNow] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  const hydrateFromStatus = useCallback(
    (res: WhatsAppBotStatusResponse, resetDrafts = false) => {
      setData(res);
      onEnabledChange?.(res.config.enabled);
      if (resetDrafts) {
        setPhoneNumberId(res.config.phone_number_id);
        setLanguage(res.config.language);
        setTplInactive(res.config.tpl_inactive);
        setTplDiabetes(res.config.tpl_diabetes);
        setTplLoyalty(res.config.tpl_loyalty);
        setTplAppointment(res.config.tpl_appointment);
        setTestTemplate((curr) => curr || res.config.tpl_inactive || 'hello_world');
      }
    },
    [onEnabledChange]
  );

  const loadStatus = useCallback(
    async (resetDrafts = false) => {
      setLoading(true);
      try {
        const res = await apiClient.getWhatsAppBotStatus();
        hydrateFromStatus(res, resetDrafts);
      } catch (err) {
        toast.error(
          err instanceof Error
            ? err.message
            : 'No se pudo cargar la configuración del WhatsApp Bot.'
        );
      } finally {
        setLoading(false);
      }
    },
    [hydrateFromStatus]
  );

  useEffect(() => {
    void loadStatus(true);
  }, [loadStatus]);

  async function savePartialConfig(
    partial: Partial<WhatsAppBotConfig> & { api_token?: string },
    successMessage?: string
  ) {
    setSaving(true);
    try {
      const res = await apiClient.updateWhatsAppBotConfig(partial);
      hydrateFromStatus(res, false);
      if (successMessage) {
        toast.success(successMessage);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo guardar el ajuste.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveConnection(event: React.FormEvent) {
    event.preventDefault();
    const payload: Partial<WhatsAppBotConfig> & { api_token?: string } = {
      phone_number_id: phoneNumberId.trim(),
      language: language.trim() || 'es_MX',
      tpl_inactive: tplInactive.trim() || 'recordatorio_regreso',
      tpl_diabetes: tplDiabetes.trim() || 'control_pie_diabetico',
      tpl_loyalty: tplLoyalty.trim() || 'recompensa_lealtad',
      tpl_appointment: tplAppointment.trim() || 'recordatorio_cita_24h',
    };
    if (apiTokenDraft.trim()) {
      payload.api_token = apiTokenDraft.trim();
    }
    await savePartialConfig(
      payload,
      'Conexión y plantillas de WhatsApp Bot guardadas correctamente.'
    );
    setApiTokenDraft('');
  }

  async function handleClearToken() {
    await savePartialConfig(
      { api_token: '', enabled: false },
      'Token de Meta eliminado y Bot Automático pausado.'
    );
    setApiTokenDraft('');
  }

  async function handleSendTest(event: React.FormEvent) {
    event.preventDefault();
    setTestFeedback(null);
    if (!testPhone.trim()) {
      setTestFeedback({
        type: 'error',
        text: 'Escribe tu número de celular (10 dígitos) para recibir el mensaje de prueba.',
      });
      return;
    }
    setSendingTest(true);
    try {
      const res = await apiClient.sendWhatsAppBotTest({
        phone: testPhone.trim(),
        template_name: testTemplate.trim() || 'hello_world',
        sample_name: 'Dinorah',
      });
      setData((prev) => (prev ? { ...prev, logs: res.logs } : prev));
      if (res.isHeld || res.providerStatus === 'held_for_quality_assessment') {
        setTestFeedback({
          type: 'warning',
          text: `En revisión de Meta (held_for_quality_assessment): Meta retuvo temporalmente el mensaje para +${res.phone} para evaluación de calidad y aún no ha sido entregado. Revisa tu cuenta de Meta o tu WhatsApp antes de activar el bot.`,
        });
        toast.warning(
          'Mensaje de prueba retenido por Meta para evaluación de calidad (aún no entregado).'
        );
      } else {
        setTestFeedback({
          type: 'success',
          text: `Solicitud aceptada por Meta para +${res.phone} usando "${res.templateName}". Verifica que el mensaje realmente llegue a tu celular antes de activar el bot.`,
        });
        toast.info('Solicitud aceptada por Meta. Verifica que llegue a tu WhatsApp.');
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'No se pudo enviar el mensaje de prueba.';
      setTestFeedback({ type: 'error', text: msg });
      toast.error(msg);
      void loadStatus(false);
    } finally {
      setSendingTest(false);
    }
  }

  async function handleSkipCandidate(item: WhatsAppQueueCandidate) {
    const key = `${item.patient_id}-${item.cycle_key}`;
    setSkippingKey(key);
    try {
      const res = await apiClient.skipWhatsAppQueueItem({
        patient_id: item.patient_id,
        patient_name: item.patient_name,
        phone: item.phone_e164,
        rule_type: item.rule_type,
        cycle_key: item.cycle_key,
        template_name: item.template_name,
      });
      hydrateFromStatus(res, false);
      toast.success(`Omitido: ${item.patient_name} no recibirá este aviso en el ciclo actual.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo omitir este paciente.');
    } finally {
      setSkippingKey(null);
    }
  }

  async function handleSendQueueNow() {
    setSendingQueue(true);
    setConfirmSendNow(false);
    try {
      const res = await apiClient.runWhatsAppBotNow();
      hydrateFromStatus(res, false);
      const heldCount = res.held ?? 0;
      if ((res.sent > 0 || heldCount > 0) && res.failed === 0) {
        toast.success(
          heldCount > 0
            ? `¡Listo! ${res.sent} enviado(s) y ${heldCount} en revisión de calidad por Meta.`
            : `¡Listo! Se enviaron ${res.sent} recordatorio(s) por WhatsApp.`
        );
      } else if ((res.sent > 0 || heldCount > 0) && res.failed > 0) {
        toast.info(
          `Se procesaron ${res.sent + heldCount} mensaje(s) y ${res.failed} tuvieron error. Revisa el historial abajo.`
        );
      } else if (res.failed > 0) {
        toast.error(
          `No se entregaron ${res.failed} mensaje(s). Revisa el detalle del error en el historial.`
        );
      } else {
        toast.info('No había mensajes pendientes por enviar dentro del límite diario.');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo enviar la cola de WhatsApp.');
    } finally {
      setSendingQueue(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-10 text-sm font-semibold text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin text-emerald-600" />
        <span>Cargando WhatsApp Bot y cola de recordatorios...</span>
      </div>
    );
  }

  const config = data?.config;
  const stats = data?.stats;
  const queue = data?.queue ?? [];
  const logs = data?.logs ?? [];
  const isConnected = Boolean(config?.phone_number_id && config?.has_api_token);

  return (
    <div className="space-y-5">
      {/* Top Master Banner + Setup Guide Button */}
      <section className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <MessageCircle className="h-5 w-5 text-emerald-700" />
              <h3 className="text-base font-extrabold text-slate-900">
                WhatsApp Bot Automático (Meta Cloud API)
              </h3>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                  config?.enabled
                    ? 'bg-emerald-700 text-white'
                    : 'bg-slate-200 text-slate-700'
                }`}
              >
                <span
                  className={`keep-circle h-1.5 w-1.5 rounded-full ${
                    config?.enabled ? 'bg-emerald-200' : 'bg-slate-500'
                  }`}
                />
                {config?.enabled ? 'ACTIVO' : 'PAUSADO'}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Envía recordatorios inteligentes de seguimiento desde tu propio número de WhatsApp
              Business, con límites diarios/mensuales y protección para expedientes antiguos.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3.5 text-xs font-extrabold text-emerald-900 shadow-sm hover:bg-emerald-100"
            >
              <BookOpen className="h-4 w-4 text-emerald-700" />
              <span>Guía paso a paso</span>
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadStatus(false)}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
              title="Actualizar cola y estadísticas"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              disabled={saving || (!config?.enabled && !isConnected)}
              onClick={() =>
                void savePartialConfig(
                  { enabled: !config?.enabled },
                  !config?.enabled
                    ? 'Bot Automático de WhatsApp ACTIVADO.'
                    : 'Bot Automático de WhatsApp PAUSADO.'
                )
              }
              title={
                !isConnected && !config?.enabled
                  ? 'Primero guarda tu Phone Number ID y Token de Meta abajo'
                  : 'Encender o pausar envíos automáticos'
              }
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl px-4 text-xs font-extrabold shadow-sm transition disabled:opacity-50 ${
                config?.enabled
                  ? 'bg-amber-600 text-white hover:bg-amber-700'
                  : 'bg-emerald-700 text-white hover:bg-emerald-800'
              }`}
            >
              <Power className="h-4 w-4" />
              <span>{config?.enabled ? 'Pausar bot' : 'Activar bot'}</span>
            </button>
          </div>
        </div>

        {/* Live Quota & Cost KPI Strip */}
        {stats && (
          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-xl border border-emerald-200/80 bg-white p-3">
              <p className="text-[11px] font-semibold text-slate-500">Enviados este mes</p>
              <p className="mt-0.5 text-lg font-extrabold tabular-nums text-slate-900">
                {stats.sent_this_month}{' '}
                <span className="text-xs font-semibold text-slate-400">/ {stats.monthly_cap}</span>
              </p>
              <p className="text-[10px] text-slate-500">
                Costo aprox. mes: ${stats.estimated_month_cost_mxn.toFixed(2)} MXN
              </p>
            </div>

            <div className="rounded-xl border border-emerald-200/80 bg-white p-3">
              <p className="text-[11px] font-semibold text-slate-500">Enviados hoy</p>
              <p className="mt-0.5 text-lg font-extrabold tabular-nums text-slate-900">
                {stats.sent_today}{' '}
                <span className="text-xs font-semibold text-slate-400">/ {stats.daily_cap}</span>
              </p>
              <p className="text-[10px] text-slate-500">
                Disponibles hoy: {stats.remaining_today}
              </p>
            </div>

            <div className="rounded-xl border border-emerald-200/80 bg-white p-3">
              <p className="text-[11px] font-semibold text-slate-500">En cola hoy</p>
              <p className="mt-0.5 text-lg font-extrabold tabular-nums text-emerald-800">
                {stats.queued_for_today}{' '}
                {stats.queued_eligible_total > stats.queued_for_today && (
                  <span className="text-xs font-semibold text-slate-400">
                    (de {stats.queued_eligible_total})
                  </span>
                )}
              </p>
              <p className="text-[10px] text-slate-500">
                Costo aprox. hoy: ${stats.estimated_today_cost_mxn.toFixed(2)} MXN
              </p>
            </div>

            <div className="rounded-xl border border-emerald-200/80 bg-white p-3">
              <p className="text-[11px] font-semibold text-slate-500">Horario automático</p>
              <p className="mt-0.5 flex items-center gap-1 text-xs font-extrabold text-slate-800">
                <Clock className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                <span>{stats.in_schedule_window ? 'En ventana' : 'En espera'}</span>
              </p>
              <p className="mt-0.5 text-[10px] leading-tight text-slate-500">
                {stats.schedule_note}
              </p>
            </div>
          </div>
        )}

        {config?.paused_by_restore && !config?.enabled && (
          <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <p className="font-extrabold">
                Bot pausado automáticamente por seguridad tras restaurar un respaldo
              </p>
              <p className="mt-0.5 leading-relaxed text-amber-900">
                Se conservaron las exclusiones de WhatsApp de tus pacientes y el historial reciente
                de envíos para evitar reenvíos duplicados. Revisa la cola antes de volver a
                activarlo.
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Card 1: Meta Cloud API Connection & Template Names */}
      <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-extrabold text-slate-900">
              1. Conexión Meta WhatsApp Cloud API y plantillas
            </h4>
            <p className="text-xs text-slate-500">
              ¿Primera vez? Toca{' '}
              <button
                type="button"
                onClick={() => setGuideOpen(true)}
                className="font-bold text-emerald-700 underline hover:text-emerald-800"
              >
                Guía paso a paso
              </button>{' '}
              para copiar los textos listos de las plantillas y saber dónde obtener estos datos.
            </p>
          </div>
          {config?.has_api_token && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Token guardado localmente
            </span>
          )}
        </div>

        <form onSubmit={(e) => void handleSaveConnection(e)} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Phone Number ID (Meta)
              </label>
              <input
                type="text"
                value={phoneNumberId}
                onChange={(e) => setPhoneNumberId(e.target.value)}
                placeholder="Ej. 123456789012345"
                className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Token Permanente de Meta
              </label>
              <div className="relative flex items-center">
                <input
                  type={showToken ? 'text' : 'password'}
                  value={apiTokenDraft}
                  onChange={(e) => setApiTokenDraft(e.target.value)}
                  placeholder={
                    config?.has_api_token
                      ? '•••••••••• (deja vacío para conservar)'
                      : 'Pega tu token EAAG...'
                  }
                  className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white pl-3 pr-9 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  className="absolute right-2.5 text-slate-400 hover:text-slate-700"
                  aria-label="Mostrar u ocultar token"
                >
                  {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Idioma de plantillas
              </label>
              <input
                type="text"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                placeholder="es_MX"
                className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-600">
                Plantilla · Inactivos (&gt;3 meses)
              </label>
              <input
                type="text"
                value={tplInactive}
                onChange={(e) => setTplInactive(e.target.value)}
                className="min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-600">
                Plantilla · Pie Diabético
              </label>
              <input
                type="text"
                value={tplDiabetes}
                onChange={(e) => setTplDiabetes(e.target.value)}
                className="min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-600">
                Plantilla · Recompensa Lealtad {loyaltyThreshold}+1
              </label>
              <input
                type="text"
                value={tplLoyalty}
                onChange={(e) => setTplLoyalty(e.target.value)}
                className="min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-600">
                Plantilla · Recordatorio de cita (24h)
              </label>
              <input
                type="text"
                value={tplAppointment}
                onChange={(e) => setTplAppointment(e.target.value)}
                className="min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
              El token se excluye automáticamente de los respaldos .zip en USB y se conserva en tu
              laptop al restaurar.
            </span>
            <div className="flex items-center gap-2">
              {config?.has_api_token && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleClearToken()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3 text-xs font-bold text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Borrar token</span>
                </button>
              )}
              <button
                type="submit"
                disabled={saving}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-50"
              >
                <Save className="h-4 w-4" />
                <span>{saving ? 'Guardando...' : 'Guardar conexión'}</span>
              </button>
            </div>
          </div>
        </form>
      </section>

      {/* Card 2: Send 1 Test Message */}
      <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
        <div className="mb-3 flex items-center gap-2">
          <Send className="h-4 w-4 text-emerald-600" />
          <div>
            <h4 className="text-sm font-extrabold text-slate-900">
              2. Enviar mensaje de prueba antes de activar
            </h4>
            <p className="text-xs text-slate-500">
              Escribe tu propio número de WhatsApp para comprobar que tus credenciales y plantilla
              funcionan correctamente.
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleSendTest(e)} className="flex flex-col gap-2.5 sm:flex-row">
          <input
            type="text"
            value={testPhone}
            onChange={(e) => setTestPhone(e.target.value)}
            placeholder="Tu celular (10 dígitos, ej. 6272797509)"
            className="min-h-[42px] flex-1 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-900"
          />
          <select
            value={testTemplate}
            onChange={(e) => setTestTemplate(e.target.value)}
            className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800"
          >
            <option value={tplInactive || 'recordatorio_regreso'}>
              Plantilla Inactivos ({tplInactive || 'recordatorio_regreso'})
            </option>
            <option value={tplDiabetes || 'control_pie_diabetico'}>
              Plantilla Diabetes ({tplDiabetes || 'control_pie_diabetico'})
            </option>
            <option value={tplLoyalty || 'recompensa_lealtad'}>
              Plantilla Lealtad ({tplLoyalty || 'recompensa_lealtad'})
            </option>
            <option value={tplAppointment || 'recordatorio_cita_24h'}>
              Plantilla Cita 24h ({tplAppointment || 'recordatorio_cita_24h'})
            </option>
            <option value="hello_world">hello_world (prueba inicial de Meta)</option>
          </select>
          <button
            type="submit"
            disabled={sendingTest || !isConnected}
            className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 text-xs font-extrabold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {sendingTest ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            <span>{sendingTest ? 'Enviando...' : 'Enviar mensaje de prueba'}</span>
          </button>
        </form>

        {testFeedback && (
          <div
            className={`mt-3 rounded-xl border px-3.5 py-2.5 text-xs font-bold ${
              testFeedback.type === 'success'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                : testFeedback.type === 'warning'
                  ? 'border-amber-300 bg-amber-50 text-amber-950'
                  : 'border-red-300 bg-red-50 text-red-800'
            }`}
          >
            {testFeedback.text}
          </div>
        )}
      </section>

      {/* Card 3: Target Audience Rules */}
      {config && (
        <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
          <div className="mb-3 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-600" />
            <div>
              <h4 className="text-sm font-extrabold text-slate-900">
                3. ¿A qué pacientes enviar recordatorios?
              </h4>
              <p className="text-xs text-slate-500">
                Activa o desactiva cada regla de forma independiente.
              </p>
            </div>
          </div>

          <div className="space-y-3">
            {/* Rule A: Inactive (>3 months) */}
            <div className="rounded-xl border border-slate-200 bg-white p-3.5">
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={config.rule_inactive}
                  onChange={(e) =>
                    void savePartialConfig({ rule_inactive: e.target.checked })
                  }
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-700"
                />
                <div className="min-w-0 flex-1">
                  <span className="text-xs font-extrabold text-slate-900">
                    Pacientes inactivos (&gt; 3 meses sin consulta)
                  </span>
                  <p className="text-[11px] text-slate-500">
                    Invita cordialmente a regresar a quienes llevan más de 90 días sin visita.
                  </p>
                </div>
              </label>

              {config.rule_inactive && (
                <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-slate-100 pt-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-slate-600">
                      Alcance de pacientes inactivos
                    </label>
                    <select
                      disabled={saving}
                      value={config.inactive_scope}
                      onChange={(e) =>
                        void savePartialConfig({
                          inactive_scope: e.target.value as WhatsAppInactiveScope,
                        })
                      }
                      className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 text-xs font-bold text-slate-800"
                    >
                      <option value="vip_recurrent">Solo VIP y Recurrentes (recomendado)</option>
                      <option value="all_1y">Todos con consulta en el último año</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-slate-600">
                      Máximo de avisos por paciente
                    </label>
                    <select
                      disabled={saving}
                      value={config.inactive_max_attempts}
                      onChange={(e) =>
                        void savePartialConfig({
                          inactive_max_attempts: Number(e.target.value) >= 2 ? 2 : 1,
                        })
                      }
                      className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 text-xs font-bold text-slate-800"
                    >
                      <option value={1}>1 aviso (a los 90 días y luego detener)</option>
                      <option value={2}>2 avisos (a los 90 y 180 días, luego detener)</option>
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* Rule B: Diabetes */}
            <div className="rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex flex-1 cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    disabled={saving}
                    checked={config.rule_diabetes}
                    onChange={(e) =>
                      void savePartialConfig({ rule_diabetes: e.target.checked })
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-700"
                  />
                  <div>
                    <span className="text-xs font-extrabold text-slate-900">
                      Pacientes con Diabetes sin revisión preventiva
                    </span>
                    <p className="text-[11px] text-slate-500">
                      Prioriza el seguimiento clínico del pie diabético cuando superan el lapso.
                    </p>
                  </div>
                </label>
                {config.rule_diabetes && (
                  <select
                    disabled={saving}
                    value={config.diabetes_days}
                    onChange={(e) =>
                      void savePartialConfig({
                        diabetes_days: Number(e.target.value) >= 60 ? 60 : 45,
                      })
                    }
                    className="min-h-[36px] rounded-lg border border-slate-300 bg-slate-50 px-2.5 text-xs font-bold text-slate-800"
                  >
                    <option value={45}>Cada +45 días</option>
                    <option value={60}>Cada +60 días</option>
                  </select>
                )}
              </div>
            </div>

            {/* Rule C: Loyalty 6+1 */}
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
              <input
                type="checkbox"
                disabled={saving}
                checked={config.rule_loyalty}
                onChange={(e) =>
                  void savePartialConfig({ rule_loyalty: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-700"
              />
              <div>
                <span className="text-xs font-extrabold text-slate-900">
                  Recompensa Lealtad {loyaltyThreshold}+1 lista ({loyaltyThreshold + 1}ª consulta
                  gratis)
                </span>
                <p className="text-[11px] text-slate-500">
                  Avisa automáticamente cuando un paciente completa {loyaltyThreshold} consultas y
                  tiene su cortesía disponible.
                </p>
              </div>
            </label>

            {/* Rule D: 24h Appointment reminder (with Confirmafy warning) */}
            <div className="rounded-xl border border-slate-200 bg-white p-3.5">
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={config.rule_appointment}
                  onChange={(e) =>
                    void savePartialConfig({ rule_appointment: e.target.checked })
                  }
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-700"
                />
                <div className="min-w-0 flex-1">
                  <span className="text-xs font-extrabold text-slate-900">
                    Recordatorio de cita (24h antes)
                  </span>
                  <p className="mt-1 flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-950">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                    <span>
                      Desactiva si ya usas Confirmafy para no enviar doble recordatorio.
                    </span>
                  </p>
                </div>
              </label>
            </div>
          </div>
        </section>
      )}

      {/* Card 4: Cost & Safety Guards */}
      {config && (
        <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
          <div className="mb-3 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <div>
              <h4 className="text-sm font-extrabold text-slate-900">
                4. Límites de costo y protección al migrar expedientes
              </h4>
              <p className="text-xs text-slate-500">
                Controla exactamente cuánto se envía por día y por mes para evitar envíos masivos
                accidentales.
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5">
              <input
                type="checkbox"
                disabled={saving}
                checked={config.require_visit}
                onChange={(e) =>
                  void savePartialConfig({ require_visit: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-700"
              />
              <div>
                <span className="text-xs font-extrabold text-slate-900">
                  Requerir al menos 1 consulta registrada (recomendado)
                </span>
                <p className="text-[11px] text-slate-600">
                  Protege tus ~700 carpetas antiguas al importarlas o escanearlas con OCR: ningún
                  expediente sin consulta registrada en la app recibirá mensajes automáticos.
                </p>
              </div>
            </label>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <label className="block text-[11px] font-bold text-slate-600">Límite diario</label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  disabled={saving}
                  value={config.daily_cap}
                  onChange={(e) =>
                    void savePartialConfig({ daily_cap: Math.max(1, Number(e.target.value) || 10) })
                  }
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-300 px-2.5 text-sm font-extrabold tabular-nums text-slate-900"
                />
                <span className="text-[10px] text-slate-400">mensajes / día</span>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <label className="block text-[11px] font-bold text-slate-600">
                  Límite mensual
                </label>
                <input
                  type="number"
                  min={1}
                  max={2000}
                  disabled={saving}
                  value={config.monthly_cap}
                  onChange={(e) =>
                    void savePartialConfig({
                      monthly_cap: Math.max(1, Number(e.target.value) || 80),
                    })
                  }
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-300 px-2.5 text-sm font-extrabold tabular-nums text-slate-900"
                />
                <span className="text-[10px] text-slate-400">mensajes / mes</span>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <label className="block text-[11px] font-bold text-slate-600">
                  Hora de envío
                </label>
                <select
                  disabled={saving}
                  value={config.send_hour}
                  onChange={(e) =>
                    void savePartialConfig({ send_hour: Number(e.target.value) || 10 })
                  }
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-extrabold text-slate-900"
                >
                  {[8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map((h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, '0')}:00 h
                    </option>
                  ))}
                </select>
                <span className="text-[10px] text-slate-400">hora local</span>
              </div>

              <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-3">
                <span className="text-[11px] font-bold text-slate-600">Días permitidos</span>
                <label className="mt-1 flex cursor-pointer items-center gap-2 text-xs font-bold text-slate-800">
                  <input
                    type="checkbox"
                    disabled={saving}
                    checked={!config.allow_sundays}
                    onChange={(e) =>
                      void savePartialConfig({ allow_sundays: !e.target.checked })
                    }
                    className="h-4 w-4 rounded border-slate-300 accent-emerald-700"
                  />
                  <span>Solo Lun–Sáb</span>
                </label>
                <span className="text-[10px] text-slate-400">Nunca domingos</span>
              </div>
            </div>

            <p className="rounded-xl bg-white px-3.5 py-2 text-[11px] text-slate-500">
              <strong>Exclusiones automáticas siempre activas:</strong> expedientes archivados,
              fuera de competencia, pacientes con cita próxima programada, teléfonos inválidos y
              expedientes marcados con <em>"No enviar recordatorios automáticos de WhatsApp"</em>.
            </p>
          </div>
        </section>
      )}

      {/* Card 5: Live Queue Preview & Manual Dispatch */}
      <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-extrabold text-slate-900">
              5. Cola de hoy ({stats?.queued_for_today ?? 0} listos · {queue.length} elegibles)
            </h4>
            <p className="text-xs text-slate-500">
              Revisa exactamente a quién se enviará y omite a cualquier paciente antes de enviar.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowQueuePreview((v) => !v)}
              className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              {showQueuePreview ? 'Ocultar cola' : 'Ver cola de hoy'}
            </button>
            <button
              type="button"
              disabled={sendingQueue || !isConnected || (stats?.queued_for_today ?? 0) === 0}
              onClick={() => setConfirmSendNow(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-50"
            >
              {sendingQueue ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span>{sendingQueue ? 'Enviando cola...' : 'Enviar cola ahora'}</span>
            </button>
          </div>
        </div>

        {confirmSendNow && stats && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950">
            <div>
              <p className="font-extrabold">
                ¿Confirmar envío manual de {stats.queued_for_today} recordatorio(s) ahora?
              </p>
              <p className="text-[11px]">
                Costo estimado Meta: ~${stats.estimated_today_cost_mxn.toFixed(2)} MXN. Nadie
                recibirá mensajes duplicados en el mismo ciclo.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmSendNow(false)}
                className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={sendingQueue}
                onClick={() => void handleSendQueueNow()}
                className="min-h-[36px] rounded-lg bg-emerald-700 px-3.5 text-xs font-extrabold text-white hover:bg-emerald-800"
              >
                Sí, enviar ahora
              </button>
            </div>
          </div>
        )}

        {showQueuePreview && (
          queue.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-5 text-center text-xs text-slate-500">
              No hay pacientes pendientes en la cola hoy con las reglas actuales.
            </div>
          ) : (
            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
              {queue.map((item) => {
                const key = `${item.patient_id}-${item.cycle_key}`;
                return (
                  <div
                    key={key}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white px-3.5 py-2.5 ${
                      item.blocked_by_cap ? 'border-slate-200 opacity-65' : 'border-emerald-200/80'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-extrabold text-slate-900">
                          {item.patient_name}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                            RULE_BADGE_STYLES[item.rule_type] || RULE_BADGE_STYLES.inactive
                          }`}
                        >
                          {item.rule_label}
                        </span>
                        {item.blocked_by_cap && (
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                            Pasa a mañana (límite)
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {item.reason} · Tel: <span className="font-mono">{item.phone_raw}</span> ·
                        Plantilla: <span className="font-mono">{item.template_name}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={skippingKey === key}
                      onClick={() => void handleSkipCandidate(item)}
                      className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      title="Omitir a este paciente en el ciclo actual"
                    >
                      <SkipForward className="h-3.5 w-3.5" />
                      <span>{skippingKey === key ? '...' : 'Omitir'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )
        )}
      </section>

      {/* Card 6: Recent Delivery Log */}
      <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
        <h4 className="mb-3 text-sm font-extrabold text-slate-900">
          6. Historial reciente de envíos ({logs.length})
        </h4>
        {logs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-5 text-center text-xs text-slate-500">
            Aún no hay registros de envío. Envía un mensaje de prueba arriba para verificar la
            conexión.
          </div>
        ) : (
          <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
            {logs.map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                        log.status === 'sent' || log.status === 'delivered'
                          ? 'bg-emerald-100 text-emerald-800'
                          : log.status === 'held' || log.status === 'pending'
                            ? 'bg-amber-100 text-amber-800'
                            : log.status === 'error'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {log.status === 'delivered'
                        ? 'Entregado'
                        : log.status === 'sent'
                          ? 'Enviado'
                          : log.status === 'held'
                            ? 'En revisión (Meta)'
                            : log.status === 'pending'
                              ? 'Pendiente'
                              : log.status === 'error'
                                ? 'Error'
                                : 'Omitido'}
                    </span>
                    <span className="font-bold text-slate-900">{log.patient_name}</span>
                    <span className="font-mono text-[11px] text-slate-500">+{log.phone}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                      {log.template_name}
                    </span>
                  </div>
                  {log.error_message && (
                    <p
                      className={`mt-0.5 text-[11px] ${
                        log.status === 'error' ? 'font-semibold text-red-700' : 'text-slate-500'
                      }`}
                    >
                      {log.error_message}
                    </p>
                  )}
                </div>
                <span className="shrink-0 text-[11px] font-medium text-slate-400">
                  {formatLogDate(log.sent_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <SetupGuidesModal
        open={guideOpen}
        guide="whatsapp"
        onClose={() => setGuideOpen(false)}
      />
    </div>
  );
}
