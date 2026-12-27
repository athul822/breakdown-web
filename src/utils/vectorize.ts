/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { TraceSetup } from '../components/TraceMode';

type TraceGridData = NonNullable<TraceSetup['grid']>;

export interface VectorLayer {
  idx: number;
  pathData: string;
  pixelCount: number;
}

export interface VectorBreakdown {
  width: number;
  height: number;
  layers: VectorLayer[];
}

interface Pt {
  x: number;
  y: number;
}

// Direction deltas for y-down screen coordinates: 0=E, 1=S, 2=W, 3=N
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

/**
 * Formats a coordinate compactly while retaining 0.01px precision
 * (sub-pixel sharp even when scaled up to 8K resolution).
 */
function fmt(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  // Strip trailing zeros cleanly
  return rounded.toFixed(2).replace(/\.?0+$/, '');
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Removes collinear interior points along straight horizontal/vertical runs.
 * Symmetric and starting-point-independent for closed loops.
 */
function compressCollinearClosed(pts: Pt[]): Pt[] {
  const n = pts.length;
  if (n <= 4) return pts;
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const cross = (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
    if (cross !== 0) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : pts;
}

function compressCollinearOpen(pts: Pt[]): Pt[] {
  const n = pts.length;
  if (n <= 2) return pts;
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < n - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const cross = (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
    if (cross !== 0) {
      out.push(curr);
    }
  }
  out.push(pts[n - 1]);
  return out;
}

/**
 * Symmetric clamped Chaikin corner-cutting.
 * - Completely direction-symmetric so touching color layers trace identical shared curves.
 * - Clamps setback distance so long straight edges stay razor-straight while 1px staircases melt into smooth curves.
 */
function chaikinClosed(pts: Pt[], maxSetback: number): Pt[] {
  const n = pts.length;
  if (n < 3) return pts;
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];

    const dx1 = prev.x - curr.x;
    const dy1 = prev.y - curr.y;
    const len1 = Math.hypot(dx1, dy1);

    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);

    if (len1 > 1e-4) {
      const s1 = Math.min(len1 * 0.25, maxSetback);
      out.push({ x: curr.x + (dx1 / len1) * s1, y: curr.y + (dy1 / len1) * s1 });
    }
    if (len2 > 1e-4) {
      const s2 = Math.min(len2 * 0.25, maxSetback);
      out.push({ x: curr.x + (dx2 / len2) * s2, y: curr.y + (dy2 / len2) * s2 });
    }
  }
  return out;
}

function chaikinOpen(pts: Pt[], maxSetback: number): Pt[] {
  const n = pts.length;
  if (n <= 2) return pts;
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < n - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];

    const dx1 = prev.x - curr.x;
    const dy1 = prev.y - curr.y;
    const len1 = Math.hypot(dx1, dy1);

    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);

    if (len1 > 1e-4) {
      const s1 = Math.min(len1 * 0.25, maxSetback);
      out.push({ x: curr.x + (dx1 / len1) * s1, y: curr.y + (dy1 / len1) * s1 });
    }
    if (len2 > 1e-4) {
      const s2 = Math.min(len2 * 0.25, maxSetback);
      out.push({ x: curr.x + (dx2 / len2) * s2, y: curr.y + (dy2 / len2) * s2 });
    }
  }
  out.push(pts[n - 1]);
  return out;
}

/**
 * Emits a smooth SVG path using midpoint quadratic Beziers (direction-symmetric).
 */
function closedPtsToSvgPath(pts: Pt[]): string {
  const n = pts.length;
  if (n < 3) return '';
  const last = pts[n - 1];
  const first = pts[0];
  let d = `M${fmt((last.x + first.x) * 0.5)} ${fmt((last.y + first.y) * 0.5)}`;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const next = pts[(i + 1) % n];
    const mx = (p.x + next.x) * 0.5;
    const my = (p.y + next.y) * 0.5;
    d += `Q${fmt(p.x)} ${fmt(p.y)} ${fmt(mx)} ${fmt(my)}`;
  }
  return d + 'Z';
}

