/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automated tests for Stage 2B.1.1 — Physical Alignment Accuracy Validation.
 *
 * Covers all 14 required verification scenarios plus calibration sheet PDF
 * sizing and printer-limitation reporting:
 *   1. Nine target positions on different paper dimensions (A6, A5, A4, Letter, A3, Custom)
 *   2. Correct target coordinate calculation (paper mm and board mm offset)
 *   3. Forward transformation of known targets into native camera pixels
 *   4. Inverse transformation of observed taps back into physical mm
 *   5. Pixel-to-display and display-to-pixel conversion (including DPR backing space)
 *   6. Letterboxed / pillarboxed object-contain video coordinate mapping & rejection of bars
 *   7. Perspective-dependent millimetre error calculation (proves NO constant px/mm ratio)
 *   8. Invalid homography handling
 *   9. Non-finite taps (NaN, Infinity, -Infinity)
 *  10. Missing / partial target measurements (zero and partial stats without NaN)
 *  11. Individual target retakes (rejects accidental overwrite, increments retakeCount)
 *  12. Tracking loss pause and board-movement invalidation during an active test
 *  13. Board rotation (0°, 90°, 180°, 270°) and mirroring
 *  14. Exported JSON measurement consistency (separated metrics, no camera images)
 *  15. Calibration sheet PDF exact physical dimensions (A6, A4, A3 landscape, Custom)
 *
 * NOTE: Automated tests use synthetic geometry with known exact ground truth.
 * They do NOT substitute for physical printed-sheet overhead camera testing.
 */

import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  AlignmentValidationSession,
  BoardAlignmentDiagnostics,
  BoardDetectionResult,
  DEFAULT_BOARD_MOVEMENT_THRESHOLD_MM,
  DEFAULT_EMERGENCY_MOVEMENT_THRESHOLD_PX,
  DrawingSurfaceGeometry,
  MarkerCornerId,
  Matrix3x3,
  Point2DPx,
  buildAlignmentValidationReport,
  captureBoardPoseBaseline,
  computeBoardAlignment,
  computeHomography,
  computeValidationStats,
  computeVideoDisplayRect,
  createAlignmentValidationSession,
  createRegistrationBoard,
  detectBoardMovement,
  evaluateValidationTarget,
  generateCalibrationSheetPdfDocument,
  generateValidationTargets,
  mapBackingCanvasPointToImagePx,
  mapClientPointToImagePx,
  mapImagePointToDisplay,
  recordValidationTap,
  selectValidationTarget,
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
  assert.ok(
    diff <= tol,
    `${label}: expected ${expected}, got ${actual} (diff ${diff} > ${tol})`
  );
}

