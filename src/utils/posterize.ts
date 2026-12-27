/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { LAB, RGB, hexToRgb, labToRgb, rgbToLab } from './image';
import { AIPosterizeGuidance, FocalRegion } from '../types/posterize';

const SRGB_LINEAR_LUT = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92;
});

const X_R = 0.95047;
const Y_R = 1.00000;
const Z_R = 1.08883;

export interface WeightedLAB extends LAB {
  weight: number;
}

/**
 * Fast LUT-backed sRGB -> CIELAB conversion without object overhead in hot loops
 */
function fastRgbToLabValues(r: number, g: number, b: number): [number, number, number] {
  const rLin = SRGB_LINEAR_LUT[r];
  const gLin = SRGB_LINEAR_LUT[g];
  const bLin = SRGB_LINEAR_LUT[b];

  const xN = (rLin * 0.4124 + gLin * 0.3576 + bLin * 0.1805) / X_R;
  const yN = (rLin * 0.2126 + gLin * 0.7152 + bLin * 0.0722) / Y_R;
  const zN = (rLin * 0.0193 + gLin * 0.1192 + bLin * 0.9505) / Z_R;

  const fx = xN > 0.008856 ? Math.cbrt(xN) : 7.787 * xN + 16 / 116;
  const fy = yN > 0.008856 ? Math.cbrt(yN) : 7.787 * yN + 16 / 116;
  const fz = zN > 0.008856 ? Math.cbrt(zN) : 7.787 * zN + 16 / 116;

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/**
 * Fast separable 1D bilateral pass for edge-preserving noise smoothing.
 * Flattens grain/texture inside regions while keeping strong boundaries crisp.
 */
function applySeparableBilateral(
  srcData: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number,
  sigmaColor: number
): Uint8ClampedArray {
  const len = w * h * 4;
  const temp = new Uint8ClampedArray(len);
  const out = new Uint8ClampedArray(len);

  const sigmaSpace = Math.max(1, radius * 0.85);
  const inv2SigmaSpaceSq = 1 / (2 * sigmaSpace * sigmaSpace);
  const inv2SigmaColorSq = 1 / (2 * sigmaColor * sigmaColor);

  const spatialWeights = new Float32Array(radius * 2 + 1);
  for (let d = -radius; d <= radius; d++) {
    spatialWeights[d + radius] = Math.exp(-(d * d) * inv2SigmaSpaceSq);
  }

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const rowOffset = y * w;
    for (let x = 0; x < w; x++) {
      const idx = (rowOffset + x) * 4;
      const r0 = srcData[idx];
      const g0 = srcData[idx + 1];
      const b0 = srcData[idx + 2];
      const a0 = srcData[idx + 3];

      if (a0 < 10) {
        temp[idx + 3] = 0;
        continue;
      }

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumW = 0;

      const xMin = Math.max(0, x - radius);
      const xMax = Math.min(w - 1, x + radius);

      for (let nx = xMin; nx <= xMax; nx++) {
        const nIdx = (rowOffset + nx) * 4;
        if (srcData[nIdx + 3] < 10) continue;
        const dr = srcData[nIdx] - r0;
        const dg = srcData[nIdx + 1] - g0;
        const db = srcData[nIdx + 2] - b0;
        const colorDistSq = dr * dr + dg * dg + db * db;
        const weight = spatialWeights[nx - x + radius] * Math.exp(-colorDistSq * inv2SigmaColorSq);

        sumR += srcData[nIdx] * weight;
        sumG += srcData[nIdx + 1] * weight;
        sumB += srcData[nIdx + 2] * weight;
        sumW += weight;
      }

      if (sumW > 0) {
        temp[idx] = Math.round(sumR / sumW);
        temp[idx + 1] = Math.round(sumG / sumW);
        temp[idx + 2] = Math.round(sumB / sumW);
        temp[idx + 3] = a0;
      }
    }
  }

  // Vertical pass
  for (let y = 0; y < h; y++) {
    const yMin = Math.max(0, y - radius);
    const yMax = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const r0 = temp[idx];
      const g0 = temp[idx + 1];
      const b0 = temp[idx + 2];
      const a0 = temp[idx + 3];

      if (a0 < 10) {
        out[idx + 3] = 0;
        continue;
      }

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumW = 0;

      for (let ny = yMin; ny <= yMax; ny++) {
        const nIdx = (ny * w + x) * 4;
        if (temp[nIdx + 3] < 10) continue;
        const dr = temp[nIdx] - r0;
        const dg = temp[nIdx + 1] - g0;
        const db = temp[nIdx + 2] - b0;
        const colorDistSq = dr * dr + dg * dg + db * db;
        const weight = spatialWeights[ny - y + radius] * Math.exp(-colorDistSq * inv2SigmaColorSq);

        sumR += temp[nIdx] * weight;
        sumG += temp[nIdx + 1] * weight;
        sumB += temp[nIdx + 2] * weight;
        sumW += weight;
      }

      if (sumW > 0) {
        out[idx] = Math.round(sumR / sumW);
        out[idx + 1] = Math.round(sumG / sumW);
        out[idx + 2] = Math.round(sumB / sumW);
        out[idx + 3] = a0;
      }
    }
  }

  return out;
}