function openChainToSvgCommands(pts: Pt[], isStartOfSubpath: boolean): string {
  const n = pts.length;
  if (n < 2) return '';
  let d = isStartOfSubpath ? `M${fmt(pts[0].x)} ${fmt(pts[0].y)}` : '';
  if (n === 2) {
    return `${d}L${fmt(pts[1].x)} ${fmt(pts[1].y)}`;
  }
  const mx0 = (pts[0].x + pts[1].x) * 0.5;
  const my0 = (pts[0].y + pts[1].y) * 0.5;
  d += `L${fmt(mx0)} ${fmt(my0)}`;
  for (let i = 1; i < n - 1; i++) {
    const p = pts[i];
    const next = pts[i + 1];
    const mx = (p.x + next.x) * 0.5;
    const my = (p.y + next.y) * 0.5;
    d += `Q${fmt(p.x)} ${fmt(p.y)} ${fmt(mx)} ${fmt(my)}`;
  }
  d += `L${fmt(pts[n - 1].x)} ${fmt(pts[n - 1].y)}`;
  return d;
}

/**
 * Simplifies tiny near-collinear deviations along smoothed points symmetrically
 * to keep SVG strings compact without distorting curves.
 */
function pruneTinyCollinearClosed(pts: Pt[], tolSq: number = 0.0025): Pt[] {
  const n = pts.length;
  if (n <= 4) return pts;
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n];
    const p = pts[i];
    const b = pts[(i + 1) % n];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abLenSq = abx * abx + aby * aby;
    if (abLenSq < 1e-6) continue;
    const cross = (p.x - a.x) * aby - (p.y - a.y) * abx;
    if ((cross * cross) / abLenSq > tolSq) {
      out.push(p);
    }
  }
  return out.length >= 3 ? out : pts;
}

function pruneTinyCollinearOpen(pts: Pt[], tolSq: number = 0.0025): Pt[] {
  const n = pts.length;
  if (n <= 3) return pts;
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < n - 1; i++) {
    const a = pts[i - 1];
    const p = pts[i];
    const b = pts[i + 1];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abLenSq = abx * abx + aby * aby;
    if (abLenSq < 1e-6) continue;
    const cross = (p.x - a.x) * aby - (p.y - a.y) * abx;
    if ((cross * cross) / abLenSq > tolSq) {
      out.push(p);
    }
  }
  out.push(pts[n - 1]);
  return out;
}

/**
 * Computes which grid vertices must remain fixed (image borders and 3+/4-label junctions)
 * so touching vector regions lock together cleanly with zero gaps.
 */
function computePinnedVertices(labels: Int16Array, w: number, h: number): Uint8Array {
  const vw = w + 1;
  const vh = h + 1;
  const pinned = new Uint8Array(vw * vh);

  for (let vy = 0; vy < vh; vy++) {
    const rowOffset = vy * vw;
    const onBorderY = vy === 0 || vy === h;
    for (let vx = 0; vx < vw; vx++) {
      if (onBorderY || vx === 0 || vx === w) {
        pinned[rowOffset + vx] = 1;
        continue;
      }

      const l0 = labels[(vy - 1) * w + (vx - 1)];
      const l1 = labels[(vy - 1) * w + vx];
      const l2 = labels[vy * w + (vx - 1)];
      const l3 = labels[vy * w + vx];

      // Count distinct labels in 2x2 neighborhood (fast inline check, zero allocations)
      let distinct = 1;
      if (l1 !== l0) distinct++;
      if (l2 !== l0 && l2 !== l1) distinct++;
      if (l3 !== l0 && l3 !== l1 && l3 !== l2) distinct++;

      if (distinct >= 3) {
        pinned[rowOffset + vx] = 1;
      }
    }
  }

  return pinned;
}

/**
 * Traces a multi-label solid-color label map into smooth, watertight, infinitely-zoomable SVG paths.
 */
