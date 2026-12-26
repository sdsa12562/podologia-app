import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import type {
  PatientRecord,
  PhotoComparisonRecord,
  PodogramaData,
  PodogramaFindingType,
  PodogramaFoot,
  PodogramaView,
  TicketItemRecord,
  VisitPhotoRecord,
  VisitRecord,
} from '../types';

export interface VisitCompleteRiskAssessmentRow {
  id: number;
  fecha: string;
  assessment_json: string;
  sensibilidad_conservada: number | null;
  observaciones: string | null;
}
import {
  drawUnifiedClinicHeader,
  drawUnifiedFooter,
  drawUnifiedSignatureBlock,
  getCustomFindingsStyleMap,
  PDF_BRAND,
  sanitizePdfText,
} from './pdfTheme';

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

export interface VisitCompletePdfPhotoItem {
  record: VisitPhotoRecord;
  absPath: string;
}

export interface VisitCompletePdfComparisonItem {
  record: PhotoComparisonRecord;
  absPath: string;
}

export interface VisitCompletePdfTicketInfo {
  folio: string;
  fecha: string;
  total: number;
  monto_pagado: number;
  saldo_generado: number;
  metodo_pago: string;
  estado: string;
  items: TicketItemRecord[];
}

export interface VisitCompletePdfTicketsSummary {
  count: number;
  total: number;
  monto_pagado: number;
  saldo_generado: number;
}

export interface VisitCompletePdfInput {
  patient: PatientRecord;
  visit: VisitRecord;
  procedimientos: string[];
  podograma: PodogramaData;
  photos: VisitCompletePdfPhotoItem[];
  comparisons: VisitCompletePdfComparisonItem[];
  riskAssessment: VisitCompleteRiskAssessmentRow | null;
  riskAssessmentScope?: 'visit' | 'standalone_same_day' | null;
  unlinkedSameDayAssessmentsCount?: number;
  linkedTicket: VisitCompletePdfTicketInfo | null;
  linkedTickets?: VisitCompletePdfTicketInfo[];
  linkedTicketsSummary?: VisitCompletePdfTicketsSummary;
  profesionalNombre: string;
  draftedByName?: string | null;
  estadoClinico?: 'firmada' | 'borrador' | 'historica';
}

function formatMxn(amount: number): string {
  return `$${Number(amount || 0).toFixed(2)} MXN`;
}

/**
 * Generates a complete clinical consultation PDF report containing ALL clinical data,
 * medical alerts, vitals/EVA/ulcer size, Podograma foot graphics with plotted pinpoints,
 * linked Factor de Riesgo, embedded clinical photos & before/after comparisons,
 * billing summary, and professional signature.
 */