/**
 * O(1) Summed-Area Table (Integral Image) 4-Quadrant Kuwahara Painterly Filter.
 * Produces crisp painterly massing without blurring across color boundaries.
 */
function applyKuwaharaSAT(
  srcData: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number
): Uint8ClampedArray {
  const stride = w + 1;
  const totalSat = (w + 1) * (h + 1);

  const satR = new Float64Array(totalSat);
  const satG = new Float64Array(totalSat);
  const satB = new Float64Array(totalSat);
  const satR2 = new Float64Array(totalSat);
  const satG2 = new Float64Array(totalSat);
  const satB2 = new Float64Array(totalSat);

  for (let y = 1; y <= h; y++) {
    let rowR = 0;
    let rowG = 0;
    let rowB = 0;
    let rowR2 = 0;
    let rowG2 = 0;
    let rowB2 = 0;
    const srcRow = (y - 1) * w;
    const satRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 1; x <= w; x++) {
      const idx = (srcRow + (x - 1)) * 4;
      const r = srcData[idx];
      const g = srcData[idx + 1];
      const b = srcData[idx + 2];

      rowR += r;
      rowG += g;
      rowB += b;
      rowR2 += r * r;
      rowG2 += g * g;
      rowB2 += b * b;

      const sIdx = satRow + x;
      const pIdx = prevRow + x;
      satR[sIdx] = satR[pIdx] + rowR;
      satG[sIdx] = satG[pIdx] + rowG;
      satB[sIdx] = satB[pIdx] + rowB;
      satR2[sIdx] = satR2[pIdx] + rowR2;
      satG2[sIdx] = satG2[pIdx] + rowG2;
      satB2[sIdx] = satB2[pIdx] + rowB2;
    }
  }

  const out = new Uint8ClampedArray(srcData.length);

  const queryBox = (x1: number, y1: number, x2: number, y2: number) => {
    const cx1 = Math.max(0, x1);
    const cy1 = Math.max(0, y1);
    const cx2 = Math.min(w - 1, x2);
    const cy2 = Math.min(h - 1, y2);
    const area = (cx2 - cx1 + 1) * (cy2 - cy1 + 1);

    const a = cy1 * stride + cx1;
    const b = cy1 * stride + (cx2 + 1);
    const c = (cy2 + 1) * stride + cx1;
    const d = (cy2 + 1) * stride + (cx2 + 1);

    const sR = satR[d] - satR[b] - satR[c] + satR[a];
    const sG = satG[d] - satG[b] - satG[c] + satG[a];
    const sB = satB[d] - satB[b] - satB[c] + satB[a];
    const sR2 = satR2[d] - satR2[b] - satR2[c] + satR2[a];
    const sG2 = satG2[d] - satG2[b] - satG2[c] + satG2[a];
    const sB2 = satB2[d] - satB2[b] - satB2[c] + satB2[a];

    const mR = sR / area;
    const mG = sG / area;
    const mB = sB / area;
    const varR = sR2 / area - mR * mR;
    const varG = sG2 / area - mG * mG;
    const varB = sB2 / area - mB * mB;

    return { meanR: mR, meanG: mG, meanB: mB, variance: varR + varG + varB };
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const alpha = srcData[idx + 3];
      if (alpha < 10) {
        out[idx + 3] = 0;
        continue;
      }

      const q1 = queryBox(x - radius, y - radius, x, y);
      const q2 = queryBox(x, y - radius, x + radius, y);
      const q3 = queryBox(x - radius, y, x, y + radius);
      const q4 = queryBox(x, y, x + radius, y + radius);

      let best = q1;
      if (q2.variance < best.variance) best = q2;
      if (q3.variance < best.variance) best = q3;
      if (q4.variance < best.variance) best = q4;

      out[idx] = Math.max(0, Math.min(255, Math.round(best.meanR)));
      out[idx + 1] = Math.max(0, Math.min(255, Math.round(best.meanG)));
      out[idx + 2] = Math.max(0, Math.min(255, Math.round(best.meanB)));
      out[idx + 3] = alpha;
    }
  }

  return out;
}