function makeBoard(
  presetId: 'A6' | 'A5' | 'A4' | 'LETTER' | 'A3' = 'A4',
  orientation: 'portrait' | 'landscape' = 'portrait'
) {
  return createRegistrationBoard(
    {
      boardId: `BRD-VAL-${presetId}`,
      name: `Validation ${presetId}`,
      dictionary: 'ARUCO_4X4_250',
      paperPresetId: presetId,
      orientation,
      markerOuterSizeMm: presetId === 'A6' ? 28 : 32,
      layoutMode: presetId === 'A6' && orientation === 'portrait' ? 'integrated-frame' : 'detachable-tabs',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    []
  );
}

function makeDetectionFromHomography(
  board: ReturnType<typeof makeBoard>,
  boardToImage: Matrix3x3,
  frameWidth: number,
  frameHeight: number,
  opts?: { mirrored?: boolean; isStable?: boolean; frameStatus?: BoardDetectionResult['frameStatus'] }
): { detection: BoardDetectionResult; markerCentersPx: Record<MarkerCornerId, Point2DPx> } {
  const mirrored = opts?.mirrored ?? false;
  const mirrorMap = [1, 0, 3, 2] as const;

  const detectedMarkers = board.markers.map((m) => {
    const rawCorners = m.cornersMm.map((c) => {
      const p = transformPoint(boardToImage, { x: c.xMm, y: c.yMm });
      assert.ok(p, 'marker corner must project validly');
      return p;
    });
    const imageCorners = mirrored
      ? [
          rawCorners[mirrorMap[0]],
          rawCorners[mirrorMap[1]],
          rawCorners[mirrorMap[2]],
          rawCorners[mirrorMap[3]],
        ]
      : rawCorners;
    const center = transformPoint(boardToImage, { x: m.centerMm.xMm, y: m.centerMm.yMm })!;
    const topEdge = {
      x: imageCorners[1].x - imageCorners[0].x,
      y: imageCorners[1].y - imageCorners[0].y,
    };
    const rotationDeg = ((Math.atan2(topEdge.y, topEdge.x) * 180) / Math.PI + 360) % 360;
    return {
      corner: m.corner,
      label: m.label,
      id: m.id,
      expectedId: m.id,
      corners: imageCorners as [Point2DPx, Point2DPx, Point2DPx, Point2DPx],
      center,
      rotationDeg,
      rotationQuarterTurns: Math.round(rotationDeg / 90) % 4 as 0 | 1 | 2 | 3,
      mirrored,
      hammingDistance: 0,
    };
  });

  const tlC = detectedMarkers[0].center;
  const trC = detectedMarkers[1].center;
  const boardAngle = ((Math.atan2(trC.y - tlC.y, trC.x - tlC.x) * 180) / Math.PI + 360) % 360;

  const markerCentersPx = {
    TL: detectedMarkers[0].center,
    TR: detectedMarkers[1].center,
    BR: detectedMarkers[2].center,
    BL: detectedMarkers[3].center,
  };

  const isStable = opts?.isStable ?? true;
  const frameStatus = opts?.frameStatus ?? 'four-detected';

  const detection: BoardDetectionResult = {
    boardId: board.boardId,
    dictionary: board.dictionary,
    frameStatus,
    detectionStatus:
      frameStatus === 'four-detected'
        ? isStable
          ? 'board-recognised'
          : 'four-detected'
        : 'three-of-four',
    detectedMarkers: frameStatus === 'four-detected' ? detectedMarkers : detectedMarkers.slice(0, 3),
    missingMarkers: frameStatus === 'four-detected' ? [] : [board.markers[3]],
    unknownMarkers: [],
    orientation: {
      orientationStatus: mirrored ? 'mirrored' : 'normal',
      boardRotationDeg: boardAngle,
      isMirrored: mirrored,
      ambiguityReason: null,
    },
    stability: {
      stabilityState: isStable
        ? frameStatus === 'four-detected'
          ? 'stable'
          : 'holding'
        : 'acquiring',
      isStable,
      consecutiveValidFrames: isStable ? 5 : 2,
      consecutiveInvalidFrames: frameStatus === 'four-detected' ? 0 : 1,
      requiredConsecutiveFrames: 5,
      lockProgress: isStable ? 1 : 0.4,
      stabilityRatio: 1,
    },
    frameWidth,
    frameHeight,
    processingFrameWidth: frameWidth,
    processingFrameHeight: frameHeight,
    processingMs: 12,
    timestamp: Date.now(),
    lastDetectedAt: new Date().toISOString(),
    error: null,
    selectedPass: mirrored ? 'mirrored' : 'normal',
    passConflict: false,
  };

  return { detection, markerCentersPx };
}

function buildPerspectiveHomography(
  board: ReturnType<typeof makeBoard>,
  dstQuad: [Point2DPx, Point2DPx, Point2DPx, Point2DPx]
): Matrix3x3 {
  const bw = board.boardBoundsMm.widthMm;
  const bh = board.boardBoundsMm.heightMm;
  const srcQuad = [
    { x: 0, y: 0 },
    { x: bw, y: 0 },
    { x: bw, y: bh },
    { x: 0, y: bh },
  ];
  const res = computeHomography(srcQuad, dstQuad);
  assert.equal(res.ok, true, 'synthetic perspective homography must succeed');
  if (!res.ok) throw new Error(res.message);
  return res.matrix;
}

function getAlignment(
  board: ReturnType<typeof makeBoard>,
  drawingSurface: DrawingSurfaceGeometry,
  H: Matrix3x3,
  opts?: { frameW?: number; frameH?: number; mirrored?: boolean; isStable?: boolean; frameStatus?: BoardDetectionResult['frameStatus'] }
) {
  const frameW = opts?.frameW ?? 1920;
  const frameH = opts?.frameH ?? 1080;
  const { detection, markerCentersPx } = makeDetectionFromHomography(board, H, frameW, frameH, {
    mirrored: opts?.mirrored,
    isStable: opts?.isStable,
    frameStatus: opts?.frameStatus,
  });
  const alignment = computeBoardAlignment({
    board,
    drawingSurface,
    paperSurfaceSource: 'project-calibration',
    detection,
    requireLiveFourMarkers: true,
  });
  return { alignment, detection, markerCentersPx };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('1 & 2. Generates exact 9 target positions across A6, A5, A4, Letter, A3, and Custom surfaces', () => {
  const surfaces: DrawingSurfaceGeometry[] = [
    { name: 'A6', presetId: 'A6', widthMm: 105, heightMm: 148, positionMm: { xMm: 42, yMm: 42 } },
    { name: 'A5', presetId: 'A5', widthMm: 148, heightMm: 210, positionMm: { xMm: 46, yMm: 46 } },
    { name: 'A4', presetId: 'A4', widthMm: 210, heightMm: 297, positionMm: { xMm: 50, yMm: 48 } },
    { name: 'Letter', presetId: 'LETTER', widthMm: 215.9, heightMm: 279.4, positionMm: { xMm: 40, yMm: 40 } },
    { name: 'A3', presetId: 'A3', widthMm: 420, heightMm: 297, positionMm: { xMm: 66, yMm: 66 } },
    { name: 'Custom', presetId: 'CUSTOM', widthMm: 300, heightMm: 200, positionMm: { xMm: 55, yMm: 35 } },
  ];

  for (const s of surfaces) {
    const targets = generateValidationTargets(s);
    assert.equal(targets.length, 9);
    assert.deepEqual(
      targets.map((t) => t.id),
      ['TL', 'TC', 'TR', 'ML', 'C', 'MR', 'BL', 'BC', 'BR']
    );
    // Top-left (10%, 10%)
    assertClose(targets[0].paperMm.xMm, s.widthMm * 0.1, 0.02, `${s.name} TL paper X`);
    assertClose(targets[0].paperMm.yMm, s.heightMm * 0.1, 0.02, `${s.name} TL paper Y`);
    assertClose(targets[0].boardMm.xMm, s.positionMm.xMm + s.widthMm * 0.1, 0.02, `${s.name} TL board X`);
    assertClose(targets[0].boardMm.yMm, s.positionMm.yMm + s.heightMm * 0.1, 0.02, `${s.name} TL board Y`);
    // Centre (50%, 50%)
    assertClose(targets[4].paperMm.xMm, s.widthMm * 0.5, 0.02, `${s.name} C paper X`);
    assertClose(targets[4].paperMm.yMm, s.heightMm * 0.5, 0.02, `${s.name} C paper Y`);
    // Bottom-right (90%, 90%)
    assertClose(targets[8].paperMm.xMm, s.widthMm * 0.9, 0.02, `${s.name} BR paper X`);
    assertClose(targets[8].paperMm.yMm, s.heightMm * 0.9, 0.02, `${s.name} BR paper Y`);
  }

  // Invalid surface rejected
  assert.throws(() =>
    generateValidationTargets({
      name: 'Bad',
      presetId: 'CUSTOM',
      widthMm: 0,
      heightMm: 200,
      positionMm: { xMm: 10, yMm: 10 },
    })
  );
});

test('3 & 4. Forward target prediction and inverse recovery give exact zero and exact known mm errors', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  const H = buildPerspectiveHomography(board, [
    { x: 460, y: 120 },
    { x: 1460, y: 160 },
    { x: 1620, y: 980 },
    { x: 300, y: 940 },
  ]);
  const { alignment } = getAlignment(board, surface, H);
  assert.equal(alignment.valid, true);

  const targets = generateValidationTargets(surface);
  const centerTarget = targets.find((t) => t.id === 'C')!;

  // Case A: Exact predicted tap -> 0 mm and 0 px error
  const predictedPx = transformPoint(H, {
    x: centerTarget.boardMm.xMm,
    y: centerTarget.boardMm.yMm,
  })!;
  const exactRes = evaluateValidationTarget(centerTarget, surface, predictedPx, alignment);
  assert.equal(exactRes.ok, true);
  if (exactRes.ok) {
    assertClose(exactRes.measurement.errorMm, 0, 1e-4, 'exact errorMm');
    assertClose(exactRes.measurement.errorPx, 0, 1e-4, 'exact errorPx');
  }

  // Case B: Physical offset (+3.0 mm X, -4.0 mm Y) -> exact 5.0 mm Euclidean error
  const shiftedBoardPt = {
    x: centerTarget.boardMm.xMm + 3.0,
    y: centerTarget.boardMm.yMm - 4.0,
  };
  const shiftedTapPx = transformPoint(H, shiftedBoardPt)!;
  const offsetRes = evaluateValidationTarget(centerTarget, surface, shiftedTapPx, alignment);
  assert.equal(offsetRes.ok, true);
  if (offsetRes.ok) {
    assertClose(offsetRes.measurement.dxMm, 3.0, 1e-3, 'dxMm');
    assertClose(offsetRes.measurement.dyMm, -4.0, 1e-3, 'dyMm');
    assertClose(offsetRes.measurement.errorMm, 5.0, 1e-3, 'errorMm');
    assert.ok(offsetRes.measurement.errorPx > 0);
  }
});

test('5 & 6. Maps CSS/client and DPR-scaled coordinates through letterboxed/pillarboxed object-contain video', () => {
  // Wide 1920×1080 video inside square 600×600 container => letterbox bars top & bottom
  const containerRect = { left: 100, top: 50, width: 600, height: 600 };
  const displayRect = computeVideoDisplayRect(600, 600, 1920, 1080, 'contain');
  const targetImagePx = { x: 1440, y: 270 };
  const displayPt = mapImagePointToDisplay(targetImagePx, displayRect);

  const mapped = mapClientPointToImagePx(
    containerRect.left + displayPt.x,
    containerRect.top + displayPt.y,
    containerRect,
    1920,
    1080,
    'contain'
  );
  assert.equal(mapped.ok, true);
  if (mapped.ok) {
    assertClose(mapped.imagePx.x, targetImagePx.x, 1e-4, 'letterbox roundtrip X');
    assertClose(mapped.imagePx.y, targetImagePx.y, 1e-4, 'letterbox roundtrip Y');
  }

  // Tap in top black letterbox bar must be rejected
  const topBarTap = mapClientPointToImagePx(
    containerRect.left + 300,
    containerRect.top + 10,
    containerRect,
    1920,
    1080,
    'contain'
  );
  assert.equal(topBarTap.ok, false);
  if (!topBarTap.ok) {
    assert.equal(topBarTap.errorCode, 'OUTSIDE_VIDEO_FRAME');
  }

  // DPR=2 backing canvas coordinate roundtrip
  const dprMapped = mapBackingCanvasPointToImagePx(
    displayPt.x * 2,
    displayPt.y * 2,
    2,
    600,
    600,
    1920,
    1080,
    'contain'
  );
  assert.equal(dprMapped.ok, true);
  if (dprMapped.ok) {
    assertClose(dprMapped.imagePx.x, targetImagePx.x, 1e-4, 'DPR=2 X');
    assertClose(dprMapped.imagePx.y, targetImagePx.y, 1e-4, 'DPR=2 Y');
  }
});

test('7. Perspective-dependent mm error differs from constant px/mm ratio under strong tilt', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  // Strong tilt: top edge much shorter (farther from camera) than bottom edge (closer)
  const H = buildPerspectiveHomography(board, [
    { x: 700, y: 120 },
    { x: 1220, y: 120 },
    { x: 1680, y: 980 },
    { x: 240, y: 980 },
  ]);
  const { alignment } = getAlignment(board, surface, H);
  assert.equal(alignment.valid, true);

  const targets = generateValidationTargets(surface);
  const topCenter = targets.find((t) => t.id === 'TC')!;
  const bottomCenter = targets.find((t) => t.id === 'BC')!;

  // Apply the SAME 10-pixel horizontal tap error at the far top edge vs near bottom edge
  const tcPred = transformPoint(H, { x: topCenter.boardMm.xMm, y: topCenter.boardMm.yMm })!;
  const bcPred = transformPoint(H, { x: bottomCenter.boardMm.xMm, y: bottomCenter.boardMm.yMm })!;

  const tcErr = evaluateValidationTarget(topCenter, surface, { x: tcPred.x + 10, y: tcPred.y }, alignment);
  const bcErr = evaluateValidationTarget(bottomCenter, surface, { x: bcPred.x + 10, y: bcPred.y }, alignment);

  assert.equal(tcErr.ok, true);
  assert.equal(bcErr.ok, true);
  if (tcErr.ok && bcErr.ok) {
    assertClose(tcErr.measurement.errorPx, 10, 1e-4, 'TC 10px');
    assertClose(bcErr.measurement.errorPx, 10, 1e-4, 'BC 10px');
    // Same 10 px represents MUCH larger physical mm error at the distant top edge than the close bottom edge!
    assert.ok(
      tcErr.measurement.errorMm > bcErr.measurement.errorMm * 1.5,
      `Expected perspective scaling: TC ${tcErr.measurement.errorMm.toFixed(2)} mm > 1.5x BC ${bcErr.measurement.errorMm.toFixed(2)} mm`
    );
  }
});

