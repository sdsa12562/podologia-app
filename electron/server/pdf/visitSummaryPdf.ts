import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { getSetting } from '../db';
import type { PatientRecord, PodogramaData, VisitRecord } from '../types';

function resolveClinicLogoPath(): string | null {
  const candidates = [
    path.resolve(__dirname, '..', '..', '..', 'dist', 'assets', 'logo.png'),
    path.resolve(__dirname, '..', '..', '..', 'public', 'assets', 'logo.png'),
    path.resolve(process.cwd(), 'dist', 'assets', 'logo.png'),
    path.resolve(process.cwd(), 'public', 'assets', 'logo.png'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function sanitizePdfText(value: string): string {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

function parseSignatureBuffer(dataUrl: string): Buffer | null {
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!m) return null;
  try {
    return Buffer.from(m[2], 'base64');
  } catch {
    return null;
  }
}

const FINDING_LABELS: Record<string, string> = {
  hiperqueratosis: 'Callo / Hiperqueratosis',
  heloma: 'Heloma',
  xerosis: 'Xerosis',
  creatoderma: 'Kriatoderma',
  pie_de_atleta: 'Pie de Atleta',
  ampolla: 'Ampolla',
  ulcera: 'Úlcera / Herida',
  dolor: 'Dolor localizado',
  onicocriptosis: 'Onicocriptosis (Uña encarnada)',
  onicomicosis: 'Onicomicosis',
  verruga: 'Verruga plantar',
  fisura: 'Fisura / Grieta',
  inflamacion: 'Inflamación',
  otro: 'Hallazgo clínico',
};

export interface VisitSummaryPdfInput {
  patient: PatientRecord;
  visit: VisitRecord;
  procedimientos: string[];
  podograma: PodogramaData;
  profesionalNombre: string;
}

/**
 * Generates a clean, patient-friendly Hoja de Recomendaciones / Referencia Médica PDF
 * ready to print or share via WhatsApp. Returns a Buffer directly.
 */
export function generateVisitSummaryPdfBuffer(input: VisitSummaryPdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 44, bottom: 48, left: 48, right: 48 },
      info: {
        Title: sanitizePdfText(
          `Hoja de Recomendaciones - ${input.patient.apellidos} ${input.patient.nombres}`
        ),
        Author: sanitizePdfText(input.profesionalNombre),
        Creator: 'Cuidando Tus Pies - Podologia Clinica',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const leftX = doc.page.margins.left;
    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    // Header banner with logo
    doc.rect(leftX, 34, pageWidth, 58).fill('#047857');
    const logoPath = resolveClinicLogoPath();
    const titleX = logoPath ? leftX + 64 : leftX + 14;
    if (logoPath) {
      try {
        doc.image(logoPath, leftX + 10, 41, { width: 44, height: 44 });
      } catch {
        // ignore logo errors
      }
    }

    const hasReferral = Boolean(input.visit.referencia_medica?.trim());
    const docTitle = hasReferral
      ? 'HOJA DE RECOMENDACIONES Y REFERENCIA MEDICA'
      : 'HOJA DE RECOMENDACIONES Y RESUMEN DE CONSULTA';

    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(15)
      .text(sanitizePdfText('CUIDANDO TUS PIES'), titleX, 44);
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .text(sanitizePdfText(docTitle), titleX, 64);
    doc
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .text(sanitizePdfText(`Fecha: ${input.visit.fecha}`), leftX, 50, {
        width: pageWidth - 14,
        align: 'right',
      });
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .text(sanitizePdfText(`Exp. #${input.patient.id}`), leftX, 65, {
        width: pageWidth - 14,
        align: 'right',
      });

    // Patient Card
    doc.y = 108;
    doc.roundedRect(leftX, doc.y, pageWidth, 52, 6).fillAndStroke('#f8fafc', '#cbd5e1');
    const infoY = doc.y + 10;
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(
        sanitizePdfText(`Paciente: ${input.patient.apellidos}, ${input.patient.nombres}`),
        leftX + 12,
        infoY
      );
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#475569')
      .text(
        sanitizePdfText(
          `Atendió: ${input.profesionalNombre}   |   Tel: ${input.patient.telefono || 'Sin registrar'}${
            input.patient.edad !== null ? `   |   Edad: ${input.patient.edad} años` : ''
          }`
        ),
        leftX + 12,
        infoY + 18
      );
    doc.y = infoY + 52;

    const addSectionBox = (
      title: string,
      content: string,
      opts: { bg: string; border: string; titleColor: string; textColor?: string }
    ) => {
      if (!content.trim()) return;
      const safeContent = sanitizePdfText(content.trim());
      doc.font('Helvetica').fontSize(9.8);
      const textHeight = doc.heightOfString(safeContent, { width: pageWidth - 24 });
      const boxHeight = Math.max(46, textHeight + 34);
      if (doc.y + boxHeight > doc.page.height - 135) {
        doc.addPage();
      }
      const startY = doc.y;
      doc.roundedRect(leftX, startY, pageWidth, boxHeight, 6).fillAndStroke(opts.bg, opts.border);
      doc
        .fillColor(opts.titleColor)
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(sanitizePdfText(title.toUpperCase()), leftX + 12, startY + 9);
      doc
        .fillColor(opts.textColor ?? '#1e293b')
        .font('Helvetica')
        .fontSize(9.8)
        .text(safeContent, leftX + 12, startY + 24, { width: pageWidth - 24 });
      doc.y = startY + boxHeight + 10;
    };

    // Summary of what was done
    if (input.procedimientos.length > 0) {
      addSectionBox(
        'Procedimientos realizados hoy',
        input.procedimientos.map((p) => `- ${p}`).join('\n'),
        { bg: '#ecfdf5', border: '#6ee7b7', titleColor: '#065f46' }
      );
    }

    if (input.visit.diagnostico || input.visit.motivo_consulta) {
      const lines = [
        input.visit.motivo_consulta ? `Motivo: ${input.visit.motivo_consulta}` : '',
        input.visit.diagnostico ? `Diagnóstico podológico: ${input.visit.diagnostico}` : '',
        input.visit.notas_evolucion ? `Resumen clínico: ${input.visit.notas_evolucion}` : '',
      ].filter(Boolean);
      addSectionBox('Valoración y reseña de consulta', lines.join('\n'), {
        bg: '#ffffff',
        border: '#cbd5e1',
        titleColor: '#334155',
      });
    }

    if (input.visit.pedigrafia?.trim() || input.visit.estudio_biomecanico?.trim()) {
      const bioLines = [
        input.visit.pedigrafia?.trim() ? `Pedigrafía: ${input.visit.pedigrafia.trim()}` : '',
        input.visit.estudio_biomecanico?.trim()
          ? `Estudio biomecánico: ${input.visit.estudio_biomecanico.trim()}`
          : '',
      ].filter(Boolean);
      addSectionBox('Pedigrafía y Estudio Biomecánico', bioLines.join('\n'), {
        bg: '#f0fdfa',
        border: '#5eead4',
        titleColor: '#0f766e',
      });
    }

    if (input.visit.pie_diabetico_json) {
      try {
        const pd = JSON.parse(input.visit.pie_diabetico_json) as Record<string, string | undefined>;
        const mapVal: Record<string, string> = {
          presentes: 'Presentes',
          disminuidos: 'Disminuidos',
          ausentes: 'Ausentes',
          conservada: 'Conservada',
          disminuida: 'Disminuida',
          ausente: 'Ausente',
          integra: 'Piel íntegra',
          hiperqueratosis_fisuras: 'Hiperqueratosis / Fisuras',
          lesion_ulcera: 'Lesión / Úlcera activa',
          adecuado: 'Calzado adecuado',
          inadecuado: 'Calzado inadecuado',
          requiere_plantilla: 'Requiere plantilla / ortesis',
          bajo: 'Riesgo BAJO',
          moderado: 'Riesgo MODERADO',
          alto: 'Riesgo ALTO',
        };
        const pdLines = [
          pd.riesgo_nivel ? `Clasificación: ${mapVal[pd.riesgo_nivel] || pd.riesgo_nivel}` : '',
          pd.pulsos_pedio_tibial ? `Pulsos pedio/tibial: ${mapVal[pd.pulsos_pedio_tibial] || pd.pulsos_pedio_tibial}` : '',
          pd.sensibilidad_monofilamento
            ? `Sensibilidad (monofilamento): ${mapVal[pd.sensibilidad_monofilamento] || pd.sensibilidad_monofilamento}`
            : '',
          pd.integridad_piel ? `Integridad de piel: ${mapVal[pd.integridad_piel] || pd.integridad_piel}` : '',
          pd.calzado_adecuado ? `Calzado: ${mapVal[pd.calzado_adecuado] || pd.calzado_adecuado}` : '',
          pd.notas ? `Observaciones: ${pd.notas}` : '',
        ].filter(Boolean);
        if (pdLines.length > 0) {
          addSectionBox('Evaluación de Pie Diabético', pdLines.join('\n'), {
            bg: '#fef2f2',
            border: '#fca5a5',
            titleColor: '#991b1b',
          });
        }
      } catch {
        // ignore invalid json
      }
    }

    // Visual podograma findings summary if markers exist
    if (input.podograma.markers.length > 0 || input.podograma.observaciones?.trim()) {
      const markerLines = input.podograma.markers.map((m, idx) => {
        const footLabel = m.foot === 'derecho' ? 'Pie Derecho' : 'Pie Izquierdo';
        const viewLabel = m.view === 'dorsal' ? 'Dorsal' : 'Plantar';
        const finding = FINDING_LABELS[m.type] || m.type;
        return `${idx + 1}. ${finding} — ${footLabel} (${viewLabel}), ${m.zone}${
          m.note ? `: ${m.note}` : ''
        }`;
      });
      if (input.podograma.observaciones?.trim()) {
        markerLines.push(`Observaciones del mapa podal: ${input.podograma.observaciones.trim()}`);
      }
      addSectionBox('Resumen del Mapa Podal', markerLines.join('\n'), {
        bg: '#f0f9ff',
        border: '#7dd3fc',
        titleColor: '#075985',
      });
    }

    // Post-care Recommendations (prominent box)
    addSectionBox(
      'Recomendaciones y cuidados en casa',
      input.visit.recomendaciones?.trim() ||
        'Mantener higiene diaria de los pies, secar bien entre los dedos, usar calzado cómodo y acudir a su cita de seguimiento.',
      { bg: '#fefce8', border: '#fcd34d', titleColor: '#92400e', textColor: '#1e293b' }
    );

    // Medical Referral (when present — high visibility box)
    if (hasReferral) {
      addSectionBox('Referencia Médica Especializada', input.visit.referencia_medica!.trim(), {
        bg: '#fef2f2',
        border: '#fca5a5',
        titleColor: '#991b1b',
        textColor: '#7f1d1d',
      });
    }

    // Signature Block (automatically embeds Dinorah's saved signature if configured in Settings)
    const sigY = Math.max(doc.y + 18, doc.page.height - 132);
    const sigWidth = 240;
    const sigX = leftX + (pageWidth - sigWidth) / 2;
    const savedSigDataUrl = getSetting('professional_signature_data_url', '');
    const sigBuf = savedSigDataUrl ? parseSignatureBuffer(savedSigDataUrl) : null;
    if (sigBuf) {
      try {
        doc.image(sigBuf, sigX + 45, sigY - 12, { fit: [150, 42], align: 'center' });
      } catch {
        // ignore invalid image
      }
    }
    doc
      .moveTo(sigX, sigY + 34)
      .lineTo(sigX + sigWidth, sigY + 34)
      .strokeColor('#64748b')
      .lineWidth(0.9)
      .stroke();
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .text(sanitizePdfText(input.profesionalNombre), sigX, sigY + 40, {
        width: sigWidth,
        align: 'center',
      });
    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(8.2)
      .text(sanitizePdfText('Podología Clínica · Cuidando Tus Pies'), sigX, sigY + 53, {
        width: sigWidth,
        align: 'center',
      });

    // Custom Footer from Settings
    const customFooter = getSetting(
      'custom_footer',
      'Cuidando Tus Pies · Podología Clínica'
    );
    doc
      .fillColor('#94a3b8')
      .font('Helvetica')
      .fontSize(8)
      .text(sanitizePdfText(customFooter), leftX, doc.page.height - 38, {
        width: pageWidth,
        align: 'center',
      });

    doc.end();
  });
}
