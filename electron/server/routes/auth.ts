import { Router } from 'express';
import { logActivity } from '../audit';
import {
  extractBearerToken,
  issueSessionToken,
  requireAuth,
  revokeSessionToken,
} from '../auth';
import { getDb, hashPassword, verifyPassword } from '../db';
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

/**
 * Returns active clinical profiles (without secrets) so the touch-friendly login screen
 * can display 1-tap profile buttons for Podologa and Asistente.
 */
router.get('/users', (_req, res) => {
  const db = getDb();
  const users = db
    .prepare(
      `SELECT id, username, role, nombre_completo, activo
       FROM users
       WHERE activo = 1
       ORDER BY CASE role WHEN 'podologa' THEN 0 ELSE 1 END, id ASC`
    )
    .all() as PublicUser[];

  res.json({ users });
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
  res.json({
    user: {
      ...req.user,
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
  const users = db
    .prepare(
      `SELECT id, username, role, nombre_completo, activo
       FROM users
       ORDER BY CASE role WHEN 'podologa' THEN 0 ELSE 1 END, id ASC`
    )
    .all() as PublicUser[];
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