test('8 & 9. Rejects invalid homographies and non-finite tap coordinates safely', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  const targets = generateValidationTargets(surface);
  const H = buildPerspectiveHomography(board, [
    { x: 400, y: 120 },
    { x: 1400, y: 120 },
    { x: 1450, y: 950 },
    { x: 350, y: 950 },
  ]);
  const { alignment, markerCentersPx } = getAlignment(board, surface, H);

  const invalidAlignment: BoardAlignmentDiagnostics = {
    ...alignment,
    valid: false,
    isStableLock: false,
    status: 'homography-invalid',
    boardToImage: null,
    imageToBoard: null,
  };

  const rInvalid = evaluateValidationTarget(targets[0], surface, { x: 500, y: 300 }, invalidAlignment);
  assert.equal(rInvalid.ok, false);
  if (!rInvalid.ok) assert.equal(rInvalid.errorCode, 'HOMOGRAPHY_INVALID');

  for (const badPt of [
    { x: NaN, y: 100 },
    { x: 100, y: Infinity },
    { x: -Infinity, y: 100 },
  ]) {
    const rBad = evaluateValidationTarget(targets[0], surface, badPt, alignment);
    assert.equal(rBad.ok, false);
    if (!rBad.ok) assert.equal(rBad.errorCode, 'NON_FINITE_TAP');
  }

  assert.equal(
    mapClientPointToImagePx(NaN, 100, { left: 0, top: 0, width: 500, height: 500 }, 1920, 1080).ok,
    false
  );

  // Recording with non-finite tap leaves session unmodified
  const session = createAlignmentValidationSession(
    { boardId: board.boardId, drawingSurface: surface, paperSurfaceSource: 'project-calibration' },
    true
  );
  const tapBad = recordValidationTap(session, 'TL', { x: NaN, y: 200 }, alignment, {
    markerCentersPx,
  });
  assert.equal(tapBad.ok, false);
  assert.equal(Object.keys(tapBad.session.measurements).length, 0);
});

