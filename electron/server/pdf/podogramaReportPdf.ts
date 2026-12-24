import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import type {
  PatientRecord,
  PodogramaData,
  PodogramaFindingType,
  PodogramaFoot,
  PodogramaView,
} from '../types';
import {
  drawUnifiedClinicHeader,
  drawUnifiedFooter,
  getCustomFindingsStyleMap,
  PDF_BRAND,
} from './pdfTheme';

export interface PodogramaReportPdfInput {
  outputPath: string;
  folio: string;
  fecha: string;
  patient: PatientRecord;
  motivoConsulta: string | null;
  dolorNivel: number;
  podograma: PodogramaData;
  observaciones: string | null;
  recomendaciones: string | null;
  profesionalNombre: string;
}

const FINDING_STYLE: Record<PodogramaFindingType, { label: string; color: string }> = {
  hiperqueratosis: { label: 'Hiperkeratosis / Callo', color: '#d97706' },
  heloma: { label: 'Heloma', color: '#f59e0b' },
  heloma_clavo: { label: 'Heloma / Clavo', color: '#b45309' },
  verruga: { label: 'Verruga plantar', color: '#7c3aed' },
  xerosis: { label: 'Xerosis', color: '#0891b2' },
  creatoderma: { label: 'Keratodermia', color: '#92400e' },
  pie_de_atleta: { label: 'Pie de Atleta', color: '#16a34a' },
  ampolla: { label: 'Ampolla', color: '#0284c7' },
  ulcera: { label: 'Úlcera / Herida', color: '#be123c' },
  dolor: { label: 'Dolor localizado', color: '#dc2626' },
  onicocriptosis: { label: 'Onicocriptosis (Uña encarnada)', color: '#e11d48' },
  onicomicosis: { label: 'Onicomicosis (Hongos)', color: '#ca8a04' },
  onicogrifosis: { label: 'Onicogrifosis (Uña engrosada)', color: '#a16207' },
  onicolisis: { label: 'Onicolisis', color: '#9333ea' },
  hematoma_subungueal: { label: 'Hematoma subungueal', color: '#881337' },
  hallux_valgus: { label: 'Hallux Valgus (Juanete)', color: '#ea580c' },
  dedos_garra: { label: 'Dedos en garra', color: '#4f46e5' },
  dedos_martillo: { label: 'Dedos en martillo', color: '#6366f1' },
  melanoma: { label: 'Melanoma', color: '#18181b' },
  melanoniquia: { label: 'Melanoniquia', color: '#581c87' },
  lunar_plantar: { label: 'Lunar plantar', color: '#78350f' },
  espolon: { label: 'Espolón', color: '#0369a1' },
  fisura: { label: 'Fisura / Grieta', color: '#0d9488' },
  inflamacion: { label: 'Inflamación', color: '#2563eb' },
  otro: { label: 'Otro hallazgo', color: '#475569' },
};

function sanitizePdfText(value: string): string {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

function formatDateEs(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(y, m - 1, d));
}

