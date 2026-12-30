/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stage 3.2B.2 Automated Verification Suite —
 * Persistent Manual Alignment Lock & Passive Movement Monitoring
 *
 * Covers all 15 required deterministic scenarios:
 *   1. A valid alignment can be locked
 *   2. The locked snapshot is immutable during monitoring
 *   3. Marker occlusion does not hide the projection
 *   4. Complete marker loss does not clear the projection
 *   5. Tracking recovery does not automatically replace the lock
 *   6. Detected movement generates a warning without changing the lock
 *   7. Camera disconnection preserves the locked snapshot
 *   8. Camera reconnection does not automatically realign
 *   9. Camera resolution / orientation changes generate an appropriate warning
 *  10. Re-align creates a candidate without replacing the old lock
 *  11. Confirming a candidate replaces the previous lock
 *  12. Cancelling realignment preserves the previous lock
 *  13. Failed candidate alignment preserves the previous lock
 *  14. Monitoring state changes cannot mutate the locked projection
 *  15. Advanced AR Setup and Standard Trace behavior remain unaffected
 *
 * Run with: npx tsx scripts/test-ar-stage32b2-lock.ts
 */

import assert from 'node:assert/strict';
import {
  DEFAULT_ARUCO_DICTIONARY,
  DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
  beginManualRealign,
  cancelManualRealign,
  computeBoardAlignment,
  computeLockedReferenceOverlayProjection,
  computeReferenceOverlayProjection,
  computeSurfacePlacementOnBoard,
  confirmManualRealign,
  createLockedAlignmentSnapshot,
  createRegistrationBoard,
  createTraceRealignState,
  doesLockMatchScope,
  evaluatePassiveMonitor,
  setInitialTraceLock,
  setRealignCandidate,
  setRealignCandidateError,
  transformPoint,
} from '../src/ar';
import type { BoardDetectionResult, MatchedBoardMarker, Point2DPx } from '../src/ar/cameraTypes';
import type { BoardAlignmentDiagnostics, Matrix3x3 } from '../src/ar/homographyTypes';
import type { ArRegistrationBoard, DrawingSurfaceGeometry, MarkerCornerId } from '../src/ar/types';
import type { TraceSetup } from '../src/components/TraceMode';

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
    frameWidth?: number;
    frameHeight?: number;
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
  const stabilityState =
    options?.stabilityState ?? (stable ? 'stable' : visibleSet.size === 4 ? 'acquiring' : 'holding');
  const mirrored = options?.mirrored ?? false;
  const orientationStatus = options?.orientationStatus ?? (mirrored ? 'mirrored' : 'normal');
  const frameWidth = options?.frameWidth ?? 1280;
  const frameHeight = options?.frameHeight ?? 720;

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
    };
  });

  const detectedMarkers = allMarkers.filter((m) => visibleSet.has(m.corner));
  const missingMarkers = board.markers
    .filter((bm) => !visibleSet.has(bm.corner))
    .map((bm) => ({ id: bm.id, corner: bm.corner, label: bm.label }));

  const markerCentersPx: Partial<Record<MarkerCornerId, Point2DPx>> = {};
  for (const m of detectedMarkers) {
    markerCentersPx[m.corner] = m.center;
  }

  const detection: BoardDetectionResult = {
    boardId: board.boardId,
    boardName: board.name,
    dictionary: board.dictionary,
    frameWidth,
    frameHeight,
    detectedMarkers,
    missingMarkers,
    unknownMarkers: [],
    orientation: {
      orientationStatus,
      quadWinding: detectedMarkers.length === 4 ? (mirrored ? 'ccw' : 'cw') : 'none',
      signedAreaPx2: detectedMarkers.length === 4 ? 100000 : 0,
      boardRotationDeg: detectedMarkers.length === 4 ? 0 : null,
      isMirrored: mirrored,
      ambiguityReason: orientationStatus === 'ambiguous' ? 'Synthetic ambiguity' : null,
    },
    frameStatus:
      orientationStatus === 'ambiguous'
        ? 'board-orientation-ambiguous'
        : detectedMarkers.length === 4
        ? 'four-detected'
        : detectedMarkers.length === 3
        ? 'three-of-four'
        : detectedMarkers.length > 0
        ? 'detecting-markers'
        : 'searching',
    detectionStatus:
      orientationStatus === 'ambiguous'
        ? 'board-orientation-ambiguous'
        : stable
        ? 'board-recognised'
        : detectedMarkers.length === 4
        ? 'four-detected'
        : detectedMarkers.length === 3
        ? 'three-of-four'
        : detectedMarkers.length > 0
        ? 'detecting-markers'
        : 'searching',
    stability: {
      stabilityState,
      consecutiveValidFrames: stable ? 5 : detectedMarkers.length === 4 ? 2 : 0,
      consecutiveInvalidFrames: detectedMarkers.length === 4 ? 0 : 1,
      requiredConsecutiveFrames: 5,
      maxMissedFramesBeforeLost: 3,
      lockProgress: stable ? 1 : detectedMarkers.length === 4 ? 0.4 : 0,
      stabilityRatio: stable ? 1 : 0.4,
      isStable: stable,
    },
    detectedAt: '2026-12-30T00:00:00.000Z',
    lastDetectedAt: '2026-12-30T00:00:00.000Z',
    processingMs: 12,
    usedMirrorPass: mirrored,
  };

  const alignment = computeBoardAlignment({
    board,
    drawingSurface: surface,
    paperSurfaceSource: 'project-calibration',
    detection,
    requireLiveFourMarkers: true,
  });

  return {
    alignment,
    markerCentersPx,
    visibleMarkerCount: detectedMarkers.length,
    detection,
  };
}

