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
  inspectBackupZip,
  listLocalBackups,
  normalizeBackupDirPath,
  restoreFromBackupZip,
} from '../backup';
import { getDb, getSetting, getUploadsDir, setSetting } from '../db';

const router = Router();

const VALID_THEMES = new Set(['light', 'dark']);
const VALID_FONT_SIZES = new Set(['small', 'normal', 'large', 'xlarge']);
const VALID_BORDER_STYLES = new Set(['rounded', 'square']);
const VALID_ACCENT_COLORS = new Set([
  'emerald',
  'turquoise',
  'blue',
  'sage',
  'rose',
  'lavender',
  'terracotta',
  'custom',
]);
const VALID_START_PAGES = new Set(['patients', 'agenda', 'billing', 'reports']);
const VALID_LOGIN_BG_MODES = new Set(['clean', 'gradient', 'custom_photo']);
const VALID_PDF_STYLES = new Set(['color', 'minimal']);
const VALID_BACKUP_MODES = new Set(['smart', 'full', 'db_only']);

const BRANDING_MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
};

const BRANDING_EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

function resolveBrandingFile(relPath: string): string | null {
  const cleaned = (relPath || '').trim();
  if (!cleaned) return null;
  const uploadsRoot = path.resolve(getUploadsDir());
  const abs = path.resolve(uploadsRoot, cleaned);
  if (!abs.startsWith(uploadsRoot + path.sep)) return null;
  return fs.existsSync(abs) ? abs : null;
}

function saveBrandingImage(
  baseName: string,
  dataUrl: string,
  maxBytes: number
): { relativePath: string } {
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new Error('Formato de imagen inválido. Usa PNG, JPG o WEBP.');
  }
  const ext = BRANDING_MIME_TO_EXT[match[1].toLowerCase()];
  if (!ext) {
    throw new Error('Formato de imagen no soportado.');
  }
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0 || buffer.length > maxBytes) {
    throw new Error(
      `La imagen excede el tamaño máximo permitido (${Math.round(maxBytes / (1024 * 1024))} MB).`
    );
  }
  const dir = path.join(getUploadsDir(), 'branding');
  fs.mkdirSync(dir, { recursive: true });
  for (const oldExt of ['.png', '.jpg', '.jpeg', '.webp']) {
    const oldFile = path.join(dir, `${baseName}${oldExt}`);
    if (fs.existsSync(oldFile)) {
      try {
        fs.unlinkSync(oldFile);
      } catch {
        // ignore cleanup error
      }
    }
  }
  const filename = `${baseName}${ext}`;
  fs.writeFileSync(path.join(dir, filename), buffer);
  return { relativePath: path.join('branding', filename).replace(/\\/g, '/') };
}

/**
 * PUBLIC branding endpoints (safe visual-only config for LoginPage & Splash before auth)
 */
router.get('/branding', (_req, res) => {
  const customLogo = resolveBrandingFile(getSetting('custom_logo_path', ''));
  const customLoginBg = resolveBrandingFile(getSetting('login_bg_image_path', ''));
  res.json({
    theme: getSetting('theme', 'light'),
    accent_color: getSetting('accent_color', 'emerald'),
    accent_custom_hex: getSetting('accent_custom_hex', '#059669'),
    border_style: getSetting('border_style', 'rounded'),
    reduced_motion: getSetting('reduced_motion', '0') === '1',
    login_bg_mode: getSetting('login_bg_mode', 'gradient'),
    has_custom_logo: Boolean(customLogo),
    has_login_bg: Boolean(customLoginBg),
    custom_footer: getSetting('custom_footer', ''),
  });
});

router.get('/branding/logo', (_req, res) => {
  const abs = resolveBrandingFile(getSetting('custom_logo_path', ''));
  if (!abs) {
    res.status(404).end();
    return;
  }
  const ext = path.extname(abs).toLowerCase();
  res.setHeader('Content-Type', BRANDING_EXT_TO_MIME[ext] ?? 'image/png');
  res.setHeader('Cache-Control', 'no-cache');
  fs.createReadStream(abs).pipe(res);
});

router.get('/branding/login-bg', (_req, res) => {
  const abs = resolveBrandingFile(getSetting('login_bg_image_path', ''));
  if (!abs) {
    res.status(404).end();
    return;
  }
  const ext = path.extname(abs).toLowerCase();
  res.setHeader('Content-Type', BRANDING_EXT_TO_MIME[ext] ?? 'image/jpeg');
  res.setHeader('Cache-Control', 'no-cache');
  fs.createReadStream(abs).pipe(res);
});

