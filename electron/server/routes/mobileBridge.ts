import crypto from 'crypto';
import express, { Router } from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import QRCode from 'qrcode';
import { logActivity } from '../audit';
import { requireAuth } from '../auth';
import { getDb, getSetting, getUploadsDir, setSetting } from '../db';
import { assertVisitAcceptsPhotos, validateClinicalImageBuffer } from '../mediaValidation';
import type { PhotoMoment, VisitPhotoRecord } from '../types';

export interface MobileOcrFile {
  id: string;
  name: string;
  mime: string;
  dataUrl: string;
  receivedAt: string;
}

export interface ActiveMobileTarget {
  target: 'visit' | 'ocr';
  visitId?: number;
  patientId?: number;
  momento: PhotoMoment;
  patientName: string;
  updatedAt: string;
  revision: number;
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

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours for per-modal tracking handles
const DEFAULT_BRIDGE_PORT = 3457;
const MAX_OCR_INBOX = 20;
const MAX_OCR_BYTES = 25 * 1024 * 1024; // 25 MB cap per inbox/session
const OCR_SCAN_TTL_MS = 30 * 60 * 1000; // 30 minutes TTL for unscoped/session OCR scans

const sessions = new Map<string, BridgeSession>();
let ocrInbox: MobileOcrFile[] = [];
const visitInbox = new Map<number, VisitPhotoRecord[]>();

let activeTargetRevision = 1;
let activeTarget: ActiveMobileTarget | null = {
  target: 'ocr',
  momento: 'antes',
  patientName: 'Escáner OCR',
  updatedAt: new Date().toISOString(),
  revision: activeTargetRevision,
};

let lanServer: http.Server | null = null;
let lanPort: number | null = null;

function pruneAndCapOcrList(list: MobileOcrFile[], nowMs = Date.now()): MobileOcrFile[] {
  const fresh = list.filter((item) => {
    const ts = Date.parse(item.receivedAt);
    return Number.isFinite(ts) && ts + OCR_SCAN_TTL_MS > nowMs;
  });

  // Enforce max item count (evict oldest first)
  let trimmed = fresh.length > MAX_OCR_INBOX ? fresh.slice(-MAX_OCR_INBOX) : fresh;

  // Enforce max total byte cap (evict oldest first)
  let totalBytes = trimmed.reduce((sum, f) => sum + Buffer.byteLength(f.dataUrl, 'utf8'), 0);
  while (totalBytes > MAX_OCR_BYTES && trimmed.length > 1) {
    const removed = trimmed.shift();
    if (removed) {
      totalBytes -= Buffer.byteLength(removed.dataUrl, 'utf8');
    }
  }
  return trimmed;
}

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    if (session.expiresAt <= now) {
      sessions.delete(id);
    } else if (session.ocrFiles.length > 0) {
      session.ocrFiles = pruneAndCapOcrList(session.ocrFiles, now);
    }
  }
  if (ocrInbox.length > 0) {
    ocrInbox = pruneAndCapOcrList(ocrInbox, now);
  }
}

export function getOrCreateMobilePairToken(): string {
  const existing = getSetting('mobile_bridge_token', '').trim();
  if (existing.length >= 32) {
    return existing;
  }
  const created = crypto.randomBytes(24).toString('hex');
  setSetting('mobile_bridge_token', created);
  return created;
}

export function regenerateMobilePairToken(): string {
  const created = crypto.randomBytes(24).toString('hex');
  setSetting('mobile_bridge_token', created);
  return created;
}

