/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { RGB, LAB, rgbToLab, rgbToHex } from './image';

export interface Point {
  x: number;
  y: number;
}

export interface Swatch {
  id: string; // Row-col string e.g. "11", "12", or "Swatch 1"
  corners: Point[]; // 4 corners: [TL, TR, BR, BL]
  bounds: { x: number; y: number; width: number; height: number };
  representativeColor: {
    rgb: [number, number, number];
    hex: string;
    hsv: [number, number, number];
    lab: [number, number, number];
  };
  profile: {
    dominantColor: string;
    averageColor: string;
    medianColor: string;
    lightestColor: string;
    darkestColor: string;
    colorVariance: number;
  };
  type?: 'base' | 'mixed';
  recipe?: {
    colorId: string;
    percentage: number;
  }[];
}

export interface PaletteExtractionResult {
  swatches: Swatch[];
  imageWidth: number;
  imageHeight: number;
  processingTime: number;
  warnings: string[];
}

/**
 * Converts sRGB to HSV
 */
export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  const s = max === 0 ? 0 : d / max;
  const v = max;

  if (max !== min) {
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [Math.round(h * 360), Math.round(s * 100), Math.round(v * 100)];
}

/**
 * Robust Browser-Side Computer Vision Swatch Extractor
 */
export function extractSwatchPalette(
  img: HTMLImageElement,
  options: {
    workingResolution?: number;
    borderRemovalPercentage?: number; // e.g. 10 (which means shrink inward by 10%)
    edgeThreshold?: number; // Sobel edge threshold (0-255)
    minAreaPercentage?: number; // e.g. 0.1%
    maxAreaPercentage?: number; // e.g. 20%
    customSwatchesOnly?: Swatch[]; // If provided, skip auto-detection and just re-sample these custom swatches
  } = {}
): PaletteExtractionResult {
  const startTime = performance.now();
  const warnings: string[] = [];

  const workingResolution = options.workingResolution || 1000;
  const shrinkPercentage = options.borderRemovalPercentage !== undefined ? options.borderRemovalPercentage : 10;
  const edgeThreshold = options.edgeThreshold || 25;
  const minAreaPct = options.minAreaPercentage || 0.15;
  const maxAreaPct = options.maxAreaPercentage || 15;

  const originalWidth = img.naturalWidth || img.width;
  const originalHeight = img.naturalHeight || img.height;

  // Scale down for ultra-fast processing (<100ms)
  const scale = Math.min(1.0, workingResolution / Math.max(originalWidth, originalHeight));
  const workingWidth = Math.round(originalWidth * scale);
  const workingHeight = Math.round(originalHeight * scale);

  // Setup original resolution canvas for high-accuracy sampling
  const highResCanvas = document.createElement('canvas');
  highResCanvas.width = originalWidth;
  highResCanvas.height = originalHeight;
  const hrCtx = highResCanvas.getContext('2d', { willReadFrequently: true });
  if (!hrCtx) {
    throw new Error('Could not create high-resolution 2D canvas context.');
  }
  hrCtx.drawImage(img, 0, 0);

  // If we are just re-sampling manually corrected/defined swatches, bypass auto-detection
  if (options.customSwatchesOnly && options.customSwatchesOnly.length > 0) {
    const swatches = options.customSwatchesOnly.map((sw, idx) => {
      const cornersInHighRes = sw.corners;
      const sampled = sampleSwatchRepresentativeColor(hrCtx, cornersInHighRes, originalWidth, originalHeight, shrinkPercentage);
      return {
        ...sw,
        representativeColor: sampled.color,
        profile: sampled.profile,
      };
    });

    return {
      swatches,
      imageWidth: originalWidth,
      imageHeight: originalHeight,
      processingTime: Math.round(performance.now() - startTime),
      warnings,
    };
  }

  // --- AUTO-DETECTION PIPELINE ---

  // Draw working resolution image
  const workingCanvas = document.createElement('canvas');
  workingCanvas.width = workingWidth;
  workingCanvas.height = workingHeight;
  const workCtx = workingCanvas.getContext('2d');
  if (!workCtx) {
    throw new Error('Could not create working-resolution 2D canvas context.');
  }
  workCtx.drawImage(img, 0, 0, workingWidth, workingHeight);
  const workImgData = workCtx.getImageData(0, 0, workingWidth, workingHeight);
  const workData = workImgData.data;

  // 1. Image Preparation: Grayscale
  const gray = new Uint8Array(workingWidth * workingHeight);
  for (let i = 0; i < workData.length; i += 4) {
    const r = workData[i];
    const g = workData[i + 1];
    const b = workData[i + 2];
    gray[i >> 2] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }

  // 2. Preprocessing: Gaussian Blur (Separable 5x5 filter: [1, 4, 6, 4, 1] / 16)
  const blurred = gaussianBlurGrayscale(gray, workingWidth, workingHeight);

  // 3. Swatch Detection: Sobel Edge Filtering
  const edgeMask = new Uint8Array(workingWidth * workingHeight);
  for (let y = 1; y < workingHeight - 1; y++) {
    for (let x = 1; x < workingWidth - 1; x++) {
      const idx = y * workingWidth + x;

      // Sobel kernels
      const gX =
        -1 * blurred[idx - workingWidth - 1] +
        1 * blurred[idx - workingWidth + 1] +
        -2 * blurred[idx - 1] +
        2 * blurred[idx + 1] +
        -1 * blurred[idx + workingWidth - 1] +
        1 * blurred[idx + workingWidth + 1];

      const gY =
        -1 * blurred[idx - workingWidth - 1] +
        -2 * blurred[idx - workingWidth] +
        -1 * blurred[idx - workingWidth + 1] +
        1 * blurred[idx + workingWidth - 1] +
        2 * blurred[idx + workingWidth] +
        1 * blurred[idx + workingWidth + 1];

      const magnitude = Math.sqrt(gX * gX + gY * gY);
      edgeMask[idx] = magnitude > edgeThreshold ? 255 : 0;
    }
  }

  // Morphological Dilation on the Edge Mask to seal small boundary gaps (water-tight)
  const dilatedEdges = dilateBinary(edgeMask, workingWidth, workingHeight);

  // 4. Background Elimination & Swatch Isolation: Border Flood Fill
  // Mark all background pixels connected to the image boundaries
  const visited = new Uint8Array(workingWidth * workingHeight);
  const queue: number[] = [];

  // Enqueue all boundary pixels where edge is 0
  for (let x = 0; x < workingWidth; x++) {
    const topIdx = x;
    const botIdx = (workingHeight - 1) * workingWidth + x;
    if (dilatedEdges[topIdx] === 0) {
      queue.push(topIdx);
      visited[topIdx] = 1;
    }
    if (dilatedEdges[botIdx] === 0) {
      queue.push(botIdx);
      visited[botIdx] = 1;
    }
  }
  for (let y = 0; y < workingHeight; y++) {
    const leftIdx = y * workingWidth;
    const rightIdx = y * workingWidth + (workingWidth - 1);
    if (dilatedEdges[leftIdx] === 0) {
      queue.push(leftIdx);
      visited[leftIdx] = 1;
    }
    if (dilatedEdges[rightIdx] === 0) {
      queue.push(rightIdx);
      visited[rightIdx] = 1;
    }
  }

  // BFS Flood Fill from outer border
  let qHead = 0;
  while (qHead < queue.length) {
    const idx = queue[qHead++];
    const x = idx % workingWidth;
    const y = Math.floor(idx / workingWidth);

    // 4-Neighbors
    const neighbors = [
      { nx: x - 1, ny: y },
      { nx: x + 1, ny: y },
      { nx: x, ny: y - 1 },
      { nx: x, ny: y + 1 },
    ];

    for (const { nx, ny } of neighbors) {
      if (nx >= 0 && nx < workingWidth && ny >= 0 && ny < workingHeight) {
        const nIdx = ny * workingWidth + nx;
        if (dilatedEdges[nIdx] === 0 && visited[nIdx] === 0) {
          visited[nIdx] = 1;
          queue.push(nIdx);
        }
      }
    }
  }

  // 5. Connected Component Analysis on Swatch Interiors
  // Find components of remaining unvisited 0-pixels
  const swatchesDrafts: { corners: Point[]; area: number }[] = [];
  const minArea = workingWidth * workingHeight * (minAreaPct / 100);
  const maxArea = workingWidth * workingHeight * (maxAreaPct / 100);

  const componentVisited = new Uint8Array(workingWidth * workingHeight);

  for (let y = 0; y < workingHeight; y++) {
    for (let x = 0; x < workingWidth; x++) {
      const idx = y * workingWidth + x;
      if (dilatedEdges[idx] === 0 && visited[idx] === 0 && componentVisited[idx] === 0) {
        // Found a candidate swatch interior!
        const compPixels: Point[] = [];
        const compQueue: number[] = [idx];
        componentVisited[idx] = 1;

        let compHead = 0;
        let minX = x, maxX = x, minY = y, maxY = y;

        while (compHead < compQueue.length) {
          const cIdx = compQueue[compHead++];
          const cx = cIdx % workingWidth;
          const cy = Math.floor(cIdx / workingWidth);

          compPixels.push({ x: cx, y: cy });

          minX = Math.min(minX, cx);
          maxX = Math.max(maxX, cx);
          minY = Math.min(minY, cy);
          maxY = Math.max(maxY, cy);

          // 4-Neighbors
          const neighbors = [
            { nx: cx - 1, ny: cy },
            { nx: cx + 1, ny: cy },
            { nx: cx, ny: cy - 1 },
            { nx: cx, ny: cy + 1 },
          ];

          for (const { nx, ny } of neighbors) {
            if (nx >= 0 && nx < workingWidth && ny >= 0 && ny < workingHeight) {
              const nIdx = ny * workingWidth + nx;
              if (dilatedEdges[nIdx] === 0 && visited[nIdx] === 0 && componentVisited[nIdx] === 0) {
                componentVisited[nIdx] = 1;
                compQueue.push(nIdx);
              }
            }
          }
        }

        const area = compPixels.length;
        if (area >= minArea && area <= maxArea) {
          const width = maxX - minX + 1;
          const height = maxY - minY + 1;
          const solidity = area / (width * height);

          // We expect clean rectangular swatches to be reasonably solid (e.g. solidity > 0.45)
          if (solidity > 0.45) {
            // Find 4 corners via extreme diagonal projections
            const corners = findFourCorners(compPixels);
            swatchesDrafts.push({ corners, area });
          }
        }
      }
    }
  }

  // Scale corners back to Original High-Res Coordinates
  const scaledSwatches: { corners: Point[]; bounds: { x: number; y: number; width: number; height: number } }[] = [];
  for (const draft of swatchesDrafts) {
    const highResCorners = draft.corners.map((pt) => ({
      x: Math.round(pt.x / scale),
      y: Math.round(pt.y / scale),
    }));

    // Compute bounding box
    const xs = highResCorners.map((p) => p.x);
    const ys = highResCorners.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    scaledSwatches.push({
      corners: highResCorners,
      bounds: {
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
      },
    });
  }

  // Sort swatches stably (row by row, left-to-right)
  const sortedDetections = stableRowColSort(scaledSwatches, originalHeight);

  // Generate ID mapping based on layout grid pattern or sequence
  const finalSwatches: Swatch[] = [];
  for (let i = 0; i < sortedDetections.length; i++) {
    const s = sortedDetections[i];
    const swatchId = s.gridId || `Swatch ${i + 1}`;

    // Sample representative color and profile from high-resolution canvas using bilinear mapping and border shrinking
    const sampled = sampleSwatchRepresentativeColor(hrCtx, s.corners, originalWidth, originalHeight, shrinkPercentage);

    finalSwatches.push({
      id: swatchId,
      corners: s.corners,
      bounds: s.bounds,
      representativeColor: sampled.color,
      profile: sampled.profile,
    });
  }

  if (finalSwatches.length === 0) {
    warnings.push('No rectangular swatches auto-detected. Try adjusting photo framing or lighting.');
  }

  return {
    swatches: finalSwatches,
    imageWidth: originalWidth,
    imageHeight: originalHeight,
    processingTime: Math.round(performance.now() - startTime),
    warnings,
  };
}

