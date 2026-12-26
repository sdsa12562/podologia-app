import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { getSetting } from '../db';
import type { PatientRecord, PaymentBreakdown, TicketItemRecord } from '../types';
import {
  drawUnifiedClinicHeader,
  drawUnifiedFooter,
  PDF_BRAND,
  sanitizePdfText,
} from './pdfTheme';

export interface TicketPdfInput {
  outputPath: string;
  folio: string;
  fecha: string;
  patient: PatientRecord;
  items: TicketItemRecord[];
  subtotal: number;
  descuento: number;
  usoRecompensaLealtad: boolean;
  total: number;
  montoPagado: number;
  saldoGenerado: number;
  saldoPendienteActual: number;
  metodoPago: string;
  desglosePago: PaymentBreakdown;
  atendidoPor: string;
  contadorLealtadActual: number;
  recompensaDisponibleActual: number;
  loyaltyThreshold?: number;
  cancelado?: boolean;
  canceladoMotivo?: string | null;
  canceladoAt?: string | null;
}

function formatMxn(amount: number): string {
  return `$${amount.toFixed(2)} MXN`;
}

/**
 * Generates a crisp clinical receipt / ticket PDF (Comprobante de Cobro).
 */
export function generateTicketPdf(input: TicketPdfInput): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });

    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 44, bottom: 44, left: 50, right: 50 },
      info: {
        Title: sanitizePdfText(`Comprobante ${input.folio}`),
        Author: sanitizePdfText(input.atendidoPor),
        Creator: 'Podologia Clinica',
      },
    });

    const stream = fs.createWriteStream(input.outputPath);
    doc.pipe(stream);

    const leftX = doc.page.margins.left;
    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    // Unified Brand Header with circular logo
    doc.y = drawUnifiedClinicHeader(doc, {
      leftX,
      pageWidth,
      subtitle: 'Comprobante de Servicios y Productos',
      rightTop: `Folio: ${input.folio}`,
      rightBottom: `Fecha: ${input.fecha}`,
    });

    // Patient metadata card
    const patCardY = doc.y;
    doc.roundedRect(leftX, patCardY, pageWidth, 42, 6).fillAndStroke(PDF_BRAND.zebraBg, PDF_BRAND.border);
    doc.fillColor(PDF_BRAND.ink).font('Helvetica-Bold').fontSize(10);
    doc.text(
      sanitizePdfText(`Paciente: ${input.patient.apellidos}, ${input.patient.nombres} (Exp. #${input.patient.id})`),
      leftX + 10,
      patCardY + 8,
      { width: pageWidth - 20 }
    );
    doc.font('Helvetica').fontSize(8.8).fillColor(PDF_BRAND.inkMuted);
    doc.text(
      sanitizePdfText(
        `Atendió: ${input.atendidoPor}   |   Teléfono: ${input.patient.telefono || 'Sin registrar'}`
      ),
      leftX + 10,
      patCardY + 24,
      { width: pageWidth - 20 }
    );

    doc.y = patCardY + 52;

    // Table Header
    const tableTop = doc.y;
    doc.roundedRect(leftX, tableTop, pageWidth, 22, 4).fill(PDF_BRAND.softBg);
    doc.fillColor(PDF_BRAND.primaryDark).font('Helvetica-Bold').fontSize(8.8);
    doc.text('CONCEPTO', leftX + 8, tableTop + 6.5, { width: 270 });
    doc.text('CANT.', leftX + 286, tableTop + 6.5, { width: 45, align: 'right' });
    doc.text('P. UNIT.', leftX + 340, tableTop + 6.5, { width: 78, align: 'right' });
    doc.text('SUBTOTAL', leftX + 426, tableTop + 6.5, { width: pageWidth - 434, align: 'right' });

    let rowY = tableTop + 26;
    doc.font('Helvetica').fontSize(9.2).fillColor(PDF_BRAND.ink);

    input.items.forEach((item, idx) => {
      const tag = item.item_tipo === 'producto' ? '[Producto] ' : '[Servicio] ';
      const desc = sanitizePdfText(`${tag}${item.descripcion}`);
      const h = Math.max(20, doc.heightOfString(desc, { width: 270 }) + 8);

      if (idx % 2 === 1) {
        doc.rect(leftX, rowY - 3, pageWidth, h).fill(PDF_BRAND.zebraBg);
      }

      doc.fillColor(PDF_BRAND.ink).font('Helvetica').fontSize(9.2);
      doc.text(desc, leftX + 8, rowY + 1, { width: 270 });
      doc.text(String(item.cantidad), leftX + 286, rowY + 1, { width: 45, align: 'right' });
      doc.text(formatMxn(item.precio_unitario), leftX + 340, rowY + 1, { width: 78, align: 'right' });
      doc.font('Helvetica-Bold');
      doc.text(formatMxn(item.subtotal), leftX + 426, rowY + 1, {
        width: pageWidth - 434,
        align: 'right',
      });

      rowY += h;
      doc
        .moveTo(leftX, rowY - 3)
        .lineTo(leftX + pageWidth, rowY - 3)
        .strokeColor(PDF_BRAND.divider)
        .lineWidth(0.5)
        .stroke();
    });

    // Totals box
    const totalsY = rowY + 12;
    const summaryWidth = 235;
    const summaryX = leftX + pageWidth - summaryWidth;

    const addTotalRow = (label: string, val: string, bold = false, color = '#0f172a') => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10.5 : 9.5).fillColor(color);
      doc.text(sanitizePdfText(label), summaryX, doc.y, { width: 130 });
      doc.text(sanitizePdfText(val), summaryX + 130, doc.y - (bold ? 12 : 11), {
        width: summaryWidth - 130,
        align: 'right',
      });
      doc.moveDown(0.25);
    };

    const loyaltyThreshold = Math.max(
      2,
      Math.min(
        20,
        input.loyaltyThreshold ?? (Number(getSetting('loyalty_threshold', '6')) || 6)
      )
    );

    doc.y = totalsY;
    addTotalRow('Subtotal:', formatMxn(input.subtotal));
    if (input.descuento > 0) {
      addTotalRow(
        input.usoRecompensaLealtad
          ? `Descuento (Lealtad ${loyaltyThreshold}+1):`
          : 'Descuento:',
        `- ${formatMxn(input.descuento)}`,
        false,
        '#047857'
      );
    }
    addTotalRow('TOTAL:', formatMxn(input.total), true, '#0f172a');
    addTotalRow('Monto pagado:', formatMxn(input.montoPagado), true, '#047857');
    if (input.saldoGenerado > 0) {
      addTotalRow('Saldo generado:', formatMxn(input.saldoGenerado), true, '#b91c1c');
    }

    // Payment method & loyalty box on left
    const infoBoxWidth = pageWidth - summaryWidth - 20;
    doc
      .roundedRect(leftX, totalsY, infoBoxWidth, 94, 6)
      .fillAndStroke('#f8fafc', '#cbd5e1');

    doc
      .fillColor('#334155')
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(sanitizePdfText('DETALLE DE PAGO Y LEALTAD'), leftX + 10, totalsY + 8);

    const paymentParts: string[] = [];
    if (input.desglosePago.efectivo > 0)
      paymentParts.push(`Efectivo: ${formatMxn(input.desglosePago.efectivo)}`);
    if (input.desglosePago.tarjeta > 0)
      paymentParts.push(`Tarjeta: ${formatMxn(input.desglosePago.tarjeta)}`);
    if (input.desglosePago.transferencia > 0)
      paymentParts.push(`Transferencia: ${formatMxn(input.desglosePago.transferencia)}`);

    doc
      .font('Helvetica')
      .fontSize(8.8)
      .fillColor('#1e293b')
      .text(
        sanitizePdfText(`Método: ${input.metodoPago.toUpperCase()}`),
        leftX + 10,
        totalsY + 24,
        { width: infoBoxWidth - 20 }
      );
    if (paymentParts.length > 0) {
      doc.text(sanitizePdfText(paymentParts.join('  |  ')), leftX + 10, totalsY + 38, {
        width: infoBoxWidth - 20,
      });
    }

    const loyaltyLine =
      input.recompensaDisponibleActual === 1 || input.contadorLealtadActual >= loyaltyThreshold
        ? `Programa Lealtad ${loyaltyThreshold}+1: ¡RECOMPENSA LISTA! (${loyaltyThreshold + 1}° servicio gratis disponible)`
        : `Programa Lealtad ${loyaltyThreshold}+1: ${input.contadorLealtadActual} de ${loyaltyThreshold} servicios acumulados`;
    doc
      .font('Helvetica-Bold')
      .fillColor('#047857')
      .text(sanitizePdfText(loyaltyLine), leftX + 10, totalsY + 56, {
        width: infoBoxWidth - 20,
      });

    doc
      .font('Helvetica')
      .fillColor(input.saldoPendienteActual > 0 ? '#b91c1c' : '#475569')
      .text(
        sanitizePdfText(`Saldo pendiente total del expediente: ${formatMxn(input.saldoPendienteActual)}`),
        leftX + 10,
        totalsY + 74,
        { width: infoBoxWidth - 20 }
      );

    // Cancellation details banner + bold translucent diagonal watermark when voided
    if (input.cancelado) {
      const boxY = Math.max(totalsY + 106, doc.y + 12);
      doc.save();
      doc.roundedRect(leftX, boxY, pageWidth, 44, 6).fillAndStroke('#fef2f2', '#ef4444');
      doc
        .fillColor('#991b1b')
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text(sanitizePdfText('COMPROBANTE CANCELADO / ANULADO (SIN VALIDEZ DE PAGO)'), leftX + 10, boxY + 8, {
          width: pageWidth - 20,
        });
      doc
        .fillColor('#7f1d1d')
        .font('Helvetica')
        .fontSize(8.5)
        .text(
          sanitizePdfText(
            `Motivo: ${input.canceladoMotivo || 'Cancelado por la administración'}${
              input.canceladoAt ? `   |   Fecha de cancelación: ${input.canceladoAt}` : ''
            }`
          ),
          leftX + 10,
          boxY + 23,
          { width: pageWidth - 20 }
        );
      doc.restore();

      // Diagonal crimson watermark across receipt body
      doc.save();
      doc.fillOpacity(0.16);
      doc.rotate(-32, { origin: [doc.page.width / 2, doc.page.height / 2 - 40] });
      doc
        .fillColor('#dc2626')
        .font('Helvetica-Bold')
        .fontSize(54)
        .text('CANCELADO / ANULADO', 0, doc.page.height / 2 - 70, {
          width: doc.page.width,
          align: 'center',
          lineBreak: false,
        });
      doc.restore();
    }

    // Unified Clinic Footer
    drawUnifiedFooter(doc, {
      leftX,
      pageWidth,
      extraSuffix: 'Comprobante interno de atención podológica (no fiscal)',
    });

    stream.on('finish', () => resolve());
    stream.on('error', (err) => reject(err));
    doc.end();
  });
}