function isValidPairToken(candidate: string | undefined | null): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const expected = getOrCreateMobilePairToken();
  const a = Buffer.from(candidate.trim(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractPairTokenFromRequest(req: express.Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const q = req.query.pair;
  if (typeof q === 'string' && q.trim()) {
    return q.trim();
  }
  const h = req.headers['x-mobile-pair'];
  if (typeof h === 'string' && h.trim()) {
    return h.trim();
  }
  return null;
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
  const match = /^data:(image\/(jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(dataUrl.trim());
  if (!match) return null;
  const mime = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const buffer = Buffer.from(match[3], 'base64');
  if (buffer.length < 12 || buffer.length > 18 * 1024 * 1024) return null;
  // C16: Validate real binary image signature & structural header
  const imgCheck = validateClinicalImageBuffer(buffer, mime);
  if (!imgCheck.valid) return null;
  return { ext, mime, buffer };
}

function saveVisitPhotoFromBridge(params: {
  visitId: number;
  patientId: number;
  momento: PhotoMoment;
  parsed: { ext: string; mime: string; buffer: Buffer };
  nota: string | null;
}): VisitPhotoRecord {
  const db = getDb();
  // C13: Enforce shared visit photo-attachment policy BEFORE writing any file or DB row
  const policy = assertVisitAcceptsPhotos(db, params.visitId, params.patientId);
  if (!policy.ok) {
    const err = new Error(policy.error) as Error & { statusCode?: number };
    err.statusCode = policy.status;
    throw err;
  }

  const visitsDir = path.join(getUploadsDir(), 'visits');
  fs.mkdirSync(visitsDir, { recursive: true });
  const filename = `visit_${params.visitId}_${params.momento}_${Date.now()}_${crypto
    .randomBytes(3)
    .toString('hex')}.${params.parsed.ext}`;
  const relativePath = path.posix.join('visits', filename);
  fs.writeFileSync(path.join(visitsDir, filename), params.parsed.buffer);

  const info = db
    .prepare(
      `INSERT INTO visit_photos (visit_id, patient_id, momento, file_path, nota)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(params.visitId, params.patientId, params.momento, relativePath, params.nota);

  const created = db
    .prepare('SELECT * FROM visit_photos WHERE id = ?')
    .get(info.lastInsertRowid) as VisitPhotoRecord;

  // Notify any open modal session watching this visit AND the persistent visit inbox
  for (const s of sessions.values()) {
    if (s.target === 'visit' && s.visitId === params.visitId) {
      s.visitPhotos.push(created);
    }
  }
  const existing = visitInbox.get(params.visitId) ?? [];
  existing.push(created);
  visitInbox.set(params.visitId, existing.slice(-30));

  logActivity({
    module: 'visits',
    action: 'mobile_photo_upload',
    entityType: 'visit_photo',
    entityId: created.id,
    summary: `Recibió foto (${params.momento}) desde celular Wi-Fi para consulta #${params.visitId}`,
  });

  return created;
}

/**
 * M02: Enqueues an OCR scan without ever duplicating unscoped scans across multiple concurrent sessions,
 * while enforcing per-list item count (MAX_OCR_INBOX), total byte cap (25 MB), and 30-min TTL.
 */
function enqueueOcrFileFromBridge(params: {
  name: string;
  parsed: { ext: string; mime: string; buffer: Buffer };
  session?: BridgeSession;
}): MobileOcrFile {
  pruneExpiredSessions();
  const ocrFile: MobileOcrFile = {
    id: crypto.randomUUID(),
    name: params.name,
    mime: params.parsed.mime,
    dataUrl: `data:${params.parsed.mime};base64,${params.parsed.buffer.toString('base64')}`,
    receivedAt: new Date().toISOString(),
  };

  if (params.session) {
    params.session.ocrFiles.push(ocrFile);
    params.session.ocrFiles = pruneAndCapOcrList(params.session.ocrFiles);
    return ocrFile;
  }

  const now = Date.now();
  const activeOcrSessions = Array.from(sessions.values()).filter(
    (s) => s.target === 'ocr' && s.expiresAt > now
  );

  if (activeOcrSessions.length === 1) {
    activeOcrSessions[0].ocrFiles.push(ocrFile);
    activeOcrSessions[0].ocrFiles = pruneAndCapOcrList(activeOcrSessions[0].ocrFiles, now);
    return ocrFile;
  }

  // 0 or >1 concurrent OCR sessions open: keep ONLY in unassigned ocrInbox (never duplicate across sessions!)
  ocrInbox.push(ocrFile);
  ocrInbox = pruneAndCapOcrList(ocrInbox, now);
  return ocrFile;
}

function buildPersistentMobileHtml(): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-title" content="Cuidando Tus Pies" />
  <title>Cuidando Tus Pies · Celular vinculado</title>
  <style>
    * { box-sizing: border-box; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
    body { margin: 0; background: #f8fafc; color: #0f172a; padding: 16px; }
    .card { max-width: 480px; margin: 0 auto; background: #fff; border-radius: 24px; padding: 20px; box-shadow: 0 12px 30px rgba(15,23,42,0.08); border: 1px solid #e2e8f0; }
    .top-badges { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; justify-content: space-between; }
    .badge { display: inline-flex; align-items: center; gap: 6px; background: #d1fae5; color: #065f46; font-weight: 800; font-size: 12px; padding: 5px 11px; border-radius: 999px; }
    .badge-warn { background: #fef3c7; color: #92400e; }
    .badge-err { background: #fee2e2; color: #991b1b; }
    h1 { font-size: 21px; margin: 12px 0 4px; color: #064e3b; }
    p { font-size: 13.5px; color: #475569; margin: 4px 0 14px; line-height: 1.45; }
    .tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 14px; background: #f1f5f9; padding: 5px; border-radius: 14px; }
    .tab { border: none; background: transparent; border-radius: 10px; padding: 10px 6px; font-size: 12px; font-weight: 800; color: #475569; cursor: pointer; }
    .tab.active { background: #047857; color: #fff; box-shadow: 0 2px 6px rgba(4,120,87,0.25); }
    .box { background: #f1f5f9; border-radius: 14px; padding: 12px 14px; margin-bottom: 14px; font-size: 13.5px; }
    .box strong { color: #0f172a; }
    .field-label { display: block; font-size: 11px; font-weight: 800; text-transform: uppercase; color: #64748b; margin-bottom: 5px; }
    select, input[type="text"] { width: 100%; padding: 11px 12px; border-radius: 12px; border: 1px solid #cbd5e1; font-size: 14px; margin-bottom: 10px; background: #fff; color: #0f172a; }
    .moment-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 10px; }
    .moment-btn { border: 1px solid #cbd5e1; background: #fff; border-radius: 10px; padding: 9px 6px; font-size: 12px; font-weight: 800; color: #334155; cursor: pointer; }
    .moment-btn.active { border-color: #047857; background: #d1fae5; color: #065f46; }
    .btn { display: block; width: 100%; border: none; border-radius: 16px; padding: 15px; font-size: 15.5px; font-weight: 800; cursor: pointer; text-align: center; }
    .btn-primary { background: #047857; color: #fff; }
    .btn-primary:disabled { opacity: 0.5; }
    .btn-outline { background: #ecfdf5; color: #065f46; border: 2px dashed #10b981; margin-bottom: 10px; }
    .btn-secondary { background: #fff; color: #334155; border: 1px solid #cbd5e1; margin-bottom: 12px; }
    input[type="file"] { display: none; }
    #preview { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-bottom: 12px; }
    #preview .thumb { position: relative; }
    #preview img { width: 100%; height: 110px; object-fit: cover; border-radius: 12px; border: 1px solid #cbd5e1; display: block; }
    #preview .rm { position: absolute; top: 5px; right: 5px; background: rgba(15,23,42,0.75); color: #fff; border: none; width: 24px; height: 24px; border-radius: 999px; font-weight: 800; cursor: pointer; }
    #status { margin-top: 12px; font-size: 14px; font-weight: 700; text-align: center; min-height: 22px; }
    .ok { color: #047857; }
    .err { color: #b91c1c; }
    .tip { margin-top: 14px; font-size: 12px; color: #64748b; text-align: center; line-height: 1.4; }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="card">
    <div class="top-badges">
      <span class="badge">Wi-Fi Local · Sin nube</span>
      <span id="connBadge" class="badge badge-warn">Conectando...</span>
    </div>
    <h1>Cuidando Tus Pies</h1>
    <p>Tu celular queda vinculado permanentemente en esta red local. Toma fotos o elige de tu galería y envíalas directo a la computadora.</p>

    <div id="unpairedBox" class="box hidden" style="background:#fef2f2;border:1px solid #fecaca;color:#991b1b;">
      <strong>Celular no vinculado</strong><br />
      Escanea el código QR una sola vez desde la computadora (en <em>Escáner OCR</em> o en las fotos de una consulta) para guardar tu sesión permanentemente.
    </div>

    <div id="mainApp" class="hidden">
      <div class="tabs">
        <button type="button" class="tab active" data-mode="active">🖥️ PC activa</button>
        <button type="button" class="tab" data-mode="ocr">📄 Escáner OCR</button>
        <button type="button" class="tab" data-mode="visit">📷 Consulta</button>
      </div>

      <div id="activePanel" class="box">
        <div style="font-size:11px;font-weight:800;text-transform:uppercase;color:#047857;margin-bottom:4px;">Destino sincronizado con la PC</div>
        <div id="activeTargetDesc"><strong>Destino:</strong> Escáner OCR</div>
      </div>

      <div id="ocrPanel" class="box hidden">
        <strong>Destino:</strong> Bandeja del Escáner OCR<br />
        <span style="font-size:12px;color:#64748b;">Aparecerá automáticamente al abrir el Escáner OCR en la computadora.</span>
      </div>

      <div id="visitPanel" class="box hidden">
        <label class="field-label" for="patientVisitSelect">Paciente y última consulta</label>
        <select id="patientVisitSelect"></select>
        <label class="field-label">Momento de la foto</label>
        <div class="moment-row">
          <button type="button" class="moment-btn active" data-moment="antes">Antes</button>
          <button type="button" class="moment-btn" data-moment="despues">Después</button>
          <button type="button" class="moment-btn" data-moment="seguimiento">Seguimiento</button>
        </div>
      </div>

      <label class="btn btn-outline" for="cameraInput">📷 Tomar foto con cámara</label>
      <input id="cameraInput" type="file" accept="image/*" capture="environment" />

      <label class="btn btn-secondary" for="galleryInput">🖼️ Elegir de la galería</label>
      <input id="galleryInput" type="file" accept="image/*" multiple />

      <div id="preview"></div>
      <input id="notaInput" class="hidden" type="text" placeholder="Nota opcional (ej. Hallux derecho)" />

      <button id="sendBtn" class="btn btn-primary" disabled>Enviar a la computadora</button>
      <div id="status"></div>

      <p class="tip">
        💡 Consejo: Guarda esta página en <strong>Favoritos</strong> o en tu <strong>Pantalla de inicio</strong> para enviar fotos en cualquier momento sin volver a escanear el QR.
      </p>
    </div>
  </div>

  <script>
    const TOKEN_KEY = 'ctp_mobile_pair_token';
    const urlParams = new URLSearchParams(window.location.search);
    const pairFromUrl = urlParams.get('pair');
    if (pairFromUrl && pairFromUrl.trim().length >= 16) {
      try { localStorage.setItem(TOKEN_KEY, pairFromUrl.trim()); } catch {}
      try { window.history.replaceState(null, '', '/mobile'); } catch {}
    }

    let pairToken = '';
    try { pairToken = localStorage.getItem(TOKEN_KEY) || ''; } catch {}
    if (!pairToken && pairFromUrl) pairToken = pairFromUrl.trim();

    let selectedMode = 'active';
    let selectedMoment = 'antes';
    let latestContext = null;
    let pinnedDestination = null;
    const pending = [];

    const connBadge = document.getElementById('connBadge');
    const unpairedBox = document.getElementById('unpairedBox');
    const mainApp = document.getElementById('mainApp');
    const activePanel = document.getElementById('activePanel');
    const ocrPanel = document.getElementById('ocrPanel');
    const visitPanel = document.getElementById('visitPanel');
    const activeTargetDesc = document.getElementById('activeTargetDesc');
    const patientVisitSelect = document.getElementById('patientVisitSelect');
    const notaInput = document.getElementById('notaInput');
    const preview = document.getElementById('preview');
    const sendBtn = document.getElementById('sendBtn');
    const statusEl = document.getElementById('status');

    function snapshotActiveDestination() {
      const at = latestContext && latestContext.activeTarget;
      if (!at) return null;
      return {
        target: at.target || 'ocr',
        visitId: at.visitId || null,
        patientId: at.patientId || null,
        momento: at.momento || 'antes',
        patientName: at.patientName || 'Escáner OCR',
        targetUpdatedAt: at.updatedAt || '',
        targetRevision: typeof at.revision === 'number' ? at.revision : null,
      };
    }

    function updateNotaVisibility() {
      const refTarget = (selectedMode === 'active' && pinnedDestination) ? pinnedDestination : (latestContext && latestContext.activeTarget);
      const isVisit =
        selectedMode === 'visit' ||
        (selectedMode === 'active' && refTarget && refTarget.target === 'visit');
      notaInput.classList.toggle('hidden', !isVisit);
    }

    function setMode(mode) {
      selectedMode = mode;
      if (mode !== 'active') {
        pinnedDestination = null;
      }
      document.querySelectorAll('.tab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
      });
      activePanel.classList.toggle('hidden', mode !== 'active');
      ocrPanel.classList.toggle('hidden', mode !== 'ocr');
      visitPanel.classList.toggle('hidden', mode !== 'visit');
      updateNotaVisibility();
    }

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });

    document.querySelectorAll('.moment-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedMoment = btn.dataset.moment;
        document.querySelectorAll('.moment-btn').forEach((b) => {
          b.classList.toggle('active', b.dataset.moment === selectedMoment);
        });
      });
    });

    function renderPreview() {
      preview.innerHTML = '';
      pending.forEach((item, idx) => {
        const wrap = document.createElement('div');
        wrap.className = 'thumb';
        const img = document.createElement('img');
        img.src = item.dataUrl;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'rm';
        rm.textContent = '×';
        rm.onclick = () => {
          pending.splice(idx, 1);
          if (pending.length === 0) pinnedDestination = null;
          renderPreview();
          sendBtn.disabled = pending.length === 0;
          statusEl.textContent = pending.length ? pending.length + ' foto(s) lista(s) para enviar.' : '';
        };
        wrap.appendChild(img);
        wrap.appendChild(rm);
        preview.appendChild(wrap);
      });
    }

    async function refreshContext() {
      if (!pairToken) {
        connBadge.className = 'badge badge-err';
        connBadge.textContent = 'Sin vincular';
        unpairedBox.classList.remove('hidden');
        mainApp.classList.add('hidden');
        return;
      }
      try {
        const res = await fetch('/mobile/api/context', {
          headers: { Authorization: 'Bearer ' + pairToken },
          cache: 'no-store',
        });
        if (res.status === 401) {
          connBadge.className = 'badge badge-err';
          connBadge.textContent = 'Código revocado';
          unpairedBox.classList.remove('hidden');
          mainApp.classList.add('hidden');
          return;
        }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const ctx = await res.json();
        latestContext = ctx;
        connBadge.className = 'badge';
        connBadge.textContent = '✓ Sesión guardada';
        unpairedBox.classList.add('hidden');
        mainApp.classList.remove('hidden');

        const at = ctx.activeTarget;
        activeTargetDesc.textContent = '';
        const titleStrong = document.createElement('strong');
        if (!at) {
          titleStrong.textContent = 'Sin destino activo en la PC';
          activeTargetDesc.appendChild(titleStrong);
          activeTargetDesc.appendChild(document.createElement('br'));
          activeTargetDesc.appendChild(
            document.createTextNode('Abre una consulta en la PC o cambia a la pestaña Consulta / Escáner OCR.')
          );
        } else if (at.target === 'visit') {
          titleStrong.textContent = 'Foto de consulta (' + String(at.momento || 'antes').toUpperCase() + ')';
          activeTargetDesc.appendChild(titleStrong);
          activeTargetDesc.appendChild(document.createElement('br'));
          activeTargetDesc.appendChild(document.createTextNode('Paciente: ' + String(at.patientName || 'Expediente')));
        } else {
          titleStrong.textContent = 'Escáner OCR / Documento';
          activeTargetDesc.appendChild(titleStrong);
          activeTargetDesc.appendChild(document.createElement('br'));
          activeTargetDesc.appendChild(
            document.createTextNode('Paciente: ' + String(at.patientName || 'Escáner OCR'))
          );
        }

        const prevVal = patientVisitSelect.value;
        const visitsList = ctx.recentVisits || [];
        patientVisitSelect.textContent = '';
        if (visitsList.length === 0) {
          const emptyOpt = document.createElement('option');
          emptyOpt.value = '';
          emptyOpt.textContent = 'No hay consultas registradas aún';
          patientVisitSelect.appendChild(emptyOpt);
        } else {
          for (const v of visitsList) {
            const opt = document.createElement('option');
            opt.value = String(v.visit_id);
            opt.textContent = String(v.apellidos || '') + ', ' + String(v.nombres || '') + ' (' + String(v.fecha || '') + ')';
            patientVisitSelect.appendChild(opt);
          }
          if (prevVal && visitsList.some((v) => String(v.visit_id) === prevVal)) {
            patientVisitSelect.value = prevVal;
          }
        }
        updateNotaVisibility();
      } catch {
        connBadge.className = 'badge badge-warn';
        connBadge.textContent = 'Reconectando...';
      }
    }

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
      if (selectedMode === 'active' && !pinnedDestination) {
        pinnedDestination = snapshotActiveDestination();
      }
      statusEl.className = '';
      statusEl.textContent = 'Preparando imagen...';
      for (const f of Array.from(files || [])) {
        try {
          const item = await compressImage(f);
          pending.push(item);
        } catch {}
      }
      renderPreview();
      sendBtn.disabled = pending.length === 0;
      const pinNote =
        selectedMode === 'active' && pinnedDestination
          ? ' (destino fijado: ' + pinnedDestination.patientName + ')'
          : '';
      statusEl.textContent = pending.length + ' foto(s) lista(s) para enviar' + pinNote + '.';
    }

    document.getElementById('cameraInput').addEventListener('change', (e) => {
      handleFiles(e.target.files);
      e.target.value = '';
    });
    document.getElementById('galleryInput').addEventListener('change', (e) => {
      handleFiles(e.target.files);
      e.target.value = '';
    });

    async function dispatchPendingBatch(forcePinned) {
      if (pending.length === 0 || !pairToken) return;
      sendBtn.disabled = true;
      statusEl.className = '';
      statusEl.textContent = 'Enviando a la computadora...';

      if (selectedMode === 'active' && !pinnedDestination) {
        pinnedDestination = snapshotActiveDestination();
      }

      const payloadBase = {
        mode: selectedMode,
        nota: notaInput.value.trim(),
      };
      if (selectedMode === 'visit') {
        const vid = Number(patientVisitSelect.value);
        if (!vid) {
          statusEl.className = 'err';
          statusEl.textContent = '❌ Selecciona una consulta para guardar la foto.';
          sendBtn.disabled = false;
          return;
        }
        payloadBase.visitId = vid;
        payloadBase.momento = selectedMoment;
      } else if (selectedMode === 'active' && pinnedDestination) {
        payloadBase.pinnedTarget = pinnedDestination.target;
        payloadBase.pinnedVisitId = pinnedDestination.visitId;
        payloadBase.pinnedPatientId = pinnedDestination.patientId;
        payloadBase.pinnedMomento = pinnedDestination.momento;
        payloadBase.pinnedTargetUpdatedAt = pinnedDestination.targetUpdatedAt;
        payloadBase.targetVisitId = pinnedDestination.visitId;
        payloadBase.targetPatientId = pinnedDestination.patientId;
        payloadBase.targetRevision = pinnedDestination.targetRevision;
        if (forcePinned) {
          payloadBase.forcePinned = true;
        }
      }

      let sent = 0;
      let lastLabel = '';
      try {
        while (pending.length > 0) {
          const item = pending[0];
          const res = await fetch('/mobile/api/upload', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + pairToken,
            },
            body: JSON.stringify({
              ...payloadBase,
              name: item.name,
              dataUrl: item.dataUrl,
            }),
          });
          const data = await res.json();
          if (res.status === 409) {
            await refreshContext();
            statusEl.className = 'err';
            statusEl.textContent =
              '⚠️ ' +
              (data.error || 'La PC cambió de paciente/consulta durante el envío.') +
              ' Revisa la pantalla de la PC antes de reintentar.';
            const keepOriginal =
              pinnedDestination &&
              pinnedDestination.visitId &&
              data.code === 'TARGET_CHANGED' &&
              window.confirm(
                (data.error || 'La PC cambió de paciente/consulta.') +
                  '\\n\\nPulsa Aceptar para enviar las fotos restantes al destino original (' +
                  (pinnedDestination ? pinnedDestination.patientName : 'original') +
                  '), o Cancelar para actualizar al nuevo paciente activo.'
              );
            if (keepOriginal) {
              await dispatchPendingBatch(true);
              return;
            }
            pinnedDestination = snapshotActiveDestination();
            sendBtn.disabled = false;
            return;
          }
          if (!res.ok) throw new Error(data.error || 'Error al subir');
          lastLabel = data.destinationLabel || '';
          pending.shift();
          renderPreview();
          sent++;
        }
        pinnedDestination = null;
        notaInput.value = '';
        statusEl.className = 'ok';
        statusEl.textContent = '✅ ¡Listo! Se enviaron ' + sent + ' foto(s)' + (lastLabel ? ' a ' + lastLabel : '') + '. Puedes seguir enviando más.';
      } catch (err) {
        statusEl.className = 'err';
        statusEl.textContent = '❌ ' + (err.message || 'No se pudo enviar. Verifica que la app esté abierta en la PC y en el mismo Wi-Fi.');
        sendBtn.disabled = false;
      }
    }

    sendBtn.addEventListener('click', () => {
      void dispatchPendingBatch(false);
    });

    refreshContext();
    setInterval(refreshContext, 3000);
  </script>
</body>
</html>`;
}

function listenOnPort(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('No se pudo abrir el puente Wi-Fi local.'));
        return;
      }
      resolve(addr.port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '0.0.0.0');
  });
}

export async function ensureLanBridgeServer(): Promise<number> {
  if (lanServer && lanPort !== null) {
    return lanPort;
  }

  const bridgeApp = express();
  bridgeApp.use(express.json({ limit: '25mb' }));

  // Persistent mobile phone portal ("scan once, stay linked")
  bridgeApp.get('/', (_req, res) => {
    res.redirect('/mobile');
  });

  bridgeApp.get('/mobile', (_req, res) => {
    res.type('html').send(buildPersistentMobileHtml());
  });

  bridgeApp.get('/mobile/api/context', (req, res) => {
    const token = extractPairTokenFromRequest(req);
    if (!isValidPairToken(token)) {
      res.status(401).json({ error: 'Celular no vinculado. Escanea el QR desde la PC.' });
      return;
    }

    const db = getDb();
    const recentVisits = db
      .prepare(
        `SELECT v.id AS visit_id, v.patient_id, v.fecha, p.apellidos, p.nombres
         FROM visits v
         INNER JOIN patients p ON p.id = v.patient_id
         WHERE v.id IN (
           SELECT MAX(v2.id) FROM visits v2 GROUP BY v2.patient_id
         )
         ORDER BY v.fecha DESC, v.id DESC
         LIMIT 40`
      )
      .all() as {
      visit_id: number;
      patient_id: number;
      fecha: string;
      apellidos: string;
      nombres: string;
    }[];

    res.json({
      ok: true,
      activeTarget,
      recentVisits,
    });
  });

  const handleMobileUpload: express.RequestHandler = (req, res) => {
    const token = extractPairTokenFromRequest(req);
    if (!isValidPairToken(token)) {
      res.status(401).json({ error: 'Celular no vinculado o código revocado. Escanea el QR en la PC.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const parsed = parseImageDataUrl(dataUrl);
    if (!parsed) {
      res.status(400).json({ error: 'La imagen enviada no es válida (usa JPG, PNG o WEBP).' });
      return;
    }

    const mode = body.mode === 'ocr' || body.mode === 'visit' ? body.mode : 'active';
    const nota = typeof body.nota === 'string' && body.nota.trim() ? body.nota.trim() : null;
    const rawName =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim()
        : `celular_${Date.now()}.${parsed.ext}`;

    const parseOptPositiveInt = (v: unknown): number | null => {
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      return Number.isInteger(n) && n > 0 ? n : null;
    };

    const reqTargetRevision = parseOptPositiveInt(body.targetRevision);
    const reqTargetPatientId =
      parseOptPositiveInt(body.targetPatientId) ?? parseOptPositiveInt(body.pinnedPatientId);
    const reqTargetVisitId =
      parseOptPositiveInt(body.targetVisitId) ?? parseOptPositiveInt(body.pinnedVisitId);
    const forcePinned = body.forcePinned === true;

    // Resolve final target (visit vs OCR)
    let resolvedTarget: 'visit' | 'ocr' = 'ocr';
    let visitId: number | undefined;
    let patientId: number | undefined;
    let momento: PhotoMoment = 'antes';
    let destinationLabel = 'Escáner OCR';

    if (mode === 'visit') {
      const requestedVisitId = parseOptPositiveInt(body.visitId) ?? reqTargetVisitId;
      if (!requestedVisitId) {
        res.status(400).json({ error: 'Selecciona una consulta válida antes de enviar.' });
        return;
      }
      if (
        reqTargetRevision !== null &&
        (!activeTarget || activeTarget.revision !== reqTargetRevision)
      ) {
        res.status(409).json({
          error: 'El destino activo de la computadora cambió antes de subir la fotografía. Actualiza la pantalla e intenta de nuevo.',
          code: 'TARGET_CHANGED',
          currentTarget: activeTarget,
          currentRevision: activeTargetRevision,
        });
        return;
      }
      const db = getDb();
      const row = db
        .prepare(
          `SELECT v.id, v.patient_id, p.apellidos, p.nombres
           FROM visits v
           INNER JOIN patients p ON p.id = v.patient_id
           WHERE v.id = ?`
        )
        .get(requestedVisitId) as
        | { id: number; patient_id: number; apellidos: string; nombres: string }
        | undefined;
      if (!row) {
        res.status(404).json({ error: 'No se encontró la consulta seleccionada.' });
        return;
      }
      if (reqTargetPatientId !== null && row.patient_id !== reqTargetPatientId) {
        res.status(409).json({
          error: 'La consulta seleccionada no corresponde al paciente fijado.',
          code: 'PATIENT_MISMATCH',
        });
        return;
      }
      resolvedTarget = 'visit';
      visitId = row.id;
      patientId = row.patient_id;
      momento =
        body.momento === 'despues' || body.momento === 'seguimiento' ? body.momento : 'antes';
      destinationLabel = `${row.apellidos}, ${row.nombres} (${momento})`;
    } else if (mode === 'active') {
      const pinnedTarget =
        body.pinnedTarget === 'visit' || body.pinnedTarget === 'ocr' ? body.pinnedTarget : null;
      const pinnedMomento: PhotoMoment =
        body.pinnedMomento === 'despues' || body.pinnedMomento === 'seguimiento'
          ? body.pinnedMomento
          : body.pinnedMomento === 'antes'
            ? 'antes'
            : activeTarget?.momento ?? 'antes';
      const pinnedUpdatedAt =
        typeof body.pinnedTargetUpdatedAt === 'string' ? body.pinnedTargetUpdatedAt.trim() : '';

      // M01: Enforce targetRevision whenever supplied
      if (
        reqTargetRevision !== null &&
        (!activeTarget || activeTarget.revision !== reqTargetRevision) &&
        !forcePinned
      ) {
        res.status(409).json({
          error: activeTarget
            ? `La computadora cambió el destino activo a "${activeTarget.patientName}". Actualiza antes de enviar para no mezclar fotos entre pacientes.`
            : 'No hay ningún destino activo en la computadora (la consulta anterior se cerró o dejó de ser válida).',
          code: 'TARGET_CHANGED',
          currentTarget: activeTarget,
          currentRevision: activeTargetRevision,
        });
        return;
      }

      if (pinnedTarget || reqTargetVisitId !== null) {
        const effectivePinnedTarget: 'visit' | 'ocr' =
          pinnedTarget ?? (reqTargetVisitId !== null ? 'visit' : 'ocr');
        const switchedTarget =
          !activeTarget ||
          activeTarget.target !== effectivePinnedTarget ||
          (effectivePinnedTarget === 'visit' &&
            reqTargetVisitId !== null &&
            activeTarget.visitId !== reqTargetVisitId) ||
          (pinnedUpdatedAt !== '' &&
            activeTarget.updatedAt !== pinnedUpdatedAt &&
            (activeTarget.target !== effectivePinnedTarget ||
              activeTarget.visitId !== reqTargetVisitId));

        if (switchedTarget && !forcePinned) {
          res.status(409).json({
            error: activeTarget
              ? `La computadora cambió el destino activo a "${activeTarget.patientName}". Confirma el destino antes de continuar para no mezclar fotos entre pacientes.`
              : 'No hay ningún destino activo en la computadora. Confirma el destino antes de enviar.',
            code: 'TARGET_CHANGED',
            currentTarget: activeTarget,
            currentRevision: activeTargetRevision,
          });
          return;
        }

        if (effectivePinnedTarget === 'visit' && reqTargetVisitId) {
          const db = getDb();
          const row = db
            .prepare(
              `SELECT v.id, v.patient_id, p.apellidos, p.nombres
               FROM visits v
               INNER JOIN patients p ON p.id = v.patient_id
               WHERE v.id = ?`
            )
            .get(reqTargetVisitId) as
            | { id: number; patient_id: number; apellidos: string; nombres: string }
            | undefined;
          if (!row) {
            res.status(404).json({ error: 'La consulta fijada ya no existe en el sistema.' });
            return;
          }
          if (reqTargetPatientId !== null && row.patient_id !== reqTargetPatientId) {
            res.status(409).json({
              error: 'La consulta fijada ya no pertenece al paciente indicado.',
              code: 'PATIENT_MISMATCH',
            });
            return;
          }
          resolvedTarget = 'visit';
          visitId = row.id;
          patientId = row.patient_id;
          momento = pinnedMomento;
          destinationLabel = `${row.apellidos}, ${row.nombres} (${momento})`;
        } else {
          resolvedTarget = 'ocr';
          destinationLabel = 'Escáner OCR';
        }
      } else if (!activeTarget) {
        res.status(409).json({
          error:
            'No hay ningún paciente ni consulta activa en la computadora. Selecciona una consulta en la PC antes de subir la fotografía.',
          code: 'NO_ACTIVE_TARGET',
          currentTarget: null,
          currentRevision: activeTargetRevision,
        });
        return;
      } else if (activeTarget.target === 'visit' && activeTarget.visitId && activeTarget.patientId) {
        resolvedTarget = 'visit';
        visitId = activeTarget.visitId;
        patientId = activeTarget.patientId;
        momento = activeTarget.momento;
        destinationLabel = `${activeTarget.patientName} (${momento})`;
      } else {
        resolvedTarget = 'ocr';
        destinationLabel = activeTarget.patientName
          ? `Escáner OCR (${activeTarget.patientName})`
          : 'Escáner OCR';
      }
    } else {
      resolvedTarget = 'ocr';
      destinationLabel = activeTarget?.patientName
        ? `Escáner OCR (${activeTarget.patientName})`
        : 'Escáner OCR';
    }

    if (resolvedTarget === 'visit' && visitId && patientId) {
      try {
        const created = saveVisitPhotoFromBridge({
          visitId,
          patientId,
          momento,
          parsed,
          nota,
        });
        res.status(201).json({ ok: true, photoId: created.id, destinationLabel });
      } catch (err) {
        const status = (err as { statusCode?: number } | null)?.statusCode ?? 400;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'No se pudo adjuntar la fotografía.',
        });
      }
      return;
    }

    const ocrFile = enqueueOcrFileFromBridge({ name: rawName, parsed });
    res.status(201).json({ ok: true, fileId: ocrFile.id, destinationLabel });
  };

  bridgeApp.post('/mobile/api/upload', handleMobileUpload);
  bridgeApp.post('/mobile/upload', handleMobileUpload);

  // Backwards-compatible per-session endpoint (automatically upgrades phones with saved token to /mobile)
  bridgeApp.get('/upload/:token', (req, res) => {
    const token = req.params.token;
    const session = sessions.get(token);
    if (session) {
      const pairToken = getOrCreateMobilePairToken();
      res.redirect(`/mobile?pair=${encodeURIComponent(pairToken)}`);
      return;
    }
    res
      .status(200)
      .type('html')
      .send(
        '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8" /><script>try{if(localStorage.getItem("ctp_mobile_pair_token")){window.location.replace("/mobile");}}catch{}</script></head><body style="font-family:sans-serif;padding:30px;text-align:center;"><h2>Enlace actualizado</h2><p>Escanea el código QR una sola vez desde la computadora para mantener tu celular vinculado permanentemente.</p></body></html>'
      );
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
      const nota = typeof body.nota === 'string' && body.nota.trim() ? body.nota.trim() : null;
      try {
        const created = saveVisitPhotoFromBridge({
          visitId: session.visitId,
          patientId: session.patientId,
          momento: session.momento,
          parsed,
          nota,
        });
        res.status(201).json({ ok: true, photoId: created.id });
      } catch (err) {
        const status = (err as { statusCode?: number } | null)?.statusCode ?? 400;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'No se pudo adjuntar la fotografía.',
        });
      }
      return;
    }

    const rawName =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim()
        : `celular_${Date.now()}.${parsed.ext}`;
    const ocrFile = enqueueOcrFileFromBridge({ name: rawName, parsed, session });
    res.status(201).json({ ok: true, fileId: ocrFile.id });
  });

  const preferredPortRaw = Number(process.env.PODOLOGIA_BRIDGE_PORT || DEFAULT_BRIDGE_PORT);
  const preferredPort =
    Number.isInteger(preferredPortRaw) && preferredPortRaw > 0 && preferredPortRaw < 65536
      ? preferredPortRaw
      : DEFAULT_BRIDGE_PORT;

  const server = http.createServer(bridgeApp);
  let boundPort: number;
  try {
    boundPort = await listenOnPort(server, preferredPort);
  } catch {
    // Fallback to an ephemeral port if preferredPort is busy (e.g. concurrent test run)
    boundPort = await listenOnPort(server, 0);
  }

  lanServer = server;
  lanPort = boundPort;
  console.log(`[mobile-bridge] Local Wi-Fi photo bridge listening on 0.0.0.0:${lanPort}`);
  return boundPort;
}

export function closeMobileBridgeServer(): void {
  sessions.clear();
  ocrInbox = [];
  visitInbox.clear();
  activeTargetRevision = 1;
  activeTarget = {
    target: 'ocr',
    momento: 'antes',
    patientName: 'Escáner OCR',
    updatedAt: new Date().toISOString(),
    revision: activeTargetRevision,
  };
  if (lanServer) {
    try {
      lanServer.closeAllConnections?.();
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

/**
 * M01: Updates the active destination on the PC with monotonic revision tracking.
 * When switching to an invalid, nonexistent, or voided visit, IMMEDIATELY clears
 * `activeTarget = null` and bumps revision so the prior patient's chart is NEVER left active!
 */
router.post('/active-target', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const target = body.target === 'visit' ? 'visit' : 'ocr';
  const momento: PhotoMoment =
    body.momento === 'despues' || body.momento === 'seguimiento' ? body.momento : 'antes';

  if (target === 'visit') {
    const parsedVisitId = Number(body.visitId);
    if (!Number.isInteger(parsedVisitId) || parsedVisitId <= 0) {
      activeTargetRevision += 1;
      activeTarget = null;
      res.status(400).json({
        error: 'El identificador de consulta no es válido. Se limpió el destino activo del celular.',
        activeTarget: null,
        revision: activeTargetRevision,
      });
      return;
    }

    const db = getDb();
    const visitRow = db
      .prepare(
        `SELECT v.id, v.patient_id, COALESCE(v.anulada, 0) AS anulada, p.apellidos, p.nombres
         FROM visits v
         INNER JOIN patients p ON p.id = v.patient_id
         WHERE v.id = ?`
      )
      .get(parsedVisitId) as
      | { id: number; patient_id: number; anulada: number; apellidos: string; nombres: string }
      | undefined;

    if (!visitRow) {
      activeTargetRevision += 1;
      activeTarget = null;
      res.status(404).json({
        error: 'La consulta seleccionada no existe. Se limpió el destino activo del celular por seguridad.',
        activeTarget: null,
        revision: activeTargetRevision,
      });
      return;
    }

    if (visitRow.anulada === 1) {
      activeTargetRevision += 1;
      activeTarget = null;
      res.status(409).json({
        error: 'La consulta seleccionada está anulada y no acepta fotografías. Se limpió el destino activo del celular.',
        activeTarget: null,
        revision: activeTargetRevision,
      });
      return;
    }

    activeTargetRevision += 1;
    activeTarget = {
      target: 'visit',
      visitId: visitRow.id,
      patientId: visitRow.patient_id,
      momento,
      patientName: `${visitRow.apellidos}, ${visitRow.nombres}`,
      updatedAt: new Date().toISOString(),
      revision: activeTargetRevision,
    };
  } else {
    const patientName =
      typeof body.patientName === 'string' && body.patientName.trim()
        ? body.patientName.trim()
        : 'Escáner OCR';
    activeTargetRevision += 1;
    activeTarget = {
      target: 'ocr',
      momento: 'antes',
      patientName,
      updatedAt: new Date().toISOString(),
      revision: activeTargetRevision,
    };
  }

  res.json({ activeTarget });
});

/**
 * Polls persistent inbox for photos sent from an already-linked phone
 * even when the QR modal on the PC is closed.
 */
router.get('/inbox', (req, res) => {
  pruneExpiredSessions();
  const target = req.query.target === 'visit' ? 'visit' : 'ocr';
  if (target === 'visit') {
    const visitId = Number(req.query.visitId);
    const photos =
      Number.isInteger(visitId) && visitId > 0 ? visitInbox.get(visitId) ?? [] : [];
    res.json({ visitPhotos: photos, ocrFiles: [] });
    return;
  }
  res.json({ visitPhotos: [], ocrFiles: ocrInbox });
});

router.post('/inbox/ack', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.ocrFileId === 'string' && body.ocrFileId) {
    const ackId = body.ocrFileId;
    ocrInbox = ocrInbox.filter((f) => f.id !== ackId);
    // M02: Also remove from EVERY active session so acknowledged scans never reappear
    for (const s of sessions.values()) {
      if (s.ocrFiles.length > 0) {
        s.ocrFiles = s.ocrFiles.filter((f) => f.id !== ackId);
      }
    }
  }
  if (body.visitId && body.photoId) {
    const vid = Number(body.visitId);
    const pid = Number(body.photoId);
    const curr = visitInbox.get(vid);
    if (curr) {
      visitInbox.set(
        vid,
        curr.filter((p) => p.id !== pid)
      );
    }
  }
  res.json({ ok: true });
});

/**
 * Admin-only: revokes existing paired phone token and issues a brand new one.
 */
router.post('/regenerate-token', async (req, res, next) => {
  try {
    if (req.user?.role !== 'podologa') {
      res.status(403).json({
        error: 'Solo la podóloga (administradora) puede desvincular y regenerar el código QR.',
      });
      return;
    }

    const pairToken = regenerateMobilePairToken();
    const port = await ensureLanBridgeServer();
    const lanIp = detectLanIpv4();
    const uploadUrl = `http://${lanIp}:${port}/mobile?pair=${pairToken}`;
    const qrDataUrl = await QRCode.toDataURL(uploadUrl, {
      width: 260,
      margin: 2,
      color: { dark: '#064e3b', light: '#ffffff' },
    });

    logActivity({
      user: req.user,
      module: 'auth',
      action: 'mobile_bridge_reset',
      summary: 'Regeneró el código QR de vinculación permanente del celular',
    });

    res.json({
      uploadUrl,
      qrDataUrl,
      lanIp,
      port,
      persistent: true,
    });
  } catch (err) {
    next(err);
  }
});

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
          `SELECT v.id, v.patient_id, COALESCE(v.anulada, 0) AS anulada, p.apellidos, p.nombres
           FROM visits v
           INNER JOIN patients p ON p.id = v.patient_id
           WHERE v.id = ?`
        )
        .get(parsedVisitId) as
        | { id: number; patient_id: number; anulada: number; apellidos: string; nombres: string }
        | undefined;
      if (!visitRow) {
        res.status(404).json({ error: 'No se encontró la consulta seleccionada.' });
        return;
      }
      if (visitRow.anulada === 1) {
        res.status(409).json({ error: 'La consulta seleccionada está anulada y no acepta fotografías.' });
        return;
      }
      visitId = visitRow.id;
      patientId = visitRow.patient_id;
      patientName = `${visitRow.apellidos}, ${visitRow.nombres}`;
    }

    // Update the persistent active PC destination immediately with incremented revision
    activeTargetRevision += 1;
    activeTarget = {
      target,
      visitId,
      patientId,
      momento,
      patientName: patientName || 'Escáner OCR',
      updatedAt: new Date().toISOString(),
      revision: activeTargetRevision,
    };

    const port = await ensureLanBridgeServer();
    const lanIp = detectLanIpv4();
    const pairToken = getOrCreateMobilePairToken();
    const sessionId = crypto.randomBytes(12).toString('hex');
    const expiresAt = Date.now() + SESSION_TTL_MS;

    const session: BridgeSession = {
      id: sessionId,
      target,
      visitId,
      patientId,
      momento,
      patientName: activeTarget.patientName,
      createdByUserId: req.user?.id ?? null,
      expiresAt,
      visitPhotos: [],
      ocrFiles: [],
    };
    sessions.set(sessionId, session);

    // Persistent pairing URL: scanning once saves the token in the phone browser permanently
    const uploadUrl = `http://${lanIp}:${port}/mobile?pair=${pairToken}`;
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
      persistent: true,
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
  // Only closes the modal tracking handle; the persistent phone link stays active!
  sessions.delete(req.params.sessionId);
  res.json({ ok: true });
});

export default router;
