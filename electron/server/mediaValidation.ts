import type Database from 'better-sqlite3';
import zlib from 'zlib';

export type SupportedClinicalImageFormat = 'png' | 'jpeg' | 'webp';

export type ImageValidationResult =
  | { valid: true; format: SupportedClinicalImageFormat; width?: number; height?: number }
  | { valid: false; error: string };

const MAX_CLINICAL_IMAGE_DIM = 12000;
const MAX_PNG_DECOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MB decompression bomb ceiling

const PNG_VALID_BIT_DEPTHS: Record<number, { depths: Set<number>; channels: number }> = {
  0: { depths: new Set([1, 2, 4, 8, 16]), channels: 1 }, // Grayscale
  2: { depths: new Set([8, 16]), channels: 3 }, // Truecolor RGB
  3: { depths: new Set([1, 2, 4, 8]), channels: 1 }, // Indexed-color
  4: { depths: new Set([8, 16]), channels: 2 }, // Grayscale + Alpha
  6: { depths: new Set([8, 16]), channels: 4 }, // Truecolor RGBA
};

function validatePngFull(buffer: Buffer): ImageValidationResult {
  if (buffer.length < 33) {
    return { valid: false, error: 'La imagen PNG está incompleta o truncada.' };
  }

  let offset = 8;
  let chunkIndex = 0;
  let hasIhdr = false;
  let hasIend = false;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let channels = 0;
  const idatChunks: Buffer[] = [];

  while (offset + 12 <= buffer.length) {
    const chunkLen = buffer.readUInt32BE(offset);
    const chunkType = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    const nextOffset = dataEnd + 4; // +4 CRC

    if (chunkLen > 0x7fffffff || nextOffset > buffer.length) {
      return {
        valid: false,
        error: `La imagen PNG está truncada o dañada en el bloque ${chunkType || 'desconocido'}.`,
      };
    }

    if (chunkIndex === 0) {
      if (chunkType !== 'IHDR' || chunkLen !== 13) {
        return { valid: false, error: 'La imagen PNG tiene una cabecera IHDR inválida o corrupta.' };
      }
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer[dataStart + 8];
      colorType = buffer[dataStart + 9];
      const compression = buffer[dataStart + 10];
      const filter = buffer[dataStart + 11];
      interlace = buffer[dataStart + 12];

      if (
        width <= 0 ||
        height <= 0 ||
        width > MAX_CLINICAL_IMAGE_DIM ||
        height > MAX_CLINICAL_IMAGE_DIM
      ) {
        return { valid: false, error: 'La imagen PNG tiene dimensiones inválidas o fuera de límite.' };
      }
      const spec = PNG_VALID_BIT_DEPTHS[colorType];
      if (!spec || !spec.depths.has(bitDepth) || compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) {
        return { valid: false, error: 'La cabecera IHDR del PNG contiene parámetros no válidos.' };
      }
      channels = spec.channels;
      hasIhdr = true;
    } else if (chunkType === 'IDAT') {
      if (chunkLen > 0) {
        idatChunks.push(buffer.subarray(dataStart, dataEnd));
      }
    } else if (chunkType === 'IEND') {
      if (chunkLen !== 0) {
        return { valid: false, error: 'El bloque IEND del PNG está corrupto.' };
      }
      hasIend = true;
      break;
    }

    offset = nextOffset;
    chunkIndex++;
  }

  if (!hasIhdr) {
    return { valid: false, error: 'Falta la cabecera IHDR en la imagen PNG.' };
  }
  if (idatChunks.length === 0) {
    return {
      valid: false,
      error: 'La imagen PNG no contiene datos de píxeles (falta bloque IDAT).',
    };
  }
  if (!hasIend) {
    return {
      valid: false,
      error: 'La imagen PNG está truncada (falta bloque final IEND).',
    };
  }

  const rowBytes = Math.ceil((width * channels * bitDepth) / 8);
  const expectedScanlineBytes = height * (1 + rowBytes);
  if (expectedScanlineBytes > MAX_PNG_DECOMPRESSED_BYTES) {
    return {
      valid: false,
      error: 'La imagen PNG excede el tamaño máximo decodificado permitido.',
    };
  }

  const concatenatedIdat = Buffer.concat(idatChunks);
  if (concatenatedIdat.length === 0) {
    return { valid: false, error: 'La imagen PNG contiene un bloque IDAT vacío.' };
  }

  let inflated: Buffer;
  try {
    const maxOutputLength = Math.min(
      MAX_PNG_DECOMPRESSED_BYTES,
      Math.max(expectedScanlineBytes + 4096, 65536)
    );
    inflated = zlib.inflateSync(concatenatedIdat, { maxOutputLength });
  } catch {
    return {
      valid: false,
      error: 'Los datos de imagen PNG (IDAT) están corruptos o no se pueden descomprimir.',
    };
  }

  if (interlace === 0) {
    if (inflated.length < expectedScanlineBytes) {
      return {
        valid: false,
        error: 'La imagen PNG está truncada (los píxeles descomprimidos están incompletos).',
      };
    }
  } else if (inflated.length < 2) {
    return { valid: false, error: 'La imagen PNG entrelazada no contiene píxeles válidos.' };
  }

  return { valid: true, format: 'png', width, height };
}