test('10 & 11. Handles missing/partial stats without NaN and enforces explicit individual retakes', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  const H = buildPerspectiveHomography(board, [
    { x: 400, y: 100 },
    { x: 1400, y: 100 },
    { x: 1400, y: 980 },
    { x: 400, y: 980 },
  ]);
  const { alignment, markerCentersPx } = getAlignment(board, surface, H);

  let session: AlignmentValidationSession = createAlignmentValidationSession(
    { boardId: board.boardId, drawingSurface: surface, paperSurfaceSource: 'project-calibration' },
    true
  );

  // Empty stats have null (never NaN)
  const emptyStats = computeValidationStats(session.measurements);
  assert.equal(emptyStats.completedCount, 0);
  assert.equal(emptyStats.isComplete, false);
  assert.equal(emptyStats.meanErrorMm, null);
  assert.equal(emptyStats.rmsErrorMm, null);

  // Record TL with 2mm error
  const tl = session.targets[0];
  const tlTap1 = transformPoint(H, { x: tl.boardMm.xMm + 2, y: tl.boardMm.yMm })!;
  const res1 = recordValidationTap(session, 'TL', tlTap1, alignment, { markerCentersPx });
  assert.equal(res1.ok, true);
  session = res1.session;
  assert.equal(session.activeTargetId, 'TC');

  // Accidental duplicate tap without allowRetake must be rejected
  const dupRes = recordValidationTap(session, 'TL', tlTap1, alignment, {
    allowRetake: false,
    markerCentersPx,
  });
  assert.equal(dupRes.ok, false);
  if (!dupRes.ok) assert.equal(dupRes.errorCode, 'TARGET_ALREADY_RECORDED');

  // Explicit retake replaces TL and increments retakeCount
  session = selectValidationTarget(session, 'TL', false);
  const tlTap2 = transformPoint(H, { x: tl.boardMm.xMm + 0.5, y: tl.boardMm.yMm })!;
  const retakeRes = recordValidationTap(session, 'TL', tlTap2, alignment, {
    allowRetake: true,
    markerCentersPx,
  });
  assert.equal(retakeRes.ok, true);
  session = retakeRes.session;
  assert.equal(session.measurements.TL?.retakeCount, 1);
  assertClose(session.measurements.TL?.errorMm ?? -1, 0.5, 1e-3, 'retake errorMm');

  // Partial stats
  const partialStats = computeValidationStats(session.measurements);
  assert.equal(partialStats.completedCount, 1);
  assert.equal(partialStats.isComplete, false);
  assertClose(partialStats.meanErrorMm ?? -1, 0.5, 1e-3, 'partial meanErrorMm');
});

test('12. Pauses cleanly on tracking loss and invalidates session if board moves', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  const H = buildPerspectiveHomography(board, [
    { x: 400, y: 120 },
    { x: 1400, y: 120 },
    { x: 1400, y: 960 },
    { x: 400, y: 960 },
  ]);
  const stable = getAlignment(board, surface, H, { isStable: true, frameStatus: 'four-detected' });
  const lost = getAlignment(board, surface, H, { isStable: false, frameStatus: 'three-of-four' });

  let session = createAlignmentValidationSession(
    { boardId: board.boardId, drawingSurface: surface, paperSurfaceSource: 'project-calibration' },
    true
  );
  session = syncValidationSessionWithTracking(session, {
    alignment: stable.alignment,
    markerCentersPx: stable.markerCentersPx,
  });
  assert.equal(session.status, 'active');

  // Record first target while locked
  const tlTap = transformPoint(H, { x: session.targets[0].boardMm.xMm, y: session.targets[0].boardMm.yMm })!;
  const r1 = recordValidationTap(session, 'TL', tlTap, stable.alignment, {
    markerCentersPx: stable.markerCentersPx,
  });
  assert.equal(r1.ok, true);
  session = r1.session;

  // Tracking lost -> pauses and blocks taps
  session = syncValidationSessionWithTracking(session, {
    alignment: lost.alignment,
    markerCentersPx: lost.markerCentersPx,
  });
  assert.equal(session.status, 'paused-tracking-lost');
  const blockedTap = recordValidationTap(session, 'TC', tlTap, lost.alignment, {
    markerCentersPx: lost.markerCentersPx,
  });
  assert.equal(blockedTap.ok, false);
  if (!blockedTap.ok) assert.equal(blockedTap.errorCode, 'TRACKING_NOT_STABLE');

  // Same pose returns -> resumes cleanly
  session = syncValidationSessionWithTracking(session, {
    alignment: stable.alignment,
    markerCentersPx: stable.markerCentersPx,
  });
  assert.equal(session.status, 'active');

  // Board shifts by 25 px -> invalidates session immediately
  const shiftedH = buildPerspectiveHomography(board, [
    { x: 425, y: 120 },
    { x: 1425, y: 120 },
    { x: 1425, y: 960 },
    { x: 425, y: 960 },
  ]);
  const shifted = getAlignment(board, surface, shiftedH, { isStable: true, frameStatus: 'four-detected' });
  session = syncValidationSessionWithTracking(session, {
    alignment: shifted.alignment,
    markerCentersPx: shifted.markerCentersPx,
  });
  assert.equal(session.status, 'invalidated-board-moved');
  const postInvalidTap = recordValidationTap(session, 'TC', tlTap, shifted.alignment, {
    markerCentersPx: shifted.markerCentersPx,
  });
  assert.equal(postInvalidTap.ok, false);
  if (!postInvalidTap.ok) assert.equal(postInvalidTap.errorCode, 'SESSION_INVALIDATED');
});

test('13. Works accurately under 0°, 90°, 180°, 270° board rotations and mirrored views', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  const bw = board.boardBoundsMm.widthMm;
  const bh = board.boardBoundsMm.heightMm;

  for (const mirrored of [false, true]) {
    for (const quarterTurns of [0, 1, 2, 3]) {
      const rad = (quarterTurns * Math.PI) / 2;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const s = 1.8;
      const cx = bw / 2;
      const cy = bh / 2;
      const cornersMm = [
        { x: 0, y: 0 },
        { x: bw, y: 0 },
        { x: bw, y: bh },
        { x: 0, y: bh },
      ];
      const dstQuad = cornersMm.map((p) => {
        const dx = p.x - cx;
        const dy = p.y - cy;
        const rx = dx * cos - dy * sin;
        const ry = dx * sin + dy * cos;
        return {
          x: 960 + (mirrored ? -rx : rx) * s,
          y: 540 + ry * s,
        };
      }) as [Point2DPx, Point2DPx, Point2DPx, Point2DPx];

      const H = buildPerspectiveHomography(board, dstQuad);
      const { alignment } = getAlignment(board, surface, H, { mirrored });
      assert.equal(alignment.valid, true, `rot=${quarterTurns * 90}° mirrored=${mirrored}`);
      assert.equal(alignment.mirrored, mirrored);

      const center = generateValidationTargets(surface).find((t) => t.id === 'C')!;
      const tapPx = transformPoint(H, {
        x: center.boardMm.xMm + 1.5,
        y: center.boardMm.yMm - 2.0,
      })!;
      const evalRes = evaluateValidationTarget(center, surface, tapPx, alignment);
      assert.equal(evalRes.ok, true);
      if (evalRes.ok) {
        assertClose(evalRes.measurement.dxMm, 1.5, 1e-2, `rot=${quarterTurns * 90}° mir=${mirrored} dx`);
        assertClose(evalRes.measurement.dyMm, -2.0, 1e-2, `rot=${quarterTurns * 90}° mir=${mirrored} dy`);
        assertClose(evalRes.measurement.errorMm, 2.5, 1e-2, `rot=${quarterTurns * 90}° mir=${mirrored} err`);
      }
    }
  }
});

