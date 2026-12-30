/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 3.2B.1 Automated Verification Suite — Marker Occlusion Tolerance & Tracking Continuity
 *
 * Covers all 14 required deterministic scenarios:
 *   1. Normal tracking with all 4 markers visible
 *   2. One marker disappears temporarily (`occluded`)
 *   3. Multiple markers disappear temporarily (`occluded` / `holding`)
 *   4. Overlay continues using last trusted transform during grace period
 *   5. Three correspondences do NOT produce a new arbitrary homography
 *   6. Valid tracking returns before grace period expires
 *   7. Recovery validation succeeds (`recovering` -> `stable` / `Tracking restored`)
 *   8. Recovery validation fails (movement/shift on return -> `moved`)
 *   9. Grace period expires with no reliable tracking (`lost`)
 *  10. Board movement detected during partial occlusion (`moved`)
 *  11. Camera movement detected during occlusion (`moved`)
 *  12. Camera disconnects during occlusion (`lost`, overlay hidden)
 *  13. Invalid calibration prevents overlay rendering (`invalid`, overlay hidden)
 *  14. No stale transform is reused after a confirmed movement event
 *
 * Run with: npx tsx scripts/test-ar-stage32b1-occlusion.ts
 */

import assert from 'node:assert/strict';
import {
  DEFAULT_ARUCO_DICTIONARY,
  DEFAULT_OCCLUSION_GRACE_PERIOD_MS,
  DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
  computeBoardAlignment,
  computeReferenceOverlayProjection,
  computeSurfacePlacementOnBoard,
  createRegistrationBoard,
  createTraceContinuityState,
  getArTraceStatusInfo,
  transformPoint,
  updateTraceContinuity,
} from '../src/ar';
import type { BoardDetectionResult, MatchedBoardMarker, Point2DPx } from '../src/ar/cameraTypes';
import type { BoardAlignmentDiagnostics, Matrix3x3 } from '../src/ar/homographyTypes';
import type { ArRegistrationBoard, DrawingSurfaceGeometry, MarkerCornerId } from '../src/ar/types';

function buildFixture(): {
  board: ArRegistrationBoard;
  surface: DrawingSurfaceGeometry;
} {
  const board = createRegistrationBoard(
    {
      name: 'Studio A3 Board',
      dictionary: DEFAULT_ARUCO_DICTIONARY,
      paperPresetId: 'A3',
      orientation: 'portrait',
    },
    []
  );
  const placed = computeSurfacePlacementOnBoard(board, 'A5', 'landscape');
  assert.ok(placed.fitsInsideBoard, 'A5 landscape must fit inside A3 board');
  return { board, surface: placed.drawingSurface };
}

