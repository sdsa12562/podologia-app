import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import type {
  EvolutionFootFinding,
  EvolutionFindingStatus,
  PatientEvolutionPayload,
} from '../services/patientEvolution';
import type { PatientRecord, PodogramaFoot, PodogramaView } from '../types';
import {
  drawUnifiedClinicHeader,
  drawUnifiedFooter,
  drawUnifiedSignatureBlock,
  getCustomFindingsStyleMap,
  isMinimalPdfStyle,
  PDF_BRAND,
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
  ulcera: 'Ulcera / Herida',
  dolor: 'Dolor localizado',
  onicocriptosis: 'Onicocriptosis (Una encarnada)',
  onicomicosis: 'Onicomicosis',
  onicogrifosis: 'Onicogrifosis (Una engrosada)',
  onicolisis: 'Onicolisis',
  hematoma_subungueal: 'Hematoma subungueal',
  hallux_valgus: 'Hallux Valgus (Juanete)',
  dedos_garra: 'Dedos en garra',
  dedos_martillo: 'Dedos en martillo',
  melanoma: 'Melanoma',
  melanoniquia: 'Melanoniquia',
  lunar_plantar: 'Lunar plantar',
  espolon: 'Espolon',
  fisura: 'Fisura / Grieta',
  inflamacion: 'Inflamacion',
  otro: 'Hallazgo clinico',
};

const STATUS_META: Record<EvolutionFindingStatus, { label: string; color: string }> = {
  resuelto: { label: 'Resuelto', color: '#059669' },
  persistente: { label: 'En seguimiento', color: '#d97706' },
  nuevo: { label: 'Reciente', color: '#2563eb' },
  pendiente_reevaluacion: { label: 'Por reevaluar', color: '#7c3aed' },
};