test('14. Completed 9-target JSON export matches measured errors, separates fit/LOMO, and includes no images', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  const H = buildPerspectiveHomography(board, [
    { x: 480, y: 120 },
    { x: 1440, y: 140 },
    { x: 1580, y: 960 },
    { x: 340, y: 940 },
  ]);
  const { alignment, markerCentersPx } = getAlignment(board, surface, H);

  let session = createAlignmentValidationSession(
    {
      boardId: board.boardId,
      projectId: 'proj-123',
      calibrationId: 'cal-123',
      drawingSurface: surface,
      paperSurfaceSource: 'project-calibration',
      cameraResolution: { width: 1920, height: 1080 },
      devicePixelRatio: 2,
    },
    true
  );

  // Known synthetic errors in mm: 0, 1, 2, ..., 8
  session.targets.forEach((t, idx) => {
    const tapPx = transformPoint(H, {
      x: t.boardMm.xMm + idx,
      y: t.boardMm.yMm,
    })!;
    const r = recordValidationTap(session, t.id, tapPx, alignment, { markerCentersPx });
    assert.equal(r.ok, true);
    session = r.session;
  });

  assert.equal(session.status, 'complete');
  const report = buildAlignmentValidationReport(session, '2026-01-01T12:00:00.000Z');
  assert.equal(report.boardId, board.boardId);
  assert.equal(report.projectId, 'proj-123');
  assert.equal(report.calibrationId, 'cal-123');
  assert.equal(report.camera.imagesOrVideoRecorded, false);
  assert.equal(report.measuredTargetAlignment.usesConstantPxPerMm, false);
  assert.equal(report.measuredTargetAlignment.completedCount, 9);
  assert.equal(report.measuredTargetAlignment.isComplete, true);
  assertClose(report.measuredTargetAlignment.meanErrorMm ?? -1, 4.0, 1e-3, 'meanErrorMm');
  assertClose(
    report.measuredTargetAlignment.rmsErrorMm ?? -1,
    Math.sqrt((0 + 1 + 4 + 9 + 16 + 25 + 36 + 49 + 64) / 9),
    1e-3,
    'rmsErrorMm'
  );
  assertClose(report.measuredTargetAlignment.minErrorMm ?? -1, 0, 1e-3, 'minErrorMm');
  assertClose(report.measuredTargetAlignment.maxErrorMm ?? -1, 8, 1e-3, 'maxErrorMm');
  assert.equal(report.measuredTargetAlignment.minErrorTargetId, 'TL');
  assert.equal(report.measuredTargetAlignment.maxErrorTargetId, 'BR');
  assert.equal(report.targets.length, 9);
  assert.ok(report.targets.every((t) => t.measured));
  assert.ok(report.homographyDiagnostics.fitError16Corners !== null);
  assert.ok(report.homographyDiagnostics.leaveOneMarkerOutValidation !== null);

  // Confirm JSON string contains no data:image blobs
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('data:image'), false);
});

test('15. Calibration sheet PDF matches exact configured paper dimensions without hardcoding A4', () => {
  const cases: DrawingSurfaceGeometry[] = [
    { name: 'A6', presetId: 'A6', widthMm: 105, heightMm: 148, positionMm: { xMm: 42, yMm: 42 } },
    { name: 'A4', presetId: 'A4', widthMm: 210, heightMm: 297, positionMm: { xMm: 48, yMm: 48 } },
    { name: 'A3 Landscape', presetId: 'A3', widthMm: 420, heightMm: 297, positionMm: { xMm: 66, yMm: 66 } },
    { name: 'Custom', presetId: 'CUSTOM', widthMm: 260, heightMm: 180, positionMm: { xMm: 45, yMm: 45 } },
  ];

  for (const s of cases) {
    const pdf = generateCalibrationSheetPdfDocument(s, {
      boardId: 'BRD-CAL-1',
      projectName: 'Accuracy Check',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.targetCount, 9);
    assertClose(pdf.pageWidthMm, s.widthMm, 0.2, `${s.name} pageWidthMm`);
    assertClose(pdf.pageHeightMm, s.heightMm, 0.2, `${s.name} pageHeightMm`);
    if (s.widthMm >= 120) {
      assert.equal(pdf.rulerLengthMm, 100);
    } else {
      assert.ok(pdf.rulerLengthMm < 100 && pdf.rulerLengthMm >= 40);
    }
    assert.ok(pdf.printerLimitationNote && pdf.printerLimitationNote.length > 0);
  }
});

// ---------------------------------------------------------------------------
// Stage 2B.1.1.1 — Physical Board Movement Detection Tests
// ---------------------------------------------------------------------------

test('16. Movement check reports exact 0 mm on stationary pose and ignores realistic jitter below 0.5 mm', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  // ~3.5 px/mm scale (typical A4 filling ~1050px tall in 1080p frame)
  const H = buildPerspectiveHomography(board, [
    { x: 450, y: 80 },
    { x: 1500, y: 90 },
    { x: 1560, y: 1020 },
    { x: 390, y: 1010 },
  ]);
  const { alignment, markerCentersPx } = getAlignment(board, surface, H);

  const baseline = captureBoardPoseBaseline(markerCentersPx, alignment, '2026-01-01T00:00:00.000Z');
  assert.ok(baseline && baseline.imageToBoard && baseline.markerBoardMm);

  // Zero movement
  const zeroCheck = detectBoardMovement(baseline, alignment, markerCentersPx);
  assert.equal(zeroCheck.moved, false);
  assert.equal(zeroCheck.trigger, 'none');
  assertClose(zeroCheck.maxShiftMm ?? -1, 0, 1e-6, 'zero shift mm');
  assertClose(zeroCheck.maxShiftPx, 0, 1e-6, 'zero shift px');

  // Realistic sub-pixel detection jitter (±0.4 px -> ~0.12 mm < 0.5 mm provisional threshold)
  const jitterSamples = [
    { TL: [0.3, -0.2], TR: [-0.4, 0.3], BR: [0.2, 0.4], BL: [-0.3, -0.3] },
    { TL: [-0.5, 0.1], TR: [0.2, -0.4], BR: [-0.3, 0.2], BL: [0.4, 0.1] },
    { TL: [0.1, 0.4], TR: [0.3, 0.2], BR: [-0.2, -0.5], BL: [0.2, -0.2] },
  ] as const;

  let session = createAlignmentValidationSession(
    { boardId: board.boardId, drawingSurface: surface, paperSurfaceSource: 'project-calibration' },
    true
  );
  session = syncValidationSessionWithTracking(session, { alignment, markerCentersPx });

  for (const sample of jitterSamples) {
    const jittered: Record<MarkerCornerId, Point2DPx> = {
      TL: { x: markerCentersPx.TL.x + sample.TL[0], y: markerCentersPx.TL.y + sample.TL[1] },
      TR: { x: markerCentersPx.TR.x + sample.TR[0], y: markerCentersPx.TR.y + sample.TR[1] },
      BR: { x: markerCentersPx.BR.x + sample.BR[0], y: markerCentersPx.BR.y + sample.BR[1] },
      BL: { x: markerCentersPx.BL.x + sample.BL[0], y: markerCentersPx.BL.y + sample.BL[1] },
    };
    session = syncValidationSessionWithTracking(session, {
      alignment,
      markerCentersPx: jittered,
    });
    assert.equal(session.status, 'active', 'realistic jitter must not invalidate session');
    assert.ok(
      (session.lastMovementCheck?.maxShiftMm ?? 99) < DEFAULT_BOARD_MOVEMENT_THRESHOLD_MM,
      'jitter shift must stay below provisional 0.5 mm threshold'
    );
  }
  assert.ok((session.peakMovementMm ?? 0) > 0);
});

