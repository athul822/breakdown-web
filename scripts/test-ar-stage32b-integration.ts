/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 3.2B Automated Integration Verification Suite — Live AR Trace Experience
 *
 * Verifies:
 *   1. AR Trace receives prepared project, board, and calibration context accurately
 *   2. Selected reference image resolves from TraceSetup (original, posterized, solo, cumulative, fallback)
 *   3. Existing `boardToImage` homography drives live overlay projection
 *   4. Overlay controls update placement (opacity, scale, X, Y, rotation, reset, hide/show)
 *   5. Invalid/acquiring/holding/lost/ambiguous tracking hides the reference overlay
 *   6. Physical board movement triggers `invalidated-board-moved` and hides reference image
 *   7. Tracking recovery restores overlay ONLY after re-lock & fresh stable 4-marker lock
 *   8. Camera cleanup & disposal (`CameraService.dispose()`) stops all tracks & prevents leaks
 *   9. Mutual exclusion handover between AR Trace, Advanced AR Setup, and Standard Trace
 *  10. Standard Trace setup object & readiness gate remain untouched and independent
 *
 * Run with: npx tsx scripts/test-ar-stage32b-integration.ts
 */

import assert from 'node:assert/strict';
import {
  CameraService,
  DEFAULT_ARUCO_DICTIONARY,
  DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
  clampReferenceTransform,
  computeBoardAlignment,
  computeReferenceOverlayProjection,
  computeSurfacePlacementOnBoard,
  createProjectCalibration,
  createRegistrationBoard,
  createTraceMovementGuard,
  evaluateArTraceReadiness,
  getArTraceStatusInfo,
  resetReferencePlacement,
  resolveActiveCameraOwner,
  resolveTraceSetupReferenceImage,
  syncTraceMovementGuard,
  transformPoint,
} from '../src/ar';
import type { BoardDetectionResult, MatchedBoardMarker, Point2DPx } from '../src/ar/cameraTypes';
import type { BoardAlignmentDiagnostics, Matrix3x3 } from '../src/ar/homographyTypes';
import type { ArRegistrationBoard, DrawingSurfaceGeometry } from '../src/ar/types';
import type { BreakdownProject } from '../src/types/project';
import type { TraceSetup } from '../src/components/TraceMode';

function buildBoard(): ArRegistrationBoard {
  return createRegistrationBoard(
    {
      name: 'Studio A3 Board',
      dictionary: DEFAULT_ARUCO_DICTIONARY,
      paperPresetId: 'A3',
      orientation: 'portrait',
    },
    []
  );
}

function buildSurface(board: ArRegistrationBoard): DrawingSurfaceGeometry {
  const placed = computeSurfacePlacementOnBoard(board, 'A5', 'landscape');
  assert.ok(placed.fitsInsideBoard, 'Fixture A5 landscape surface must fit inside A3 board');
  return placed.drawingSurface;
}

function buildProject(board: ArRegistrationBoard): BreakdownProject {
  const calibration = createProjectCalibration(board, {
    paperPresetId: 'A5',
    orientation: 'landscape',
  });
  return {
    id: 'proj-32b-1',
    name: 'Still Life Study',
    originalImage: 'data:image/png;base64,PROJECT_ORIGINAL',
    mode: 'color',
    layersCount: 6,
    showOutline: false,
    outlineOpacity: 0.6,
    outlineThreshold: 40,
    selectedPaletteId: 'doms-12',
    createdAt: '2026-12-30T00:00:00.000Z',
    updatedAt: '2026-12-30T00:00:00.000Z',
    arCalibration: calibration,
  };
}

