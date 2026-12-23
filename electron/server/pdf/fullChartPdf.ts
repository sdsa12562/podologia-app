import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { getSetting } from '../db';
import type { PatientRecord, PodogramaData, PodogramaReportRecord, VisitRecord } from '../types';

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
  ulcera: 'Ulcera / Herida',
  dolor: 'Dolor localizado',
  onicocriptosis: 'Onicocriptosis (Una encarnada)',
  onicomicosis: 'Onicomicosis',
  verruga: 'Verruga plantar',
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

export interface FullChartPdfInput {
  patient: PatientRecord;
  visits: VisitRecord[];
  podogramaReports: PodogramaReportRecord[];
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

    // Header Banner
    doc.rect(leftX, 34, pageWidth, 58).fill('#047857');
    const logoPath = resolveClinicLogoPath();
    const titleX = logoPath ? leftX + 64 : leftX + 14;
    if (logoPath) {
      try {
        doc.image(logoPath, leftX + 10, 41, { width: 44, height: 44 });
      } catch {
        // ignore
      }
    }
    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(15)
      .text(sanitizePdfText('CUIDANDO TUS PIES'), titleX, 44);
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .text(sanitizePdfText('EXPEDIENTE CLINICO PODOLOGICO COMPLETO'), titleX, 64);
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .text(sanitizePdfText(`Expediente #${p.id}`), leftX, 47, {
        width: pageWidth - 12,
        align: 'right',
      });
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .text(sanitizePdfText(`Emitido: ${input.generatedDate}`), leftX, 63, {
        width: pageWidth - 12,
        align: 'right',
      });

    // Patient Identity Summary
    doc.y = 106;
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(14)
      .text(sanitizePdfText(`${p.apellidos}, ${p.nombres}`), leftX);

    const statusTags = [
      p.estado_expediente === 'activo' ? 'ACTIVO' : 'INACTIVO',
      p.es_vip === 1 ? 'VIP' : null,
      `Consultas: ${p.consultas_completadas}`,
      `Lealtad 6+1: ${p.contador_lealtad}/6`,
      `Saldo pendiente: $${(p.saldo_pendiente || 0).toFixed(2)} MXN`,
    ]
      .filter(Boolean)
      .join('  |  ');

    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#047857')
      .text(sanitizePdfText(statusTags), leftX);

    // 1. Demographics
    drawSectionTitle('1. Datos generales y contacto');
    const demoLines = [
      `Fecha de registro: ${p.fecha_registro || '-'}   |   Telefono: ${p.telefono || 'Sin registrar'}   |   Edad: ${
        p.edad !== null ? `${p.edad} anos` : '-'
      }   |   Sexo: ${p.sexo || '-'}`,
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
          const summary = podo.markers
            .map((m) => {
              const ft = m.foot === 'derecho' ? 'PD' : 'PI';
              return `${FINDING_LABELS[m.type] || m.type} [${ft} ${m.view}, ${m.zone}]`;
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
          rows.push([
            'Mapa Podal',
            podo.markers
              .map(
                (m) =>
                  `${FINDING_LABELS[m.type] || m.type} (${m.foot === 'derecho' ? 'PD' : 'PI'} ${m.view}, ${m.zone})`
              )
              .join('; '),
          ]);
        }
        if (v.recomendaciones?.trim()) rows.push(['Recomendaciones', v.recomendaciones.trim()]);
        if (v.referencia_medica?.trim()) rows.push(['Referencia medica', v.referencia_medica.trim()]);

        for (const [lbl, val] of rows) {
          ensureSpace(22);
          doc
            .font('Helvetica-Bold')
            .fontSize(8.4)
            .fillColor('#334155')
            .text(sanitizePdfText(`${lbl}: `), leftX + 6, doc.y, { continued: true, width: pageWidth - 6 });
          doc.font('Helvetica').fillColor('#1e293b').text(sanitizePdfText(val));
        }

        doc
          .moveTo(leftX, doc.y + 4)
          .lineTo(leftX + pageWidth, doc.y + 4)
          .strokeColor('#e2e8f0')
          .lineWidth(0.6)
          .stroke();
        doc.y += 10;
      }
    }

    // Professional Signature Block (auto-embeds Dinorah's saved signature if configured!)
    ensureSpace(96);
    const sigY = doc.y + 12;
    const sigWidth = 240;
    const sigX = leftX + (pageWidth - sigWidth) / 2;
    const savedSigDataUrl = getSetting('professional_signature_data_url', '');
    const sigBuf = savedSigDataUrl ? parseSignatureBuffer(savedSigDataUrl) : null;
    if (sigBuf) {
      try {
        doc.image(sigBuf, sigX + 45, sigY - 4, { fit: [150, 44], align: 'center' });
      } catch {
        // ignore invalid image
      }
    }
    doc
      .moveTo(sigX, sigY + 42)
      .lineTo(sigX + sigWidth, sigY + 42)
      .strokeColor('#64748b')
      .lineWidth(0.9)
      .stroke();
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .text(sanitizePdfText('Dinorah Salas Blancarte'), sigX, sigY + 48, {
        width: sigWidth,
        align: 'center',
      });
    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(8.2)
      .text(sanitizePdfText('Podologia Clinica · Cuidando Tus Pies'), sigX, sigY + 61, {
        width: sigWidth,
        align: 'center',
      });

    // Custom Footer
    const customFooter = getSetting(
      'custom_footer',
      'Cuidando Tus Pies • Hidalgo del Parral, Chihuahua'
    );
    doc
      .fillColor('#94a3b8')
      .font('Helvetica')
      .fontSize(8)
      .text(sanitizePdfText(customFooter), leftX, doc.page.height - 36, {
        width: pageWidth,
        align: 'center',
      });

    doc.end();
  });
}