function validateJpegFull(buffer: Buffer): ImageValidationResult {
  if (buffer.length < 16 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return { valid: false, error: 'La imagen JPEG está incompleta o corrupta.' };
  }

  let offset = 2;
  let hasSof = false;
  let hasSosPayload = false;
  let hasEoi = false;
  let width = 0;
  let height = 0;

  while (offset < buffer.length) {
    // Advance to next marker 0xFF
    if (buffer[offset] !== 0xff) {
      return { valid: false, error: 'La estructura de marcadores JPEG es inválida.' };
    }
    while (offset < buffer.length && buffer[offset] === 0xff) {
      offset++;
    }
    if (offset >= buffer.length) break;

    const marker = buffer[offset++];

    if (marker === 0xd9) {
      // EOI
      hasEoi = true;
      break;
    }
    if (marker === 0x00 || marker === 0xd8) {
      return { valid: false, error: 'La imagen JPEG contiene un marcador corrupto.' };
    }
    // Standalone restart / TEM markers (no length payload)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }

    if (offset + 2 > buffer.length) {
      return { valid: false, error: 'La imagen JPEG está truncada en un encabezado de segmento.' };
    }
    const segLen = buffer.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buffer.length) {
      return { valid: false, error: 'La imagen JPEG tiene un segmento truncado o inválido.' };
    }

    // SOF0..SOF15 (excluding DHT 0xC4, JPG 0xC8, DAC 0xCC)
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof) {
      if (segLen < 8) {
        return { valid: false, error: 'El bloque SOF del JPEG es inválido.' };
      }
      height = buffer.readUInt16BE(offset + 3);
      width = buffer.readUInt16BE(offset + 5);
      if (
        width <= 0 ||
        height <= 0 ||
        width > MAX_CLINICAL_IMAGE_DIM ||
        height > MAX_CLINICAL_IMAGE_DIM
      ) {
        return { valid: false, error: 'La imagen JPEG tiene dimensiones inválidas.' };
      }
      hasSof = true;
    }

    offset += segLen;

    if (marker === 0xda) {
      // SOS: scan entropy-coded data until non-stuffed marker
      const scanStart = offset;
      while (offset < buffer.length) {
        if (buffer[offset] === 0xff) {
          if (offset + 1 >= buffer.length) {
            return { valid: false, error: 'La imagen JPEG está truncada durante los datos de imagen.' };
          }
          const nextByte = buffer[offset + 1];
          if (nextByte === 0x00) {
            // Byte-stuffed 0xFF inside entropy data
            offset += 2;
            continue;
          }
          if (nextByte >= 0xd0 && nextByte <= 0xd7) {
            // RSTn marker inside scan
            offset += 2;
            continue;
          }
          if (nextByte === 0xff) {
            offset += 1;
            continue;
          }
          // Found real next marker (e.g. EOI 0xD9 or next progressive SOS 0xDA)
          if (offset > scanStart) {
            hasSosPayload = true;
          }
          break;
        }
        offset++;
      }
    }
  }

  if (!hasSof) {
    return { valid: false, error: 'La imagen JPEG no contiene un marco de imagen SOF válido.' };
  }
  if (!hasSosPayload) {
    return { valid: false, error: 'La imagen JPEG no contiene datos de píxeles (SOS vacío).' };
  }
  if (!hasEoi) {
    return { valid: false, error: 'La imagen JPEG está incompleta o truncada (falta marcador EOI).' };
  }

  return { valid: true, format: 'jpeg', width, height };
}

