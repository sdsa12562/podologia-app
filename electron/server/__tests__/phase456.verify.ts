import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { startEmbeddedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, initDb } from '../db';
import { closeMobileBridgeServer } from '../routes/mobileBridge';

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
    const x = Math.min(width - 1, y);
    const offset = y * rowSize + 1 + x * 3;
    raw[offset] = 15;
    raw[offset + 1] = 23;
    raw[offset + 2] = 42;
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
        stock_actual: 200,
        // Omit stock_minimo to verify default = 999 (5% threshold = 50 -> 200 is healthy!)
        fecha_caducidad: getLocalDateOffsetIso(15), // expiring soon
      }),
    });
    assert.strictEqual(prodRes.status, 201);
    const { item: cream } = (await prodRes.json()) as {
      item: { id: number; stock_actual: number; stock_minimo: number };
    };
    assert.strictEqual(cream.stock_minimo, 999, 'Default stock_minimo must be 999');

    const supplyRes = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombre: 'Gasas estériles 10x10',
        tipo: 'insumo_clinico',
        categoria: 'Curación',
        precio_venta: 0,
        costo_unitario: 5,
        stock_actual: 50,
        stock_minimo: 999, // 50 / 999 = 5% threshold -> low stock!
      }),
    });
    assert.strictEqual(supplyRes.status, 201);
    const { item: gauze } = (await supplyRes.json()) as {
      item: { id: number; stock_actual: number };
    };

    // Stock adjustment: asistente MUST be blocked (403); podologa succeeds (+5 entry, -4 clinical usage)
    const asisCreateInv = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ nombre: 'Bloqueado', tipo: 'insumo_clinico', stock_actual: 1 }),
    });
    assert.strictEqual(asisCreateInv.status, 403);

    const asisEditInv = await fetch(`${baseUrl}/api/inventory/${cream.id}`, {
      method: 'PUT',
      headers: asisHeaders,
      body: JSON.stringify({ precio_venta: 1 }),
    });
    assert.strictEqual(asisEditInv.status, 403);

    const asisAdjustInv = await fetch(`${baseUrl}/api/inventory/${gauze.id}/adjust`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ tipo_movimiento: 'entrada', cantidad: 5 }),
    });
    assert.strictEqual(asisAdjustInv.status, 403);

    const entryRes = await fetch(`${baseUrl}/api/inventory/${gauze.id}/adjust`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ tipo_movimiento: 'entrada', cantidad: 20, motivo: 'Compra semanal' }),
    });
    assert.strictEqual(entryRes.status, 200);
    const afterEntry = (await entryRes.json()) as { item: { stock_actual: number } };
    assert.strictEqual(afterEntry.item.stock_actual, 70);

    const exitRes = await fetch(`${baseUrl}/api/inventory/${gauze.id}/adjust`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ tipo_movimiento: 'salida', cantidad: 25, motivo: 'Uso en cabina' }),
    });
    assert.strictEqual(exitRes.status, 200);
    const afterExit = (await exitRes.json()) as { item: { stock_actual: number } };
    assert.strictEqual(afterExit.item.stock_actual, 45); // <= 5% of 999 (<= 50) -> low stock!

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

    // Asistente cannot add or edit services (403); podologa can edit price (200)
    const asisSvcRes = await fetch(`${baseUrl}/api/billing/services`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ nombre: 'Prueba', precio_base: 100 }),
    });
    assert.strictEqual(asisSvcRes.status, 403);

    const asisEditSvcRes = await fetch(`${baseUrl}/api/billing/services/${services[0].id}`, {
      method: 'PUT',
      headers: asisHeaders,
      body: JSON.stringify({ precio_base: 10 }),
    });
    assert.strictEqual(asisEditSvcRes.status, 403);

    const podEditSvcRes = await fetch(`${baseUrl}/api/billing/services/${services[0].id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ precio_base: 460 }),
    });
    assert.strictEqual(podEditSvcRes.status, 200);

    // Create a patient with Leucemia & Hipertensión details for billing, alerts & Mapa Podal tests
    const patRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        apellidos: 'Castillo Morales',
        nombres: 'Patricia',
        telefono: '55 7777 8888',
        tiene_hipertension: true,
        hipertension_detalle: 'Controlada con Losartán 50mg',
        tiene_leucemia: true,
        leucemia_detalle: 'En remisión, vigilar sangrado',
        antecedentes_familiares: 'Madre con diabetes tipo 2',
        es_vip: true,
        precio_congelado_vip: 400,
      }),
    });
    const { patient } = (await patRes.json()) as {
      patient: {
        id: number;
        tiene_hipertension: number;
        hipertension_detalle: string;
        tiene_leucemia: number;
        leucemia_detalle: string;
        antecedentes_familiares: string;
      };
    };
    assert.strictEqual(patient.tiene_hipertension, 1);
    assert.strictEqual(patient.hipertension_detalle, 'Controlada con Losartán 50mg');
    assert.strictEqual(patient.tiene_leucemia, 1);
    assert.strictEqual(patient.leucemia_detalle, 'En remisión, vigilar sangrado');
    assert.strictEqual(patient.antecedentes_familiares, 'Madre con diabetes tipo 2');

    // Asistente cannot tamper with service/product price or apply manual discount (403)
    const asisTamperPrice = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: services[0].id,
            descripcion: 'Quiropodia completa',
            cantidad: 1,
            precio_unitario: 100, // tampered! VIP price is 400
          },
        ],
        descuento: 0,
        uso_recompensa_lealtad: false,
        monto_pagado: 100,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(asisTamperPrice.status, 403);

    const asisManualDiscount = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: asisHeaders,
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
        descuento: 50, // manual discount forbidden for asistente
        uso_recompensa_lealtad: false,
        monto_pagado: 350,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(asisManualDiscount.status, 403);

    // Asistente CAN emit a normal POS ticket using official VIP & product prices!
    // Create Ticket #1: 1 service ($400) + 2 Crema Urea ($280 each = $560) = $960
    // Paid $700 via MIXTO (efectivo $300 + tarjeta $400) -> $260 saldo_generado
    const tk1Res = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: asisHeaders,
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

    // Verify automatic inventory deduction (200 - 2 = 198)
    const invCheckRes = await fetch(`${baseUrl}/api/inventory?tipo=producto_venta`, {
      headers: podHeaders,
    });
    const invCheck = (await invCheckRes.json()) as { items: { id: number; stock_actual: number }[] };
    const updatedCream = invCheck.items.find((i) => i.id === cream.id)!;
    assert.strictEqual(updatedCream.stock_actual, 198, 'POS sale must deduct inventory stock automatically');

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
        idempotency_key: 'phase456-abono-1',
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

    // =========================================================================
    // MAPA PODAL VISUAL REPORT & ADMIN-ONLY ACTIVITY LOGS
    // =========================================================================
    const mapaRes = await fetch(`${baseUrl}/api/podograma/reports`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        fecha: today,
        motivo_consulta: 'Callosidad plantar y molestia en 1er dedo derecho',
        dolor_nivel: 7,
        podograma: {
          markers: [
            {
              id: 'mp-1',
              foot: 'derecho',
              view: 'plantar',
              x: 48,
              y: 35,
              type: 'hiperqueratosis',
              zone: 'Metatarso / Antepié plantar',
              note: 'Callo plantar central',
            },
            {
              id: 'mp-2',
              foot: 'derecho',
              view: 'plantar',
              x: 68,
              y: 22,
              type: 'ulcera',
              zone: 'Pulpejo 1er dedo',
              note: 'Herida superficial',
            },
            {
              id: 'mp-3',
              foot: 'derecho',
              view: 'dorsal',
              x: 34,
              y: 20,
              type: 'ampolla',
              zone: '2do dedo / Uña',
              note: 'Por fricción de calzado',
            },
            {
              id: 'mp-4',
              foot: 'izquierdo',
              view: 'plantar',
              x: 50,
              y: 45,
              type: 'heloma',
              zone: 'Metatarso / Antepié plantar',
              note: 'Heloma plantar',
            },
            {
              id: 'mp-5',
              foot: 'izquierdo',
              view: 'plantar',
              x: 52,
              y: 85,
              type: 'xerosis',
              zone: 'Talón / Calcáneo',
              note: 'Resequedad marcada',
            },
            {
              id: 'mp-6',
              foot: 'izquierdo',
              view: 'plantar',
              x: 38,
              y: 65,
              type: 'creatoderma',
              zone: 'Borde externo mediopié',
            },
            {
              id: 'mp-7',
              foot: 'izquierdo',
              view: 'dorsal',
              x: 42,
              y: 22,
              type: 'pie_de_atleta',
              zone: '3er dedo / Uña',
              note: 'Zona interdigital',
            },
          ],
          observaciones: 'Evaluación bilateral completa.',
        },
        observaciones: 'Se realizó evaluación completa.',
        recomendaciones: 'Usar calzado amplio y plantilla de descarga.',
      }),
    });
    assert.strictEqual(mapaRes.status, 201);
    const { report: mapaReport } = (await mapaRes.json()) as {
      report: { id: number; folio: string; dolor_nivel: number; podograma: { markers: unknown[] } };
    };
    assert.strictEqual(mapaReport.dolor_nivel, 7);
    assert.strictEqual(mapaReport.podograma.markers.length, 7);

    const mapaPdfRes = await fetch(`${baseUrl}/api/podograma/reports/${mapaReport.id}/pdf`, {
      headers: { Authorization: `Bearer ${asisToken}` },
    });
    assert.strictEqual(mapaPdfRes.status, 200);
    assert.strictEqual(mapaPdfRes.headers.get('content-type'), 'application/pdf');
    const mapaPdfBuf = Buffer.from(await mapaPdfRes.arrayBuffer());
    assert.strictEqual(mapaPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
    assert.ok(mapaPdfBuf.length > 5000, 'Mapa Podal PDF with embedded foot photos must be > 5KB');

    // Asistente cannot delete Mapa Podal report (403)
    const asisDelMapa = await fetch(`${baseUrl}/api/podograma/reports/${mapaReport.id}`, {
      method: 'DELETE',
      headers: asisHeaders,
    });
    assert.strictEqual(asisDelMapa.status, 403);

    // Per-patient Mapa Podal auto-save draft (PUT + GET)
    const saveDraftRes = await fetch(`${baseUrl}/api/podograma/draft/${patient.id}`, {
      method: 'PUT',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: today,
        motivo_consulta: 'Auto-guardado al tocar el pie',
        dolor_nivel: 4,
        podograma: {
          markers: [
            {
              id: 'draft-1',
              foot: 'izquierdo',
              view: 'dorsal',
              x: 45,
              y: 25,
              type: 'heloma',
              zone: '2do dedo / Uña',
            },
          ],
          observaciones: 'Guardado automático',
        },
        observaciones: 'Obs borrador',
        recomendaciones: 'Rec borrador',
      }),
    });
    assert.strictEqual(saveDraftRes.status, 200);

    const getDraftRes = await fetch(`${baseUrl}/api/podograma/draft/${patient.id}`, {
      headers: podHeaders,
    });
    assert.strictEqual(getDraftRes.status, 200);
    const { draft } = (await getDraftRes.json()) as {
      draft: { motivo_consulta: string; dolor_nivel: number; podograma: { markers: unknown[] } };
    };
    assert.strictEqual(draft.motivo_consulta, 'Auto-guardado al tocar el pie');
    assert.strictEqual(draft.dolor_nivel, 4);
    assert.strictEqual(draft.podograma.markers.length, 1);

    // Separated "Guardar en expediente" (generate_pdf: false) + on-demand PDF generation later
    const saveNoPdfRes = await fetch(`${baseUrl}/api/podograma/reports`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        fecha: today,
        motivo_consulta: 'Guardado en expediente sin PDF inmediato',
        dolor_nivel: 3,
        podograma: draft.podograma,
        observaciones: 'Registro con fecha en expediente',
        recomendaciones: 'Control mensual',
        generate_pdf: false,
      }),
    });
    assert.strictEqual(saveNoPdfRes.status, 201);
    const { report: noPdfReport } = (await saveNoPdfRes.json()) as {
      report: { id: number; folio: string; pdf_path: string | null };
    };
    assert.strictEqual(noPdfReport.pdf_path, null, 'Save without PDF must leave pdf_path null');

    const onDemandPdfRes = await fetch(`${baseUrl}/api/podograma/reports/${noPdfReport.id}/pdf`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(onDemandPdfRes.status, 200);
    const onDemandBuf = Buffer.from(await onDemandPdfRes.arrayBuffer());
    assert.strictEqual(onDemandBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    console.log(`[verify-p456] PASS: Mapa Podal auto-save draft, dated save without PDF, on-demand PDF & report (${mapaReport.folio}, ${mapaPdfBuf.length} bytes PDF) verified.`);

    // Digitized Cuidando Tus Pies Carta de Consentimiento with dual signatures & ORTONIXIA
    const dualConsentRes = await fetch(`${baseUrl}/api/patients/${patient.id}/documents/consent`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha_documento: today,
        fecha_inicio: today,
        enfermedad: 'Onicocriptosis y heloma plantar',
        procedimientos_seleccionados: ['QUIROPODIA', 'DESPICULACION O ESPICULOTOMIA', 'ORTONIXIA'],
        masaje_detalle: 'Masaje podal relajante',
        riesgos_explicados: 'Sensibilidad local temporal y cuidados de higiene.',
        autoriza_fotos: true,
        autoriza_publicidad: true,
        firmante_tipo: 'paciente',
        firmante_nombre: 'Patricia Castillo Morales',
        profesional_nombre: 'Dinorah Salas Blancarte',
        referencias: 'Paciente acompañada por familiar.',
        signatureDataUrl: pngDataUrl,
        professionalSignatureDataUrl: pngDataUrl,
      }),
    });
    assert.strictEqual(dualConsentRes.status, 201);
    const { document: dualConsentDoc, folio: dualFolio } = (await dualConsentRes.json()) as {
      document: { id: number; tipo: string; firmado_digitalmente: number };
      folio: string;
    };
    assert.strictEqual(dualConsentDoc.tipo, 'consentimiento');
    assert.strictEqual(dualConsentDoc.firmado_digitalmente, 1);

    const dualPdfRes = await fetch(`${baseUrl}/api/documents/${dualConsentDoc.id}/file`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(dualPdfRes.status, 200);
    const dualPdfBuf = Buffer.from(await dualPdfRes.arrayBuffer());
    assert.strictEqual(dualPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
    console.log(`[verify-p456] PASS: Digitized Cuidando Tus Pies Consent PDF (${dualFolio}, ${dualPdfBuf.length} bytes) verified.`);

    // Admin-only Activity Logs: asistente gets 403, podologa gets 200 with timestamped events
    const asisLogsRes = await fetch(`${baseUrl}/api/logs`, { headers: asisHeaders });
    assert.strictEqual(asisLogsRes.status, 403);

    const podLogsRes = await fetch(`${baseUrl}/api/logs`, { headers: podHeaders });
    assert.strictEqual(podLogsRes.status, 200);
    const logsBody = (await podLogsRes.json()) as {
      logs: { module: string; action: string; created_at: string; summary: string }[];
      summary: { total_all: number; today_count: number };
    };
    assert.ok(logsBody.summary.total_all >= 10, 'Activity logs must capture actions across modules');
    assert.ok(logsBody.summary.today_count >= 10, 'Activity logs must have timestamps for today');
    const loggedModules = new Set(logsBody.logs.map((l) => l.module));
    assert.ok(loggedModules.has('auth'), 'Logs must record auth events');
    assert.ok(loggedModules.has('patients'), 'Logs must record patient events');
    assert.ok(loggedModules.has('inventory'), 'Logs must record inventory events');
    assert.ok(loggedModules.has('billing'), 'Logs must record billing events');
    assert.ok(loggedModules.has('podograma'), 'Logs must record Mapa Podal events');
    console.log(`[verify-p456] PASS: Admin-only Activity Logs (${logsBody.summary.total_all} events across ${loggedModules.size} modules) verified.`);

    // =========================================================================
    // NAME AUTO-CAPITALIZATION, ACTIVE/INACTIVE STATUS, AUTO GOLDEN VIP & SAVED COMPARISONS
    // =========================================================================
    const capPatRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        apellidos: 'garcía lópez',
        nombres: 'maría josé',
        responsable_nombre: 'juan carlos pérez',
        telefono: '667 123 4567',
      }),
    });
    assert.strictEqual(capPatRes.status, 201);
    const { patient: capPat } = (await capPatRes.json()) as {
      patient: {
        id: number;
        apellidos: string;
        nombres: string;
        responsable_nombre: string;
        estado_expediente: 'activo' | 'inactivo';
        es_vip: number;
        is_auto_vip: number;
      };
    };
    assert.strictEqual(capPat.apellidos, 'García López', 'apellidos must auto-capitalize');
    assert.strictEqual(capPat.nombres, 'María José', 'nombres must auto-capitalize');
    assert.strictEqual(
      capPat.responsable_nombre,
      'Juan Carlos Pérez',
      'responsable_nombre must auto-capitalize'
    );
    assert.strictEqual(
      capPat.estado_expediente,
      'inactivo',
      'Patient without recent visits must be inactivo'
    );
    assert.strictEqual(capPat.es_vip, 0);

    // Add 1 old visit (> 3 months ago) -> still inactivo
    const oldDate = getLocalDateOffsetIso(-120);
    const oldVisitRes = await fetch(`${baseUrl}/api/patients/${capPat.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: oldDate,
        motivo_consulta: 'Consulta anterior',
        diagnostico: 'Control',
        procedimientos: ['Quiropodia'],
        podograma: { markers: [] },
      }),
    });
    assert.strictEqual(oldVisitRes.status, 201);

    const checkOldPatRes = await fetch(`${baseUrl}/api/patients/${capPat.id}`, {
      headers: podHeaders,
    });
    const { patient: patAfterOld } = (await checkOldPatRes.json()) as {
      patient: { estado_expediente: 'activo' | 'inactivo'; es_vip: number };
    };
    assert.strictEqual(
      patAfterOld.estado_expediente,
      'inactivo',
      'Patient with only >3 month old visit must remain inactivo'
    );

    // Add 3 visits within current calendar year (recent dates within 3 months) -> activo + auto Golden VIP!
    const currentYear = new Date().getFullYear();
    const visitDates = [today, getLocalDateOffsetIso(-10), getLocalDateOffsetIso(-20)].map((d) =>
      d.startsWith(`${currentYear}-`) ? d : `${currentYear}-01-02`
    );

    let lastVisitId = 0;
    for (const vDate of visitDates) {
      const vRes = await fetch(`${baseUrl}/api/patients/${capPat.id}/visits`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          fecha: vDate,
          motivo_consulta: 'Seguimiento podológico',
          diagnostico: 'Evolución favorable',
          procedimientos: ['Ortonixia'],
          podograma: { markers: [] },
        }),
      });
      assert.strictEqual(vRes.status, 201);
      const { visit } = (await vRes.json()) as { visit: { id: number } };
      lastVisitId = visit.id;
    }

    const checkVipPatRes = await fetch(`${baseUrl}/api/patients/${capPat.id}`, {
      headers: podHeaders,
    });
    const { patient: patVip } = (await checkVipPatRes.json()) as {
      patient: {
        estado_expediente: 'activo' | 'inactivo';
        visits_current_year: number;
        is_auto_vip: number;
        es_vip: number;
      };
    };
    assert.strictEqual(patVip.estado_expediente, 'activo', 'Recent consultation must mark paciente activo');
    assert.ok(patVip.visits_current_year >= 3, 'Must count >= 3 consultations in current calendar year');
    assert.strictEqual(patVip.is_auto_vip, 1, '3 consultations in calendar year must trigger auto VIP');
    assert.strictEqual(patVip.es_vip, 1, 'Auto VIP must set es_vip = 1');

    // Verify active/inactive filters on /api/patients
    const activeListRes = await fetch(`${baseUrl}/api/patients?filter=active`, {
      headers: podHeaders,
    });
    const activeList = (await activeListRes.json()) as {
      patients: { id: number }[];
      summary: { active: number; inactive: number };
    };
    assert.ok(activeList.patients.some((p) => p.id === capPat.id));
    assert.ok(activeList.summary.active >= 1);
    assert.ok(activeList.summary.inactive >= 1);

    // Saved Before/After Photo Comparison
    const compRes = await fetch(`${baseUrl}/api/visits/${lastVisitId}/comparisons`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        titulo: 'Antes vs Después Ortonixia',
        nota: 'Primera sesión',
        dataUrl: pngDataUrl,
      }),
    });
    assert.strictEqual(compRes.status, 201);
    const { comparison } = (await compRes.json()) as {
      comparison: { id: number; titulo: string };
    };
    assert.strictEqual(comparison.titulo, 'Antes vs Después Ortonixia');

    const compFileRes = await fetch(`${baseUrl}/api/visits/comparisons/${comparison.id}/file`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(compFileRes.status, 200);
    assert.strictEqual(compFileRes.headers.get('content-type'), 'image/png');

    const visitsWithCompRes = await fetch(`${baseUrl}/api/patients/${capPat.id}/visits`, {
      headers: podHeaders,
    });
    const { visits: visitsWithComp } = (await visitsWithCompRes.json()) as {
      visits: { id: number; comparisons?: { id: number }[] }[];
    };
    const matchedVisit = visitsWithComp.find((v) => v.id === lastVisitId);
    assert.ok(
      matchedVisit?.comparisons?.some((c) => c.id === comparison.id),
      'Visit list must include saved comparisons'
    );

    // NOM-004: comparison on a signed visit is protected from deletion (409)
    const delCompRes = await fetch(`${baseUrl}/api/visits/comparisons/${comparison.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(delCompRes.status, 409);
    console.log('[verify-p456] PASS: Name auto-capitalization, Active/Inactive status, Auto Golden VIP & saved comparisons verified.');

    // =========================================================================
    // SETTINGS, BACKUPS & ADMIN-ONLY RESTORE
    // =========================================================================
    const getSetRes = await fetch(`${baseUrl}/api/settings`, { headers: podHeaders });
    assert.strictEqual(getSetRes.status, 200);
    const initialSettings = (await getSetRes.json()) as {
      settings: { theme: string; font_size: string; auto_backup_retention: number };
      storage: { dataDir: string; dbSizeBytes: number; totalSizeBytes: number };
    };
    assert.strictEqual(initialSettings.settings.theme, 'light');
    assert.strictEqual(initialSettings.settings.font_size, 'normal');
    assert.strictEqual(initialSettings.settings.auto_backup_retention, 7);
    assert.ok(initialSettings.storage.dbSizeBytes > 0);

    // Update settings (theme, font_size, custom_footer)
    const putSetRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        theme: 'dark',
        font_size: 'large',
        custom_footer: 'Cuidando Tus Pies · Pie de página de prueba',
      }),
    });
    assert.strictEqual(putSetRes.status, 200);
    const updatedSet = (await putSetRes.json()) as {
      settings: { theme: string; font_size: string; custom_footer: string };
    };
    assert.strictEqual(updatedSet.settings.theme, 'dark');
    assert.strictEqual(updatedSet.settings.font_size, 'large');
    assert.strictEqual(
      updatedSet.settings.custom_footer,
      'Cuidando Tus Pies · Pie de página de prueba'
    );

    // Create 1-click backup (.zip): asistente MUST get 403 (admin-only full export policy); podologa succeeds (201)
    const asisBackupRes = await fetch(`${baseUrl}/api/settings/backup`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({}),
    });
    assert.strictEqual(asisBackupRes.status, 403);

    const backupRes = await fetch(`${baseUrl}/api/settings/backup`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({}),
    });
    assert.strictEqual(backupRes.status, 201);
    const { backup } = (await backupRes.json()) as {
      backup: { filename: string; sizeBytes: number };
    };
    assert.ok(backup.filename.endsWith('.zip'));
    assert.ok(backup.sizeBytes > 100);

    // Download backup zip
    const dlBackupRes = await fetch(
      `${baseUrl}/api/settings/backups/${encodeURIComponent(backup.filename)}/download`,
      { headers: { Authorization: `Bearer ${podToken}` } }
    );
    assert.strictEqual(dlBackupRes.status, 200);
    const zipBuf = Buffer.from(await dlBackupRes.arrayBuffer());
    assert.strictEqual(zipBuf.subarray(0, 2).toString('ascii'), 'PK', 'Backup must be a valid ZIP');

    // Restore: asistente MUST get 403; podologa MUST succeed (200) & DB stays healthy
    const asisRestoreRes = await fetch(`${baseUrl}/api/settings/restore`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ filename: backup.filename }),
    });
    assert.strictEqual(asisRestoreRes.status, 403);

    const podRestoreRes = await fetch(`${baseUrl}/api/settings/restore`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ filename: backup.filename }),
    });
    assert.strictEqual(podRestoreRes.status, 200);
    const restoreBody = (await podRestoreRes.json()) as {
      ok: boolean;
      safetyBackupFilename: string;
    };
    assert.strictEqual(restoreBody.ok, true);
    assert.ok(restoreBody.safetyBackupFilename.startsWith('pre-restauracion-'));

    // Re-query patients after live restore to verify DB connection was re-opened cleanly
    const postRestorePatRes = await fetch(`${baseUrl}/api/patients/${capPat.id}`, {
      headers: podHeaders,
    });
    assert.strictEqual(postRestorePatRes.status, 200);
    console.log(`[verify-p456] PASS: Settings, ZIP backup (${backup.filename}), and Admin-only Restore verified.`);

    // =========================================================================
    // REMEMBER-ME INDEFINITE TOKEN, HOJA DE RECOMENDACIONES PDF, QR BRIDGE & REPORTS
    // =========================================================================
    // 1. Remember-me indefinite session token
    const remLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'podologia123', rememberMe: true }),
    });
    assert.strictEqual(remLoginRes.status, 200);
    const remLogin = (await remLoginRes.json()) as { token: string; user: { nombre_completo: string } };
    assert.strictEqual(remLogin.user.nombre_completo, 'Dinorah Salas Blancarte');
    const remMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${remLogin.token}` },
    });
    assert.strictEqual(remMeRes.status, 200);

    // 2. Hoja de Recomendaciones / Referencia PDF for visit
    const visitSummaryPdfRes = await fetch(`${baseUrl}/api/visits/${lastVisitId}/summary-pdf`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(visitSummaryPdfRes.status, 200);
    assert.strictEqual(visitSummaryPdfRes.headers.get('content-type'), 'application/pdf');
    const summaryPdfBuf = Buffer.from(await visitSummaryPdfRes.arrayBuffer());
    assert.strictEqual(summaryPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    // 3. Local Wi-Fi QR Phone Upload Bridge (create QR session, beam photo, poll & receive, close)
    const qrCreateRes = await fetch(`${baseUrl}/api/mobile-bridge/sessions`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        target: 'ocr',
        patientName: 'García López, María José',
      }),
    });
    assert.strictEqual(qrCreateRes.status, 201);
    const qrInfo = (await qrCreateRes.json()) as {
      sessionId: string;
      uploadUrl: string;
      qrDataUrl: string;
      port: number;
    };
    assert.ok(qrInfo.qrDataUrl.startsWith('data:image/png;base64,'), 'Must generate real QR PNG');

    // Simulate phone posting photo to the local Wi-Fi bridge endpoint on loopback port
    const phonePostRes = await fetch(`http://127.0.0.1:${qrInfo.port}/upload/${qrInfo.sessionId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'folder_old.png', dataUrl: pngDataUrl }),
    });
    assert.strictEqual(phonePostRes.status, 201);

    const qrPollRes = await fetch(`${baseUrl}/api/mobile-bridge/sessions/${qrInfo.sessionId}`, {
      headers: asisHeaders,
    });
    assert.strictEqual(qrPollRes.status, 200);
    const qrPoll = (await qrPollRes.json()) as { uploadedCount: number; ocrFiles: { name: string }[] };
    assert.strictEqual(qrPoll.uploadedCount, 1);
    assert.strictEqual(qrPoll.ocrFiles[0].name, 'folder_old.png');

    await fetch(`${baseUrl}/api/mobile-bridge/sessions/${qrInfo.sessionId}`, {
      method: 'DELETE',
      headers: asisHeaders,
    });

    // Verify persistent phone pairing ("scan once, stay linked even after modal closes")
    const pairTokenMatch = /[?&]pair=([a-f0-9]+)/i.exec(qrInfo.uploadUrl);
    assert.ok(pairTokenMatch && pairTokenMatch[1].length >= 32, 'QR URL must contain persistent pair token');
    const pairToken = pairTokenMatch[1];

    const mobileCtxRes = await fetch(`http://127.0.0.1:${qrInfo.port}/mobile/api/context`, {
      headers: { Authorization: `Bearer ${pairToken}` },
    });
    assert.strictEqual(mobileCtxRes.status, 200, 'Linked phone must stay authenticated after modal closes');

    // Phone uploads directly to persistent OCR inbox without reopening QR modal
    const persistentUploadRes = await fetch(`http://127.0.0.1:${qrInfo.port}/mobile/api/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${pairToken}`,
      },
      body: JSON.stringify({
        mode: 'ocr',
        name: 'persistent_phone_scan.png',
        dataUrl: pngDataUrl,
      }),
    });
    assert.strictEqual(persistentUploadRes.status, 201);

    const inboxRes = await fetch(`${baseUrl}/api/mobile-bridge/inbox?target=ocr`, {
      headers: asisHeaders,
    });
    assert.strictEqual(inboxRes.status, 200);
    const inboxData = (await inboxRes.json()) as { ocrFiles: { id: string; name: string }[] };
    assert.ok(
      inboxData.ocrFiles.some((f) => f.name === 'persistent_phone_scan.png'),
      'Persistent OCR inbox must deliver photo to desktop without reopening QR modal'
    );

    // 4. Clinic Reports / Dashboard overview (1 month, 6 months & all-time) + raw .db download + VIP service price
    const setVipPriceRes = await fetch(`${baseUrl}/api/billing/services/${services[0].id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ precio_vip: 350 }),
    });
    assert.strictEqual(setVipPriceRes.status, 200);
    const { service: updatedVipSvc } = (await setVipPriceRes.json()) as {
      service: { precio_vip: number | null };
    };
    assert.strictEqual(updatedVipSvc.precio_vip, 350);

    const rawDbRes = await fetch(`${baseUrl}/api/settings/database/download`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(rawDbRes.status, 200);
    const rawDbBuf = Buffer.from(await rawDbRes.arrayBuffer());
    assert.ok(rawDbBuf.subarray(0, 15).toString('utf8').startsWith('SQLite format 3'));

    const reports1Res = await fetch(`${baseUrl}/api/reports/overview?months=1`, {
      headers: podHeaders,
    });
    assert.strictEqual(reports1Res.status, 200);
    const reports1 = (await reports1Res.json()) as { monthly_new_patients: unknown[] };
    assert.strictEqual(reports1.monthly_new_patients.length, 1);

    // Verify manual discount + 100% discount + auto-VIP billing by asistente + compact all-time reports
    const adminDiscountTkRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: services[0].id,
            descripcion: 'Quiropodia completa (Tarifa VIP)',
            cantidad: 1,
            precio_unitario: 350,
          },
        ],
        descuento: 100,
        uso_recompensa_lealtad: false,
        monto_pagado: 250,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(adminDiscountTkRes.status, 201);
    const adminDiscountTk = (await adminDiscountTkRes.json()) as {
      ticket: { id: number; descuento: number; total: number; monto_pagado: number };
      patient: { es_vip: number };
    };
    assert.strictEqual(adminDiscountTk.ticket.descuento, 100);
    assert.strictEqual(adminDiscountTk.ticket.total, 250);
    assert.strictEqual(adminDiscountTk.patient.es_vip, 1);

    const adminDiscountPdfRes = await fetch(
      `${baseUrl}/api/billing/tickets/${adminDiscountTk.ticket.id}/pdf`,
      { headers: { Authorization: `Bearer ${podToken}` } }
    );
    assert.strictEqual(adminDiscountPdfRes.status, 200);
    const adminDiscountPdfBuf = Buffer.from(await adminDiscountPdfRes.arrayBuffer());
    assert.strictEqual(adminDiscountPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    // 100% discount with mixto payment (total = 0)
    const zeroMixTkRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patient.id,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: services[0].id,
            descripcion: 'Quiropodia completa (Tarifa VIP)',
            cantidad: 1,
            precio_unitario: 350,
          },
        ],
        descuento: 350,
        uso_recompensa_lealtad: false,
        monto_pagado: 0,
        metodo_pago: 'mixto',
        desglose_pago: { efectivo: 0, tarjeta: 0, transferencia: 0 },
      }),
    });
    assert.strictEqual(zeroMixTkRes.status, 201);

    // Asistente billing an auto-VIP patient (raw es_vip=0 in DB, 3+ visits this year) using precio_vip
    const asisAutoVipRes = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: capPat.id,
        fecha: today,
        items: [
          {
            item_tipo: 'servicio',
            reference_id: services[0].id,
            descripcion: 'Quiropodia completa (Tarifa VIP)',
            cantidad: 1,
            precio_unitario: 350,
          },
        ],
        descuento: 0,
        uso_recompensa_lealtad: false,
        monto_pagado: 350,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(
      asisAutoVipRes.status,
      201,
      'Asistente must be able to bill auto-VIP patient at VIP catalog price'
    );
    const asisAutoVipData = (await asisAutoVipRes.json()) as { patient: { es_vip: number } };
    assert.strictEqual(asisAutoVipData.patient.es_vip, 1);

    // Historical patient from 2018: all-time report must include 2018-05 without 36 empty filler months
    const oldHistPatRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        apellidos: 'histórico',
        nombres: 'paciente',
        fecha_registro: '2018-05-05',
      }),
    });
    assert.strictEqual(oldHistPatRes.status, 201);

    const reportsAllRes = await fetch(`${baseUrl}/api/reports/overview?months=all`, {
      headers: podHeaders,
    });
    assert.strictEqual(reportsAllRes.status, 200);
    const reportsAll = (await reportsAllRes.json()) as {
      monthly_new_patients: { month: string; count: number }[];
    };
    assert.ok(
      reportsAll.monthly_new_patients.some((b) => b.month === '2018-05' && b.count >= 1),
      'All-time reports must preserve historical registration months'
    );
    assert.ok(
      reportsAll.monthly_new_patients.length <= 12,
      'All-time reports must stay compact without dozens of empty filler months'
    );

    const reportsRes = await fetch(`${baseUrl}/api/reports/overview?months=6`, {
      headers: podHeaders,
    });
    assert.strictEqual(reportsRes.status, 200);
    const reports = (await reportsRes.json()) as {
      kpis: {
        total_patients: number;
        active_patients: number;
        inactive_patients: number;
        no_visits_patients: number;
      };
      monthly_new_patients: { month: string; count: number }[];
      top_treatments: { name: string; count: number }[];
      inactive_patients: { id: number }[];
      patients_without_visits: { id: number }[];
    };
    assert.strictEqual(reports.monthly_new_patients.length, 6);
    assert.ok(reports.kpis.total_patients >= 2);
    assert.ok(reports.top_treatments.length >= 1);
    assert.ok(reports.kpis.no_visits_patients >= 1 && reports.patients_without_visits.length >= 1);
    assert.strictEqual(
      reports.kpis.active_patients +
        reports.kpis.inactive_patients +
        reports.kpis.no_visits_patients,
      reports.kpis.total_patients
    );
    console.log('[verify-p456] PASS: Remember-me login, Hoja de Recomendaciones PDF, Wi-Fi QR Bridge & Clinic Reports verified.');

    // 5. Verify all 8 production upgrades:
    // (a) Auto-backup to custom folder + saved professional signature
    const customBackupDir = path.join(tempDir, 'synced-cloud-backup');
    const updSettingsRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        auto_backup_dir: customBackupDir,
        professional_signature_data_url: pngDataUrl,
        border_style: 'square',
      }),
    });
    assert.strictEqual(updSettingsRes.status, 200);
    const updSettingsData = (await updSettingsRes.json()) as {
      settings: { auto_backup_dir: string; professional_signature_data_url: string; border_style: string };
    };
    assert.strictEqual(updSettingsData.settings.auto_backup_dir, customBackupDir);
    assert.strictEqual(updSettingsData.settings.professional_signature_data_url, pngDataUrl);
    assert.strictEqual(updSettingsData.settings.border_style, 'square');

    const sigGetRes = await fetch(`${baseUrl}/api/settings/signature`, { headers: asisHeaders });
    assert.strictEqual(sigGetRes.status, 200);
    const sigGetData = (await sigGetRes.json()) as { professional_signature_data_url: string };
    assert.strictEqual(sigGetData.professional_signature_data_url, pngDataUrl);

    // (b) Corte de caja PDF & CSV + Reportes PDF & CSV exports
    const cashPdfRes = await fetch(`${baseUrl}/api/billing/cash-register/pdf?from=${today}&to=${today}`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(cashPdfRes.status, 200);
    const cashPdfBuf = Buffer.from(await cashPdfRes.arrayBuffer());
    assert.strictEqual(cashPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    const cashCsvRes = await fetch(`${baseUrl}/api/billing/cash-register/csv?from=${today}&to=${today}`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(cashCsvRes.status, 200);
    const cashCsvText = await cashCsvRes.text();
    assert.ok(cashCsvText.includes('CORTE DE CAJA'), 'Cash register CSV must contain header');

    const repPdfRes = await fetch(`${baseUrl}/api/reports/overview/pdf?months=6`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(repPdfRes.status, 200);
    const repPdfBuf = Buffer.from(await repPdfRes.arrayBuffer());
    assert.strictEqual(repPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    const repCsvRes = await fetch(`${baseUrl}/api/reports/overview/csv?months=6`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(repCsvRes.status, 200);
    const repCsvText = await repCsvRes.text();
    assert.ok(repCsvText.includes('REPORTE CLINICO'), 'Reports CSV must contain header');

    // (c) Full Clinical Chart PDF ("Expediente completo")
    const fullChartRes = await fetch(`${baseUrl}/api/patients/${patient.id}/full-chart-pdf`, {
      headers: { Authorization: `Bearer ${podToken}` },
    });
    assert.strictEqual(fullChartRes.status, 200);
    const fullChartBuf = Buffer.from(await fullChartRes.arrayBuffer());
    assert.strictEqual(fullChartBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    // (d) Duplicate patient detection on Nuevo paciente (name + phone match)
    const dupRes = await fetch(
      `${baseUrl}/api/patients/check-duplicate?apellidos=${encodeURIComponent('castillo morales')}&nombres=${encodeURIComponent('patricia')}&telefono=${encodeURIComponent('5577778888')}`,
      { headers: podHeaders }
    );
    assert.strictEqual(dupRes.status, 200);
    const dupData = (await dupRes.json()) as { duplicates: { id: number; matchReason: string }[] };
    assert.ok(dupData.duplicates.length >= 1, 'Duplicate detector must catch matching existing patient');
    assert.strictEqual(dupData.duplicates[0].matchReason, 'ambos');

    // (e) Admin-only voidable ticket (asistente blocked 403, podologa voids & restores stock + excludes from cash register)
    const asisVoidRes = await fetch(`${baseUrl}/api/billing/tickets/${tk1.id}/void`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ motivo: 'Prueba asistente' }),
    });
    assert.strictEqual(asisVoidRes.status, 403, 'Asistente must not be allowed to void tickets');

    const podVoidBlockedRes = await fetch(`${baseUrl}/api/billing/tickets/${tk1.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Error de captura en prueba' }),
    });
    assert.strictEqual(
      podVoidBlockedRes.status,
      409,
      'Voiding a ticket with linked abonos must warn (409) unless force_reverse_abonos is confirmed'
    );
    const podVoidBlockedBody = (await podVoidBlockedRes.json()) as {
      linkedAbonoIds: number[];
      linkedAbonosTotal: number;
    };

    const podVoidRes = await fetch(`${baseUrl}/api/billing/tickets/${tk1.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        motivo: 'Error de captura en prueba',
        force_reverse_abonos: true,
        expected_abono_ids: podVoidBlockedBody.linkedAbonoIds,
        expected_abonos_total: podVoidBlockedBody.linkedAbonosTotal,
      }),
    });
    assert.strictEqual(podVoidRes.status, 200);
    const voidedData = (await podVoidRes.json()) as {
      ticket: { estado: string; cancelado_motivo: string };
    };
    assert.strictEqual(voidedData.ticket.estado, 'cancelado');
    assert.strictEqual(voidedData.ticket.cancelado_motivo, 'Error de captura en prueba');

    // Verify product stock restored (198 + 2 = 200)
    const invAfterVoidRes = await fetch(`${baseUrl}/api/inventory?tipo=producto_venta`, {
      headers: podHeaders,
    });
    const invAfterVoid = (await invAfterVoidRes.json()) as {
      items: { id: number; stock_actual: number }[];
    };
    const creamAfterVoid = invAfterVoid.items.find((i) => i.id === cream.id)!;
    assert.strictEqual(creamAfterVoid.stock_actual, 200, 'Voiding ticket must restore product stock');

    // (f) Password change & Staff management (create assistant, disable, change password)
    const createStaffRes = await fetch(`${baseUrl}/api/auth/staff`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        username: 'recepcion2',
        nombre_completo: 'Laura Recepción',
        role: 'asistente',
        password: 'claveInicial123',
      }),
    });
    assert.strictEqual(createStaffRes.status, 201);
    const { user: newStaff } = (await createStaffRes.json()) as { user: { id: number; username: string } };

    const staffLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'recepcion2', password: 'claveInicial123' }),
    });
    assert.strictEqual(staffLoginRes.status, 200);
    const { token: staffToken } = (await staffLoginRes.json()) as { token: string };

    const chgPwRes = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
      body: JSON.stringify({
        current_password: 'claveInicial123',
        new_password: 'nuevaClave456',
      }),
    });
    assert.strictEqual(chgPwRes.status, 200);

    const disableStaffRes = await fetch(`${baseUrl}/api/auth/staff/${newStaff.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ activo: false }),
    });
    assert.strictEqual(disableStaffRes.status, 200);

    const disabledLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'recepcion2', password: 'nuevaClave456' }),
    });
    assert.strictEqual(disabledLoginRes.status, 401, 'Disabled staff account must be rejected at login');

    // (g) Verify offline Spanish OCR traineddata & worker bundled locally
    assert.ok(
      fs.existsSync(path.resolve(__dirname, '..', '..', '..', 'public', 'ocr', 'spa.traineddata.gz')),
      'Offline Spanish OCR spa.traineddata.gz must be bundled in public/ocr'
    );
    console.log('[verify-p456] PASS: Custom auto-backup dir, PDF/CSV exports, Full Chart PDF, duplicate detection, voidable tickets, saved signature, offline OCR & staff/password management verified.');

    console.log('[verify-p456] ALL PHASES 4, 5 & 6 CHECKS PASSED SUCCESSFULLY.');
  } finally {
    closeMobileBridgeServer();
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