export function traceLabelMapToVectorLayers(
  labels: Int16Array,
  w: number,
  h: number,
  numClasses: number,
  edgeSoftness: number = 45
): VectorBreakdown {
  const vw = w + 1;
  const totalPixels = w * h;
  const pinned = computePinnedVertices(labels, w, h);

  // Determine smoothing passes & max corner setback from edgeSoftness (0..100)
  // Even at edgeSoftness=0 we apply 1 subtle pass so diagonal pixel stairs become crisp smooth curves.
  const passes = edgeSoftness >= 60 ? 3 : edgeSoftness >= 20 ? 2 : 1;
  const maxSetback = edgeSoftness >= 60 ? 1.8 : edgeSoftness >= 20 ? 1.35 : 0.9;

  // Group pixel indices by class for O(W*H) total work instead of O(K*W*H)
  const pixelCounts = new Int32Array(numClasses);
  for (let p = 0; p < totalPixels; p++) {
    const lbl = labels[p];
    if (lbl >= 0 && lbl < numClasses) pixelCounts[lbl]++;
  }

  const classOffsets = new Int32Array(numClasses + 1);
  for (let c = 0; c < numClasses; c++) {
    classOffsets[c + 1] = classOffsets[c] + pixelCounts[c];
  }

  const classPixels = new Int32Array(classOffsets[numClasses]);
  const writeCursor = new Int32Array(classOffsets);
  for (let p = 0; p < totalPixels; p++) {
    const lbl = labels[p];
    if (lbl >= 0 && lbl < numClasses) {
      classPixels[writeCursor[lbl]++] = p;
    }
  }

  const outMask = new Uint8Array(vw * (h + 1));
  const layers: VectorLayer[] = [];

  for (let c = 0; c < numClasses; c++) {
    const count = pixelCounts[c];
    if (count === 0) {
      layers.push({ idx: c, pathData: '', pixelCount: 0 });
      continue;
    }

    const activeVertices: number[] = [];
    const startIdx = classOffsets[c];
    const endIdx = classOffsets[c + 1];

    const addEdge = (vx: number, vy: number, dir: number) => {
      const vid = vy * vw + vx;
      if (outMask[vid] === 0) activeVertices.push(vid);
      outMask[vid] |= 1 << dir;
    };

    // Emit directed boundary half-edges keeping label `c` on the right (CW outer, CCW hole)
    for (let i = startIdx; i < endIdx; i++) {
      const p = classPixels[i];
      const x = p % w;
      const y = (p - x) / w;

      // Top edge (East)
      if (y === 0 || labels[p - w] !== c) addEdge(x, y, 0);
      // Right edge (South)
      if (x === w - 1 || labels[p + 1] !== c) addEdge(x + 1, y, 1);
      // Bottom edge (West)
      if (y === h - 1 || labels[p + w] !== c) addEdge(x + 1, y + 1, 2);
      // Left edge (North)
      if (x === 0 || labels[p - 1] !== c) addEdge(x, y + 1, 3);
    }

    const subpaths: string[] = [];

    for (let i = 0; i < activeVertices.length; i++) {
      const startV = activeVertices[i];
      while (outMask[startV] !== 0) {
        // Pick lowest-bit outgoing direction
        let dir = 0;
        if (outMask[startV] & 1) dir = 0;
        else if (outMask[startV] & 2) dir = 1;
        else if (outMask[startV] & 4) dir = 2;
        else dir = 3;

        const loop: Pt[] = [];
        const loopPinned: boolean[] = [];

        let currV = startV;
        let currDir = dir;
        let safety = 0;

        while (safety++ < 1000000) {
          outMask[currV] &= ~(1 << currDir);
          const vx = currV % vw;
          const vy = (currV - vx) / vw;
          loop.push({ x: vx, y: vy });
          loopPinned.push(pinned[currV] === 1);

          const nx = vx + DX[currDir];
          const ny = vy + DY[currDir];
          const nextV = ny * vw + nx;

          if (nextV === startV) {
            break;
          }

          const mask = outMask[nextV];
          if (mask === 0) break;

          // Right-turn priority guarantees non-crossing cycles at checkerboard saddle points
          const p1 = (currDir + 1) & 3;
          const p2 = currDir;
          const p3 = (currDir + 3) & 3;
          let nextDir = p1;
          if (mask & (1 << p1)) nextDir = p1;
          else if (mask & (1 << p2)) nextDir = p2;
          else if (mask & (1 << p3)) nextDir = p3;
          else if (mask & (1 << ((currDir + 2) & 3))) nextDir = (currDir + 2) & 3;

          currV = nextV;
          currDir = nextDir;
        }

        if (loop.length < 3) continue;

        // Collect pinned vertex indices
        const pinIndices: number[] = [];
        for (let k = 0; k < loopPinned.length; k++) {
          if (loopPinned[k]) pinIndices.push(k);
        }

        if (pinIndices.length === 0) {
          // Fully interior island or hole: smooth closed loop
          let pts = compressCollinearClosed(loop);
          for (let pass = 0; pass < passes; pass++) {
            pts = chaikinClosed(pts, maxSetback);
          }
          pts = pruneTinyCollinearClosed(pts);
          const d = closedPtsToSvgPath(pts);
          if (d) subpaths.push(d);
        } else {
          // Split at pinned border/junction vertices so every shared edge stays 100% flush
          let pathCmd = '';
          const n = loop.length;
          for (let seg = 0; seg < pinIndices.length; seg++) {
            const sIdx = pinIndices[seg];
            const eIdx = pinIndices[(seg + 1) % pinIndices.length];
            const chain: Pt[] = [];
            let cur = sIdx;
            while (true) {
              chain.push(loop[cur]);
              if (cur === eIdx && chain.length > 1) break;
              cur = (cur + 1) % n;
              if (chain.length > n + 1) break;
            }
            let pts = compressCollinearOpen(chain);
            for (let pass = 0; pass < passes; pass++) {
              pts = chaikinOpen(pts, maxSetback);
            }
            pts = pruneTinyCollinearOpen(pts);
            pathCmd += openChainToSvgCommands(pts, seg === 0);
          }
          if (pathCmd) subpaths.push(`${pathCmd}Z`);
        }
      }
    }

    layers.push({
      idx: c,
      pathData: subpaths.join(''),
      pixelCount: count,
    });
  }

  return { width: w, height: h, layers };
}

