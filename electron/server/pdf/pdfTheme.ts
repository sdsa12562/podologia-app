import fs from 'fs';
import path from 'path';
import type PDFKit from 'pdfkit';
import { getSetting, getUploadsDir } from '../db';

export const PDF_BRAND = {
  primary: '#047857',
  primaryDark: '#065f46',
  teal: '#0f766e',
  softBg: '#ecfdf5',
  zebraBg: '#f8fafc',
  border: '#cbd5e1',
  divider: '#e2e8f0',
  ink: '#0f172a',
  inkSecondary: '#334155',
  inkMuted: '#64748b',
  footerText: '#64748b',
} as const;

export function sanitizePdfText(value: string): string {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/\u2713|\u2714/g, 'X')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

export function isMinimalPdfStyle(): boolean {
  return getSetting('pdf_style', 'color') === 'minimal';
}

export function getCustomFindingsStyleMap(): Record<string, { label: string; color: string }> {
  const result: Record<string, { label: string; color: string }> = {};
  try {
    const raw = getSetting('podograma_custom_findings_json', '[]');
    const parsed = JSON.parse(raw) as Array<{ type?: string; label?: string; color?: string }>;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item?.type && item?.label) {
          result[item.type] = {
            label: String(item.label),
            color: typeof item.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.color) ? item.color : '#047857',
          };
        }
      }
    }
  } catch {
    // ignore invalid json
  }
  return result;
}

export function resolveClinicLogoPath(): string | null {
  try {
    const customRel = getSetting('custom_logo_path', '').trim();
    if (customRel) {
      const uploadsDir = path.resolve(getUploadsDir());
      const customAbs = path.resolve(uploadsDir, customRel);
      if (customAbs.startsWith(uploadsDir) && fs.existsSync(customAbs)) {
        return customAbs;
      }
    }
  } catch {
    // fallback to bundled logo
  }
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

export function parseSignatureDataUrl(dataUrl: string): Buffer | null {
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!m) return null;
  try {
    return Buffer.from(m[2], 'base64');
  } catch {
    return null;
  }
}

/**
 * Draws the clinic logo framed inside a clean white circle with an optional subtle ring
 * so square JPEG/PNG corners never poke out over colored backgrounds.
 */
export function drawCircularClinicLogo(
  doc: PDFKit.PDFDocument,
  cx: number,
  cy: number,
  radius: number,
  ringColor = '#d1fae5',
  ringWidth = 1.6
): boolean {
  const logoPath = resolveClinicLogoPath();
  if (!logoPath) return false;
  try {
    doc.save();
    doc.circle(cx, cy, radius).fill('#ffffff');
    doc.save();
    doc.circle(cx, cy, radius - 1.2).clip();
    const imgSize = (radius - 1.2) * 2;
    doc.image(logoPath, cx - (radius - 1.2), cy - (radius - 1.2), {
      width: imgSize,
      height: imgSize,
    });
    doc.restore();
    if (ringWidth > 0) {
      doc.circle(cx, cy, radius).strokeColor(ringColor).lineWidth(ringWidth).stroke();
    }
    doc.restore();
    return true;
  } catch {
    return false;
  }
}

/**
 * Draws the unified Cuidando Tus Pies branded header across patient-facing PDFs:
 * rounded emerald card + teal metadata strip + circular framed clinic logo.
 * Returns the recommended next Y position below the header.
 */
export function drawUnifiedClinicHeader(
  doc: PDFKit.PDFDocument,
  opts: {
    leftX: number;
    pageWidth: number;
    subtitle: string;
    rightTop: string;
    rightBottom?: string;
    topY?: number;
  }
): number {
  const topY = opts.topY ?? 30;
  const headerH = 62;
  const rightBoxW = 148;
  const minimal = isMinimalPdfStyle();

  doc.save();
  if (minimal) {
    // Ink-saving minimalist monochrome header for printing
    doc.roundedRect(opts.leftX, topY, opts.pageWidth, headerH, 6).fillAndStroke('#ffffff', '#334155');
    doc
      .moveTo(opts.leftX + opts.pageWidth - rightBoxW, topY + 8)
      .lineTo(opts.leftX + opts.pageWidth - rightBoxW, topY + headerH - 8)
      .strokeColor('#cbd5e1')
      .lineWidth(0.8)
      .stroke();
  } else {
    // Main emerald header card
    doc.roundedRect(opts.leftX, topY, opts.pageWidth, headerH, 8).fill(PDF_BRAND.primary);
    // Subtle teal right-hand metadata block
    doc
      .roundedRect(opts.leftX + opts.pageWidth - rightBoxW, topY, rightBoxW, headerH, 8)
      .fill(PDF_BRAND.teal);
    doc
      .rect(opts.leftX + opts.pageWidth - rightBoxW, topY, 12, headerH)
      .fill(PDF_BRAND.teal);
  }

  const hasLogo = drawCircularClinicLogo(
    doc,
    opts.leftX + 34,
    topY + headerH / 2,
    23,
    minimal ? '#94a3b8' : '#a7f3d0',
    minimal ? 1.0 : 1.5
  );
  const titleX = hasLogo ? opts.leftX + 68 : opts.leftX + 16;
  const titleMaxW = opts.pageWidth - rightBoxW - (titleX - opts.leftX) - 10;

  doc
    .fillColor(minimal ? '#0f172a' : '#ffffff')
    .font('Helvetica-Bold')
    .fontSize(15)
    .text(sanitizePdfText('CUIDANDO TUS PIES'), titleX, topY + 13, { width: titleMaxW });

  doc
    .fillColor(minimal ? '#475569' : '#d1fae5')
    .font('Helvetica-Bold')
    .fontSize(8.5)
    .text(sanitizePdfText(opts.subtitle.toUpperCase()), titleX, topY + 34, { width: titleMaxW });

  // Right metadata block (folio / date)
  doc
    .fillColor(minimal ? '#0f172a' : '#ffffff')
    .font('Helvetica-Bold')
    .fontSize(9.5)
    .text(sanitizePdfText(opts.rightTop), opts.leftX + opts.pageWidth - rightBoxW + 10, topY + 16, {
      width: rightBoxW - 22,
      align: 'right',
    });

  if (opts.rightBottom) {
    doc
      .fillColor(minimal ? '#475569' : '#ccfbf1')
      .font('Helvetica')
      .fontSize(8.3)
      .text(
        sanitizePdfText(opts.rightBottom),
        opts.leftX + opts.pageWidth - rightBoxW + 10,
        topY + 33,
        {
          width: rightBoxW - 22,
          align: 'right',
        }
      );
  }
  doc.restore();

  return topY + headerH + 14;
}