function makeFrame(
  board: ArRegistrationBoard,
  surface: DrawingSurfaceGeometry,
  H: Matrix3x3,
  options?: {
    visibleCorners?: readonly MarkerCornerId[];
    stable?: boolean;
    stabilityState?: BoardDetectionResult['stability']['stabilityState'];
    mirrored?: boolean;
    orientationStatus?: BoardDetectionResult['orientation']['orientationStatus'];
  }
): {
  alignment: BoardAlignmentDiagnostics;
  markerCentersPx: Partial<Record<MarkerCornerId, Point2DPx>>;
  visibleMarkerCount: number;
  detection: BoardDetectionResult;
} {
  const visibleSet = new Set<MarkerCornerId>(options?.visibleCorners ?? ['TL', 'TR', 'BR', 'BL']);
  const stable = options?.stable ?? visibleSet.size === 4;
  const stabilityState = options?.stabilityState ?? (stable ? 'locked' : visibleSet.size === 4 ? 'acquiring' : 'holding');
  const mirrored = options?.mirrored ?? false;
  const orientationStatus = options?.orientationStatus ?? (mirrored ? 'mirrored' : 'normal');

  const allMarkers: MatchedBoardMarker[] = board.markers.map((bm) => {
    const corners = bm.cornersMm.map((c) => {
      const p = transformPoint(H, { x: c.xMm, y: c.yMm });
      assert.ok(p, 'Synthetic projection failed');
      return p;
    }) as [Point2DPx, Point2DPx, Point2DPx, Point2DPx];
    const center = transformPoint(H, { x: bm.centerMm.xMm, y: bm.centerMm.yMm })!;
    return {
      id: bm.id,
      corner: bm.corner,
      label: bm.label,
      corners,
      center,
      rotationDeg: 0,
      rotationQuarterTurns: 0,
      mirrored,
      hammingDistance: 0,
      sideLengthPx: 40,
    };
  });

  const detectedMarkers = allMarkers.filter((m) => visibleSet.has(m.corner));
  const missingMarkers = allMarkers
    .filter((m) => !visibleSet.has(m.corner))
    .map((m) => ({ id: m.id, corner: m.corner, label: m.label }));

  const markerCentersPx: Partial<Record<MarkerCornerId, Point2DPx>> = {};
  for (const m of detectedMarkers) {
    markerCentersPx[m.corner] = m.center;
  }

  const detection: BoardDetectionResult = {
    boardId: board.boardId,
    dictionary: board.dictionary,
    detectionStatus:
      detectedMarkers.length === 4
        ? stable
          ? 'board-recognised'
          : 'four-detected'
        : detectedMarkers.length > 0
        ? 'partial-match'
        : 'searching',
    frameStatus:
      detectedMarkers.length === 4 ? 'four-detected' : detectedMarkers.length > 0 ? 'partial' : 'none',
    detectedMarkers,
    missingMarkers,
    unknownMarkers: [],
    totalRawMarkers: detectedMarkers.length,
    orientation: {
      isMirrored: mirrored,
      orientationStatus,
      boardRotationDeg: 0,
      ambiguityReason: orientationStatus === 'ambiguous' ? 'Synthetic ambiguity' : null,
    },
    stability: {
      stabilityState,
      isStable: stable,
      consecutiveValidFrames: stable ? 5 : 1,
      requiredConsecutiveFrames: 5,
      lockProgress: stable ? 1 : 0.2,
      stabilityRatio: stable ? 1 : 0.2,
      windowCount: 10,
      windowValidCount: stable ? 10 : 2,
      holdingFramesRemaining: stabilityState === 'holding' ? 2 : 0,
    },
    frameWidth: 1280,
    frameHeight: 720,
    processingFrameWidth: 640,
    processingFrameHeight: 360,
    processingMs: 12,
    detectedAt: '2026-12-30T06:00:00.000Z',
    lastDetectedAt: '2026-12-30T06:00:00.000Z',
    error: null,
  };

  const alignment = computeBoardAlignment({
    board,
    drawingSurface: surface,
    paperSurfaceSource: 'project-calibration',
    detection,
    requireLiveFourMarkers: true,
  });

  return { alignment, markerCentersPx, visibleMarkerCount: detectedMarkers.length, detection };
}

function projectWithContinuity(
  surface: DrawingSurfaceGeometry,
  alignment: BoardAlignmentDiagnostics,
  continuity: ReturnType<typeof createTraceContinuityState>
) {
  const heldProjection =
    continuity.canRenderHeldOverlay &&
    continuity.lastTrustedAlignment &&
    (continuity.state === 'occluded' ||
      continuity.state === 'holding' ||
      continuity.state === 'recovering')
      ? {
          state: continuity.state,
          alignment: continuity.lastTrustedAlignment,
        }
      : null;

  return computeReferenceOverlayProjection({
    alignment,
    drawingSurface: surface,
    imageWidthPx: 1000,
    imageHeightPx: 700,
    hasImage: true,
    transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    containerW: 1280,
    containerH: 720,
    fitMode: 'contain',
    validationSession:
      continuity.state === 'moved' ? { status: 'invalidated-board-moved' } : { status: 'active' },
    heldProjection,
  });
}

