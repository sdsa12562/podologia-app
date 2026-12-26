import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { startEmbeddedServer, type StartedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, getDb, getSetting, getUploadsDir, initDb } from '../db';
import { closeMobileBridgeServer, ensureLanBridgeServer } from '../routes/mobileBridge';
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
      // skip non-Flate stream
    }
    offset = endIdx + endStreamToken.length;
  }

  const decoded: string[] = [];
  for (const s of streams) {
    decoded.push(s);
    const mergedHex = s.replace(/>\s*-?\d+(?:\.\d+)?\s*</g, '');
    const hexDecoded = mergedHex.replace(/<([0-9a-fA-F]{2,})>/g, (_m, hex: string) => {
      if (hex.length % 2 !== 0) return '';
      try {
        return Buffer.from(hex, 'hex').toString('latin1');
      } catch {
        return '';
      }
    });
    const joinedTj = hexDecoded
      .replace(/\)\s*-?\d+(?:\.\d+)?\s*\(/g, '')
      .replace(/\\([()\\])/g, '$1');
    decoded.push(joinedTj);
  }
  return decoded.join('\n');
}

function countFilesRecursive(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let count = 0;
  for (const e of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, e.name);
    if (e.isDirectory()) count += countFilesRecursive(full);
    else if (e.isFile()) count += 1;
  }
  return count;
}

