/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure TypeScript service for Stage 2B.1.1 Physical Alignment Accuracy Validation.
 *
 * Reuses the existing Stage 2B.1 homography transforms (`transformPoint`) and
 * video display mapping (`computeVideoDisplayRect`, `mapDisplayPointToImage`,
 * `mapImagePointToDisplay`) without modifying or duplicating the homography solver.
 */

import { Point2DPx } from './cameraTypes';
import {
  AlignmentSyncInput,
  AlignmentValidationExportReport,
  AlignmentValidationSession,
  AlignmentValidationStats,
  BoardMovementCheckResult,
  BoardPoseBaseline,
  ClientRectSnapshot,
  CoordinateDeltaSummary,
  CoordinateMappingDiagnostic,
  PointerEventSnapshot,
  RenderedCrosshairSnapshot,
  TargetPredictionDiagnostic,
  ValidationHomographySnapshot,
  ValidationSessionOptions,
  ValidationTapResult,
  ValidationTargetDefinition,
  ValidationTargetFraction,
  ValidationTargetId,
  ValidationTargetMeasurement,
  VideoDisplayRectSnapshot,
  VisualViewportSnapshot,
} from './alignmentValidationTypes';
import { roundMm } from './geometry';
import {
  computeVideoDisplayRect,
  mapDisplayPointToImage,
  mapImagePointToDisplay,
  transformPoint,
} from './homographyService';
import { BoardAlignmentDiagnostics, VideoFitMode } from './homographyTypes';
import { DrawingSurfaceGeometry, MarkerCornerId, Point2DMm } from './types';

/**
 * Initial PROVISIONAL physical board movement threshold (mm).
 * This is a provisional guard for detecting physical shifts during validation,
 * NOT a guaranteed system accuracy specification.
 */
export const DEFAULT_BOARD_MOVEMENT_THRESHOLD_MM = 0.5;

/**
 * Separate emergency pixel-space threshold (native video px) to catch sudden
 * camera or board jumps (and as a fallback if baseline inverse homography is unavailable).
 */
export const DEFAULT_EMERGENCY_MOVEMENT_THRESHOLD_PX = 16;

/** @deprecated Use DEFAULT_EMERGENCY_MOVEMENT_THRESHOLD_PX. */
export const DEFAULT_BOARD_MOVEMENT_THRESHOLD_PX = DEFAULT_EMERGENCY_MOVEMENT_THRESHOLD_PX;

/** Default maximum allowed board rotation shift (deg) before invalidating an active test. */
export const DEFAULT_BOARD_ROTATION_THRESHOLD_DEG = 3.5;

const CORNER_ORDER: readonly MarkerCornerId[] = ['TL', 'TR', 'BR', 'BL'];

/**
 * Exact 3×3 grid of physical reference targets defined as fractions of the
 * configured drawing surface dimensions (never hardcoded to A4).
 */
export const CALIBRATION_TARGET_GRID: readonly ValidationTargetFraction[] = [
  { id: 'TL', label: 'Top-Left', shortLabel: 'T-L', row: 0, col: 0, fracX: 0.1, fracY: 0.1 },
  { id: 'TC', label: 'Top-Centre', shortLabel: 'T-C', row: 0, col: 1, fracX: 0.5, fracY: 0.1 },
  { id: 'TR', label: 'Top-Right', shortLabel: 'T-R', row: 0, col: 2, fracX: 0.9, fracY: 0.1 },
  { id: 'ML', label: 'Middle-Left', shortLabel: 'M-L', row: 1, col: 0, fracX: 0.1, fracY: 0.5 },
  { id: 'C', label: 'Centre', shortLabel: 'CTR', row: 1, col: 1, fracX: 0.5, fracY: 0.5 },
  { id: 'MR', label: 'Middle-Right', shortLabel: 'M-R', row: 1, col: 2, fracX: 0.9, fracY: 0.5 },
  { id: 'BL', label: 'Bottom-Left', shortLabel: 'B-L', row: 2, col: 0, fracX: 0.1, fracY: 0.9 },
  { id: 'BC', label: 'Bottom-Centre', shortLabel: 'B-C', row: 2, col: 1, fracX: 0.5, fracY: 0.9 },
  { id: 'BR', label: 'Bottom-Right', shortLabel: 'B-R', row: 2, col: 2, fracX: 0.9, fracY: 0.9 },
] as const;

function isFinitePositive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isFiniteNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function isFinitePoint(pt: { x: number; y: number } | null | undefined): pt is Point2DPx {
  return Boolean(pt && isFiniteNumber(pt.x) && isFiniteNumber(pt.y));
}

function smallestAngleDiffDeg(aDeg: number, bDeg: number): number {
  let diff = ((aDeg - bDeg) % 360 + 540) % 360 - 180;
  if (diff < -180) diff += 360;
  return Math.abs(diff);
}

/**
 * Validate a drawing surface geometry before generating calibration targets.
 */
export function isValidDrawingSurfaceForValidation(
  surface: DrawingSurfaceGeometry | null | undefined
): surface is DrawingSurfaceGeometry {
  if (!surface) return false;
  return (
    isFinitePositive(surface.widthMm) &&
    isFinitePositive(surface.heightMm) &&
    Boolean(surface.positionMm) &&
    isFiniteNumber(surface.positionMm.xMm) &&
    isFiniteNumber(surface.positionMm.yMm)
  );
}

/**
 * Generate the nine physical calibration target coordinates for any configured
 * drawing surface (never hardcodes A4 dimensions).
 */
export function generateValidationTargets(
  drawingSurface: DrawingSurfaceGeometry
): ValidationTargetDefinition[] {
  if (!isValidDrawingSurfaceForValidation(drawingSurface)) {
    throw new Error('Drawing surface dimensions and position must be finite positive values.');
  }

  const { widthMm, heightMm, positionMm } = drawingSurface;
  return CALIBRATION_TARGET_GRID.map((t) => {
    const px = roundMm(widthMm * t.fracX);
    const py = roundMm(heightMm * t.fracY);
    return {
      ...t,
      paperMm: { xMm: px, yMm: py },
      boardMm: {
        xMm: roundMm(positionMm.xMm + px),
        yMm: roundMm(positionMm.yMm + py),
      },
    };
  });
}

/**
 * Build a clean homography diagnostics snapshot (kept distinct from physical measurements).
 */
export function snapshotHomographyDiagnostics(
  alignment: BoardAlignmentDiagnostics,
  capturedAt: string = new Date().toISOString()
): ValidationHomographySnapshot {
  return {
    status: alignment.status,
    conditionRatio: alignment.conditionRatio,
    fitError: alignment.fitError ? { ...alignment.fitError, perPointErrorsPx: [...alignment.fitError.perPointErrorsPx] } : null,
    leaveOneMarkerOut: alignment.leaveOneMarkerOut
      ? {
          ...alignment.leaveOneMarkerOut,
          perMarkerRmsePx: { ...alignment.leaveOneMarkerOut.perMarkerRmsePx },
          perMarkerMaxPx: { ...alignment.leaveOneMarkerOut.perMarkerMaxPx },
        }
      : null,
    centerFitToCornersError: alignment.centerFitToCornersError
      ? {
          ...alignment.centerFitToCornersError,
          perPointErrorsPx: [...alignment.centerFitToCornersError.perPointErrorsPx],
        }
      : null,
    mirrored: alignment.mirrored,
    boardRotationDeg: alignment.boardRotationDeg,
    capturedAt,
  };
}

/**
 * Capture a baseline marker pose — including the baseline inverse homography —
 * from the four live board marker centers so movement can be evaluated directly
 * in physical millimetres relative to the original board plane.
 */