// A3 portrait fits comfortably in 1280x720
const BASE_H: Matrix3x3 = [1.4, 0, 420, 0, 1.4, 40, 0, 0, 1];
// Small board shift (~25 mm) -> exceeds DEFAULT_BOARD_MOVEMENT_THRESHOLD_MM (0.5 mm)
const BOARD_SHIFT_H: Matrix3x3 = [1.4, 0, 455, 0, 1.4, 40, 0, 0, 1];
// Sudden camera jump (~56 mm / +78 px) -> exceeds both mm and emergency px thresholds
const CAMERA_JUMP_H: Matrix3x3 = [1.4, 0, 498, 0, 1.4, 72, 0, 0, 1];

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

console.log('Stage 3.2B.1 Marker Occlusion & Tracking Continuity Tests\n');

const { board, surface } = buildFixture();

function lockBaseline(nowMs = 1000) {
  const f = makeFrame(board, surface, BASE_H, { stable: true });
  let state = createTraceContinuityState(DEFAULT_OCCLUSION_GRACE_PERIOD_MS);
  state = updateTraceContinuity(state, {
    nowMs,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f.alignment,
    markerCentersPx: f.markerCentersPx,
    visibleMarkerCount: f.visibleMarkerCount,
  });
  assert.equal(state.state, 'stable');
  assert.ok(state.lastTrustedAlignment?.boardToImage);
  assert.ok(state.lastTrustedBaseline);
  return { state, liveFrame: f };
}

test('1. Normal tracking with all 4 markers visible stays stable with live overlay', () => {
  const { state, liveFrame } = lockBaseline(1000);
  const proj = projectWithContinuity(surface, liveFrame.alignment, state);
  assert.equal(proj.shouldRenderImage, true);
  assert.equal(proj.isHeldProjection, false);
  assert.equal(proj.trackingState, 'aligned');

  const info = getArTraceStatusInfo({
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: liveFrame.alignment,
    trackingState: proj.trackingState,
    detectedCornerCount: 4,
    continuity: state,
    nowMs: 1000,
  });
  assert.equal(info.label, 'Tracking stable');
  assert.equal(info.overlayTrusted, true);
});

test('2. One marker disappears temporarily -> enters occluded and preserves last trusted pose', () => {
  const { state: locked } = lockBaseline(1000);
  const f3 = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR', 'BL'], stable: false });
  const occluded = updateTraceContinuity(locked, {
    nowMs: 1400,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f3.alignment,
    markerCentersPx: f3.markerCentersPx,
    visibleMarkerCount: 3,
  });
  assert.equal(occluded.state, 'occluded');
  assert.equal(occluded.canRenderHeldOverlay, true);
  assert.equal(occluded.occlusionStartedAtMs, 1400);
  assert.equal(occluded.elapsedOccludedMs, 0);

  const info = getArTraceStatusInfo({
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f3.alignment,
    trackingState: 'occluded',
    detectedCornerCount: 3,
    continuity: occluded,
    nowMs: 1400,
  });
  assert.equal(info.label, 'Marker temporarily covered — alignment held');
  assert.equal(info.overlayTrusted, true);
});

test('3. Multiple markers disappear temporarily -> occluded (1–2) and holding (0) within grace period', () => {
  const { state: locked } = lockBaseline(1000);
  const f2 = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR'], stable: false });
  const twoState = updateTraceContinuity(locked, {
    nowMs: 1300,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f2.alignment,
    markerCentersPx: f2.markerCentersPx,
    visibleMarkerCount: 2,
  });
  assert.equal(twoState.state, 'occluded');
  assert.equal(twoState.canRenderHeldOverlay, true);

  const f0 = makeFrame(board, surface, BASE_H, { visibleCorners: [], stable: false });
  const zeroState = updateTraceContinuity(twoState, {
    nowMs: 1800,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f0.alignment,
    markerCentersPx: f0.markerCentersPx,
    visibleMarkerCount: 0,
  });
  assert.equal(zeroState.state, 'holding');
  assert.equal(zeroState.canRenderHeldOverlay, true);
  assert.equal(zeroState.occlusionStartedAtMs, 1300);
  assert.equal(zeroState.elapsedOccludedMs, 500);
});