/**
 * Edge-preserving pre-filter combining separable Bilateral smoothing with
 * SAT-Kuwahara painterly massing as smoothing strength increases.
 */
export function applyEdgePreservingSmoothing(
  srcCanvas: HTMLCanvasElement,
  smoothing: number
): HTMLCanvasElement {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext('2d')!;

  if (smoothing <= 2) {
    outCtx.drawImage(srcCanvas, 0, 0);
    return outCanvas;
  }

  const srcCtx = srcCanvas.getContext('2d')!;
  const srcImgData = srcCtx.getImageData(0, 0, w, h);
  const srcData = srcImgData.data;

  // Scale radius gently with resolution so high-res exports match working preview
  const resScale = Math.max(1, Math.min(2.5, Math.max(w, h) / 550));
  const bilatRadius = Math.max(1, Math.round((1 + (smoothing / 100) * 2.5) * resScale));
  const sigmaColor = 20 + (smoothing / 100) * 42;

  let filtered = applySeparableBilateral(srcData, w, h, bilatRadius, sigmaColor);

  // Add Kuwahara painterly block-in when smoothing > 45
  if (smoothing > 45) {
    const kuwStrength = Math.min(1, (smoothing - 45) / 55);
    const kuwRadius = Math.max(2, Math.round((2 + kuwStrength * 2.5) * resScale));
    const kuwData = applyKuwaharaSAT(filtered, w, h, kuwRadius);

    // Blend smoothly into Kuwahara painterly regions
    for (let i = 0; i < filtered.length; i += 4) {
      if (filtered[i + 3] < 10) continue;
      filtered[i] = Math.round(filtered[i] * (1 - kuwStrength) + kuwData[i] * kuwStrength);
      filtered[i + 1] = Math.round(filtered[i + 1] * (1 - kuwStrength) + kuwData[i + 1] * kuwStrength);
      filtered[i + 2] = Math.round(filtered[i + 2] * (1 - kuwStrength) + kuwData[i + 2] * kuwStrength);
    }
  }

  const outImgData = new ImageData(new Uint8ClampedArray(filtered), w, h);
  outCtx.putImageData(outImgData, 0, 0);
  return outCanvas;
}

function getFocalWeightAt(
  nx: number,
  ny: number,
  focalRegions?: FocalRegion[]
): number {
  if (!focalRegions || focalRegions.length === 0) return 1;
  let maxW = 1;
  for (let i = 0; i < focalRegions.length; i++) {
    const r = focalRegions[i];
    if (nx >= r.x && nx <= r.x + r.w && ny >= r.y && ny <= r.y + r.h) {
      if (r.weight > maxW) maxW = r.weight;
    }
  }
  return maxW;
}

/**
 * Samples pixels with chromaticity, highlight/shadow contrast, and optional AI focal weighting
 * so small vibrant accents and bright focal highlights are accurately represented.
 */
export function sampleWeightedPixels(
  canvas: HTMLCanvasElement,
  maxSamples: number = 4500,
  accentBoost: number = 55,
  aiGuidance?: AIPosterizeGuidance | null
): WeightedLAB[] {
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  const w = canvas.width;
  const h = canvas.height;
  const data = ctx.getImageData(0, 0, w, h).data;
  const totalPixels = w * h;
  const step = Math.max(1, Math.floor(totalPixels / maxSamples));
  const boostFactor = (accentBoost / 100) * 3.5;

  const sampled: WeightedLAB[] = [];

  for (let p = 0; p < totalPixels; p += step) {
    const idx = p * 4;
    if (data[idx + 3] < 10) continue;

    const [l, a, b] = fastRgbToLabValues(data[idx], data[idx + 1], data[idx + 2]);
    const chroma = Math.sqrt(a * a + b * b);

    // Weight vibrant colors and highlight/shadow extremes higher when accentBoost > 0
    const chromaWeight = 1 + boostFactor * Math.pow(Math.min(1, chroma / 85), 1.3);
    const extremeLWeight = l > 82 || l < 16 ? 1 + boostFactor * 0.4 : 1;

    const x = p % w;
    const y = Math.floor(p / w);
    const focalWeight = getFocalWeightAt(x / w, y / h, aiGuidance?.focalRegions);

    sampled.push({
      l,
      a,
      b,
      weight: chromaWeight * extremeLWeight * focalWeight,
    });
  }

  return sampled;
}

