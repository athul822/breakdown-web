/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automated tests for optional manual crosshair alignment in the
 * Physical Alignment Accuracy Test.
 *
 * Covers:
 *   1. Mouse dragging (grab, move, release retains adjusted point, confirm advances)
 *   2. Touch dragging (off-centre grab offset prevents jump, refines on second grab)
 *   3. Pointer capture & release (continues outside crosshair/canvas, ignores foreign pointerId)
 *   4. Contain-mode coordinate conversion (letterboxed & pillarboxed) and image clamping
 *   5. No double DPR scaling (DPR 1, 2, 3 produce identical native image coordinates)
 *   6. Original automatically calculated coordinates remain unchanged
 *   7. Exported JSON report includes manuallyAdjusted, inputMethod, original, adjusted, and deltas
 *   8. Normal tap validation without manual adjustment remains unchanged
 *   9. Confirm Alignment blocked on board movement or tracking loss
 */

import assert from 'node:assert/strict';
import {
  BoardDetectionResult,
  DEFAULT_CROSSHAIR_GRAB_RADIUS_CSS_PX,
  DrawingSurfaceGeometry,
  MarkerCornerId,
  Matrix3x3,
  Point2DPx,
  buildAlignmentValidationReport,
  computeBoardAlignment,
  computeHomography,
  computeVideoDisplayRect,
  confirmManualAlignment,
  createAlignmentValidationSession,
  createRegistrationBoard,
  handleCrosshairPointerDown,
  handleCrosshairPointerMove,
  mapBackingCanvasPointToImagePx,
  mapClientPointToClampedImagePx,
  mapImagePointToDisplay,
  recordValidationTap,
  syncValidationSessionWithTracking,
  transformPoint,
} from '../src/ar';

let passed = 0;

function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

function assertClose(actual: number, expected: number, tol: number, label: string): void {
  const diff = Math.abs(actual - expected);
  assert.ok(diff <= tol, `${label}: expected ${expected}, got ${actual} (diff ${diff} > ${tol})`);
}