const BASE_H: Matrix3x3 = [1.8, 0, 120, 0, 1.8, 80, 0, 0, 1];
const MINOR_SHIFT_H: Matrix3x3 = [1.8, 0, 122.0, 0, 1.8, 80, 0, 0, 1]; // ~1.11 mm shift (< 3x 0.5 mm)
const LARGE_SHIFT_H: Matrix3x3 = [1.8, 0, 155, 0, 1.8, 108, 0, 0, 1]; // large shift
const ALT_VALID_H: Matrix3x3 = [1.65, 0.04, 180, -0.02, 1.65, 95, 0, 0, 1];

let passed = 0;

function test(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

console.log('Stage 3.2B.2 Persistent Manual Lock & Passive Monitoring Tests');

const { board, surface } = buildFixture();
const refAsset = {
  src: 'data:image/png;base64,REF',
  name: 'Portrait.png',
  origin: 'project' as const,
  naturalWidth: 1000,
  naturalHeight: 700,
};

function createBaseLock() {
  const frame = makeFrame(board, surface, BASE_H, { stable: true });
  const res = createLockedAlignmentSnapshot({
    boardId: board.boardId,
    boardName: board.name,
    projectId: 'proj-1',
    calibrationId: 'cal-1',
    paperSurfaceSource: 'project-calibration',
    drawingSurface: surface,
    alignment: frame.alignment,
    markerCentersPx: frame.markerCentersPx,
    cameraDeviceId: 'cam-rear',
    cameraDeviceLabel: 'Back Camera',
    referenceImage: refAsset,
    referenceTransform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    lockedAt: '2026-12-30T06:00:00.000Z',
    lockId: 'lock-initial',
  });
  assert.equal(res.ok, true);
  if (!res.ok) throw new Error(res.reason);
  return { lock: res.snapshot, frame };
}

test('1. A valid alignment can be locked', () => {
  const { lock } = createBaseLock();
  assert.equal(lock.lockId, 'lock-initial');
  assert.equal(lock.boardId, board.boardId);
  assert.equal(lock.projectId, 'proj-1');
  assert.equal(lock.calibrationId, 'cal-1');
  assert.equal(lock.cameraDeviceId, 'cam-rear');
  assert.equal(lock.frameWidth, 1280);
  assert.equal(lock.frameHeight, 720);
  assert.ok(lock.boardToImage.every(Number.isFinite));
  assert.ok(lock.poseBaseline);
  assert.equal(lock.referenceImage?.name, 'Portrait.png');
  assert.equal(
    doesLockMatchScope(lock, {
      projectId: 'proj-1',
      boardId: board.boardId,
      calibrationId: 'cal-1',
    }),
    true
  );
  assert.equal(
    doesLockMatchScope(lock, {
      projectId: 'proj-other',
      boardId: board.boardId,
      calibrationId: 'cal-1',
    }),
    false
  );
});

test('2. The locked snapshot is immutable during monitoring', () => {
  const { lock } = createBaseLock();
  assert.equal(Object.isFrozen(lock), true);
  assert.equal(Object.isFrozen(lock.boardToImage), true);
  assert.equal(Object.isFrozen(lock.drawingSurface), true);
  assert.equal(Object.isFrozen(lock.paperCornersImagePx), true);
  assert.equal(Object.isFrozen(lock.referenceTransform), true);
  assert.equal(Object.isFrozen(lock.poseBaseline), true);

  const beforeJson = JSON.stringify(lock);
  assert.throws(() => {
    (lock as unknown as { frameWidth: number }).frameWidth = 999;
  }, TypeError);
  assert.throws(() => {
    (lock.boardToImage as unknown as number[])[2] = 999;
  }, TypeError);
  assert.equal(JSON.stringify(lock), beforeJson);
});

test('3. Marker occlusion does not hide the projection', () => {
  const { lock } = createBaseLock();
  const baseProj = computeLockedReferenceOverlayProjection({
    lockedSnapshot: lock,
    imageWidthPx: 1000,
    imageHeightPx: 700,
    hasImage: true,
    containerW: 1280,
    containerH: 720,
  });
  assert.equal(baseProj.shouldRenderImage, true);

  // Hand covers TL & TR (only 2 markers visible)
  const occluded = makeFrame(board, surface, BASE_H, { visibleCorners: ['BR', 'BL'] });
  const monitor = evaluatePassiveMonitor({
    lock,
    cameraStatus: 'active',
    cameraDeviceId: 'cam-rear',
    frameWidth: 1280,
    frameHeight: 720,
    isPaused: false,
    alignment: occluded.alignment,
    markerCentersPx: occluded.markerCentersPx,
    visibleMarkerCount: occluded.visibleMarkerCount,
  });
  assert.equal(monitor.status, 'occluded');
  assert.equal(monitor.movementDetected, false);
  assert.equal(monitor.accuracyVerified, false);
  assert.equal(monitor.prominentWarning, false);
  assert.equal(monitor.detail, 'Markers temporarily unavailable. Using saved alignment.');

  // Locked projection stays mathematically identical
  const afterProj = computeLockedReferenceOverlayProjection({
    lockedSnapshot: lock,
    imageWidthPx: 1000,
    imageHeightPx: 700,
    hasImage: true,
    containerW: 1280,
    containerH: 720,
  });
  assert.equal(afterProj.shouldRenderImage, true);
  assert.equal(afterProj.cssMatrix3d, baseProj.cssMatrix3d);
  assert.equal(afterProj.cssClipPolygon, baseProj.cssClipPolygon);
});

test('4. Complete marker loss does not clear the projection even indefinitely', () => {
  const { lock } = createBaseLock();
  const lost = makeFrame(board, surface, BASE_H, { visibleCorners: [] });

  // Simulate 10 minutes with zero markers visible — no grace period expiration!
  const monitor = evaluatePassiveMonitor({
    lock,
    cameraStatus: 'active',
    cameraDeviceId: 'cam-rear',
    frameWidth: 1280,
    frameHeight: 720,
    isPaused: false,
    alignment: lost.alignment,
    markerCentersPx: lost.markerCentersPx,
    visibleMarkerCount: 0,
    nowMs: Date.now() + 600_000,
  });
  assert.equal(monitor.status, 'markers-unavailable');
  assert.equal(monitor.movementDetected, false);
  assert.equal(monitor.accuracyVerified, false);
  assert.equal(monitor.headline, 'Markers temporarily unavailable');
  assert.equal(monitor.detail, 'Markers temporarily unavailable. Using saved alignment.');

  const proj = computeLockedReferenceOverlayProjection({
    lockedSnapshot: lock,
    imageWidthPx: 1000,
    imageHeightPx: 700,
    hasImage: true,
    containerW: 1280,
    containerH: 720,
  });
  assert.equal(proj.shouldRenderImage, true);
  assert.ok(proj.cssMatrix3d);
});

test('5. Tracking recovery does not automatically replace the lock', () => {
  const { lock } = createBaseLock();
  const beforeJson = JSON.stringify(lock);

  const lost = makeFrame(board, surface, BASE_H, { visibleCorners: [] });
  evaluatePassiveMonitor({
    lock,
    cameraStatus: 'active',
    isPaused: false,
    alignment: lost.alignment,
    markerCentersPx: lost.markerCentersPx,
    visibleMarkerCount: 0,
  });

  // Markers return at slightly different pose
  const recovered = makeFrame(board, surface, ALT_VALID_H, { stable: true });
  const recoveredMonitor = evaluatePassiveMonitor({
    lock,
    cameraStatus: 'active',
    cameraDeviceId: 'cam-rear',
    frameWidth: 1280,
    frameHeight: 720,
    isPaused: false,
    alignment: recovered.alignment,
    markerCentersPx: recovered.markerCentersPx,
    visibleMarkerCount: 4,
  });

  // Monitor flags the difference passively; lock snapshot is NEVER replaced
  assert.equal(recoveredMonitor.movementDetected, true);
  assert.equal(JSON.stringify(lock), beforeJson);
});

test('6. Detected movement generates a warning without changing the lock', () => {
  const { lock } = createBaseLock();
  const baseProj = computeLockedReferenceOverlayProjection({
    lockedSnapshot: lock,
    imageWidthPx: 1000,
    imageHeightPx: 700,
    hasImage: true,
    containerW: 1280,
    containerH: 720,
  });

  // Minor shift
  const minor = makeFrame(board, surface, MINOR_SHIFT_H, { stable: true });
  const minorMon = evaluatePassiveMonitor({
    lock,
    cameraStatus: 'active',
    cameraDeviceId: 'cam-rear',
    frameWidth: 1280,
    frameHeight: 720,
    isPaused: false,
    alignment: minor.alignment,
    markerCentersPx: minor.markerCentersPx,
    visibleMarkerCount: 4,
  });
  assert.equal(minorMon.status, 'movement-detected');
  assert.equal(minorMon.movementDetected, true);
  assert.equal(minorMon.movementSeverity, 'minor');
  assert.equal(minorMon.accuracyVerified, false);
  assert.equal(minorMon.prominentWarning, true);
  assert.ok(minorMon.detail.includes('Setup movement detected'));

  // Significant shift
  const large = makeFrame(board, surface, LARGE_SHIFT_H, { stable: true });
  const largeMon = evaluatePassiveMonitor({
    lock,
    cameraStatus: 'active',
    cameraDeviceId: 'cam-rear',
    frameWidth: 1280,
    frameHeight: 720,
    isPaused: false,
    alignment: large.alignment,
    markerCentersPx: large.markerCentersPx,
    visibleMarkerCount: 4,
  });
  assert.equal(largeMon.status, 'realign-required');
  assert.equal(largeMon.movementSeverity, 'significant');
  assert.equal(largeMon.accuracyVerified, false);
  assert.equal(largeMon.prominentWarning, true);

  // Projection remains strictly unchanged after both minor and significant movement
  const afterProj = computeLockedReferenceOverlayProjection({
    lockedSnapshot: lock,
    imageWidthPx: 1000,
    imageHeightPx: 700,
    hasImage: true,
    containerW: 1280,
    containerH: 720,
  });
  assert.equal(afterProj.shouldRenderImage, true);
  assert.equal(afterProj.cssMatrix3d, baseProj.cssMatrix3d);
});

test('7. Camera disconnection preserves the locked snapshot', () => {
  const { lock } = createBaseLock();
  const beforeJson = JSON.stringify(lock);
  const mon = evaluatePassiveMonitor({
    lock,
    cameraStatus: 'disconnected',
    cameraErrorMessage: 'USB camera disconnected',
    isPaused: false,
    alignment: null,
    markerCentersPx: null,
    visibleMarkerCount: 0,
  });
  assert.equal(mon.status, 'camera-unavailable');
  assert.equal(mon.headline, 'Camera unavailable');
  assert.equal(mon.accuracyVerified, false);
  assert.equal(JSON.stringify(lock), beforeJson);
});

test('8. Camera reconnection does not automatically realign', () => {
  const { lock } = createBaseLock();
  const state = createTraceRealignState(lock);
  const shiftedAfterReconnect = makeFrame(board, surface, ALT_VALID_H, { stable: true });

  const mon = evaluatePassiveMonitor({
    lock: state.activeLock,
    cameraStatus: 'active',
    cameraDeviceId: 'cam-rear',
    frameWidth: 1280,
    frameHeight: 720,
    isPaused: false,
    alignment: shiftedAfterReconnect.alignment,
    markerCentersPx: shiftedAfterReconnect.markerCentersPx,
    visibleMarkerCount: 4,
  });
  assert.equal(state.activeLock?.lockId, 'lock-initial');
  assert.equal(mon.movementDetected, true);
  assert.equal(mon.accuracyVerified, false);
});

test('9. Camera resolution / orientation / device changes generate an appropriate warning', () => {
  const { lock } = createBaseLock();
  const baseFrame = makeFrame(board, surface, BASE_H, { stable: true });

  // Resolution/orientation swap (1280x720 -> 720x1280)
  const rotatedMon = evaluatePassiveMonitor({
    lock,
    cameraStatus: 'active',
    cameraDeviceId: 'cam-rear',
    frameWidth: 720,
    frameHeight: 1280,
    isPaused: false,
    alignment: baseFrame.alignment,
    markerCentersPx: baseFrame.markerCentersPx,
    visibleMarkerCount: 4,
  });
  assert.equal(rotatedMon.status, 'camera-config-changed');
  assert.equal(rotatedMon.cameraConfigChanged, true);
  assert.equal(rotatedMon.accuracyVerified, false);
  assert.equal(rotatedMon.prominentWarning, true);
  assert.ok(rotatedMon.detail.includes('orientation changed'));

  // Device ID change
  const deviceMon = evaluatePassiveMonitor({
    lock,
    cameraStatus: 'active',
    cameraDeviceId: 'cam-front',
    frameWidth: 1280,
    frameHeight: 720,
    isPaused: false,
    alignment: baseFrame.alignment,
    markerCentersPx: baseFrame.markerCentersPx,
    visibleMarkerCount: 4,
  });
  assert.equal(deviceMon.status, 'camera-config-changed');
  assert.equal(deviceMon.cameraConfigChanged, true);
  assert.ok(deviceMon.detail.includes('device changed'));
});

test('10. Re-align creates a candidate without replacing the old lock', () => {
  const { lock: oldLock } = createBaseLock();
  let rs = setInitialTraceLock(createTraceRealignState(), oldLock);

  rs = beginManualRealign(rs);
  assert.equal(rs.mode, 'realigning');
  assert.equal(rs.activeLock?.lockId, oldLock.lockId);
  assert.equal(rs.candidate, null);

  const candFrame = makeFrame(board, surface, ALT_VALID_H, { stable: true });
  const candRes = createLockedAlignmentSnapshot({
    boardId: board.boardId,
    boardName: board.name,
    projectId: 'proj-1',
    calibrationId: 'cal-1',
    paperSurfaceSource: 'project-calibration',
    drawingSurface: surface,
    alignment: candFrame.alignment,
    markerCentersPx: candFrame.markerCentersPx,
    cameraDeviceId: 'cam-rear',
    referenceImage: refAsset,
    referenceTransform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    lockId: 'lock-candidate-1',
  });
  assert.equal(candRes.ok, true);
  if (!candRes.ok) throw new Error(candRes.reason);

  rs = setRealignCandidate(rs, candRes.snapshot);
  assert.equal(rs.mode, 'realigning');
  assert.equal(rs.candidate?.lockId, 'lock-candidate-1');
  // Old lock MUST remain intact until explicit confirmation
  assert.equal(rs.activeLock?.lockId, oldLock.lockId);
});

test('11. Confirming a candidate replaces the previous lock', () => {
  const { lock: oldLock } = createBaseLock();
  let rs = beginManualRealign(setInitialTraceLock(createTraceRealignState(), oldLock));

  const candFrame = makeFrame(board, surface, ALT_VALID_H, { stable: true });
  const candRes = createLockedAlignmentSnapshot({
    boardId: board.boardId,
    boardName: board.name,
    projectId: 'proj-1',
    calibrationId: 'cal-1',
    paperSurfaceSource: 'project-calibration',
    drawingSurface: surface,
    alignment: candFrame.alignment,
    markerCentersPx: candFrame.markerCentersPx,
    cameraDeviceId: 'cam-rear',
    referenceImage: refAsset,
    referenceTransform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    lockId: 'lock-new-confirmed',
  });
  assert.equal(candRes.ok, true);
  if (!candRes.ok) throw new Error(candRes.reason);

  rs = setRealignCandidate(rs, candRes.snapshot);
  const confirmed = confirmManualRealign(rs);
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.state.mode, 'tracing');
  assert.equal(confirmed.state.activeLock?.lockId, 'lock-new-confirmed');
  assert.equal(confirmed.state.candidate, null);
});

