import { Router } from 'express';
import { logActivity } from '../audit';
import {
  extractBearerToken,
  issueSessionToken,
  requireAuth,
  revokeSessionToken,
} from '../auth';
import { getDb, verifyPassword } from '../db';
import type { PublicUser, UserRecord } from '../types';

const router = Router();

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

  const db = getDb();
  const user = db
    .prepare('SELECT * FROM users WHERE LOWER(username) = ? AND activo = 1')
    .get(rawUsername) as UserRecord | undefined;

  if (!user || !verifyPassword(rawPassword, user.password_hash)) {
    res.status(401).json({
      error: 'Usuario o contraseña incorrectos. Verifica tus datos e intenta de nuevo.',
    });
    return;
  }

  const publicUser: PublicUser = {
    id: user.id,
    username: user.username,
    role: user.role,
    nombre_completo: user.nombre_completo,
    activo: user.activo,
  };

  const rememberMe = Boolean(req.body?.rememberMe);
  const token = issueSessionToken(publicUser, rememberMe);
  logActivity({
    user: publicUser,
    module: 'auth',
    action: 'login',
    summary: `Inició sesión: ${publicUser.nombre_completo} (${publicUser.role})`,
  });
  res.json({ token, user: publicUser });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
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

export default router;