async function runClinicalV164Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-clinical-v164-'));
  console.log(`[clinical-v164] Starting Batch 2 (C01-C17) Clinical & Evolution verification in ${tempDir}`);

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
        body: JSON.stringify({ nombres, apellidos, telefono, edad: 54, ...extra }),
      });
      assert.strictEqual(res.status, 201);
      return ((await res.json()) as { patient: { id: number; profile_version?: number } }).patient;
    };

    const getEvolution = async (patientId: number): Promise<PatientEvolutionPayload> => {
      const res = await fetch(`${baseUrl}/api/patients/${patientId}/evolution`, {
        headers: podHeaders,
      });
      assert.strictEqual(res.status, 200);
      return ((await res.json()) as { evolution: PatientEvolutionPayload }).evolution;
    };

    // =========================================================================
    // C01: Partial PUT preserves omitted clinical fields + PATCH /appointment + empty draft sign block
    // =========================================================================
    const patC01 = await createPatient('Alicia', 'Parcial Uno', '6676400101', { tiene_diabetes: 1 });
    const apptC01Res = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patC01.id,
        fecha_hora: '2026-09-10T10:00',
        origen: 'presencial',
        motivo: 'Control diabetes',
      }),
    });
    assert.strictEqual(apptC01Res.status, 201);
    const { appointment: apptC01 } = (await apptC01Res.json()) as { appointment: { id: number } };

    // Asistente creates rich draft linked to apptC01
    const draftC01Res = await fetch(`${baseUrl}/api/patients/${patC01.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        appointment_id: apptC01.id,
        fecha: '2026-09-10',
        motivo_consulta: 'Control pie diabético',
        diagnostico: 'Hiperqueratosis plantar bilateral',
        procedimientos: ['Quiropodia completa'],
        glucosa_capilar: 148,
        referencia_medica: 'Interconsulta endocrinología',
        podograma: { markers: [], observaciones: '' },
      }),
    });
    assert.strictEqual(draftC01Res.status, 201);
    const { visit: draftC01 } = (await draftC01Res.json()) as {
      visit: { id: number; clinical_revision?: number };
    };

    // Partial PUT sending ONLY { appointment_id: null } -> MUST preserve all clinical fields!
    const partialPutRes = await fetch(`${baseUrl}/api/visits/${draftC01.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ appointment_id: null }),
    });
    assert.strictEqual(partialPutRes.status, 200);
    const { visit: afterPartial } = (await partialPutRes.json()) as {
      visit: {
        appointment_id: number | null;
        diagnostico: string | null;
        glucosa_capilar: number | null;
        referencia_medica: string | null;
        procedimientos: string[];
        clinical_revision: number;
      };
    };
    assert.strictEqual(afterPartial.appointment_id, null);
    assert.strictEqual(afterPartial.diagnostico, 'Hiperqueratosis plantar bilateral');
    assert.strictEqual(afterPartial.glucosa_capilar, 148);
    assert.strictEqual(afterPartial.referencia_medica, 'Interconsulta endocrinología');
    assert.deepStrictEqual(afterPartial.procedimientos, ['Quiropodia completa']);
    assert.ok(afterPartial.clinical_revision >= 2, 'C02: PUT must increment clinical_revision');

    // Dedicated PATCH /api/visits/:visitId/appointment relinks appointment without touching clinical fields
    const patchApptRes = await fetch(`${baseUrl}/api/visits/${draftC01.id}/appointment`, {
      method: 'PATCH',
      headers: podHeaders,
      body: JSON.stringify({ appointment_id: apptC01.id }),
    });
    assert.strictEqual(patchApptRes.status, 200);
    const { visit: afterPatch } = (await patchApptRes.json()) as {
      visit: { appointment_id: number | null; diagnostico: string | null };
    };
    assert.strictEqual(afterPatch.appointment_id, apptC01.id);
    assert.strictEqual(afterPatch.diagnostico, 'Hiperqueratosis plantar bilateral');

    // Completely empty draft CANNOT be signed -> 400!
    const emptyDraftId = Number(
      getDb()
        .prepare(
          `INSERT INTO visits (patient_id, fecha, estado_clinico, procedimientos_json, podograma_json)
           VALUES (?, '2026-09-10', 'borrador', '[]', '{"markers":[],"observaciones":""}')`
        )
        .run(patC01.id).lastInsertRowid
    );
    const signEmptyRes = await fetch(`${baseUrl}/api/visits/${emptyDraftId}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ expected_revision: 1 }),
    });
    assert.strictEqual(signEmptyRes.status, 400, 'C01: Empty draft must not be signable (400)');
    console.log('[clinical-v164] PASS C01: Partial PUT preserves omitted fields, PATCH /appointment works, empty draft rejected on /sign.');

    // =========================================================================
    // C02: /sign enforces expected_revision AND never overwrites/erases stored podograma
    // =========================================================================
    const draftUlcerRes = await fetch(`${baseUrl}/api/patients/${patC01.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        fecha: '2026-09-12',
        motivo_consulta: 'Úlcera plantar isquémica',
        pie_diabetico: {
          pulsos_pedio_tibial: 'ausentes',
          integridad_piel: 'integra',
        },
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 44,
              y: 55,
              type: 'ulcera',
              zone: 'Metatarso / Antepié plantar',
              lesion_id: 'c02-ulcer-1',
            },
          ],
          observaciones: 'Úlcera activa',
        },
      }),
    });
    assert.strictEqual(draftUlcerRes.status, 201);
    const { visit: draftUlcer } = (await draftUlcerRes.json()) as {
      visit: { id: number; clinical_revision: number };
    };

    // Attempt to sign passing blank podograma to bypass ischemic-ulcer guard -> MUST return 409!
    const signEraseAttempt = await fetch(`${baseUrl}/api/visits/${draftUlcer.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        podograma: { markers: [], observaciones: '' },
        expected_revision: draftUlcer.clinical_revision,
      }),
    });
    assert.strictEqual(
      signEraseAttempt.status,
      409,
      'C02: /sign attempting to overwrite/erase stored podograma must return 409'
    );

    // Bump draft revision via PUT, then attempt /sign with STALE expected_revision -> MUST return 409!
    const putBumpRes = await fetch(`${baseUrl}/api/visits/${draftUlcer.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({ notas_evolucion: 'Revisión previa a firma' }),
    });
    assert.strictEqual(putBumpRes.status, 200);
    const { visit: bumpedDraft } = (await putBumpRes.json()) as {
      visit: { clinical_revision: number; podograma: { markers: unknown[] } };
    };
    assert.strictEqual(bumpedDraft.podograma.markers.length, 1, 'C02: Stored ulcer must still exist');

    const signStaleRevRes = await fetch(`${baseUrl}/api/visits/${draftUlcer.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        expected_revision: draftUlcer.clinical_revision, // stale!
        referencia_medica: 'Angiología urgente',
      }),
    });
    assert.strictEqual(signStaleRevRes.status, 409, 'C02: Stale expected_revision must return 409');

    // Without disposition/referral -> still blocked (400) because stored ulcer was preserved!
    const signMissingDispRes = await fetch(`${baseUrl}/api/visits/${draftUlcer.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ expected_revision: bumpedDraft.clinical_revision }),
    });
    assert.strictEqual(signMissingDispRes.status, 400, 'C02: Ischemic-ulcer guard must still enforce disposition');

    // With current expected_revision + additive referencia_medica -> 200!
    const signOkRes = await fetch(`${baseUrl}/api/visits/${draftUlcer.id}/sign`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        expected_revision: bumpedDraft.clinical_revision,
        referencia_medica: 'Referencia urgente a Angiología',
      }),
    });
    assert.strictEqual(signOkRes.status, 200);
    console.log('[clinical-v164] PASS C02: /sign blocks podograma overwrite (409), enforces expected_revision (409), and preserves ulcer guard.');

    // =========================================================================
    // C03: Stable Persisted & Coordinate-Anchored Legacy Markers (No Slot Shifting)
    // =========================================================================
    const patC03 = await createPatient('Benito', 'Sin Desplazamiento', '6676400303');
    // Insert raw legacy visit (August, x=20) WITHOUT lesion_id directly into SQLite
    getDb()
      .prepare(
        `INSERT INTO visits (patient_id, fecha, motivo_consulta, estado_clinico, procedimientos_json, podograma_json)
         VALUES (?, '2026-08-20', 'Talón izquierdo x=20', 'firmada', '[]', ?)`
      )
      .run(
        patC03.id,
        JSON.stringify({
          markers: [
            {
              id: 'm-aug',
              foot: 'derecho',
              view: 'plantar',
              x: 20,
              y: 82,
              type: 'heloma',
              zone: 'Talón / Calcáneo',
            },
          ],
          observaciones: '',
        })
      );

    const evC03Before = await getEvolution(patC03.id);
    assert.strictEqual(evC03Before.foot_map.findings.length, 1);
    const x20Key = evC03Before.foot_map.findings[0].key;

    // Resolve x=20 marker
    const resX20 = await fetch(`${baseUrl}/api/patients/${patC03.id}/evolution/resolutions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        finding_key: x20Key,
        foot: 'derecho',
        view: 'plantar',
        zone: 'Talón / Calcáneo',
        finding_type: 'heloma',
        status: 'resuelto',
      }),
    });
    assert.strictEqual(resX20.status, 200);

    // Now insert a BACKDATED older January visit with a DIFFERENT legacy marker at x=75 (same zone!)
    getDb()
      .prepare(
        `INSERT INTO visits (patient_id, fecha, motivo_consulta, estado_clinico, procedimientos_json, podograma_json)
         VALUES (?, '2026-01-15', 'Talón histórico x=75', 'firmada', '[]', ?)`
      )
      .run(
        patC03.id,
        JSON.stringify({
          markers: [
            {
              id: 'm-jan',
              foot: 'derecho',
              view: 'plantar',
              x: 75,
              y: 82,
              type: 'heloma',
              zone: 'Talón / Calcáneo',
            },
          ],
          observaciones: '',
        })
      );

    const evC03After = await getEvolution(patC03.id);
    assert.strictEqual(evC03After.foot_map.findings.length, 2);
    const fX20 = evC03After.foot_map.findings.find((f) => Math.abs(f.x - 20) < 2);
    const fX75 = evC03After.foot_map.findings.find((f) => Math.abs(f.x - 75) < 2);
    assert.ok(fX20 && fX75);
    assert.strictEqual(fX20.status, 'resuelto', 'C03: x=20 marker must STAY resuelto after backdated x=75 insert');
    assert.notStrictEqual(fX75.status, 'resuelto', 'C03: Backdated x=75 marker must NOT inherit x=20 resolution');
    console.log('[clinical-v164] PASS C03: Backdated legacy marker at x=75 does not shift or steal x=20 resolution.');

    // =========================================================================
    // C04 & C05: Ambiguous/Unknown Resolution Rejection + Strict source_visit_id Validation
    // =========================================================================
    const patC04 = await createPatient('Clara', 'Dos Ulceras', '6676400404');
    const vC04Res = await fetch(`${baseUrl}/api/patients/${patC04.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-09-01',
        motivo_consulta: 'Dos úlceras talón',
        referencia_medica: 'Clínica de heridas',
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 30,
              y: 84,
              type: 'ulcera',
              zone: 'Talón / Calcáneo',
              lesion_id: 'c04-ulc-1',
            },
            {
              foot: 'derecho',
              view: 'plantar',
              x: 68,
              y: 84,
              type: 'ulcera',
              zone: 'Talón / Calcáneo',
              lesion_id: 'c04-ulc-2',
            },
          ],
          observaciones: '',
        },
      }),
    });
    assert.strictEqual(vC04Res.status, 201);
    const { visit: vC04 } = (await vC04Res.json()) as { visit: { id: number } };

    // C04a: Ambiguous resolution omitting finding_key -> 409 with candidates, neither changes!
    const ambigRes = await fetch(`${baseUrl}/api/patients/${patC04.id}/evolution/resolutions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        foot: 'derecho',
        view: 'plantar',
        zone: 'Talón / Calcáneo',
        finding_type: 'ulcera',
        status: 'resuelto',
      }),
    });
    assert.strictEqual(ambigRes.status, 409, 'C04: Ambiguous resolution without finding_key must return 409');
    const ambigJson = (await ambigRes.json()) as { candidates?: unknown[] };
    assert.strictEqual(ambigJson.candidates?.length, 2);

    // C04b: Unknown finding_key -> 404!
    const unknownKeyRes = await fetch(`${baseUrl}/api/patients/${patC04.id}/evolution/resolutions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        finding_key: 'lesion:does-not-exist',
        foot: 'derecho',
        view: 'plantar',
        zone: 'Talón / Calcáneo',
        finding_type: 'ulcera',
        status: 'resuelto',
      }),
    });
    assert.strictEqual(unknownKeyRes.status, 404, 'C04: Unknown finding_key must return 404');

    // C04c: Conflicting foot/type for existing finding_key -> 400!
    const conflictKeyRes = await fetch(`${baseUrl}/api/patients/${patC04.id}/evolution/resolutions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        finding_key: 'lesion:c04-ulc-1',
        foot: 'izquierdo', // conflicts with derecho!
        view: 'plantar',
        zone: 'Talón / Calcáneo',
        finding_type: 'ulcera',
        status: 'resuelto',
      }),
    });
    assert.strictEqual(conflictKeyRes.status, 400, 'C04: Conflicting anatomical fields for finding_key must return 400');

    // Confirm neither ulcer changed!
    const evC04Check = await getEvolution(patC04.id);
    assert.ok(evC04Check.foot_map.findings.every((f) => f.status !== 'resuelto'));

    // C05: source_visit_id pointing to draft, voided, or unrelated completed visit -> 400!
    const draftC05Res = await fetch(`${baseUrl}/api/patients/${patC04.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ fecha: '2026-09-02', motivo_consulta: 'Borrador C05' }),
    });
    const { visit: draftC05 } = (await draftC05Res.json()) as { visit: { id: number } };

    const voidC05Create = await fetch(`${baseUrl}/api/patients/${patC04.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: '2026-09-03', motivo_consulta: 'Para anular C05' }),
    });
    const { visit: voidC05 } = (await voidC05Create.json()) as { visit: { id: number } };
    await fetch(`${baseUrl}/api/visits/${voidC05.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Anulada C05' }),
    });

    const unrelatedC05Create = await fetch(`${baseUrl}/api/patients/${patC04.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-09-04',
        motivo_consulta: 'Consulta sin úlcera',
        podograma: { markers: [], observaciones: '' },
      }),
    });
    const { visit: unrelatedC05 } = (await unrelatedC05Create.json()) as { visit: { id: number } };

    for (const [label, badSourceId] of [
      ['draft', draftC05.id],
      ['voided', voidC05.id],
      ['unrelated', unrelatedC05.id],
    ] as const) {
      const badSrcRes = await fetch(`${baseUrl}/api/patients/${patC04.id}/evolution/resolutions`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          finding_key: 'lesion:c04-ulc-1',
          foot: 'derecho',
          view: 'plantar',
          zone: 'Talón / Calcáneo',
          finding_type: 'ulcera',
          status: 'resuelto',
          source_visit_id: badSourceId,
        }),
      });
      assert.strictEqual(
        badSrcRes.status,
        400,
        `C05: source_visit_id (${label}) must return 400`
      );
    }
    // Valid source_visit_id (vC04.id) succeeds -> 200!
    const validSrcRes = await fetch(`${baseUrl}/api/patients/${patC04.id}/evolution/resolutions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        finding_key: 'lesion:c04-ulc-1',
        foot: 'derecho',
        view: 'plantar',
        zone: 'Talón / Calcáneo',
        finding_type: 'ulcera',
        status: 'resuelto',
        source_visit_id: vC04.id,
      }),
    });
    assert.strictEqual(validSrcRes.status, 200);
    console.log('[clinical-v164] PASS C04 & C05: Ambiguous/unknown finding_key & invalid source_visit_id cleanly rejected.');

    // =========================================================================
    // C06: Version Referral Follow-Ups When Amended Referral Text Changes
    // =========================================================================
    const patC06 = await createPatient('Daniel', 'Referencia Versionada', '6676400606');
    const vC06Res = await fetch(`${baseUrl}/api/patients/${patC06.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-09-01',
        motivo_consulta: 'Valoración vascular',
        referencia_medica: 'Referencia A: Angiología para Doppler',
      }),
    });
    assert.strictEqual(vC06Res.status, 201);
    const { visit: vC06 } = (await vC06Res.json()) as { visit: { id: number } };

    // Close Referral A
    const closeRefA = await fetch(
      `${baseUrl}/api/patients/${patC06.id}/evolution/referrals/${vC06.id}`,
      {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          status: 'atendida',
          outcome_note: 'Doppler arterial normal',
        }),
      }
    );
    assert.strictEqual(closeRefA.status, 200);

    // Amend signed visit to Referral B
    const amendToRefB = await fetch(`${baseUrl}/api/visits/${vC06.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        referencia_medica: 'Referencia B: Traumatología por hallux valgus severo',
        enmienda_motivo: 'Se añade interconsulta traumatológica',
      }),
    });
    assert.strictEqual(amendToRefB.status, 200);

    const evC06 = await getEvolution(patC06.id);
    assert.strictEqual(evC06.open_referrals.length, 1, 'C06: Amended Referral B must reopen as pendiente');
    assert.strictEqual(evC06.open_referrals[0].status, 'pendiente');
    assert.ok(evC06.open_referrals[0].referencia_medica.includes('Referencia B'));
    assert.ok(evC06.pending_today.some((p) => p.category === 'referencia'));
    assert.strictEqual(
      evC06.referrals[0].previous_outcomes?.length,
      1,
      'C06: Closed Referral A outcome must be preserved in previous_outcomes'
    );
    assert.strictEqual(evC06.referrals[0].previous_outcomes?.[0].outcome_note, 'Doppler arterial normal');
    console.log('[clinical-v164] PASS C06: Amended referral text reopens as pendiente while preserving prior closed outcome.');

    // =========================================================================
    // C07: Protect Balance & WhatsApp Consent from Stale Profile Saves + profile_version 409
    // =========================================================================
    const patC07 = await createPatient('Esteban', 'Perfil Seguro', '6676400707');
    const getPatC07 = await fetch(`${baseUrl}/api/patients/${patC07.id}`, { headers: podHeaders });
    const { patient: staleSnapshot } = (await getPatC07.json()) as {
      patient: Record<string, unknown> & { profile_version: number };
    };
    const initialVer = staleSnapshot.profile_version;

    // Post unpaid $100 ticket + WhatsApp opt-out
    const svcsRes = await fetch(`${baseUrl}/api/billing/services`, { headers: podHeaders });
    const { services } = (await svcsRes.json()) as {
      services: Array<{ id: number; nombre: string; precio_base: number }>;
    };
    const unpaidTk = await fetch(`${baseUrl}/api/billing/tickets`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patC07.id,
        fecha: '2026-09-05',
        items: [
          {
            item_tipo: 'servicio',
            reference_id: null,
            descripcion: 'Curación especial',
            cantidad: 1,
            precio_unitario: 100,
          },
        ],
        descuento: 0,
        uso_recompensa_lealtad: false,
        monto_pagado: 0,
        metodo_pago: 'efectivo',
      }),
    });
    assert.strictEqual(unpaidTk.status, 201);
    assert.ok(services.length > 0);

    const optOutRes = await fetch(`${baseUrl}/api/patients/${patC07.id}/whatsapp-opt-out`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ whatsapp_opt_out: true }),
    });
    assert.strictEqual(optOutRes.status, 200);

    // Save stale profile with saldo_pendiente: 0, whatsapp_opt_out: false, ocupacion: 'Docente'
    const putProfile1 = await fetch(`${baseUrl}/api/patients/${patC07.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        apellidos: staleSnapshot.apellidos,
        nombres: staleSnapshot.nombres,
        ocupacion: 'Docente',
        saldo_pendiente: 0,
        whatsapp_opt_out: false,
        expected_version: initialVer,
      }),
    });
    assert.strictEqual(putProfile1.status, 200);
    const { patient: updatedC07 } = (await putProfile1.json()) as {
      patient: {
        ocupacion: string;
        saldo_pendiente: number;
        whatsapp_opt_out: number;
        profile_version: number;
      };
    };
    assert.strictEqual(updatedC07.ocupacion, 'Docente');
    assert.strictEqual(updatedC07.saldo_pendiente, 100, 'C07: Routine profile PUT must NEVER zero billing balance');
    assert.strictEqual(updatedC07.whatsapp_opt_out, 1, 'C07: Routine profile PUT must NEVER clear WhatsApp opt-out');
    assert.strictEqual(updatedC07.profile_version, initialVer + 1);

    // Another PUT with stale expected_version -> MUST return 409!
    const putStaleVer = await fetch(`${baseUrl}/api/patients/${patC07.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        apellidos: staleSnapshot.apellidos,
        nombres: staleSnapshot.nombres,
        ocupacion: 'Ingeniero',
        expected_version: initialVer, // stale!
      }),
    });
    assert.strictEqual(putStaleVer.status, 409, 'C07: Stale expected_version on patient PUT must return 409');
    console.log('[clinical-v164] PASS C07: Balance & WhatsApp opt-out protected from stale profile saves + 409 on version conflict.');

    // =========================================================================
    // C08: Deleting Draft Removes Draft-Linked Risk Assessments (Never Promotes Standalone)
    // =========================================================================
    const patC08 = await createPatient('Fernanda', 'Borrador Riesgo', '6676400808');
    const dC08Res = await fetch(`${baseUrl}/api/patients/${patC08.id}/visits`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({ fecha: '2026-09-05', motivo_consulta: 'Borrador a eliminar' }),
    });
    const { visit: dC08 } = (await dC08Res.json()) as { visit: { id: number } };
    const raC08Res = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: asisHeaders,
      body: JSON.stringify({
        patient_id: patC08.id,
        visit_id: dC08.id,
        fecha: '2026-09-05',
        sensibilidad_conservada: true,
        observaciones: 'Riesgo de borrador descartado',
      }),
    });
    assert.strictEqual(raC08Res.status, 201);

    // Delete the draft -> linked risk assessment MUST be deleted (not set visit_id = NULL!)
    const delC08Res = await fetch(`${baseUrl}/api/visits/${dC08.id}`, {
      method: 'DELETE',
      headers: podHeaders,
    });
    assert.strictEqual(delC08Res.status, 200);

    const raCountAfterDel = (
      getDb()
        .prepare('SELECT COUNT(*) AS cnt FROM risk_assessments WHERE patient_id = ?')
        .get(patC08.id) as { cnt: number }
    ).cnt;
    assert.strictEqual(raCountAfterDel, 0, 'C08: Deleting a draft must remove its linked risk_assessments');
    const evC08 = await getEvolution(patC08.id);
    assert.ok(
      evC08.pending_today.some((p) => p.category === 'factor_riesgo'),
      'C08: Factor de Riesgo overdue reminder must remain visible after draft deletion'
    );
    console.log('[clinical-v164] PASS C08: Draft deletion removes draft-linked risk assessments instead of promoting them.');

    // =========================================================================
    // C09: Voided Visit's Same-Day Risk Assessment Excluded from full-chart-pdf & complete-pdf
    // =========================================================================
    const patC09 = await createPatient('Gabriel', 'Filtro PDF Riesgo', '6676400909');
    const vVoidC09Res = await fetch(`${baseUrl}/api/patients/${patC09.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: '2026-09-06', motivo_consulta: 'Consulta que se anula' }),
    });
    const { visit: vVoidC09 } = (await vVoidC09Res.json()) as { visit: { id: number } };

    const VOIDED_RA_SENTINEL = 'SENTINEL_RIESGO_ANULADO_994411';
    const raVoidC09Res = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patC09.id,
        visit_id: vVoidC09.id,
        fecha: '2026-09-06',
        sensibilidad_conservada: false,
        observaciones: VOIDED_RA_SENTINEL,
      }),
    });
    assert.strictEqual(raVoidC09Res.status, 201);

    await fetch(`${baseUrl}/api/visits/${vVoidC09.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Registro duplicado' }),
    });

    // Second valid completed visit on the EXACT SAME DAY (no risk assessment of its own)
    const vValidC09Res = await fetch(`${baseUrl}/api/patients/${patC09.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: '2026-09-06', motivo_consulta: 'Consulta válida mismo día' }),
    });
    const { visit: vValidC09 } = (await vValidC09Res.json()) as { visit: { id: number } };

    const fullChartPdfRes = await fetch(`${baseUrl}/api/patients/${patC09.id}/full-chart-pdf`, {
      headers: podHeaders,
    });
    assert.strictEqual(fullChartPdfRes.status, 200);
    const fullChartText = extractAllPdfText(Buffer.from(await fullChartPdfRes.arrayBuffer()));
    assert.ok(
      !fullChartText.includes(VOIDED_RA_SENTINEL),
      'C09: full-chart-pdf MUST exclude risk assessments linked to voided visits'
    );

    const completePdfRes = await fetch(`${baseUrl}/api/visits/${vValidC09.id}/complete-pdf`, {
      headers: podHeaders,
    });
    assert.strictEqual(completePdfRes.status, 200);
    const completeText = extractAllPdfText(Buffer.from(await completePdfRes.arrayBuffer()));
    assert.ok(
      !completeText.includes(VOIDED_RA_SENTINEL),
      'C09: complete-pdf MUST NOT pull another/voided same-day visit risk assessment'
    );
    console.log('[clinical-v164] PASS C09: Voided visit risk assessment excluded from both full-chart-pdf and complete-pdf.');

    // =========================================================================
    // C10: Match Same-Day Risk Escalation Strictly by visit_id (Never Mutate Visit 1)
    // =========================================================================
    const patC10 = await createPatient('Hector', 'Mismo Dia Riesgo', '6676401010', {
      tiene_diabetes: 1,
    });
    const v1C10Res = await fetch(`${baseUrl}/api/patients/${patC10.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-09-07',
        motivo_consulta: 'Visita mañana',
        pie_diabetico: {
          pulsos_pedio_tibial: 'presentes',
          sensibilidad_monofilamento: 'disminuida',
          integridad_piel: 'integra',
          riesgo_nivel: 'moderado',
        },
      }),
    });
    const { visit: v1C10 } = (await v1C10Res.json()) as { visit: { id: number } };

    const v2C10Res = await fetch(`${baseUrl}/api/patients/${patC10.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-09-07',
        motivo_consulta: 'Visita tarde',
        pie_diabetico: {
          pulsos_pedio_tibial: 'presentes',
          sensibilidad_monofilamento: 'conservada',
          integridad_piel: 'integra',
          riesgo_nivel: 'bajo',
        },
      }),
    });
    const { visit: v2C10 } = (await v2C10Res.json()) as { visit: { id: number } };

    // Altered sensitivity linked specifically to Visit 2!
    const raV2C10Res = await fetch(`${baseUrl}/api/risk-assessments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        patient_id: patC10.id,
        visit_id: v2C10.id,
        fecha: '2026-09-07',
        sensibilidad_conservada: false,
      }),
    });
    assert.strictEqual(raV2C10Res.status, 201);

    const evC10 = await getEvolution(patC10.id);
    assert.strictEqual(evC10.metrics.riesgo_nivel.first?.visit_id, v1C10.id);
    assert.strictEqual(
      evC10.metrics.riesgo_nivel.first?.value,
      'moderado',
      'C10: Visit 1 must remain moderado when altered sensitivity belongs to Visit 2'
    );
    assert.strictEqual(evC10.metrics.riesgo_nivel.latest?.visit_id, v2C10.id);
    assert.strictEqual(
      evC10.metrics.riesgo_nivel.latest?.value,
      'alto',
      'C10: Visit 2 must escalate to alto from its linked altered risk assessment'
    );
    console.log('[clinical-v164] PASS C10: Same-day risk escalation matches strictly by visit_id without mutating Visit 1.');

    // =========================================================================
    // C11 & C12: Bare Zone Photo Scoping + Precise Labeled Lesion Dimensions
    // =========================================================================
    const patC11 = await createPatient('Irene', 'Zonas y Profundidad', '6676401111');
    const vC11Res = await fetch(`${baseUrl}/api/patients/${patC11.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        fecha: '2026-09-08',
        motivo_consulta: 'Talones bilaterales',
        lesion_profundidad_cm: 0.04,
        podograma: {
          markers: [
            {
              foot: 'derecho',
              view: 'plantar',
              x: 50,
              y: 85,
              type: 'heloma',
              zone: 'Talón / Calcáneo',
              lesion_id: 'c11-heel-r',
            },
            {
              foot: 'izquierdo',
              view: 'plantar',
              x: 50,
              y: 85,
              type: 'heloma',
              zone: 'Talón / Calcáneo',
              lesion_id: 'c11-heel-l',
            },
          ],
          observaciones: '',
        },
      }),
    });
    const { visit: vC11 } = (await vC11Res.json()) as { visit: { id: number } };

    // Upload bare unqualified zone photo ("Talón / Calcáneo" without foot|view|) -> MUST stay visit-wide!
    const pBareRes = await fetch(`${baseUrl}/api/visits/${vC11.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'antes',
        dataUrl: TINY_PNG_DATA_URL,
        anatomical_zone: 'Talón / Calcáneo',
      }),
    });
    assert.strictEqual(pBareRes.status, 201);
    const { photo: pBare } = (await pBareRes.json()) as { photo: { id: number } };

    // Upload fully qualified right heel photo (foot + view + zone) -> attaches ONLY to right heel!
    const pQualRes = await fetch(`${baseUrl}/api/visits/${vC11.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        momento: 'despues',
        dataUrl: TINY_PNG_DATA_URL,
        foot: 'derecho',
        view: 'plantar',
        anatomical_zone: 'Talón / Calcáneo',
      }),
    });
    assert.strictEqual(pQualRes.status, 201);
    const { photo: pQual } = (await pQualRes.json()) as { photo: { id: number } };

    const evC11 = await getEvolution(patC11.id);
    const heelR = evC11.foot_map.findings.find((f) => f.lesion_id === 'c11-heel-r');
    const heelL = evC11.foot_map.findings.find((f) => f.lesion_id === 'c11-heel-l');
    assert.ok(heelR && heelL);

    // Bare zone photo MUST NOT appear in lesion_photos on either foot (treated as visit_photos!)
    assert.ok(!heelR.history[0].lesion_photos.some((p) => p.id === pBare.id));
    assert.ok(!heelL.history[0].lesion_photos.some((p) => p.id === pBare.id));
    assert.ok(heelR.history[0].visit_photos.some((p) => p.id === pBare.id && p.scope === 'visit'));

    // Qualified right-heel photo attaches ONLY to right heel lesion_photos!
    assert.ok(heelR.history[0].lesion_photos.some((p) => p.id === pQual.id && p.scope === 'lesion'));
    assert.strictEqual(heelL.history[0].lesion_photos.length, 0);

    // C12: Depth-only 0.04 formats as "Profundidad 0.04 cm" in API AND Evolution PDF!
    assert.strictEqual(
      evC11.metrics.lesion.latest?.value.formatted,
      'Profundidad 0.04 cm',
      'C12: Depth-only 0.04 must format as "Profundidad 0.04 cm"'
    );
    const pdfC12Res = await fetch(`${baseUrl}/api/patients/${patC11.id}/evolution-pdf`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ include_metrics: true, include_recommendations: false }),
    });
    assert.strictEqual(pdfC12Res.status, 200);
    const pdfC12Text = extractAllPdfText(Buffer.from(await pdfC12Res.arrayBuffer()));
    assert.ok(
      pdfC12Text.includes('Profundidad 0.04 cm'),
      'C12: Evolution PDF must print "Profundidad 0.04 cm"'
    );
    console.log('[clinical-v164] PASS C11 & C12: Bare zone photos stay visit-wide, qualified match 1 foot only, and 0.04 depth formats cleanly.');

    // =========================================================================
    // C13 & C16: Reject Photo Uploads on Voided Visits (Desktop & Bridge) + Binary Image Validation
    // =========================================================================
    const patC13 = await createPatient('Javier', 'Foto Anulada Corrupta', '6676401313');
    const vC13VoidRes = await fetch(`${baseUrl}/api/patients/${patC13.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: '2026-09-09', motivo_consulta: 'Visita a anular' }),
    });
    const { visit: vC13Void } = (await vC13VoidRes.json()) as { visit: { id: number } };
    await fetch(`${baseUrl}/api/visits/${vC13Void.id}/void`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ motivo: 'Anulación de prueba' }),
    });

    const vC13ActiveRes = await fetch(`${baseUrl}/api/patients/${patC13.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: '2026-09-09', motivo_consulta: 'Visita activa' }),
    });
    const { visit: vC13Active } = (await vC13ActiveRes.json()) as { visit: { id: number } };

    const filesBeforeC13 = countFilesRecursive(getUploadsDir());
    const photoRowsBeforeC13 = (
      getDb().prepare('SELECT COUNT(*) AS cnt FROM visit_photos WHERE patient_id = ?').get(patC13.id) as {
        cnt: number;
      }
    ).cnt;

    // C13a: Desktop upload to voided visit -> 409!
    const deskVoidPhoto = await fetch(`${baseUrl}/api/visits/${vC13Void.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ momento: 'antes', dataUrl: TINY_PNG_DATA_URL }),
    });
    assert.strictEqual(deskVoidPhoto.status, 409, 'C13: Desktop photo upload to voided visit must return 409');

    // C13b: Mobile bridge upload to voided visit -> 409!
    const bridgePort = await ensureLanBridgeServer();
    const sessInitRes = await fetch(`${baseUrl}/api/mobile-bridge/sessions`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ target: 'visit', visitId: vC13Active.id, momento: 'antes' }),
    });
    assert.strictEqual(sessInitRes.status, 201);
    const pairToken = getSetting('mobile_bridge_token', '');
    assert.ok(pairToken.length >= 16);

    const bridgeVoidPhoto = await fetch(`http://127.0.0.1:${bridgePort}/mobile/api/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mobile-Pair': pairToken },
      body: JSON.stringify({
        mode: 'visit',
        visitId: vC13Void.id,
        momento: 'antes',
        dataUrl: TINY_PNG_DATA_URL,
      }),
    });
    assert.strictEqual(bridgeVoidPhoto.status, 409, 'C13: Bridge photo upload to voided visit must return 409');

    // C16: 75 zero bytes labeled PNG -> 400 on desktop AND bridge, zero files or DB rows written!
    const zeroPngDataUrl = `data:image/png;base64,${Buffer.alloc(75).toString('base64')}`;
    const deskZeroRes = await fetch(`${baseUrl}/api/visits/${vC13Active.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ momento: 'antes', dataUrl: zeroPngDataUrl }),
    });
    assert.strictEqual(deskZeroRes.status, 400, 'C16: 75 zero bytes labeled PNG must return 400 on desktop');

    const bridgeZeroRes = await fetch(`http://127.0.0.1:${bridgePort}/mobile/api/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mobile-Pair': pairToken },
      body: JSON.stringify({
        mode: 'visit',
        visitId: vC13Active.id,
        momento: 'antes',
        dataUrl: zeroPngDataUrl,
      }),
    });
    assert.strictEqual(bridgeZeroRes.status, 400, 'C16: 75 zero bytes labeled PNG must return 400 on mobile bridge');

    assert.strictEqual(
      countFilesRecursive(getUploadsDir()),
      filesBeforeC13,
      'C13 & C16: Zero files may be written on rejected uploads'
    );
    const photoRowsAfterC13 = (
      getDb().prepare('SELECT COUNT(*) AS cnt FROM visit_photos WHERE patient_id = ?').get(patC13.id) as {
        cnt: number;
      }
    ).cnt;
    assert.strictEqual(
      photoRowsAfterC13,
      photoRowsBeforeC13,
      'C13 & C16: Zero DB rows may be inserted on rejected uploads'
    );
    console.log('[clinical-v164] PASS C13 & C16: Voided visit uploads (409) & zero-byte corrupt PNGs (400) blocked on desktop and bridge.');

    // =========================================================================
    // C14: Reconcile Appointment Attendance When Amending appointment_id
    // =========================================================================
    const patC14 = await createPatient('Karla', 'Reconcilia Citas', '6676401414');
    const a1Res = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ patient_id: patC14.id, fecha_hora: '2026-09-10T09:00', origen: 'presencial' }),
    });
    const { appointment: appt1 } = (await a1Res.json()) as { appointment: { id: number } };
    const a2Res = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ patient_id: patC14.id, fecha_hora: '2026-09-10T11:00', origen: 'presencial' }),
    });
    const { appointment: appt2 } = (await a2Res.json()) as { appointment: { id: number } };

    // Create signed visit linked to appt1 -> appt1 becomes 'asistio'
    const vC14Res = await fetch(`${baseUrl}/api/patients/${patC14.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        appointment_id: appt1.id,
        fecha: '2026-09-10',
        motivo_consulta: 'Consulta con cita 1',
      }),
    });
    assert.strictEqual(vC14Res.status, 201);
    const { visit: vC14 } = (await vC14Res.json()) as { visit: { id: number } };

    assert.strictEqual(
      (getDb().prepare('SELECT estado FROM appointments WHERE id = ?').get(appt1.id) as { estado: string }).estado,
      'asistio'
    );

    // Amend signed visit from appt1 -> appt2
    const amendApptRes = await fetch(`${baseUrl}/api/visits/${vC14.id}`, {
      method: 'PUT',
      headers: podHeaders,
      body: JSON.stringify({
        appointment_id: appt2.id,
        enmienda_motivo: 'Se vinculó por error la cita de las 9:00 en lugar de las 11:00',
      }),
    });
    assert.strictEqual(amendApptRes.status, 200);

    assert.strictEqual(
      (getDb().prepare('SELECT estado FROM appointments WHERE id = ?').get(appt1.id) as { estado: string }).estado,
      'programada',
      'C14: Old appointment must revert to programada'
    );
    assert.strictEqual(
      (getDb().prepare('SELECT estado FROM appointments WHERE id = ?').get(appt2.id) as { estado: string }).estado,
      'asistio',
      'C14: New appointment must be marked asistio'
    );
    console.log('[clinical-v164] PASS C14: Amending visit appointment_id reverts old appt to programada and marks new appt asistio.');

    // =========================================================================
    // C15: Strict Calendar & Future-Date Validation for fecha_nacimiento
    // =========================================================================
    for (const badDob of ['2026-02-31', '2025-02-29', '2030-01-01', '1850-01-01']) {
      const badDobRes = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: podHeaders,
        body: JSON.stringify({
          nombres: 'Prueba',
          apellidos: 'Fecha Mala',
          fecha_nacimiento: badDob,
          edad: 45, // MUST NOT fall back to manual edad!
        }),
      });
      assert.strictEqual(badDobRes.status, 400, `C15: Invalid/future DOB "${badDob}" must return 400`);
    }

    const leapOkRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        nombres: 'Bisiesto',
        apellidos: 'Valido',
        fecha_nacimiento: '2024-02-29',
      }),
    });
    assert.strictEqual(leapOkRes.status, 201, 'C15: Valid leap date 2024-02-29 must succeed (201)');
    console.log('[clinical-v164] PASS C15: Strict Gregorian calendar & future-date DOB validation verified.');

    // =========================================================================
    // C17: Preflight Selected Photos Before Evolution PDF Export
    // =========================================================================
    const patC17 = await createPatient('Laura', 'Preflight Fotos', '6676401717');
    const vC17Res = await fetch(`${baseUrl}/api/patients/${patC17.id}/visits`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ fecha: '2026-09-10', motivo_consulta: 'Control fotográfico' }),
    });
    const { visit: vC17 } = (await vC17Res.json()) as { visit: { id: number } };

    const pMissingRes = await fetch(`${baseUrl}/api/visits/${vC17.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ momento: 'antes', dataUrl: TINY_PNG_DATA_URL }),
    });
    const { photo: pMissing } = (await pMissingRes.json()) as { photo: { id: number; file_path: string } };

    const pCorruptRes = await fetch(`${baseUrl}/api/visits/${vC17.id}/photos`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({ momento: 'despues', dataUrl: TINY_PNG_DATA_URL }),
    });
    const { photo: pCorrupt } = (await pCorruptRes.json()) as { photo: { id: number; file_path: string } };

    // Delete pMissing on disk & corrupt pCorrupt on disk
    fs.unlinkSync(path.join(getUploadsDir(), pMissing.file_path));
    fs.writeFileSync(path.join(getUploadsDir(), pCorrupt.file_path), Buffer.alloc(40));

    // Without allow_missing_photos -> MUST return 409 with both missing_photo_ids!
    const preflightFailRes = await fetch(`${baseUrl}/api/patients/${patC17.id}/evolution-pdf`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        photo_ids: [pMissing.id, pCorrupt.id],
        include_recommendations: false,
      }),
    });
    assert.strictEqual(preflightFailRes.status, 409, 'C17: Missing/corrupt selected photos must return 409');
    const preflightJson = (await preflightFailRes.json()) as { missing_photo_ids?: number[] };
    assert.deepStrictEqual(
      preflightJson.missing_photo_ids?.sort((a, b) => a - b),
      [pMissing.id, pCorrupt.id].sort((a, b) => a - b),
      'C17: 409 payload must list exact missing/corrupt photo IDs'
    );

    // With explicit allow_missing_photos: true -> succeeds (200) and generates valid PDF!
    const preflightOverrideRes = await fetch(`${baseUrl}/api/patients/${patC17.id}/evolution-pdf`, {
      method: 'POST',
      headers: podHeaders,
      body: JSON.stringify({
        photo_ids: [pMissing.id, pCorrupt.id],
        include_recommendations: false,
        allow_missing_photos: true,
      }),
    });
    assert.strictEqual(preflightOverrideRes.status, 200);
    const overrideBuf = Buffer.from(await preflightOverrideRes.arrayBuffer());
    assert.strictEqual(overrideBuf.subarray(0, 5).toString('ascii'), '%PDF-');
    console.log('[clinical-v164] PASS C17: Evolution PDF photo preflight returns 409 with missing_photo_ids unless explicitly confirmed.');

    console.log('[clinical-v164] ALL 17 BATCH-2 CLINICAL & EVOLUTION CHECKS (C01-C17) PASSED!');
  } finally {
    closeMobileBridgeServer();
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

runClinicalV164Verification().catch((err) => {
  console.error('[clinical-v164] FAILED:', err);
  process.exit(1);
});