export function captureBoardPoseBaseline(
  markerCentersPx: Partial<Record<MarkerCornerId, Point2DPx>> | null | undefined,
  alignment: BoardAlignmentDiagnostics,
  capturedAt: string = new Date().toISOString()
): BoardPoseBaseline | null {
  if (!markerCentersPx) return null;
  const complete: Partial<Record<MarkerCornerId, Point2DPx>> = {};
  const boardCoords: Partial<Record<MarkerCornerId, Point2DMm>> = {};
  const invH = alignment.imageToBoard;
  let allRecovered = Boolean(invH);

  for (const corner of CORNER_ORDER) {
    const pt = markerCentersPx[corner];
    if (!isFinitePoint(pt)) return null;
    complete[corner] = { x: pt.x, y: pt.y };

    if (invH && allRecovered) {
      const recovered = transformPoint(invH, pt);
      if (isFinitePoint(recovered)) {
        boardCoords[corner] = { xMm: recovered.x, yMm: recovered.y };
      } else {
        allRecovered = false;
      }
    }
  }

  return {
    markerCentersPx: complete as Record<MarkerCornerId, Point2DPx>,
    imageToBoard: invH ? ([...invH] as BoardPoseBaseline['imageToBoard']) : null,
    markerBoardMm: allRecovered
      ? (boardCoords as Record<MarkerCornerId, Point2DMm>)
      : null,
    mirrored: alignment.mirrored,
    boardRotationDeg: alignment.boardRotationDeg,
    capturedAt,
  };
}

/**
 * Evaluate whether the board or overhead camera moved relative to the baseline
 * pose captured when validation started.
 *
 * Uses the baseline inverse homography to measure marker displacement in physical
 * millimetres (independent of camera distance/perspective), paired with:
 *   - Mirroring flip check
 *   - Board rotation threshold check
 *   - Separate emergency pixel jump check
 */
export function detectBoardMovement(
  baseline: BoardPoseBaseline,
  alignment: BoardAlignmentDiagnostics,
  markerCentersPx: Partial<Record<MarkerCornerId, Point2DPx>> | null | undefined,
  options?: {
    movementThresholdMm?: number;
    emergencyMovementThresholdPx?: number;
    rotationThresholdDeg?: number;
  }
): BoardMovementCheckResult {
  const physicalThresholdMm =
    options?.movementThresholdMm ?? DEFAULT_BOARD_MOVEMENT_THRESHOLD_MM;
  const emergencyPixelThresholdPx =
    options?.emergencyMovementThresholdPx ?? DEFAULT_EMERGENCY_MOVEMENT_THRESHOLD_PX;
  const rotationThresholdDeg =
    options?.rotationThresholdDeg ?? DEFAULT_BOARD_ROTATION_THRESHOLD_DEG;

  const perMarkerShiftMm: Partial<Record<MarkerCornerId, number>> = {};
  let maxShiftPx = 0;
  let maxShiftMm: number | null = null;
  let rotationShiftDeg: number | null = null;

  if (markerCentersPx) {
    for (const corner of CORNER_ORDER) {
      const prevPx = baseline.markerCentersPx[corner];
      const currPx = markerCentersPx[corner];
      if (!isFinitePoint(currPx)) continue;

      const shiftPx = Math.hypot(currPx.x - prevPx.x, currPx.y - prevPx.y);
      if (isFiniteNumber(shiftPx) && shiftPx > maxShiftPx) {
        maxShiftPx = shiftPx;
      }

      if (baseline.imageToBoard && baseline.markerBoardMm) {
        const prevMm = baseline.markerBoardMm[corner];
        const currMm = transformPoint(baseline.imageToBoard, currPx);
        if (isFinitePoint(currMm)) {
          const shiftMm = Math.hypot(currMm.x - prevMm.xMm, currMm.y - prevMm.yMm);
          if (isFiniteNumber(shiftMm)) {
            perMarkerShiftMm[corner] = shiftMm;
            maxShiftMm = maxShiftMm === null ? shiftMm : Math.max(maxShiftMm, shiftMm);
          }
        }
      }
    }
  }

  if (baseline.boardRotationDeg !== null && alignment.boardRotationDeg !== null) {
    rotationShiftDeg = smallestAngleDiffDeg(
      baseline.boardRotationDeg,
      alignment.boardRotationDeg
    );
  }

  // 1. Mirroring flip
  if (
    baseline.mirrored !== null &&
    alignment.mirrored !== null &&
    baseline.mirrored !== alignment.mirrored
  ) {
    return {
      moved: true,
      trigger: 'mirror-changed',
      reason: 'Camera mirroring state changed during validation. Restart the test.',
      maxShiftMm,
      perMarkerShiftMm,
      maxShiftPx,
      rotationShiftDeg,
      physicalThresholdMm,
      emergencyPixelThresholdPx,
      rotationThresholdDeg,
    };
  }

  // 2. Rotation shift
  if (rotationShiftDeg !== null && rotationShiftDeg > rotationThresholdDeg) {
    return {
      moved: true,
      trigger: 'rotation-deg',
      reason: `Board rotated by ${rotationShiftDeg.toFixed(1)}° during validation (threshold ${rotationThresholdDeg.toFixed(1)}°). Restart the test so all nine targets share one pose.`,
      maxShiftMm,
      perMarkerShiftMm,
      maxShiftPx,
      rotationShiftDeg,
      physicalThresholdMm,
      emergencyPixelThresholdPx,
      rotationThresholdDeg,
    };
  }

  // 3. Emergency pixel jump check (catches sudden camera/board jumps immediately)
  if (maxShiftPx > emergencyPixelThresholdPx) {
    const mmNote = maxShiftMm !== null ? ` (~${maxShiftMm.toFixed(2)} mm)` : '';
    return {
      moved: true,
      trigger: 'emergency-px',
      reason: `Sudden camera/board jump detected: ${maxShiftPx.toFixed(1)} px${mmNote} exceeded emergency ${emergencyPixelThresholdPx} px threshold. All measurements invalidated.`,
      maxShiftMm,
      perMarkerShiftMm,
      maxShiftPx,
      rotationShiftDeg,
      physicalThresholdMm,
      emergencyPixelThresholdPx,
      rotationThresholdDeg,
    };
  }

  // 4. Primary physical movement check in mm via baseline inverse homography
  if (maxShiftMm !== null && maxShiftMm > physicalThresholdMm) {
    return {
      moved: true,
      trigger: 'physical-mm',
      reason: `Board or camera shifted by ${maxShiftMm.toFixed(2)} mm (${maxShiftPx.toFixed(1)} px), exceeding the provisional ${physicalThresholdMm.toFixed(2)} mm threshold. All measurements invalidated.`,
      maxShiftMm,
      perMarkerShiftMm,
      maxShiftPx,
      rotationShiftDeg,
      physicalThresholdMm,
      emergencyPixelThresholdPx,
      rotationThresholdDeg,
    };
  }

  return {
    moved: false,
    trigger: 'none',
    reason: null,
    maxShiftMm,
    perMarkerShiftMm,
    maxShiftPx,
    rotationShiftDeg,
    physicalThresholdMm,
    emergencyPixelThresholdPx,
    rotationThresholdDeg,
  };
}

/**
 * Map a pointer/touch client coordinate (`clientX`, `clientY`) into native
 * camera-image pixels, accurately accounting for CSS container offset, video
 * scaling, and `object-contain` letterboxing (or `object-cover` cropping).
 *
 * Note: DOM `clientX`/`clientY` and `getBoundingClientRect()` share CSS pixel
 * units regardless of `window.devicePixelRatio`. For DPR-scaled backing canvas
 * coordinates, use `mapBackingCanvasPointToImagePx`.
 */