test('17. Detects subtle physical movement (< 8 px!) exceeding 0.5 mm and clears all measurements', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  // ~2.4 px/mm: a 1.0 mm shift is only ~2.4 px (old 8 px check missed this completely!)
  const H = buildPerspectiveHomography(board, [
    { x: 600, y: 120 },
    { x: 1320, y: 120 },
    { x: 1320, y: 980 },
    { x: 600, y: 980 },
  ]);
  const { alignment, markerCentersPx } = getAlignment(board, surface, H);

  let session = createAlignmentValidationSession(
    { boardId: board.boardId, drawingSurface: surface, paperSurfaceSource: 'project-calibration' },
    true
  );
  session = syncValidationSessionWithTracking(session, { alignment, markerCentersPx });

  // Record two valid targets before the subtle bump
  for (const idx of [0, 1]) {
    const t = session.targets[idx];
    const tap = transformPoint(H, { x: t.boardMm.xMm, y: t.boardMm.yMm })!;
    const r = recordValidationTap(session, t.id, tap, alignment, { markerCentersPx });
    assert.equal(r.ok, true);
    session = r.session;
  }
  assert.equal(Object.keys(session.measurements).length, 2);

  // Shift every marker physically by +1.0 mm in board X (only ~2.4 px!)
  const shiftedCenters: Record<MarkerCornerId, Point2DPx> = { ...markerCentersPx };
  for (const c of ['TL', 'TR', 'BR', 'BL'] as MarkerCornerId[]) {
    const bm = board.markers.find((m) => m.corner === c)!;
    shiftedCenters[c] = transformPoint(H, { x: bm.centerMm.xMm + 1.0, y: bm.centerMm.yMm })!;
  }

  const movedCheck = detectBoardMovement(session.baselinePose!, alignment, shiftedCenters);
  assert.equal(movedCheck.moved, true);
  assert.equal(movedCheck.trigger, 'physical-mm');
  assert.ok(movedCheck.maxShiftPx < 8, 'test verifies sub-8px shift is now caught');
  assertClose(movedCheck.maxShiftMm ?? -1, 1.0, 0.05, 'recovered shift mm');

  session = syncValidationSessionWithTracking(session, {
    alignment,
    markerCentersPx: shiftedCenters,
  });
  assert.equal(session.status, 'invalidated-board-moved');
  assert.equal(Object.keys(session.measurements).length, 0, 'all existing measurements must be cleared');
  assert.equal(session.invalidatedMeasurementCount, 2);

  // Verify exported JSON report includes movementDetection & invalidationReason
  const report = buildAlignmentValidationReport(session, '2026-01-01T12:00:00.000Z');
  assert.equal(report.movementDetection.isProvisionalThreshold, true);
  assert.equal(report.movementDetection.physicalThresholdMm, DEFAULT_BOARD_MOVEMENT_THRESHOLD_MM);
  assert.equal(report.movementDetection.lastCheck?.trigger, 'physical-mm');
  assert.ok(report.movementDetection.invalidationReason);
  assert.equal(report.session.invalidatedMeasurementCount, 2);
});

test('18. Produces consistent physical displacement (mm) across strong perspective tilt and camera heights', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;

  const views = [
    // Low camera (high px/mm)
    {
      label: 'low-height',
      quad: [
        { x: 240, y: 40 },
        { x: 1680, y: 40 },
        { x: 1680, y: 1040 },
        { x: 240, y: 1040 },
      ] as [Point2DPx, Point2DPx, Point2DPx, Point2DPx],
    },
    // High camera (low px/mm)
    {
      label: 'high-height',
      quad: [
        { x: 760, y: 280 },
        { x: 1160, y: 280 },
        { x: 1160, y: 800 },
        { x: 760, y: 800 },
      ] as [Point2DPx, Point2DPx, Point2DPx, Point2DPx],
    },
    // Strong perspective tilt (far top edge, close bottom edge)
    {
      label: 'strong-tilt',
      quad: [
        { x: 700, y: 120 },
        { x: 1220, y: 120 },
        { x: 1680, y: 980 },
        { x: 240, y: 980 },
      ] as [Point2DPx, Point2DPx, Point2DPx, Point2DPx],
    },
  ];

  const pxShifts: number[] = [];
  for (const v of views) {
    const H = buildPerspectiveHomography(board, v.quad);
    const { alignment, markerCentersPx } = getAlignment(board, surface, H);
    const baseline = captureBoardPoseBaseline(markerCentersPx, alignment)!;

    // Shift physical TL marker by exact (0.6 mm, 0.8 mm) -> exact 1.0 mm Euclidean shift
    const tlMarker = board.markers.find((m) => m.corner === 'TL')!;
    const shiftedTlPx = transformPoint(H, {
      x: tlMarker.centerMm.xMm + 0.6,
      y: tlMarker.centerMm.yMm + 0.8,
    })!;
    const movedCenters: Record<MarkerCornerId, Point2DPx> = {
      ...markerCentersPx,
      TL: shiftedTlPx,
    };

    const res = detectBoardMovement(baseline, alignment, movedCenters);
    assert.equal(res.moved, true, v.label);
    assert.equal(res.trigger, 'physical-mm', v.label);
    assertClose(res.perMarkerShiftMm.TL ?? -1, 1.0, 0.01, `${v.label} TL mm shift`);
    pxShifts.push(res.maxShiftPx);
  }
  // Confirm pixel shifts varied strongly across camera heights while mm stayed exact!
  assert.ok(pxShifts[0] > pxShifts[1] * 2, `Expected low-height px (${pxShifts[0]}) > 2x high-height px (${pxShifts[1]})`);
});

