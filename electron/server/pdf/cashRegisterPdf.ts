import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { getSetting } from '../db';
import type { DebtPaymentRecord, ExpenseRecord, PaymentBreakdown, TicketWithDetails } from '../types';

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

function fmtMxn(n: number): string {
  return `$${(Number(n) || 0).toFixed(2)}`;
}

export interface CashRegisterPdfInput {
  from: string;
  to: string;
  generatedBy: string;
  summary: {
    tickets_count: number;
    voided_tickets_count: number;
    debt_payments_count: number;
    expenses_count: number;
    ingresos_tickets: PaymentBreakdown & { total: number; saldo_generado: number };
    ingresos_abonos: PaymentBreakdown & { total: number };
    ingresos_totales: PaymentBreakdown & { total: number };
    devoluciones?: PaymentBreakdown & { total: number };
    gastos: PaymentBreakdown & { total: number };
    balance_neto: PaymentBreakdown & { total: number };
    adeudos_pendientes_totales: number;
    gastos_por_categoria: { categoria: string; total: number }[];
  };
  tickets: TicketWithDetails[];
  debtPayments: DebtPaymentRecord[];
  expenses: ExpenseRecord[];
}

export function generateCashRegisterPdfBuffer(input: CashRegisterPdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 44, bottom: 48, left: 46, right: 46 },
      info: {
        Title: sanitizePdfText(`Corte de Caja ${input.from} a ${input.to}`),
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
      .text(sanitizePdfText('CORTE DE CAJA Y RESUMEN CONTABLE'), titleX, 64);
    doc
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .text(sanitizePdfText(`Periodo: ${input.from} al ${input.to}`), leftX, 48, {
        width: pageWidth - 12,
        align: 'right',
      });
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .text(sanitizePdfText(`Generó: ${input.generatedBy}`), leftX, 64, {
        width: pageWidth - 12,
        align: 'right',
      });

    // KPI Row
    doc.y = 104;
    const kpiW = (pageWidth - 18) / 4;
    const kpis = [
      {
        label: 'INGRESOS COBRADOS',
        value: fmtMxn(input.summary.ingresos_totales.total),
        sub: `${input.summary.tickets_count} cobros · ${input.summary.debt_payments_count} abonos`,
        bg: '#ecfdf5',
        border: '#6ee7b7',
        color: '#065f46',
      },
      {
        label: 'GASTOS DEL PERIODO',
        value: fmtMxn(input.summary.gastos.total),
        sub: `${input.summary.expenses_count} gasto(s)`,
        bg: '#fef2f2',
        border: '#fca5a5',
        color: '#991b1b',
      },
      {
        label: 'BALANCE NETO',
        value: fmtMxn(input.summary.balance_neto.total),
        sub: `Efectivo neto: ${fmtMxn(input.summary.balance_neto.efectivo)}`,
        bg: '#f8fafc',
        border: '#cbd5e1',
        color: '#0f172a',
      },
      {
        label: 'CARTERA POR COBRAR',
        value: fmtMxn(input.summary.adeudos_pendientes_totales),
        sub: `Nuevo saldo: ${fmtMxn(input.summary.ingresos_tickets.saldo_generado)}`,
        bg: '#fffbeb',
        border: '#fcd34d',
        color: '#92400e',
      },
    ];

    const kpiY = doc.y;
    kpis.forEach((k, idx) => {
      const x = leftX + idx * (kpiW + 6);
      doc.roundedRect(x, kpiY, kpiW, 56, 6).fillAndStroke(k.bg, k.border);
      doc
        .fillColor(k.color)
        .font('Helvetica-Bold')
        .fontSize(7.2)
        .text(sanitizePdfText(k.label), x + 8, kpiY + 8, { width: kpiW - 16 });
      doc
        .fontSize(13)
        .text(sanitizePdfText(k.value), x + 8, kpiY + 21, { width: kpiW - 16 });
      doc
        .font('Helvetica')
        .fontSize(7.5)
        .fillColor('#475569')
        .text(sanitizePdfText(k.sub), x + 8, kpiY + 40, { width: kpiW - 16 });
    });

    // Breakdown by Payment Method Table
    doc.y = kpiY + 70;
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .text('DESGLOSE POR METODO DE PAGO', leftX, doc.y);
    doc.moveDown(0.4);

    const colX = [leftX, leftX + 190, leftX + 275, leftX + 360, leftX + 445];
    const colW = [184, 80, 80, 80, pageWidth - 445];
    const headerY = doc.y;
    doc.rect(leftX, headerY, pageWidth, 20).fill('#f1f5f9');
    doc.fillColor('#334155').font('Helvetica-Bold').fontSize(8.2);
    ['CONCEPTO', 'EFECTIVO', 'TARJETA', 'TRANSF.', 'TOTAL'].forEach((h, i) => {
      doc.text(h, colX[i] + 4, headerY + 6, { width: colW[i] - 8, align: i === 0 ? 'left' : 'right' });
    });

    const summaryRows: [string, PaymentBreakdown & { total: number }, boolean][] = [
      ['Ingresos por cobros (caja)', input.summary.ingresos_tickets, false],
      ['Ingresos por abonos a saldo', input.summary.ingresos_abonos, false],
      ['Total ingresos', input.summary.ingresos_totales, true],
      ...(input.summary.devoluciones && input.summary.devoluciones.total > 0
        ? ([['Devoluciones / Cancelaciones', input.summary.devoluciones, false]] as [
            string,
            PaymentBreakdown & { total: number },
            boolean,
          ][])
        : []),
      ['Gastos registrados', input.summary.gastos, false],
      ['Balance neto', input.summary.balance_neto, true],
    ];

    let rowY = headerY + 24;
    for (const [label, vals, bold] of summaryRows) {
      doc
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(8.6)
        .fillColor('#0f172a');
      doc.text(sanitizePdfText(label), colX[0] + 4, rowY, { width: colW[0] - 8 });
      doc.text(fmtMxn(vals.efectivo), colX[1] + 4, rowY, { width: colW[1] - 8, align: 'right' });
      doc.text(fmtMxn(vals.tarjeta), colX[2] + 4, rowY, { width: colW[2] - 8, align: 'right' });
      doc.text(fmtMxn(vals.transferencia), colX[3] + 4, rowY, {
        width: colW[3] - 8,
        align: 'right',
      });
      doc.text(fmtMxn(vals.total), colX[4] + 4, rowY, { width: colW[4] - 8, align: 'right' });
      rowY += 17;
      doc
        .moveTo(leftX, rowY - 3)
        .lineTo(leftX + pageWidth, rowY - 3)
        .strokeColor('#e2e8f0')
        .lineWidth(0.5)
        .stroke();
    }
    doc.y = rowY + 10;

    // Tickets detail
    ensureSpace(60);
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .text(
        sanitizePdfText(
          `COMPROBANTES EMITIDOS (${input.tickets.length}${
            input.summary.voided_tickets_count > 0
              ? ` · ${input.summary.voided_tickets_count} cancelado(s)`
              : ''
          })`
        ),
        leftX,
        doc.y
      );
    doc.moveDown(0.4);

    if (input.tickets.length === 0) {
      doc.font('Helvetica').fontSize(8.5).fillColor('#64748b').text('Sin comprobantes en este periodo.', leftX);
      doc.moveDown(0.6);
    } else {
      for (const tk of input.tickets) {
        ensureSpace(28);
        const isVoid = tk.estado === 'cancelado';
        const lineY = doc.y;
        doc
          .font('Helvetica-Bold')
          .fontSize(8.4)
          .fillColor(isVoid ? '#b91c1c' : '#0f172a')
          .text(
            sanitizePdfText(
              `${tk.folio} (${tk.fecha}) - ${tk.patient_apellidos}, ${tk.patient_nombres}${
                isVoid ? ' [CANCELADO]' : ''
              }`
            ),
            leftX,
            lineY,
            { width: pageWidth - 150 }
          );
        doc
          .font('Helvetica-Bold')
          .fillColor(isVoid ? '#b91c1c' : '#047857')
          .text(
            sanitizePdfText(
              `${fmtMxn(tk.monto_pagado)} / ${fmtMxn(tk.total)} (${tk.metodo_pago})`
            ),
            leftX + pageWidth - 150,
            lineY,
            { width: 150, align: 'right' }
          );
        doc.y = lineY + 12;
        if (isVoid && tk.cancelado_motivo) {
          doc
            .font('Helvetica')
            .fontSize(7.8)
            .fillColor('#991b1b')
            .text(sanitizePdfText(`   Motivo cancelación: ${tk.cancelado_motivo}`), leftX);
        }
        doc
          .moveTo(leftX, doc.y + 2)
          .lineTo(leftX + pageWidth, doc.y + 2)
          .strokeColor('#f1f5f9')
          .lineWidth(0.5)
          .stroke();
        doc.y += 6;
      }
    }

    // Expenses detail
    ensureSpace(50);
    doc.moveDown(0.3);
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .text(sanitizePdfText(`GASTOS DEL PERIODO (${input.expenses.length})`), leftX, doc.y);
    doc.moveDown(0.4);
    if (input.expenses.length === 0) {
      doc.font('Helvetica').fontSize(8.5).fillColor('#64748b').text('Sin gastos registrados en este periodo.', leftX);
    } else {
      for (const exp of input.expenses) {
        ensureSpace(20);
        const y = doc.y;
        doc
          .font('Helvetica')
          .fontSize(8.4)
          .fillColor('#1e293b')
          .text(
            sanitizePdfText(`${exp.fecha} · [${exp.categoria}] ${exp.descripcion} (${exp.metodo_pago})`),
            leftX,
            y,
            { width: pageWidth - 90 }
          );
        doc
          .font('Helvetica-Bold')
          .fillColor('#b91c1c')
          .text(`- ${fmtMxn(exp.monto)}`, leftX + pageWidth - 90, y, {
            width: 90,
            align: 'right',
          });
        doc.y = y + 14;
      }
    }

    // Custom footer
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