export function mapClientPointToImagePx(
  clientX: number,
  clientY: number,
  containerRect: { left: number; top: number; width: number; height: number },
  imageW: number,
  imageH: number,
  fitMode: VideoFitMode = 'contain'
):
  | { ok: true; imagePx: Point2DPx; displayCssPx: Point2DPx }
  | { ok: false; errorCode: 'NON_FINITE_TAP' | 'OUTSIDE_VIDEO_FRAME'; message: string } {
  if (
    !isFiniteNumber(clientX) ||
    !isFiniteNumber(clientY) ||
    !containerRect ||
    !isFinitePositive(containerRect.width) ||
    !isFinitePositive(containerRect.height) ||
    !isFinitePositive(imageW) ||
    !isFinitePositive(imageH)
  ) {
    return {
      ok: false,
      errorCode: 'NON_FINITE_TAP',
      message: 'Tap coordinates or video dimensions are invalid.',
    };
  }

  const localCssX = clientX - containerRect.left;
  const localCssY = clientY - containerRect.top;

  const displayRect = computeVideoDisplayRect(
    containerRect.width,
    containerRect.height,
    imageW,
    imageH,
    fitMode
  );
  const imagePx = mapDisplayPointToImage({ x: localCssX, y: localCssY }, displayRect);

  if (!isFinitePoint(imagePx)) {
    return {
      ok: false,
      errorCode: 'NON_FINITE_TAP',
      message: 'Mapped camera coordinate is not finite.',
    };
  }

  if (
    imagePx.x < 0 ||
    imagePx.x > imageW ||
    imagePx.y < 0 ||
    imagePx.y > imageH
  ) {
    return {
      ok: false,
      errorCode: 'OUTSIDE_VIDEO_FRAME',
      message: 'Tap landed outside the active camera image (letterbox area). Tap directly on the target inside the video feed.',
    };
  }

  return {
    ok: true,
    imagePx,
    displayCssPx: { x: localCssX, y: localCssY },
  };
}

/**
 * Convert DPR-scaled canvas backing-store coordinates (e.g., `canvas.width` space)
 * into native camera-image pixels.
 */
export function mapBackingCanvasPointToImagePx(
  backingX: number,
  backingY: number,
  devicePixelRatio: number,
  containerW: number,
  containerH: number,
  imageW: number,
  imageH: number,
  fitMode: VideoFitMode = 'contain'
): ReturnType<typeof mapClientPointToImagePx> {
  if (!isFinitePositive(devicePixelRatio)) {
    return {
      ok: false,
      errorCode: 'NON_FINITE_TAP',
      message: 'Device pixel ratio must be a positive finite number.',
    };
  }
  return mapClientPointToImagePx(
    backingX / devicePixelRatio,
    backingY / devicePixelRatio,
    { left: 0, top: 0, width: containerW, height: containerH },
    imageW,
    imageH,
    fitMode
  );
}

/**
 * Forward-project a validation target's known physical board coordinate into
 * CSS display pixels for rendering prediction crosshairs on the overlay canvas.
 */
export function projectTargetToDisplayCssPx(
  target: ValidationTargetDefinition,
  alignment: BoardAlignmentDiagnostics,
  containerW: number,
  containerH: number,
  fitMode: VideoFitMode = 'contain'
): { imagePx: Point2DPx; displayPx: Point2DPx } | null {
  if (
    !alignment.valid ||
    !alignment.boardToImage ||
    !isFinitePositive(alignment.frameWidth) ||
    !isFinitePositive(alignment.frameHeight)
  ) {
    return null;
  }
  const imagePx = transformPoint(alignment.boardToImage, {
    x: target.boardMm.xMm,
    y: target.boardMm.yMm,
  });
  if (!isFinitePoint(imagePx)) return null;

  const displayRect = computeVideoDisplayRect(
    containerW,
    containerH,
    alignment.frameWidth,
    alignment.frameHeight,
    fitMode
  );
  const displayPx = mapImagePointToDisplay(imagePx, displayRect);
  if (!isFinitePoint(displayPx)) return null;

  return { imagePx, displayPx };
}

/**
 * Evaluate a single physical target observation using the existing forward and
 * inverse homographies.
 *
 * Physical error is strictly calculated as the Euclidean distance between the
 * target's known physical board coordinate and the inverse-homography transform
 * of the observed camera tap (NEVER using a single constant px/mm ratio).
 */
export function evaluateValidationTarget(
  target: ValidationTargetDefinition,
  drawingSurface: DrawingSurfaceGeometry,
  observedImagePx: Point2DPx,
  alignment: BoardAlignmentDiagnostics,
  options?: { measuredAt?: string; retakeCount?: number }
):
  | { ok: true; measurement: ValidationTargetMeasurement }
  | { ok: false; errorCode: 'NON_FINITE_TAP' | 'HOMOGRAPHY_INVALID' | 'TRANSFORM_FAILED'; message: string } {
  if (!isFinitePoint(observedImagePx)) {
    return {
      ok: false,
      errorCode: 'NON_FINITE_TAP',
      message: 'Observed tap coordinates must be finite numbers.',
    };
  }

  if (!alignment || !alignment.valid || !alignment.boardToImage || !alignment.imageToBoard) {
    return {
      ok: false,
      errorCode: 'HOMOGRAPHY_INVALID',
      message: 'A valid live homography is required to evaluate target accuracy.',
    };
  }

  const predicted = transformPoint(alignment.boardToImage, {
    x: target.boardMm.xMm,
    y: target.boardMm.yMm,
  });
  if (!isFinitePoint(predicted)) {
    return {
      ok: false,
      errorCode: 'TRANSFORM_FAILED',
      message: 'Forward homography failed to project the expected target position.',
    };
  }

  const recoveredBoard = transformPoint(alignment.imageToBoard, observedImagePx);
  if (!isFinitePoint(recoveredBoard)) {
    return {
      ok: false,
      errorCode: 'TRANSFORM_FAILED',
      message: 'Inverse homography failed to recover the physical coordinate from the tap.',
    };
  }

  const dxMm = recoveredBoard.x - target.boardMm.xMm;
  const dyMm = recoveredBoard.y - target.boardMm.yMm;
  const errorMm = Math.hypot(dxMm, dyMm);

  const dxPx = observedImagePx.x - predicted.x;
  const dyPx = observedImagePx.y - predicted.y;
  const errorPx = Math.hypot(dxPx, dyPx);

  if (
    !isFiniteNumber(dxMm) ||
    !isFiniteNumber(dyMm) ||
    !isFiniteNumber(errorMm) ||
    !isFiniteNumber(dxPx) ||
    !isFiniteNumber(dyPx) ||
    !isFiniteNumber(errorPx)
  ) {
    return {
      ok: false,
      errorCode: 'TRANSFORM_FAILED',
      message: 'Computed alignment error contained non-finite values.',
    };
  }

  return {
    ok: true,
    measurement: {
      targetId: target.id,
      label: target.label,
      fracX: target.fracX,
      fracY: target.fracY,
      expectedPaperMm: { ...target.paperMm },
      expectedBoardMm: { ...target.boardMm },
      predictedImagePx: { x: predicted.x, y: predicted.y },
      observedImagePx: { x: observedImagePx.x, y: observedImagePx.y },
      recoveredBoardMm: { xMm: recoveredBoard.x, yMm: recoveredBoard.y },
      recoveredPaperMm: {
        xMm: recoveredBoard.x - drawingSurface.positionMm.xMm,
        yMm: recoveredBoard.y - drawingSurface.positionMm.yMm,
      },
      dxMm,
      dyMm,
      errorMm,
      dxPx,
      dyPx,
      errorPx,
      conditionRatio: alignment.conditionRatio,
      boardRotationDeg: alignment.boardRotationDeg,
      mirrored: alignment.mirrored,
      measuredAt: options?.measuredAt ?? new Date().toISOString(),
      retakeCount: options?.retakeCount ?? 0,
    },
  };
}