test('19. Preserves rotation, mirroring change, and separate emergency pixel jump checks', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  const H = buildPerspectiveHomography(board, [
    { x: 460, y: 120 },
    { x: 1460, y: 120 },
    { x: 1460, y: 960 },
    { x: 460, y: 960 },
  ]);
  const { alignment, markerCentersPx } = getAlignment(board, surface, H, { mirrored: false });
  const baseline = captureBoardPoseBaseline(markerCentersPx, alignment)!;

  // Mirroring flip
  const mirrorCheck = detectBoardMovement(
    baseline,
    { ...alignment, mirrored: true },
    markerCentersPx
  );
  assert.equal(mirrorCheck.moved, true);
  assert.equal(mirrorCheck.trigger, 'mirror-changed');

  // Board rotation change (>3.5°)
  const rotCheck = detectBoardMovement(
    baseline,
    { ...alignment, boardRotationDeg: (alignment.boardRotationDeg ?? 0) + 6 },
    markerCentersPx
  );
  assert.equal(rotCheck.moved, true);
  assert.equal(rotCheck.trigger, 'rotation-deg');

  // Emergency pixel jump check triggers even if physical threshold is raised very high
  const jumpedCenters: Record<MarkerCornerId, Point2DPx> = {
    ...markerCentersPx,
    BR: {
      x: markerCentersPx.BR.x + DEFAULT_EMERGENCY_MOVEMENT_THRESHOLD_PX + 5,
      y: markerCentersPx.BR.y,
    },
  };
  const jumpCheck = detectBoardMovement(baseline, alignment, jumpedCenters, {
    movementThresholdMm: 999,
    emergencyMovementThresholdPx: DEFAULT_EMERGENCY_MOVEMENT_THRESHOLD_PX,
  });
  assert.equal(jumpCheck.moved, true);
  assert.equal(jumpCheck.trigger, 'emergency-px');
});

test('20. Invalidates all measurements if board moves during an explicit retake or tracking dropout', () => {
  const board = makeBoard('A4', 'portrait');
  const surface = board.referenceSurfaceMm;
  const H = buildPerspectiveHomography(board, [
    { x: 450, y: 100 },
    { x: 1450, y: 100 },
    { x: 1450, y: 980 },
    { x: 450, y: 980 },
  ]);
  const stable = getAlignment(board, surface, H, { isStable: true, frameStatus: 'four-detected' });
  const lost = getAlignment(board, surface, H, { isStable: false, frameStatus: 'three-of-four' });

  let session = createAlignmentValidationSession(
    { boardId: board.boardId, drawingSurface: surface, paperSurfaceSource: 'project-calibration' },
    true
  );
  session = syncValidationSessionWithTracking(session, {
    alignment: stable.alignment,
    markerCentersPx: stable.markerCentersPx,
  });

  // Record TL
  const tl = session.targets[0];
  const tlTap = transformPoint(H, { x: tl.boardMm.xMm, y: tl.boardMm.yMm })!;
  const r1 = recordValidationTap(session, 'TL', tlTap, stable.alignment, {
    markerCentersPx: stable.markerCentersPx,
  });
  assert.equal(r1.ok, true);
  session = r1.session;

  // Pause via tracking dropout, then recover in same pose -> stays active & keeps TL
  session = syncValidationSessionWithTracking(session, {
    alignment: lost.alignment,
    markerCentersPx: lost.markerCentersPx,
  });
  assert.equal(session.status, 'paused-tracking-lost');
  session = syncValidationSessionWithTracking(session, {
    alignment: stable.alignment,
    markerCentersPx: stable.markerCentersPx,
  });
  assert.equal(session.status, 'active');
  assert.equal(Object.keys(session.measurements).length, 1);

  // Select TL for retake, then board shifts by 1.2 mm before the retake tap lands
  session = selectValidationTarget(session, 'TL', false);
  const shiftedCenters: Record<MarkerCornerId, Point2DPx> = { ...stable.markerCentersPx };
  for (const c of ['TL', 'TR', 'BR', 'BL'] as MarkerCornerId[]) {
    const bm = board.markers.find((m) => m.corner === c)!;
    shiftedCenters[c] = transformPoint(H, { x: bm.centerMm.xMm, y: bm.centerMm.yMm + 1.2 })!;
  }
  const retakeFail = recordValidationTap(session, 'TL', tlTap, stable.alignment, {
    allowRetake: true,
    markerCentersPx: shiftedCenters,
  });
  assert.equal(retakeFail.ok, false);
  if (!retakeFail.ok) assert.equal(retakeFail.errorCode, 'BOARD_MOVED');
  assert.equal(retakeFail.session.status, 'invalidated-board-moved');
  assert.equal(Object.keys(retakeFail.session.measurements).length, 0);
  assert.equal(retakeFail.session.invalidatedMeasurementCount, 1);
});

