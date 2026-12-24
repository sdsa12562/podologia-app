import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { logActivity } from '../audit';
import {
  extractBearerToken,
  issueSessionToken,
  requireAuth,
  revokeSessionToken,
} from '../auth';
import { getDb, getUploadsDir, hashPassword, verifyPassword } from '../db';
import type { PublicUser, UserRecord } from '../types';

const router = Router();

// Simple brute-force protection: 5 failed attempts -> 60s cooldown per key
const RATE_LIMIT_MAX_ATTEMPTS = 5;
const RATE_LIMIT_COOLDOWN_MS = 60 * 1000;
const failedAuthAttempts = new Map<string, { count: number; lockedUntil: number }>();

function checkAuthRateLimit(key: string): { blocked: boolean; retryAfterSec: number } {
  const entry = failedAuthAttempts.get(key);
  if (!entry) return { blocked: false, retryAfterSec: 0 };
  const now = Date.now();
  if (entry.lockedUntil > now) {
    return {
      blocked: true,
      retryAfterSec: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)),
    };
  }
  if (entry.lockedUntil > 0 && entry.lockedUntil <= now) {
    failedAuthAttempts.delete(key);
  }
  return { blocked: false, retryAfterSec: 0 };
}

function recordAuthFailure(key: string): { locked: boolean; retryAfterSec: number } {
  const now = Date.now();
  const prev = failedAuthAttempts.get(key) ?? { count: 0, lockedUntil: 0 };
  const nextCount = prev.count + 1;
  if (nextCount >= RATE_LIMIT_MAX_ATTEMPTS) {
    failedAuthAttempts.set(key, { count: nextCount, lockedUntil: now + RATE_LIMIT_COOLDOWN_MS });
    return { locked: true, retryAfterSec: Math.ceil(RATE_LIMIT_COOLDOWN_MS / 1000) };
  }
  failedAuthAttempts.set(key, { count: nextCount, lockedUntil: 0 });
  return { locked: false, retryAfterSec: 0 };
}

function clearAuthFailures(key: string): void {
  failedAuthAttempts.delete(key);
}

