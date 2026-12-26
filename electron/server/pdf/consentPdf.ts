import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { getSetting } from '../db';
import type { PatientRecord } from '../types';
import { drawCircularClinicLogo, drawUnifiedFooter, PDF_BRAND } from './pdfTheme';

export const CONSENT_PROCEDURES_LIST = [
  'QUIROPODIA',
  'ONICOTOMIA',
  'AVULSION O ABLANDACION QUIMICA',
  'ABORDAJE QUIRURGICO',
  'DESPICULACION O ESPICULOTOMIA',
  'DEBRIDACION',
  'ORTESIOLOGIA Y ANALISIS BIOMECANICO',
  'PEDIGRAFIA',
  'ORTONIXIA',
  'OTRO (S)',
] as const;

export interface ConsentPdfInput {
  outputPath: string;
  folio: string;
  fechaDocumento: string;
  fechaInicio?: string | null;
  fechaFin?: string | null;
  patient: PatientRecord;
  enfermedad?: string | null;
  procedimientosSeleccionados?: string[];
  otroProcedimientoDetalle?: string | null;
  masajeDetalle?: string | null;
  procedimiento: string;
  riesgosExplicados: string;
  autorizaFotos: boolean;
  autorizaPublicidad?: boolean;
  firmanteTipo: 'paciente' | 'responsable';
  firmanteNombre: string;
  firmanteParentesco?: string | null;
  profesionalNombre: string;
  referencias?: string | null;
  notasAdicionales?: string | null;
  signaturePngBuffer: Buffer;
  professionalSignaturePngBuffer?: Buffer | null;
}

/**
 * Replaces characters outside Latin-1/WinAnsi so built-in Helvetica renders cleanly
 * while preserving all Spanish accents (á, é, í, ó, ú, ñ, ü, ¿, ¡).
 */
function sanitizePdfText(value: string): string {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/\u2713|\u2714/g, 'X')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

function parseIsoParts(isoDate: string): { day: string; month: string; year: string } {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    const [y, m, d] = isoDate.split('-').map(Number);
    const months = [
      'enero',
      'febrero',
      'marzo',
      'abril',
      'mayo',
      'junio',
      'julio',
      'agosto',
      'septiembre',
      'octubre',
      'noviembre',
      'diciembre',
    ];
    return {
      day: String(d).padStart(2, '0'),
      month: months[(m - 1) % 12] ?? String(m),
      year: String(y),
    };
  }
  const now = new Date();
  return {
    day: String(now.getDate()).padStart(2, '0'),
    month: String(now.getMonth() + 1),
    year: String(now.getFullYear()),
  };
}

/**
 * Generates the official digitized "Carta de consentimiento Informado" PDF
 * matching the Cuidando Tus Pies (Hidalgo del Parral, Chihuahua) clinical format,
 * complete with clinic sidebar details, all verbatim clauses, procedure checkboxes,
 * medical alerts summary, and dual digital signatures (Patient + Podólogo).
 */
