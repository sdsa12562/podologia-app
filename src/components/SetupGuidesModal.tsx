import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  MessageCircle,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from './ToastProvider';

export type SetupGuideKind = 'whatsapp' | 'confirmafy';

interface SetupGuidesModalProps {
  open: boolean;
  guide: SetupGuideKind;
  onClose: () => void;
}

export interface WhatsAppTemplateSpec {
  id: string;
  ruleTitle: string;
  templateName: string;
  category: string;
  language: string;
  variablesDesc: string;
  bodyText: string;
  exampleText: string;
}

export const WHATSAPP_TEMPLATE_SPECS: WhatsAppTemplateSpec[] = [
  {
    id: 'inactive',
    ruleTitle: '1. Pacientes inactivos (> 3 meses sin consulta)',
    templateName: 'recordatorio_regreso',
    category: 'Marketing (o Utilidad)',
    language: 'Español (MEX) · es_MX',
    variablesDesc: '{{1}} = Nombre del paciente (ej. María)',
    bodyText:
      'Hola {{1}}, te saludamos de Cuidando Tus Pies (Podología Clínica). Hace más de 3 meses que no te vemos en consultorio y queremos cuidar la salud de tus pies. Si deseas agendar tu próxima revisión, responde a este mensaje y con gusto te apartamos un horario.',
    exampleText:
      'Hola María, te saludamos de Cuidando Tus Pies (Podología Clínica). Hace más de 3 meses que no te vemos en consultorio...',
  },
  {
    id: 'diabetes',
    ruleTitle: '2. Control de Pie Diabético (+45 / +60 días)',
    templateName: 'control_pie_diabetico',
    category: 'Utilidad',
    language: 'Español (MEX) · es_MX',
    variablesDesc: '{{1}} = Nombre del paciente · {{2}} = Días sin revisión (ej. 45)',
    bodyText:
      'Hola {{1}}, te escribimos de Cuidando Tus Pies. Han pasado {{2}} días desde tu última revisión podológica. Para el cuidado preventivo del pie diabético recomendamos una valoración periódica. ¿Te gustaría que agendemos tu cita de control esta semana?',
    exampleText:
      'Hola José, te escribimos de Cuidando Tus Pies. Han pasado 45 días desde tu última revisión podológica...',
  },
  {
    id: 'loyalty',
    ruleTitle: '3. Recompensa de Lealtad lista (consulta de cortesía)',
    templateName: 'recompensa_lealtad',
    category: 'Marketing',
    language: 'Español (MEX) · es_MX',
    variablesDesc: '{{1}} = Nombre del paciente (ej. Patricia)',
    bodyText:
      '¡Hola {{1}}! Gracias por tu preferencia en Cuidando Tus Pies. Ya completaste las consultas requeridas de nuestro programa de lealtad y tienes tu consulta de cortesía lista para canjear. Escríbenos para apartar tu horario.',
    exampleText:
      '¡Hola Patricia! Gracias por tu preferencia en Cuidando Tus Pies. Ya completaste las consultas requeridas de nuestro programa de lealtad...',
  },
  {
    id: 'appointment',
    ruleTitle: '4. Recordatorio de cita (24h antes — opcional si no usas Confirmafy)',
    templateName: 'recordatorio_cita_24h',
    category: 'Utilidad',
    language: 'Español (MEX) · es_MX',
    variablesDesc: '{{1}} = Nombre · {{2}} = Fecha (ej. 15 de ene) · {{3}} = Hora (ej. 10:00)',
    bodyText:
      'Hola {{1}}, te recordamos tu cita en Cuidando Tus Pies (Podología Clínica) el día {{2}} a las {{3}}. Por favor confírmanos respondiendo este mensaje si asistirás. ¡Te esperamos!',
    exampleText:
      'Hola Sofía, te recordamos tu cita en Cuidando Tus Pies (Podología Clínica) el día 15 de ene a las 10:00...',
  },
];