export interface BuildSvgOptions {
  vectorData: VectorBreakdown;
  paletteHexes: string[];
  outputWidth?: number;
  outputHeight?: number;
  filterMode?: 'all' | 'solo' | 'buildup';
  activeIndex?: number | null;
  visibleCount?: number;
  includeSeamSeal?: boolean;
  outlineOverlay?: {
    dataUrl: string;
    opacity: number;
  } | null;
  grid?: TraceGridData | null;
}

/**
 * Generates SVG markup for the Reference Grid overlay in the target coordinate space.
 */
function buildGridSvgMarkup(grid: TraceGridData, targetWidth: number, targetHeight: number): string {
  const cols = grid.gridCols;
  const cellSize = targetWidth / cols;
  const rows = Math.ceil(targetHeight / cellSize);
  const rScale = grid.dimensions.width > 0 ? targetWidth / grid.dimensions.width : 1;
  const thickness = Math.max(0.1, grid.gridThickness * rScale);
  const color = escapeAttr(grid.gridColor);
  const opacity = grid.gridOpacity;

  const parts: string[] = [];
  parts.push(`<g id="reference-grid">`);

  // Vertical lines
  for (let i = 1; i < cols; i++) {
    const x = i * cellSize;
    parts.push(
      `<line x1="${fmt(x)}" y1="0" x2="${fmt(x)}" y2="${fmt(targetHeight)}" stroke="${color}" stroke-width="${fmt(thickness)}" stroke-opacity="${fmt(opacity)}" />`
    );
  }

  // Horizontal lines
  for (let j = 1; j < rows; j++) {
    const y = j * cellSize;
    parts.push(
      `<line x1="0" y1="${fmt(y)}" x2="${fmt(targetWidth)}" y2="${fmt(y)}" stroke="${color}" stroke-width="${fmt(thickness)}" stroke-opacity="${fmt(opacity)}" />`
    );
  }

  // Diagonal guide lines inside each cell
  const diagMode = grid.diagonalMode || 'square';
  if (grid.showDiagonalLeftRight) {
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const x0 = c * cellSize;
        const y0 = r * cellSize;
        if (x0 >= targetWidth || y0 >= targetHeight) continue;
        let x2: number;
        let y2: number;
        if (diagMode === 'fit-cell') {
          x2 = Math.min((c + 1) * cellSize, targetWidth);
          y2 = Math.min((r + 1) * cellSize, targetHeight);
        } else {
          const tMax = Math.min(cellSize, targetWidth - x0, targetHeight - y0);
          if (tMax <= 0) continue;
          x2 = x0 + tMax;
          y2 = y0 + tMax;
        }
        parts.push(
          `<line x1="${fmt(x0)}" y1="${fmt(y0)}" x2="${fmt(x2)}" y2="${fmt(y2)}" stroke="${color}" stroke-width="${fmt(thickness)}" stroke-opacity="${fmt(opacity)}" />`
        );
      }
    }
  }

  if (grid.showDiagonalRightLeft) {
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const x0 = c * cellSize;
        const y0 = r * cellSize;
        if (x0 >= targetWidth || y0 >= targetHeight) continue;
        let x1: number;
        let y1: number;
        let x2: number;
        let y2: number;
        if (diagMode === 'fit-cell') {
          x1 = Math.min((c + 1) * cellSize, targetWidth);
          y1 = y0;
          x2 = x0;
          y2 = Math.min((r + 1) * cellSize, targetHeight);
        } else {
          const tMin = Math.max(0, x0 + cellSize - targetWidth);
          const tMax = Math.min(cellSize, x0 + cellSize, targetHeight - y0);
          if (tMax <= tMin) continue;
          x1 = x0 + cellSize - tMin;
          y1 = y0 + tMin;
          x2 = x0 + cellSize - tMax;
          y2 = y0 + tMax;
        }
        parts.push(
          `<line x1="${fmt(x1)}" y1="${fmt(y1)}" x2="${fmt(x2)}" y2="${fmt(y2)}" stroke="${color}" stroke-width="${fmt(thickness)}" stroke-opacity="${fmt(opacity)}" />`
        );
      }
    }
  }

  // Outer border
  parts.push(
    `<rect x="0" y="0" width="${fmt(targetWidth)}" height="${fmt(targetHeight)}" fill="none" stroke="${color}" stroke-width="${fmt(Math.max(1.5, thickness * 1.2))}" stroke-opacity="${fmt(opacity)}" />`
  );

  // Coordinate labels
  const radius = 8 * rScale;
  const fontSize = Math.max(2, 9 * rScale);
  const strokeW = Math.max(0.25, rScale);

  const getRowLabel = (index: number) => {
    if (grid.gridLabelStyle === 'numbers') return String(index + 1);
    let label = '';
    let temp = index;
    while (temp >= 0) {
      label = String.fromCharCode((temp % 26) + 65) + label;
      temp = Math.floor(temp / 26) - 1;
    }
    return label;
  };

  const pushLabel = (x: number, y: number, text: string) => {
    parts.push(
      `<circle cx="${fmt(x)}" cy="${fmt(y)}" r="${fmt(radius)}" fill="#0f172a" fill-opacity="${fmt(0.8 * opacity)}" stroke="${color}" stroke-width="${fmt(strokeW)}" stroke-opacity="${fmt(opacity)}" />` +
        `<text x="${fmt(x)}" y="${fmt(y)}" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-size="${fmt(fontSize)}px" font-weight="bold" font-family="monospace">${escapeAttr(text)}</text>`
    );
  };

  if (grid.showTopLabels) {
    for (let i = 0; i < cols; i++) {
      const x = (i + 0.5) * cellSize;
      if (x <= targetWidth) pushLabel(x, 14 * rScale, String(i + 1));
    }
  }
  if (grid.showBottomLabels) {
    for (let i = 0; i < cols; i++) {
      const x = (i + 0.5) * cellSize;
      if (x <= targetWidth) pushLabel(x, targetHeight - 14 * rScale, String(i + 1));
    }
  }
  if (grid.showLeftLabels) {
    for (let j = 0; j < rows; j++) {
      const y = (j + 0.5) * cellSize;
      if (y <= targetHeight) pushLabel(14 * rScale, y, getRowLabel(j));
    }
  }
  if (grid.showRightLabels) {
    for (let j = 0; j < rows; j++) {
      const y = (j + 0.5) * cellSize;
      if (y <= targetHeight) pushLabel(targetWidth - 14 * rScale, y, getRowLabel(j));
    }
  }

  parts.push(`</g>`);
  return parts.join('\n');
}