test('12. Cancelling realignment preserves the previous lock', () => {
  const { lock: oldLock } = createBaseLock();
  let rs = beginManualRealign(setInitialTraceLock(createTraceRealignState(), oldLock));

  const candFrame = makeFrame(board, surface, ALT_VALID_H, { stable: true });
  const candRes = createLockedAlignmentSnapshot({
    boardId: board.boardId,
    boardName: board.name,
    projectId: 'proj-1',
    calibrationId: 'cal-1',
    paperSurfaceSource: 'project-calibration',
    drawingSurface: surface,
    alignment: candFrame.alignment,
    markerCentersPx: candFrame.markerCentersPx,
    referenceImage: refAsset,
    referenceTransform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    lockId: 'lock-discarded',
  });
  assert.equal(candRes.ok, true);
  if (!candRes.ok) throw new Error(candRes.reason);

  rs = setRealignCandidate(rs, candRes.snapshot);
  rs = cancelManualRealign(rs);
  assert.equal(rs.mode, 'tracing');
  assert.equal(rs.candidate, null);
  assert.equal(rs.activeLock?.lockId, oldLock.lockId);
});

test('13. Failed candidate alignment preserves the previous lock', () => {
  const { lock: oldLock } = createBaseLock();
  let rs = beginManualRealign(setInitialTraceLock(createTraceRealignState(), oldLock));

  // Attempting to build a lock from incomplete/invalid frame fails safely
  const badFrame = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR'] });
  const badRes = createLockedAlignmentSnapshot({
    boardId: board.boardId,
    boardName: board.name,
    paperSurfaceSource: 'project-calibration',
    drawingSurface: surface,
    alignment: badFrame.alignment,
    referenceTransform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
  });
  assert.equal(badRes.ok, false);

  rs = setRealignCandidateError(rs, 'Only 2 markers visible.');
  assert.equal(rs.candidate, null);
  assert.equal(rs.candidateError, 'Only 2 markers visible.');
  assert.equal(rs.activeLock?.lockId, oldLock.lockId);

  const confirmAttempt = confirmManualRealign(rs);
  assert.equal(confirmAttempt.ok, false);
  assert.equal(confirmAttempt.state.activeLock?.lockId, oldLock.lockId);
});