/**
 * Weighted & AI-seeded K-Means++ clustering in CIELAB space.
 * Ensures AI-identified key bright/accent colors are preserved as dedicated clusters
 * when matched to actual pixels in the reference image.
 */
export function kMeansClusteringWeighted(
  points: WeightedLAB[],
  k: number,
  maxIterations: number = 16,
  aiGuidance?: AIPosterizeGuidance | null
): LAB[] {
  if (points.length === 0 || k <= 0) return [];
  if (points.length <= k) {
    return points
      .map((p) => ({ l: p.l, a: p.a, b: p.b }))
      .sort((a, b) => a.l - b.l);
  }

  const centroids: LAB[] = [];
  const seededIndices = new Set<number>();

  // 1. Seed initial centroids from AI keyAccentColors (snapped to closest real image pixel)
  if (aiGuidance?.keyAccentColors && aiGuidance.keyAccentColors.length > 0) {
    const maxAiSeeds = Math.max(1, Math.min(aiGuidance.keyAccentColors.length, Math.floor(k * 0.6)));
    for (let s = 0; s < maxAiSeeds && centroids.length < k; s++) {
      try {
        const targetLab = rgbToLab(hexToRgb(aiGuidance.keyAccentColors[s].hex));
        let bestPtIdx = -1;
        let bestDist = Infinity;

        for (let p = 0; p < points.length; p++) {
          if (seededIndices.has(p)) continue;
          const dl = points[p].l - targetLab.l;
          const da = points[p].a - targetLab.a;
          const db = points[p].b - targetLab.b;
          const d = dl * dl + da * da + db * db;
          if (d < bestDist) {
            bestDist = d;
            bestPtIdx = p;
          }
        }

        // Only lock/seed if the color actually exists reasonably close in the image
        if (bestPtIdx >= 0 && bestDist < 1200) {
          seededIndices.add(bestPtIdx);
          centroids.push({
            l: points[bestPtIdx].l,
            a: points[bestPtIdx].a,
            b: points[bestPtIdx].b,
          });
        }
      } catch {
        // Ignore invalid hex from AI response
      }
    }
  }

  // 2. Complete remaining seeds with weighted K-Means++
  if (centroids.length === 0) {
    // Pick highest weighted/brightest seed deterministically-friendly
    let totalW = 0;
    for (let p = 0; p < points.length; p++) totalW += points[p].weight;
    let r = Math.random() * totalW;
    let firstIdx = 0;
    for (let p = 0; p < points.length; p++) {
      r -= points[p].weight;
      if (r <= 0) {
        firstIdx = p;
        break;
      }
    }
    centroids.push({ l: points[firstIdx].l, a: points[firstIdx].a, b: points[firstIdx].b });
  }

  const distSqArr = new Float64Array(points.length);
  while (centroids.length < k) {
    let sumWeightedDist = 0;
    for (let p = 0; p < points.length; p++) {
      const pt = points[p];
      let minDistSq = Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const dl = pt.l - centroids[c].l;
        const da = pt.a - centroids[c].a;
        const db = pt.b - centroids[c].b;
        const dSq = dl * dl + da * da + db * db;
        if (dSq < minDistSq) minDistSq = dSq;
      }
      const wd = minDistSq * pt.weight;
      distSqArr[p] = wd;
      sumWeightedDist += wd;
    }

    if (sumWeightedDist <= 0) break;
    let r = Math.random() * sumWeightedDist;
    let selectedIdx = points.length - 1;
    for (let p = 0; p < points.length; p++) {
      r -= distSqArr[p];
      if (r <= 0) {
        selectedIdx = p;
        break;
      }
    }
    centroids.push({
      l: points[selectedIdx].l,
      a: points[selectedIdx].a,
      b: points[selectedIdx].b,
    });
  }

  // 3. Weighted iterative optimization
  const nCentroids = centroids.length;
  const sumL = new Float64Array(nCentroids);
  const sumA = new Float64Array(nCentroids);
  const sumB = new Float64Array(nCentroids);
  const sumW = new Float64Array(nCentroids);

  let iterations = 0;
  let changed = true;

  while (changed && iterations < maxIterations) {
    iterations++;
    changed = false;
    sumL.fill(0);
    sumA.fill(0);
    sumB.fill(0);
    sumW.fill(0);

    for (let p = 0; p < points.length; p++) {
      const pt = points[p];
      let bestC = 0;
      let minDistSq = Infinity;

      for (let c = 0; c < nCentroids; c++) {
        const dl = pt.l - centroids[c].l;
        const da = pt.a - centroids[c].a;
        const db = pt.b - centroids[c].b;
        const dSq = dl * dl + da * da + db * db;
        if (dSq < minDistSq) {
          minDistSq = dSq;
          bestC = c;
        }
      }

      sumL[bestC] += pt.l * pt.weight;
      sumA[bestC] += pt.a * pt.weight;
      sumB[bestC] += pt.b * pt.weight;
      sumW[bestC] += pt.weight;
    }

    for (let c = 0; c < nCentroids; c++) {
      if (sumW[c] === 0) {
        const randPt = points[Math.floor(Math.random() * points.length)];
        centroids[c] = { l: randPt.l, a: randPt.a, b: randPt.b };
        changed = true;
        continue;
      }

      const newL = sumL[c] / sumW[c];
      const newA = sumA[c] / sumW[c];
      const newB = sumB[c] / sumW[c];

      const dl = newL - centroids[c].l;
      const da = newA - centroids[c].a;
      const db = newB - centroids[c].b;
      if (dl * dl + da * da + db * db > 0.04) {
        centroids[c] = { l: newL, a: newA, b: newB };
        changed = true;
      }
    }
  }

  return centroids.sort((a, b) => a.l - b.l);
}

