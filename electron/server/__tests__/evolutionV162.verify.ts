import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { startEmbeddedServer, type StartedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, getDb, initDb } from '../db';
import type { PatientEvolutionPayload } from '../services/patientEvolution';

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function extractAllPdfText(pdfBuf: Buffer): string {
  const streams: string[] = [pdfBuf.toString('latin1')];
  const raw = pdfBuf;
  let offset = 0;
  const streamToken = Buffer.from('stream');
  const endStreamToken = Buffer.from('endstream');

  while (offset < raw.length) {
    const startIdx = raw.indexOf(streamToken, offset);
    if (startIdx < 0) break;
    let dataStart = startIdx + streamToken.length;
    if (raw[dataStart] === 0x0d && raw[dataStart + 1] === 0x0a) dataStart += 2;
    else if (raw[dataStart] === 0x0a) dataStart += 1;
    const endIdx = raw.indexOf(endStreamToken, dataStart);
    if (endIdx < 0) break;
    const slice = raw.subarray(dataStart, endIdx);
    try {
      const inflated = zlib.inflateSync(slice);
      streams.push(inflated.toString('latin1'));
    } catch {
      // Skip non-Flate streams (e.g., images)
    }
    offset = endIdx + endStreamToken.length;
  }

  // Also reconstruct PDFKit text strings from Tj / TJ operators (handles hex <...> and kerning splits)
  const decoded: string[] = [];
  for (const s of streams) {
    decoded.push(s);
    // Join adjacent hex strings inside TJ arrays e.g. [<496e> -15 <6469>] -> [<496e6469>]
    const mergedHex = s.replace(/>\s*-?\d+(?:\.\d+)?\s*</g, '');
    // Decode hex strings <4142...> used by PDFKit
    const hexDecoded = mergedHex.replace(/<([0-9a-fA-F]{2,})>/g, (_m, hex: string) => {
      if (hex.length % 2 !== 0) return '';
      try {
        return Buffer.from(hex, 'hex').toString('latin1');
      } catch {
        return '';
      }
    });
    // Strip TJ kerning numbers between string literals e.g. (01/06/20) -15 (26)
    const joinedTj = hexDecoded
      .replace(/\)\s*-?\d+(?:\.\d+)?\s*\(/g, '')
      .replace(/\\([()\\])/g, '$1');
    decoded.push(joinedTj);
  }

  return decoded.join('\n');
}