function checkDefaultPasswordsStillActive(): boolean {
  try {
    const db = getDb();
    const rows = db
      .prepare("SELECT username, password_hash FROM users WHERE username IN ('podologa', 'asistente') AND activo = 1")
      .all() as { username: string; password_hash: string }[];
    for (const r of rows) {
      if (r.username === 'podologa' && verifyPassword('podologia123', r.password_hash)) return true;
      if (r.username === 'asistente' && verifyPassword('asistente123', r.password_hash)) return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function resolveUserAvatarAbs(avatarPath: string | null | undefined): string | null {
  if (!avatarPath) return null;
  try {
    const uploadsDir = path.resolve(getUploadsDir());
    const full = path.resolve(uploadsDir, avatarPath);
    if (full.startsWith(uploadsDir) && fs.existsSync(full)) return full;
  } catch {
    // ignore
  }
  return null;
}

/**
 * Returns active clinical profiles (without secrets) so the touch-friendly login screen
 * can display 1-tap profile buttons for Podologa and Asistente.
 */
router.get('/users', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, username, role, nombre_completo, activo, avatar_path
       FROM users
       WHERE activo = 1
       ORDER BY CASE role WHEN 'podologa' THEN 0 ELSE 1 END, id ASC`
    )
    .all() as (PublicUser & { avatar_path?: string | null })[];

  const users: PublicUser[] = rows.map((r) => ({
    id: r.id,
    username: r.username,
    role: r.role,
    nombre_completo: r.nombre_completo,
    activo: r.activo,
    has_avatar: Boolean(resolveUserAvatarAbs(r.avatar_path)),
  }));

  res.json({ users });
});

/**
 * Public avatar image endpoint for login/lock/sidebar user cards.
 */
router.get('/users/:id/avatar', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).end();
    return;
  }
  const db = getDb();
  const row = db.prepare('SELECT avatar_path FROM users WHERE id = ?').get(id) as
    | { avatar_path?: string | null }
    | undefined;
  const full = resolveUserAvatarAbs(row?.avatar_path);
  if (!full) {
    res.status(404).end();
    return;
  }
  const ext = path.extname(full).toLowerCase();
  res.setHeader('Content-Type', ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png');
  res.setHeader('Cache-Control', 'no-cache');
  fs.createReadStream(full).pipe(res);
});

/**
 * Authenticated: upload or replace a staff member's profile photo (self or Admin).
 */
router.post('/users/:id/avatar', requireAuth, (req, res) => {
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    res.status(400).json({ error: 'Identificador de usuario inválido.' });
    return;
  }
  const isAdmin = req.user?.role === 'podologa';
  if (!isAdmin && req.user?.id !== targetId) {
    res.status(403).json({ error: 'Solo puedes actualizar tu propia foto de perfil.' });
    return;
  }

  const rawDataUrl =
    typeof req.body?.data_url === 'string'
      ? req.body.data_url
      : typeof req.body?.dataUrl === 'string'
        ? req.body.dataUrl
        : '';
  const dataUrl = rawDataUrl.trim();
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) {
    res.status(400).json({ error: 'Selecciona una imagen válida (PNG o JPG).' });
    return;
  }

  const buf = Buffer.from(match[2], 'base64');
  if (buf.length > 5 * 1024 * 1024) {
    res.status(400).json({ error: 'La foto de perfil no debe superar los 5 MB.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT id, username, avatar_path FROM users WHERE id = ?').get(targetId) as
    | { id: number; username: string; avatar_path?: string | null }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return;
  }

  const avatarsDir = path.join(getUploadsDir(), 'avatars');
  fs.mkdirSync(avatarsDir, { recursive: true });
  const ext = match[1] === 'png' ? 'png' : 'jpg';
  const relPath = path.join('avatars', `user-${targetId}.${ext}`);
  const absPath = path.join(getUploadsDir(), relPath);

  const oldAbs = resolveUserAvatarAbs(existing.avatar_path);
  if (oldAbs && oldAbs !== absPath) {
    try {
      fs.unlinkSync(oldAbs);
    } catch {
      // ignore
    }
  }

  fs.writeFileSync(absPath, buf);
  db.prepare('UPDATE users SET avatar_path = ? WHERE id = ?').run(relPath, targetId);

  logActivity({
    user: req.user,
    module: 'auth',
    action: 'avatar_update',
    entityType: 'user',
    entityId: targetId,
    summary: `Actualizó la foto de perfil de @${existing.username}`,
  });

  res.json({ ok: true, has_avatar: true });
});

router.delete('/users/:id/avatar', requireAuth, (req, res) => {
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    res.status(400).json({ error: 'Identificador de usuario inválido.' });
    return;
  }
  const isAdmin = req.user?.role === 'podologa';
  if (!isAdmin && req.user?.id !== targetId) {
    res.status(403).json({ error: 'Solo puedes quitar tu propia foto de perfil.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT id, avatar_path FROM users WHERE id = ?').get(targetId) as
    | { id: number; avatar_path?: string | null }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return;
  }

  const oldAbs = resolveUserAvatarAbs(existing.avatar_path);
  if (oldAbs) {
    try {
      fs.unlinkSync(oldAbs);
    } catch {
      // ignore
    }
  }
  db.prepare('UPDATE users SET avatar_path = NULL WHERE id = ?').run(targetId);
  res.json({ ok: true, has_avatar: false });
});

router.post('/login', (req, res) => {
  const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
  const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!rawUsername || !rawPassword) {
    res.status(400).json({
      error: 'Ingresa tu usuario y contraseña para continuar.',
    });
    return;
  }

  const rateKey = `login:${rawUsername}`;
  const limit = checkAuthRateLimit(rateKey);
  if (limit.blocked) {
    res.status(429).json({
      error: `Demasiados intentos fallidos. Espera ${limit.retryAfterSec} segundos antes de intentar de nuevo.`,
      retryAfterSec: limit.retryAfterSec,
    });
    return;
  }

  const db = getDb();
  const user = db
    .prepare('SELECT * FROM users WHERE LOWER(username) = ? AND activo = 1')
    .get(rawUsername) as UserRecord | undefined;

  if (!user || !verifyPassword(rawPassword, user.password_hash)) {
    const fail = recordAuthFailure(rateKey);
    if (fail.locked) {
      res.status(429).json({
        error: `Demasiados intentos fallidos (5). Por seguridad, espera ${fail.retryAfterSec} segundos antes de intentar de nuevo.`,
        retryAfterSec: fail.retryAfterSec,
      });
      return;
    }
    res.status(401).json({
      error: 'Usuario o contraseña incorrectos. Verifica tus datos e intenta de nuevo.',
    });
    return;
  }

  clearAuthFailures(rateKey);

  const publicUser: PublicUser = {
    id: user.id,
    username: user.username,
    role: user.role,
    nombre_completo: user.nombre_completo,
    activo: user.activo,
    has_avatar: Boolean(resolveUserAvatarAbs(user.avatar_path)),
    ...(user.role === 'podologa'
      ? { using_default_passwords: checkDefaultPasswordsStillActive() }
      : {}),
  };

  const rememberMe = Boolean(req.body?.rememberMe);
  const token = issueSessionToken(publicUser, rememberMe, Number(user.token_version ?? 1));
  logActivity({
    user: publicUser,
    module: 'auth',
    action: 'login',
    summary: `Inició sesión: ${publicUser.nombre_completo} (${publicUser.role})`,
  });
  res.json({ token, user: publicUser });
});

router.get('/me', requireAuth, (req, res) => {
  const isAdmin = req.user?.role === 'podologa';
  const db = getDb();
  const row = db.prepare('SELECT avatar_path FROM users WHERE id = ?').get(req.user!.id) as
    | { avatar_path?: string | null }
    | undefined;
  res.json({
    user: {
      ...req.user,
      has_avatar: Boolean(resolveUserAvatarAbs(row?.avatar_path)),
      ...(isAdmin ? { using_default_passwords: checkDefaultPasswordsStillActive() } : {}),
    },
  });
});

/**
 * Verifies the currently signed-in user's password to unlock the Screen Lock overlay
 * without destroying the active session or closing open clinical work.
 */
router.post('/verify-password', requireAuth, (req, res) => {
  const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!rawPassword) {
    res.status(400).json({ error: 'Ingresa tu contraseña para desbloquear la pantalla.' });
    return;
  }
  const rateKey = `unlock:${req.user!.id}`;
  const limit = checkAuthRateLimit(rateKey);
  if (limit.blocked) {
    res.status(429).json({
      error: `Demasiados intentos fallidos. Espera ${limit.retryAfterSec} segundos antes de desbloquear.`,
      retryAfterSec: limit.retryAfterSec,
    });
    return;
  }
  const db = getDb();
  const user = db.prepare('SELECT id, password_hash FROM users WHERE id = ? AND activo = 1').get(
    req.user!.id
  ) as { id: number; password_hash: string } | undefined;
  if (!user || !verifyPassword(rawPassword, user.password_hash)) {
    const fail = recordAuthFailure(rateKey);
    if (fail.locked) {
      res.status(429).json({
        error: `Demasiados intentos fallidos (5). Espera ${fail.retryAfterSec} segundos antes de intentar de nuevo.`,
        retryAfterSec: fail.retryAfterSec,
      });
      return;
    }
    res.status(401).json({ error: 'Contraseña incorrecta. Intenta de nuevo.' });
    return;
  }
  clearAuthFailures(rateKey);
  res.json({ ok: true });
});

router.post('/logout', requireAuth, (req, res) => {
  const token = extractBearerToken(req);
  if (token) {
    revokeSessionToken(token);
  }
  logActivity({
    user: req.user,
    module: 'auth',
    action: 'logout',
    summary: `Cerró sesión: ${req.user?.nombre_completo ?? 'Usuario'}`,
  });
  res.json({ ok: true, message: 'Sesión cerrada correctamente.' });
});

/**
 * Allows the currently signed-in user to change their own password.
 */
router.post('/change-password', requireAuth, (req, res) => {
  const currentPassword =
    typeof req.body?.current_password === 'string' ? req.body.current_password : '';
  const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';

  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: 'Ingresa tu contraseña actual y la nueva contraseña.' });
    return;
  }
  if (newPassword.length < 6) {
    res.status(400).json({ error: 'La nueva contraseña debe tener al menos 6 caracteres.' });
    return;
  }

  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as
    | UserRecord
    | undefined;
  if (!user || !verifyPassword(currentPassword, user.password_hash)) {
    res.status(401).json({ error: 'La contraseña actual no es correcta.' });
    return;
  }

  db.prepare(
    'UPDATE users SET password_hash = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?'
  ).run(hashPassword(newPassword), user.id);

  // Re-issue a fresh token for the current session so changing your own password keeps you signed in cleanly
  const freshTvRow = db
    .prepare('SELECT COALESCE(token_version, 1) AS token_version FROM users WHERE id = ?')
    .get(user.id) as { token_version: number };
  const refreshedToken = issueSessionToken(
    {
      id: user.id,
      username: user.username,
      role: user.role,
      nombre_completo: user.nombre_completo,
    },
    false,
    freshTvRow.token_version
  );

  logActivity({
    user: req.user,
    module: 'auth',
    action: 'password_change',
    entityType: 'user',
    entityId: user.id,
    summary: `Cambió su contraseña de acceso (${user.username})`,
  });

  res.json({
    ok: true,
    token: refreshedToken,
    message: 'Contraseña actualizada correctamente. Sesiones anteriores han sido revocadas.',
  });
});

/**
 * Admin-only staff management: list all users (active and inactive).
 */
router.get('/staff', requireAuth, (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede administrar cuentas del personal.',
    });
    return;
  }
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, username, role, nombre_completo, activo, avatar_path
       FROM users
       ORDER BY CASE role WHEN 'podologa' THEN 0 ELSE 1 END, id ASC`
    )
    .all() as Array<PublicUser & { avatar_path?: string | null }>;
  const users: PublicUser[] = rows.map((u) => ({
    id: u.id,
    username: u.username,
    role: u.role,
    nombre_completo: u.nombre_completo,
    activo: u.activo,
    has_avatar: Boolean(resolveUserAvatarAbs(u.avatar_path)),
  }));
  res.json({ users });
});

/**
 * Admin-only: create a new staff account (asistente or podologa).
 */
router.post('/staff', requireAuth, (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede crear cuentas de personal.',
    });
    return;
  }
  const rawUsername =
    typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
  const nombreCompleto =
    typeof req.body?.nombre_completo === 'string' ? req.body.nombre_completo.trim() : '';
  const role = req.body?.role === 'podologa' ? 'podologa' : 'asistente';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!/^[a-z0-9._-]{3,32}$/.test(rawUsername)) {
    res.status(400).json({
      error:
        'El usuario debe tener entre 3 y 32 caracteres (solo letras minúsculas, números, punto o guion).',
    });
    return;
  }
  if (!nombreCompleto) {
    res.status(400).json({ error: 'Escribe el nombre completo del integrante del personal.' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres.' });
    return;
  }

  const db = getDb();
  const exists = db
    .prepare('SELECT id FROM users WHERE LOWER(username) = ?')
    .get(rawUsername) as { id: number } | undefined;
  if (exists) {
    res.status(409).json({ error: `El usuario "${rawUsername}" ya existe.` });
    return;
  }

  const info = db
    .prepare(
      `INSERT INTO users (username, password_hash, role, nombre_completo, activo)
       VALUES (?, ?, ?, ?, 1)`
    )
    .run(rawUsername, hashPassword(password), role, nombreCompleto);

  const created = db
    .prepare('SELECT id, username, role, nombre_completo, activo FROM users WHERE id = ?')
    .get(info.lastInsertRowid) as PublicUser;

  logActivity({
    user: req.user,
    module: 'auth',
    action: 'staff_create',
    entityType: 'user',
    entityId: created.id,
    summary: `Creó cuenta de personal "${created.nombre_completo}" (@${created.username}, rol: ${created.role})`,
  });

  res.status(201).json({ user: created });
});

