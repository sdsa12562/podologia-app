import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startEmbeddedServer } from '../app';
import { resetAuthCache } from '../auth';
import { closeDb, getDb, initDb } from '../db';

async function runPhase1Verification(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podologia-phase1-'));
  console.log(`[verify] Starting Phase 1 verification in ${tempDir}`);

  let serverHandle: Awaited<ReturnType<typeof startEmbeddedServer>> | null = null;

  try {
    // 1. Initialize SQLite DB and verify WAL mode, uploads/, and full schema
    initDb(tempDir);
    assert.ok(fs.existsSync(path.join(tempDir, 'podologia.db')), 'podologia.db must exist');
    assert.ok(fs.existsSync(path.join(tempDir, 'uploads')), 'uploads/ directory must exist');

    const db = getDb();
    const journalMode = db.pragma('journal_mode', { simple: true }) as string;
    assert.strictEqual(journalMode.toLowerCase(), 'wal', 'SQLite must run in WAL mode');

    const foreignKeys = db.pragma('foreign_keys', { simple: true }) as number;
    assert.strictEqual(foreignKeys, 1, 'SQLite foreign_keys pragma must be enabled');

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'virtual') ORDER BY name")
      .all() as { name: string }[];
    const tableNames = new Set(tables.map((t) => t.name));

    const expectedTables = [
      'users',
      'patients',
      'appointments',
      'visits',
      'visit_photos',
      'documents',
      'documents_fts',
      'inventory_items',
      'services_catalog',
      'tickets',
      'ticket_items',
      'debt_payments',
      'expenses',
    ];
    for (const table of expectedTables) {
      assert.ok(tableNames.has(table), `Missing required table: ${table}`);
    }
    console.log('[verify] PASS: Full SQLite schema, WAL mode, FTS5, and uploads/ verified.');

    // 2. Boot embedded Express server on ephemeral port
    serverHandle = await startEmbeddedServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = serverHandle.url;

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.strictEqual(healthRes.status, 200);

    // 3. Verify unauthenticated access is blocked with Spanish error
    const unauthRes = await fetch(`${baseUrl}/api/patients`);
    assert.strictEqual(unauthRes.status, 401);
    const unauthBody = (await unauthRes.json()) as { error: string };
    assert.ok(unauthBody.error.includes('sesión'), '401 message must be in Spanish');

    // 4. Verify default seeded profiles and 2-role authentication
    const profilesRes = await fetch(`${baseUrl}/api/auth/users`);
    assert.strictEqual(profilesRes.status, 200);
    const profilesData = (await profilesRes.json()) as { users: { username: string; role: string }[] };
    assert.strictEqual(profilesData.users.length, 2, 'Two default accounts must be seeded');
    assert.strictEqual(profilesData.users[0].username, 'podologa');
    assert.strictEqual(profilesData.users[1].username, 'asistente');

    // Invalid password check
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'wrong-password' }),
    });
    assert.strictEqual(badLogin.status, 401);

    // Valid podologa login
    const podologaLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'podologa', password: 'podologia123' }),
    });
    assert.strictEqual(podologaLogin.status, 200);
    const { token: podologaToken, user: podologaUser } = (await podologaLogin.json()) as {
      token: string;
      user: { role: string };
    };
    assert.strictEqual(podologaUser.role, 'podologa');

    // Valid asistente login
    const asistenteLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'asistente', password: 'asistente123' }),
    });
    assert.strictEqual(asistenteLogin.status, 200);
    const { token: asistenteToken, user: asistenteUser } = (await asistenteLogin.json()) as {
      token: string;
      user: { role: string };
    };
    assert.strictEqual(asistenteUser.role, 'asistente');
    console.log('[verify] PASS: Seeded 2-role auth (podologa + asistente) verified.');

    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${podologaToken}`,
    };

    // 5. Create 3 patients (diabetic + allergy + responsible family member, out-of-scope, VIP)
    const patientsToCreate = [
      {
        apellidos: 'Zúñiga Pérez',
        nombres: 'Sofía',
        telefono: '55 3000 1122',
        edad: 42,
        sexo: 'Femenino',
        es_recurrente: true,
        frecuencia_dias: 30,
        es_vip: true,
        precio_congelado_vip: 450,
      },
      {
        apellidos: 'García Martínez',
        nombres: 'María Guadalupe',
        telefono: '55 4123 9876',
        edad: 68,
        sexo: 'Femenino',
        tiene_diabetes: true,
        diabetes_detalle: 'Hiperdiabético / Alto riesgo',
        tiene_hipertension: true,
        alergias_medicamentos: 'Penicilina y lidocaína',
        operaciones: 'Rodilla derecha (2020)',
        responsable_nombre: 'Carlos García Martínez',
        responsable_telefono: '55 8899 0011',
        responsable_parentesco: 'Hijo(a)',
        saldo_pendiente: 350,
      },
      {
        apellidos: 'Álvarez Soto',
        nombres: 'Roberto',
        telefono: '55 7766 5544',
        edad: 59,
        sexo: 'Masculino',
        fuera_de_competencia: true,
        alerta_clinica_nota: 'Lesión ulcerada infectada, referir a angiólogo.',
      },
    ];

    const createdIds: number[] = [];
    for (const payload of patientsToCreate) {
      const res = await fetch(`${baseUrl}/api/patients`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      assert.strictEqual(res.status, 201, `Failed creating patient ${payload.apellidos}`);
      const body = (await res.json()) as { patient: { id: number } };
      createdIds.push(body.patient.id);
    }

    // 6. Verify alphabetical order by last name (accent-insensitive: Álvarez, García, Zúñiga)
    const listRes = await fetch(`${baseUrl}/api/patients`, { headers: authHeaders });
    assert.strictEqual(listRes.status, 200);
    const listData = (await listRes.json()) as {
      patients: { apellidos: string; nombres: string }[];
      summary: { total: number; diabetes: number; out_of_scope: number; debt: number };
    };
    assert.deepStrictEqual(
      listData.patients.map((p) => p.apellidos),
      ['Álvarez Soto', 'García Martínez', 'Zúñiga Pérez'],
      'Patients must be sorted alphabetically by apellidos'
    );
    assert.strictEqual(listData.summary.total, 3);
    assert.strictEqual(listData.summary.diabetes, 1);
    assert.strictEqual(listData.summary.out_of_scope, 1);
    assert.strictEqual(listData.summary.debt, 1);

    // 7. Verify instant partial search by last name without accents (<100ms)
    const searchStart = performance.now();
    const searchRes = await fetch(`${baseUrl}/api/patients?q=garc`, { headers: authHeaders });
    const searchDuration = performance.now() - searchStart;
    assert.strictEqual(searchRes.status, 200);
    const searchData = (await searchRes.json()) as {
      patients: {
        id: number;
        apellidos: string;
        tiene_diabetes: number;
        alergias_medicamentos: string;
        responsable_nombre: string;
        saldo_pendiente: number;
      }[];
      elapsedMs: number;
    };
    assert.strictEqual(searchData.patients.length, 1);
    assert.strictEqual(searchData.patients[0].apellidos, 'García Martínez');
    assert.strictEqual(searchData.patients[0].tiene_diabetes, 1);
    assert.strictEqual(searchData.patients[0].alergias_medicamentos, 'Penicilina y lidocaína');
    assert.strictEqual(searchData.patients[0].responsable_nombre, 'Carlos García Martínez');
    assert.strictEqual(searchData.patients[0].saldo_pendiente, 350);
    assert.ok(searchDuration < 100, `Search took ${searchDuration.toFixed(2)}ms (expected <100ms)`);
    console.log(
      `[verify] PASS: Alphabetical sorting & instant partial search ("garc" -> ${searchData.elapsedMs}ms) verified.`
    );

    // 8. Verify role restriction: asistente cannot delete, podologa can delete
    const forbiddenDel = await fetch(`${baseUrl}/api/patients/${createdIds[0]}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${asistenteToken}` },
    });
    assert.strictEqual(forbiddenDel.status, 403);

    const okDel = await fetch(`${baseUrl}/api/patients/${createdIds[0]}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${podologaToken}` },
    });
    assert.strictEqual(okDel.status, 200);
    console.log('[verify] PASS: Role-based delete permissions verified.');

    console.log('[verify] ALL PHASE 1 CHECKS PASSED SUCCESSFULLY.');
  } finally {
    if (serverHandle) {
      await new Promise<void>((resolve) => serverHandle!.server.close(() => resolve()));
    }
    closeDb();
    resetAuthCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

runPhase1Verification().catch((err) => {
  console.error('[verify] FAILED:', err);
  process.exit(1);
});
