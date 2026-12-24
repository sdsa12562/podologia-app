import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { startEmbeddedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, getDb, initDb } from '../db';

/**
 * Generates a valid minimal 16x16 PNG buffer (pure Node.js) for testing
 * photo uploads and embedded PDF signature rendering.
 */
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height, 240);
  for (let y = 0; y < height; y++) {
    raw[y * rowSize] = 0; // filter none
    // Draw a dark stroke across the diagonal so it looks like a real signature/image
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

async function runPhase2Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-phase2-'));
  console.log(`[verify-p2] Starting Phase 2 verification in ${tempDir}`);

  let serverHandle: Awaited<ReturnType<typeof startEmbeddedServer>> | null = null;

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

    // 1. Verify health reports phase 2
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.strictEqual(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; phase: number };
    assert.strictEqual(health.ok, true);
    assert.ok(health.phase >= 2);

    // 2. Authenticate as podologa and asistente
    const podologaLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
    });
    assert.strictEqual(podologaLogin.status, 200);
    const { token: podologaToken } = (await podologaLogin.json()) as { token: string };

    const asistenteLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'asistente', password: 'asistente123' }),
    });
    assert.strictEqual(asistenteLogin.status, 200);
    const { token: asistenteToken } = (await asistenteLogin.json()) as { token: string };

    const podHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${podologaToken}`,
    };
    const asisHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${asistenteToken}`,
    };

    // 3. Create test diabetic patient
    const patientRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        apellidos: 'Mendoza López',
        nombres: 'Elena',
        telefono: '55 2233 4455',
        edad: 64,
        sexo: 'Femenino',
        tiene_diabetes: true,
        diabetes_detalle: 'Tipo 2 controlada',
        alergias_medicamentos: 'Sulfas',
        responsable_nombre: 'Jorge Mendoza',
        responsable_parentesco: 'Hijo',
      }),
    });
    assert.strictEqual(patientRes.status, 201);
    const { patient } = (await patientRes.json()) as {
      patient: { id: number; consultas_completadas: number };
    };
    assert.strictEqual(patient.consultas_completadas, 0);

    // 4. Create a clinical visit with podograma markers + procedures + notes
    const visitRes = await fetch(`${baseUrl}/api/patients/${patient.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-12-22',
        motivo_consulta: 'Dolor en borde lateral de uña derecha y callosidad plantar',
        diagnostico: 'Onicocriptosis grado I en hallux derecho e hiperqueratosis plantar',
        procedimientos: [
          'Quiropodia completa',
          'Espiculotomía (uña encarnada)',
          'Atención de pie diabético',
        ],
        podograma: {
          markers: [
            {
              id: 'm1',
              foot: 'derecho',
              view: 'dorsal',
              x: 32,
              y: 16,
              type: 'onicocriptosis',
              zone: '1er dedo / Uña (Hallux)',
              note: 'Borde peroneo inflamado',
            },
            {
              id: 'm2',
              foot: 'izquierdo',
              view: 'plantar',
              x: 50,
              y: 38,
              type: 'hiperqueratosis',
              zone: 'Metatarso / Antepié plantar',
              note: 'Cabeza 2do metatarsiano',
            },
          ],
          observaciones: 'Pulso pedio palpable, sin lesiones ulceradas.',
        },
        notas_evolucion: 'Se retiró espícula sin sangrado. Tolerancia excelente.',
        resena_paciente: 'Alivio inmediato al caminar.',
        recomendaciones: 'Lavado diario con jabón neutro y crema con urea al 10%.',
        referencia_medica: 'Continuar control glucémico trimestral.',
      }),
    });
    assert.strictEqual(visitRes.status, 201);
    const { visit, consultas_completadas } = (await visitRes.json()) as {
      visit: {
        id: number;
        procedimientos: string[];
        podograma: { markers: unknown[]; observaciones: string };
      };
      consultas_completadas: number;
    };
    assert.strictEqual(consultas_completadas, 1);
    assert.strictEqual(visit.procedimientos.length, 3);
    assert.strictEqual(visit.podograma.markers.length, 2);
    console.log('[verify-p2] PASS: Clinical visit + podograma created and consultas_completadas incremented.');

    // 5. Update the visit
    const updateRes = await fetch(`${baseUrl}/api/visits/${visit.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-12-22',
        motivo_consulta: 'Dolor en hallux derecho (actualizado)',
        diagnostico: 'Onicocriptosis grado I resuelta',
        procedimientos: ['Quiropodia completa', 'Espiculotomía (uña encarnada)'],
        podograma: visit.podograma,
        notas_evolucion: 'Evolución favorable.',
        resena_paciente: 'Muy cómoda.',
        recomendaciones: 'Control en 30 días.',
        referencia_medica: '',
        enmienda_motivo: 'Actualización de diagnóstico post-revisión',
      }),
    });
    assert.strictEqual(updateRes.status, 200);
    const updatedData = (await updateRes.json()) as { visit: { diagnostico: string } };
    assert.strictEqual(updatedData.visit.diagnostico, 'Onicocriptosis grado I resuelta');

    // 6. Upload Antes & Despues photos and stream them back
    const pngBuffer = createMinimalPng(24, 24);
    const pngDataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;

    const beforePhotoRes = await fetch(`${baseUrl}/api/visits/${visit.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'antes',
        dataUrl: pngDataUrl,
        nota: 'Hallux derecho antes de espiculotomía',
      }),
    });
    assert.strictEqual(beforePhotoRes.status, 201);
    const { photo: beforePhoto } = (await beforePhotoRes.json()) as {
      photo: { id: number; file_path: string; momento: string };
    };
    assert.strictEqual(beforePhoto.momento, 'antes');

    const afterPhotoRes = await fetch(`${baseUrl}/api/visits/${visit.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'despues',
        dataUrl: pngDataUrl,
        nota: 'Hallux derecho al finalizar',
      }),
    });
    assert.strictEqual(afterPhotoRes.status, 201);
    const { photo: afterPhoto } = (await afterPhotoRes.json()) as {
      photo: { id: number; file_path: string };
    };

    const fetchedImgRes = await fetch(`${baseUrl}/api/visits/photos/${beforePhoto.id}/file`, {
      headers: { Authorization: `Bearer ${podologaToken}` },
    });
    assert.strictEqual(fetchedImgRes.status, 200);
    assert.strictEqual(fetchedImgRes.headers.get('content-type'), 'image/png');
    const fetchedBytes = Buffer.from(await fetchedImgRes.arrayBuffer());
    assert.strictEqual(fetchedBytes.equals(pngBuffer), true, 'Streamed photo bytes must match');

    // Verify listVisits includes both photos
    const listVisitsRes = await fetch(`${baseUrl}/api/patients/${patient.id}/visits`, {
      headers: podHeaders,
    });
    assert.strictEqual(listVisitsRes.status, 200);
    const listedVisits = (await listVisitsRes.json()) as {
      visits: { id: number; photos: unknown[] }[];
    };
    assert.strictEqual(listedVisits.visits.length, 1);
    assert.strictEqual(listedVisits.visits[0].photos.length, 2);

    // NOM-004: deleting a photo on a signed consultation must be blocked (409) to preserve clinical evidence
    const delSignedPhotoRes = await fetch(`${baseUrl}/api/visits/photos/${afterPhoto.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(delSignedPhotoRes.status, 409, 'Photos on signed visits must be protected from deletion under NOM-004');
    assert.strictEqual(
      fs.existsSync(path.join(tempDir, 'uploads', afterPhoto.file_path)),
      true,
      'Protected signed-visit photo must remain on disk'
    );
    console.log('[verify-p2] PASS: Before/After clinical photos upload, streaming, and NOM-004 protection verified.');

    // 7. Generate digitally signed Informed Consent PDF
    const consentRes = await fetch(`${baseUrl}/api/patients/${patient.id}/documents/consent`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha_documento: '2026-12-22',
        procedimiento: 'Atención podológica especializada de pie diabético y espiculotomía',
        riesgos_explicados: 'Sensibilidad local transitoria y cuidados estrictos de higiene.',
        autoriza_fotos: true,
        firmante_tipo: 'paciente',
        firmante_nombre: 'Elena Mendoza López',
        profesional_nombre: 'Podóloga Titular',
        notas_adicionales: 'Acompañada por su hijo Jorge.',
        signatureDataUrl: pngDataUrl,
      }),
    });
    assert.strictEqual(consentRes.status, 201);
    const { document: consentDoc, folio } = (await consentRes.json()) as {
      document: { id: number; tipo: string; firmado_digitalmente: number; file_path: string };
      folio: string;
    };
    assert.strictEqual(consentDoc.tipo, 'consentimiento');
    assert.strictEqual(consentDoc.firmado_digitalmente, 1);
    assert.ok(folio.startsWith('CI-20261222-'), 'Consent folio must have CI-YYYYMMDD prefix');

    const pdfRes = await fetch(`${baseUrl}/api/documents/${consentDoc.id}/file`, {
      headers: { Authorization: `Bearer ${podologaToken}` },
    });
    assert.strictEqual(pdfRes.status, 200);
    assert.strictEqual(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBuffer = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBuffer.length > 1000, 'Generated PDF must be non-trivial size');
    assert.strictEqual(pdfBuffer.subarray(0, 5).toString('ascii'), '%PDF-', 'Output must be valid PDF');

    // Verify FTS5 index picked up the signed consent automatically
    const db = getDb();
    const ftsMatch = db
      .prepare("SELECT rowid FROM documents_fts WHERE documents_fts MATCH 'espiculotomía'")
      .all() as { rowid: number }[];
    assert.ok(
      ftsMatch.some((row) => row.rowid === consentDoc.id),
      'Signed consent must be automatically indexed in documents_fts'
    );
    console.log(`[verify-p2] PASS: Signed consent PDF (${folio}, ${pdfBuffer.length} bytes) + FTS5 verified.`);

    // 8. Role checks: asistente cannot delete visits or signed documents; podologa can
    const asisDelVisit = await fetch(`${baseUrl}/api/visits/${visit.id}`, {
      method: 'DELETE',
      headers: asisHeaders,
    });
    assert.strictEqual(asisDelVisit.status, 403);

    const asisDelDoc = await fetch(`${baseUrl}/api/documents/${consentDoc.id}`, {
      method: 'DELETE',
      headers: asisHeaders,
    });
    assert.strictEqual(asisDelDoc.status, 403);

    // NOM-004: signed consultations cannot be physically hard-deleted (409); they must be soft-voided with reason
    const podHardDelSigned = await fetch(`${baseUrl}/api/visits/${visit.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(podHardDelSigned.status, 409, 'Signed consultation must be protected from hard delete under NOM-004');

    const podVoidVisit = await fetch(`${baseUrl}/api/visits/${visit.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Anulación de prueba NOM-004' }),
    });
    assert.strictEqual(podVoidVisit.status, 200);
    const voidVisitBody = (await podVoidVisit.json()) as { consultas_completadas: number };
    assert.strictEqual(voidVisitBody.consultas_completadas, 0);
    assert.strictEqual(
      fs.existsSync(path.join(tempDir, 'uploads', beforePhoto.file_path)),
      true,
      'Soft-voiding signed visit must preserve clinical photo on disk for NOM-004'
    );

    // Unsigned draft ('borrador') created by asistente CAN be hard-deleted by podologa (with photo cleanup)
    const draftVisitRes = await fetch(`${baseUrl}/api/patients/${patient.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: '2026-12-22',
        motivo_consulta: 'Borrador temporal',
        diagnostico: 'Control preliminar',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(draftVisitRes.status, 201);
    const { visit: draftVisit } = (await draftVisitRes.json()) as { visit: { id: number; estado_clinico: string } };
    assert.strictEqual(draftVisit.estado_clinico, 'borrador');
    const draftPhotoRes = await fetch(`${baseUrl}/api/visits/${draftVisit.id}/photos`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ momento: 'antes', dataUrl: pngDataUrl, nota: 'Foto borrador' }),
    });
    assert.strictEqual(draftPhotoRes.status, 201);
    const { photo: draftPhoto } = (await draftPhotoRes.json()) as { photo: { file_path: string } };

    const podDelDraft = await fetch(`${baseUrl}/api/visits/${draftVisit.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(podDelDraft.status, 200);
    assert.strictEqual(
      fs.existsSync(path.join(tempDir, 'uploads', draftPhoto.file_path)),
      false,
      'Deleting unsigned draft visit must remove its photo files'
    );

    const podDelDoc = await fetch(`${baseUrl}/api/documents/${consentDoc.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(podDelDoc.status, 200);
    assert.strictEqual(
      fs.existsSync(path.join(tempDir, 'uploads', consentDoc.file_path)),
      false,
      'Deleting consent document must remove PDF file'
    );

    console.log('[verify-p2] PASS: Role-based deletion and file cleanup verified.');
    console.log('[verify-p2] ALL PHASE 2 CHECKS PASSED SUCCESSFULLY.');
  } finally {
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    resetAuthCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

runPhase2Verification().catch((err) => {
  console.error('[verify-p2] FAILED:', err);
  process.exit(1);
});