router.use(requireAuth);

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
    accent_color: getSetting('accent_color', 'emerald') as
      | 'emerald'
      | 'turquoise'
      | 'blue'
      | 'sage'
      | 'rose'
      | 'lavender'
      | 'terracotta'
      | 'custom',
    accent_custom_hex: getSetting('accent_custom_hex', '#059669'),
    reduced_motion: getSetting('reduced_motion', '0') === '1',
    default_start_page: getSetting('default_start_page', 'patients') as
      | 'patients'
      | 'agenda'
      | 'billing'
      | 'reports',
    login_bg_mode: getSetting('login_bg_mode', 'gradient') as
      | 'clean'
      | 'gradient'
      | 'custom_photo',
    has_login_bg: Boolean(resolveBrandingFile(getSetting('login_bg_image_path', ''))),
    has_custom_logo: Boolean(resolveBrandingFile(getSetting('custom_logo_path', ''))),
    pdf_style: getSetting('pdf_style', 'color') as 'color' | 'minimal',
    custom_footer: getSetting('custom_footer', ''),
    auto_backup_enabled: autoEnabled,
    auto_backup_retention: Math.max(1, Number(getSetting('auto_backup_retention', '7')) || 7),
    auto_backup_dir: getSetting('auto_backup_dir', ''),
    last_auto_backup_date: lastAutoDate,
    last_auto_backup_local_date: getSetting('last_auto_backup_local_date', ''),
    last_auto_backup_custom_date: getSetting('last_auto_backup_custom_date', ''),
    usb_backup_pending: getSetting('usb_backup_pending', '0') === '1',
    pending_custom_backup_mode: getSetting('pending_custom_backup_mode', '') as
      | ''
      | 'full'
      | 'db_only',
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
    whatsapp_bot_paused_by_restore: getSetting('whatsapp_bot_paused_by_restore', '0') === '1',
    last_backup_warning: getSetting('last_backup_warning', ''),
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
  if (
    typeof body.accent_custom_hex === 'string' &&
    /^#[0-9a-fA-F]{6}$/.test(body.accent_custom_hex.trim())
  ) {
    setSetting('accent_custom_hex', body.accent_custom_hex.trim().toLowerCase());
    changed.push(`color_custom=${body.accent_custom_hex.trim().toLowerCase()}`);
  }
  if (body.reduced_motion !== undefined) {
    const rm = body.reduced_motion === true || body.reduced_motion === '1';
    setSetting('reduced_motion', rm ? '1' : '0');
    changed.push(`animaciones=${rm ? 'reducidas' : 'suaves'}`);
  }
  if (
    typeof body.default_start_page === 'string' &&
    VALID_START_PAGES.has(body.default_start_page)
  ) {
    setSetting('default_start_page', body.default_start_page);
    changed.push(`inicio=${body.default_start_page}`);
  }
  if (
    typeof body.login_bg_mode === 'string' &&
    VALID_LOGIN_BG_MODES.has(body.login_bg_mode)
  ) {
    setSetting('login_bg_mode', body.login_bg_mode);
    changed.push(`fondo_inicio=${body.login_bg_mode}`);
  }
  if (typeof body.pdf_style === 'string' && VALID_PDF_STYLES.has(body.pdf_style)) {
    setSetting('pdf_style', body.pdf_style);
    changed.push(`estilo_pdf=${body.pdf_style}`);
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
    const prevDirNorm = normalizeBackupDirPath(getSetting('auto_backup_dir', ''));
    const nextDirNorm = normalizeBackupDirPath(dir);
    setSetting('auto_backup_dir', dir);
    if (prevDirNorm !== nextDirNorm) {
      // B05: Switching destination invalidates previous destination's same-day backup markers
      setSetting('last_auto_backup_custom_dir', '');
      setSetting('last_auto_backup_custom_date', '');
      setSetting('last_auto_full_backup_custom_date', '');
      setSetting('pending_custom_backup_mode', '');
      setSetting('usb_backup_pending', '0');
    }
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
 * Admin-only (`podologa`): 1-click "Crear respaldo ahora" to a chosen folder/USB drive (targetDir) or local backups/.
 */
router.post('/backup', async (req, res, next) => {
  try {
    if (req.user?.role !== 'podologa') {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede crear o exportar respaldos completos.',
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const targetDir =
      typeof body.targetDir === 'string' && body.targetDir.trim()
        ? body.targetDir.trim()
        : undefined;

    const backup = await createBackupZip({ targetDir });

    if (backup.complete === false) {
      const count = backup.missingReferencedCount ?? 0;
      const preview = (backup.missingReferencedFiles ?? []).slice(0, 5).join(', ');
      setSetting(
        'last_backup_warning',
        `Respaldo manual incompleto (${backup.filename}): faltan ${count} archivo(s) referenciado(s) en uploads/${preview ? ` (${preview})` : ''}.`
      );
    } else {
      setSetting('last_backup_warning', '');
    }

    logActivity({
      user: req.user,
      module: 'auth',
      action: 'backup_create',
      summary: `Creó respaldo manual: ${backup.filename} (${Math.round(backup.sizeBytes / 1024)} KB)${
        targetDir ? ` en ${targetDir}` : ''
      }${backup.complete === false ? ` — ADVERTENCIA: ${backup.missingReferencedCount ?? 0} archivo(s) faltante(s)` : ''}`,
    });

    res.status(201).json({
      backup,
      settings: readAllSettings(),
      storage: getStorageStats(),
      backups: listLocalBackups(),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/settings/database/download
 * Admin-only (`podologa`): streams a clean online SQLite snapshot of podologia.db for manual download.
 */
router.get('/database/download', async (req, res, next) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede descargar la base de datos completa.',
    });
    return;
  }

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
 * Admin-only (`podologa`): downloads a backup .zip file from the local backups directory.
 */
router.get('/backups/:filename/download', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede descargar archivos de respaldo.',
    });
    return;
  }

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
 * POST /api/settings/backups/inspect
 * Admin-only (`podologa`): read-only inspection of a backup .zip before confirmation
 * to report whether it is 'full', 'db_only', or 'legacy' and whether it contains uploads/.
 */
router.post('/backups/inspect', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede inspeccionar o restaurar respaldos.',
    });
    return;
  }
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const filename = typeof body.filename === 'string' && body.filename.trim() ? body.filename.trim() : undefined;
    const zipPath = typeof body.zipPath === 'string' && body.zipPath.trim() ? body.zipPath.trim() : undefined;
    const info = inspectBackupZip({ filename, zipPath });
    res.json(info);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'No se pudo inspeccionar el archivo de respaldo.',
    });
  }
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

    const allowDbOnlyFallback = body.allowDbOnlyFallback === true;
    const allowPartialMedia = body.allowPartialMedia === true;

    const { safetyBackupFilename, cleanupWarnings } = await restoreFromBackupZip(
      targetZipPath,
      undefined,
      {
        allowDbOnlyFallback,
        allowPartialMedia,
      }
    );

    logActivity({
      user: req.user,
      module: 'auth',
      action: 'backup_restore',
      summary: `Restauró respaldo desde ${path.basename(targetZipPath)} (respaldo previo de seguridad: ${safetyBackupFilename})${
        cleanupWarnings.length > 0 ? ` — ${cleanupWarnings.length} aviso(s) de limpieza temporal` : ''
      }`,
      details: cleanupWarnings.length > 0 ? { cleanupWarnings } : undefined,
    });

    res.json({
      ok: true,
      safetyBackupFilename,
      cleanupWarnings,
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

/**
 * POST /api/settings/clinic-logo (Admin-only)
 * Uploads a custom circular clinic logo reflected in Sidebar, Login, Splash & all PDFs.
 */
router.post('/clinic-logo', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede cambiar el logotipo de la clínica.',
    });
    return;
  }
  const dataUrl = typeof req.body?.data_url === 'string' ? req.body.data_url.trim() : '';
  if (!dataUrl) {
    res.status(400).json({ error: 'Selecciona una imagen de logotipo (PNG, JPG o WEBP).' });
    return;
  }
  try {
    const { relativePath } = saveBrandingImage('clinic-logo', dataUrl, 4 * 1024 * 1024);
    setSetting('custom_logo_path', relativePath);
    logActivity({
      user: req.user,
      module: 'auth',
      action: 'clinic_logo_update',
      summary: 'Actualizó el logotipo personalizado de la clínica',
    });
    res.json({ ok: true, settings: readAllSettings() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'No se pudo guardar el logotipo.',
    });
  }
});