/**
 * Compute aggregate statistics across recorded physical target measurements.
 * Returns null metrics when no targets have been measured (never fabricates values).
 */
export function computeValidationStats(
  measurements: Partial<Record<ValidationTargetId, ValidationTargetMeasurement>>
): AlignmentValidationStats {
  const ordered = CALIBRATION_TARGET_GRID.map((t) => measurements[t.id]).filter(
    (m): m is ValidationTargetMeasurement =>
      Boolean(m && isFiniteNumber(m.errorMm) && isFiniteNumber(m.errorPx))
  );

  const completedCount = ordered.length;
  if (completedCount === 0) {
    return {
      completedCount: 0,
      totalTargets: 9,
      isComplete: false,
      meanErrorMm: null,
      rmsErrorMm: null,
      maxErrorMm: null,
      minErrorMm: null,
      meanErrorPx: null,
      rmsErrorPx: null,
      maxErrorPx: null,
      minErrorPx: null,
      maxErrorTargetId: null,
      minErrorTargetId: null,
    };
  }

  let sumMm = 0;
  let sumSqMm = 0;
  let sumPx = 0;
  let sumSqPx = 0;
  let maxMm = -Infinity;
  let minMm = Infinity;
  let maxPx = -Infinity;
  let minPx = Infinity;
  let maxId: ValidationTargetId | null = null;
  let minId: ValidationTargetId | null = null;

  for (const m of ordered) {
    sumMm += m.errorMm;
    sumSqMm += m.errorMm * m.errorMm;
    sumPx += m.errorPx;
    sumSqPx += m.errorPx * m.errorPx;

    if (m.errorMm > maxMm) {
      maxMm = m.errorMm;
      maxId = m.targetId;
    }
    if (m.errorMm < minMm) {
      minMm = m.errorMm;
      minId = m.targetId;
    }
    if (m.errorPx > maxPx) maxPx = m.errorPx;
    if (m.errorPx < minPx) minPx = m.errorPx;
  }

  return {
    completedCount,
    totalTargets: 9,
    isComplete: completedCount === 9,
    meanErrorMm: sumMm / completedCount,
    rmsErrorMm: Math.sqrt(sumSqMm / completedCount),
    maxErrorMm: maxMm,
    minErrorMm: minMm,
    meanErrorPx: sumPx / completedCount,
    rmsErrorPx: Math.sqrt(sumSqPx / completedCount),
    maxErrorPx: maxPx,
    minErrorPx: minPx,
    maxErrorTargetId: maxId,
    minErrorTargetId: minId,
  };
}

function findNextUnmeasuredTarget(
  targets: readonly ValidationTargetDefinition[],
  measurements: Partial<Record<ValidationTargetId, ValidationTargetMeasurement>>,
  afterTargetId?: ValidationTargetId
): ValidationTargetId | null {
  const startIdx = afterTargetId
    ? targets.findIndex((t) => t.id === afterTargetId)
    : -1;
  for (let offset = 1; offset <= targets.length; offset++) {
    const idx = (startIdx + offset) % targets.length;
    const candidate = targets[idx];
    if (!measurements[candidate.id]) {
      return candidate.id;
    }
  }
  return null;
}

/**
 * Create a new idle or active physical alignment validation session bound to the
 * current board and project drawing-surface calibration.
 */
