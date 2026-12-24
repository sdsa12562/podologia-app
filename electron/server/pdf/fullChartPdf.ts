import PDFDocument from 'pdfkit';
import { getSetting } from '../db';
import type { PatientRecord, PodogramaData, PodogramaReportRecord, VisitRecord } from '../types';
import {
  drawUnifiedClinicHeader,
  drawUnifiedFooter,
  drawUnifiedSignatureBlock,
  getCustomFindingsStyleMap,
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

function parseStringArray(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function parsePodograma(json: string | null): PodogramaData {
  if (!json) return { markers: [] };
  try {
    const parsed = JSON.parse(json) as PodogramaData;
    return {
      markers: Array.isArray(parsed.markers) ? parsed.markers : [],
      observaciones: typeof parsed.observaciones === 'string' ? parsed.observaciones : undefined,
    };
  } catch {
    return { markers: [] };
  }
}

export interface FullChartRiskAssessment {
  fecha: string;
  sensibilidad_conservada: number | null;
  observaciones: string | null;
  assessment_json: string;
}

export interface FullChartOrthoticOrder {
  id: number;
  tipo: string;
  talla: string | null;
  material_notas: string | null;
  fecha_orden: string;
  fecha_entrega_estimada: string | null;
  estado: string;
  costo: number | null;
  notas: string | null;
}

export interface FullChartPdfInput {
  patient: PatientRecord;
  visits: VisitRecord[];
  podogramaReports: PodogramaReportRecord[];
  riskAssessments?: FullChartRiskAssessment[];
  orthoticOrders?: FullChartOrthoticOrder[];
  generatedDate: string;
  generatedBy: string;
}

/**
 * Generates a complete, multi-page Clinical Chart PDF ("Expediente Completo")
 * containing demographics, alerts, family history, podograms, consultation history,
 * and saved professional signature.
 */
export function generateFullChartPdfBuffer(input: FullChartPdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 44, bottom: 48, left: 46, right: 46 },
      info: {
        Title: sanitizePdfText(
          `Expediente Completo #${input.patient.id} - ${input.patient.apellidos}, ${input.patient.nombres}`
        ),
        Author: sanitizePdfText(input.generatedBy),
        Creator: 'Cuidando Tus Pies - Podologia Clinica',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const leftX = doc.page.margins.left;
    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const p = input.patient;

    const ensureSpace = (needed: number) => {
      if (doc.y + needed > doc.page.height - 64) {
        doc.addPage();
      }
    };

    const drawSectionTitle = (title: string) => {
      ensureSpace(34);
      doc.moveDown(0.4);
      const y = doc.y;
      doc.rect(leftX, y, pageWidth, 20).fill('#ecfdf5');
      doc
        .fillColor('#065f46')
        .font('Helvetica-Bold')
        .fontSize(9.2)
        .text(sanitizePdfText(title.toUpperCase()), leftX + 8, y + 5.5);
      doc.y = y + 26;
    };

    // Unified Brand Header with circular logo
    doc.y = drawUnifiedClinicHeader(doc, {
      leftX,
      pageWidth,
      subtitle: 'Expediente Clínico Podológico Completo',
      rightTop: `Expediente #${p.id}`,
      rightBottom: `Emitido: ${input.generatedDate}`,
    });

    // Patient Identity Summary
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(14)
      .text(sanitizePdfText(`${p.apellidos}, ${p.nombres}`), leftX);

    const loyaltyThreshold = Math.max(
      2,
      Math.min(20, Number(getSetting('loyalty_threshold', '6')) || 6)
    );
    const statusTags = [
      p.estado_expediente === 'activo' ? 'ACTIVO' : 'INACTIVO',
      p.es_vip === 1 ? 'VIP' : null,
      `Consultas: ${p.consultas_completadas}`,
      `Lealtad ${loyaltyThreshold}+1: ${p.contador_lealtad}/${loyaltyThreshold}`,
      `Saldo pendiente: $${(p.saldo_pendiente || 0).toFixed(2)} MXN`,
    ]
      .filter(Boolean)
      .join('  |  ');

    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#047857')
      .text(sanitizePdfText(statusTags), leftX);

    // 1. Demographics (now includes fecha_nacimiento alongside edad)
    drawSectionTitle('1. Datos generales y contacto');
    const demoLines = [
      `Fecha de registro: ${p.fecha_registro || '-'}   |   Telefono: ${p.telefono || 'Sin registrar'}   |   Edad: ${
        p.edad !== null ? `${p.edad} anos` : '-'
      }${p.fecha_nacimiento ? ` (Nac.: ${p.fecha_nacimiento})` : ''}   |   Sexo: ${p.sexo || '-'}`,
      `Domicilio: ${p.domicilio || '-'}`,
      `Ocupacion: ${p.ocupacion || '-'}   |   Estado civil: ${p.estado_civil || '-'}   |   Calzado: ${
        p.numero_calzado || '-'
      }   |   Peso/Estatura: ${p.peso_kg ? `${p.peso_kg} kg` : '-'} / ${
        p.estatura_cm ? `${p.estatura_cm} cm` : '-'
      }`,
      p.responsable_nombre
        ? `Responsable: ${p.responsable_nombre} (${p.responsable_parentesco || 'Familiar'}) - Tel: ${
            p.responsable_telefono || '-'
          }`
        : null,
    ].filter(Boolean) as string[];

    doc.font('Helvetica').fontSize(8.8).fillColor('#1e293b');
    for (const line of demoLines) {
      doc.text(sanitizePdfText(line), leftX, doc.y, { width: pageWidth });
      doc.moveDown(0.2);
    }

    // 2. Medical Alerts & Family History
    drawSectionTitle('2. Alertas medicas y antecedentes');
    const alerts: string[] = [];
    if (p.tiene_diabetes === 1) {
      alerts.push(`DIABETES: Si${p.diabetes_detalle ? ` (${p.diabetes_detalle})` : ''}`);
    }
    if (p.tiene_hipertension === 1) {
      alerts.push(`HIPERTENSION: Si${p.hipertension_detalle ? ` (${p.hipertension_detalle})` : ''}`);
    }
    if (p.tiene_leucemia === 1) {
      alerts.push(`LEUCEMIA: Si${p.leucemia_detalle ? ` (${p.leucemia_detalle})` : ''}`);
    }
    if (p.toma_anticoagulantes === 1) {
      alerts.push(
        `ANTICOAGULANTES: Si${p.anticoagulantes_detalle ? ` (${p.anticoagulantes_detalle})` : ''}`
      );
    }
    if (p.alergias_medicamentos?.trim()) alerts.push(`Alergias: ${p.alergias_medicamentos.trim()}`);
    if (p.operaciones?.trim()) alerts.push(`Operaciones / Cirugias: ${p.operaciones.trim()}`);
    if (p.fracturas?.trim()) alerts.push(`Fracturas previas: ${p.fracturas.trim()}`);
    if (p.otros_padecimientos?.trim()) alerts.push(`Otros padecimientos: ${p.otros_padecimientos.trim()}`);
    if (p.antecedentes_familiares?.trim()) {
      alerts.push(`Antecedentes familiares: ${p.antecedentes_familiares.trim()}`);
    }
    if (p.alerta_clinica_nota?.trim()) alerts.push(`Nota destacada: ${p.alerta_clinica_nota.trim()}`);

    if (alerts.length === 0) {
      doc
        .font('Helvetica')
        .fontSize(8.8)
        .fillColor('#047857')
        .text('Sin alertas medicas criticas registradas.', leftX);
    } else {
      doc.font('Helvetica').fontSize(8.8).fillColor('#7f1d1d');
      for (const a of alerts) {
        ensureSpace(16);
        doc.text(sanitizePdfText(`- ${a}`), leftX, doc.y, { width: pageWidth });
        doc.moveDown(0.15);
      }
    }

    // 2B. Factor de Riesgo
    if (input.riskAssessments && input.riskAssessments.length > 0) {
      drawSectionTitle(`Factor de Riesgo (${input.riskAssessments.length})`);
      for (const ra of input.riskAssessments.slice(0, 4)) {
        ensureSpace(54);
        const estadoLabel =
          ra.sensibilidad_conservada === 1
            ? 'Sensibilidad protectora CONSERVADA'
            : ra.sensibilidad_conservada === 0
              ? 'PERDIDA de sensibilidad protectora (Riesgo)'
              : 'Evaluacion registrada';
        doc
          .font('Helvetica-Bold')
          .fontSize(8.8)
          .fillColor(ra.sensibilidad_conservada === 0 ? '#991b1b' : '#0f766e')
          .text(sanitizePdfText(`${ra.fecha} - ${estadoLabel}`), leftX, doc.y, {
            width: pageWidth,
          });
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
          };
          const scoreOf = (t?: { ensayo1?: string | null; ensayo2?: string | null; ensayo3?: string | null }) => {
            if (!t) return '-';
            const arr = [t.ensayo1, t.ensayo2, t.ensayo3];
            const comp = arr.filter((x) => x === 'acierto' || x === 'error').length;
            if (comp === 0) return '-';
            return `${arr.filter((x) => x === 'acierto').length}/3`;
          };
          const md = parsed.monofilamento?.derecho;
          const mi = parsed.monofilamento?.izquierdo;
          const monoLine = `   Monofilamento 10 g: 1er dedo (PD ${scoreOf(md?.pulpejo_1er_dedo)} | PI ${scoreOf(mi?.pulpejo_1er_dedo)}), 1er meta (PD ${scoreOf(md?.cabeza_1er_meta)} | PI ${scoreOf(mi?.cabeza_1er_meta)}), 5to meta (PD ${scoreOf(md?.cabeza_5to_meta)} | PI ${scoreOf(mi?.cabeza_5to_meta)})`;
          const diapLine = `   Diapason 128 Hz (Dorso 1er dedo): PD ${scoreOf(parsed.diapason?.derecho)} | PI ${scoreOf(parsed.diapason?.izquierdo)}`;
          const pulsos = (
            parsed as {
              pulsos?: {
                pedio_derecho?: string | null;
                pedio_izquierdo?: string | null;
                tibial_derecho?: string | null;
                tibial_izquierdo?: string | null;
                itb_derecho?: string;
                itb_izquierdo?: string;
                idb_derecho?: string;
                idb_izquierdo?: string;
                doppler_onda?: string | null;
              };
            }
          ).pulsos;
          doc
            .font('Helvetica')
            .fontSize(8.2)
            .fillColor('#334155')
            .text(sanitizePdfText(monoLine), leftX, doc.y, { width: pageWidth })
            .text(sanitizePdfText(diapLine), leftX, doc.y, { width: pageWidth });
          if (
            pulsos &&
            (pulsos.pedio_derecho ||
              pulsos.pedio_izquierdo ||
              pulsos.tibial_derecho ||
              pulsos.tibial_izquierdo ||
              pulsos.itb_derecho ||
              pulsos.itb_izquierdo ||
              pulsos.idb_derecho ||
              pulsos.idb_izquierdo ||
              pulsos.doppler_onda)
          ) {
            const pParts: string[] = [];
            if (pulsos.pedio_derecho || pulsos.pedio_izquierdo) {
              pParts.push(
                `Pedio (PD: ${pulsos.pedio_derecho || '-'}, PI: ${pulsos.pedio_izquierdo || '-'})`
              );
            }
            if (pulsos.tibial_derecho || pulsos.tibial_izquierdo) {
              pParts.push(
                `Tibial post. (PD: ${pulsos.tibial_derecho || '-'}, PI: ${pulsos.tibial_izquierdo || '-'})`
              );
            }
            if (pulsos.itb_derecho || pulsos.itb_izquierdo) {
              pParts.push(`ITB (PD: ${pulsos.itb_derecho || '-'}, PI: ${pulsos.itb_izquierdo || '-'})`);
            }
            if (pulsos.idb_derecho || pulsos.idb_izquierdo) {
              pParts.push(`IDB (PD: ${pulsos.idb_derecho || '-'}, PI: ${pulsos.idb_izquierdo || '-'})`);
            }
            if (pulsos.doppler_onda) {
              pParts.push(`Doppler: ${pulsos.doppler_onda}`);
            }
            doc.text(sanitizePdfText(`   Pulsos: ${pParts.join(' | ')}`), leftX, doc.y, {
              width: pageWidth,
            });
          }
        } catch {
          // ignore parse error
        }
        if (ra.observaciones?.trim()) {
          doc
            .font('Helvetica')
            .fontSize(8.2)
            .fillColor('#475569')
            .text(sanitizePdfText(`   Observaciones: ${ra.observaciones.trim()}`), leftX, doc.y, {
              width: pageWidth,
            });
        }
        doc.moveDown(0.35);
      }
    }

    // 3. Saved Podograma Reports
    if (input.podogramaReports.length > 0) {
      drawSectionTitle(`3. Mapas Podales guardados (${input.podogramaReports.length})`);
      for (const rep of input.podogramaReports) {
        ensureSpace(46);
        const podo = parsePodograma(rep.podograma_json);
        doc
          .font('Helvetica-Bold')
          .fontSize(8.8)
          .fillColor('#0f172a')
          .text(
            sanitizePdfText(
              `${rep.fecha} (${rep.folio}) - Dolor: ${rep.dolor_nivel}/10 - Hallazgos: ${podo.markers.length}`
            ),
            leftX
          );
        if (podo.markers.length > 0) {
          const customMap = getCustomFindingsStyleMap();
          const summary = podo.markers
            .map((m) => {
              const ft = m.foot === 'derecho' ? 'PD' : 'PI';
              return `${customMap[m.type]?.label || FINDING_LABELS[m.type] || m.type} [${ft} ${m.view}, ${m.zone}]`;
            })
            .join('; ');
          doc
            .font('Helvetica')
            .fontSize(8.3)
            .fillColor('#334155')
            .text(sanitizePdfText(`   Hallazgos: ${summary}`), leftX, doc.y, { width: pageWidth });
        }
        if (rep.observaciones?.trim()) {
          doc
            .font('Helvetica')
            .fontSize(8.3)
            .fillColor('#475569')
            .text(sanitizePdfText(`   Observaciones: ${rep.observaciones.trim()}`), leftX, doc.y, {
              width: pageWidth,
            });
        }
        doc.moveDown(0.35);
      }
    }

    // 3B. Plantillas / Ortesis Orders
    if (input.orthoticOrders && input.orthoticOrders.length > 0) {
      drawSectionTitle(`Ordenes de Plantillas / Ortesis (${input.orthoticOrders.length})`);
      const stageLabels: Record<string, string> = {
        molde: 'Molde tomado',
        laboratorio: 'En laboratorio',
        lista: 'Lista para entrega',
        entregada: 'Entregada',
      };
      for (const ord of input.orthoticOrders) {
        ensureSpace(34);
        const stage = stageLabels[ord.estado] || ord.estado;
        const head = `${ord.fecha_orden} - ${ord.tipo} [${stage}]${
          ord.talla ? ` | Talla: ${ord.talla}` : ''
        }${ord.costo != null ? ` | Costo: $${Number(ord.costo).toFixed(2)} MXN` : ''}`;
        doc
          .font('Helvetica-Bold')
          .fontSize(8.6)
          .fillColor('#0f172a')
          .text(sanitizePdfText(head), leftX, doc.y, { width: pageWidth });
        const detailParts = [
          ord.material_notas ? `Material: ${ord.material_notas}` : '',
          ord.fecha_entrega_estimada ? `Entrega est.: ${ord.fecha_entrega_estimada}` : '',
          ord.notas ? `Notas: ${ord.notas}` : '',
        ].filter(Boolean);
        if (detailParts.length > 0) {
          doc
            .font('Helvetica')
            .fontSize(8.2)
            .fillColor('#475569')
            .text(sanitizePdfText(`   ${detailParts.join(' | ')}`), leftX, doc.y, {
              width: pageWidth,
            });
        }
        doc.moveDown(0.25);
      }
    }

    // 4. Full Consultation History
    drawSectionTitle(`Historial de consultas clinicas (${input.visits.length})`);
    if (input.visits.length === 0) {
      doc
        .font('Helvetica')
        .fontSize(8.8)
        .fillColor('#64748b')
        .text('Este expediente aun no tiene consultas registradas.', leftX);
    } else {
      for (const v of input.visits) {
        ensureSpace(78);
        const procs = parseStringArray(v.procedimientos_json);
        const podo = parsePodograma(v.podograma_json);

        doc
          .font('Helvetica-Bold')
          .fontSize(9.5)
          .fillColor('#064e3b')
          .text(
            sanitizePdfText(
              `Consulta #${v.id} — Fecha: ${v.fecha}${v.motivo_consulta ? ` (${v.motivo_consulta})` : ''}`
            ),
            leftX
          );

        const rows: [string, string][] = [];
        const vExt = v as typeof v & {
          glucosa_capilar?: number | null;
          presion_arterial?: string | null;
          dolor_eva?: number | null;
          lesion_largo_cm?: number | null;
          lesion_ancho_cm?: number | null;
          lesion_profundidad_cm?: number | null;
        };
        const vitalsParts: string[] = [];
        if (vExt.glucosa_capilar != null) vitalsParts.push(`Glucosa: ${vExt.glucosa_capilar} mg/dL`);
        if (vExt.presion_arterial?.trim()) vitalsParts.push(`T.A.: ${vExt.presion_arterial.trim()}`);
        if (vExt.dolor_eva != null) vitalsParts.push(`Dolor EVA: ${vExt.dolor_eva}/10`);
        if (vExt.lesion_largo_cm != null || vExt.lesion_ancho_cm != null) {
          const dims = [
            vExt.lesion_largo_cm != null ? `${vExt.lesion_largo_cm}` : '?',
            vExt.lesion_ancho_cm != null ? `${vExt.lesion_ancho_cm}` : '?',
            ...(vExt.lesion_profundidad_cm != null ? [`${vExt.lesion_profundidad_cm}`] : []),
          ].join(' x ');
          vitalsParts.push(`Lesion: ${dims} cm`);
        }
        if (vitalsParts.length > 0) rows.push(['Signos y dolor', vitalsParts.join(' | ')]);
        if (v.diagnostico?.trim()) rows.push(['Diagnostico', v.diagnostico.trim()]);
        if (v.pedigrafia?.trim()) rows.push(['Pedigrafia', v.pedigrafia.trim()]);
        if (v.estudio_biomecanico?.trim()) {
          rows.push(['Estudio biomecanico', v.estudio_biomecanico.trim()]);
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
              pd.notas ? `Nota: ${pd.notas}` : '',
            ].filter(Boolean);
            if (parts.length > 0) {
              rows.push(['Evaluacion Pie Diabetico', parts.join(' | ')]);
            }
          } catch {
            // ignore
          }
        }
        if (procs.length > 0) rows.push(['Procedimientos', procs.join(', ')]);
        if (v.notas_evolucion?.trim()) rows.push(['Evolucion', v.notas_evolucion.trim()]);
        if (podo.markers.length > 0) {
          const customMap = getCustomFindingsStyleMap();
          rows.push([
            'Mapa Podal',
            podo.markers
              .map(
                (m) =>
                  `${customMap[m.type]?.label || FINDING_LABELS[m.type] || m.type} (${m.foot === 'derecho' ? 'PD' : 'PI'} ${m.view}, ${m.zone})`
              )
              .join('; '),
          ]);
        }
        if (v.recomendaciones?.trim()) rows.push(['Recomendaciones', v.recomendaciones.trim()]);
        if (v.referencia_medica?.trim()) rows.push(['Referencia medica', v.referencia_medica.trim()]);

        rows.forEach(([lbl, val], rIdx) => {
          ensureSpace(22);
          const rowTop = doc.y;
          const lineH = Math.max(
            14,
            doc.heightOfString(sanitizePdfText(`${lbl}: ${val}`), { width: pageWidth - 12 }) + 3
          );
          if (rIdx % 2 === 1) {
            doc.rect(leftX + 2, rowTop - 1, pageWidth - 4, lineH).fill(PDF_BRAND.zebraBg);
          }
          doc
            .font('Helvetica-Bold')
            .fontSize(8.4)
            .fillColor(PDF_BRAND.inkSecondary)
            .text(sanitizePdfText(`${lbl}: `), leftX + 6, rowTop, {
              continued: true,
              width: pageWidth - 12,
            });
          doc.font('Helvetica').fillColor(PDF_BRAND.ink).text(sanitizePdfText(val));
        });

        doc
          .moveTo(leftX, doc.y + 4)
          .lineTo(leftX + pageWidth, doc.y + 4)
          .strokeColor('#e2e8f0')
          .lineWidth(0.6)
          .stroke();
        doc.y += 10;
      }
    }

    // Unified Signature Block + Footer
    ensureSpace(100);
    drawUnifiedSignatureBlock(doc, {
      leftX,
      pageWidth,
      y: doc.y + 12,
      profesionalNombre: 'Dinorah Salas Blancarte',
    });

    drawUnifiedFooter(doc, {
      leftX,
      pageWidth,
      extraSuffix: `Expediente Completo #${p.id} · ${input.generatedDate}`,
    });

    doc.end();
  });
}