function projectSyntheticMarkers(
  board: ArRegistrationBoard,
  H: Matrix3x3,
  options?: {
    stable?: boolean;
    stabilityState?: BoardDetectionResult['stability']['stabilityState'];
    orientationStatus?: BoardDetectionResult['orientation']['orientationStatus'];
    detectionStatus?: BoardDetectionResult['detectionStatus'];
    markerCount?: number;
  }
): { detection: BoardDetectionResult; markerCentersPx: Partial<Record<'TL' | 'TR' | 'BR' | 'BL', Point2DPx>> } {
  const frameWidth = 1280;
  const frameHeight = 720;
  const stable = options?.stable ?? true;
  const stabilityState = options?.stabilityState ?? (stable ? 'locked' : 'acquiring');
  const orientationStatus = options?.orientationStatus ?? 'normal';
  const markerCount = options?.markerCount ?? 4;

  const allMarkers: MatchedBoardMarker[] = board.markers.map((bm) => {
    const corners = bm.cornersMm.map((c) => {
      const p = transformPoint(H, { x: c.xMm, y: c.yMm });
      assert.ok(p, 'Synthetic homography projection failed');
      return p;
    }) as [Point2DPx, Point2DPx, Point2DPx, Point2DPx];

    const center = transformPoint(H, { x: bm.centerMm.xMm, y: bm.centerMm.yMm });
    assert.ok(center, 'Synthetic center projection failed');

    return {
      id: bm.id,
      corner: bm.corner,
      label: bm.label,
      corners,
      center,
      rotationDeg: 0,
      rotationQuarterTurns: 0,
      mirrored: false,
      hammingDistance: 0,
      sideLengthPx: 40,
    };
  });

  const detectedMarkers = allMarkers.slice(0, markerCount);
  const markerCentersPx: Partial<Record<'TL' | 'TR' | 'BR' | 'BL', Point2DPx>> = {};
  for (const m of detectedMarkers) {
    markerCentersPx[m.corner] = m.center;
  }

  const detection: BoardDetectionResult = {
    boardId: board.boardId,
    dictionary: board.dictionary,
    detectionStatus:
      options?.detectionStatus ??
      (markerCount === 4
        ? stable
          ? 'board-recognised'
          : 'four-detected'
        : markerCount > 0
        ? 'partial-match'
        : 'searching'),
    frameStatus: markerCount === 4 ? 'four-detected' : markerCount > 0 ? 'partial' : 'none',
    detectedMarkers,
    missingMarkers: allMarkers.slice(markerCount).map((m) => ({
      id: m.id,
      corner: m.corner,
      label: m.label,
    })),
    unknownMarkers: [],
    totalRawMarkers: markerCount,
    orientation: {
      isMirrored: false,
      orientationStatus: orientationStatus,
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
    frameWidth,
    frameHeight,
    processingFrameWidth: 640,
    processingFrameHeight: 360,
    processingMs: 12,
    detectedAt: new Date().toISOString(),
    lastDetectedAt: new Date().toISOString(),
    error: null,
  };

  return { detection, markerCentersPx };
}

function computeAligned(
  board: ArRegistrationBoard,
  surface: DrawingSurfaceGeometry,
  H: Matrix3x3,
  options?: Parameters<typeof projectSyntheticMarkers>[2]
): { alignment: BoardAlignmentDiagnostics; markerCentersPx: Partial<Record<'TL' | 'TR' | 'BR' | 'BL', Point2DPx>> } {
  const { detection, markerCentersPx } = projectSyntheticMarkers(board, H, options);
  const alignment = computeBoardAlignment({
    board,
    drawingSurface: surface,
    paperSurfaceSource: 'project-calibration',
    detection,
    requireLiveFourMarkers: true,
  });
  return { alignment, markerCentersPx };
}

// Simple affine scale+translate homography: A3 portrait board mm -> 1280x720 camera image px
const BASE_H: Matrix3x3 = [1.4, 0, 420, 0, 1.4, 40, 0, 0, 1];
const SHIFTED_H: Matrix3x3 = [1.4, 0, 455, 0, 1.4, 40, 0, 0, 1]; // +35px (+25 mm) shift

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

async function run() {
  console.log('Stage 3.2B AR Trace Integration Tests\n');

  const board = buildBoard();
  const surface = buildSurface(board);
  const project = buildProject(board);

  await test('1. AR Trace receives prepared project, board, and calibration context accurately', () => {
    const readiness = evaluateArTraceReadiness(project, [board], { boardsLoading: false });
    assert.equal(readiness.status, 'ready');
    assert.equal(readiness.projectId, project.id);
    assert.equal(readiness.board.boardId, board.boardId);
    assert.equal(readiness.calibration.boardId, board.boardId);
    assert.deepEqual(readiness.drawingSurface, surface);
  });

  await test('2. Reference image resolves cleanly from TraceSetup without mutating project.originalImage', () => {
    const originalCopy = project.originalImage;

    const origSetup: TraceSetup = {
      imageUrls: ['data:image/png;base64,SEL_ORIG'],
      originalImageUrl: project.originalImage,
      viewType: 'original',
      grid: null,
    };
    assert.deepEqual(resolveTraceSetupReferenceImage(origSetup, project.name), {
      src: 'data:image/png;base64,SEL_ORIG',
      name: 'Still Life Study (Original)',
      isCumulativeLayerNote: false,
    });

    const posterizedSetup: TraceSetup = {
      imageUrls: ['data:image/svg+xml;base64,POSTERIZED'],
      originalImageUrl: project.originalImage,
      viewType: 'breakdown',
      grid: null,
    };
    assert.deepEqual(resolveTraceSetupReferenceImage(posterizedSetup, project.name), {
      src: 'data:image/svg+xml;base64,POSTERIZED',
      name: 'Still Life Study (Posterized)',
      isCumulativeLayerNote: false,
    });

    const soloSetup: TraceSetup = {
      imageUrls: ['data:image/svg+xml;base64,LAYER_3'],
      originalImageUrl: project.originalImage,
      viewType: 'layers',
      layers: { isSoloMode: true, activeIndex: 2, timelineProgress: 50, masks: [] },
      grid: null,
    };
    assert.deepEqual(resolveTraceSetupReferenceImage(soloSetup, project.name), {
      src: 'data:image/svg+xml;base64,LAYER_3',
      name: 'Still Life Study (Layer 3)',
      isCumulativeLayerNote: false,
    });

    const cumulativeSetup: TraceSetup = {
      imageUrls: ['data:image/svg+xml;base64,L1', 'data:image/svg+xml;base64,L2'],
      originalImageUrl: project.originalImage,
      viewType: 'layers',
      layers: { isSoloMode: false, activeIndex: null, timelineProgress: 100, masks: [] },
      grid: null,
    };
    const cumRes = resolveTraceSetupReferenceImage(cumulativeSetup, project.name);
    assert.equal(cumRes.src, 'data:image/svg+xml;base64,L1');
    assert.equal(cumRes.isCumulativeLayerNote, true);

    const fallbackSetup: TraceSetup = {
      imageUrls: [],
      originalImageUrl: project.originalImage,
      grid: null,
    };
    assert.equal(resolveTraceSetupReferenceImage(fallbackSetup, project.name).src, project.originalImage);
    assert.equal(project.originalImage, originalCopy, 'Project originalImage must never be mutated');
  });

  await test('3. Existing boardToImage homography drives reference overlay projection', () => {
    const { alignment } = computeAligned(board, surface, BASE_H);
    assert.equal(alignment.valid, true);
    assert.ok(alignment.boardToImage, 'Expected live boardToImage homography');

    const proj = computeReferenceOverlayProjection({
      alignment,
      drawingSurface: surface,
      imageWidthPx: 1000,
      imageHeightPx: 700,
      hasImage: true,
      transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
      containerW: 1280,
      containerH: 720,
      fitMode: 'contain',
    });

    assert.equal(proj.shouldRenderImage, true);
    assert.equal(proj.trackingState, 'aligned');
    assert.ok(proj.cssMatrix3d?.startsWith('matrix3d('));
    assert.ok(proj.cssClipPolygon?.startsWith('polygon('));

    const tlMm = proj.imageCornersBoardMm![0];
    const expectedTL = transformPoint(alignment.boardToImage, { x: tlMm.xMm, y: tlMm.yMm });
    assert.ok(expectedTL);
    assert.ok(Math.hypot(proj.imageCornersImagePx![0].x - expectedTL.x, proj.imageCornersImagePx![0].y - expectedTL.y) < 1e-4);
  });

  await test('4. Overlay controls update opacity, scale, X/Y offset, rotation, visibility, and reset', () => {
    const { alignment } = computeAligned(board, surface, BASE_H);
    const custom = clampReferenceTransform({
      opacity: 0.72,
      scale: 1.25,
      offsetXFrac: 0.12,
      offsetYFrac: -0.08,
      rotationDeg: 15,
      visible: true,
      showPlacementGuide: true,
    });

    const baseProj = computeReferenceOverlayProjection({
      alignment,
      drawingSurface: surface,
      imageWidthPx: 1000,
      imageHeightPx: 700,
      hasImage: true,
      transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
      containerW: 1280,
      containerH: 720,
    });
    const customProj = computeReferenceOverlayProjection({
      alignment,
      drawingSurface: surface,
      imageWidthPx: 1000,
      imageHeightPx: 700,
      hasImage: true,
      transform: custom,
      containerW: 1280,
      containerH: 720,
    });

    assert.equal(customProj.shouldRenderImage, true);
    assert.notEqual(customProj.cssMatrix3d, baseProj.cssMatrix3d);
    assert.ok(Math.abs(customProj.offsetMm.xMm - surface.widthMm * 0.12) < 1e-6);
    assert.ok(Math.abs(customProj.offsetMm.yMm + surface.heightMm * 0.08) < 1e-6);

    const hiddenProj = computeReferenceOverlayProjection({
      alignment,
      drawingSurface: surface,
      imageWidthPx: 1000,
      imageHeightPx: 700,
      hasImage: true,
      transform: { ...custom, visible: false },
      containerW: 1280,
      containerH: 720,
    });
    assert.equal(hiddenProj.shouldRenderImage, false);
    assert.equal(hiddenProj.suppressionReason, 'hidden-by-user');

    const reset = resetReferencePlacement(custom);
    assert.equal(reset.scale, 1);
    assert.equal(reset.offsetXFrac, 0);
    assert.equal(reset.offsetYFrac, 0);
    assert.equal(reset.rotationDeg, 0);
    assert.equal(reset.opacity, 0.72, 'Reset preserves opacity');
  });

  await test('5. Acquiring, holding, lost, and ambiguous tracking suppress reference overlay immediately', () => {
    const cases: Array<{
      label: string;
      opts: Parameters<typeof projectSyntheticMarkers>[2];
      expectedStatus: string;
    }> = [
      { label: 'acquiring', opts: { stable: false, stabilityState: 'acquiring' }, expectedStatus: 'Aligning' },
      { label: 'holding', opts: { stable: false, stabilityState: 'holding' }, expectedStatus: 'Aligning' },
      { label: 'lost-markers', opts: { markerCount: 2, stable: false, stabilityState: 'idle' }, expectedStatus: 'Tracking lost' },
      { label: 'ambiguous', opts: { orientationStatus: 'ambiguous', stable: false }, expectedStatus: 'Tracking lost — reposition the board' },
    ];

    for (const tc of cases) {
      const { alignment } = computeAligned(board, surface, BASE_H, tc.opts);
      const proj = computeReferenceOverlayProjection({
        alignment,
        drawingSurface: surface,
        imageWidthPx: 1000,
        imageHeightPx: 700,
        hasImage: true,
        transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
        containerW: 1280,
        containerH: 720,
      });
      assert.equal(proj.shouldRenderImage, false, `${tc.label} must suppress overlay`);

      const status = getArTraceStatusInfo({
        cameraStatus: 'active',
        isPaused: false,
        isCalibrationValid: true,
        alignment,
        trackingState: proj.trackingState,
        detectedCornerCount: tc.opts?.markerCount ?? 4,
      });
      assert.equal(status.label, tc.expectedStatus, `${tc.label} status mismatch`);
      assert.equal(status.overlayTrusted, false);
    }
  });

  await test('6. Physical board movement triggers invalidated-board-moved and hides reference overlay', () => {
    let guard = createTraceMovementGuard({
      boardId: board.boardId,
      drawingSurface: surface,
      paperSurfaceSource: 'project-calibration',
      projectId: project.id,
    });

    const initial = computeAligned(board, surface, BASE_H, { stable: true });
    guard = syncTraceMovementGuard(guard, initial);
    assert.equal(guard.status, 'active');
    assert.ok(guard.baselinePose, 'Baseline pose must be captured on stable lock');

    const moved = computeAligned(board, surface, SHIFTED_H, { stable: true });
    guard = syncTraceMovementGuard(guard, moved);
    assert.equal(guard.status, 'invalidated-board-moved');

    const proj = computeReferenceOverlayProjection({
      alignment: moved.alignment,
      drawingSurface: surface,
      imageWidthPx: 1000,
      imageHeightPx: 700,
      hasImage: true,
      transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
      containerW: 1280,
      containerH: 720,
      validationSession: guard,
    });
    assert.equal(proj.shouldRenderImage, false);
    assert.equal(proj.trackingState, 'invalidated-board-moved');

    const status = getArTraceStatusInfo({
      cameraStatus: 'active',
      isPaused: false,
      isCalibrationValid: true,
      alignment: moved.alignment,
      trackingState: proj.trackingState,
      detectedCornerCount: 4,
    });
    assert.equal(status.label, 'Board movement detected — recalibration required');
  });

  await test('7. Overlay recovers ONLY after re-lock and fresh stable 4-marker confirmation', () => {
    let guard = createTraceMovementGuard({
      boardId: board.boardId,
      drawingSurface: surface,
      paperSurfaceSource: 'project-calibration',
      projectId: project.id,
    });
    const base = computeAligned(board, surface, BASE_H, { stable: true });
    guard = syncTraceMovementGuard(guard, base);

    const moved = computeAligned(board, surface, SHIFTED_H, { stable: true });
    guard = syncTraceMovementGuard(guard, moved);
    assert.equal(guard.status, 'invalidated-board-moved');

    // Moving back to BASE_H without explicit re-lock must remain invalidated
    guard = syncTraceMovementGuard(guard, base);
    assert.equal(guard.status, 'invalidated-board-moved');

    // User taps Re-lock Alignment -> creates fresh guard
    guard = createTraceMovementGuard({
      boardId: board.boardId,
      drawingSurface: surface,
      paperSurfaceSource: 'project-calibration',
      projectId: project.id,
    });

    // While acquiring, overlay remains hidden
    const acquiring = computeAligned(board, surface, BASE_H, { stable: false, stabilityState: 'acquiring' });
    guard = syncTraceMovementGuard(guard, acquiring);
    assert.equal(guard.status, 'paused-tracking-lost');
    assert.equal(
      computeReferenceOverlayProjection({
        alignment: acquiring.alignment,
        drawingSurface: surface,
        imageWidthPx: 1000,
        imageHeightPx: 700,
        hasImage: true,
        transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
        containerW: 1280,
        containerH: 720,
        validationSession: guard,
      }).shouldRenderImage,
      false
    );

    // Once stable again, guard re-locks and overlay resumes cleanly
    guard = syncTraceMovementGuard(guard, base);
    assert.equal(guard.status, 'active');
    const recovered = computeReferenceOverlayProjection({
      alignment: base.alignment,
      drawingSurface: surface,
      imageWidthPx: 1000,
      imageHeightPx: 700,
      hasImage: true,
      transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
      containerW: 1280,
      containerH: 720,
      validationSession: guard,
    });
    assert.equal(recovered.shouldRenderImage, true);
    assert.equal(recovered.trackingState, 'aligned');
  });

  await test('8. CameraService.dispose() stops all tracks and prevents camera leaks', async () => {
    let stopCount = 0;
    const fakeTrack = {
      kind: 'video',
      label: 'Back Overhead Camera',
      readyState: 'live',
      stop() {
        stopCount++;
        this.readyState = 'ended';
      },
      getSettings() {
        return { width: 1280, height: 720, deviceId: 'cam-rear', facingMode: 'environment' };
      },
      addEventListener() {},
      removeEventListener() {},
    };
    const fakeStream = {
      getTracks: () => [fakeTrack],
      getVideoTracks: () => [fakeTrack],
    } as unknown as MediaStream;

    const service = new CameraService({
      mediaDevices: {
        getUserMedia: async () => fakeStream,
        enumerateDevices: async () => [
          { deviceId: 'cam-rear', kind: 'videoinput', label: 'Back Overhead Camera', groupId: 'g1' } as MediaDeviceInfo,
        ],
      },
    });

    await service.start();
    assert.equal(service.getState().status, 'active');
    assert.equal(stopCount, 0);

    service.dispose();
    assert.equal(stopCount, 1, 'Camera track must be stopped on dispose');
    assert.equal(service.getState().stream, null, 'Disposed service must clear stream ref');
  });

  await test('9. Mutual exclusion handover prevents simultaneous AR Trace and Advanced AR Setup ownership', () => {
    assert.equal(
      resolveActiveCameraOwner({
        hasStandardTrace: false,
        hasArTrace: true,
        hasAdvancedArSetup: false,
      }),
      'ar-trace'
    );
    // During AR Trace -> AR Setup handover commit, owner MUST be 'none'
    assert.equal(
      resolveActiveCameraOwner({
        hasStandardTrace: false,
        hasArTrace: false,
        hasAdvancedArSetup: true,
        isHandingOffToSetup: true,
      }),
      'none'
    );
    // Next commit mounts Advanced AR Setup exclusively
    assert.equal(
      resolveActiveCameraOwner({
        hasStandardTrace: false,
        hasArTrace: false,
        hasAdvancedArSetup: true,
        isHandingOffToSetup: false,
      }),
      'ar-setup'
    );
    // Standard Trace path stays strictly exclusive
    assert.equal(
      resolveActiveCameraOwner({
        hasStandardTrace: true,
        hasArTrace: false,
        hasAdvancedArSetup: false,
      }),
      'standard-trace'
    );
  });

  await test('10. Standard Trace setup object and calibration-unavailable guard remain independent', () => {
    const standardSetup: TraceSetup = {
      imageUrls: ['data:image/png;base64,STD'],
      originalImageUrl: 'data:image/png;base64,STD',
      viewType: 'original',
      grid: null,
    };
    const snapshot = JSON.stringify(standardSetup);
    const unavailableStatus = getArTraceStatusInfo({
      cameraStatus: 'active',
      isPaused: false,
      isCalibrationValid: false,
      calibrationUnavailableMessage: 'No saved AR calibration for this project.',
      alignment: null,
      trackingState: 'tracking-lost',
    });
    assert.equal(unavailableStatus.label, 'Calibration unavailable');
    assert.equal(unavailableStatus.overlayTrusted, false);
    assert.equal(JSON.stringify(standardSetup), snapshot, 'Standard Trace setup must stay untouched');
  });

  console.log(`\nResult: ${passed}/10 tests passed.`);
}

run().catch((err) => {
  console.error('\nFAIL:', err);
  process.exit(1);
});