function makeBoardAndAlignment(opts?: {
  frameW?: number;
  frameH?: number;
  isStable?: boolean;
  shiftPx?: number;
}) {
  const board = createRegistrationBoard(
    {
      boardId: 'BRD-MAN-1',
      name: 'Manual Align Board',
      dictionary: 'ARUCO_4X4_250',
      paperPresetId: 'A4',
      orientation: 'portrait',
      markerOuterSizeMm: 32,
      layoutMode: 'detachable-tabs',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    []
  );
  const surface: DrawingSurfaceGeometry = board.referenceSurfaceMm;
  const frameW = opts?.frameW ?? 1280;
  const frameH = opts?.frameH ?? 720;
  const shift = opts?.shiftPx ?? 0;

  const bw = board.boardBoundsMm.widthMm;
  const bh = board.boardBoundsMm.heightMm;
  const HRes = computeHomography(
    [
      { x: 0, y: 0 },
      { x: bw, y: 0 },
      { x: bw, y: bh },
      { x: 0, y: bh },
    ],
    [
      { x: 380 + shift, y: 80 },
      { x: 900 + shift, y: 90 },
      { x: 940 + shift, y: 650 },
      { x: 340 + shift, y: 640 },
    ]
  );
  assert.equal(HRes.ok, true);
  const H: Matrix3x3 = HRes.ok ? HRes.matrix : [1, 0, 0, 0, 1, 0, 0, 0, 1];

  const detectedMarkers = board.markers.map((m) => {
    const corners = m.cornersMm.map((c) => transformPoint(H, { x: c.xMm, y: c.yMm })!) as [
      Point2DPx,
      Point2DPx,
      Point2DPx,
      Point2DPx,
    ];
    const center = transformPoint(H, { x: m.centerMm.xMm, y: m.centerMm.yMm })!;
    return {
      corner: m.corner,
      label: m.label,
      id: m.id,
      expectedId: m.id,
      corners,
      center,
      rotationDeg: 0,
      rotationQuarterTurns: 0 as const,
      mirrored: false,
      hammingDistance: 0,
    };
  });

  const isStable = opts?.isStable ?? true;
  const detection: BoardDetectionResult = {
    boardId: board.boardId,
    dictionary: board.dictionary,
    frameStatus: 'four-detected',
    detectionStatus: isStable ? 'board-recognised' : 'four-detected',
    detectedMarkers,
    missingMarkers: [],
    unknownMarkers: [],
    orientation: {
      orientationStatus: 'normal',
      boardRotationDeg: 0,
      isMirrored: false,
      ambiguityReason: null,
    },
    stability: {
      stabilityState: isStable ? 'stable' : 'acquiring',
      isStable,
      consecutiveValidFrames: isStable ? 5 : 1,
      consecutiveInvalidFrames: 0,
      requiredConsecutiveFrames: 5,
      lockProgress: isStable ? 1 : 0.2,
      stabilityRatio: 1,
    },
    frameWidth: frameW,
    frameHeight: frameH,
    processingFrameWidth: frameW,
    processingFrameHeight: frameH,
    processingMs: 10,
    timestamp: Date.now(),
    lastDetectedAt: new Date().toISOString(),
    error: null,
    selectedPass: 'normal',
    passConflict: false,
  };

  const markerCentersPx: Record<MarkerCornerId, Point2DPx> = {
    TL: detectedMarkers[0].center,
    TR: detectedMarkers[1].center,
    BR: detectedMarkers[2].center,
    BL: detectedMarkers[3].center,
  };

  const alignment = computeBoardAlignment({
    board,
    drawingSurface: surface,
    paperSurfaceSource: 'project-calibration',
    detection,
    requireLiveFourMarkers: true,
  });

  return { board, surface, H, alignment, markerCentersPx, frameW, frameH };
}

test('1. Mouse drag grabs pink crosshair, moves smoothly, retains position on release, and confirms to next target', () => {
  const { board, surface, H, alignment, markerCentersPx, frameW, frameH } = makeBoardAndAlignment();
  let session = createAlignmentValidationSession(
    { boardId: board.boardId, drawingSurface: surface, paperSurfaceSource: 'project-calibration' },
    true
  );
  session = syncValidationSessionWithTracking(session, { alignment, markerCentersPx });
  const tl = session.targets[0];
  const predicted = transformPoint(H, { x: tl.boardMm.xMm, y: tl.boardMm.yMm })!;

  const containerRect = { left: 40, top: 60, width: 640, height: 480 };
  const displayRect = computeVideoDisplayRect(containerRect.width, containerRect.height, frameW, frameH, 'contain');
  const startCss = mapImagePointToDisplay(predicted, displayRect);

  const captured: number[] = [];
  const released: number[] = [];

  const down = handleCrosshairPointerDown({
    pointerId: 1,
    pointerType: 'mouse',
    clientX: containerRect.left + startCss.x,
    clientY: containerRect.top + startCss.y,
    containerRect,
    imageW: frameW,
    imageH: frameH,
    targetId: 'TL',
    predictedImagePx: predicted,
    setPointerCapture: (id) => captured.push(id),
  });
  assert.equal(down.grabbed, true);
  if (!down.grabbed) return;
  assert.deepEqual(captured, [1]);
  assert.equal(down.state.isDragging, true);
  assert.equal(down.state.pointerType, 'mouse');

  // Move mouse +10 CSS px right, -6 CSS px up (0.5 CSS px = 1 native image px at 640/1280 scale)
  const moved = handleCrosshairPointerMove({
    state: down.state,
    pointerId: 1,
    clientX: containerRect.left + startCss.x + 10,
    clientY: containerRect.top + startCss.y - 6,
    grabOffsetCssPx: down.grabOffsetCssPx,
    containerRect,
    imageW: frameW,
    imageH: frameH,
    isDragging: true,
  });
  assert.ok(moved);
  assert.equal(moved.isDragging, true);
  assertClose(moved.adjustedImagePx.x, predicted.x + 20, 1e-4, 'mouse drag +20px X');
  assertClose(moved.adjustedImagePx.y, predicted.y - 12, 1e-4, 'mouse drag -12px Y');
  // Original automatically calculated coordinate must remain unchanged!
  assertClose(moved.originalImagePx.x, predicted.x, 1e-6, 'original X preserved');
  assertClose(moved.originalImagePx.y, predicted.y, 1e-6, 'original Y preserved');

  // Release retains adjusted position and releases pointer capture
  const up = handleCrosshairPointerMove({
    state: moved,
    pointerId: 1,
    clientX: containerRect.left + startCss.x + 10,
    clientY: containerRect.top + startCss.y - 6,
    grabOffsetCssPx: down.grabOffsetCssPx,
    containerRect,
    imageW: frameW,
    imageH: frameH,
    isDragging: false,
    releasePointerCapture: (id) => released.push(id),
  });
  assert.ok(up);
  assert.deepEqual(released, [1]);
  assert.equal(up.isDragging, false);
  assert.equal(up.pointerId, null);
  assertClose(up.adjustedImagePx.x, predicted.x + 20, 1e-4, 'retained X');
  assertClose(up.adjustedImagePx.y, predicted.y - 12, 1e-4, 'retained Y');

  // Confirm records adjusted coordinate, keeps original, and advances to TC
  const confirmed = confirmManualAlignment(session, up, alignment, { markerCentersPx });
  assert.equal(confirmed.ok, true);
  if (!confirmed.ok) return;
  assert.equal(confirmed.session.activeTargetId, 'TC');
  assert.equal(confirmed.measurement.manuallyAdjusted, true);
  assert.equal(confirmed.measurement.inputMethod, 'manual-drag');
  assertClose(confirmed.measurement.originalCalculatedImagePx?.x ?? -1, predicted.x, 1e-4, 'stored orig X');
  assertClose(confirmed.measurement.manualAdjustedImagePx?.x ?? -1, predicted.x + 20, 1e-4, 'stored adj X');
  assertClose(confirmed.measurement.manualAdjustmentDeltaPx?.dx ?? -1, 20, 1e-4, 'delta px X');
  assertClose(confirmed.measurement.manualAdjustmentDeltaPx?.dy ?? -1, -12, 1e-4, 'delta px Y');
  assert.ok((confirmed.measurement.manualAdjustmentDeltaMm?.distanceMm ?? 0) > 0);
});

test('2 & 3. Touch drag preserves off-centre grab offset, refines on second grab, captures & ignores foreign pointerId', () => {
  const { H, frameW, frameH } = makeBoardAndAlignment();
  const containerRect = { left: 0, top: 0, width: 640, height: 360 };
  const displayRect = computeVideoDisplayRect(containerRect.width, containerRect.height, frameW, frameH, 'contain');
  const predicted = transformPoint(H, { x: 100, y: 120 })!;
  const startCss = mapImagePointToDisplay(predicted, displayRect);

  // Grab 15 CSS px away from centre (inside 32 px grab radius) with touch
  const grab = handleCrosshairPointerDown({
    pointerId: 42,
    pointerType: 'touch',
    clientX: startCss.x + 15,
    clientY: startCss.y - 10,
    containerRect,
    imageW: frameW,
    imageH: frameH,
    targetId: 'C',
    predictedImagePx: predicted,
  });
  assert.equal(grab.grabbed, true);
  if (!grab.grabbed) return;
  assert.equal(grab.state.pointerType, 'touch');

  // Foreign pointerId must be ignored
  const ignored = handleCrosshairPointerMove({
    state: grab.state,
    pointerId: 99,
    clientX: startCss.x + 100,
    clientY: startCss.y + 100,
    grabOffsetCssPx: grab.grabOffsetCssPx,
    containerRect,
    imageW: frameW,
    imageH: frameH,
  });
  assert.equal(ignored, null);

  // Move finger by (+5, +4) CSS px — crosshair must move by exact (+10, +8) native px (no jump!)
  const moved1 = handleCrosshairPointerMove({
    state: grab.state,
    pointerId: 42,
    clientX: startCss.x + 15 + 5,
    clientY: startCss.y - 10 + 4,
    grabOffsetCssPx: grab.grabOffsetCssPx,
    containerRect,
    imageW: frameW,
    imageH: frameH,
    isDragging: false,
  })!;
  assertClose(moved1.adjustedImagePx.x, predicted.x + 10, 1e-4, 'touch no-jump X');
  assertClose(moved1.adjustedImagePx.y, predicted.y + 8, 1e-4, 'touch no-jump Y');

  // Second grab to refine preserves ORIGINAL predicted position
  const adjCss = mapImagePointToDisplay(moved1.adjustedImagePx, displayRect);
  const regrab = handleCrosshairPointerDown({
    pointerId: 43,
    pointerType: 'touch',
    clientX: adjCss.x,
    clientY: adjCss.y,
    containerRect,
    imageW: frameW,
    imageH: frameH,
    targetId: 'C',
    predictedImagePx: predicted,
    existingManualState: moved1,
  });
  assert.equal(regrab.grabbed, true);
  if (!regrab.grabbed) return;
  const moved2 = handleCrosshairPointerMove({
    state: regrab.state,
    pointerId: 43,
    clientX: adjCss.x + 2,
    clientY: adjCss.y,
    grabOffsetCssPx: regrab.grabOffsetCssPx,
    containerRect,
    imageW: frameW,
    imageH: frameH,
    isDragging: false,
  })!;
  assertClose(moved2.originalImagePx.x, predicted.x, 1e-6, 'second grab keeps original X');
  assertClose(moved2.adjustedImagePx.x, predicted.x + 14, 1e-4, 'refined total delta +14px');

  // Press outside grab radius must NOT grab crosshair (falls through to normal tap)
  const miss = handleCrosshairPointerDown({
    pointerId: 44,
    pointerType: 'mouse',
    clientX: adjCss.x + DEFAULT_CROSSHAIR_GRAB_RADIUS_CSS_PX + 10,
    clientY: adjCss.y,
    containerRect,
    imageW: frameW,
    imageH: frameH,
    targetId: 'C',
    predictedImagePx: predicted,
    existingManualState: moved2,
  });
  assert.equal(miss.grabbed, false);
});

test('4. Contain-mode drag clamps cleanly inside both letterboxed and pillarboxed video frames', () => {
  // Letterboxed: wide 1280×720 inside square 400×400 container
  const sq = { left: 20, top: 30, width: 400, height: 400 };
  const clampedTopLeft = mapClientPointToClampedImagePx(-50, -50, sq, 1280, 720, 'contain');
  assert.equal(clampedTopLeft.ok, true);
  if (clampedTopLeft.ok) {
    assert.equal(clampedTopLeft.wasClamped, true);
    assertClose(clampedTopLeft.imagePx.x, 0, 1e-6, 'letterbox clamp X=0');
    assertClose(clampedTopLeft.imagePx.y, 0, 1e-6, 'letterbox clamp Y=0');
  }
  const clampedBotRight = mapClientPointToClampedImagePx(999, 999, sq, 1280, 720, 'contain');
  assert.equal(clampedBotRight.ok, true);
  if (clampedBotRight.ok) {
    assert.equal(clampedBotRight.wasClamped, true);
    assertClose(clampedBotRight.imagePx.x, 1280, 1e-6, 'letterbox clamp X=W');
    assertClose(clampedBotRight.imagePx.y, 720, 1e-6, 'letterbox clamp Y=H');
  }

  // Pillarboxed: portrait 720×1280 inside wide 600×400 container
  const wide = { left: 0, top: 0, width: 600, height: 400 };
  const pLeftBar = mapClientPointToClampedImagePx(10, 200, wide, 720, 1280, 'contain');
  assert.equal(pLeftBar.ok, true);
  if (pLeftBar.ok) {
    assert.equal(pLeftBar.wasClamped, true);
    assertClose(pLeftBar.imagePx.x, 0, 1e-6, 'pillarbox clamp X=0');
    assertClose(pLeftBar.imagePx.y, 640, 1e-4, 'pillarbox midpoint Y');
  }
});

test('5. No double DPR scaling: DPR 1, 2, and 3 produce identical native camera-image coordinates', () => {
  const containerRect = { left: 10, top: 20, width: 500, height: 500 };
  const imageW = 720;
  const imageH = 1280;
  const clientX = 285;
  const clientY = 310;

  // CSS-based drag mapping never uses DPR at all
  const cssMapped = mapClientPointToClampedImagePx(clientX, clientY, containerRect, imageW, imageH, 'contain');
  assert.equal(cssMapped.ok, true);
  if (!cssMapped.ok) return;

  for (const dpr of [1, 2, 3]) {
    const localX = clientX - containerRect.left;
    const localY = clientY - containerRect.top;
    const viaBacking = mapBackingCanvasPointToImagePx(
      localX * dpr,
      localY * dpr,
      dpr,
      containerRect.width,
      containerRect.height,
      imageW,
      imageH,
      'contain'
    );
    assert.equal(viaBacking.ok, true);
    if (viaBacking.ok) {
      assertClose(viaBacking.imagePx.x, cssMapped.imagePx.x, 1e-6, `DPR=${dpr} X matches CSS`);
      assertClose(viaBacking.imagePx.y, cssMapped.imagePx.y, 1e-6, `DPR=${dpr} Y matches CSS`);
    }
  }
});

test('6, 7 & 8. Report exports manual vs normal tap targets accurately without overwriting originals', () => {
  const { board, surface, H, alignment, markerCentersPx, frameW, frameH } = makeBoardAndAlignment();
  let session = createAlignmentValidationSession(
    { boardId: board.boardId, drawingSurface: surface, paperSurfaceSource: 'project-calibration' },
    true
  );
  session = syncValidationSessionWithTracking(session, { alignment, markerCentersPx });

  // Target 0 (TL): manually dragged +12 px X, -4 px Y
  const tl = session.targets[0];
  const tlPred = transformPoint(H, { x: tl.boardMm.xMm, y: tl.boardMm.yMm })!;
  const containerRect = { left: 0, top: 0, width: 640, height: 360 };
  const displayRect = computeVideoDisplayRect(containerRect.width, containerRect.height, frameW, frameH, 'contain');
  const tlCss = mapImagePointToDisplay(tlPred, displayRect);
  const g = handleCrosshairPointerDown({
    pointerId: 1,
    pointerType: 'mouse',
    clientX: tlCss.x,
    clientY: tlCss.y,
    containerRect,
    imageW: frameW,
    imageH: frameH,
    targetId: 'TL',
    predictedImagePx: tlPred,
  });
  assert.equal(g.grabbed, true);
  if (!g.grabbed) return;
  const released = handleCrosshairPointerMove({
    state: g.state,
    pointerId: 1,
    clientX: tlCss.x + 6,
    clientY: tlCss.y - 2,
    grabOffsetCssPx: g.grabOffsetCssPx,
    containerRect,
    imageW: frameW,
    imageH: frameH,
    isDragging: false,
  })!;
  const rManual = confirmManualAlignment(session, released, alignment, { markerCentersPx });
  assert.equal(rManual.ok, true);
  session = rManual.session;

  // Target 1 (TC): normal direct tap without manual adjustment
  const tc = session.targets[1];
  const tcPred = transformPoint(H, { x: tc.boardMm.xMm, y: tc.boardMm.yMm })!;
  const rTap = recordValidationTap(session, 'TC', { x: tcPred.x + 2, y: tcPred.y + 1 }, alignment, {
    markerCentersPx,
  });
  assert.equal(rTap.ok, true);
  session = rTap.session;

  const report = buildAlignmentValidationReport(session, '2026-01-01T12:00:00.000Z');
  const repTL = report.targets.find((t) => t.targetId === 'TL')!;
  const repTC = report.targets.find((t) => t.targetId === 'TC')!;

  assert.equal(repTL.manuallyAdjusted, true);
  assert.equal(repTL.inputMethod, 'manual-drag');
  assertClose(repTL.originalCalculatedImagePx?.x ?? -1, tlPred.x, 1e-4, 'report TL orig X');
  assertClose(repTL.manualAdjustedImagePx?.x ?? -1, tlPred.x + 12, 1e-4, 'report TL adj X');
  assertClose(repTL.observedImagePx?.x ?? -1, tlPred.x + 12, 1e-4, 'report TL obs X');
  assertClose(repTL.manualAdjustmentDeltaPx?.dx ?? -1, 12, 1e-4, 'report TL delta px X');
  assertClose(repTL.manualAdjustmentDeltaPx?.dy ?? -1, -4, 1e-4, 'report TL delta px Y');
  assert.ok((repTL.manualAdjustmentDeltaMm?.distanceMm ?? 0) > 0);

  assert.equal(repTC.manuallyAdjusted, false);
  assert.equal(repTC.inputMethod, 'tap');
  assertClose(repTC.originalCalculatedImagePx?.x ?? -1, tcPred.x, 1e-4, 'report TC orig X');
  assert.equal(repTC.manualAdjustedImagePx, null);
  assert.equal(repTC.manualAdjustmentDeltaPx, null);
  assert.equal(repTC.manualAdjustmentDeltaMm, null);
});

test('9. Manual confirmation respects board movement invalidation and tracking-lost pause', () => {
  const { board, surface, H, alignment, markerCentersPx } = makeBoardAndAlignment();
  let session = createAlignmentValidationSession(
    { boardId: board.boardId, drawingSurface: surface, paperSurfaceSource: 'project-calibration' },
    true
  );
  session = syncValidationSessionWithTracking(session, { alignment, markerCentersPx });
  const tl = session.targets[0];
  const tlPred = transformPoint(H, { x: tl.boardMm.xMm, y: tl.boardMm.yMm })!;

  const g = handleCrosshairPointerDown({
    pointerId: 7,
    pointerType: 'mouse',
    clientX: 200,
    clientY: 200,
    containerRect: { left: 0, top: 0, width: 1280, height: 720 },
    imageW: 1280,
    imageH: 720,
    targetId: 'TL',
    predictedImagePx: { x: 200, y: 200 },
  });
  assert.equal(g.grabbed, true);
  if (!g.grabbed) return;

  // Tracking lost blocks confirmation
  const unstable = makeBoardAndAlignment({ isStable: false });
  const lostRes = confirmManualAlignment(session, g.state, unstable.alignment, {
    markerCentersPx: unstable.markerCentersPx,
  });
  assert.equal(lostRes.ok, false);
  if (!lostRes.ok) assert.equal(lostRes.errorCode, 'TRACKING_NOT_STABLE');

  // Board shift invalidates session
  const shifted = makeBoardAndAlignment({ shiftPx: 30 });
  const movedRes = confirmManualAlignment(session, g.state, shifted.alignment, {
    markerCentersPx: shifted.markerCentersPx,
  });
  assert.equal(movedRes.ok, false);
  if (!movedRes.ok) assert.equal(movedRes.errorCode, 'BOARD_MOVED');
  assert.equal(movedRes.session.status, 'invalidated-board-moved');
  assert.equal(Object.keys(movedRes.session.measurements).length, 0);
  void tlPred;
});

console.log(`\nTotal manual alignment tests passed: ${passed}`);