function resolveFootAssetPath(foot: PodogramaFoot, view: PodogramaView): string | null {
  const filename = `${foot === 'derecho' ? 'pd' : 'pi'}-${view}.jpg`;
  const candidates = [
    path.resolve(__dirname, '..', '..', '..', 'dist', 'assets', 'feet', filename),
    path.resolve(__dirname, '..', '..', '..', 'public', 'assets', 'feet', filename),
    path.resolve(process.cwd(), 'dist', 'assets', 'feet', filename),
    path.resolve(process.cwd(), 'public', 'assets', 'feet', filename),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Generates a visual Mapa Podal PDF Report ("Evaluación podológica — Informe en PDF")
 * with photorealistic foot diagrams, numbered color pins, pain scale, and recommendations
 * ready to print or share via WhatsApp.
 */
export function generatePodogramaReportPdf(input: PodogramaReportPdfInput): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });

    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 42, bottom: 42, left: 46, right: 46 },
      info: {
        Title: sanitizePdfText(`Mapa Podal ${input.folio} - ${input.patient.apellidos}`),
        Author: sanitizePdfText(input.profesionalNombre),
        Creator: 'Podologia Clinica',
      },
    });

    const stream = fs.createWriteStream(input.outputPath);
    doc.pipe(stream);

    const leftX = doc.page.margins.left;
    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    // Unified Clinic Header with circular framed logo
    doc.y = drawUnifiedClinicHeader(doc, {
      leftX,
      pageWidth,
      subtitle: 'Evaluación Podológica y Mapa Podal Clínico',
      rightTop: formatDateEs(input.fecha),
      rightBottom: `Protocolo ${input.folio}`,
    });

    // Patient Info Strip
    doc.y = 100;
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11);
    doc.text(
      sanitizePdfText(
        `Paciente: ${input.patient.apellidos}, ${input.patient.nombres}  (Expediente #${input.patient.id})`
      ),
      leftX
    );

    doc.font('Helvetica').fontSize(9).fillColor('#475569');
    const metaParts = [
      input.patient.edad !== null ? `Edad: ${input.patient.edad} años` : null,
      input.patient.telefono ? `Tel: ${input.patient.telefono}` : null,
      `Atendió: ${input.profesionalNombre}`,
    ].filter(Boolean);
    doc.text(sanitizePdfText(metaParts.join('   |   ')), leftX);

    // Clinical Alerts Ribbon (if any)
    const alertTags: string[] = [];
    if (input.patient.tiene_diabetes === 1) {
      alertTags.push(`DIABETES${input.patient.diabetes_detalle ? ` (${input.patient.diabetes_detalle})` : ''}`);
    }
    if (input.patient.tiene_hipertension === 1) {
      alertTags.push(
        `HIPERTENSIÓN${input.patient.hipertension_detalle ? ` (${input.patient.hipertension_detalle})` : ''}`
      );
    }
    if (input.patient.tiene_leucemia === 1) {
      alertTags.push(`LEUCEMIA${input.patient.leucemia_detalle ? ` (${input.patient.leucemia_detalle})` : ''}`);
    }
    if (input.patient.alergias_medicamentos) {
      alertTags.push(`ALERGIAS: ${input.patient.alergias_medicamentos}`);
    }
    if (input.patient.fuera_de_competencia === 1) {
      alertTags.push('FUERA DE COMPETENCIA');
    }

    if (alertTags.length > 0) {
      doc.moveDown(0.4);
      const alertY = doc.y;
      const alertText = sanitizePdfText(`ALERTAS CLÍNICAS: ${alertTags.join('  |  ')}`);
      const h = doc.heightOfString(alertText, { width: pageWidth - 18 }) + 12;
      doc.roundedRect(leftX, alertY, pageWidth, h, 5).fillAndStroke('#fef2f2', '#dc2626');
      doc
        .fillColor('#991b1b')
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .text(alertText, leftX + 9, alertY + 6, { width: pageWidth - 18 });
      doc.y = alertY + h + 8;
    } else {
      doc.moveDown(0.5);
    }

    // Motivo de consulta & Pain Level Box
    const motivoBoxY = doc.y;
    const motivoText = sanitizePdfText(input.motivoConsulta || 'Evaluación podológica general');
    const motivoH = Math.max(36, doc.heightOfString(motivoText, { width: pageWidth - 140 }) + 22);
    doc.roundedRect(leftX, motivoBoxY, pageWidth, motivoH, 6).fillAndStroke('#f8fafc', '#e2e8f0');

    doc
      .fillColor('#64748b')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(sanitizePdfText('MOTIVO DE CONSULTA'), leftX + 10, motivoBoxY + 6);
    doc
      .fillColor('#0f172a')
      .font('Helvetica')
      .fontSize(9.5)
      .text(motivoText, leftX + 10, motivoBoxY + 18, { width: pageWidth - 140 });

    // Pain score badge on the right
    const painColor = input.dolorNivel >= 7 ? '#b91c1c' : input.dolorNivel >= 4 ? '#d97706' : '#047857';
    doc
      .fillColor('#64748b')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(sanitizePdfText('DOLOR HOY'), leftX + pageWidth - 115, motivoBoxY + 6, {
        width: 105,
        align: 'right',
      });
    doc
      .fillColor(painColor)
      .font('Helvetica-Bold')
      .fontSize(14)
      .text(`${input.dolorNivel}/10`, leftX + pageWidth - 115, motivoBoxY + 16, {
        width: 105,
        align: 'right',
      });

    doc.y = motivoBoxY + motivoH + 10;

    // MAPA PODAL VISUAL SECTION
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .text(sanitizePdfText('MAPA PODAL'), leftX);
    doc.moveDown(0.35);

    const allViews: { foot: PodogramaFoot; view: PodogramaView; label: string }[] = [
      { foot: 'derecho', view: 'dorsal', label: 'Pie derecho · dorsal' },
      { foot: 'derecho', view: 'plantar', label: 'Pie derecho · plantar' },
      { foot: 'izquierdo', view: 'dorsal', label: 'Pie izquierdo · dorsal' },
      { foot: 'izquierdo', view: 'plantar', label: 'Pie izquierdo · plantar' },
    ];

    const usedViews = allViews.filter((v) =>
      input.podograma.markers.some((m) => m.foot === v.foot && m.view === v.view)
    );
    const viewsToRender = usedViews.length > 0 ? usedViews : allViews.slice(0, 2);

    const cols = viewsToRender.length <= 2 ? 2 : 4;
    const gap = 10;
    const cardW = (pageWidth - gap * (cols - 1)) / cols;
    const imgW = Math.min(cardW - 14, cols === 2 ? 155 : 108);
    const imgH = Math.round(imgW * (4 / 3)); // 3:4 portrait aspect ratio matching generated studio photos
    const cardH = imgH + 26;
    const cardsY = doc.y;

    viewsToRender.forEach((v, idx) => {
      const cardX = leftX + idx * (cardW + gap);
      doc.roundedRect(cardX, cardsY, cardW, cardH, 6).fillAndStroke('#ffffff', '#cbd5e1');

      const imgX = cardX + (cardW - imgW) / 2;
      const imgY = cardsY + 6;
      const assetPath = resolveFootAssetPath(v.foot, v.view);

      if (assetPath) {
        try {
          doc.image(assetPath, imgX, imgY, { width: imgW, height: imgH });
        } catch (err) {
          console.warn('[podogramaReportPdf] Failed embedding foot image:', assetPath, err);
        }
      }

      // Draw numbered pins on top of the foot image
      const viewMarkers = input.podograma.markers.filter(
        (m) => m.foot === v.foot && m.view === v.view
      );
      const customStyleMap = getCustomFindingsStyleMap();
      for (const marker of viewMarkers) {
        const globalIdx = input.podograma.markers.findIndex((m) => m.id === marker.id) + 1;
        const style =
          customStyleMap[marker.type] ?? FINDING_STYLE[marker.type] ?? FINDING_STYLE.otro;
        const cx = imgX + (marker.x / 100) * imgW;
        const cy = imgY + (marker.y / 100) * imgH;
        const r = cols === 2 ? 8.5 : 7;

        doc.save();
        doc.circle(cx, cy, r).fillAndStroke(style.color, '#ffffff');
        doc
          .fillColor('#ffffff')
          .font('Helvetica-Bold')
          .fontSize(cols === 2 ? 8 : 7)
          .text(String(globalIdx), cx - r, cy - (cols === 2 ? 3.8 : 3.2), {
            width: r * 2,
            align: 'center',
          });
        doc.restore();
      }

      doc
        .fillColor('#334155')
        .font('Helvetica-Bold')
        .fontSize(8)
        .text(sanitizePdfText(v.label), cardX + 4, cardsY + imgH + 10, {
          width: cardW - 8,
          align: 'center',
        });
    });

    doc.y = cardsY + cardH + 10;

    // Numbered Findings Legend
    if (input.podograma.markers.length > 0) {
      doc
        .fillColor('#475569')
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .text(sanitizePdfText(`HALLAZGOS MARCADOS (${input.podograma.markers.length})`), leftX);
      doc.moveDown(0.25);

      const customStyleMapLegend = getCustomFindingsStyleMap();
      input.podograma.markers.forEach((marker, i) => {
        if (doc.y > doc.page.height - 95) {
          doc.addPage();
        }
        const style =
          customStyleMapLegend[marker.type] ?? FINDING_STYLE[marker.type] ?? FINDING_STYLE.otro;
        const shortFoot = marker.foot === 'derecho' ? 'PD' : 'PI';
        const lineY = doc.y;
        const desc = `${style.label} · ${shortFoot} ${marker.view} (${marker.zone})${
          marker.note ? ` — ${marker.note}` : ''
        }`;
        const rowH = Math.max(16, doc.heightOfString(sanitizePdfText(desc), { width: pageWidth - 24 }) + 5);
        if (i % 2 === 1) {
          doc.rect(leftX, lineY - 2, pageWidth, rowH).fill(PDF_BRAND.zebraBg);
        }

        doc.save();
        doc.circle(leftX + 9, lineY + 5, 6).fill(style.color);
        doc
          .fillColor('#ffffff')
          .font('Helvetica-Bold')
          .fontSize(7)
          .text(String(i + 1), leftX + 3, lineY + 2, { width: 12, align: 'center' });
        doc.restore();

        doc
          .fillColor(PDF_BRAND.ink)
          .font('Helvetica')
          .fontSize(8.8)
          .text(sanitizePdfText(desc), leftX + 20, lineY + 1, { width: pageWidth - 24 });
        doc.y = lineY + rowH;
      });
    }

    // Observations & Recommendations
    const obsCombined = [input.podograma.observaciones, input.observaciones]
      .filter((s) => Boolean(s && s.trim()))
      .join(' — ');

    if (obsCombined) {
      doc.moveDown(0.4);
      if (doc.y > doc.page.height - 100) doc.addPage();
      doc
        .fillColor('#0f172a')
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text(sanitizePdfText('OBSERVACIONES CLÍNICAS'), leftX);
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor('#334155')
        .text(sanitizePdfText(obsCombined), leftX, doc.y + 2, { width: pageWidth });
    }

    if (input.recomendaciones && input.recomendaciones.trim()) {
      doc.moveDown(0.4);
      if (doc.y > doc.page.height - 90) doc.addPage();
      doc
        .fillColor('#065f46')
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text(sanitizePdfText('RECOMENDACIONES PARA EL PACIENTE'), leftX);
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor('#1e293b')
        .text(sanitizePdfText(input.recomendaciones.trim()), leftX, doc.y + 2, {
          width: pageWidth,
        });
    }

    // Unified Clinic Footer
    drawUnifiedFooter(doc, {
      leftX,
      pageWidth,
      extraSuffix: `Protocolo ${input.folio} · Exp. #${input.patient.id}`,
      bottomOffset: 30,
    });

    stream.on('finish', () => resolve());
    stream.on('error', (err) => reject(err));
    doc.end();
  });
}