/**
 * Admin-only: update staff display name, enable/disable account, or reset password.
 */
router.put('/staff/:id', requireAuth, (req, res) => {
  if (req.user?.role !== 'podologa') {
    res.status(403).json({
      error: 'Solo la podóloga (administradora) puede modificar cuentas de personal.',
    });
    return;
  }

  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    res.status(400).json({ error: 'Identificador de usuario inválido.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId) as
    | UserRecord
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return;
  }

  const nextName =
    typeof req.body?.nombre_completo === 'string' && req.body.nombre_completo.trim()
      ? req.body.nombre_completo.trim()
      : existing.nombre_completo;

  const nextActivo =
    req.body?.activo === undefined
      ? existing.activo
      : req.body.activo === true || req.body.activo === 1
        ? 1
        : 0;

  if (nextActivo === 0 && targetId === req.user.id) {
    res.status(400).json({ error: 'No puedes desactivar tu propia cuenta mientras estás conectada.' });
    return;
  }

  if (nextActivo === 0 && existing.role === 'podologa') {
    const activeAdmins = db
      .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'podologa' AND activo = 1 AND id != ?")
      .get(targetId) as { count: number };
    if (activeAdmins.count === 0) {
      res.status(400).json({
        error: 'Debe permanecer al menos una cuenta de Podóloga (Administradora) activa.',
      });
      return;
    }
  }

  const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';
  if (newPassword && newPassword.length < 6) {
    res.status(400).json({ error: 'La nueva contraseña debe tener al menos 6 caracteres.' });
    return;
  }

  const changes: string[] = [];
  if (nextName !== existing.nombre_completo) changes.push(`nombre="${nextName}"`);
  if (nextActivo !== existing.activo) changes.push(nextActivo ? 'activado' : 'desactivado');
  if (newPassword) changes.push('contraseña restablecida');

  db.prepare(
    `UPDATE users
     SET nombre_completo = ?, activo = ?, password_hash = ?,
         token_version = CASE WHEN ? = 1 THEN COALESCE(token_version, 1) + 1 ELSE COALESCE(token_version, 1) END
     WHERE id = ?`
  ).run(
    nextName,
    nextActivo,
    newPassword ? hashPassword(newPassword) : existing.password_hash,
    newPassword || nextActivo === 0 ? 1 : 0,
    targetId
  );

  const updated = db
    .prepare('SELECT id, username, role, nombre_completo, activo FROM users WHERE id = ?')
    .get(targetId) as PublicUser;

  if (changes.length > 0) {
    logActivity({
      user: req.user,
      module: 'auth',
      action: 'staff_update',
      entityType: 'user',
      entityId: targetId,
      summary: `Actualizó cuenta @${updated.username}: ${changes.join(', ')}`,
    });
  }

  res.json({ user: updated });
});

export default router;
