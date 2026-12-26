import { Router, type RequestHandler } from 'express';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import {
  computeWhatsAppQueue,
  getRecentWhatsAppLogs,
  runWhatsAppQueueNow,
  sendTestWhatsAppMessage,
  skipQueueCandidate,
  updateWhatsAppBotConfig,
  type WhatsAppRuleType,
} from '../services/whatsappBot';

const router = Router();
router.use(requireAuth);

// Admin-only guard: only Dinorah (podologa) can configure, preview, or trigger automated WhatsApp blasts
router.use((req, res, next) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede configurar o operar el WhatsApp Bot automático.',
    });
    return;
  }
  next();
});

const VALID_RULES = new Set<WhatsAppRuleType>([
  'inactive',
  'diabetes',
  'loyalty',
  'appointment_24h',
]);

/**
 * GET /api/whatsapp-bot/status
 * Returns masked configuration, quota/cost stats, today's live candidate queue preview, and delivery log.
 */
router.get('/status', (_req, res) => {
  const { config, stats, queue } = computeWhatsAppQueue();
  const logs = getRecentWhatsAppLogs(60);
  res.json({ config, stats, queue, logs });
});

/**
 * PUT /api/whatsapp-bot/config
 * Saves Meta Cloud API credentials, template names, audience rules, and safety/cost caps.
 */
router.put('/config', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const { changed } = updateWhatsAppBotConfig(body);

  if (changed.length > 0) {
    logActivity({
      user: req.user,
      module: 'auth',
      action: 'whatsapp_config_update',
      summary: `Actualizó configuración de WhatsApp Bot (${changed.slice(0, 8).join(', ')})`,
    });
  }

  const { config, stats, queue } = computeWhatsAppQueue();
  const logs = getRecentWhatsAppLogs(60);
  res.json({ config, stats, queue, logs });
});

/**
 * POST /api/whatsapp-bot/test
 * Sends 1 test template message to a chosen phone number so Dinorah can verify Meta API before enabling auto-send.
 */
router.post('/test', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const toPhone = typeof body.phone === 'string' ? body.phone.trim() : '';
    const templateName = typeof body.template_name === 'string' ? body.template_name.trim() : undefined;
    const sampleName = typeof body.sample_name === 'string' ? body.sample_name.trim() : undefined;

    const result = await sendTestWhatsAppMessage(
      { toPhone, templateName, sampleName },
      req.user
    );
    const logs = getRecentWhatsAppLogs(60);
    if (!result.ok) {
      res.status(400).json({ ...result, logs });
      return;
    }
    res.json({ ...result, logs });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/whatsapp-bot/queue/skip
 * Marks a queued patient as skipped for the current reminder cycle so they are not messaged.
 */
router.post('/queue/skip', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patientId = Number(body.patient_id);
  const ruleType = String(body.rule_type || '') as WhatsAppRuleType;
  const cycleKey = typeof body.cycle_key === 'string' ? body.cycle_key.trim() : '';
  const patientName = typeof body.patient_name === 'string' ? body.patient_name.trim() : 'Paciente';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const templateName = typeof body.template_name === 'string' ? body.template_name.trim() : '';

  if (!Number.isInteger(patientId) || patientId <= 0 || !VALID_RULES.has(ruleType) || !cycleKey) {
    res.status(400).json({ error: 'Datos inválidos para omitir el elemento de la cola.' });
    return;
  }

  skipQueueCandidate(
    {
      patient_id: patientId,
      patient_name: patientName,
      phone,
      rule_type: ruleType,
      cycle_key: cycleKey,
      template_name: templateName,
    },
    req.user
  );

  const { config, stats, queue } = computeWhatsAppQueue();
  const logs = getRecentWhatsAppLogs(60);
  res.json({ config, stats, queue, logs });
});

/**
 * POST /api/whatsapp-bot/send-now (and alias POST /api/whatsapp-bot/run-now)
 * Manually dispatches today's eligible queue (strictly honoring global bot pause, daily/monthly caps, and duplicate lock).
 */
const handleRunQueueNow: RequestHandler = async (req, res, next) => {
  try {
    const result = await runWhatsAppQueueNow({ manual: true, user: req.user });
    const { config, stats, queue } = computeWhatsAppQueue();
    const logs = getRecentWhatsAppLogs(60);
    if (result.paused) {
      res.status(409).json({ ...result, config, stats, queue, logs });
      return;
    }
    if (result.error) {
      res.status(400).json({ ...result, config, stats, queue, logs });
      return;
    }
    res.json({ ...result, config, stats, queue, logs });
  } catch (err) {
    next(err);
  }
};

router.post('/send-now', handleRunQueueNow);
router.post('/run-now', handleRunQueueNow);

export default router;
