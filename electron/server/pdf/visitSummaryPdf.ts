import PDFDocument from 'pdfkit';
import type { PatientRecord, PodogramaData, VisitRecord } from '../types';
import {
  drawUnifiedClinicHeader,
  drawUnifiedFooter,
  drawUnifiedSignatureBlock,
  getCustomFindingsStyleMap,
  sanitizePdfText,
} from './pdfTheme';

const FINDING_LABELS: Record<string, string> = {
  hiperqueratosis: 'Hiperkeratosis / Callo',
  heloma: 'Heloma',
  heloma_clavo: 'Heloma / Clavo',
  verruga: 'Verruga plantar',
  xerosis: 'Xerosis',
  creatoderma: 'Keratodermia',
  pie_de_atleta: 'Pie de Atleta',
  ampolla: 'Ampolla',
  ulcera: 'Úlcera / Herida',
  dolor: 'Dolor localizado',
  onicocriptosis: 'Onicocriptosis (Uña encarnada)',
  onicomicosis: 'Onicomicosis',
  onicogrifosis: 'Onicogrifosis (Uña engrosada)',
  onicolisis: 'Onicolisis',
  hematoma_subungueal: 'Hematoma subungueal',
  hallux_valgus: 'Hallux Valgus (Juanete)',
  dedos_garra: 'Dedos en garra',
  dedos_martillo: 'Dedos en martillo',
  melanoma: 'Melanoma',
  melanoniquia: 'Melanoniquia',
  lunar_plantar: 'Lunar plantar',
  espolon: 'Espolón',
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
  draftedByName?: string | null;
  estadoClinico?: 'firmada' | 'borrador' | 'historica';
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

    const hasReferral = Boolean(input.visit.referencia_medica?.trim());
    const docTitle = hasReferral
      ? 'Hoja de Recomendaciones y Referencia Médica'
      : 'Hoja de Recomendaciones y Resumen de Consulta';

    // Unified Brand Header with circular logo
    const dateTimeLabel = input.visit.created_at
      ? `Fecha y hora: ${input.visit.created_at}`
      : `Fecha: ${input.visit.fecha}`;
    doc.y = drawUnifiedClinicHeader(doc, {
      leftX,
      pageWidth,
      subtitle:
        input.estadoClinico === 'borrador'
          ? `${docTitle} (Borrador)`
          : input.estadoClinico === 'historica'
            ? `${docTitle} (Histórica)`
            : docTitle,
      rightTop: dateTimeLabel,
      rightBottom: `Exp. #${input.patient.id}`,
    });

    // Patient Card
    const hasDraftNote = Boolean(input.draftedByName || input.estadoClinico === 'borrador');
    const cardHeight = hasDraftNote ? 64 : 52;
    doc.roundedRect(leftX, doc.y, pageWidth, cardHeight, 6).fillAndStroke('#f8fafc', '#cbd5e1');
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
          `Podóloga titular: ${input.profesionalNombre}   |   Tel: ${input.patient.telefono || 'Sin registrar'}${
            input.patient.edad !== null ? `   |   Edad: ${input.patient.edad} años` : ''
          }`
        ),
        leftX + 12,
        infoY + 18
      );
    if (hasDraftNote) {
      const authNote =
        input.estadoClinico === 'borrador'
          ? `Borrador redactado por ${input.draftedByName || 'Asistente'} — Pendiente firma de ${input.profesionalNombre}`
          : `Redactado por: ${input.draftedByName}   |   Validado por: ${input.profesionalNombre}`;
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(input.estadoClinico === 'borrador' ? '#b45309' : '#065f46')
        .text(sanitizePdfText(authNote), leftX + 12, infoY + 34, { width: pageWidth - 24 });
    }
    doc.y = infoY + cardHeight;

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
          hiperqueratosis_fisuras: 'Hiperkeratosis / Fisuras',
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
      const customStyleMap = getCustomFindingsStyleMap();
      const markerLines = input.podograma.markers.map((m, idx) => {
        const footLabel = m.foot === 'derecho' ? 'Pie Derecho' : 'Pie Izquierdo';
        const viewLabel = m.view === 'dorsal' ? 'Dorsal' : 'Plantar';
        const finding = customStyleMap[m.type]?.label || FINDING_LABELS[m.type] || m.type;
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

    // Unified Signature Block + Footer
    if (doc.y > doc.page.height - 135) {
      doc.addPage();
    }
    const sigY = Math.max(doc.y + 18, doc.page.height - 132);
    drawUnifiedSignatureBlock(doc, {
      leftX,
      pageWidth,
      y: sigY,
      profesionalNombre: input.profesionalNombre,
    });

    drawUnifiedFooter(doc, {
      leftX,
      pageWidth,
      extraSuffix: `Consulta ${input.visit.fecha} · Exp. #${input.patient.id}`,
    });

    doc.end();
  });
}