export function createAlignmentValidationSession(
  options: ValidationSessionOptions,
  startImmediately: boolean = false
): AlignmentValidationSession {
  const targets = generateValidationTargets(options.drawingSurface);
  const startedAt = options.startedAt ?? new Date().toISOString();
  const sessionId =
    options.sessionId ??
    `val-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

  return {
    sessionId,
    boardId: options.boardId,
    projectId: options.projectId ?? null,
    calibrationId: options.calibrationId ?? null,
    drawingSurface: {
      ...options.drawingSurface,
      positionMm: { ...options.drawingSurface.positionMm },
    },
    paperSurfaceSource: options.paperSurfaceSource,
    targets,
    measurements: {},
    activeTargetId: startImmediately ? targets[0].id : null,
    status: startImmediately ? 'active' : 'idle',
    pauseReason: null,
    invalidationReason: null,
    baselinePose: null,
    lastMovementCheck: null,
    peakMovementMm: null,
    peakMovementPx: null,
    invalidatedMeasurementCount: 0,
    latestHomographySnapshot: null,
    cameraResolution: options.cameraResolution ? { ...options.cameraResolution } : null,
    devicePixelRatio: options.devicePixelRatio ?? null,
    latestMappingDiagnostic: null,
    startedAt,
    completedAt: null,
  };
}

/**
 * Snapshot a DOMRect-like object into a plain serializable rectangle.
 */
export function snapshotClientRect(
  rect: { left: number; top: number; width: number; height: number } | null | undefined
): ClientRectSnapshot | null {
  if (!rect) return null;
  if (
    !isFiniteNumber(rect.left) ||
    !isFiniteNumber(rect.top) ||
    !isFiniteNumber(rect.width) ||
    !isFiniteNumber(rect.height)
  ) {
    return null;
  }
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

/**
 * Compute `(videoRect - canvasRect)` in CSS pixels so any rendered geometry
 * mismatch between `<video>` and overlay `<canvas>` is immediately visible.
 */
export function computeRectDelta(
  videoRect: ClientRectSnapshot | null,
  canvasRect: ClientRectSnapshot | null
): ClientRectSnapshot | null {
  if (!videoRect || !canvasRect) return null;
  return {
    left: videoRect.left - canvasRect.left,
    top: videoRect.top - canvasRect.top,
    width: videoRect.width - canvasRect.width,
    height: videoRect.height - canvasRect.height,
  };
}

/**
 * Build a serializable video display rectangle snapshot from container & frame sizes.
 */
export function buildVideoDisplayRectSnapshot(
  containerW: number,
  containerH: number,
  imageW: number,
  imageH: number,
  fitMode: VideoFitMode = 'contain'
): VideoDisplayRectSnapshot | null {
  if (
    !isFinitePositive(containerW) ||
    !isFinitePositive(containerH) ||
    !isFinitePositive(imageW) ||
    !isFinitePositive(imageH)
  ) {
    return null;
  }
  const r = computeVideoDisplayRect(containerW, containerH, imageW, imageH, fitMode);
  return {
    x: r.offsetX,
    y: r.offsetY,
    width: r.renderW,
    height: r.renderH,
    scaleX: r.scaleX,
    scaleY: r.scaleY,
    containerW: r.containerW,
    containerH: r.containerH,
    imageW: r.imageW,
    imageH: r.imageH,
    fitMode: r.fitMode,
  };
}

/**
 * Project a coordinate from `drawDetectionOverlay()`'s 2D context space
 * (after `ctx.setTransform(overlayDrawDpr, 0, 0, overlayDrawDpr, 0, 0)`) into
 * the actual canvas CSS layout box, accounting for any fractional difference
 * between `canvas.width / canvas.height` and `canvasCss * overlayDrawDpr`.
 */
export function computeRenderedCanvasCssPoint(
  drawContextCssPx: Point2DPx,
  overlayDrawDpr: number,
  canvasCssSize: { width: number; height: number },
  canvasBackingSize: { width: number; height: number }
): Point2DPx {
  if (
    !isFinitePositive(overlayDrawDpr) ||
    !isFinitePositive(canvasCssSize.width) ||
    !isFinitePositive(canvasCssSize.height) ||
    !isFinitePositive(canvasBackingSize.width) ||
    !isFinitePositive(canvasBackingSize.height)
  ) {
    return { x: drawContextCssPx.x, y: drawContextCssPx.y };
  }
  return {
    x: (drawContextCssPx.x * overlayDrawDpr * canvasCssSize.width) / canvasBackingSize.width,
    y: (drawContextCssPx.y * overlayDrawDpr * canvasCssSize.height) / canvasBackingSize.height,
  };
}

function makeDelta2D(
  observed: Point2DPx | null | undefined,
  reference: Point2DPx | null | undefined
): { dx: number; dy: number; distance: number } | null {
  if (!observed || !reference) return null;
  const dx = observed.x - reference.x;
  const dy = observed.y - reference.y;
  return { dx, dy, distance: Math.hypot(dx, dy) };
}

function averageDeltas(
  items: Array<{ dx: number; dy: number } | null | undefined>
): { dx: number; dy: number } | null {
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (const item of items) {
    if (!item || !isFiniteNumber(item.dx) || !isFiniteNumber(item.dy)) continue;
    sumX += item.dx;
    sumY += item.dy;
    count += 1;
  }
  if (count === 0) return null;
  return { dx: sumX / count, dy: sumY / count };
}

/**
 * Summarize mean horizontal/vertical CSS-pixel deltas across measured targets
 * comparing observed pointer positions against:
 *   1. `predictedDisplayCssPx` (unrounded canvas box)
 *   2. `predictedOverlayDrawCssPx` (rounded CSS draw box)
 *   3. `actualRenderedCrosshairCssPx` (rounded CSS + backing-store stretch)
 */
export function summarizeTargetCoordinateDeltas(
  perTarget: readonly TargetPredictionDiagnostic[]
): CoordinateDeltaSummary {
  const displayDeltas: Array<{ dx: number; dy: number } | null | undefined> = [];
  const overlayDeltas: Array<{ dx: number; dy: number } | null | undefined> = [];
  const renderedDeltas: Array<{ dx: number; dy: number } | null | undefined> = [];
  const overlayVsDisplay: Array<{ dx: number; dy: number } | null> = [];
  let sampleCount = 0;

  for (const t of perTarget) {
    if (t.observedDisplayCssPx) {
      sampleCount += 1;
    }
    displayDeltas.push(t.deltaCssPx);
    overlayDeltas.push(t.deltaVsOverlayDrawCssPx);
    renderedDeltas.push(t.deltaVsRenderedCrosshairCssPx);
    if (t.predictedOverlayDrawCssPx && t.predictedDisplayCssPx) {
      overlayVsDisplay.push({
        dx: t.predictedOverlayDrawCssPx.x - t.predictedDisplayCssPx.x,
        dy: t.predictedOverlayDrawCssPx.y - t.predictedDisplayCssPx.y,
      });
    }
  }

  return {
    sampleCount,
    avgDeltaDisplayCssPx: averageDeltas(displayDeltas),
    avgDeltaOverlayDrawCssPx: averageDeltas(overlayDeltas),
    avgDeltaRenderedCrosshairCssPx: averageDeltas(renderedDeltas),
    avgDeltaOverlayVsDisplayCssPx: averageDeltas(overlayVsDisplay),
  };
}

/**
 * Build a Stage 2B.1.2 / 2B.1.3 diagnostic-only record capturing raw pointer inputs,
 * rendered `<video>` and `<canvas>` bounding boxes, backing-store dimensions,
 * DPR, fit mode, calculated video display rect, optional extended pointer/viewport
 * metadata, actual rendered crosshair snapshot, and mapped native image coords.
 *
 * Does NOT apply any correction or alter `mapClientPointToImagePx()`.
 */
export function buildCoordinateMappingDiagnostic(params: {
  clientX: number;
  clientY: number;
  canvasRect: ClientRectSnapshot;
  videoRect?: ClientRectSnapshot | null;
  videoNativeSize?: { width: number; height: number } | null;
  mappingFrameSize: { width: number; height: number };
  overlayDrawCssSize?: { width: number; height: number } | null;
  canvasBackingSize?: { width: number; height: number } | null;
  devicePixelRatio?: number | null;
  overlayDrawDpr?: number | null;
  fitMode?: VideoFitMode;
  videoComputedObjectFit?: string | null;
  pointerEvent?: PointerEventSnapshot | null;
  visualViewport?: VisualViewportSnapshot | null;
  renderedCrosshair?: RenderedCrosshairSnapshot | null;
  mappedResult: ReturnType<typeof mapClientPointToImagePx>;
  capturedAt?: string;
}): CoordinateMappingDiagnostic {
  const fitMode = params.fitMode ?? 'contain';
  const canvasRect = { ...params.canvasRect };
  const videoRect = params.videoRect ? { ...params.videoRect } : null;
  const displayRect = buildVideoDisplayRectSnapshot(
    canvasRect.width,
    canvasRect.height,
    params.mappingFrameSize.width,
    params.mappingFrameSize.height,
    fitMode
  );
  const localCanvasCssPx: Point2DPx = {
    x: params.clientX - canvasRect.left,
    y: params.clientY - canvasRect.top,
  };
  const localVideoImageCssPx: Point2DPx | null = displayRect
    ? {
        x: localCanvasCssPx.x - displayRect.x,
        y: localCanvasCssPx.y - displayRect.y,
      }
    : null;
  const offsetVsClientLocalDelta: Point2DPx | null =
    params.pointerEvent &&
    isFiniteNumber(params.pointerEvent.offsetX) &&
    isFiniteNumber(params.pointerEvent.offsetY)
      ? {
          x: params.pointerEvent.offsetX - localCanvasCssPx.x,
          y: params.pointerEvent.offsetY - localCanvasCssPx.y,
        }
      : null;

  return {
    clientX: params.clientX,
    clientY: params.clientY,
    canvasRect,
    localCanvasCssPx,
    localVideoImageCssPx,
    pointerEvent: params.pointerEvent ? { ...params.pointerEvent } : null,
    offsetVsClientLocalDelta,
    visualViewport: params.visualViewport ? { ...params.visualViewport } : null,
    renderedCrosshair: params.renderedCrosshair
      ? {
          ...params.renderedCrosshair,
          predictedImagePx: { ...params.renderedCrosshair.predictedImagePx },
          drawContextCssPx: { ...params.renderedCrosshair.drawContextCssPx },
          renderedCanvasCssPx: { ...params.renderedCrosshair.renderedCanvasCssPx },
          overlayDrawCssSize: { ...params.renderedCrosshair.overlayDrawCssSize },
          canvasCssSize: { ...params.renderedCrosshair.canvasCssSize },
          canvasBackingSize: { ...params.renderedCrosshair.canvasBackingSize },
        }
      : null,
    videoRect,
    videoVsCanvasRectDelta: computeRectDelta(videoRect, canvasRect),
    videoNativeSize: params.videoNativeSize ? { ...params.videoNativeSize } : null,
    mappingFrameSize: { ...params.mappingFrameSize },
    canvasCssSize: { width: canvasRect.width, height: canvasRect.height },
    overlayDrawCssSize: params.overlayDrawCssSize ? { ...params.overlayDrawCssSize } : null,
    canvasBackingSize: params.canvasBackingSize ? { ...params.canvasBackingSize } : null,
    devicePixelRatio: params.devicePixelRatio ?? null,
    overlayDrawDpr: params.overlayDrawDpr ?? null,
    fitMode,
    videoComputedObjectFit: params.videoComputedObjectFit ?? null,
    displayRect,
    mappingStatus: params.mappedResult.ok ? 'ok' : 'rejected',
    rejectionReason: params.mappedResult.ok ? null : params.mappedResult.errorCode,
    rejectionMessage: params.mappedResult.ok ? null : params.mappedResult.message,
    mappedImagePx: params.mappedResult.ok ? { ...params.mappedResult.imagePx } : null,
    capturedAt: params.capturedAt ?? new Date().toISOString(),
  };
}

/**
 * Build per-target prediction vs observation diagnostics in CSS px, native image
 * px, and physical mm (no corrections applied).
 */
export function buildTargetPredictionDiagnostic(
  target: ValidationTargetDefinition,
  measurement: ValidationTargetMeasurement | null,
  tapGeometry: CoordinateMappingDiagnostic | null
): TargetPredictionDiagnostic {
  if (!measurement) {
    return {
      targetId: target.id,
      expectedPaperMm: { ...target.paperMm },
      expectedBoardMm: { ...target.boardMm },
      expectedImagePx: null,
      predictedDisplayCssPx: null,
      predictedOverlayDrawCssPx: null,
      renderedCrosshairDrawContextCssPx: null,
      actualRenderedCrosshairCssPx: null,
      observedDisplayCssPx: null,
      observedVideoImageCssPx: null,
      observedImagePx: null,
      deltaCssPx: null,
      deltaVsOverlayDrawCssPx: null,
      deltaVsRenderedCrosshairCssPx: null,
      deltaImagePx: null,
      deltaMm: null,
      tapGeometry: tapGeometry ?? null,
    };
  }

  let predictedDisplayCssPx: Point2DPx | null = null;
  let predictedOverlayDrawCssPx: Point2DPx | null = null;
  const observedDisplayCssPx: Point2DPx | null = tapGeometry
    ? { ...tapGeometry.localCanvasCssPx }
    : null;
  const observedVideoImageCssPx: Point2DPx | null = tapGeometry?.localVideoImageCssPx
    ? { ...tapGeometry.localVideoImageCssPx }
    : tapGeometry?.displayRect
    ? {
        x: tapGeometry.localCanvasCssPx.x - tapGeometry.displayRect.x,
        y: tapGeometry.localCanvasCssPx.y - tapGeometry.displayRect.y,
      }
    : null;

  if (tapGeometry?.displayRect) {
    const r = computeVideoDisplayRect(
      tapGeometry.displayRect.containerW,
      tapGeometry.displayRect.containerH,
      tapGeometry.displayRect.imageW,
      tapGeometry.displayRect.imageH,
      tapGeometry.displayRect.fitMode
    );
    predictedDisplayCssPx = mapImagePointToDisplay(measurement.predictedImagePx, r);
  }

  if (
    tapGeometry?.overlayDrawCssSize &&
    isFinitePositive(tapGeometry.overlayDrawCssSize.width) &&
    isFinitePositive(tapGeometry.overlayDrawCssSize.height) &&
    isFinitePositive(tapGeometry.mappingFrameSize.width) &&
    isFinitePositive(tapGeometry.mappingFrameSize.height)
  ) {
    const drawRect = computeVideoDisplayRect(
      tapGeometry.overlayDrawCssSize.width,
      tapGeometry.overlayDrawCssSize.height,
      tapGeometry.mappingFrameSize.width,
      tapGeometry.mappingFrameSize.height,
      tapGeometry.fitMode
    );
    predictedOverlayDrawCssPx = mapImagePointToDisplay(measurement.predictedImagePx, drawRect);
  }

  // Prefer the exact rendered crosshair snapshot captured in drawValidationTargetOverlay();
  // otherwise derive it analytically from predictedOverlayDrawCssPx + backing-store/CSS sizes.
  const renderedCrosshairDrawContextCssPx: Point2DPx | null =
    tapGeometry?.renderedCrosshair?.drawContextCssPx
      ? { ...tapGeometry.renderedCrosshair.drawContextCssPx }
      : predictedOverlayDrawCssPx
      ? { ...predictedOverlayDrawCssPx }
      : null;

  const actualRenderedCrosshairCssPx: Point2DPx | null =
    tapGeometry?.renderedCrosshair?.renderedCanvasCssPx
      ? { ...tapGeometry.renderedCrosshair.renderedCanvasCssPx }
      : predictedOverlayDrawCssPx &&
        tapGeometry?.overlayDrawDpr != null &&
        tapGeometry.canvasBackingSize &&
        tapGeometry.canvasCssSize
      ? computeRenderedCanvasCssPoint(
          predictedOverlayDrawCssPx,
          tapGeometry.overlayDrawDpr,
          tapGeometry.canvasCssSize,
          tapGeometry.canvasBackingSize
        )
      : null;

  const deltaCssPx = makeDelta2D(observedDisplayCssPx, predictedDisplayCssPx);
  const deltaVsOverlayDrawCssPx = makeDelta2D(observedDisplayCssPx, predictedOverlayDrawCssPx);
  const deltaVsRenderedCrosshairCssPx = makeDelta2D(
    observedDisplayCssPx,
    actualRenderedCrosshairCssPx
  );

  return {
    targetId: target.id,
    expectedPaperMm: { ...measurement.expectedPaperMm },
    expectedBoardMm: { ...measurement.expectedBoardMm },
    expectedImagePx: { ...measurement.predictedImagePx },
    predictedDisplayCssPx,
    predictedOverlayDrawCssPx,
    renderedCrosshairDrawContextCssPx,
    actualRenderedCrosshairCssPx,
    observedDisplayCssPx,
    observedVideoImageCssPx,
    observedImagePx: { ...measurement.observedImagePx },
    deltaCssPx,
    deltaVsOverlayDrawCssPx,
    deltaVsRenderedCrosshairCssPx,
    deltaImagePx: {
      dx: measurement.dxPx,
      dy: measurement.dyPx,
      distance: measurement.errorPx,
    },
    deltaMm: {
      dxMm: measurement.dxMm,
      dyMm: measurement.dyMm,
      distanceMm: measurement.errorMm,
    },
    tapGeometry: tapGeometry ?? null,
  };
}

/**
 * Record the latest coordinate mapping diagnostic attempt on the session
 * (including taps rejected in letterbox regions) without mutating measurements.
 */
export function recordLatestMappingDiagnostic(
  session: AlignmentValidationSession,
  diagnostic: CoordinateMappingDiagnostic
): AlignmentValidationSession {
  return {
    ...session,
    latestMappingDiagnostic: diagnostic,
  };
}

/**
 * Update peak session movement values without losing earlier maxima.
 */
function mergePeakMovement(
  session: AlignmentValidationSession,
  check: BoardMovementCheckResult | null
): { peakMovementMm: number | null; peakMovementPx: number | null } {
  if (!check) {
    return {
      peakMovementMm: session.peakMovementMm,
      peakMovementPx: session.peakMovementPx,
    };
  }
  const peakMovementMm =
    check.maxShiftMm !== null
      ? session.peakMovementMm === null
        ? check.maxShiftMm
        : Math.max(session.peakMovementMm, check.maxShiftMm)
      : session.peakMovementMm;
  const peakMovementPx =
    session.peakMovementPx === null
      ? check.maxShiftPx
      : Math.max(session.peakMovementPx, check.maxShiftPx);
  return { peakMovementMm, peakMovementPx };
}

/**
 * Invalidate a session after physical board/camera movement, clearing ALL
 * existing measurements so pre-movement and post-movement poses can never mix.
 */
function invalidateSessionForMovement(
  session: AlignmentValidationSession,
  movement: BoardMovementCheckResult
): AlignmentValidationSession {
  const clearedCount = Object.keys(session.measurements).length;
  const peaks = mergePeakMovement(session, movement);
  return {
    ...session,
    status: 'invalidated-board-moved',
    measurements: {},
    activeTargetId: null,
    completedAt: null,
    pauseReason: null,
    invalidationReason: movement.reason,
    lastMovementCheck: movement,
    peakMovementMm: peaks.peakMovementMm,
    peakMovementPx: peaks.peakMovementPx,
    invalidatedMeasurementCount: clearedCount,
  };
}

/**
 * Update an active/paused validation session against the latest live tracking
 * and homography state. Pauses if tracking drops; invalidates ALL measurements
 * if physical board movement exceeds the provisional threshold.
 */
export function syncValidationSessionWithTracking(
  session: AlignmentValidationSession,
  input: AlignmentSyncInput
): AlignmentValidationSession {
  if (session.status === 'idle' || session.status === 'invalidated-board-moved') {
    return session;
  }

  const {
    alignment,
    markerCentersPx,
    movementThresholdMm,
    emergencyMovementThresholdPx,
    movementThresholdPx,
    rotationThresholdDeg,
  } = input;
  const isStableReady = Boolean(
    alignment &&
      alignment.valid &&
      alignment.isStableLock &&
      alignment.boardToImage &&
      alignment.imageToBoard
  );

  // If completed, preserve completed results without erasing them
  if (session.status === 'complete') {
    return session;
  }

  if (!isStableReady || !alignment) {
    const reason =
      alignment?.errorMessage ||
      (alignment?.status === 'acquiring'
        ? 'Waiting for stable 4-marker lock before recording taps.'
        : 'Marker tracking lost — all four registration markers must be detected.');
    if (session.status === 'paused-tracking-lost' && session.pauseReason === reason) {
      return session;
    }
    return {
      ...session,
      status: 'paused-tracking-lost',
      pauseReason: reason,
    };
  }

  // Board movement check against baseline inverse homography (in mm + emergency px + rotation + mirror)
  let lastMovementCheck: BoardMovementCheckResult | null = session.lastMovementCheck;
  if (session.baselinePose) {
    const movement = detectBoardMovement(session.baselinePose, alignment, markerCentersPx, {
      movementThresholdMm,
      emergencyMovementThresholdPx: emergencyMovementThresholdPx ?? movementThresholdPx,
      rotationThresholdDeg,
    });
    if (movement.moved) {
      return invalidateSessionForMovement(session, movement);
    }
    lastMovementCheck = movement;
  }

  const cameraResolution =
    alignment.frameWidth > 0 && alignment.frameHeight > 0
      ? { width: alignment.frameWidth, height: alignment.frameHeight }
      : session.cameraResolution;

  const snapshot = snapshotHomographyDiagnostics(alignment, alignment.computedAt);
  const baselinePose =
    session.baselinePose ?? captureBoardPoseBaseline(markerCentersPx, alignment);
  const peaks = mergePeakMovement(session, lastMovementCheck);

  return {
    ...session,
    status: 'active',
    pauseReason: null,
    cameraResolution,
    baselinePose,
    lastMovementCheck,
    peakMovementMm: peaks.peakMovementMm,
    peakMovementPx: peaks.peakMovementPx,
    latestHomographySnapshot: snapshot,
  };
}

/**
 * Record a single user-tapped physical target centre into the session.
 * Strictly requires:
 *   - Session not invalidated
 *   - Stable 4-marker lock & valid homography
 *   - Board has not moved from baseline pose
 *   - Target not already recorded (unless `allowRetake` is true)
 *   - Finite tap coordinates and valid forward/inverse transformations
 */
export function recordValidationTap(
  session: AlignmentValidationSession,
  targetId: ValidationTargetId,
  observedImagePx: Point2DPx,
  alignment: BoardAlignmentDiagnostics | null,
  options?: {
    allowRetake?: boolean;
    markerCentersPx?: Partial<Record<MarkerCornerId, Point2DPx>> | null;
    movementThresholdMm?: number;
    emergencyMovementThresholdPx?: number;
    /** @deprecated Use emergencyMovementThresholdPx. */
    movementThresholdPx?: number;
    rotationThresholdDeg?: number;
    measuredAt?: string;
    /** Stage 2B.1.2 diagnostic-only pointer & geometry snapshot for this tap. */
    mappingDiagnostic?: CoordinateMappingDiagnostic | null;
  }
): ValidationTapResult {
  if (session.status === 'invalidated-board-moved') {
    return {
      ok: false,
      errorCode: 'SESSION_INVALIDATED',
      message:
        session.invalidationReason ||
        'This validation session was invalidated because the board moved. Restart the test.',
      session,
    };
  }

  const target = session.targets.find((t) => t.id === targetId);
  if (!target) {
    return {
      ok: false,
      errorCode: 'INVALID_TARGET',
      message: `Unknown calibration target "${targetId}".`,
      session,
    };
  }

  if (!isFinitePoint(observedImagePx)) {
    return {
      ok: false,
      errorCode: 'NON_FINITE_TAP',
      message: 'Tap position contains invalid (non-finite) coordinates.',
      session,
    };
  }

  if (!alignment || !alignment.valid || !alignment.isStableLock) {
    const paused: AlignmentValidationSession = {
      ...session,
      status: session.status === 'complete' ? 'complete' : 'paused-tracking-lost',
      pauseReason:
        alignment?.errorMessage ||
        'All four markers must be stably locked before recording a target tap.',
    };
    return {
      ok: false,
      errorCode: 'TRACKING_NOT_STABLE',
      message: paused.pauseReason!,
      session: paused,
    };
  }

  let lastMovementCheck: BoardMovementCheckResult | null = session.lastMovementCheck;
  if (session.baselinePose) {
    const movement = detectBoardMovement(session.baselinePose, alignment, options?.markerCentersPx, {
      movementThresholdMm: options?.movementThresholdMm,
      emergencyMovementThresholdPx:
        options?.emergencyMovementThresholdPx ?? options?.movementThresholdPx,
      rotationThresholdDeg: options?.rotationThresholdDeg,
    });
    if (movement.moved) {
      const invalidated = invalidateSessionForMovement(session, movement);
      return {
        ok: false,
        errorCode: 'BOARD_MOVED',
        message: movement.reason || 'Board moved during validation.',
        session: invalidated,
      };
    }
    lastMovementCheck = movement;
  }

  const existing = session.measurements[targetId];
  if (existing && !options?.allowRetake) {
    return {
      ok: false,
      errorCode: 'TARGET_ALREADY_RECORDED',
      message: `Target ${target.label} is already recorded. Select Retake to replace it.`,
      session,
    };
  }

  const evalResult = evaluateValidationTarget(
    target,
    session.drawingSurface,
    observedImagePx,
    alignment,
    {
      measuredAt: options?.measuredAt,
      retakeCount: existing ? existing.retakeCount + 1 : 0,
    }
  );

  if (!evalResult.ok) {
    return {
      ok: false,
      errorCode: evalResult.errorCode,
      message: evalResult.message,
      session,
    };
  }

  const measurementWithDiag: ValidationTargetMeasurement = options?.mappingDiagnostic
    ? {
        ...evalResult.measurement,
        mappingDiagnostic: buildTargetPredictionDiagnostic(
          target,
          evalResult.measurement,
          options.mappingDiagnostic
        ),
      }
    : evalResult.measurement;

  const nextMeasurements: Partial<Record<ValidationTargetId, ValidationTargetMeasurement>> = {
    ...session.measurements,
    [targetId]: measurementWithDiag,
  };
  const nextActive = findNextUnmeasuredTarget(session.targets, nextMeasurements, targetId);
  const allComplete = nextActive === null;
  const nowIso = options?.measuredAt ?? new Date().toISOString();
  const peaks = mergePeakMovement(session, lastMovementCheck);

  const updatedSession: AlignmentValidationSession = {
    ...session,
    measurements: nextMeasurements,
    activeTargetId: nextActive,
    status: allComplete ? 'complete' : 'active',
    pauseReason: null,
    baselinePose:
      session.baselinePose ??
      captureBoardPoseBaseline(options?.markerCentersPx, alignment, nowIso),
    lastMovementCheck,
    peakMovementMm: peaks.peakMovementMm,
    peakMovementPx: peaks.peakMovementPx,
    latestHomographySnapshot: snapshotHomographyDiagnostics(alignment, nowIso),
    latestMappingDiagnostic: options?.mappingDiagnostic ?? session.latestMappingDiagnostic ?? null,
    cameraResolution:
      alignment.frameWidth > 0 && alignment.frameHeight > 0
        ? { width: alignment.frameWidth, height: alignment.frameHeight }
        : session.cameraResolution,
    completedAt: allComplete ? nowIso : session.completedAt,
  };

  return {
    ok: true,
    measurement: measurementWithDiag,
    session: updatedSession,
  };
}

/**
 * Select a specific target for measurement or explicit retake.
 */
export function selectValidationTarget(
  session: AlignmentValidationSession,
  targetId: ValidationTargetId,
  clearExisting: boolean = false
): AlignmentValidationSession {
  if (session.status === 'invalidated-board-moved') return session;
  const target = session.targets.find((t) => t.id === targetId);
  if (!target) return session;

  const nextMeasurements = { ...session.measurements };
  if (clearExisting && nextMeasurements[targetId]) {
    delete nextMeasurements[targetId];
  }

  const completedCount = Object.keys(nextMeasurements).length;
  return {
    ...session,
    measurements: nextMeasurements,
    activeTargetId: targetId,
    status:
      completedCount < 9 && session.status === 'complete'
        ? 'active'
        : session.status === 'idle'
        ? 'active'
        : session.status,
    completedAt: completedCount < 9 ? null : session.completedAt,
  };
}

/**
 * Build the self-contained JSON export report for a validation session.
 * Never includes camera images or videos, and strictly separates measured
 * physical target accuracy from homography fitting and LOMO metrics.
 */
export function buildAlignmentValidationReport(
  session: AlignmentValidationSession,
  generatedAt: string = new Date().toISOString()
): AlignmentValidationExportReport {
  const stats = computeValidationStats(session.measurements);
  const diag = session.latestHomographySnapshot;

  return {
    schemaVersion: '1.0',
    reportType: 'ar-physical-alignment-accuracy-validation',
    generatedAt,
    note: 'Independent physical alignment accuracy measured by manually tapping 9 printed crosshair targets. Measured target errors are strictly distinct from homography fitting error and Leave-One-Marker-Out validation error. No camera images or videos are recorded.',
    boardId: session.boardId,
    projectId: session.projectId,
    calibrationId: session.calibrationId,
    paper: {
      name: session.drawingSurface.name,
      presetId: session.drawingSurface.presetId,
      widthMm: session.drawingSurface.widthMm,
      heightMm: session.drawingSurface.heightMm,
      positionInBoardMm: { ...session.drawingSurface.positionMm },
      source: session.paperSurfaceSource,
    },
    camera: {
      widthPx: session.cameraResolution?.width ?? null,
      heightPx: session.cameraResolution?.height ?? null,
      devicePixelRatio: session.devicePixelRatio,
      fitMode: 'contain',
      imagesOrVideoRecorded: false,
    },
    session: {
      sessionId: session.sessionId,
      status: session.status,
      startedAt: session.startedAt,
      completedAt: session.completedAt,
      invalidationReason: session.invalidationReason,
      invalidatedMeasurementCount: session.invalidatedMeasurementCount,
    },
    movementDetection: {
      method: 'baseline-inverse-homography-marker-displacement',
      isProvisionalThreshold: true,
      physicalThresholdMm:
        session.lastMovementCheck?.physicalThresholdMm ?? DEFAULT_BOARD_MOVEMENT_THRESHOLD_MM,
      emergencyPixelThresholdPx:
        session.lastMovementCheck?.emergencyPixelThresholdPx ??
        DEFAULT_EMERGENCY_MOVEMENT_THRESHOLD_PX,
      rotationThresholdDeg:
        session.lastMovementCheck?.rotationThresholdDeg ??
        DEFAULT_BOARD_ROTATION_THRESHOLD_DEG,
      peakMovementMm: session.peakMovementMm,
      peakMovementPx: session.peakMovementPx,
      lastCheck: session.lastMovementCheck,
      invalidationReason: session.invalidationReason,
    },
    measuredTargetAlignment: {
      ...stats,
      method: 'inverse-homography-recovery-from-9-printed-crosshair-targets',
      usesConstantPxPerMm: false,
    },
    homographyDiagnostics: {
      status: diag?.status ?? null,
      conditionRatio: diag?.conditionRatio ?? null,
      fitError16Corners: diag?.fitError ?? null,
      leaveOneMarkerOutValidation: diag?.leaveOneMarkerOut ?? null,
      centerFitToCornersError: diag?.centerFitToCornersError ?? null,
      mirrored: diag?.mirrored ?? null,
      boardRotationDeg: diag?.boardRotationDeg ?? null,
      capturedAt: diag?.capturedAt ?? null,
    },
    targets: session.targets.map((t) => {
      const m = session.measurements[t.id];
      return {
        targetId: t.id,
        label: t.label,
        fracX: t.fracX,
        fracY: t.fracY,
        expectedPaperMm: { ...t.paperMm },
        expectedBoardMm: { ...t.boardMm },
        measured: Boolean(m),
        predictedImagePx: m ? { ...m.predictedImagePx } : null,
        observedImagePx: m ? { ...m.observedImagePx } : null,
        recoveredBoardMm: m ? { ...m.recoveredBoardMm } : null,
        recoveredPaperMm: m ? { ...m.recoveredPaperMm } : null,
        dxMm: m ? m.dxMm : null,
        dyMm: m ? m.dyMm : null,
        errorMm: m ? m.errorMm : null,
        dxPx: m ? m.dxPx : null,
        dyPx: m ? m.dyPx : null,
        errorPx: m ? m.errorPx : null,
        retakeCount: m?.retakeCount ?? 0,
        measuredAt: m?.measuredAt ?? null,
      };
    }),
    coordinateConvention: {
      physicalSpace: 'board-mm-origin-tl-outer-quiet-zone',
      paperSpace: 'paper-mm-origin-tl-paper-corner',
      imageSpace: 'native-camera-image-pixels',
      errorDefinition:
        'Euclidean distance between expected board coordinate and inverse-homography transformed observed tap coordinate (mm)',
    },
    coordinateMappingDiagnostics: (() => {
      const perTarget = session.targets.map((t) => {
        const m = session.measurements[t.id] ?? null;
        if (m?.mappingDiagnostic) {
          return m.mappingDiagnostic;
        }
        return buildTargetPredictionDiagnostic(t, m, null);
      });
      return {
        diagnosticVersion: '1.0',
        description:
          'Diagnostic-only snapshot of raw pointer inputs, rendered crosshair centres (accounting for rounded CSS size and backing-store stretch), rendered video/canvas bounding boxes, visualViewport, DPR, calculated display rectangles, and predicted-vs-observed deltas in CSS px, native image px, and physical mm. No correction or offset is applied.',
        summary: summarizeTargetCoordinateDeltas(perTarget),
        latestTapAttempt: session.latestMappingDiagnostic ?? null,
        perTarget,
      };
    })(),
  };
}

export function buildAlignmentValidationFilename(session: AlignmentValidationSession): string {
  const safeBoard = session.boardId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safePaper = session.drawingSurface.presetId.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `ar-alignment-validation-${safeBoard}-${safePaper}-${stamp}.json`;
}

export function triggerValidationReportDownload(report: AlignmentValidationExportReport, filename: string): void {
  const json = JSON.stringify(report, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