function validateWebpFull(buffer: Buffer): ImageValidationResult {
  if (
    buffer.length < 20 ||
    buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    return { valid: false, error: 'La imagen WebP tiene una cabecera RIFF/WEBP inválida.' };
  }

  const riffSize = buffer.readUInt32LE(4);
  const expectedTotal = riffSize + 8;
  if (riffSize < 12 || expectedTotal > buffer.length) {
    return { valid: false, error: 'La imagen WebP está truncada (tamaño RIFF incompleto).' };
  }

  const firstChunkType = buffer.subarray(12, 16).toString('ascii');
  const firstChunkSize = buffer.readUInt32LE(16);
  const firstDataStart = 20;
  const firstDataEnd = firstDataStart + firstChunkSize;
  if (firstChunkSize === 0 || firstDataEnd > expectedTotal || firstDataEnd > buffer.length) {
    return { valid: false, error: 'El bloque de datos WebP está truncado o vacío.' };
  }

  let width = 0;
  let height = 0;

  if (firstChunkType === 'VP8 ') {
    if (firstChunkSize < 10) {
      return { valid: false, error: 'El bitstream VP8 de WebP es demasiado corto.' };
    }
    // Check VP8 keyframe start code 0x9D 0x01 0x2A
    if (
      buffer[firstDataStart + 3] !== 0x9d ||
      buffer[firstDataStart + 4] !== 0x01 ||
      buffer[firstDataStart + 5] !== 0x2a
    ) {
      return { valid: false, error: 'El bitstream VP8 de WebP no contiene un cuadro clave válido.' };
    }
    width = buffer.readUInt16LE(firstDataStart + 6) & 0x3fff;
    height = buffer.readUInt16LE(firstDataStart + 8) & 0x3fff;
  } else if (firstChunkType === 'VP8L') {
    if (firstChunkSize < 5 || buffer[firstDataStart] !== 0x2f) {
      return { valid: false, error: 'El bitstream VP8L (sin pérdida) de WebP es inválido.' };
    }
    const bits = buffer.readUInt32LE(firstDataStart + 1);
    width = (bits & 0x3fff) + 1;
    height = ((bits >> 14) & 0x3fff) + 1;
  } else if (firstChunkType === 'VP8X') {
    if (firstChunkSize < 10) {
      return { valid: false, error: 'La cabecera VP8X de WebP está truncada.' };
    }
    width =
      1 +
      (buffer[firstDataStart + 4] |
        (buffer[firstDataStart + 5] << 8) |
        (buffer[firstDataStart + 6] << 16));
    height =
      1 +
      (buffer[firstDataStart + 7] |
        (buffer[firstDataStart + 8] << 8) |
        (buffer[firstDataStart + 9] << 16));

    // Verify at least one non-empty image bitstream chunk follows VP8X
    let off = firstDataEnd + (firstChunkSize % 2);
    let hasImageChunk = false;
    while (off + 8 <= expectedTotal && off + 8 <= buffer.length) {
      const cType = buffer.subarray(off, off + 4).toString('ascii');
      const cSize = buffer.readUInt32LE(off + 4);
      const cEnd = off + 8 + cSize;
      if (cEnd > expectedTotal || cEnd > buffer.length) {
        return { valid: false, error: 'La imagen WebP extendida (VP8X) contiene un bloque truncado.' };
      }
      if ((cType === 'VP8 ' || cType === 'VP8L' || cType === 'ANMF') && cSize > 0) {
        hasImageChunk = true;
      }
      off = cEnd + (cSize % 2);
    }
    if (!hasImageChunk) {
      return { valid: false, error: 'La imagen WebP extendida (VP8X) no contiene datos de imagen.' };
    }
  } else {
    return { valid: false, error: 'La imagen WebP tiene un tipo de bloque no soportado.' };
  }

  if (
    width <= 0 ||
    height <= 0 ||
    width > MAX_CLINICAL_IMAGE_DIM ||
    height > MAX_CLINICAL_IMAGE_DIM
  ) {
    return { valid: false, error: 'La imagen WebP tiene dimensiones inválidas.' };
  }

  return { valid: true, format: 'webp', width, height };
}

/**
 * C16: Full structural & decoded payload validation for clinical images (PNG, JPEG, WebP)
 * before writing any clinical photo to disk or inserting a visit_photos row.
 * Rejects zero-filled, header-only, truncated, pixel-less, decompression-bomb, or MIME-spoofed payloads.
 */
export function validateClinicalImageBuffer(
  buffer: Buffer,
  declaredMime?: string
): ImageValidationResult {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    return { valid: false, error: 'El archivo de imagen está vacío o truncado.' };
  }

  let result: ImageValidationResult;

  const isPngSig =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;

  if (isPngSig) {
    result = validatePngFull(buffer);
  } else if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    result = validateJpegFull(buffer);
  } else if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    result = validateWebpFull(buffer);
  } else {
    return {
      valid: false,
      error: 'El archivo no corresponde a una imagen válida (JPG, PNG o WebP).',
    };
  }

  if (!result.valid) {
    return result;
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
    if (expectedFormat && expectedFormat !== result.format) {
      return {
        valid: false,
        error: `El contenido binario de la imagen (${result.format.toUpperCase()}) no coincide con el formato declarado (${normMime}).`,
      };
    }
  }

  return result;
}

