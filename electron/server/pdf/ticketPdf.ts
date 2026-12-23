import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { getSetting } from '../db';
import type { PatientRecord, PaymentBreakdown, TicketItemRecord } from '../types';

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
}

function sanitizePdfText(value: string): string {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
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

    // Header banner with logo
    doc.rect(leftX, 36, pageWidth, 54).fill('#047857');
    const logoPath = resolveClinicLogoPath();
    const titleX = logoPath ? leftX + 62 : leftX + 14;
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
      .text(sanitizePdfText('CUIDANDO TUS PIES'), titleX, 46);
    doc
      .font('Helvetica')
      .fontSize(10)
      .text(sanitizePdfText('COMPROBANTE DE SERVICIOS Y PRODUCTOS'), titleX, 66);

    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(sanitizePdfText(`Folio: ${input.folio}`), leftX, 50, {
        width: pageWidth - 14,
        align: 'right',
      });
    doc
      .font('Helvetica')
      .fontSize(9)
      .text(sanitizePdfText(`Fecha: ${input.fecha}`), leftX, 66, {
        width: pageWidth - 14,
        align: 'right',
      });

    // Patient metadata
    doc.y = 104;
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10);
    doc.text(
      sanitizePdfText(`Paciente: ${input.patient.apellidos}, ${input.patient.nombres} (Exp. #${input.patient.id})`),
      leftX
    );
    doc.font('Helvetica').fontSize(9).fillColor('#475569');
    doc.text(
      sanitizePdfText(
        `Atendió: ${input.atendidoPor}   |   Teléfono: ${input.patient.telefono || 'Sin registrar'}`
      ),
      leftX
    );

    doc.moveDown(0.7);

    // Table Header
    const tableTop = doc.y;
    doc.rect(leftX, tableTop, pageWidth, 22).fill('#f1f5f9');
    doc.fillColor('#334155').font('Helvetica-Bold').fontSize(9);
    doc.text('CONCEPTO', leftX + 8, tableTop + 6, { width: 270 });
    doc.text('CANT.', leftX + 286, tableTop + 6, { width: 45, align: 'right' });
    doc.text('P. UNIT.', leftX + 340, tableTop + 6, { width: 78, align: 'right' });
    doc.text('SUBTOTAL', leftX + 426, tableTop + 6, { width: pageWidth - 434, align: 'right' });

    let rowY = tableTop + 28;
    doc.font('Helvetica').fontSize(9.5).fillColor('#0f172a');

    for (const item of input.items) {
      const tag = item.item_tipo === 'producto' ? '[Producto] ' : '[Servicio] ';
      const desc = sanitizePdfText(`${tag}${item.descripcion}`);
      const h = Math.max(18, doc.heightOfString(desc, { width: 270 }) + 6);

      doc.text(desc, leftX + 8, rowY, { width: 270 });
      doc.text(String(item.cantidad), leftX + 286, rowY, { width: 45, align: 'right' });
      doc.text(formatMxn(item.precio_unitario), leftX + 340, rowY, { width: 78, align: 'right' });
      doc.text(formatMxn(item.subtotal), leftX + 426, rowY, {
        width: pageWidth - 434,
        align: 'right',
      });

      rowY += h;
      doc
        .moveTo(leftX, rowY - 2)
        .lineTo(leftX + pageWidth, rowY - 2)
        .strokeColor('#e2e8f0')
        .lineWidth(0.6)
        .stroke();
    }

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

    doc.y = totalsY;
    addTotalRow('Subtotal:', formatMxn(input.subtotal));
    if (input.descuento > 0) {
      addTotalRow(
        input.usoRecompensaLealtad ? 'Descuento (Lealtad 6+1):' : 'Descuento:',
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
      input.recompensaDisponibleActual === 1
        ? 'Programa Lealtad 6+1: ¡RECOMPENSA LISTA! (7mo servicio gratis disponible)'
        : `Programa Lealtad 6+1: ${input.contadorLealtadActual} de 6 servicios acumulados`;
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

    // Footer (custom footer from Settings)
    const customFooter = getSetting(
      'custom_footer',
      'Cuidando Tus Pies • Hidalgo del Parral, Chihuahua'
    );
    doc
      .fillColor('#94a3b8')
      .font('Helvetica')
      .fontSize(8)
      .text(
        sanitizePdfText(
          `${customFooter} | Comprobante interno de atención podológica (no fiscal).`
        ),
        leftX,
        doc.page.height - 42,
        { width: pageWidth, align: 'center' }
      );

    stream.on('finish', () => resolve());
    stream.on('error', (err) => reject(err));
    doc.end();
  });
}
