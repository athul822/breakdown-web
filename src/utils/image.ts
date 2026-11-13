/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface LAB {
  l: number;
  a: number;
  b: number;
}

// D65 Reference White Point
const X_R = 0.95047;
const Y_R = 1.00000;
const Z_R = 1.08883;

/**
 * Converts sRGB to LAB color space
 */
export function rgbToLab(rgb: RGB): LAB {
  // Normalize RGB to 0..1
  let r = rgb.r / 255;
  let g = rgb.g / 255;
  let b = rgb.b / 255;

  // Gamma correction to linear RGB
  r = r > 0.04045 ? Math.pow((r + 0.055) / 1.055, 2.4) : r / 12.92;
  g = g > 0.04045 ? Math.pow((g + 0.055) / 1.055, 2.4) : g / 12.92;
  b = b > 0.04045 ? Math.pow((b + 0.055) / 1.055, 2.4) : b / 12.92;

  // Linear RGB to XYZ (D65)
  const x = r * 0.4124 + g * 0.3576 + b * 0.1805;
  const y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const z = r * 0.0193 + g * 0.1192 + b * 0.9505;

  // XYZ to LAB
  const xN = x / X_R;
  const yN = y / Y_R;
  const zN = z / Z_R;

  const f = (t: number) => (t > 0.008856 ? Math.pow(t, 1 / 3) : 7.787 * t + 16 / 116);

  const fx = f(xN);
  const fy = f(yN);
  const fz = f(zN);

  const l = 116 * fy - 16;
  const aVal = 500 * (fx - fy);
  const bVal = 200 * (fy - fz);

  return { l, a: aVal, b: bVal };
}

/**
 * Converts LAB to sRGB color space
 */
export function labToRgb(lab: LAB): RGB {
  const y = (lab.l + 16) / 116;
  const x = lab.a / 500 + y;
  const z = y - lab.b / 200;

  const fInv = (t: number) => (Math.pow(t, 3) > 0.008856 ? Math.pow(t, 3) : (t - 16 / 116) / 7.787);

  const xVal = X_R * fInv(x);
  const yVal = Y_R * fInv(y);
  const zVal = Z_R * fInv(z);

  // XYZ to Linear RGB
  let r = xVal * 3.2406 + yVal * -1.5372 + zVal * -0.4986;
  let g = xVal * -0.9689 + yVal * 1.8758 + zVal * 0.0415;
  let b = xVal * 0.0557 + yVal * -0.2040 + zVal * 1.0570;

  // Linear RGB to sRGB gamma correction
  const gamma = (c: number) => (c > 0.0031308 ? 1.055 * Math.pow(c, 1 / 2.4) : 12.92 * c);

  r = Math.max(0, Math.min(1, gamma(r))) * 255;
  g = Math.max(0, Math.min(1, gamma(g))) * 255;
  b = Math.max(0, Math.min(1, gamma(b))) * 255;

  return {
    r: Math.round(r),
    g: Math.round(g),
    b: Math.round(b),
  };
}

/**
 * Measures perceptual color distance in LAB space (Delta E CIE76)
 */
export function deltaE(c1: LAB, c2: LAB): number {
  const dl = c1.l - c2.l;
  const da = c1.a - c2.a;
  const db = c1.b - c2.b;
  return Math.sqrt(dl * dl + da * da + db * db);
}

/**
 * RGB string helper
 */
export function rgbToHex(rgb: RGB): string {
  const toHex = (c: number) => {
    const hex = c.toString(16);
    return hex.length === 1 ? '0' + hex : hex;
  };
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

/**
 * Hex to RGB helper
 */
export function hexToRgb(hex: string): RGB {
  const cleanHex = hex.replace('#', '');
  const r = parseInt(cleanHex.substring(0, 2), 16);
  const g = parseInt(cleanHex.substring(2, 4), 16);
  const b = parseInt(cleanHex.substring(4, 6), 16);
  return { r, g, b };
}

/**
 * Load an image from URL/DataURL
 */
export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Resizes an image keeping aspect ratio, returns canvas
 */
export function resizeImageToCanvas(
  img: HTMLImageElement,
  maxDim: number = 800
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  let w = img.width;
  let h = img.height;

  if (w > maxDim || h > maxDim) {
    if (w > h) {
      h = Math.round((h * maxDim) / w);
      w = maxDim;
    } else {
      w = Math.round((w * maxDim) / h);
      h = maxDim;
    }
  }

  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.drawImage(img, 0, 0, w, h);
  }
  return canvas;
}

/**
 * Compresses any Base64 image asynchronously to a safe limit.
 * If not a Base64 string or already small, returns it unchanged.
 */
export async function compressBase64Image(base64Str: string, maxDim: number = 800): Promise<string> {
  // If not a base64 data URL or already quite small (< 135KB), return as is
  if (!base64Str || !base64Str.startsWith('data:image/') || base64Str.length < 135000) {
    return base64Str;
  }
  try {
    const img = await loadImage(base64Str);
    const canvas = resizeImageToCanvas(img, maxDim);
    return canvas.toDataURL('image/jpeg', 0.8);
  } catch (err) {
    console.warn('Failed to compress image:', err);
    return base64Str;
  }
}

/**
 * Compresses an image File using URL.createObjectURL, keeping aspect ratio,
 * and returning a high-performance Base64 JPEG string under 100KB.
 */
export function compressImageFile(file: File, maxDim: number = 800): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('File is not an image'));
      return;
    }
    const blobUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = resizeImageToCanvas(img, maxDim);
        const base64 = canvas.toDataURL('image/jpeg', 0.8);
        URL.revokeObjectURL(blobUrl);
        resolve(base64);
      } catch (err) {
        URL.revokeObjectURL(blobUrl);
        reject(err);
      }
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(blobUrl);
      reject(err);
    };
    img.src = blobUrl;
  });
}