export type PhotoConsentStatus = 'permitted' | 'declined' | 'unknown';

/**
 * Resolves the effective clinical photo permission for a patient / consultation using
 * 3-state semantics:
 * - 'permitted': explicit digital consent authorized clinical photos (autoriza_fotos = 1)
 * - 'declined': explicit digital consent declined clinical photos (autoriza_fotos = 0)
 * - 'unknown': historical / scanned consent or legacy patient without structured digital flag
 *
 * When a patient signs a newer digital consent after a visit was created, the newer consent
 * prevails so a patient who later grants (or revokes) permission takes effect cleanly.
 */
export function resolveEffectivePhotoConsentStatus(
  db: Database.Database,
  patientId: number,
  visitConsentDocId?: number | null
): PhotoConsentStatus {
  const latestDigitalConsent = db
    .prepare(
      `SELECT id, autoriza_fotos
       FROM documents
       WHERE patient_id = ?
         AND tipo = 'consentimiento'
         AND firmado_digitalmente = 1
         AND autoriza_fotos IS NOT NULL
       ORDER BY id DESC
       LIMIT 1`
    )
    .get(patientId) as { id: number; autoriza_fotos: number } | undefined;

  let effectiveFlag: number | null = null;

  if (visitConsentDocId && Number.isInteger(visitConsentDocId) && visitConsentDocId > 0) {
    const visitConsent = db
      .prepare(
        `SELECT id, autoriza_fotos
         FROM documents
         WHERE id = ?
           AND patient_id = ?
           AND tipo = 'consentimiento'
           AND firmado_digitalmente = 1
           AND autoriza_fotos IS NOT NULL
         LIMIT 1`
      )
      .get(visitConsentDocId, patientId) as { id: number; autoriza_fotos: number } | undefined;

    if (latestDigitalConsent && (!visitConsent || latestDigitalConsent.id >= visitConsent.id)) {
      effectiveFlag = latestDigitalConsent.autoriza_fotos;
    } else if (visitConsent) {
      effectiveFlag = visitConsent.autoriza_fotos;
    }
  } else if (latestDigitalConsent) {
    effectiveFlag = latestDigitalConsent.autoriza_fotos;
  }

  if (effectiveFlag === 0) return 'declined';
  if (effectiveFlag === 1) return 'permitted';
  return 'unknown';
}

export type VisitPhotoPolicyResult =
  | {
      ok: true;
      visit: {
        id: number;
        patient_id: number;
        anulada: number;
        consent_document_id?: number | null;
        foto_consent_status?: PhotoConsentStatus | null;
      };
    }
  | { ok: false; status: number; error: string };

/**
 * C13 + v1.6.16: Shared visit photo-attachment policy check used by desktop uploads,
 * photo comparisons AND Wi-Fi mobile bridge.
 * Verifies the visit exists, belongs to expectedPatientId (when provided), is NOT voided
 * (`anulada = 1`), and respects explicit photo consent (`autoriza_fotos = 0` -> HTTP 403).
 */
export function assertVisitAcceptsPhotos(
  db: Database.Database,
  visitId: number,
  expectedPatientId?: number
): VisitPhotoPolicyResult {
  const visit = db
    .prepare(
      `SELECT id, patient_id, COALESCE(anulada, 0) AS anulada,
              consent_document_id, foto_consent_status
       FROM visits WHERE id = ?`
    )
    .get(visitId) as
    | {
        id: number;
        patient_id: number;
        anulada: number;
        consent_document_id: number | null;
        foto_consent_status: PhotoConsentStatus | null;
      }
    | undefined;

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

  const effectiveConsent = resolveEffectivePhotoConsentStatus(
    db,
    visit.patient_id,
    visit.consent_document_id
  );
  if (
    effectiveConsent === 'declined' ||
    (effectiveConsent === 'unknown' && visit.foto_consent_status === 'declined')
  ) {
    return {
      ok: false,
      status: 403,
      error:
        'El paciente no autorizó fotografías clínicas en su carta de consentimiento. Firma una nueva carta con autorización de fotos para adjuntar imágenes.',
    };
  }

  return { ok: true, visit };
}