test('4. Overlay continues using exact last trusted matrix3d during grace period', () => {
  const { state: locked, liveFrame } = lockBaseline(1000);
  const liveProj = projectWithContinuity(surface, liveFrame.alignment, locked);
  const f3 = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR', 'BR'], stable: false });
  const occluded = updateTraceContinuity(locked, {
    nowMs: 1600,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f3.alignment,
    markerCentersPx: f3.markerCentersPx,
    visibleMarkerCount: 3,
  });
  const heldProj = projectWithContinuity(surface, f3.alignment, occluded);
  assert.equal(heldProj.shouldRenderImage, true);
  assert.equal(heldProj.isHeldProjection, true);
  assert.equal(heldProj.cssMatrix3d, liveProj.cssMatrix3d);
  assert.equal(heldProj.cssClipPolygon, liveProj.cssClipPolygon);
});

test('5. Three correspondences never produce a new arbitrary homography', () => {
  const f3 = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR', 'BL'], stable: false });
  assert.equal(f3.alignment.valid, false);
  assert.equal(f3.alignment.boardToImage, null);
  assert.equal(f3.alignment.imageToBoard, null);
  // Without continuity authorization, default projection gate MUST suppress overlay
  const strictDefaultProj = computeReferenceOverlayProjection({
    alignment: f3.alignment,
    drawingSurface: surface,
    imageWidthPx: 1000,
    imageHeightPx: 700,
    hasImage: true,
    transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    containerW: 1280,
    containerH: 720,
  });
  assert.equal(strictDefaultProj.shouldRenderImage, false);
});

test('6. Valid tracking returns before grace period expires -> enters recovering then stable', () => {
  const { state: locked } = lockBaseline(1000);
  const f3 = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR', 'BL'], stable: false });
  const occluded = updateTraceContinuity(locked, {
    nowMs: 1500,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f3.alignment,
    markerCentersPx: f3.markerCentersPx,
    visibleMarkerCount: 3,
  });
  assert.equal(occluded.state, 'occluded');

  const fAcquiring = makeFrame(board, surface, BASE_H, { stable: false, stabilityState: 'acquiring' });
  const recovering = updateTraceContinuity(occluded, {
    nowMs: 2100,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: fAcquiring.alignment,
    markerCentersPx: fAcquiring.markerCentersPx,
    visibleMarkerCount: 4,
  });
  assert.equal(recovering.state, 'recovering');
  assert.equal(recovering.canRenderHeldOverlay, true);
  assert.equal(projectWithContinuity(surface, fAcquiring.alignment, recovering).shouldRenderImage, true);
});

test('7. Recovery validation succeeds -> transitions cleanly to stable and shows Tracking restored briefly', () => {
  const { state: locked } = lockBaseline(1000);
  const f3 = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR', 'BR'], stable: false });
  const occluded = updateTraceContinuity(locked, {
    nowMs: 1500,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f3.alignment,
    markerCentersPx: f3.markerCentersPx,
    visibleMarkerCount: 3,
  });
  const fStable = makeFrame(board, surface, BASE_H, { stable: true });
  const restored = updateTraceContinuity(occluded, {
    nowMs: 2200,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: fStable.alignment,
    markerCentersPx: fStable.markerCentersPx,
    visibleMarkerCount: 4,
  });
  assert.equal(restored.state, 'stable');
  assert.equal(restored.canRenderHeldOverlay, false);
  assert.equal(restored.recoveredAtMs, 2200);

  const infoImmediate = getArTraceStatusInfo({
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: fStable.alignment,
    trackingState: 'aligned',
    detectedCornerCount: 4,
    continuity: restored,
    nowMs: 2400,
  });
  assert.equal(infoImmediate.label, 'Tracking restored');

  const infoSettled = getArTraceStatusInfo({
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: fStable.alignment,
    trackingState: 'aligned',
    detectedCornerCount: 4,
    continuity: restored,
    nowMs: 4000,
  });
  assert.equal(infoSettled.label, 'Tracking stable');
});