/**
 * Cleans up noisy 1px salt-and-pepper speckles and merges tiny disconnected islands
 * into their dominant neighboring layer using a zero-GC typed-array BFS.
 */
export function refineLabelMap(
  labels: Int16Array,
  w: number,
  h: number,
  numClasses: number,
  minRegionSizeSetting: number,
  edgeSoftnessSetting: number
): Int16Array {
  const total = w * h;
  let current = new Int16Array(labels);

  // 1. Spatial 3x3 majority denoise pass when cleanup or edge smoothing is enabled
  if (minRegionSizeSetting > 0 || edgeSoftnessSetting > 0) {
    const next = new Int16Array(current);
    const counts = new Int32Array(numClasses);

    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        const centerLabel = current[idx];
        if (centerLabel < 0) continue;

        counts.fill(0);
        let sameNeighbors = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const nRow = (y + dy) * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nLabel = current[nRow + x + dx];
            if (nLabel >= 0) {
              counts[nLabel]++;
              if (nLabel === centerLabel) sameNeighbors++;
            }
          }
        }

        // Replace isolated pixels or 1px jutting spikes (<= 2 matching neighbors out of 8)
        if (sameNeighbors <= 2) {
          let bestLabel = centerLabel;
          let bestCount = 0;
          for (let c = 0; c < numClasses; c++) {
            if (counts[c] > bestCount) {
              bestCount = counts[c];
              bestLabel = c;
            }
          }
          if (bestCount >= 4) {
            next[idx] = bestLabel;
          }
        }
      }
    }
    current = next;
  }

  // 2. Connected-component flood fill to absorb tiny confetti islands
  if (minRegionSizeSetting > 2) {
    const minPixels = Math.max(
      2,
      Math.round(Math.pow(minRegionSizeSetting / 100, 1.55) * (total * 0.0045))
    );

    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    const componentPixels = new Int32Array(minPixels + 4);
    const neighborCounts = new Int32Array(numClasses);

    for (let start = 0; start < total; start++) {
      if (visited[start] || current[start] < 0) continue;

      const targetLabel = current[start];
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let compSize = 0;
      let exceedThreshold = false;
      neighborCounts.fill(0);

      while (head < tail) {
        const p = queue[head++];
        if (!exceedThreshold) {
          if (compSize < minPixels) {
            componentPixels[compSize++] = p;
          } else {
            exceedThreshold = true;
          }
        }

        const x = p % w;
        const y = (p - x) / w;

        // 4-connected neighbors
        if (x > 0) {
          const n = p - 1;
          const nl = current[n];
          if (nl === targetLabel) {
            if (!visited[n]) {
              visited[n] = 1;
              queue[tail++] = n;
            }
          } else if (nl >= 0) {
            neighborCounts[nl]++;
          }
        }
        if (x < w - 1) {
          const n = p + 1;
          const nl = current[n];
          if (nl === targetLabel) {
            if (!visited[n]) {
              visited[n] = 1;
              queue[tail++] = n;
            }
          } else if (nl >= 0) {
            neighborCounts[nl]++;
          }
        }
        if (y > 0) {
          const n = p - w;
          const nl = current[n];
          if (nl === targetLabel) {
            if (!visited[n]) {
              visited[n] = 1;
              queue[tail++] = n;
            }
          } else if (nl >= 0) {
            neighborCounts[nl]++;
          }
        }
        if (y < h - 1) {
          const n = p + w;
          const nl = current[n];
          if (nl === targetLabel) {
            if (!visited[n]) {
              visited[n] = 1;
              queue[tail++] = n;
            }
          } else if (nl >= 0) {
            neighborCounts[nl]++;
          }
        }
      }

      if (!exceedThreshold && compSize < minPixels) {
        let bestNeighbor = targetLabel;
        let maxNCount = 0;
        for (let c = 0; c < numClasses; c++) {
          if (neighborCounts[c] > maxNCount) {
            maxNCount = neighborCounts[c];
            bestNeighbor = c;
          }
        }
        if (bestNeighbor !== targetLabel) {
          for (let i = 0; i < compSize; i++) {
            current[componentPixels[i]] = bestNeighbor;
          }
        }
      }
    }
  }

  return current;
}

