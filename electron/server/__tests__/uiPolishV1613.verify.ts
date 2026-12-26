/**
 * v1.6.13 UI/UX Polish & Hands-On Clinic Bugfix Regression Suite
 *
 * Verifies:
 * 1. PodogramaEditor has zero nested <form> tags and portals the custom-hallazgo modal;
 *    electron/main.ts restores renderer focus on 'Seguir editando' in will-prevent-unload;
 *    POST /api/podograma/findings accepts "ninguno" with black (#000000 / #0f172a).
 * 2. Step 4 checkout inputs in VisitFormModal initialize to '' with onFocus.select(),
 *    and sanitizeMoneyInput handles empty, decimal, paste, and "0.004" -> "4".
 * 3. PatientForm footer hides "Crear expediente" on Step 1 when creating a new patient,
 *    and renders next-step buttons on Steps 1, 2, 3.
 * 4. Default custom_footer is '' on fresh DB, one-time migration clears only the legacy
 *    default while preserving custom user footers, and cleaned module headers contain no
 *    removed subtitles/eyebrows or non-consultation "Paso X" labels.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { createExpressApp } from '../app';
import { closeDb, getSetting, initDb } from '../db';

const REPO_ROOT = path.resolve(__dirname, '../../..');

async function reqJson<T>(
  baseUrl: string,
  route: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${route}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data: data as T };
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function runSanitizeMoneyChecks(): void {
  const src = readRepoFile('src/components/visit/visitHelpers.ts');
  const match = src.match(/export function sanitizeMoneyInput\(raw: string\): string \{([\s\S]*?)\n\}/);
  assert.ok(match, 'sanitizeMoneyInput should exist in visitHelpers.ts');
  const sanitize = new Function('raw', match[1]) as (raw: string) => string;

  assert.equal(sanitize(''), '');
  assert.equal(sanitize('0.004'), '4', 'typing after 0.00 should not be swallowed');
  assert.equal(sanitize('0.0045'), '45');
  assert.equal(sanitize('05'), '5');
  assert.equal(sanitize('00.5'), '0.5');
  assert.equal(sanitize('0'), '0');
  assert.equal(sanitize('0.'), '0.');
  assert.equal(sanitize('0.0'), '0.0');
  assert.equal(sanitize('0.05'), '0.05');
  assert.equal(sanitize('450'), '450');
  assert.equal(sanitize('450.5'), '450.5');
  assert.equal(sanitize('450.509'), '450.50');
  assert.equal(sanitize('450,75'), '450.75');
  assert.equal(sanitize('$1,250.50'), '1250.50');
  assert.equal(sanitize('abc'), '');
}

async function run(): Promise<void> {
  // 1. Static regression assertions on UI fixes 1, 2, 3, 4
  const podogramaSrc = readRepoFile('src/components/PodogramaEditor.tsx');
  const podogramaNoComments = podogramaSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.equal(
    /<form\b/i.test(podogramaNoComments),
    false,
    'PodogramaEditor.tsx must not render any <form> tag (prevents nested form inside VisitFormModal)'
  );
  assert.ok(
    podogramaSrc.includes("from 'react-dom'") && podogramaSrc.includes('createPortal('),
    'PodogramaEditor.tsx must render the add-finding modal via createPortal(..., document.body)'
  );
  assert.ok(
    podogramaSrc.includes("e.key === 'Enter'") && podogramaSrc.includes('void handleAddCustomFinding()'),
    'PodogramaEditor.tsx must handle Enter key cleanly without form submission'
  );

  const mainTs = readRepoFile('electron/main.ts');
  assert.ok(
    mainTs.includes("win.webContents.on('will-prevent-unload'") &&
      mainTs.includes('win.blur();') &&
      mainTs.includes('win.focus();') &&
      mainTs.includes('win.webContents.focus();'),
    'electron/main.ts must restore renderer focus when Seguir editando is chosen'
  );

  // 2. Step 4 Checkout inputs in VisitFormModal
  runSanitizeMoneyChecks();
  const visitModalSrc = readRepoFile('src/components/VisitFormModal.tsx');
  assert.ok(
    visitModalSrc.includes("const [montoPagadoInput, setMontoPagadoInput] = useState('');"),
    'montoPagadoInput must initialize to empty string'
  );
  assert.ok(
    visitModalSrc.includes("const [mixEfectivo, setMixEfectivo] = useState('');") &&
      visitModalSrc.includes("const [mixTarjeta, setMixTarjeta] = useState('');") &&
      visitModalSrc.includes("const [mixTransferencia, setMixTransferencia] = useState('');"),
    'Mixto payment inputs must initialize to empty string'
  );
  const selectMatches = visitModalSrc.match(/onFocus=\{\(e\) => e\.currentTarget\.select\(\)\}/g) ?? [];
  assert.ok(
    selectMatches.length >= 5,
    `Expected onFocus select() on at least 5 checkout inputs, found ${selectMatches.length}`
  );

  // Confirm zero nested <form> tags in VisitFormModal.tsx
  let formDepth = 0;
  for (const m of visitModalSrc.matchAll(/<(\/?)form\b/gi)) {
    if (m[1] === '/') {
      formDepth -= 1;
      assert.ok(formDepth >= 0, 'Unbalanced </form> in VisitFormModal.tsx');
    } else {
      formDepth += 1;
      assert.equal(formDepth, 1, 'Nested <form> detected in VisitFormModal.tsx');
    }
  }
  assert.equal(formDepth, 0, 'Unclosed <form> in VisitFormModal.tsx');

  // 3. PatientForm Step Navigation & Save Button Placement
  const patientFormSrc = readRepoFile('src/components/PatientForm.tsx');
  assert.ok(
    patientFormSrc.includes("Ir a 2. Alertas médicas →") &&
      patientFormSrc.includes("Ir a 3. Familiar responsable →") &&
      patientFormSrc.includes("Ir a 4. Seguimiento y VIP →") &&
      patientFormSrc.includes("(isEditing || activeSection !== 'personal')"),
    'PatientForm footer must hide Crear expediente on Step 1 and provide next-step buttons on Steps 1-3'
  );

  // 4. Module header & Paso X cleanup assertions
  assert.equal(
    readRepoFile('src/pages/PatientsPage.tsx').includes(
      'Ordenados alfabéticamente por apellido'
    ),
    false,
    'PatientsPage subtitle should be removed'
  );
  const mapaSrc = readRepoFile('src/pages/MapaPodalPage.tsx');
  assert.equal(mapaSrc.includes('Evaluación Gráfica Interactivo'), false);
  assert.equal(mapaSrc.includes('Paso 1 ·'), false);
  assert.equal(mapaSrc.includes('Paso 2 ·'), false);
  assert.equal(mapaSrc.includes('Paso 3 ·'), false);

  const consentSrc = readRepoFile('src/pages/CartaConsentimientoPage.tsx');
  assert.equal(consentSrc.includes('Paso 1 ·'), false);
  assert.equal(consentSrc.includes('Formato oficial digitalizado con firma'), false);
  assert.ok(
    consentSrc.includes('Independencia y constitución local 13, Plaza Aztlán'),
    'Legal clinic address inside consent body must remain intact'
  );

  const billingSrc = readRepoFile('src/pages/BillingPage.tsx');
  assert.equal(billingSrc.includes('Punto de Venta y Finanzas'), false);
  assert.equal(billingSrc.includes('Paso pendiente:'), false);
  assert.equal(billingSrc.includes('en el paso 1'), false);

  assert.equal(readRepoFile('src/pages/ReportsPage.tsx').includes('Resumen Clínico e Indicadores'), false);
  assert.equal(readRepoFile('src/pages/AgendaPage.tsx').includes('Agenda Clínica'), false);
  assert.equal(readRepoFile('src/pages/InventoryPage.tsx').includes('Inventario Clínico y Ventas'), false);
  assert.equal(readRepoFile('src/pages/OcrScannerPage.tsx').includes('Digitalización Inteligente'), false);
  assert.equal(readRepoFile('src/pages/AuditLogsPage.tsx').includes('Solo Administradora • Auditoría Completa'), false);

  // 5. Runtime DB & API checks: fresh default footer, legacy migration, custom footer preservation, custom black hallazgo
  const tmpDir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'podo-v1613-fresh-'));
  const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'podo-v1613-mig-'));
  const tmpDir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'podo-v1613-custom-'));

  let server: ReturnType<ReturnType<typeof createExpressApp>['listen']> | null = null;
  try {
    // 5a. Fresh DB: custom_footer defaults to '' and custom hallazgo "ninguno" with #000000 succeeds
    initDb(tmpDir1);
    assert.equal(getSetting('custom_footer', 'UNEXPECTED'), '', 'Fresh DB custom_footer must be empty');

    const app = createExpressApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const branding = await reqJson<{ custom_footer: string }>(baseUrl, '/api/settings/branding');
    assert.equal(branding.status, 200);
    assert.equal(branding.data.custom_footer, '');

    const login = await reqJson<{ token: string }>(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'podologa', password: 'podologia123' },
    });
    assert.equal(login.status, 200);
    const token = login.data.token;

    const settingsRes = await reqJson<{ settings: { custom_footer: string } }>(
      baseUrl,
      '/api/settings',
      { token }
    );
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.data.settings.custom_footer, '');

    const addBlack = await reqJson<{ finding: { type: string; label: string; color: string } }>(
      baseUrl,
      '/api/podograma/findings',
      {
        method: 'POST',
        token,
        body: { label: 'ninguno', color: '#000000' },
      }
    );
    assert.equal(addBlack.status, 201);
    assert.equal(addBlack.data.finding.label, 'ninguno');
    assert.equal(addBlack.data.finding.color, '#000000');

    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
    closeDb();

    // 5b. Legacy DB migration: old default footer is cleared to ''
    initDb(tmpDir2);
    closeDb();
    {
      const raw = new Database(path.join(tmpDir2, 'podologia.db'));
      raw
        .prepare("UPDATE app_settings SET value = 'Cuidando Tus Pies • Hidalgo del Parral, Chihuahua' WHERE key = 'custom_footer'")
        .run();
      raw.prepare("DELETE FROM app_settings WHERE key = 'migration_v1613_clear_default_footer_done'").run();
      raw.close();
    }
    initDb(tmpDir2);
    assert.equal(
      getSetting('custom_footer', 'UNEXPECTED'),
      '',
      'Migration v1.6.13 must clear legacy default footer to empty string'
    );
    closeDb();

    // 5c. Custom footer preservation: user-defined footer is NOT cleared by migration
    initDb(tmpDir3);
    closeDb();
    {
      const raw = new Database(path.join(tmpDir3, 'podologia.db'));
      raw
        .prepare("UPDATE app_settings SET value = 'Mi Clínica Personalizada · Tel 627-555-0100' WHERE key = 'custom_footer'")
        .run();
      raw.prepare("DELETE FROM app_settings WHERE key = 'migration_v1613_clear_default_footer_done'").run();
      raw.close();
    }
    initDb(tmpDir3);
    assert.equal(
      getSetting('custom_footer', ''),
      'Mi Clínica Personalizada · Tel 627-555-0100',
      'Migration v1.6.13 must preserve user-customized footer'
    );
    closeDb();

    console.log('✅ v1.6.13 UI Polish & Clinic Bugfix verification passed (all checks green)');
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    closeDb();
    for (const d of [tmpDir1, tmpDir2, tmpDir3]) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup errors on Windows
      }
    }
  }
}

run().catch((err) => {
  console.error('❌ v1.6.13 verification failed:', err);
  process.exit(1);
});
