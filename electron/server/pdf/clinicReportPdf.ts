import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { getSetting } from '../db';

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

export interface ClinicReportPdfInput {
  periodLabel: string;
  generatedDate: string;
  generatedBy: string;
  kpis: {
    total_patients: number;
    active_patients: number;
    inactive_patients: number;
    vip_patients: number;
    new_patients_this_month: number;
    visits_this_month: number;
    visits_total: number;
  };
  monthly_new_patients: { month: string; label: string; count: number }[];
  top_treatments: { name: string; count: number; sharePct: number }[];
  inactive_patients: {
    id: number;
    apellidos: string;
    nombres: string;
    telefono: string | null;
    last_visit_date: string | null;
    days_since_last_visit: number | null;
    consultas_completadas: number;
  }[];
}

export function generateClinicReportPdfBuffer(input: ClinicReportPdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 44, bottom: 48, left: 46, right: 46 },
      info: {
        Title: sanitizePdfText(`Reporte Clinico - ${input.periodLabel}`),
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

    const ensureSpace = (needed: number) => {
      if (doc.y + needed > doc.page.height - 60) {
        doc.addPage();
      }
    };

    // Header
    doc.rect(leftX, 34, pageWidth, 56).fill('#047857');
    const logoPath = resolveClinicLogoPath();
    const titleX = logoPath ? leftX + 62 : leftX + 14;
    if (logoPath) {
      try {
        doc.image(logoPath, leftX + 10, 40, { width: 44, height: 44 });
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
      .text(sanitizePdfText(`REPORTE DE INDICADORES CLINICOS (${input.periodLabel})`), titleX, 64);
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(sanitizePdfText(`Fecha: ${input.generatedDate}`), leftX, 50, {
        width: pageWidth - 12,
        align: 'right',
      });

    // KPI Grid (6 metrics in 2 rows of 3)
    doc.y = 104;
    const kpiW = (pageWidth - 12) / 3;
    const kpiItems = [
      { label: 'TOTAL PACIENTES', value: String(input.kpis.total_patients), bg: '#f8fafc', border: '#cbd5e1', color: '#0f172a' },
      { label: 'ACTIVOS (<= 3 MESES)', value: String(input.kpis.active_patients), bg: '#ecfdf5', border: '#6ee7b7', color: '#065f46' },
      { label: 'INACTIVOS (> 3 MESES)', value: String(input.kpis.inactive_patients), bg: '#f1f5f9', border: '#cbd5e1', color: '#334155' },
      { label: 'PACIENTES VIP', value: String(input.kpis.vip_patients), bg: '#fffbeb', border: '#fcd34d', color: '#92400e' },
      { label: 'NUEVOS ESTE MES', value: String(input.kpis.new_patients_this_month), bg: '#f0f9ff', border: '#7dd3fc', color: '#075985' },
      { label: 'CONSULTAS ESTE MES', value: String(input.kpis.visits_this_month), bg: '#f0fdfa', border: '#5eead4', color: '#115e59' },
    ];
    kpiItems.forEach((k, idx) => {
      const row = Math.floor(idx / 3);
      const col = idx % 3;
      const x = leftX + col * (kpiW + 6);
      const y = 104 + row * 48;
      doc.roundedRect(x, y, kpiW, 42, 6).fillAndStroke(k.bg, k.border);
      doc.fillColor(k.color).font('Helvetica-Bold').fontSize(7.5).text(k.label, x + 8, y + 7, { width: kpiW - 16 });
      doc.fontSize(14).text(k.value, x + 8, y + 20, { width: kpiW - 16 });
    });

    doc.y = 212;

    // Monthly new patients
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10.5).text('PACIENTES NUEVOS POR MES', leftX);
    doc.moveDown(0.4);
    for (const b of input.monthly_new_patients) {
      ensureSpace(16);
      const y = doc.y;
      doc.font('Helvetica').fontSize(8.8).fillColor('#334155').text(sanitizePdfText(b.label), leftX, y, { width: 140 });
      doc.font('Helvetica-Bold').fillColor('#047857').text(`${b.count} expediente(s)`, leftX + 150, y);
      doc.y = y + 14;
    }

    // Top treatments
    doc.moveDown(0.6);
    ensureSpace(50);
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10.5).text('TRATAMIENTOS MAS SOLICITADOS', leftX);
    doc.moveDown(0.4);
    if (input.top_treatments.length === 0) {
      doc.font('Helvetica').fontSize(8.8).fillColor('#64748b').text('Sin datos suficientes en este periodo.', leftX);
    } else {
      input.top_treatments.forEach((t, idx) => {
        ensureSpace(16);
        const y = doc.y;
        doc
          .font('Helvetica')
          .fontSize(8.8)
          .fillColor('#1e293b')
          .text(sanitizePdfText(`${idx + 1}. ${t.name}`), leftX, y, { width: pageWidth - 110 });
        doc
          .font('Helvetica-Bold')
          .fillColor('#047857')
          .text(`${t.count} (${t.sharePct}%)`, leftX + pageWidth - 110, y, {
            width: 110,
            align: 'right',
          });
        doc.y = y + 14;
      });
    }

    // Inactive patients list
    doc.moveDown(0.6);
    ensureSpace(50);
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .text(sanitizePdfText(`PACIENTES INACTIVOS PARA RECONTACTAR (${input.inactive_patients.length})`), leftX);
    doc.moveDown(0.4);
    if (input.inactive_patients.length === 0) {
      doc.font('Helvetica').fontSize(8.8).fillColor('#047857').text('Todos los pacientes se encuentran activos en los ultimos 3 meses.', leftX);
    } else {
      for (const p of input.inactive_patients.slice(0, 50)) {
        ensureSpace(16);
        const y = doc.y;
        doc
          .font('Helvetica-Bold')
          .fontSize(8.4)
          .fillColor('#0f172a')
          .text(sanitizePdfText(`${p.apellidos}, ${p.nombres}`), leftX, y, { width: 200 });
        doc
          .font('Helvetica')
          .fillColor('#475569')
          .text(
            sanitizePdfText(
              `Tel: ${p.telefono || 'Sin tel.'}  |  Ultima consulta: ${p.last_visit_date || 'Ninguna'}${
                p.days_since_last_visit !== null ? ` (${p.days_since_last_visit} d)` : ''
              }`
            ),
            leftX + 205,
            y,
            { width: pageWidth - 205 }
          );
        doc.y = y + 14;
      }
    }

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