/**
 * Renders an anti-aliased composite ImageData strictly along boundary pixels
 * where neighboring labels differ, leaving region interiors solid and clean.
 */
export function renderAntiAliasedCompositeData(
  labels: Int16Array,
  w: number,
  h: number,
  paletteRgb: RGB[],
  edgeSoftness: number,
  visibilityMask?: Uint8Array
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  const blendStrength = Math.max(0, Math.min(0.65, (edgeSoftness / 100) * 0.65));

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p = row + x;
      const lbl = labels[p];
      if (lbl < 0 || (visibilityMask && !visibilityMask[lbl])) {
        continue;
      }

      const rgb = paletteRgb[lbl];
      const outIdx = p * 4;

      if (blendStrength <= 0.01 || x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        out[outIdx] = rgb.r;
        out[outIdx + 1] = rgb.g;
        out[outIdx + 2] = rgb.b;
        out[outIdx + 3] = 255;
        continue;
      }

      // Check 4-neighborhood to detect boundary pixels only
      const lUp = labels[p - w];
      const lDown = labels[p + w];
      const lLeft = labels[p - 1];
      const lRight = labels[p + 1];

      if (lUp === lbl && lDown === lbl && lLeft === lbl && lRight === lbl) {
        // Interior pixel: 100% pure flat paint color
        out[outIdx] = rgb.r;
        out[outIdx + 1] = rgb.g;
        out[outIdx + 2] = rgb.b;
        out[outIdx + 3] = 255;
        continue;
      }

      // Boundary pixel: smooth 3x3 neighbor blend for clean anti-aliased contours
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let count = 0;

      for (let dy = -1; dy <= 1; dy++) {
        const nRow = (y + dy) * w;
        for (let dx = -1; dx <= 1; dx++) {
          const nl = labels[nRow + x + dx];
          if (nl >= 0 && (!visibilityMask || visibilityMask[nl])) {
            const nRgb = paletteRgb[nl];
            const weight = dx === 0 && dy === 0 ? 2 : 1;
            sumR += nRgb.r * weight;
            sumG += nRgb.g * weight;
            sumB += nRgb.b * weight;
            count += weight;
          }
        }
      }

      if (count > 0) {
        const avgR = sumR / count;
        const avgG = sumG / count;
        const avgB = sumB / count;
        out[outIdx] = Math.round(rgb.r * (1 - blendStrength) + avgR * blendStrength);
        out[outIdx + 1] = Math.round(rgb.g * (1 - blendStrength) + avgG * blendStrength);
        out[outIdx + 2] = Math.round(rgb.b * (1 - blendStrength) + avgB * blendStrength);
        out[outIdx + 3] = 255;
      } else {
        out[outIdx] = rgb.r;
        out[outIdx + 1] = rgb.g;
        out[outIdx + 2] = rgb.b;
        out[outIdx + 3] = 255;
      }
    }
  }

  return out;
}