/**
 * Draws a consistent professional signature block with Dinorah's saved signature (when configured).
 */
export function drawUnifiedSignatureBlock(
  doc: PDFKit.PDFDocument,
  opts: {
    leftX: number;
    pageWidth: number;
    y: number;
    profesionalNombre: string;
    caption?: string;
  }
): void {
  const sigWidth = 236;
  const sigX = opts.leftX + (opts.pageWidth - sigWidth) / 2;
  const savedSigDataUrl = getSetting('professional_signature_data_url', '');
  const sigBuf = savedSigDataUrl ? parseSignatureDataUrl(savedSigDataUrl) : null;

  doc.save();
  if (sigBuf) {
    try {
      doc.image(sigBuf, sigX + 43, opts.y - 8, { fit: [150, 42], align: 'center' });
    } catch {
      // ignore invalid image
    }
  }
  doc
    .moveTo(sigX, opts.y + 38)
    .lineTo(sigX + sigWidth, opts.y + 38)
    .strokeColor('#64748b')
    .lineWidth(0.9)
    .stroke();
  doc
    .fillColor(PDF_BRAND.ink)
    .font('Helvetica-Bold')
    .fontSize(9.5)
    .text(sanitizePdfText(opts.profesionalNombre), sigX, opts.y + 44, {
      width: sigWidth,
      align: 'center',
      lineBreak: false,
      ellipsis: true,
    });
  const clinicCedula = getSetting('clinic_cedula', '').trim();
  const defaultCaption = clinicCedula
    ? `Podología Clínica Integral · Céd. Prof. ${clinicCedula}`
    : 'Podología Clínica Integral · Cuidando Tus Pies';
  doc
    .fillColor(PDF_BRAND.inkMuted)
    .font('Helvetica')
    .fontSize(8)
    .text(
      sanitizePdfText(opts.caption || defaultCaption),
      sigX,
      opts.y + 57,
      {
        width: sigWidth,
        align: 'center',
        lineBreak: false,
        ellipsis: true,
      }
    );
  doc.restore();
}

/**
 * Draws the consistent hairline divider + clinic custom footer at the bottom of the page.
 * Temporarily zeroes bottom margin and uses `lineBreak: false` so PDFKit NEVER auto-creates
 * an extra blank trailing page when footerY sits inside the bottom margin band.
 */
export function drawUnifiedFooter(
  doc: PDFKit.PDFDocument,
  opts: {
    leftX: number;
    pageWidth: number;
    extraSuffix?: string;
    bottomOffset?: number;
  }
): void {
  const rawFooter = getSetting('custom_footer', '').trim();
  const customFooter = rawFooter || 'Cuidando Tus Pies · Podología Clínica Integral';
  const text = opts.extraSuffix ? `${customFooter}  |  ${opts.extraSuffix}` : customFooter;
  const footerY = doc.page.height - (opts.bottomOffset ?? 36);

  const prevBottom = doc.page.margins.bottom;
  const prevY = doc.y;
  doc.save();
  doc.page.margins.bottom = 0;
  try {
    doc
      .moveTo(opts.leftX, footerY - 7)
      .lineTo(opts.leftX + opts.pageWidth, footerY - 7)
      .strokeColor(PDF_BRAND.divider)
      .lineWidth(0.7)
      .stroke();
    doc
      .fillColor(PDF_BRAND.footerText)
      .font('Helvetica')
      .fontSize(7.6)
      .text(sanitizePdfText(text), opts.leftX, footerY, {
        width: opts.pageWidth,
        align: 'center',
        lineBreak: false,
        ellipsis: true,
      });
  } finally {
    doc.page.margins.bottom = prevBottom;
    doc.y = prevY;
    doc.restore();
  }
}
