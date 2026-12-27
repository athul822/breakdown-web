/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Real-time ArUco marker detection, saved registration board matching,
 * orientation/mirror validation, stability hysteresis, and off-main-thread
 * detection loop controller (Stage 2A).
 *
 * Reuses the existing `ArRegistrationBoard`, dictionary definitions from
 * `ARUCO_DICTIONARIES`, and `js-aruco2` `AR.Detector` (executed in a Web Worker
 * in the browser and injectable for Node automated tests).
 *
 * Stage 2A scope: NO homography, NO perspective correction, NO artwork projection.
 */

import {
  BoardDetectionResult,
  BoardDetectionStabilityConfig,
  BoardDetectionStabilitySnapshot,
  BoardDetectionStatus,
  BoardOrientationAnalysis,
  DetectionLoopConfig,
  DetectionPassSelection,
  FrameDetectorBackend,
  MatchedBoardMarker,
  MissingBoardMarker,
  Point2DPx,
  RawDetectedMarker,
  RawDetectionFrameOutput,
  StabilityState,
  UnknownDetectedMarker,
} from './cameraTypes';
import { ARUCO_DICTIONARIES } from './dictionaryData';
import { ArRegistrationBoard, ArucoDictionaryId, MarkerCornerId } from './types';

// ---------------------------------------------------------------------------
// Defaults & Constants
// ---------------------------------------------------------------------------

/**
 * Safe maximum Hamming distances per dictionary:
 *   - ARUCO_MIP_36h12 has minimum Hamming distance τ = 12; allowing up to 5
 *     keeps strong false-positive rejection while tolerating minor glare/print noise.
 *   - ARUCO_4X4_250 has minimum Hamming distance τ = 3; js-aruco2 matches strictly
 *     `distance < tau`, so `tau = 2` allows 0–1 bit errors without cross-ID collisions.
 */
export const DEFAULT_MAX_HAMMING_BY_DICTIONARY: Readonly<Record<ArucoDictionaryId, number>> = {
  ARUCO_MIP_36h12: 5,
  ARUCO_4X4_250: 2,
};

export const DEFAULT_STABILITY_CONFIG: Readonly<BoardDetectionStabilityConfig> = {
  requiredConsecutiveFrames: 5,
  maxMissedFramesBeforeLost: 3,
  windowSize: 8,
};

export const DEFAULT_DETECTION_LOOP_CONFIG: Readonly<DetectionLoopConfig> = {
  targetFps: 10,
  maxDetectionWidth: 960,
  enableMirrorFallback: true,
  stability: { ...DEFAULT_STABILITY_CONFIG },
};

const CORNER_ORDER: readonly MarkerCornerId[] = ['TL', 'TR', 'BR', 'BL'];

// ---------------------------------------------------------------------------
// Geometry Helpers (2D image-space only — no homography)
// ---------------------------------------------------------------------------

export function normalizeAngleDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