function openExternal(url: string) {
  if (window.podologiaAPI?.openExternalUrl) {
    void window.podologiaAPI.openExternalUrl(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function SetupGuidesModal({ open, guide, onClose }: SetupGuidesModalProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  if (!open) return null;

  async function copyText(key: string, text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success(`${label} copiado al portapapeles.`);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 2200);
    } catch {
      toast.error('No se pudo copiar automáticamente. Selecciona el texto y usa Ctrl+C.');
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={
        guide === 'whatsapp'
          ? 'Guía paso a paso para conectar WhatsApp Bot'
          : 'Guía paso a paso para conectar Confirmafy'
      }
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                guide === 'whatsapp'
                  ? 'bg-emerald-100 text-emerald-700'
                  : 'bg-teal-100 text-teal-700'
              }`}
            >
              {guide === 'whatsapp' ? (
                <MessageCircle className="h-5 w-5" />
              ) : (
                <Calendar className="h-5 w-5" />
              )}
            </div>
            <div>
              <h3 className="text-base font-extrabold text-slate-900 sm:text-lg">
                {guide === 'whatsapp'
                  ? 'Guía paso a paso: Conectar WhatsApp Bot (Meta)'
                  : 'Guía paso a paso: Conectar Confirmafy con tu Agenda'}
              </h3>
              <p className="text-xs text-slate-500">
                Explicación sencilla en español — puedes hacerlo tú misma en ~10 minutos desde tu
                laptop.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar guía"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {guide === 'whatsapp' ? (
            <>
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-4 text-xs leading-relaxed text-emerald-950">
                <p className="font-extrabold">¿Cómo funciona y cuánto cuesta?</p>
                <p className="mt-1">
                  El bot usa la <strong>API oficial de WhatsApp Business (Meta)</strong> directamente
                  desde tu computadora, sin intermediarios ni mensualidades extra. Meta cobra solo
                  por cada mensaje enviado (aprox. <strong>$0.35 a $0.85 MXN</strong>). Además,
                  esta app ya trae <strong>límites diarios y mensuales automáticos</strong> y nunca
                  escribe a expedientes antiguos sin consulta.
                </p>
              </div>

              {/* Step 1 */}
              <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-extrabold text-slate-900">
                    Paso 1 · Crear tu cuenta gratuita en Meta WhatsApp Cloud API
                  </h4>
                  <button
                    type="button"
                    onClick={() => openExternal('https://developers.facebook.com/apps/')}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Abrir Meta for Developers</span>
                  </button>
                </div>
                <ol className="mt-2.5 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-slate-700">
                  <li>
                    Entra a <strong>developers.facebook.com</strong> con la cuenta de Facebook de tu
                    clínica y toca <strong>Crear app</strong>.
                  </li>
                  <li>
                    Elige tipo <strong>Negocios (Business)</strong>, ponle nombre{' '}
                    <strong>Cuidando Tus Pies</strong> y selecciónala con tu cuenta comercial de
                    Meta.
                  </li>
                  <li>
                    En la pantalla de la app, busca <strong>WhatsApp</strong> y presiona{' '}
                    <strong>Configurar</strong>.
                  </li>
                  <li>
                    En el menú izquierdo entra a <strong>WhatsApp → Configuración de la API</strong>.
                    Ahí puedes agregar el número telefónico oficial de la clínica (o usar primero el
                    número de prueba gratis de Meta para ensayar).
                  </li>
                </ol>
              </section>

              {/* Step 2: Copy-ready templates */}
              <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-extrabold text-slate-900">
                      Paso 2 · Crear y aprobar las plantillas (copiar y pegar)
                    </h4>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Meta exige aprobar los textos 1 sola vez (normalmente los aprueba en 1–5
                      minutos). En <strong>WhatsApp Manager → Plantillas de mensajes → Crear</strong>
                      , elige idioma <strong>Español (MEX)</strong> y copia exactamente estos textos:
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      openExternal('https://business.facebook.com/wa/manage/message-templates/')
                    }
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Abrir Plantillas en Meta</span>
                  </button>
                </div>

                <div className="mt-3 space-y-3">
                  {WHATSAPP_TEMPLATE_SPECS.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-extrabold text-slate-900">{tpl.ruleTitle}</p>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            Nombre exacto:{' '}
                            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-bold text-emerald-800">
                              {tpl.templateName}
                            </code>{' '}
                            · {tpl.category} · {tpl.language}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void copyText(
                                `name-${tpl.id}`,
                                tpl.templateName,
                                `Nombre "${tpl.templateName}"`
                              )
                            }
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                          >
                            {copiedKey === `name-${tpl.id}` ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>Copiar nombre</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void copyText(
                                `body-${tpl.id}`,
                                tpl.bodyText,
                                `Plantilla "${tpl.templateName}"`
                              )
                            }
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-emerald-700 px-2.5 text-[11px] font-bold text-white hover:bg-emerald-800"
                          >
                            {copiedKey === `body-${tpl.id}` ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>Copiar plantilla</span>
                          </button>
                        </div>
                      </div>
                      <p className="mt-2 rounded-lg bg-slate-50 p-2.5 text-xs leading-relaxed text-slate-800">
                        {tpl.bodyText}
                      </p>
                      <p className="mt-1.5 text-[11px] font-medium text-slate-500">
                        Variables automáticas: {tpl.variablesDesc}
                      </p>
                    </div>
                  ))}
                </div>
              </section>

              {/* Step 3: Phone Number ID + Permanent Token */}
              <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-extrabold text-slate-900">
                    Paso 3 · Copiar tu Phone Number ID y Token Permanente
                  </h4>
                  <button
                    type="button"
                    onClick={() => openExternal('https://business.facebook.com/settings/system-users')}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Abrir Usuarios del Sistema (Meta)</span>
                  </button>
                </div>
                <ol className="mt-2.5 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-slate-700">
                  <li>
                    <strong>Phone Number ID:</strong> En <em>Meta for Developers → WhatsApp →
                    Configuración de la API</em>, copia el número largo debajo de{' '}
                    <strong>Identificador de número de teléfono (Phone Number ID)</strong> (ej.{' '}
                    <code className="rounded bg-white px-1 font-mono">123456789012345</code>).
                  </li>
                  <li>
                    <strong>Token Permanente (muy importante):</strong> El token de la pantalla de
                    inicio solo dura 24 horas. Para no tener que cambiarlo cada día, ve a{' '}
                    <strong>Meta Business Settings → Usuarios → Usuarios del sistema</strong>:
                    <ul className="mt-1 list-disc space-y-1 pl-5">
                      <li>
                        Crea un usuario del sistema (ej. <em>Bot Cuidando Tus Pies</em>, rol Admin).
                      </li>
                      <li>
                        Toca <strong>Asignar activos → Apps → Cuidando Tus Pies</strong> y activa
                        control total.
                      </li>
                      <li>
                        Toca <strong>Generar nuevo token</strong> → elige vencimiento{' '}
                        <strong>Nunca</strong> → marca{' '}
                        <code className="rounded bg-white px-1 font-mono">
                          whatsapp_business_messaging
                        </code>{' '}
                        y{' '}
                        <code className="rounded bg-white px-1 font-mono">
                          whatsapp_business_management
                        </code>
                        .
                      </li>
                      <li>Copia ese token largo (empieza con <code className="font-mono">EAAG...</code>).</li>
                    </ul>
                  </li>
                </ol>
              </section>

              {/* Step 4 */}
              <section className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4">
                <h4 className="flex items-center gap-2 text-sm font-extrabold text-emerald-950">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                  Paso 4 · Probar con tu propio celular y encender el Bot
                </h4>
                <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-emerald-950">
                  <li>
                    Pega el <strong>Phone Number ID</strong> y el <strong>Token Permanente</strong>{' '}
                    en la pestaña <strong>WhatsApp Bot</strong> y presiona{' '}
                    <strong>Guardar conexión</strong>.
                  </li>
                  <li>
                    En <strong>Enviar mensaje de prueba</strong>, escribe{' '}
                    <strong>tu propio número de celular</strong> (10 dígitos) y presiona el botón.
                    Verifica que te llegue a WhatsApp.
                  </li>
                  <li>
                    Revisa <strong>Ver cola de hoy</strong> para confirmar a quién se enviaría y
                    presiona el interruptor superior para cambiar el bot de{' '}
                    <strong>Pausado</strong> a <strong>Activo</strong>.
                  </li>
                </ol>
              </section>
            </>
          ) : (
            <>
              <div className="rounded-2xl border border-teal-200 bg-teal-50/80 p-4 text-xs leading-relaxed text-teal-950">
                <p className="font-extrabold">¿Cómo se conecta Confirmafy con Cuidando Tus Pies?</p>
                <p className="mt-1">
                  Confirmafy funciona directamente sobre tu <strong>Google Calendar</strong>. Solo
                  necesitas pegar aquí el enlace privado de ese mismo Google Calendar una sola vez
                  para que tus citas de Confirmafy aparezcan automáticamente en tu Agenda local y se
                  vinculen con cada expediente.
                </p>
              </div>

              {/* Confirmafy Step 1 */}
              <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-extrabold text-slate-900">
                    Paso 1 · Confirmar tu calendario conectado en Confirmafy
                  </h4>
                  <button
                    type="button"
                    onClick={() => openExternal('https://app.confirmafy.com')}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-teal-300 bg-white px-3 text-xs font-bold text-teal-800 hover:bg-teal-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Abrir Confirmafy</span>
                  </button>
                </div>
                <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-slate-700">
                  <li>
                    Inicia sesión en <strong>app.confirmafy.com</strong> desde tu navegador.
                  </li>
                  <li>
                    Verifica que tu cuenta de <strong>Google Calendar</strong> de la clínica esté
                    conectada y enviando recordatorios de citas correctamente.
                  </li>
                </ol>
              </section>

              {/* Confirmafy Step 2 */}
              <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-extrabold text-slate-900">
                    Paso 2 · Copiar el enlace secreto iCal (.ics) desde Google Calendar
                  </h4>
                  <button
                    type="button"
                    onClick={() => openExternal('https://calendar.google.com/calendar/u/0/r/settings')}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-teal-300 bg-white px-3 text-xs font-bold text-teal-800 hover:bg-teal-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Abrir Configuración de Google Calendar</span>
                  </button>
                </div>
                <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-slate-700">
                  <li>
                    Abre <strong>Google Calendar</strong> en tu laptop (con la misma cuenta Google
                    que usas en Confirmafy).
                  </li>
                  <li>
                    En la barra izquierda, busca tu calendario de citas (ej. <em>Cuidando Tus Pies</em>{' '}
                    o tu nombre), pasa el mouse encima y haz clic en los <strong>3 puntitos (⋮)</strong>{' '}
                    → <strong>Configuración y uso compartido</strong>.
                  </li>
                  <li>
                    Baja hasta la sección <strong>Integrar calendario</strong>.
                  </li>
                  <li>
                    Busca el recuadro llamado{' '}
                    <strong>Dirección secreta en formato iCal</strong> (es un enlace largo que
                    termina en <code className="rounded bg-white px-1 font-mono">.ics</code>) y
                    cópialo completo.
                  </li>
                </ol>
                <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 text-[11px] text-emerald-900">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                  <span>
                    <strong>Privacidad protegida:</strong> Este enlace se guarda solo en tu laptop y
                    se excluye automáticamente si exportas respaldos .zip a una memoria USB.
                  </span>
                </div>
              </section>

              {/* Confirmafy Step 3 */}
              <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <h4 className="text-sm font-extrabold text-slate-900">
                  Paso 3 · Pegar el enlace aquí y sincronizar en 1 clic
                </h4>
                <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-slate-700">
                  <li>
                    Pega ese enlace <code className="rounded bg-white px-1 font-mono">.ics</code> en{' '}
                    <strong>Agenda → botón Confirmafy</strong> (o en{' '}
                    <strong>Configuración → Clínica y Firma → Confirmafy</strong>).
                  </li>
                  <li>
                    Presiona <strong>Guardar enlaces</strong> y luego{' '}
                    <strong>Sincronizar desde Confirmafy ahora</strong>.
                  </li>
                  <li>
                    Todas las citas aparecerán en tu Agenda y se enlazarán automáticamente al
                    expediente de cada paciente por teléfono o nombre.
                  </li>
                  <li>
                    Cuando agendes una cita nueva aquí en la app, toca el botón{' '}
                    <strong>Confirmafy</strong> de la cita para mandarla a Google Calendar con el
                    teléfono listo para que Confirmafy envíe el recordatorio.
                  </li>
                </ol>
              </section>

              {/* Confirmafy Step 4: Avoid double reminders */}
              <div className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs leading-relaxed text-amber-950">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                <div>
                  <p className="font-extrabold">Consejo importante para NO enviar doble recordatorio</p>
                  <p className="mt-1">
                    Si ya usas <strong>Confirmafy</strong> para recordar citas 24 horas antes, deja{' '}
                    <strong>desactivada</strong> la opción{' '}
                    <em>"Recordatorio de cita (24h antes)"</em> dentro de{' '}
                    <strong>Configuración → WhatsApp Bot</strong>. Así Confirmafy recuerda citas
                    próximas y el WhatsApp Bot se encarga solo de{' '}
                    <strong>pacientes inactivos (&gt;3 meses), Pie Diabético y Lealtad 6+1</strong>.
                  </p>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            <BookOpen className="h-4 w-4 text-emerald-600" />
            <span>Puedes volver a abrir esta guía cuando quieras.</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] rounded-xl bg-slate-900 px-5 text-xs font-extrabold text-white hover:bg-slate-800"
          >
            Entendido, cerrar guía
          </button>
        </div>
      </div>
    </div>
  );
}