async function runEvolutionV162Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-evolution-v162-'));
  console.log(`[evolution-v162] Starting v1.6.2 audit stabilization verification in ${tempDir}`);

  let serverHandle: StartedServer | null = null;

  try {
    initDb(tempDir);
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

    const login = async (username: string, password: string) => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      assert.strictEqual(res.status, 200);
      const data = (await res.json()) as { token: string };
      return {
        Authorization: `Bearer ${data.token}`,
        'Content-Type': 'application/json',
      };
    };

    const podHeaders = await login('podologa', 'podologia123');
    const asisHeaders = await login('asistente', 'asistente123');

    const createPatient = async (
      nombres: string,
      apellidos: string,
      telefono: string,
      extra?: Record<string, unknown>
    ) => {
      const res = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ nombres, apellidos, telefono, edad: 62, ...extra }),
      });
      assert.strictEqual(res.status, 201);
      return ((await res.json()) as { patient: { id: number } }).patient;
    };

    const getEvolution = async (patientId: number): Promise<PatientEvolutionPayload> => {
      const res = await fetch(`${baseUrl}/api/patients/${patientId}/evolution`, {
        headers: podHeaders,
      });
      assert.strictEqual(res.status, 200);
      return ((await res.json()) as { evolution: PatientEvolutionPayload }).evolution;
    };

    // =========================================================================
    // FIX #1 + #2: Individual Lesion Identity (explicit lesion_id AND legacy
    //              spatial split) + Strict Explicit Status Requirement
    // =========================================================================
    const patLesion = await createPatient('Roberto', 'Ulceras Dobles', '6676200101', {
      tiene_diabetes: 1,
    });

    // Visit 1: Two distinct ulcers in the exact same (derecho, plantar, Metatarso / Antepié plantar)
    // with explicit lesion_ids, PLUS two legacy ulcers (no lesion_id) in left plantar heel
    const vLesion1Res = await fetch(`${baseUrl}/api/patients/${patLesion.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-07-01',
        motivo_consulta: 'Dos úlceras plantares simultáneas',
        procedimientos: ['Curación avanzada'],
        referencia_medica: 'Valoración con clínica de heridas',
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 35,
              y: 38,
              type: 'ulcera',
              zone: 'Metatarso / Antepié plantar',
              lesion_id: 'ulcera-medial-A',
              note: 'Úlcera cabeza 1er metatarsiano',
              measurement: { largo_cm: 1.4, ancho_cm: 1.1 },
            },
            {
              foot: 'derecho',
              view: 'plantar',
              x: 68,
              y: 42,
              type: 'ulcera',
              zone: 'Metatarso / Antepié plantar',
              lesion_id: 'ulcera-lateral-B',
              note: 'Úlcera cabeza 5to metatarsiano',
              measurement: { largo_cm: 0.9, ancho_cm: 0.8 },
            },
            // Legacy markers without lesion_id in same zone & same visit (separated > 10% distance)
            {
              foot: 'izquierdo',
              view: 'plantar',
              x: 34,
              y: 82,
              type: 'ulcera',
              zone: 'Talón / Calcáneo',
              note: 'Úlcera talón medial legacy',
            },
            {
              foot: 'izquierdo',
              view: 'plantar',
              x: 66,
              y: 84,
              type: 'ulcera',
              zone: 'Talón / Calcáneo',
              note: 'Úlcera talón lateral legacy',
            },
          ],
          observaciones: '',
        },
      }),
    });
    assert.strictEqual(vLesion1Res.status, 201);

    // Visit 2: Continue only ulcera-medial-A (same lesion_id) and legacy talón lateral (within <= 10% of 66,84)
    const vLesion2Res = await fetch(`${baseUrl}/api/patients/${patLesion.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-07-20',
        motivo_consulta: 'Seguimiento de úlceras',
        procedimientos: ['Curación avanzada'],
        referencia_medica: 'Seguimiento herida activa',
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 36,
              y: 39,
              type: 'ulcera',
              zone: 'Metatarso / Antepié plantar',
              lesion_id: 'ulcera-medial-A',
              note: 'Reducción de bordes',
              measurement: { largo_cm: 0.8, ancho_cm: 0.7 },
            },
            {
              foot: 'izquierdo',
              view: 'plantar',
              x: 65,
              y: 83,
              type: 'ulcera',
              zone: 'Talón / Calcáneo',
              note: 'Persiste en borde lateral',
            },
          ],
          observaciones: '',
        },
      }),
    });
    assert.strictEqual(vLesion2Res.status, 201);

    const evLesion = await getEvolution(patLesion.id);
    const rightMetUlcers = evLesion.foot_map.findings.filter(
      (f) => f.foot === 'derecho' && f.view === 'plantar' && f.finding_type === 'ulcera'
    );
    assert.strictEqual(
      rightMetUlcers.length,
      2,
      'Two distinct ulcers in the same zone MUST NOT collapse into one finding'
    );
    const ulcA = rightMetUlcers.find((f) => f.lesion_id === 'ulcera-medial-A');
    const ulcB = rightMetUlcers.find((f) => f.lesion_id === 'ulcera-lateral-B');
    assert.ok(ulcA && ulcB, 'Both explicit lesion_id ulcers must exist');
    assert.strictEqual(ulcA.status, 'persistente', 'Continued lesion_id ulcer A must be persistente');
    assert.strictEqual(ulcA.occurrences_count, 2);
    assert.strictEqual(
      ulcB.status,
      'pendiente_reevaluacion',
      'Absent ulcer B must remain pending re-evaluation independently'
    );
    assert.strictEqual(ulcB.occurrences_count, 1);

    const leftHeelLegacyUlcers = evLesion.foot_map.findings.filter(
      (f) => f.foot === 'izquierdo' && f.view === 'plantar' && f.finding_type === 'ulcera'
    );
    assert.strictEqual(
      leftHeelLegacyUlcers.length,
      2,
      'Two legacy ulcers in the same zone & same visit MUST remain 2 distinct findings'
    );
    assert.ok(
      leftHeelLegacyUlcers.some((f) => f.status === 'persistente' && f.occurrences_count === 2),
      'Legacy spatial clustering (<=10%) must continue matching heel lateral ulcer across visits'
    );
    assert.ok(
      leftHeelLegacyUlcers.some(
        (f) => f.status === 'pendiente_reevaluacion' && f.occurrences_count === 1
      ),
      'Unmatched legacy heel medial ulcer must remain distinct and pending re-evaluation'
    );

    // FIX #2: Omitting status or sending invalid status MUST return 400 and NEVER resolve ulcer!
    for (const badPayload of [
      { finding_key: ulcA.key, foot: ulcA.foot, view: ulcA.view, zone: ulcA.zone, finding_type: ulcA.finding_type },
      { finding_key: ulcA.key, foot: ulcA.foot, view: ulcA.view, zone: ulcA.zone, finding_type: ulcA.finding_type, status: null },
      { finding_key: ulcA.key, foot: ulcA.foot, view: ulcA.view, zone: ulcA.zone, finding_type: ulcA.finding_type, status: '' },
      { finding_key: ulcA.key, foot: ulcA.foot, view: ulcA.view, zone: ulcA.zone, finding_type: ulcA.finding_type, status: 'cerrado' },
    ]) {
      const badRes = await fetch(`${baseUrl}/api/patients/${patLesion.id}/evolution/resolutions`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify(badPayload),
      });
      assert.strictEqual(
        badRes.status,
        400,
        `Missing/invalid status (${JSON.stringify(badPayload.status)}) must return 400`
      );
    }

    // Confirm ulcer A is STILL active ('persistente') after rejected payloads
    const evStillActive = await getEvolution(patLesion.id);
    assert.strictEqual(
      evStillActive.foot_map.findings.find((f) => f.key === ulcA.key)?.status,
      'persistente',
      'Rejected missing-status payload must never resolve active ulcer'
    );

    // Now explicitly resolve ulcer A by finding_key -> ulcer B MUST remain untouched & active in pending_today!
    const resolveUlcARes = await fetch(
      `${baseUrl}/api/patients/${patLesion.id}/evolution/resolutions`,
      {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          finding_key: ulcA.key,
          foot: ulcA.foot,
          view: ulcA.view,
          zone: ulcA.zone,
          finding_type: ulcA.finding_type,
          status: 'resuelto',
          nota: 'Epitelización completa de úlcera medial',
        }),
      }
    );
    assert.strictEqual(resolveUlcARes.status, 200);
    const evAfterResA = ((await resolveUlcARes.json()) as { evolution: PatientEvolutionPayload })
      .evolution;
    assert.strictEqual(
      evAfterResA.foot_map.findings.find((f) => f.key === ulcA.key)?.status,
      'resuelto'
    );
    assert.strictEqual(
      evAfterResA.foot_map.findings.find((f) => f.key === ulcB.key)?.status,
      'pendiente_reevaluacion',
      'Resolving Ulcer A must NEVER resolve Ulcer B in the same zone'
    );
    assert.ok(
      evAfterResA.pending_today.some((p) => p.category === 'reevaluacion' || p.category === 'ulcera'),
      'Unresolved ulcers must remain surfaced in Pendiente para hoy'
    );
    console.log(
      '[evolution-v162] PASS #1 & #2: Distinct lesion_id + legacy spatial split + strict explicit status verified.'
    );

    // =========================================================================
    // FIX #3 + #5: Anatomical Scoping of Measurements & Photos + Valid Photo File URL
    // =========================================================================
    const patAnat = await createPatient('Elena', 'Anatomia Precisa', '6676200303');
    const vAnatRes = await fetch(`${baseUrl}/api/patients/${patAnat.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-08-05',
        motivo_consulta: 'Úlcera en talón derecho y heloma en dedo izquierdo',
        procedimientos: ['Quiropodia completa'],
        referencia_medica: 'Control vascular',
        // Visit-wide lesion measurement (not tagged to a marker)
        lesion_largo_cm: 2.5,
        lesion_ancho_cm: 2.0,
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 50,
              y: 85,
              type: 'ulcera',
              zone: 'Talón / Calcáneo',
              lesion_id: 'talon-der-1',
              measurement: { largo_cm: 1.5, ancho_cm: 1.2 },
            },
            {
              foot: 'izquierdo',
              view: 'dorsal',
              x: 28,
              y: 16,
              type: 'heloma',
              zone: '1er dedo / Uña (Hallux)',
              lesion_id: 'dedo-izq-1',
            },
          ],
          observaciones: '',
        },
      }),
    });
    assert.strictEqual(vAnatRes.status, 201);
    const { visit: vAnat } = (await vAnatRes.json()) as { visit: { id: number } };

    // Upload 1 photo linked specifically to Right Heel lesion, and 1 unlinked general visit photo
    const pHeelRes = await fetch(`${baseUrl}/api/visits/${vAnat.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'antes',
        dataUrl: TINY_PNG_DATA_URL,
        nota: 'Foto directa de úlcera en talón derecho',
        finding_key: 'lesion:talon-der-1',
        anatomical_zone: 'Talón / Calcáneo',
      }),
    });
    assert.strictEqual(pHeelRes.status, 201);
    const { photo: pHeel } = (await pHeelRes.json()) as { photo: { id: number } };

    const pGenRes = await fetch(`${baseUrl}/api/visits/${vAnat.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'seguimiento',
        dataUrl: TINY_PNG_DATA_URL,
        nota: 'Foto general sin zona asignada',
      }),
    });
    assert.strictEqual(pGenRes.status, 201);
    const { photo: pGen } = (await pGenRes.json()) as { photo: { id: number } };

    const evAnat = await getEvolution(patAnat.id);
    const rightHeel = evAnat.foot_map.findings.find((f) => f.lesion_id === 'talon-der-1');
    const leftToe = evAnat.foot_map.findings.find((f) => f.lesion_id === 'dedo-izq-1');
    assert.ok(rightHeel && leftToe);

    // Right Heel has its own lesion_measurement & tagged photo in lesion_photos
    assert.strictEqual(rightHeel.history[0].lesion_measurement?.largo_cm, 1.5);
    assert.strictEqual(rightHeel.history[0].lesion_measurement?.scope, 'lesion');
    assert.strictEqual(rightHeel.history[0].lesion_photos.length, 1);
    assert.strictEqual(rightHeel.history[0].lesion_photos[0].id, pHeel.id);
    assert.strictEqual(rightHeel.history[0].lesion_photos[0].scope, 'lesion');
    assert.strictEqual(rightHeel.history[0].visit_photos.length, 1);
    assert.strictEqual(rightHeel.history[0].visit_photos[0].id, pGen.id);
    assert.strictEqual(rightHeel.history[0].visit_photos[0].scope, 'visit');

    // Left Toe MUST NOT inherit Right Heel's measurement OR Right Heel's tagged photo!
    assert.strictEqual(leftToe.history[0].lesion_measurement, null);
    assert.strictEqual(leftToe.history[0].lesion_photos.length, 0);
    assert.ok(
      !leftToe.history[0].visit_photos.some((p) => p.id === pHeel.id),
      'Photo tagged for Right Heel must NEVER leak onto Left Toe'
    );
    assert.strictEqual(leftToe.history[0].visit_lesion?.scope, 'visit');
    assert.strictEqual(leftToe.history[0].visit_lesion?.largo_cm, 2.5);
    assert.strictEqual(leftToe.history[0].visit_photos.length, 1);
    assert.strictEqual(leftToe.history[0].visit_photos[0].id, pGen.id);

    // FIX #5: Verify photo URL uses /api/visits/photos/:id/file and actually returns PNG bytes!
    assert.strictEqual(evAnat.photos.items.length, 2);
    for (const item of evAnat.photos.items) {
      assert.strictEqual(
        item.url,
        `/api/visits/photos/${item.id}/file`,
        `Expected /api/visits/photos/${item.id}/file, got ${item.url}`
      );
      const fileRes = await fetch(`${baseUrl}${item.url}`, { headers: podHeaders });
      assert.strictEqual(fileRes.status, 200, `GET ${item.url} must return 200`);
      const buf = Buffer.from(await fileRes.arrayBuffer());
      assert.ok(
        buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47,
        `GET ${item.url} must serve valid PNG bytes`
      );
    }
    console.log(
      '[evolution-v162] PASS #3 & #5: Anatomical lesion/visit scoping and /api/visits/photos/:id/file bytes verified.'
    );

    // =========================================================================
    // FIX #4: Chronology-Only Recurrence Detection (Backdated Visits Never Reopen)
    // =========================================================================
    const patChrono = await createPatient('Marco', 'Cronologia Limpia', '6676200404');
    const vAugRes = await fetch(`${baseUrl}/api/patients/${patChrono.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-08-10',
        motivo_consulta: 'Consulta agosto',
        procedimientos: ['Quiropodia completa'],
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 45,
              y: 42,
              type: 'heloma',
              zone: 'Metatarso / Antepié plantar',
              lesion_id: 'heloma-chrono-1',
            },
          ],
          observaciones: '',
        },
      }),
    });
    assert.strictEqual(vAugRes.status, 201);
    const { visit: vAug } = (await vAugRes.json()) as { visit: { id: number } };

    // Resolve the August finding
    const resolveAugRes = await fetch(
      `${baseUrl}/api/patients/${patChrono.id}/evolution/resolutions`,
      {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          finding_key: 'lesion:heloma-chrono-1',
          foot: 'derecho',
          view: 'plantar',
          zone: 'Metatarso / Antepié plantar',
          finding_type: 'heloma',
          status: 'resuelto',
          source_visit_id: vAug.id,
        }),
      }
    );
    assert.strictEqual(resolveAugRes.status, 200);
    // Pin resolved_at back to August 12 so the upcoming September visit is clearly strictly newer
    getDb()
      .prepare(
        `UPDATE podograma_finding_resolutions SET resolved_at = '2026-08-12 10:00:00' WHERE patient_id = ?`
      )
      .run(patChrono.id);

    // Enter a BACKDATED January visit (higher visit.id, earlier fecha) with the same finding
    const vJanBackdatedRes = await fetch(`${baseUrl}/api/patients/${patChrono.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-01-15',
        motivo_consulta: 'Expediente antiguo digitalizado de enero',
        procedimientos: ['Quiropodia completa'],
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 45,
              y: 42,
              type: 'heloma',
              zone: 'Metatarso / Antepié plantar',
              lesion_id: 'heloma-chrono-1',
            },
          ],
          observaciones: '',
        },
      }),
    });
    assert.strictEqual(vJanBackdatedRes.status, 201);

    const evAfterBackdate = await getEvolution(patChrono.id);
    assert.strictEqual(
      evAfterBackdate.foot_map.findings.find((f) => f.lesion_id === 'heloma-chrono-1')?.status,
      'resuelto',
      'Backdated January consultation MUST NEVER reopen an August-resolved finding'
    );

    // Now enter a genuinely NEWER September visit -> MUST reopen as persistente!
    const vSepRes = await fetch(`${baseUrl}/api/patients/${patChrono.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-09-05',
        motivo_consulta: 'Recurrencia en septiembre',
        procedimientos: ['Quiropodia completa'],
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 45,
              y: 42,
              type: 'heloma',
              zone: 'Metatarso / Antepié plantar',
              lesion_id: 'heloma-chrono-1',
            },
          ],
          observaciones: '',
        },
      }),
    });
    assert.strictEqual(vSepRes.status, 201);

    const evAfterSep = await getEvolution(patChrono.id);
    assert.strictEqual(
      evAfterSep.foot_map.findings.find((f) => f.lesion_id === 'heloma-chrono-1')?.status,
      'persistente',
      'Genuinely newer September consultation MUST reopen previously resolved finding'
    );
    console.log(
      '[evolution-v162] PASS #4: Chronology-only recurrence verified (backdated stays resuelto, newer reopens).'
    );

    // =========================================================================
    // FIX #6: Historical Recommendations Confirmation & Explicit Dating in PDF
    // =========================================================================
    const patRec = await createPatient('Sofia', 'Recomendacion Historica', '6676200606');
    const vRec1Res = await fetch(`${baseUrl}/api/patients/${patRec.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-06-01',
        motivo_consulta: 'Primera consulta',
        procedimientos: ['Quiropodia completa'],
        recomendaciones: 'Usar calzado ancho y evitar caminar descalza.',
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(vRec1Res.status, 201);

    const vRec2Res = await fetch(`${baseUrl}/api/patients/${patRec.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-08-01',
        motivo_consulta: 'Control sin nuevas indicaciones',
        procedimientos: ['Quiropodia completa'],
        // Intentionally NO recomendaciones
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(vRec2Res.status, 201);

    const evRec = await getEvolution(patRec.id);
    assert.strictEqual(evRec.latest_recommendations?.is_from_latest_visit, false);
    assert.strictEqual(evRec.latest_recommendations?.date, '2026-06-01');

    // Without confirm_historical_recommendations -> MUST reject with 400!
    const pdfUnconfirmedRes = await fetch(`${baseUrl}/api/patients/${patRec.id}/evolution-pdf`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        include_recommendations: true,
      }),
    });
    assert.strictEqual(
      pdfUnconfirmedRes.status,
      400,
      'Historical recommendations without explicit confirmation must return 400'
    );

    // Excluding recommendations -> succeeds cleanly without confirmation
    const pdfExcludedRes = await fetch(`${baseUrl}/api/patients/${patRec.id}/evolution-pdf`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        include_recommendations: false,
      }),
    });
    assert.strictEqual(pdfExcludedRes.status, 200);

    // Explicitly confirming historical recommendations -> 200 & PDF explicitly dates them
    const pdfConfirmedRes = await fetch(`${baseUrl}/api/patients/${patRec.id}/evolution-pdf`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        include_recommendations: true,
        confirm_historical_recommendations: true,
      }),
    });
    assert.strictEqual(pdfConfirmedRes.status, 200);
    const pdfRecText = extractAllPdfText(Buffer.from(await pdfConfirmedRes.arrayBuffer()));
    assert.ok(
      pdfRecText.includes('01/06/2026'),
      'Evolution PDF must print original consultation date on historical recommendations'
    );
    assert.ok(
      pdfRecText.includes('Indicaciones previas vigentes confirmadas'),
      'Evolution PDF must explicitly label historical recommendations as prior confirmed instructions'
    );
    console.log(
      '[evolution-v162] PASS #6: Historical recommendations explicit confirmation and PDF dating verified.'
    );

    // =========================================================================
    // FIX #7: Independent Protective Sensitivity & IWGDF High-Risk Protection
    // =========================================================================
    const patIwgdf = await createPatient('Carlos', 'IWGDF Riesgo Alto', '6676200707', {
      tiene_diabetes: 1,
    });
    const vHighRiskRes = await fetch(`${baseUrl}/api/patients/${patIwgdf.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-08-15',
        motivo_consulta: 'Valoración vascular pie diabético',
        procedimientos: ['Evaluación de pie diabético'],
        referencia_medica: 'Referencia urgente a Angiología',
        pie_diabetico: {
          pulsos_pedio_tibial: 'ausentes',
          sensibilidad_monofilamento: 'conservada',
          integridad_piel: 'integra',
          riesgo_nivel: 'alto',
        },
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(vHighRiskRes.status, 201);
    const { visit: vHighRisk } = (await vHighRiskRes.json()) as { visit: { id: number } };

    // Same-day risk assessment with intact protective sensitivity (sensibilidad_conservada = 1)
    const raHighRes = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patIwgdf.id,
        visit_id: vHighRisk.id,
        fecha: '2026-08-15',
        monofilamento: { puntos: {} },
        diapason: { puntos: {} },
        aciertos: 20,
        sensibilidad_conservada: true,
      }),
    });
    assert.strictEqual(raHighRes.status, 201);

    const evIwgdf = await getEvolution(patIwgdf.id);
    assert.strictEqual(
      evIwgdf.metrics.riesgo_nivel.latest?.value,
      'alto',
      'Intact protective sensitivity (sensibilidad_conservada=1) MUST NEVER downgrade Alto risk to Bajo!'
    );
    assert.strictEqual(
      evIwgdf.metrics.sensibilidad_protectora.latest?.value,
      'conservada',
      'Sensibilidad protectora must be tracked independently as conservada'
    );

    const iwgdfPdfRes = await fetch(`${baseUrl}/api/patients/${patIwgdf.id}/evolution-pdf`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ include_metrics: true, include_recommendations: false }),
    });
    assert.strictEqual(iwgdfPdfRes.status, 200);
    const iwgdfPdfText = extractAllPdfText(Buffer.from(await iwgdfPdfRes.arrayBuffer()));
    assert.ok(iwgdfPdfText.includes('Alto'), 'PDF must display Alto for high-risk diabetic patient');
    assert.ok(
      iwgdfPdfText.includes('Sensibilidad protectora') && iwgdfPdfText.includes('Conservada'),
      'PDF must display separate Sensibilidad protectora row'
    );

    // Opposite escalation test: Bajo visit risk + altered sensitivity -> escalates to Alto!
    const patEsc = await createPatient('Lucia', 'Escala Riesgo', '6676200708', {
      tiene_diabetes: 1,
    });
    const vLowRes = await fetch(`${baseUrl}/api/patients/${patEsc.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-08-01',
        motivo_consulta: 'Control pie diabético',
        procedimientos: ['Quiropodia completa'],
        pie_diabetico: {
          pulsos_pedio_tibial: 'presentes',
          sensibilidad_monofilamento: 'conservada',
          integridad_piel: 'integra',
          riesgo_nivel: 'bajo',
        },
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(vLowRes.status, 201);
    const raAlteredRes = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patEsc.id,
        fecha: '2026-08-10',
        monofilamento: { puntos: {} },
        diapason: { puntos: {} },
        aciertos: 4,
        sensibilidad_conservada: false,
      }),
    });
    assert.strictEqual(raAlteredRes.status, 201);
    const evEsc = await getEvolution(patEsc.id);
    assert.strictEqual(
      evEsc.metrics.riesgo_nivel.latest?.value,
      'alto',
      'Altered protective sensitivity (sensibilidad_conservada=0) must escalate risk to alto'
    );
    assert.strictEqual(evEsc.metrics.sensibilidad_protectora.latest?.value, 'alterada');
    console.log(
      '[evolution-v162] PASS #7: Independent Sensibilidad protectora & non-downgrading IWGDF riesgo_nivel verified.'
    );

    // =========================================================================
    // FIX #8: Linked Risk Assessments Excluded When Linked Visit Is Draft or Voided
    // =========================================================================
    const patRaFilter = await createPatient('Mateo', 'Filtro Factor Riesgo', '6676200808');

    // Unsigned draft visit + linked risk assessment
    const vDraftRaRes = await fetch(`${baseUrl}/api/patients/${patRaFilter.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: '2026-08-20',
        motivo_consulta: 'Borrador con factor de riesgo',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(vDraftRaRes.status, 201);
    const { visit: vDraftRa } = (await vDraftRaRes.json()) as { visit: { id: number } };
    const raDraftRes = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: patRaFilter.id,
        visit_id: vDraftRa.id,
        fecha: '2026-08-20',
        monofilamento: { puntos: {} },
        diapason: { puntos: {} },
        aciertos: 18,
        sensibilidad_conservada: true,
      }),
    });
    assert.strictEqual(raDraftRes.status, 201);

    // Signed visit + linked risk assessment, then VOID the visit
    const vVoidRaRes = await fetch(`${baseUrl}/api/patients/${patRaFilter.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-08-21',
        motivo_consulta: 'Consulta que sera anulada',
        procedimientos: [],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(vVoidRaRes.status, 201);
    const { visit: vVoidRa } = (await vVoidRaRes.json()) as { visit: { id: number } };
    const raVoidRes = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patRaFilter.id,
        visit_id: vVoidRa.id,
        fecha: '2026-08-21',
        monofilamento: { puntos: {} },
        diapason: { puntos: {} },
        aciertos: 2,
        sensibilidad_conservada: false,
      }),
    });
    assert.strictEqual(raVoidRes.status, 201);
    const voidActionRes = await fetch(`${baseUrl}/api/visits/${vVoidRa.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Error de captura' }),
    });
    assert.strictEqual(voidActionRes.status, 200);

    const evRaFilter = await getEvolution(patRaFilter.id);
    assert.strictEqual(
      evRaFilter.metrics.sensibilidad_protectora.latest,
      null,
      'Risk assessments linked to draft or voided visits MUST be excluded from sensibilidad_protectora'
    );
    assert.strictEqual(
      evRaFilter.metrics.riesgo_nivel.latest,
      null,
      'Risk assessments linked to draft or voided visits MUST be excluded from riesgo_nivel'
    );
    assert.ok(
      evRaFilter.pending_today.some((p) => p.category === 'factor_riesgo'),
      'Draft/voided linked risk assessments MUST NOT suppress the Factor de Riesgo reminder'
    );
    console.log(
      '[evolution-v162] PASS #8: Risk assessments linked to voided/draft visits excluded from metrics and overdue checks.'
    );

    // =========================================================================
    // FIX #9: Persistent Open Medical Referrals Across Visits & Admin Closure
    // =========================================================================
    const patRef = await createPatient('Patricia', 'Referencia Persistente', '6676200909');
    const vRef1Res = await fetch(`${baseUrl}/api/patients/${patRef.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-07-01',
        motivo_consulta: 'Sospecha de insuficiencia arterial',
        procedimientos: ['Evaluación vascular'],
        referencia_medica: 'Derivar a Angiología para Doppler arterial de miembros inferiores',
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(vRef1Res.status, 201);
    const { visit: vRef1 } = (await vRef1Res.json()) as { visit: { id: number } };

    // Visit 2 has NO referencia_medica
    const vRef2Res = await fetch(`${baseUrl}/api/patients/${patRef.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-08-01',
        motivo_consulta: 'Corte preventivo',
        procedimientos: ['Quiropodia completa'],
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(vRef2Res.status, 201);

    const evRefBefore = await getEvolution(patRef.id);
    assert.strictEqual(
      evRefBefore.open_referrals.length,
      1,
      'Visit 1 medical referral must remain open even after Visit 2 has no referral'
    );
    assert.strictEqual(evRefBefore.open_referrals[0].visit_id, vRef1.id);
    assert.strictEqual(evRefBefore.open_referrals[0].status, 'pendiente');
    assert.ok(
      evRefBefore.pending_today.some((p) => p.category === 'referencia'),
      'Open medical referral must remain visible in Pendiente para hoy'
    );

    // Asistente CANNOT close a medical referral -> 403
    const asisRefRes = await fetch(
      `${baseUrl}/api/patients/${patRef.id}/evolution/referrals/${vRef1.id}`,
      {
        method: 'POST',
        headers: asisHeaders,
        body: JSON.stringify({ status: 'atendida', outcome_note: 'Intento asistente' }),
      }
    );
    assert.strictEqual(asisRefRes.status, 403, 'Asistente must be blocked from updating referral follow-up');

    // Cross-patient visitId -> 404
    const crossRefRes = await fetch(
      `${baseUrl}/api/patients/${patRec.id}/evolution/referrals/${vRef1.id}`,
      {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ status: 'atendida' }),
      }
    );
    assert.strictEqual(crossRefRes.status, 404, 'Cross-patient referral update must return 404');

    // Invalid status -> 400
    const badRefStatusRes = await fetch(
      `${baseUrl}/api/patients/${patRef.id}/evolution/referrals/${vRef1.id}`,
      {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({ status: 'resuelto' }),
      }
    );
    assert.strictEqual(badRefStatusRes.status, 400);

    // Podóloga marks referral as atendida with outcome_note -> removed from open_referrals & pending_today
    const closeRefRes = await fetch(
      `${baseUrl}/api/patients/${patRef.id}/evolution/referrals/${vRef1.id}`,
      {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          status: 'atendida',
          outcome_note: 'Angiólogo reporta Doppler arterial permeable sin estenosis crítica',
        }),
      }
    );
    assert.strictEqual(closeRefRes.status, 200);
    const closeRefJson = (await closeRefRes.json()) as { evolution: PatientEvolutionPayload };
    assert.strictEqual(closeRefJson.evolution.open_referrals.length, 0);
    assert.ok(
      !closeRefJson.evolution.pending_today.some((p) => p.category === 'referencia'),
      'Closed referral must leave Pendiente para hoy'
    );
    assert.strictEqual(closeRefJson.evolution.referrals.length, 1);
    assert.strictEqual(closeRefJson.evolution.referrals[0].status, 'atendida');
    assert.ok(
      closeRefJson.evolution.referrals[0].outcome_note?.includes('Doppler arterial permeable')
    );

    const logRow = getDb()
      .prepare(
        `SELECT action, entity_id FROM activity_logs WHERE entity_type = 'clinical_referral_followup' AND action = 'update_referral_followup' ORDER BY id DESC LIMIT 1`
      )
      .get() as { action: string; entity_id: number } | undefined;
    assert.ok(logRow, 'Referral follow-up update must be logged in activity_logs');
    console.log(
      '[evolution-v162] PASS #9: Persistent open medical referrals + Admin-only closure + audit log verified.'
    );

    console.log('[evolution-v162] ALL 9 V1.6.2 AUDIT & CLINICAL-ACCURACY CHECKS PASSED!');
  } finally {
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    resetAuthCache();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Ignore transient Windows temp handle lock
    }
  }
}

runEvolutionV162Verification().catch((err) => {
  console.error('[evolution-v162] FAILED:', err);
  process.exit(1);
});