test('21. Decoded A4 calibration sheet PDF stream places all 9 targets, hairlines, brackets, and ruler at exact physical mm', () => {
  const a4Surface: DrawingSurfaceGeometry = {
    name: 'A4 Portrait',
    presetId: 'A4',
    orientation: 'portrait',
    widthMm: 210,
    heightMm: 297,
    positionMm: { xMm: 46, yMm: 46 },
  };
  const pdf = generateCalibrationSheetPdfDocument(a4Surface, {
    boardId: 'BRD-REG-A4',
    projectName: 'Regression Test',
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  const latin1 = Buffer.from(pdf.doc.output('arraybuffer')).toString('latin1');
  const pageObj = /3\s+0\s+obj\b([\s\S]*?)endobj/.exec(latin1)?.[1] ?? '';
  const mbMatch = /\/MediaBox\s*\[\s*([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s*\]/.exec(pageObj);
  assert.ok(mbMatch, 'Page 1 must declare an explicit MediaBox');

  const PT_PER_MM = 72 / 25.4;
  const toMm = (pt: number) => pt / PT_PER_MM;
  const pageHpt = a4Surface.heightMm * PT_PER_MM;

  assertClose(toMm(Number(mbMatch[1])), 0, 1e-4, 'MediaBox x0');
  assertClose(toMm(Number(mbMatch[2])), 0, 1e-4, 'MediaBox y0');
  assertClose(toMm(Number(mbMatch[3])), 210, 0.01, 'MediaBox width mm');
  assertClose(toMm(Number(mbMatch[4])), 297, 0.01, 'MediaBox height mm');
  assert.equal(/\/CropBox|\/TrimBox|\/BleedBox|\/ArtBox|\/Rotate\b/.test(latin1), false);

  const streamObj = /4\s+0\s+obj\b([\s\S]*?)endobj/.exec(latin1)?.[1] ?? '';
  const streamStart = streamObj.indexOf('stream\n');
  assert.ok(streamStart !== -1, 'Page content stream must exist');
  const streamBody = streamObj.slice(streamStart + 7);
  const streamEnd = streamBody.lastIndexOf('\nendstream');
  const rawStream = Buffer.from(
    streamBody.slice(0, streamEnd === -1 ? streamBody.lastIndexOf('endstream') : streamEnd),
    'latin1'
  );
  const stream = zlib.inflateSync(rawStream).toString('latin1');
  assert.equal(/\scm\b/.test(stream), false, 'Content stream must not apply cm translation/scaling');

  // Verify symmetric inner trim guide rectangle (0.3 mm inset on all sides)
  const rectMatch = /(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+re\b/.exec(stream);
  assert.ok(rectMatch, 'Trim guide rectangle must be present');
  assertClose(toMm(Number(rectMatch[1])), 0.3, 0.01, 'trim rect left mm');
  assertClose(toMm(pageHpt - Number(rectMatch[2])), 0.3, 0.01, 'trim rect top mm');
  assertClose(toMm(Number(rectMatch[3])), 209.4, 0.01, 'trim rect width mm');
  assertClose(toMm(-Number(rectMatch[4])), 296.4, 0.01, 'trim rect height mm');

  // Verify all 9 target circles (backing r=7.6mm, ring r=3.2mm, pinpoint dot r=0.45mm)
  const circleRe =
    /(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+m\s*(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+c\s*(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+c\s*(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+c\s*(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+c\s*([fS])/g;
  const circles: Array<{ op: string; cxMm: number; cyTopMm: number; rMm: number }> = [];
  let cm: RegExpExecArray | null;
  while ((cm = circleRe.exec(stream)) !== null) {
    const xR = Number(cm[1]);
    const yB = Number(cm[8]);
    const xL = Number(cm[13]);
    const yT = Number(cm[20]);
    circles.push({
      op: cm[27],
      cxMm: toMm((xR + xL) / 2),
      cyTopMm: toMm(pageHpt - (yT + yB) / 2),
      rMm: toMm((xR - xL) / 2),
    });
  }
  const expectedCentres: Array<[string, number, number]> = [
    ['TL', 21.0, 29.7],
    ['TC', 105.0, 29.7],
    ['TR', 189.0, 29.7],
    ['ML', 21.0, 148.5],
    ['C', 105.0, 148.5],
    ['MR', 189.0, 148.5],
    ['BL', 21.0, 267.3],
    ['BC', 105.0, 267.3],
    ['BR', 189.0, 267.3],
  ];

  const dots = circles.filter((c) => c.rMm < 1);
  const rings = circles.filter((c) => c.rMm >= 1 && c.rMm < 5);
  const backings = circles.filter((c) => c.rMm >= 5);
  assert.equal(dots.length, 9);
  assert.equal(rings.length, 9);
  assert.equal(backings.length, 9);

  for (let i = 0; i < expectedCentres.length; i++) {
    const [id, ex, ey] = expectedCentres[i];
    assertClose(dots[i].cxMm, ex, 0.01, `${id} dot X`);
    assertClose(dots[i].cyTopMm, ey, 0.01, `${id} dot Y`);
    assertClose(dots[i].rMm, 0.45, 0.01, `${id} dot radius`);
    assertClose(rings[i].cxMm, ex, 0.01, `${id} ring X`);
    assertClose(rings[i].cyTopMm, ey, 0.01, `${id} ring Y`);
    assertClose(backings[i].cxMm, ex, 0.01, `${id} backing X`);
    assertClose(backings[i].cyTopMm, ey, 0.01, `${id} backing Y`);
  }

  // Verify corner brackets, 3x3 dashed hairlines, 36 crosshair arms, and 100mm ruler centering
  const lineRe = /(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+m\s*(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+l\s*S/g;
  const lines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  let lm: RegExpExecArray | null;
  while ((lm = lineRe.exec(stream)) !== null) {
    lines.push({
      x1: toMm(Number(lm[1])),
      y1: toMm(pageHpt - Number(lm[2])),
      x2: toMm(Number(lm[3])),
      y2: toMm(pageHpt - Number(lm[4])),
    });
  }
  assert.equal(lines.length, 72); // 8 bracket + 6 grid + 36 crosshair + 1 ruler base + 21 ruler ticks

  for (let i = 0; i < expectedCentres.length; i++) {
    const [id, cx, cy] = expectedCentres[i];
    const [lArm, rArm, tArm, bArm] = lines.slice(14 + i * 4, 14 + i * 4 + 4);
    assertClose(lArm.x1, cx - 7, 0.01, `${id} left arm outer X`);
    assertClose(lArm.x2, cx - 1.3, 0.01, `${id} left arm inner X`);
    assertClose(rArm.x1, cx + 1.3, 0.01, `${id} right arm inner X`);
    assertClose(rArm.x2, cx + 7, 0.01, `${id} right arm outer X`);
    assertClose(tArm.y1, cy - 7, 0.01, `${id} top arm outer Y`);
    assertClose(tArm.y2, cy - 1.3, 0.01, `${id} top arm inner Y`);
    assertClose(bArm.y1, cy + 1.3, 0.01, `${id} bottom arm inner Y`);
    assertClose(bArm.y2, cy + 7, 0.01, `${id} bottom arm outer Y`);
  }

  const rulerBase = lines[50];
  assertClose(rulerBase.x1, 55, 0.01, 'ruler left edge mm');
  assertClose(rulerBase.x2, 155, 0.01, 'ruler right edge mm');
  assertClose(rulerBase.x2 - rulerBase.x1, 100, 0.01, 'ruler length mm');
  assertClose(210 - rulerBase.x2, 55, 0.01, 'ruler right margin mm');
  const rulerMidTick = lines[61]; // tick 50 mm
  assertClose(rulerMidTick.x1, 105, 0.01, 'ruler 50mm tick X');
});

console.log(`\nTotal Stage 2B.1.1 passed: ${passed}`);
console.log('Note: Automated tests use synthetic geometry and decoded PDF content-stream inspection.');
console.log('They do NOT substitute for physical printed-sheet overhead camera validation.');