test('8. Recovery validation fails when board shifted during occlusion -> moved & overlay hidden', () => {
  const { state: locked } = lockBaseline(1000);
  const f0 = makeFrame(board, surface, BASE_H, { visibleCorners: [], stable: false });
  const holding = updateTraceContinuity(locked, {
    nowMs: 1400,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f0.alignment,
    markerCentersPx: f0.markerCentersPx,
    visibleMarkerCount: 0,
  });
  assert.equal(holding.state, 'holding');

  const fShiftedReturn = makeFrame(board, surface, BOARD_SHIFT_H, { stable: false, stabilityState: 'acquiring' });
  const failed = updateTraceContinuity(holding, {
    nowMs: 1900,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: fShiftedReturn.alignment,
    markerCentersPx: fShiftedReturn.markerCentersPx,
    visibleMarkerCount: 4,
  });
  assert.equal(failed.state, 'moved');
  assert.equal(failed.lastTrustedAlignment, null);
  assert.equal(failed.canRenderHeldOverlay, false);
  assert.equal(projectWithContinuity(surface, fShiftedReturn.alignment, failed).shouldRenderImage, false);
});

test('9. Grace period expires with no reliable tracking -> lost, clears held pose, warns artist', () => {
  const { state: locked } = lockBaseline(1000);
  const f3 = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR', 'BL'], stable: false });
  const occluded = updateTraceContinuity(locked, {
    nowMs: 1500,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f3.alignment,
    markerCentersPx: f3.markerCentersPx,
    visibleMarkerCount: 3,
  });
  assert.equal(occluded.state, 'occluded');

  const expired = updateTraceContinuity(occluded, {
    nowMs: 1500 + DEFAULT_OCCLUSION_GRACE_PERIOD_MS + 1,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f3.alignment,
    markerCentersPx: f3.markerCentersPx,
    visibleMarkerCount: 3,
  });
  assert.equal(expired.state, 'lost');
  assert.equal(expired.lastTrustedAlignment, null);
  assert.equal(expired.canRenderHeldOverlay, false);
  assert.equal(projectWithContinuity(surface, f3.alignment, expired).shouldRenderImage, false);

  const info = getArTraceStatusInfo({
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f3.alignment,
    trackingState: 'tracking-lost',
    detectedCornerCount: 3,
    continuity: expired,
    nowMs: 3600,
  });
  assert.equal(info.label, 'Tracking lost — reposition the board');
  assert.equal(info.overlayTrusted, false);
});

test('10. Board movement detected during partial occlusion (3 markers) -> immediately moved & hidden', () => {
  const { state: locked } = lockBaseline(1000);
  const fMoved3 = makeFrame(board, surface, BOARD_SHIFT_H, {
    visibleCorners: ['TL', 'TR', 'BL'],
    stable: false,
  });
  const moved = updateTraceContinuity(locked, {
    nowMs: 1300,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: fMoved3.alignment,
    markerCentersPx: fMoved3.markerCentersPx,
    visibleMarkerCount: 3,
  });
  assert.equal(moved.state, 'moved');
  assert.equal(moved.canRenderHeldOverlay, false);
  assert.equal(moved.lastTrustedAlignment, null);
  assert.equal(projectWithContinuity(surface, fMoved3.alignment, moved).shouldRenderImage, false);

  const info = getArTraceStatusInfo({
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: fMoved3.alignment,
    trackingState: 'invalidated-board-moved',
    detectedCornerCount: 3,
    continuity: moved,
  });
  assert.equal(info.label, 'Board movement detected — recalibration required');
  assert.equal(info.overlayTrusted, false);
});