export function computeMarkerCenter(
  corners: readonly [Point2DPx, Point2DPx, Point2DPx, Point2DPx]
): Point2DPx {
  return {
    x: (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4,
    y: (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4,
  };
}

/**
 * Compute marker rotation in image space from its logical top edge `corners[0] -> corners[1]`
 * (where `corners` are `[TL, TR, BR, BL]` ordered by `js-aruco2`).
 */
export function extractMarkerRotation(
  corners: readonly [Point2DPx, Point2DPx, Point2DPx, Point2DPx]
): { rotationDeg: number; rotationQuarterTurns: 0 | 1 | 2 | 3 } {
  const dx = corners[1].x - corners[0].x;
  const dy = corners[1].y - corners[0].y;
  const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const rotationDeg = normalizeAngleDeg(rawDeg);
  const rotationQuarterTurns = (Math.round(rotationDeg / 90) % 4) as 0 | 1 | 2 | 3;
  return { rotationDeg, rotationQuarterTurns };
}

function cross2D(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function signedPolygonArea(pts: readonly Point2DPx[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/**
 * Verify that the four detected board corners (`TL, TR, BR, BL`) form a clean,
 * non-self-intersecting convex quadrilateral whose winding agrees with whether
 * individual markers matched normally or horizontally mirrored.
 *
 * Does NOT guess when geometry is crossed, collinear, duplicated, or contradictory:
 * returns `orientationStatus: 'ambiguous'` with a clear explanation instead.
 */
export function analyzeBoardOrientation(params: {
  matchedByCorner: Partial<Record<MarkerCornerId, MatchedBoardMarker>>;
  hasDuplicateConflict: boolean;
  duplicateIds?: readonly number[];
}): BoardOrientationAnalysis {
  const { matchedByCorner, hasDuplicateConflict, duplicateIds = [] } = params;

  const tl = matchedByCorner.TL;
  const tr = matchedByCorner.TR;
  const br = matchedByCorner.BR;
  const bl = matchedByCorner.BL;

  if (!tl || !tr || !br || !bl) {
    return {
      orientationStatus: 'incomplete',
      quadWinding: 'none',
      signedAreaPx2: 0,
      boardRotationDeg: null,
      isMirrored: false,
      ambiguityReason: null,
    };
  }

  if (hasDuplicateConflict) {
    return {
      orientationStatus: 'ambiguous',
      quadWinding: 'none',
      signedAreaPx2: 0,
      boardRotationDeg: null,
      isMirrored: false,
      ambiguityReason: `Duplicate competing detections found for board marker ID${
        duplicateIds.length === 1 ? '' : 's'
      } [${duplicateIds.join(', ')}].`,
    };
  }

  const allFour = [tl, tr, br, bl];
  const mirroredCount = allFour.filter((m) => m.mirrored).length;
  if (mirroredCount > 0 && mirroredCount < 4) {
    return {
      orientationStatus: 'ambiguous',
      quadWinding: 'none',
      signedAreaPx2: 0,
      boardRotationDeg: null,
      isMirrored: false,
      ambiguityReason:
        'Mixed mirrored and unmirrored marker orientations detected in the same frame.',
    };
  }

  const markersAreMirrored = mirroredCount === 4;
  const pts = [tl.center, tr.center, br.center, bl.center];

  // Check perimeter & signed area
  let perimeter = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const signedAreaPx2 = signedPolygonArea(pts);
  const absArea = Math.abs(signedAreaPx2);
  const minAreaThreshold = Math.max(100, (perimeter * perimeter) * 0.005);

  if (perimeter < 20 || absArea < minAreaThreshold) {
    return {
      orientationStatus: 'ambiguous',
      quadWinding: 'degenerate',
      signedAreaPx2,
      boardRotationDeg: null,
      isMirrored: markersAreMirrored,
      ambiguityReason:
        'Detected board corners appear collapsed or nearly collinear in the camera view.',
    };
  }

  // Strict convexity check along TL -> TR -> BR -> BL -> TL
  // In image coordinates (+X right, +Y down):
  //   - All positive cross products = CW (normal unmirrored view)
  //   - All negative cross products = CCW (horizontally mirrored view)
  //   - Mixed signs = crossed/bowtie quad (corner tabs swapped or false match)
  const crossSigns: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const e1x = b.x - a.x;
    const e1y = b.y - a.y;
    const e2x = c.x - b.x;
    const e2y = c.y - b.y;
    const lenProd = Math.hypot(e1x, e1y) * Math.hypot(e2x, e2y);
    const cross = cross2D(e1x, e1y, e2x, e2y);
    const eps = Math.max(1e-3, lenProd * 0.02);
    if (Math.abs(cross) <= eps) {
      return {
        orientationStatus: 'ambiguous',
        quadWinding: 'degenerate',
        signedAreaPx2,
        boardRotationDeg: null,
        isMirrored: markersAreMirrored,
        ambiguityReason:
          'Three or more board corners are nearly collinear; verify corner marker placement.',
      };
    }
    crossSigns.push(cross > 0 ? 1 : -1);
  }

  const allPos = crossSigns.every((s) => s > 0);
  const allNeg = crossSigns.every((s) => s < 0);

  if (!allPos && !allNeg) {
    return {
      orientationStatus: 'ambiguous',
      quadWinding: 'degenerate',
      signedAreaPx2,
      boardRotationDeg: null,
      isMirrored: markersAreMirrored,
      ambiguityReason:
        'Corner order TL → TR → BR → BL crosses over itself. Check that each marker tab is placed at its labelled corner.',
    };
  }

  const quadWinding = allPos ? 'cw' : 'ccw';
  const boardRotationDeg = normalizeAngleDeg(
    (Math.atan2(tr.center.y - tl.center.y, tr.center.x - tl.center.x) * 180) / Math.PI
  );

  // Confirm marker bit-pattern handedness matches physical quad winding
  if (!markersAreMirrored && quadWinding === 'ccw') {
    return {
      orientationStatus: 'ambiguous',
      quadWinding,
      signedAreaPx2,
      boardRotationDeg,
      isMirrored: false,
      ambiguityReason:
        'Markers are unmirrored but corner layout TL → TR → BR → BL is reversed (counter-clockwise). Check corner tab positions.',
    };
  }

  if (markersAreMirrored && quadWinding === 'cw') {
    return {
      orientationStatus: 'ambiguous',
      quadWinding,
      signedAreaPx2,
      boardRotationDeg,
      isMirrored: true,
      ambiguityReason:
        'Markers appear mirrored but corner layout TL → TR → BR → BL is clockwise. Check camera mirroring and corner tab placement.',
    };
  }

  return {
    orientationStatus: markersAreMirrored ? 'mirrored' : 'normal',
    quadWinding,
    signedAreaPx2,
    boardRotationDeg,
    isMirrored: markersAreMirrored,
    ambiguityReason: null,
  };
}

// ---------------------------------------------------------------------------
// Detection Stability Tracker (Multi-frame confirmation + hysteresis)
// ---------------------------------------------------------------------------

export class BoardDetectionStabilityTracker {
  private config: BoardDetectionStabilityConfig;
  private consecutiveValidFrames = 0;
  private consecutiveInvalidFrames = 0;
  private isLocked = false;
  private recentWindow: boolean[] = [];
  private lastDetectedAt: string | null = null;

  constructor(config?: Partial<BoardDetectionStabilityConfig>) {
    this.config = {
      requiredConsecutiveFrames: Math.max(
        1,
        Math.round(config?.requiredConsecutiveFrames ?? DEFAULT_STABILITY_CONFIG.requiredConsecutiveFrames)
      ),
      maxMissedFramesBeforeLost: Math.max(
        1,
        Math.round(config?.maxMissedFramesBeforeLost ?? DEFAULT_STABILITY_CONFIG.maxMissedFramesBeforeLost)
      ),
      windowSize: Math.max(
        1,
        Math.round(config?.windowSize ?? DEFAULT_STABILITY_CONFIG.windowSize)
      ),
    };
  }

  public getConfig(): BoardDetectionStabilityConfig {
    return { ...this.config };
  }

  public setConfig(config: Partial<BoardDetectionStabilityConfig>): void {
    this.config = {
      requiredConsecutiveFrames: Math.max(
        1,
        Math.round(config.requiredConsecutiveFrames ?? this.config.requiredConsecutiveFrames)
      ),
      maxMissedFramesBeforeLost: Math.max(
        1,
        Math.round(config.maxMissedFramesBeforeLost ?? this.config.maxMissedFramesBeforeLost)
      ),
      windowSize: Math.max(1, Math.round(config.windowSize ?? this.config.windowSize)),
    };
    if (this.recentWindow.length > this.config.windowSize) {
      this.recentWindow = this.recentWindow.slice(-this.config.windowSize);
    }
  }

  public reset(): void {
    this.consecutiveValidFrames = 0;
    this.consecutiveInvalidFrames = 0;
    this.isLocked = false;
    this.recentWindow = [];
    this.lastDetectedAt = null;
  }

  public update(
    frameStatus: BoardDetectionStatus,
    timestampIso: string
  ): {
    effectiveStatus: BoardDetectionStatus;
    snapshot: BoardDetectionStabilitySnapshot;
    lastDetectedAt: string | null;
  } {
    const isValidFour = frameStatus === 'four-detected';

    this.recentWindow.push(isValidFour);
    if (this.recentWindow.length > this.config.windowSize) {
      this.recentWindow.shift();
    }

    let stabilityState: StabilityState;
    let effectiveStatus: BoardDetectionStatus;

    if (isValidFour) {
      this.consecutiveValidFrames++;
      this.consecutiveInvalidFrames = 0;
      this.lastDetectedAt = timestampIso;

      if (this.consecutiveValidFrames >= this.config.requiredConsecutiveFrames) {
        this.isLocked = true;
      }

      if (this.isLocked) {
        stabilityState = 'stable';
        effectiveStatus = 'board-recognised';
      } else {
        stabilityState = 'acquiring';
        effectiveStatus = 'four-detected';
      }
    } else {
      // Orientation ambiguity or explicit wrong-board replacement invalidates immediately
      // if sustained, and never counts toward a positive lock.
      this.consecutiveValidFrames = 0;
      this.consecutiveInvalidFrames++;

      if (
        this.isLocked &&
        frameStatus !== 'board-orientation-ambiguous' &&
        frameStatus !== 'board-not-recognised' &&
        this.consecutiveInvalidFrames < this.config.maxMissedFramesBeforeLost
      ) {
        // Hysteresis grace period so a single glare/motion-blur frame doesn't flicker
        stabilityState = 'holding';
        effectiveStatus = 'board-recognised';
      } else {
        const wasLocked = this.isLocked;
        this.isLocked = false;
        stabilityState = wasLocked ? 'lost' : 'idle';
        effectiveStatus = frameStatus;
      }
    }

    const validInWindow = this.recentWindow.reduce((acc, v) => acc + (v ? 1 : 0), 0);
    const stabilityRatio =
      this.recentWindow.length > 0 ? validInWindow / this.recentWindow.length : 0;
    const lockProgress = this.isLocked
      ? 1
      : Math.min(1, this.consecutiveValidFrames / this.config.requiredConsecutiveFrames);

    return {
      effectiveStatus,
      lastDetectedAt: this.lastDetectedAt,
      snapshot: {
        stabilityState,
        consecutiveValidFrames: this.consecutiveValidFrames,
        consecutiveInvalidFrames: this.consecutiveInvalidFrames,
        requiredConsecutiveFrames: this.config.requiredConsecutiveFrames,
        maxMissedFramesBeforeLost: this.config.maxMissedFramesBeforeLost,
        lockProgress,
        stabilityRatio,
        isStable: this.isLocked,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Saved Board Matching
// ---------------------------------------------------------------------------

function areCentersDistinct(a: Point2DPx, b: Point2DPx, minDistPx = 14): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) >= minDistPx;
}

/**
 * Match raw detected ArUco markers against a selected saved `ArRegistrationBoard`
 * strictly by marker ID and semantic corner assignment (`TL`, `TR`, `BR`, `BL`).
 *
 * Rejects unknown markers, tracks missing markers, identifies marker rotations,
 * detects duplicate/ambiguous orientation states, and updates stability hysteresis.
 */
export function matchBoardMarkers(params: {
  board: ArRegistrationBoard;
  rawMarkers: readonly RawDetectedMarker[];
  frameWidth: number;
  frameHeight: number;
  processingMs: number;
  usedMirrorPass: boolean;
  selectedPass?: DetectionPassSelection;
  processingFrameWidth?: number;
  processingFrameHeight?: number;
  detectionScaleX?: number;
  detectionScaleY?: number;
  stabilityTracker: BoardDetectionStabilityTracker;
  passConflict?: string | null;
  timestampIso?: string;
  error?: string;
}): BoardDetectionResult {
  const {
    board,
    rawMarkers,
    frameWidth,
    frameHeight,
    processingMs,
    usedMirrorPass,
    selectedPass,
    processingFrameWidth,
    processingFrameHeight,
    detectionScaleX,
    detectionScaleY,
    stabilityTracker,
    passConflict = null,
    timestampIso = new Date().toISOString(),
    error,
  } = params;

  const expectedById = new Map<number, (typeof board.markers)[number]>();
  for (const m of board.markers) {
    expectedById.set(m.id, m);
  }

  const matchedCandidates = new Map<number, MatchedBoardMarker[]>();
  const unknownMarkers: UnknownDetectedMarker[] = [];

  for (const raw of rawMarkers) {
    const center = computeMarkerCenter(raw.corners);
    const { rotationDeg, rotationQuarterTurns } = extractMarkerRotation(raw.corners);
    const expected = expectedById.get(raw.id);

    if (!expected) {
      unknownMarkers.push({
        id: raw.id,
        corners: raw.corners,
        center,
        rotationDeg,
        rotationQuarterTurns,
        hammingDistance: raw.hammingDistance,
        mirrored: raw.mirrored,
      });
      continue;
    }

    const matched: MatchedBoardMarker = {
      id: raw.id,
      corner: expected.corner,
      label: expected.label,
      corners: raw.corners,
      center,
      rotationDeg,
      rotationQuarterTurns,
      hammingDistance: raw.hammingDistance,
      mirrored: raw.mirrored,
    };

    const existing = matchedCandidates.get(raw.id) ?? [];
    existing.push(matched);
    matchedCandidates.set(raw.id, existing);
  }

  const matchedByCorner: Partial<Record<MarkerCornerId, MatchedBoardMarker>> = {};
  const duplicateIds: number[] = [];

  for (const [id, candidates] of matchedCandidates.entries()) {
    candidates.sort((a, b) => a.hammingDistance - b.hammingDistance);
    const best = candidates[0];

    // Check if there is a competing distinct detection of the exact same board ID
    // (e.g., two printed copies of the same marker or mixed normal/mirrored match).
    const hasCompeting = candidates.slice(1).some((other) => {
      if (other.mirrored !== best.mirrored) return true;
      return areCentersDistinct(best.center, other.center) && other.hammingDistance <= best.hammingDistance + 1;
    });
    if (hasCompeting) {
      duplicateIds.push(id);
    }

    matchedByCorner[best.corner] = best;
  }

  // Always return detected markers in semantic board corner order [TL, TR, BR, BL]
  const detectedMarkers: MatchedBoardMarker[] = [];
  const missingMarkers: MissingBoardMarker[] = [];

  for (const corner of CORNER_ORDER) {
    const expected = board.markers.find((m) => m.corner === corner)!;
    const found = matchedByCorner[corner];
    if (found) {
      detectedMarkers.push(found);
    } else {
      missingMarkers.push({
        id: expected.id,
        corner: expected.corner,
        label: expected.label,
      });
    }
  }

  const baseOrientation = analyzeBoardOrientation({
    matchedByCorner,
    hasDuplicateConflict: duplicateIds.length > 0,
    duplicateIds,
  });

  const orientation: BoardOrientationAnalysis = passConflict
    ? {
        ...baseOrientation,
        orientationStatus: 'ambiguous',
        ambiguityReason: passConflict,
      }
    : baseOrientation;

  // Determine raw single-frame detection status
  let frameStatus: BoardDetectionStatus;
  if (passConflict) {
    frameStatus = 'board-orientation-ambiguous';
  } else if (detectedMarkers.length === 4) {
    frameStatus =
      orientation.orientationStatus === 'ambiguous'
        ? 'board-orientation-ambiguous'
        : 'four-detected';
  } else if (detectedMarkers.length === 3) {
    frameStatus = 'three-of-four';
  } else if (detectedMarkers.length > 0) {
    frameStatus = 'detecting-markers';
  } else if (unknownMarkers.length > 0) {
    frameStatus = 'board-not-recognised';
  } else {
    frameStatus = 'searching';
  }

  const { effectiveStatus, snapshot, lastDetectedAt } = stabilityTracker.update(
    frameStatus,
    timestampIso
  );

  return {
    boardId: board.boardId,
    boardName: board.name,
    dictionary: board.dictionary,
    frameWidth,
    frameHeight,
    ...(processingFrameWidth != null ? { processingFrameWidth } : {}),
    ...(processingFrameHeight != null ? { processingFrameHeight } : {}),
    ...(detectionScaleX != null ? { detectionScaleX } : {}),
    ...(detectionScaleY != null ? { detectionScaleY } : {}),
    detectedMarkers,
    missingMarkers,
    unknownMarkers,
    orientation,
    frameStatus,
    detectionStatus: effectiveStatus,
    stability: snapshot,
    detectedAt: timestampIso,
    lastDetectedAt,
    processingMs,
    usedMirrorPass,
    ...(selectedPass ? { selectedPass } : {}),
    passConflict,
    ...(error ? { error } : {}),
  };
}

// ---------------------------------------------------------------------------
// Utility: Mirror RGBA Buffer (reusable helper for inline/Node tests & fallback)
// ---------------------------------------------------------------------------

export function mirrorRgbaHorizontally(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  dst?: Uint8ClampedArray
): Uint8ClampedArray {
  const out = dst && dst.length >= src.length ? dst : new Uint8ClampedArray(src.length);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y++) {
    const rowOffset = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const srcIdx = rowOffset + x * 4;
      const dstIdx = rowOffset + (width - 1 - x) * 4;
      out[dstIdx] = src[srcIdx];
      out[dstIdx + 1] = src[srcIdx + 1];
      out[dstIdx + 2] = src[srcIdx + 2];
      out[dstIdx + 3] = src[srcIdx + 3];
    }
  }
  return out;
}

/**
 * Transform raw corners detected on a horizontally mirrored frame back into
 * native camera-image coordinates: reflect X (`width - 1 - x`) and reorder
 * from mirrored detector order `[TR, TL, BL, BR]` to native camera-image order
 * `[TL, TR, BR, BL]` via permutation `[1, 0, 3, 2]`.
 */
export function transformMirroredMarkerCorners(
  corners: readonly Point2DPx[],
  frameWidth: number
): [Point2DPx, Point2DPx, Point2DPx, Point2DPx] {
  const reflected = corners.slice(0, 4).map((pt) => ({
    x: frameWidth - 1 - pt.x,
    y: pt.y,
  }));
  return [reflected[1], reflected[0], reflected[3], reflected[2]];
}

function getDistinctExpectedIds(
  markers: readonly RawDetectedMarker[],
  expectedSet: ReadonlySet<number>
): number[] {
  const seen = new Set<number>();
  for (const m of markers) {
    if (expectedSet.has(m.id)) seen.add(m.id);
  }
  return Array.from(seen).sort((a, b) => a - b);
}

/**
 * Shared normal vs. mirrored pass selection algorithm (mirrored verbatim in
 * `public/vendor/js-aruco2/arucoWorker.js`):
 *   - Count distinct expected board marker IDs in each pass.
 *   - Prefer the pass with strictly more distinct expected marker IDs.
 *   - Never merge duplicate detections of the same physical board across passes.
 *   - If both passes match an equal non-zero number of expected markers, treat
 *     as genuinely contradictory and return `passConflict` so ambiguity is reported.
 */
export function selectBestDetectionPass(
  normalMarkers: RawDetectedMarker[],
  mirrorMarkers: RawDetectedMarker[],
  expectedSet: ReadonlySet<number>
): {
  markers: RawDetectedMarker[];
  passConflict: string | null;
  selectedPass: DetectionPassSelection;
} {
  const normalIds = getDistinctExpectedIds(normalMarkers, expectedSet);
  const mirrorIds = getDistinctExpectedIds(mirrorMarkers, expectedSet);
  const normalCount = normalIds.length;
  const mirrorCount = mirrorIds.length;

  if (normalCount > mirrorCount) {
    return { markers: normalMarkers, passConflict: null, selectedPass: 'normal' };
  }
  if (mirrorCount > normalCount) {
    return { markers: mirrorMarkers, passConflict: null, selectedPass: 'mirrored' };
  }
  if (normalCount === 0) {
    if (normalMarkers.length > 0) {
      return { markers: normalMarkers, passConflict: null, selectedPass: 'normal' };
    }
    if (mirrorMarkers.length > 0) {
      return { markers: mirrorMarkers, passConflict: null, selectedPass: 'mirrored' };
    }
    return { markers: [], passConflict: null, selectedPass: 'none' };
  }

  return {
    markers: normalMarkers.concat(mirrorMarkers),
    selectedPass: 'conflict',
    passConflict: `Normal and mirrored detection passes matched an equal number of board markers (${normalCount} vs ${mirrorCount}): normal [${normalIds.join(
      ', '
    )}], mirrored [${mirrorIds.join(', ')}].`,
  };
}

/**
 * Helper to create a `FrameDetectorBackend` wrapping an already-loaded `js-aruco2`
 * `AR.Detector` constructor (used by Node automated tests and non-worker fallbacks).
 */
export function createJsArucoInlineBackend(ARModule: {
  DICTIONARIES: Record<string, { nBits: number; tau: number; codeList: Array<string | number> }>;
  Detector: new (config: { dictionaryName: string; maxHammingDistance: number }) => {
    detect: (image: { width: number; height: number; data: Uint8ClampedArray }) => Array<{
      id: number;
      corners: Array<{ x: number; y: number }>;
      hammingDistance?: number;
    }>;
  };
}): FrameDetectorBackend {
  // Register exact dictionary definitions from our single source of truth
  for (const dictId of Object.keys(ARUCO_DICTIONARIES) as ArucoDictionaryId[]) {
    const raw = ARUCO_DICTIONARIES[dictId];
    ARModule.DICTIONARIES[dictId] = {
      nBits: raw.spec.nBits,
      tau: raw.spec.minHammingDistance,
      codeList: [...raw.hexCodes],
    };
  }

  const detectorCache = new Map<string, InstanceType<typeof ARModule.Detector>>();
  let mirrorBuf: Uint8ClampedArray | null = null;

  const getDetector = (dictionaryId: ArucoDictionaryId, maxHammingDistance: number) => {
    const key = `${dictionaryId}:${maxHammingDistance}`;
    let det = detectorCache.get(key);
    if (!det) {
      det = new ARModule.Detector({ dictionaryName: dictionaryId, maxHammingDistance });
      detectorCache.set(key, det);
    }
    return det;
  };

  const mapRaw = (
    rawList: Array<{ id: number; corners: Array<{ x: number; y: number }>; hammingDistance?: number }>,
    mirrored: boolean,
    width: number
  ): RawDetectedMarker[] =>
    rawList.map((m) => ({
      id: m.id,
      hammingDistance: typeof m.hammingDistance === 'number' ? m.hammingDistance : 0,
      mirrored,
      corners: mirrored
        ? transformMirroredMarkerCorners(m.corners, width)
        : (m.corners.slice(0, 4).map((pt) => ({
            x: pt.x,
            y: pt.y,
          })) as [Point2DPx, Point2DPx, Point2DPx, Point2DPx]),
    }));

  return {
    detectFrame({
      width,
      height,
      data,
      dictionaryId,
      maxHammingDistance,
      expectedIds,
      enableMirrorFallback,
    }): RawDetectionFrameOutput {
      const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const detector = getDetector(dictionaryId, maxHammingDistance);
      const expectedSet = new Set(expectedIds);

      const normalRaw = detector.detect({ width, height, data });
      const normalMarkers = mapRaw(normalRaw, false, width);
      const normalMatchedCount = getDistinctExpectedIds(normalMarkers, expectedSet).length;

      let selectedMarkers = normalMarkers;
      let passConflict: string | null = null;
      let usedMirrorPass = false;
      let selectedPass: DetectionPassSelection = normalMarkers.length > 0 ? 'normal' : 'none';

      if (enableMirrorFallback && normalMatchedCount < 4) {
        if (!mirrorBuf || mirrorBuf.length < data.length) {
          mirrorBuf = new Uint8ClampedArray(data.length);
        }
        const dst = mirrorBuf.subarray(0, data.length);
        mirrorRgbaHorizontally(data, width, height, dst);
        const mirrorRaw = detector.detect({ width, height, data: dst });
        usedMirrorPass = true;
        const mirrorMarkers = mapRaw(mirrorRaw, true, width);

        const chosen = selectBestDetectionPass(normalMarkers, mirrorMarkers, expectedSet);
        selectedMarkers = chosen.markers;
        passConflict = chosen.passConflict;
        selectedPass = chosen.selectedPass;
      }

      const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
      return {
        markers: selectedMarkers,
        usedMirrorPass,
        selectedPass,
        passConflict,
        processingMs: end - start,
      };
    },
    dispose() {
      detectorCache.clear();
      mirrorBuf = null;
    },
  };
}

// ---------------------------------------------------------------------------
// Browser Web Worker Backend (loads vendored js-aruco2 off main thread)
// ---------------------------------------------------------------------------

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
}

export interface WorkerDetectorBackendOptions {
  workerUrl?: string;
  /** Optional custom worker factory (used to load the real arucoWorker.js inside Node VM tests). */
  workerFactory?: (url: string) => WorkerLike;
}

export function createWorkerDetectorBackend(
  urlOrOptions: string | WorkerDetectorBackendOptions = '/vendor/js-aruco2/arucoWorker.js'
): FrameDetectorBackend {
  const options: WorkerDetectorBackendOptions =
    typeof urlOrOptions === 'string' ? { workerUrl: urlOrOptions } : urlOrOptions;
  const workerUrl = options.workerUrl ?? '/vendor/js-aruco2/arucoWorker.js';
  const createWorker =
    options.workerFactory ??
    ((url: string): WorkerLike => {
      if (typeof Worker === 'undefined') {
        throw new Error('Web Workers are not supported in this browser.');
      }
      return new Worker(url);
    });

  let worker: WorkerLike | null = null;
  let disposed = false;
  let isReady = false;
  let readyPromise: Promise<void> | null = null;
  let rejectInit: ((err: Error) => void) | null = null;
  let nextRequestId = 1;
  const pending = new Map<
    number,
    {
      resolve: (res: RawDetectionFrameOutput) => void;
    }
  >();

  const settleAllPending = (errorMessage?: string) => {
    for (const [, entry] of pending.entries()) {
      entry.resolve({
        markers: [],
        usedMirrorPass: false,
        passConflict: null,
        processingMs: 0,
        ...(errorMessage ? { error: errorMessage } : {}),
      });
    }
    pending.clear();
  };

  const teardownWorker = () => {
    isReady = false;
    readyPromise = null;
    rejectInit = null;
    if (worker) {
      const current = worker;
      worker = null;
      try {
        current.terminate();
      } catch {
        // Ignore terminate errors
      }
    }
  };

  const failWorker = (message: string) => {
    const err = new Error(message);
    const pendingReject = rejectInit;
    settleAllPending(message);
    teardownWorker();
    if (pendingReject) {
      pendingReject(err);
    }
  };

  const ensureWorker = (): Promise<void> => {
    if (isReady && worker) return Promise.resolve();
    if (readyPromise) return readyPromise;

    readyPromise = new Promise<void>((resolve, reject) => {
      rejectInit = reject;
      try {
        worker = createWorker(workerUrl);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        teardownWorker();
        reject(new Error(message));
        return;
      }

      const currentWorker = worker;

      const handleMessage = (event: MessageEvent) => {
        if (worker !== currentWorker || disposed) return;
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'ready') {
          isReady = true;
          rejectInit = null;
          resolve();
          return;
        }
        if (msg.type === 'fatal' || msg.type === 'error') {
          const errorMsg =
            typeof msg.error === 'string' ? msg.error : 'Worker initialization failed.';
          failWorker(errorMsg);
          return;
        }
        if (msg.type === 'result') {
          const entry = pending.get(msg.requestId);
          if (!entry) return;
          pending.delete(msg.requestId);
          entry.resolve({
            markers: Array.isArray(msg.markers) ? msg.markers : [],
            usedMirrorPass: Boolean(msg.usedMirrorPass),
            selectedPass:
              msg.selectedPass === 'normal' ||
              msg.selectedPass === 'mirrored' ||
              msg.selectedPass === 'conflict' ||
              msg.selectedPass === 'none'
                ? msg.selectedPass
                : undefined,
            passConflict: typeof msg.passConflict === 'string' ? msg.passConflict : null,
            processingMs: typeof msg.processingMs === 'number' ? msg.processingMs : 0,
            ...(typeof msg.error === 'string' ? { error: msg.error } : {}),
          });
        }
      };

      const handleError = (err: ErrorEvent) => {
        if (worker !== currentWorker || disposed) return;
        const message = err?.message || 'ArUco detector worker crashed.';
        failWorker(message);
      };

      currentWorker.addEventListener('message', handleMessage);
      currentWorker.addEventListener('error', handleError);

      // Push single-source-of-truth dictionary hex codes to the worker
      const dictionariesPayload: Record<
        string,
        { nBits: number; tau: number; hexCodes: readonly string[] }
      > = {};
      for (const dictId of Object.keys(ARUCO_DICTIONARIES) as ArucoDictionaryId[]) {
        const raw = ARUCO_DICTIONARIES[dictId];
        dictionariesPayload[dictId] = {
          nBits: raw.spec.nBits,
          tau: raw.spec.minHammingDistance,
          hexCodes: raw.hexCodes,
        };
      }

      try {
        currentWorker.postMessage({ type: 'init', dictionaries: dictionariesPayload });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to initialize ArUco detector worker.';
        failWorker(message);
      }
    });

    return readyPromise;
  };

  return {
    async detectFrame({
      width,
      height,
      data,
      dictionaryId,
      maxHammingDistance,
      expectedIds,
      enableMirrorFallback,
    }): Promise<RawDetectionFrameOutput> {
      if (disposed) {
        return { markers: [], usedMirrorPass: false, passConflict: null, processingMs: 0 };
      }
      try {
        await ensureWorker();
      } catch (err) {
        return {
          markers: [],
          usedMirrorPass: false,
          passConflict: null,
          processingMs: 0,
          error: err instanceof Error ? err.message : 'Failed to initialize ArUco detector.',
        };
      }
      if (disposed || !worker) {
        return { markers: [], usedMirrorPass: false, passConflict: null, processingMs: 0 };
      }

      const requestId = nextRequestId++;
      // Transfer a tight buffer copy so main thread never blocks waiting for worker reads
      const transferableBuffer =
        data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
          ? data.buffer
          : data.slice().buffer;

      return new Promise<RawDetectionFrameOutput>((resolve) => {
        pending.set(requestId, { resolve });
        try {
          worker!.postMessage(
            {
              type: 'detect',
              requestId,
              width,
              height,
              dictionaryId,
              maxHammingDistance,
              expectedIds,
              enableMirrorFallback,
              buffer: transferableBuffer,
            },
            [transferableBuffer]
          );
        } catch (err) {
          pending.delete(requestId);
          resolve({
            markers: [],
            usedMirrorPass: false,
            passConflict: null,
            processingMs: 0,
            error: err instanceof Error ? err.message : 'Failed to dispatch frame to detector worker.',
          });
        }
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const pendingReject = rejectInit;
      settleAllPending();
      teardownWorker();
      if (pendingReject) {
        pendingReject(new Error('ArUco detector worker was disposed.'));
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Controlled Live Video Detection Loop Controller
// ---------------------------------------------------------------------------

export interface DetectionLoopCallbacks {
  onResult: (result: BoardDetectionResult) => void;
  onError?: (errorMessage: string) => void;
}

export interface DetectionLoopControllerOptions {
  board: ArRegistrationBoard;
  backend?: FrameDetectorBackend;
  config?: Partial<DetectionLoopConfig>;
  callbacks: DetectionLoopCallbacks;
  /** Override rAF / cancelAF for deterministic Node tests. */
  requestFrame?: (cb: (ts: number) => void) => number;
  cancelFrame?: (id: number) => void;
}

function scaleMarkerCorners(
  rawMarkers: readonly RawDetectedMarker[],
  scaleX: number,
  scaleY: number
): RawDetectedMarker[] {
  if (Math.abs(scaleX - 1) < 1e-4 && Math.abs(scaleY - 1) < 1e-4) {
    return rawMarkers as RawDetectedMarker[];
  }
  return rawMarkers.map((m) => ({
    ...m,
    corners: m.corners.map((pt) => ({
      x: pt.x * scaleX,
      y: pt.y * scaleY,
    })) as [Point2DPx, Point2DPx, Point2DPx, Point2DPx],
  }));
}

/**
 * Owns the controlled detection loop, single reusable offscreen capture canvas,
 * stability tracker, and detector backend lifecycle — completely outside React state.
 */
export class ArBoardDetectionController {
  private board: ArRegistrationBoard;
  private readonly backend: FrameDetectorBackend;
  private readonly ownsBackend: boolean;
  private readonly callbacks: DetectionLoopCallbacks;
  private readonly stabilityTracker: BoardDetectionStabilityTracker;
  private readonly requestFrameFn: (cb: (ts: number) => void) => number;
  private readonly cancelFrameFn: (id: number) => void;

  private config: DetectionLoopConfig;
  private videoEl: HTMLVideoElement | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private captureCtx: CanvasRenderingContext2D | null = null;

  private running = false;
  private paused = false;
  private disposed = false;
  private inFlight = false;
  private rafId: number | null = null;
  private lastTickMs = 0;
  private boardEpoch = 0;

  constructor(options: DetectionLoopControllerOptions) {
    this.board = options.board;
    this.ownsBackend = !options.backend;
    this.backend = options.backend ?? createWorkerDetectorBackend();
    this.callbacks = options.callbacks;
    this.config = {
      targetFps: Math.max(1, options.config?.targetFps ?? DEFAULT_DETECTION_LOOP_CONFIG.targetFps),
      maxDetectionWidth: Math.max(
        160,
        options.config?.maxDetectionWidth ?? DEFAULT_DETECTION_LOOP_CONFIG.maxDetectionWidth
      ),
      enableMirrorFallback:
        options.config?.enableMirrorFallback ?? DEFAULT_DETECTION_LOOP_CONFIG.enableMirrorFallback,
      stability: {
        ...DEFAULT_STABILITY_CONFIG,
        ...(options.config?.stability ?? {}),
      },
    };
    this.stabilityTracker = new BoardDetectionStabilityTracker(this.config.stability);

    this.requestFrameFn =
      options.requestFrame ??
      ((cb) =>
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(cb)
          : (setTimeout(() => cb(Date.now()), 16) as unknown as number));

    this.cancelFrameFn =
      options.cancelFrame ??
      ((id) => {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(id);
        } else {
          clearTimeout(id);
        }
      });
  }

  public isRunning(): boolean {
    return this.running;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public getConfig(): DetectionLoopConfig {
    return {
      ...this.config,
      stability: { ...this.config.stability },
    };
  }

  public setBoard(board: ArRegistrationBoard): void {
    if (
      this.board.boardId === board.boardId &&
      this.board.dictionary === board.dictionary
    ) {
      this.board = board;
      return;
    }
    this.board = board;
    this.boardEpoch++;
    this.stabilityTracker.reset();
  }

  public resetStability(): void {
    this.boardEpoch++;
    this.stabilityTracker.reset();
  }

  public updateConfig(partial: Partial<DetectionLoopConfig>): void {
    if (partial.targetFps != null) {
      this.config.targetFps = Math.max(1, partial.targetFps);
    }
    if (partial.maxDetectionWidth != null) {
      this.config.maxDetectionWidth = Math.max(160, partial.maxDetectionWidth);
    }
    if (partial.enableMirrorFallback != null) {
      this.config.enableMirrorFallback = partial.enableMirrorFallback;
    }
    if (partial.stability) {
      this.config.stability = {
        ...this.config.stability,
        ...partial.stability,
      };
      this.stabilityTracker.setConfig(partial.stability);
    }
  }

  public start(videoEl: HTMLVideoElement): void {
    if (this.disposed) return;
    this.videoEl = videoEl;
    this.paused = false;
    if (this.running) return;
    this.running = true;
    this.lastTickMs = 0;
    this.scheduleNextTick();
  }

  public pause(): void {
    this.paused = true;
  }

  public resume(): void {
    if (this.disposed || !this.running) return;
    this.paused = false;
    this.lastTickMs = 0;
  }

  public stop(): void {
    this.running = false;
    this.paused = false;
    this.videoEl = null;
    if (this.rafId !== null) {
      this.cancelFrameFn(this.rafId);
      this.rafId = null;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.captureCanvas = null;
    this.captureCtx = null;
    if (this.ownsBackend) {
      this.backend.dispose();
    }
  }

  private scheduleNextTick(): void {
    if (!this.running || this.disposed) return;
    this.rafId = this.requestFrameFn((ts) => this.tick(ts));
  }

  private ensureCaptureCanvas(width: number, height: number): CanvasRenderingContext2D | null {
    if (typeof document === 'undefined') return null;
    if (!this.captureCanvas) {
      this.captureCanvas = document.createElement('canvas');
    }
    if (this.captureCanvas.width !== width || this.captureCanvas.height !== height) {
      this.captureCanvas.width = width;
      this.captureCanvas.height = height;
      this.captureCtx = null;
    }
    if (!this.captureCtx) {
      this.captureCtx = this.captureCanvas.getContext('2d', {
        willReadFrequently: true,
      });
    }
    return this.captureCtx;
  }

  private tick(timestampMs: number): void {
    this.rafId = null;
    if (!this.running || this.disposed) return;

    const minIntervalMs = 1000 / Math.max(1, this.config.targetFps);
    const shouldProcess =
      !this.paused &&
      !this.inFlight &&
      this.videoEl &&
      this.videoEl.readyState >= 2 &&
      this.videoEl.videoWidth > 0 &&
      this.videoEl.videoHeight > 0 &&
      (this.lastTickMs === 0 || timestampMs - this.lastTickMs >= minIntervalMs);

    if (shouldProcess && this.videoEl) {
      this.lastTickMs = timestampMs;
      void this.processVideoFrame(this.videoEl);
    }

    this.scheduleNextTick();
  }

  private async processVideoFrame(video: HTMLVideoElement): Promise<void> {
    const nativeW = video.videoWidth;
    const nativeH = video.videoHeight;
    if (nativeW <= 0 || nativeH <= 0) return;

    const scale =
      nativeW > this.config.maxDetectionWidth
        ? this.config.maxDetectionWidth / nativeW
        : 1;
    const detW = Math.max(64, Math.round(nativeW * scale));
    const detH = Math.max(64, Math.round(nativeH * scale));
    const scaleX = nativeW / detW;
    const scaleY = nativeH / detH;

    const ctx = this.ensureCaptureCanvas(detW, detH);
    if (!ctx) return;

    let imageData: ImageData;
    try {
      ctx.drawImage(video, 0, 0, detW, detH);
      imageData = ctx.getImageData(0, 0, detW, detH);
    } catch (err) {
      this.callbacks.onError?.(
        err instanceof Error ? err.message : 'Unable to read video frame.'
      );
      return;
    }

    const capturedBoard = this.board;
    const capturedEpoch = this.boardEpoch;
    const maxHamming =
      DEFAULT_MAX_HAMMING_BY_DICTIONARY[capturedBoard.dictionary] ?? 5;
    const expectedIds = capturedBoard.markers.map((m) => m.id);

    this.inFlight = true;
    try {
      const output = await this.backend.detectFrame({
        width: detW,
        height: detH,
        data: imageData.data,
        dictionaryId: capturedBoard.dictionary,
        maxHammingDistance: maxHamming,
        expectedIds,
        enableMirrorFallback: this.config.enableMirrorFallback,
      });

      // Drop stale frame results if stopped, disposed, or switched board mid-flight
      if (this.disposed || !this.running || capturedEpoch !== this.boardEpoch) {
        return;
      }

      const scaledRaw = scaleMarkerCorners(output.markers, scaleX, scaleY);
      const result = matchBoardMarkers({
        board: capturedBoard,
        rawMarkers: scaledRaw,
        frameWidth: nativeW,
        frameHeight: nativeH,
        processingFrameWidth: detW,
        processingFrameHeight: detH,
        detectionScaleX: scaleX,
        detectionScaleY: scaleY,
        processingMs: output.processingMs,
        usedMirrorPass: output.usedMirrorPass,
        selectedPass: output.selectedPass,
        passConflict: output.passConflict,
        stabilityTracker: this.stabilityTracker,
        error: output.error,
      });

      if (output.error) {
        this.callbacks.onError?.(output.error);
      }
      this.callbacks.onResult(result);
    } finally {
      this.inFlight = false;
    }
  }
}