/**
 * Perform Gaussian Blur on Grayscale channel
 */
function gaussianBlurGrayscale(src: Uint8Array, w: number, h: number): Uint8Array {
  const temp = new Uint8Array(w * h);
  const dest = new Uint8Array(w * h);

  const kernel = [1, 4, 6, 4, 1];
  const kernelSum = 16;

  // Horizontal Pass
  for (let y = 0; y < h; y++) {
    const yOff = y * w;
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) {
        const kx = Math.min(w - 1, Math.max(0, x + k));
        sum += src[yOff + kx] * kernel[k + 2];
      }
      temp[yOff + x] = Math.round(sum / kernelSum);
    }
  }

  // Vertical Pass
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) {
        const ky = Math.min(h - 1, Math.max(0, y + k));
        sum += temp[ky * w + x] * kernel[k + 2];
      }
      dest[y * w + x] = Math.round(sum / kernelSum);
    }
  }

  return dest;
}

/**
 * 3x3 Binary Dilation (to seal boundaries)
 */
function dilateBinary(src: Uint8Array, w: number, h: number): Uint8Array {
  const dest = new Uint8Array(w * h);

  for (let y = 0; y < h; y++) {
    const yOff = y * w;
    const prevYOff = Math.max(0, y - 1) * w;
    const nextYOff = Math.min(h - 1, y + 1) * w;

    for (let x = 0; x < w; x++) {
      const prevX = Math.max(0, x - 1);
      const nextX = Math.min(w - 1, x + 1);

      // If current pixel or any 3x3 neighbor is foreground (255)
      const hasForeground =
        src[yOff + x] === 255 ||
        src[yOff + prevX] === 255 ||
        src[yOff + nextX] === 255 ||
        src[prevYOff + x] === 255 ||
        src[prevYOff + prevX] === 255 ||
        src[prevYOff + nextX] === 255 ||
        src[nextYOff + x] === 255 ||
        src[nextYOff + prevX] === 255 ||
        src[nextYOff + nextX] === 255;

      dest[yOff + x] = hasForeground ? 255 : 0;
    }
  }

  return dest;
}

