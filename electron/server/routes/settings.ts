import { Router } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import {
  createBackupZip,
  getBackupsDir,
  getStorageStats,
  listLocalBackups,
  restoreFromBackupZip,
} from '../backup';
import { getDb, getSetting, setSetting } from '../db';

const router = Router();
router.use(requireAuth);

const VALID_THEMES = new Set(['light', 'dark']);
const VALID_FONT_SIZES = new Set(['small', 'normal', 'large', 'xlarge']);
const VALID_BORDER_STYLES = new Set(['rounded', 'square']);
const VALID_ACCENT_COLORS = new Set(['emerald', 'turquoise', 'blue', 'sage']);
const VALID_BACKUP_MODES = new Set(['smart', 'full', 'db_only']);

function getLocalDateIso(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function readAllSettings() {
  const autoEnabled = getSetting('auto_backup_enabled', '1') === '1';
  const lastAutoDate = getSetting('last_auto_backup_date', '');
  const todayIso = getLocalDateIso(0);
  const tomorrowIso = getLocalDateIso(1);
  return {
    theme: getSetting('theme', 'light') as 'light' | 'dark',
    font_size: getSetting('font_size', 'normal') as 'small' | 'normal' | 'large' | 'xlarge',
    border_style: getSetting('border_style', 'rounded') as 'rounded' | 'square',
    accent_color: getSetting('accent_color', 'emerald') as 'emerald' | 'turquoise' | 'blue' | 'sage',
    custom_footer: getSetting(
      'custom_footer',
      'Cuidando Tus Pies • Hidalgo del Parral, Chihuahua'
    ),
    auto_backup_enabled: autoEnabled,
    auto_backup_retention: Math.max(1, Number(getSetting('auto_backup_retention', '7')) || 7),
    auto_backup_dir: getSetting('auto_backup_dir', ''),
    last_auto_backup_date: lastAutoDate,
    next_auto_backup_date: autoEnabled ? (lastAutoDate === todayIso ? tomorrowIso : todayIso) : '',
    professional_signature_data_url: getSetting('professional_signature_data_url', ''),
    has_github_token: getSetting('github_update_token', '').trim().length > 0,
    confirmafy_dashboard_url: getSetting('confirmafy_dashboard_url', 'https://app.confirmafy.com'),
    confirmafy_ical_url: getSetting('confirmafy_ical_url', ''),
    idle_lock_minutes: Math.max(0, Number(getSetting('idle_lock_minutes', '15')) || 0),
    clinic_address: getSetting(
      'clinic_address',
      'Independencia y Constitución local 13, Plaza Aztlán'
    ),
    clinic_phone: getSetting('clinic_phone', '6272797509'),
    clinic_email: getSetting('clinic_email', ''),
    clinic_web: getSetting('clinic_web', '@cuidandotuspies'),
    clinic_cedula: getSetting('clinic_cedula', ''),
    loyalty_threshold: Math.max(2, Math.min(20, Number(getSetting('loyalty_threshold', '6')) || 6)),
    dictation_enabled: getSetting('dictation_enabled', '1') !== '0',
    auto_backup_mode: (getSetting('auto_backup_mode', 'smart') as 'smart' | 'full' | 'db_only'),
    backup_exclude_secrets: getSetting('backup_exclude_secrets', '1') === '1',
  };
}

/**
 * GET /api/settings
 * Returns app settings, local storage statistics, and list of local backups.
 */
router.get('/', (_req, res) => {
  res.json({
    settings: readAllSettings(),
    storage: getStorageStats(),
    backups: listLocalBackups(),
  });
});

/**
 * PUT /api/settings
 * Updates UI appearance (theme, font_size) for any user, and footer/backup schedule (admin preferred).
 */
router.put('/', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const isAdmin = req.user?.role === 'podologa';
  const changed: string[] = [];

  if (typeof body.theme === 'string' && VALID_THEMES.has(body.theme)) {
    setSetting('theme', body.theme);
    changed.push(`tema=${body.theme}`);
  }
  if (typeof body.font_size === 'string' && VALID_FONT_SIZES.has(body.font_size)) {
    setSetting('font_size', body.font_size);
    changed.push(`letra=${body.font_size}`);
  }
  if (typeof body.border_style === 'string' && VALID_BORDER_STYLES.has(body.border_style)) {
    setSetting('border_style', body.border_style);
    changed.push(`bordes=${body.border_style}`);
  }
  if (typeof body.accent_color === 'string' && VALID_ACCENT_COLORS.has(body.accent_color)) {
    setSetting('accent_color', body.accent_color);
    changed.push(`acento=${body.accent_color}`);
  }
  if (body.dictation_enabled !== undefined) {
    const enabled = body.dictation_enabled === true || body.dictation_enabled === '1';
    setSetting('dictation_enabled', enabled ? '1' : '0');
    changed.push(`dictado_voz=${enabled ? 'on' : 'off'}`);
  }
  if (body.loyalty_threshold !== undefined) {
    if (!isAdmin) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede cambiar el límite del programa de lealtad.',
      });
      return;
    }
    const n = Number(body.loyalty_threshold);
    if (!Number.isInteger(n) || n < 2 || n > 20) {
      res.status(400).json({
        error: 'La cantidad de consultas para lealtad debe ser un número entero entre 2 y 20.',
      });
      return;
    }
    setSetting('loyalty_threshold', String(n));
    // Re-sync recompensa_disponible for any patient who already meets the new threshold
    const db = getDb();
    db.prepare('UPDATE patients SET recompensa_disponible = 1 WHERE contador_lealtad >= ?').run(n);
    changed.push(`lealtad=${n}+1`);
  }
  if (typeof body.github_update_token === 'string') {
    if (!isAdmin) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede configurar el token de actualizaciones.',
      });
      return;
    }
    const trimmed = body.github_update_token.trim();
    setSetting('github_update_token', trimmed);
    changed.push(trimmed ? 'github_token=configurado' : 'github_token=eliminado');
  }
  if (typeof body.confirmafy_dashboard_url === 'string') {
    const cleaned = body.confirmafy_dashboard_url.trim();
    if (!cleaned || /^https?:\/\//i.test(cleaned)) {
      setSetting('confirmafy_dashboard_url', cleaned || 'https://app.confirmafy.com');
      changed.push('confirmafy_url');
    }
  }
  if (typeof body.confirmafy_ical_url === 'string') {
    const cleaned = body.confirmafy_ical_url.trim();
    if (!cleaned || /^https?:\/\//i.test(cleaned)) {
      setSetting('confirmafy_ical_url', cleaned);
      changed.push('confirmafy_ical');
    }
  }
  if (body.idle_lock_minutes !== undefined) {
    const mins = Number(body.idle_lock_minutes);
    if (Number.isInteger(mins) && mins >= 0 && mins <= 120) {
      setSetting('idle_lock_minutes', String(mins));
      changed.push(`bloqueo_inactividad=${mins}min`);
    }
  }
  if (typeof body.custom_footer === 'string') {
    if (!isAdmin) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede editar el pie de página personalizado.',
      });
      return;
    }
    setSetting('custom_footer', body.custom_footer.trim());
    changed.push('pie_de_pagina');
  }
  const clinicMetaKeys: [string, string][] = [
    ['clinic_address', 'direccion_clinica'],
    ['clinic_phone', 'telefono_clinica'],
    ['clinic_email', 'correo_clinica'],
    ['clinic_web', 'web_clinica'],
    ['clinic_cedula', 'cedula_profesional'],
  ];
  for (const [fieldKey, logLabel] of clinicMetaKeys) {
    if (typeof body[fieldKey] === 'string') {
      if (!isAdmin) {
        res.status(403).json({
          error: 'Solo la podóloga (administradora) puede editar los datos de la clínica.',
        });
        return;
      }
      setSetting(fieldKey, (body[fieldKey] as string).trim());
      changed.push(logLabel);
    }
  }
  if (typeof body.auto_backup_mode === 'string' && VALID_BACKUP_MODES.has(body.auto_backup_mode)) {
    if (!isAdmin) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede cambiar el modo de respaldo automático.',
      });
      return;
    }
    setSetting('auto_backup_mode', body.auto_backup_mode);
    changed.push(`modo_respaldo=${body.auto_backup_mode}`);
  }
  if (body.backup_exclude_secrets !== undefined) {
    if (!isAdmin) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede cambiar la privacidad de respaldos.',
      });
      return;
    }
    const exclude = body.backup_exclude_secrets === true || body.backup_exclude_secrets === '1';
    setSetting('backup_exclude_secrets', exclude ? '1' : '0');
    changed.push(`excluir_tokens=${exclude ? 'si' : 'no'}`);
  }
  if (body.auto_backup_enabled !== undefined) {
    if (!isAdmin) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede cambiar el respaldo automático.',
      });
      return;
    }
    const enabled = body.auto_backup_enabled === true || body.auto_backup_enabled === '1';
    setSetting('auto_backup_enabled', enabled ? '1' : '0');
    changed.push(`respaldo_auto=${enabled ? 'on' : 'off'}`);
  }
  if (body.auto_backup_retention !== undefined) {
    if (!isAdmin) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede cambiar la retención de respaldos.',
      });
      return;
    }
    const n = Number(body.auto_backup_retention);
    if (Number.isInteger(n) && n >= 1 && n <= 90) {
      setSetting('auto_backup_retention', String(n));
      changed.push(`retencion=${n}`);
    }
  }
  if (typeof body.auto_backup_dir === 'string') {
    if (!isAdmin) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede configurar la carpeta de respaldo automático.',
      });
      return;
    }
    const dir = body.auto_backup_dir.trim();
    if (dir) {
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch {
        res.status(400).json({
          error: 'No se pudo acceder o crear la carpeta seleccionada para respaldos automáticos.',
        });
        return;
      }
    }
    setSetting('auto_backup_dir', dir);
    changed.push(dir ? `carpeta_auto=${dir}` : 'carpeta_auto=local');
  }
  if (typeof body.professional_signature_data_url === 'string') {
    if (!isAdmin) {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede guardar la firma profesional.',
      });
      return;
    }
    const sig = body.professional_signature_data_url.trim();
    if (sig && !/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(sig)) {
      res.status(400).json({
        error: 'La firma profesional debe ser una imagen válida (PNG, JPG o WEBP).',
      });
      return;
    }
    if (sig.length > 2 * 1024 * 1024) {
      res.status(400).json({ error: 'La imagen de firma es demasiado pesada (máximo 2 MB).' });
      return;
    }
    setSetting('professional_signature_data_url', sig);
    changed.push(sig ? 'firma_profesional=guardada' : 'firma_profesional=eliminada');
  }

  if (changed.length > 0) {
    logActivity({
      user: req.user,
      module: 'auth',
      action: 'settings_update',
      summary: `Actualizó configuración (${changed.join(', ')})`,
    });
  }

  res.json({
    settings: readAllSettings(),
    storage: getStorageStats(),
    backups: listLocalBackups(),
  });
});