export function generateVisitCompletePdfBuffer(input: VisitCompletePdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 42, bottom: 46, left: 46, right: 46 },
      info: {
        Title: sanitizePdfText(
          `Resumen Completo de Consulta #${input.visit.id} - ${input.patient.apellidos} ${input.patient.nombres}`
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
    const bottomLimit = doc.page.height - 62;

    const ensureSpace = (neededHeight: number) => {
      if (doc.y + neededHeight > bottomLimit) {
        doc.addPage();
      }
    };

    const drawSectionHeading = (title: string) => {
      ensureSpace(34);
      doc.moveDown(0.35);
      const y = doc.y;
      doc.rect(leftX, y, 4, 14).fill(PDF_BRAND.primary);
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .fillColor(PDF_BRAND.primaryDark)
        .text(sanitizePdfText(title.toUpperCase()), leftX + 10, y + 1.5, { width: pageWidth - 10 });
      doc.y = y + 19;
    };

    // 1. Unified Brand Header
    const visitDateTimeLabel = input.visit.created_at
      ? `Fecha y hora: ${input.visit.created_at}`
      : `Fecha: ${input.visit.fecha}`;
    doc.y = drawUnifiedClinicHeader(doc, {
      leftX,
      pageWidth,
      subtitle:
        input.estadoClinico === 'borrador'
          ? 'Resumen Clínico de Consulta (BORRADOR — Pendiente firma)'
          : input.estadoClinico === 'historica'
            ? 'Resumen Clínico de Consulta (Registro histórico)'
            : 'Resumen Clínico Completo de Consulta',
      rightTop: visitDateTimeLabel,
      rightBottom: `Consulta #${input.visit.id} · Exp. #${input.patient.id}`,
    });

    // 2. Patient Summary Card
    const p = input.patient;
    const cardY = doc.y;
    const hasDraftNote = Boolean(
      input.draftedByName || input.estadoClinico === 'borrador' || input.estadoClinico === 'historica'
    );
    const cardH = hasDraftNote ? 60 : 48;
    doc.roundedRect(leftX, cardY, pageWidth, cardH, 6).fillAndStroke('#f8fafc', '#cbd5e1');
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(sanitizePdfText(`Paciente: ${p.apellidos}, ${p.nombres}`), leftX + 12, cardY + 9);

    const metaParts = [
      p.edad !== null ? `Edad: ${p.edad} años` : null,
      p.sexo ? `Sexo: ${p.sexo}` : null,
      p.telefono ? `Tel: ${p.telefono}` : null,
      `Podóloga titular: ${input.profesionalNombre}`,
    ].filter(Boolean);
    doc
      .font('Helvetica')
      .fontSize(8.8)
      .fillColor('#475569')
      .text(sanitizePdfText(metaParts.join('   |   ')), leftX + 12, cardY + 26, {
        width: pageWidth - 24,
      });
    if (hasDraftNote) {
      const authLine =
        input.estadoClinico === 'borrador'
          ? `BORRADOR redactado por ${input.draftedByName || 'Asistente'} — Pendiente firma de ${input.profesionalNombre}`
          : input.estadoClinico === 'historica'
            ? `Registro clínico histórico${input.draftedByName ? ` (capturado por ${input.draftedByName})` : ''} — Sin firma digital previa`
            : `Redactado por: ${input.draftedByName}   |   Validado y firmado por: ${input.profesionalNombre}${input.visit.signed_at ? ` (${input.visit.signed_at})` : ''}`;
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(
          input.estadoClinico === 'borrador'
            ? '#b45309'
            : input.estadoClinico === 'historica'
              ? '#475569'
              : '#065f46'
        )
        .text(sanitizePdfText(authLine), leftX + 12, cardY + 41, {
          width: pageWidth - 24,
        });
    }
    doc.y = cardY + cardH + 8;

    // 3. Medical Safety Alerts Ribbon (if any)
    const alertTags: string[] = [];
    if (p.tiene_diabetes === 1) {
      alertTags.push(`DIABETES${p.diabetes_detalle ? ` (${p.diabetes_detalle})` : ''}`);
    }
    if (p.toma_anticoagulantes === 1) {
      alertTags.push(
        `ANTICOAGULANTES${p.anticoagulantes_detalle ? ` (${p.anticoagulantes_detalle})` : ''}`
      );
    }
    if (p.tiene_leucemia === 1) {
      alertTags.push(`LEUCEMIA${p.leucemia_detalle ? ` (${p.leucemia_detalle})` : ''}`);
    }
    if (p.tiene_hipertension === 1) {
      alertTags.push(`HIPERTENSIÓN${p.hipertension_detalle ? ` (${p.hipertension_detalle})` : ''}`);
    }
    if (p.alergias_medicamentos?.trim()) {
      alertTags.push(`ALERGIAS: ${p.alergias_medicamentos.trim()}`);
    }
    if (p.fuera_de_competencia === 1) {
      alertTags.push('FUERA DE COMPETENCIA');
    }

    if (alertTags.length > 0) {
      const alertText = sanitizePdfText(`ALERTAS CLÍNICAS: ${alertTags.join('  |  ')}`);
      doc.font('Helvetica-Bold').fontSize(8.5);
      const alertH = Math.max(24, doc.heightOfString(alertText, { width: pageWidth - 20 }) + 12);
      ensureSpace(alertH + 8);
      const ay = doc.y;
      doc.roundedRect(leftX, ay, pageWidth, alertH, 5).fillAndStroke('#fef2f2', '#dc2626');
      doc
        .fillColor('#991b1b')
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .text(alertText, leftX + 10, ay + 6, { width: pageWidth - 20 });
      doc.y = ay + alertH + 8;
    }

    // 4. Chair-side Vitals, EVA & Ulcer Dimensions (if recorded)
    const v = input.visit;
    const vitalsChips: string[] = [];
    if (v.glucosa_capilar != null) vitalsChips.push(`Glucosa capilar: ${v.glucosa_capilar} mg/dL`);
    if (v.presion_arterial?.trim()) vitalsChips.push(`Presión arterial (T.A.): ${v.presion_arterial.trim()}`);
    if (v.dolor_eva != null) vitalsChips.push(`Dolor EVA: ${v.dolor_eva}/10`);
    if (v.lesion_largo_cm != null || v.lesion_ancho_cm != null) {
      const dims = [
        v.lesion_largo_cm != null ? `${v.lesion_largo_cm}` : '?',
        v.lesion_ancho_cm != null ? `${v.lesion_ancho_cm}` : '?',
        ...(v.lesion_profundidad_cm != null ? [`${v.lesion_profundidad_cm}`] : []),
      ].join(' × ');
      vitalsChips.push(`Tamaño de lesión: ${dims} cm`);
    }
    if (vitalsChips.length > 0) {
      const vt = sanitizePdfText(vitalsChips.join('   |   '));
      doc.font('Helvetica-Bold').fontSize(8.8);
      const vh = Math.max(26, doc.heightOfString(vt, { width: pageWidth - 20 }) + 14);
      ensureSpace(vh + 6);
      const vy = doc.y;
      doc.roundedRect(leftX, vy, pageWidth, vh, 5).fillAndStroke('#f0fdfa', '#5eead4');
      doc
        .fillColor('#0f766e')
        .font('Helvetica-Bold')
        .fontSize(8.8)
        .text(vt, leftX + 10, vy + 7, { width: pageWidth - 20 });
      doc.y = vy + vh + 6;
    }

    // 5. Clinical Consultation Details (Zebra-striped clean table)
    drawSectionHeading('Detalle Clínico de la Consulta');
    const detailRows: [string, string][] = [];
    if (v.motivo_consulta?.trim()) detailRows.push(['Motivo de consulta', v.motivo_consulta.trim()]);
    if (input.procedimientos.length > 0) {
      detailRows.push(['Procedimientos realizados', input.procedimientos.join(', ')]);
    }
    if (v.diagnostico?.trim()) detailRows.push(['Diagnóstico podológico', v.diagnostico.trim()]);
    if (v.pedigrafia?.trim()) detailRows.push(['Pedigrafía', v.pedigrafia.trim()]);
    if (v.estudio_biomecanico?.trim()) {
      detailRows.push(['Estudio biomecánico', v.estudio_biomecanico.trim()]);
    }
    if (v.pie_diabetico_json) {
      try {
        const pd = JSON.parse(v.pie_diabetico_json) as Record<string, string | undefined>;
        const parts = [
          pd.riesgo_nivel ? `Riesgo: ${pd.riesgo_nivel.toUpperCase()}` : '',
          pd.pulsos_pedio_tibial ? `Pulsos: ${pd.pulsos_pedio_tibial}` : '',
          pd.sensibilidad_monofilamento ? `Sensibilidad: ${pd.sensibilidad_monofilamento}` : '',
          pd.integridad_piel ? `Piel: ${pd.integridad_piel.replace(/_/g, ' ')}` : '',
          pd.calzado_adecuado ? `Calzado: ${pd.calzado_adecuado.replace(/_/g, ' ')}` : '',
          pd.notas ? `Notas: ${pd.notas}` : '',
        ].filter(Boolean);
        if (parts.length > 0) detailRows.push(['Evaluación Pie Diabético', parts.join(' | ')]);
      } catch {
        // ignore invalid json
      }
    }
    if (v.notas_evolucion?.trim()) detailRows.push(['Notas de evolución', v.notas_evolucion.trim()]);
    if (v.recomendaciones?.trim()) detailRows.push(['Recomendaciones en casa', v.recomendaciones.trim()]);
    if (v.resena_paciente?.trim()) detailRows.push(['Reseña del paciente', v.resena_paciente.trim()]);
    if (v.referencia_medica?.trim()) detailRows.push(['Referencia médica', v.referencia_medica.trim()]);

    if (detailRows.length === 0) {
      doc
        .font('Helvetica')
        .fontSize(8.8)
        .fillColor('#64748b')
        .text('Sin notas clínicas registradas en esta consulta.', leftX);
      doc.moveDown(0.3);
    } else {
      detailRows.forEach(([label, val], idx) => {
        const fullText = sanitizePdfText(`${label}: ${val}`);
        doc.font('Helvetica').fontSize(8.8);
        const rowH = Math.max(17, doc.heightOfString(fullText, { width: pageWidth - 14 }) + 6);
        ensureSpace(rowH + 4);
        const ry = doc.y;
        if (idx % 2 === 1) {
          doc.rect(leftX, ry, pageWidth, rowH).fill(PDF_BRAND.zebraBg);
        }
        doc
          .font('Helvetica-Bold')
          .fontSize(8.8)
          .fillColor('#1e293b')
          .text(sanitizePdfText(`${label}: `), leftX + 7, ry + 3, {
            continued: true,
            width: pageWidth - 14,
          });
        doc.font('Helvetica').fillColor('#334155').text(sanitizePdfText(val));
        doc.y = ry + rowH;
      });
    }

    // 6. Visual Mapa Podal Graphics (actual foot studio photos with plotted pinpoints!)
    if (input.podograma.markers.length > 0 || input.podograma.observaciones?.trim()) {
      drawSectionHeading(`Mapa Podal de la Consulta (${input.podograma.markers.length} hallazgo(s))`);

      const allViews: { foot: PodogramaFoot; view: PodogramaView; label: string }[] = [
        { foot: 'izquierdo', view: 'dorsal', label: 'PI · Dorsal' },
        { foot: 'izquierdo', view: 'plantar', label: 'PI · Plantar' },
        { foot: 'derecho', view: 'dorsal', label: 'PD · Dorsal' },
        { foot: 'derecho', view: 'plantar', label: 'PD · Plantar' },
      ];
      const usedViews = allViews.filter((vw) =>
        input.podograma.markers.some((m) => m.foot === vw.foot && m.view === vw.view)
      );
      const viewsToRender = usedViews.length > 0 ? usedViews : [];

      if (viewsToRender.length > 0) {
        const cols = viewsToRender.length <= 2 ? viewsToRender.length : 4;
        const gap = 10;
        const cardW = (pageWidth - gap * (cols - 1)) / cols;
        const imgW = Math.min(cardW - 14, cols <= 2 ? 145 : 108);
        const imgH = Math.round(imgW * (4 / 3));
        const cardH = imgH + 24;
        ensureSpace(cardH + 14);
        const cardsY = doc.y;

        viewsToRender.forEach((vw, idx) => {
          const cardX = leftX + idx * (cardW + gap);
          doc.roundedRect(cardX, cardsY, cardW, cardH, 6).fillAndStroke('#ffffff', '#cbd5e1');

          const imgX = cardX + (cardW - imgW) / 2;
          const imgY = cardsY + 6;
          const assetPath = resolveFootAssetPath(vw.foot, vw.view);
          if (assetPath) {
            try {
              doc.image(assetPath, imgX, imgY, { width: imgW, height: imgH });
            } catch {
              // ignore image embed error
            }
          }

          const viewMarkers = input.podograma.markers.filter(
            (m) => m.foot === vw.foot && m.view === vw.view
          );
          const customStyleMap = getCustomFindingsStyleMap();
          for (const marker of viewMarkers) {
            const globalIdx = input.podograma.markers.findIndex((m) => m.id === marker.id) + 1;
            const style =
              customStyleMap[marker.type] ?? FINDING_STYLE[marker.type] ?? FINDING_STYLE.otro;
            const cx = imgX + (marker.x / 100) * imgW;
            const cy = imgY + (marker.y / 100) * imgH;
            const r = cols <= 2 ? 8 : 6.8;

            doc.save();
            doc.circle(cx, cy, r).fillAndStroke(style.color, '#ffffff');
            doc
              .fillColor('#ffffff')
              .font('Helvetica-Bold')
              .fontSize(cols <= 2 ? 7.5 : 6.8)
              .text(String(globalIdx), cx - r, cy - (cols <= 2 ? 3.5 : 3), {
                width: r * 2,
                align: 'center',
              });
            doc.restore();
          }

          doc
            .fillColor('#334155')
            .font('Helvetica-Bold')
            .fontSize(7.8)
            .text(sanitizePdfText(vw.label), cardX + 4, cardsY + imgH + 10, {
              width: cardW - 8,
              align: 'center',
            });
        });

        doc.y = cardsY + cardH + 8;
      }

      // Legend of plotted markers
      const customStyleMapLegend = getCustomFindingsStyleMap();
      for (let i = 0; i < input.podograma.markers.length; i++) {
        const m = input.podograma.markers[i];
        const style =
          customStyleMapLegend[m.type] ?? FINDING_STYLE[m.type] ?? FINDING_STYLE.otro;
        const footStr = m.foot === 'derecho' ? 'PD' : 'PI';
        const line = `#${i + 1} ${style.label} — ${footStr} (${m.view}), ${m.zone}${
          m.note ? `: ${m.note}` : ''
        }`;
        ensureSpace(14);
        doc
          .font('Helvetica')
          .fontSize(8.4)
          .fillColor('#334155')
          .text(sanitizePdfText(line), leftX + 6, doc.y, { width: pageWidth - 12 });
      }
      if (input.podograma.observaciones?.trim()) {
        ensureSpace(16);
        doc
          .font('Helvetica-Oblique')
          .fontSize(8.4)
          .fillColor('#475569')
          .text(sanitizePdfText(`Observaciones podograma: ${input.podograma.observaciones.trim()}`), leftX + 6, doc.y + 2, {
            width: pageWidth - 12,
          });
      }
    }

    // 7. Factor de Riesgo (C09: distinguish visit-linked vs standalone same-day scope)
    if (input.riskAssessment) {
      const ra = input.riskAssessment;
      const isStandaloneSameDay = input.riskAssessmentScope === 'standalone_same_day';
      drawSectionHeading(
        isStandaloneSameDay
          ? `Evaluación de Factor de Riesgo independiente del mismo día (${ra.fecha})`
          : `Factor de Riesgo (${ra.fecha})`
      );
      ensureSpace(48);
      const statusText =
        ra.sensibilidad_conservada === 1
          ? 'Sensibilidad protectora CONSERVADA'
          : ra.sensibilidad_conservada === 0
            ? 'PÉRDIDA de sensibilidad protectora (Riesgo)'
            : 'Evaluación registrada';
      doc
        .font('Helvetica-Bold')
        .fontSize(8.8)
        .fillColor(ra.sensibilidad_conservada === 0 ? '#991b1b' : '#0f766e')
        .text(sanitizePdfText(statusText), leftX + 4);
      try {
        const parsed = JSON.parse(ra.assessment_json) as {
          monofilamento?: {
            derecho?: Record<string, { ensayo1?: string | null; ensayo2?: string | null; ensayo3?: string | null }>;
            izquierdo?: Record<string, { ensayo1?: string | null; ensayo2?: string | null; ensayo3?: string | null }>;
          };
          diapason?: {
            derecho?: { ensayo1?: string | null; ensayo2?: string | null; ensayo3?: string | null };
            izquierdo?: { ensayo1?: string | null; ensayo2?: string | null; ensayo3?: string | null };
          };
          pulsos?: {
            pulso_pedio?: { derecho?: string | null; izquierdo?: string | null };
            pulso_tibial_posterior?: { derecho?: string | null; izquierdo?: string | null };
            itb_derecho?: string;
            itb_izquierdo?: string;
            idb_derecho?: string;
            idb_izquierdo?: string;
          };
        };
        const scoreOf = (t?: { ensayo1?: string | null; ensayo2?: string | null; ensayo3?: string | null }) => {
          if (!t) return '-';
          const arr = [t.ensayo1, t.ensayo2, t.ensayo3];
          const comp = arr.filter((x) => x === 'acierto' || x === 'error').length;
          return comp === 0 ? '-' : `${arr.filter((x) => x === 'acierto').length}/3`;
        };
        const md = parsed.monofilamento?.derecho;
        const mi = parsed.monofilamento?.izquierdo;
        doc
          .font('Helvetica')
          .fontSize(8.3)
          .fillColor('#334155')
          .text(
            sanitizePdfText(
              `Monofilamento 10 g: 1er dedo (PD ${scoreOf(md?.pulpejo_1er_dedo)} | PI ${scoreOf(mi?.pulpejo_1er_dedo)}), 1er meta (PD ${scoreOf(md?.cabeza_1er_meta)} | PI ${scoreOf(mi?.cabeza_1er_meta)}), 5to meta (PD ${scoreOf(md?.cabeza_5to_meta)} | PI ${scoreOf(mi?.cabeza_5to_meta)})`
            ),
            leftX + 4,
            doc.y + 2,
            { width: pageWidth - 8 }
          )
          .text(
            sanitizePdfText(
              `Diapasón 128 Hz (Dorso 1er dedo): PD ${scoreOf(parsed.diapason?.derecho)} | PI ${scoreOf(parsed.diapason?.izquierdo)}`
            ),
            leftX + 4,
            doc.y + 1,
            { width: pageWidth - 8 }
          );
        const ps = parsed.pulsos;
        if (ps && (ps.pulso_pedio?.derecho || ps.pulso_pedio?.izquierdo || ps.pulso_tibial_posterior?.derecho || ps.pulso_tibial_posterior?.izquierdo)) {
          doc.text(
            sanitizePdfText(
              `Pulsos arteriales: Pedio (PD: ${ps.pulso_pedio?.derecho || '-'}, PI: ${ps.pulso_pedio?.izquierdo || '-'}) | Tibial post. (PD: ${ps.pulso_tibial_posterior?.derecho || '-'}, PI: ${ps.pulso_tibial_posterior?.izquierdo || '-'})`
            ),
            leftX + 4,
            doc.y + 1,
            { width: pageWidth - 8 }
          );
        }
      } catch {
        // ignore parse error
      }
      if (ra.observaciones?.trim()) {
        doc
          .font('Helvetica')
          .fontSize(8.3)
          .fillColor('#475569')
          .text(sanitizePdfText(`Observaciones: ${ra.observaciones.trim()}`), leftX + 4, doc.y + 2, {
            width: pageWidth - 8,
          });
      }
    }

    // 8. Embedded Clinical Photos (Antes -> Después -> Seguimiento, 2-per-row grid)
    const momentRank: Record<string, number> = { antes: 0, despues: 1, seguimiento: 2 };
    const momentLabel: Record<string, { text: string; bg: string; fg: string }> = {
      antes: { text: 'ANTES', bg: '#fef3c7', fg: '#92400e' },
      despues: { text: 'DESPUÉS', bg: '#d1fae5', fg: '#065f46' },
      seguimiento: { text: 'SEGUIMIENTO', bg: '#e0f2fe', fg: '#075985' },
    };
    const sortedPhotos = [...input.photos]
      .filter((ph) => fs.existsSync(ph.absPath))
      .sort((a, b) => {
        const mr = (momentRank[a.record.momento] ?? 9) - (momentRank[b.record.momento] ?? 9);
        return mr !== 0 ? mr : a.record.id - b.record.id;
      });

    if (sortedPhotos.length > 0) {
      drawSectionHeading(`Evidencia Fotográfica de la Consulta (${sortedPhotos.length})`);
      const gap = 12;
      const colW = (pageWidth - gap) / 2;
      const boxImgH = 152;
      const cardH = boxImgH + 34;

      for (let i = 0; i < sortedPhotos.length; i += 2) {
        ensureSpace(cardH + 10);
        const rowY = doc.y;
        const pair = sortedPhotos.slice(i, i + 2);

        pair.forEach((item, colIdx) => {
          const cx = leftX + colIdx * (colW + gap);
          const meta = momentLabel[item.record.momento] ?? momentLabel.seguimiento;
          doc.roundedRect(cx, rowY, colW, cardH, 6).fillAndStroke('#ffffff', '#cbd5e1');

          // Top badge bar
          doc.roundedRect(cx + 6, rowY + 6, 76, 15, 3).fill(meta.bg);
          doc
            .font('Helvetica-Bold')
            .fontSize(7.2)
            .fillColor(meta.fg)
            .text(sanitizePdfText(meta.text), cx + 6, rowY + 9.5, { width: 76, align: 'center' });

          if (item.record.nota?.trim()) {
            doc
              .font('Helvetica')
              .fontSize(7.4)
              .fillColor('#475569')
              .text(sanitizePdfText(item.record.nota.trim().slice(0, 42)), cx + 88, rowY + 9.5, {
                width: colW - 96,
              });
          }

          // Photo area (fit-contained cleanly)
          doc.rect(cx + 6, rowY + 25, colW - 12, boxImgH).fill('#0f172a');
          try {
            doc.image(item.absPath, cx + 8, rowY + 27, {
              fit: [colW - 16, boxImgH - 4],
              align: 'center',
              valign: 'center',
            });
          } catch {
            doc
              .font('Helvetica')
              .fontSize(8)
              .fillColor('#94a3b8')
              .text('Imagen no compatible', cx + 10, rowY + 95, { width: colW - 20, align: 'center' });
          }
        });

        doc.y = rowY + cardH + 10;
      }
    }

    // 9. Saved Before/After Comparisons (if any)
    const validComps = input.comparisons.filter((c) => fs.existsSync(c.absPath));
    if (validComps.length > 0) {
      drawSectionHeading(`Comparativas Guardadas (${validComps.length})`);
      for (const comp of validComps) {
        const compH = 220;
        ensureSpace(compH + 26);
        const cy = doc.y;
        doc
          .font('Helvetica-Bold')
          .fontSize(8.8)
          .fillColor('#0f172a')
          .text(
            sanitizePdfText(`${comp.record.titulo}${comp.record.nota ? ` — ${comp.record.nota}` : ''}`),
            leftX,
            cy,
            { width: pageWidth }
          );
        const imgY = doc.y + 4;
        doc.roundedRect(leftX, imgY, pageWidth, compH, 6).fillAndStroke('#0f172a', '#cbd5e1');
        try {
          doc.image(comp.absPath, leftX + 6, imgY + 6, {
            fit: [pageWidth - 12, compH - 12],
            align: 'center',
            valign: 'center',
          });
        } catch {
          // ignore
        }
        doc.y = imgY + compH + 10;
      }
    }

    // 10. Linked Billing Ticket(s) Summary (F08: render ALL active linked tickets + combined total)
    const allLinkedTickets: VisitCompletePdfTicketInfo[] =
      input.linkedTickets && input.linkedTickets.length > 0
        ? input.linkedTickets
        : input.linkedTicket
          ? [input.linkedTicket]
          : [];

    if (allLinkedTickets.length > 0) {
      const combined = input.linkedTicketsSummary ?? {
        count: allLinkedTickets.length,
        total:
          allLinkedTickets.reduce((s, t) => s + Math.round((Number(t.total) || 0) * 100), 0) / 100,
        monto_pagado:
          allLinkedTickets.reduce((s, t) => s + Math.round((Number(t.monto_pagado) || 0) * 100), 0) /
          100,
        saldo_generado:
          allLinkedTickets.reduce(
            (s, t) => s + Math.round((Number(t.saldo_generado) || 0) * 100),
            0
          ) / 100,
      };

      drawSectionHeading(
        allLinkedTickets.length === 1
          ? `Cobro Asociado (${allLinkedTickets[0].folio})`
          : `Cobros Asociados (${allLinkedTickets.length} comprobantes · Total: ${formatMxn(
              combined.total
            )})`
      );

      for (const tk of allLinkedTickets) {
        ensureSpace(46);
        const itemSummary = tk.items.map((it) => `${it.cantidad}× ${it.descripcion}`).join(' • ');
        const tkText = sanitizePdfText(
          `Folio: ${tk.folio} (${tk.fecha})  |  Método: ${tk.metodo_pago.toUpperCase()}  |  Total: ${formatMxn(
            tk.total
          )}  |  Pagado: ${formatMxn(tk.monto_pagado)}${
            tk.saldo_generado > 0 ? `  |  Saldo: ${formatMxn(tk.saldo_generado)}` : ''
          }\nConceptos: ${itemSummary}`
        );
        doc.font('Helvetica').fontSize(8.5);
        const tkH = Math.max(32, doc.heightOfString(tkText, { width: pageWidth - 20 }) + 14);
        const ty = doc.y;
        doc.roundedRect(leftX, ty, pageWidth, tkH, 5).fillAndStroke('#ecfdf5', '#6ee7b7');
        doc
          .fillColor('#065f46')
          .font('Helvetica')
          .fontSize(8.5)
          .text(tkText, leftX + 10, ty + 7, { width: pageWidth - 20 });
        doc.y = ty + tkH + 6;
      }

      if (allLinkedTickets.length > 1) {
        ensureSpace(26);
        const sumY = doc.y;
        const sumText = sanitizePdfText(
          `Resumen combinado (${combined.count} comprobantes activos):  Total: ${formatMxn(
            combined.total
          )}  |  Pagado: ${formatMxn(combined.monto_pagado)}${
            combined.saldo_generado > 0 ? `  |  Saldo generado: ${formatMxn(combined.saldo_generado)}` : ''
          }`
        );
        doc.roundedRect(leftX, sumY, pageWidth, 22, 4).fillAndStroke('#d1fae5', '#34d399');
        doc
          .fillColor('#064e3b')
          .font('Helvetica-Bold')
          .fontSize(8.5)
          .text(sumText, leftX + 10, sumY + 6, { width: pageWidth - 20 });
        doc.y = sumY + 28;
      }
    }

    // 11. Unified Signature Block + Footer
    ensureSpace(104);
    drawUnifiedSignatureBlock(doc, {
      leftX,
      pageWidth,
      y: doc.y + 12,
      profesionalNombre: input.profesionalNombre,
    });

    drawUnifiedFooter(doc, {
      leftX,
      pageWidth,
      extraSuffix: `Resumen Completo Consulta #${input.visit.id} · ${input.visit.fecha}`,
    });

    doc.end();
  });
}