/**
 * Finds 4 extreme corners of a cluster of points corresponding to TL, TR, BR, BL
 */
function findFourCorners(points: Point[]): Point[] {
  let tl = points[0], tr = points[0], br = points[0], bl = points[0];
  let minSum = Infinity, maxSum = -Infinity;
  let minDiff = Infinity, maxDiff = -Infinity;

  for (const pt of points) {
    const sum = pt.x + pt.y;
    const diff = pt.x - pt.y;

    if (sum < minSum) {
      minSum = sum;
      tl = pt;
    }
    if (sum > maxSum) {
      maxSum = sum;
      br = pt;
    }
    if (diff > maxDiff) {
      maxDiff = diff;
      tr = pt;
    }
    if (diff < minDiff) {
      minDiff = diff;
      bl = pt;
    }
  }

  return [tl, tr, br, bl];
}

/**
 * Sorts detected swatches stably row by row (top to bottom), and left to right within each row.
 */
function stableRowColSort(
  detections: { corners: Point[]; bounds: { x: number; y: number; width: number; height: number } }[],
  imageHeight: number
): { corners: Point[]; bounds: { x: number; y: number; width: number; height: number }; gridId?: string }[] {
  if (detections.length === 0) return [];

  // Compute center points
  const swWithCenters = detections.map((det) => {
    const cx = det.corners.reduce((sum, p) => sum + p.x, 0) / 4;
    const cy = det.corners.reduce((sum, p) => sum + p.y, 0) / 4;
    return { ...det, cx, cy };
  });

  // Group into rows
  // A row threshold of 8% of the image height works well for alignment
  const rowThreshold = imageHeight * 0.08;
  const rows: typeof swWithCenters[] = [];

  // Sort by vertical center coordinate initially
  const sortedByY = [...swWithCenters].sort((a, b) => a.cy - b.cy);

  for (const item of sortedByY) {
    let placed = false;
    for (const r of rows) {
      // Check if average Y of this row is close enough to cy
      const rowAvgY = r.reduce((sum, x) => sum + x.cy, 0) / r.length;
      if (Math.abs(item.cy - rowAvgY) < rowThreshold) {
        r.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) {
      rows.push([item]);
    }
  }

  // Sort each row left-to-right (by x) and sort rows top-to-bottom
  rows.sort((a, b) => {
    const avgA = a.reduce((sum, x) => sum + x.cy, 0) / a.length;
    const avgB = b.reduce((sum, x) => sum + x.cy, 0) / b.length;
    return avgA - avgB;
  });

  const flattened: { corners: Point[]; bounds: { x: number; y: number; width: number; height: number }; gridId?: string }[] = [];

  // Map to Grid Layout ID: row 1, col 1 is "11", row 1, col 2 is "12", etc.
  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    row.sort((a, b) => a.cx - b.cx);

    for (let cIdx = 0; cIdx < row.length; cIdx++) {
      const item = row[cIdx];
      const gridId = `${rIdx + 1}${cIdx + 1}`;
      flattened.push({
        corners: item.corners,
        bounds: item.bounds,
        gridId,
      });
    }
  }

  return flattened;
}