/**
 * Serializes a VectorBreakdown into a clean, standalone layered SVG document.
 * Each solid color layer lives inside its own `<g id="layer-N" data-color="#...">`.
 */
export function buildLayeredSvgString(options: BuildSvgOptions): string {
  const {
    vectorData,
    paletteHexes,
    outputWidth = vectorData.width,
    outputHeight = vectorData.height,
    filterMode = 'all',
    activeIndex = null,
    visibleCount = vectorData.layers.length,
    includeSeamSeal = filterMode !== 'solo',
    outlineOverlay = null,
    grid = null,
  } = options;

  const { width: vw, height: vh, layers } = vectorData;
  const parts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${outputWidth}" height="${outputHeight}" viewBox="0 0 ${vw} ${vh}" shape-rendering="geometricPrecision">`,
  ];

  // Subtle same-color stroke drawn behind the fill seals sub-pixel AA gaps without bloating shapes
  const seamStrokeWidth = includeSeamSeal ? 0.6 : 0;

  parts.push(`<g id="paint-layers">`);
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    if (!layer.pathData) continue;

    if (filterMode === 'solo' && (activeIndex === null || layer.idx !== activeIndex)) continue;
    if (filterMode === 'buildup' && layer.idx >= visibleCount) continue;

    const hex = escapeAttr(paletteHexes[layer.idx] || '#000000');
    const strokeAttr =
      seamStrokeWidth > 0
        ? ` stroke="${hex}" stroke-width="${seamStrokeWidth}" stroke-linejoin="round" paint-order="stroke fill"`
        : '';

    parts.push(
      `  <g id="layer-${layer.idx + 1}" data-color="${hex}" data-pixels="${layer.pixelCount}">\n` +
        `    <path d="${layer.pathData}" fill="${hex}" fill-rule="evenodd"${strokeAttr} />\n` +
        `  </g>`
    );
  }
  parts.push(`</g>`);

  if (outlineOverlay && outlineOverlay.dataUrl) {
    parts.push(
      `<image id="outline-overlay" href="${escapeAttr(outlineOverlay.dataUrl)}" x="0" y="0" width="${vw}" height="${vh}" preserveAspectRatio="none" opacity="${fmt(outlineOverlay.opacity)}" />`
    );
  }

  if (grid && grid.showGrid) {
    parts.push(buildGridSvgMarkup(grid, vw, vh));
  }

  parts.push(`</svg>`);
  return parts.join('\n');
}

