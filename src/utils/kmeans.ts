/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { LAB, RGB, rgbToLab, labToRgb, deltaE } from './image';

/**
 * Runs K-Means clustering on LAB points to find K centroids
 */
export function kMeansClustering(points: LAB[], k: number, maxIterations: number = 15): LAB[] {
  if (points.length === 0) return [];
  if (k <= 0) return [];
  if (points.length <= k) return [...points];

  // 1. Initialize centroids using K-Means++
  const centroids: LAB[] = [];
  
  // Choose first centroid randomly
  const firstIdx = Math.floor(Math.random() * points.length);
  centroids.push({ ...points[firstIdx] });

  // Choose remaining k - 1 centroids
  for (let i = 1; i < k; i++) {
    const distances: number[] = [];
    let sumSqDist = 0;

    for (let p = 0; p < points.length; p++) {
      const point = points[p];
      let minDist = Infinity;
      
      // Find distance to the closest already chosen centroid
      for (let c = 0; c < centroids.length; c++) {
        const d = deltaE(point, centroids[c]);
        if (d < minDist) {
          minDist = d;
        }
      }
      distances.push(minDist * minDist);
      sumSqDist += minDist * minDist;
    }

    // Select next centroid with probability proportional to squared distance
    let r = Math.random() * sumSqDist;
    let selectedIdx = points.length - 1;
    for (let p = 0; p < points.length; p++) {
      r -= distances[p];
      if (r <= 0) {
        selectedIdx = p;
        break;
      }
    }
    centroids.push({ ...points[selectedIdx] });
  }

  // 2. Iterative optimization
  let iterations = 0;
  let centroidsChanged = true;

  while (centroidsChanged && iterations < maxIterations) {
    iterations++;
    centroidsChanged = false;

    // Create clusters
    const clusters: LAB[][] = Array.from({ length: k }, () => []);

    // Assign points to closest centroid
    for (let p = 0; p < points.length; p++) {
      const point = points[p];
      let bestCentroidIdx = 0;
      let minDistance = Infinity;

      for (let c = 0; c < k; c++) {
        const dist = deltaE(point, centroids[c]);
        if (dist < minDistance) {
          minDistance = dist;
          bestCentroidIdx = c;
        }
      }
      clusters[bestCentroidIdx].push(point);
    }

    // Recalculate centroids
    for (let c = 0; c < k; c++) {
      const cluster = clusters[c];
      if (cluster.length === 0) {
        // Handle empty cluster: reinitialize with a random point
        const randPt = points[Math.floor(Math.random() * points.length)];
        const oldCentroid = centroids[c];
        centroids[c] = { ...randPt };
        if (deltaE(oldCentroid, centroids[c]) > 0.1) {
          centroidsChanged = true;
        }
        continue;
      }

      let sumL = 0;
      let sumA = 0;
      let sumB = 0;
      for (let i = 0; i < cluster.length; i++) {
        sumL += cluster[i].l;
        sumA += cluster[i].a;
        sumB += cluster[i].b;
      }

      const meanL = sumL / cluster.length;
      const meanA = sumA / cluster.length;
      const meanB = sumB / cluster.length;

      const newCentroid = { l: meanL, a: meanA, b: meanB };
      const oldCentroid = centroids[c];

      if (deltaE(oldCentroid, newCentroid) > 0.1) {
        centroids[c] = newCentroid;
        centroidsChanged = true;
      }
    }
  }

  // Sort centroids by luminance (dark to light) for standard painting sequence
  return centroids.sort((a, b) => a.l - b.l);
}

/**
 * Helper to sample pixels from a Canvas image
 */
export function samplePixels(canvas: HTMLCanvasElement, maxSamples: number = 3000): LAB[] {
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  const w = canvas.width;
  const h = canvas.height;
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  const sampledPoints: LAB[] = [];
  const step = Math.max(1, Math.floor((w * h) / maxSamples));

  for (let i = 0; i < data.length; i += 4 * step) {
    if (i + 3 >= data.length) break;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    sampledPoints.push(rgbToLab({ r, g, b }));
  }

  return sampledPoints;
}

/**
 * Generates clustered image data on a destination canvas
 */
