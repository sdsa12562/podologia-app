import crypto from 'crypto';
import express, { Router } from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import QRCode from 'qrcode';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import { getDb, getUploadsDir } from '../db';
import type { PhotoMoment, VisitPhotoRecord } from '../types';

export interface MobileOcrFile {
  id: string;
  name: string;
  mime: string;
  dataUrl: string;
  receivedAt: string;
}

interface BridgeSession {
  id: string;
  target: 'visit' | 'ocr';
  visitId?: number;
  patientId?: number;
  momento: PhotoMoment;
  patientName: string;
  createdByUserId: number | null;
  expiresAt: number;
  visitPhotos: VisitPhotoRecord[];
  ocrFiles: MobileOcrFile[];
}

const SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes
const sessions = new Map<string, BridgeSession>();

let lanServer: http.Server | null = null;
let lanPort: number | null = null;

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    if (session.expiresAt <= now) {
      sessions.delete(id);
    }
  }
}

export function detectLanIpv4(): string {
  const nets = os.networkInterfaces();
  const candidates: { address: string; priority: number }[] = [];

  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    const lowerName = name.toLowerCase();
    for (const net of list) {
      if (net.family !== 'IPv4' || net.internal) continue;
      if (net.address.startsWith('169.254.')) continue; // link-local APIPA
      let priority = 3;
      if (lowerName.includes('wi-fi') || lowerName.includes('wifi') || lowerName.includes('wlan')) {
        priority = 0;
      } else if (lowerName.includes('ethernet')) {
        priority = 1;
      } else if (
        lowerName.includes('vethernet') ||
        lowerName.includes('virtual') ||
        lowerName.includes('wsl') ||
        lowerName.includes('docker') ||
        lowerName.includes('tailscale')
      ) {
        priority = 5;
      }
      candidates.push({ address: net.address, priority });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.address ?? '127.0.0.1';
}

function parseImageDataUrl(dataUrl: string): { ext: string; mime: string; buffer: Buffer } | null {
  const match = /^data:(image\/(jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!match) return null;
  const mime = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const buffer = Buffer.from(match[3], 'base64');
  if (buffer.length < 32 || buffer.length > 18 * 1024 * 1024) return null;
  return { ext, mime, buffer };
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildMobileUploadHtml(session: BridgeSession): string {
  const modeLabel =
    session.target === 'visit'
      ? `Foto clínica (${session.momento.toUpperCase()})`
      : 'Documento / Expediente para Escáner OCR';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0" />
  <title>Cuidando Tus Pies · Subir foto</title>
  <style>
    * { box-sizing: border-box; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
    body { margin: 0; background: #f8fafc; color: #0f172a; padding: 20px; }
    .card { max-width: 460px; margin: 0 auto; background: #fff; border-radius: 22px; padding: 22px; box-shadow: 0 12px 30px rgba(15,23,42,0.08); border: 1px solid #e2e8f0; }
    .badge { display: inline-block; background: #d1fae5; color: #065f46; font-weight: 800; font-size: 12px; padding: 5px 12px; border-radius: 999px; }
    h1 { font-size: 21px; margin: 12px 0 4px; color: #064e3b; }
    p { font-size: 14px; color: #475569; margin: 4px 0 14px; line-height: 1.45; }
    .patient { background: #f1f5f9; border-radius: 14px; padding: 12px 14px; margin-bottom: 16px; font-size: 14px; }
    .btn { display: block; width: 100%; border: none; border-radius: 16px; padding: 16px; font-size: 16px; font-weight: 800; cursor: pointer; text-align: center; }
    .btn-primary { background: #047857; color: #fff; }
    .btn-primary:disabled { opacity: 0.55; }
    .btn-outline { background: #ecfdf5; color: #065f46; border: 2px dashed #10b981; margin-bottom: 12px; }
    input[type="file"] { display: none; }
    input[type="text"] { width: 100%; padding: 12px 14px; border-radius: 12px; border: 1px solid #cbd5e1; font-size: 15px; margin-bottom: 14px; }
    #preview { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-bottom: 14px; }
    #preview img { width: 100%; height: 110px; object-fit: cover; border-radius: 12px; border: 1px solid #cbd5e1; }
    #status { margin-top: 14px; font-size: 14px; font-weight: 700; text-align: center; min-height: 22px; }
    .ok { color: #047857; }
    .err { color: #b91c1c; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">Wi-Fi Local · Sin nube</span>
    <h1>Cuidando Tus Pies</h1>
    <p>Toma una foto con tu celular o elige de tu galería para enviarla directo a la computadora.</p>
    <div class="patient">
      <strong>Destino:</strong> ${escapeHtml(modeLabel)}<br />
      <strong>Paciente:</strong> ${escapeHtml(session.patientName || 'Escáner OCR')}
    </div>

    <label class="btn btn-outline" for="cameraInput">📷 Tomar foto con cámara</label>
    <input id="cameraInput" type="file" accept="image/*" capture="environment" />

    <label class="btn btn-outline" for="galleryInput" style="border-style:solid;background:#fff;border-color:#cbd5e1;color:#334155;">🖼️ Elegir de la galería</label>
    <input id="galleryInput" type="file" accept="image/*" multiple />

    <div id="preview"></div>
    ${
      session.target === 'visit'
        ? '<input id="notaInput" type="text" placeholder="Nota opcional (ej. Hallux derecho)" />'
        : ''
    }
    <button id="sendBtn" class="btn btn-primary" disabled>Enviar a la computadora</button>
    <div id="status"></div>
  </div>

  <script>
    const pending = [];
    const preview = document.getElementById('preview');
    const sendBtn = document.getElementById('sendBtn');
    const statusEl = document.getElementById('status');

    function compressImage(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = reject;
        reader.onload = () => {
          const img = new Image();
          img.onerror = reject;
          img.onload = () => {
            const maxDim = 1800;
            let w = img.width, h = img.height;
            if (w > maxDim || h > maxDim) {
              const r = Math.min(maxDim / w, maxDim / h);
              w = Math.round(w * r);
              h = Math.round(h * r);
            }
            const c = document.createElement('canvas');
            c.width = w; c.height = h;
            c.getContext('2d').drawImage(img, 0, 0, w, h);
            resolve({ name: file.name || ('foto-' + Date.now() + '.jpg'), dataUrl: c.toDataURL('image/jpeg', 0.88) });
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      });
    }

    async function handleFiles(files) {
      statusEl.className = '';
      statusEl.textContent = 'Preparando imagen...';
      for (const f of Array.from(files || [])) {
        try {
          const item = await compressImage(f);
          pending.push(item);
          const img = document.createElement('img');
          img.src = item.dataUrl;
          preview.appendChild(img);
        } catch {}
      }
      sendBtn.disabled = pending.length === 0;
      statusEl.textContent = pending.length + ' foto(s) lista(s) para enviar.';
    }

    document.getElementById('cameraInput').addEventListener('change', (e) => handleFiles(e.target.files));
    document.getElementById('galleryInput').addEventListener('change', (e) => handleFiles(e.target.files));

    sendBtn.addEventListener('click', async () => {
      if (pending.length === 0) return;
      sendBtn.disabled = true;
      statusEl.className = '';
      statusEl.textContent = 'Enviando a la computadora...';
      const notaEl = document.getElementById('notaInput');
      const nota = notaEl ? notaEl.value.trim() : '';
      let sent = 0;
      try {
        for (const item of pending) {
          const res = await fetch(window.location.pathname, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: item.name, dataUrl: item.dataUrl, nota }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Error al subir');
          sent++;
        }
        pending.length = 0;
        preview.innerHTML = '';
        statusEl.className = 'ok';
        statusEl.textContent = '✅ ¡Listo! Se enviaron ' + sent + ' foto(s) a la computadora. Puedes tomar otra si deseas.';
      } catch (err) {
        statusEl.className = 'err';
        statusEl.textContent = '❌ ' + (err.message || 'No se pudo enviar. Verifica que estés en el mismo Wi-Fi.');
        sendBtn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

function ensureLanBridgeServer(): Promise<number> {
  if (lanServer && lanPort !== null) {
    return Promise.resolve(lanPort);
  }

  const bridgeApp = express();
  bridgeApp.use(express.json({ limit: '25mb' }));

  bridgeApp.get('/upload/:token', (req, res) => {
    pruneExpiredSessions();
    const session = sessions.get(req.params.token);
    if (!session) {
      res
        .status(404)
        .type('html')
        .send(
          '<!DOCTYPE html><html lang="es"><body style="font-family:sans-serif;padding:30px;text-align:center;"><h2>Enlace expirado</h2><p>Vuelve a generar el código QR desde la computadora.</p></body></html>'
        );
      return;
    }
    res.type('html').send(buildMobileUploadHtml(session));
  });

  bridgeApp.post('/upload/:token', (req, res) => {
    pruneExpiredSessions();
    const session = sessions.get(req.params.token);
    if (!session) {
      res.status(404).json({ error: 'Sesión QR expirada. Genera un nuevo código QR en la PC.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const parsed = parseImageDataUrl(dataUrl);
    if (!parsed) {
      res.status(400).json({ error: 'La imagen enviada no es válida (usa JPG, PNG o WEBP).' });
      return;
    }

    if (session.target === 'visit' && session.visitId && session.patientId) {
      const visitsDir = path.join(getUploadsDir(), 'visits');
      fs.mkdirSync(visitsDir, { recursive: true });
      const filename = `visit_${session.visitId}_${session.momento}_${Date.now()}_${crypto
        .randomBytes(3)
        .toString('hex')}.${parsed.ext}`;
      const relativePath = path.posix.join('visits', filename);
      fs.writeFileSync(path.join(visitsDir, filename), parsed.buffer);

      const nota = typeof body.nota === 'string' && body.nota.trim() ? body.nota.trim() : null;
      const db = getDb();
      const info = db
        .prepare(
          `INSERT INTO visit_photos (visit_id, patient_id, momento, file_path, nota)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(session.visitId, session.patientId, session.momento, relativePath, nota);

      const created = db
        .prepare('SELECT * FROM visit_photos WHERE id = ?')
        .get(info.lastInsertRowid) as VisitPhotoRecord;
      session.visitPhotos.push(created);

      logActivity({
        module: 'visits',
        action: 'mobile_photo_upload',
        entityType: 'visit_photo',
        entityId: created.id,
        summary: `Recibió foto (${session.momento}) desde celular Wi-Fi para consulta #${session.visitId}`,
      });

      res.status(201).json({ ok: true, photoId: created.id });
      return;
    }

    // OCR target: hold in session memory for desktop OCR scanner to receive immediately
    const rawName = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : `celular_${Date.now()}.${parsed.ext}`;
    const ocrFile: MobileOcrFile = {
      id: crypto.randomUUID(),
      name: rawName,
      mime: parsed.mime,
      dataUrl: `data:${parsed.mime};base64,${parsed.buffer.toString('base64')}`,
      receivedAt: new Date().toISOString(),
    };
    session.ocrFiles.push(ocrFile);
    res.status(201).json({ ok: true, fileId: ocrFile.id });
  });

  return new Promise((resolve, reject) => {
    const server = http.createServer(bridgeApp);
    server.once('error', reject);
    server.listen(0, '0.0.0.0', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('No se pudo abrir el puente Wi-Fi local.'));
        return;
      }
      lanServer = server;
      lanPort = addr.port;
      console.log(`[mobile-bridge] Local Wi-Fi photo bridge listening on 0.0.0.0:${lanPort}`);
      resolve(lanPort);
    });
  });
}

export function closeMobileBridgeServer(): void {
  sessions.clear();
  if (lanServer) {
    try {
      lanServer.close();
    } catch {
      // ignore
    }
    lanServer = null;
    lanPort = null;
  }
}

const router = Router();
router.use(requireAuth);

router.post('/sessions', async (req, res, next) => {
  try {
    pruneExpiredSessions();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const target = body.target === 'visit' ? 'visit' : 'ocr';
    const momento: PhotoMoment =
      body.momento === 'despues' || body.momento === 'seguimiento' ? body.momento : 'antes';

    let visitId: number | undefined;
    let patientId: number | undefined;
    let patientName = typeof body.patientName === 'string' ? body.patientName.trim() : '';

    if (target === 'visit') {
      const parsedVisitId = Number(body.visitId);
      if (!Number.isInteger(parsedVisitId) || parsedVisitId <= 0) {
        res.status(400).json({ error: 'Consulta inválida para subir foto desde celular.' });
        return;
      }
      const db = getDb();
      const visitRow = db
        .prepare(
          `SELECT v.id, v.patient_id, p.apellidos, p.nombres
           FROM visits v
           INNER JOIN patients p ON p.id = v.patient_id
           WHERE v.id = ?`
        )
        .get(parsedVisitId) as
        | { id: number; patient_id: number; apellidos: string; nombres: string }
        | undefined;
      if (!visitRow) {
        res.status(404).json({ error: 'No se encontró la consulta seleccionada.' });
        return;
      }
      visitId = visitRow.id;
      patientId = visitRow.patient_id;
      patientName = `${visitRow.apellidos}, ${visitRow.nombres}`;
    }

    const port = await ensureLanBridgeServer();
    const lanIp = detectLanIpv4();
    const sessionId = crypto.randomBytes(12).toString('hex');
    const expiresAt = Date.now() + SESSION_TTL_MS;

    const session: BridgeSession = {
      id: sessionId,
      target,
      visitId,
      patientId,
      momento,
      patientName,
      createdByUserId: req.user?.id ?? null,
      expiresAt,
      visitPhotos: [],
      ocrFiles: [],
    };
    sessions.set(sessionId, session);

    const uploadUrl = `http://${lanIp}:${port}/upload/${sessionId}`;
    const qrDataUrl = await QRCode.toDataURL(uploadUrl, {
      width: 260,
      margin: 2,
      color: { dark: '#064e3b', light: '#ffffff' },
    });

    res.status(201).json({
      sessionId,
      uploadUrl,
      qrDataUrl,
      lanIp,
      port,
      expiresAt: new Date(expiresAt).toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/sessions/:sessionId', (req, res) => {
  pruneExpiredSessions();
  const session = sessions.get(req.params.sessionId);
  if (!session) {
    res.status(404).json({ error: 'Sesión QR no encontrada o expirada.' });
    return;
  }

  res.json({
    sessionId: session.id,
    target: session.target,
    uploadedCount:
      session.target === 'visit' ? session.visitPhotos.length : session.ocrFiles.length,
    visitPhotos: session.visitPhotos,
    ocrFiles: session.ocrFiles,
    expiresAt: new Date(session.expiresAt).toISOString(),
  });
});

router.delete('/sessions/:sessionId', (req, res) => {
  sessions.delete(req.params.sessionId);
  res.json({ ok: true });
});

export default router;