/**
 * DELETE /api/settings/clinic-logo (Admin-only)
 * Restores the original bundled Cuidando Tus Pies logo.
 */
router.delete('/clinic-logo', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede restaurar el logotipo original.',
    });
    return;
  }
  const abs = resolveBrandingFile(getSetting('custom_logo_path', ''));
  if (abs) {
    try {
      fs.unlinkSync(abs);
    } catch {
      // ignore
    }
  }
  setSetting('custom_logo_path', '');
  logActivity({
    user: req.user,
    module: 'auth',
    action: 'clinic_logo_restore',
    summary: 'Restauró el logotipo original de la clínica',
  });
  res.json({ ok: true, settings: readAllSettings() });
});

/**
 * POST /api/settings/login-bg
 * Uploads a custom background image for LoginPage and ScreenLockOverlay.
 */
router.post('/login-bg', (req, res) => {
  const dataUrl = typeof req.body?.data_url === 'string' ? req.body.data_url.trim() : '';
  if (!dataUrl) {
    res.status(400).json({ error: 'Selecciona una imagen de fondo (PNG, JPG o WEBP).' });
    return;
  }
  try {
    const { relativePath } = saveBrandingImage('login-bg', dataUrl, 6 * 1024 * 1024);
    setSetting('login_bg_image_path', relativePath);
    setSetting('login_bg_mode', 'custom_photo');
    logActivity({
      user: req.user,
      module: 'auth',
      action: 'login_bg_update',
      summary: 'Actualizó la foto de fondo de inicio y bloqueo',
    });
    res.json({ ok: true, settings: readAllSettings() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'No se pudo guardar la imagen de fondo.',
    });
  }
});