/**
 * Generates a lightweight standalone SVG data URL suitable for <img> tags (e.g. TraceMode).
 */
export function buildSingleLayerSvgDataUrl(
  vectorData: VectorBreakdown,
  layerIdx: number,
  hex: string
): string {
  const layer = vectorData.layers[layerIdx];
  const color = escapeAttr(hex || '#000000');
  const d = layer?.pathData || '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vectorData.width}" height="${vectorData.height}" viewBox="0 0 ${vectorData.width} ${vectorData.height}" shape-rendering="geometricPrecision">` +
    (d ? `<path d="${d}" fill="${color}" fill-rule="evenodd" />` : '') +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Computes aspect-preserving target dimensions with the long edge capped/scaled to `longEdge`.
 */
export function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  longEdge: number
): { width: number; height: number } {
  if (srcWidth <= 0 || srcHeight <= 0) return { width: longEdge, height: longEdge };
  if (srcWidth >= srcHeight) {
    return {
      width: Math.round(longEdge),
      height: Math.max(1, Math.round((srcHeight * longEdge) / srcWidth)),
    };
  }
  return {
    width: Math.max(1, Math.round((srcWidth * longEdge) / srcHeight)),
    height: Math.round(longEdge),
  };
}

/**
 * Renders a standalone SVG string natively at full target resolution (e.g. 4K or 8K)
 * onto an HTMLCanvasElement without blurry raster upscaling.
 */
export function renderSvgToCanvas(
  svgString: string,
  targetWidth: number,
  targetHeight: number
): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();

    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error('Could not allocate canvas memory at this resolution. Try 4K or Vector SVG.'));
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
        URL.revokeObjectURL(url);
        resolve(canvas);
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };

    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(new Error(`Failed to rasterize vector SVG at ${targetWidth}x${targetHeight}: ${String(err)}`));
    };

    img.src = url;
  });
}
