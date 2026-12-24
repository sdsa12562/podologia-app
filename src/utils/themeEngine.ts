import type { AccentColor } from '../types';

export interface AccentPresetMeta {
  id: Exclude<AccentColor, 'custom'>;
  label: string;
  desc: string;
  swatch: string;
}

export const ACCENT_PRESETS: AccentPresetMeta[] = [
  { id: 'emerald', label: 'Esmeralda', desc: 'Verde clínico', swatch: '#059669' },
  { id: 'turquoise', label: 'Turquesa Logo', desc: 'Tono del logotipo', swatch: '#0d9488' },
  { id: 'blue', label: 'Azul Clínico', desc: 'Sereno y médico', swatch: '#0284c7' },
  { id: 'sage', label: 'Salvia Suave', desc: 'Orgánico y calmo', swatch: '#3f734f' },
  { id: 'rose', label: 'Palo de Rosa', desc: 'Cálido y elegante', swatch: '#be185d' },
  { id: 'lavender', label: 'Lavanda', desc: 'Suave y moderno', swatch: '#6d28d9' },
  { id: 'terracotta', label: 'Terracota', desc: 'Cálido y natural', swatch: '#b45309' },
];

const CUSTOM_ACCENT_VAR_NAMES = [
  '--acc-50',
  '--acc-100',
  '--acc-200',
  '--acc-300',
  '--acc-400',
  '--acc-500',
  '--acc-600',
  '--acc-700',
  '--acc-800',
  '--acc-900',
  '--acc-dark-50',
  '--acc-dark-100',
  '--acc-dark-border',
  '--acc-dark-text-strong',
  '--acc-dark-text-mid',
];

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const cleaned = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return { r: 5, g: 150, b: 105 };
  }
  return {
    r: parseInt(cleaned.slice(0, 2), 16),
    g: parseInt(cleaned.slice(2, 4), 16),
    b: parseInt(cleaned.slice(4, 6), 16),
  };
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) {
    return { h: 0, s: 0, l: l * 100 };
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  switch (max) {
    case rn:
      h = (gn - bn) / d + (gn < bn ? 6 : 0);
      break;
    case gn:
      h = (bn - rn) / d + 2;
      break;
    default:
      h = (rn - gn) / d + 4;
      break;
  }
  return { h: Math.round(h * 60), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    r1 = c;
    g1 = x;
  } else if (h < 120) {
    r1 = x;
    g1 = c;
  } else if (h < 180) {
    g1 = c;
    b1 = x;
  } else if (h < 240) {
    g1 = x;
    b1 = c;
  } else if (h < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

function hslHex(h: number, s: number, l: number): string {
  const { r, g, b } = hslToRgb(h, s, l);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Applies either a curated CSS preset or dynamically derives contrast-safe
 * Day & Night CSS custom properties from a user-selected hex color.
 */
export function applyAccentPalette(accent: AccentColor = 'emerald', customHex = '#059669'): void {
  const root = document.documentElement;
  root.dataset.accent = accent;

  if (accent !== 'custom') {
    for (const varName of CUSTOM_ACCENT_VAR_NAMES) {
      root.style.removeProperty(varName);
    }
    return;
  }

  const rgb = hexToRgb(customHex);
  const { h, s } = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const sat = Math.max(22, Math.min(82, s));
  const softSat = Math.max(18, Math.min(72, sat));

  // Derive accessible shades for Day Mode (white text on 600/700/800 stays crisp)
  const c50 = hslHex(h, Math.min(softSat, 65), 96);
  const c100 = hslHex(h, Math.min(softSat, 68), 91);
  const c200 = hslHex(h, Math.min(softSat, 66), 82);
  const c300 = hslHex(h, Math.min(softSat, 64), 68);
  const c400 = hslHex(h, Math.min(sat, 72), 54);
  const c500 = hslHex(h, sat, 45);
  const c600 = hslHex(h, sat, 39);
  const c700 = hslHex(h, Math.min(sat + 4, 85), 32);
  const c800 = hslHex(h, Math.min(sat + 6, 86), 26);
  const c900 = hslHex(h, Math.min(sat + 6, 86), 20);

  // Dark mode tinted surfaces & legible text
  const darkBase50 = hslToRgb(h, Math.min(sat, 62), 24);
  const darkBase100 = hslToRgb(h, Math.min(sat, 65), 30);
  const darkBorder = hslToRgb(h, Math.min(sat, 76), 62);
  const darkTextStrong = hslHex(h, Math.min(sat, 75), 86);
  const darkTextMid = hslHex(h, Math.min(sat, 78), 74);

  const vars: Record<string, string> = {
    '--acc-50': c50,
    '--acc-100': c100,
    '--acc-200': c200,
    '--acc-300': c300,
    '--acc-400': c400,
    '--acc-500': c500,
    '--acc-600': c600,
    '--acc-700': c700,
    '--acc-800': c800,
    '--acc-900': c900,
    '--acc-dark-50': `rgba(${darkBase50.r}, ${darkBase50.g}, ${darkBase50.b}, 0.44)`,
    '--acc-dark-100': `rgba(${darkBase100.r}, ${darkBase100.g}, ${darkBase100.b}, 0.56)`,
    '--acc-dark-border': `rgba(${darkBorder.r}, ${darkBorder.g}, ${darkBorder.b}, 0.48)`,
    '--acc-dark-text-strong': darkTextStrong,
    '--acc-dark-text-mid': darkTextMid,
  };

  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
  }
}

export function getPrimaryAccentSwatch(accent: AccentColor = 'emerald', customHex = '#059669'): string {
  if (accent === 'custom') {
    return /^#[0-9a-fA-F]{6}$/.test(customHex) ? customHex : '#059669';
  }
  return ACCENT_PRESETS.find((p) => p.id === accent)?.swatch ?? '#059669';
}

export function getFirstName(fullName?: string | null): string {
  const cleaned = (fullName || '').trim();
  if (!cleaned) return '';
  const first = cleaned.split(/\s+/)[0] || '';
  return first;
}

export function getTimeOfDayGreeting(fullName?: string | null): string {
  const hour = new Date().getHours();
  const base =
    hour < 12 ? 'Buenos días' : hour < 19 ? 'Buenas tardes' : 'Buenas noches';
  const first = getFirstName(fullName);
  return first ? `${base}, ${first}` : base;
}

/**
 * Center-crops an uploaded image into a crisp square (or circular PNG for logos).
 */
export function cropImageToSquareDataUrl(
  file: File,
  opts?: { size?: number; circular?: boolean; mime?: 'image/png' | 'image/jpeg' }
): Promise<string> {
  const size = opts?.size ?? 320;
  const circular = opts?.circular ?? false;
  const mime = circular ? 'image/png' : opts?.mime ?? 'image/jpeg';

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('El archivo seleccionado no es una imagen válida.'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('No se pudo procesar la imagen en este equipo.'));
          return;
        }
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;

        if (circular) {
          ctx.clearRect(0, 0, size, size);
          ctx.save();
          ctx.beginPath();
          ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
          ctx.closePath();
          ctx.clip();
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          ctx.restore();
        } else {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, size, size);
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        }

        resolve(canvas.toDataURL(mime, mime === 'image/jpeg' ? 0.9 : undefined));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Resizes a background image to a lightweight max-width JPEG data URL for fast offline rendering.
 */
export function compressBackgroundImageDataUrl(file: File, maxWidth = 1440): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('El archivo seleccionado no es una imagen válida.'));
      img.onload = () => {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('No se pudo procesar la imagen.'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.84));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}
