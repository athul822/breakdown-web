/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { RGB } from './image';

/**
 * Generates a clean transparent outline contour image from a source canvas using Sobel operator
 */
export function generateSobelOutline(
  srcCanvas: HTMLCanvasElement,
  threshold: number = 30,
  lineColorHex: string = '#1e293b' // Dark slate
): string {
  const w = srcCanvas.width;
  const h = srcCanvas.height;

  const srcCtx = srcCanvas.getContext('2d')!;
  const srcImgData = srcCtx.getImageData(0, 0, w, h);
  const srcData = srcImgData.data;

  const destCanvas = document.createElement('canvas');
  destCanvas.width = w;
  destCanvas.height = h;
  const destCtx = destCanvas.getContext('2d')!;
  const destImgData = destCtx.createImageData(w, h);
  const destData = destImgData.data;

  // Helper to get pixel luminance
  const getLuminance = (x: number, y: number): number => {
    if (x < 0) x = 0;
    if (x >= w) x = w - 1;
    if (y < 0) y = 0;
    if (y >= h) y = h - 1;
    const idx = (y * w + x) * 4;
    return 0.299 * srcData[idx] + 0.587 * srcData[idx + 1] + 0.114 * srcData[idx + 2];
  };

  // Convert lineColorHex to RGB
  const parseHex = (hex: string) => {
    const clean = hex.replace('#', '');
    return {
      r: parseInt(clean.substring(0, 2), 16) || 0,
      g: parseInt(clean.substring(2, 4), 16) || 0,
      b: parseInt(clean.substring(4, 6), 16) || 0,
    };
  };
  const lineRgb = parseHex(lineColorHex);

  // Sobel convolution kernels
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gX =
        -1 * getLuminance(x - 1, y - 1) +
        1 * getLuminance(x + 1, y - 1) +
        -2 * getLuminance(x - 1, y) +
        2 * getLuminance(x + 1, y) +
        -1 * getLuminance(x - 1, y + 1) +
        1 * getLuminance(x + 1, y + 1);

      const gY =
        -1 * getLuminance(x - 1, y - 1) +
        -2 * getLuminance(x, y - 1) +
        -1 * getLuminance(x + 1, y - 1) +
        1 * getLuminance(x - 1, y + 1) +
        2 * getLuminance(x, y + 1) +
        1 * getLuminance(x + 1, y + 1);

      const magnitude = Math.sqrt(gX * gX + gY * gY);
      const destIdx = (y * w + x) * 4;

      if (magnitude > threshold) {
        // Draw the outline
        destData[destIdx] = lineRgb.r;
        destData[destIdx + 1] = lineRgb.g;
        destData[destIdx + 2] = lineRgb.b;
        destData[destIdx + 3] = 255; // Fully opaque outline
      } else {
        // Transparent background so it can be layered/printed cleanly
        destData[destIdx] = 0;
        destData[destIdx + 1] = 0;
        destData[destIdx + 2] = 0;
        destData[destIdx + 3] = 0;
      }
    }
  }

  destCtx.putImageData(destImgData, 0, 0);
  return destCanvas.toDataURL('image/png');
}

/**
 * Generates a Grayscale/Value Breakdown image
 * Splits the luminance of the image into a specific number of equal value steps (layers)
 */
export function generateValueBreakdown(
  srcCanvas: HTMLCanvasElement,
  levels: number,
  overrideRgbColors?: RGB[]
): {
  canvas: HTMLCanvasElement;
  masks: { levelIdx: number; maskDataUrl: string; pixelCount: number; grayValue: number }[];
} {
  const w = srcCanvas.width;
  const h = srcCanvas.height;

  const srcCtx = srcCanvas.getContext('2d')!;
  const srcImgData = srcCtx.getImageData(0, 0, w, h);
  const srcData = srcImgData.data;

  const destCanvas = document.createElement('canvas');
  destCanvas.width = w;
  destCanvas.height = h;
  const destCtx = destCanvas.getContext('2d')!;
  const destImgData = destCtx.createImageData(w, h);
  const destData = destImgData.data;

  // Track masks for value layers
  const valueCanvases = Array.from({ length: levels }, (_, idx) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    const imgData = ctx.createImageData(w, h);
    // Gray value corresponding to this level (evenly spaced between 0 and 255)
    const grayValue = Math.round((idx / (levels - 1)) * 255);
    const renderColor = overrideRgbColors && overrideRgbColors[idx]
      ? overrideRgbColors[idx]
      : { r: grayValue, g: grayValue, b: grayValue };
    return { canvas: c, ctx, imgData, pixelCount: 0, grayValue, renderColor };
  });

  for (let i = 0; i < srcData.length; i += 4) {
    const r = srcData[i];
    const g = srcData[i + 1];
    const b = srcData[i + 2];
    const a = srcData[i + 3];

    if (a < 10) {
      destData[i] = 0;
      destData[i + 1] = 0;
      destData[i + 2] = 0;
      destData[i + 3] = 0;

      valueCanvases.forEach((vc) => {
        const vData = vc.imgData.data;
        vData[i] = 0;
        vData[i + 1] = 0;
        vData[i + 2] = 0;
        vData[i + 3] = 0;
      });
      continue;
    }

    // Standard luminance conversion
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;

    // Classify into level index
    let levelIdx = Math.floor((luminance / 256) * levels);
    levelIdx = Math.max(0, Math.min(levels - 1, levelIdx));

    const targetColor = valueCanvases[levelIdx].renderColor;

    // Dynamic posterized grayscale image
    destData[i] = targetColor.r;
    destData[i + 1] = targetColor.g;
    destData[i + 2] = targetColor.b;
    destData[i + 3] = 255;

    // Fill the correct value layer
    valueCanvases.forEach((vc, idx) => {
      const vData = vc.imgData.data;
      if (idx === levelIdx) {
        vData[i] = vc.renderColor.r;
        vData[i + 1] = vc.renderColor.g;
        vData[i + 2] = vc.renderColor.b;
        vData[i + 3] = 255;
        vc.pixelCount++;
      } else {
        vData[i] = 0;
        vData[i + 1] = 0;
        vData[i + 2] = 0;
        vData[i + 3] = 0;
      }
    });
  }

  destCtx.putImageData(destImgData, 0, 0);

  const masks = valueCanvases.map((vc, idx) => {
    vc.ctx.putImageData(vc.imgData, 0, 0);
    return {
      levelIdx: idx,
      maskDataUrl: vc.canvas.toDataURL('image/png'),
      pixelCount: vc.pixelCount,
      grayValue: vc.grayValue,
    };
  });

  return { canvas: destCanvas, masks };
}