export function applyKMeansToCanvas(
  srcCanvas: HTMLCanvasElement,
  centroids: LAB[],
  overrideRgbColors?: RGB[]
): {
  canvas: HTMLCanvasElement;
  masks: { centroidIdx: number; maskDataUrl: string; pixelCount: number }[];
} {
  const w = srcCanvas.width;
  const h = srcCanvas.height;

  const srcCtx = srcCanvas.getContext('2d')!;
  const srcImgData = srcCtx.getImageData(0, 0, w, h);
  const srcData = srcImgData.data;

  // Create destination canvas for full clustered preview
  const destCanvas = document.createElement('canvas');
  destCanvas.width = w;
  destCanvas.height = h;
  const destCtx = destCanvas.getContext('2d')!;
  const destImgData = destCtx.createImageData(w, h);
  const destData = destImgData.data;

  // Track masks (binary transparency for solo painting steps)
  const layerCanvases = centroids.map(() => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    const imgData = ctx.createImageData(w, h);
    return { canvas: c, ctx, imgData, pixelCount: 0 };
  });

  // Pre-convert centroids to RGB for fast mapping
  const centroidsRgb = centroids.map((c) => labToRgb(c));
  const renderRgbColors = overrideRgbColors || centroidsRgb;

  for (let i = 0; i < srcData.length; i += 4) {
    const r = srcData[i];
    const g = srcData[i + 1];
    const b = srcData[i + 2];
    const a = srcData[i + 3];

    if (a < 10) {
      // Handle transparent pixels
      destData[i] = 0;
      destData[i + 1] = 0;
      destData[i + 2] = 0;
      destData[i + 3] = 0;

      centroids.forEach((_, cIdx) => {
        const lData = layerCanvases[cIdx].imgData.data;
        lData[i] = 0;
        lData[i + 1] = 0;
        lData[i + 2] = 0;
        lData[i + 3] = 0;
      });
      continue;
    }

    const labPt = rgbToLab({ r, g, b });

    // Map to closest centroid
    let bestCentroidIdx = 0;
    let minDist = Infinity;
    for (let c = 0; c < centroids.length; c++) {
      const dist = deltaE(labPt, centroids[c]);
      if (dist < minDist) {
        minDist = dist;
        bestCentroidIdx = c;
      }
    }

    const mappedRgb = renderRgbColors[bestCentroidIdx] || centroidsRgb[bestCentroidIdx];

    // Put into posterized preview image
    destData[i] = mappedRgb.r;
    destData[i + 1] = mappedRgb.g;
    destData[i + 2] = mappedRgb.b;
    destData[i + 3] = 255;

    // Put into individual layered mask
    centroids.forEach((_, cIdx) => {
      const lData = layerCanvases[cIdx].imgData.data;
      if (cIdx === bestCentroidIdx) {
        lData[i] = mappedRgb.r;
        lData[i + 1] = mappedRgb.g;
        lData[i + 2] = mappedRgb.b;
        lData[i + 3] = 255;
        layerCanvases[cIdx].pixelCount++;
      } else {
        // Transparent in other layers
        lData[i] = 0;
        lData[i + 1] = 0;
        lData[i + 2] = 0;
        lData[i + 3] = 0;
      }
    });
  }

  // Draw full clustered preview
  destCtx.putImageData(destImgData, 0, 0);

  // Generate dataURLs for each layer
  const masks = layerCanvases.map((lc, idx) => {
    lc.ctx.putImageData(lc.imgData, 0, 0);
    return {
      centroidIdx: idx,
      maskDataUrl: lc.canvas.toDataURL('image/png'),
      pixelCount: lc.pixelCount,
    };
  });

  return { canvas: destCanvas, masks };
}

const SRGB_LINEAR_LUT = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92;
});

/**
 * Renders a full-resolution posterized or layer-filtered image directly into a single canvas
 * without allocating per-layer canvases, preserving original uploaded image resolution.
 */