router.get('/signature', (_req, res) => {
  res.json({
    professional_signature_data_url: getSetting('professional_signature_data_url', ''),
  });
});

/**
 * POST /api/settings/backup
 * 1-click "Crear respaldo ahora" to either a chosen folder/USB drive (targetDir) or local backups/.
 */
router.post('/backup', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const targetDir =
      typeof body.targetDir === 'string' && body.targetDir.trim()
        ? body.targetDir.trim()
        : undefined;

    const backup = await createBackupZip({ targetDir });

    logActivity({
      user: req.user,
      module: 'auth',
      action: 'backup_create',
      summary: `Creó respaldo manual: ${backup.filename} (${Math.round(backup.sizeBytes / 1024)} KB)${
        targetDir ? ` en ${targetDir}` : ''
      }`,
    });

    res.status(201).json({
      backup,
      storage: getStorageStats(),
      backups: listLocalBackups(),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/settings/database/download
 * Streams a clean, consistent online SQLite snapshot of podologia.db directly for manual download.
 */
router.get('/database/download', async (_req, res, next) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-dbdl-'));
  const todayStamp = getLocalDateIso(0).replace(/-/g, '');
  const filename = `podologia-${todayStamp}.db`;
  const tmpFile = path.join(tmpDir, filename);

  try {
    const db = getDb();
    await db.backup(tmpFile);
    res.setHeader('Content-Type', 'application/x-sqlite3');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    const stream = fs.createReadStream(tmpFile);
    stream.on('close', () => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
    stream.on('error', () => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
    stream.pipe(res);
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    next(err);
  }
});

/**
 * GET /api/settings/backups/:filename/download
 * Downloads a backup .zip file from the local backups directory.
 */
router.get('/backups/:filename/download', (req, res) => {
  const filename = path.basename(req.params.filename || '');
  if (!filename.toLowerCase().endsWith('.zip')) {
    res.status(400).json({ error: 'Archivo de respaldo inválido.' });
    return;
  }
  const fullPath = path.join(getBackupsDir(), filename);
  if (!fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'No se encontró el archivo de respaldo.' });
    return;
  }
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  fs.createReadStream(fullPath).pipe(res);
});

/**
 * POST /api/settings/restore
 * Admin-only (`podologa`): restores podologia.db + uploads/ from a .zip backup after creating a safety snapshot.
 */
router.post('/restore', async (req, res, next) => {
  try {
    if (req.user?.role !== 'podologa') {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede restaurar respaldos de la base de datos.',
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    let targetZipPath = '';

    if (typeof body.filename === 'string' && body.filename.trim()) {
      const safeName = path.basename(body.filename.trim());
      targetZipPath = path.join(getBackupsDir(), safeName);
    } else if (typeof body.zipPath === 'string' && body.zipPath.trim()) {
      targetZipPath = path.resolve(body.zipPath.trim());
    } else {
      res.status(400).json({ error: 'Selecciona un archivo de respaldo (.zip) para restaurar.' });
      return;
    }

    const { safetyBackupFilename } = await restoreFromBackupZip(targetZipPath);

    logActivity({
      user: req.user,
      module: 'auth',
      action: 'backup_restore',
      summary: `Restauró respaldo desde ${path.basename(targetZipPath)} (respaldo previo de seguridad: ${safetyBackupFilename})`,
    });

    res.json({
      ok: true,
      safetyBackupFilename,
      settings: readAllSettings(),
      storage: getStorageStats(),
      backups: listLocalBackups(),
    });
  } catch (err) {
    if (err instanceof Error) {
      res.status(400).json({ error: err.message });
      return;
    }
    next(err);
  }
});

export default router;
