import type Database from 'better-sqlite3';

export type SupportedClinicalImageFormat = 'png' | 'jpeg' | 'webp';

export type ImageValidationResult =
  | { valid: true; format: SupportedClinicalImageFormat; width?: number; height?: number }
  | { valid: false; error: string };

/**
 * C16: Validates real binary image signatures and structural headers (PNG, JPEG, WebP)
 * before writing any clinical photo to disk or inserting a visit_photos row.
 * Rejects zero-filled, truncated, corrupt, or MIME-spoofed payloads.
 */
export function validateClinicalImageBuffer(
  buffer: Buffer,
  declaredMime?: string
): ImageValidationResult {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return { valid: false, error: 'El archivo de imagen está vacío o truncado.' };
  }

  let detected: SupportedClinicalImageFormat | null = null;
  let width: number | undefined;
  let height: number | undefined;

  // 1. PNG: 8-byte signature + IHDR chunk (bytes 12..16) + non-zero width & height
  const isPngSig =
    buffer.length >= 33 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;

  if (isPngSig) {
    const chunkLen = buffer.readUInt32BE(8);
    const chunkType = buffer.subarray(12, 16).toString('ascii');
    if (chunkType !== 'IHDR' || chunkLen !== 13) {
      return { valid: false, error: 'La imagen PNG tiene una cabecera IHDR inválida o corrupta.' };
    }
    width = buffer.readUInt32BE(16);
    height = buffer.readUInt32BE(20);
    if (width <= 0 || height <= 0 || width > 25000 || height > 25000) {
      return { valid: false, error: 'La imagen PNG tiene dimensiones inválidas.' };
    }
    detected = 'png';
  }

  // 2. JPEG: SOI (FF D8) + valid marker prefix (FF C0..FE) + non-trivial body + EOI/marker check
  if (!detected && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    const marker = buffer[3];
    if (marker === 0x00 || marker === 0xff) {
      return { valid: false, error: 'La imagen JPEG tiene una cabecera corrupta.' };
    }
    // Check that buffer contains an EOI marker (FF D9) or valid JPEG segment markers
    let hasEoi = false;
    for (let i = buffer.length - 2; i >= 2; i--) {
      if (buffer[i] === 0xff && buffer[i + 1] === 0xd9) {
        hasEoi = true;
        break;
      }
    }
    if (!hasEoi) {
      return { valid: false, error: 'La imagen JPEG está incompleta o truncada (falta marcador EOI).' };
    }
    detected = 'jpeg';
  }

  // 3. WebP: RIFF....WEBP + valid VP8/VP8L/VP8X chunk
  if (
    !detected &&
    buffer.length >= 16 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const riffSize = buffer.readUInt32LE(4);
    const chunk = buffer.subarray(12, 16).toString('ascii');
    if (riffSize < 12 || !['VP8 ', 'VP8L', 'VP8X'].includes(chunk)) {
      return { valid: false, error: 'La imagen WebP tiene una cabecera inválida o corrupta.' };
    }
    detected = 'webp';
  }

  if (!detected) {
    return {
      valid: false,
      error: 'El archivo no corresponde a una imagen válida (JPG, PNG o WebP).',
    };
  }

  if (declaredMime) {
    const normMime = declaredMime.toLowerCase().trim();
    const expectedFormat: SupportedClinicalImageFormat | null =
      normMime === 'image/png'
        ? 'png'
        : normMime === 'image/jpeg' || normMime === 'image/jpg'
          ? 'jpeg'
          : normMime === 'image/webp'
            ? 'webp'
            : null;
    if (expectedFormat && expectedFormat !== detected) {
      return {
        valid: false,
        error: `El contenido binario de la imagen (${detected.toUpperCase()}) no coincide con el formato declarado (${normMime}).`,
      };
    }
  }

  return { valid: true, format: detected, width, height };
}

export type VisitPhotoPolicyResult =
  | { ok: true; visit: { id: number; patient_id: number; anulada: number } }
  | { ok: false; status: number; error: string };

/**
 * C13: Shared visit photo-attachment policy check used by desktop uploads AND Wi-Fi mobile bridge.
 * Verifies the visit exists, belongs to expectedPatientId (when provided), and is NOT voided (`anulada = 1`).
 */
export function assertVisitAcceptsPhotos(
  db: Database.Database,
  visitId: number,
  expectedPatientId?: number
): VisitPhotoPolicyResult {
  const visit = db
    .prepare('SELECT id, patient_id, COALESCE(anulada, 0) AS anulada FROM visits WHERE id = ?')
    .get(visitId) as { id: number; patient_id: number; anulada: number } | undefined;

  if (!visit) {
    return { ok: false, status: 404, error: 'No se encontró la consulta clínica solicitada.' };
  }
  if (expectedPatientId !== undefined && visit.patient_id !== expectedPatientId) {
    return { ok: false, status: 400, error: 'La consulta seleccionada no pertenece a este paciente.' };
  }
  if (visit.anulada === 1) {
    return {
      ok: false,
      status: 409,
      error: 'No se pueden adjuntar fotografías a una consulta clínica que ya fue anulada.',
    };
  }
  return { ok: true, visit };
}
