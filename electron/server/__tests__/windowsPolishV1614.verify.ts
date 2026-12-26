/**
 * v1.6.14 Windows Hands-On (Skydive) Bugfix Regression Suite
 *
 * Verifies all 6 fixes:
 * 1. Backup .zip created on Windows/POSIX has valid EOCD + central directory, contains
 *    podologia.db, backup-meta.json, and uploads/... with ZERO './' or leading-slash entries,
 *    opens/extracts cleanly via Windows .NET ZipFile & Expand-Archive, and passes a full
 *    isolated restoreFromBackupZip() round-trip preserving DB rows + photo bytes.
 * 2. Single-page PDFs (Ticket normal & voided, Visit Summary, Cash Register, Clinic Report,
 *    and Consent PDF) all render with exact page count === 1 (no blank trailing Page 2).
 * 3. Clinic Reports separates "Sin consulta aún" (0 visits) from "Inactivos (>3m)".
 * 4. Clinic Reports top_treatments normalizes Spanish case & accents (merging
 *    "Espiculotomía (Uña encarnada)" + "Espiculotomía (uña encarnada)" + VIP/loyalty suffixes).
 * 5. Photo/publicity consent defaults to unchecked (false) across all consent entry points.
 * 6. OCR PDF guidance banner + accurate Electron saveFile IPC / toast timing.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createExpressApp } from '../app';
import {
  createBackupZip,
  inspectZipCentralDirectory,
  restoreFromBackupZip,
} from '../backup';
import { closeDb, getDb, initDb } from '../db';
import { generateCashRegisterPdfBuffer } from '../pdf/cashRegisterPdf';
import { generateClinicReportPdfBuffer } from '../pdf/clinicReportPdf';
import { generateConsentPdf } from '../pdf/consentPdf';
import { generateTicketPdf } from '../pdf/ticketPdf';
import { generateVisitSummaryPdfBuffer } from '../pdf/visitSummaryPdf';
import type { PatientRecord, VisitRecord } from '../types';

const REPO_ROOT = path.resolve(__dirname, '../../..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function countPdfPages(pdfBuffer: Buffer): number {
  const latin = pdfBuffer.toString('latin1');
  // Match leaf page objects `/Type /Page` (not `/Type /Pages`)
  const matches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches ? matches.length : 0;
}

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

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

async function run(): Promise<void> {
  const workRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'podo-v1614-')));
  const dataDir = path.join(workRoot, 'data-live');
  const backupDir = path.join(workRoot, 'backups');
  const extractDir = path.join(workRoot, 'win-extract');
  const restoreTargetDir = path.join(workRoot, 'data-restored');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(restoreTargetDir, { recursive: true });

  let server: ReturnType<ReturnType<typeof createExpressApp>['listen']> | null = null;

  try {
    // =========================================================================
    // 1. Initialize live DB, seed data + photo, test Backup ZIP + Windows compatibility + Restore
    // =========================================================================
    initDb(dataDir);

    const db = getDb();
    const todayIso = isoDaysAgo(0);
    const activeVisitIso = isoDaysAgo(10);
    const inactiveVisitIso = isoDaysAgo(120);

    // Patient A: registered TODAY with 0 consultations -> MUST be "Sin consulta aún", NOT inactive
    const patNoVisitId = Number(
      db
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro, telefono)
           VALUES ('Nuevo', 'Cero Consultas', ?, '6271000001')`
        )
        .run(todayIso).lastInsertRowid
    );

    // Patient B: active patient (visit 10 days ago)
    const patActiveId = Number(
      db
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro, telefono, consultas_completadas)
           VALUES ('Activo', 'Reciente', ?, '6271000002', 2)`
        )
        .run(isoDaysAgo(20)).lastInsertRowid
    );

    // Patient C: genuinely inactive patient (last visit 120 days ago)
    const patInactiveId = Number(
      db
        .prepare(
          `INSERT INTO patients (apellidos, nombres, fecha_registro, telefono, consultas_completadas)
           VALUES ('Inactivo', 'Real', ?, '6271000003', 1)`
        )
        .run(isoDaysAgo(150)).lastInsertRowid
    );

    // Seed visits with variant capitalization/accents for treatment normalization check
    db.prepare(
      `INSERT INTO visits (patient_id, fecha, motivo_consulta, diagnostico, procedimientos_json, estado_clinico, anulada)
       VALUES (?, ?, 'Dolor ungueal', 'Onicocriptosis', ?, 'firmada', 0)`
    ).run(patActiveId, activeVisitIso, JSON.stringify(['Espiculotomía (Uña encarnada)']));

    db.prepare(
      `INSERT INTO visits (patient_id, fecha, motivo_consulta, diagnostico, procedimientos_json, estado_clinico, anulada)
       VALUES (?, ?, 'Seguimiento', 'Onicocriptosis leve', ?, 'firmada', 0)`
    ).run(patActiveId, isoDaysAgo(5), JSON.stringify(['Espiculotomía (uña encarnada)']));

    db.prepare(
      `INSERT INTO visits (patient_id, fecha, motivo_consulta, diagnostico, procedimientos_json, estado_clinico, anulada)
       VALUES (?, ?, 'Revision general', 'Hiperqueratosis', ?, 'firmada', 0)`
    ).run(patInactiveId, inactiveVisitIso, JSON.stringify(['Quiropodia completa']));

    // Standalone POS ticket (visit_id IS NULL) with unaccented + VIP suffix variant
    const standaloneTicketId = Number(
      db
        .prepare(
          `INSERT INTO tickets (folio, patient_id, visit_id, fecha, subtotal, descuento, total, monto_pagado, saldo_generado, metodo_pago, estado)
           VALUES ('TK-V1614-001', ?, NULL, ?, 550, 0, 550, 550, 0, 'efectivo', 'pagado')`
        )
        .run(patActiveId, todayIso).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO ticket_items (ticket_id, item_tipo, descripcion, cantidad, precio_unitario, subtotal)
       VALUES (?, 'servicio', 'espiculotomia (una encarnada) (Tarifa VIP)', 1, 550, 550)`
    ).run(standaloneTicketId);

    // Seed a real binary photo inside uploads/photos/
    const photoRelPath = path.join('photos', 'skydive-foot-proof.png');
    const photoAbsPath = path.join(dataDir, 'uploads', photoRelPath);
    fs.mkdirSync(path.dirname(photoAbsPath), { recursive: true });
    // Minimal valid 1x1 PNG + deterministic padding bytes
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const photoBytes = Buffer.concat([
      Buffer.from(pngBase64, 'base64'),
      Buffer.from('SKYDIVE-BACKUP-ROUNDTRIP-PROOF-V1614'),
    ]);
    fs.writeFileSync(photoAbsPath, photoBytes);
    const expectedPhotoSha = crypto.createHash('sha256').update(photoBytes).digest('hex');

    // Create full backup ZIP
    const backupResult = await createBackupZip({
      dataDir,
      targetDir: backupDir,
      dbOnly: false,
    });
    const backupZipPath = backupResult.fullPath;
    assert.ok(fs.existsSync(backupZipPath), 'Backup ZIP must exist');

    // Inspect ZIP central directory directly
    const cd = inspectZipCentralDirectory(backupZipPath);
    assert.ok(cd.entryCount >= 3, `Expected >= 3 ZIP entries, got ${cd.entryCount}`);
    for (const entry of cd.entries) {
      assert.equal(
        entry.startsWith('./') || entry.startsWith('.\\') || entry.startsWith('/') || entry === '.',
        false,
        `ZIP entry "${entry}" must NOT have a leading './' or root '.' prefix (breaks Windows Explorer)`
      );
    }
    const normEntries = cd.entries.map((e) => e.replace(/\\/g, '/'));
    assert.ok(normEntries.includes('podologia.db'), 'ZIP must contain top-level podologia.db');
    assert.ok(normEntries.includes('backup-meta.json'), 'ZIP must contain top-level backup-meta.json');
    assert.ok(
      normEntries.some((e) => e.endsWith('uploads/photos/skydive-foot-proof.png')),
      `ZIP must contain uploads/photos/skydive-foot-proof.png; got: ${normEntries.join(', ')}`
    );

    // On Windows, verify native .NET ZipFile AND Expand-Archive open & extract it cleanly!
    if (process.platform === 'win32') {
      const escapedZip = backupZipPath.replace(/'/g, "''");
      const escapedExtract = extractDir.replace(/'/g, "''");
      const dotNetList = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [System.IO.Compression.ZipFile]::OpenRead('${escapedZip}'); try { $z.Entries | ForEach-Object { $_.FullName } } finally { $z.Dispose() }`,
        ],
        { encoding: 'utf8' }
      )
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      assert.ok(dotNetList.includes('podologia.db'), '.NET ZipFile must read podologia.db');
      assert.ok(dotNetList.includes('backup-meta.json'), '.NET ZipFile must read backup-meta.json');
      assert.ok(
        dotNetList.every((n) => !n.startsWith('./') && n !== '.'),
        `.NET ZipFile entries must not start with './': ${dotNetList.join(', ')}`
      );

      // Isolate Windows PowerShell 5.1's built-in module path when invoked from a parent pwsh (PS 7)
      // runner (such as GitHub Actions `shell: pwsh`) so powershell.exe loads its own Archive module
      // rather than PowerShell 7's incompatible Microsoft.PowerShell.Archive assembly.
      const cleanPsEnv: NodeJS.ProcessEnv = { ...process.env };
      delete cleanPsEnv.PSModulePath;
      delete cleanPsEnv.PSMODULEPATH;
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$ErrorActionPreference = 'Stop'; $env:PSModulePath = "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\Modules"; Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedExtract}' -Force`,
        ],
        { stdio: 'pipe', env: cleanPsEnv }
      );
      assert.ok(
        fs.existsSync(path.join(extractDir, 'podologia.db')),
        'Windows Expand-Archive must extract podologia.db cleanly'
      );
      assert.ok(
        fs.existsSync(path.join(extractDir, 'uploads', 'photos', 'skydive-foot-proof.png')),
        'Windows Expand-Archive must extract uploads/photos/skydive-foot-proof.png cleanly'
      );
    }

    // =========================================================================
    // 2. Test Reports API (Fix 3: Sin consulta aún split + Fix 4: Treatment Normalization)
    // =========================================================================
    const app = createExpressApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const loginRes = await reqJson<{ token: string }>(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'podologa', password: 'podologia123' },
    });
    assert.equal(loginRes.status, 200);
    const token = loginRes.data.token;

    interface OverviewResp {
      kpis: {
        total_patients: number;
        active_patients: number;
        inactive_patients: number;
        no_visits_patients: number;
      };
      top_treatments: { name: string; count: number; sharePct: number }[];
      inactive_patients: { id: number; last_visit_date: string | null; days_since_last_visit: number | null }[];
      patients_without_visits: { id: number; last_visit_date: string | null }[];
    }
    const repRes = await reqJson<OverviewResp>(baseUrl, '/api/reports/overview?months=6', { token });
    assert.equal(repRes.status, 200);
    assert.equal(repRes.data.kpis.total_patients, 3);
    assert.equal(repRes.data.kpis.active_patients, 1, 'Exactly 1 active patient');
    assert.equal(repRes.data.kpis.inactive_patients, 1, 'Exactly 1 genuinely inactive (>3m) patient');
    assert.equal(repRes.data.kpis.no_visits_patients, 1, 'Newly registered 0-visit patient belongs in no_visits_patients');

    assert.equal(repRes.data.inactive_patients.length, 1);
    assert.equal(repRes.data.inactive_patients[0].id, patInactiveId);
    assert.ok(
      (repRes.data.inactive_patients[0].days_since_last_visit ?? 0) >= 118,
      'Inactive patient days_since_last_visit must reflect real last visit date (~120d)'
    );
    assert.equal(
      repRes.data.inactive_patients.some((p) => p.id === patNoVisitId),
      false,
      '0-visit patient registered today must NEVER appear in inactive_patients'
    );
    assert.equal(repRes.data.patients_without_visits.length, 1);
    assert.equal(repRes.data.patients_without_visits[0].id, patNoVisitId);
    assert.equal(repRes.data.patients_without_visits[0].last_visit_date, null);

    // Fix 4: Case & accent-insensitive treatment normalization
    const espicRows = repRes.data.top_treatments.filter((t) =>
      t.name.toLowerCase().includes('espiculotom')
    );
    assert.equal(
      espicRows.length,
      1,
      `Espiculotomía variants must merge into 1 entry; got: ${JSON.stringify(espicRows)}`
    );
    assert.equal(espicRows[0].count, 3, 'Merged Espiculotomía count must sum all 3 occurrences');
    assert.equal(
      espicRows[0].name,
      'Espiculotomía (Uña encarnada)',
      'Merged label should retain the best capitalized Spanish accented display name'
    );

    // Check CSV export includes Sin consulta aun
    const csvHttp = await fetch(`${baseUrl}/api/reports/overview/csv?months=6`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(csvHttp.status, 200);
    const csvBody = await csvHttp.text();
    assert.ok(csvBody.includes('Sin consulta aun,1'), 'CSV export must include Sin consulta aun row');

    // Check live Clinic Report PDF endpoint is strictly 1 page!
    const reportPdfHttp = await fetch(`${baseUrl}/api/reports/overview/pdf?months=6`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(reportPdfHttp.status, 200);
    const reportPdfBuf = Buffer.from(await reportPdfHttp.arrayBuffer());
    assert.equal(
      countPdfPages(reportPdfBuf),
      1,
      `Clinic Report PDF should be 1 page, got ${countPdfPages(reportPdfBuf)}`
    );

    // =========================================================================
    // 3. Verify Exact Page Count === 1 on Ticket, Visit Summary, Cash Register, Clinic Report & Consent PDFs
    // =========================================================================
    const samplePatient = db
      .prepare('SELECT * FROM patients WHERE id = ?')
      .get(patActiveId) as PatientRecord;
    const sampleVisit = db
      .prepare('SELECT * FROM visits WHERE patient_id = ? LIMIT 1')
      .get(patActiveId) as VisitRecord;

    // 3a. Ticket PDF (active)
    const ticketOutPath = path.join(workRoot, 'ticket-active.pdf');
    await generateTicketPdf({
      outputPath: ticketOutPath,
      folio: 'TK-20261226-001',
      fecha: todayIso,
      patient: samplePatient,
      items: [
        {
          id: 1,
          ticket_id: 1,
          item_tipo: 'servicio',
          reference_id: 1,
          descripcion: 'Quiropodia completa',
          cantidad: 1,
          precio_unitario: 450,
          subtotal: 450,
        },
      ],
      subtotal: 450,
      descuento: 0,
      usoRecompensaLealtad: false,
      total: 450,
      montoPagado: 450,
      saldoGenerado: 0,
      saldoPendienteActual: 0,
      metodoPago: 'efectivo',
      desglosePago: { efectivo: 450, tarjeta: 0, transferencia: 0 },
      atendidoPor: 'Dinorah Salas Blancarte',
      contadorLealtadActual: 1,
      recompensaDisponibleActual: 0,
    });
    const ticketPages = countPdfPages(fs.readFileSync(ticketOutPath));
    assert.equal(ticketPages, 1, `Active Ticket PDF must be 1 page, got ${ticketPages}`);

    // 3b. Ticket PDF (voided with watermark)
    const ticketVoidPath = path.join(workRoot, 'ticket-void.pdf');
    await generateTicketPdf({
      outputPath: ticketVoidPath,
      folio: 'TK-20261226-002',
      fecha: todayIso,
      patient: samplePatient,
      items: [
        {
          id: 2,
          ticket_id: 2,
          item_tipo: 'servicio',
          reference_id: 1,
          descripcion: 'Espiculotomía (Uña encarnada)',
          cantidad: 1,
          precio_unitario: 550,
          subtotal: 550,
        },
      ],
      subtotal: 550,
      descuento: 0,
      usoRecompensaLealtad: false,
      total: 550,
      montoPagado: 550,
      saldoGenerado: 0,
      saldoPendienteActual: 0,
      metodoPago: 'efectivo',
      desglosePago: { efectivo: 550, tarjeta: 0, transferencia: 0 },
      atendidoPor: 'Dinorah Salas Blancarte',
      contadorLealtadActual: 1,
      recompensaDisponibleActual: 0,
      cancelado: true,
      canceladoMotivo: 'Error de captura en prueba',
      canceladoAt: `${todayIso} 12:00:00`,
    });
    const voidTicketPages = countPdfPages(fs.readFileSync(ticketVoidPath));
    assert.equal(voidTicketPages, 1, `Voided Ticket PDF must be 1 page, got ${voidTicketPages}`);

    // 3c. Visit Summary PDF
    const visitSummaryBuf = await generateVisitSummaryPdfBuffer({
      patient: samplePatient,
      visit: sampleVisit,
      procedimientos: ['Espiculotomía (Uña encarnada)', 'Curación y seguimiento'],
      podograma: { markers: [], observaciones: 'Buena evolución local.' },
      profesionalNombre: 'Dinorah Salas Blancarte',
      estadoClinico: 'firmada',
    });
    assert.equal(
      countPdfPages(visitSummaryBuf),
      1,
      `Visit Summary PDF must be 1 page, got ${countPdfPages(visitSummaryBuf)}`
    );

    // 3d. Cash Register (Corte de Caja) PDF
    const cashPdfBuf = await generateCashRegisterPdfBuffer({
      from: todayIso,
      to: todayIso,
      generatedBy: 'Dinorah Salas Blancarte',
      summary: {
        tickets_count: 1,
        voided_tickets_count: 0,
        debt_payments_count: 0,
        expenses_count: 0,
        ingresos_tickets: { efectivo: 450, tarjeta: 0, transferencia: 0, total: 450, saldo_generado: 0 },
        ingresos_abonos: { efectivo: 0, tarjeta: 0, transferencia: 0, total: 0 },
        ingresos_totales: { efectivo: 450, tarjeta: 0, transferencia: 0, total: 450 },
        gastos: { efectivo: 0, tarjeta: 0, transferencia: 0, total: 0 },
        balance_neto: { efectivo: 450, tarjeta: 0, transferencia: 0, total: 450 },
        adeudos_pendientes_totales: 0,
        gastos_por_categoria: [],
      },
      tickets: [],
      debtPayments: [],
      expenses: [],
    });
    assert.equal(
      countPdfPages(cashPdfBuf),
      1,
      `Cash Register PDF must be 1 page, got ${countPdfPages(cashPdfBuf)}`
    );

    // 3e. Clinic Report PDF (direct buffer check)
    const directReportPdfBuf = await generateClinicReportPdfBuffer({
      periodLabel: 'Ultimos 6 meses',
      generatedDate: todayIso,
      generatedBy: 'Dinorah Salas Blancarte',
      kpis: {
        total_patients: 3,
        active_patients: 1,
        inactive_patients: 1,
        no_visits_patients: 1,
        vip_patients: 0,
        new_patients_this_month: 2,
        visits_this_month: 2,
        visits_total: 3,
      },
      monthly_new_patients: [{ month: todayIso.slice(0, 7), label: 'Dic 2026', count: 2 }],
      top_treatments: [{ name: 'Espiculotomía (Uña encarnada)', count: 3, sharePct: 75 }],
      inactive_patients: [],
    });
    assert.equal(
      countPdfPages(directReportPdfBuf),
      1,
      `Direct Clinic Report PDF must be 1 page, got ${countPdfPages(directReportPdfBuf)}`
    );

    // 3f. Consent PDF (single page!)
    const consentPath = path.join(workRoot, 'consent-single.pdf');
    const tinyPng = Buffer.from(pngBase64, 'base64');
    await generateConsentPdf({
      outputPath: consentPath,
      folio: 'CI-20261226-1',
      fechaDocumento: todayIso,
      patient: samplePatient,
      procedimiento: 'QUIROPODIA',
      procedimientosSeleccionados: ['QUIROPODIA'],
      riesgosExplicados: 'Sensibilidad o molestia local transitoria.',
      autorizaFotos: false,
      firmanteTipo: 'paciente',
      firmanteNombre: 'Reciente Activo',
      profesionalNombre: 'Dinorah Salas Blancarte',
      signaturePngBuffer: tinyPng,
      professionalSignaturePngBuffer: tinyPng,
    });
    const consentPages = countPdfPages(fs.readFileSync(consentPath));
    assert.equal(consentPages, 1, `Consent PDF must be 1 page, got ${consentPages}`);

    // Close live HTTP server before isolated backup restore round-trip
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
    closeDb();

    // =========================================================================
    // 4. Full Isolated Backup Restore Round-Trip (DB rows + Photo Bytes)
    // =========================================================================
    initDb(restoreTargetDir);
    await restoreFromBackupZip(backupZipPath, restoreTargetDir);

    const restoredDb = getDb();
    const restoredCount = (
      restoredDb.prepare('SELECT COUNT(*) AS c FROM patients').get() as { c: number }
    ).c;
    assert.equal(restoredCount, 3, 'Restored DB must contain all 3 backed-up patients');

    const restoredPhotoPath = path.join(restoreTargetDir, 'uploads', photoRelPath);
    assert.ok(fs.existsSync(restoredPhotoPath), 'Restored photo file must exist');
    const restoredPhotoSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(restoredPhotoPath))
      .digest('hex');
    assert.equal(restoredPhotoSha, expectedPhotoSha, 'Restored photo bytes must match 100%');
    closeDb();

    // =========================================================================
    // 5. Static Assertions: Photo Consent Defaults (Fix 5) + OCR PDF & Download Toasts (Fix 6)
    // =========================================================================
    for (const rel of [
      'src/pages/CartaConsentimientoPage.tsx',
      'src/components/VisitFormModal.tsx',
      'src/components/ConsentModal.tsx',
    ]) {
      const src = readRepoFile(rel);
      assert.ok(
        src.includes('const [autorizaFotos, setAutorizaFotos] = useState(false);'),
        `${rel} must initialize autorizaFotos to false (opt-in)`
      );
      assert.equal(
        src.includes('const [autorizaFotos, setAutorizaFotos] = useState(true);'),
        false,
        `${rel} must NOT pre-check autorizaFotos`
      );
    }

    const ocrSrc = readRepoFile('src/pages/OcrScannerPage.tsx');
    assert.ok(
      ocrSrc.includes('Los archivos PDF se archivan directamente en el expediente'),
      'OcrScannerPage must clarify direct-archive workflow when a PDF is selected'
    );

    const mainSrc = readRepoFile('electron/main.ts');
    const preloadSrc = readRepoFile('electron/preload.ts');
    const billingSrc = readRepoFile('src/pages/BillingPage.tsx');
    const reportsPageSrc = readRepoFile('src/pages/ReportsPage.tsx');
    assert.ok(mainSrc.includes("ipcMain.handle(\n    'app:saveFile'") || mainSrc.includes("ipcMain.handle(\r\n    'app:saveFile'"));
    assert.ok(preloadSrc.includes("ipcRenderer.invoke('app:saveFile'"));
    assert.ok(billingSrc.includes('saveDownloadedBlob('), 'BillingPage must use saveDownloadedBlob');
    assert.ok(reportsPageSrc.includes('saveDownloadedBlob('), 'ReportsPage must use saveDownloadedBlob');
    assert.ok(
      billingSrc.includes('elige dónde guardar el archivo') &&
        reportsPageSrc.includes('elige dónde guardar el archivo'),
      'Browser fallback toast must use honest wording before save confirmation'
    );

    console.log('✅ v1.6.14 Windows Hands-On (Skydive) verification passed — all 6 fixes verified green!');
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    closeDb();
    try {
      fs.rmSync(workRoot, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors on Windows
    }
  }
}

run().catch((err) => {
  console.error('❌ v1.6.14 verification failed:', err);
  process.exit(1);
});