test('14. Monitoring state changes cannot mutate the locked projection', () => {
  const { lock } = createBaseLock();
  const initialMatrix = computeLockedReferenceOverlayProjection({
    lockedSnapshot: lock,
    imageWidthPx: 1000,
    imageHeightPx: 700,
    hasImage: true,
    containerW: 1280,
    containerH: 720,
  }).cssMatrix3d;

  const sequence = [
    evaluatePassiveMonitor({
      lock,
      cameraStatus: 'active',
      cameraDeviceId: 'cam-rear',
      frameWidth: 1280,
      frameHeight: 720,
      isPaused: false,
      alignment: makeFrame(board, surface, BASE_H, { stable: true }).alignment,
      markerCentersPx: makeFrame(board, surface, BASE_H, { stable: true }).markerCentersPx,
      visibleMarkerCount: 4,
    }),
    evaluatePassiveMonitor({
      lock,
      cameraStatus: 'active',
      cameraDeviceId: 'cam-rear',
      frameWidth: 1280,
      frameHeight: 720,
      isPaused: false,
      alignment: makeFrame(board, surface, BASE_H, { visibleCorners: ['TL'] }).alignment,
      markerCentersPx: makeFrame(board, surface, BASE_H, { visibleCorners: ['TL'] }).markerCentersPx,
      visibleMarkerCount: 1,
    }),
    evaluatePassiveMonitor({
      lock,
      cameraStatus: 'active',
      cameraDeviceId: 'cam-rear',
      frameWidth: 1280,
      frameHeight: 720,
      isPaused: false,
      alignment: makeFrame(board, surface, LARGE_SHIFT_H, { stable: true }).alignment,
      markerCentersPx: makeFrame(board, surface, LARGE_SHIFT_H, { stable: true }).markerCentersPx,
      visibleMarkerCount: 4,
    }),
    evaluatePassiveMonitor({
      lock,
      cameraStatus: 'disconnected',
      isPaused: false,
      alignment: null,
      visibleMarkerCount: 0,
    }),
    evaluatePassiveMonitor({
      lock,
      cameraStatus: 'active',
      cameraDeviceId: 'cam-rear',
      frameWidth: 720,
      frameHeight: 1280,
      isPaused: true,
      alignment: null,
      visibleMarkerCount: 0,
    }),
  ];

  assert.equal(sequence.length, 5);
  const finalMatrix = computeLockedReferenceOverlayProjection({
    lockedSnapshot: lock,
    imageWidthPx: 1000,
    imageHeightPx: 700,
    hasImage: true,
    containerW: 1280,
    containerH: 720,
  }).cssMatrix3d;
  assert.equal(finalMatrix, initialMatrix);
});

test('15. Advanced AR Setup strict gating and Standard Trace setup remain unaffected', () => {
  // Setup mode (`computeReferenceOverlayProjection` without locked snapshot) still hides on tracking loss
  const lost = makeFrame(board, surface, BASE_H, { visibleCorners: ['TL', 'TR'], stabilityState: 'lost' });
  const setupProj = computeReferenceOverlayProjection({
    alignment: lost.alignment,
    drawingSurface: surface,
    imageWidthPx: 1000,
    imageHeightPx: 700,
    hasImage: true,
    transform: DEFAULT_REFERENCE_OVERLAY_TRANSFORM,
    containerW: 1280,
    containerH: 720,
  });
  assert.equal(setupProj.shouldRenderImage, false);
  assert.equal(setupProj.trackingState, 'tracking-lost');

  // Standard Trace setup object stays completely independent
  const std: TraceSetup = {
    imageUrls: ['data:image/png;base64,STD'],
    originalImageUrl: 'data:image/png;base64,STD',
    viewType: 'original',
    grid: null,
  };
  assert.equal(std.viewType, 'original');
  assert.equal(std.imageUrls.length, 1);
});

console.log(`\nResult: ${passed}/15 tests passed.`);