/**
 * Generates LAB label map for every pixel in srcCanvas
 */
export function computeColorLabelMap(
  srcCanvas: HTMLCanvasElement,
  centroids: LAB[]
): Int16Array {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const data = srcCanvas.getContext('2d')!.getImageData(0, 0, w, h).data;
  const labels = new Int16Array(w * h);

  const k = centroids.length;
  const cL = new Float64Array(k);
  const cA = new Float64Array(k);
  const cB = new Float64Array(k);
  for (let c = 0; c < k; c++) {
    cL[c] = centroids[c].l;
    cA[c] = centroids[c].a;
    cB[c] = centroids[c].b;
  }

  for (let p = 0; p < w * h; p++) {
    const idx = p * 4;
    if (data[idx + 3] < 10) {
      labels[p] = -1;
      continue;
    }

    const [l, a, b] = fastRgbToLabValues(data[idx], data[idx + 1], data[idx + 2]);
    let bestC = 0;
    let minDistSq = Infinity;
    for (let c = 0; c < k; c++) {
      const dl = l - cL[c];
      const da = a - cA[c];
      const db = b - cB[c];
      const dSq = dl * dl + da * da + db * db;
      if (dSq < minDistSq) {
        minDistSq = dSq;
        bestC = c;
      }
    }
    labels[p] = bestC;
  }

  return labels;
}

/**
 * Generates Value-step label map for every pixel in srcCanvas
 */
export function computeValueLabelMap(
  srcCanvas: HTMLCanvasElement,
  levels: number
): Int16Array {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const data = srcCanvas.getContext('2d')!.getImageData(0, 0, w, h).data;
  const labels = new Int16Array(w * h);

  for (let p = 0; p < w * h; p++) {
    const idx = p * 4;
    if (data[idx + 3] < 10) {
      labels[p] = -1;
      continue;
    }

    const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
    let levelIdx = Math.floor((lum / 256) * levels);
    if (levelIdx < 0) levelIdx = 0;
    else if (levelIdx >= levels) levelIdx = levels - 1;
    labels[p] = levelIdx;
  }

  return labels;
}

/**
 * Generates mutually-exclusive clean per-layer masks and anti-aliased composite canvas
 */
export function buildPosterizedOutputsFromLabels(
  labels: Int16Array,
  w: number,
  h: number,
  paletteRgb: RGB[],
  edgeSoftness: number
): {
  canvas: HTMLCanvasElement;
  masks: { idx: number; maskDataUrl: string; pixelCount: number }[];
} {
  const k = paletteRgb.length;
  const compositeData = renderAntiAliasedCompositeData(labels, w, h, paletteRgb, edgeSoftness);

  const destCanvas = document.createElement('canvas');
  destCanvas.width = w;
  destCanvas.height = h;
  const destCtx = destCanvas.getContext('2d')!;
  destCtx.putImageData(new ImageData(new Uint8ClampedArray(compositeData), w, h), 0, 0);

  const layerBuffers = paletteRgb.map(() => ({
    data: new Uint8ClampedArray(w * h * 4),
    pixelCount: 0,
  }));

  for (let p = 0; p < w * h; p++) {
    const lbl = labels[p];
    if (lbl < 0 || lbl >= k) continue;
    const outIdx = p * 4;
    const rgb = paletteRgb[lbl];
    const buf = layerBuffers[lbl];
    buf.data[outIdx] = rgb.r;
    buf.data[outIdx + 1] = rgb.g;
    buf.data[outIdx + 2] = rgb.b;
    buf.data[outIdx + 3] = 255;
    buf.pixelCount++;
  }

  const masks = layerBuffers.map((buf, idx) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.putImageData(new ImageData(buf.data, w, h), 0, 0);
    return {
      idx,
      maskDataUrl: c.toDataURL('image/png'),
      pixelCount: buf.pixelCount,
    };
  });

  return { canvas: destCanvas, masks };
}
