import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import type { PatientRecord } from '../types';

export interface ConsentPdfInput {
  outputPath: string;
  folio: string;
  fechaDocumento: string;
  patient: PatientRecord;
  procedimiento: string;
  riesgosExplicados: string;
  autorizaFotos: boolean;
  firmanteTipo: 'paciente' | 'responsable';
  firmanteNombre: string;
  firmanteParentesco?: string | null;
  profesionalNombre: string;
  notasAdicionales?: string | null;
  signaturePngBuffer: Buffer;
}

/**
 * Replaces characters outside Latin-1/WinAnsi so built-in Helvetica renders cleanly
 * without broken glyphs while preserving all Spanish accents (á, é, í, ó, ú, ñ, ü, ¿, ¡).
 */
function sanitizePdfText(value: string): string {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/\u2713|\u2714/g, 'SI')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

function formatDateEs(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return isoDate;
  }
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

/**
 * Generates a clinical Informed Consent PDF (Consentimiento Informado Podológico)
 * with patient identity, medical alerts summary, legal clauses, and embedded PNG signature.
 */
export function generateConsentPdf(input: ConsentPdfInput): Promise<{ searchableText: string }> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });

    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 48, bottom: 48, left: 50, right: 50 },
      info: {
        Title: sanitizePdfText(`Consentimiento Informado - ${input.patient.apellidos}, ${input.patient.nombres}`),
        Author: sanitizePdfText(input.profesionalNombre),
        Subject: sanitizePdfText(input.procedimiento),
        Creator: 'Podologia Clinica',
      },
    });

    const stream = fs.createWriteStream(input.outputPath);
    doc.pipe(stream);

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const leftX = doc.page.margins.left;

    // Header banner
    doc.rect(leftX, 36, pageWidth, 54).fill('#047857');
    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(15)
      .text(sanitizePdfText('PODOLOGÍA CLÍNICA'), leftX + 14, 46, { width: pageWidth - 28 });
    doc
      .font('Helvetica')
      .fontSize(10)
      .text(
        sanitizePdfText('CONSENTIMIENTO INFORMADO PARA ATENCIÓN Y PROCEDIMIENTOS PODOLÓGICOS'),
        leftX + 14,
        66,
        { width: pageWidth - 28 }
      );

    // Folio and date strip
    doc.y = 100;
    doc.fillColor('#334155').font('Helvetica-Bold').fontSize(9);
    doc.text(sanitizePdfText(`Folio: ${input.folio}`), leftX, 100, { continued: true });
    doc
      .font('Helvetica')
      .text(sanitizePdfText(`   |   Fecha: ${formatDateEs(input.fechaDocumento)}   |   Expediente #${input.patient.id}`));

    doc.moveTo(leftX, 118).lineTo(leftX + pageWidth, 118).strokeColor('#cbd5e1').lineWidth(1).stroke();

    // Patient Data Section
    doc.y = 128;
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11).text(sanitizePdfText('1. DATOS DEL PACIENTE'), leftX);
    doc.moveDown(0.3);

    const fullName = `${input.patient.apellidos}, ${input.patient.nombres}`;
    const ageText = input.patient.edad !== null ? `${input.patient.edad} años` : 'No registrada';
    const sexText = input.patient.sexo || 'No registrado';
    const phoneText = input.patient.telefono || 'No registrado';
    const addressText = input.patient.domicilio || 'No registrado';

    doc.font('Helvetica').fontSize(9.5).fillColor('#1e293b');
    doc.text(sanitizePdfText(`Nombre completo: ${fullName}`), leftX);
    doc.text(sanitizePdfText(`Edad: ${ageText}   |   Sexo: ${sexText}   |   Teléfono: ${phoneText}`), leftX);
    doc.text(sanitizePdfText(`Domicilio: ${addressText}`), leftX);
    if (input.patient.responsable_nombre) {
      const rel = input.patient.responsable_parentesco ? ` (${input.patient.responsable_parentesco})` : '';
      const respTel = input.patient.responsable_telefono ? ` - Tel: ${input.patient.responsable_telefono}` : '';
      doc.text(
        sanitizePdfText(`Familiar o responsable registrado: ${input.patient.responsable_nombre}${rel}${respTel}`),
        leftX
      );
    }

    // Medical Alerts Box
    doc.moveDown(0.6);
    const alerts: string[] = [];
    if (input.patient.tiene_diabetes === 1) {
      alerts.push(
        `DIABETES: ${input.patient.diabetes_detalle ? input.patient.diabetes_detalle : 'Sí (requiere protocolo de pie diabético)'}`
      );
    }
    if (input.patient.tiene_hipertension === 1) {
      alerts.push('HIPERTENSIÓN ARTERIAL: Sí');
    }
    if (input.patient.alergias_medicamentos) {
      alerts.push(`ALERGIAS A MEDICAMENTOS: ${input.patient.alergias_medicamentos}`);
    }
    if (input.patient.fuera_de_competencia === 1) {
      alerts.push(
        `PACIENTE FUERA DE COMPETENCIA PODOLÓGICA${input.patient.alerta_clinica_nota ? `: ${input.patient.alerta_clinica_nota}` : ''}`
      );
    }
    if (input.patient.otros_padecimientos) {
      alerts.push(`Otros padecimientos: ${input.patient.otros_padecimientos}`);
    }

    const hasCriticalAlert =
      input.patient.tiene_diabetes === 1 ||
      input.patient.fuera_de_competencia === 1 ||
      Boolean(input.patient.alergias_medicamentos);

    const alertSummaryText =
      alerts.length > 0
        ? alerts.join('  |  ')
        : 'Sin antecedentes de diabetes, hipertensión, alergias o alertas críticas declaradas.';

    const alertBoxY = doc.y;
    const alertTextHeight = doc.heightOfString(sanitizePdfText(alertSummaryText), {
      width: pageWidth - 20,
    });
    const alertBoxHeight = alertTextHeight + 24;

    doc
      .roundedRect(leftX, alertBoxY, pageWidth, alertBoxHeight, 6)
      .fillAndStroke(hasCriticalAlert ? '#fef2f2' : '#f8fafc', hasCriticalAlert ? '#dc2626' : '#cbd5e1');

    doc
      .fillColor(hasCriticalAlert ? '#991b1b' : '#334155')
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(sanitizePdfText('ANTECEDENTES Y ALERTAS CLÍNICAS DECLARADAS'), leftX + 10, alertBoxY + 6, {
        width: pageWidth - 20,
      });
    doc
      .font('Helvetica')
      .fontSize(8.8)
      .fillColor(hasCriticalAlert ? '#7f1d1d' : '#475569')
      .text(sanitizePdfText(alertSummaryText), leftX + 10, alertBoxY + 18, {
        width: pageWidth - 20,
      });

    doc.y = alertBoxY + alertBoxHeight + 10;

    // Procedure & Risks Section
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(sanitizePdfText('2. PROCEDIMIENTO Y ALCANCE DE LA ATENCIÓN'), leftX);
    doc.moveDown(0.3);

    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#1e293b').text(sanitizePdfText('Tratamiento / Procedimiento autorizado:'), leftX);
    doc.font('Helvetica').fontSize(9.5).text(sanitizePdfText(input.procedimiento), leftX);

    if (input.riesgosExplicados.trim()) {
      doc.moveDown(0.35);
      doc.font('Helvetica-Bold').fontSize(9.5).text(sanitizePdfText('Riesgos, cuidados y alcances explicados:'), leftX);
      doc.font('Helvetica').fontSize(9.3).text(sanitizePdfText(input.riesgosExplicados), leftX);
    }

    if (input.notasAdicionales && input.notasAdicionales.trim()) {
      doc.moveDown(0.35);
      doc.font('Helvetica-Bold').fontSize(9.5).text(sanitizePdfText('Observaciones adicionales:'), leftX);
      doc.font('Helvetica').fontSize(9.3).text(sanitizePdfText(input.notasAdicionales.trim()), leftX);
    }

    // Legal Clauses Section
    doc.moveDown(0.6);
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(sanitizePdfText('3. DECLARACIÓN DE CONSENTIMIENTO INFORMADO'), leftX);
    doc.moveDown(0.3);

    const clauses = [
      'Declaro que la información médica y antecedentes personales proporcionados en mi expediente clínico son verídicos y completos, incluyendo padecimientos como diabetes, trastornos circulatorios, alteraciones de coagulación o alergias a medicamentos.',
      'Manifiesto que la profesionista me ha explicado de forma clara y comprensible en qué consiste la atención podológica, sus beneficios esperados, posibles molestias transitorias, riesgos inherentes y la importancia de seguir las recomendaciones de cuidado en casa.',
      'Comprendo que la atención podológica no sustituye la valoración médica especializada cuando exista una lesión compleja, infección profunda o condición fuera de competencia podológica, comprometiéndome a acudir con el médico indicado en caso de referencia.',
      input.autorizaFotos
        ? 'AUTORIZACIÓN DE FOTOGRAFÍA CLÍNICA: SÍ autorizo la toma de fotografías clínicas (antes, durante y después) exclusivamente para control evolutivo de mi expediente clínico.'
        : 'AUTORIZACIÓN DE FOTOGRAFÍA CLÍNICA: NO autorizo la toma de fotografías clínicas para este procedimiento.',
    ];

    doc.font('Helvetica').fontSize(9).fillColor('#334155');
    for (const clause of clauses) {
      doc.text(sanitizePdfText(`- ${clause}`), leftX + 4, doc.y, {
        width: pageWidth - 8,
        align: 'justify',
      });
      doc.moveDown(0.35);
    }

    // Ensure enough room for signature block
    if (doc.y > doc.page.height - 205) {
      doc.addPage();
    }

    // Signature Block
    const sigTop = Math.max(doc.y + 12, doc.page.height - 200);
    const colWidth = (pageWidth - 24) / 2;
    const rightColX = leftX + colWidth + 24;

    doc
      .roundedRect(leftX, sigTop, colWidth, 128, 6)
      .fillAndStroke('#ffffff', '#cbd5e1');
    doc
      .roundedRect(rightColX, sigTop, colWidth, 128, 6)
      .fillAndStroke('#ffffff', '#cbd5e1');

    // Left box: Patient / Responsible signature image
    doc
      .fillColor('#475569')
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .text(
        sanitizePdfText(
          input.firmanteTipo === 'responsable'
            ? 'FIRMA DEL FAMILIAR O PERSONA RESPONSABLE'
            : 'FIRMA DEL PACIENTE'
        ),
        leftX + 10,
        sigTop + 8,
        { width: colWidth - 20, align: 'center' }
      );

    try {
      doc.image(input.signaturePngBuffer, leftX + 20, sigTop + 22, {
        fit: [colWidth - 40, 62],
        align: 'center',
        valign: 'center',
      });
    } catch (err) {
      console.warn('[consentPdf] Failed to render signature PNG:', err);
    }

    doc
      .moveTo(leftX + 16, sigTop + 88)
      .lineTo(leftX + colWidth - 16, sigTop + 88)
      .strokeColor('#64748b')
      .lineWidth(0.8)
      .stroke();

    const signerSubLabel =
      input.firmanteTipo === 'responsable' && input.firmanteParentesco
        ? `${input.firmanteNombre} (${input.firmanteParentesco})`
        : input.firmanteNombre;

    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(8.8)
      .text(sanitizePdfText(signerSubLabel), leftX + 10, sigTop + 93, {
        width: colWidth - 20,
        align: 'center',
      });
    doc
      .fillColor('#64748b')
      .font('Helvetica')
      .fontSize(7.8)
      .text(
        sanitizePdfText(`Firmado digitalmente el ${formatDateEs(input.fechaDocumento)}`),
        leftX + 10,
        sigTop + 111,
        { width: colWidth - 20, align: 'center' }
      );

    // Right box: Podóloga / Professional
    doc
      .fillColor('#475569')
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .text(sanitizePdfText('PROFESIONISTA QUE INFORMA Y ATIENDE'), rightColX + 10, sigTop + 8, {
        width: colWidth - 20,
        align: 'center',
      });

    doc
      .moveTo(rightColX + 16, sigTop + 88)
      .lineTo(rightColX + colWidth - 16, sigTop + 88)
      .strokeColor('#64748b')
      .lineWidth(0.8)
      .stroke();

    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(sanitizePdfText(input.profesionalNombre), rightColX + 10, sigTop + 93, {
        width: colWidth - 20,
        align: 'center',
      });
    doc
      .fillColor('#64748b')
      .font('Helvetica')
      .fontSize(7.8)
      .text(sanitizePdfText('Podología Clínica - Expediente Electrónico'), rightColX + 10, sigTop + 111, {
        width: colWidth - 20,
        align: 'center',
      });

    // Footer
    doc
      .fillColor('#94a3b8')
      .font('Helvetica')
      .fontSize(7.5)
      .text(
        sanitizePdfText(
          `Documento generado localmente por Podología Clínica | Folio ${input.folio} | Expediente #${input.patient.id}`
        ),
        leftX,
        doc.page.height - 34,
        { width: pageWidth, align: 'center' }
      );

    const searchableText = [
      `Consentimiento Informado Folio ${input.folio}`,
      `Fecha ${input.fechaDocumento}`,
      `Paciente ${fullName}`,
      `Procedimiento ${input.procedimiento}`,
      input.riesgosExplicados,
      input.notasAdicionales ?? '',
      `Firmante ${signerSubLabel}`,
      `Profesionista ${input.profesionalNombre}`,
      alertSummaryText,
    ]
      .filter(Boolean)
      .join('\n');

    stream.on('finish', () => resolve({ searchableText }));
    stream.on('error', (err) => reject(err));
    doc.end();
  });
}