export function generateConsentPdf(input: ConsentPdfInput): Promise<{ searchableText: string }> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });

    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 32, bottom: 32, left: 32, right: 32 },
      info: {
        Title: sanitizePdfText(
          `Carta de Consentimiento Informado - ${input.patient.apellidos}, ${input.patient.nombres}`
        ),
        Author: sanitizePdfText(input.profesionalNombre),
        Subject: sanitizePdfText(input.procedimiento),
        Creator: 'Cuidando Tus Pies - Podologia Clinica',
      },
    });

    const stream = fs.createWriteStream(input.outputPath);
    doc.pipe(stream);

    const pageW = doc.page.width;
    const pageH = doc.page.height;

    // Top unified clinic emerald + teal accent bar
    doc.rect(0, 0, pageW, 18).fill(PDF_BRAND.primary);
    doc.rect(pageW - 180, 0, 180, 18).fill(PDF_BRAND.teal);

    // Crisp circular framed Cuidando Tus Pies logo
    const drewLogo = drawCircularClinicLogo(doc, 90, 114, 56, PDF_BRAND.teal, 2.5);
    if (!drewLogo) {
      doc.save();
      doc.circle(90, 114, 56).fill(PDF_BRAND.primary);
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(11).text('CUIDANDO', 34, 96, { width: 112, align: 'center' });
      doc.fillColor('#a7f3d0').font('Helvetica-Bold').fontSize(12).text('TUS PIES', 34, 118, { width: 112, align: 'center' });
      doc.restore();
    }

    // Left contact sidebar (x: 24..168)
    const sideX = 24;
    const sideW = 136;
    doc.y = 228;
    const clinicAddress = getSetting(
      'clinic_address',
      'Independencia y Constitución local 13, Plaza Aztlán'
    ).trim();
    const clinicPhone = getSetting('clinic_phone', '6272797509').trim();
    const clinicEmailRaw = getSetting('clinic_email', '').trim();
    const clinicWebRaw = getSetting('clinic_web', '@cuidandotuspies').trim();
    const clinicCedula = getSetting('clinic_cedula', '').trim();

    const formatHandleOrUrl = (val: string): string => {
      if (!val) return '';
      if (val.includes('@') || val.includes('.') || val.includes('/')) return val;
      return `@${val}`;
    };

    const contactRows = [
      ...(clinicAddress ? [{ label: 'UBICACIÓN', value: clinicAddress }] : []),
      ...(clinicPhone ? [{ label: 'TELÉFONO', value: clinicPhone }] : []),
      ...(clinicEmailRaw
        ? [
            {
              label: clinicEmailRaw.includes('@') ? 'CORREO' : 'CONTACTO',
              value: formatHandleOrUrl(clinicEmailRaw),
            },
          ]
        : []),
      ...(clinicWebRaw ? [{ label: 'REDES / WEB', value: formatHandleOrUrl(clinicWebRaw) }] : []),
      ...(clinicCedula ? [{ label: 'CÉDULA PROF.', value: clinicCedula }] : []),
    ];

    for (const row of contactRows) {
      doc.fillColor('#1e4e79').font('Helvetica-Bold').fontSize(7.2).text(sanitizePdfText(row.label), sideX, doc.y, {
        width: sideW,
      });
      doc
        .fillColor('#334155')
        .font('Helvetica')
        .fontSize(8.2)
        .text(sanitizePdfText(row.value), sideX, doc.y + 1, { width: sideW });
      doc.moveDown(0.7);
    }

    // Clinical alerts summary box in left sidebar
    const alerts: string[] = [];
    if (input.patient.tiene_diabetes === 1) {
      alerts.push(
        `Diabetes${input.patient.diabetes_detalle ? `: ${input.patient.diabetes_detalle}` : ''}`
      );
    }
    if (input.patient.tiene_hipertension === 1) {
      alerts.push(
        `Hipertensión${input.patient.hipertension_detalle ? `: ${input.patient.hipertension_detalle}` : ''}`
      );
    }
    if (input.patient.tiene_leucemia === 1) {
      alerts.push(
        `Leucemia${input.patient.leucemia_detalle ? `: ${input.patient.leucemia_detalle}` : ''}`
      );
    }
    if (input.patient.toma_anticoagulantes === 1) {
      alerts.push(
        `Anticoagulantes${
          input.patient.anticoagulantes_detalle ? `: ${input.patient.anticoagulantes_detalle}` : ''
        }`
      );
    }
    if (input.patient.alergias_medicamentos) {
      alerts.push(`Alergias: ${input.patient.alergias_medicamentos}`);
    }
    if (input.patient.fuera_de_competencia === 1) {
      alerts.push('Fuera de competencia');
    }

    const alertSummaryText =
      alerts.length > 0 ? alerts.join('\n') : 'Sin alertas críticas declaradas.';
    const alertBoxY = Math.max(doc.y + 6, 415);
    const alertTextH = doc.heightOfString(sanitizePdfText(alertSummaryText), { width: sideW - 12 });
    const hasCritical = alerts.length > 0;
    doc
      .roundedRect(sideX, alertBoxY, sideW, alertTextH + 22, 5)
      .fillAndStroke(hasCritical ? '#fef2f2' : '#f8fafc', hasCritical ? '#dc2626' : '#cbd5e1');
    doc
      .fillColor(hasCritical ? '#991b1b' : '#475569')
      .font('Helvetica-Bold')
      .fontSize(7.2)
      .text(sanitizePdfText('ALERTAS EXPEDIENTE'), sideX + 6, alertBoxY + 5, { width: sideW - 12 });
    doc
      .fillColor(hasCritical ? '#7f1d1d' : '#475569')
      .font('Helvetica')
      .fontSize(7.5)
      .text(sanitizePdfText(alertSummaryText), sideX + 6, alertBoxY + 15, { width: sideW - 12 });

    // Folio in sidebar bottom
    doc
      .fillColor('#64748b')
      .font('Helvetica')
      .fontSize(7.2)
      .text(
        sanitizePdfText(`Folio: ${input.folio}\nExpediente #${input.patient.id}`),
        sideX,
        alertBoxY + alertTextH + 30,
        { width: sideW }
      );

    // =========================================================================
    // MAIN RIGHT COLUMN (x: 176..580)
    // =========================================================================
    const mainX = 176;
    const mainW = pageW - mainX - 32;

    // Document Title
    doc
      .fillColor('#1e4e79')
      .font('Helvetica-Bold')
      .fontSize(16.5)
      .text(sanitizePdfText('Carta de consentimiento Informado'), mainX, 46, { width: mainW });
    doc
      .moveTo(mainX, 68)
      .lineTo(mainX + mainW, 68)
      .strokeColor('#1e4e79')
      .lineWidth(1.5)
      .stroke();

    // Location & Date line
    const { day, month, year } = parseIsoParts(input.fechaDocumento);
    doc.y = 80;
    doc
      .fillColor('#1e4e79')
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .text(
        sanitizePdfText(`Hidalgo del Parral Chihuahua a ${day} de ${month} de ${year}.`),
        mainX,
        doc.y,
        { width: mainW }
      );

    if (input.fechaInicio || input.fechaFin) {
      doc
        .fillColor('#334155')
        .font('Helvetica-Bold')
        .fontSize(8)
        .text(
          sanitizePdfText(
            `Vigencia del tratamiento: ${input.fechaInicio || input.fechaDocumento} - ${
              input.fechaFin || 'Finalización del tratamiento'
            }`
          ),
          mainX,
          doc.y + 2,
          { width: mainW }
        );
    }

    doc.moveDown(0.5);

    // Patient & Clinician identification
    const fullName = `${input.patient.nombres} ${input.patient.apellidos}`.trim();
    const signerDisplay =
      input.firmanteTipo === 'responsable'
        ? `${input.firmanteNombre} (Responsable de ${fullName}${
            input.firmanteParentesco ? ` - ${input.firmanteParentesco}` : ''
          })`
        : input.firmanteNombre || fullName;

    doc.fillColor('#0f172a').font('Helvetica').fontSize(8.8);
    doc.text(sanitizePdfText(`Yo (Px): `), mainX, doc.y, { continued: true });
    doc.font('Helvetica-Bold').text(sanitizePdfText(signerDisplay));

    doc.moveDown(0.25);
    doc.font('Helvetica').text(
      sanitizePdfText('He sido informado por mi podólogo (a) tratante, el/la Podólogo (a): '),
      mainX,
      doc.y,
      { continued: true }
    );
    doc.font('Helvetica-Bold').text(sanitizePdfText(input.profesionalNombre));

    doc.moveDown(0.25);
    const diseaseText =
      input.enfermedad && input.enfermedad.trim()
        ? input.enfermedad.trim()
        : 'Padecimiento podológico indicado en expediente clínico';
    doc.font('Helvetica').text(sanitizePdfText('Que padezco una enfermedad llamada: '), mainX, doc.y, {
      continued: true,
    });
    doc.font('Helvetica-Bold').text(sanitizePdfText(diseaseText));

    doc.moveDown(0.25);
    doc
      .font('Helvetica')
      .text(
        sanitizePdfText(
          'y que para mi estudio y tratamiento se requiere me sometan a un procedimiento de:'
        ),
        mainX,
        doc.y,
        { width: mainW }
      );

    // Procedure Checkboxes (exact list from Cuidando Tus Pies PDF)
    doc.moveDown(0.3);
    const selectedSet = new Set(
      (input.procedimientosSeleccionados ?? []).map((p) => p.toUpperCase().trim())
    );

    // Render 2-column compact list so everything fits cleanly on 1 Letter page
    const colW = mainW / 2;
    const procStartY = doc.y;
    let leftY = procStartY;
    let rightY = procStartY;

    CONSENT_PROCEDURES_LIST.forEach((proc, idx) => {
      const isChecked =
        selectedSet.has(proc) ||
        (selectedSet.size === 0 && input.procedimiento.toUpperCase().includes(proc));
      const mark = isChecked ? '( X )' : '(   )';
      const extra =
        proc === 'OTRO (S)' && input.otroProcedimientoDetalle
          ? `: ${input.otroProcedimientoDetalle}`
          : '';
      const line = sanitizePdfText(`- ${proc}${extra}  ${mark}`);
      const isLeft = idx < 5;
      const x = isLeft ? mainX + 4 : mainX + colW + 4;
      const y = isLeft ? leftY : rightY;

      doc
        .font(isChecked ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(7.8)
        .fillColor(isChecked ? '#065f46' : '#334155')
        .text(line, x, y, { width: colW - 8 });

      const usedH = doc.heightOfString(line, { width: colW - 8 }) + 2;
      if (isLeft) leftY += usedH;
      else rightY += usedH;
    });

    doc.y = Math.max(leftY, rightY) + 2;
    const masajeText = input.masajeDetalle?.trim() || '___________________________';
    doc
      .font(input.masajeDetalle?.trim() ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(7.8)
      .fillColor(input.masajeDetalle?.trim() ? '#065f46' : '#334155')
      .text(sanitizePdfText(`- MASAJE: ${masajeText}`), mainX + 4, doc.y, { width: mainW - 8 });

    if (selectedSet.size === 0 && input.procedimiento.trim()) {
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor('#0f172a')
        .text(sanitizePdfText(`Procedimiento especificado: ${input.procedimiento.trim()}`), mainX, doc.y + 2, {
          width: mainW,
        });
    }

    // Risks & Verbatim Clauses
    doc.moveDown(0.45);
    doc.fillColor('#1e293b').font('Helvetica').fontSize(8);
    doc.text(
      sanitizePdfText(
        `Y me fue explicado a mi entera satisfacción que el mencionado procedimiento tiene riesgos, debido a mi estado físico actual y a los signos y síntomas de la patología en cuestión, siendo los más importantes: ${
          input.riesgosExplicados.trim() ||
          'sensibilidad o molestia local temporal, sangrado mínimo en procedimientos ungueales y necesidad de cumplir indicaciones de higiene y curación.'
        }`
      ),
      mainX,
      doc.y,
      { width: mainW, align: 'justify' }
    );

    // Section A: Profound Mandatory Informed Consent & Conditions (always accepted upon signing — NO checkbox)
    doc.moveDown(0.32);
    doc
      .font('Helvetica-Bold')
      .fontSize(7.6)
      .fillColor('#1e4e79')
      .text(
        sanitizePdfText('A. CONOCIMIENTO DE CONDICIONES Y AUTORIZACION DEL TRATAMIENTO (ACEPTADO AL FIRMAR)'),
        mainX,
        doc.y,
        { width: mainW }
      );

    const verbatimParagraphs = [
      'Comprendo el diagnostico, alcance y pronostico de los procedimientos propuestos, asi como que no realizarlos puede deteriorar mi calidad de vida y exponerme a complicaciones. Soy consciente de los riesgos y posibles complicaciones inherentes, por lo cual otorgo mi consentimiento libre e informado y autorizo a la podologa tratante a ejecutar el tratamiento y tomar las medidas clinicas necesarias para mi mejoria y/o solucion.',
      'Me comprometo a cumplir las indicaciones de higiene, curacion, calzado y seguimiento en casa, entendiendo mi derecho a resolver dudas o revocar mi consentimiento antes de iniciar cualquier procedimiento.',
    ];

    doc.fillColor('#1e293b').font('Helvetica').fontSize(7.5);
    for (const para of verbatimParagraphs) {
      doc.moveDown(0.2);
      doc.text(sanitizePdfText(para), mainX, doc.y, { width: mainW, align: 'justify' });
    }

    // Health Truthfulness Declarations (part of mandatory conditions)
    doc.moveDown(0.22);
    doc.font('Helvetica-Bold').fontSize(7.4).fillColor('#0f172a').text(
      sanitizePdfText(
        'Declaro bajo protesta de decir verdad no haber omitido padecimientos cronicos o enfermedades (como diabetes, hipertension, leucemia o trastornos de coagulacion), alergias, cirugias ni consumo de estimulantes o medicamentos que pongan en riesgo el procedimiento, y manifiesto estar apto(a) para el mismo.'
      ),
      mainX,
      doc.y,
      { width: mainW, align: 'justify' }
    );

    // Section B: SEPARATE Optional Photo / Video Authorization (with explicit checkbox decision)
    doc.moveDown(0.3);
    const photoBoxY = doc.y;
    const photoDecisionText = input.autorizaFotos
      ? '[ X ] SI AUTORIZO   |   [   ] NO AUTORIZO'
      : '[   ] SI AUTORIZO   |   [ X ] NO AUTORIZO';
    const photoBodyText = sanitizePdfText(
      'Autorizo recabar evidencias fotograficas o en video clinico (Antes y Despues) unicamente de la zona tratada para documentar el progreso en mi expediente clinico y, de manera discreta sin revelar mi identidad, con fines educativos o informativos.'
    );
    doc.font('Helvetica').fontSize(7.3);
    const photoBodyH = doc.heightOfString(photoBodyText, { width: mainW - 12 });
    const photoBoxH = photoBodyH + 26;
    doc
      .roundedRect(mainX, photoBoxY, mainW, photoBoxH, 4)
      .fillAndStroke(input.autorizaFotos ? '#f0fdf4' : '#f8fafc', input.autorizaFotos ? '#86efac' : '#cbd5e1');
    doc
      .font('Helvetica-Bold')
      .fontSize(7.4)
      .fillColor(input.autorizaFotos ? '#065f46' : '#475569')
      .text(
        sanitizePdfText(`B. PERMISO OPCIONAL DE FOTOGRAFIAS CLINICAS:   ${photoDecisionText}`),
        mainX + 6,
        photoBoxY + 5,
        { width: mainW - 12 }
      );
    doc
      .font('Helvetica')
      .fontSize(7.3)
      .fillColor('#334155')
      .text(photoBodyText, mainX + 6, photoBoxY + 17, { width: mainW - 12, align: 'justify' });
    doc.y = photoBoxY + photoBoxH + 2;

    if (input.notasAdicionales?.trim()) {
      doc.moveDown(0.25);
      doc
        .font('Helvetica')
        .fontSize(7.6)
        .fillColor('#334155')
        .text(sanitizePdfText(`Observaciones: ${input.notasAdicionales.trim()}`), mainX, doc.y, {
          width: mainW,
        });
    }

    // =========================================================================
    // DUAL SIGNATURE BLOCK (Patient + Podólogo)
    // =========================================================================
    if (doc.y + 132 > pageH - 36) {
      doc.addPage();
    }
    const sigBoxY = Math.max(doc.y + 12, pageH - 178);
    const sigColW = (mainW - 16) / 2;
    const rightSigX = mainX + sigColW + 16;

    // Patient signature box
    doc.roundedRect(mainX, sigBoxY, sigColW, 108, 5).fillAndStroke('#ffffff', '#cbd5e1');
    doc
      .fillColor('#1e4e79')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(sanitizePdfText('Nombre y Firma del Paciente'), mainX + 6, sigBoxY + 6, {
        width: sigColW - 12,
        align: 'center',
      });

    try {
      doc.image(input.signaturePngBuffer, mainX + 12, sigBoxY + 18, {
        fit: [sigColW - 24, 54],
        align: 'center',
        valign: 'center',
      });
    } catch (err) {
      console.warn('[consentPdf] Failed embedding patient signature:', err);
    }

    doc
      .moveTo(mainX + 12, sigBoxY + 76)
      .lineTo(mainX + sigColW - 12, sigBoxY + 76)
      .strokeColor('#64748b')
      .lineWidth(0.7)
      .stroke();
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(7.8)
      .text(sanitizePdfText(signerDisplay), mainX + 6, sigBoxY + 80, {
        width: sigColW - 12,
        align: 'center',
      });

    // Podólogo signature box
    doc.roundedRect(rightSigX, sigBoxY, sigColW, 108, 5).fillAndStroke('#ffffff', '#cbd5e1');
    doc
      .fillColor('#1e4e79')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(sanitizePdfText('Nombre y Firma del Podólogo'), rightSigX + 6, sigBoxY + 6, {
        width: sigColW - 12,
        align: 'center',
      });

    if (input.professionalSignaturePngBuffer) {
      try {
        doc.image(input.professionalSignaturePngBuffer, rightSigX + 12, sigBoxY + 18, {
          fit: [sigColW - 24, 54],
          align: 'center',
          valign: 'center',
        });
      } catch (err) {
        console.warn('[consentPdf] Failed embedding professional signature:', err);
      }
    }

    doc
      .moveTo(rightSigX + 12, sigBoxY + 76)
      .lineTo(rightSigX + sigColW - 12, sigBoxY + 76)
      .strokeColor('#64748b')
      .lineWidth(0.7)
      .stroke();
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(7.8)
      .text(sanitizePdfText(input.profesionalNombre), rightSigX + 6, sigBoxY + 80, {
        width: sigColW - 12,
        align: 'center',
      });

    // Referencias line at bottom
    const refY = sigBoxY + 114;
    doc
      .fillColor('#1e4e79')
      .font('Helvetica-Bold')
      .fontSize(7.8)
      .text(sanitizePdfText('Referencias: '), mainX, refY, { continued: true })
      .font('Helvetica')
      .fillColor('#334155')
      .text(sanitizePdfText(input.referencias?.trim() || 'Sin referencias adicionales.'), {
        width: mainW,
      });

    // Unified bottom clinic footer
    drawUnifiedFooter(doc, {
      leftX: 32,
      pageWidth: pageW - 64,
      extraSuffix: `Folio ${input.folio} · Exp. #${input.patient.id}`,
      bottomOffset: 24,
    });

    const searchableText = [
      `Carta de Consentimiento Informado Folio ${input.folio}`,
      `Cuidando Tus Pies Hidalgo del Parral Chihuahua`,
      `Fecha ${input.fechaDocumento}`,
      `Paciente ${fullName}`,
      `Firmante ${signerDisplay}`,
      `Podologo ${input.profesionalNombre}`,
      `Enfermedad ${diseaseText}`,
      `Procedimientos ${(input.procedimientosSeleccionados ?? []).join(', ')} ${input.procedimiento}`,
      input.masajeDetalle ? `Masaje ${input.masajeDetalle}` : '',
      input.riesgosExplicados,
      input.referencias ?? '',
      input.notasAdicionales ?? '',
      alertSummaryText,
    ]
      .filter(Boolean)
      .join('\n');

    stream.on('finish', () => resolve({ searchableText }));
    stream.on('error', (err) => reject(err));
    doc.end();
  });
}
