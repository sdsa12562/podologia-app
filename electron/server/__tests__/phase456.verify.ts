import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { startEmbeddedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, initDb } from '../db';

function getLocalDateOffsetIso(offsetDays: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function createMinimalPng(width = 16, height = 16): Buffer {
  function crc32(buf: Buffer): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function chunk(type: string, data: Buffer): Buffer {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height, 230);
  for (let y = 0; y < height; y++) {
    raw[y * rowSize] = 0;
  }
  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function runPhases456Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-p456-'));
  console.log(`[verify-p456] Starting Phases 4, 5 & 6 verification in ${tempDir}`);

  let serverHandle: Awaited<ReturnType<typeof startEmbeddedServer>> | null = null;

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

    // 1. Health check phase 6
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.strictEqual(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; phase: number };
    assert.strictEqual(health.ok, true);
    assert.ok(health.phase >= 6);

    // 2. Auth tokens
    const podLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
    });
    const { token: podToken } = (await podLogin.json()) as { token: string };

    const asisLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'asistente', password: 'asistente123' }),
    });
    const { token: asisToken } = (await asisLogin.json()) as { token: string };

    const podHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${podToken}`,
    };
    const asisHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${asisToken}`,
    };

    // =========================================================================
    // PHASE 4: INVENTORY
    // =========================================================================
    const prodRes = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombre: 'Crema Urea 20% Podológica',
        tipo: 'producto_venta',
        categoria: 'Cremas',
        precio_venta: 280,
        costo_unitario: 120,
        stock_actual: 10,
        stock_minimo: 4,
        fecha_caducidad: getLocalDateOffsetIso(15), // expiring soon
      }),
    });
    assert.strictEqual(prodRes.status, 201);
    const { item: cream } = (await prodRes.json()) as {
      item: { id: number; stock_actual: number };
    };

    const supplyRes = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombre: 'Gasas estériles 10x10',
        tipo: 'insumo_clinico',
        categoria: 'Curación',
        precio_venta: 0,
        costo_unitario: 5,
        stock_actual: 3,
        stock_minimo: 5, // low stock!
      }),
    });
    assert.strictEqual(supplyRes.status, 201);
    const { item: gauze } = (await supplyRes.json()) as {
      item: { id: number; stock_actual: number };
    };

    // Stock adjustment (+5 entry, -1 clinical usage)
    const entryRes = await fetch(`${baseUrl}/api/inventory/${gauze.id}/adjust`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ tipo_movimiento: 'entrada', cantidad: 5, motivo: 'Compra semanal' }),
    });
    assert.strictEqual(entryRes.status, 200);
    const afterEntry = (await entryRes.json()) as { item: { stock_actual: number } };
    assert.strictEqual(afterEntry.item.stock_actual, 8);

    const exitRes = await fetch(`${baseUrl}/api/inventory/${gauze.id}/adjust`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ tipo_movimiento: 'salida', cantidad: 4, motivo: 'Uso en cabina' }),
    });
    assert.strictEqual(exitRes.status, 200);
    const afterExit = (await exitRes.json()) as { item: { stock_actual: number } };
    assert.strictEqual(afterExit.item.stock_actual, 4); // low stock again (<= 5)

    // Summary & alerts check
    const invListRes = await fetch(`${baseUrl}/api/inventory`, { headers: podHeaders });
    assert.strictEqual(invListRes.status, 200);
    const invList = (await invListRes.json()) as {
      summary: { total_active: number; low_stock: number; expiring_soon: number };
    };
    assert.strictEqual(invList.summary.total_active, 2);
    assert.strictEqual(invList.summary.low_stock, 1);
    assert.strictEqual(invList.summary.expiring_soon, 1);

    // Role check: asistente cannot delete inventory item
    const asisDelInv = await fetch(`${baseUrl}/api/inventory/${gauze.id}`, {
      method: 'DELETE',
      headers: asisHeaders,
    });
    assert.strictEqual(asisDelInv.status, 403);
    console.log('[verify-p456] PASS: Phase 4 Inventory CRUD, stock movements, alerts & role check verified.');

    // =========================================================================
    // PHASE 5: BILLING, LOYALTY 6+1, STOCK DEDUCTION, DEBTS, EXPENSES & CASH REGISTER
    // =========================================================================
    const today = getLocalDateOffsetIso(0);

    // Verify seeded services catalog
    const svcsRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    assert.strictEqual(svcsRes.status, 200);
    const { services } = (await svcsRes.json()) as {
      services: { id: number; nombre: string; precio_base: number }[];
    };
    assert.ok(services.length >= 5, 'Default services catalog must be seeded');

    // Asistente cannot add services (403); podologa can (201)
    const asisSvcRes = await fetch(`${baseUrl}/api/billing/services`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ nombre: 'Prueba', precio_base: 100 }),
    });
    assert.strictEqual(asisSvcRes.status, 403);

    // Create a patient for billing & loyalty tests
    const patRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        apellidos: 'Castillo Morales',
        nombres: 'Patricia',
        telefono: '55 7777 8888',
        es_vip: true,
        precio_congelado_vip: 400,
      }),
    });
    const { patient } = (await patRes.json()) as { patient: { id: number } };

    // Create Ticket #1: 1 service ($400) + 2 Crema Urea ($280 each = $560) = $960
    // Paid $700 via MIXTO (efectivo $300 + tarjeta $400) -> $260 saldo_generado
    const tk1Res = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: services[0].id,
            descripcion: 'Quiropodia completa (VIP)',
            cantidad: 1,
            precio_unitario: 400,
          },
          {
            item_tipo: 'producto',
            reference_id: cream.id,
            descripcion: 'Crema Urea 20% Podológica',
            cantidad: 2,
            precio_unitario: 280,
          },
        ],
        descuento: 0,
        uso_recompensa_lealtad: false,
        monto_pagado: 700,
        metodo_pago: 'mixto',
        desglose_pago: { efectivo: 300, tarjeta: 400, transferencia: 0 },
      }),
    });
    assert.strictEqual(tk1Res.status, 201);
    const { ticket: tk1, patient: patAfterTk1 } = (await tk1Res.json()) as {
      ticket: { id: number; folio: string; total: number; saldo_generado: number };
      patient: { saldo_pendiente: number; contador_lealtad: number; recompensa_disponible: number };
    };
    assert.strictEqual(tk1.total, 960);
    assert.strictEqual(tk1.saldo_generado, 260);
    assert.strictEqual(patAfterTk1.saldo_pendiente, 260);
    assert.strictEqual(patAfterTk1.contador_lealtad, 1);

    // Verify receipt PDF generated cleanly
    const tkPdfRes = await fetch(`${baseUrl}/api/billing/tickets/${tk1.id}/pdf`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(tkPdfRes.status, 200);
    assert.strictEqual(tkPdfRes.headers.get('content-type'), 'application/pdf');
    const tkPdfBuf = Buffer.from(await tkPdfRes.arrayBuffer());
    assert.strictEqual(tkPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    // Verify automatic inventory deduction (10 - 2 = 8)
    const invCheckRes = await fetch(`${baseUrl}/api/inventory?tipo=producto_venta`, {
      headers: podHeaders,
    });
    const invCheck = (await invCheckRes.json()) as { items: { id: number; stock_actual: number }[] };
    const updatedCream = invCheck.items.find((i) => i.id === cream.id)!;
    assert.strictEqual(updatedCream.stock_actual, 8, 'POS sale must deduct inventory stock automatically');

    // Complete 5 more services so loyalty hits 6/6 -> recompensa_disponible = 1
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${baseUrl}/api/billing/tickets`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          patient_id: patient.id,
          fecha: today,
          items: [
            {
              item_tipo: 'servicio',
              reference_id: services[0].id,
              descripcion: 'Quiropodia completa',
              cantidad: 1,
              precio_unitario: 400,
            },
          ],
          descuento: 0,
          uso_recompensa_lealtad: false,
          monto_pagado: 400,
          metodo_pago: 'transferencia',
        }),
      });
      assert.strictEqual(r.status, 201);
    }

    const pat6Res = await fetch(`${baseUrl}/api/patients/${patient.id}`, { headers: podHeaders });
    const { patient: pat6 } = (await pat6Res.json()) as {
      patient: { contador_lealtad: number; recompensa_disponible: number };
    };
    assert.strictEqual(pat6.contador_lealtad, 6);
    assert.strictEqual(pat6.recompensa_disponible, 1);

    // Redeem 7th service free with loyalty reward
    const redeemRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: services[0].id,
            descripcion: 'Quiropodia completa (7ma gratis)',
            cantidad: 1,
            precio_unitario: 400,
          },
        ],
        descuento: 400,
        uso_recompensa_lealtad: true,
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(redeemRes.status, 201);
    const { patient: patRedeemed } = (await redeemRes.json()) as {
      patient: { contador_lealtad: number; recompensa_disponible: number };
    };
    assert.strictEqual(patRedeemed.contador_lealtad, 0);
    assert.strictEqual(patRedeemed.recompensa_disponible, 0);

    // Record Debt Payment (Abono of $160 efectivo -> remaining debt $100)
    const abonoRes = await fetch(`${baseUrl}/api/billing/debt-payments`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        ticket_id: tk1.id,
        fecha: today,
        monto: 160,
        metodo_pago: 'efectivo',
        nota: 'Abono parcial en efectivo',
      }),
    });
    assert.strictEqual(abonoRes.status, 201);
    const abonoData = (await abonoRes.json()) as { saldo_pendiente: number };
    assert.strictEqual(abonoData.saldo_pendiente, 100);

    // Record Expense ($150 efectivo)
    const expRes = await fetch(`${baseUrl}/api/billing/expenses`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: today,
        categoria: 'Insumos clínicos',
        descripcion: 'Alcohol y algodón',
        monto: 150,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(expRes.status, 201);
    const { expense } = (await expRes.json()) as { expense: { id: number } };

    // Verify Cash Register math:
    // Tickets paid: efectivo 300, tarjeta 400, transferencia 2000 (5*400) = 2700
    // Abonos paid: efectivo 160 -> total ingresos = 2860 (ef 460, tj 400, tr 2000)
    // Expenses: efectivo 150 -> net balance = 2710 (ef 310, tj 400, tr 2000), pending debt = 100
    const cashRes = await fetch(
      `${baseUrl}/api/billing/cash-register?from=${today}&to=${today}`,
      { headers: podHeaders }
    );
    assert.strictEqual(cashRes.status, 200);
    const cash = (await cashRes.json()) as {
      ingresos_totales: { efectivo: number; tarjeta: number; transferencia: number; total: number };
      gastos: { total: number };
      balance_neto: { efectivo: number; total: number };
      adeudos_pendientes_totales: number;
    };
    assert.strictEqual(cash.ingresos_totales.efectivo, 460);
    assert.strictEqual(cash.ingresos_totales.tarjeta, 400);
    assert.strictEqual(cash.ingresos_totales.transferencia, 2000);
    assert.strictEqual(cash.ingresos_totales.total, 2860);
    assert.strictEqual(cash.gastos.total, 150);
    assert.strictEqual(cash.balance_neto.efectivo, 310);
    assert.strictEqual(cash.balance_neto.total, 2710);
    assert.strictEqual(cash.adeudos_pendientes_totales, 100);

    // Asistente cannot delete expense (403); podologa can (200)
    const asisDelExp = await fetch(`${baseUrl}/api/billing/expenses/${expense.id}`, {
      method: 'DELETE',
      headers: asisHeaders,
    });
    assert.strictEqual(asisDelExp.status, 403);
    console.log('[verify-p456] PASS: Phase 5 POS, VIP, 6+1 loyalty, stock deduction, PDF receipt, abonos & cash register verified.');

    // =========================================================================
    // PHASE 6: OCR DOCUMENT UPLOAD & GLOBAL FTS5 SEARCH
    // =========================================================================
    const pngDataUrl = `data:image/png;base64,${createMinimalPng(20, 20).toString('base64')}`;
    const uploadDocRes = await fetch(`${baseUrl}/api/patients/${patient.id}/documents/upload`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        tipo: 'expediente_antiguo',
        titulo: 'Expediente papel 2022 - Hoja clínica',
        fecha_documento: '2022-08-14',
        filename: 'hoja_2022.png',
        dataUrl: pngDataUrl,
        ocr_text:
          'Paciente con antecedente de onicomicosis en hallux izquierdo y alergia a ketoconazol tópico. Tratamiento con amorolfina.',
      }),
    });
    assert.strictEqual(uploadDocRes.status, 201);
    const { document: scannedDoc } = (await uploadDocRes.json()) as {
      document: { id: number; file_path: string; tipo: string };
    };
    assert.strictEqual(scannedDoc.tipo, 'expediente_antiguo');

    // Global FTS5 search by OCR keyword
    const searchFtsRes = await fetch(`${baseUrl}/api/documents/search?q=amorolfina`, {
      headers: podHeaders,
    });
    assert.strictEqual(searchFtsRes.status, 200);
    const ftsData = (await searchFtsRes.json()) as {
      results: { id: number; snippet: string | null; patient_apellidos: string }[];
      total: number;
    };
    assert.strictEqual(ftsData.total, 1);
    assert.strictEqual(ftsData.results[0].id, scannedDoc.id);
    assert.strictEqual(ftsData.results[0].patient_apellidos, 'Castillo Morales');
    assert.ok(ftsData.results[0].snippet?.toLowerCase().includes('amorolfina'));

    // Accent-insensitive search ("topico" matches "tópico")
    const searchAccentRes = await fetch(`${baseUrl}/api/documents/search?q=topico`, {
      headers: podHeaders,
    });
    const accentData = (await searchAccentRes.json()) as { results: { id: number }[] };
    assert.ok(accentData.results.some((r) => r.id === scannedDoc.id));

    // Edit OCR text and verify FTS5 update trigger re-indexes immediately
    const editOcrRes = await fetch(`${baseUrl}/api/documents/${scannedDoc.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        ocr_text: 'Actualizado con diagnóstico de hiperqueratosis plantar y terbinafina.',
      }),
    });
    assert.strictEqual(editOcrRes.status, 200);

    const searchUpdatedRes = await fetch(`${baseUrl}/api/documents/search?q=terbinafina`, {
      headers: podHeaders,
    });
    const updatedSearch = (await searchUpdatedRes.json()) as { results: { id: number }[] };
    assert.strictEqual(updatedSearch.results.length, 1);
    assert.strictEqual(updatedSearch.results[0].id, scannedDoc.id);

    // Stream uploaded scanned image back
    const streamDocRes = await fetch(`${baseUrl}/api/documents/${scannedDoc.id}/file`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(streamDocRes.status, 200);
    assert.strictEqual(streamDocRes.headers.get('content-type'), 'image/png');

    console.log('[verify-p456] PASS: Phase 6 OCR upload, FTS5 global search, re-indexing & streaming verified.');
    console.log('[verify-p456] ALL PHASES 4, 5 & 6 CHECKS PASSED SUCCESSFULLY.');
  } finally {
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    resetAuthCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

runPhases456Verification().catch((err) => {
  console.error('[verify-p456] FAILED:', err);
  process.exit(1);
});
