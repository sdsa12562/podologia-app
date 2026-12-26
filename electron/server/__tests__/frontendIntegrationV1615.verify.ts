/**
 * v1.6.15 Frontend <-> Backend Integration Alignment Verification Suite
 *
 * Verifies all 6 final integration items before production .exe build:
 * 1. Patient edit: whatsapp_opt_out persisted via dedicated setPatientWhatsAppOptOut endpoint
 *    and saldo_pendiente is read-only when editing existing patients (editable only on create).
 * 2. Agenda Confirmafy sync_conflict: badge, reason, "Revisar y resolver" action, explicit
 *    confirmation checkbox in AppointmentFormModal, and resolve_conflict: true payload.
 * 3. Billing ticket void overflow: client voidTicket accepts unallocated_resolution ('credit' | 'refund')
 *    and unallocated_refund_method, and BillingPage detects hasUnallocatedCreditOverflow & offers both options.
 * 4. Cash register devoluciones visibility (KPI + Efectivo/Tarjeta/Transferencia) and
 *    Patient saldo_a_favor badge in PatientDetailPage & BillingPage.
 * 5. Loyalty disabled & never sent as true on product-only carts + exact integer centavo
 *    validation on mixed payments (zero 0.05 tolerance leftovers).
 * 6. Global 401 session-expired CustomEvent ('podologia:session-expired') handled cleanly in App.tsx
 *    + all PDF downloads unified onto saveDownloadedBlob with accurate toast timing.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function run(): void {
  // 1. PatientForm & PatientDetailPage (whatsapp_opt_out & read-only saldo_pendiente)
  const patientForm = readRepoFile('src/components/PatientForm.tsx');
  assert.ok(
    patientForm.includes('disabled={isEditing || !isAdmin}') &&
      patientForm.includes(
        'En expedientes existentes, los adeudos y abonos se registran desde Cobros → Adeudos para conservar la trazabilidad.'
      ),
    'PatientForm must lock saldo_pendiente in edit mode with clear traceability note'
  );
  const patientDetail = readRepoFile('src/pages/PatientDetailPage.tsx');
  assert.ok(
    patientDetail.includes('apiClient.setPatientWhatsAppOptOut(patient.id, nextOptOut)'),
    'PatientDetailPage handleUpdatePatient must call setPatientWhatsAppOptOut when opt-out changed'
  );

  // 2. Agenda & AppointmentFormModal (sync_conflict & resolve_conflict)
  const typesSrc = readRepoFile('src/types.ts');
  assert.ok(typesSrc.includes('resolve_conflict?: boolean;'), 'AppointmentPayload must declare resolve_conflict');
  assert.ok(typesSrc.includes('saldo_a_favor?: number;'), 'Patient must declare saldo_a_favor');
  assert.ok(
    typesSrc.includes('devoluciones?: PaymentBreakdown & { total: number };'),
    'CashRegisterReport must declare devoluciones'
  );

  const agendaSrc = readRepoFile('src/pages/AgendaPage.tsx');
  assert.ok(
    agendaSrc.includes('appt.sync_conflict === 1') &&
      agendaSrc.includes('Conflicto de Confirmafy — recordatorios pausados') &&
      agendaSrc.includes('appt.sync_conflict_reason') &&
      agendaSrc.includes('Revisar y resolver'),
    'AgendaPage must display sync_conflict badge, reason, and Revisar y resolver button'
  );

  const apptModalSrc = readRepoFile('src/components/AppointmentFormModal.tsx');
  assert.ok(
    apptModalSrc.includes('initialAppointment?.sync_conflict === 1') &&
      apptModalSrc.includes('Confirmo que el paciente asignado es correcto y deseo resolver el conflicto') &&
      apptModalSrc.includes('resolve_conflict: true'),
    'AppointmentFormModal must show conflict confirmation checkbox and send resolve_conflict: true'
  );

  // 3 & 4. Client voidTicket + BillingPage overflow UI + devoluciones + saldo_a_favor
  const clientSrc = readRepoFile('src/api/client.ts');
  assert.ok(
    clientSrc.includes("unallocated_resolution?: 'credit' | 'refund'") &&
      clientSrc.includes('unallocated_refund_method?: SimplePaymentMethod') &&
      clientSrc.includes('unallocated_resolution: options.unallocated_resolution') &&
      clientSrc.includes('unallocated_refund_method: options.unallocated_refund_method'),
    'apiClient.voidTicket must forward unallocated_resolution and unallocated_refund_method'
  );

  const billingSrc = readRepoFile('src/pages/BillingPage.tsx');
  assert.ok(
    billingSrc.includes('errData?.hasUnallocatedCreditOverflow === true') &&
      billingSrc.includes('voidUnallocatedResolution') &&
      billingSrc.includes('como saldo a favor del') &&
      billingSrc.includes('Registrar devolución en caja de') &&
      billingSrc.includes('unallocated_refund_method: voidRefundMethod'),
    'BillingPage must detect hasUnallocatedCreditOverflow and offer credit vs refund resolution with method picker'
  );
  assert.ok(
    billingSrc.includes('Devoluciones / cancelaciones') &&
      billingSrc.includes('Devoluciones: -{formatMxn(cashReport.devoluciones?.efectivo') &&
      billingSrc.includes('Devoluciones: -{formatMxn(cashReport.devoluciones?.tarjeta') &&
      billingSrc.includes('Devoluciones: -{formatMxn(cashReport.devoluciones?.transferencia'),
    'BillingPage Cash Register must display devoluciones KPI and per-method devoluciones'
  );
  assert.ok(
    patientDetail.includes('Saldo a favor: {formatMxn(patient.saldo_a_favor ?? 0)} MXN') &&
      billingSrc.includes('Saldo a favor: {formatMxn(selectedPatient.saldo_a_favor ?? 0)} MXN'),
    'Both PatientDetailPage and BillingPage must show Saldo a favor badge when > 0'
  );

  // 5. Loyalty service-only guard & exact centavos in mixed payment
  const visitModalSrc = readRepoFile('src/components/VisitFormModal.tsx');
  assert.ok(
    billingSrc.includes("const hasServiceInCart = cart.some((l) => l.item_tipo === 'servicio');") &&
      billingSrc.includes('isAdmin && useLoyaltyReward && isSelectedPatientLoyaltyEligible && hasServiceInCart') &&
      billingSrc.includes('La recompensa de lealtad aplica solo al incluir un servicio clínico.'),
    'BillingPage must gate loyalty reward on hasServiceInCart'
  );
  assert.ok(
    visitModalSrc.includes("const hasServiceInCart = cart.some((l) => l.item_tipo === 'servicio');") &&
      visitModalSrc.includes('isAdmin && useLoyaltyReward && isLoyaltyEligible && hasServiceInCart') &&
      visitModalSrc.includes('La recompensa de lealtad aplica solo al incluir un servicio clínico.'),
    'VisitFormModal must gate loyalty reward on hasServiceInCart'
  );
  assert.equal(
    billingSrc.includes('0.05'),
    false,
    'BillingPage must not retain 0.05 tolerance on mixed payment validation'
  );
  assert.equal(
    visitModalSrc.includes('0.05'),
    false,
    'VisitFormModal must not retain 0.05 tolerance on mixed payment validation'
  );
  assert.ok(
    billingSrc.includes('Math.round(sumMix * 100) !== Math.round(montoPagado * 100)') &&
      visitModalSrc.includes('Math.round(sumMix * 100) !== Math.round(montoPagado * 100)'),
    'Both BillingPage and VisitFormModal must enforce exact integer centavo match on mixed payment'
  );

  // 6. Session expired 401 event & unified saveDownloadedBlob PDF downloads
  assert.ok(
    clientSrc.includes("window.dispatchEvent(new CustomEvent('podologia:session-expired'))"),
    'apiClient must dispatch podologia:session-expired when clearing token on 401'
  );
  const appSrc = readRepoFile('src/App.tsx');
  assert.ok(
    appSrc.includes("window.addEventListener('podologia:session-expired', handleSessionExpired)") &&
      appSrc.includes('Tu sesión expiró. Inicia sesión de nuevo.'),
    'App.tsx must listen to podologia:session-expired, reset user & lock screen, and show warning'
  );

  for (const rel of [
    'src/pages/BillingPage.tsx',
    'src/pages/PatientDetailPage.tsx',
    'src/pages/CartaConsentimientoPage.tsx',
    'src/pages/MapaPodalPage.tsx',
    'src/components/VisitFormModal.tsx',
  ]) {
    const src = readRepoFile(rel);
    assert.equal(
      /\ba\.download\s*=/.test(src),
      false,
      `${rel} must not contain raw a.download bypasses — use saveDownloadedBlob instead`
    );
    assert.ok(
      src.includes('saveDownloadedBlob('),
      `${rel} must use saveDownloadedBlob for PDF downloads`
    );
  }

  console.log('✅ v1.6.15 Frontend <-> Backend integration verification passed (all 6 items green)');
}

run();