function resolveFootAssetPath(foot: PodogramaFoot, view: PodogramaView): string | null {
  const filename = `${foot === 'derecho' ? 'pd' : 'pi'}-${view}.jpg`;
  const candidates = [
    path.resolve(__dirname, '../../../dist/assets/feet', filename),
    path.resolve(__dirname, '../../../public/assets/feet', filename),
    path.resolve(process.cwd(), 'dist/assets/feet', filename),
    path.resolve(process.cwd(), 'public/assets/feet', filename),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export interface EvolutionPdfPhotoInput {
  id: number;
  fecha: string;
  momento: 'antes' | 'despues' | 'seguimiento';
  nota: string | null;
  absPath: string;
}

export interface EvolutionPatientPdfInput {
  patient: PatientRecord;
  evolution: PatientEvolutionPayload;
  selectedPhotos: EvolutionPdfPhotoInput[];
  includeMetrics: boolean;
  includeFootMap: boolean;
  includeTreatments: boolean;
  includeRecommendations: boolean;
  customNote?: string | null;
  generatedDate: string;
  profesionalNombre: string;
}

function formatDateShortEs(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return 'Sin registro';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

function formatRiskEs(level: string | null | undefined): string {
  if (level === 'alto') return 'Alto';
  if (level === 'moderado') return 'Moderado';
  if (level === 'bajo') return 'Bajo';
  return 'Sin registro';
}

/**
 * Generates a warm, patient-facing progress report PDF titled "Mi evolución podológica".
 * Strictly excludes internal clinical notes (`notas_evolucion`), billing/debt, internal staff notes,
 * voided consultations, and unsigned drafts.
 */
export function generateEvolutionPatientPdfBuffer(input: EvolutionPatientPdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 40, bottom: 48, left: 46, right: 46 },
      info: {
        Title: sanitizePdfText(
          `Mi evolucion podologica - ${input.patient.nombres} ${input.patient.apellidos}`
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
    const bottomLimit = doc.page.height - 64;
    const minimal = isMinimalPdfStyle();
    const customFindings = getCustomFindingsStyleMap();
    const ev = input.evolution;

    const getFindingLabel = (type: string): string =>
      customFindings[type]?.label || FINDING_LABELS[type] || 'Hallazgo clinico';

    const ensureSpace = (neededHeight: number) => {
      if (doc.y + neededHeight > bottomLimit) {
        drawUnifiedFooter(doc, {
          leftX,
          pageWidth,
          extraSuffix: 'Mi evolucion podologica',
        });
        doc.addPage();
        doc.y = 42;
      }
    };

    const drawSectionTitle = (title: string) => {
      ensureSpace(34);
      doc.moveDown(0.35);
      const y = doc.y;
      doc.rect(leftX, y, 4, 14).fill(minimal ? '#334155' : PDF_BRAND.primary);
      doc
        .font('Helvetica-Bold')
        .fontSize(10.5)
        .fillColor(minimal ? '#0f172a' : PDF_BRAND.primaryDark)
        .text(sanitizePdfText(title), leftX + 10, y + 1, { width: pageWidth - 10 });
      doc.y = y + 20;
    };

    // 1. Unified Clinic Header
    doc.y = drawUnifiedClinicHeader(doc, {
      leftX,
      pageWidth,
      subtitle: 'Mi evolucion podologica',
      rightTop: formatDateShortEs(input.generatedDate),
      rightBottom: `${ev.summary.completed_visits_count} consulta(s) registrada(s)`,
      topY: 28,
    });

    // 2. Patient Greeting & Summary Card
    const cardY = doc.y;
    const cardH = 58;
    doc.save();
    doc
      .roundedRect(leftX, cardY, pageWidth, cardH, 6)
      .fillAndStroke(minimal ? '#ffffff' : PDF_BRAND.softBg, minimal ? '#cbd5e1' : '#a7f3d0');
    doc
      .font('Helvetica-Bold')
      .fontSize(12)
      .fillColor(PDF_BRAND.ink)
      .text(
        sanitizePdfText(`Paciente: ${input.patient.nombres} ${input.patient.apellidos}`),
        leftX + 14,
        cardY + 11,
        { width: pageWidth - 28 }
      );
    const periodText =
      ev.summary.first_visit_date && ev.summary.last_visit_date
        ? ev.summary.first_visit_date === ev.summary.last_visit_date
          ? `Fecha de valoracion: ${formatDateShortEs(ev.summary.last_visit_date)}`
          : `Periodo de seguimiento: ${formatDateShortEs(ev.summary.first_visit_date)} al ${formatDateShortEs(ev.summary.last_visit_date)}`
        : 'Inicio de seguimiento podologico';
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor(PDF_BRAND.inkSecondary)
      .text(
        sanitizePdfText(
          `${periodText}  |  Consultas completadas: ${ev.summary.completed_visits_count}  |  Atendido por: ${input.profesionalNombre}`
        ),
        leftX + 14,
        cardY + 32,
        { width: pageWidth - 28 }
      );
    doc.restore();
    doc.y = cardY + cardH + 10;

    // Optional personalized message from podóloga
    const customNoteClean = (input.customNote ?? '').trim();
    if (customNoteClean) {
      drawSectionTitle('Mensaje de tu podologa');
      const noteY = doc.y;
      const textH = doc
        .font('Helvetica')
        .fontSize(9.5)
        .heightOfString(sanitizePdfText(customNoteClean), { width: pageWidth - 24 });
      const boxH = Math.max(32, textH + 18);
      ensureSpace(boxH + 8);
      doc.save();
      doc
        .roundedRect(leftX, doc.y, pageWidth, boxH, 6)
        .fillAndStroke('#ffffff', PDF_BRAND.border);
      doc
        .font('Helvetica')
        .fontSize(9.5)
        .fillColor(PDF_BRAND.ink)
        .text(sanitizePdfText(customNoteClean), leftX + 12, doc.y + 9, {
          width: pageWidth - 24,
        });
      doc.restore();
      doc.y = Math.max(noteY, doc.y) + boxH + 8;
    }

    // 3. Clinical Metrics Evolution Table
    if (input.includeMetrics) {
      drawSectionTitle('Evolucion de indicadores clinicos');
      const rows: Array<{
        label: string;
        first: string;
        previous: string;
        latest: string;
      }> = [
        {
          label: 'Nivel de dolor (EVA 0-10)',
          first: ev.metrics.dolor_eva.first
            ? `${ev.metrics.dolor_eva.first.value}/10 (${formatDateShortEs(ev.metrics.dolor_eva.first.date)})`
            : 'Sin registro',
          previous: ev.metrics.dolor_eva.previous
            ? `${ev.metrics.dolor_eva.previous.value}/10 (${formatDateShortEs(ev.metrics.dolor_eva.previous.date)})`
            : 'Sin registro',
          latest: ev.metrics.dolor_eva.latest
            ? `${ev.metrics.dolor_eva.latest.value}/10 (${formatDateShortEs(ev.metrics.dolor_eva.latest.date)})`
            : 'Sin registro',
        },
        {
          label: 'Tamano de lesion',
          first: ev.metrics.lesion.first
            ? `${ev.metrics.lesion.first.value.formatted} (${formatDateShortEs(ev.metrics.lesion.first.date)})`
            : 'Sin registro',
          previous: ev.metrics.lesion.previous
            ? `${ev.metrics.lesion.previous.value.formatted} (${formatDateShortEs(ev.metrics.lesion.previous.date)})`
            : 'Sin registro',
          latest: ev.metrics.lesion.latest
            ? `${ev.metrics.lesion.latest.value.formatted} (${formatDateShortEs(ev.metrics.lesion.latest.date)})`
            : 'Sin registro',
        },
        {
          label: 'Glucosa capilar',
          first: ev.metrics.glucosa_capilar.first
            ? `${ev.metrics.glucosa_capilar.first.value} mg/dL (${formatDateShortEs(ev.metrics.glucosa_capilar.first.date)})`
            : 'Sin registro',
          previous: ev.metrics.glucosa_capilar.previous
            ? `${ev.metrics.glucosa_capilar.previous.value} mg/dL (${formatDateShortEs(ev.metrics.glucosa_capilar.previous.date)})`
            : 'Sin registro',
          latest: ev.metrics.glucosa_capilar.latest
            ? `${ev.metrics.glucosa_capilar.latest.value} mg/dL (${formatDateShortEs(ev.metrics.glucosa_capilar.latest.date)})`
            : 'Sin registro',
        },
        {
          label: 'Presion arterial (T.A.)',
          first: ev.metrics.presion_arterial.first
            ? `${ev.metrics.presion_arterial.first.value} (${formatDateShortEs(ev.metrics.presion_arterial.first.date)})`
            : 'Sin registro',
          previous: ev.metrics.presion_arterial.previous
            ? `${ev.metrics.presion_arterial.previous.value} (${formatDateShortEs(ev.metrics.presion_arterial.previous.date)})`
            : 'Sin registro',
          latest: ev.metrics.presion_arterial.latest
            ? `${ev.metrics.presion_arterial.latest.value} (${formatDateShortEs(ev.metrics.presion_arterial.latest.date)})`
            : 'Sin registro',
        },
        {
          label: 'Nivel de riesgo podologico',
          first: ev.metrics.riesgo_nivel.first
            ? `${formatRiskEs(ev.metrics.riesgo_nivel.first.value)} (${formatDateShortEs(ev.metrics.riesgo_nivel.first.date)})`
            : 'Sin registro',
          previous: ev.metrics.riesgo_nivel.previous
            ? `${formatRiskEs(ev.metrics.riesgo_nivel.previous.value)} (${formatDateShortEs(ev.metrics.riesgo_nivel.previous.date)})`
            : 'Sin registro',
          latest: ev.metrics.riesgo_nivel.latest
            ? `${formatRiskEs(ev.metrics.riesgo_nivel.latest.value)} (${formatDateShortEs(ev.metrics.riesgo_nivel.latest.date)})`
            : 'Sin registro',
        },
        {
          label: 'Sensibilidad protectora',
          first: ev.metrics.sensibilidad_protectora.first
            ? `${ev.metrics.sensibilidad_protectora.first.value === 'conservada' ? 'Conservada' : 'Alterada'} (${formatDateShortEs(ev.metrics.sensibilidad_protectora.first.date)})`
            : 'Sin registro',
          previous: ev.metrics.sensibilidad_protectora.previous
            ? `${ev.metrics.sensibilidad_protectora.previous.value === 'conservada' ? 'Conservada' : 'Alterada'} (${formatDateShortEs(ev.metrics.sensibilidad_protectora.previous.date)})`
            : 'Sin registro',
          latest: ev.metrics.sensibilidad_protectora.latest
            ? `${ev.metrics.sensibilidad_protectora.latest.value === 'conservada' ? 'Conservada' : 'Alterada'} (${formatDateShortEs(ev.metrics.sensibilidad_protectora.latest.date)})`
            : 'Sin registro',
        },
      ];

      const colWidths = [150, 123, 123, 124];
      const headerH = 22;
      const rowH = 22;
      ensureSpace(headerH + rows.length * rowH + 12);

      let y = doc.y;
      doc.save();
      doc
        .rect(leftX, y, pageWidth, headerH)
        .fill(minimal ? '#f1f5f9' : PDF_BRAND.primaryDark);
      const headers = ['Indicador', 'Primera registrada', 'Anterior', 'Actual'];
      let cx = leftX;
      headers.forEach((h, idx) => {
        doc
          .font('Helvetica-Bold')
          .fontSize(8.2)
          .fillColor(minimal ? '#0f172a' : '#ffffff')
          .text(sanitizePdfText(h), cx + 6, y + 6.5, { width: colWidths[idx] - 10 });
        cx += colWidths[idx];
      });
      y += headerH;

      rows.forEach((r, idx) => {
        if (idx % 2 === 1) {
          doc.rect(leftX, y, pageWidth, rowH).fill(PDF_BRAND.zebraBg);
        }
        doc
          .rect(leftX, y, pageWidth, rowH)
          .strokeColor(PDF_BRAND.divider)
          .lineWidth(0.5)
          .stroke();

        const cells = [r.label, r.first, r.previous, r.latest];
        let cellX = leftX;
        cells.forEach((val, ci) => {
          doc
            .font(ci === 0 ? 'Helvetica-Bold' : 'Helvetica')
            .fontSize(8)
            .fillColor(val === 'Sin registro' ? PDF_BRAND.inkMuted : PDF_BRAND.ink)
            .text(sanitizePdfText(val), cellX + 6, y + 6.5, {
              width: colWidths[ci] - 10,
              ellipsis: true,
            });
          cellX += colWidths[ci];
        });
        y += rowH;
      });
      doc.restore();
      doc.y = y + 8;
    }

    // 4. Visual Foot Map Evolution
    if (input.includeFootMap && ev.foot_map.findings.length > 0) {
      drawSectionTitle('Mapa podal evolutivo');
      const cardGap = 8;
      const cardW = (pageWidth - cardGap * 3) / 4;
      const cardH = 148;
      ensureSpace(cardH + 34);

      const panels: Array<{ foot: PodogramaFoot; view: PodogramaView; title: string }> = [
        { foot: 'derecho', view: 'dorsal', title: 'PD Dorsal' },
        { foot: 'izquierdo', view: 'dorsal', title: 'PI Dorsal' },
        { foot: 'derecho', view: 'plantar', title: 'PD Plantar' },
        { foot: 'izquierdo', view: 'plantar', title: 'PI Plantar' },
      ];

      const mapY = doc.y;
      panels.forEach((panel, idx) => {
        const px = leftX + idx * (cardW + cardGap);
        doc.save();
        doc
          .roundedRect(px, mapY, cardW, cardH, 6)
          .fillAndStroke('#ffffff', PDF_BRAND.border);
        doc
          .font('Helvetica-Bold')
          .fontSize(7.8)
          .fillColor(PDF_BRAND.inkSecondary)
          .text(panel.title, px + 4, mapY + 6, { width: cardW - 8, align: 'center' });

        const imgX = px + 8;
        const imgY = mapY + 20;
        const imgW = cardW - 16;
        const imgH = cardH - 28;
        const assetPath = resolveFootAssetPath(panel.foot, panel.view);
        if (assetPath) {
          try {
            doc.image(assetPath, imgX, imgY, { width: imgW, height: imgH });
          } catch {
            // ignore missing/corrupt asset
          }
        }

        const panelFindings = ev.foot_map.findings.filter(
          (f: EvolutionFootFinding) => f.foot === panel.foot && f.view === panel.view
        );
        for (const f of panelFindings) {
          const mx = imgX + (Math.max(4, Math.min(96, f.x)) / 100) * imgW;
          const my = imgY + (Math.max(4, Math.min(96, f.y)) / 100) * imgH;
          const statusColor = STATUS_META[f.status].color;
          doc.circle(mx, my, 4.5).fillAndStroke(statusColor, '#ffffff');
        }
        doc.restore();
      });

      doc.y = mapY + cardH + 6;
      doc
        .font('Helvetica')
        .fontSize(7.8)
        .fillColor(PDF_BRAND.inkSecondary)
        .text(
          sanitizePdfText(
            `Resumen: ${ev.foot_map.counts.resuelto} resuelto(s)  |  ${ev.foot_map.counts.persistente} en seguimiento  |  ${ev.foot_map.counts.nuevo} reciente(s)  |  ${ev.foot_map.counts.pendiente_reevaluacion} por reevaluar`
          ),
          leftX,
          doc.y,
          { width: pageWidth }
        );
      doc.moveDown(0.4);

      // Brief readable list of findings
      const topFindings = ev.foot_map.findings.slice(0, 10);
      for (const f of topFindings) {
        ensureSpace(16);
        const sideLabel = `${f.foot === 'derecho' ? 'Pie derecho' : 'Pie izquierdo'} (${f.view})`;
        const line = `- ${getFindingLabel(f.finding_type)} en ${f.zone} [${sideLabel}] - Estado: ${
          STATUS_META[f.status].label
        } (Ultimo registro: ${formatDateShortEs(f.last_date)})`;
        doc
          .font('Helvetica')
          .fontSize(8.2)
          .fillColor(PDF_BRAND.ink)
          .text(sanitizePdfText(line), leftX + 6, doc.y, { width: pageWidth - 12 });
      }
      doc.moveDown(0.3);
    }

    // 5. Curated Progress Photos (selected by podóloga)
    if (input.selectedPhotos.length > 0) {
      drawSectionTitle('Registro fotografico de evolucion');
      const photoGap = 12;
      const colW = (pageWidth - photoGap) / 2;
      const boxH = 158;

      for (let i = 0; i < input.selectedPhotos.length; i += 2) {
        ensureSpace(boxH + 12);
        const rowY = doc.y;
        const pair = input.selectedPhotos.slice(i, i + 2);

        pair.forEach((photo, colIdx) => {
          const px = leftX + colIdx * (colW + photoGap);
          doc.save();
          doc
            .roundedRect(px, rowY, colW, boxH, 6)
            .fillAndStroke('#ffffff', PDF_BRAND.border);
          if (fs.existsSync(photo.absPath)) {
            try {
              doc.image(photo.absPath, px + 8, rowY + 8, {
                fit: [colW - 16, boxH - 42],
                align: 'center',
                valign: 'center',
              });
            } catch {
              // skip unreadable photo format
            }
          }
          const momentLabel =
            photo.momento === 'antes'
              ? 'Antes'
              : photo.momento === 'despues'
                ? 'Despues'
                : 'Seguimiento';
          doc
            .font('Helvetica-Bold')
            .fontSize(8.2)
            .fillColor(PDF_BRAND.ink)
            .text(
              sanitizePdfText(`${momentLabel} - ${formatDateShortEs(photo.fecha)}`),
              px + 8,
              rowY + boxH - 28,
              { width: colW - 16, align: 'center' }
            );
          if (photo.nota) {
            doc
              .font('Helvetica')
              .fontSize(7.4)
              .fillColor(PDF_BRAND.inkMuted)
              .text(sanitizePdfText(photo.nota), px + 8, rowY + boxH - 16, {
                width: colW - 16,
                align: 'center',
                ellipsis: true,
              });
          }
          doc.restore();
        });

        doc.y = rowY + boxH + 10;
      }
    }

    // 6. Treatments Performed
    if (input.includeTreatments && ev.treatments.length > 0) {
      drawSectionTitle('Tratamientos realizados');
      for (const tr of ev.treatments.slice(0, 12)) {
        ensureSpace(16);
        doc
          .font('Helvetica')
          .fontSize(8.8)
          .fillColor(PDF_BRAND.ink)
          .text(
            sanitizePdfText(
              `- ${tr.name} (${tr.count} sesion${tr.count === 1 ? '' : 'es'}, ultima: ${formatDateShortEs(tr.last_date)})`
            ),
            leftX + 6,
            doc.y,
            { width: pageWidth - 12 }
          );
      }
      doc.moveDown(0.35);
    }

    // 7. Care Recommendations (strictly patient-facing — ALWAYS dated; NEVER notas_evolucion!)
    if (input.includeRecommendations && ev.latest_recommendations) {
      drawSectionTitle('Recomendaciones y cuidados en casa');
      const recObj = ev.latest_recommendations;
      const dateStr = formatDateShortEs(recObj.date);
      const recHeader = recObj.is_from_latest_visit
        ? `Indicaciones registradas el ${dateStr}`
        : `Indicaciones previas vigentes confirmadas (consulta del ${dateStr})`;
      const recText = recObj.text;
      const textH = doc
        .font('Helvetica')
        .fontSize(9)
        .heightOfString(sanitizePdfText(recText), { width: pageWidth - 24 });
      const boxH = Math.max(46, textH + 34);
      ensureSpace(boxH + 12);
      const recY = doc.y;
      doc.save();
      doc
        .roundedRect(leftX, recY, pageWidth, boxH, 6)
        .fillAndStroke(minimal ? '#ffffff' : PDF_BRAND.softBg, minimal ? '#cbd5e1' : '#a7f3d0');
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(minimal ? '#334155' : PDF_BRAND.primaryDark)
        .text(sanitizePdfText(recHeader), leftX + 12, recY + 8, { width: pageWidth - 24 });
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor(PDF_BRAND.ink)
        .text(sanitizePdfText(recText), leftX + 12, recY + 22, { width: pageWidth - 24 });
      doc.restore();
      doc.y = recY + boxH + 10;
    }

    // 8. Professional Signature & Footer
    ensureSpace(88);
    doc.moveDown(0.4);
    drawUnifiedSignatureBlock(doc, {
      leftX,
      pageWidth,
      y: doc.y + 8,
      profesionalNombre: input.profesionalNombre,
    });
    drawUnifiedFooter(doc, {
      leftX,
      pageWidth,
      extraSuffix: 'Mi evolucion podologica',
    });

    doc.end();
  });
}
