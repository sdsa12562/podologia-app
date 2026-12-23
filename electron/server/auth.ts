import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { getDataDir, getDb } from './db';
import type { AuthenticatedRequestUser, UserRecord } from './types';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedRequestUser;
    }
  }
}

interface TokenPayload {
  sub: number;
  username: string;
  role: 'podologa' | 'asistente';
  exp: number;
  jti: string;
  tv?: number;
}

const SESSION_DURATION_MS = 1000 * 60 * 60 * 16; // 16-hour clinical workday session
const revokedTokens = new Set<string>();
let cachedSecret: string | null = null;

function getAuthSecret(): string {
  if (cachedSecret) {
    return cachedSecret;
  }
  const secretPath = path.join(getDataDir(), '.auth-secret');
  if (fs.existsSync(secretPath)) {
    cachedSecret = fs.readFileSync(secretPath, 'utf8').trim();
    if (cachedSecret.length >= 32) {
      return cachedSecret;
    }
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, generated, { mode: 0o600 });
  cachedSecret = generated;
  return generated;
}

export function resetAuthCache(): void {
  cachedSecret = null;
  revokedTokens.clear();
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const padded = input + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

/**
 * Creates a compact HMAC-SHA256 signed session token for local and LAN clients.
 */
export function issueSessionToken(
  user: AuthenticatedRequestUser,
  rememberMe = false,
  tokenVersion = 1
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadObj: TokenPayload = {
    sub: user.id,
    username: user.username,
    role: user.role,
    // exp === 0 means indefinite ("Mantener sesión iniciada") until explicit logout or password change
    exp: rememberMe ? 0 : Date.now() + SESSION_DURATION_MS,
    jti: crypto.randomBytes(12).toString('hex'),
    tv: tokenVersion,
  };
  const payload = base64UrlEncode(JSON.stringify(payloadObj));
  const signature = crypto
    .createHmac('sha256', getAuthSecret())
    .update(`${header}.${payload}`)
    .digest();
  return `${header}.${payload}.${base64UrlEncode(signature)}`;
}

export function revokeSessionToken(token: string): void {
  const parsed = verifySessionToken(token);
  if (parsed) {
    revokedTokens.add(parsed.jti);
  }
}

export function verifySessionToken(token: string): TokenPayload | null {
  const segments = token.split('.');
  if (segments.length !== 3) {
    return null;
  }
  const [header, payload, signature] = segments;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', getAuthSecret()).update(`${header}.${payload}`).digest()
  );

  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(base64UrlDecode(payload)) as TokenPayload;
    if (!decoded.sub || typeof decoded.exp !== 'number') {
      return null;
    }
    if (decoded.exp !== 0 && decoded.exp < Date.now()) {
      return null;
    }
    if (revokedTokens.has(decoded.jti)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  return authHeader.slice(7).trim() || null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({
      error: 'No has iniciado sesión. Inicia sesión para continuar.',
    });
    return;
  }

  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({
      error: 'Tu sesión ha expirado. Por favor vuelve a iniciar sesión.',
    });
    return;
  }

  const db = getDb();
  const user = db
    .prepare(
      'SELECT id, username, role, nombre_completo, activo, COALESCE(token_version, 1) AS token_version FROM users WHERE id = ?'
    )
    .get(payload.sub) as (Omit<UserRecord, 'password_hash'> & { token_version: number }) | undefined;

  if (!user || user.activo !== 1) {
    res.status(401).json({
      error: 'La cuenta de usuario no está activa. Contacta a la podóloga.',
    });
    return;
  }

  // Invalidate old tokens immediately if the user's password was changed/reset (survives restarts)
  const expectedTv = Number(user.token_version ?? 1);
  if (payload.tv !== undefined && payload.tv !== expectedTv) {
    res.status(401).json({
      error: 'Tu contraseña fue actualizada. Por seguridad, vuelve a iniciar sesión.',
    });
    return;
  }

  req.user = {
    id: user.id,
    username: user.username,
    role: user.role,
    nombre_completo: user.nombre_completo,
  };
  next();
}