export function renderHighResBreakdownCanvas(
  sourceImg: HTMLImageElement,
  targetWidth: number,
  targetHeight: number,
  options: {
    mode: 'color' | 'value';
    centroids: LAB[];
    layersCount: number;
    overrideRgbColors: RGB[];
    filterMode: 'all' | 'solo' | 'buildup';
    activeIndex?: number | null;
    visibleCount?: number;
  }
): HTMLCanvasElement {
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = targetWidth;
  srcCanvas.height = targetHeight;
  const srcCtx = srcCanvas.getContext('2d')!;
  srcCtx.drawImage(sourceImg, 0, 0, targetWidth, targetHeight);
  const srcData = srcCtx.getImageData(0, 0, targetWidth, targetHeight).data;

  const destCanvas = document.createElement('canvas');
  destCanvas.width = targetWidth;
  destCanvas.height = targetHeight;
  const destCtx = destCanvas.getContext('2d')!;
  const destImgData = destCtx.createImageData(targetWidth, targetHeight);
  const destData = destImgData.data;

  const { mode, centroids, layersCount, overrideRgbColors, filterMode, activeIndex, visibleCount } = options;

  const isIndexVisible = (idx: number): boolean => {
    if (filterMode === 'all') return true;
    if (filterMode === 'solo') return activeIndex !== null && activeIndex !== undefined && idx === activeIndex;
    if (filterMode === 'buildup') return idx < (visibleCount ?? centroids.length);
    return true;
  };

  if (mode === 'color') {
    const k = centroids.length;
    const cL = new Float64Array(k);
    const cA = new Float64Array(k);
    const cB = new Float64Array(k);
    const cR = new Uint8Array(k);
    const cG = new Uint8Array(k);
    const cBl = new Uint8Array(k);

    for (let c = 0; c < k; c++) {
      cL[c] = centroids[c].l;
      cA[c] = centroids[c].a;
      cB[c] = centroids[c].b;
      const rgb = overrideRgbColors[c] || labToRgb(centroids[c]);
      cR[c] = rgb.r;
      cG[c] = rgb.g;
      cBl[c] = rgb.b;
    }

    const X_R = 0.95047;
    const Y_R = 1.00000;
    const Z_R = 1.08883;

    for (let i = 0; i < srcData.length; i += 4) {
      if (srcData[i + 3] < 10) continue;

      const rLin = SRGB_LINEAR_LUT[srcData[i]];
      const gLin = SRGB_LINEAR_LUT[srcData[i + 1]];
      const bLin = SRGB_LINEAR_LUT[srcData[i + 2]];

      const xN = (rLin * 0.4124 + gLin * 0.3576 + bLin * 0.1805) / X_R;
      const yN = (rLin * 0.2126 + gLin * 0.7152 + bLin * 0.0722) / Y_R;
      const zN = (rLin * 0.0193 + gLin * 0.1192 + bLin * 0.9505) / Z_R;

      const fx = xN > 0.008856 ? Math.cbrt(xN) : 7.787 * xN + 16 / 116;
      const fy = yN > 0.008856 ? Math.cbrt(yN) : 7.787 * yN + 16 / 116;
      const fz = zN > 0.008856 ? Math.cbrt(zN) : 7.787 * zN + 16 / 116;

      const l = 116 * fy - 16;
      const aVal = 500 * (fx - fy);
      const bVal = 200 * (fy - fz);

      let bestIdx = 0;
      let minDistSq = Infinity;
      for (let c = 0; c < k; c++) {
        const dl = l - cL[c];
        const da = aVal - cA[c];
        const db = bVal - cB[c];
        const distSq = dl * dl + da * da + db * db;
        if (distSq < minDistSq) {
          minDistSq = distSq;
          bestIdx = c;
        }
      }

      if (isIndexVisible(bestIdx)) {
        destData[i] = cR[bestIdx];
        destData[i + 1] = cG[bestIdx];
        destData[i + 2] = cBl[bestIdx];
        destData[i + 3] = 255;
      }
    }
  } else {
    const vR = new Uint8Array(layersCount);
    const vG = new Uint8Array(layersCount);
    const vB = new Uint8Array(layersCount);
    for (let idx = 0; idx < layersCount; idx++) {
      const gray = Math.round((idx / Math.max(1, layersCount - 1)) * 255);
      const rgb = overrideRgbColors[idx] || { r: gray, g: gray, b: gray };
      vR[idx] = rgb.r;
      vG[idx] = rgb.g;
      vB[idx] = rgb.b;
    }

    for (let i = 0; i < srcData.length; i += 4) {
      if (srcData[i + 3] < 10) continue;
      const luminance = 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
      let levelIdx = Math.floor((luminance / 256) * layersCount);
      if (levelIdx < 0) levelIdx = 0;
      else if (levelIdx >= layersCount) levelIdx = layersCount - 1;

      if (isIndexVisible(levelIdx)) {
        destData[i] = vR[levelIdx];
        destData[i + 1] = vG[levelIdx];
        destData[i + 2] = vB[levelIdx];
        destData[i + 3] = 255;
      }
    }
  }

  destCtx.putImageData(destImgData, 0, 0);
  return destCanvas;
}