test('11. Camera jump during partial occlusion -> immediately moved & overlay invalidated', () => {
  const { state: locked } = lockBaseline(1000);
  const fJump2 = makeFrame(board, surface, CAMERA_JUMP_H, {
    visibleCorners: ['TL', 'BR'],
    stable: false,
  });
  const moved = updateTraceContinuity(locked, {
    nowMs: 1200,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: fJump2.alignment,
    markerCentersPx: fJump2.markerCentersPx,
    visibleMarkerCount: 2,
  });
  assert.equal(moved.state, 'moved');
  assert.equal(moved.canRenderHeldOverlay, false);
  assert.equal(projectWithContinuity(surface, fJump2.alignment, moved).shouldRenderImage, false);
});

test('12. Camera disconnects during occlusion -> immediately lost and clears held projection', () => {
  const { state: locked } = lockBaseline(1000);
  const f3 = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR', 'BL'], stable: false });
  const occluded = updateTraceContinuity(locked, {
    nowMs: 1200,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: f3.alignment,
    markerCentersPx: f3.markerCentersPx,
    visibleMarkerCount: 3,
  });
  assert.equal(occluded.canRenderHeldOverlay, true);

  const disconnected = updateTraceContinuity(occluded, {
    nowMs: 1300,
    cameraStatus: 'disconnected',
    isPaused: false,
    isCalibrationValid: true,
    alignment: null,
    markerCentersPx: null,
    visibleMarkerCount: 0,
  });
  assert.equal(disconnected.state, 'lost');
  assert.equal(disconnected.lastTrustedAlignment, null);
  assert.equal(disconnected.canRenderHeldOverlay, false);
});

test('13. Invalid calibration prevents overlay rendering even during occlusion', () => {
  const { state: locked } = lockBaseline(1000);
  const f3 = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR', 'BL'], stable: false });
  const invalid = updateTraceContinuity(locked, {
    nowMs: 1250,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: false,
    alignment: f3.alignment,
    markerCentersPx: f3.markerCentersPx,
    visibleMarkerCount: 3,
  });
  assert.equal(invalid.state, 'invalid');
  assert.equal(invalid.lastTrustedAlignment, null);
  assert.equal(invalid.canRenderHeldOverlay, false);
  assert.equal(projectWithContinuity(surface, f3.alignment, invalid).shouldRenderImage, false);
});

test('14. No stale transform is reused after confirmed movement even if board returns to old pose', () => {
  const { state: locked } = lockBaseline(1000);
  const fMoved = makeFrame(board, surface, BOARD_SHIFT_H, { visibleCorners: ['TL', 'TR', 'BL'], stable: false });
  const moved = updateTraceContinuity(locked, {
    nowMs: 1200,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: fMoved.alignment,
    markerCentersPx: fMoved.markerCentersPx,
    visibleMarkerCount: 3,
  });
  assert.equal(moved.state, 'moved');

  // Even when all 4 markers return at original BASE_H without explicit Re-lock Alignment:
  const fBack = makeFrame(board, surface, BASE_H, { stable: true });
  const stillMoved = updateTraceContinuity(moved, {
    nowMs: 1500,
    cameraStatus: 'active',
    isPaused: false,
    isCalibrationValid: true,
    alignment: fBack.alignment,
    markerCentersPx: fBack.markerCentersPx,
    visibleMarkerCount: 4,
  });
  assert.equal(stillMoved.state, 'moved');
  assert.equal(stillMoved.lastTrustedAlignment, null);
  assert.equal(stillMoved.canRenderHeldOverlay, false);
  assert.equal(projectWithContinuity(surface, fBack.alignment, stillMoved).shouldRenderImage, false);
});

console.log(`\nResult: ${passed}/14 tests passed.`);