/**
 * Bilinearly samples a grid of pixels inside a 4-cornered quad with boundary inset shrinking,
 * and extracts representative color stats with outlier filtering.
 */
function sampleSwatchRepresentativeColor(
  hrCtx: CanvasRenderingContext2D,
  corners: Point[],
  imgW: number,
  imgH: number,
  shrinkPct: number
): {
  color: { rgb: [number, number, number]; hex: string; hsv: [number, number, number]; lab: [number, number, number] };
  profile: {
    dominantColor: string;
    averageColor: string;
    medianColor: string;
    lightestColor: string;
    darkestColor: string;
    colorVariance: number;
  };
} {
  const [tl, tr, br, bl] = corners;

  // Shrink factor for margins to remove printed borders & shadows
  const shrink = shrinkPct / 100;
  const uMin = shrink;
  const uMax = 1.0 - shrink;
  const vMin = shrink;
  const vMax = 1.0 - shrink;

  // Sample a dense grid of 17x17 = 289 points inside the safe interior zone
  const steps = 17;
  const sampleRgb: RGB[] = [];

  for (let i = 0; i < steps; i++) {
    const u = uMin + (i / (steps - 1)) * (uMax - uMin);
    for (let j = 0; j < steps; j++) {
      const v = vMin + (j / (steps - 1)) * (vMax - vMin);

      // Bilinear Interpolation
      const x = (1 - u) * (1 - v) * tl.x + u * (1 - v) * tr.x + (1 - u) * v * bl.x + u * v * br.x;
      const y = (1 - u) * (1 - v) * tl.y + u * (1 - v) * tr.y + (1 - u) * v * bl.y + u * v * br.y;

      const pxX = Math.min(imgW - 1, Math.max(0, Math.round(x)));
      const pxY = Math.min(imgH - 1, Math.max(0, Math.round(y)));

      const pixel = hrCtx.getImageData(pxX, pxY, 1, 1).data;
      sampleRgb.push({ r: pixel[0], g: pixel[1], b: pixel[2] });
    }
  }

  // Outlier Removal Stage: Rank pixels by luminance
  const lums = sampleRgb.map((c) => ({
    color: c,
    lum: 0.299 * c.r + 0.587 * c.g + 0.114 * c.b,
  }));

  // Sort by brightness
  lums.sort((a, b) => a.lum - b.lum);

  // Exclude top 2% and bottom 2% of pixels
  const discardCount = Math.max(1, Math.floor(sampleRgb.length * 0.02));
  const cleanLums = lums.slice(discardCount, lums.length - discardCount);

  // Compute statistics: Mean, Median, Variance
  let sumR = 0, sumG = 0, sumB = 0;
  for (const item of cleanLums) {
    sumR += item.color.r;
    sumG += item.color.g;
    sumB += item.color.b;
  }
  const meanR = sumR / cleanLums.length;
  const meanG = sumG / cleanLums.length;
  const meanB = sumB / cleanLums.length;

  const medianIndex = Math.floor(cleanLums.length / 2);
  const medianColor = cleanLums[medianIndex].color;

  // Calculate RGB variance
  let varR = 0, varG = 0, varB = 0;
  for (const item of cleanLums) {
    varR += Math.pow(item.color.r - meanR, 2);
    varG += Math.pow(item.color.g - meanG, 2);
    varB += Math.pow(item.color.b - meanB, 2);
  }
  const totalVariance = Math.round((varR + varG + varB) / cleanLums.length);

  // Extreme colors for visual profile (lightest vs darkest)
  const darkest = lums[0].color;
  const lightest = lums[lums.length - 1].color;

  // Decision rule: if variance is high (> 400), prefer MEDIAN for resistance to outliers.
  // Otherwise use MEAN.
  const isNoisy = totalVariance > 400;
  const finalR = Math.round(isNoisy ? medianColor.r : meanR);
  const finalG = Math.round(isNoisy ? medianColor.g : meanG);
  const finalB = Math.round(isNoisy ? medianColor.b : meanB);

  const rgbTuple: [number, number, number] = [finalR, finalG, finalB];
  const finalHex = rgbToHex({ r: finalR, g: finalG, b: finalB });
  const hsvVal = rgbToHsv(finalR, finalG, finalB);
  const labValObj = rgbToLab({ r: finalR, g: finalG, b: finalB });
  const labVal: [number, number, number] = [
    Math.round(labValObj.l),
    Math.round(labValObj.a),
    Math.round(labValObj.b),
  ];

  const averageHex = rgbToHex({ r: Math.round(meanR), g: Math.round(meanG), b: Math.round(meanB) });
  const medianHex = rgbToHex(medianColor);
  const darkestHex = rgbToHex(darkest);
  const lightestHex = rgbToHex(lightest);

  return {
    color: {
      rgb: rgbTuple,
      hex: finalHex,
      hsv: hsvVal,
      lab: labVal,
    },
    profile: {
      dominantColor: medianHex, // Use median color as representative dominant color
      averageColor: averageHex,
      medianColor: medianHex,
      lightestColor: lightestHex,
      darkestColor: darkestHex,
      colorVariance: totalVariance,
    },
  };
}