/**
 * DELETE /api/settings/login-bg
 * Removes custom login background photo and switches back to accent gradient.
 */
router.delete('/login-bg', (req, res) => {
  const abs = resolveBrandingFile(getSetting('login_bg_image_path', ''));
  if (abs) {
    try {
      fs.unlinkSync(abs);
    } catch {
      // ignore
    }
  }
  setSetting('login_bg_image_path', '');
  if (getSetting('login_bg_mode', 'gradient') === 'custom_photo') {
    setSetting('login_bg_mode', 'gradient');
  }
  res.json({ ok: true, settings: readAllSettings() });
});

/**
 * Clinical Aftercare Recommendation Templates CRUD
 */
router.get('/recommendation-templates', (_req, res) => {
  const db = getDb();
  const templates = db
    .prepare(
      `SELECT id, titulo, contenido, orden, created_at
       FROM recommendation_templates
       ORDER BY orden ASC, id ASC`
    )
    .all();
  res.json({ templates });
});

router.post('/recommendation-templates', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede crear plantillas de recomendaciones.',
    });
    return;
  }
  const titulo = typeof req.body?.titulo === 'string' ? req.body.titulo.trim() : '';
  const contenido = typeof req.body?.contenido === 'string' ? req.body.contenido.trim() : '';
  if (!titulo || !contenido) {
    res.status(400).json({ error: 'Escribe el título y el contenido de la plantilla.' });
    return;
  }
  const db = getDb();
  const maxRow = db
    .prepare('SELECT COALESCE(MAX(orden), 0) AS max_orden FROM recommendation_templates')
    .get() as { max_orden: number };
  const info = db
    .prepare(
      `INSERT INTO recommendation_templates (titulo, contenido, orden)
       VALUES (?, ?, ?)`
    )
    .run(titulo.slice(0, 80), contenido.slice(0, 2000), (maxRow?.max_orden ?? 0) + 1);
  const template = db
    .prepare('SELECT id, titulo, contenido, orden, created_at FROM recommendation_templates WHERE id = ?')
    .get(Number(info.lastInsertRowid));
  logActivity({
    user: req.user,
    module: 'visits',
    action: 'template_create',
    summary: `Creó plantilla de recomendaciones: ${titulo}`,
  });
  res.status(201).json({ template });
});

router.put('/recommendation-templates/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede editar plantillas de recomendaciones.',
    });
    return;
  }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de plantilla inválido.' });
    return;
  }
  const titulo = typeof req.body?.titulo === 'string' ? req.body.titulo.trim() : '';
  const contenido = typeof req.body?.contenido === 'string' ? req.body.contenido.trim() : '';
  if (!titulo || !contenido) {
    res.status(400).json({ error: 'Escribe el título y el contenido de la plantilla.' });
    return;
  }
  const db = getDb();
  const info = db
    .prepare('UPDATE recommendation_templates SET titulo = ?, contenido = ? WHERE id = ?')
    .run(titulo.slice(0, 80), contenido.slice(0, 2000), id);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Plantilla no encontrada.' });
    return;
  }
  const template = db
    .prepare('SELECT id, titulo, contenido, orden, created_at FROM recommendation_templates WHERE id = ?')
    .get(id);
  res.json({ template });
});

router.delete('/recommendation-templates/:id', (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede eliminar plantillas de recomendaciones.',
    });
    return;
  }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identificador de plantilla inválido.' });
    return;
  }
  const db = getDb();
  const info = db.prepare('DELETE FROM recommendation_templates WHERE id = ?').run(id);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Plantilla no encontrada.' });
    return;
  }
  res.json({ ok: true });
});

export default router;
